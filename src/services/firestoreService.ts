/**
 * NovaPulse CRM - Firestore Data Service
 * 
 * Provides comprehensive Cloud Firestore CRUD operations, data scoping
 * based on RBAC roles, audit logging, and local data migration.
 * No localStorage database is used.
 */

import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  getCountFromServer,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  onSnapshot,
  Timestamp,
  serverTimestamp,
  writeBatch,
  runTransaction,
  type QueryDocumentSnapshot,
  type DocumentData
} from 'firebase/firestore';
import { db, storage } from './firebase';
import { ref as storageRef, uploadBytes, getDownloadURL } from 'firebase/storage';
import { ROLE_PERMISSIONS, PERMISSIONS } from './permissions';
import {
  formatDateTimeIST,
  formatDateIST,
  formatRoleDisplay,
  normalizePhoneNumber,
  isValidIndianMobile,
  normalizeConnectStatus,
  normalizeOpeningStatus,
  normalizePersonName,
  parseCandidateIdNumber,
  isSoftDeletedRecord,
  validateInterviewSchedulingFields
} from '../utils/formatters';
import {
  auditFromFirestore,
  auditToFirestore,
  candidateFromFirestore,
  candidateToFirestore,
  duplicateFromFirestore,
  duplicateToFirestore,
  hrFromFirestore,
  hrToFirestore,
  leadFromFirestore,
  toTimestampOrNull
} from '../utils/crmSchema';
import {
  applyCandidateSaveRules,
  DEFAULT_DISPOSITION_RULES,
  type DispositionRule
} from '../utils/dispositionRules';
import {
  buildCandidateKeyDocs,
  extractCandidateKeys,
  formatCsvDuplicateReason,
  formatDuplicateBlockError,
  getCandidateOwnerHrValue,
  normalizeEmailStrict,
  type CandidateKeyField
} from '../utils/candidateKeys';
import {
  buildRecruiterRBACProfile,
  computeDashboardMetricsFromCollections,
  deduplicateHRRecords,
  isTestCandidate,
  planMissingRBACAccountsFromHRs
} from '../utils/crmMetrics';
import { chunkArray, type CsvRejectedRow } from '../utils/csvImportEngine';
import type {
  Candidate,
  Client,
  Opening,
  JoiningRecord,
  InterviewItem,
  LeadItem,
  HRRecord,
  AuditLogEntry,
  DuplicateLogEntry,
  DropdownOption,
  DashboardMetrics,
  User,
  RBACOverview,
  RBACUser
} from '../types';

function requireDb() {
  if (!db) {
    throw new Error('Cloud Firestore is not initialized. Please verify Firebase environment variables.');
  }
  return db;
}

const recentCallAttemptTimestamps = new Map<string, number>();
const CALL_AUDIT_COOLDOWN_MS = 5000;

export async function pingFirestoreHealth(): Promise<{
  connected: boolean;
  latencyMs: number;
  error?: string;
}> {
  const started = Date.now();
  try {
    const firestore = requireDb();
    await getDoc(doc(firestore, 'dropdowns', 'categories'));
    return {
      connected: true,
      latencyMs: Date.now() - started
    };
  } catch (err: any) {
    return {
      connected: false,
      latencyMs: Date.now() - started,
      error: err?.message || err?.code || 'Unable to reach Cloud Firestore'
    };
  }
}

