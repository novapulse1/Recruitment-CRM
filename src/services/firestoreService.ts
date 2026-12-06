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
  parseAnyTimestamp,
  formatDateTimeIST,
  formatDateIST,
  formatRoleDisplay,
  normalizeConnectStatus,
  normalizeOpeningStatus,
  normalizePersonName,
  parseCandidateIdNumber,
  isSoftDeletedRecord,
  shouldAutoConnectCandidate,
  resolveAutoPipelineStage,
  validateInterviewSchedulingFields
} from '../utils/formatters';
import {
  buildRecruiterRBACProfile,
  computeDashboardMetricsFromCollections,
  deduplicateHRRecords,
  planMissingRBACAccountsFromHRs
} from '../utils/crmMetrics';
import { chunkArray } from '../utils/csvImportEngine';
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
  const parsed = parseAnyTimestamp(val);
  return parsed ? Timestamp.fromDate(parsed) : null;
}

function buildCandidateTimestampFields(data: Record<string, any>, isNew: boolean): Record<string, any> {
  const tsFields: Record<string, any> = {
    updatedAt: serverTimestamp()
  };

  if (isNew) {
    tsFields.createdAt = toFirestoreTimestamp(data['Entry Date']) || serverTimestamp();
  }

  const entryTs = toFirestoreTimestamp(data['Entry Date']);
  if (entryTs) tsFields.entryDate = entryTs;

  const interviewTs = toFirestoreTimestamp(data['Interview Date']);
  if (interviewTs) tsFields.interviewDate = interviewTs;

  const joiningTs = toFirestoreTimestamp(data['Joining Date']);
  if (joiningTs) tsFields.joiningDate = joiningTs;

  return tsFields;
}

export function normalizeCandidateRecord(cand: Candidate): Candidate {
  if (!cand) return cand;
  const updated: Candidate = { ...cand };

  // Reconcile alternate field names that legacy imports or external scripts may have written
  if (!updated['Pipeline Stage'] && ((updated as any).pipelineStage || (updated as any).stage)) {
    updated['Pipeline Stage'] = String((updated as any).pipelineStage || (updated as any).stage);
  }
  if (String(updated['Pipeline Stage'] || '').trim().toLowerCase() === 'lined up') {
    updated['Pipeline Stage'] = 'Interview Scheduled';
  }
  if (!updated['Client Name'] && (updated as any).clientName) {
    updated['Client Name'] = String((updated as any).clientName);
  }
  if (!updated['Opening ID'] && (updated as any).openingId) {
    updated['Opening ID'] = String((updated as any).openingId);
  }

  if (updated['Connect Status'] !== undefined) {
    updated['Connect Status'] = normalizeConnectStatus(updated['Connect Status']);
  }

  // Hydrate & normalize display date/datetime strings consistently in Asia/Kolkata (dd-MMM-yyyy / dd-MMM-yyyy HH:mm)
  if ((updated as any).entryDate || updated['Entry Date']) {
    const formattedEntry = formatDateIST((updated as any).entryDate || updated['Entry Date']);
    if (formattedEntry && formattedEntry !== '-') updated['Entry Date'] = formattedEntry;
  }
  if ((updated as any).interviewDate || updated['Interview Date']) {
    const formattedInt = formatDateIST((updated as any).interviewDate || updated['Interview Date']);
    if (formattedInt && formattedInt !== '-') updated['Interview Date'] = formattedInt;
  }
  if ((updated as any).joiningDate || updated['Joining Date']) {
    const formattedJoin = formatDateIST((updated as any).joiningDate || updated['Joining Date']);
    if (formattedJoin && formattedJoin !== '-') updated['Joining Date'] = formattedJoin;
  }
  if ((updated as any).updatedAt || updated['Last Updated']) {
    const formattedUpd = formatDateTimeIST(updated['Last Updated'] || (updated as any).updatedAt);
    if (formattedUpd && formattedUpd !== '-') updated['Last Updated'] = formattedUpd;
  }

  // Section 3d: Disposition = "Interview Schedule" -> "Interested" + Sub = "Interview Schedule"
  if (updated['Calling Disposition'] === 'Interview Schedule') {
    updated['Calling Disposition'] = 'Interested';
    if (!updated['Sub-Disposition'] || updated['Sub-Disposition'] === 'Interview Schedule') {
      updated['Sub-Disposition'] = 'Interview Schedule';
    }
  }

  // Section 4d: Interview Status = "Not Responding" -> "Other"
  if (updated['Interview Status'] === 'Not Responding') {
    updated['Interview Status'] = 'Other';
  }

  // Section 4a: When an interview is scheduled (Sub-Disposition = Interview Schedule or Interview Date set), default Interview Status to "Pending"
  const intStatusStr = String(updated['Interview Status'] ?? '').trim();
  const intDateStr = String(updated['Interview Date'] ?? '').trim();
  if (
    (updated['Sub-Disposition'] === 'Interview Schedule' || (intDateStr && intDateStr !== '-')) &&
    !intStatusStr
  ) {
    updated['Interview Status'] = 'Pending';
  }

  return updated;
}

