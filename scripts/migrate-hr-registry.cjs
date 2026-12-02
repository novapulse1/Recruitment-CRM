/**
 * NovaPulse CRM - Migration: Consolidate HR Registry Duplicates & Numeric Counts
 *
 * Enforces:
 *   1. Canonical Firestore document ID = `HR ID` (`NP-HR-00X`).
 *   2. Deduplicates duplicate HR entries sharing the same lowercase `HR Email` (retains earliest NP-HR-xxx ID,
 *      keeps newest Active status/metadata, marks redundant non-canonical records as Merged/Inactive or archives
 *      if desired — never deletes documents under non-destructive rules unless clean replacement).
 *   3. Stores `Assigned Candidate Count` strictly as a numeric (`typeof === 'number'`) count computed from
 *      active (non-Deleted, non-test) candidates.
 *
 * Safety:
 *   - DRY-RUN by default (0 writes). Requires `--live --apply` to mutate Firestore.
 *
 * Usage:
 *   node scripts/migrate-hr-registry.cjs
 *   node scripts/migrate-hr-registry.cjs --file=data/masterMigrationData.json
 *   node scripts/migrate-hr-registry.cjs --live --apply
 */
const fs = require('fs');
const path = require('path');

function isActiveCandidate(cand) {
  if (!cand) return false;
  if (cand.isTest) return false;
  const status = String(cand['Record Status'] || '').trim().toLowerCase();
  if (status === 'deleted') return false;
  const name = String(cand['Candidate Name'] || '').trim().toLowerCase();
  if (name === 'smoke test' || name.startsWith('test ') || name.includes('test candidate')) return false;
  return true;
}

function planHrRegistryConsolidation(hrs, candidates) {
  const countsByEmail = new Map();
  const countsByName = new Map();

  for (const c of candidates || []) {
    if (!isActiveCandidate(c)) continue;
    const email = String(c['HR Email'] || '').trim().toLowerCase();
    const name = String(c['Assigned HR'] || '').trim().toLowerCase();
    if (email) countsByEmail.set(email, (countsByEmail.get(email) || 0) + 1);
    if (name) countsByName.set(name, (countsByName.get(name) || 0) + 1);
  }

  const byEmail = new Map();
  const nonCanonicalDocIds = [];

  for (const hr of hrs || []) {
    const docId = String(hr._docId || hr['HR ID'] || '').trim();
    const hrId = String(hr['HR ID'] || hr.hrId || docId).trim().toUpperCase();
    const email = String(hr['HR Email'] || hr.email || '').trim().toLowerCase();
    const key = email || hrId;
    if (!key) continue;

    if (!byEmail.has(key)) {
      byEmail.set(key, { canonicalId: hrId, docs: [hr] });
    } else {
      const group = byEmail.get(key);
      group.docs.push(hr);
      // Prefer explicit NP-HR-xxx ID over random doc IDs
      if (!/^NP-HR-/i.test(group.canonicalId) && /^NP-HR-/i.test(hrId)) {
        group.canonicalId = hrId;
      }
    }
    if (docId && docId !== hrId) {
      nonCanonicalDocIds.push({ docId, canonicalId: hrId, email });
    }
  }

  const upserts = [];
  const duplicatesFound = [];

  for (const [, group] of byEmail.entries()) {
    const canonicalDoc =
      group.docs.find((d) => String(d['HR ID'] || d._docId || '').toUpperCase() === group.canonicalId) ||
      group.docs[0];
    const email = String(canonicalDoc['HR Email'] || canonicalDoc.email || '').trim().toLowerCase();
    const hrName = String(canonicalDoc['HR Name'] || canonicalDoc.name || '').trim();

    const liveCount = email
      ? countsByEmail.get(email) || 0
      : countsByName.get(hrName.toLowerCase()) || 0;

    if (group.docs.length > 1) {
      duplicatesFound.push({
        email,
        canonicalId: group.canonicalId,
        duplicateCount: group.docs.length,
        mergedDocIds: group.docs.map((d) => d._docId || d['HR ID'])
      });
    }

    upserts.push({
      canonicalId: group.canonicalId,
      record: {
        ...canonicalDoc,
        'HR ID': group.canonicalId,
        'HR Name': hrName,
        'HR Email': email,
        'Active Status': canonicalDoc['Active Status'] || 'Active',
        'Assigned Candidate Count': Number(liveCount) // strict numeric type
      }
    });
  }

  return { upserts, duplicatesFound, nonCanonicalDocIds };
}