export async function getManagerTeamFromFirestore(managerEmail: string): Promise<string[]> {
  if (!managerEmail) return [];
  const cleanEmail = managerEmail.trim().toLowerCase();
  try {
    if (teamMappingsCache && teamMappingsCache.expiresAt > Date.now()) {
      return teamMappingsCache.data[cleanEmail] || [];
    }
    const firestore = requireDb();
    const snap = await getDoc(doc(firestore, 'config', 'team_mappings'));
    if (snap.exists()) {
      const raw = snap.data() as Record<string, unknown>;
      const normalizedMap: Record<string, string[]> = {};
      Object.entries(raw).forEach(([k, v]) => {
        if (Array.isArray(v)) {
          normalizedMap[k.trim().toLowerCase()] = v.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
        }
      });
      teamMappingsCache = { data: normalizedMap, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
      return normalizedMap[cleanEmail] || [];
    }
  } catch (err) {
    console.warn('Failed to fetch manager team mapping from Firestore:', err);
  }
  return [];
}

// ==================== CANDIDATES ====================

function toFirestoreTimestamp(val: unknown): Timestamp | null {
  return toTimestampOrNull(val);
}

/**
 * Loads active + test candidates (excludes soft-deleted).
 * Uses dual queries for HR_RECRUITER so pre- and post-migration docs are both matched cleanly.
 */
export async function getCandidatesFromFirestore(
  user: User,
  options?: { includeDeleted?: boolean }
): Promise<Candidate[]> {
  const firestore = requireDb();
  const candidatesRef = collection(firestore, 'candidates');
  const docMap = new Map<string, Candidate>();

  if (user.role === 'HR_RECRUITER' || user.role === 'HR') {
    const cleanEmail = user.email.toLowerCase();
    const [camelSnap, legacySnap] = await Promise.allSettled([
      getDocs(query(candidatesRef, where('hrEmail', '==', cleanEmail))),
      getDocs(query(candidatesRef, where('HR Email', '==', cleanEmail)))
    ]);
    [camelSnap, legacySnap].forEach((res) => {
      if (res.status === 'fulfilled') {
        res.value.forEach((docSnap) => {
          const parsed = candidateFromFirestore(docSnap.id, docSnap.data());
          if (options?.includeDeleted || !isSoftDeletedRecord(parsed)) {
            docMap.set(docSnap.id, parsed);
          }
        });
      }
    });
    return Array.from(docMap.values());
  }

  const snapshot = await getDocs(query(candidatesRef));
  const candidates: Candidate[] = [];
  snapshot.forEach((docSnap) => {
    const parsed = candidateFromFirestore(docSnap.id, docSnap.data());
    if (options?.includeDeleted || !isSoftDeletedRecord(parsed)) {
      candidates.push(parsed);
    }
  });

  if (user.role === 'RECRUITMENT_MANAGER') {
    const mappedTeam =
      user.teamRecruiterEmails && user.teamRecruiterEmails.length > 0
        ? user.teamRecruiterEmails
        : await getManagerTeamFromFirestore(user.email);
    const team = mappedTeam.map((e) => e.trim().toLowerCase()).filter(Boolean);
    return candidates.filter((c) => {
      const cEmail = String(c.hrEmail || '').trim().toLowerCase();
      return team.includes(cEmail) || cEmail === user.email.toLowerCase();
    });
  }

  return candidates;
}

/**
 * Paginated candidate query using Firestore limit() + startAfter() cursor.
 */
export async function getCandidatesPageFromFirestore(params: {
  user: User;
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
}): Promise<{
  candidates: Candidate[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}> {
  const { user, pageSize = 50, cursor = null } = params;
  const firestore = requireDb();
  const candidatesRef = collection(firestore, 'candidates');
  const constraints: any[] = [];

  if (user.role === 'HR_RECRUITER' || user.role === 'HR') {
    constraints.push(where('hrEmail', '==', user.email.toLowerCase()));
  }
  constraints.push(orderBy('createdAt', 'desc'));
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(pageSize + 1));

  const snapshot = await getDocs(query(candidatesRef, ...constraints));
  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;

  const candidates: Candidate[] = [];
  pageDocs.forEach((docSnap) => {
    const parsed = candidateFromFirestore(docSnap.id, docSnap.data());
    if (!isSoftDeletedRecord(parsed)) {
      candidates.push(parsed);
    }
  });

  return { candidates, nextCursor, hasMore };
}

/**
 * Fetches a single candidate by document ID along with candidate-scoped audits & interviews.
 */
export async function getCandidateByIdFromFirestore(
  candidateId: string,
  user: User
): Promise<{
  candidate: Candidate;
  audits: AuditLogEntry[];
  interviews: InterviewItem[];
}> {
  const firestore = requireDb();
  const cleanId = String(candidateId || '').trim();
  if (!cleanId) {
    throw new Error('Candidate ID is required.');
  }

  const candRef = doc(firestore, 'candidates', cleanId);
  const candSnap = await getDoc(candRef);

  let rawCandidateData: Record<string, any> | null = null;
  let resolvedDocId = cleanId;
  if (candSnap.exists()) {
    rawCandidateData = candSnap.data();
    resolvedDocId = candSnap.id;
  } else {
    const [camelFallback, legacyFallback] = await Promise.allSettled([
      getDocs(query(collection(firestore, 'candidates'), where('candidateId', '==', cleanId), limit(1))),
      getDocs(query(collection(firestore, 'candidates'), where('Candidate ID', '==', cleanId), limit(1)))
    ]);
    const matchSnap =
      (camelFallback.status === 'fulfilled' && !camelFallback.value.empty && camelFallback.value.docs[0]) ||
      (legacyFallback.status === 'fulfilled' && !legacyFallback.value.empty && legacyFallback.value.docs[0]) ||
      null;
    if (matchSnap) {
      rawCandidateData = matchSnap.data();
      resolvedDocId = matchSnap.id;
    }
  }

  if (!rawCandidateData) {
    throw new Error(`Candidate ${cleanId} not found`);
  }

  const candidate = candidateFromFirestore(resolvedDocId, rawCandidateData);
  const candHrEmail = String(candidate.hrEmail || '').trim().toLowerCase();
  const userEmail = String(user.email || '').trim().toLowerCase();

  if ((user.role === 'HR_RECRUITER' || user.role === 'HR') && candHrEmail !== userEmail) {
    throw new Error(`You do not have permission to view candidate ${cleanId}.`);
  }
  if (user.role === 'RECRUITMENT_MANAGER') {
    const team = (
      user.teamRecruiterEmails && user.teamRecruiterEmails.length > 0
        ? user.teamRecruiterEmails
        : await getManagerTeamFromFirestore(user.email)
    ).map((e) => e.trim().toLowerCase());
    if (candHrEmail !== userEmail && !team.includes(candHrEmail)) {
      throw new Error(`Candidate ${cleanId} is outside your mapped team scope.`);
    }
  }

  const [auditsCamel, auditsLegacy, interviewsResult] = await Promise.allSettled([
    getDocs(query(collection(firestore, 'audits'), where('candidateId', '==', cleanId), limit(100))),
    getDocs(query(collection(firestore, 'audits'), where('Candidate ID', '==', cleanId), limit(100))),
    getDocs(query(collection(firestore, 'interviews'), where('candidateId', '==', cleanId), limit(50)))
  ]);

  const auditMap = new Map<string, AuditLogEntry>();
  [auditsCamel, auditsLegacy].forEach((res) => {
    if (res.status === 'fulfilled') {
      res.value.forEach((d) => {
        auditMap.set(d.id, auditFromFirestore(d.id, d.data()));
      });
    }
  });
  const audits = Array.from(auditMap.values()).sort((a, b) =>
    String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
  );

  const interviews: InterviewItem[] = [];
  if (interviewsResult.status === 'fulfilled') {
    interviewsResult.value.forEach((d) => {
      interviews.push(d.data() as InterviewItem);
    });
  }

  return {
    candidate,
    audits,
    interviews
  };
}

const FIRESTORE_IN_QUERY_LIMIT = 30;

/**
 * Checks a list of Candidate IDs against Firestore using batched 30-ID `in` queries.
 */
export async function batchCheckExistingCandidateIds(candidateIds: string[]): Promise<Set<string>> {
  const firestore = requireDb();
  const cleaned = Array.from(
    new Set(
      candidateIds
        .map((id) => String(id || '').trim().toUpperCase())
        .filter(Boolean)
    )
  );
  const existing = new Set<string>();
  if (cleaned.length === 0) return existing;

  const chunks = chunkArray(cleaned, FIRESTORE_IN_QUERY_LIMIT);
  for (const chunk of chunks) {
    const [candDocSnap, candCamelSnap, candLegacySnap, joinFieldSnap] = await Promise.all([
      getDocs(query(collection(firestore, 'candidates'), where(documentId(), 'in', chunk))),
      getDocs(query(collection(firestore, 'candidates'), where('candidateId', 'in', chunk))),
      getDocs(query(collection(firestore, 'candidates'), where('Candidate ID', 'in', chunk))),
      getDocs(query(collection(firestore, 'joinings'), where('candidateId', 'in', chunk)))
    ]);

    candDocSnap.forEach((d) => existing.add(d.id.trim().toUpperCase()));
    candCamelSnap.forEach((d) => {
      const cid = String(d.data()?.candidateId || d.id || '').trim().toUpperCase();
      if (cid) existing.add(cid);
    });
    candLegacySnap.forEach((d) => {
      const cid = String(d.data()?.['Candidate ID'] || d.id || '').trim().toUpperCase();
      if (cid) existing.add(cid);
    });
    joinFieldSnap.forEach((d) => {
      const cid = String(d.data()?.candidateId || '').trim().toUpperCase();
      if (cid) existing.add(cid);
    });
  }

  return existing;
}

/**
 * Ensures config/counters.lastCandidateNum is at least max(existingCounter, highestIdNum).
 */
export async function syncCandidateCounterMax(
  highestIdNum: number,
  userEmail?: string
): Promise<number> {
  const firestore = requireDb();
  const counterRef = doc(firestore, 'config', 'counters');
  const normalizedHighest = Number.isFinite(highestIdNum) && highestIdNum > 0 ? Math.floor(highestIdNum) : 0;

  return runTransaction(firestore, async (transaction) => {
    const snap = await transaction.get(counterRef);
    const storedNum = snap.exists() ? Number(snap.data()?.lastCandidateNum) || 0 : 0;
    const nextMax = Math.max(storedNum, normalizedHighest);

    transaction.set(
      counterRef,
      {
        lastCandidateNum: nextMax,
        nextCandidateId: `NP-CAN-${String(nextMax + 1).padStart(6, '0')}`,
        updatedAt: serverTimestamp(),
        updatedBy: userEmail || 'system'
      },
      { merge: true }
    );

    return nextMax;
  });
}

/**
 * Atomically reserves a block of `count` sequential Candidate IDs starting strictly from
 * config/counters.lastCandidateNum (no hardcoded floor). Uses batched 30-ID `in` collision
 * checks across `candidates` and `joinings`.
 */
export async function reserveCandidateIds(count: number = 1, userEmail?: string): Promise<string[]> {
  if (count <= 0) return [];
  const firestore = requireDb();
  const counterRef = doc(firestore, 'config', 'counters');

  let attempts = 0;
  const maxAttempts = 8;
  let lastError: any = null;
  let minFloor = 0;

  while (attempts < maxAttempts) {
    attempts++;
    try {
      const allocatedIds = await runTransaction(firestore, async (transaction) => {
        const counterSnap = await transaction.get(counterRef);
        let currentMax = minFloor;
        if (counterSnap.exists()) {
          const data = counterSnap.data();
          const storedNum = Number(data?.lastCandidateNum);
          if (!isNaN(storedNum) && storedNum > currentMax) {
            currentMax = storedNum;
          }
        }

        const ids: string[] = [];
        for (let i = 1; i <= count; i++) {
          const num = currentMax + i;
          ids.push(`NP-CAN-${String(num).padStart(6, '0')}`);
        }

        const newLastNum = currentMax + count;
        transaction.set(
          counterRef,
          {
            lastCandidateNum: newLastNum,
            nextCandidateId: `NP-CAN-${String(newLastNum + 1).padStart(6, '0')}`,
            updatedAt: serverTimestamp(),
            updatedBy: userEmail || 'system'
          },
          { merge: true }
        );

        return ids;
      });

      const collidedIds = await batchCheckExistingCandidateIds(allocatedIds);
      if (collidedIds.size > 0) {
        let highestColliding = minFloor;
        collidedIds.forEach((cid) => {
          const parsed = parseCandidateIdNumber(cid);
          if (parsed !== null && parsed > highestColliding) {
            highestColliding = parsed;
          }
        });
        minFloor = highestColliding;
        throw new Error(
          `Candidate ID collision detected for ${Array.from(collidedIds).slice(0, 3).join(', ')}. Advancing counter.`
        );
      }

      return allocatedIds;
    } catch (err: any) {
      lastError = err;
      console.warn(`[reserveCandidateIds] Attempt ${attempts} failed:`, err.message);
      if (attempts < maxAttempts) {
        await new Promise((res) => setTimeout(res, 150 * Math.pow(2, Math.min(attempts, 4))));
      }
    }
  }

  throw new Error(
    `Failed to generate sequential candidate ID after ${maxAttempts} attempts: ${
      lastError?.message || 'Transaction contention'
    }. Please try again.`
  );
}

export class DuplicateCandidateError extends Error {
  matchedCandidateId: string;
  matchedCandidateName: string;
  matchedOwnerHr: string;
  matchField: CandidateKeyField;
  matchedValue: string;

  constructor(params: {
    matchedCandidateId: string;
    matchedCandidateName: string;
    matchedOwnerHr: string;
    matchField: CandidateKeyField;
    matchedValue: string;
  }) {
    super(
      formatDuplicateBlockError({
        candidateId: params.matchedCandidateId,
        candidateName: params.matchedCandidateName,
        ownerHr: params.matchedOwnerHr
      })
    );
    this.name = 'DuplicateCandidateError';
    this.matchedCandidateId = params.matchedCandidateId;
    this.matchedCandidateName = params.matchedCandidateName;
    this.matchedOwnerHr = params.matchedOwnerHr;
    this.matchField = params.matchField;
    this.matchedValue = params.matchedValue;
  }
}

let dispositionRulesCache: { data: DispositionRule[]; expiresAt: number } | null = null;

export async function getDispositionRulesFromFirestore(forceRefresh = false): Promise<DispositionRule[]> {
  if (!forceRefresh && dispositionRulesCache && dispositionRulesCache.expiresAt > Date.now()) {
    return dispositionRulesCache.data;
  }
  try {
    const firestore = requireDb();
    const snap = await getDoc(doc(firestore, 'config', 'disposition_rules'));
    if (snap.exists() && Array.isArray(snap.data()?.rules) && snap.data().rules.length > 0) {
      const rules = snap.data().rules as DispositionRule[];
      dispositionRulesCache = { data: rules, expiresAt: Date.now() + 5 * 60 * 1000 };
      return rules;
    }
  } catch (err) {
    console.warn('[getDispositionRulesFromFirestore] Falling back to default rules:', err);
  }
  const defaults = DEFAULT_DISPOSITION_RULES.map((r) => ({
    ...r,
    allowedSubDispositions: r.allowedSubDispositions.map((s) => ({ ...s }))
  }));
  dispositionRulesCache = { data: defaults, expiresAt: Date.now() + 5 * 60 * 1000 };
  return defaults;
}

export async function saveDispositionRulesInFirestore(
  rules: DispositionRule[],
  user: User
): Promise<DispositionRule[]> {
  const firestore = requireDb();
  await setDoc(
    doc(firestore, 'config', 'disposition_rules'),
    {
      rules,
      updatedAt: serverTimestamp(),
      updatedBy: user.email
    },
    { merge: true }
  );
  dispositionRulesCache = { data: rules, expiresAt: Date.now() + 5 * 60 * 1000 };
  await logAuditEntry({
    candidateId: 'CONFIG',
    candidateName: 'Disposition Rules Table',
    previousValue: 'Previous rule configuration',
    newValue: `Updated ${rules.length} disposition rule definitions`,
    action: 'DISPOSITION_RULES_UPDATED',
    updatedBy: user.email,
    hrName: user.name || user.email,
    entity: 'config',
    actionType: 'CONFIG'
  });
  return rules;
}

export async function logDuplicateAttemptToFirestore(entry: {
  incomingCandidateId?: string;
  incomingName?: string;
  matchedCandidateId: string;
  matchedCandidateName?: string;
  matchedOwnerHr?: string;
  matchType: CandidateKeyField;
  matchedValue: string;
  detectedBy: string;
  actionSource: 'ADD_CANDIDATE' | 'EDIT_CANDIDATE' | 'CSV_IMPORT' | 'ATOMIC_TX';
  notes?: string;
}): Promise<void> {
  try {
    const firestore = requireDb();
    await addDoc(
      collection(firestore, 'duplicates'),
      duplicateToFirestore({
        incomingCandidateId: entry.incomingCandidateId || 'NEW_ENTRY',
        candidateName: entry.incomingName || '',
        matchedCandidateId: entry.matchedCandidateId,
        matchedCandidateName: entry.matchedCandidateName || '',
        matchType: entry.matchType,
        matchedValue: entry.matchedValue,
        detectedBy: entry.detectedBy,
        decision: 'REJECTED',
        actionSource: entry.actionSource,
        reviewedBy: entry.detectedBy,
        notes:
          entry.notes ||
          formatCsvDuplicateReason({
            candidateId: entry.matchedCandidateId,
            candidateName: entry.matchedCandidateName,
            ownerHr: entry.matchedOwnerHr
          })
      })
    );
  } catch (err) {
    console.warn('[logDuplicateAttemptToFirestore] Failed to log duplicate:', err);
  }
}

async function assertKeysAvailableInTransaction(
  firestore: ReturnType<typeof requireDb>,
  transaction: any,
  candidateId: string,
  incomingKeys: ReturnType<typeof extractCandidateKeys>
): Promise<void> {
  if (incomingKeys.length === 0) return;
  const keySnaps = await Promise.all(
    incomingKeys.map((k) => transaction.get(doc(firestore, 'candidateKeys', k.keyId)))
  );

  // Collect conflicting candidateIds so we read them before any transaction writes
  const conflictingIndices: number[] = [];
  keySnaps.forEach((snap, idx) => {
    if (snap.exists()) {
      const existingCid = String(snap.data()?.candidateId || '').trim().toUpperCase();
      if (existingCid && existingCid !== candidateId.toUpperCase()) {
        conflictingIndices.push(idx);
      }
    }
  });

  if (conflictingIndices.length === 0) return;

  const ownerSnaps = await Promise.all(
    conflictingIndices.map((idx) => {
      const refCid = String(keySnaps[idx].data()?.candidateId || '').trim();
      return transaction.get(doc(firestore, 'candidates', refCid));
    })
  );

  for (let i = 0; i < conflictingIndices.length; i++) {
    const keyIdx = conflictingIndices[i];
    const keySnapData = keySnaps[keyIdx].data() || {};
    const ownerSnap = ownerSnaps[i];
    if (ownerSnap.exists() && !isSoftDeletedRecord(ownerSnap.data())) {
      const ownerData = ownerSnap.data() || {};
      const matchedName = String(
        ownerData.candidateName || ownerData['Candidate Name'] || keySnapData.candidateName || keySnapData.candidateId
      );
      const matchedOwnerHr = getCandidateOwnerHrValue(ownerData) || String(keySnapData.ownerHr || 'Unassigned');
      throw new DuplicateCandidateError({
        matchedCandidateId: String(keySnapData.candidateId),
        matchedCandidateName: matchedName,
        matchedOwnerHr,
        matchField: incomingKeys[keyIdx].field,
        matchedValue: incomingKeys[keyIdx].value
      });
    }
  }
}

export async function addCandidateToFirestore(
  candidate: Partial<Candidate> & Record<string, any>,
  user: User
): Promise<Candidate> {
  const firestore = requireDb();
  const cleanMobile = normalizePhoneNumber(candidate.mobile ?? candidate['Mobile Number']);
  if (!isValidIndianMobile(cleanMobile)) {
    throw new Error('Mobile Number must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
  }

  const rawAlt = String(candidate.alternateMobile ?? candidate['Alternate Mobile'] ?? '').trim();
  const cleanAlt = rawAlt ? normalizePhoneNumber(rawAlt) : '';
  if (rawAlt && !isValidIndianMobile(cleanAlt)) {
    throw new Error('Alternate Mobile must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
  }

  const cleanEmail = normalizeEmailStrict(candidate.email ?? candidate['Email ID']);
  let candidateId = String(candidate.candidateId ?? candidate['Candidate ID'] ?? '').trim().toUpperCase();

  if (!candidateId) {
    const [allocatedId] = await reserveCandidateIds(1, user.email);
    candidateId = allocatedId;
  }

  const cleanedName = normalizePersonName(candidate.candidateName ?? candidate['Candidate Name'] ?? '');
  const rules = await getDispositionRulesFromFirestore();

  const normalizedIncoming: Partial<Candidate> = {
    candidateId,
    candidateName: cleanedName,
    mobile: cleanMobile,
    alternateMobile: cleanAlt,
    email: cleanEmail,
    designation: String(candidate.designation ?? candidate['Designation Applied'] ?? '').trim(),
    currentLocation: String(candidate.currentLocation ?? candidate['Current Location'] ?? '').trim(),
    experience: String(candidate.experience ?? candidate['Experience'] ?? '').trim(),
    currentSalary: String(candidate.currentSalary ?? candidate['Current Salary'] ?? '').trim(),
    expectedSalary: String(candidate.expectedSalary ?? candidate['Expected Salary'] ?? '').trim(),
    noticePeriod: String(candidate.noticePeriod ?? candidate['Notice Period'] ?? '').trim(),
    source: String(candidate.source ?? candidate['Source'] ?? '').trim(),
    clientName: String(candidate.clientName ?? candidate['Client Name'] ?? '').trim(),
    ...(candidate.clientId ? { clientId: String(candidate.clientId).trim() } : {}),
    ...(candidate.openingId ?? candidate['Opening ID']
      ? { openingId: String(candidate.openingId ?? candidate['Opening ID']).trim() }
      : {}),
    assignedHR: String(candidate.assignedHR ?? candidate['Assigned HR'] ?? '').trim(),
    hrEmail: String(candidate.hrEmail ?? candidate['HR Email'] ?? '').trim().toLowerCase(),
    ...(candidate.hrUid ? { hrUid: String(candidate.hrUid).trim() } : {}),
    callingDisposition: String(candidate.callingDisposition ?? candidate['Calling Disposition'] ?? 'Not Called').trim() || 'Not Called',
    subDisposition: String(candidate.subDisposition ?? candidate['Sub-Disposition'] ?? '').trim(),
    ...(candidate.callStatus !== undefined || candidate['Call Status'] !== undefined
      ? { callStatus: String(candidate.callStatus ?? candidate['Call Status'] ?? '').trim() }
      : {}),
    ...(candidate.connectStatus !== undefined || candidate['Connect Status'] !== undefined
      ? { connectStatus: normalizeConnectStatus(candidate.connectStatus ?? candidate['Connect Status']) }
      : {}),
    ...(candidate.pipelineStage !== undefined || candidate['Pipeline Stage'] !== undefined
      ? { pipelineStage: String(candidate.pipelineStage ?? candidate['Pipeline Stage'] ?? '').trim() }
      : {}),
    interviewStatus: String(candidate.interviewStatus ?? candidate['Interview Status'] ?? '').trim(),
    interviewDate: String(candidate.interviewDate ?? candidate['Interview Date'] ?? '').trim(),
    selectionStatus: String(candidate.selectionStatus ?? candidate['Selection Status'] ?? '').trim(),
    joiningStatus: String(candidate.joiningStatus ?? candidate['Joining Status'] ?? '').trim(),
    joiningDate: String(candidate.joiningDate ?? candidate['Joining Date'] ?? '').trim(),
    remarks: String(candidate.remarks ?? candidate['Remarks'] ?? '').trim(),
    entryDate: candidate.entryDate ?? candidate['Entry Date'],
    recordStatus: String(candidate.recordStatus ?? candidate['Record Status'] ?? 'Active').trim() || 'Active',
    industry: String(candidate.industry ?? candidate['Industry'] ?? '').trim(),
    ...(candidate.isTest !== undefined ? { isTest: Boolean(candidate.isTest) } : {})
  };

  const { resolvedPatch, derivedChanges } = applyCandidateSaveRules({
    existing: null,
    incomingPatch: normalizedIncoming,
    rules
  });

  const mergedCandidateModel: Partial<Candidate> = {
    ...normalizedIncoming,
    ...resolvedPatch,
    candidateId,
    connectStatus: normalizeConnectStatus(resolvedPatch.connectStatus ?? normalizedIncoming.connectStatus ?? 'Pending'),
    pipelineStage: resolvedPatch.pipelineStage || normalizedIncoming.pipelineStage || 'Unassigned',
    recordStatus: normalizedIncoming.recordStatus || 'Active',
    createdBy: user.email,
    updatedBy: user.email
  };

  const firestorePayload = candidateToFirestore(mergedCandidateModel, {
    isCreate: true,
    userEmail: user.email
  });

  const candRef = doc(firestore, 'candidates', candidateId);
  const incomingKeys = extractCandidateKeys(mergedCandidateModel);
  const keyDocs = buildCandidateKeyDocs(mergedCandidateModel);

  try {
    await runTransaction(firestore, async (transaction) => {
      const snap = await transaction.get(candRef);
      if (snap.exists() && !isSoftDeletedRecord(snap.data())) {
        throw new Error(`Candidate with ID ${candidateId} already exists in Firestore. Duplicate IDs are not permitted.`);
      }

      await assertKeysAvailableInTransaction(firestore, transaction, candidateId, incomingKeys);

      transaction.set(candRef, firestorePayload);
      for (const kDoc of keyDocs) {
        transaction.set(doc(firestore, 'candidateKeys', kDoc.keyId), {
          ...kDoc,
          updatedAt: serverTimestamp()
        });
      }
    });
  } catch (err: any) {
    if (err instanceof DuplicateCandidateError) {
      await logDuplicateAttemptToFirestore({
        incomingCandidateId: candidateId,
        incomingName: cleanedName,
        matchedCandidateId: err.matchedCandidateId,
        matchedCandidateName: err.matchedCandidateName,
        matchedOwnerHr: err.matchedOwnerHr,
        matchType: err.matchField,
        matchedValue: err.matchedValue,
        detectedBy: user.email,
        actionSource: 'ADD_CANDIDATE',
        notes: err.message
      });
    }
    throw err;
  }

  await logAuditEntry({
    candidateId,
    candidateName: cleanedName,
    previousValue: 'None',
    newValue: 'Record Created in Firestore',
    action: 'RECORD_CREATED',
    updatedBy: user.email,
    hrName: user.name,
    entity: 'candidates',
    actionType: 'DATA'
  });

  for (const dc of derivedChanges) {
    await logAuditEntry({
      candidateId,
      candidateName: cleanedName,
      previousValue: dc.previousValue,
      newValue: dc.auditMessage,
      action: 'RULE_DERIVED',
      updatedBy: user.email,
      hrName: user.name,
      entity: 'candidates',
      actionType: 'RULE'
    });
  }

  return candidateFromFirestore(candidateId, {
    ...firestorePayload,
    entryDate: mergedCandidateModel.entryDate || formatDateIST(new Date()),
    updatedAt: formatDateTimeIST(new Date())
  });
}

export async function updateCandidateInFirestore(
  candidateId: string,
  updates: Partial<Candidate> & Record<string, any>,
  user: User
): Promise<Candidate> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'candidates', candidateId);

  const normalizedUpdates: Partial<Candidate> = {};
  const setIfDefined = <K extends keyof Candidate>(camelKey: K, legacyKey?: string) => {
    if (updates[camelKey] !== undefined) {
      normalizedUpdates[camelKey] = updates[camelKey];
    } else if (legacyKey && updates[legacyKey] !== undefined) {
      normalizedUpdates[camelKey] = updates[legacyKey];
    }
  };

  setIfDefined('candidateName', 'Candidate Name');
  setIfDefined('mobile', 'Mobile Number');
  setIfDefined('alternateMobile', 'Alternate Mobile');
  setIfDefined('email', 'Email ID');
  setIfDefined('designation', 'Designation Applied');
  setIfDefined('currentLocation', 'Current Location');
  setIfDefined('experience', 'Experience');
  setIfDefined('currentSalary', 'Current Salary');
  setIfDefined('expectedSalary', 'Expected Salary');
  setIfDefined('noticePeriod', 'Notice Period');
  setIfDefined('source', 'Source');
  setIfDefined('clientName', 'Client Name');
  setIfDefined('clientId');
  setIfDefined('openingId', 'Opening ID');
  setIfDefined('assignedHR', 'Assigned HR');
  setIfDefined('hrEmail', 'HR Email');
  setIfDefined('hrUid');
  setIfDefined('connectStatus', 'Connect Status');
  setIfDefined('callingDisposition', 'Calling Disposition');
  setIfDefined('subDisposition', 'Sub-Disposition');
  setIfDefined('callStatus', 'Call Status');
  setIfDefined('interviewStatus', 'Interview Status');
  setIfDefined('interviewDate', 'Interview Date');
  setIfDefined('selectionStatus', 'Selection Status');
  setIfDefined('joiningStatus', 'Joining Status');
  setIfDefined('joiningDate', 'Joining Date');
  setIfDefined('remarks', 'Remarks');
  setIfDefined('pipelineStage', 'Pipeline Stage');
  setIfDefined('recordStatus', 'Record Status');
  setIfDefined('industry', 'Industry');
  setIfDefined('entryDate', 'Entry Date');

  if (normalizedUpdates.connectStatus !== undefined) {
    normalizedUpdates.connectStatus = normalizeConnectStatus(normalizedUpdates.connectStatus);
  }
  if (normalizedUpdates.candidateName !== undefined) {
    normalizedUpdates.candidateName = normalizePersonName(normalizedUpdates.candidateName);
  }
  if (normalizedUpdates.mobile !== undefined) {
    const cleanP = normalizePhoneNumber(normalizedUpdates.mobile);
    if (!isValidIndianMobile(cleanP)) {
      throw new Error('Mobile Number must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
    }
    normalizedUpdates.mobile = cleanP;
  }
  if (normalizedUpdates.alternateMobile !== undefined) {
    const rawAlt = String(normalizedUpdates.alternateMobile || '').trim();
    const cleanAlt = rawAlt ? normalizePhoneNumber(rawAlt) : '';
    if (rawAlt && !isValidIndianMobile(cleanAlt)) {
      throw new Error('Alternate Mobile must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
    }
    normalizedUpdates.alternateMobile = cleanAlt;
  }
  if (normalizedUpdates.email !== undefined) {
    normalizedUpdates.email = normalizeEmailStrict(normalizedUpdates.email);
  }
  if (normalizedUpdates.hrEmail !== undefined) {
    normalizedUpdates.hrEmail = String(normalizedUpdates.hrEmail || '').trim().toLowerCase();
  }

  const rules = await getDispositionRulesFromFirestore();
  let txResult: {
    noChange: boolean;
    existing: Candidate;
    merged: Candidate;
    derivedChanges: ReturnType<typeof applyCandidateSaveRules>['derivedChanges'];
  } | null = null;

  try {
    txResult = await runTransaction(firestore, async (transaction) => {
      const existingSnap = await transaction.get(docRef);
      if (!existingSnap.exists()) {
        throw new Error(`Candidate with ID ${candidateId} not found in Firestore.`);
      }
      const rawExisting = existingSnap.data();
      const existing = candidateFromFirestore(candidateId, rawExisting);

      const { resolvedPatch, derivedChanges } = applyCandidateSaveRules({
        existing,
        incomingPatch: normalizedUpdates,
        rules
      });

      let hasRealChange = false;
      for (const [k, v] of Object.entries(resolvedPatch)) {
        if (k.startsWith('_') || k === 'updatedAt' || k === 'updatedBy') continue;
        if (String(v ?? '') !== String((existing as any)[k] ?? '')) {
          hasRealChange = true;
          break;
        }
      }

      if (!hasRealChange) {
        return { noChange: true, existing, merged: existing, derivedChanges: [] };
      }

      const candidateAfterPatch: Candidate = {
        ...existing,
        ...resolvedPatch,
        candidateId
      };

      const oldKeys = extractCandidateKeys(rawExisting);
      const newKeys = extractCandidateKeys(candidateAfterPatch);
      const newKeyIdSet = new Set(newKeys.map((k) => k.keyId));
      const keysToRemove = oldKeys.filter((k) => !newKeyIdSet.has(k.keyId));

      await assertKeysAvailableInTransaction(firestore, transaction, candidateId, newKeys);

      const oldKeySnaps = await Promise.all(
        keysToRemove.map((k) => transaction.get(doc(firestore, 'candidateKeys', k.keyId)))
      );

      const patchToWrite = candidateToFirestore(
        { ...resolvedPatch, candidateId },
        { isCreate: false, userEmail: user.email }
      );

      for (let i = 0; i < keysToRemove.length; i++) {
        const snap = oldKeySnaps[i];
        if (snap.exists() && String(snap.data()?.candidateId || '').toUpperCase() === candidateId.toUpperCase()) {
          transaction.delete(doc(firestore, 'candidateKeys', keysToRemove[i].keyId));
        }
      }

      const newKeyDocs = buildCandidateKeyDocs(candidateAfterPatch);
      for (const kDoc of newKeyDocs) {
        transaction.set(doc(firestore, 'candidateKeys', kDoc.keyId), {
          ...kDoc,
          updatedAt: serverTimestamp()
        });
      }

      transaction.update(docRef, patchToWrite);

      const merged: Candidate = {
        ...candidateAfterPatch,
        updatedAt: formatDateTimeIST(new Date()),
        updatedBy: user.email
      };

      return { noChange: false, existing, merged, derivedChanges };
    });
  } catch (err: any) {
    if (err instanceof DuplicateCandidateError) {
      await logDuplicateAttemptToFirestore({
        incomingCandidateId: candidateId,
        incomingName: String(normalizedUpdates.candidateName || ''),
        matchedCandidateId: err.matchedCandidateId,
        matchedCandidateName: err.matchedCandidateName,
        matchedOwnerHr: err.matchedOwnerHr,
        matchType: err.matchField,
        matchedValue: err.matchedValue,
        detectedBy: user.email,
        actionSource: 'EDIT_CANDIDATE',
        notes: err.message
      });
    }
    throw err;
  }

  if (txResult.noChange) {
    return txResult.existing;
  }

  const { existing, merged, derivedChanges } = txResult;

  await logAuditEntry({
    candidateId,
    candidateName: merged.candidateName || '',
    previousValue: existing.pipelineStage || existing.callingDisposition || 'Active',
    newValue: merged.pipelineStage || merged.callingDisposition || merged.recordStatus || 'Updated',
    action: 'FIELD_UPDATED',
    updatedBy: user.email,
    hrName: user.name,
    entity: 'candidates',
    actionType: 'DATA'
  });

  for (const dc of derivedChanges) {
    await logAuditEntry({
      candidateId,
      candidateName: merged.candidateName || '',
      previousValue: dc.previousValue,
      newValue: dc.auditMessage,
      action: 'RULE_DERIVED',
      updatedBy: user.email,
      hrName: user.name,
      entity: 'candidates',
      actionType: 'RULE'
    });
  }

  const becameJoined =
    merged.joiningStatus === 'Joined' ||
    String(merged.pipelineStage || '').trim().toLowerCase() === 'joined';
  if (becameJoined) {
    try {
      const joiningRef = doc(firestore, 'joinings', candidateId);
      const joinSnap = await getDoc(joiningRef);
      const linkedOpeningId = merged.openingId || '';
      if (!joinSnap.exists()) {
        await setDoc(
          joiningRef,
          {
            candidateId,
            candidateName: merged.candidateName || '',
            clientName: merged.clientName || '',
            ...(merged.clientId ? { clientId: merged.clientId } : {}),
            ...(linkedOpeningId ? { openingId: linkedOpeningId } : {}),
            designation: merged.designation || '',
            assignedHR: merged.assignedHR || '',
            joiningDate: merged.joiningDate || formatDateIST(new Date()),
            invoiceStatus: 'Not Raised',
            employmentStatus: 'Active',
            updatedAt: serverTimestamp(),
            updatedBy: user.email
          },
          { merge: true }
        );
      } else if (linkedOpeningId && !joinSnap.data()?.openingId) {
        await setDoc(joiningRef, { openingId: linkedOpeningId }, { merge: true });
      }
    } catch (joinSyncErr) {
      console.warn('[updateCandidateInFirestore] Joining sync skipped non-critically:', joinSyncErr);
    }
  }

  return merged;
}

/**
 * Soft-deletes a candidate (recordStatus = "Deleted") and atomically releases its unique keys.
 */
export async function softDeleteCandidateInFirestore(
  candidateId: string,
  user: User,
  reason: string = 'Soft-deleted by administrator'
): Promise<Candidate> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'candidates', candidateId);

  const result = await runTransaction(firestore, async (transaction) => {
    const existingSnap = await transaction.get(docRef);
    if (!existingSnap.exists()) {
      throw new Error(`Candidate with ID ${candidateId} not found in Firestore.`);
    }
    const rawExisting = existingSnap.data();
    const existing = candidateFromFirestore(candidateId, rawExisting);
    const keysToRelease = extractCandidateKeys(rawExisting);
    const keySnaps = await Promise.all(
      keysToRelease.map((k) => transaction.get(doc(firestore, 'candidateKeys', k.keyId)))
    );

    const softDeletePatch = {
      candidateId,
      recordStatus: 'Deleted',
      deletedAt: serverTimestamp(),
      deletedBy: user.email,
      deletedReason: reason,
      updatedAt: serverTimestamp(),
      updatedBy: user.email
    };

    for (let i = 0; i < keysToRelease.length; i++) {
      if (
        keySnaps[i].exists() &&
        String(keySnaps[i].data()?.candidateId || '').toUpperCase() === candidateId.toUpperCase()
      ) {
        transaction.delete(doc(firestore, 'candidateKeys', keysToRelease[i].keyId));
      }
    }

    transaction.update(docRef, softDeletePatch);
    return {
      existing,
      merged: {
        ...existing,
        recordStatus: 'Deleted',
        deletedBy: user.email,
        deletedReason: reason,
        updatedAt: formatDateTimeIST(new Date()),
        updatedBy: user.email
      } as Candidate
    };
  });

  await logAuditEntry({
    candidateId,
    candidateName: result.existing.candidateName || '',
    previousValue: result.existing.recordStatus || 'Active',
    newValue: `Deleted (${reason})`,
    action: 'SOFT_DELETE',
    updatedBy: user.email,
    hrName: user.name || user.email,
    entity: 'candidates',
    actionType: 'DATA'
  });

  return result.merged;
}

export async function bulkImportCandidatesToFirestore(
  toCreate: Candidate[],
  toUpdate: { candidateId: string; patch: Partial<Candidate>; rowNumber?: number; raw?: Record<string, any> }[],
  user: User,
  onProgress?: (progress: { current: number; total: number; percent: number }) => void,
  options?: { duplicateLogs?: Partial<DuplicateLogEntry>[] }
): Promise<{
  createdCount: number;
  updatedCount: number;
  failedCount: number;
  runtimeRejectedRows: CsvRejectedRow[];
  failedErrors: { id?: string; error: string }[];
  failedCreate: Candidate[];
  failedUpdate: { candidateId: string; patch: Partial<Candidate> }[];
}> {
  const firestore = requireDb();
  const rules = await getDispositionRulesFromFirestore();

  type TxOp =
    | { type: 'create'; id: string; candidateName: string; rowNumber: number; data: Candidate }
    | { type: 'update'; id: string; candidateName: string; rowNumber: number; patch: Partial<Candidate>; raw?: Record<string, any> };

  const allOps: TxOp[] = [
    ...toCreate.map((c, idx) => ({
      type: 'create' as const,
      id: String(c.candidateId || (c as any)['Candidate ID'] || '').trim().toUpperCase(),
      candidateName: normalizePersonName(c.candidateName || (c as any)['Candidate Name'] || ''),
      rowNumber: Number((c as any)._sourceRowNumber) || idx + 1,
      data: c
    })),
    ...toUpdate.map((u, idx) => ({
      type: 'update' as const,
      id: String(u.candidateId || '').trim().toUpperCase(),
      candidateName: normalizePersonName(u.patch.candidateName || (u.patch as any)['Candidate Name'] || ''),
      rowNumber: u.rowNumber || toCreate.length + idx + 1,
      patch: u.patch,
      raw: u.raw
    }))
  ];

  const totalOps = allOps.length;
  let processedOps = 0;
  let createdCount = 0;
  let updatedCount = 0;
  let failedCount = 0;
  const failedErrors: { id?: string; error: string }[] = [];
  const failedCreate: Candidate[] = [];
  const failedUpdate: { candidateId: string; patch: Partial<Candidate> }[] = [];
  const succeededOps: (TxOp & { derivedChanges?: ReturnType<typeof applyCandidateSaveRules>['derivedChanges'] })[] = [];
  const runtimeRejectedRows: CsvRejectedRow[] = [];
  const runtimeDuplicateLogs: Partial<DuplicateLogEntry>[] = [];

  const CONCURRENCY = 10;
  const opWaves = chunkArray(allOps, CONCURRENCY);

  for (const wave of opWaves) {
    await Promise.all(
      wave.map(async (op) => {
        let attempts = 0;
        const maxAttempts = 3;
        let done = false;

        while (attempts < maxAttempts && !done) {
          attempts++;
          try {
            if (op.type === 'create') {
              const incomingModel = candidateFromFirestore(op.id, { ...op.data, candidateId: op.id });
              incomingModel.candidateName = op.candidateName || incomingModel.candidateName;
              const { resolvedPatch, derivedChanges } = applyCandidateSaveRules({
                existing: null,
                incomingPatch: incomingModel,
                rules
              });

              const finalModel: Partial<Candidate> = {
                ...incomingModel,
                ...resolvedPatch,
                candidateId: op.id,
                recordStatus: incomingModel.recordStatus || 'Active',
                createdBy: user.email,
                updatedBy: user.email
              };
              const firestoreDoc = candidateToFirestore(finalModel, { isCreate: true, userEmail: user.email });
              const incomingKeys = extractCandidateKeys(finalModel);
              const keyDocs = buildCandidateKeyDocs(finalModel);
              const candRef = doc(firestore, 'candidates', op.id);

              await runTransaction(firestore, async (transaction) => {
                const candSnap = await transaction.get(candRef);
                if (candSnap.exists() && !isSoftDeletedRecord(candSnap.data())) {
                  const existingData = candSnap.data() || {};
                  throw new DuplicateCandidateError({
                    matchedCandidateId: op.id,
                    matchedCandidateName: String(existingData.candidateName || existingData['Candidate Name'] || op.id),
                    matchedOwnerHr: getCandidateOwnerHrValue(existingData),
                    matchField: 'Candidate ID',
                    matchedValue: op.id
                  });
                }

                await assertKeysAvailableInTransaction(firestore, transaction, op.id, incomingKeys);

                transaction.set(candRef, firestoreDoc);
                for (const kDoc of keyDocs) {
                  transaction.set(doc(firestore, 'candidateKeys', kDoc.keyId), {
                    ...kDoc,
                    updatedAt: serverTimestamp()
                  });
                }
              });

              createdCount++;
              succeededOps.push({ ...op, derivedChanges });
              done = true;
            } else {
              const docRef = doc(firestore, 'candidates', op.id);
              let opDerivedChanges: ReturnType<typeof applyCandidateSaveRules>['derivedChanges'] = [];
              await runTransaction(firestore, async (transaction) => {
                const existingSnap = await transaction.get(docRef);
                if (!existingSnap.exists()) {
                  throw new Error(`Candidate ${op.id} not found for Upsert.`);
                }
                const rawExisting = existingSnap.data();
                const existing = candidateFromFirestore(op.id, rawExisting);

                const cleanPatch: Partial<Candidate> = { ...op.patch };
                if (cleanPatch.candidateName) {
                  cleanPatch.candidateName = normalizePersonName(cleanPatch.candidateName);
                }

                const { resolvedPatch, derivedChanges } = applyCandidateSaveRules({
                  existing,
                  incomingPatch: cleanPatch,
                  rules
                });
                opDerivedChanges = derivedChanges;

                const mergedAfter: Candidate = { ...existing, ...resolvedPatch, candidateId: op.id };
                const oldKeys = extractCandidateKeys(rawExisting);
                const newKeys = extractCandidateKeys(mergedAfter);
                const newKeyIds = new Set(newKeys.map((k) => k.keyId));
                const keysToRemove = oldKeys.filter((k) => !newKeyIds.has(k.keyId));

                await assertKeysAvailableInTransaction(firestore, transaction, op.id, newKeys);
                const oldKeySnaps = await Promise.all(
                  keysToRemove.map((k) => transaction.get(doc(firestore, 'candidateKeys', k.keyId)))
                );

                const firestorePatch = candidateToFirestore(
                  { ...resolvedPatch, candidateId: op.id },
                  { isCreate: false, userEmail: user.email }
                );

                for (let i = 0; i < keysToRemove.length; i++) {
                  if (
                    oldKeySnaps[i].exists() &&
                    String(oldKeySnaps[i].data()?.candidateId || '').toUpperCase() === op.id.toUpperCase()
                  ) {
                    transaction.delete(doc(firestore, 'candidateKeys', keysToRemove[i].keyId));
                  }
                }
                for (const kDoc of buildCandidateKeyDocs(mergedAfter)) {
                  transaction.set(doc(firestore, 'candidateKeys', kDoc.keyId), {
                    ...kDoc,
                    updatedAt: serverTimestamp()
                  });
                }
                transaction.update(docRef, firestorePatch);
              });

              updatedCount++;
              succeededOps.push({ ...op, derivedChanges: opDerivedChanges });
              done = true;
            }
          } catch (err: any) {
            if (err instanceof DuplicateCandidateError) {
              const reason = formatCsvDuplicateReason({
                candidateId: err.matchedCandidateId,
                candidateName: err.matchedCandidateName,
                ownerHr: err.matchedOwnerHr
              });
              runtimeRejectedRows.push({
                rowIndex: op.rowNumber - 1,
                rowNumber: op.rowNumber,
                candidateName: op.candidateName || op.id,
                matchedField: err.matchField,
                matchedValue: err.matchedValue,
                reason,
                existingCandidateId: err.matchedCandidateId,
                existingCandidateName: err.matchedCandidateName,
                existingOwnerHr: err.matchedOwnerHr,
                raw: op.type === 'create' ? op.data : op.raw || {}
              });
              runtimeDuplicateLogs.push({
                incomingCandidateId: op.id || `CSV_ROW_${op.rowNumber}`,
                candidateName: op.candidateName || '',
                matchedCandidateId: err.matchedCandidateId,
                matchedCandidateName: err.matchedCandidateName,
                matchType: err.matchField,
                matchedValue: err.matchedValue,
                detectedBy: user.email,
                decision: 'REJECTED',
                actionSource: 'CSV_IMPORT',
                reviewedBy: user.email,
                notes: reason
              });
              done = true;
            } else if (attempts < maxAttempts) {
              await new Promise((res) => setTimeout(res, 150 * Math.pow(2, attempts)));
            } else {
              failedCount++;
              failedErrors.push({
                id: op.id || `Row ${op.rowNumber}`,
                error: err?.message || 'Transaction failed after 3 attempts'
              });
              if (op.type === 'create') failedCreate.push(op.data);
              else failedUpdate.push({ candidateId: op.id, patch: op.patch });
              done = true;
            }
          }
        }

        processedOps++;
        if (onProgress) {
          onProgress({
            current: Math.min(processedOps, totalOps),
            total: totalOps,
            percent: totalOps > 0 ? Math.round((Math.min(processedOps, totalOps) / totalOps) * 100) : 100
          });
        }
      })
    );
  }

  const CHUNK_SIZE = 450;

  try {
    const auditPayloads: Record<string, any>[] = [];
    for (const op of succeededOps) {
      auditPayloads.push(
        auditToFirestore({
          candidateId: op.id,
          candidateName: op.candidateName || op.id,
          previousValue: op.type === 'create' ? 'None' : 'Existing Candidate Record',
          newValue: op.type === 'create' ? 'Created via CSV Import' : 'Updated via CSV Import',
          action: 'IMPORT',
          updatedBy: user.email,
          hrName: user.name || user.email,
          entity: 'candidates',
          actionType: 'DATA'
        })
      );
      for (const dc of op.derivedChanges || []) {
        auditPayloads.push(
          auditToFirestore({
            candidateId: op.id,
            candidateName: op.candidateName || op.id,
            previousValue: dc.previousValue,
            newValue: dc.auditMessage,
            action: 'RULE_DERIVED',
            updatedBy: user.email,
            hrName: user.name || user.email,
            entity: 'candidates',
            actionType: 'RULE'
          })
        );
      }
    }

    for (const auditChunk of chunkArray(auditPayloads, CHUNK_SIZE)) {
      const auditBatch = writeBatch(firestore);
      for (const payload of auditChunk) {
        auditBatch.set(doc(collection(firestore, 'audits')), payload);
      }
      await auditBatch.commit();
    }
  } catch (auditErr) {
    console.warn('[bulkImportCandidates] Failed to log per-candidate IMPORT audit entries:', auditErr);
  }

  const allDuplicateLogs = [...(options?.duplicateLogs || []), ...runtimeDuplicateLogs];
  if (allDuplicateLogs.length > 0) {
    try {
      for (const dupChunk of chunkArray(allDuplicateLogs, CHUNK_SIZE)) {
        const dupBatch = writeBatch(firestore);
        for (const dup of dupChunk) {
          dupBatch.set(doc(collection(firestore, 'duplicates')), duplicateToFirestore(dup));
        }
        await dupBatch.commit();
      }
    } catch (dupErr) {
      console.warn('[bulkImportCandidates] Failed to log duplicate entries:', dupErr);
    }
  }

  return {
    createdCount,
    updatedCount,
    failedCount,
    runtimeRejectedRows,
    failedErrors,
    failedCreate,
    failedUpdate
  };
}

// ==================== SEQUENTIAL COUNTERS (OPENINGS & CLIENTS) ====================

async function reserveSequentialEntityId(params: {
  counterDocId: 'openings' | 'clients';
  legacyConfigField: 'lastOpeningNum' | 'lastClientNum';
  collectionName: 'openings' | 'clients';
  prefix: 'OP' | 'CL';
  padLength?: number;
  userEmail?: string;
}): Promise<string> {
  const firestore = requireDb();
  const { counterDocId, legacyConfigField, collectionName, prefix, padLength = 3, userEmail } = params;
  const idPattern = new RegExp(`^${prefix}-(\\d+)$`, 'i');

  // Seed floor strictly from clean sequential IDs (< 1000) so legacy 4-digit random suffixes (e.g. OP-5759, CL-3237) don't skew sequence
  let scannedMax = 0;
  try {
    const snap = await getDocs(collection(firestore, collectionName));
    snap.forEach((docSnap) => {
      const m = idPattern.exec(docSnap.id.trim());
      if (m) {
        const num = parseInt(m[1], 10);
        if (Number.isFinite(num) && num < 1000 && num > scannedMax) {
          scannedMax = num;
        }
      }
    });
  } catch (scanErr) {
    console.warn(`[reserveSequentialEntityId] Could not scan ${collectionName}:`, scanErr);
  }

  const runCounterTx = async (useLegacyConfig: boolean): Promise<string> => {
    const counterRef = useLegacyConfig
      ? doc(firestore, 'config', 'counters')
      : doc(firestore, 'counters', counterDocId);

    for (let attempt = 0; attempt < 6; attempt++) {
      const candidateNum = await runTransaction(firestore, async (transaction) => {
        const snap = await transaction.get(counterRef);
        const data = snap.exists() ? snap.data() : {};
        const storedNum = Number(useLegacyConfig ? data?.[legacyConfigField] : data?.lastNum);
        const base = Math.max(
          Number.isFinite(storedNum) && storedNum < 1000 ? storedNum : 0,
          scannedMax
        );
        const nextNum = base + 1;

        if (useLegacyConfig) {
          transaction.set(
            counterRef,
            {
              [legacyConfigField]: nextNum,
              updatedAt: serverTimestamp(),
              updatedBy: userEmail || 'system'
            },
            { merge: true }
          );
        } else {
          transaction.set(
            counterRef,
            {
              lastNum: nextNum,
              nextId: `${prefix}-${String(nextNum + 1).padStart(padLength, '0')}`,
              updatedAt: serverTimestamp(),
              updatedBy: userEmail || 'system'
            },
            { merge: true }
          );
        }
        return nextNum;
      });

      const candidateId = `${prefix}-${String(candidateNum).padStart(padLength, '0')}`;
      const existingSnap = await getDoc(doc(firestore, collectionName, candidateId));
      if (!existingSnap.exists()) {
        return candidateId;
      }
      scannedMax = Math.max(scannedMax, candidateNum);
    }

    throw new Error(`Failed to reserve non-colliding ${prefix} ID after retries.`);
  };

  try {
    return await runCounterTx(false);
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    const code = String(err?.code || '').toLowerCase();
    if (code.includes('permission') || msg.includes('permission')) {
      return await runCounterTx(true);
    }
    throw err;
  }
}

// ==================== OPENINGS ====================

export async function getOpeningsFromFirestore(): Promise<Opening[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'openings'));
  const openings: Opening[] = [];
  snapshot.forEach((docSnap) => {
    const raw = docSnap.data() as Opening;
    openings.push({
      ...raw,
      'Opening ID': raw['Opening ID'] || docSnap.id
    });
  });
  return openings;
}

