import type { Candidate, Client, DuplicateLogEntry, HRRecord, RBACUser } from '../types';
import { PIPELINE_STAGES, type PipelineStage } from '../config.ts';
import {
  normalizePhoneNumber,
  isValidIndianMobile,
  isValidEmail,
  isValidCandidateId,
  isSoftDeletedRecord,
  parseCandidateIdNumber,
  normalizePersonName,
  normalizeConnectStatus
} from './formatters.ts';
import { applyCandidateSaveRules } from './dispositionRules.ts';
import {
  formatCsvDuplicateReason,
  normalizeEmailStrict,
  type CandidateKeyField
} from './candidateKeys.ts';
import { normalizeRoleWithSynonyms, resolveRecruiterByNameOrEmail } from './crmMetrics.ts';

export interface CsvRejectedRow {
  rowIndex: number;
  rowNumber: number;
  candidateName: string;
  matchedField: CandidateKeyField | 'Validation';
  matchedValue: string;
  reason: string;
  existingCandidateId?: string;
  existingCandidateName?: string;
  existingOwnerHr?: string;
  raw: Record<string, any>;
}

export interface CsvValidationRow {
  rowIndex: number;
  raw: Record<string, any>;
  extracted: Partial<Candidate>;
  normalizedPhone: string;
  normalizedAltPhone: string;
  normalizedEmail: string;
  candidateIdProvided: string;
  idExistsInDb: boolean;
  /** 'Ready' = new insert, 'UpsertUpdate' = Super Admin ID upsert, 'Duplicate' = rejected duplicate, 'Error' = invalid */
  status: 'Ready' | 'UpsertUpdate' | 'Duplicate' | 'Error';
  errorMessages: string[];
  duplicateMatch?: Candidate;
  duplicateReason?: string;
  duplicateMatchType?: CandidateKeyField;
  matchedValue?: string;
  matchedOwnerHr?: string;
  unknownClient?: string;
  unknownHR?: string;
}

export interface CsvImportPlan {
  toCreateWithPreservedId: Candidate[];
  toCreateNeedingNewId: Candidate[];
  toCreate: Candidate[];
  toUpdate: { candidateId: string; patch: Partial<Candidate>; rowNumber?: number; raw?: Record<string, any> }[];
  duplicateLogs: Partial<DuplicateLogEntry>[];
  rejectedRows: CsvRejectedRow[];
  newByPreservedIdCount: number;
  newGeneratedIdCount: number;
  updatedByIdCount: number;
  duplicateByPhoneOrEmailCount: number;
  invalidCount: number;
  rejectedCount: number;
  totalToProcess: number;
  highestImportedIdNum: number;
  missingFieldCounts: {
    missingClient: number;
    missingHR: number;
    missingRole: number;
    missingIndustry: number;
  };
}