export async function getCandidatesFromFirestore(
  user: User,
  options?: { includeDeleted?: boolean }
): Promise<Candidate[]> {
  const firestore = requireDb();
  const candidatesRef = collection(firestore, 'candidates');
  let q = query(candidatesRef);

  // Apply RBAC record scoping: SUPER_ADMIN, ADMIN, RECRUITMENT_MANAGER, FINANCE read full set (manager scoped in memory)
  if (user.role === 'HR_RECRUITER' || user.role === 'HR') {
    q = query(candidatesRef, where('HR Email', '==', user.email.toLowerCase()));
  }

  const snapshot = await getDocs(q);
  const candidates: Candidate[] = [];
  snapshot.forEach((docSnap) => {
    const raw = docSnap.data() as Candidate;
    const withId = raw && !raw['Candidate ID'] ? { ...raw, 'Candidate ID': docSnap.id } : raw;
    const normalized = normalizeCandidateRecord(withId);
    if (options?.includeDeleted || !isSoftDeletedRecord(normalized)) {
      candidates.push(normalized);
    }
  });

  // For managers: filter team recruiters using Firestore config/team_mappings
  if (user.role === 'RECRUITMENT_MANAGER') {
    const mappedTeam =
      user.teamRecruiterEmails && user.teamRecruiterEmails.length > 0
        ? user.teamRecruiterEmails
        : await getManagerTeamFromFirestore(user.email);
    const team = mappedTeam.map((e) => e.trim().toLowerCase()).filter(Boolean);
    return candidates.filter((c) => {
      const cEmail = String(c['HR Email'] || '').trim().toLowerCase();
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
    constraints.push(where('HR Email', '==', user.email.toLowerCase()));
  }
  constraints.push(orderBy('Candidate ID', 'desc'));
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(pageSize + 1));

  const snapshot = await getDocs(query(candidatesRef, ...constraints));
  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1] : null;

  const candidates: Candidate[] = [];
  pageDocs.forEach((docSnap) => {
    const raw = docSnap.data() as Candidate;
    const withId = raw && !raw['Candidate ID'] ? { ...raw, 'Candidate ID': docSnap.id } : raw;
    const normalized = normalizeCandidateRecord(withId);
    if (!isSoftDeletedRecord(normalized)) {
      candidates.push(normalized);
    }
  });

  return { candidates, nextCursor, hasMore };
}

