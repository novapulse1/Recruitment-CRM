import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

describe('Firestore Security Rules Policy Clauses', () => {
  const rulesPath = path.resolve(process.cwd(), '../firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');

  const extractBlock = (collectionPattern: string): string => {
    const startIdx = rulesText.indexOf(collectionPattern);
    assert.ok(startIdx >= 0, `Expected rule block ${collectionPattern} in firestore.rules`);
    const slice = rulesText.slice(startIdx);
    const endIdx = slice.indexOf('\n    }');
    assert.ok(endIdx > 0, `Expected closing brace for ${collectionPattern}`);
    return slice.slice(0, endIdx + 6);
  };

  it('explicitly forbids delete across candidates, interviews, joinings, and audits', () => {
    for (const blockName of [
      'match /candidates/{candidateId}',
      'match /interviews/{interviewId}',
      'match /joinings/{joiningId}',
      'match /audits/{auditId}'
    ]) {
      const block = extractBlock(blockName);
      assert.match(block, /allow[^;]*delete[^;]*:\s*if\s*false\s*;/, `${blockName} must forbid client delete`);
    }
  });

  it('scopes recruiter candidate reads, creates, and updates by HR Email and blocks recruiter soft-delete', () => {
    const candBlock = extractBlock('match /candidates/{candidateId}');
    assert.match(candBlock, /allow read:[\s\S]*resource\.data\['HR Email'\]\.lower\(\) == request\.auth\.token\.email\.lower\(\)/);
    assert.match(candBlock, /allow create:[\s\S]*request\.resource\.data\['HR Email'\]\.lower\(\) == request\.auth\.token\.email\.lower\(\)/);
    assert.match(candBlock, /allow update:[\s\S]*request\.resource\.data\['Record Status'\] != 'Deleted'/);
  });

  it('enforces append-only audits requiring Action, Candidate ID, and Updated By', () => {
    const auditsBlock = extractBlock('match /audits/{auditId}');
    assert.match(auditsBlock, /hasAll\(\['Action', 'Candidate ID', 'Updated By'\]\)/);
    assert.match(auditsBlock, /allow update, delete:\s*if\s*false;/);
  });

  it('allows recruiter counter allocation on counters/* and config/counters, and admin updates on config/health', () => {
    const dedicatedCountersBlock = extractBlock('match /counters/{counterId}');
    const countersBlock = extractBlock('match /config/counters');
    const healthBlock = extractBlock('match /config/health');
    assert.match(dedicatedCountersBlock, /allow create, update:\s*if\s*isRecruiter\(\);/);
    assert.match(countersBlock, /allow create, update:\s*if\s*isRecruiter\(\);/);
    assert.match(countersBlock, /allow delete:\s*if\s*false;/);
    assert.match(healthBlock, /allow create, update:\s*if\s*isAdmin\(\) \|\| isManager\(\);/);
    assert.match(healthBlock, /allow delete:\s*if\s*false;/);
  });
});
