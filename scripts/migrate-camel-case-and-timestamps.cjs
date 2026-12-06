/**
 * NovaPulse CRM - Part 2 Schema & Timestamp Migration Script
 *
 * Converts legacy sheet-era Firestore fields into canonical camelCase fields and converts
 * date strings (entryDate, interviewDate, joiningDate, updatedAt, createdAt, received, processedAt,
 * registrationDate, timestamp) into native Firestore Timestamps.
 * Removes legacy Google-Sheet metadata: Record Version, HR Spreadsheet ID/URL, Last Sync,
 * Sharing Status, Sync Mode, Duplicate Of, _rowIndex, MOVED:* keys, and renames Source Spreadsheet -> entity.
 *
 * Safety:
 *   - Default mode is DRY-RUN (zero writes).
 *   - `--apply` creates a full JSON backup in `backups/` before writing batches.
 *   - Supports `--emulator` (127.0.0.1:8080) or `--live`.
 */

const fs = require('fs');
const path = require('path');

const MONTH_MAP = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

function parseAnyDate(raw) {
  if (!raw || raw === '-') return null;
  if (raw.toDate && typeof raw.toDate === 'function') return raw.toDate();
  if (typeof raw === 'object' && typeof raw.seconds === 'number') {
    return new Date(raw.seconds * 1000);
  }
  const s = String(raw).trim();
  if (!s) return null;

  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) - 330 * 60 * 1000);
  }

  const mmm = s.match(/^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (mmm) {
    const mon = MONTH_MAP[mmm[2].toLowerCase()];
    if (mon !== undefined) {
      const hh = Number(mmm[4] || 0);
      const mm = Number(mmm[5] || 0);
      const ss = Number(mmm[6] || 0);
      return new Date(Date.UTC(Number(mmm[3]), mon, Number(mmm[1]), hh, mm, ss) - 330 * 60 * 1000);
    }
  }

  const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (slash) {
    const hh = Number(slash[4] || 0);
    const mm = Number(slash[5] || 0);
    const ss = Number(slash[6] || 0);
    return new Date(Date.UTC(Number(slash[3]), Number(slash[2]) - 1, Number(slash[1]), hh, mm, ss) - 330 * 60 * 1000);
  }

  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function toTimestampOrKeep(raw, TimestampClass) {
  if (!raw || raw === '-') return '';
  if (raw instanceof TimestampClass) return raw;
  const d = parseAnyDate(raw);
  return d ? TimestampClass.fromDate(d) : raw;
}

function transformCandidateDoc(docId, raw, TimestampClass) {
  const pick = (camel, legacy, fallback = '') => {
    if (raw[camel] !== undefined && raw[camel] !== null && raw[camel] !== '') return raw[camel];
    if (legacy && raw[legacy] !== undefined && raw[legacy] !== null) return raw[legacy];
    return fallback;
  };

  const out = {
    candidateId: String(pick('candidateId', 'Candidate ID', docId)).trim().toUpperCase(),
    candidateName: String(pick('candidateName', 'Candidate Name')).trim(),
    mobile: String(pick('mobile', 'Mobile Number')).trim(),
    alternateMobile: String(pick('alternateMobile', 'Alternate Mobile')).trim(),
    email: String(pick('email', 'Email ID')).trim().toLowerCase(),
    designation: String(pick('designation', 'Designation Applied')).trim(),
    currentLocation: String(pick('currentLocation', 'Current Location')).trim(),
    experience: String(pick('experience', 'Experience')).trim(),
    currentSalary: String(pick('currentSalary', 'Current Salary')).trim(),
    expectedSalary: String(pick('expectedSalary', 'Expected Salary')).trim(),
    noticePeriod: String(pick('noticePeriod', 'Notice Period')).trim(),
    source: String(pick('source', 'Source')).trim(),
    clientName: String(pick('clientName', 'Client Name')).trim(),
    ...(pick('clientId') ? { clientId: String(pick('clientId')).trim() } : {}),
    ...(pick('openingId', 'Opening ID') ? { openingId: String(pick('openingId', 'Opening ID')).trim() } : {}),
    assignedHR: String(pick('assignedHR', 'Assigned HR')).trim(),
    hrEmail: String(pick('hrEmail', 'HR Email')).trim().toLowerCase(),
    ...(pick('hrUid') ? { hrUid: String(pick('hrUid')).trim() } : {}),
    connectStatus: String(pick('connectStatus', 'Connect Status', 'Pending')).trim() || 'Pending',
    callingDisposition: String(pick('callingDisposition', 'Calling Disposition', 'Not Called')).trim() || 'Not Called',
    subDisposition: String(pick('subDisposition', 'Sub-Disposition')).trim(),
    callStatus: String(pick('callStatus', 'Call Status')).trim(),
    interviewStatus: String(pick('interviewStatus', 'Interview Status')).trim(),
    selectionStatus: String(pick('selectionStatus', 'Selection Status')).trim(),
    joiningStatus: String(pick('joiningStatus', 'Joining Status')).trim(),
    remarks: String(pick('remarks', 'Remarks')).trim(),
    createdBy: String(pick('createdBy', 'Created By')).trim(),
    updatedBy: String(pick('updatedBy', 'Last Updated By')).trim(),
    pipelineStage: String(pick('pipelineStage', 'Pipeline Stage', 'Unassigned')).trim() || 'Unassigned',
    recordStatus: String(pick('recordStatus', 'Record Status', 'Active')).trim() || 'Active',
    industry: String(pick('industry', 'Industry')).trim(),
    entryDate: toTimestampOrKeep(raw.entryDate ?? raw['Entry Date'], TimestampClass),
    interviewDate: toTimestampOrKeep(raw.interviewDate ?? raw['Interview Date'], TimestampClass),
    joiningDate: toTimestampOrKeep(raw.joiningDate ?? raw['Joining Date'], TimestampClass),
    updatedAt: toTimestampOrKeep(raw.updatedAt ?? raw['Last Updated'], TimestampClass) || TimestampClass.now(),
    createdAt: toTimestampOrKeep(raw.createdAt ?? raw['Entry Date'], TimestampClass) || TimestampClass.now(),
    ...(raw.isTest !== undefined || raw.is_test !== undefined
      ? { isTest: Boolean(raw.isTest || raw.is_test) }
      : {}),
    ...(raw.deletedAt ? { deletedAt: raw.deletedAt } : {}),
    ...(raw.deletedBy ? { deletedBy: String(raw.deletedBy) } : {}),
    ...(raw.deletedReason ? { deletedReason: String(raw.deletedReason) } : {})
  };
  return out;
}

function transformHrDoc(docId, raw, TimestampClass) {
  const rawCount = raw.assignedCandidateCount ?? raw['Assigned Candidate Count'] ?? 0;
  const numericCount = typeof rawCount === 'number' ? rawCount : Number(String(rawCount || '0').replace(/[^0-9.-]/g, '')) || 0;
  return {
    hrId: String(raw.hrId || raw['HR ID'] || docId).trim().toUpperCase(),
    hrName: String(raw.hrName || raw['HR Name'] || raw.name || '').trim(),
    hrEmail: String(raw.hrEmail || raw['HR Email'] || raw.email || '').trim().toLowerCase(),
    activeStatus: String(raw.activeStatus || raw['Active Status'] || raw.status || 'Active').trim() || 'Active',
    assignedCandidateCount: numericCount,
    registrationDate: toTimestampOrKeep(raw.registrationDate ?? raw['Registration Date'] ?? raw.createdAt, TimestampClass) || TimestampClass.now(),
    updatedAt: toTimestampOrKeep(raw.updatedAt ?? raw['Last Sync'], TimestampClass) || TimestampClass.now(),
    createdAt: toTimestampOrKeep(raw.createdAt ?? raw['Registration Date'], TimestampClass) || TimestampClass.now()
  };
}

function transformAuditDoc(raw, TimestampClass) {
  return {
    timestamp: toTimestampOrKeep(raw.createdAt ?? raw.timestamp ?? raw.Timestamp, TimestampClass) || TimestampClass.now(),
    createdAt: toTimestampOrKeep(raw.createdAt ?? raw.timestamp ?? raw.Timestamp, TimestampClass) || TimestampClass.now(),
    candidateId: String(raw.candidateId ?? raw['Candidate ID'] ?? '').trim(),
    candidateName: String(raw.candidateName ?? raw['Candidate Name'] ?? '').trim(),
    previousValue: String(raw.previousValue ?? raw['Previous Value'] ?? ''),
    newValue: String(raw.newValue ?? raw['New Value'] ?? ''),
    action: String(raw.action ?? raw.Action ?? 'UPDATED').trim(),
    updatedBy: String(raw.updatedBy ?? raw['Updated By'] ?? '').trim(),
    hrName: String(raw.hrName ?? raw['HR Name'] ?? '').trim(),
    entity: String(raw.entity ?? raw['Source Spreadsheet'] ?? 'candidates').trim().toLowerCase(),
    actionType: String(raw.actionType ?? raw['Action Type'] ?? 'DATA').trim()
  };
}

function transformDuplicateDoc(raw, TimestampClass) {
  return {
    timestamp: toTimestampOrKeep(raw.createdAt ?? raw.timestamp ?? raw.Timestamp, TimestampClass) || TimestampClass.now(),
    createdAt: toTimestampOrKeep(raw.createdAt ?? raw.timestamp ?? raw.Timestamp, TimestampClass) || TimestampClass.now(),
    incomingCandidateId: String(raw.incomingCandidateId ?? raw['Candidate ID (new/incoming)'] ?? '').trim(),
    candidateName: String(raw.candidateName ?? raw['Candidate Name'] ?? '').trim(),
    matchedCandidateId: String(raw.matchedCandidateId ?? raw['Matched Candidate ID'] ?? '').trim(),
    matchedCandidateName: String(raw.matchedCandidateName ?? raw['Matched Candidate Name'] ?? '').trim(),
    matchType: String(raw.matchType ?? raw['Match Type'] ?? '').trim(),
    matchedValue: String(raw.matchedValue ?? raw['Matched Value'] ?? '').trim(),
    detectedBy: String(raw.detectedBy ?? raw['Detected By'] ?? '').trim(),
    decision: String(raw.decision ?? raw.Decision ?? 'REJECTED').trim(),
    actionSource: String(raw.actionSource ?? raw['Action Source'] ?? '').trim(),
    reviewedBy: String(raw.reviewedBy ?? raw['Reviewed By'] ?? '').trim(),
    reviewDate: String(raw.reviewDate ?? raw['Review Date'] ?? '').trim(),
    notes: String(raw.notes ?? raw.Notes ?? '').trim()
  };
}

function hasLegacyFields(raw) {
  return Object.keys(raw).some((k) =>
    /[A-Z].*\s|^(Experience|Source|Remarks|Industry|Timestamp|Action|Decision|Notes)$|^_rowIndex$|^MOVED:/.test(k)
  );
}

async function run() {
  const apply = process.argv.includes('--apply');
  const useEmulator = process.argv.includes('--emulator') || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const useLive = process.argv.includes('--live');

  if (!useEmulator && !useLive) {
    console.error('Refusing to run without target flag: pass --emulator (127.0.0.1:8080) or --live.');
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

  const targetCollections = ['candidates', 'hrs', 'audits', 'duplicates'];
  const backup = {};
  const stats = {};
  const plannedWrites = [];

  for (const colName of targetCollections) {
    const snap = await helper.getDocs(helper.collection(helper.db, colName));
    backup[colName] = [];
    let legacyCount = 0;

    snap.forEach((docSnap) => {
      const raw = docSnap.data();
      backup[colName].push({ _docId: docSnap.id, ...raw });
      if (hasLegacyFields(raw)) legacyCount++;

      let transformed;
      if (colName === 'candidates') transformed = transformCandidateDoc(docSnap.id, raw, Timestamp);
      else if (colName === 'hrs') transformed = transformHrDoc(docSnap.id, raw, Timestamp);
      else if (colName === 'audits') transformed = transformAuditDoc(raw, Timestamp);
      else transformed = transformDuplicateDoc(raw, Timestamp);

      if (JSON.stringify(Object.keys(raw).sort()) !== JSON.stringify(Object.keys(transformed).sort()) || hasLegacyFields(raw)) {
        plannedWrites.push({ colName, id: docSnap.id, nextData: transformed, beforeSample: raw });
      }
    });

    stats[colName] = { total: snap.size, legacyKeyDocs: legacyCount };
  }

  console.log('===============================================================');
  console.log(' NovaPulse CRM — Part 2 camelCase + Timestamp Migration');
  console.log(` Target: ${useEmulator ? 'Firestore Emulator (127.0.0.1:8080)' : 'LIVE FIRESTORE'}`);
  console.log(` Mode:   ${apply ? 'APPLY' : 'DRY-RUN (no writes)'}`);
  console.log('===============================================================');
  console.table(stats);
  console.log(`Total documents requiring rewrite: ${plannedWrites.length}`);

  if (plannedWrites.length > 0) {
    console.log('\nSample diff (first planned doc):');
    const sample = plannedWrites[0];
    console.log(`Collection: ${sample.colName}/${sample.id}`);
    console.log('Old keys:', Object.keys(sample.beforeSample).slice(0, 12));
    console.log('New keys:', Object.keys(sample.nextData).slice(0, 12));
  }

  if (!apply) {
    console.log('\nDry-run complete. Re-run with --apply to write changes (backup is taken automatically).');
    process.exit(0);
  }

  const backupDir = path.resolve(__dirname, '..', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `pre-camel-migration-${Date.now()}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  console.log(`\nBackup saved: ${backupFile}`);

  for (let i = 0; i < plannedWrites.length; i += 400) {
    const chunk = plannedWrites.slice(i, i + 400);
    const batch = helper.writeBatch(helper.db);
    chunk.forEach((item) => {
      batch.set(helper.doc(helper.db, item.colName, item.id), item.nextData);
    });
    await batch.commit();
  }
  console.log(`Applied camelCase + Timestamp migration to ${plannedWrites.length} documents.`);
  process.exit(0);
}

run().catch((err) => {
  console.error('[migrate-camel-case-and-timestamps] Fatal error:', err);
  process.exit(1);
});