/**
 * Fetches a single candidate by document ID (or fallback Candidate ID query)
 * along with candidate-scoped audits and interviews — avoids full collection downloads.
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

  let rawCandidate: Candidate | null = null;
  if (candSnap.exists()) {
    const data = candSnap.data() as Candidate;
    rawCandidate = !data['Candidate ID'] ? { ...data, 'Candidate ID': candSnap.id } : data;
  } else {
    const fallbackSnap = await getDocs(
      query(collection(firestore, 'candidates'), where('Candidate ID', '==', cleanId), limit(1))
    );
    if (!fallbackSnap.empty) {
      const first = fallbackSnap.docs[0];
      const data = first.data() as Candidate;
      rawCandidate = !data['Candidate ID'] ? { ...data, 'Candidate ID': cleanId } : data;
    }
  }

  if (!rawCandidate) {
    throw new Error(`Candidate ${cleanId} not found`);
  }

  const candidate = normalizeCandidateRecord(rawCandidate);
  const candHrEmail = String(candidate['HR Email'] || '').trim().toLowerCase();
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

  const [auditsResult, interviewsResult] = await Promise.allSettled([
    getDocs(query(collection(firestore, 'audits'), where('Candidate ID', '==', cleanId), limit(100))),
    getDocs(query(collection(firestore, 'interviews'), where('candidateId', '==', cleanId), limit(50)))
  ]);

  const audits: (AuditLogEntry & { _sortMs?: number })[] = [];
  if (auditsResult.status === 'fulfilled') {
    auditsResult.value.forEach((d) => {
      const data = d.data() as any;
      const parsedTime = parseAnyTimestamp(data.createdAt) || parseAnyTimestamp(data.Timestamp);
      audits.push({
        ...data,
        Timestamp: parsedTime ? formatDateTimeIST(parsedTime) : String(data.Timestamp || '-'),
        _sortMs: parsedTime ? parsedTime.getTime() : 0
      });
    });
    audits.sort((a, b) => (b._sortMs || 0) - (a._sortMs || 0));
  }

  const interviews: InterviewItem[] = [];
  if (interviewsResult.status === 'fulfilled') {
    interviewsResult.value.forEach((d) => {
      interviews.push(d.data() as InterviewItem);
    });
  }

  return {
    candidate,
    audits: audits.map(({ _sortMs, ...rest }) => rest as AuditLogEntry),
    interviews
  };
}

const FIRESTORE_IN_QUERY_LIMIT = 30;

/**
 * Checks a list of Candidate IDs against Firestore (`candidates` doc IDs, `Candidate ID` field,
 * and `joinings` `candidateId`) using batched `in` queries of up to 30 IDs per query.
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
    const [candDocSnap, candFieldSnap, joinFieldSnap] = await Promise.all([
      getDocs(query(collection(firestore, 'candidates'), where(documentId(), 'in', chunk))),
      getDocs(query(collection(firestore, 'candidates'), where('Candidate ID', 'in', chunk))),
      getDocs(query(collection(firestore, 'joinings'), where('candidateId', 'in', chunk)))
    ]);

    candDocSnap.forEach((d) => existing.add(d.id.trim().toUpperCase()));
    candFieldSnap.forEach((d) => {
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

export async function addCandidateToFirestore(candidate: Partial<Candidate>, user: User): Promise<Candidate> {
  const firestore = requireDb();
  let candidateId = String(candidate['Candidate ID'] || '').trim();

  if (!candidateId) {
    const [allocatedId] = await reserveCandidateIds(1, user.email);
    candidateId = allocatedId;
  } else {
    const [existingDoc, existingQuery] = await Promise.all([
      getDoc(doc(firestore, 'candidates', candidateId)),
      getDocs(query(collection(firestore, 'candidates'), where('Candidate ID', '==', candidateId), limit(1)))
    ]);
    if (existingDoc.exists() || !existingQuery.empty) {
      throw new Error(`Candidate with ID ${candidateId} already exists in Firestore. Duplicate IDs are not permitted.`);
    }
  }

  const nowStr = formatDateTimeIST(new Date());
  const cleanedName = normalizePersonName(candidate['Candidate Name']);
  const autoStage = resolveAutoPipelineStage({
    assignedHR: candidate['Assigned HR'],
    currentStage: candidate['Pipeline Stage']
  });
  const effectiveStage = autoStage || candidate['Pipeline Stage'] || 'Unassigned';
  const candidateWithStage = { ...candidate, 'Pipeline Stage': effectiveStage };
  const effectiveConnect = shouldAutoConnectCandidate(candidateWithStage)
    ? 'Connect'
    : normalizeConnectStatus(candidate['Connect Status']);

  const newCandidate: Candidate = {
    ...candidateWithStage,
    'Candidate ID': candidateId,
    'Candidate Name': cleanedName || candidate['Candidate Name'] || '',
    'Connect Status': effectiveConnect,
    'Entry Date': candidate['Entry Date'] || nowStr,
    'Record Status': candidate['Record Status'] || 'Active',
    'Created By': user.email,
    'Last Updated': nowStr,
    'Last Updated By': user.email,
    'Record Version': 1,
    ...buildCandidateTimestampFields(candidateWithStage as Record<string, any>, true)
  } as Candidate;

  // Atomic non-overwriting write to prevent race-condition duplicates
  const cleanCandidate: Record<string, any> = {};
  Object.entries(newCandidate).forEach(([k, v]) => {
    if (v !== undefined) cleanCandidate[k] = v;
  });

  const candRef = doc(firestore, 'candidates', candidateId);
  await runTransaction(firestore, async (transaction) => {
    const snap = await transaction.get(candRef);
    if (snap.exists()) {
      throw new Error(`Candidate with ID ${candidateId} already exists in Firestore. Duplicate IDs are not permitted.`);
    }
    transaction.set(candRef, cleanCandidate);
  });

  // Audit Log
  await logAuditEntry({
    Timestamp: nowStr,
    'Candidate ID': candidateId,
    'Candidate Name': newCandidate['Candidate Name'] || '',
    'Previous Value': 'None',
    'New Value': 'Record Created in Firestore',
    Action: 'RECORD_CREATED',
    'Updated By': user.email,
    'HR Name': user.name,
    'Source Spreadsheet': 'CANDIDATES',
    'Action Type': 'DATA'
  });

  return normalizeCandidateRecord(newCandidate);
}

export async function updateCandidateInFirestore(
  candidateId: string,
  updates: Partial<Candidate>,
  user: User
): Promise<Candidate> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'candidates', candidateId);
  const existingSnap = await getDoc(docRef);

  if (!existingSnap.exists()) {
    throw new Error(`Candidate with ID ${candidateId} not found in Firestore.`);
  }

  const existing = existingSnap.data() as Candidate;

  const normalizedUpdates: Partial<Candidate> = { ...updates };
  if (normalizedUpdates['Connect Status'] !== undefined) {
    normalizedUpdates['Connect Status'] = normalizeConnectStatus(normalizedUpdates['Connect Status']);
  }
  if (normalizedUpdates['Candidate Name'] !== undefined) {
    normalizedUpdates['Candidate Name'] = normalizePersonName(normalizedUpdates['Candidate Name']);
  }

  // Auto-stage on HR assignment/unassignment unless caller explicitly chose a progressed non-default stage
  if (normalizedUpdates['Assigned HR'] !== undefined && normalizedUpdates['Pipeline Stage'] === undefined) {
    const autoStage = resolveAutoPipelineStage({
      assignedHR: normalizedUpdates['Assigned HR'],
      currentStage: existing['Pipeline Stage'],
      previousHR: existing['Assigned HR']
    });
    if (autoStage) {
      normalizedUpdates['Pipeline Stage'] = autoStage;
    }
  }

  // Auto-set Connect Status = 'Connect' whenever disposition or pipeline stage progressed
  const candidateAfterPatch = { ...existing, ...normalizedUpdates };
  if (shouldAutoConnectCandidate(candidateAfterPatch) && normalizeConnectStatus(candidateAfterPatch['Connect Status']) !== 'Connect') {
    normalizedUpdates['Connect Status'] = 'Connect';
  }

  // Check if any field actually changed before bumping version or updating timestamp
  let hasRealChange = false;
  for (const key of Object.keys(normalizedUpdates)) {
    if (key.startsWith('_') || key === 'Last Updated' || key === 'Last Updated By' || key === 'Record Version') continue;
    if (String(normalizedUpdates[key] ?? '') !== String((existing as any)[key] ?? '')) {
      hasRealChange = true;
      break;
    }
  }

  if (!hasRealChange) {
    return normalizeCandidateRecord(existing);
  }

  const nowStr = formatDateTimeIST(new Date());
  const nextVersion = (Number(existing['Record Version']) || 1) + 1;

  // Build partial Firestore patch with ONLY changed fields + metadata (never write undefined values)
  const rawPatch: Record<string, any> = {};
  Object.entries(normalizedUpdates).forEach(([k, v]) => {
    if (v !== undefined && !k.startsWith('_')) {
      rawPatch[k] = v;
    }
  });

  const patchToWrite: Record<string, any> = {
    ...rawPatch,
    'Candidate ID': candidateId,
    'Last Updated': nowStr,
    'Last Updated By': user.email,
    'Record Version': nextVersion,
    ...buildCandidateTimestampFields(normalizedUpdates as Record<string, any>, false)
  };

  Object.keys(patchToWrite).forEach((k) => {
    if (patchToWrite[k] === undefined) {
      delete patchToWrite[k];
    }
  });

  await updateDoc(docRef, patchToWrite);

  const merged: Candidate = {
    ...existing,
    ...rawPatch,
    'Candidate ID': candidateId,
    'Last Updated': nowStr,
    'Last Updated By': user.email,
    'Record Version': nextVersion
  };

  // Audit Log
  await logAuditEntry({
    Timestamp: nowStr,
    'Candidate ID': candidateId,
    'Candidate Name': merged['Candidate Name'] || '',
    'Previous Value': existing['Pipeline Stage'] || existing['Calling Disposition'] || 'Active',
    'New Value': normalizedUpdates['Pipeline Stage'] || normalizedUpdates['Calling Disposition'] || normalizedUpdates['Record Status'] || 'Updated',
    Action: 'FIELD_UPDATED',
    'Updated By': user.email,
    'HR Name': user.name,
    'Source Spreadsheet': 'CANDIDATES',
    'Action Type': 'DATA'
  });

  // Auto-sync Joinings & Billing record when candidate marks Joined (carrying linked Opening ID & Client)
  const becameJoined =
    merged['Joining Status'] === 'Joined' ||
    String(merged['Pipeline Stage'] || '').trim().toLowerCase() === 'joined';
  if (becameJoined) {
    try {
      const joiningRef = doc(firestore, 'joinings', candidateId);
      const joinSnap = await getDoc(joiningRef);
      const linkedOpeningId = merged['Opening ID'] || merged.openingId || '';
      if (!joinSnap.exists()) {
        await setDoc(
          joiningRef,
          {
            candidateId,
            candidateName: merged['Candidate Name'] || '',
            clientName: merged['Client Name'] || '',
            ...(merged.clientId ? { clientId: merged.clientId } : {}),
            ...(linkedOpeningId ? { openingId: linkedOpeningId } : {}),
            designation: merged['Designation Applied'] || '',
            assignedHR: merged['Assigned HR'] || '',
            joiningDate: merged['Joining Date'] || formatDateIST(new Date()),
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

  return normalizeCandidateRecord(merged);
}

/**
 * Soft-deletes a candidate (Record Status = "Deleted") without physically deleting the Firestore document.
 */
