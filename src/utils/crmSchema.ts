/**
 * NovaPulse CRM - Canonical Typed Schema & Firestore Converters (camelCase)
 *
 * Reads camelCase fields first and falls back to legacy sheet-column keys ONLY
 * on read until live Firestore migration completes.
 * Writes strictly clean camelCase keys + Firestore Timestamps (dates formatted only in UI).
 * ZERO value mutations on read (no disposition rewriting, no auto-connect inference).
 */

import { Timestamp, serverTimestamp } from 'firebase/firestore';
import type {
  AuditLogEntry,
  Candidate,
  DuplicateLogEntry,
  HRRecord,
  LeadItem
} from '../types';
import {
  formatDateIST,
  formatDateTimeIST,
  normalizeConnectStatus,
  parseAnyTimestamp
} from './formatters.ts';

function pickStr(raw: Record<string, any>, camelKey: string, legacyKey?: string, fallback: string = ''): string {
  const v =
    raw[camelKey] !== undefined && raw[camelKey] !== null && raw[camelKey] !== ''
      ? raw[camelKey]
      : legacyKey && raw[legacyKey] !== undefined && raw[legacyKey] !== null
      ? raw[legacyKey]
      : fallback;
  return String(v ?? fallback).trim();
}

function formatDateFieldForUI(rawVal: unknown, withTime: boolean = false): string {
  if (rawVal === null || rawVal === undefined || rawVal === '' || rawVal === '-') return '';
  const parsed = parseAnyTimestamp(rawVal);
  if (parsed) {
    return withTime ? formatDateTimeIST(parsed) : formatDateIST(parsed);
  }
  const str = String(rawVal).trim();
  return str === '-' ? '' : str;
}

export function toTimestampOrNull(val: unknown): Timestamp | null {
  if (!val || val === '-') return null;
  if (val instanceof Timestamp) return val;
  const parsed = parseAnyTimestamp(val);
  return parsed ? Timestamp.fromDate(parsed) : null;
}

/**
 * Pure non-mutating Firestore -> Candidate converter.
 * Reads camelCase first, falls back to legacy sheet-header keys.
 */
export function candidateFromFirestore(docId: string, raw: Record<string, any>): Candidate {
  const r = raw || {};
  const entryTs = r.entryDate ?? r['Entry Date'];
  const interviewTs = r.interviewDate ?? r['Interview Date'];
  const joiningTs = r.joiningDate ?? r['Joining Date'];
  const updatedTs = r.updatedAt ?? r['Last Updated'];

  const rawDisp = pickStr(r, 'callingDisposition', 'Calling Disposition');

  return {
    candidateId: pickStr(r, 'candidateId', 'Candidate ID', docId),
    entryDate: formatDateFieldForUI(entryTs, false),
    ...(r.entryDate instanceof Timestamp ? { entryDateTs: r.entryDate } : {}),
    candidateName: pickStr(r, 'candidateName', 'Candidate Name'),
    mobile: pickStr(r, 'mobile', 'Mobile Number'),
    alternateMobile: pickStr(r, 'alternateMobile', 'Alternate Mobile'),
    email: pickStr(r, 'email', 'Email ID'),
    designation: pickStr(r, 'designation', 'Designation Applied'),
    currentLocation: pickStr(r, 'currentLocation', 'Current Location'),
    experience: pickStr(r, 'experience', 'Experience'),
    currentSalary: pickStr(r, 'currentSalary', 'Current Salary'),
    expectedSalary: pickStr(r, 'expectedSalary', 'Expected Salary'),
    noticePeriod: pickStr(r, 'noticePeriod', 'Notice Period'),
    source: pickStr(r, 'source', 'Source'),
    clientName: pickStr(r, 'clientName', 'Client Name'),
    ...(pickStr(r, 'clientId') ? { clientId: pickStr(r, 'clientId') } : {}),
    ...(pickStr(r, 'openingId', 'Opening ID') ? { openingId: pickStr(r, 'openingId', 'Opening ID') } : {}),
    assignedHR: pickStr(r, 'assignedHR', 'Assigned HR'),
    hrEmail: pickStr(r, 'hrEmail', 'HR Email').toLowerCase(),
    ...(pickStr(r, 'hrUid') ? { hrUid: pickStr(r, 'hrUid') } : {}),
    connectStatus: normalizeConnectStatus(pickStr(r, 'connectStatus', 'Connect Status', 'Pending')),
    callingDisposition: rawDisp || 'Not Called',
    subDisposition: pickStr(r, 'subDisposition', 'Sub-Disposition'),
    callStatus: pickStr(r, 'callStatus', 'Call Status'),
    interviewStatus: pickStr(r, 'interviewStatus', 'Interview Status'),
    interviewDate: formatDateFieldForUI(interviewTs, false),
    ...(r.interviewDate instanceof Timestamp ? { interviewDateTs: r.interviewDate } : {}),
    selectionStatus: pickStr(r, 'selectionStatus', 'Selection Status'),
    joiningStatus: pickStr(r, 'joiningStatus', 'Joining Status'),
    joiningDate: formatDateFieldForUI(joiningTs, false),
    ...(r.joiningDate instanceof Timestamp ? { joiningDateTs: r.joiningDate } : {}),
    remarks: pickStr(r, 'remarks', 'Remarks'),
    createdBy: pickStr(r, 'createdBy', 'Created By'),
    createdAt: r.createdAt,
    updatedAt: formatDateFieldForUI(updatedTs, true),
    ...(r.updatedAt instanceof Timestamp ? { updatedAtTs: r.updatedAt } : {}),
    updatedBy: pickStr(r, 'updatedBy', 'Last Updated By'),
    pipelineStage: pickStr(r, 'pipelineStage', 'Pipeline Stage', 'Unassigned'),
    recordStatus: pickStr(r, 'recordStatus', 'Record Status', 'Active') || 'Active',
    industry: pickStr(r, 'industry', 'Industry'),
    ...(r.isTest !== undefined || r.is_test !== undefined
      ? { isTest: Boolean(r.isTest === true || r.is_test === true || String(r.is_test).toLowerCase() === 'true') }
      : {}),
    ...(r.deletedAt ? { deletedAt: r.deletedAt } : {}),
    ...(r.deletedBy ? { deletedBy: String(r.deletedBy) } : {}),
    ...(r.deletedReason ? { deletedReason: String(r.deletedReason) } : {})
  };
}

