/**
 * NovaPulse CRM - Shared Domain Logic & Metrics Layer
 *
 * Centralizes invoice/GST calculation, replacement & invoice-due date math,
 * overdue interview detection, live client metrics, recruiter scorecards,
 * and dashboard aggregations so every screen agrees on the exact same numbers.
 */

import type {
  Candidate,
  Client,
  DashboardMetrics,
  HRRecord,
  InterviewItem,
  JoiningRecord,
  Opening,
  RBACUser
} from '../types/index.ts';
import {
  addDaysIST,
  calculateInterviewTimeBucket,
  formatDateIST,
  getDaysDifference,
  getReplacementMetrics,
  getTodayIST,
  isInterviewOverdue,
  normalizePersonName,
  parseCurrency,
  parseDateIST
} from './formatters.ts';

export type CanonicalInvoiceStatus = 'Not Raised' | 'Pending' | 'Invoiced' | 'Paid' | 'Overdue';

export interface InvoiceBreakdown {
  hasFee: boolean;
  feeType: string;
  feeValue: number | null;
  feeModelLabel: string;
  baseAmount: number | null;
  gstPercent: number;
  gstAmount: number | null;
  totalAmount: number | null;
  displayBase: string;
  displayGst: string;
  displayTotal: string;
}

export interface EnrichedJoining extends JoiningRecord {
  invoice: InvoiceBreakdown;
  normalizedInvoiceStatus: CanonicalInvoiceStatus;
  daysCompleted: number;
  replacementEndStr: string;
  replacementRemainingDays: number;
  isReplacementExpired: boolean;
  replacementOwed: boolean;
  replacementBadgeLabel: string;
  replacementBadgeClass: string;
  computedInvoiceDueDate: string;
  daysUntilInvoiceDue: number | null;
  isInvoiceOverdue: boolean;
  isInvoiceDueSoon: boolean;
}

export interface NormalizedInterview extends InterviewItem {
  interviewId?: string;
  attemptCount: number;
  earlierAttempts: string[];
  isOverdue: boolean;
  recordVersion?: string | number;
}

export interface ClientWithLiveStats extends Client {
  activeOpeningsCount: number;
  linedUpCount: number;
  selectedCount: number;
  joinedCount: number;
  clientOpenings: Opening[];
  clientPlacements: JoiningRecord[];
}

export function isTestCandidate(cand: Partial<Candidate> | null | undefined): boolean {
  if (!cand) return false;
  if (cand.isTest === true || String(cand.isTest).toLowerCase() === 'true') return true;
  return false;
}

export function normalizeClientRecord(raw: any): Client {
  if (!raw) return {} as Client;
  const clientId = String(raw.clientId || raw['Client ID'] || raw.client_id || '').trim();
  const clientName = String(raw.clientName || raw['Client Name'] || raw.client_name || '').trim();
  const status = String(raw.status || raw['Status'] || 'Active').trim();
  const rawFeeType = String(
    raw.feeType ||
      raw['Fee Type'] ||
      (String(raw['Commercial Terms (Billing)'] || '').includes('%') ? 'Percentage' : 'Fixed')
  ).trim();
  const rawFeeValue = raw.feeValue ?? raw['Fee Value'] ?? raw['Commercial Terms (Billing)'] ?? '';
  const invoiceAfterDays = raw.invoiceAfterDays ?? raw['Invoice After (Days)'] ?? raw['Invoice After Days'] ?? '';
  const replacementPeriodDays =
    raw.replacementPeriodDays ?? raw['Replacement Period (Days)'] ?? raw['Replacement Period'] ?? '';
  const gstRaw = raw.gstPercent ?? raw['GST %'] ?? raw['GST'];
  const parsedGst = parseCurrency(gstRaw);

  return {
    ...raw,
    clientId,
    clientName,
    status,
    feeType: rawFeeType,
    feeValue: rawFeeValue !== '' && rawFeeValue !== null && rawFeeValue !== undefined
      ? String(rawFeeValue).replace(/₹|,/g, '').trim()
      : '',
    invoiceAfterDays: invoiceAfterDays !== '' && invoiceAfterDays !== undefined ? String(invoiceAfterDays).trim() : '',
    replacementPeriodDays:
      replacementPeriodDays !== '' && replacementPeriodDays !== undefined ? String(replacementPeriodDays).trim() : '',
    gstPercent: parsedGst !== null ? parsedGst : 18,
    contactPerson: raw.contactPerson || raw['Contact Person (Primary)'] || raw['Contact Person'] || '',
    contactEmail: raw.contactEmail || raw['Contact Email'] || '',
    contactPhone: raw.contactPhone || raw['Contact Phone'] || raw['Mobile Number'] || '',
    industry: raw.industry || raw['Industry'] || 'General',
    payrollType: raw.payrollType || raw['Payroll Type'] || 'Novapulse'
  };
}

/**
 * Finds the matching Client record for an entity by clientId or case-insensitive clientName.
 */