export async function addOpeningToFirestore(opening: Partial<Opening>, user: User): Promise<Opening> {
  const firestore = requireDb();
  const openingId =
    opening['Opening ID'] ||
    (await reserveSequentialEntityId({
      counterDocId: 'openings',
      legacyConfigField: 'lastOpeningNum',
      collectionName: 'openings',
      prefix: 'OP',
      padLength: 3,
      userEmail: user.email
    }));
  const nowStr = formatDateTimeIST(new Date());

  const newOpening: Opening = {
    ...opening,
    'Opening ID': openingId,
    Status: normalizeOpeningStatus(opening.Status),
    'Posted On': opening['Posted On'] || nowStr,
    updatedAt: serverTimestamp() as any
  } as Opening;

  await setDoc(doc(firestore, 'openings', openingId), newOpening);
  return newOpening;
}

export async function updateOpeningInFirestore(
  openingId: string,
  updates: Partial<Opening>,
  user: User
): Promise<Opening> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'openings', openingId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as Opening;

  const merged: Opening = {
    ...existing,
    ...updates,
    ...(updates.Status !== undefined ? { Status: normalizeOpeningStatus(updates.Status) } : {}),
    'Opening ID': openingId,
    updatedAt: serverTimestamp() as any,
    updatedBy: user.email
  } as Opening;

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