/**
 * Candidate -> clean camelCase Firestore payload with Firestore Timestamps for all date fields.
 */
export function candidateToFirestore(
  input: Partial<Candidate>,
  options: { isCreate?: boolean; userEmail?: string } = {}
): Record<string, any> {
  const out: Record<string, any> = {};

  const scalarKeys: Array<keyof Candidate> = [
    'candidateId',
    'candidateName',
    'mobile',
    'alternateMobile',
    'email',
    'designation',
    'currentLocation',
    'experience',
    'currentSalary',
    'expectedSalary',
    'noticePeriod',
    'source',
    'clientName',
    'clientId',
    'openingId',
    'assignedHR',
    'hrEmail',
    'hrUid',
    'connectStatus',
    'callingDisposition',
    'subDisposition',
    'callStatus',
    'interviewStatus',
    'selectionStatus',
    'joiningStatus',
    'remarks',
    'createdBy',
    'updatedBy',
    'pipelineStage',
    'recordStatus',
    'industry',
    'isTest',
    'deletedBy',
    'deletedReason'
  ];

  for (const key of scalarKeys) {
    if (input[key] !== undefined) {
      out[key as string] = input[key];
    }
  }

  if (out.hrEmail) out.hrEmail = String(out.hrEmail).trim().toLowerCase();
  if (out.email) out.email = String(out.email).trim().toLowerCase();

  if (input.entryDate !== undefined) {
    const ts = toTimestampOrNull(input.entryDate);
    out.entryDate = ts || (options.isCreate ? serverTimestamp() : input.entryDate);
  } else if (options.isCreate) {
    out.entryDate = serverTimestamp();
  }

  if (input.interviewDate !== undefined) {
    const ts = toTimestampOrNull(input.interviewDate);
    out.interviewDate = ts || '';
  }

  if (input.joiningDate !== undefined) {
    const ts = toTimestampOrNull(input.joiningDate);
    out.joiningDate = ts || '';
  }

  if (options.isCreate) {
    out.createdAt = serverTimestamp();
    if (!out.recordStatus) out.recordStatus = 'Active';
    if (options.userEmail && !out.createdBy) out.createdBy = options.userEmail;
  }

  out.updatedAt = serverTimestamp();
  if (options.userEmail) out.updatedBy = options.userEmail;

  if (input.deletedAt !== undefined) {
    out.deletedAt = input.deletedAt;
  }

  return out;
}

