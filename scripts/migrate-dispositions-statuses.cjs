/**
 * NovaPulse CRM - Part 3 One-Time Explicit Dispositions, Connect Status & Stages Migration
 *
 * Evaluates existing candidates explicitly and records clear audit entries (`RULE_MIGRATION`):
 *   1. Empty Calling Disposition -> 'Not Called'
 *   2. 'Lined up' Pipeline Stage -> 'Interview Scheduled'
 *   3. 'Not Responding' Interview Status -> 'Pending'
 *   4. Connect Status === 'Pending' when Calling Disposition in {Interested, Call Back, Not Interested, Not Prospect}
 *      OR Pipeline Stage in {Interested, Callback, Interview Scheduled, Interview Attended, Selected – Joining Pending, Joined, Not Interested / Closed}
 *      -> Connect Status = 'Connect'
 *   5. Assigned HR non-empty AND Pipeline Stage === 'Unassigned' (e.g. NP-CAN-001162 Deepak) -> 'Assigned – Not Called'
 *   6. Records carrying Pipeline Stage === 'DUPLICATE HOLD' are reported (and moved to 'Unassigned' / 'Assigned – Not Called' if unique, with audit).
 *
 * Usage:
 *   node scripts/migrate-dispositions-statuses.cjs --emulator           # Dry-run on emulator
 *   node scripts/migrate-dispositions-statuses.cjs --emulator --apply   # Apply + write backup & audit log
 */

const fs = require('fs');
const path = require('path');

const CONNECT_DISPOSITIONS = new Set(['interested', 'call back', 'callback', 'not interested', 'not prospect']);
const CONNECT_STAGES = new Set([
  'interested',
  'callback',
  'call back',
  'interview scheduled',
  'interview attended',
  'selected – joining pending',
  'selected - joining pending',
  'joined',
  'not interested / closed',
  'lined up',
  'lineup'
]);

function computeCandidateMigrationPatch(docId, raw) {
  const cId = String(raw.candidateId || raw['Candidate ID'] || docId).trim();
  const cName = String(raw.candidateName || raw['Candidate Name'] || '').trim();
  const recordStatus = String(raw.recordStatus || raw['Record Status'] || 'Active').trim();
  if (recordStatus.toLowerCase() === 'deleted') return null;

  const disp = String(raw.callingDisposition ?? raw['Calling Disposition'] ?? '').trim();
  const subDisp = String(raw.subDisposition ?? raw['Sub-Disposition'] ?? '').trim();
  const stage = String(raw.pipelineStage ?? raw['Pipeline Stage'] ?? 'Unassigned').trim() || 'Unassigned';
  const connect = String(raw.connectStatus ?? raw['Connect Status'] ?? 'Pending').trim() || 'Pending';
  const intStatus = String(raw.interviewStatus ?? raw['Interview Status'] ?? '').trim();
  const assignedHR = String(raw.assignedHR ?? raw['Assigned HR'] ?? '').trim();

  const patch = {};
  const reasons = [];

  if (!disp) {
    patch.callingDisposition = 'Not Called';
    reasons.push('callingDisposition: "" -> "Not Called"');
  }

  const stageLower = stage.toLowerCase();
  let effectiveStage = stage;
  if (stageLower === 'lined up' || stageLower === 'lineup') {
    patch.pipelineStage = 'Interview Scheduled';
    effectiveStage = 'Interview Scheduled';
    reasons.push(`pipelineStage: "${stage}" -> "Interview Scheduled"`);
  } else if (stage.toUpperCase() === 'DUPLICATE HOLD') {
    const fallbackStage = assignedHR ? 'Assigned – Not Called' : 'Unassigned';
    patch.pipelineStage = fallbackStage;
    effectiveStage = fallbackStage;
    reasons.push(`pipelineStage: "DUPLICATE HOLD" -> "${fallbackStage}"`);
  }

  if (assignedHR && effectiveStage.toLowerCase() === 'unassigned') {
    patch.pipelineStage = 'Assigned – Not Called';
    effectiveStage = 'Assigned – Not Called';
    reasons.push(`pipelineStage: "Unassigned" -> "Assigned – Not Called" (owner: ${assignedHR})`);
  }

  if (intStatus.toLowerCase() === 'not responding') {
    patch.interviewStatus = 'Pending';
    reasons.push('interviewStatus: "Not Responding" -> "Pending"');
  }

  const dispLower = (patch.callingDisposition || disp).toLowerCase();
  const subLower = subDisp.toLowerCase();
  if (
    connect !== 'Connect' &&
    (CONNECT_DISPOSITIONS.has(dispLower) || subLower === 'interview schedule' || CONNECT_STAGES.has(effectiveStage.toLowerCase()))
  ) {
    patch.connectStatus = 'Connect';
    reasons.push(`connectStatus: "${connect}" -> "Connect"`);
  }

  if (reasons.length === 0) return null;
  return { candidateId: cId, candidateName: cName, patch, reasons };
}