export async function uploadOpeningJdFile(
  openingId: string,
  file: File
): Promise<{ name: string; size: number; mimeType: string; url?: string; dataUrl?: string }> {
  const MAX_BYTES = 5 * 1024 * 1024;
  if (!file) throw new Error('No file provided.');
  if (file.size > MAX_BYTES) {
    throw new Error('JD file must be 5 MB or smaller.');
  }
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.pdf') && !lower.endsWith('.doc') && !lower.endsWith('.docx')) {
    throw new Error('Only PDF, DOC, or DOCX files are supported.');
  }

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (storage) {
    try {
      const targetRef = storageRef(storage, `opening_jds/${openingId || 'draft'}/${Date.now()}_${safeName}`);
      await uploadBytes(targetRef, file);
      const url = await getDownloadURL(targetRef);
      return {
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        url
      };
    } catch (storageErr) {
      console.warn('[uploadOpeningJdFile] Firebase Storage upload failed, trying small inline fallback:', storageErr);
    }
  }

  if (file.size <= 650 * 1024) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read JD file.'));
      reader.readAsDataURL(file);
    });
    return {
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      dataUrl
    };
  }

  throw new Error('Firebase Storage is unavailable for files larger than 650 KB. Configure Firebase Storage rules or upload a smaller PDF/DOC.');
}

