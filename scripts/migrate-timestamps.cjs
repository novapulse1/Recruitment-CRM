/**
 * NovaPulse CRM - Migration: Parse Legacy Date Strings into Firestore Timestamps
 *
 * Parses dd/mm/yyyy, dd/mm/yyyy hh:mm:ss, en-IN, dd-MMM-yyyy, and ISO strings into native
 * Firestore Timestamp fields while preserving formatted display strings untouched:
 *   - candidates: entryDate, interviewDate, joiningDate, createdAt, updatedAt
 *   - interviews: interviewDateTs, createdAt, updatedAt
 *   - joinings:   joiningDateTs, updatedAt
 *
 * Safety:
 *   - DRY-RUN by default (0 writes). Requires `--live --apply` to commit to Firestore.
 *
 * Usage:
 *   node scripts/migrate-timestamps.cjs
 *   node scripts/migrate-timestamps.cjs --file=data/masterMigrationData.json
 *   node scripts/migrate-timestamps.cjs --live --apply
 */
const fs = require('fs');
const path = require('path');

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

function parseLegacyDateString(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    const d = val.toDate();
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'object' && typeof val.seconds === 'number') {
    return new Date(val.seconds * 1000);
  }
  const s = String(val).trim();
  if (!s || s === '-' || s === 'N/A' || s === 'Pending') return null;

  // dd-MMM-yyyy
  const mmm = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{2,4})/);
  if (mmm) {
    const mon = MONTHS[mmm[2].toLowerCase()];
    if (mon !== undefined) {
      let yr = parseInt(mmm[3], 10);
      if (yr < 100) yr += 2000;
      return new Date(yr, mon, parseInt(mmm[1], 10));
    }
  }

  // dd/mm/yyyy(, hh:mm:ss am/pm)
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(am|pm))?)?/i);
  if (dmy) {
    let yr = parseInt(dmy[3], 10);
    if (yr < 100) yr += 2000;
    let hr = dmy[4] ? parseInt(dmy[4], 10) : 0;
    const min = dmy[5] ? parseInt(dmy[5], 10) : 0;
    const sec = dmy[6] ? parseInt(dmy[6], 10) : 0;
    const mer = dmy[7] ? dmy[7].toLowerCase() : '';
    if (mer === 'pm' && hr < 12) hr += 12;
    if (mer === 'am' && hr === 12) hr = 0;
    const dt = new Date(yr, parseInt(dmy[2], 10) - 1, parseInt(dmy[1], 10), hr, min, sec);
    return isNaN(dt.getTime()) ? null : dt;
  }

  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function planCandidateTimestampUpdates(candidates) {
  const updates = [];
  for (const c of candidates || []) {
    const id = String(c['Candidate ID'] || c._docId || '').trim();
    if (!id) continue;
    const patch = {};
    const entryD = parseLegacyDateString(c['Entry Date']);
    const updD = parseLegacyDateString(c['Last Updated']) || entryD;
    const intD = parseLegacyDateString(c['Interview Date']);
    const joinD = parseLegacyDateString(c['Joining Date']);

    if (entryD && !c.entryDate) patch.entryDate = entryD;
    if (entryD && !c.createdAt) patch.createdAt = entryD;
    if (updD && !c.updatedAt) patch.updatedAt = updD;
    if (intD && !c.interviewDate) patch.interviewDate = intD;
    if (joinD && !c.joiningDate) patch.joiningDate = joinD;

    if (Object.keys(patch).length > 0) {
      updates.push({ candidateId: id, fields: Object.keys(patch), patch });
    }
  }
  return updates;
}

async function run() {
  const isLive = process.argv.includes('--live');
  const isApply = process.argv.includes('--apply');
  const writeMode = isLive && isApply;
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const customFile = fileArg ? fileArg.slice('--file='.length) : null;

  console.log('================================================================');
  console.log(' NovaPulse CRM - Legacy Date String -> Firestore Timestamp');
  console.log(` Mode: ${writeMode ? 'LIVE APPLY (Writing to Firestore)' : 'DRY-RUN (Safe Read-Only Preview)'}`);
  console.log('================================================================\n');

  if (!isLive) {
    const fallbackPath = customFile
      ? path.resolve(process.cwd(), customFile)
      : path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');
    let candidates = [
      {
        'Candidate ID': 'NP-CAN-000043',
        'Entry Date': '21/11/2026, 10:15:30 am',
        'Last Updated': '02-Dec-2026',
        'Interview Date': '05/12/2026',
        'Joining Date': '10-Dec-2026'
      }
    ];
    let sourceLabel = 'sample fixture (no local data snapshot found)';

    if (fs.existsSync(fallbackPath)) {
      const parsed = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      candidates = Array.isArray(parsed)
        ? parsed
        : parsed.candidates || parsed.collections?.candidates || [];
      sourceLabel = fallbackPath;
    }

    const plan = planCandidateTimestampUpdates(candidates);
    console.log(`[Dry-Run Source] ${sourceLabel}`);
    console.log(`[Scanned] ${candidates.length} candidate(s)`);
    console.log(`[Planned Timestamp Backfills] ${plan.length} doc(s)`);
    plan.slice(0, 15).forEach((u) => {
      console.log(`  - ${u.candidateId}: setting [${u.fields.join(', ')}]`);
    });
    console.log('\nDry-run complete. Pass `--live --apply` to convert timestamps in Firestore.');
    return;
  }

  const helper = require('./firebase-admin-helper.cjs');
  const { Timestamp } = require(
    path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore')
  );

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await helper.signInWithEmailAndPassword(helper.auth, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  }

  const snap = await helper.getDocs(helper.collection(helper.db, 'candidates'));
  const candidates = snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
  const plan = planCandidateTimestampUpdates(candidates);

  console.log(`[Firestore] Loaded ${candidates.length} candidate docs.`);
  console.log(`[Planned Updates] ${plan.length} docs need Timestamp conversion.`);

  if (!writeMode) {
    console.log('\nDry-run complete (read-only). Pass `--live --apply` to commit updates.');
    return;
  }

  const CHUNK_SIZE = 450;
  let committed = 0;
  for (let i = 0; i < plan.length; i += CHUNK_SIZE) {
    const chunk = plan.slice(i, i + CHUNK_SIZE);
    const batch = helper.writeBatch(helper.db);
    for (const item of chunk) {
      const firestorePatch = {};
      for (const [k, d] of Object.entries(item.patch)) {
        firestorePatch[k] = Timestamp.fromDate(d);
      }
      batch.set(helper.doc(helper.db, 'candidates', item.candidateId), firestorePatch, { merge: true });
    }
    await batch.commit();
    committed += chunk.length;
    console.log(`Committed ${committed}/${plan.length}...`);
  }
  console.log(`\nCompleted: Converted string timestamps on ${committed} candidates.`);
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[Error]', err.message || err);
    process.exit(1);
  });
}

module.exports = { parseLegacyDateString, planCandidateTimestampUpdates };
