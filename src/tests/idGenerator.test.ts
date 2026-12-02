import { describe, it } from 'node:test';
import assert from 'node:assert';

function chunkIds<T>(items: T[], size: number = 30): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

describe('Candidate ID Generator & Reservation Logic', () => {
  function simulateIdAllocation(
    lastStoredMax: number | undefined,
    count: number,
    existingIds: Set<string> = new Set()
  ): { allocatedIds: string[]; newLastNum: number; collisionQueryCount: number } {
    if (count <= 0) {
      throw new Error('Count must be greater than 0');
    }

    // Dynamic floor strictly from config/counters (defaults to 0 when unconfigured)
    let minFloor = Math.max(0, Number.isFinite(Number(lastStoredMax)) ? Number(lastStoredMax) : 0);
    let collisionQueryCount = 0;

    for (let attempt = 0; attempt < 8; attempt++) {
      const ids: string[] = [];
      for (let i = 1; i <= count; i++) {
        ids.push(`NP-CAN-${String(minFloor + i).padStart(6, '0')}`);
      }

      // Simulate Firestore batched `in` queries (max 30 IDs per query)
      const chunks = chunkIds(ids, 30);
      collisionQueryCount += chunks.length;

      let highestColliding = -1;
      for (const id of ids) {
        if (existingIds.has(id)) {
          const parsed = Number(id.replace(/\D/g, '')) || 0;
          if (parsed > highestColliding) highestColliding = parsed;
        }
      }

      if (highestColliding < 0) {
        return { allocatedIds: ids, newLastNum: minFloor + count, collisionQueryCount };
      }
      minFloor = highestColliding;
    }

    throw new Error('Max retries exceeded');
  }

  it('starts dynamically from 0 (NP-CAN-000001) when config/counters is unconfigured instead of hardcoded 1158', () => {
    const { allocatedIds, newLastNum } = simulateIdAllocation(undefined, 3);
    assert.deepStrictEqual(allocatedIds, ['NP-CAN-000001', 'NP-CAN-000002', 'NP-CAN-000003']);
    assert.strictEqual(newLastNum, 3);
  });

  it('generates contiguous sequential 6-digit padded blocks above stored counter', () => {
    const { allocatedIds, newLastNum } = simulateIdAllocation(1200, 5);
    assert.deepStrictEqual(allocatedIds, [
      'NP-CAN-001201',
      'NP-CAN-001202',
      'NP-CAN-001203',
      'NP-CAN-001204',
      'NP-CAN-001205'
    ]);
    assert.strictEqual(newLastNum, 1205);
  });

  it('advances past existing colliding IDs and batches collision queries to 30 IDs per query', () => {
    const existing = new Set(['NP-CAN-000044', 'NP-CAN-000045']);
    const { allocatedIds, newLastNum, collisionQueryCount } = simulateIdAllocation(42, 65, existing);
    assert.strictEqual(allocatedIds[0], 'NP-CAN-000046');
    assert.strictEqual(newLastNum, 110);
    // 65 IDs across 2 attempts = ceil(65/30) * 2 = 6 batched queries instead of 130 single reads
    assert.strictEqual(collisionQueryCount, 6);
  });

  it('computes max(existingCounter, highestImportedId) cleanly', () => {
    const existingCounter = 45;
    const importedIds = ['NP-CAN-000012', 'NP-CAN-000410', 'NP-CAN-000099'];
    const highestImported = Math.max(
      0,
      ...importedIds.map((id) => parseInt(id.replace('NP-CAN-', ''), 10) || 0)
    );
    assert.strictEqual(Math.max(existingCounter, highestImported), 410);
    assert.strictEqual(Math.max(900, highestImported), 900);
  });

  it('rejects invalid allocation requests with <= 0 counts', () => {
    assert.throws(() => simulateIdAllocation(10, 0), /Count must be greater than 0/);
    assert.throws(() => simulateIdAllocation(10, -5), /Count must be greater than 0/);
  });
});