// ==================== CLIENTS ====================

export async function getClientsFromFirestore(): Promise<Client[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'clients'));
  const clients: Client[] = [];
  snapshot.forEach((docSnap) => {
    const raw = docSnap.data() as Client;
    clients.push({
      ...raw,
      clientId: raw.clientId || docSnap.id
    });
  });
  return clients;
}

export async function addClientToFirestore(client: Partial<Client>, user: User): Promise<Client> {
  const firestore = requireDb();
  const clientId =
    client.clientId ||
    (await reserveSequentialEntityId({
      counterDocId: 'clients',
      legacyConfigField: 'lastClientNum',
      collectionName: 'clients',
      prefix: 'CL',
      padLength: 3,
      userEmail: user.email
    }));
  const nowStr = formatDateTimeIST(new Date());

  const newClient: Client = {
    ...client,
    clientId,
    status: client.status || 'Active',
    addedOn: client.addedOn || nowStr
  } as Client;

  await setDoc(doc(firestore, 'clients', clientId), newClient);
  return newClient;
}

export async function updateClientInFirestore(
  clientId: string,
  updates: Partial<Client>,
  user: User
): Promise<Client> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'clients', clientId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as Client;

  const merged: Client = {
    ...existing,
    ...updates,
    clientId
  };

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

