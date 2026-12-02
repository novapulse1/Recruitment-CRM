/**
 * NovaPulse CRM - Migration: Normalize Candidate "Connect Status" Enum
 *
 * Normalizes legacy values:
 *   - "Not Connected" / "not connected" / "NC" -> "Not Connect"
 *   - "Connected" / "connected" -> "Connect"
 *   - "" / "-" / null / undefined -> "Pending"
 *
 * Safety:
 *   - Runs in DRY-RUN mode by default (read-only preview, 0 writes).
 *   - Requires BOTH `--live --apply` flags (and auth env vars if Firestore rules require auth) to write.
 *   - Supports `--file=<path.json>` to inspect a backup snapshot offline.
 *
 * Usage:
 *   node scripts/migrate-connect-status.cjs
 *   node scripts/migrate-connect-status.cjs --file=data/masterMigrationData.json
 *   node scripts/migrate-connect-status.cjs --live --apply
 */
const fs = require('fs');
const path = require('path');

function normalizeConnectStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === '-' || s === 'pending' || s === 'unknown') return 'Pending';
  if (s === 'connect' || s === 'connected' || s === 'yes') return 'Connect';
  if (
    s === 'not connect' ||
    s === 'not connected' ||
    s === 'notconnected' ||
    s === 'nc' ||
    s === 'no'
  ) {
    return 'Not Connect';
  }
  return 'Pending';
}

function planConnectStatusMigration(candidates) {
  const changes = [];
  for (const cand of candidates || []) {
    const id = String(cand['Candidate ID'] || cand._docId || '').trim();
    if (!id) continue;
    const current = cand['Connect Status'];
    const target = normalizeConnectStatus(current);
    if (String(current ?? '') !== target) {
      changes.push({
        candidateId: id,
        candidateName: cand['Candidate Name'] || '',
        from: current ?? '(empty)',
        to: target
      });
    }
  }
  return changes;
}

async function run() {
  const isLive = process.argv.includes('--live');
  const isApply = process.argv.includes('--apply');
  const writeMode = isLive && isApply;
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const customFile = fileArg ? fileArg.slice('--file='.length) : null;

  console.log('================================================================');
  console.log(' NovaPulse CRM - Connect Status Normalization Migration');
  console.log(` Mode: ${writeMode ? 'LIVE APPLY (Writing to Firestore)' : 'DRY-RUN (Safe Read-Only Preview)'}`);
  console.log('================================================================\n');

  if (!isLive) {
    const fallbackPath = customFile
      ? path.resolve(process.cwd(), customFile)
      : path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');
    let sourceLabel = 'sample fixture (no local data snapshot found)';
    let candidates = [
      { 'Candidate ID': 'NP-CAN-000043', 'Candidate Name': 'Sample', 'Connect Status': 'Not Connected' },
      { 'Candidate ID': 'NP-CAN-000044', 'Candidate Name': 'Sample 2', 'Connect Status': 'Connected' },
      { 'Candidate ID': 'NP-CAN-000045', 'Candidate Name': 'Sample 3', 'Connect Status': '' }
    ];

    if (fs.existsSync(fallbackPath)) {
      const parsed = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      candidates = Array.isArray(parsed)
        ? parsed
        : parsed.candidates || parsed.collections?.candidates || [];
      sourceLabel = fallbackPath;
    }

    const changes = planConnectStatusMigration(candidates);
    console.log(`[Dry-Run Source] ${sourceLabel}`);
    console.log(`[Scanned] ${candidates.length} candidate records`);
    console.log(`[Planned Updates] ${changes.length} candidate(s) would be normalized:`);
    changes.slice(0, 15).forEach((c) => {
      console.log(`  - ${c.candidateId} (${c.candidateName}): "${c.from}" -> "${c.to}"`);
    });
    console.log('\nDry-run complete. Re-run with `--live --apply` to update Cloud Firestore.');
    return;
  }

  const helper = require('./firebase-admin-helper.cjs');
  const { Timestamp, serverTimestamp } = require(
    path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore')
  );

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await helper.signInWithEmailAndPassword(helper.auth, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  }

  const snap = await helper.getDocs(helper.collection(helper.db, 'candidates'));
  const candidates = snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
  const changes = planConnectStatusMigration(candidates);

  console.log(`[Firestore] Loaded ${candidates.length} candidate docs.`);
  console.log(`[Planned Updates] ${changes.length} candidate(s) need Connect Status normalization.`);
  changes.slice(0, 20).forEach((c) => {
    console.log(`  - ${c.candidateId} (${c.candidateName}): "${c.from}" -> "${c.to}"`);
  });

  if (!writeMode) {
    console.log('\nDry-run complete (read-only). Pass `--live --apply` to commit updates.');
    return;
  }

  const CHUNK_SIZE = 450;
  let committed = 0;
  for (let i = 0; i < changes.length; i += CHUNK_SIZE) {
    const chunk = changes.slice(i, i + CHUNK_SIZE);
    const batch = helper.writeBatch(helper.db);
    for (const item of chunk) {
      batch.set(
        helper.doc(helper.db, 'candidates', item.candidateId),
        {
          'Connect Status': item.to,
          updatedAt: serverTimestamp ? serverTimestamp() : Timestamp.now()
        },
        { merge: true }
      );
    }
    await batch.commit();
    committed += chunk.length;
    console.log(`Committed ${committed}/${changes.length}...`);
  }
  console.log(`\nCompleted: Normalized Connect Status on ${committed} candidates.`);
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[Error]', err.message || err);
    process.exit(1);
  });
}

module.exports = { normalizeConnectStatus, planConnectStatusMigration };
