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
  deleteDoc,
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
  if (
    (updated['Sub-Disposition'] === 'Interview Schedule' || (updated['Interview Date'] && updated['Interview Date'] !== '-')) &&
    (!updated['Interview Status'] || updated['Interview Status'].trim() === '')
  ) {
    updated['Interview Status'] = 'Pending';
  }

  return updated;
}

export async function getCandidatesFromFirestore(user: User): Promise<Candidate[]> {
  const firestore = requireDb();
  const candidatesRef = collection(firestore, 'candidates');
  let q = query(candidatesRef);

  // Apply RBAC record scoping
  if (user.role === 'HR_RECRUITER' || user.role === 'HR') {
    q = query(candidatesRef, where('HR Email', '==', user.email.toLowerCase()));
  }

  const snapshot = await getDocs(q);
  const candidates: Candidate[] = [];
  snapshot.forEach((docSnap) => {
    const data = docSnap.data() as Candidate;
    candidates.push(normalizeCandidateRecord(data));
  });

  // For managers: filter team recruiters in memory or query
  if (user.role === 'RECRUITMENT_MANAGER') {
    const team = (user.teamRecruiterEmails || ['hr@novapulse.co.in', 'gjigyasa11@gmail.com']).map((e) => e.toLowerCase());
    return candidates.filter((c) => {
      const cEmail = (c['HR Email'] || '').toLowerCase();
      return team.includes(cEmail) || cEmail === user.email.toLowerCase();
    });
  }

  return candidates;
}

/**
 * Atomically reserves a block of `count` sequential Candidate IDs.
 * Retries up to 3 times with exponential backoff on transaction contention.
 * Never falls back to a random timestamp.
 * Ensures the counter starts at or above the historical maximum (1158).
 */