const LEGACY_FIELD_TO_CAMEL: Record<string, keyof Candidate> = {
  'Candidate ID': 'candidateId',
  'Candidate Name': 'candidateName',
  'Mobile Number': 'mobile',
  'Alternate Mobile': 'alternateMobile',
  'Email ID': 'email',
  'Designation Applied': 'designation',
  'Current Location': 'currentLocation',
  'Experience': 'experience',
  'Current Salary': 'currentSalary',
  'Expected Salary': 'expectedSalary',
  'Notice Period': 'noticePeriod',
  'Source': 'source',
  'Client Name': 'clientName',
  'Assigned HR': 'assignedHR',
  'HR Email': 'hrEmail',
  'Calling Disposition': 'callingDisposition',
  'Sub-Disposition': 'subDisposition',
  'Pipeline Stage': 'pipelineStage',
  'Connect Status': 'connectStatus',
  'Interview Date': 'interviewDate',
  'Joining Date': 'joiningDate',
  'Remarks': 'remarks',
  'Industry': 'industry'
};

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

  (existingCandidates || []).forEach((c) => {
    if (!c || isSoftDeletedRecord(c)) return;
    const cid = String(c.candidateId || c['Candidate ID'] || '').trim().toUpperCase();
    if (cid) candidateIdMap.set(cid, c);

    const p1 = normalizePhoneNumber(c.mobile ?? c['Mobile Number']);
    if (isValidIndianMobile(p1) && !phoneMap.has(p1)) phoneMap.set(p1, c);

    const p2 = normalizePhoneNumber(c.alternateMobile ?? c['Alternate Mobile']);
    if (isValidIndianMobile(p2) && !phoneMap.has(p2)) phoneMap.set(p2, c);

    const em = normalizeEmailStrict(c.email ?? c['Email ID']);
    if (em && !emailMap.has(em)) emailMap.set(em, c);
  });

  const seenFilePhones = new Map<string, { rowIndex: number; name: string }>();
  const seenFileEmails = new Map<string, { rowIndex: number; name: string }>();
  const seenFileIds = new Map<string, { rowIndex: number; name: string }>();

  return rawRows.map((rawRow, idx) => {
    const extracted: Partial<Candidate> = {};
    Object.entries(columnMapping).forEach(([csvCol, rawStdField]) => {
      if (rawStdField && rawStdField !== '__SKIP__') {
        const stdField = LEGACY_FIELD_TO_CAMEL[rawStdField] || (rawStdField as keyof Candidate);
        const val = rawRow[csvCol];
        if (val !== undefined && val !== null) {
          (extracted as any)[stdField] = String(val).trim();
        }
      }
    });

    const errors: string[] = [];

    // 0. Candidate ID normalization & format check
    const rawCandidateId = String(extracted.candidateId || '').trim().toUpperCase();
    if (rawCandidateId) {
      if (!isValidCandidateId(rawCandidateId)) {
        errors.push(`Invalid Candidate ID format "${rawCandidateId}" (expected NP-CAN-000123)`);
      } else {
        extracted.candidateId = rawCandidateId;
      }
    } else {
      delete extracted.candidateId;
    }

    // 1. Candidate Name normalization
    const normalizedName = normalizePersonName(extracted.candidateName);
    extracted.candidateName = normalizedName;
    if (!normalizedName) {
      errors.push('Missing Candidate Name');
    }

    // 2. Primary Mobile validation
    const rawMobile = String(extracted.mobile || '');
    const normMobile = normalizePhoneNumber(rawMobile);
    const validMobile = isValidIndianMobile(normMobile);
    if (!rawMobile.trim()) {
      errors.push('Missing Mobile Number');
    } else if (!validMobile) {
      errors.push(`Invalid 10-digit Indian mobile: "${rawMobile}"`);
    } else {
      extracted.mobile = normMobile;
    }

    // 3. Alternate Mobile validation
    const rawAltMobile = String(extracted.alternateMobile || '');
    const normAltMobile = normalizePhoneNumber(rawAltMobile);
    const validAltMobile = Boolean(rawAltMobile.trim() && isValidIndianMobile(normAltMobile));
    if (rawAltMobile.trim()) {
      if (!validAltMobile) {
        errors.push(`Invalid 10-digit Alternate Mobile: "${rawAltMobile}"`);
      } else {
        extracted.alternateMobile = normAltMobile;
      }
    }

    // 4. Email validation
    const rawEmailInput = String(extracted.email || '').trim();
    const normEmail = rawEmailInput && rawEmailInput !== '-' ? rawEmailInput.toLowerCase() : '';
    if (normEmail) {
      if (!isValidEmail(normEmail)) {
        errors.push(`Invalid Email Address: "${extracted.email}"`);
      } else {
        extracted.email = normEmail;
      }
    }

    // 5. Role synonym normalization
    if (extracted.designation) {
      extracted.designation = normalizeRoleWithSynonyms(extracted.designation, allowedRoles);
    }

    // 6. Connect Status normalization (respect explicit CSV value; default Pending)
    if (extracted.connectStatus) {
      extracted.connectStatus = normalizeConnectStatus(extracted.connectStatus);
    }

    // 7. ID & strict cross-field duplicate detection
    const validProvidedId = rawCandidateId && isValidCandidateId(rawCandidateId) ? rawCandidateId : '';
    const existingById = validProvidedId ? candidateIdMap.get(validProvidedId) : undefined;
    const idExistsInDb = Boolean(existingById || (validProvidedId && remoteExistingIds.has(validProvidedId)));

    let duplicateMatch: Candidate | undefined = undefined;
    let duplicateReason: string | undefined = undefined;
    let duplicateMatchType: CandidateKeyField | undefined = undefined;
    let matchedValue: string | undefined = undefined;
    let matchedOwnerHr: string | undefined = undefined;

    if (validProvidedId && seenFileIds.has(validProvidedId)) {
      const first = seenFileIds.get(validProvidedId)!;
      duplicateReason = `Duplicate Candidate ID inside CSV (same as row #${first.rowIndex + 1}${first.name ? ` – ${first.name}` : ''})`;
      duplicateMatchType = 'Candidate ID';
      matchedValue = validProvidedId;
    }
    if (validProvidedId && !seenFileIds.has(validProvidedId)) {
      seenFileIds.set(validProvidedId, { rowIndex: idx, name: normalizedName });
    }

    const isUpsertMatch = Boolean(validProvidedId && idExistsInDb && upsertById && !duplicateReason);

    const setExistingMatch = (match: Candidate, field: CandidateKeyField, value: string) => {
      duplicateMatch = match;
      duplicateMatchType = field;
      matchedValue = value;
      matchedOwnerHr = String(match.assignedHR || match['Assigned HR'] || 'Unassigned').trim() || 'Unassigned';
      duplicateReason = formatCsvDuplicateReason({
        candidateId: match.candidateId || match['Candidate ID'],
        candidateName: match.candidateName || match['Candidate Name'],
        ownerHr: matchedOwnerHr
      });
    };

    const setInFileMatch = (first: { rowIndex: number; name: string }, field: CandidateKeyField, value: string) => {
      duplicateMatchType = field;
      matchedValue = value;
      duplicateReason = `Duplicate ${field} inside CSV (already in row #${first.rowIndex + 1}${first.name ? ` – ${first.name}` : ''})`;
    };

    if (!duplicateReason && validProvidedId && idExistsInDb && !upsertById) {
      if (existingById) {
        setExistingMatch(existingById, 'Candidate ID', validProvidedId);
      } else {
        duplicateMatchType = 'Candidate ID';
        matchedValue = validProvidedId;
        duplicateReason = `Already exists as ${validProvidedId} in Firestore`;
      }
    }

    if (!duplicateReason && validMobile) {
      const dbMatch = phoneMap.get(normMobile);
      const dbMatchCid = String(dbMatch?.candidateId || dbMatch?.['Candidate ID'] || '').toUpperCase();
      if (dbMatch && (!isUpsertMatch || dbMatchCid !== validProvidedId)) {
        setExistingMatch(dbMatch, 'Mobile Number', normMobile);
      } else if (seenFilePhones.has(normMobile)) {
        const first = seenFilePhones.get(normMobile)!;
        setInFileMatch(first, 'Mobile Number', normMobile);
      }
    }

    if (!duplicateReason && validAltMobile) {
      const dbMatch = phoneMap.get(normAltMobile);
      const dbMatchCid = String(dbMatch?.candidateId || dbMatch?.['Candidate ID'] || '').toUpperCase();
      if (dbMatch && (!isUpsertMatch || dbMatchCid !== validProvidedId)) {
        setExistingMatch(dbMatch, 'Alternate Mobile', normAltMobile);
      } else if (seenFilePhones.has(normAltMobile)) {
        const first = seenFilePhones.get(normAltMobile)!;
        setInFileMatch(first, 'Alternate Mobile', normAltMobile);
      }
    }

    if (!duplicateReason && normEmail && isValidEmail(normEmail)) {
      const dbMatch = emailMap.get(normEmail);
      const dbMatchCid = String(dbMatch?.candidateId || dbMatch?.['Candidate ID'] || '').toUpperCase();
      if (dbMatch && (!isUpsertMatch || dbMatchCid !== validProvidedId)) {
        setExistingMatch(dbMatch, 'Email ID', normEmail);
      } else if (seenFileEmails.has(normEmail)) {
        const first = seenFileEmails.get(normEmail)!;
        setInFileMatch(first, 'Email ID', normEmail);
      }
    }

    if (errors.length === 0 && !duplicateReason) {
      if (validMobile && !seenFilePhones.has(normMobile)) {
        seenFilePhones.set(normMobile, { rowIndex: idx, name: normalizedName });
      }
      if (validAltMobile && !seenFilePhones.has(normAltMobile)) {
        seenFilePhones.set(normAltMobile, { rowIndex: idx, name: normalizedName });
      }
      if (normEmail && isValidEmail(normEmail) && !seenFileEmails.has(normEmail)) {
        seenFileEmails.set(normEmail, { rowIndex: idx, name: normalizedName });
      }
    }

    // 8. Client validation & remap
    let rawClient = String(extracted.clientName || '').trim();
    let unknownClient: string | undefined = undefined;
    if (rawClient) {
      const remapped = clientRemaps[rawClient];
      if (remapped !== undefined) {
        rawClient = remapped;
        extracted.clientName = remapped;
      }
      if (rawClient && availableClientNames.length > 0 && !availableClientNames.includes(rawClient)) {
        unknownClient = rawClient;
      }
    }

    // 9. HR validation & automatic HR Email lookup
    const rawHR = String(extracted.assignedHR || '').trim();
    let unknownHR: string | undefined = undefined;
    if (rawHR) {
      const resolvedHR = resolveRecruiterByNameOrEmail(rawHR, hrs, users);
      if (resolvedHR) {
        extracted.assignedHR = resolvedHR.hrName;
        if (!extracted.hrEmail) {
          extracted.hrEmail = resolvedHR.hrEmail;
        }
      } else if (uniqueHRs.length > 0 && !uniqueHRs.includes(rawHR)) {
        unknownHR = rawHR;
      }
    }

    // 10. Explicit disposition + stage save rules
    if (!extracted.callingDisposition) {
      extracted.callingDisposition = 'Not Called';
    }
    if (extracted.connectStatus === 'Pending' && extracted.callingDisposition !== 'Not Called') {
      delete extracted.connectStatus;
    }
    const providedStage = String(extracted.pipelineStage || '').trim();
    const validStage = providedStage && PIPELINE_STAGES.includes(providedStage as PipelineStage) ? providedStage : '';
    if (validStage) {
      extracted.pipelineStage = validStage;
    } else {
      delete extracted.pipelineStage;
    }

    const { resolvedPatch } = applyCandidateSaveRules({
      existing: null,
      incomingPatch: extracted
    });
    Object.assign(extracted, resolvedPatch);

    if (!extracted.connectStatus) {
      extracted.connectStatus = 'Pending';
    }

    let status: CsvValidationRow['status'] = 'Ready';
    if (errors.length > 0) {
      status = 'Error';
    } else if (duplicateMatch || duplicateReason) {
      status = 'Duplicate';
    } else if (isUpsertMatch) {
      status = 'UpsertUpdate';
      duplicateMatch = existingById;
    }

    return {
      rowIndex: idx,
      raw: rawRow,
      extracted,
      normalizedPhone: validMobile ? normMobile : '',
      normalizedAltPhone: validAltMobile ? normAltMobile : '',
      normalizedEmail: isValidEmail(normEmail) ? normEmail : '',
      candidateIdProvided: validProvidedId,
      idExistsInDb,
      status,
      errorMessages: errors,
      duplicateMatch,
      duplicateReason,
      duplicateMatchType,
      matchedValue,
      matchedOwnerHr,
      unknownClient,
      unknownHR
    };
  });
}