export function findMatchingClient(
  clients: Client[],
  clientId?: string | null,
  clientName?: string | null
): Client | undefined {
  const safeClients = (clients || []).map(normalizeClientRecord);
  if (clientId) {
    const byId = safeClients.find((c) => c.clientId && c.clientId === clientId);
    if (byId) return byId;
  }
  const cleanName = String(clientName || '').trim().toLowerCase();
  if (!cleanName) return undefined;
  return safeClients.find((c) => String(c.clientName || '').trim().toLowerCase() === cleanName);
}

/**
 * Shared Invoice & GST calculation used across Dashboard, Reports, and Joinings & Billing.
 * Never returns NaN.
 */
export function calculateInvoice(
  joining: Partial<JoiningRecord>,
  client?: Partial<Client> | null
): InvoiceBreakdown {
  const normalizedClient = client ? normalizeClientRecord(client) : null;
  const clientFeeVal = parseCurrency(normalizedClient?.feeValue);
  const joiningFeeVal = parseCurrency(joining?.feeValue);
  const fallbackInvoiceAmt = parseCurrency(joining?.invoiceAmount);

  // Prefer Client Master commercial terms if configured; fallback to joining fee model
  const useClientTerms = clientFeeVal !== null && clientFeeVal > 0;
  const feeType = (useClientTerms ? normalizedClient?.feeType : joining?.feeType) || 'Fixed';
  const feeValue = useClientTerms ? clientFeeVal : joiningFeeVal;
  const gstPercent =
    parseCurrency(normalizedClient?.gstPercent) ??
    parseCurrency((joining as any)?.gstPercent) ??
    18;

  const isPercentage = String(feeType).toLowerCase().includes('percent') || String(feeType).includes('%');
  const feeModelLabel =
    feeValue !== null && feeValue > 0
      ? isPercentage
        ? `${feeValue}% of CTC`
        : `Fixed ₹ ${Math.round(feeValue).toLocaleString('en-IN')}`
      : fallbackInvoiceAmt !== null && fallbackInvoiceAmt > 0
      ? `Fixed ₹ ${Math.round(fallbackInvoiceAmt).toLocaleString('en-IN')}`
      : 'Fee not set';

  let baseAmount: number | null = null;

  if (feeValue !== null && feeValue > 0) {
    if (isPercentage) {
      const annualCtc = parseCurrency(joining?.annualCtc);
      if (annualCtc !== null && annualCtc > 0) {
        baseAmount = Math.round((annualCtc * feeValue) / 100);
      }
    } else {
      baseAmount = Math.round(feeValue);
    }
  } else if (fallbackInvoiceAmt !== null && fallbackInvoiceAmt > 0) {
    // Legacy record with only invoiceAmount stored (treat as base if no GST breakdown)
    baseAmount = Math.round(fallbackInvoiceAmt);
  }

  if (baseAmount === null || !Number.isFinite(baseAmount) || baseAmount <= 0) {
    return {
      hasFee: false,
      feeType,
      feeValue,
      feeModelLabel,
      baseAmount: null,
      gstPercent,
      gstAmount: null,
      totalAmount: null,
      displayBase: 'Fee not set',
      displayGst: '—',
      displayTotal: 'Fee not set'
    };
  }

  const gstAmount = Math.round((baseAmount * gstPercent) / 100);
  const totalAmount = Math.round(baseAmount + gstAmount);

  return {
    hasFee: true,
    feeType,
    feeValue,
    feeModelLabel,
    baseAmount,
    gstPercent,
    gstAmount,
    totalAmount,
    displayBase: `₹ ${baseAmount.toLocaleString('en-IN')}`,
    displayGst: `₹ ${gstAmount.toLocaleString('en-IN')}`,
    displayTotal: `₹ ${totalAmount.toLocaleString('en-IN')}`
  };
}

/**
 * Normalizes invoice status against explicit enum + invoice number + due date.
 * Draft / Not Raised invoices (with no invoice number) stay "Not Raised" and are never marked Overdue.
 */
export function normalizeInvoiceStatus(
  rawStatus: string | null | undefined,
  dueDate: Date | null,
  referenceNow: Date = new Date(),
  invoiceNo?: string | null
): CanonicalInvoiceStatus {
  const s = String(rawStatus || '').trim().toLowerCase();
  const hasInvoiceNo = Boolean(String(invoiceNo || '').trim());

  if (s === 'paid') return 'Paid';
  if (s === 'not raised' || s === 'draft' || s === '') {
    return 'Not Raised';
  }
  if (s === 'pending' && !hasInvoiceNo) {
    return 'Not Raised';
  }
  if (s === 'overdue') {
    return hasInvoiceNo ? 'Overdue' : 'Not Raised';
  }
  if (s === 'invoiced' || s === 'raised' || s === 'sent' || (s === 'pending' && hasInvoiceNo)) {
    if (dueDate && getDaysDifference(getTodayIST(referenceNow), dueDate) < 0) {
      return 'Overdue';
    }
    return s === 'pending' ? 'Pending' : 'Invoiced';
  }
  return hasInvoiceNo ? 'Pending' : 'Not Raised';
}