export async function softDeleteCandidateInFirestore(
  candidateId: string,
  user: User,
  reason: string = 'Soft-deleted by administrator'
): Promise<Candidate> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'candidates', candidateId);
  const existingSnap = await getDoc(docRef);
  if (!existingSnap.exists()) {
    throw new Error(`Candidate with ID ${candidateId} not found in Firestore.`);
  }
  const existing = existingSnap.data() as Candidate;
  const nowStr = formatDateTimeIST(new Date());

  const merged: Record<string, any> = {
    ...existing,
    'Candidate ID': candidateId,
    'Record Status': 'Deleted',
    deletedAt: serverTimestamp(),
    deletedBy: user.email,
    deletedReason: reason,
    updatedAt: serverTimestamp(),
    'Last Updated': nowStr,
    'Last Updated By': user.email,
    'Record Version': (Number(existing['Record Version']) || 1) + 1
  };

  await setDoc(docRef, merged, { merge: true });

  await logAuditEntry({
    Timestamp: nowStr,
    'Candidate ID': candidateId,
    'Candidate Name': existing['Candidate Name'] || '',
    'Previous Value': existing['Record Status'] || 'Active',
    'New Value': `Deleted (${reason})`,
    Action: 'SOFT_DELETE',
    'Updated By': user.email,
    'HR Name': user.name || user.email,
    'Source Spreadsheet': 'CANDIDATES',
    'Action Type': 'DATA'
  });

  return merged as Candidate;
}