export function hrFromFirestore(docId: string, raw: Record<string, any>): HRRecord {
  const r = raw || {};
  const rawCount = r.assignedCandidateCount ?? r['Assigned Candidate Count'] ?? 0;
  const numericCount = typeof rawCount === 'number' ? rawCount : Number(String(rawCount).replace(/[^0-9.-]/g, '')) || 0;
  return {
    hrId: pickStr(r, 'hrId', 'HR ID', docId).toUpperCase(),
    hrName: pickStr(r, 'hrName', 'HR Name') || String(r.name || ''),
    hrEmail: (pickStr(r, 'hrEmail', 'HR Email') || String(r.email || '')).toLowerCase(),
    activeStatus: pickStr(r, 'activeStatus', 'Active Status') || String(r.status || 'Active'),
    registrationDate: formatDateFieldForUI(r.registrationDate ?? r['Registration Date'] ?? r.createdAt, true),
    assignedCandidateCount: numericCount
  };
}

export function hrToFirestore(input: Partial<HRRecord>, options: { isCreate?: boolean; userEmail?: string } = {}): Record<string, any> {
  const out: Record<string, any> = {
    ...(input.hrId !== undefined ? { hrId: input.hrId } : {}),
    ...(input.hrName !== undefined ? { hrName: input.hrName } : {}),
    ...(input.hrEmail !== undefined ? { hrEmail: String(input.hrEmail).trim().toLowerCase() } : {}),
    ...(input.activeStatus !== undefined ? { activeStatus: input.activeStatus } : {}),
    ...(input.assignedCandidateCount !== undefined ? { assignedCandidateCount: Number(input.assignedCandidateCount) || 0 } : {}),
    updatedAt: serverTimestamp(),
    ...(options.userEmail ? { updatedBy: options.userEmail } : {})
  };
  if (options.isCreate) {
    out.registrationDate = serverTimestamp();
    out.createdAt = serverTimestamp();
  }
  return out;
}

export function auditFromFirestore(docId: string, raw: Record<string, any>): AuditLogEntry {
  const r = raw || {};
  const parsedTime = parseAnyTimestamp(r.createdAt) || parseAnyTimestamp(r.timestamp ?? r.Timestamp);
  return {
    id: docId,
    timestamp: parsedTime ? formatDateTimeIST(parsedTime) : String(r.timestamp || r.Timestamp || '-'),
    candidateId: pickStr(r, 'candidateId', 'Candidate ID'),
    candidateName: pickStr(r, 'candidateName', 'Candidate Name'),
    previousValue: pickStr(r, 'previousValue', 'Previous Value'),
    newValue: pickStr(r, 'newValue', 'New Value'),
    action: pickStr(r, 'action', 'Action'),
    updatedBy: pickStr(r, 'updatedBy', 'Updated By'),
    hrName: pickStr(r, 'hrName', 'HR Name'),
    entity: (pickStr(r, 'entity', 'Source Spreadsheet', 'candidates') || 'candidates').toLowerCase(),
    actionType: pickStr(r, 'actionType', 'Action Type', 'DATA')
  };
}

export function auditToFirestore(entry: Partial<AuditLogEntry>): Record<string, any> {
  return {
    timestamp: serverTimestamp(),
    createdAt: serverTimestamp(),
    candidateId: String(entry.candidateId || '').trim(),
    candidateName: String(entry.candidateName || '').trim(),
    previousValue: String(entry.previousValue || ''),
    newValue: String(entry.newValue || ''),
    action: String(entry.action || 'UPDATED').trim(),
    updatedBy: String(entry.updatedBy || '').trim(),
    hrName: String(entry.hrName || '').trim(),
    entity: String(entry.entity || 'candidates').trim().toLowerCase(),
    actionType: String(entry.actionType || 'DATA').trim()
  };
}