/**
 * Enriches a joining record with consistent live date, GST, invoice due, and replacement metrics.
 */
export function enrichJoiningRecord(
  joining: JoiningRecord,
  clients: Client[],
  referenceNow: Date = new Date()
): EnrichedJoining {
  const client = findMatchingClient(clients, (joining as any).clientId, joining.clientName);
  const invoice = calculateInvoice(joining, client);

  const currentToday = getTodayIST(referenceNow);
  const joiningDate = parseDateIST(joining.joiningDate);
  const empLower = String(joining.employmentStatus || '').trim().toLowerCase();
  const isLeft = empLower === 'left' || empLower === 'exited' || empLower === 'dropped';
  const exitDateObj = parseDateIST(joining.exitDate);
  const storedDays = parseCurrency(joining.daysCompleted);

  let daysCompleted = 0;
  if (isLeft) {
    if (joiningDate && exitDateObj) {
      daysCompleted = Math.max(0, getDaysDifference(joiningDate, exitDateObj));
    } else if (storedDays !== null && storedDays >= 0) {
      daysCompleted = Math.round(storedDays);
    } else if (joiningDate) {
      daysCompleted = Math.max(0, getDaysDifference(joiningDate, currentToday));
    }
  } else if (joiningDate) {
    daysCompleted = Math.max(0, getDaysDifference(joiningDate, currentToday));
  } else if (storedDays !== null && storedDays >= 0) {
    daysCompleted = Math.round(storedDays);
  }

  // Replacement period: use client.replacementPeriodDays if configured, else 90 (or joining stored span)
  const clientRepDays = parseCurrency(client?.replacementPeriodDays);
  const effectiveRepDays =
    clientRepDays !== null && clientRepDays > 0
      ? clientRepDays
      : parseCurrency((joining as any).replacementPeriodDays) || 90;

  // If client does not specify replacementPeriodDays but joining.replacementEnds is present, honor stored end date
  let repDaysForCalc = effectiveRepDays;
  if ((clientRepDays === null || clientRepDays <= 0) && joiningDate && joining.replacementEnds) {
    const storedEnd = parseDateIST(joining.replacementEnds);
    if (storedEnd) {
      const span = getDaysDifference(joiningDate, storedEnd);
      if (span > 0) repDaysForCalc = span;
    }
  }

  const repMetrics = getReplacementMetrics(
    joining.joiningDate,
    repDaysForCalc,
    referenceNow,
    joining.employmentStatus,
    joining.exitDate
  );

  // Invoice Due Date: joiningDate + client.invoiceAfterDays when configured; otherwise stored due date or +30
  const clientInvDays = parseCurrency(client?.invoiceAfterDays);
  let dueDateObj: Date | null = null;
  if (joiningDate && clientInvDays !== null && clientInvDays >= 0) {
    dueDateObj = addDaysIST(joiningDate, clientInvDays);
  } else if (joining.invoiceDueDate && joining.invoiceDueDate !== '-') {
    dueDateObj = parseDateIST(joining.invoiceDueDate);
  } else if (joiningDate) {
    dueDateObj = addDaysIST(joiningDate, 30);
  }

  const daysUntilInvoiceDue = dueDateObj ? getDaysDifference(currentToday, dueDateObj) : null;
  const normalizedInvoiceStatus = normalizeInvoiceStatus(
    joining.invoiceStatus,
    dueDateObj,
    referenceNow,
    joining.invoiceNo
  );
  const isPaid = normalizedInvoiceStatus === 'Paid';
  const isNotRaised = normalizedInvoiceStatus === 'Not Raised';
  const isInvoiceOverdue =
    normalizedInvoiceStatus === 'Overdue' ||
    (!isPaid && !isNotRaised && daysUntilInvoiceDue !== null && daysUntilInvoiceDue < 0);
  const isInvoiceDueSoon =
    !isPaid && !isNotRaised && daysUntilInvoiceDue !== null && daysUntilInvoiceDue >= 0 && daysUntilInvoiceDue <= 7;

  return {
    ...joining,
    invoice,
    normalizedInvoiceStatus,
    daysCompleted,
    replacementEndStr: repMetrics.replacementEndStr,
    replacementEnds: repMetrics.replacementEndStr,
    replacementRemainingDays: repMetrics.remainingDays ?? 0,
    isReplacementExpired: repMetrics.isExpired,
    replacementOwed: repMetrics.replacementOwed,
    replacementBadgeLabel: repMetrics.statusLabel,
    replacementBadgeClass: repMetrics.badgeClass,
    computedInvoiceDueDate: dueDateObj ? formatDateIST(dueDateObj) : '-',
    invoiceDueDate: dueDateObj ? formatDateIST(dueDateObj) : joining.invoiceDueDate || '-',
    daysUntilInvoiceDue,
    isInvoiceOverdue,
    isInvoiceDueSoon,
    invoiceDueSoon: isInvoiceDueSoon
  };
}