export async function bulkImportCandidatesToFirestore(
  toCreate: Candidate[],
  toUpdate: { candidateId: string; patch: Partial<Candidate> }[],
  user: User,
  onProgress?: (progress: { current: number; total: number; percent: number }) => void,
  options?: { duplicateLogs?: Partial<DuplicateLogEntry>[] }
): Promise<{
  createdCount: number;
  updatedCount: number;
  failedCount: number;
  failedErrors: { id?: string; error: string }[];
  failedCreate: Candidate[];
  failedUpdate: { candidateId: string; patch: Partial<Candidate> }[];
}> {
  const firestore = requireDb();
  const nowStr = formatDateTimeIST(new Date());

  type BatchOp =
    | { type: 'create'; id: string; candidateName: string; data: Candidate }
    | { type: 'update'; id: string; candidateName: string; patch: Partial<Candidate> };

  const allOps: BatchOp[] = [
    ...toCreate.map((c) => ({
      type: 'create' as const,
      id: c['Candidate ID'],
      candidateName: normalizePersonName(c['Candidate Name']),
      data: c
    })),
    ...toUpdate.map((u) => ({
      type: 'update' as const,
      id: u.candidateId,
      candidateName: normalizePersonName(u.patch['Candidate Name']),
      patch: u.patch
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
  const succeededOps: BatchOp[] = [];

  const CHUNK_SIZE = 450; // Safe margin under Firestore's 500 ops/batch limit
  const chunks = chunkArray(allOps, CHUNK_SIZE);

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    let attempts = 0;
    const maxAttempts = 3;
    let success = false;

    while (attempts < maxAttempts && !success) {
      attempts++;
      try {
        const batch = writeBatch(firestore);
        for (const op of chunk) {
          if (op.type === 'create') {
            const cleanedName = op.candidateName || op.data['Candidate Name'] || '';
            const nextStage = resolveAutoPipelineStage({
              assignedHR: op.data['Assigned HR'],
              currentStage: op.data['Pipeline Stage']
            });
            const rawConn = normalizeConnectStatus(op.data['Connect Status']);
            const nextConn = shouldAutoConnectCandidate({
              ...op.data,
              'Pipeline Stage': nextStage,
              'Connect Status': rawConn
            })
              ? 'Connect'
              : rawConn;
            const cand: Record<string, any> = {
              ...op.data,
              'Candidate Name': cleanedName,
              'Pipeline Stage': nextStage,
              'Connect Status': nextConn,
              'Entry Date': op.data['Entry Date'] || nowStr,
              'Record Status': op.data['Record Status'] || 'Active',
              'Created By': user.email,
              'Last Updated': nowStr,
              'Last Updated By': user.email,
              'Record Version': 1,
              ...buildCandidateTimestampFields(op.data, true)
            };
            batch.set(doc(firestore, 'candidates', op.id), cand);
          } else {
            const docRef = doc(firestore, 'candidates', op.id);
            const patchWithMeta: Record<string, any> = {
              ...op.patch,
              'Last Updated': nowStr,
              'Last Updated By': user.email,
              ...buildCandidateTimestampFields(op.patch, false)
            };
            if (op.patch['Candidate Name']) {
              patchWithMeta['Candidate Name'] = normalizePersonName(op.patch['Candidate Name']);
            }
            if (op.patch['Assigned HR'] !== undefined) {
              patchWithMeta['Pipeline Stage'] = resolveAutoPipelineStage({
                assignedHR: op.patch['Assigned HR'],
                currentStage: op.patch['Pipeline Stage']
              });
            }
            const effectiveConn =
              op.patch['Connect Status'] !== undefined
                ? normalizeConnectStatus(op.patch['Connect Status'])
                : undefined;
            if (
              shouldAutoConnectCandidate({
                'Connect Status': effectiveConn,
                'Sub-Disposition': op.patch['Sub-Disposition'],
                'Pipeline Stage': patchWithMeta['Pipeline Stage'] ?? op.patch['Pipeline Stage']
              })
            ) {
              patchWithMeta['Connect Status'] = 'Connect';
            } else if (effectiveConn !== undefined) {
              patchWithMeta['Connect Status'] = effectiveConn;
            }
            if (op.patch['Record Version'] !== undefined) {
              patchWithMeta['Record Version'] = op.patch['Record Version'];
            }
            batch.set(docRef, patchWithMeta, { merge: true });
          }
        }
        await batch.commit();
        success = true;

        for (const op of chunk) {
          if (op.type === 'create') createdCount++;
          else updatedCount++;
          succeededOps.push(op);
        }
      } catch (err: any) {
        console.warn(
          `[bulkImportCandidates] Batch ${chunkIdx + 1}/${chunks.length} attempt ${attempts} failed:`,
          err.message
        );
        if (attempts < maxAttempts) {
          await new Promise((res) => setTimeout(res, 200 * Math.pow(2, attempts)));
        } else {
          failedCount += chunk.length;
          failedErrors.push({
            id: `Batch ${chunkIdx + 1} (${chunk.length} rows)`,
            error: err?.message || 'Batch commit failed after 3 attempts'
          });
          for (const op of chunk) {
            if (op.type === 'create') failedCreate.push(op.data);
            else failedUpdate.push({ candidateId: op.id, patch: op.patch });
          }
        }
      }
    }

    processedOps += chunk.length;
    if (onProgress) {
      onProgress({
        current: Math.min(processedOps, totalOps),
        total: totalOps,
        percent: totalOps > 0 ? Math.round((Math.min(processedOps, totalOps) / totalOps) * 100) : 100
      });
    }
  }

  // Write 1 Action: "IMPORT" audit entry per created/updated candidate in 450-sized batches
  try {
    for (const auditChunk of chunkArray(succeededOps, CHUNK_SIZE)) {
      const auditBatch = writeBatch(firestore);
      for (const op of auditChunk) {
        const auditRef = doc(collection(firestore, 'audits'));
        auditBatch.set(auditRef, {
          Timestamp: nowStr,
          createdAt: serverTimestamp(),
          'Candidate ID': op.id,
          'Candidate Name': op.candidateName || op.id,
          'Previous Value': op.type === 'create' ? 'None' : 'Existing Candidate Record',
          'New Value': op.type === 'create' ? 'Created via CSV Import' : 'Updated via CSV Import',
          Action: 'IMPORT',
          'Updated By': user.email,
          'HR Name': user.name || user.email,
          'Source Spreadsheet': 'CANDIDATES',
          'Action Type': 'DATA'
        });
      }
      await auditBatch.commit();
    }
  } catch (auditErr) {
    console.warn('[bulkImportCandidates] Failed to log per-candidate IMPORT audit entries:', auditErr);
  }

  // Log duplicate phone/email detections to `duplicates` collection
  if (options?.duplicateLogs && options.duplicateLogs.length > 0) {
    try {
      for (const dupChunk of chunkArray(options.duplicateLogs, CHUNK_SIZE)) {
        const dupBatch = writeBatch(firestore);
        for (const dup of dupChunk) {
          const dupRef = doc(collection(firestore, 'duplicates'));
          dupBatch.set(dupRef, {
            ...dup,
            Timestamp: dup.Timestamp || nowStr,
            createdAt: serverTimestamp()
          });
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
    'Last Updated': nowStr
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
    'Last Updated': formatDateTimeIST(new Date())
  };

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
    leads.push(docSnap.data() as LeadItem);
  });
  return leads;
}

export async function submitLeadToFirestore(lead: Partial<LeadItem>, user: User): Promise<LeadItem> {
  const firestore = requireDb();
  const leadId = lead['Lead ID'] || `NP-LEAD-${String(Date.now()).slice(-6)}`;
  const nowStr = formatDateTimeIST(new Date());

  const newLead = {
    ...lead,
    'Lead ID': leadId,
    Received: nowStr,
    'Submitted By HR': user.name || user.email,
    Status: 'Pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  } as LeadItem & Record<string, any>;

  await setDoc(doc(firestore, 'leads', leadId), newLead);
  return newLead;
}

export async function approveLeadInFirestore(leadId: string, user: User): Promise<void> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'leads', leadId);
  await updateDoc(docRef, {
    Status: 'Approved',
    'Reviewed By': user.email,
    'Reviewed At': formatDateTimeIST(new Date()),
    updatedAt: serverTimestamp()
  });
}

export async function rejectLeadInFirestore(leadId: string, reason: string, user: User): Promise<void> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'leads', leadId);
  await updateDoc(docRef, {
    Status: 'Rejected',
    'Rejection Reason': reason,
    'Reviewed By': user.email,
    'Reviewed At': formatDateTimeIST(new Date()),
    updatedAt: serverTimestamp()
  });
}

// ==================== HR REGISTRY ====================

export async function getHRsFromFirestore(candidates?: Candidate[]): Promise<HRRecord[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'hrs'));
  const hrs: HRRecord[] = [];
  snapshot.forEach((docSnap) => {
    const data = docSnap.data() as HRRecord;
    const rawCount = data['Assigned Candidate Count'];
    const numericCount = typeof rawCount === 'number' ? rawCount : Number(String(rawCount || '0').replace(/[^0-9.-]/g, '')) || 0;
    hrs.push({
      ...data,
      'HR ID': data['HR ID'] || (data as any).hrId || docSnap.id,
      'HR Name': data['HR Name'] || (data as any).name || '',
      'HR Email': String(data['HR Email'] || (data as any).email || '').trim().toLowerCase(),
      'Active Status': data['Active Status'] || (data as any).status || 'Active',
      'Assigned Candidate Count': numericCount
    });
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
    'Candidate ID': 'RBAC',
    'Candidate Name': `${profile.name} (${profile.email})`,
    'Previous Value': 'None',
    'New Value': `HR_RECRUITER | Active | Self Pipeline (${profile.email}) | Must Change Password`,
    Action: 'RBAC_ACCOUNT_CREATED',
    'Updated By': params.createdByEmail || 'system',
    'HR Name': profile.name,
    'Source Spreadsheet': 'USERS',
    'Action Type': 'SECURITY'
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

  const hrs: HRRecord[] = hrSnap.docs.map((d) => {
    const data = d.data() as HRRecord;
    return {
      ...data,
      'HR ID': data['HR ID'] || (data as any).hrId || d.id,
      'HR Name': data['HR Name'] || (data as any).name || '',
      'HR Email': String(data['HR Email'] || (data as any).email || '').trim().toLowerCase(),
      'Active Status': data['Active Status'] || (data as any).status || 'Active'
    };
  });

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
    'Candidate ID': 'RBAC_SYNC',
    'Candidate Name': `Synced ${createdEmails.length} HR(s) to RBAC`,
    'Previous Value': 'Missing RBAC accounts',
    'New Value': createdEmails.join(', '),
    Action: 'SYNC_HRS_TO_RBAC',
    'Updated By': user.email,
    'HR Name': user.name || user.email,
    'Source Spreadsheet': 'USERS',
    'Action Type': 'SECURITY'
  });

  return {
    createdCount: toCreate.length,
    skippedCount: skippedExistingCount,
    createdEmails
  };
}

