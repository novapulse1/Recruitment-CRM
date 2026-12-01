/**
 * NovaPulse CRM - Audit & Repair Script: Openings clientId Linking & P3 Master-Data Typos
 *
 * Audits:
 *   1. (P1 #11) Maps existing openings' free-text Client Name -> canonical clientId (CL-xxx) + reports unmatched
 *   2. (P3) Reports opening role/location typos ("inventry" -> "Inventory", "Supervisior" -> "Supervisor", etc.)
 *   3. (P3) Reports client/POC typos ONLY applied when explicit --confirm-client-typos is passed
 *
 * DRY-RUN by default. Makes ZERO Firestore modifications unless --apply is passed.
 * Usage:
 *   node scripts/audit-and-repair-master-data.cjs [--live]
 *   node scripts/audit-and-repair-master-data.cjs --live --apply [--confirm-client-typos]
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.resolve(__dirname, '..', 'data', 'masterMigrationData.json');

const OPENING_ROLE_FIXES = [
  { pattern: /\binventry\b/gi, replacement: 'Inventory' },
  { pattern: /\bsupervisior\b/gi, replacement: 'Supervisor' },
  { pattern: /\bfebric\b/gi, replacement: 'Fabric' },
  { pattern: /\bcompliences\b/gi, replacement: 'Compliance' }
];

const OPENING_LOCATION_FIXES = [
  { pattern: /\bkarol bhag\b/gi, replacement: 'Karol Bagh' },
  { pattern: /\blajpat nagar\b/gi, replacement: 'Lajpat Nagar' }
];

const CLIENT_TYPO_SUGGESTIONS = {
  'Basecop Luxgery': 'Basecop Luxury',
  'Zenith Dentle': 'Zenith Dental',
  Ramfirncop: 'Ramfincorp',
  'The microb': 'The Microbe'
};

const POC_TYPO_SUGGESTIONS = {
  'Hardik Agrwal': 'Hardik Agarwal',
  'Ram chuahan': 'Ram Chauhan',
  'Summit mittal': 'Sumit Mittal',
  'Shama kapoot': 'Shama Kapoor',
  'Chandan watts': 'Chandan Watts',
  'Jugal bajwa': 'Jugal Bajwa',
  'pankaj gupta': 'Pankaj Gupta'
};

function toTitleCase(str) {
  const minorWords = new Set(['or', 'and', 'of', 'in', 'at', 'to', 'for']);
  return String(str || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w, wordIdx) =>
      w
        .split('-')
        .map((part, partIdx) => {
          if (!part) return part;
          if (part.toUpperCase() === part && part.length <= 4) return part; // keep EA, MIS, SEO, HR
          const lower = part.toLowerCase();
          if (wordIdx > 0 && partIdx === 0 && minorWords.has(lower)) return lower;
          return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join('-')
    )
    .join(' ');
}

function fixOpeningText(val, rules) {
  let next = String(val || '').trim();
  for (const r of rules) {
    next = next.replace(r.pattern, r.replacement);
  }
  return toTitleCase(next);
}

async function loadDataset(useLive) {
  if (useLive) {
    const helper = require('./firebase-admin-helper.cjs');
    const { db, auth, collection, getDocs, signInWithEmailAndPassword } = helper;
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (email && password) {
      await signInWithEmailAndPassword(auth, email, password);
    }
    const fetchCol = async (name) => {
      const snap = await getDocs(collection(db, name));
      return snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
    };
    return {
      source: 'Cloud Firestore (live)',
      helper,
      openings: await fetchCol('openings'),
      clients: await fetchCol('clients')
    };
  }

  const master = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  return {
    source: `Local snapshot (${DATA_FILE})`,
    helper: null,
    openings: master.openings || [],
    clients: master.clients || []
  };
}

async function main() {
  const isApply = process.argv.includes('--apply');
  const useLive = process.argv.includes('--live');
  const confirmClientTypos = process.argv.includes('--confirm-client-typos');

  console.log('==================================================================');
  console.log(' NovaPulse CRM - Openings Client Linking & P3 Master-Data Typos');
  console.log(` Mode: ${isApply ? 'APPLY (writing changes to Firestore)' : 'DRY-RUN (read-only preview)'}`);
  console.log('==================================================================\n');

  const data = await loadDataset(useLive);
  console.log(`[Source] ${data.source}`);
  console.log(`Openings: ${data.openings.length}, Clients: ${data.clients.length}\n`);

  const clientByName = new Map();
  for (const cl of data.clients) {
    const name = String(cl.clientName || cl['Client Name'] || '').trim().toLowerCase();
    const id = cl.clientId || cl['Client ID'] || cl._docId;
    if (name && id) {
      clientByName.set(name, { clientId: id, clientName: cl.clientName || cl['Client Name'] });
    }
  }

  const openingLinks = [];
  const unmatchedOpenings = [];
  const openingTypos = [];

  for (const op of data.openings) {
    const opId = op['Opening ID'] || op._docId;
    const rawClient = String(op['Client Name'] || '').trim();
    const matched = clientByName.get(rawClient.toLowerCase());

    if (!matched) {
      unmatchedOpenings.push({ openingId: opId, role: op['Position / Role'], clientName: rawClient || '(empty)' });
    } else if (op.clientId !== matched.clientId) {
      openingLinks.push({
        openingId: opId,
        clientName: matched.clientName,
        currentClientId: op.clientId || '(none)',
        proposedClientId: matched.clientId
      });
    }

    const currentRole = String(op['Position / Role'] || '').trim();
    const fixedRole = fixOpeningText(currentRole, OPENING_ROLE_FIXES);
    const currentLoc = String(op['Job Location (City)'] || '').trim();
    const fixedLoc = currentLoc ? fixOpeningText(currentLoc, OPENING_LOCATION_FIXES) : '';
    const currentAddr = String(op['Office / Interview Address'] || '').trim();
    const fixedAddr = currentAddr ? fixOpeningText(currentAddr, OPENING_LOCATION_FIXES) : '';

    if (
      (fixedRole && fixedRole !== currentRole) ||
      (fixedLoc && fixedLoc !== currentLoc) ||
      (fixedAddr && fixedAddr !== currentAddr)
    ) {
      openingTypos.push({
        openingId: opId,
        currentRole,
        proposedRole: fixedRole,
        currentLoc,
        proposedLoc: fixedLoc
      });
    }
  }

  console.log(`--- [P1 #11] Openings to link with clientId: ${openingLinks.length} ---`);
  if (openingLinks.length > 0) console.table(openingLinks);
  console.log(`--- [P1 #11] Unmatched Opening Clients: ${unmatchedOpenings.length} ---`);
  if (unmatchedOpenings.length > 0) console.table(unmatchedOpenings);

  console.log(`\n--- [P3] Opening Role/Location Typo Fixes: ${openingTypos.length} ---`);
  if (openingTypos.length > 0) console.table(openingTypos);

  const clientTypoChanges = [];
  for (const cl of data.clients) {
    const id = cl.clientId || cl['Client ID'] || cl._docId;
    const name = String(cl.clientName || '').trim();
    const poc = String(cl.contactPerson || '').trim();
    const proposedName = CLIENT_TYPO_SUGGESTIONS[name];
    const proposedPoc = POC_TYPO_SUGGESTIONS[poc];
    if (proposedName || proposedPoc) {
      clientTypoChanges.push({
        clientId: id,
        currentName: name,
        proposedName: proposedName || name,
        currentPoc: poc,
        proposedPoc: proposedPoc || poc
      });
    }
  }

  console.log(`\n--- [P3] Client / POC Typo Suggestions (requires confirmation): ${clientTypoChanges.length} ---`);
  if (clientTypoChanges.length > 0) console.table(clientTypoChanges);

  if (!isApply) {
    console.log('\n[DRY-RUN COMPLETE] 0 Firestore records modified.');
    console.log('To apply Opening clientId & Opening typos (after review):');
    console.log('  ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/audit-and-repair-master-data.cjs --live --apply');
    console.log('To ALSO apply Client & POC typos (only after explicit confirmation):');
    console.log('  ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/audit-and-repair-master-data.cjs --live --apply --confirm-client-typos\n');
    return;
  }

  if (!useLive || !data.helper) {
    console.error('[ERROR] --apply requires --live.');
    process.exit(1);
  }

  const { db, doc, setDoc } = data.helper;
  for (const link of openingLinks) {
    await setDoc(doc(db, 'openings', link.openingId), { clientId: link.proposedClientId, 'Client Name': link.clientName }, { merge: true });
  }
  for (const t of openingTypos) {
    await setDoc(
      doc(db, 'openings', t.openingId),
      { 'Position / Role': t.proposedRole, ...(t.proposedLoc ? { 'Job Location (City)': t.proposedLoc } : {}) },
      { merge: true }
    );
  }
  if (confirmClientTypos) {
    for (const ct of clientTypoChanges) {
      await setDoc(
        doc(db, 'clients', ct.clientId),
        { clientName: ct.proposedName, contactPerson: ct.proposedPoc },
        { merge: true }
      );
    }
  } else if (clientTypoChanges.length > 0) {
    console.log('[INFO] Skipped Client/POC typos because --confirm-client-typos was not provided.');
  }

  console.log('\n[APPLY COMPLETE] Master data repair finished.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[FATAL]', err);
    process.exit(1);
  });
}

module.exports = { main };
