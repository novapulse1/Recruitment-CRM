/**
 * NovaPulse CRM - Atomic Candidate Uniqueness Keys & Duplicate Detection
 *
 * Centralizes strict phone/email normalization, cross-field duplicate matching
 * (Mobile Number, Alternate Mobile, Email ID), error formatting, and atomic
 * `candidateKeys` document generation (`phone_<10digits>`, `email_<lowercase>`).
 */

import {
  isSoftDeletedRecord,
  isValidEmail,
  isValidIndianMobile,
  normalizePhoneNumber
} from './formatters.ts';

export type CandidateKeyField = 'Mobile Number' | 'Alternate Mobile' | 'Email ID' | 'Candidate ID';

export interface ExtractedCandidateKey {
  keyId: string;
  keyType: 'phone' | 'email';
  field: 'Mobile Number' | 'Alternate Mobile' | 'Email ID';
  value: string;
}

export interface CandidateKeyDoc {
  keyId: string;
  keyType: 'phone' | 'email';
  field: 'Mobile Number' | 'Alternate Mobile' | 'Email ID';
  value: string;
  candidateId: string;
  candidateName: string;
  ownerHr: string;
  ownerHrEmail: string;
  updatedAt?: any;
}

export interface CandidateDuplicateMatch {
  matchedCandidate: Record<string, any>;
  matchedCandidateId: string;
  matchedCandidateName: string;
  matchedOwnerHr: string;
  matchedOwnerHrEmail: string;
  matchField: CandidateKeyField;
  matchedExistingField: CandidateKeyField;
  matchedValue: string;
  errorMessage: string;
  csvReason: string;
}

export function normalizeEmailStrict(email: string | null | undefined): string {
  const s = String(email || '').trim().toLowerCase();
  if (!s || s === '-' || s === 'null' || s === 'n/a' || s === 'na') return '';
  return isValidEmail(s) ? s : '';
}

export function readCandidateField(record: Record<string, any> | null | undefined, sheetKey: string, camelKey: string): string {
  if (!record) return '';
  const val = record[camelKey] !== undefined && record[camelKey] !== '' ? record[camelKey] : record[sheetKey];
  return String(val ?? '').trim();
}

export function getCandidateIdValue(record: Record<string, any> | null | undefined): string {
  return readCandidateField(record, 'Candidate ID', 'candidateId').toUpperCase();
}

export function getCandidateNameValue(record: Record<string, any> | null | undefined): string {
  return readCandidateField(record, 'Candidate Name', 'candidateName');
}

export function getCandidateOwnerHrValue(record: Record<string, any> | null | undefined): string {
  return readCandidateField(record, 'Assigned HR', 'assignedHR') || 'Unassigned';
}

export function getCandidateOwnerHrEmailValue(record: Record<string, any> | null | undefined): string {
  return readCandidateField(record, 'HR Email', 'hrEmail').toLowerCase();
}

export function formatDuplicateBlockError(params: {
  candidateId?: string;
  candidateName?: string;
  ownerHr?: string;
}): string {
  const id = String(params.candidateId || 'Existing').trim();
  const name = String(params.candidateName || 'Unknown').trim();
  const owner = String(params.ownerHr || '').trim() || 'Unassigned';
  return `Candidate already exists: ${id} – ${name} (Owner HR: ${owner})`;
}

export function formatCsvDuplicateReason(params: {
  candidateId?: string;
  candidateName?: string;
  ownerHr?: string;
}): string {
  const id = String(params.candidateId || 'Existing').trim();
  const name = String(params.candidateName || 'Unknown').trim();
  const owner = String(params.ownerHr || '').trim() || 'Unassigned';
  return `Already exists as ${id} – ${name} (Owner HR: ${owner})`;
}

/**
 * Extracts unique lookup keys (`phone_<10digits>`, `email_<lowercase>`) for an active candidate.
 * Soft-deleted candidates produce zero keys so their phone/email can be re-added cleanly.
 */
export function extractCandidateKeys(record: Record<string, any> | null | undefined): ExtractedCandidateKey[] {
  if (!record || isSoftDeletedRecord(record)) return [];

  const keys: ExtractedCandidateKey[] = [];
  const seen = new Set<string>();

  const mobile = normalizePhoneNumber(readCandidateField(record, 'Mobile Number', 'mobile'));
  if (isValidIndianMobile(mobile)) {
    const keyId = `phone_${mobile}`;
    if (!seen.has(keyId)) {
      seen.add(keyId);
      keys.push({ keyId, keyType: 'phone', field: 'Mobile Number', value: mobile });
    }
  }

  const altMobile = normalizePhoneNumber(readCandidateField(record, 'Alternate Mobile', 'alternateMobile'));
  if (isValidIndianMobile(altMobile)) {
    const keyId = `phone_${altMobile}`;
    if (!seen.has(keyId)) {
      seen.add(keyId);
      keys.push({ keyId, keyType: 'phone', field: 'Alternate Mobile', value: altMobile });
    }
  }

  const email = normalizeEmailStrict(readCandidateField(record, 'Email ID', 'email'));
  if (email) {
    const keyId = `email_${email}`;
    if (!seen.has(keyId)) {
      seen.add(keyId);
      keys.push({ keyId, keyType: 'email', field: 'Email ID', value: email });
    }
  }

  return keys;
}

