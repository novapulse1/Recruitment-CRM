/**
 * NovaPulse CRM - Audit & Repair Script: Duplicates & Test Records
 *
 * Audits:
 *   1. (P0 #2) Duplicate Candidate IDs across candidates, joinings, and interviews (e.g. NP-CAN-001054)
 *   2. (P0 #3) Duplicate HR Registry records & User accounts (merges counts & prefers UID user docs)
 *   3. (P1 #20) Test records in production (flags NP-CAN-001159, NP-CAN-001160 with isTest: true)
 *
 * DRY-RUN by default. Makes ZERO Firestore modifications unless --apply is passed.
 * Usage:
 *   node scripts/audit-and-repair-duplicates.cjs [--live]
 *   node scripts/audit-and-repair-duplicates.cjs --live --apply
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');

async function loadDataset(useLive) {
  if (useLive) {
    const helper = require('./firebase-admin-helper.cjs');
    const { db, auth, collection, getDocs, signInWithEmailAndPassword } = helper;
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (email && password) {
      await signInWithEmailAndPassword(auth, email, password);
    } else {
      console.warn('[Live Mode] Set ADMIN_EMAIL and ADMIN_PASSWORD env vars to authenticate Firestore reads/writes.');
    }

    const fetchCol = async (name) => {
      const snap = await getDocs(collection(db, name));
      return snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
    };

    return {
      source: 'Cloud Firestore (live)',
      helper,
      candidates: await fetchCol('candidates'),
      joinings: await fetchCol('joinings'),
      interviews: await fetchCol('interviews'),
      hrs: await fetchCol('hrs'),
      users: await fetchCol('users')
    };
  }

  if (!fs.existsSync(DATA_FILE)) {
    throw new Error(`Snapshot not found at ${DATA_FILE}. Pass --live with ADMIN_EMAIL/ADMIN_PASSWORD to read Firestore.`);
  }
  const master = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  return {
    source: `Local snapshot (${DATA_FILE})`,
    helper: null,
    candidates: master.candidates || [],
    joinings: master.joinings || [],
    interviews: master.interviews || [],
    hrs: master.hrs || [],
    users: master.users || []
  };
}

function parseNumericId(idStr) {
  const m = /NP-CAN-(\d+)/i.exec(String(idStr || ''));
  return m ? parseInt(m[1], 10) : 0;
}

async function main() {
  const isApply = process.argv.includes('--apply');
  const useLive = process.argv.includes('--live');

  console.log('==================================================================');
  console.log(' NovaPulse CRM - Duplicate ID, HR/User & Test Data Audit');
  console.log(` Mode: ${isApply ? 'APPLY (writing changes to Firestore)' : 'DRY-RUN (read-only preview)'}`);
  console.log('==================================================================\n');

  const data = await loadDataset(useLive);
  console.log(`[Source] ${data.source}`);
  console.log(
    `Counts -> Candidates: ${data.candidates.length}, Joinings: ${data.joinings.length}, Interviews: ${data.interviews.length}, HRs: ${data.hrs.length}, Users: ${data.users.length}\n`
  );

  // 1. P0 #2: Duplicate Candidate IDs
  const candById = new Map();
  let maxCandNum = 1158;
  for (const c of data.candidates) {
    const id = String(c['Candidate ID'] || '').trim();
    const num = parseNumericId(id);
    if (num > maxCandNum) maxCandNum = num;
    if (!id) continue;
    const arr = candById.get(id) || [];
    arr.push(c);
    candById.set(id, arr);
  }

  const joiningById = new Map();
  for (const j of data.joinings) {
    const id = String(j.candidateId || '').trim();
    const num = parseNumericId(id);
    if (num > maxCandNum) maxCandNum = num;
    if (!id) continue;
    const arr = joiningById.get(id) || [];
    arr.push(j);
    joiningById.set(id, arr);
  }

  const dupCandidates = [];
  for (const [id, list] of candById.entries()) {
    if (list.length > 1) {
      for (let i = 1; i < list.length; i++) {
        maxCandNum++;
        const nextId = `NP-CAN-${String(maxCandNum).padStart(6, '0')}`;
        dupCandidates.push({
          collection: 'candidates',
          docId: list[i]._docId || id,
          duplicateCandidateId: id,
          candidateName: list[i]['Candidate Name'],
          clientName: list[i]['Client Name'],
          proposedNewId: nextId
        });
      }
    }
  }

  for (const [id, list] of joiningById.entries()) {
    if (list.length > 1) {
      for (let i = 1; i < list.length; i++) {
        maxCandNum++;
        const nextId = `NP-CAN-${String(maxCandNum).padStart(6, '0')}`;
        dupCandidates.push({
          collection: 'joinings',
          docId: list[i]._docId || id,
          duplicateCandidateId: id,
          candidateName: list[i].candidateName,
          clientName: list[i].clientName,
          proposedNewId: nextId
        });
      }
    }
  }

  console.log(`--- [P0 #2] Duplicate Candidate IDs found: ${dupCandidates.length} ---`);
  if (dupCandidates.length > 0) console.table(dupCandidates);

  // 2. P0 #3: Duplicate HR Registry docs
  const hrGroups = new Map();
  for (const hr of data.hrs) {
    const email = String(hr['HR Email'] || '').trim().toLowerCase();
    if (!email) continue;
    const list = hrGroups.get(email) || [];
    list.push(hr);
    hrGroups.set(email, list);
  }
  const dupHRs = [];
  for (const [email, list] of hrGroups.entries()) {
    if (list.length > 1) {
      const canonical = list.find((h) => String(h['HR ID'] || '').startsWith('NP-HR-')) || list[0];
      const duplicates = list.filter((h) => h !== canonical);
      const liveAssigned = data.candidates.filter(
        (c) => String(c['HR Email'] || '').trim().toLowerCase() === email
      ).length;
      dupHRs.push({
        email,
        keepDocId: canonical._docId || canonical['HR ID'],
        keepHrId: canonical['HR ID'],
        removeDocIds: duplicates.map((d) => d._docId || d['HR ID']).join(', '),
        liveAssignedCount: liveAssigned
      });
    }
  }
  console.log(`\n--- [P0 #3a] Duplicate HR Registry accounts: ${dupHRs.length} ---`);
  if (dupHRs.length > 0) console.table(dupHRs);

  // 3. P0 #3: Duplicate User docs
  const userGroups = new Map();
  for (const u of data.users) {
    const email = String(u.email || '').trim().toLowerCase();
    if (!email) continue;
    const list = userGroups.get(email) || [];
    list.push(u);
    userGroups.set(email, list);
  }
  const dupUsers = [];
  for (const [email, list] of userGroups.entries()) {
    if (list.length > 1) {
      const canonical = list.find((u) => u.uid && u._docId === u.uid) || list.find((u) => u.last_login) || list[0];
      const duplicates = list.filter((u) => u !== canonical);
      dupUsers.push({
        email,
        keepDocId: canonical._docId || canonical.uid || canonical.user_id,
        role: canonical.role,
        removeDocIds: duplicates.map((d) => d._docId || d.user_id).join(', ')
      });
    }
  }
  console.log(`\n--- [P0 #3b] Duplicate User accounts: ${dupUsers.length} ---`);
  if (dupUsers.length > 0) console.table(dupUsers);

  // 4. P1 #20: Test records
  const testRecords = data.candidates
    .filter((c) => {
      const id = String(c['Candidate ID'] || '');
      const name = String(c['Candidate Name'] || '').toLowerCase();
      return (
        id === 'NP-CAN-001159' ||
        id === 'NP-CAN-001160' ||
        name.includes('e2e calling test') ||
        name === 'test mama'
      );
    })
    .map((c) => ({
      candidateId: c['Candidate ID'],
      candidateName: c['Candidate Name'],
      isTestCurrently: Boolean(c.isTest),
      proposedAction: 'Set isTest: true (exclude from metrics)'
    }));

  console.log(`\n--- [P1 #20] Test candidates to flag (isTest: true): ${testRecords.length} ---`);
  if (testRecords.length > 0) console.table(testRecords);

  if (!isApply) {
    console.log('\n[DRY-RUN COMPLETE] 0 Firestore records modified.');
    console.log('Review output above. To apply changes to live Firestore, run:');
    console.log('  ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/audit-and-repair-duplicates.cjs --live --apply\n');
    return;
  }

  if (!useLive || !data.helper) {
    console.error('[ERROR] --apply requires --live so changes write directly to Cloud Firestore.');
    process.exit(1);
  }

  const { db, doc, setDoc } = data.helper;
  const { deleteDoc } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore'));

  for (const item of dupCandidates) {
    if (item.collection === 'candidates') {
      const existing = data.candidates.find((c) => (c._docId || c['Candidate ID']) === item.docId);
      if (existing) {
        const clean = { ...existing, 'Candidate ID': item.proposedNewId };
        delete clean._docId;
        await setDoc(doc(db, 'candidates', item.proposedNewId), clean);
        if (item.docId !== item.proposedNewId) {
          await deleteDoc(doc(db, 'candidates', item.docId));
        }
      }
    } else if (item.collection === 'joinings') {
      const existing = data.joinings.find((j) => (j._docId || j.candidateId) === item.docId);
      if (existing) {
        const clean = { ...existing, candidateId: item.proposedNewId };
        delete clean._docId;
        await setDoc(doc(db, 'joinings', item.proposedNewId), clean);
        if (item.docId !== item.proposedNewId) {
          await deleteDoc(doc(db, 'joinings', item.docId));
        }
      }
    }
  }

  for (const hr of dupHRs) {
    await setDoc(
      doc(db, 'hrs', hr.keepDocId),
      { 'Assigned Candidate Count': String(hr.liveAssignedCount) },
      { merge: true }
    );
    for (const rmId of hr.removeDocIds.split(', ').filter(Boolean)) {
      await deleteDoc(doc(db, 'hrs', rmId));
    }
  }

  for (const u of dupUsers) {
    for (const rmId of u.removeDocIds.split(', ').filter(Boolean)) {
      await deleteDoc(doc(db, 'users', rmId));
    }
  }

  for (const t of testRecords) {
    await setDoc(doc(db, 'candidates', t.candidateId), { isTest: true }, { merge: true });
  }

  await setDoc(
    doc(db, 'config', 'counters'),
    {
      lastCandidateNum: maxCandNum,
      nextCandidateId: `NP-CAN-${String(maxCandNum + 1).padStart(6, '0')}`
    },
    { merge: true }
  );

  console.log('\n[APPLY COMPLETE] Duplicate cleanup, counter alignment, and test flagging applied.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  });
}

module.exports = { main };
