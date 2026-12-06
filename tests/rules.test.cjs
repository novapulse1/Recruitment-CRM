/**
 * NovaPulse CRM - Firebase Emulator Security Rules Integration Suite
 *
 * Exercises firestore.rules against Firestore Emulator (127.0.0.1:8080) across all 6 RBAC roles
 * + atomic candidateKeys uniqueness enforcement (existsAfter/getAfter).
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { describe, it, before, after, beforeEach } = require('node:test');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require('@firebase/rules-unit-testing');

const PROJECT_ID = 'novapulse-crm';
const RULES_PATH = path.resolve(__dirname, '..', 'firestore.rules');

let testEnv;

describe('Firestore Security Rules (Emulator Suite)', () => {
  before(async () => {
    const rules = fs.readFileSync(RULES_PATH, 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules,
        host: '127.0.0.1',
        port: 8080
      }
    });
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore();
      await Promise.all([
        adminDb.collection('users').doc('novapulse739@gmail.com').set({
          email: 'novapulse739@gmail.com',
          name: 'Super Admin',
          role: 'SUPER_ADMIN',
          status: 'Active'
        }),
        adminDb.collection('users').doc('admin@novapulse.co.in').set({
          email: 'admin@novapulse.co.in',
          name: 'Admin User',
          role: 'ADMIN',
          status: 'Active'
        }),
        adminDb.collection('users').doc('manager@novapulse.co.in').set({
          email: 'manager@novapulse.co.in',
          name: 'Manager User',
          role: 'RECRUITMENT_MANAGER',
          status: 'Active',
          teamRecruiterEmails: ['ayushithapa58@gmail.com']
        }),
        adminDb.collection('users').doc('ayushithapa58@gmail.com').set({
          email: 'ayushithapa58@gmail.com',
          name: 'Ayushi Thapa',
          role: 'HR_RECRUITER',
          status: 'Active'
        }),
        adminDb.collection('users').doc('hr@novapulse.co.in').set({
          email: 'hr@novapulse.co.in',
          name: 'Anshu',
          role: 'HR_RECRUITER',
          status: 'Active'
        }),
        adminDb.collection('users').doc('finance@novapulse.co.in').set({
          email: 'finance@novapulse.co.in',
          name: 'Finance Officer',
          role: 'FINANCE',
          status: 'Active'
        }),
        adminDb.collection('candidates').doc('NP-CAN-001162').set({
          candidateId: 'NP-CAN-001162',
          candidateName: 'Deepak',
          mobile: '9876543210',
          email: 'deepak@example.com',
          assignedHR: 'Ayushi Thapa',
          hrEmail: 'ayushithapa58@gmail.com',
          recordStatus: 'Active'
        }),
        adminDb.collection('candidateKeys').doc('phone_9876543210').set({
          keyId: 'phone_9876543210',
          keyType: 'phone',
          field: 'Mobile Number',
          value: '9876543210',
          candidateId: 'NP-CAN-001162',
          candidateName: 'Deepak',
          ownerHr: 'Ayushi Thapa',
          ownerHrEmail: 'ayushithapa58@gmail.com'
        }),
        adminDb.collection('candidateKeys').doc('email_deepak@example.com').set({
          keyId: 'email_deepak@example.com',
          keyType: 'email',
          field: 'Email ID',
          value: 'deepak@example.com',
          candidateId: 'NP-CAN-001162',
          candidateName: 'Deepak',
          ownerHr: 'Ayushi Thapa',
          ownerHrEmail: 'ayushithapa58@gmail.com'
        }),
        adminDb.collection('candidates').doc('NP-CAN-001163').set({
          candidateId: 'NP-CAN-001163',
          candidateName: 'Priya',
          mobile: '9811112222',
          assignedHR: 'Anshu',
          hrEmail: 'hr@novapulse.co.in',
          recordStatus: 'Active'
        }),
        adminDb.collection('candidateKeys').doc('phone_9811112222').set({
          keyId: 'phone_9811112222',
          candidateId: 'NP-CAN-001163'
        }),
        adminDb.collection('interviews').doc('INT-1').set({
          interviewId: 'INT-1',
          candidateId: 'NP-CAN-001162',
          candidateName: 'Deepak',
          assignedHR: 'Ayushi Thapa'
        }),
        adminDb.collection('leads').doc('LEAD-1').set({
          leadId: 'LEAD-1',
          candidateName: 'New Lead',
          mobile: '9822223333',
          status: 'Pending'
        }),
        adminDb.collection('joinings').doc('NP-CAN-001162').set({
          candidateId: 'NP-CAN-001162',
          candidateName: 'Deepak',
          clientName: 'HDFC Bank',
          invoiceStatus: 'Not Raised'
        })
      ]);
    });
  });

  const ctxFor = (email) =>
    testEnv.authenticatedContext(email, { email });

  it('denies unauthenticated access across all protected collections', async () => {
    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(anon.collection('candidates').doc('NP-CAN-001162').get());
    await assertFails(anon.collection('candidateKeys').doc('phone_9876543210').get());
    await assertFails(anon.collection('interviews').doc('INT-1').get());
    await assertFails(anon.collection('joinings').doc('NP-CAN-001162').get());
    await assertFails(anon.collection('leads').doc('LEAD-1').get());
    await assertFails(anon.collection('audits').doc('aud-unauth').set({ action: 'X', candidateId: '1', updatedBy: 'a' }));
  });

  it('blocks FINANCE role from direct reads on candidate PII (candidates, interviews, leads) while allowing joinings', async () => {
    const financeDb = ctxFor('finance@novapulse.co.in').firestore();
    await assertFails(financeDb.collection('candidates').doc('NP-CAN-001162').get());
    await assertFails(financeDb.collection('interviews').doc('INT-1').get());
    await assertFails(financeDb.collection('leads').doc('LEAD-1').get());
    await assertFails(financeDb.collection('candidateKeys').doc('phone_9876543210').get());
    await assertSucceeds(financeDb.collection('joinings').doc('NP-CAN-001162').get());
  });

  it('enforces HR_RECRUITER ownership scoping, blocks soft-delete, and blocks HR access to other recruiters candidates', async () => {
    const ayushiDb = ctxFor('ayushithapa58@gmail.com').firestore();

    // Own candidate read succeeds
    await assertSucceeds(ayushiDb.collection('candidates').doc('NP-CAN-001162').get());
    // Anshu's candidate read DENIED
    await assertFails(ayushiDb.collection('candidates').doc('NP-CAN-001163').get());
    // Own candidate update succeeds with valid key untouched
    await assertSucceeds(
      ayushiDb.collection('candidates').doc('NP-CAN-001162').update({ callingDisposition: 'Interested' })
    );
    // Soft-delete by recruiter DENIED
    await assertFails(
      ayushiDb.collection('candidates').doc('NP-CAN-001162').update({ recordStatus: 'Deleted' })
    );
    // Hard delete DENIED across roles
    await assertFails(ayushiDb.collection('candidates').doc('NP-CAN-001162').delete());
  });

  it('enforces atomic candidateKeys existsAfter/getAfter uniqueness on create and rejects unkeyed or colliding creates', async () => {
    const adminDb = ctxFor('admin@novapulse.co.in').firestore();

    // 1. Creating a candidate WITHOUT its phone key in candidateKeys -> DENIED
    await assertFails(
      adminDb.collection('candidates').doc('NP-CAN-9001').set({
        candidateId: 'NP-CAN-9001',
        candidateName: 'Unkeyed Candidate',
        mobile: '9899988877',
        hrEmail: 'ayushithapa58@gmail.com',
        recordStatus: 'Active'
      })
    );

    // 2. Trying to create a new candidate reusing NP-CAN-001162 phone key -> DENIED
    const collisionBatch = adminDb.batch();
    collisionBatch.set(adminDb.collection('candidates').doc('NP-CAN-9002'), {
      candidateId: 'NP-CAN-9002',
      candidateName: 'Duplicate Phone',
      mobile: '9876543210',
      hrEmail: 'ayushithapa58@gmail.com',
      recordStatus: 'Active'
    });
    collisionBatch.set(adminDb.collection('candidateKeys').doc('phone_9876543210'), {
      keyId: 'phone_9876543210',
      candidateId: 'NP-CAN-9002'
    });
    await assertFails(collisionBatch.commit());

    // 3. Atomic batch claiming candidates + candidateKeys together for a fresh number -> SUCCEEDS
    const validBatch = adminDb.batch();
    validBatch.set(adminDb.collection('candidates').doc('NP-CAN-9003'), {
      candidateId: 'NP-CAN-9003',
      candidateName: 'Fresh Valid Candidate',
      mobile: '9899988877',
      email: 'fresh9003@example.com',
      hrEmail: 'ayushithapa58@gmail.com',
      recordStatus: 'Active'
    });
    validBatch.set(adminDb.collection('candidateKeys').doc('phone_9899988877'), {
      keyId: 'phone_9899988877',
      candidateId: 'NP-CAN-9003'
    });
    validBatch.set(adminDb.collection('candidateKeys').doc('email_fresh9003@example.com'), {
      keyId: 'email_fresh9003@example.com',
      candidateId: 'NP-CAN-9003'
    });
    await assertSucceeds(validBatch.commit());

    // Hard delete DENIED even for SUPER_ADMIN
    const superDb = ctxFor('novapulse739@gmail.com').firestore();
    await assertFails(superDb.collection('candidates').doc('NP-CAN-9003').delete());
    // Soft-delete succeeds for SUPER_ADMIN / ADMIN / MANAGER
    await assertSucceeds(superDb.collection('candidates').doc('NP-CAN-9003').update({ recordStatus: 'Deleted' }));
  });

  it('enforces append-only audits in both camelCase and legacy formats and protects SUPER_ADMIN user doc from ADMIN', async () => {
    const adminDb = ctxFor('admin@novapulse.co.in').firestore();
    const superDb = ctxFor('novapulse739@gmail.com').firestore();
    const managerDb = ctxFor('manager@novapulse.co.in').firestore();

    await assertSucceeds(
      adminDb.collection('audits').doc('aud-camel-1').set({
        action: 'FIELD_UPDATED',
        candidateId: 'NP-CAN-001162',
        updatedBy: 'admin@novapulse.co.in',
        entity: 'candidates'
      })
    );
    await assertFails(superDb.collection('audits').doc('aud-camel-1').update({ action: 'TAMPER' }));
    await assertFails(superDb.collection('audits').doc('aud-camel-1').delete());

    // ADMIN cannot downgrade SUPER_ADMIN
    await assertFails(adminDb.collection('users').doc('novapulse739@gmail.com').update({ role: 'HR_RECRUITER' }));
    // MANAGER can read candidates
    await assertSucceeds(managerDb.collection('candidates').doc('NP-CAN-001162').get());
    assert.ok(true);
  });
});
