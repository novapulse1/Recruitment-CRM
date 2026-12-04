import type { Candidate, Client, DuplicateLogEntry, HRRecord, RBACUser } from '../types';
import { PIPELINE_STAGES, type PipelineStage } from '../config.ts';
import {
  normalizePhoneNumber,
  isValidIndianMobile,
  isValidEmail,
  isValidCandidateId,
  parseCandidateIdNumber,
  normalizePersonName,
  normalizeConnectStatus,
  shouldAutoConnectCandidate,
  resolveAutoPipelineStage
} from './formatters.ts';
import { normalizeRoleWithSynonyms, resolveRecruiterByNameOrEmail } from './crmMetrics.ts';

export type DuplicateStrategy = 'skip' | 'update' | 'hold';

export interface CsvValidationRow {
  rowIndex: number;
  raw: Record<string, any>;
  extracted: Partial<Candidate>;
  normalizedPhone: string;
  candidateIdProvided: string;
  idExistsInDb: boolean;
  /** 'New' = ready insert, 'UpsertUpdate' = matched by Candidate ID under upsert mode, 'Duplicate' = phone/email duplicate (or existing ID collision when upsert off), 'Error' = invalid */
  status: 'Ready' | 'UpsertUpdate' | 'Duplicate' | 'Error';
  errorMessages: string[];
  duplicateMatch?: Candidate;
  duplicateReason?: string;
  duplicateMatchType?: 'Candidate ID' | 'Mobile Number' | 'Email ID';
  matchedValue?: string;
  unknownClient?: string;
  unknownHR?: string;
}

export interface CsvImportPlan {
  toCreateWithPreservedId: Candidate[];
  toCreateNeedingNewId: Candidate[];
  toCreate: Candidate[];
  toUpdate: { candidateId: string; patch: Partial<Candidate> }[];
  duplicateLogs: Partial<DuplicateLogEntry>[];
  newByPreservedIdCount: number;
  newGeneratedIdCount: number;
  updatedByIdCount: number;
  updatedByDupCount: number;
  duplicateByPhoneOrEmailCount: number;
  invalidCount: number;
  skippedCount: number;
  totalToProcess: number;
  highestImportedIdNum: number;
  missingFieldCounts: {
    missingClient: number;
    missingHR: number;
    missingRole: number;
    missingIndustry: number;
  };
}

export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (chunkSize <= 0) return [items];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    out.push(items.slice(i, i + chunkSize));
  }
  return out;
}

