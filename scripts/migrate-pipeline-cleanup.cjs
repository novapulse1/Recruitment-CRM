/**
 * NovaPulse CRM - One-Time Pipeline & Data Cleanup Migration
 *
 * Covers:
 *   1. Auto-set Connect Status = "Connect" for progressed candidates (Interested / Call Back /
 *      Not Interested / Interview / Selection / Joining).
 *   2. Auto-set Pipeline Stage = "Assigned – Not Called" when Assigned HR is present and stage
 *      is "Unassigned" (or empty).
 *   3. Normalize mixed `Last Updated` strings to consistent `DD-MMM-YYYY HH:mm` (IST).
 *   4. Backfill / normalize `rescheduleCount` on interview documents where missing.
 *   5. Flag test candidates (e.g. NP-CAN-002516 "Anshu Test") with `is_test: true` WITHOUT deleting data.
 *
 * Usage:
 *   node scripts/migrate-pipeline-cleanup.cjs                 # Dry-run on local master dataset
 *   node scripts/migrate-pipeline-cleanup.cjs --live          # Dry-run reading live Firestore (no writes)
 *   node scripts/migrate-pipeline-cleanup.cjs --live --apply  # Apply patches to live Firestore (requires auth)
 *
 * Optional env vars for --live:
 *   FIREBASE_ADMIN_EMAIL / FIREBASE_ADMIN_PASSWORD
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDateTimeIST(input) {
  if (input === null || input === undefined || input === '') return '';
  let d = null;
  if (input instanceof Date) {
    d = input;
  } else if (typeof input === 'number') {
    d = new Date(input);
  } else {
    const s = String(input).trim();
    if (!s || s === '-' || s.toLowerCase() === 'n/a') return '';
    // Already DD-MMM-YYYY HH:mm
    if (/^\d{2}-[A-Za-z]{3}-\d{4}\s+\d{2}:\d{2}$/.test(s)) return s;
    // dd/mm/yyyy[, HH:mm[:ss]]
    const enGbMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (enGbMatch) {
      const day = Number(enGbMatch[1]);
      const month = Number(enGbMatch[2]) - 1;
      const year = Number(enGbMatch[3]);
      const hh = Number(enGbMatch[4] || 0);
      const mm = Number(enGbMatch[5] || 0);
      const ss = Number(enGbMatch[6] || 0);
      // Treat dd/mm/yyyy, HH:mm strings saved by CRM in IST as IST wall time
      const utcMs = Date.UTC(year, month, day, hh, mm, ss) - 330 * 60 * 1000;
      d = new Date(utcMs);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const [y, m, day] = s.split('-').map(Number);
      d = new Date(Date.UTC(y, m - 1, day, 0, 0, 0) - 330 * 60 * 1000);
    } else {
      const parsed = new Date(s);
      if (!isNaN(parsed.getTime())) d = parsed;
    }
  }
  if (!d || isNaN(d.getTime())) return String(input);
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  const day = String(ist.getUTCDate()).padStart(2, '0');
  const mon = MONTHS[ist.getUTCMonth()];
  const year = ist.getUTCFullYear();
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${day}-${mon}-${year} ${hh}:${mm}`;
}

function shouldAutoConnect(c) {
  const disp = String(c['Calling Disposition'] || '').trim().toLowerCase();
  const sub = String(c['Sub-Disposition'] || '').trim().toLowerCase();
  const stage = String(c['Pipeline Stage'] || '').trim().toLowerCase();
  const ivStatus = String(c['Interview Status'] || '').trim().toLowerCase();
  const selStatus = String(c['Selection Status'] || '').trim().toLowerCase();
  const joinStatus = String(c['Joining Status'] || '').trim().toLowerCase();

  if (
    disp === 'interested' ||
    disp === 'call back' ||
    disp === 'callback' ||
    disp === 'not interested' ||
    sub === 'interested' ||
    sub === 'callback' ||
    sub === 'call back' ||
    sub === 'interview schedule'
  ) {
    return true;
  }

  if (
    stage === 'interested' ||
    stage === 'interview scheduled' ||
    stage === 'interview attended' ||
    stage === 'selected' ||
    stage === 'offered' ||
    stage === 'joined' ||
    stage === 'drop after lineup'
  ) {
    return true;
  }

  if (ivStatus === 'scheduled' || ivStatus === 'pending' || ivStatus === 'attended' || ivStatus === 'rescheduled' || ivStatus === 'no show') {
    return true;
  }
  if (selStatus === 'selected' || joinStatus === 'joined') return true;
  return false;
}

function isTestCandidateRecord(c) {
  if (c.is_test === true || String(c.is_test || '').toLowerCase() === 'true') return true;
  const id = String(c['Candidate ID'] || '').trim().toUpperCase();
  if (id === 'NP-CAN-002516') return true;
  const name = String(c['Candidate Name'] || '').trim().toLowerCase();
  if (!name) return false;
  if (/^anshu\s*test$/.test(name)) return true;
  if (/\b(smoke\s*test|test\s*candidate|dummy|sample)\b/.test(name)) return true;
  return false;
}

function isActiveCandidate(c) {
  return String(c['Record Status'] || 'Active').trim().toLowerCase() === 'active';
}

function summarizeMetrics(candidates) {
  const active = candidates.filter((c) => isActiveCandidate(c) && !isTestCandidateRecord(c));
  const sourced = active.length;
  const connected = active.filter((c) => String(c['Connect Status'] || '').trim().toLowerCase() === 'connect').length;
  const interested = active.filter(
    (c) =>
      String(c['Calling Disposition'] || '').trim().toLowerCase() === 'interested' ||
      String(c['Pipeline Stage'] || '').trim().toLowerCase() === 'interested'
  ).length;
  const unassigned = active.filter((c) => String(c['Pipeline Stage'] || '').trim().toLowerCase() === 'unassigned').length;
  const assignedNotCalled = active.filter((c) => String(c['Pipeline Stage'] || '').trim() === 'Assigned – Not Called').length;
  const flaggedTests = candidates.filter((c) => isTestCandidateRecord(c)).length;

  return { sourced, connected, interested, unassigned, assignedNotCalled, flaggedTests };
}

async function loadDataset(useLive) {
  if (!useLive) {
    if (!fs.existsSync(DATA_FILE)) {
      throw new Error(`Local dataset not found at ${DATA_FILE}`);
    }
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      sourceName: `local:${path.basename(DATA_FILE)}`,
      candidates: raw.candidates || [],
      interviews: raw.interviews || [],
      firebaseHelper: null
    };
  }

  const helper = require('./firebase-admin-helper.cjs');
  const email = process.env.FIREBASE_ADMIN_EMAIL || '';
  const password = process.env.FIREBASE_ADMIN_PASSWORD || '';
  if (email && password) {
    await helper.signInWithEmailAndPassword(helper.auth, email, password);
    console.log(`[Auth] Signed in as ${email}`);
  } else {
    console.log('[Auth] No FIREBASE_ADMIN_EMAIL/PASSWORD set; attempting read with unauthenticated client...');
  }

  const [candSnap, ivSnap] = await Promise.all([
    helper.getDocs(helper.collection(helper.db, 'candidates')),
    helper.getDocs(helper.collection(helper.db, 'interviews'))
  ]);

  const candidates = [];
  candSnap.forEach((d) => candidates.push({ ...d.data(), 'Candidate ID': d.data()['Candidate ID'] || d.id }));
  const interviews = [];
  ivSnap.forEach((d) => interviews.push({ ...d.data(), _docId: d.id }));

  return {
    sourceName: `firestore:${helper.config.VITE_FIREBASE_PROJECT_ID || 'unknown'}`,
    candidates,
    interviews,
    firebaseHelper: helper
  };
}

async function main() {
  const args = process.argv.slice(2);
  const useLive = args.includes('--live');
  const isApply = args.includes('--apply');

  if (isApply && !useLive) {
    console.error('[ERROR] Refusing --apply without --live (local masterMigrationData.json is read-only reference).');
    process.exit(1);
  }

  console.log('====================================================');
  console.log(' NovaPulse CRM - Pipeline & Data Cleanup Migration');
  console.log(` Source: ${useLive ? 'LIVE Cloud Firestore' : 'Local masterMigrationData.json'}`);
  console.log(` Mode:   ${isApply ? 'APPLY (writing patches, ZERO deletes)' : 'DRY-RUN (read-only preview)'}`);
  console.log('====================================================\n');

  const { sourceName, candidates, interviews, firebaseHelper } = await loadDataset(useLive);
  console.log(`[Loaded ${sourceName}] ${candidates.length} candidates, ${interviews.length} interviews.\n`);

  const beforeMetrics = summarizeMetrics(candidates);

  const candidatePatches = [];
  const afterCandidates = [];
  const stats = {
    connectFixes: [],
    stageFixes: [],
    lastUpdatedFixes: [],
    testFlagFixes: []
  };

  for (const c of candidates) {
    const id = c['Candidate ID'];
    const patch = {};

    // 1. Auto Connect Status = "Connect"
    const currentConn = String(c['Connect Status'] || '').trim();
    if (shouldAutoConnect(c) && currentConn.toLowerCase() !== 'connect') {
      patch['Connect Status'] = 'Connect';
      stats.connectFixes.push({ id, name: c['Candidate Name'], prev: currentConn || '(blank)', stage: c['Pipeline Stage'] });
    }

    // 2. Auto Pipeline Stage = "Assigned – Not Called" when HR assigned to Unassigned record
    const assignedHR = String(c['Assigned HR'] || '').trim();
    const currentStage = String(c['Pipeline Stage'] || '').trim();
    if (assignedHR && assignedHR !== '-' && assignedHR.toLowerCase() !== 'unassigned' && (!currentStage || currentStage.toLowerCase() === 'unassigned')) {
      patch['Pipeline Stage'] = 'Assigned – Not Called';
      stats.stageFixes.push({ id, name: c['Candidate Name'], hr: assignedHR, prevStage: currentStage || '(blank)' });
    }

    // 3. Standardize Last Updated timestamp format -> DD-MMM-YYYY HH:mm IST
    const rawLastUpdated = c['Last Updated'];
    if (rawLastUpdated && typeof rawLastUpdated === 'string') {
      const normalizedLU = formatDateTimeIST(rawLastUpdated);
      if (normalizedLU && normalizedLU !== rawLastUpdated && /^\d{1,2}\/\d{1,2}\/\d{4}/.test(rawLastUpdated.trim())) {
        patch['Last Updated'] = normalizedLU;
        stats.lastUpdatedFixes.push({ id, prev: rawLastUpdated, next: normalizedLU });
      }
    }

    // 4. Flag test candidate(s) without deleting
    if (isTestCandidateRecord(c) && c.is_test !== true) {
      patch.is_test = true;
      stats.testFlagFixes.push({ id, name: c['Candidate Name'], mobile: c['Mobile Number'] });
    }

    if (Object.keys(patch).length > 0) {
      candidatePatches.push({ id, patch });
      afterCandidates.push({ ...c, ...patch });
    } else {
      afterCandidates.push(c);
    }
  }

  const interviewPatches = [];
  for (const iv of interviews) {
    const docId = iv._docId || iv.interviewId || iv.candidateId;
    if (!docId) continue;
    const ivPatch = {};
    if (iv.rescheduleCount === undefined || iv.rescheduleCount === null || typeof iv.rescheduleCount !== 'number') {
      ivPatch.rescheduleCount = Math.max(0, Number(iv.rescheduleCount) || 0);
    }
    if (Object.keys(ivPatch).length > 0) {
      interviewPatches.push({ id: docId, patch: ivPatch });
    }
  }

  const afterMetrics = summarizeMetrics(afterCandidates);

  console.log('--- Proposed Cleanup Summary ---');
  console.log(`1. Connect Status -> "Connect":                ${stats.connectFixes.length}`);
  console.log(`2. Stage Unassigned + HR -> Assigned Not Called: ${stats.stageFixes.length}`);
  console.log(`3. Last Updated mixed format -> IST datetime:  ${stats.lastUpdatedFixes.length}`);
  console.log(`4. Flagged Test Records (is_test=true):        ${stats.testFlagFixes.length}`);
  console.log(`5. Interview rescheduleCount backfills:        ${interviewPatches.length}`);
  console.log(`Total candidate documents to patch:            ${candidatePatches.length}\n`);

  console.log('--- Before vs After Dashboard Counts (Non-Test Active Cohort) ---');
  console.table([
    { Metric: 'Active Sourced', Before: beforeMetrics.sourced, After: afterMetrics.sourced },
    { Metric: 'Connected ("Connect")', Before: beforeMetrics.connected, After: afterMetrics.connected },
    { Metric: 'Interested', Before: beforeMetrics.interested, After: afterMetrics.interested },
    { Metric: 'Unassigned Stage', Before: beforeMetrics.unassigned, After: afterMetrics.unassigned },
    { Metric: 'Assigned – Not Called', Before: beforeMetrics.assignedNotCalled, After: afterMetrics.assignedNotCalled },
    { Metric: 'Test Records Identified', Before: beforeMetrics.flaggedTests, After: afterMetrics.flaggedTests }
  ]);

  if (stats.testFlagFixes.length > 0) {
    console.log('\n--- Test Records to Flag (is_test = true, kept intact) ---');
    console.table(stats.testFlagFixes);
  }
  if (stats.connectFixes.length > 0) {
    console.log('\n--- Sample Connect Status Repairs (First 10) ---');
    console.table(stats.connectFixes.slice(0, 10));
  }
  if (stats.stageFixes.length > 0) {
    console.log('\n--- Sample Stage Repairs (First 10) ---');
    console.table(stats.stageFixes.slice(0, 10));
  }

  if (!isApply) {
    console.log('\n[DRY-RUN COMPLETE] 0 Firestore documents modified.');
    console.log('To preview against live Firestore:  node scripts/migrate-pipeline-cleanup.cjs --live');
    console.log('To apply patches to live Firestore: node scripts/migrate-pipeline-cleanup.cjs --live --apply\n');
    return;
  }

  if (!firebaseHelper) {
    throw new Error('Firebase helper missing in apply mode.');
  }

  const { db, doc, writeBatch } = firebaseHelper;
  const CHUNK_SIZE = 400;
  let committedCandidates = 0;
  for (let i = 0; i < candidatePatches.length; i += CHUNK_SIZE) {
    const chunk = candidatePatches.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.set(doc(db, 'candidates', item.id), item.patch, { merge: true });
    }
    await batch.commit();
    committedCandidates += chunk.length;
    console.log(`  Committed candidate batch: ${committedCandidates} / ${candidatePatches.length}`);
  }

  let committedInterviews = 0;
  for (let i = 0; i < interviewPatches.length; i += CHUNK_SIZE) {
    const chunk = interviewPatches.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.set(doc(db, 'interviews', item.id), item.patch, { merge: true });
    }
    await batch.commit();
    committedInterviews += chunk.length;
    console.log(`  Committed interview batch: ${committedInterviews} / ${interviewPatches.length}`);
  }

  console.log(`\n[SUCCESS] Patched ${committedCandidates} candidate(s) and ${committedInterviews} interview(s). 0 docs deleted.\n`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  });
}

module.exports = {
  main,
  shouldAutoConnect,
  isTestCandidateRecord,
  formatDateTimeIST,
  summarizeMetrics
};
