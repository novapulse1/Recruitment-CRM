/**
 * NovaPulse CRM - One-Time Audit for DUPLICATE HOLD / Duplicate Of Records
 *
 * Read-only audit script that lists any candidates or leads carrying:
 *   - Pipeline Stage / pipelineStage === "DUPLICATE HOLD"
 *   - Non-empty Duplicate Of / duplicateOf
 *   - Leads with Request Type === "DUPLICATE_HOLD"
 *
 * Usage:
 *   node scripts/audit-duplicate-hold.cjs              # Dry-run on local seed/master JSON if present
 *   node scripts/audit-duplicate-hold.cjs --live       # Read-only scan of Firestore (or Emulator when FIRESTORE_EMULATOR_HOST set)
 */

const fs = require('fs');
const path = require('path');

async function loadFromFirestore() {
  const helper = require('./firebase-admin-helper.cjs');
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const { connectFirestoreEmulator } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore'));
    const [host, portStr] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    connectFirestoreEmulator(helper.db, host, Number(portStr) || 8080);
    if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      const { connectAuthEmulator } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'auth'));
      connectAuthEmulator(helper.auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`);
    }
  }
  const email = process.env.FIREBASE_ADMIN_EMAIL;
  const password = process.env.FIREBASE_ADMIN_PASSWORD;
  if (email && password) {
    await helper.signInWithEmailAndPassword(helper.auth, email, password);
  }
  const [candSnap, leadSnap] = await Promise.all([
    helper.getDocs(helper.collection(helper.db, 'candidates')),
    helper.getDocs(helper.collection(helper.db, 'leads'))
  ]);
  const candidates = [];
  candSnap.forEach((d) => candidates.push({ _docId: d.id, ...d.data() }));
  const leads = [];
  leadSnap.forEach((d) => leads.push({ _docId: d.id, ...d.data() }));
  return { source: process.env.FIRESTORE_EMULATOR_HOST ? `emulator:${process.env.FIRESTORE_EMULATOR_HOST}` : 'live-firestore', candidates, leads };
}

function loadFromLocalFile() {
  const dataFile = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');
  if (!fs.existsSync(dataFile)) {
    return { source: 'none (pass --live or set FIRESTORE_EMULATOR_HOST)', candidates: [], leads: [] };
  }
  const raw = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  return {
    source: 'data/masterMigrationData.json',
    candidates: Array.isArray(raw.candidates) ? raw.candidates : [],
    leads: Array.isArray(raw.leads) ? raw.leads : []
  };
}

async function main() {
  const useLive = process.argv.includes('--live') || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const dataset = useLive ? await loadFromFirestore() : loadFromLocalFile();

  console.log('=====================================================');
  console.log(' NovaPulse CRM - Audit DUPLICATE HOLD & Duplicate Of');
  console.log(` Source: ${dataset.source}`);
  console.log(` Scanned: ${dataset.candidates.length} candidates, ${dataset.leads.length} leads`);
  console.log('=====================================================\n');

  const flaggedCandidates = dataset.candidates.filter((c) => {
    const stage = String(c['Pipeline Stage'] || c.pipelineStage || '').trim().toUpperCase();
    const dupOf = String(c['Duplicate Of'] || c.duplicateOf || '').trim();
    return stage === 'DUPLICATE HOLD' || Boolean(dupOf);
  });

  const flaggedLeads = dataset.leads.filter((l) => {
    const reqType = String(l['Request Type'] || l.requestType || '').trim().toUpperCase();
    const dupOf = String(l['Duplicate Of'] || l.duplicateOf || '').trim();
    return reqType === 'DUPLICATE_HOLD' || Boolean(dupOf);
  });

  console.log(`Candidates with DUPLICATE HOLD / Duplicate Of: ${flaggedCandidates.length}`);
  flaggedCandidates.forEach((c) => {
    console.log(
      `  - ${c['Candidate ID'] || c.candidateId || c._docId} | Name: ${c['Candidate Name'] || c.candidateName || ''} | Stage: ${c['Pipeline Stage'] || c.pipelineStage || ''} | Duplicate Of: ${c['Duplicate Of'] || c.duplicateOf || ''} | Status: ${c['Record Status'] || c.recordStatus || 'Active'}`
    );
  });

  console.log(`\nLeads with DUPLICATE_HOLD / Duplicate Of: ${flaggedLeads.length}`);
  flaggedLeads.forEach((l) => {
    console.log(
      `  - ${l['Lead ID'] || l.leadId || l._docId} | Name: ${l['Candidate Name'] || l.candidateName || ''} | Request Type: ${l['Request Type'] || l.requestType || ''} | Duplicate Of: ${l['Duplicate Of'] || l.duplicateOf || ''} | Status: ${l.Status || l.status || ''}`
    );
  });

  if (flaggedCandidates.length === 0 && flaggedLeads.length === 0) {
    console.log('\nClean: 0 DUPLICATE HOLD candidates and 0 DUPLICATE_HOLD leads found.');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Audit script failed:', err);
  process.exit(1);
});