export function buildCsvImportPlan(params: {
  validatedRows: CsvValidationRow[];
  clients: Client[];
  detectedByEmail: string;
}): CsvImportPlan {
  const { validatedRows, clients, detectedByEmail } = params;

  const clientNameToIdMap = new Map<string, string>();
  clients.forEach((c) => {
    const name = String(c.clientName || '').trim().toLowerCase();
    const cid = String(c.clientId || '').trim();
    if (name && cid) clientNameToIdMap.set(name, cid);
  });

  const attachClientId = (obj: Partial<Candidate>) => {
    if (obj.clientName) {
      const cId = clientNameToIdMap.get(String(obj.clientName).toLowerCase().trim());
      if (cId) obj.clientId = cId;
    }
  };

  const toCreateWithPreservedId: Candidate[] = [];
  const toCreateNeedingNewId: Candidate[] = [];
  const toUpdate: { candidateId: string; patch: Partial<Candidate>; rowNumber?: number; raw?: Record<string, any> }[] = [];
  const duplicateLogs: Partial<DuplicateLogEntry>[] = [];
  const rejectedRows: CsvRejectedRow[] = [];

  let updatedByIdCount = 0;
  let duplicateByPhoneOrEmailCount = 0;
  let invalidCount = 0;
  let highestImportedIdNum = 0;

  const trackImportedId = (id: string | undefined) => {
    const num = parseCandidateIdNumber(id);
    if (num !== null && num > highestImportedIdNum) {
      highestImportedIdNum = num;
    }
  };

  const buildUpdatePatch = (extracted: Partial<Candidate>): Partial<Candidate> => {
    const patch: Partial<Candidate> = {};
    Object.entries(extracted).forEach(([k, v]) => {
      if (v !== undefined && v !== '' && k !== 'candidateId') {
        (patch as any)[k] = v;
      }
    });
    attachClientId(patch);
    return patch;
  };

  validatedRows.forEach((row) => {
    const rowNumber = row.rowIndex + 1;
    const candName = String(row.extracted.candidateName || row.raw['Candidate Name'] || row.raw['Name'] || '').trim();

    if (row.status === 'Error') {
      invalidCount++;
      rejectedRows.push({
        rowIndex: row.rowIndex,
        rowNumber,
        candidateName: candName || '(Missing Name)',
        matchedField: 'Validation',
        matchedValue: row.normalizedPhone || row.normalizedEmail || '',
        reason: row.errorMessages.join('; '),
        raw: row.raw
      });
      return;
    }

    if (row.status === 'Duplicate') {
      duplicateByPhoneOrEmailCount++;
      const matchedId = row.duplicateMatch?.candidateId || row.duplicateMatch?.['Candidate ID'];
      const matchedName = row.duplicateMatch?.candidateName || row.duplicateMatch?.['Candidate Name'] || '';
      const ownerHr = row.matchedOwnerHr || row.duplicateMatch?.assignedHR || row.duplicateMatch?.['Assigned HR'] || 'Unassigned';
      const reason =
        row.duplicateReason ||
        formatCsvDuplicateReason({
          candidateId: matchedId,
          candidateName: matchedName,
          ownerHr
        });

      duplicateLogs.push({
        incomingCandidateId: row.candidateIdProvided || `CSV_ROW_${rowNumber}`,
        candidateName: candName,
        matchedCandidateId: matchedId || 'IN_FILE_DUPLICATE',
        matchedCandidateName: matchedName,
        matchType: row.duplicateMatchType || 'Mobile Number',
        matchedValue: row.matchedValue || row.normalizedPhone || row.normalizedEmail || '',
        detectedBy: detectedByEmail,
        decision: 'REJECTED',
        actionSource: 'CSV_IMPORT',
        reviewedBy: detectedByEmail,
        reviewDate: new Date().toLocaleDateString('en-GB'),
        notes: reason
      });

      rejectedRows.push({
        rowIndex: row.rowIndex,
        rowNumber,
        candidateName: candName,
        matchedField: row.duplicateMatchType || 'Mobile Number',
        matchedValue: row.matchedValue || row.normalizedPhone || row.normalizedEmail || '',
        reason,
        existingCandidateId: matchedId,
        existingCandidateName: matchedName,
        existingOwnerHr: matchedId ? ownerHr : undefined,
        raw: row.raw
      });
      return;
    }

    if (row.status === 'UpsertUpdate' && row.candidateIdProvided) {
      const patch = buildUpdatePatch(row.extracted);
      toUpdate.push({
        candidateId: row.candidateIdProvided,
        patch,
        rowNumber,
        raw: row.raw
      });
      trackImportedId(row.candidateIdProvided);
      updatedByIdCount++;
      return;
    }

    if (row.status === 'Ready') {
      const candidateData: Partial<Candidate> & { _sourceRowNumber?: number } = {
        ...row.extracted,
        mobile: row.normalizedPhone || String(row.extracted.mobile || ''),
        _sourceRowNumber: rowNumber
      };
      attachClientId(candidateData);

      if (row.candidateIdProvided && !row.idExistsInDb) {
        candidateData.candidateId = row.candidateIdProvided;
        trackImportedId(row.candidateIdProvided);
        toCreateWithPreservedId.push(candidateData as Candidate);
      } else {
        delete candidateData.candidateId;
        toCreateNeedingNewId.push(candidateData as Candidate);
      }
    }
  });

  const toCreate = [...toCreateWithPreservedId, ...toCreateNeedingNewId];
  const allPlanned = [...toCreate, ...toUpdate.map((u) => u.patch)];
  const missingFieldCounts = {
    missingClient: allPlanned.filter((r) => !String(r.clientName || '').trim()).length,
    missingHR: allPlanned.filter((r) => !String(r.assignedHR || '').trim()).length,
    missingRole: allPlanned.filter((r) => !String(r.designation || '').trim()).length,
    missingIndustry: allPlanned.filter((r) => !String(r.industry || '').trim()).length
  };

  return {
    toCreateWithPreservedId,
    toCreateNeedingNewId,
    toCreate,
    toUpdate,
    duplicateLogs,
    rejectedRows,
    newByPreservedIdCount: toCreateWithPreservedId.length,
    newGeneratedIdCount: toCreateNeedingNewId.length,
    updatedByIdCount,
    duplicateByPhoneOrEmailCount,
    invalidCount,
    rejectedCount: rejectedRows.length,
    totalToProcess: toCreate.length + toUpdate.length,
    highestImportedIdNum,
    missingFieldCounts
  };
}