export async function reserveCandidateIds(count: number = 1, userEmail?: string): Promise<string[]> {
  const firestore = requireDb();
  const counterRef = doc(firestore, 'config', 'counters');
  const HISTORICAL_MAX_ID_NUM = 1158;

  let attempts = 0;
  const maxAttempts = 3;
  let lastError: any = null;

  while (attempts < maxAttempts) {
    attempts++;
    try {
      const allocatedIds = await runTransaction(firestore, async (transaction) => {
        const counterSnap = await transaction.get(counterRef);
        let currentMax = HISTORICAL_MAX_ID_NUM;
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

      // Verify that the allocated IDs do not already exist in Firestore (collision check)
      for (const id of allocatedIds) {
        const existing = await getDoc(doc(firestore, 'candidates', id));
        if (existing.exists()) {
          throw new Error(`Candidate ID collision detected for ${id}. Advancing counter.`);
        }
      }

      return allocatedIds;
    } catch (err: any) {
      lastError = err;
      console.warn(`[reserveCandidateIds] Attempt ${attempts} failed:`, err.message);
      if (attempts < maxAttempts) {
        await new Promise((res) => setTimeout(res, 150 * Math.pow(2, attempts)));
      }
    }
  }

  throw new Error(`Failed to generate sequential candidate ID after ${maxAttempts} attempts: ${lastError?.message || 'Transaction contention'}. Please try again.`);
}

export async function addCandidateToFirestore(candidate: Partial<Candidate>, user: User): Promise<Candidate> {
  const firestore = requireDb();
  let candidateId = candidate['Candidate ID'];

  if (!candidateId) {
    const [allocatedId] = await reserveCandidateIds(1, user.email);
    candidateId = allocatedId;
  } else {
    // Check if ID already exists
    const existingSnap = await getDoc(doc(firestore, 'candidates', candidateId));
    if (existingSnap.exists()) {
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

  await setDoc(doc(firestore, 'candidates', candidateId), newCandidate);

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
    'Record Version': (existing['Record Version'] || 1) + 1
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
    hrs.push(docSnap.data() as HRRecord);
  });
  return hrs;
}

export async function addHRToFirestore(hr: Partial<HRRecord>, user: User): Promise<HRRecord> {
  const firestore = requireDb();
  const hrId = hr.hrId || `HR-${String(Date.now()).slice(-4)}`;
  const newHR: HRRecord = {
    ...hr,
    hrId,
    status: hr.status || 'Active'
  } as HRRecord;

  await setDoc(doc(firestore, 'hrs', hrId), newHR);
  return newHR;
}

export async function updateHRInFirestore(hrId: string, updates: Partial<HRRecord>, user: User): Promise<HRRecord> {
  const firestore = requireDb();
  const docRef = doc(firestore, 'hrs', hrId);
  const snap = await getDoc(docRef);
  const existing = (snap.exists() ? snap.data() : {}) as HRRecord;

  const merged: HRRecord = {
    ...existing,
    ...updates,
    hrId
  };

  await setDoc(docRef, merged, { merge: true });
  return merged;
}

// ==================== AUDITS & DUPLICATES ====================

export async function logAuditEntry(entry: Partial<AuditLogEntry>): Promise<void> {
  try {
    const firestore = requireDb();
    await addDoc(collection(firestore, 'audits'), {
      ...entry,
      Timestamp: entry.Timestamp || new Date().toLocaleString('en-GB'),
      createdAt: serverTimestamp()
    });
  } catch (err) {
    console.warn('Failed to write audit entry to Firestore:', err);
  }
}

export async function getAuditsFromFirestore(): Promise<AuditLogEntry[]> {
  const firestore = requireDb();
  const auditsRef = collection(firestore, 'audits');
  const q = query(auditsRef, limit(100));
  const snapshot = await getDocs(q);
  const audits: AuditLogEntry[] = [];
  snapshot.forEach((docSnap) => {
    audits.push(docSnap.data() as AuditLogEntry);
  });
  return audits;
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

// ==================== DASHBOARD METRICS ====================

export async function computeDashboardFromFirestore(user: User): Promise<DashboardMetrics> {
  const candidates = (await getCandidatesFromFirestore(user)) || [];
  const interviews = (await getInterviewsFromFirestore()) || [];
  const joinings = (await getJoiningsFromFirestore()) || [];
  const clients = (await getClientsFromFirestore()) || [];

  const totalSourced = candidates.length;
  const connected = candidates.filter(
    (c) => c && (c['Connect Status'] === 'Connect' || c['Calling Disposition'] === 'Connected' || c['Calling Disposition'] === 'Interview Scheduled')
  ).length;
  const interested = candidates.filter(
    (c) => c && (c['Calling Disposition'] === 'Interested' || c['Calling Disposition'] === 'Interview Schedule' || Boolean(c['Interview Date']))
  ).length;
  const interviewScheduled = candidates.filter(
    (c) =>
      c &&
      (c['Sub-Disposition'] === 'Interview Schedule' ||
        c['Calling Disposition'] === 'Interview Schedule' ||
        (Boolean(c['Interview Date']) && c['Interview Date'] !== '-'))
  ).length;
  const interviewAttended = interviews.filter((i) => i && i.interviewStatus === 'Attended').length;
  const selected = candidates.filter((c) => c && c['Selection Status'] === 'Selected').length;
  const joined = joinings.filter((j) => j && (j.billingStatus === 'Invoiced' || j.billingStatus === 'Paid')).length;

  const totalRevenue = joinings.reduce((sum, j) => sum + (Number(j?.invoiceAmount) || 0), 0);
  const pendingRevenue = joinings.filter((j) => j?.invoiceStatus !== 'Paid').reduce((sum, j) => sum + (Number(j?.invoiceAmount) || 0), 0);
  const receivedRevenue = joinings.filter((j) => j?.invoiceStatus === 'Paid').reduce((sum, j) => sum + (Number(j?.invoiceAmount) || 0), 0);
  const activeGuarantees = joinings.filter((j) => (j?.replacementRemainingDays || 0) > 0).length;

  // Drop Reasons Breakdown (Strictly true negative drop/rejection sub-dispositions)
  const POSITIVE_STATUSES = new Set([
    'interview schedule',
    'interview scheduled',
    'interview attended',
    'interested',
    'call back',
    'callback',
    'connected',
    'shortlisted',
    'selected',
    'joined',
    'none',
    '-'
  ]);

  const dropReasonsMap: Record<string, number> = {};
  candidates.forEach((c) => {
    if (!c) return;
    const stage = c['Pipeline Stage'] || '';
    const disp = c['Calling Disposition'] || '';
    const status = c['Interview Status'] || '';
    const subDisp = (c['Sub-Disposition'] || '').trim();

    const isDropStage =
      stage === 'Rejected' ||
      stage === 'Dropped / Not Joined' ||
      stage === 'Not Interested / Closed' ||
      stage === 'Interview No Show';

    const isDropDisp =
      disp === 'Not Interested' ||
      disp === 'Not Reachable' ||
      status === 'Drop After Lineup' ||
      c['Selection Status'] === 'Rejected' ||
      c['Joining Status'] === 'Dropped';

    if (isDropStage || isDropDisp) {
      let reason = 'Other';
      if (subDisp && !POSITIVE_STATUSES.has(subDisp.toLowerCase())) {
        reason = subDisp;
      } else if (stage === 'Interview No Show' || status === 'No Show') {
        reason = 'Interview No Show';
      } else if (status === 'Drop After Lineup') {
        reason = 'Drop After Lineup';
      } else if (c['Selection Status'] === 'Rejected') {
        reason = 'Rejected by Client';
      } else if (disp === 'Not Reachable') {
        reason = 'Not Reachable';
      } else if (disp === 'Not Interested') {
        reason = 'Not Interested';
      } else if (stage === 'Dropped / Not Joined') {
        reason = 'Dropped Before Joining';
      }
      dropReasonsMap[reason] = (dropReasonsMap[reason] || 0) + 1;
    }
  });

  const dropReasons = Object.keys(dropReasonsMap)
    .map((reason) => ({ reason, count: dropReasonsMap[reason] }))
    .sort((a, b) => b.count - a.count);

  // Recruiter Leaderboard
  const hrMap: Record<string, { sourced: number; connected: number; interviews: number; selected: number; joined: number }> = {};
  candidates.forEach((c) => {
    if (!c) return;
    const hr = c['Assigned HR'] || 'Unassigned';
    if (!hrMap[hr]) {
      hrMap[hr] = { sourced: 0, connected: 0, interviews: 0, selected: 0, joined: 0 };
    }
    hrMap[hr].sourced += 1;
    if (c['Connect Status'] === 'Connect' || c['Calling Disposition'] === 'Connected' || c['Interview Date']) {
      hrMap[hr].connected += 1;
    }
    if (c['Interview Date'] && c['Interview Date'] !== '-') {
      hrMap[hr].interviews += 1;
    }
    if (c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined') {
      hrMap[hr].selected += 1;
    }
    if (c['Joining Status'] === 'Joined') {
      hrMap[hr].joined += 1;
    }
  });

  const leaderboard = Object.keys(hrMap)
    .map((hrName) => ({
      hrName,
      ...hrMap[hrName]
    }))
    .sort((a, b) => b.joined - a.joined || b.selected - a.selected);

  // Client Breakdown
  const clientMap: Record<string, number> = {};
  candidates.forEach((c) => {
    if (!c) return;
    const cl = c['Client Name'] || 'Unassigned';
    clientMap[cl] = (clientMap[cl] || 0) + 1;
  });
  const clientBreakdown = Object.keys(clientMap)
    .map((client) => ({ client, count: clientMap[client] }))
    .sort((a, b) => b.count - a.count);

  // Source Breakdown
  const sourceMap: Record<string, number> = {};
  candidates.forEach((c) => {
    if (!c) return;
    const src = c['Source'] || 'Direct';
    sourceMap[src] = (sourceMap[src] || 0) + 1;
  });
  const sourceBreakdown = Object.keys(sourceMap)
    .map((source) => ({ source, count: sourceMap[source] }))
    .sort((a, b) => b.count - a.count);

  return {
    funnel: {
      sourced: totalSourced,
      connected,
      interested,
      interviewScheduled,
      interviewAttended,
      selected,
      joined
    },
    conversionRates: {
      sourcedToConnected: totalSourced ? Math.round((connected / totalSourced) * 100) : 0,
      connectedToInterested: connected ? Math.round((interested / connected) * 100) : 0,
      interestedToInterview: interested ? Math.round((interviewScheduled / interested) * 100) : 0,
      interviewToAttended: interviewScheduled ? Math.round((interviewAttended / interviewScheduled) * 100) : 0,
      attendedToSelected: interviewAttended ? Math.round((selected / interviewAttended) * 100) : 0,
      selectedToJoined: selected ? Math.round((joined / selected) * 100) : 0,
      overallConversion: totalSourced ? Math.round((joined / totalSourced) * 100) : 0
    },
    quickStats: {
      totalCandidates: totalSourced,
      callsToday: connected,
      interviewsToday: interviews.filter((i) => i?.timeBucket === 'Today').length,
      interviewsThisWeek: interviews.filter((i) => i?.timeBucket === 'This Week').length,
      selectionsThisMonth: selected,
      joiningsThisMonth: joined,
      totalRevenue,
      pendingInvoiceAmount: pendingRevenue,
      receivedRevenue
    },
    leaderboard,
    dropReasons,
    clientBreakdown,
    sourceBreakdown,

    // Backward-compatible properties
    totalSourced,
    connected,
    linedUp: interviewScheduled,
    attended: interviewAttended,
    selected,
    joined,
    interviewsToday: interviews.filter((i) => i?.timeBucket === 'Today').length,
    interviewsTomorrow: interviews.filter((i) => i?.timeBucket === 'Tomorrow').length,
    interviewsThisWeek: interviews.filter((i) => i?.timeBucket === 'This Week').length,
    overdueFollowups: interviews.filter((i) => i?.timeBucket === 'Overdue').length,
    pendingLeads: 0,
    totalRevenue,
    pendingRevenue,
    activeGuarantees
  };
}

// ==================== RBAC & USERS ====================

export async function getRBACOverviewFromFirestore(user: User): Promise<RBACOverview> {
  const firestore = requireDb();
  const snapshot = await getDocs(collection(firestore, 'users'));
  const users: RBACUser[] = [];

  snapshot.forEach((docSnap) => {
    const data = docSnap.data();
    users.push({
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
      password_updated_by: data.password_updated_by || ''
    });
  });

  // Fallback seed team users if Firestore users collection is currently empty
  if (users.length === 0) {
    const defaultTeamUsers: RBACUser[] = [
      { user_id: 'superadmin', email: 'novapulse739@gmail.com', name: 'Super Administrator', role: 'SUPER_ADMIN', status: 'Active' },
      { user_id: 'admin', email: 'admin@novapulse.co.in', name: 'Recruitment Admin', role: 'ADMIN', status: 'Active' },
      { user_id: 'manager', email: 'manager@novapulse.co.in', name: 'Recruitment Manager', role: 'RECRUITMENT_MANAGER', status: 'Active' },
      { user_id: 'anshu', email: 'hr@novapulse.co.in', name: 'Anshu', role: 'HR_RECRUITER', status: 'Active' },
      { user_id: 'jigyasa', email: 'gjigyasa11@gmail.com', name: 'Jigyasha', role: 'HR_RECRUITER', status: 'Active' },
      { user_id: 'finance', email: 'finance@novapulse.co.in', name: 'Finance Officer', role: 'FINANCE', status: 'Active' }
    ];
    users.push(...defaultTeamUsers);
  }

  const audits = await getAuditsFromFirestore();
  const securityAudits = audits.filter((a) => a['Action Type'] === 'SECURITY' || a['Candidate ID'] === 'AUTH');

  return {
    users,
    rolePermissions: ROLE_PERMISSIONS,
    allPermissions: PERMISSIONS as unknown as Record<string, string>,
    teamMapping: {
      'manager@novapulse.co.in': ['hr@novapulse.co.in', 'gjigyasa11@gmail.com']
    },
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