/**
 * Shared Billing totals selector used across Dashboard, Reports, and Joinings & Billing.
 * Keeps Draft / Not Raised invoices out of totalInvoiced and invoicedPending.
 */
export function computeBillingSummary(enrichedJoinings: EnrichedJoining[]) {
  let totalInvoiced = 0;
  let realizedPaid = 0;
  let invoicedPending = 0;
  let notRaised = 0;
  let notRaisedCount = 0;
  let dueSoonCount = 0;
  let overdueCount = 0;
  let activeGuarantees = 0;
  let replacementOwedCount = 0;

  for (const j of enrichedJoinings) {
    const amt = j.invoice.totalAmount || 0;

    if (j.normalizedInvoiceStatus === 'Not Raised') {
      notRaised += amt;
      notRaisedCount++;
    } else if (j.normalizedInvoiceStatus === 'Paid') {
      totalInvoiced += amt;
      realizedPaid += amt;
    } else {
      // Pending, Invoiced, Overdue (raised invoices awaiting collection)
      totalInvoiced += amt;
      invoicedPending += amt;
    }

    if (j.isInvoiceOverdue) overdueCount++;
    if (j.isInvoiceDueSoon) dueSoonCount++;
    if (!j.isReplacementExpired && !j.replacementOwed && j.replacementRemainingDays >= 0) {
      activeGuarantees++;
    }
    if (j.replacementOwed) replacementOwedCount++;
  }

  return {
    totalInvoiced,
    realizedPaid,
    invoicedPending,
    notRaised,
    notRaisedCount,
    dueSoonCount,
    overdueCount,
    activeGuarantees,
    replacementOwedCount
  };
}

/**
 * Builds canonical deduplicated interviews joined with Candidate Master (role, client, phone, HR, status).
 * Uses shared `isInterviewOverdue` and `calculateInterviewTimeBucket`.
 */
export function buildNormalizedInterviews(
  interviews: InterviewItem[],
  candidates: Candidate[],
  referenceNow: Date = new Date()
): NormalizedInterview[] {
  const candMap = new Map<string, Candidate>();
  (candidates || []).forEach((c) => {
    const cid = String(c?.['Candidate ID'] || '').trim().toUpperCase();
    if (c && cid && !isTestCandidate(c)) {
      candMap.set(cid, c);
    }
  });

  const grouped = new Map<string, InterviewItem[]>();
  (interviews || []).forEach((item) => {
    if (!item) return;
    const rawId = String(item.candidateId || (item as any)['Candidate ID'] || '').trim();
    if (!rawId) return;
    const normKey = rawId.toUpperCase();
    const cand = candMap.get(normKey);
    if (cand && isTestCandidate(cand)) return;
    const canonicalId = cand?.['Candidate ID'] || rawId;
    const list = grouped.get(canonicalId) || [];
    list.push({
      ...item,
      candidateId: canonicalId
    });
    grouped.set(canonicalId, list);
  });

  // Include candidates with Interview Scheduled / Interview Date who lack a doc in interviews collection
  (candidates || []).forEach((c) => {
    if (!c || isTestCandidate(c)) return;
    const id = String(c['Candidate ID'] || '').trim();
    if (!id) return;
    const isInterviewStage =
      c['Pipeline Stage'] === 'Interview Scheduled' ||
      Boolean(c['Interview Date'] && c['Interview Date'] !== '-');
    if (isInterviewStage && !grouped.has(id)) {
      grouped.set(id, [
        {
          candidateId: id,
          candidateName: c['Candidate Name'] || 'Unknown Candidate',
          mobile: c['Mobile Number'] || '',
          designation: c['Designation Applied'] || 'General',
          clientName: c['Client Name'] || 'Client not set',
          assignedHR: c['Assigned HR'] || 'Unassigned',
          hrEmail: c['HR Email'] || '',
          interviewDate: c['Interview Date'] || '',
          interviewStatus: c['Interview Status'] || 'Pending',
          timeBucket: 'Upcoming'
        }
      ]);
    }
  });

  const deduplicated: NormalizedInterview[] = [];

  grouped.forEach((items, candidateId) => {
    const cand = candMap.get(candidateId.trim().toUpperCase());

    items.sort((a, b) => {
      const da = parseDateIST(a.interviewDate)?.getTime() || 0;
      const db = parseDateIST(b.interviewDate)?.getTime() || 0;
      return da - db;
    });

    const latest = items[items.length - 1];
    const effectiveInterviewDate =
      (latest.interviewDate && latest.interviewDate !== '-' ? latest.interviewDate : '') ||
      cand?.['Interview Date'] ||
      '';

    const rawLatestClient = String(latest.clientName || (latest as any)['Client Name'] || '').trim();
    const effectiveClient =
      (rawLatestClient && rawLatestClient !== '-' && rawLatestClient !== 'Client not set' ? rawLatestClient : '') ||
      String(cand?.['Client Name'] || '').trim() ||
      'Client not set';

    const rawLatestRole = String(latest.designation || (latest as any)['Designation Applied'] || (latest as any)['Position / Role'] || '').trim();
    const effectiveDesignation =
      (rawLatestRole && rawLatestRole !== '-' && rawLatestRole !== 'General' ? rawLatestRole : '') ||
      String(cand?.['Designation Applied'] || '').trim() ||
      'General';

    const rawLatestMobile = String(latest.mobile || (latest as any)['Mobile Number'] || '').trim();
    const effectiveMobile =
      (rawLatestMobile && rawLatestMobile !== '-' ? rawLatestMobile : '') ||
      String(cand?.['Mobile Number'] || '').trim() ||
      '';

    const rawLatestHR = String(latest.assignedHR || (latest as any)['Assigned HR'] || '').trim();
    const effectiveHR =
      (rawLatestHR && rawLatestHR !== '-' && rawLatestHR !== 'Unassigned' ? rawLatestHR : '') ||
      String(cand?.['Assigned HR'] || '').trim() ||
      'Unassigned';

    const effectiveHREmail = latest.hrEmail || cand?.['HR Email'] || '';

    const candStatus = String(cand?.['Interview Status'] || '').trim();
    const latestStatus = String(latest.interviewStatus || '').trim();
    const effectiveStatus =
      candStatus && candStatus !== 'Pending' && (!latestStatus || latestStatus === 'Pending')
        ? candStatus
        : latestStatus || candStatus || 'Scheduled';

    const timeBucket = calculateInterviewTimeBucket(effectiveInterviewDate, effectiveStatus, referenceNow);
    const overdue = isInterviewOverdue(effectiveInterviewDate, effectiveStatus, referenceNow);
    const earlierAttempts = items.slice(0, -1).map((i) => i.interviewDate).filter(Boolean);
    const storedReschedule = Number(latest.rescheduleCount) || 0;
    const rescheduleCount = Math.max(items.length - 1, storedReschedule);
    const attemptCount = Math.max(items.length, rescheduleCount >= 2 ? rescheduleCount : 1);

    deduplicated.push({
      ...latest,
      candidateName: latest.candidateName || cand?.['Candidate Name'] || 'Unknown',
      clientName: effectiveClient,
      designation: effectiveDesignation,
      mobile: effectiveMobile,
      assignedHR: effectiveHR,
      hrEmail: effectiveHREmail,
      interviewDate: effectiveInterviewDate || 'Date missing',
      interviewStatus: effectiveStatus,
      timeBucket,
      isOverdue: overdue,
      attemptCount,
      earlierAttempts,
      rescheduleFlag: attemptCount >= 2 ? 'HIGH RESCHEDULE' : latest.rescheduleFlag,
      rescheduleCount,
      recordVersion: cand?.['Record Version'] || 1
    });
  });

  return deduplicated;
}