// ==================== INTERVIEWS ====================

export async function getInterviewsFromFirestore(): Promise<InterviewItem[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'interviews'));
  const interviews: InterviewItem[] = [];
  snapshot.forEach((docSnap) => {
    interviews.push(docSnap.data() as InterviewItem);
  });
  return interviews;
}

export async function scheduleInterviewInFirestore(
  interview: Partial<InterviewItem>,
  user: User
): Promise<InterviewItem> {
  const firestore = requireDb();

  const check = validateInterviewSchedulingFields({
    clientName: interview.clientName || (interview as any)['Client Name'],
    assignedHR: interview.assignedHR || (interview as any)['Assigned HR'],
    designation: interview.designation || (interview as any)['Designation Applied'],
    interviewDate: interview.interviewDate || (interview as any)['Interview Date'],
    requireDate: false
  });
  if (!check.valid) {
    throw new Error(check.error || 'Missing required interview fields.');
  }
  const { clientName, assignedHR, designation } = check.normalized;

  const interviewId = interview.interviewId || `INT-${String(Date.now()).slice(-6)}`;
  const interviewTs = toFirestoreTimestamp(interview.interviewDate);

  const newInterview = {
    ...interview,
    clientName,
    assignedHR,
    designation,
    interviewId,
    interviewStatus: interview.interviewStatus || 'Pending',
    // Initial booking = 0 reschedules; reschedules pass incremented count
    rescheduleCount: Math.max(0, Number(interview.rescheduleCount) || 0),
    timeBucket: 'Upcoming',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: user.email,
    ...(interviewTs ? { interviewDateTs: interviewTs } : {})
  } as InterviewItem & Record<string, any>;

  await setDoc(doc(firestore, 'interviews', interviewId), newInterview);
  return newInterview;
}

export async function updateInterviewInFirestore(
  interviewId: string,
  updates: Partial<InterviewItem>,
  user: User
): Promise<InterviewItem> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'interviews', interviewId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as InterviewItem;
  const interviewTs = toFirestoreTimestamp(updates.interviewDate ?? existing.interviewDate);

  const merged: InterviewItem & Record<string, any> = {
    ...existing,
    ...updates,
    interviewId,
    updatedAt: serverTimestamp(),
    updatedBy: user.email,
    ...(interviewTs ? { interviewDateTs: interviewTs } : {})
  };

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

// ==================== JOININGS & BILLING ====================

export async function getJoiningsFromFirestore(): Promise<JoiningRecord[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'joinings'));
  const joinings: JoiningRecord[] = [];
  snapshot.forEach((docSnap) => {
    joinings.push(docSnap.data() as JoiningRecord);
  });
  return joinings;
}

export async function updateJoiningInFirestore(
  candidateId: string,
  updates: Partial<JoiningRecord>,
  user: User
): Promise<JoiningRecord> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'joinings', candidateId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as JoiningRecord;
  const joiningTs = toFirestoreTimestamp(updates.joiningDate ?? existing.joiningDate);

  const merged: JoiningRecord & Record<string, any> = {
    ...existing,
    ...updates,
    candidateId,
    updatedAt: serverTimestamp(),
    updatedBy: user.email,
    ...(joiningTs ? { joiningDateTs: joiningTs } : {})
  };

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

// ==================== LEADS ====================

export async function getLeadsFromFirestore(): Promise<LeadItem[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'leads'));
  const leads: LeadItem[] = [];
  snapshot.forEach((docSnap) => {
    leads.push(leadFromFirestore(docSnap.id, docSnap.data()));
  });
  return leads;
}