export async function addHRToFirestore(
  hr: Partial<HRRecord>,
  user: User
): Promise<HRRecord & { _rbacCreated?: boolean }> {
  const firestore = requireDb();
  const rawEmail = String((hr as any).email || hr['HR Email'] || '').trim().toLowerCase();
  const rawName = normalizePersonName(String((hr as any).name || hr['HR Name'] || ''));
  const requestedHrId = String((hr as any).hrId || hr['HR ID'] || '').trim().toUpperCase();

  const existingAll = await getDocs(collection(firestore, 'hrs'));

  // Prevent duplicate HR Registry records for the same email or canonical HR ID
  const duplicateDoc = existingAll.docs.find((d) => {
    const data = d.data();
    const docEmail = String(data['HR Email'] || data.email || '').trim().toLowerCase();
    const docHrId = String(data['HR ID'] || data.hrId || d.id).trim().toUpperCase();
    return (rawEmail && docEmail === rawEmail) || (requestedHrId && docHrId === requestedHrId);
  });

  if (duplicateDoc) {
    const existingData = duplicateDoc.data() as HRRecord;
    const canonicalHrId = String(existingData['HR ID'] || duplicateDoc.id).trim().toUpperCase();
    const numericCount = Number(existingData['Assigned Candidate Count'] || 0) || 0;
    const merged: HRRecord & Record<string, any> = {
      ...existingData,
      'HR ID': canonicalHrId,
      'HR Name': rawName || existingData['HR Name'] || (existingData as any).name || '',
      'HR Email': rawEmail || String(existingData['HR Email'] || '').trim().toLowerCase(),
      'Active Status': 'Active',
      'Assigned Candidate Count': numericCount,
      updatedAt: serverTimestamp()
    };
    // Always write using canonical HR ID doc key
    await setDoc(doc(firestore, 'hrs', canonicalHrId), merged, { merge: true });
    const rbacRes = await ensureRecruiterRBACAccountInFirestore({
      hrId: canonicalHrId,
      name: merged['HR Name'],
      email: merged['HR Email'],
      activeStatus: merged['Active Status'],
      createdByEmail: user.email
    });
    return { ...merged, _rbacCreated: rbacRes.created };
  }

  let maxNum = 0;
  existingAll.forEach((d) => {
    const idCandidate = String(d.data()?.['HR ID'] || d.id || '');
    const m = idCandidate.match(/NP-HR-(\d+)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  });

  const hrId = requestedHrId || `NP-HR-${String(maxNum + 1).padStart(3, '0')}`;
  const nowStr = formatDateTimeIST(new Date());
  const newHR: HRRecord & Record<string, any> = {
    'HR ID': hrId,
    'HR Name': rawName,
    'HR Email': rawEmail,
    'HR Spreadsheet ID': '',
    'HR Spreadsheet URL': '',
    'Active Status': (hr as any).status || hr['Active Status'] || 'Active',
    'Registration Date': nowStr,
    'Last Sync': nowStr,
    'Assigned Candidate Count': Number(hr['Assigned Candidate Count'] || 0) || 0,
    'Sharing Status': `SHARED – EDITOR (${rawEmail})`,
    'Sync Mode': 'FIRESTORE LIVE',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  await setDoc(doc(firestore, 'hrs', hrId), newHR);
  const rbacRes = await ensureRecruiterRBACAccountInFirestore({
    hrId,
    name: rawName,
    email: rawEmail,
    activeStatus: newHR['Active Status'],
    createdByEmail: user.email
  });

  return { ...newHR, _rbacCreated: rbacRes.created };
}

export async function updateHRInFirestore(hrId: string, updates: Partial<HRRecord> & { status?: string }, user: User): Promise<HRRecord> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'hrs', hrId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as HRRecord;

  const activeStatus = updates['Active Status'] || updates.status || existing['Active Status'] || 'Active';
  const rawCount = updates['Assigned Candidate Count'] ?? existing['Assigned Candidate Count'] ?? 0;
  const numericCount = typeof rawCount === 'number' ? rawCount : Number(String(rawCount).replace(/[^0-9.-]/g, '')) || 0;

  const merged: HRRecord & Record<string, any> = {
    ...existing,
    ...updates,
    'HR ID': hrId,
    'Active Status': activeStatus,
    'Assigned Candidate Count': numericCount,
    updatedAt: serverTimestamp(),
    updatedBy: user.email
  };

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

// ==================== AUDITS & DUPLICATES ====================

export async function logAuditEntry(entry: Partial<AuditLogEntry>): Promise<void> {
  try {
    if (entry.Action === 'CALL_ATTEMPT') {
      const candKey = `${String(entry['Candidate ID'] || '').trim()}|${String(entry['Updated By'] || '').trim().toLowerCase()}`;
      const now = Date.now();
      const prevAt = recentCallAttemptTimestamps.get(candKey) || 0;
      if (now - prevAt < CALL_AUDIT_COOLDOWN_MS) {
        return;
      }
      recentCallAttemptTimestamps.set(candKey, now);
    }

    const firestore = requireDb();
    await addDoc(collection(firestore, 'audits'), {
      ...entry,
      Timestamp: entry.Timestamp || formatDateTimeIST(new Date()),
      createdAt: serverTimestamp()
    });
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
    const data = docSnap.data() as any;
    const parsedTime = parseAnyTimestamp(data.createdAt) || parseAnyTimestamp(data.Timestamp);
    const formattedTs = parsedTime ? formatDateTimeIST(parsedTime) : String(data.Timestamp || '-');
    audits.push({
      ...data,
      Timestamp: formattedTs,
      _sortMs: parsedTime ? parsedTime.getTime() : 0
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
    duplicates.push(docSnap.data() as DuplicateLogEntry);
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
      { List: 'Calling Disposition', Option: 'Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Call Back', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Connected', Active: 'TRUE', System: 'TRUE' }
    ],
    'Sub-Disposition': [
      // Under Interested
      { List: 'Sub-Disposition', Option: 'Interested', 'Parent Disposition': 'Interested', 'Call Status': 'Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Interview Schedule', 'Parent Disposition': 'Interested', 'Call Status': 'Lineup', Active: 'TRUE', System: 'TRUE' },
      // Under Not Interested
      { List: 'Sub-Disposition', Option: 'Salary Issue', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Location Issue', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Not Interested', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Working', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Other', 'Parent Disposition': 'Not Interested', 'Call Status': 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      // Under Call Back
      { List: 'Sub-Disposition', Option: 'Call Back', 'Parent Disposition': 'Call Back', 'Call Status': 'Call Back', Active: 'TRUE', System: 'TRUE' },
      // Under Not Prospect
      { List: 'Sub-Disposition', Option: 'Not Eligible', 'Parent Disposition': 'Not Prospect', 'Call Status': 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      { List: 'Sub-Disposition', Option: 'Irrelevant Profile', 'Parent Disposition': 'Not Prospect', 'Call Status': 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      // Under Not Connected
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

  // Seed default dropdowns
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
 * Updates config/health.lastKnownCounts ONLY if candidate count has not dropped by >20%
 * (unless explicitly forced by admin after intentional archive), protecting the anomaly baseline.
 */
export async function updateHealthLastKnownCounts(
  counts: { candidates: number; interviews: number; joinings: number; hrs: number },
  userEmail: string,
  forceReset = false
): Promise<void> {
  try {
    const firestore = requireDb();
    const healthRef = doc(firestore, 'config', 'health');
    const snap = await getDoc(healthRef);
    const existingCount = snap.exists() ? Number(snap.data()?.lastKnownCounts?.candidates || 0) : 0;

    if (!forceReset && existingCount > 0 && counts.candidates < existingCount * 0.8) {
      return; // Preserve higher watermark baseline during a suspicious >20% drop
    }

    await setDoc(
      healthRef,
      {
        lastKnownCounts: counts,
        updatedAt: serverTimestamp(),
        updatedBy: userEmail
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[updateHealthLastKnownCounts] Non-fatal error:', err);
  }
}

export async function relinkOrphanRecordInFirestore(
  type: 'interview' | 'joining',
  recordId: string,
  newCandidateId: string,
  user: User
): Promise<void> {
  const firestore = requireDb();
  const cleanNewId = String(newCandidateId || '').trim().toUpperCase();
  if (!cleanNewId) throw new Error('Target Candidate ID is required');

  const candSnap = await getDoc(doc(firestore, 'candidates', cleanNewId));
  if (!candSnap.exists()) {
    throw new Error(`Candidate ${cleanNewId} does not exist in Firestore.`);
  }
  const cand = candSnap.data() as Candidate;

  if (type === 'interview') {
    await setDoc(
      doc(firestore, 'interviews', recordId),
      {
        candidateId: cleanNewId,
        candidateName: cand['Candidate Name'] || '',
        updatedAt: serverTimestamp(),
        updatedBy: user.email
      },
      { merge: true }
    );
  } else {
    await setDoc(
      doc(firestore, 'joinings', recordId),
      {
        candidateId: cleanNewId,
        candidateName: cand['Candidate Name'] || '',
        updatedAt: serverTimestamp(),
        updatedBy: user.email
      },
      { merge: true }
    );
  }

  await logAuditEntry({
    'Candidate ID': cleanNewId,
    'Candidate Name': cand['Candidate Name'] || '',
    'Previous Value': `Orphaned ${type} (${recordId})`,
    'New Value': `Relinked to ${cleanNewId}`,
    Action: 'ORPHAN_RELINK',
    'Updated By': user.email,
    'HR Name': user.name || user.email,
    'Source Spreadsheet': type === 'interview' ? 'INTERVIEWS' : 'JOININGS',
    'Action Type': 'DATA'
  });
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
  const baseScope = isHr ? [where('HR Email', '==', user.email.toLowerCase())] : [];

  const [totalSnap, connSnap, selSnap, joinCandSnap, intSnap, joinSnap, leadSnap] = await Promise.allSettled([
    getCountFromServer(query(candCol, ...baseScope)),
    getCountFromServer(query(candCol, ...baseScope, where('Connect Status', '==', 'Connect'))),
    getCountFromServer(query(candCol, ...baseScope, where('Selection Status', '==', 'Selected'))),
    getCountFromServer(query(candCol, ...baseScope, where('Joining Status', '==', 'Joined'))),
    getCountFromServer(collection(firestore, 'interviews')),
    getCountFromServer(collection(firestore, 'joinings')),
    getCountFromServer(query(collection(firestore, 'leads'), where('Status', '==', 'Pending')))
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
 * Real-time listener ONLY for pending lead approvals count.
 */
export function subscribeToPendingLeadsCount(onChange: (count: number) => void): () => void {
  const firestore = requireDb();
  const q = query(collection(firestore, 'leads'), where('Status', '==', 'Pending'));
  return onSnapshot(
    q,
    (snap) => onChange(snap.size),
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

  // Deduplicate users by email, preferring documents with UID / last_login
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

  // Fallback seed team users if Firestore users collection is currently empty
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

// Deprecated: UI button removed per security requirement A3.
// Master data migration is executed via standalone server script scripts/migrate_master_to_firestore.cjs
export async function importLocalDataToFirestore(_user: User): Promise<{
  success: boolean;
  imported: Record<string, number>;
  message: string;
}> {
  return {
    success: true,
    imported: {},
    message: 'Master database import from UI has been decommissioned. Use CSV import or server migration script.'
  };
}