export function duplicateFromFirestore(docId: string, raw: Record<string, any>): DuplicateLogEntry {
  const r = raw || {};
  const parsedTime = parseAnyTimestamp(r.createdAt) || parseAnyTimestamp(r.timestamp ?? r.Timestamp);
  return {
    id: docId,
    timestamp: parsedTime ? formatDateTimeIST(parsedTime) : String(r.timestamp || r.Timestamp || '-'),
    incomingCandidateId: pickStr(r, 'incomingCandidateId', 'Candidate ID (new/incoming)'),
    candidateName: pickStr(r, 'candidateName', 'Candidate Name'),
    matchedCandidateId: pickStr(r, 'matchedCandidateId', 'Matched Candidate ID'),
    matchedCandidateName: pickStr(r, 'matchedCandidateName', 'Matched Candidate Name'),
    matchType: pickStr(r, 'matchType', 'Match Type'),
    matchedValue: pickStr(r, 'matchedValue', 'Matched Value'),
    detectedBy: pickStr(r, 'detectedBy', 'Detected By'),
    decision: pickStr(r, 'decision', 'Decision', 'REJECTED'),
    actionSource: pickStr(r, 'actionSource', 'Action Source'),
    reviewedBy: pickStr(r, 'reviewedBy', 'Reviewed By'),
    reviewDate: formatDateFieldForUI(r.reviewDate ?? r['Review Date'], false),
    notes: pickStr(r, 'notes', 'Notes')
  };
}

export function duplicateToFirestore(entry: Partial<DuplicateLogEntry>): Record<string, any> {
  return {
    timestamp: serverTimestamp(),
    createdAt: serverTimestamp(),
    incomingCandidateId: String(entry.incomingCandidateId || 'NEW_ENTRY'),
    candidateName: String(entry.candidateName || ''),
    matchedCandidateId: String(entry.matchedCandidateId || ''),
    matchedCandidateName: String(entry.matchedCandidateName || ''),
    matchType: String(entry.matchType || 'Mobile Number'),
    matchedValue: String(entry.matchedValue || ''),
    detectedBy: String(entry.detectedBy || ''),
    decision: String(entry.decision || 'REJECTED'),
    actionSource: String(entry.actionSource || 'CSV_IMPORT'),
    reviewedBy: String(entry.reviewedBy || entry.detectedBy || ''),
    reviewDate: formatDateIST(new Date()),
    notes: String(entry.notes || '')
  };
}

export function leadFromFirestore(docId: string, raw: Record<string, any>): LeadItem {
  const r = raw || {};
  return {
    leadId: pickStr(r, 'leadId', 'Lead ID', docId),
    received: formatDateFieldForUI(r.received ?? r.Received ?? r.createdAt, true),
    submittedByHR: pickStr(r, 'submittedByHR', 'Submitted By HR'),
    requestType: pickStr(r, 'requestType', 'Request Type', 'NEW_CANDIDATE'),
    candidateName: pickStr(r, 'candidateName', 'Candidate Name'),
    mobile: pickStr(r, 'mobile', 'Mobile Number'),
    alternateMobile: pickStr(r, 'alternateMobile', 'Alternate Mobile'),
    email: pickStr(r, 'email', 'Email ID'),
    designation: pickStr(r, 'designation', 'Designation'),
    location: pickStr(r, 'location', 'Location'),
    experience: pickStr(r, 'experience', 'Experience'),
    currentSalary: pickStr(r, 'currentSalary', 'Current Salary'),
    expectedSalary: pickStr(r, 'expectedSalary', 'Expected Salary'),
    noticePeriod: pickStr(r, 'noticePeriod', 'Notice Period'),
    source: pickStr(r, 'source', 'Source'),
    clientName: pickStr(r, 'clientName', 'Client Name'),
    remarks: pickStr(r, 'remarks', 'Remarks'),
    status: pickStr(r, 'status', 'Status', 'Pending'),
    decision: pickStr(r, 'decision', 'Decision'),
    adminNote: pickStr(r, 'adminNote', 'Admin Note'),
    processedBy: pickStr(r, 'processedBy', 'Processed By'),
    processedAt: formatDateFieldForUI(r.processedAt ?? r['Processed At'] ?? r['Reviewed At'], true),
    candidateId: pickStr(r, 'candidateId', 'Candidate ID'),
    industry: pickStr(r, 'industry', 'Industry'),
    assignToHR: pickStr(r, 'assignToHR', 'Assign To HR')
  };
}