/**
 * Builds a `candidateKeys` Firestore payload map from a candidate record.
 */
export function buildCandidateKeyDocs(record: Record<string, any>): CandidateKeyDoc[] {
  const candidateId = getCandidateIdValue(record);
  if (!candidateId || isSoftDeletedRecord(record)) return [];
  const candidateName = getCandidateNameValue(record) || candidateId;
  const ownerHr = getCandidateOwnerHrValue(record);
  const ownerHrEmail = getCandidateOwnerHrEmailValue(record);

  return extractCandidateKeys(record).map((k) => ({
    keyId: k.keyId,
    keyType: k.keyType,
    field: k.field,
    value: k.value,
    candidateId,
    candidateName,
    ownerHr,
    ownerHrEmail
  }));
}

/**
 * Cross-checks incoming Mobile Number, Alternate Mobile, and Email ID against
 * all existing ACTIVE (non-soft-deleted) candidates, excluding `candidateIdToIgnore` (for edits).
 */
export function findCandidateDuplicateMatch(params: {
  candidateIdToIgnore?: string;
  mobile?: string | null;
  altMobile?: string | null;
  email?: string | null;
  existingCandidates: Array<Record<string, any>>;
}): CandidateDuplicateMatch | null {
  const ignoreId = String(params.candidateIdToIgnore || '').trim().toUpperCase();
  const incomingPhone = normalizePhoneNumber(params.mobile);
  const incomingAltPhone = normalizePhoneNumber(params.altMobile);
  const incomingEmail = normalizeEmailStrict(params.email);

  const hasValidPhone = isValidIndianMobile(incomingPhone);
  const hasValidAlt = isValidIndianMobile(incomingAltPhone);

  if (!hasValidPhone && !hasValidAlt && !incomingEmail) return null;

  for (const cand of params.existingCandidates || []) {
    if (!cand || isSoftDeletedRecord(cand)) continue;
    const cid = getCandidateIdValue(cand);
    if (ignoreId && cid === ignoreId) continue;

    const existingPhone = normalizePhoneNumber(readCandidateField(cand, 'Mobile Number', 'mobile'));
    const existingAlt = normalizePhoneNumber(readCandidateField(cand, 'Alternate Mobile', 'alternateMobile'));
    const existingEmail = normalizeEmailStrict(readCandidateField(cand, 'Email ID', 'email'));
    const name = getCandidateNameValue(cand) || cid;
    const ownerHr = getCandidateOwnerHrValue(cand);
    const ownerHrEmail = getCandidateOwnerHrEmailValue(cand);

    const makeMatch = (
      matchField: CandidateKeyField,
      matchedExistingField: CandidateKeyField,
      matchedValue: string
    ): CandidateDuplicateMatch => ({
      matchedCandidate: cand,
      matchedCandidateId: cid,
      matchedCandidateName: name,
      matchedOwnerHr: ownerHr,
      matchedOwnerHrEmail: ownerHrEmail,
      matchField,
      matchedExistingField,
      matchedValue,
      errorMessage: formatDuplicateBlockError({ candidateId: cid, candidateName: name, ownerHr }),
      csvReason: formatCsvDuplicateReason({ candidateId: cid, candidateName: name, ownerHr })
    });

    if (hasValidPhone) {
      if (isValidIndianMobile(existingPhone) && incomingPhone === existingPhone) {
        return makeMatch('Mobile Number', 'Mobile Number', incomingPhone);
      }
      if (isValidIndianMobile(existingAlt) && incomingPhone === existingAlt) {
        return makeMatch('Mobile Number', 'Alternate Mobile', incomingPhone);
      }
    }

    if (hasValidAlt) {
      if (isValidIndianMobile(existingPhone) && incomingAltPhone === existingPhone) {
        return makeMatch('Alternate Mobile', 'Mobile Number', incomingAltPhone);
      }
      if (isValidIndianMobile(existingAlt) && incomingAltPhone === existingAlt) {
        return makeMatch('Alternate Mobile', 'Alternate Mobile', incomingAltPhone);
      }
    }

    if (incomingEmail && existingEmail && incomingEmail === existingEmail) {
      return makeMatch('Email ID', 'Email ID', incomingEmail);
    }
  }

  return null;
}
