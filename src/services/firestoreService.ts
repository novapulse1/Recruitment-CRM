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
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
  runTransaction
} from 'firebase/firestore';
import { db } from './firebase';
import { ROLE_PERMISSIONS, PERMISSIONS } from './permissions';
import { parseAnyTimestamp, formatDateTimeIST } from '../utils/formatters';
import { computeDashboardMetricsFromCollections, deduplicateHRRecords } from '../utils/crmMetrics';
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
  try {
    const firestore = requireDb();
    const snap = await getDoc(doc(firestore, 'config', 'team_mappings'));
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      const list = data[managerEmail.trim().toLowerCase()];
      if (Array.isArray(list)) {
        return list.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
      }
    }
  } catch (err) {
    console.warn('Failed to fetch manager team mapping from Firestore:', err);
  }
  return [];
}

// ==================== CANDIDATES ====================

export function normalizeCandidateRecord(cand: Candidate): Candidate {
  if (!cand) return cand;
  const updated = { ...cand };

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

export async function getCandidatesFromFirestore(user: User): Promise<Candidate[]> {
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
    candidates.push(normalizeCandidateRecord(withId));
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

/**
 * Atomically reserves a block of `count` sequential Candidate IDs.
 * Verifies against both `candidates` and `joinings` collections so collided/imported IDs
 * can never be re-issued. Retries up to 8 times advancing past any existing IDs.
 */
export async function reserveCandidateIds(count: number = 1, userEmail?: string): Promise<string[]> {
  const firestore = requireDb();
  const counterRef = doc(firestore, 'config', 'counters');
  const HISTORICAL_MAX_ID_NUM = 1158;

  let attempts = 0;
  const maxAttempts = 8;
  let lastError: any = null;
  let minFloor = HISTORICAL_MAX_ID_NUM;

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

      // Verify none of the allocated IDs already exist in candidates or joinings
      for (const id of allocatedIds) {
        const [candDocSnap, joinDocSnap, candFieldSnap] = await Promise.all([
          getDoc(doc(firestore, 'candidates', id)),
          getDoc(doc(firestore, 'joinings', id)),
          getDocs(query(collection(firestore, 'candidates'), where('Candidate ID', '==', id), limit(1)))
        ]);
        if (candDocSnap.exists() || joinDocSnap.exists() || !candFieldSnap.empty) {
          const parsedNum = Number(id.replace(/\D/g, '')) || 0;
          if (parsedNum > minFloor) minFloor = parsedNum;
          throw new Error(`Candidate ID collision detected for ${id}. Advancing counter.`);
        }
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

  throw new Error(`Failed to generate sequential candidate ID after ${maxAttempts} attempts: ${lastError?.message || 'Transaction contention'}. Please try again.`);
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

  const nowStr = new Date().toLocaleString('en-GB');

  const newCandidate: Candidate = {
    ...candidate,
    'Candidate ID': candidateId,
    'Entry Date': candidate['Entry Date'] || nowStr,
    'Record Status': candidate['Record Status'] || 'Active',
    'Created By': user.email,
    'Last Updated': nowStr,
    'Last Updated By': user.email,
    'Record Version': 1
  } as Candidate;

  // Atomic non-overwriting write to prevent race-condition duplicates
  const candRef = doc(firestore, 'candidates', candidateId);
  await runTransaction(firestore, async (transaction) => {
    const snap = await transaction.get(candRef);
    if (snap.exists()) {
      throw new Error(`Candidate with ID ${candidateId} already exists in Firestore. Duplicate IDs are not permitted.`);
    }
    transaction.set(candRef, newCandidate);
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

  return newCandidate;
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

  // Check if any field actually changed before bumping version or updating timestamp
  let hasRealChange = false;
  for (const key of Object.keys(updates)) {
    if (key.startsWith('_') || key === 'Last Updated' || key === 'Last Updated By' || key === 'Record Version') continue;
    if (String(updates[key] ?? '') !== String((existing as any)[key] ?? '')) {
      hasRealChange = true;
      break;
    }
  }

  if (!hasRealChange) {
    return existing;
  }

  const nowStr = new Date().toLocaleString('en-GB');

  const merged: Candidate = {
    ...existing,
    ...updates,
    'Candidate ID': candidateId,
    'Last Updated': nowStr,
    'Last Updated By': user.email,
    'Record Version': (Number(existing['Record Version']) || 1) + 1
  };

  await setDoc(docRef, merged, { merge: true });

  // Audit Log
  await logAuditEntry({
    Timestamp: nowStr,
    'Candidate ID': candidateId,
    'Candidate Name': merged['Candidate Name'] || '',
    'Previous Value': existing['Pipeline Stage'] || existing['Calling Disposition'] || 'Active',
    'New Value': updates['Pipeline Stage'] || updates['Calling Disposition'] || 'Updated',
    Action: 'FIELD_UPDATED',
    'Updated By': user.email,
    'HR Name': user.name,
    'Source Spreadsheet': 'CANDIDATES',
    'Action Type': 'DATA'
  });

  return merged;
}

export async function bulkImportCandidatesToFirestore(
  toCreate: Candidate[],
  toUpdate: { candidateId: string; patch: Partial<Candidate> }[],
  user: User,
  onProgress?: (progress: { current: number; total: number; percent: number }) => void
): Promise<{
  createdCount: number;
  updatedCount: number;
  failedCount: number;
  failedErrors: { id?: string; error: string }[];
}> {
  const firestore = requireDb();
  const nowStr = new Date().toLocaleString('en-GB');

  type BatchOp =
    | { type: 'create'; data: Candidate }
    | { type: 'update'; id: string; patch: Partial<Candidate> };

  const allOps: BatchOp[] = [
    ...toCreate.map((c) => ({ type: 'create' as const, data: c })),
    ...toUpdate.map((u) => ({ type: 'update' as const, id: u.candidateId, patch: u.patch }))
  ];

  const totalOps = allOps.length;
  let processedOps = 0;
  let createdCount = 0;
  let updatedCount = 0;
  let failedCount = 0;
  const failedErrors: { id?: string; error: string }[] = [];

  const CHUNK_SIZE = 400; // Well within the Firestore 500 limit

  for (let i = 0; i < allOps.length; i += CHUNK_SIZE) {
    const chunk = allOps.slice(i, i + CHUNK_SIZE);
    let attempts = 0;
    const maxAttempts = 3;
    let success = false;

    while (attempts < maxAttempts && !success) {
      attempts++;
      try {
        const batch = writeBatch(firestore);
        for (const op of chunk) {
          if (op.type === 'create') {
            const cand = {
              ...op.data,
              'Entry Date': op.data['Entry Date'] || nowStr,
              'Record Status': op.data['Record Status'] || 'Active',
              'Created By': user.email,
              'Last Updated': nowStr,
              'Last Updated By': user.email,
              'Record Version': 1
            };
            batch.set(doc(firestore, 'candidates', op.data['Candidate ID']), cand);
          } else {
            const docRef = doc(firestore, 'candidates', op.id);
            const patchWithMeta: any = {
              ...op.patch,
              'Last Updated': nowStr,
              'Last Updated By': user.email
            };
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
        }
      } catch (err: any) {
        console.warn(`[bulkImportCandidates] Batch ${Math.floor(i / CHUNK_SIZE) + 1} attempt ${attempts} failed:`, err.message);
        if (attempts < maxAttempts) {
          await new Promise((res) => setTimeout(res, 200 * Math.pow(2, attempts)));
        } else {
          failedCount += chunk.length;
          failedErrors.push({
            id: `Batch ${Math.floor(i / CHUNK_SIZE) + 1}`,
            error: err?.message || 'Batch commit failed after 3 attempts'
          });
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

  // Audit log for the bulk import
  try {
    await logAuditEntry({
      Timestamp: nowStr,
      'Candidate ID': 'BULK_IMPORT',
      'Candidate Name': `CSV Bulk Import (${createdCount} created, ${updatedCount} updated)`,
      'Previous Value': 'None',
      'New Value': `Successfully imported ${createdCount} candidates, updated ${updatedCount}, failed ${failedCount}`,
      Action: 'CSV_IMPORT_CANDIDATES',
      'Updated By': user.email,
      'HR Name': user.name || user.email,
      'Source Spreadsheet': 'CANDIDATES',
      'Action Type': 'DATA'
    });
  } catch (auditErr) {
    console.warn('[bulkImportCandidates] Failed to log audit entry:', auditErr);
  }

  return {
    createdCount,
    updatedCount,
    failedCount,
    failedErrors
  };
}

// ==================== OPENINGS ====================

export async function getOpeningsFromFirestore(): Promise<Opening[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'openings'));
  const openings: Opening[] = [];
  snapshot.forEach((docSnap) => {
    openings.push(docSnap.data() as Opening);
  });
  return openings;
}

export async function addOpeningToFirestore(opening: Partial<Opening>, user: User): Promise<Opening> {
  const firestore = requireDb();
  const openingId = opening['Opening ID'] || `OP-${String(Date.now()).slice(-4)}`;
  const nowStr = new Date().toLocaleString('en-GB');

  const newOpening: Opening = {
    ...opening,
    'Opening ID': openingId,
    Status: opening.Status || 'Open',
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
    'Opening ID': openingId,
    'Last Updated': new Date().toLocaleString('en-GB')
  };

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

// ==================== CLIENTS ====================

export async function getClientsFromFirestore(): Promise<Client[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'clients'));
  const clients: Client[] = [];
  snapshot.forEach((docSnap) => {
    clients.push(docSnap.data() as Client);
  });
  return clients;
}

export async function addClientToFirestore(client: Partial<Client>, user: User): Promise<Client> {
  const firestore = requireDb();
  const clientId = client.clientId || `CL-${String(Date.now()).slice(-4)}`;
  const nowStr = new Date().toLocaleString('en-GB');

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
  const interviewId = interview.interviewId || `INT-${String(Date.now()).slice(-6)}`;

  const newInterview: InterviewItem = {
    ...interview,
    interviewId,
    interviewStatus: interview.interviewStatus || 'Pending',
    rescheduleCount: 0,
    timeBucket: 'Upcoming'
  } as InterviewItem;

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

  const merged: InterviewItem = {
    ...existing,
    ...updates,
    interviewId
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

  const merged: JoiningRecord = {
    ...existing,
    ...updates,
    candidateId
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
  const nowStr = new Date().toLocaleString('en-GB');

  const newLead: LeadItem = {
    ...lead,
    'Lead ID': leadId,
    Received: nowStr,
    'Submitted By HR': user.name || user.email,
    Status: 'Pending'
  } as LeadItem;

  await setDoc(doc(firestore, 'leads', leadId), newLead);
  return newLead;
}

export async function approveLeadInFirestore(leadId: string, user: User): Promise<void> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'leads', leadId);
  await updateDoc(docRef, {
    Status: 'Approved',
    'Reviewed By': user.email,
    'Reviewed At': new Date().toLocaleString('en-GB')
  });
}

export async function rejectLeadInFirestore(leadId: string, reason: string, user: User): Promise<void> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'leads', leadId);
  await updateDoc(docRef, {
    Status: 'Rejected',
    'Rejection Reason': reason,
    'Reviewed By': user.email,
    'Reviewed At': new Date().toLocaleString('en-GB')
  });
}

// ==================== HR REGISTRY ====================

export async function getHRsFromFirestore(): Promise<HRRecord[]> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'hrs'));
  const hrs: HRRecord[] = [];
  snapshot.forEach((docSnap) => {
    const data = docSnap.data() as HRRecord;
    hrs.push({
      ...data,
      'HR ID': data['HR ID'] || (data as any).hrId || docSnap.id,
      'HR Name': data['HR Name'] || (data as any).name || '',
      'HR Email': data['HR Email'] || (data as any).email || '',
      'Active Status': data['Active Status'] || (data as any).status || 'Active'
    });
  });
  return deduplicateHRRecords(hrs);
}

export async function addHRToFirestore(hr: Partial<HRRecord>, user: User): Promise<HRRecord> {
  const firestore = requireDb();
  const rawEmail = String((hr as any).email || hr['HR Email'] || '').trim().toLowerCase();
  const rawName = String((hr as any).name || hr['HR Name'] || '').trim();

  // Prevent duplicate HR Registry records for the same email
  if (rawEmail) {
    const existingSnap = await getDocs(collection(firestore, 'hrs'));
    const existingDoc = existingSnap.docs.find((d) => {
      const data = d.data();
      const e = String(data['HR Email'] || data.email || '').trim().toLowerCase();
      return e === rawEmail;
    });
    if (existingDoc) {
      const existingData = existingDoc.data() as HRRecord;
      const merged: HRRecord = {
        ...existingData,
        'HR ID': existingData['HR ID'] || existingDoc.id,
        'HR Name': rawName || existingData['HR Name'] || (existingData as any).name || '',
        'HR Email': rawEmail,
        'Active Status': 'Active'
      };
      await setDoc(doc(firestore, 'hrs', existingDoc.id), merged, { merge: true });
      return merged;
    }
  }

  const existingAll = await getDocs(collection(firestore, 'hrs'));
  const nextNum = existingAll.size + 1;
  const hrId = (hr as any).hrId || hr['HR ID'] || `NP-HR-${String(nextNum).padStart(3, '0')}`;
  const nowStr = formatDateTimeIST(new Date());
  const newHR: HRRecord = {
    'HR ID': hrId,
    'HR Name': rawName,
    'HR Email': rawEmail,
    'HR Spreadsheet ID': '',
    'HR Spreadsheet URL': '',
    'Active Status': (hr as any).status || hr['Active Status'] || 'Active',
    'Registration Date': nowStr,
    'Last Sync': nowStr,
    'Assigned Candidate Count': '0',
    'Sharing Status': `SHARED – EDITOR (${rawEmail})`,
    'Sync Mode': 'FIRESTORE LIVE'
  };

  await setDoc(doc(firestore, 'hrs', hrId), newHR);
  return newHR;
}

export async function updateHRInFirestore(hrId: string, updates: Partial<HRRecord> & { status?: string }, user: User): Promise<HRRecord> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'hrs', hrId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as HRRecord;

  const activeStatus = updates['Active Status'] || updates.status || existing['Active Status'] || 'Active';
  const merged: HRRecord = {
    ...existing,
    ...updates,
    'HR ID': hrId,
    'Active Status': activeStatus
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
  const firestore = requireDb();
  const auditsRef = collection(firestore, 'audits');
  let snapshot;
  try {
    snapshot = await getDocs(query(auditsRef, orderBy('createdAt', 'desc'), limit(200)));
  } catch {
    snapshot = await getDocs(query(auditsRef, limit(200)));
  }

  const audits: (AuditLogEntry & { _sortMs?: number })[] = [];
  snapshot.forEach((docSnap) => {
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
  return audits.map(({ _sortMs, ...rest }) => rest as AuditLogEntry);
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

// ==================== DROPDOWNS ====================

export async function getDropdownsFromFirestore(): Promise<Record<string, DropdownOption[]>> {
  const firestore = requireDb();
  const snap = await getDoc(doc(firestore, 'dropdowns', 'categories'));
  if (snap.exists()) {
    return snap.data() as Record<string, DropdownOption[]>;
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
  return updated;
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
