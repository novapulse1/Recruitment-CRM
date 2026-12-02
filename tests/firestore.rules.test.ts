/**
 * Firestore Security Rules Emulator Test Suite
 *
 * Run with Firebase Emulator Suite (requires JDK 11+):
 *   npx firebase emulators:exec --only firestore "node --experimental-strip-types --test tests/firestore.rules.test.ts"
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment
} from '@firebase/rules-unit-testing';

let testEnv: RulesTestEnvironment;

describe('NovaPulse Firestore Security Rules (Emulator)', () => {
  before(async () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: 'novapulse-crm-rules-test',
      firestore: {
        rules,
        host: '127.0.0.1',
        port: 8080
      }
    });
  });

  after(async () => {
    if (testEnv) await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc('users/superadmin@novapulse.co.in').set({ role: 'SUPER_ADMIN', status: 'Active' });
      await db.doc('users/hr1@novapulse.co.in').set({ role: 'HR_RECRUITER', status: 'Active' });
      await db.doc('users/hr2@novapulse.co.in').set({ role: 'HR_RECRUITER', status: 'Active' });

      await db.doc('candidates/NP-CAN-000043').set({
        'Candidate ID': 'NP-CAN-000043',
        'Candidate Name': 'Deepak',
        'HR Email': 'hr1@novapulse.co.in',
        'Record Status': 'Active'
      });
      await db.doc('candidates/NP-CAN-000044').set({
        'Candidate ID': 'NP-CAN-000044',
        'Candidate Name': 'Priya',
        'HR Email': 'hr2@novapulse.co.in',
        'Record Status': 'Active'
      });
      await db.doc('interviews/INT-001').set({ interviewId: 'INT-001', candidateId: 'NP-CAN-000043' });
      await db.doc('joinings/JOIN-001').set({ candidateId: 'NP-CAN-000043' });
      await db.doc('audits/AUD-001').set({
        Action: 'RECORD_CREATED',
        'Candidate ID': 'NP-CAN-000043',
        'Updated By': 'hr1@novapulse.co.in'
      });
    });
  });

  it('denies physical delete on candidates, interviews, joinings, and audits even for SUPER_ADMIN', async () => {
    const superDb = testEnv.authenticatedContext('superadmin', { email: 'superadmin@novapulse.co.in' }).firestore();
    await assertFails(superDb.doc('candidates/NP-CAN-000043').delete());
    await assertFails(superDb.doc('interviews/INT-001').delete());
    await assertFails(superDb.doc('joinings/JOIN-001').delete());
    await assertFails(superDb.doc('audits/AUD-001').delete());
  });

  it('allows Admin/SuperAdmin to soft-delete via Record Status = Deleted while blocking HR soft-delete', async () => {
    const superDb = testEnv.authenticatedContext('superadmin', { email: 'superadmin@novapulse.co.in' }).firestore();
    const hr1Db = testEnv.authenticatedContext('hr1', { email: 'hr1@novapulse.co.in' }).firestore();

    await assertFails(hr1Db.doc('candidates/NP-CAN-000043').update({ 'Record Status': 'Deleted' }));
    await assertSucceeds(superDb.doc('candidates/NP-CAN-000043').update({ 'Record Status': 'Deleted' }));
  });

  it('scopes HR read, create, and update strictly to their own HR Email', async () => {
    const hr1Db = testEnv.authenticatedContext('hr1', { email: 'hr1@novapulse.co.in' }).firestore();

    await assertSucceeds(hr1Db.doc('candidates/NP-CAN-000043').get());
    await assertFails(hr1Db.doc('candidates/NP-CAN-000044').get());

    await assertSucceeds(
      hr1Db.doc('candidates/NP-CAN-000045').set({
        'Candidate ID': 'NP-CAN-000045',
        'HR Email': 'hr1@novapulse.co.in',
        'Record Status': 'Active'
      })
    );
    await assertFails(
      hr1Db.doc('candidates/NP-CAN-000046').set({
        'Candidate ID': 'NP-CAN-000046',
        'HR Email': 'hr2@novapulse.co.in',
        'Record Status': 'Active'
      })
    );
    await assertSucceeds(hr1Db.doc('candidates/NP-CAN-000043').update({ Remarks: 'Called today' }));
    await assertFails(hr1Db.doc('candidates/NP-CAN-000044').update({ Remarks: 'Unauthorized' }));
  });

  it('keeps audits append-only with required fields', async () => {
    const hr1Db = testEnv.authenticatedContext('hr1', { email: 'hr1@novapulse.co.in' }).firestore();
    const superDb = testEnv.authenticatedContext('superadmin', { email: 'superadmin@novapulse.co.in' }).firestore();

    await assertSucceeds(
      hr1Db.doc('audits/AUD-002').set({
        Action: 'IMPORT',
        'Candidate ID': 'NP-CAN-000043',
        'Updated By': 'hr1@novapulse.co.in'
      })
    );
    await assertFails(hr1Db.doc('audits/AUD-003').set({ 'Candidate ID': 'NP-CAN-000043' }));
    await assertFails(superDb.doc('audits/AUD-001').update({ Action: 'TAMPERED' }));
    await assertFails(superDb.doc('audits/AUD-001').delete());
  });
});