/**
 * Computes live Open Roles / Lined Up / Selected / Joined counts per Client.
 * Never trusts stale stored counters on client documents.
 */
export function computeClientLiveStats(
  clients: Client[],
  openings: Opening[],
  candidates: Candidate[],
  joinings: JoiningRecord[],
  interviews: InterviewItem[] = []
): ClientWithLiveStats[] {
  const safeClients = (clients || []).map(normalizeClientRecord);
  const safeOpenings = openings || [];
  const safeCandidates = (candidates || []).filter((c) => c && !isTestCandidate(c));
  const safeJoinings = joinings || [];
  const normInterviews = buildNormalizedInterviews(interviews, safeCandidates);

  const matchesClient = (
    cl: Client,
    entityClientId?: string,
    entityClientName?: string
  ) => {
    if (entityClientId && cl.clientId && entityClientId === cl.clientId) return true;
    const targetName = String(entityClientName || '').trim().toLowerCase();
    const clName = String(cl.clientName || '').trim().toLowerCase();
    return Boolean(targetName && clName && targetName === clName);
  };

  return safeClients.map((cl) => {
    const clientOpenings = safeOpenings.filter((op) =>
      matchesClient(cl, (op as any).clientId, op['Client Name'])
    );
    const activeOpeningsCount = clientOpenings.filter(
      (op) => String(op.Status || '').trim().toLowerCase() === 'open'
    ).length;

    const clientCands = safeCandidates.filter((c) =>
      matchesClient(cl, c.clientId, c['Client Name'])
    );
    const clientInterviews = normInterviews.filter((i) =>
      matchesClient(cl, i.clientId, i.clientName)
    );
    const clientPlacements = safeJoinings.filter((j) =>
      matchesClient(cl, j.clientId, j.clientName)
    );

    // Union by candidate ID so joined/interview records are counted toward Selected & Lined Up
    const joinedIds = new Set<string>();
    clientPlacements.forEach((j, idx) => {
      joinedIds.add(String(j.candidateId || `join-${idx}`).trim());
    });
    clientCands.forEach((c) => {
      if (c['Joining Status'] === 'Joined') {
        joinedIds.add(String(c['Candidate ID']).trim());
      }
    });

    const selectedIds = new Set<string>(joinedIds);
    clientCands.forEach((c) => {
      if (c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined') {
        selectedIds.add(String(c['Candidate ID']).trim());
      }
    });

    const linedUpIds = new Set<string>(selectedIds);
    clientInterviews.forEach((i) => {
      linedUpIds.add(String(i.candidateId).trim());
    });
    clientCands.forEach((c) => {
      if (
        (c['Interview Date'] && c['Interview Date'] !== '-') ||
        c['Pipeline Stage'] === 'Interview Scheduled' ||
        c['Pipeline Stage'] === 'Interview Attended' ||
        c['Sub-Disposition'] === 'Interview Schedule'
      ) {
        linedUpIds.add(String(c['Candidate ID']).trim());
      }
    });

    return {
      ...cl,
      activeOpeningsCount,
      linedUpCount: linedUpIds.size,
      selectedCount: selectedIds.size,
      joinedCount: joinedIds.size,
      clientOpenings,
      clientPlacements
    };
  });
}

