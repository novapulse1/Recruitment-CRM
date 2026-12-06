/**
 * NovaPulse CRM - Backfill & Collision Audit for `candidateKeys` Collection
 *
 * Scans active candidates, normalizes Mobile Number, Alternate Mobile, and Email ID,
 * reports any collisions (including cross-field mobile == alternate mobile collisions),
 * and optionally writes `candidateKeys/{phone_<10>, email_<lower>}` in 450-op chunks.
 *
 * Usage:
 *   node scripts/backfill-candidate-keys.cjs                # Dry-run on local masterMigrationData.json (if exists)
 *   node scripts/backfill-candidate-keys.cjs --live         # Dry-run scan against Firestore / Emulator
 *   node scripts/backfill-candidate-keys.cjs --live --apply # Write non-colliding keys to Firestore / Emulator
 */

const fs = require('fs');
const path = require('path');

function normalizePhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('910')) digits = digits.slice(3);
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : '';
}

function normalizeEmail(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === '-' || s === 'n/a') return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

function isDeleted(c) {
  const s = String(c['Record Status'] ?? c.recordStatus ?? '').trim().toLowerCase();
  return s === 'deleted';
}

function extractKeys(c) {
  const keys = [];
  const seen = new Set();
  const candId = String(c['Candidate ID'] || c.candidateId || c._docId || '').trim().toUpperCase();
  const candName = String(c['Candidate Name'] || c.candidateName || '').trim();
  const ownerHr = String(c['Assigned HR'] || c.assignedHR || 'Unassigned').trim() || 'Unassigned';
  const ownerHrEmail = String(c['HR Email'] || c.hrEmail || '').trim().toLowerCase();

  const p1 = normalizePhone(c['Mobile Number'] ?? c.mobile);
  if (p1 && !seen.has(`phone_${p1}`)) {
    seen.add(`phone_${p1}`);
    keys.push({ keyId: `phone_${p1}`, keyType: 'phone', field: 'Mobile Number', value: p1, candidateId: candId, candidateName: candName, ownerHr, ownerHrEmail });
  }

  const p2 = normalizePhone(c['Alternate Mobile'] ?? c.alternateMobile);
  if (p2 && !seen.has(`phone_${p2}`)) {
    seen.add(`phone_${p2}`);
    keys.push({ keyId: `phone_${p2}`, keyType: 'phone', field: 'Alternate Mobile', value: p2, candidateId: candId, candidateName: candName, ownerHr, ownerHrEmail });
  }

  const em = normalizeEmail(c['Email ID'] ?? c.email);
  if (em && !seen.has(`email_${em}`)) {
    seen.add(`email_${em}`);
    keys.push({ keyId: `email_${em}`, keyType: 'email', field: 'Email ID', value: em, candidateId: candId, candidateName: candName, ownerHr, ownerHrEmail });
  }

  return keys;
}

async function loadDataset(useLive) {
  if (!useLive) {
    const dataFile = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');
    const raw = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : { candidates: [] };
    return {
      source: fs.existsSync(dataFile) ? 'data/masterMigrationData.json' : 'empty',
      candidates: Array.isArray(raw.candidates) ? raw.candidates : [],
      helper: null
    };
  }

  const helper = require('./firebase-admin-helper.cjs');
  const firestorePkg = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore'));
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const [host, portStr] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    firestorePkg.connectFirestoreEmulator(helper.db, host, Number(portStr) || 8080);
  }
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    const { connectAuthEmulator } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'auth'));
    connectAuthEmulator(helper.auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`);
  }
  const email = process.env.FIREBASE_ADMIN_EMAIL;
  const password = process.env.FIREBASE_ADMIN_PASSWORD;
  if (email && password) {
    await helper.signInWithEmailAndPassword(helper.auth, email, password);
  }

  const snap = await helper.getDocs(helper.collection(helper.db, 'candidates'));
  const candidates = [];
  snap.forEach((d) => candidates.push({ _docId: d.id, ...d.data() }));
  return {
    source: process.env.FIRESTORE_EMULATOR_HOST ? `emulator:${process.env.FIRESTORE_EMULATOR_HOST}` : 'live-firestore',
    candidates,
    helper,
    serverTimestamp: firestorePkg.serverTimestamp
  };
}

async function main() {
  const args = process.argv.slice(2);
  const useLive = args.includes('--live') || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const isApply = args.includes('--apply');

  if (isApply && !useLive) {
    console.error('Refusing --apply without --live or FIRESTORE_EMULATOR_HOST');
    process.exit(1);
  }

  const { source, candidates, helper, serverTimestamp } = await loadDataset(useLive);
  const activeCandidates = candidates.filter((c) => !isDeleted(c));

  const keyOwnerMap = new Map();
  const collisions = [];
  const invalidPhones = [];

  for (const cand of activeCandidates) {
    const cid = String(cand['Candidate ID'] || cand.candidateId || cand._docId || '').trim().toUpperCase();
    const rawMob = String(cand['Mobile Number'] ?? cand.mobile ?? '').trim();
    if (rawMob && !normalizePhone(rawMob)) {
      invalidPhones.push({ candidateId: cid, name: cand['Candidate Name'] || cand.candidateName || '', rawMobile: rawMob });
    }

    for (const k of extractKeys(cand)) {
      if (keyOwnerMap.has(k.keyId)) {
        const first = keyOwnerMap.get(k.keyId);
        collisions.push({
          keyId: k.keyId,
          field: k.field,
          value: k.value,
          winner: { candidateId: first.candidateId, candidateName: first.candidateName, field: first.field },
          colliding: { candidateId: k.candidateId, candidateName: k.candidateName, field: k.field }
        });
      } else {
        keyOwnerMap.set(k.keyId, k);
      }
    }
  }

  console.log('=====================================================');
  console.log(' NovaPulse CRM - candidateKeys Backfill & Collision Audit');
  console.log(` Source: ${source}`);
  console.log(` Mode:   ${isApply ? 'APPLY' : 'DRY-RUN'}`);
  console.log(` Total candidates: ${candidates.length} (Active: ${activeCandidates.length})`);
  console.log(` Unique candidateKeys to maintain: ${keyOwnerMap.size}`);
  console.log(` Existing collisions found: ${collisions.length}`);
  console.log(` Active records with non-standard Mobile Number: ${invalidPhones.length}`);
  console.log('=====================================================\n');

  if (collisions.length > 0) {
    console.log('Collisions (phone / alternate mobile / email):');
    collisions.forEach((col) => {
      console.log(
        `  - ${col.keyId}: ${col.winner.candidateId} (${col.winner.candidateName}, ${col.winner.field}) <-> ${col.colliding.candidateId} (${col.colliding.candidateName}, ${col.colliding.field})`
      );
    });
  }

  if (isApply && helper) {
    const entries = Array.from(keyOwnerMap.values());
    let written = 0;
    for (let i = 0; i < entries.length; i += 450) {
      const chunk = entries.slice(i, i + 450);
      const batch = helper.writeBatch(helper.db);
      for (const kDoc of chunk) {
        batch.set(helper.doc(helper.db, 'candidateKeys', kDoc.keyId), {
          ...kDoc,
          updatedAt: serverTimestamp()
        });
      }
      await batch.commit();
      written += chunk.length;
    }
    console.log(`\nApplied: wrote ${written} candidateKeys documents.`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Backfill script failed:', err);
  process.exit(1);
});