export function validateAndNormalizeCsvRows(params: {
  rawRows: Record<string, any>[];
  columnMapping: Record<string, string>;
  existingCandidates: Candidate[];
  remoteExistingIds?: Set<string>;
  availableClientNames?: string[];
  clientRemaps?: Record<string, string>;
  uniqueHRs?: string[];
  hrs?: HRRecord[];
  users?: Array<Partial<RBACUser> & { uid?: string; name?: string; email?: string; role?: string }>;
  allowedRoles?: string[];
  upsertById?: boolean;
}): CsvValidationRow[] {
  const {
    rawRows,
    columnMapping,
    existingCandidates,
    remoteExistingIds = new Set<string>(),
    availableClientNames = [],
    clientRemaps = {},
    uniqueHRs = [],
    hrs = [],
    users = [],
    allowedRoles = [],
    upsertById = false
  } = params;

  const phoneMap = new Map<string, Candidate>();
  const emailMap = new Map<string, Candidate>();
  const candidateIdMap = new Map<string, Candidate>();

  existingCandidates.forEach((c) => {
    const cid = String(c['Candidate ID'] || '').trim().toUpperCase();
    if (cid) candidateIdMap.set(cid, c);

    const p1 = normalizePhoneNumber(c['Mobile Number']);
    if (p1 && p1.length === 10) phoneMap.set(p1, c);

    const p2 = normalizePhoneNumber(c['Alternate Mobile']);
    if (p2 && p2.length === 10) phoneMap.set(p2, c);

    const em = String(c['Email ID'] || '').toLowerCase().trim();
    if (em) emailMap.set(em, c);
  });

  const seenFilePhones = new Map<string, number>();
  const seenFileEmails = new Map<string, number>();
  const seenFileIds = new Map<string, number>();

  return rawRows.map((rawRow, idx) => {
    const extracted: Partial<Candidate> = {};
    Object.entries(columnMapping).forEach(([csvCol, stdField]) => {
      if (stdField && stdField !== '__SKIP__') {
        const val = rawRow[csvCol];
        if (val !== undefined && val !== null) {
          extracted[stdField as keyof Candidate] = String(val).trim();
        }
      }
    });

    const errors: string[] = [];

    // 0. Candidate ID normalization & format check
    const rawCandidateId = String(extracted['Candidate ID'] || '').trim().toUpperCase();
    if (rawCandidateId) {
      if (!isValidCandidateId(rawCandidateId)) {
        errors.push(`Invalid Candidate ID format "${rawCandidateId}" (expected NP-CAN-000123)`);
      } else {
        extracted['Candidate ID'] = rawCandidateId;
      }
    } else {
      delete extracted['Candidate ID'];
    }

    // 1. Candidate Name normalization (trim + strip stray punctuation like "Kour.(")
    const normalizedName = normalizePersonName(extracted['Candidate Name']);
    extracted['Candidate Name'] = normalizedName;
    if (!normalizedName) {
      errors.push('Missing Candidate Name');
    }

    // 2. Primary Mobile validation (10-digit Indian mobile)
    const rawMobile = String(extracted['Mobile Number'] || '');
    const normMobile = normalizePhoneNumber(rawMobile);
    if (!rawMobile.trim()) {
      errors.push('Missing Mobile Number');
    } else if (!isValidIndianMobile(normMobile)) {
      errors.push(`Invalid 10-digit Indian mobile: "${rawMobile}"`);
    } else {
      extracted['Mobile Number'] = normMobile;
    }

    // 3. Alternate Mobile validation
    const rawAltMobile = String(extracted['Alternate Mobile'] || '');
    const normAltMobile = normalizePhoneNumber(rawAltMobile);
    if (rawAltMobile.trim()) {
      if (!isValidIndianMobile(normAltMobile)) {
        errors.push(`Invalid 10-digit Alternate Mobile: "${rawAltMobile}"`);
      } else {
        extracted['Alternate Mobile'] = normAltMobile;
      }
    }

    // 4. Email validation (when provided)
    const rawEmail = String(extracted['Email ID'] || '').toLowerCase().trim();
    if (rawEmail) {
      if (!isValidEmail(rawEmail)) {
        errors.push(`Invalid Email Address: "${extracted['Email ID']}"`);
      } else {
        extracted['Email ID'] = rawEmail;
      }
    }

    // 5. Role synonym normalization
    if (extracted['Designation Applied']) {
      extracted['Designation Applied'] = normalizeRoleWithSynonyms(
        extracted['Designation Applied'],
        allowedRoles
      );
    }

    // 6. Connect Status normalization
    if (extracted['Connect Status']) {
      extracted['Connect Status'] = normalizeConnectStatus(extracted['Connect Status']);
    }

    // 7. ID & Duplicate resolution
    const validProvidedId = rawCandidateId && isValidCandidateId(rawCandidateId) ? rawCandidateId : '';
    const existingById = validProvidedId ? candidateIdMap.get(validProvidedId) : undefined;
    const idExistsInDb = Boolean(existingById || (validProvidedId && remoteExistingIds.has(validProvidedId)));

    let duplicateMatch: Candidate | undefined = undefined;
    let duplicateReason: string | undefined = undefined;
    let duplicateMatchType: 'Candidate ID' | 'Mobile Number' | 'Email ID' | undefined = undefined;
    let matchedValue: string | undefined = undefined;

    if (validProvidedId && seenFileIds.has(validProvidedId)) {
      errors.push(`Duplicate Candidate ID inside CSV (same as row #${seenFileIds.get(validProvidedId)! + 1})`);
    }
    if (validProvidedId && !seenFileIds.has(validProvidedId)) {
      seenFileIds.set(validProvidedId, idx);
    }

    const isUpsertMatch = Boolean(validProvidedId && idExistsInDb && upsertById);

    // Check phone/email duplicates only when not explicitly matched for ID upsert
    if (!isUpsertMatch) {
      if (validProvidedId && idExistsInDb && !upsertById) {
        duplicateMatch = existingById;
        duplicateReason = `Candidate ID ${validProvidedId} already exists in Firestore (enable Upsert by ID to update)`;
        duplicateMatchType = 'Candidate ID';
        matchedValue = validProvidedId;
      } else if (normMobile.length === 10) {
        if (phoneMap.has(normMobile)) {
          duplicateMatch = phoneMap.get(normMobile);
          duplicateReason = `Mobile matches existing candidate ${duplicateMatch?.['Candidate ID']} (${duplicateMatch?.['Candidate Name']})`;
          duplicateMatchType = 'Mobile Number';
          matchedValue = normMobile;
        } else if (seenFilePhones.has(normMobile)) {
          duplicateReason = `Duplicate mobile inside uploaded file (same as row #${seenFilePhones.get(normMobile)! + 1})`;
          duplicateMatchType = 'Mobile Number';
          matchedValue = normMobile;
        }
      }

      if (!duplicateMatch && !duplicateReason && rawEmail) {
        if (emailMap.has(rawEmail)) {
          duplicateMatch = emailMap.get(rawEmail);
          duplicateReason = `Email matches existing candidate ${duplicateMatch?.['Candidate ID']} (${duplicateMatch?.['Candidate Name']})`;
          duplicateMatchType = 'Email ID';
          matchedValue = rawEmail;
        } else if (seenFileEmails.has(rawEmail)) {
          duplicateReason = `Duplicate email inside uploaded file (same as row #${seenFileEmails.get(rawEmail)! + 1})`;
          duplicateMatchType = 'Email ID';
          matchedValue = rawEmail;
        }
      }
    }

    if (normMobile.length === 10 && !seenFilePhones.has(normMobile)) {
      seenFilePhones.set(normMobile, idx);
    }
    if (rawEmail && !seenFileEmails.has(rawEmail)) {
      seenFileEmails.set(rawEmail, idx);
    }

    // 8. Client validation & remap
    let rawClient = String(extracted['Client Name'] || '').trim();
    let unknownClient: string | undefined = undefined;
    if (rawClient) {
      const remapped = clientRemaps[rawClient];
      if (remapped !== undefined) {
        rawClient = remapped;
        extracted['Client Name'] = remapped;
      }
      if (rawClient && availableClientNames.length > 0 && !availableClientNames.includes(rawClient)) {
        unknownClient = rawClient;
      }
    }

    // 9. HR validation & automatic HR Email lookup
    const rawHR = String(extracted['Assigned HR'] || '').trim();
    let unknownHR: string | undefined = undefined;
    if (rawHR) {
      const resolvedHR = resolveRecruiterByNameOrEmail(rawHR, hrs, users);
      if (resolvedHR) {
        extracted['Assigned HR'] = resolvedHR.hrName;
        if (!extracted['HR Email']) {
          extracted['HR Email'] = resolvedHR.hrEmail;
        }
      } else if (uniqueHRs.length > 0 && !uniqueHRs.includes(rawHR)) {
        unknownHR = rawHR;
      }
    }

    // 10. Pipeline Stage resolution (sensible default when stage missing/invalid)
    let stage = String(extracted['Pipeline Stage'] || '').trim();
    if (!stage || !PIPELINE_STAGES.includes(stage as PipelineStage)) {
      if (extracted['Joining Date']) {
        stage = 'Joined';
      } else if (extracted['Interview Date']) {
        stage = 'Interview Scheduled';
      } else {
        stage = resolveAutoPipelineStage({ assignedHR: extracted['Assigned HR'], currentStage: '' }) || 'Unassigned';
      }
    } else if (extracted['Assigned HR'] && stage === 'Unassigned') {
      stage = 'Assigned – Not Called';
    }
    extracted['Pipeline Stage'] = stage;

    // 11. Auto Connect Status when disposition/stage already progressed
    if (shouldAutoConnectCandidate(extracted)) {
      extracted['Connect Status'] = 'Connect';
    } else if (!extracted['Connect Status']) {
      extracted['Connect Status'] = 'Pending';
    }

    let status: CsvValidationRow['status'] = 'Ready';
    if (errors.length > 0) {
      status = 'Error';
    } else if (isUpsertMatch) {
      status = 'UpsertUpdate';
      duplicateMatch = existingById;
    } else if (duplicateMatch || duplicateReason) {
      status = 'Duplicate';
    }

    return {
      rowIndex: idx,
      raw: rawRow,
      extracted,
      normalizedPhone: normMobile,
      candidateIdProvided: validProvidedId,
      idExistsInDb,
      status,
      errorMessages: errors,
      duplicateMatch,
      duplicateReason,
      duplicateMatchType,
      matchedValue,
      unknownClient,
      unknownHR
    };
  });
}