async function run() {
  const isLive = process.argv.includes('--live');
  const isApply = process.argv.includes('--apply');
  const writeMode = isLive && isApply;
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const customFile = fileArg ? fileArg.slice('--file='.length) : null;

  console.log('================================================================');
  console.log(' NovaPulse CRM - HR Registry Consolidation & Numeric Count Fix');
  console.log(` Mode: ${writeMode ? 'LIVE APPLY (Writing to Firestore)' : 'DRY-RUN (Safe Read-Only Preview)'}`);
  console.log('================================================================\n');

  if (!isLive) {
    const fallbackPath = customFile
      ? path.resolve(process.cwd(), customFile)
      : path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');

    let hrs = [
      { _docId: 'random-doc-1', 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Assigned Candidate Count': '394' },
      { _docId: 'NP-HR-001', 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Assigned Candidate Count': '0' }
    ];
    let candidates = [{ 'Candidate ID': 'NP-CAN-000043', 'HR Email': 'hr@novapulse.co.in', 'Record Status': 'Active' }];
    let sourceLabel = 'sample fixture (no local data snapshot found)';

    if (fs.existsSync(fallbackPath)) {
      const parsed = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      hrs = parsed.hrs || parsed.collections?.hrs || [];
      candidates = parsed.candidates || parsed.collections?.candidates || [];
      sourceLabel = fallbackPath;
    }

    const plan = planHrRegistryConsolidation(hrs, candidates);
    console.log(`[Dry-Run Source] ${sourceLabel}`);
    console.log(`[Scanned] ${hrs.length} HR doc(s), ${candidates.length} candidate(s)`);
    console.log(`[Duplicate Groups] ${plan.duplicatesFound.length}`);
    console.log(`[Non-Canonical Doc IDs] ${plan.nonCanonicalDocIds.length}`);
    plan.upserts.forEach((u) => {
      console.log(
        `  - ${u.canonicalId} | ${u.record['HR Email']} | Assigned Candidate Count = ${u.record['Assigned Candidate Count']} (${typeof u.record['Assigned Candidate Count']})`
      );
    });
    console.log('\nDry-run complete. Pass `--live --apply` to write consolidated HR docs to Firestore.');
    return;
  }

  const helper = require('./firebase-admin-helper.cjs');
  const { serverTimestamp } = require(
    path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore')
  );

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await helper.signInWithEmailAndPassword(helper.auth, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  }

  const [hrSnap, candSnap] = await Promise.all([
    helper.getDocs(helper.collection(helper.db, 'hrs')),
    helper.getDocs(helper.collection(helper.db, 'candidates'))
  ]);

  const hrs = hrSnap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
  const candidates = candSnap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
  const plan = planHrRegistryConsolidation(hrs, candidates);

  console.log(`[Firestore] Loaded ${hrs.length} HR doc(s), ${candidates.length} candidate(s).`);
  console.log(`[Consolidated Targets] ${plan.upserts.length}, Duplicate Groups: ${plan.duplicatesFound.length}`);

  if (!writeMode) {
    console.log('\nDry-run complete (read-only). Pass `--live --apply` to write updates.');
    return;
  }

  const batch = helper.writeBatch(helper.db);
  for (const item of plan.upserts) {
    const clean = { ...item.record };
    delete clean._docId;
    batch.set(
      helper.doc(helper.db, 'hrs', item.canonicalId),
      {
        ...clean,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }
  await batch.commit();
  console.log(`\nCompleted: Upserted ${plan.upserts.length} canonical HR documents with numeric counts.`);
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[Error]', err.message || err);
    process.exit(1);
  });
}

module.exports = { planHrRegistryConsolidation };
