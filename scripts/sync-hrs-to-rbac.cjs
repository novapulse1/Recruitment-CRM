/**
 * NovaPulse CRM - One-Time / On-Demand Sync: HR Registry -> RBAC `users` Collection
 *
 * Creates missing Firestore `users` documents for recruiters already present in `hrs`
 * (e.g., NP-HR-003 "Ayushi Thapa" / ayushithapa58@gmail.com) without touching any
 * existing user accounts.
 *
 * Created RBAC profile fields:
 *   - role: "HR_RECRUITER"
 *   - status: "Active"
 *   - must_change_password: true
 *   - dataScope: "Self Pipeline (<email>)"
 *
 * Safety:
 *   - DRY-RUN by default (0 writes). Pass `--live --apply` to commit to Firestore.
 *
 * Usage:
 *   node scripts/sync-hrs-to-rbac.cjs
 *   node scripts/sync-hrs-to-rbac.cjs --live
 *   node scripts/sync-hrs-to-rbac.cjs --live --apply
 */
const fs = require('fs');
const path = require('path');

function buildRecruiterRBACProfile(hr) {
  const email = String(hr['HR Email'] || hr.email || '').trim().toLowerCase();
  if (!email) return null;
  const hrId = String(hr['HR ID'] || hr.hrId || hr._docId || '').trim().toUpperCase();
  const name = String(hr['HR Name'] || hr.name || '').trim() || email.split('@')[0];
  const status = String(hr['Active Status'] || hr.status || 'Active').trim().toLowerCase() === 'inactive'
    ? 'Inactive'
    : 'Active';

  return {
    user_id: hrId || email.split('@')[0],
    email,
    name,
    role: 'HR_RECRUITER',
    status,
    dataScope: `Self Pipeline (${email})`,
    must_change_password: true,
    failed_attempts: 0,
    locked_until: '',
    last_login: '',
    hrId
  };
}

function planMissingRBACAccounts(hrs, existingUsers) {
  const existingEmails = new Set(
    (existingUsers || []).map((u) => String(u.email || u._docId || '').trim().toLowerCase()).filter(Boolean)
  );
  const toCreate = [];
  let skippedExisting = 0;

  for (const hr of hrs || []) {
    const profile = buildRecruiterRBACProfile(hr);
    if (!profile) continue;
    if (existingEmails.has(profile.email)) {
      skippedExisting++;
      continue;
    }
    existingEmails.add(profile.email);
    toCreate.push(profile);
  }
  return { toCreate, skippedExisting };
}

async function run() {
  const isLive = process.argv.includes('--live');
  const isApply = process.argv.includes('--apply');
  const writeMode = isLive && isApply;

  console.log('================================================================');
  console.log(' NovaPulse CRM - Sync Missing HR Registry Recruiters to RBAC');
  console.log(` Mode: ${writeMode ? 'LIVE APPLY (Writing missing users)' : 'DRY-RUN (Safe Read-Only Preview)'}`);
  console.log('================================================================\n');

  if (!isLive) {
    const sampleHrs = [
      { 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Active Status': 'Active' },
      { 'HR ID': 'NP-HR-002', 'HR Name': 'Jigyasha', 'HR Email': 'gjigyasa11@gmail.com', 'Active Status': 'Active' },
      { 'HR ID': 'NP-HR-003', 'HR Name': 'Ayushi Thapa', 'HR Email': 'ayushithapa58@gmail.com', 'Active Status': 'Active' }
    ];
    const sampleUsers = [
      { email: 'hr@novapulse.co.in' },
      { email: 'gjigyasa11@gmail.com' }
    ];
    const plan = planMissingRBACAccounts(sampleHrs, sampleUsers);
    console.log(`[Dry-Run Sample] Skipped existing: ${plan.skippedExisting}, Would create: ${plan.toCreate.length}`);
    plan.toCreate.forEach((u) => {
      console.log(`  - ${u.user_id} | ${u.name} <${u.email}> | ${u.role} | ${u.status} | must_change_password=${u.must_change_password} | ${u.dataScope}`);
    });
    console.log('\nDry-run complete. Use "Sync to RBAC" in Admin -> HR Registry or run with `--live --apply`.');
    return;
  }

  const helper = require('./firebase-admin-helper.cjs');
  const { serverTimestamp } = require(
    path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore')
  );

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await helper.signInWithEmailAndPassword(helper.auth, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  }

  const [hrSnap, userSnap] = await Promise.all([
    helper.getDocs(helper.collection(helper.db, 'hrs')),
    helper.getDocs(helper.collection(helper.db, 'users'))
  ]);

  const hrs = hrSnap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
  const existingUsers = userSnap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
  const plan = planMissingRBACAccounts(hrs, existingUsers);

  console.log(`[Firestore] Loaded ${hrs.length} HR doc(s), ${existingUsers.length} user doc(s).`);
  console.log(`[Skipped Existing] ${plan.skippedExisting} account(s) left untouched.`);
  console.log(`[Missing RBAC Accounts] ${plan.toCreate.length} to create:`);
  plan.toCreate.forEach((u) => {
    console.log(`  - ${u.user_id} | ${u.name} <${u.email}> | ${u.role} | ${u.status} | ${u.dataScope}`);
  });

  if (!writeMode || plan.toCreate.length === 0) {
    console.log('\nDry-run complete (no writes performed).');
    return;
  }

  const batch = helper.writeBatch(helper.db);
  for (const u of plan.toCreate) {
    batch.set(helper.doc(helper.db, 'users', u.email), {
      ...u,
      createdBy: process.env.ADMIN_EMAIL || 'cli_sync',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }
  await batch.commit();
  console.log(`\nCompleted: Created ${plan.toCreate.length} missing RBAC user account(s).`);
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[Error]', err.message || err);
    process.exit(1);
  });
}

module.exports = { buildRecruiterRBACProfile, planMissingRBACAccounts };