async function run() {
  const apply = process.argv.includes('--apply');
  const useEmulator = process.argv.includes('--emulator') || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const useLive = process.argv.includes('--live');

  if (!useEmulator && !useLive) {
    console.error('Pass --emulator or --live.');
    process.exit(1);
  }

  const helper = require('./firebase-admin-helper.cjs');
  const { Timestamp, connectFirestoreEmulator } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore'));
  const { connectAuthEmulator } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'auth'));

  if (useEmulator) {
    const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
    connectFirestoreEmulator(helper.db, host, Number(portStr) || 8080);
    connectAuthEmulator(helper.auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099'}`, { disableWarnings: true });
  }

  const email = process.env.FIREBASE_ADMIN_EMAIL || 'novapulse739@gmail.com';
  const password = process.env.FIREBASE_ADMIN_PASSWORD || 'TestPass@123';
  if (useEmulator || (process.env.FIREBASE_ADMIN_EMAIL && process.env.FIREBASE_ADMIN_PASSWORD)) {
    await helper.signInWithEmailAndPassword(helper.auth, email, password);
  }

  const snap = await helper.getDocs(helper.collection(helper.db, 'candidates'));
  const changes = [];
  const rawDocs = [];

  snap.forEach((d) => {
    const data = d.data();
    rawDocs.push({ _docId: d.id, ...data });
    const res = computeCandidateMigrationPatch(d.id, data);
    if (res) changes.push({ docId: d.id, ...res });
  });

  console.log('===============================================================');
  console.log(' NovaPulse CRM — Part 3 Dispositions / Stages / Connect Migration');
  console.log(` Target: ${useEmulator ? 'Firestore Emulator (127.0.0.1:8080)' : 'LIVE FIRESTORE'}`);
  console.log(` Mode:   ${apply ? 'APPLY' : 'DRY-RUN (no writes)'}`);
  console.log(` Scanned: ${snap.size} candidates | Updates needed: ${changes.length}`);
  console.log('===============================================================');

  changes.slice(0, 25).forEach((ch) => {
    console.log(` - ${ch.candidateId} (${ch.candidateName || 'Unnamed'}): ${ch.reasons.join(' | ')}`);
  });
  if (changes.length > 25) {
    console.log(` ... and ${changes.length - 25} more.`);
  }

  if (!apply) {
    console.log('\nDry-run complete. Re-run with --apply to commit patches + audit logs.');
    process.exit(0);
  }

  const backupDir = path.resolve(__dirname, '..', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `pre-disposition-migration-${Date.now()}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(rawDocs, null, 2));
  console.log(`\nBackup saved: ${backupFile}`);

  for (let i = 0; i < changes.length; i += 200) {
    const chunk = changes.slice(i, i + 200);
    const batch = helper.writeBatch(helper.db);
    const nowTs = Timestamp.now();
    chunk.forEach((ch) => {
      batch.update(helper.doc(helper.db, 'candidates', ch.docId), {
        ...ch.patch,
        updatedAt: nowTs,
        updatedBy: email
      });
      const audRef = helper.doc(helper.collection(helper.db, 'audits'));
      batch.set(audRef, {
        timestamp: nowTs,
        createdAt: nowTs,
        candidateId: ch.candidateId,
        candidateName: ch.candidateName,
        previousValue: 'Legacy pre-migration state',
        newValue: ch.reasons.join(' | '),
        action: 'RULE_MIGRATION',
        updatedBy: email,
        hrName: 'System Migration',
        entity: 'candidates',
        actionType: 'RULE'
      });
    });
    await batch.commit();
  }

  console.log(`Applied ${changes.length} candidate updates + RULE_MIGRATION audit entries.`);
  process.exit(0);
}

run().catch((err) => {
  console.error('[migrate-dispositions-statuses] Fatal error:', err);
  process.exit(1);
});
