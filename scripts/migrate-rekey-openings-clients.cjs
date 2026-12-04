/**
 * NovaPulse CRM - One-Time Migration: Re-key Non-Sequential Openings & Clients IDs
 *
 * Renumbers random/timestamp suffix IDs (e.g., OP-5759 -> OP-016, CL-3237 -> CL-022)
 * cleanly to sequential IDs while updating all references across:
 *   - openings, clients, counters/openings, counters/clients, config/counters
 *   - candidates (Opening ID / openingId / clientId)
 *   - interviews (clientId / openingId)
 *   - joinings (clientId)
 *   - leads (clientId / openingId)
 *
 * Strictly DRY-RUN by default. Ask for user approval before running with --live --apply.
 *
 * Usage:
 *   node scripts/migrate-rekey-openings-clients.cjs                 # Local dry-run inspection
 *   node scripts/migrate-rekey-openings-clients.cjs --live          # Live Firestore dry-run preview
 *   node scripts/migrate-rekey-openings-clients.cjs --live --apply  # Apply re-key + update refs
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');

function buildRekeyPlan(openings = [], clients = []) {
  const opSeqNums = [];
  const opNonSeq = [];
  for (const op of openings) {
    const id = String(op['Opening ID'] || op.id || '').trim();
    const m = /^OP-(\d+)$/i.exec(id);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n < 1000) opSeqNums.push(n);
      else opNonSeq.push({ id, doc: op });
    }
  }

  let nextOpNum = Math.max(0, ...opSeqNums);
  const openingMap = {};
  for (const item of opNonSeq) {
    nextOpNum++;
    openingMap[item.id] = `OP-${String(nextOpNum).padStart(3, '0')}`;
  }

  const clSeqNums = [];
  const clNonSeq = [];
  for (const cl of clients) {
    const id = String(cl.clientId || cl.id || '').trim();
    const m = /^CL-(\d+)$/i.exec(id);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n < 1000) clSeqNums.push(n);
      else clNonSeq.push({ id, doc: cl });
    }
  }

  let nextClNum = Math.max(0, ...clSeqNums);
  const clientMap = {};
  for (const item of clNonSeq) {
    nextClNum++;
    clientMap[item.id] = `CL-${String(nextClNum).padStart(3, '0')}`;
  }

  return {
    openingMap,
    clientMap,
    highestOpeningNum: nextOpNum,
    highestClientNum: nextClNum
  };
}

async function loadData(useLive) {
  if (!useLive) {
    if (!fs.existsSync(DATA_FILE)) throw new Error(`Missing ${DATA_FILE}`);
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      openings: raw.openings || [],
      clients: raw.clients || [],
      candidates: raw.candidates || [],
      interviews: raw.interviews || [],
      joinings: raw.joinings || [],
      leads: raw.leads || [],
      helper: null
    };
  }

  const helper = require('./firebase-admin-helper.cjs');
  const email = process.env.FIREBASE_ADMIN_EMAIL || '';
  const password = process.env.FIREBASE_ADMIN_PASSWORD || '';
  if (email && password) {
    await helper.signInWithEmailAndPassword(helper.auth, email, password);
    console.log(`[Auth] Signed in as ${email}`);
  }

  const [opSnap, clSnap, candSnap, ivSnap, jnSnap, ldSnap] = await Promise.all([
    helper.getDocs(helper.collection(helper.db, 'openings')),
    helper.getDocs(helper.collection(helper.db, 'clients')),
    helper.getDocs(helper.collection(helper.db, 'candidates')),
    helper.getDocs(helper.collection(helper.db, 'interviews')),
    helper.getDocs(helper.collection(helper.db, 'joinings')),
    helper.getDocs(helper.collection(helper.db, 'leads'))
  ]);

  const toList = (snap, idKey) => {
    const out = [];
    snap.forEach((d) => out.push({ ...d.data(), _docId: d.id, ...(idKey && !d.data()[idKey] ? { [idKey]: d.id } : {}) }));
    return out;
  };

  return {
    openings: toList(opSnap, 'Opening ID'),
    clients: toList(clSnap, 'clientId'),
    candidates: toList(candSnap, 'Candidate ID'),
    interviews: toList(ivSnap, 'interviewId'),
    joinings: toList(jnSnap, 'candidateId'),
    leads: toList(ldSnap, 'Lead ID'),
    helper
  };
}

async function main() {
  const args = process.argv.slice(2);
  const useLive = args.includes('--live');
  const isApply = args.includes('--apply');

  if (isApply && !useLive) {
    console.error('[ERROR] Refusing --apply without --live.');
    process.exit(1);
  }

  console.log('====================================================');
  console.log(' NovaPulse CRM - Opening & Client ID Re-Key Migration');
  console.log(` Source: ${useLive ? 'LIVE Cloud Firestore' : 'Local masterMigrationData.json'}`);
  console.log(` Mode:   ${isApply ? 'APPLY' : 'DRY-RUN (read-only preview)'}`);
  console.log('====================================================\n');

  const data = await loadData(useLive);
  const plan = buildRekeyPlan(data.openings, data.clients);

  console.log('Opening ID re-key map:', Object.keys(plan.openingMap).length ? plan.openingMap : '(none >= OP-1000 found)');
  console.log('Client ID re-key map: ', Object.keys(plan.clientMap).length ? plan.clientMap : '(none >= CL-1000 found)');
  console.log(`Target Counters: OP-${String(plan.highestOpeningNum).padStart(3, '0')}, CL-${String(plan.highestClientNum).padStart(3, '0')}`);

  const refUpdates = [];
  for (const op of data.openings) {
    const docId = op._docId || op['Opening ID'];
    if (op.clientId && plan.clientMap[op.clientId]) {
      refUpdates.push({ col: 'openings', id: docId, patch: { clientId: plan.clientMap[op.clientId] } });
    }
  }
  for (const c of data.candidates) {
    const docId = c._docId || c['Candidate ID'];
    const patch = {};
    if (c.clientId && plan.clientMap[c.clientId]) patch.clientId = plan.clientMap[c.clientId];
    const opRef = c['Opening ID'] || c.openingId;
    if (opRef && plan.openingMap[opRef]) {
      patch['Opening ID'] = plan.openingMap[opRef];
      patch.openingId = plan.openingMap[opRef];
    }
    if (Object.keys(patch).length) refUpdates.push({ col: 'candidates', id: docId, patch });
  }
  for (const iv of data.interviews) {
    const docId = iv._docId || iv.interviewId;
    const patch = {};
    if (iv.clientId && plan.clientMap[iv.clientId]) patch.clientId = plan.clientMap[iv.clientId];
    if (iv.openingId && plan.openingMap[iv.openingId]) patch.openingId = plan.openingMap[iv.openingId];
    if (Object.keys(patch).length) refUpdates.push({ col: 'interviews', id: docId, patch });
  }
  for (const jn of data.joinings) {
    const docId = jn._docId || jn.candidateId;
    if (jn.clientId && plan.clientMap[jn.clientId]) {
      refUpdates.push({ col: 'joinings', id: docId, patch: { clientId: plan.clientMap[jn.clientId] } });
    }
  }
  for (const ld of data.leads) {
    const docId = ld._docId || ld['Lead ID'];
    const patch = {};
    if (ld.clientId && plan.clientMap[ld.clientId]) patch.clientId = plan.clientMap[ld.clientId];
    if (ld.openingId && plan.openingMap[ld.openingId]) patch.openingId = plan.openingMap[ld.openingId];
    if (Object.keys(patch).length) refUpdates.push({ col: 'leads', id: docId, patch });
  }

  console.log(`Referential updates across collections: ${refUpdates.length}`);
  if (refUpdates.length) console.table(refUpdates.slice(0, 15));

  if (!isApply) {
    console.log('\n[DRY-RUN COMPLETE] 0 Firestore documents modified.');
    return;
  }

  const { db, doc, setDoc } = data.helper;

  for (const [oldId, newId] of Object.entries(plan.clientMap)) {
    const oldDoc = data.clients.find((c) => (c._docId || c.clientId) === oldId);
    if (!oldDoc) continue;
    const { _docId, ...payload } = oldDoc;
    await setDoc(doc(db, 'clients', newId), { ...payload, clientId: newId, migratedFromId: oldId }, { merge: true });
    await setDoc(doc(db, 'clients', oldId), { status: 'Archived', migratedToId: newId }, { merge: true });
  }

  for (const [oldId, newId] of Object.entries(plan.openingMap)) {
    const oldDoc = data.openings.find((o) => (o._docId || o['Opening ID']) === oldId);
    if (!oldDoc) continue;
    const { _docId, ...payload } = oldDoc;
    const mappedClientId = payload.clientId && plan.clientMap[payload.clientId] ? plan.clientMap[payload.clientId] : payload.clientId;
    await setDoc(
      doc(db, 'openings', newId),
      { ...payload, ...(mappedClientId ? { clientId: mappedClientId } : {}), 'Opening ID': newId, migratedFromId: oldId },
      { merge: true }
    );
    await setDoc(doc(db, 'openings', oldId), { Status: 'closed', migratedToId: newId }, { merge: true });
  }

  for (const upd of refUpdates) {
    await setDoc(doc(db, upd.col, upd.id), upd.patch, { merge: true });
  }

  await setDoc(doc(db, 'counters', 'openings'), { lastNum: plan.highestOpeningNum, nextId: `OP-${String(plan.highestOpeningNum + 1).padStart(3, '0')}` }, { merge: true });
  await setDoc(doc(db, 'counters', 'clients'), { lastNum: plan.highestClientNum, nextId: `CL-${String(plan.highestClientNum + 1).padStart(3, '0')}` }, { merge: true });
  await setDoc(doc(db, 'config', 'counters'), { lastOpeningNum: plan.highestOpeningNum, lastClientNum: plan.highestClientNum }, { merge: true });

  console.log('\n[SUCCESS] Completed re-key migration safely (archived legacy stubs without hard deletion).');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  });
}

module.exports = { main, buildRekeyPlan };