export function buildCsvImportPlan(params: {
  validatedRows: CsvValidationRow[];
  duplicateStrategy: DuplicateStrategy;
  clients: Client[];
  detectedByEmail: string;
}): CsvImportPlan {
  const { validatedRows, duplicateStrategy, clients, detectedByEmail } = params;

  const clientNameToIdMap = new Map<string, string>();
  clients.forEach((c) => {
    const name = String(c.clientName || c['Client Name'] || '').trim().toLowerCase();
    const cid = String(c.clientId || c['Client ID'] || '').trim();
    if (name && cid) clientNameToIdMap.set(name, cid);
  });

  const attachClientId = (obj: Partial<Candidate>) => {
    if (obj['Client Name']) {
      const cId = clientNameToIdMap.get(String(obj['Client Name']).toLowerCase().trim());
      if (cId) obj.clientId = cId;
    }
  };

  const toCreateWithPreservedId: Candidate[] = [];
  const toCreateNeedingNewId: Candidate[] = [];
  const toUpdate: { candidateId: string; patch: Partial<Candidate> }[] = [];
  const duplicateLogs: Partial<DuplicateLogEntry>[] = [];

  let updatedByIdCount = 0;
  let updatedByDupCount = 0;
  let duplicateByPhoneOrEmailCount = 0;
  let invalidCount = 0;
  let skippedCount = 0;
  let highestImportedIdNum = 0;

  const trackImportedId = (id: string | undefined) => {
    const num = parseCandidateIdNumber(id);
    if (num !== null && num > highestImportedIdNum) {
      highestImportedIdNum = num;
    }
  };

  const buildUpdatePatch = (extracted: Partial<Candidate>, existing?: Candidate): Partial<Candidate> => {
    const patch: Partial<Candidate> = {};
    Object.entries(extracted).forEach(([k, v]) => {
      if (v !== undefined && v !== '' && k !== 'Candidate ID') {
        (patch as any)[k] = v;
      }
    });
    attachClientId(patch);
    patch['Record Version'] = Number(existing?.['Record Version'] || 1) + 1;
    return patch;
  };

  validatedRows.forEach((row) => {
    if (row.status === 'Error') {
      invalidCount++;
      skippedCount++;
      return;
    }

    if (row.status === 'UpsertUpdate' && row.candidateIdProvided) {
      const patch = buildUpdatePatch(row.extracted, row.duplicateMatch);
      toUpdate.push({ candidateId: row.candidateIdProvided, patch });
      trackImportedId(row.candidateIdProvided);
      updatedByIdCount++;
      return;
    }

    if (row.status === 'Duplicate') {
      duplicateByPhoneOrEmailCount++;

      // Log phone/email duplicate detection into `duplicates` collection
      if (row.duplicateMatchType === 'Mobile Number' || row.duplicateMatchType === 'Email ID') {
        duplicateLogs.push({
          'Candidate ID (new/incoming)': row.candidateIdProvided || 'CSV_ROW_' + (row.rowIndex + 1),
          'Candidate Name': String(row.extracted['Candidate Name'] || ''),
          'Matched Candidate ID': row.duplicateMatch?.['Candidate ID'] || 'IN_FILE_DUPLICATE',
          'Matched Candidate Name': row.duplicateMatch?.['Candidate Name'] || '',
          'Match Type': row.duplicateMatchType,
          'Matched Value': row.matchedValue || row.normalizedPhone || '',
          'Detected By': detectedByEmail,
          'Decision': duplicateStrategy.toUpperCase(),
          'Reviewed By': detectedByEmail,
          'Review Date': new Date().toLocaleDateString('en-GB'),
          Notes: row.duplicateReason || 'Detected during CSV import'
        });
      }

      if (duplicateStrategy === 'skip') {
        skippedCount++;
        return;
      }

      if (duplicateStrategy === 'update') {
        if (row.duplicateMatch?.['Candidate ID']) {
          const patch = buildUpdatePatch(row.extracted, row.duplicateMatch);
          toUpdate.push({
            candidateId: row.duplicateMatch['Candidate ID'],
            patch
          });
          trackImportedId(row.duplicateMatch['Candidate ID']);
          updatedByDupCount++;
        } else {
          skippedCount++;
        }
        return;
      }

      if (duplicateStrategy === 'hold') {
        const candidateData: Partial<Candidate> = {
          ...row.extracted,
          'Pipeline Stage': 'DUPLICATE HOLD',
          'Duplicate Of': row.duplicateMatch?.['Candidate ID'] || 'Existing Match',
          Remarks: [
            row.extracted.Remarks,
            `[Imported as Duplicate of ${row.duplicateMatch?.['Candidate ID'] || 'record'}]`
          ]
            .filter(Boolean)
            .join(' | ')
        };
        attachClientId(candidateData);

        if (row.candidateIdProvided && !row.idExistsInDb) {
          candidateData['Candidate ID'] = row.candidateIdProvided;
          trackImportedId(row.candidateIdProvided);
          toCreateWithPreservedId.push(candidateData as Candidate);
        } else {
          delete candidateData['Candidate ID'];
          toCreateNeedingNewId.push(candidateData as Candidate);
        }
        return;
      }
    }

    // Ready status (brand new record)
    if (row.status === 'Ready') {
      const candidateData: Partial<Candidate> = {
        ...row.extracted,
        'Mobile Number': row.normalizedPhone || String(row.extracted['Mobile Number'] || '')
      };
      attachClientId(candidateData);

      if (row.candidateIdProvided && !row.idExistsInDb) {
        candidateData['Candidate ID'] = row.candidateIdProvided;
        trackImportedId(row.candidateIdProvided);
        toCreateWithPreservedId.push(candidateData as Candidate);
      } else {
        delete candidateData['Candidate ID'];
        toCreateNeedingNewId.push(candidateData as Candidate);
      }
    }
  });

  const toCreate = [...toCreateWithPreservedId, ...toCreateNeedingNewId];
  const allPlanned = [...toCreate, ...toUpdate.map((u) => u.patch)];
  const missingFieldCounts = {
    missingClient: allPlanned.filter((r) => !String(r['Client Name'] || '').trim()).length,
    missingHR: allPlanned.filter((r) => !String(r['Assigned HR'] || '').trim()).length,
    missingRole: allPlanned.filter((r) => !String(r['Designation Applied'] || '').trim()).length,
    missingIndustry: allPlanned.filter((r) => !String(r['Industry'] || '').trim()).length
  };

  return {
    toCreateWithPreservedId,
    toCreateNeedingNewId,
    toCreate,
    toUpdate,
    duplicateLogs,
    newByPreservedIdCount: toCreateWithPreservedId.length,
    newGeneratedIdCount: toCreateNeedingNewId.length,
    updatedByIdCount,
    updatedByDupCount,
    duplicateByPhoneOrEmailCount,
    invalidCount,
    skippedCount,
    totalToProcess: toCreate.length + toUpdate.length,
    highestImportedIdNum,
    missingFieldCounts
  };
}
