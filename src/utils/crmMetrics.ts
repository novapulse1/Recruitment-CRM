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
  RBACUser,
  User
} from '../types/index.ts';
import { CONNECT_STATUS, ROLE_SYNONYM_MAP } from '../config.ts';
import {
  addDaysIST,
  calcRate,
  calculateInterviewTimeBucket,
  formatDateIST,
  formatExperienceDisplay,
  formatOpeningSalaryDisplay,
  formatRoleDisplay,
  getDaysDifference,
  getReplacementMetrics,
  getTodayIST,
  isInterviewInThisWeekIST,
  isInterviewOverdue,
  isSoftDeletedRecord,
  matchesMonthFilter,
  normalizeConnectStatus,
  normalizeOpeningPriority,
  normalizeOpeningStatus,
  normalizePersonName,
  parseCurrency,
  parseDateIST,
  parseExperienceRangeFromText,
  parsePaymentTermsDays,
  parseReplacementGuaranteeDays,
  parseSalaryRangeFromText,
  shouldAutoConnectCandidate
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

const TEST_NAME_PATTERNS = [/^anshu\s+test$/i, /^smoke\s+test$/i, /\btest\s+candidate\b/i];

export function isTestCandidate(cand: Partial<Candidate> | null | undefined): boolean {
  if (!cand) return false;
  if (cand.isTest === true || String(cand.isTest).toLowerCase() === 'true') return true;
  if (cand.is_test === true || String(cand.is_test).toLowerCase() === 'true') return true;
  const name = String(cand['Candidate Name'] || '').trim();
  if (name && TEST_NAME_PATTERNS.some((rx) => rx.test(name))) return true;
  return false;
}

export function isActiveCandidate(cand: Partial<Candidate> | null | undefined): boolean {
  if (!cand) return false;
  return !isTestCandidate(cand) && !isSoftDeletedRecord(cand);
}

/**
 * Maps role synonyms (e.g. "telecaller", "mis", "hr") to canonical roles,
 * optionally matching against the workspace's active dropdown/opening role options.
 */
export function normalizeRoleWithSynonyms(
  rawRole: string | null | undefined,
  allowedRoles: string[] = []
): string {
  const cleaned = String(rawRole || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  const lower = cleaned.toLowerCase();
  const mappedSynonym = ROLE_SYNONYM_MAP[lower] || cleaned;

  if (allowedRoles.length > 0) {
    const exactTarget = allowedRoles.find((r) => r.trim().toLowerCase() === mappedSynonym.toLowerCase());
    if (exactTarget) return exactTarget;
    const rawTarget = allowedRoles.find((r) => r.trim().toLowerCase() === lower);
    if (rawTarget) return rawTarget;
  }

  return mappedSynonym;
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
    city: raw.city || raw['City'] || raw['Job Location (City)'] || '',
    area: raw.area || raw['Area'] || raw['Area / Locality'] || '',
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
 * Finds matching Opening for a JoiningRecord by explicit openingId or normalized Client + Role.
 */
export function findMatchingOpening(openings: Opening[] = [], joining: Partial<JoiningRecord>): Opening | undefined {
  const safeOpenings = (openings || []).map(normalizeOpeningRecord);
  const targetOpeningId = String(joining.openingId || (joining as any)['Opening ID'] || '').trim().toUpperCase();
  if (targetOpeningId) {
    const byId = safeOpenings.find((o) => String(o['Opening ID'] || '').trim().toUpperCase() === targetOpeningId);
    if (byId) return byId;
  }

  const targetClient = String(joining.clientName || '').trim().toLowerCase();
  const targetRole = normalizeRoleWithSynonyms(joining.designation || '').toLowerCase();
  if (!targetClient || !targetRole) return undefined;

  return safeOpenings.find((o) => {
    const cMatch =
      (joining.clientId && o.clientId && joining.clientId === o.clientId) ||
      String(o['Client Name'] || '').trim().toLowerCase() === targetClient;
    if (!cMatch) return false;
    return normalizeRoleWithSynonyms(o['Position / Role'] || '').toLowerCase() === targetRole;
  });
}

/**
 * Shared Invoice & GST calculation used across Dashboard, Reports, and Joinings & Billing.
 * Prefers Opening Commercials when linked, then Client Master terms, then Joining record terms.
 * Never returns NaN.
 */
export function calculateInvoice(
  joining: Partial<JoiningRecord>,
  client?: Partial<Client> | null,
  opening?: Partial<Opening> | null
): InvoiceBreakdown {
  const normalizedClient = client ? normalizeClientRecord(client) : null;
  const normalizedOpening = opening ? normalizeOpeningRecord(opening) : null;

  const openingFeeVal = parseCurrency(normalizedOpening?.feeValue);
  const openingHasOneMonth =
    String(normalizedOpening?.feeType || '').toLowerCase().includes('one month') ||
    String(joining?.feeType || '').toLowerCase().includes('one month');

  const clientFeeVal = parseCurrency(normalizedClient?.feeValue);
  const joiningFeeVal = parseCurrency(joining?.feeValue);
  const fallbackInvoiceAmt = parseCurrency(joining?.invoiceAmount);

  const useOpeningTerms =
    normalizedOpening !== null &&
    (openingHasOneMonth || (openingFeeVal !== null && openingFeeVal > 0));
  const useClientTerms = !useOpeningTerms && clientFeeVal !== null && clientFeeVal > 0;

  const feeType =
    (useOpeningTerms ? normalizedOpening?.feeType : useClientTerms ? normalizedClient?.feeType : joining?.feeType) ||
    'Fixed';
  const feeValue = useOpeningTerms ? openingFeeVal : useClientTerms ? clientFeeVal : joiningFeeVal;
  const gstPercent =
    parseCurrency(normalizedClient?.gstPercent) ??
    parseCurrency((joining as any)?.gstPercent) ??
    18;

  const feeLower = String(feeType).toLowerCase();
  const isOneMonth = feeLower.includes('one month');
  const isPercentage = !isOneMonth && (feeLower.includes('percent') || feeLower.includes('%'));

  let baseAmount: number | null = null;

  if (isOneMonth) {
    const annualCtc = parseCurrency(joining?.annualCtc);
    const monthlySal =
      parseCurrency(joining?.monthlySalary) ??
      (annualCtc !== null && annualCtc > 0 ? Math.round(annualCtc / 12) : null) ??
      parseCurrency(normalizedOpening?.salaryMax ?? normalizedOpening?.salaryMin) ??
      feeValue;
    if (monthlySal !== null && monthlySal > 0) {
      baseAmount = Math.round(monthlySal);
    }
  } else if (feeValue !== null && feeValue > 0) {
    if (isPercentage) {
      const annualCtc = parseCurrency(joining?.annualCtc);
      if (annualCtc !== null && annualCtc > 0) {
        baseAmount = Math.round((annualCtc * feeValue) / 100);
      }
    } else {
      baseAmount = Math.round(feeValue);
    }
  } else if (fallbackInvoiceAmt !== null && fallbackInvoiceAmt > 0) {
    baseAmount = Math.round(fallbackInvoiceAmt);
  }

  const feeModelLabel = isOneMonth
    ? baseAmount !== null
      ? `One Month Salary (₹ ${baseAmount.toLocaleString('en-IN')})`
      : 'One Month Salary'
    : feeValue !== null && feeValue > 0
    ? isPercentage
      ? `${feeValue}% of CTC`
      : `Fixed ₹ ${Math.round(feeValue).toLocaleString('en-IN')}`
    : fallbackInvoiceAmt !== null && fallbackInvoiceAmt > 0
    ? `Fixed ₹ ${Math.round(fallbackInvoiceAmt).toLocaleString('en-IN')}`
    : 'Fee not set';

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
  referenceNow: Date = new Date(),
  openings: Opening[] = []
): EnrichedJoining {
  const client = findMatchingClient(clients, (joining as any).clientId, joining.clientName);
  const opening = findMatchingOpening(openings, joining);
  const invoice = calculateInvoice(joining, client, opening);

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

  // Replacement period: Opening replacementGuarantee -> client.replacementPeriodDays -> joining.replacementPeriodDays -> 90
  const openingRepDays = parseReplacementGuaranteeDays(opening?.replacementGuarantee);
  const clientRepDays = parseCurrency(client?.replacementPeriodDays);
  const effectiveRepDays =
    openingRepDays !== null
      ? openingRepDays
      : clientRepDays !== null && clientRepDays > 0
      ? clientRepDays
      : parseCurrency((joining as any).replacementPeriodDays) ?? 90;

  // If neither opening nor client sets replacement period and joining.replacementEnds is present, honor stored end date
  let repDaysForCalc = effectiveRepDays;
  if (openingRepDays === null && (clientRepDays === null || clientRepDays <= 0) && joiningDate && joining.replacementEnds) {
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

  // Invoice Due Date: Opening paymentTerms -> client.invoiceAfterDays -> stored due date -> +30
  const openingInvDays = parsePaymentTermsDays(opening?.paymentTerms, opening?.paymentTermsCustomDays);
  const clientInvDays = parseCurrency(client?.invoiceAfterDays);
  let dueDateObj: Date | null = null;
  if (joiningDate && openingInvDays !== null && openingInvDays >= 0) {
    dueDateObj = addDaysIST(joiningDate, openingInvDays);
  } else if (joiningDate && clientInvDays !== null && clientInvDays >= 0) {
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
 * Builds canonical deduplicated interviews joined with Candidate Master and Openings
 * (resolving client: interview -> candidate -> opening -> 'Client not set').
 */
export function buildNormalizedInterviews(
  interviews: InterviewItem[],
  candidates: Candidate[],
  referenceNow: Date = new Date(),
  openings: Opening[] = []
): NormalizedInterview[] {
  const candMap = new Map<string, Candidate>();
  (candidates || []).forEach((c) => {
    const cid = String(c?.['Candidate ID'] || '').trim().toUpperCase();
    if (c && cid && isActiveCandidate(c)) {
      candMap.set(cid, c);
    }
  });

  const openingById = new Map<string, Opening>();
  const openingByRole = new Map<string, Opening>();
  (openings || []).forEach((op) => {
    if (!op) return;
    const oid = String(op['Opening ID'] || '').trim().toUpperCase();
    if (oid) openingById.set(oid, op);
    const roleKey = String(op['Position / Role'] || '').trim().toLowerCase();
    if (roleKey && !openingByRole.has(roleKey) && op['Client Name']) {
      openingByRole.set(roleKey, op);
    }
  });

  const grouped = new Map<string, InterviewItem[]>();
  (interviews || []).forEach((item) => {
    if (!item || isSoftDeletedRecord(item)) return;
    const rawId = String(item.candidateId || (item as any)['Candidate ID'] || '').trim();
    if (!rawId) return;
    const normKey = rawId.toUpperCase();
    const cand = candMap.get(normKey);
    if (cand && !isActiveCandidate(cand)) return;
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
    if (!c || !isActiveCandidate(c)) return;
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
          designation: formatRoleDisplay(c['Designation Applied']),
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

    const rawLatestRole = String(latest.designation || (latest as any)['Designation Applied'] || (latest as any)['Position / Role'] || '').trim();
    const cleanLatestRole = formatRoleDisplay(rawLatestRole);
    const cleanCandRole = formatRoleDisplay(cand?.['Designation Applied']);
    const effectiveDesignation =
      (cleanLatestRole !== '-' ? cleanLatestRole : '') ||
      cleanCandRole ||
      '-';

    const linkedOpeningId = String((latest as any).openingId || cand?.openingId || '').trim().toUpperCase();
    const matchedOpening =
      (linkedOpeningId ? openingById.get(linkedOpeningId) : undefined) ||
      (effectiveDesignation !== '-' ? openingByRole.get(effectiveDesignation.toLowerCase()) : undefined);

    const rawLatestClient = String(latest.clientName || (latest as any)['Client Name'] || '').trim();
    const cleanLatestClient = rawLatestClient && rawLatestClient !== '-' && rawLatestClient !== 'Client not set' ? rawLatestClient : '';
    const cleanCandClient = String(cand?.['Client Name'] || '').trim();
    const cleanCandValidClient = cleanCandClient && cleanCandClient !== '-' && cleanCandClient !== 'Client not set' ? cleanCandClient : '';
    const cleanOpeningClient = String(matchedOpening?.['Client Name'] || '').trim();
    const effectiveClient = cleanLatestClient || cleanCandValidClient || cleanOpeningClient || 'Client not set';

    const rawLatestMobile = String(latest.mobile || (latest as any)['Mobile Number'] || '').trim();
    const effectiveMobile =
      (rawLatestMobile && rawLatestMobile !== '-' ? rawLatestMobile : '') ||
      String(cand?.['Mobile Number'] || '').trim() ||
      '';

    // Always credit interviews to candidate's current Assigned HR first (falls back to interview doc)
    const rawCandHR = String(cand?.['Assigned HR'] || '').trim();
    const cleanCandHR = rawCandHR && rawCandHR !== '-' && rawCandHR.toLowerCase() !== 'unassigned' ? rawCandHR : '';
    const rawLatestHR = String(latest.assignedHR || (latest as any)['Assigned HR'] || '').trim();
    const cleanLatestHR = rawLatestHR && rawLatestHR !== '-' && rawLatestHR.toLowerCase() !== 'unassigned' ? rawLatestHR : '';
    const effectiveHR = cleanCandHR || cleanLatestHR || 'Unassigned';

    const effectiveHREmail = cand?.['HR Email'] || latest.hrEmail || '';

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
    // Initial booking = 0 reschedules; increments only on actual reschedules
    const attemptCount = rescheduleCount;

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
      rescheduleFlag: rescheduleCount >= 2 ? 'HIGH RESCHEDULE' : latest.rescheduleFlag,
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
  const safeCandidates = (candidates || []).filter((c) => isActiveCandidate(c));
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
      (op) => normalizeOpeningStatus(op.Status) === 'open'
    ).length;

    const clientCands = safeCandidates.filter((c) =>
      matchesClient(cl, c.clientId, c['Client Name'] || (c as any).clientName)
    );
    const clientInterviews = normInterviews.filter((i) =>
      matchesClient(cl, i.clientId, i.clientName)
    );
    const clientPlacements = safeJoinings.filter((j) =>
      matchesClient(cl, j.clientId, j.clientName)
    );

    const resolveCandStage = (c: Candidate) =>
      String(c['Pipeline Stage'] || (c as any).pipelineStage || (c as any).stage || '')
        .trim()
        .toLowerCase();

    // Union by candidate ID so joined/interview records are counted toward Selected & Lined Up
    const joinedIds = new Set<string>();
    clientPlacements.forEach((j, idx) => {
      joinedIds.add(String(j.candidateId || `join-${idx}`).trim());
    });
    clientCands.forEach((c) => {
      const stageLower = resolveCandStage(c);
      if (c['Joining Status'] === 'Joined' || stageLower === 'joined') {
        joinedIds.add(String(c['Candidate ID']).trim());
      }
    });

    const selectedIds = new Set<string>(joinedIds);
    clientCands.forEach((c) => {
      const stageLower = resolveCandStage(c);
      if (
        c['Selection Status'] === 'Selected' ||
        c['Joining Status'] === 'Joined' ||
        stageLower.startsWith('selected') ||
        stageLower === 'offered'
      ) {
        selectedIds.add(String(c['Candidate ID']).trim());
      }
    });

    const linedUpIds = new Set<string>(selectedIds);
    clientInterviews.forEach((i) => {
      linedUpIds.add(String(i.candidateId).trim());
    });
    clientCands.forEach((c) => {
      const stageLower = resolveCandStage(c);
      if (
        (c['Interview Date'] && c['Interview Date'] !== '-') ||
        stageLower === 'interview scheduled' ||
        stageLower === 'interview attended' ||
        stageLower === 'lined up' ||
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
  const safeCands = (candidates || []).filter((c) => isActiveCandidate(c));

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
        'Assigned Candidate Count': liveCount
      };
    });
  }
  return result.map((hr) => ({
    ...hr,
    'Assigned Candidate Count': parseCurrency(hr['Assigned Candidate Count']) ?? 0
  }));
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

export interface ResolvedRecruiter {
  hrName: string;
  hrEmail: string;
  uid?: string;
}

/**
 * Returns active recruiters (from RBAC users + HR Registry) that have both a name and valid email,
 * deduplicated by lowercase email.
 */
export function getAssignableRecruiters(
  hrs: HRRecord[] = [],
  users: Array<Partial<RBACUser> & { uid?: string; name?: string; email?: string; role?: string }> = []
): ResolvedRecruiter[] {
  const byEmail = new Map<string, ResolvedRecruiter>();

  const register = (rawName?: string, rawEmail?: string, isActive: boolean = true, uid?: string) => {
    if (!isActive) return;
    const email = String(rawEmail || '').trim().toLowerCase();
    const cleaned = normalizePersonName(String(rawName || '').replace(/\s*\(Recruiter\)\s*/i, '').trim());
    if (!email || !cleaned) return;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, { hrName: cleaned, hrEmail: email, ...(uid ? { uid } : {}) });
    } else if (!existing.uid && uid) {
      byEmail.set(email, { ...existing, uid });
    }
  };

  // Prefer RBAC users list first so UID + active RBAC status take priority
  (users || []).forEach((u) => {
    if (!u) return;
    const isRecruiter = u.role === 'HR_RECRUITER' || u.role === 'HR';
    const active = String(u.status || 'Active').toLowerCase() === 'active';
    if (isRecruiter) {
      register(u.name, u.email, active, u.uid);
    }
  });

  // Merge HR Registry entries so newly added/active HRs always resolve too
  deduplicateHRRecords(hrs).forEach((hr) => {
    const active = String(hr['Active Status'] || 'Active').toLowerCase() === 'active';
    register(hr['HR Name'], hr['HR Email'], active);
  });

  return Array.from(byEmail.values()).sort((a, b) => a.hrName.localeCompare(b.hrName));
}

/**
 * Resolves a recruiter's canonical name, email, and optional UID from RBAC users and HR Registry.
 * Returns null if the HR or email cannot be resolved cleanly (no hardcoded fallbacks).
 */
export function resolveRecruiterByNameOrEmail(
  target: string,
  hrs: HRRecord[] = [],
  users: Array<Partial<RBACUser> & { uid?: string; name?: string; email?: string; role?: string }> = []
): ResolvedRecruiter | null {
  const raw = String(target || '').trim();
  if (!raw) return null;

  const targetLower = raw.toLowerCase();
  const targetNormName = normalizePersonName(raw).toLowerCase();

  // Check all active HR recruiters first, then any matching RBAC user or HR record
  const assignable = getAssignableRecruiters(hrs, users);
  const exactMatch = assignable.find(
    (r) =>
      r.hrEmail === targetLower ||
      r.hrName.toLowerCase() === targetLower ||
      r.hrName.toLowerCase() === targetNormName
  );
  if (exactMatch) return exactMatch;

  // Fallback across all active users (in case manager/admin assigns to another active user account)
  for (const u of users || []) {
    if (!u || String(u.status || 'Active').toLowerCase() === 'inactive') continue;
    const email = String(u.email || '').trim().toLowerCase();
    const name = normalizePersonName(String(u.name || '').replace(/\s*\(Recruiter\)\s*/i, '').trim());
    const userId = String(u.user_id || '').trim().toLowerCase();
    if (!email || !name) continue;
    if (
      email === targetLower ||
      name.toLowerCase() === targetLower ||
      name.toLowerCase() === targetNormName ||
      (userId && userId === targetLower)
    ) {
      return { hrName: name, hrEmail: email, ...(u.uid ? { uid: u.uid } : {}) };
    }
  }

  return null;
}

export interface RecruiterScorecard {
  rank?: number;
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
 * Sorted by Joined (Placements) -> Selected -> Interviews -> Connected -> Sourced, with competition ties.
 */
export function computeRecruiterScorecards(
  recruiterNames: string[],
  candidates: Candidate[],
  interviews: NormalizedInterview[] = [],
  joinings: JoiningRecord[] = []
): RecruiterScorecard[] {
  const safeCands = (candidates || []).filter((c) => isActiveCandidate(c));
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
    const connected = hrCands.filter(
      (c) =>
        normalizeConnectStatus(c['Connect Status']) === CONNECT_STATUS.CONNECT ||
        shouldAutoConnectCandidate(c)
    ).length;
    const interviewHealth = computeInterviewHealth(hrCands, hrInts);
    const interviewsCount = interviewHealth.totalLineups;
    const attended = interviewHealth.attended;
    const selected = Math.max(
      hrCands.filter((c) => c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined').length,
      hrJoins.length
    );
    const joined = Math.max(
      hrCands.filter((c) => c['Joining Status'] === 'Joined').length,
      hrJoins.length
    );
    const conversionRate = sourced ? Math.min(100, Math.round((joined / sourced) * 1000) / 10) : 0;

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

  rows.sort(
    (a, b) =>
      b.joined - a.joined ||
      b.selected - a.selected ||
      b.interviews - a.interviews ||
      b.connected - a.connected ||
      b.sourced - a.sourced ||
      a.hrName.localeCompare(b.hrName)
  );

  return rows.map((row, idx) => {
    if (idx === 0) return { ...row, rank: 1 };
    const prev = rows[idx - 1];
    const tied =
      row.joined === prev.joined &&
      row.selected === prev.selected &&
      row.interviews === prev.interviews &&
      row.connected === prev.connected &&
      row.sourced === prev.sourced;
    const prevRank = (rows[idx - 1] as RecruiterScorecard).rank || idx;
    const rank = tied ? prevRank : idx + 1;
    (row as RecruiterScorecard).rank = rank;
    return { ...row, rank };
  });
}

export interface InterviewHealthSummary {
  totalLineups: number;
  attended: number;
  pending: number;
  dropped: number;
  highRescheduled: NormalizedInterview[];
  attendanceRate: string;
}

/**
 * Single shared selector for Dashboard "Lineups / Scheduled" KPI and
 * "Interview Attendance & Velocity" card.
 * Attended strictly checks `Interview Status === "Attended"` (never inferred from Interview Date or stage).
 */
export function computeInterviewHealth(
  filteredCandidates: Candidate[],
  normalizedInterviews: NormalizedInterview[]
): InterviewHealthSummary {
  const safeCands = (filteredCandidates || []).filter((c) => isActiveCandidate(c));
  const safeInts = normalizedInterviews || [];

  const lineupMap = new Map<
    string,
    { status: string; pipelineStage: string }
  >();

  safeCands.forEach((c) => {
    const id = String(c['Candidate ID'] || '').trim().toUpperCase();
    if (!id) return;
    const hasLineup =
      Boolean(c['Interview Date'] && c['Interview Date'] !== '-') ||
      c['Pipeline Stage'] === 'Interview Scheduled' ||
      c['Sub-Disposition'] === 'Interview Schedule' ||
      String(c['Interview Status'] || '').trim().toLowerCase() === 'attended';
    if (hasLineup) {
      lineupMap.set(id, {
        status: String(c['Interview Status'] || '').trim(),
        pipelineStage: String(c['Pipeline Stage'] || '').trim()
      });
    }
  });

  safeInts.forEach((item) => {
    const id = String(item.candidateId || '').trim().toUpperCase();
    if (!id) return;
    const prev = lineupMap.get(id);
    const itemStatus = String(item.interviewStatus || '').trim();
    const resolvedStatus =
      prev && prev.status && prev.status.toLowerCase() !== 'pending' && (!itemStatus || itemStatus.toLowerCase() === 'pending')
        ? prev.status
        : itemStatus || prev?.status || 'Pending';
    lineupMap.set(id, {
      status: resolvedStatus,
      pipelineStage: prev?.pipelineStage || ''
    });
  });

  let attended = 0;
  let pending = 0;
  let dropped = 0;

  lineupMap.forEach(({ status, pipelineStage }) => {
    const stLower = status.toLowerCase();
    if (stLower === 'attended') {
      attended++;
    } else if (
      stLower === 'drop after lineup' ||
      stLower === 'no show' ||
      pipelineStage === 'Interview No Show' ||
      pipelineStage === 'Dropped / Not Joined'
    ) {
      dropped++;
    } else {
      pending++;
    }
  });

  const totalLineups = lineupMap.size;
  const highRescheduled = safeInts.filter((i) => (i.rescheduleCount || 0) >= 2);
  const attendanceRate = calcRate(attended, totalLineups, true);

  return {
    totalLineups,
    attended,
    pending,
    dropped,
    highRescheduled,
    attendanceRate
  };
}

export interface DashboardAnalyticsInput {
  candidates: Candidate[];
  interviews: InterviewItem[];
  joinings: JoiningRecord[];
  clients: Client[];
  openings?: Opening[];
  hrs?: HRRecord[];
  users?: Array<Partial<RBACUser> & { name?: string; email?: string; role?: string }>;
  currentUser?: Pick<User, 'role' | 'email' | 'teamRecruiterEmails'> | null;
  filters?: {
    hr?: string;
    client?: string;
    month?: string;
  };
  referenceNow?: Date;
}

/**
 * Pure dashboard computation enforcing the same cohort and same filters
 * across Funnel, Overall Conversion (capped 100%, '—' on 0), Interview Health, and Billing.
 */
export function computeDashboardAnalytics(input: DashboardAnalyticsInput) {
  const {
    candidates = [],
    interviews = [],
    joinings = [],
    clients = [],
    openings = [],
    hrs = [],
    users = [],
    currentUser = null,
    filters = {},
    referenceNow = new Date()
  } = input;

  const filterHR = (filters.hr || '').trim().toLowerCase();
  const filterClient = (filters.client || '').trim().toLowerCase();
  const filterMonth = filters.month || 'All';

  const getStageLower = (c: Candidate) =>
    String(c['Pipeline Stage'] || (c as any).pipelineStage || (c as any).stage || '')
      .trim()
      .toLowerCase();

  const filteredCandidates = (candidates || []).filter((c) => {
    if (!isActiveCandidate(c)) return false;
    if (
      (currentUser?.role === 'HR' || currentUser?.role === 'HR_RECRUITER') &&
      String(c['HR Email'] || '').trim().toLowerCase() !== String(currentUser.email || '').trim().toLowerCase()
    ) {
      return false;
    }
    if (currentUser?.role === 'RECRUITMENT_MANAGER') {
      const team = (currentUser.teamRecruiterEmails || []).map((e) => e.trim().toLowerCase());
      const cEmail = String(c['HR Email'] || '').trim().toLowerCase();
      if (!team.includes(cEmail) && cEmail !== String(currentUser.email || '').trim().toLowerCase()) {
        return false;
      }
    }
    if (filterHR && String(c['Assigned HR'] || '').trim().toLowerCase() !== filterHR) return false;
    if (filterClient && String(c['Client Name'] || (c as any).clientName || '').trim().toLowerCase() !== filterClient) return false;
    if (!matchesMonthFilter(c, filterMonth)) return false;
    return true;
  });

  const allNormalizedInterviews = buildNormalizedInterviews(interviews, filteredCandidates, referenceNow, openings);
  const filteredInterviews = allNormalizedInterviews.filter((i) => {
    if (filterHR && String(i.assignedHR || '').trim().toLowerCase() !== filterHR) return false;
    if (filterClient && String(i.clientName || '').trim().toLowerCase() !== filterClient) return false;
    if (filterMonth && filterMonth !== 'All' && !matchesMonthFilter(i, filterMonth)) return false;
    return true;
  });

  const filteredJoinings = (joinings || []).filter((j) => {
    if (!j || isSoftDeletedRecord(j)) return false;
    if (filterHR && String(j.assignedHR || '').trim().toLowerCase() !== filterHR) return false;
    if (filterClient && String(j.clientName || '').trim().toLowerCase() !== filterClient) return false;
    if (filterMonth && filterMonth !== 'All' && !matchesMonthFilter(j, filterMonth)) return false;
    return true;
  });

  const interviewHealth = computeInterviewHealth(filteredCandidates, filteredInterviews);

  const sourced = filteredCandidates.length;
  const interviewScheduled = interviewHealth.totalLineups;
  const interviewAttended = Math.min(interviewHealth.attended, interviewScheduled);
  const interested = Math.min(
    sourced,
    Math.max(
      filteredCandidates.filter((c) => {
        const st = getStageLower(c);
        return (
          c['Calling Disposition'] === 'Interested' ||
          c['Sub-Disposition'] === 'Interview Schedule' ||
          st === 'interested' ||
          st.includes('interview') ||
          st === 'lined up' ||
          st.startsWith('selected') ||
          st === 'joined'
        );
      }).length,
      interviewScheduled
    )
  );
  const connected = Math.min(
    sourced,
    Math.max(
      filteredCandidates.filter(
        (c) =>
          normalizeConnectStatus(c['Connect Status']) === CONNECT_STATUS.CONNECT ||
          shouldAutoConnectCandidate(c)
      ).length,
      interested
    )
  );

  const cohortCandidateIds = new Set(
    filteredCandidates.map((c) => String(c['Candidate ID'] || '').trim().toUpperCase()).filter(Boolean)
  );
  const cohortJoinedIds = new Set<string>();
  const allJoinedIds = new Set<string>();

  filteredCandidates.forEach((c) => {
    const cid = String(c['Candidate ID'] || '').trim().toUpperCase();
    if (cid && c['Joining Status'] === 'Joined') {
      cohortJoinedIds.add(cid);
      allJoinedIds.add(cid);
    }
  });
  filteredJoinings.forEach((j, idx) => {
    const cid = String(j.candidateId || '').trim().toUpperCase();
    if (cid) {
      allJoinedIds.add(cid);
      if (cohortCandidateIds.has(cid)) cohortJoinedIds.add(cid);
    } else {
      allJoinedIds.add(`JOIN-${idx}`);
    }
  });

  const cohortSelectedIds = new Set<string>(cohortJoinedIds);
  const allSelectedIds = new Set<string>(allJoinedIds);
  filteredCandidates.forEach((c) => {
    const cid = String(c['Candidate ID'] || '').trim().toUpperCase();
    if (cid && (c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined')) {
      cohortSelectedIds.add(cid);
      allSelectedIds.add(cid);
    }
  });

  const cohortJoined = cohortJoinedIds.size;
  const joined = allJoinedIds.size;
  const selected = allSelectedIds.size;
  const overallConversion = calcRate(cohortJoined, sourced, true);

  const enrichedJoinings = filteredJoinings.map((j) => enrichJoiningRecord(j, clients, referenceNow, openings));
  const billingSummary = computeBillingSummary(enrichedJoinings);

  const selectedPendingCandidates = filteredCandidates.filter(
    (c) =>
      (c['Selection Status'] === 'Selected' || c['Pipeline Stage'] === 'Selected – Joining Pending') &&
      c['Joining Status'] !== 'Joined'
  );
  const projectedSelected = selectedPendingCandidates.length * 25000;

  const allHrNames = getActiveRecruiterNames(hrs, users, filteredCandidates);
  const scopedHrNames = filterHR
    ? allHrNames.filter((n) => n.trim().toLowerCase() === filterHR)
    : allHrNames;
  const rawLeaderboard = computeRecruiterScorecards(
    scopedHrNames,
    filteredCandidates,
    filteredInterviews,
    filteredJoinings
  );
  const leaderboard =
    filterClient || (filterMonth && filterMonth !== 'All')
      ? rawLeaderboard.filter((r) => r.sourced > 0 || r.interviews > 0 || r.selected > 0 || r.joined > 0)
      : rawLeaderboard;

  return {
    filteredCandidates,
    filteredInterviews,
    filteredJoinings,
    interviewHealth,
    funnel: {
      sourced,
      connected,
      interested,
      interviewScheduled: interviewHealth.totalLineups,
      interviewAttended: interviewHealth.attended,
      selected,
      joined,
      cohortJoined
    },
    overallConversion,
    commercialHealth: {
      totalInvoiced: billingSummary.totalInvoiced,
      paidRevenue: billingSummary.realizedPaid,
      pendingDue: billingSummary.invoicedPending,
      notRaised: billingSummary.notRaised,
      notRaisedCount: billingSummary.notRaisedCount,
      projectedSelected,
      totalPipelinePotential: billingSummary.totalInvoiced + projectedSelected,
      dueSoonCount: billingSummary.dueSoonCount,
      overdueCount: billingSummary.overdueCount
    },
    leaderboard
  };
}

export interface DataIntegrityReport {
  candidateDropAlert: {
    triggered: boolean;
    previousCount: number;
    currentCount: number;
    dropPercent: number;
  } | null;
  orphanInterviews: InterviewItem[];
  orphanJoinings: JoiningRecord[];
  totalOrphans: number;
}

/**
 * Checks collection health against lastKnownCounts (> 20% drop warning)
 * and identifies interviews/joinings referencing non-existent or soft-deleted candidate IDs.
 */
export function detectDataIntegrityIssues(params: {
  currentCandidateCount: number;
  lastKnownCandidateCount?: number | null;
  candidates: Candidate[];
  interviews: InterviewItem[];
  joinings: JoiningRecord[];
  dropThresholdPercent?: number;
}): DataIntegrityReport {
  const {
    currentCandidateCount,
    lastKnownCandidateCount,
    candidates = [],
    interviews = [],
    joinings = [],
    dropThresholdPercent = 20
  } = params;

  let candidateDropAlert: DataIntegrityReport['candidateDropAlert'] = null;
  if (
    typeof lastKnownCandidateCount === 'number' &&
    lastKnownCandidateCount > 0 &&
    currentCandidateCount < lastKnownCandidateCount * (1 - dropThresholdPercent / 100)
  ) {
    const dropPercent = Math.round(((lastKnownCandidateCount - currentCandidateCount) / lastKnownCandidateCount) * 1000) / 10;
    candidateDropAlert = {
      triggered: true,
      previousCount: lastKnownCandidateCount,
      currentCount: currentCandidateCount,
      dropPercent
    };
  }

  const activeCandidateIds = new Set(
    (candidates || [])
      .filter((c) => c && !isSoftDeletedRecord(c))
      .map((c) => String(c['Candidate ID'] || '').trim().toUpperCase())
      .filter(Boolean)
  );

  // Only check orphans if candidates have been loaded cleanly OR collection is confirmed 0 while kids exist
  const orphanInterviews = (interviews || []).filter((i) => {
    if (!i || isSoftDeletedRecord(i)) return false;
    const cid = String(i.candidateId || (i as any)['Candidate ID'] || '').trim().toUpperCase();
    return Boolean(cid) && !activeCandidateIds.has(cid);
  });

  const orphanJoinings = (joinings || []).filter((j) => {
    if (!j || isSoftDeletedRecord(j)) return false;
    const cid = String(j.candidateId || '').trim().toUpperCase();
    return Boolean(cid) && !activeCandidateIds.has(cid);
  });

  return {
    candidateDropAlert,
    orphanInterviews,
    orphanJoinings,
    totalOrphans: orphanInterviews.length + orphanJoinings.length
  };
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
  const safeCands = (candidates || []).filter((c) => isActiveCandidate(c));
  const normInterviews = buildNormalizedInterviews(interviews, safeCands, referenceNow);
  const enrichedJoinings = (joinings || []).map((j) => enrichJoiningRecord(j, clients, referenceNow));
  const billing = computeBillingSummary(enrichedJoinings);

  const interviewHealth = computeInterviewHealth(safeCands, normInterviews);
  const sourced = safeCands.length;
  const connected = safeCands.filter(
    (c) => normalizeConnectStatus(c['Connect Status']) === CONNECT_STATUS.CONNECT
  ).length;
  const interested = safeCands.filter(
    (c) => c['Calling Disposition'] === 'Interested' || c['Sub-Disposition'] === 'Interview Schedule'
  ).length;
  const interviewScheduled = interviewHealth.totalLineups;
  const interviewAttended = interviewHealth.attended;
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
      interviewsThisWeek: normInterviews.filter((i) => isInterviewInThisWeekIST(i.interviewDate, i.isOverdue, referenceNow)).length,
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
    interviewsThisWeek: normInterviews.filter((i) => isInterviewInThisWeekIST(i.interviewDate, i.isOverdue, referenceNow)).length,
    overdueFollowups: normInterviews.filter((i) => i.isOverdue).length,
    pendingLeads: 0,
    totalRevenue: billing.totalInvoiced,
    pendingRevenue: billing.invoicedPending,
    activeGuarantees: billing.activeGuarantees
  };
}

export interface NewRecruiterRBACProfile {
  user_id: string;
  email: string;
  name: string;
  role: 'HR_RECRUITER';
  status: 'Active' | 'Inactive';
  dataScope: string;
  must_change_password: boolean;
  failed_attempts: number;
  locked_until: string;
  last_login: string;
  hrId: string;
}

/**
 * Builds the canonical Firestore `users` payload for an HR Recruiter account.
 */
export function buildRecruiterRBACProfile(params: {
  hrId?: string;
  name?: string;
  email: string;
  activeStatus?: string;
}): NewRecruiterRBACProfile | null {
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (!cleanEmail) return null;

  const hrId = String(params.hrId || '').trim().toUpperCase();
  const cleanName = String(params.name || '').trim() || cleanEmail.split('@')[0];
  const status: 'Active' | 'Inactive' =
    String(params.activeStatus || '').trim().toLowerCase() === 'inactive' ? 'Inactive' : 'Active';

  return {
    user_id: hrId || cleanEmail.split('@')[0],
    email: cleanEmail,
    name: cleanName,
    role: 'HR_RECRUITER',
    status,
    dataScope: `Self Pipeline (${cleanEmail})`,
    must_change_password: true,
    failed_attempts: 0,
    locked_until: '',
    last_login: '',
    hrId
  };
}

/**
 * Computes HR Registry entries that do not yet have a corresponding account in `users` (by lowercase email).
 * Never returns profiles for emails that already exist in `existingUsers`.
 */
export function planMissingRBACAccountsFromHRs(
  hrs: HRRecord[],
  existingUsers: Array<{ email?: string }>
): { toCreate: NewRecruiterRBACProfile[]; skippedExistingCount: number } {
  const existingEmails = new Set(
    (existingUsers || [])
      .map((u) => String(u?.email || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const seenNew = new Set<string>();
  const toCreate: NewRecruiterRBACProfile[] = [];
  let skippedExistingCount = 0;

  for (const hr of hrs || []) {
    const email = String(hr?.['HR Email'] || (hr as any)?.email || '').trim().toLowerCase();
    if (!email) continue;

    if (existingEmails.has(email) || seenNew.has(email)) {
      skippedExistingCount++;
      continue;
    }

    const profile = buildRecruiterRBACProfile({
      hrId: String(hr?.['HR ID'] || (hr as any)?.hrId || ''),
      name: String(hr?.['HR Name'] || (hr as any)?.name || ''),
      email,
      activeStatus: String(hr?.['Active Status'] || (hr as any)?.status || 'Active')
    });

    if (profile) {
      seenNew.add(email);
      toCreate.push(profile);
    }
  }

  return { toCreate, skippedExistingCount };
}

/**
 * Normalizes an Opening document safely without injecting fake defaults (e.g. "Day Shift", "Not disclosed").
 */
export function normalizeOpeningRecord(raw: any): Opening {
  if (!raw) return {} as Opening;
  const openingId = String(raw['Opening ID'] || raw.openingId || raw.id || '').trim();
  const status = normalizeOpeningStatus(raw['Status'] ?? raw.status);
  const role = String(raw['Position / Role'] || raw.role || raw.position || raw.positionRole || '').trim();
  const clientName = String(raw['Client Name'] || raw.clientName || '').trim();
  const clientId = String(raw.clientId || raw['Client ID'] || '').trim();
  const location = String(raw['Job Location (City)'] || raw.location || raw.city || '').trim();
  const area = String(raw.area || raw['Area / Locality'] || raw['Area'] || '').trim();
  const officeAddress = String(raw['Office / Interview Address'] || raw.officeAddress || raw.address || '').trim();

  const rawSkillsArr = Array.isArray(raw.skills)
    ? raw.skills.map((s: any) => String(s || '').trim()).filter(Boolean)
    : [];
  const rawSkillsStr = String(raw['Skills Required'] || raw.skillsRequired || '').trim();
  const skillsArr =
    rawSkillsArr.length > 0
      ? rawSkillsArr
      : rawSkillsStr
      ? rawSkillsStr
          .split(/,|;|\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const skills = skillsArr.length > 0 ? skillsArr.join(', ') : rawSkillsStr;

  const qualification = String(raw['Qualification'] || raw.qualification || '').trim();
  const rawExpStr = String(raw['Experience Required'] || raw.experienceRequired || raw.experience || '').trim();
  const parsedExp = parseExperienceRangeFromText(rawExpStr);
  const experienceMin =
    typeof raw.experienceMin === 'number' && Number.isFinite(raw.experienceMin) && raw.experienceMin >= 0
      ? raw.experienceMin
      : parsedExp.min;
  const experienceMax =
    typeof raw.experienceMax === 'number' && Number.isFinite(raw.experienceMax) && raw.experienceMax >= 0
      ? raw.experienceMax
      : parsedExp.max;
  const experience = formatExperienceDisplay({
    experienceMin,
    experienceMax,
    'Experience Required': rawExpStr
  });

  const rawSalaryText = String(raw['Salary Slab (₹ / month)'] ?? raw.salarySlab ?? raw.salary ?? '').trim();
  const cleanSalaryText =
    rawSalaryText && rawSalaryText !== '-' && rawSalaryText.toLowerCase() !== 'not disclosed' ? rawSalaryText : '';

  const parsedRange = parseSalaryRangeFromText(cleanSalaryText);
  const salaryMin =
    typeof raw.salaryMin === 'number' && Number.isFinite(raw.salaryMin) && raw.salaryMin > 0
      ? raw.salaryMin
      : parsedRange.min;
  const salaryMax =
    typeof raw.salaryMax === 'number' && Number.isFinite(raw.salaryMax) && raw.salaryMax > 0
      ? raw.salaryMax
      : parsedRange.max;
  const salaryNotes = String(raw.salaryNotes ?? raw['Other Details / Perks'] ?? raw.otherDetails ?? '').trim();

  // Migrate unparseable legacy Experience text into notes if not already present
  let notes = String(raw.notes ?? raw.Notes ?? '').trim();
  if (raw.experienceMin === undefined && raw.experienceMax === undefined && parsedExp.unparseableText) {
    const noteLine = `[Migrated Experience Note]: ${parsedExp.unparseableText}`;
    if (!notes.includes(parsedExp.unparseableText)) {
      notes = notes ? `${notes}\n${noteLine}` : noteLine;
    }
  }

  const rawVacancies = raw['No. of Vacancies'] ?? raw.vacancies ?? raw.numberOfVacancies;
  const vacancies =
    rawVacancies !== '' && rawVacancies !== undefined && rawVacancies !== null && !isNaN(Number(rawVacancies))
      ? Math.max(1, Number(rawVacancies))
      : 1;

  const formattedSalarySlab = formatOpeningSalaryDisplay({
    salaryMin,
    salaryMax,
    'Salary Slab (₹ / month)': cleanSalaryText
  });

  const assignMode: 'all_hr' | 'specific' | 'unassigned' =
    raw.assignMode === 'all_hr'
      ? 'all_hr'
      : raw.assignMode === 'specific' && Array.isArray(raw.assignedRecruiters) && raw.assignedRecruiters.length > 0
      ? 'specific'
      : Array.isArray(raw.assignedRecruiters) && raw.assignedRecruiters.length > 0
      ? 'specific'
      : 'unassigned';

  return {
    ...raw,
    'Opening ID': openingId,
    Status: status,
    'Position / Role': role,
    'Client Name': clientName,
    ...(clientId ? { clientId } : {}),
    department: String(raw.department || '').trim(),
    employmentType: String(raw.employmentType || '').trim(),
    hiringType: String(raw.hiringType || '').trim(),
    'Job Location (City)': location,
    area,
    priority: normalizeOpeningPriority(raw.priority),
    targetCloseDate: String(raw.targetCloseDate || '').trim(),
    assignMode,
    assignedRecruiters: Array.isArray(raw.assignedRecruiters) ? raw.assignedRecruiters : [],
    'Office / Interview Address': officeAddress,
    'Skills Required': skills,
    skills: skillsArr,
    Qualification: qualification,
    'Experience Required': experience,
    ...(experienceMin !== null ? { experienceMin } : {}),
    ...(experienceMax !== null ? { experienceMax } : {}),
    languagesRequired: Array.isArray(raw.languagesRequired) ? raw.languagesRequired : [],
    noticePeriodAccepted: String(raw.noticePeriodAccepted || '').trim(),
    mustHaves: Array.isArray(raw.mustHaves) ? raw.mustHaves : [],
    'Salary Slab (₹ / month)': formattedSalarySlab || cleanSalaryText,
    ...(salaryMin !== null ? { salaryMin } : {}),
    ...(salaryMax !== null ? { salaryMax } : {}),
    salaryType: raw.salaryType === 'CTC' ? 'CTC' : raw.salaryType === 'In-hand' ? 'In-hand' : undefined,
    hasIncentives: Boolean(raw.hasIncentives),
    incentiveDetails: String(raw.incentiveDetails || '').trim(),
    benefits: Array.isArray(raw.benefits) ? raw.benefits : [],
    probationPeriod: String(raw.probationPeriod || '').trim(),
    salaryNotes,
    notes,
    'Other Details / Perks': salaryNotes,
    'No. of Vacancies': vacancies,
    'Shift / Timings': String(raw['Shift / Timings'] || raw.shiftTimings || raw.shift || '').trim(),
    'Working Days': String(raw['Working Days'] || raw.workingDays || '').trim(),
    'Interview Mode / Process': String(raw['Interview Mode / Process'] || raw.interviewMode || '').trim(),
    clientContactPerson: String(raw.clientContactPerson || '').trim(),
    clientContactPhone: String(raw.clientContactPhone || '').trim(),
    clientContactEmail: String(raw.clientContactEmail || '').trim(),
    feeType: String(raw.feeType || '').trim(),
    feeValue:
      raw.feeValue !== undefined && raw.feeValue !== null && raw.feeValue !== '' && !isNaN(Number(raw.feeValue))
        ? Number(raw.feeValue)
        : null,
    replacementGuarantee: String(raw.replacementGuarantee || '').trim(),
    paymentTerms: String(raw.paymentTerms || '').trim(),
    paymentTermsCustomDays:
      raw.paymentTermsCustomDays !== undefined &&
      raw.paymentTermsCustomDays !== null &&
      !isNaN(Number(raw.paymentTermsCustomDays))
        ? Number(raw.paymentTermsCustomDays)
        : null,
    jobDescription: String(raw.jobDescription || '').trim(),
    jdFile: raw.jdFile || null,
    'Posted On': raw['Posted On'] || raw.postedOn || '',
    'Last Updated': raw['Last Updated'] || raw.lastUpdated || ''
  };
}

export interface OpeningPipelineSummary {
  openingId: string;
  linedUp: number;
  interviewed: number;
  selected: number;
  joined: number;
  candidates: Candidate[];
}

/**
 * Links active non-test candidates to openings by Opening ID first, falling back to Client + Role match,
 * and computes live pipeline counts (Lined up, Interviewed, Selected, Joined).
 */
export function doesCandidateMatchOpening(candidate: Candidate, opening: Opening): boolean {
  if (!candidate || !opening || !isActiveCandidate(candidate)) return false;

  const candOpeningId = String(candidate['Opening ID'] || candidate.openingId || '').trim().toUpperCase();
  const targetOpeningId = String(opening['Opening ID'] || '').trim().toUpperCase();
  if (candOpeningId && targetOpeningId) {
    return candOpeningId === targetOpeningId;
  }

  // Fallback for legacy candidates linked by Client + Role
  const candClientId = String(candidate.clientId || '').trim();
  const opClientId = String(opening.clientId || '').trim();
  const candClientName = String(candidate['Client Name'] || (candidate as any).clientName || '').trim().toLowerCase();
  const opClientName = String(opening['Client Name'] || '').trim().toLowerCase();

  const clientMatch =
    (candClientId && opClientId && candClientId === opClientId) ||
    Boolean(candClientName && opClientName && candClientName === opClientName);
  if (!clientMatch) return false;

  const candRole = normalizeRoleWithSynonyms(
    String(candidate['Designation Applied'] || (candidate as any).designation || '')
  ).toLowerCase();
  const opRole = normalizeRoleWithSynonyms(String(opening['Position / Role'] || '')).toLowerCase();
  if (!candRole || !opRole) return false;
  return candRole === opRole;
}

export function computeOpeningPipelineCounts(
  openings: Opening[],
  candidates: Candidate[] = [],
  interviews: InterviewItem[] = [],
  joinings: JoiningRecord[] = []
): Record<string, OpeningPipelineSummary> {
  const activeCands = (candidates || []).filter((c) => c && isActiveCandidate(c));
  const attendedInterviewCandIds = new Set<string>();
  const anyInterviewCandIds = new Set<string>();
  (interviews || []).forEach((iv) => {
    if (!iv || isSoftDeletedRecord(iv)) return;
    const cid = String(iv.candidateId || (iv as any)['Candidate ID'] || '').trim().toUpperCase();
    if (!cid) return;
    anyInterviewCandIds.add(cid);
    if (String(iv.interviewStatus || '').trim().toLowerCase() === 'attended') {
      attendedInterviewCandIds.add(cid);
    }
  });

  const joinedCandIds = new Set<string>();
  (joinings || []).forEach((j) => {
    if (!j || isSoftDeletedRecord(j)) return;
    const cid = String(j.candidateId || (j as any)['Candidate ID'] || '').trim().toUpperCase();
    if (cid) joinedCandIds.add(cid);
  });

  const result: Record<string, OpeningPipelineSummary> = {};
  for (const op of openings || []) {
    const id = String(op['Opening ID'] || '').trim();
    if (!id) continue;
    const matched = activeCands.filter((c) => doesCandidateMatchOpening(c, op));

    const joinedSet = new Set<string>();
    const selectedSet = new Set<string>();
    const interviewedSet = new Set<string>();
    const linedUpSet = new Set<string>();

    for (const c of matched) {
      const cid = String(c['Candidate ID'] || '').trim().toUpperCase();
      if (!cid) continue;
      const stageLower = String(c['Pipeline Stage'] || (c as any).pipelineStage || (c as any).stage || '')
        .trim()
        .toLowerCase();
      const ivStatusLower = String(c['Interview Status'] || (c as any).interviewStatus || '')
        .trim()
        .toLowerCase();
      const selLower = String(c['Selection Status'] || '').trim().toLowerCase();
      const joinLower = String(c['Joining Status'] || '').trim().toLowerCase();

      const isJoined = joinLower === 'joined' || stageLower === 'joined' || joinedCandIds.has(cid);
      const isSelected =
        isJoined ||
        selLower === 'selected' ||
        stageLower.startsWith('selected') ||
        stageLower === 'offered';
      const isInterviewed =
        isSelected ||
        ivStatusLower === 'attended' ||
        stageLower === 'interview attended' ||
        attendedInterviewCandIds.has(cid);
      const isLinedUp =
        isInterviewed ||
        anyInterviewCandIds.has(cid) ||
        Boolean(c['Interview Date'] && c['Interview Date'] !== '-') ||
        stageLower === 'interview scheduled' ||
        stageLower === 'lined up' ||
        c['Sub-Disposition'] === 'Interview Schedule';

      if (isJoined) joinedSet.add(cid);
      if (isSelected) selectedSet.add(cid);
      if (isInterviewed) interviewedSet.add(cid);
      if (isLinedUp) linedUpSet.add(cid);
    }

    result[id] = {
      openingId: id,
      linedUp: linedUpSet.size,
      interviewed: interviewedSet.size,
      selected: selectedSet.size,
      joined: joinedSet.size,
      candidates: matched
    };
  }
  return result;
}