export async function submitLeadToFirestore(lead: Partial<LeadItem> & Record<string, any>, user: User): Promise<LeadItem> {
  const firestore = requireDb();
  const leadId = String(lead.leadId || lead['Lead ID'] || `NP-LEAD-${String(Date.now()).slice(-6)}`).trim();
  const cleanMobile = normalizePhoneNumber(lead.mobile ?? lead['Mobile Number']);
  if (!isValidIndianMobile(cleanMobile)) {
    throw new Error('Mobile Number must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
  }
  const rawAlt = String(lead.alternateMobile ?? lead['Alternate Mobile'] ?? '').trim();
  const cleanAlt = rawAlt ? normalizePhoneNumber(rawAlt) : '';
  if (rawAlt && !isValidIndianMobile(cleanAlt)) {
    throw new Error('Alternate Mobile must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
  }
  const cleanEmail = normalizeEmailStrict(lead.email ?? lead['Email ID']);
  const candidateName = normalizePersonName(lead.candidateName ?? lead['Candidate Name'] ?? '');

  // Strict duplicate guard against active candidateKeys (unless explicit UPDATE_EXISTING request)
  if (String(lead.requestType || lead['Request Type'] || 'NEW_CANDIDATE') !== 'UPDATE_EXISTING') {
    const keysToCheck = extractCandidateKeys({
      mobile: cleanMobile,
      alternateMobile: cleanAlt,
      email: cleanEmail
    });
    for (const k of keysToCheck) {
      const kSnap = await getDoc(doc(firestore, 'candidateKeys', k.keyId));
      if (kSnap.exists()) {
        const kd = kSnap.data() || {};
        const matchedId = String(kd.candidateId || '').trim();
        if (matchedId) {
          const candSnap = await getDoc(doc(firestore, 'candidates', matchedId));
          if (candSnap.exists() && !isSoftDeletedRecord(candSnap.data())) {
            const cData = candSnap.data() || {};
            const err = new DuplicateCandidateError({
              matchedCandidateId: matchedId,
              matchedCandidateName: String(cData.candidateName || cData['Candidate Name'] || matchedId),
              matchedOwnerHr: getCandidateOwnerHrValue(cData),
              matchField: k.field,
              matchedValue: k.value
            });
            await logDuplicateAttemptToFirestore({
              incomingCandidateId: leadId,
              incomingName: candidateName,
              matchedCandidateId: err.matchedCandidateId,
              matchedCandidateName: err.matchedCandidateName,
              matchedOwnerHr: err.matchedOwnerHr,
              matchType: err.matchField,
              matchedValue: err.matchedValue,
              detectedBy: user.email,
              actionSource: 'ADD_CANDIDATE',
              notes: `Lead rejected: ${err.message}`
            });
            throw err;
          }
        }
      }
    }
  }

  const newLeadPayload: Record<string, any> = {
    leadId,
    received: serverTimestamp(),
    submittedByHR: user.name || user.email,
    requestType: String(lead.requestType || lead['Request Type'] || 'NEW_CANDIDATE'),
    candidateName,
    mobile: cleanMobile,
    alternateMobile: cleanAlt,
    email: cleanEmail,
    designation: String(lead.designation ?? lead.Designation ?? '').trim(),
    location: String(lead.location ?? lead.Location ?? '').trim(),
    experience: String(lead.experience ?? lead.Experience ?? '').trim(),
    currentSalary: String(lead.currentSalary ?? lead['Current Salary'] ?? '').trim(),
    expectedSalary: String(lead.expectedSalary ?? lead['Expected Salary'] ?? '').trim(),
    noticePeriod: String(lead.noticePeriod ?? lead['Notice Period'] ?? '').trim(),
    source: String(lead.source ?? lead.Source ?? '').trim(),
    clientName: String(lead.clientName ?? lead['Client Name'] ?? '').trim(),
    remarks: String(lead.remarks ?? lead.Remarks ?? '').trim(),
    status: 'Pending',
    industry: String(lead.industry ?? lead.Industry ?? '').trim(),
    assignToHR: String(lead.assignToHR ?? lead['Assign To HR'] ?? '').trim(),
    ...(lead.candidateId ?? lead['Candidate ID']
      ? { candidateId: String(lead.candidateId ?? lead['Candidate ID']).trim() }
      : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  await setDoc(doc(firestore, 'leads', leadId), newLeadPayload);
  return leadFromFirestore(leadId, { ...newLeadPayload, received: formatDateTimeIST(new Date()) });
}

export async function approveLeadInFirestore(leadId: string, user: User): Promise<void> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'leads', leadId);
  await updateDoc(docRef, {
    status: 'Approved',
    processedBy: user.email,
    processedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
}

export async function rejectLeadInFirestore(leadId: string, reason: string, user: User): Promise<void> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'leads', leadId);
  await updateDoc(docRef, {
    status: 'Rejected',
    adminNote: reason,
    rejectionReason: reason,
    processedBy: user.email,
    processedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
}

// ==================== HR REGISTRY ====================

export async function getHRsFromFirestore(candidates?: Candidate[]): Promise<HRRecord[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'hrs'));
  const hrs: HRRecord[] = [];
  snapshot.forEach((docSnap) => {
    hrs.push(hrFromFirestore(docSnap.id, docSnap.data()));
  });
  return deduplicateHRRecords(hrs, candidates);
}

/**
 * Creates an HR_RECRUITER account in `users` if no user document exists yet for that email.
 * Strictly non-destructive: existing user accounts are never modified.
 */
export async function ensureRecruiterRBACAccountInFirestore(params: {
  hrId?: string;
  name?: string;
  email: string;
  activeStatus?: string;
  createdByEmail: string;
}): Promise<{ created: boolean; email: string }> {
  const firestore = requireDb();
  const profile = buildRecruiterRBACProfile({
    hrId: params.hrId,
    name: params.name,
    email: params.email,
    activeStatus: params.activeStatus
  });
  if (!profile) {
    return { created: false, email: '' };
  }

  const emailDocRef = doc(firestore, 'users', profile.email);
  const [emailDocSnap, querySnap] = await Promise.all([
    getDoc(emailDocRef),
    getDocs(query(collection(firestore, 'users'), where('email', '==', profile.email), limit(1)))
  ]);

  if (emailDocSnap.exists() || !querySnap.empty) {
    return { created: false, email: profile.email };
  }

  await setDoc(emailDocRef, {
    ...profile,
    createdBy: params.createdByEmail || 'system',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  await logAuditEntry({
    candidateId: 'RBAC',
    candidateName: `${profile.name} (${profile.email})`,
    previousValue: 'None',
    newValue: `HR_RECRUITER | Active | Self Pipeline (${profile.email}) | Must Change Password`,
    action: 'RBAC_ACCOUNT_CREATED',
    updatedBy: params.createdByEmail || 'system',
    hrName: profile.name,
    entity: 'users',
    actionType: 'SECURITY'
  });

  return { created: true, email: profile.email };
}

/**
 * One-time / on-demand backfill creating missing `users` RBAC accounts for HR Registry entries.
 * Existing accounts are never touched.
 */
export async function syncMissingHRsToRBACFromFirestore(user: User): Promise<{
  createdCount: number;
  skippedCount: number;
  createdEmails: string[];
}> {
  const firestore = requireDb();
  const [hrSnap, userSnap] = await Promise.all([
    getDocs(collection(firestore, 'hrs')),
    getDocs(collection(firestore, 'users'))
  ]);

  const hrs: HRRecord[] = hrSnap.docs.map((d) => hrFromFirestore(d.id, d.data()));

  const existingUsers = userSnap.docs.map((d) => ({
    email: String(d.data()?.email || d.id || '').trim().toLowerCase()
  }));

  const { toCreate, skippedExistingCount } = planMissingRBACAccountsFromHRs(hrs, existingUsers);
  if (toCreate.length === 0) {
    return { createdCount: 0, skippedCount: skippedExistingCount, createdEmails: [] };
  }

  for (const chunk of chunkArray(toCreate, 450)) {
    const batch = writeBatch(firestore);
    for (const profile of chunk) {
      batch.set(doc(firestore, 'users', profile.email), {
        ...profile,
        createdBy: user.email || 'system',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    await batch.commit();
  }

  const createdEmails = toCreate.map((u) => u.email);
  await logAuditEntry({
    candidateId: 'RBAC_SYNC',
    candidateName: `Synced ${createdEmails.length} HR(s) to RBAC`,
    previousValue: 'Missing RBAC accounts',
    newValue: createdEmails.join(', '),
    action: 'SYNC_HRS_TO_RBAC',
    updatedBy: user.email,
    hrName: user.name || user.email,
    entity: 'users',
    actionType: 'SECURITY'
  });

  return {
    createdCount: toCreate.length,
    skippedCount: skippedExistingCount,
    createdEmails
  };
}

export async function addHRToFirestore(
  hr: Partial<HRRecord> & Record<string, any>,
  user: User
): Promise<HRRecord & { _rbacCreated?: boolean }> {
  const firestore = requireDb();
  const rawEmail = String(hr.hrEmail || hr.email || hr['HR Email'] || '').trim().toLowerCase();
  const rawName = normalizePersonName(String(hr.hrName || hr.name || hr['HR Name'] || ''));
  const requestedHrId = String(hr.hrId || hr['HR ID'] || '').trim().toUpperCase();

  const existingAll = await getDocs(collection(firestore, 'hrs'));

  const duplicateDoc = existingAll.docs.find((d) => {
    const data = d.data();
    const docEmail = String(data.hrEmail || data['HR Email'] || data.email || '').trim().toLowerCase();
    const docHrId = String(data.hrId || data['HR ID'] || d.id).trim().toUpperCase();
    return (rawEmail && docEmail === rawEmail) || (requestedHrId && docHrId === requestedHrId);
  });

  if (duplicateDoc) {
    const existingHr = hrFromFirestore(duplicateDoc.id, duplicateDoc.data());
    const canonicalHrId = existingHr.hrId || duplicateDoc.id.toUpperCase();
    const payload = hrToFirestore(
      {
        hrId: canonicalHrId,
        hrName: rawName || existingHr.hrName,
        hrEmail: rawEmail || existingHr.hrEmail,
        activeStatus: 'Active',
        assignedCandidateCount: existingHr.assignedCandidateCount || 0
      },
      { isCreate: false, userEmail: user.email }
    );
    await setDoc(doc(firestore, 'hrs', canonicalHrId), payload, { merge: true });
    const rbacRes = await ensureRecruiterRBACAccountInFirestore({
      hrId: canonicalHrId,
      name: payload.hrName,
      email: payload.hrEmail,
      activeStatus: payload.activeStatus,
      createdByEmail: user.email
    });
    return {
      hrId: canonicalHrId,
      hrName: payload.hrName,
      hrEmail: payload.hrEmail,
      activeStatus: payload.activeStatus,
      registrationDate: existingHr.registrationDate || formatDateTimeIST(new Date()),
      assignedCandidateCount: payload.assignedCandidateCount,
      _rbacCreated: rbacRes.created
    };
  }

  let maxNum = 0;
  existingAll.forEach((d) => {
    const idCandidate = String(d.data()?.hrId || d.data()?.['HR ID'] || d.id || '');
    const m = idCandidate.match(/NP-HR-(\d+)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  });

  const hrId = requestedHrId || `NP-HR-${String(maxNum + 1).padStart(3, '0')}`;
  const activeStatus = hr.activeStatus || hr.status || hr['Active Status'] || 'Active';
  const assignedCandidateCount = Number(hr.assignedCandidateCount ?? hr['Assigned Candidate Count'] ?? 0) || 0;
  const payload = hrToFirestore(
    {
      hrId,
      hrName: rawName,
      hrEmail: rawEmail,
      activeStatus,
      assignedCandidateCount
    },
    { isCreate: true, userEmail: user.email }
  );

  await setDoc(doc(firestore, 'hrs', hrId), payload);
  const rbacRes = await ensureRecruiterRBACAccountInFirestore({
    hrId,
    name: rawName,
    email: rawEmail,
    activeStatus,
    createdByEmail: user.email
  });

  return {
    hrId,
    hrName: rawName,
    hrEmail: rawEmail,
    activeStatus,
    registrationDate: formatDateTimeIST(new Date()),
    assignedCandidateCount,
    _rbacCreated: rbacRes.created
  };
}

export async function updateHRInFirestore(
  hrId: string,
  updates: Partial<HRRecord> & { status?: string; [k: string]: any },
  user: User
): Promise<HRRecord> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'hrs', hrId);
  const snap = await getDoc(docRef);
  const existing = snap.exists() ? hrFromFirestore(hrId, snap.data()) : ({ hrId, hrName: '', hrEmail: '', activeStatus: 'Active', assignedCandidateCount: 0 } as HRRecord);

  const nextHr: HRRecord = {
    hrId,
    hrName: String(updates.hrName ?? updates['HR Name'] ?? existing.hrName ?? '').trim(),
    hrEmail: String(updates.hrEmail ?? updates['HR Email'] ?? existing.hrEmail ?? '').trim().toLowerCase(),
    activeStatus: updates.activeStatus || updates.status || updates['Active Status'] || existing.activeStatus || 'Active',
    registrationDate: existing.registrationDate || formatDateTimeIST(new Date()),
    assignedCandidateCount: Number(updates.assignedCandidateCount ?? updates['Assigned Candidate Count'] ?? existing.assignedCandidateCount ?? 0) || 0
  };

  await setDoc(docRef, hrToFirestore(nextHr, { isCreate: false, userEmail: user.email }), { merge: true });
  return nextHr;
}

// ==================== AUDITS & DUPLICATES ====================

export async function logAuditEntry(entry: Partial<AuditLogEntry>): Promise<void> {
  try {
    if (entry.action === 'CALL_ATTEMPT') {
      const candKey = `${String(entry.candidateId || '').trim()}|${String(entry.updatedBy || '').trim().toLowerCase()}`;
      const now = Date.now();
      const prevAt = recentCallAttemptTimestamps.get(candKey) || 0;
      if (now - prevAt < CALL_AUDIT_COOLDOWN_MS) {
        return;
      }
      recentCallAttemptTimestamps.set(candKey, now);
    }

    const firestore = requireDb();
    await addDoc(collection(firestore, 'audits'), auditToFirestore(entry));
  } catch (err) {
    console.warn('Failed to write audit entry to Firestore:', err);
  }
}

export async function getAuditsFromFirestore(): Promise<AuditLogEntry[]> {
  const { audits } = await getAuditsPageFromFirestore({ pageSize: 200 });
  return audits;
}

/**
 * Paginated audits loader using limit() + startAfter().
 */
export async function getAuditsPageFromFirestore(params: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
} = {}): Promise<{
  audits: AuditLogEntry[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}> {
  const { pageSize = 200, cursor = null } = params;
  const firestore = requireDb();
  const auditsRef = collection(firestore, 'audits');
  let snapshot;
  try {
    const constraints: any[] = [orderBy('createdAt', 'desc')];
    if (cursor) constraints.push(startAfter(cursor));
    constraints.push(limit(pageSize + 1));
    snapshot = await getDocs(query(auditsRef, ...constraints));
  } catch {
    snapshot = await getDocs(query(auditsRef, limit(pageSize)));
  }

  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;

  const audits: (AuditLogEntry & { _sortMs?: number })[] = [];
  pageDocs.forEach((docSnap) => {
    const parsed = auditFromFirestore(docSnap.id, docSnap.data());
    const data = docSnap.data() as any;
    const rawTs = data.createdAt || data.timestamp || data.Timestamp;
    let sortMs = 0;
    if (rawTs?.toDate) sortMs = rawTs.toDate().getTime();
    else if (parsed.timestamp && parsed.timestamp !== '-') {
      const m = parsed.timestamp.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
      if (m) sortMs = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
    }
    audits.push({
      ...parsed,
      _sortMs: sortMs
    });
  });

  audits.sort((a, b) => (b._sortMs || 0) - (a._sortMs || 0));
  return {
    audits: audits.map(({ _sortMs, ...rest }) => rest as AuditLogEntry),
    nextCursor,
    hasMore
  };
}

export async function getDuplicatesFromFirestore(): Promise<DuplicateLogEntry[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'duplicates'));
  const duplicates: DuplicateLogEntry[] = [];
  snapshot.forEach((docSnap) => {
    duplicates.push(duplicateFromFirestore(docSnap.id, docSnap.data()));
  });
  return duplicates;
}

// ==================== DROPDOWNS (TTL CACHED) ====================

const CONFIG_CACHE_TTL_MS = 5 * 60 * 1000;
let dropdownsCache: { data: Record<string, DropdownOption[]>; expiresAt: number } | null = null;
let teamMappingsCache: { data: Record<string, string[]>; expiresAt: number } | null = null;

export function invalidateMetadataCache(): void {
  dropdownsCache = null;
  teamMappingsCache = null;
  dispositionRulesCache = null;
}

export async function getDropdownsFromFirestore(forceRefresh = false): Promise<Record<string, DropdownOption[]>> {
  if (!forceRefresh && dropdownsCache && dropdownsCache.expiresAt > Date.now()) {
    return dropdownsCache.data;
  }
  const firestore = requireDb();
  const snap = await getDoc(doc(firestore, 'dropdowns', 'categories'));
  if (snap.exists()) {
    const data = snap.data() as Record<string, DropdownOption[]>;
    dropdownsCache = { data, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
    return data;
  }

  // Default dropdown seed
  const defaultDropdowns: Record<string, DropdownOption[]> = {
    'Calling Disposition': [
      { List: 'Calling Disposition', Option: 'Not Called', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Call Back', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Connected', Active: 'TRUE', System: 'TRUE' }
    ],
    'Sub-Disposition': [
      { List: 'Sub-Disposition', Option: 'Interested', 'Parent Disposition': 'Interested', 'Call Status': 'Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Interview Schedule', 'Parent Disposition': 'Interested', 'Call Status': 'Lineup', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Salary Issue', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Location Issue', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Not Interested', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Working', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Other', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Call Back', 'Parent Disposition': 'Call Back', 'Call Status': 'Call Back', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Not Eligible', 'Parent Disposition': 'Not Prospect', 'Call Status': 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Irrelevant Profile', 'Parent Disposition': 'Not Prospect', 'Call Status': 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Ringing', 'Parent Disposition': 'Not Connected', 'Call Status': 'Ringing', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Switched Off', 'Parent Disposition': 'Not Connected', 'Call Status': 'Switched Off', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Not Reachable', 'Parent Disposition': 'Not Connected', 'Call Status': 'Not Reachable', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Call Disconnected', 'Parent Disposition': 'Not Connected', 'Call Status': 'Call Disconnected', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Busy', 'Parent Disposition': 'Not Connected', 'Call Status': 'Busy', Active: 'TRUE', System: 'TRUE' }
    ],
    'Interview Status': [
      { List: 'Interview Status', Option: 'Pending', Active: 'TRUE', System: 'TRUE' },
      { List: 'Interview Status', Option: 'Attended', Active: 'TRUE', System: 'TRUE' },
      { List: 'Interview Status', Option: 'Rescheduled', Active: 'TRUE', System: 'TRUE' },
      { List: 'Interview Status', Option: 'Drop After Lineup', Active: 'TRUE', System: 'TRUE' },
      { List: 'Interview Status', Option: 'Other', Active: 'TRUE', System: 'TRUE' }
    ],
    'Selection Status': [
      { List: 'Selection Status', Option: 'Pending', Active: 'TRUE', System: 'TRUE' },
      { List: 'Selection Status', Option: 'Selected', Active: 'TRUE', System: 'TRUE' },
      { List: 'Selection Status', Option: 'Rejected', Active: 'TRUE', System: 'TRUE' },
      { List: 'Selection Status', Option: 'On Hold', Active: 'TRUE', System: 'TRUE' }
    ],
    'Joining Status': [
      { List: 'Joining Status', Option: 'Pending', Active: 'TRUE', System: 'TRUE' },
      { List: 'Joining Status', Option: 'Joined', Active: 'TRUE', System: 'TRUE' },
      { List: 'Joining Status', Option: 'Not Joined', Active: 'TRUE', System: 'TRUE' },
      { List: 'Joining Status', Option: 'Dropped', Active: 'TRUE', System: 'TRUE' }
    ],
    'Industry': [
      { List: 'Industry', Option: 'IT / Software', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'ITES / BPO / KPO', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'BFSI', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'Manufacturing', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'Retail', Active: 'TRUE', System: 'FALSE' }
    ]
  };

  await setDoc(doc(firestore, 'dropdowns', 'categories'), defaultDropdowns);
  return defaultDropdowns;
}

export async function addDropdownOptionInFirestore(
  list: string,
  option: string,
  parentDisposition?: string,
  callStatus?: string
): Promise<Record<string, DropdownOption[]>> {
  const firestore = requireDb();
  const current = await getDropdownsFromFirestore();
  const listItems = [...(current[list] || [])];
  if (!listItems.some((item) => item.Option.toLowerCase() === option.trim().toLowerCase())) {
    listItems.push({
      List: list,
      Option: option.trim(),
      ...(parentDisposition ? { 'Parent Disposition': parentDisposition.trim() } : {}),
      ...(callStatus ? { 'Call Status': callStatus.trim() } : {}),
      Active: 'TRUE',
      System: 'FALSE'
    });
  }
  const updated = { ...current, [list]: listItems };
  await setDoc(doc(firestore, 'dropdowns', 'categories'), updated, { merge: true });
  invalidateMetadataCache();
  return updated;
}

export async function toggleDropdownOptionInFirestore(
  list: string,
  option: string,
  active: boolean
): Promise<Record<string, DropdownOption[]>> {
  const firestore = requireDb();
  const current = await getDropdownsFromFirestore();
  const listItems = (current[list] || []).map((item) =>
    item.Option === option ? { ...item, Active: active ? 'TRUE' : 'FALSE' } : item
  );
  const updated = { ...current, [list]: listItems };
  await setDoc(doc(firestore, 'dropdowns', 'categories'), updated, { merge: true });
  invalidateMetadataCache();
  return updated;
}

// ==================== DATA INTEGRITY, COUNTS, LISTENERS & FULL BACKUP ====================

export interface HealthConfigDoc {
  lastKnownCounts?: {
    candidates?: number;
    interviews?: number;
    joinings?: number;
    hrs?: number;
  };
  updatedAt?: any;
  updatedBy?: string;
}

export async function getHealthConfigFromFirestore(): Promise<HealthConfigDoc | null> {
  try {
    const firestore = requireDb();
    const snap = await getDoc(doc(firestore, 'config', 'health'));
    return snap.exists() ? (snap.data() as HealthConfigDoc) : null;
  } catch {
    return null;
  }
}

/**
 * Server-side aggregate KPI tile counts using Firebase getCountFromServer().
 */
export async function getKpiCountsFromFirestore(user: User): Promise<{
  totalCandidates: number;
  connected: number;
  selected: number;
  joined: number;
  interviews: number;
  joinings: number;
  pendingLeads: number;
}> {
  const firestore = requireDb();
  const candCol = collection(firestore, 'candidates');
  const isHr = user.role === 'HR_RECRUITER' || user.role === 'HR';
  const baseScope = isHr ? [where('hrEmail', '==', user.email.toLowerCase())] : [];

  const [totalSnap, connSnap, selSnap, joinCandSnap, intSnap, joinSnap, leadSnap] = await Promise.allSettled([
    getCountFromServer(query(candCol, ...baseScope)),
    getCountFromServer(query(candCol, ...baseScope, where('connectStatus', '==', 'Connect'))),
    getCountFromServer(query(candCol, ...baseScope, where('selectionStatus', '==', 'Selected'))),
    getCountFromServer(query(candCol, ...baseScope, where('joiningStatus', '==', 'Joined'))),
    getCountFromServer(collection(firestore, 'interviews')),
    getCountFromServer(collection(firestore, 'joinings')),
    getCountFromServer(query(collection(firestore, 'leads'), where('status', '==', 'Pending')))
  ]);

  const countVal = (res: PromiseSettledResult<any>) =>
    res.status === 'fulfilled' ? Number(res.value.data().count || 0) : 0;

  return {
    totalCandidates: countVal(totalSnap),
    connected: countVal(connSnap),
    selected: countVal(selSnap),
    joined: countVal(joinCandSnap),
    interviews: countVal(intSnap),
    joinings: countVal(joinSnap),
    pendingLeads: countVal(leadSnap)
  };
}

/**
 * Real-time listener ONLY for pending lead approvals count (supports camelCase & legacy Status).
 */
export function subscribeToPendingLeadsCount(onChange: (count: number) => void): () => void {
  const firestore = requireDb();
  return onSnapshot(
    collection(firestore, 'leads'),
    (snap) => {
      let count = 0;
      snap.forEach((d) => {
        const st = String(d.data()?.status || d.data()?.Status || '').trim();
        if (st === 'Pending') count++;
      });
      onChange(count);
    },
    (err) => console.warn('[subscribeToPendingLeadsCount] Listener warning:', err.message)
  );
}

/**
 * Real-time listener ONLY for config/health anomaly status.
 */
export function subscribeToHealthConfig(onChange: (docData: HealthConfigDoc | null) => void): () => void {
  const firestore = requireDb();
  return onSnapshot(
    doc(firestore, 'config', 'health'),
    (snap) => onChange(snap.exists() ? (snap.data() as HealthConfigDoc) : null),
    (err) => console.warn('[subscribeToHealthConfig] Listener warning:', err.message)
  );
}

/**
 * Exports all CRM Firestore collections as a single structured JSON snapshot for disaster recovery.
 */
export async function exportFullBackupFromFirestore(user: User): Promise<Record<string, any>> {
  const firestore = requireDb();
  const collectionsToExport = [
    'candidates',
    'candidateKeys',
    'interviews',
    'joinings',
    'hrs',
    'clients',
    'openings',
    'leads',
    'dropdowns',
    'audits',
    'duplicates',
    'config'
  ];

  const data: Record<string, any[]> = {};
  const counts: Record<string, number> = {};

  for (const colName of collectionsToExport) {
    const snap = await getDocs(collection(firestore, colName));
    data[colName] = snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
    counts[colName] = snap.size;
  }

  return {
    exportedAt: new Date().toISOString(),
    exportedBy: user.email,
    project: 'novapulse-crm',
    counts,
    collections: data
  };
}

// ==================== DASHBOARD METRICS ====================

export async function computeDashboardFromFirestore(user: User): Promise<DashboardMetrics> {
  const [candidates, interviews, joinings, clients, hrs] = await Promise.all([
    getCandidatesFromFirestore(user),
    getInterviewsFromFirestore(),
    getJoiningsFromFirestore(),
    getClientsFromFirestore(),
    getHRsFromFirestore()
  ]);
  return computeDashboardMetricsFromCollections(candidates, interviews, joinings, clients, hrs);
}

// ==================== RBAC & USERS ====================

export async function getRBACOverviewFromFirestore(user: User): Promise<RBACOverview> {
  const firestore = requireDb();
  const [snapshot, teamMapSnap] = await Promise.all([
    getDocs(collection(firestore, 'users')),
    getDoc(doc(firestore, 'config', 'team_mappings')).catch(() => null)
  ]);

  const rawTeamMapping: Record<string, string[]> =
    teamMapSnap && teamMapSnap.exists()
      ? (teamMapSnap.data() as Record<string, string[]>)
      : {};

  const teamMapping: Record<string, string[]> = {};
  Object.entries(rawTeamMapping).forEach(([mgr, list]) => {
    if (Array.isArray(list)) {
      teamMapping[mgr.toLowerCase()] = list.map((e) => String(e).toLowerCase());
    }
  });

  const userByEmail = new Map<string, RBACUser & { _hasLogin?: boolean; _isUidDoc?: boolean }>();

  snapshot.forEach((docSnap) => {
    const data = docSnap.data();
    const email = String(data.email || '').trim().toLowerCase();
    const key = email || docSnap.id;
    const isUidDoc = Boolean(data.uid && docSnap.id === data.uid);
    const hasLogin = Boolean(data.last_login);
    const mappedTeam = email && teamMapping[email] ? teamMapping[email] : data.teamRecruiterEmails || [];

    const candidateUser: RBACUser & { _hasLogin?: boolean; _isUidDoc?: boolean } = {
      ...(data.uid ? { uid: String(data.uid) } : isUidDoc ? { uid: docSnap.id } : {}),
      user_id: data.user_id || docSnap.id,
      email: data.email || '',
      name: data.name || '',
      role: data.role || 'HR_RECRUITER',
      status: data.status || 'Active',
      must_change_password: Boolean(data.must_change_password),
      failed_attempts: data.failed_attempts || 0,
      locked_until: data.locked_until || '',
      last_login: data.last_login || '',
      password_updated_at: data.password_updated_at || '',
      password_updated_by: data.password_updated_by || '',
      teamRecruiterEmails: mappedTeam,
      _hasLogin: hasLogin,
      _isUidDoc: isUidDoc
    };

    const existing = userByEmail.get(key);
    if (!existing) {
      userByEmail.set(key, candidateUser);
    } else {
      const preferCandidate =
        (candidateUser._isUidDoc && !existing._isUidDoc) ||
        (candidateUser._hasLogin && !existing._hasLogin);
      const base = preferCandidate ? candidateUser : existing;
      const other = preferCandidate ? existing : candidateUser;
      userByEmail.set(key, {
        ...other,
        ...base,
        last_login: base.last_login || other.last_login || '',
        teamRecruiterEmails:
          base.teamRecruiterEmails && base.teamRecruiterEmails.length > 0
            ? base.teamRecruiterEmails
            : other.teamRecruiterEmails || []
      });
    }
  });

  const users: RBACUser[] = Array.from(userByEmail.values()).map(({ _hasLogin, _isUidDoc, ...u }) => u);

  if (users.length === 0) {
    const defaultTeamUsers: RBACUser[] = [
      { user_id: 'superadmin', email: 'novapulse739@gmail.com', name: 'Super Administrator', role: 'SUPER_ADMIN', status: 'Active' },
      { user_id: 'admin', email: 'admin@novapulse.co.in', name: 'Recruitment Admin', role: 'ADMIN', status: 'Active' },
      { user_id: 'manager', email: 'manager@novapulse.co.in', name: 'Recruitment Manager', role: 'RECRUITMENT_MANAGER', status: 'Active', teamRecruiterEmails: teamMapping['manager@novapulse.co.in'] || [] },
      { user_id: 'anshu', email: 'hr@novapulse.co.in', name: 'Anshu', role: 'HR_RECRUITER', status: 'Active' },
      { user_id: 'jigyasa', email: 'gjigyasa11@gmail.com', name: 'Jigyasha', role: 'HR_RECRUITER', status: 'Active' },
      { user_id: 'finance', email: 'finance@novapulse.co.in', name: 'Finance Officer', role: 'FINANCE', status: 'Active' }
    ];
    users.push(...defaultTeamUsers);
  }

  return {
    users,
    rolePermissions: ROLE_PERMISSIONS,
    allPermissions: PERMISSIONS as unknown as Record<string, string>,
    teamMapping,
    rbacEnabled: true
  };
}
