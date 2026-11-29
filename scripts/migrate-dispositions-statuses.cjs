/**
 * NovaPulse CRM - Data Migration: Disposition & Interview Status Restructuring
 * 
 * Rules:
 *   1. Every candidate with Calling Disposition = "Interview Schedule" becomes:
 *        Calling Disposition = "Interested"
 *        Sub-Disposition = "Interview Schedule"
 *      (Preserves Pipeline Stage, Interview Date, and history).
 *   2. Every candidate with Interview Status = "Not Responding" becomes:
 *        Interview Status = "Other"
 * 
 * Safety:
 *   - Creates a timestamped full JSON backup before making any changes.
 *   - Runs in DRY-RUN mode by default (shows exact counts and sample changes).
 *   - Pass --apply to persist updates.
 * 
 * Usage:
 *   node scripts/migrate-dispositions-statuses.cjs          # Dry-run inspection & backup
 *   node scripts/migrate-dispositions-statuses.cjs --apply  # Execute migration
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');
const BACKUP_DIR = path.resolve(__dirname, '..', 'data', 'backups');

async function main() {
  const isApply = process.argv.includes('--apply');

  console.log('================================================================');
  console.log(' NovaPulse CRM - Migration: Calling Disposition & Interview Status');
  console.log(` Mode: ${isApply ? 'APPLY (Writing changes)' : 'DRY-RUN (Safe Read-Only Preview)'}`);
  console.log('================================================================\n');

  if (!fs.existsSync(DATA_FILE)) {
    console.error(`[Error] Master data file not found at: ${DATA_FILE}`);
    process.exit(1);
  }

  const masterData = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  const candidates = masterData.candidates || [];

  console.log(`[Step 1] Loaded ${candidates.length} total candidate records.`);

  // Create Backup First
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(BACKUP_DIR, `candidates_backup_pre_disposition_migration_${timestamp}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(candidates, null, 2), 'utf8');
  console.log(`[Step 2] Created safe backup at:\n         ${backupFile}\n`);

  // Analyze records to be migrated
  const dispositionChanges = [];
  const statusChanges = [];

  candidates.forEach((cand, index) => {
    const disp = cand['Calling Disposition'];
    const interviewStatus = cand['Interview Status'];

    // Rule 1: Disposition = "Interview Schedule" -> "Interested" + Sub = "Interview Schedule"
    if (disp === 'Interview Schedule') {
      dispositionChanges.push({
        index,
        id: cand['Candidate ID'],
        name: cand['Candidate Name'],
        currentDisp: disp,
        currentSubDisp: cand['Sub-Disposition'] || '(empty)',
        targetDisp: 'Interested',
        targetSubDisp: 'Interview Schedule',
        stage: cand['Pipeline Stage'],
        interviewDate: cand['Interview Date'] || '-'
      });
    }

    // Rule 2: Interview Status = "Not Responding" -> "Other"
    if (interviewStatus === 'Not Responding') {
      statusChanges.push({
        index,
        id: cand['Candidate ID'],
        name: cand['Candidate Name'],
        currentStatus: interviewStatus,
        targetStatus: 'Other'
      });
    }
  });

  console.log('================================================================');
  console.log(' MIGRATION IMPACT REPORT');
  console.log('================================================================');
  console.log(`Total Candidates in Database:                                ${candidates.length}`);
  console.log(`Calling Disposition = 'Interview Schedule' to update:        ${dispositionChanges.length}`);
  console.log(`Interview Status = 'Not Responding' to update:               ${statusChanges.length}`);
  console.log(`Total Records to be updated:                                 ${dispositionChanges.length + statusChanges.length}\n`);

  if (dispositionChanges.length > 0) {
    console.log('--- Sample Calling Disposition Migrations (First 10) ---');
    console.table(
      dispositionChanges.slice(0, 10).map((c) => ({
        'Candidate ID': c.id,
        'Name': c.name,
        'Old Disposition': c.currentDisp,
        'New Disposition': c.targetDisp,
        'New Sub-Disposition': c.targetSubDisp,
        'Stage Preserved': c.stage,
        'Date Preserved': c.interviewDate
      }))
    );
  }

  if (statusChanges.length > 0) {
    console.log('\n--- Interview Status Migrations ---');
    console.table(
      statusChanges.map((s) => ({
        'Candidate ID': s.id,
        'Name': s.name,
        'Old Status': s.currentStatus,
        'New Status': s.targetStatus
      }))
    );
  } else {
    console.log('\n[Note] 0 candidates currently have Interview Status = "Not Responding".');
  }

  if (!isApply) {
    console.log('\n================================================================');
    console.log(' [DRY-RUN COMPLETE] No database records were modified.');
    console.log(' Backup is safely stored.');
    console.log(' To apply these updates to local master data and Firestore, run:');
    console.log('   node scripts/migrate-dispositions-statuses.cjs --apply');
    console.log('================================================================\n');
    return;
  }

  // Apply Changes to masterMigrationData.json
  console.log('\n[Step 3] Applying updates to masterMigrationData.json...');
  dispositionChanges.forEach((c) => {
    const cand = candidates[c.index];
    cand['Calling Disposition'] = c.targetDisp;
    cand['Sub-Disposition'] = c.targetSubDisp;
    cand['Last Updated'] = new Date().toLocaleString('en-GB');
    cand['Last Updated By'] = 'migration_disposition_restructure';
  });

  statusChanges.forEach((s) => {
    const cand = candidates[s.index];
    cand['Interview Status'] = s.targetStatus;
    cand['Last Updated'] = new Date().toLocaleString('en-GB');
    cand['Last Updated By'] = 'migration_disposition_restructure';
  });

  masterData.candidates = candidates;
  fs.writeFileSync(DATA_FILE, JSON.stringify(masterData, null, 2), 'utf8');
  console.log(`[Success] Updated ${dispositionChanges.length + statusChanges.length} candidate records in masterMigrationData.json.`);

  // Attempt to apply changes to Firestore if credentials/helper available
  try {
    const { db, doc, writeBatch } = require('./firebase-admin-helper.cjs');
    console.log('\n[Step 4] Syncing updates to Cloud Firestore...');

    const CHUNK_SIZE = 400;
    const allUpdates = [
      ...dispositionChanges.map((c) => ({
        id: c.id,
        patch: {
          'Calling Disposition': c.targetDisp,
          'Sub-Disposition': c.targetSubDisp,
          'Last Updated': new Date().toLocaleString('en-GB'),
          'Last Updated By': 'migration_disposition_restructure'
        }
      })),
      ...statusChanges.map((s) => ({
        id: s.id,
        patch: {
          'Interview Status': s.targetStatus,
          'Last Updated': new Date().toLocaleString('en-GB'),
          'Last Updated By': 'migration_disposition_restructure'
        }
      }))
    ];

    let committedCount = 0;
    for (let i = 0; i < allUpdates.length; i += CHUNK_SIZE) {
      const chunk = allUpdates.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);

      for (const item of chunk) {
        const ref = doc(db, 'candidates', item.id);
        batch.set(ref, item.patch, { merge: true });
      }

      await batch.commit();
      committedCount += chunk.length;
      console.log(`  Committed batch to Firestore: ${committedCount} / ${allUpdates.length}`);
    }

    console.log(`[Success] All ${committedCount} records committed to Firestore.`);
  } catch (firestoreErr) {
    console.warn(`[Firestore Note] Client-side / Admin sync skipped (${firestoreErr.message}). Local master data updated.`);
  }

  console.log('\n================================================================');
  console.log(' MIGRATION COMPLETED SUCCESSFULLY');
  console.log('================================================================\n');
}

if (require.main === module) {
  main().catch(console.error);
}

module.exports = { main };