/**
 * Deduplicates HR Registry records by lowercase email (merging assigned candidate counts if needed)
 * and computes live assigned counts from candidates.
 */
export function deduplicateHRRecords(hrs: HRRecord[], candidates: Candidate[] = []): HRRecord[] {
  const safeHrs = hrs || [];
  const safeCands = (candidates || []).filter((c) => c && !isTestCandidate(c));

  const map = new Map<string, HRRecord>();
  safeHrs.forEach((hr) => {
    if (!hr) return;
    const emailKey = String(hr['HR Email'] || '').trim().toLowerCase();
    const key = emailKey || String(hr['HR ID'] || hr['HR Name'] || '').trim().toLowerCase();
    if (!key) return;

    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...hr });
    } else {
      // Prefer canonical NP-HR-xxx ID, sum assigned count only if needed
      const currentIsCanonical = String(hr['HR ID'] || '').startsWith('NP-HR-');
      const existingIsCanonical = String(existing['HR ID'] || '').startsWith('NP-HR-');
      const preferred = currentIsCanonical && !existingIsCanonical ? hr : existing;
      const sumAssigned =
        (parseCurrency(existing['Assigned Candidate Count']) || 0) +
        (parseCurrency(hr['Assigned Candidate Count']) || 0);
      map.set(key, {
        ...preferred,
        'Assigned Candidate Count': String(sumAssigned)
      });
    }
  });

  // Override Assigned Candidate Count with live candidate count if candidates loaded
  const result = Array.from(map.values());
  if (safeCands.length > 0) {
    return result.map((hr) => {
      const hrEmail = String(hr['HR Email'] || '').trim().toLowerCase();
      const hrName = String(hr['HR Name'] || '').trim().toLowerCase();
      const liveCount = safeCands.filter((c) => {
        const cEmail = String(c['HR Email'] || '').trim().toLowerCase();
        const cName = String(c['Assigned HR'] || '').trim().toLowerCase();
        return (hrEmail && cEmail === hrEmail) || (hrName && cName === hrName);
      }).length;
      return {
        ...hr,
        'Assigned Candidate Count': String(liveCount)
      };
    });
  }
  return result;
}

/**
 * Builds deduplicated list of active recruiter display names from HR Registry, Users, and Candidates.
 */
export function getActiveRecruiterNames(
  hrs: HRRecord[] = [],
  users: Array<Partial<RBACUser> & { name?: string; email?: string; role?: string }> = [],
  candidates: Candidate[] = []
): string[] {
  const byEmail = new Map<string, string>();
  const standalone = new Set<string>();

  const register = (rawName?: string, rawEmail?: string, isActive: boolean = true) => {
    if (!isActive) return;
    const name = normalizePersonName(rawName || '');
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!name && !email) return;
    if (email) {
      if (!byEmail.has(email) && name) {
        byEmail.set(email, name);
      }
    } else if (name && name.toLowerCase() !== 'unassigned') {
      standalone.add(name);
    }
  };

  deduplicateHRRecords(hrs).forEach((hr) => {
    const active = String(hr['Active Status'] || 'Active').toLowerCase() === 'active';
    register(hr['HR Name'], hr['HR Email'], active);
  });

  (users || []).forEach((u) => {
    if (!u) return;
    const isRecruiter = u.role === 'HR_RECRUITER' || u.role === 'HR';
    const active = String(u.status || 'Active').toLowerCase() === 'active';
    if (isRecruiter) {
      register((u.name || '').replace(/\s*\(Recruiter\)\s*/i, '').trim(), u.email, active);
    }
  });

  (candidates || []).forEach((c) => {
    if (!c || isTestCandidate(c)) return;
    const hrName = String(c['Assigned HR'] || '').trim();
    const hrEmail = String(c['HR Email'] || '').trim().toLowerCase();
    if (hrName && hrName.toLowerCase() !== 'unassigned') {
      if (hrEmail && byEmail.has(hrEmail)) return;
      standalone.add(hrName);
    }
  });

  const all = new Set<string>([...byEmail.values(), ...standalone]);
  return Array.from(all).sort((a, b) => a.localeCompare(b));
}

export interface RecruiterScorecard {
  hrName: string;
  sourced: number;
  connected: number;
  interviews: number;
  attended: number;
  selected: number;
  joined: number;
  conversionRate: number;
}

/**
 * Shared Recruiter Productivity Scorecard used by Dashboard Leaderboard & Reports Scorecard.
 */
export function computeRecruiterScorecards(
  recruiterNames: string[],
  candidates: Candidate[],
  interviews: NormalizedInterview[] = [],
  joinings: JoiningRecord[] = []
): RecruiterScorecard[] {
  const safeCands = (candidates || []).filter((c) => c && !isTestCandidate(c));
  const safeInts = interviews || [];
  const safeJoins = joinings || [];

  const rows = recruiterNames.map((hrName) => {
    const norm = hrName.trim().toLowerCase();
    const hrCands = safeCands.filter(
      (c) => String(c['Assigned HR'] || '').trim().toLowerCase() === norm
    );
    const hrInts = safeInts.filter(
      (i) => String(i.assignedHR || '').trim().toLowerCase() === norm
    );
    const hrJoins = safeJoins.filter(
      (j) => String(j.assignedHR || '').trim().toLowerCase() === norm
    );

    const sourced = hrCands.length;
    const connected = hrCands.filter((c) => c['Connect Status'] === 'Connect').length;
    const candInterviews = hrCands.filter(
      (c) =>
        (c['Interview Date'] && c['Interview Date'] !== '-') ||
        c['Pipeline Stage'] === 'Interview Scheduled' ||
        c['Sub-Disposition'] === 'Interview Schedule'
    ).length;
    const interviewsCount = Math.max(candInterviews, hrInts.length);
    const attended = Math.max(
      hrCands.filter((c) => c['Interview Status'] === 'Attended' || c['Pipeline Stage'] === 'Interview Attended').length,
      hrInts.filter((i) => String(i.interviewStatus || '').toLowerCase() === 'attended').length
    );
    const selected = Math.max(
      hrCands.filter((c) => c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined').length,
      hrJoins.length
    );
    const joined = Math.max(
      hrCands.filter((c) => c['Joining Status'] === 'Joined').length,
      hrJoins.length
    );
    const conversionRate = sourced ? Math.round((joined / sourced) * 1000) / 10 : 0;

    return {
      hrName,
      sourced,
      connected,
      interviews: interviewsCount,
      attended,
      selected,
      joined,
      conversionRate
    };
  });

  return rows.sort((a, b) => b.joined - a.joined || b.selected - a.selected || b.interviews - a.interviews || b.sourced - a.sourced);
}

/**
 * Computes complete DashboardMetrics from in-memory CRM collections (no duplicate Firestore fetch).
 */
export function computeDashboardMetricsFromCollections(
  candidates: Candidate[],
  interviews: InterviewItem[],
  joinings: JoiningRecord[],
  clients: Client[],
  hrs: HRRecord[] = [],
  users: RBACUser[] = [],
  referenceNow: Date = new Date()
): DashboardMetrics {
  const safeCands = (candidates || []).filter((c) => c && !isTestCandidate(c));
  const normInterviews = buildNormalizedInterviews(interviews, safeCands, referenceNow);
  const enrichedJoinings = (joinings || []).map((j) => enrichJoiningRecord(j, clients, referenceNow));
  const billing = computeBillingSummary(enrichedJoinings);

  const sourced = safeCands.length;
  const connected = safeCands.filter((c) => c['Connect Status'] === 'Connect').length;
  const interested = safeCands.filter(
    (c) => c['Calling Disposition'] === 'Interested' || c['Sub-Disposition'] === 'Interview Schedule'
  ).length;
  const interviewScheduled = Math.max(
    safeCands.filter(
      (c) =>
        (c['Interview Date'] && c['Interview Date'] !== '-') ||
        c['Pipeline Stage'] === 'Interview Scheduled' ||
        c['Sub-Disposition'] === 'Interview Schedule'
    ).length,
    normInterviews.length
  );
  const interviewAttended = Math.max(
    safeCands.filter((c) => c['Interview Status'] === 'Attended' || c['Pipeline Stage'] === 'Interview Attended').length,
    normInterviews.filter((i) => String(i.interviewStatus || '').toLowerCase() === 'attended').length
  );
  const selected = Math.max(
    safeCands.filter((c) => c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined').length,
    enrichedJoinings.length
  );
  const joined = Math.max(
    safeCands.filter((c) => c['Joining Status'] === 'Joined').length,
    enrichedJoinings.length
  );

  const recruiterNames = getActiveRecruiterNames(hrs, users, safeCands);
  const leaderboard = computeRecruiterScorecards(recruiterNames, safeCands, normInterviews, enrichedJoinings);

  const POSITIVE_STATUSES = new Set([
    'interview schedule', 'interview scheduled', 'interview attended', 'interested',
    'call back', 'callback', 'connected', 'shortlisted', 'selected', 'joined', 'none', '-'
  ]);
  const dropReasonsMap: Record<string, number> = {};
  safeCands.forEach((c) => {
    const stage = c['Pipeline Stage'] || '';
    const disp = c['Calling Disposition'] || '';
    const status = c['Interview Status'] || '';
    const subDisp = (c['Sub-Disposition'] || '').trim();
    const isDrop =
      stage === 'Rejected' ||
      stage === 'Dropped / Not Joined' ||
      stage === 'Not Interested / Closed' ||
      stage === 'Interview No Show' ||
      disp === 'Not Interested' ||
      disp === 'Not Reachable' ||
      status === 'Drop After Lineup' ||
      c['Selection Status'] === 'Rejected';
    if (isDrop) {
      let reason = 'Other';
      if (subDisp && !POSITIVE_STATUSES.has(subDisp.toLowerCase())) reason = subDisp;
      else if (stage === 'Interview No Show' || status === 'No Show') reason = 'Interview No Show';
      else if (status === 'Drop After Lineup') reason = 'Drop After Lineup';
      else if (c['Selection Status'] === 'Rejected') reason = 'Rejected by Client';
      else if (disp === 'Not Reachable') reason = 'Not Reachable';
      else if (disp === 'Not Interested') reason = 'Not Interested';
      else if (stage === 'Dropped / Not Joined') reason = 'Dropped Before Joining';
      dropReasonsMap[reason] = (dropReasonsMap[reason] || 0) + 1;
    }
  });
  const dropReasons = Object.keys(dropReasonsMap)
    .map((reason) => ({ reason, count: dropReasonsMap[reason] }))
    .sort((a, b) => b.count - a.count);

  const clientMap: Record<string, number> = {};
  safeCands.forEach((c) => {
    const cl = c['Client Name'] || 'Unassigned';
    clientMap[cl] = (clientMap[cl] || 0) + 1;
  });
  const clientBreakdown = Object.keys(clientMap)
    .map((client) => ({ client, count: clientMap[client] }))
    .sort((a, b) => b.count - a.count);

  const sourceMap: Record<string, number> = {};
  safeCands.forEach((c) => {
    const src = c['Source'] || 'Direct';
    sourceMap[src] = (sourceMap[src] || 0) + 1;
  });
  const sourceBreakdown = Object.keys(sourceMap)
    .map((source) => ({ source, count: sourceMap[source] }))
    .sort((a, b) => b.count - a.count);

  return {
    funnel: {
      sourced,
      connected,
      interested,
      interviewScheduled,
      interviewAttended,
      selected,
      joined
    },
    conversionRates: {
      sourcedToConnected: sourced ? Math.round((connected / sourced) * 1000) / 10 : 0,
      connectedToInterested: connected ? Math.round((interested / connected) * 1000) / 10 : 0,
      interestedToInterview: interested ? Math.round((interviewScheduled / interested) * 1000) / 10 : 0,
      interviewToAttended: interviewScheduled ? Math.round((interviewAttended / interviewScheduled) * 1000) / 10 : 0,
      attendedToSelected: interviewAttended ? Math.round((selected / interviewAttended) * 1000) / 10 : 0,
      selectedToJoined: selected ? Math.round((joined / selected) * 1000) / 10 : 0,
      overallConversion: sourced ? Math.round((joined / sourced) * 1000) / 10 : 0
    },
    quickStats: {
      totalCandidates: sourced,
      callsToday: connected,
      interviewsToday: normInterviews.filter((i) => i.timeBucket === 'Today').length,
      interviewsThisWeek: normInterviews.filter((i) => i.timeBucket === 'This Week').length,
      selectionsThisMonth: selected,
      joiningsThisMonth: joined,
      totalRevenue: billing.totalInvoiced,
      pendingInvoiceAmount: billing.invoicedPending,
      receivedRevenue: billing.realizedPaid
    },
    leaderboard,
    dropReasons,
    clientBreakdown,
    sourceBreakdown,
    totalSourced: sourced,
    connected,
    linedUp: interviewScheduled,
    attended: interviewAttended,
    selected,
    joined,
    interviewsToday: normInterviews.filter((i) => i.timeBucket === 'Today').length,
    interviewsTomorrow: normInterviews.filter((i) => i.timeBucket === 'Tomorrow').length,
    interviewsThisWeek: normInterviews.filter((i) => i.timeBucket === 'This Week').length,
    overdueFollowups: normInterviews.filter((i) => i.isOverdue).length,
    pendingLeads: 0,
    totalRevenue: billing.totalInvoiced,
    pendingRevenue: billing.invoicedPending,
    activeGuarantees: billing.activeGuarantees
  };
}
