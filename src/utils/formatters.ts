/**
 * NovaPulse CRM - Central Formatters and Calculations
 *
 * Provides robust currency, percentage, and IST date calculations across Billing,
 * Candidates, Dashboard, Interviews, Admin Logs, and Reports modules.
 */

const MONTH_MAP: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Safely parse numeric/currency values with symbols, commas, or strings.
 * Returns valid finite number or null. Never returns NaN.
 */
export function parseCurrency(val: any): number | null {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  const str = String(val).replace(/[^\d.-]/g, '').trim();
  if (!str || str === '-' || str === '.') return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

/**
 * Formats a value as Indian Rupee (INR) currency.
 * Never outputs '₹ NaN' or 'NaN'.
 */
export function formatINR(val: any, fallback: string = 'Fee not set'): string {
  const num = parseCurrency(val);
  if (num === null) return fallback;
  return `₹ ${num.toLocaleString('en-IN')}`;
}

/**
 * Extracts a Date from Firestore Timestamp, serialized { seconds, nanoseconds }, Date, or string.
 */
export function parseAnyTimestamp(val: any): Date | null {
  if (!val) return null;
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val;
  }
  if (typeof val === 'object') {
    if (typeof val.toDate === 'function') {
      const d = val.toDate();
      return d instanceof Date && !isNaN(d.getTime()) ? d : null;
    }
    if (typeof val.seconds === 'number') {
      return new Date(val.seconds * 1000);
    }
  }
  if (typeof val === 'number') {
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'string') {
    return parseDateWithTimeIST(val);
  }
  return null;
}

/**
 * Parses a date+time string (e.g. "29/11/2026, 15:54:01", "11/9/2026 1:06:37", "24-Nov-2026 17:52", ISO).
 */
export function parseDateWithTimeIST(raw: string | null | undefined): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned === '-' || cleaned.toLowerCase() === 'null') return null;

  // Timestamp(seconds=123, nanoseconds=456) string form
  const tsMatch = /^Timestamp\(seconds=(\d+)/i.exec(cleaned);
  if (tsMatch) {
    return new Date(Number(tsMatch[1]) * 1000);
  }

  // ISO with time
  if (/^\d{4}-\d{2}-\d{2}T/.test(cleaned)) {
    const t = Date.parse(cleaned);
    return isNaN(t) ? null : new Date(t);
  }

  // dd-MMM-yyyy [HH:mm[:ss]]
  const dMmmY = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(cleaned);
  if (dMmmY) {
    const day = parseInt(dMmmY[1], 10);
    const month = MONTH_MAP[dMmmY[2].toLowerCase()];
    const year = parseInt(dMmmY[3], 10);
    const hh = dMmmY[4] ? parseInt(dMmmY[4], 10) : 0;
    const mm = dMmmY[5] ? parseInt(dMmmY[5], 10) : 0;
    const ss = dMmmY[6] ? parseInt(dMmmY[6], 10) : 0;
    if (month !== undefined && !isNaN(day) && !isNaN(year)) {
      // Treat as IST (+05:30) if time given, else UTC midnight date-only
      if (dMmmY[4] !== undefined) {
        return new Date(Date.UTC(year, month, day, hh, mm, ss) - 330 * 60 * 1000);
      }
      return new Date(Date.UTC(year, month, day));
    }
  }

  // dd/MM/yyyy[, HH:mm[:ss]] or MM/dd/yyyy
  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(cleaned);
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const year = parseInt(slashMatch[3], 10);
    const hh = slashMatch[4] ? parseInt(slashMatch[4], 10) : 0;
    const mm = slashMatch[5] ? parseInt(slashMatch[5], 10) : 0;
    const ss = slashMatch[6] ? parseInt(slashMatch[6], 10) : 0;
    // Disambiguate MM/dd vs dd/MM: default dd/MM (en-GB), unless p2 > 12 (US format like 11/24/2026)
    let day = p1;
    let month = p2 - 1;
    if (p2 > 12 && p1 <= 12) {
      month = p1 - 1;
      day = p2;
    }
    if (slashMatch[4] !== undefined) {
      return new Date(Date.UTC(year, month, day, hh, mm, ss) - 330 * 60 * 1000);
    }
    return new Date(Date.UTC(year, month, day));
  }

  return parseDateIST(cleaned);
}

/**
 * Parses date-only strings into a UTC-midnight Date supporting dd-MMM-yyyy, YYYY-MM-DD, dd/mm/yyyy.
 */
export function parseDateIST(dateStr: string | null | undefined): Date | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const cleaned = dateStr.trim();
  if (!cleaned || cleaned === '-' || cleaned.toLowerCase() === 'null') return null;

  // Format: dd-MMM-yyyy (e.g. 16-Oct-2026, 24-Nov-2026)
  const dMmmY = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(cleaned);
  if (dMmmY) {
    const day = parseInt(dMmmY[1], 10);
    const month = MONTH_MAP[dMmmY[2].toLowerCase()];
    const year = parseInt(dMmmY[3], 10);
    if (month !== undefined && !isNaN(day) && !isNaN(year)) {
      return new Date(Date.UTC(year, month, day));
    }
  }

  // Format: YYYY-MM-DD
  const yMd = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(cleaned);
  if (yMd) {
    const year = parseInt(yMd[1], 10);
    const month = parseInt(yMd[2], 10) - 1;
    const day = parseInt(yMd[3], 10);
    return new Date(Date.UTC(year, month, day));
  }

  // Format: dd/MM/yyyy or dd-MM-yyyy
  const dMy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(cleaned);
  if (dMy) {
    const p1 = parseInt(dMy[1], 10);
    const p2 = parseInt(dMy[2], 10);
    const year = parseInt(dMy[3], 10);
    let day = p1;
    let month = p2 - 1;
    if (p2 > 12 && p1 <= 12) {
      month = p1 - 1;
      day = p2;
    }
    return new Date(Date.UTC(year, month, day));
  }

  const timestamp = Date.parse(cleaned);
  if (isNaN(timestamp)) return null;
  const parsed = new Date(timestamp);
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

/**
 * Returns today's midnight UTC date aligned to Asia/Kolkata (IST).
 * Accepts optional reference `now` for deterministic unit tests.
 */
export function getTodayIST(now: Date = new Date()): Date {
  const istOffset = 330 * 60 * 1000;
  const istTime = new Date(now.getTime() + istOffset);
  return new Date(Date.UTC(istTime.getUTCFullYear(), istTime.getUTCMonth(), istTime.getUTCDate()));
}

/**
 * Alias for getTodayIST().
 */
export const today = getTodayIST;

/**
 * Adds a whole number of days to a UTC-midnight date.
 */
export function addDaysIST(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

/**
 * Returns formatted date string in dd-MMM-yyyy (e.g. 24-Nov-2026).
 */
export function formatDateIST(date: any): string {
  if (!date || date === '-') return '-';
  const d = typeof date === 'string' ? parseDateIST(date) : parseAnyTimestamp(date);
  if (!d || isNaN(d.getTime())) return '-';

  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = MONTH_NAMES[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  return `${day}-${month}-${year}`;
}

/**
 * Formats any timestamp/date into `dd-MMM-yyyy HH:mm` (IST) for audit logs, registration timestamps, etc.
 */
export function formatDateTimeIST(val: any): string {
  if (!val || val === '-') return '-';
  const d = parseAnyTimestamp(val);
  if (!d || isNaN(d.getTime())) {
    return typeof val === 'string' ? val : '-';
  }
  const istTime = new Date(d.getTime() + 330 * 60 * 1000);
  const day = String(istTime.getUTCDate()).padStart(2, '0');
  const month = MONTH_NAMES[istTime.getUTCMonth()];
  const year = istTime.getUTCFullYear();
  const hh = String(istTime.getUTCHours()).padStart(2, '0');
  const mm = String(istTime.getUTCMinutes()).padStart(2, '0');
  return `${day}-${month}-${year} ${hh}:${mm}`;
}

/**
 * Extracts `MMM-YYYY` key (e.g. `Dec-2026`) from a Firestore Timestamp, Date, or date string.
 */
export function extractMonthKey(val: any): string | null {
  const d = parseAnyTimestamp(val);
  if (!d) return null;
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  return `${MONTH_NAMES[ist.getUTCMonth()]}-${ist.getUTCFullYear()}`;
}

/**
 * Checks whether a record matches a `MMM-YYYY` month filter using Firestore Timestamps first,
 * falling back to legacy formatted string fields.
 */
export function matchesMonthFilter(record: Record<string, any> | null | undefined, targetMonth: string): boolean {
  if (!targetMonth || targetMonth === 'All') return true;
  if (!record) return false;

  const targetLower = targetMonth.trim().toLowerCase();
  const candidatesFields = [
    record.updatedAt,
    record.entryDate,
    record.interviewDate,
    record.joiningDate,
    record.createdAt,
    record['Last Updated'],
    record['Interview Date'],
    record['Joining Date'],
    record['Entry Date']
  ];

  for (const val of candidatesFields) {
    if (!val || val === '-') continue;
    const key = extractMonthKey(val);
    if (key && key.toLowerCase() === targetLower) return true;
  }

  const targetNorm = targetLower.replace('-', '');
  const fallbackStr = `${record['Last Updated'] || ''} ${record['Interview Date'] || ''} ${record['Joining Date'] || ''} ${record['Entry Date'] || ''}`
    .toLowerCase()
    .replace(/-/g, '');
  return fallbackStr.includes(targetNorm);
}

/**
 * Generates dynamic month filter options (`MMM-YYYY`) from candidate records + current month, newest first.
 * Prefers Firestore Timestamp fields (updatedAt, entryDate, interviewDate, joiningDate) and falls back to strings.
 */
export function getAvailableMonthOptions(
  candidates: Array<Record<string, any>>,
  referenceNow: Date = new Date()
): { value: string; label: string }[] {
  const monthSet = new Map<string, number>();

  const addDate = (val: any) => {
    const d = parseAnyTimestamp(val);
    if (!d) return;
    const ist = new Date(d.getTime() + 330 * 60 * 1000);
    const key = `${MONTH_NAMES[ist.getUTCMonth()]}-${ist.getUTCFullYear()}`;
    const sortVal = ist.getUTCFullYear() * 12 + ist.getUTCMonth();
    if (!monthSet.has(key)) {
      monthSet.set(key, sortVal);
    }
  };

  // Always include current IST month
  const currentToday = getTodayIST(referenceNow);
  const currentKey = `${MONTH_NAMES[currentToday.getUTCMonth()]}-${currentToday.getUTCFullYear()}`;
  monthSet.set(currentKey, currentToday.getUTCFullYear() * 12 + currentToday.getUTCMonth());

  (candidates || []).forEach((c) => {
    if (!c) return;
    addDate(c.updatedAt ?? c['Last Updated']);
    addDate(c.interviewDate ?? c['Interview Date']);
    addDate(c.joiningDate ?? c['Joining Date']);
    addDate(c.entryDate ?? c['Entry Date']);
    addDate(c.createdAt);
  });

  const FULL_MONTHS: Record<string, string> = {
    Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April',
    May: 'May', Jun: 'June', Jul: 'July', Aug: 'August',
    Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December'
  };

  return Array.from(monthSet.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => {
      const [m, y] = key.split('-');
      return { value: key, label: `${FULL_MONTHS[m] || m} ${y}` };
    });
}

/**
 * Calculate difference in whole days between two dates (toDate - fromDate).
 */
export function getDaysDifference(fromDate: string | Date | null | undefined, toDate: string | Date | null | undefined): number {
  const from = typeof fromDate === 'string' ? parseDateIST(fromDate) : fromDate;
  const to = typeof toDate === 'string' ? parseDateIST(toDate) : toDate;
  if (!from || !to) return 0;
  const diffMs = to.getTime() - from.getTime();
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

/**
 * Normalizes a person name: trims whitespace, strips stray punctuation (e.g. "Kour.(" -> "Kour"),
 * and applies clean Title Case.
 */
export function normalizePersonName(name: string | null | undefined): string {
  if (!name) return '';
  return String(name)
    .replace(/[()[\]{}"'`;!?*]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((rawWord) => {
      const cleaned = rawWord.replace(/^[.,\-:/\\]+|[.,\-:/\\]+$/g, '');
      if (!cleaned) return '';
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
    })
    .filter(Boolean)
    .join(' ');
}

export const DEFAULT_ROLE_FALLBACK = '-';

/**
 * Unified Role display formatter shared across Candidates, Interviews, Reports, and Drawers.
 */
export function formatRoleDisplay(role: string | null | undefined): string {
  const s = String(role || '').trim();
  if (!s || s === '-' || s.toLowerCase() === 'general' || s.toLowerCase() === 'n/a') {
    return DEFAULT_ROLE_FALLBACK;
  }
  return s;
}

const AUTO_CONNECT_DISPOSITIONS = new Set(['interested', 'call back', 'callback', 'not interested']);

/**
 * Returns true when a candidate's disposition or pipeline stage proves call connectivity occurred.
 */
export function shouldAutoConnectCandidate(record: Record<string, any> | null | undefined): boolean {
  if (!record) return false;
  const disp = String(record['Calling Disposition'] || '').trim().toLowerCase();
  const subDisp = String(record['Sub-Disposition'] || '').trim().toLowerCase();
  const stage = String(record['Pipeline Stage'] || '').trim().toLowerCase();
  const intStatus = String(record['Interview Status'] || '').trim().toLowerCase();
  const selStatus = String(record['Selection Status'] || '').trim().toLowerCase();
  const joinStatus = String(record['Joining Status'] || '').trim().toLowerCase();

  if (AUTO_CONNECT_DISPOSITIONS.has(disp)) return true;
  if (subDisp === 'interview schedule' || subDisp === 'interested' || subDisp === 'call back') return true;
  if (
    stage === 'interested' ||
    stage.includes('interview') ||
    stage.includes('selected') ||
    stage.includes('selection') ||
    stage.includes('joining') ||
    stage === 'joined'
  ) {
    return true;
  }
  if (intStatus === 'attended' || selStatus === 'selected' || joinStatus === 'joined') return true;
  return false;
}

/**
 * Computes automatic Pipeline Stage when Assigned HR is added or removed.
 */
export function resolveAutoPipelineStage(params: {
  assignedHR?: string | null;
  currentStage?: string | null;
  previousHR?: string | null;
}): string | undefined {
  const hr = String(params.assignedHR || '').trim();
  const prevHr = String(params.previousHR || '').trim();
  const stage = String(params.currentStage || '').trim();
  const hasHR = Boolean(hr && hr !== '-' && hr.toLowerCase() !== 'unassigned');
  const hadHR = Boolean(prevHr && prevHr !== '-' && prevHr.toLowerCase() !== 'unassigned');

  if (hasHR && (!stage || stage.toLowerCase() === 'unassigned')) {
    return 'Assigned – Not Called';
  }
  if (!hasHR && hadHR && (!stage || stage === 'Assigned – Not Called')) {
    return 'Unassigned';
  }
  return undefined;
}

/**
 * Normalizes Connect Status across drawer, filters, dashboard, and migrations
 * into the canonical enum ('Connect' | 'Not Connect' | 'Pending').
 */
export function normalizeConnectStatus(val: string | null | undefined): 'Connect' | 'Not Connect' | 'Pending' {
  const s = String(val || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (s === 'connect' || s === 'connected') return 'Connect';
  if (s === 'not connect' || s === 'not connected' || s === 'disconnected' || s === 'no connect') {
    return 'Not Connect';
  }
  return 'Pending';
}

/**
 * Validates Candidate ID strictly matches NP-CAN-XXXXXX.
 */
export function isValidCandidateId(id: string | null | undefined): boolean {
  return /^NP-CAN-\d{6}$/.test(String(id || '').trim());
}

/**
 * Extracts numeric sequence from a Candidate ID (e.g. NP-CAN-000123 -> 123).
 */
export function parseCandidateIdNumber(id: string | null | undefined): number | null {
  const m = /^NP-CAN-(\d{6})$/.exec(String(id || '').trim());
  if (!m) return null;
  const num = parseInt(m[1], 10);
  return Number.isFinite(num) ? num : null;
}

/**
 * Checks whether an email address matches a valid format.
 */
export function isValidEmail(email: string | null | undefined): boolean {
  const s = String(email || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

/**
 * Checks whether a Firestore record has been soft-deleted.
 */
export function isSoftDeletedRecord(record: Record<string, any> | null | undefined): boolean {
  if (!record) return false;
  const status = String(record['Record Status'] ?? record.recordStatus ?? '').trim().toLowerCase();
  return status === 'deleted';
}

/**
 * Replacement Period calculations for Joinings & Billing.
 */
export function getReplacementMetrics(
  joiningDateStr: string | null | undefined,
  replacementDays: number | string = 90,
  referenceNow: Date = new Date(),
  employmentStatus?: string,
  exitDateStr?: string | null
) {
  const joiningDate = parseDateIST(joiningDateStr);
  const repDays = parseCurrency(replacementDays) || 90;
  if (!joiningDate) {
    return {
      replacementEndDate: null,
      replacementEndStr: '-',
      remainingDays: null as number | null,
      isExpired: false,
      replacementOwed: false,
      statusLabel: 'Not Set',
      badgeClass: 'bg-muted text-muted-foreground'
    };
  }

  const replacementEndDate = addDaysIST(joiningDate, repDays);
  const currentToday = getTodayIST(referenceNow);
  const remainingDays = getDaysDifference(currentToday, replacementEndDate);
  const empLower = String(employmentStatus || '').trim().toLowerCase();
  const isLeft = empLower === 'left' || empLower === 'exited' || empLower === 'dropped';
  const exitDateObj = parseDateIST(exitDateStr);
  const checkDate = isLeft && exitDateObj ? exitDateObj : currentToday;
  const remainingAtExitOrToday = getDaysDifference(checkDate, replacementEndDate);
  const replacementOwed = isLeft && remainingAtExitOrToday >= 0;

  if (replacementOwed) {
    return {
      replacementEndDate,
      replacementEndStr: formatDateIST(replacementEndDate),
      remainingDays,
      isExpired: remainingDays < 0,
      replacementOwed: true,
      statusLabel: remainingDays < 0 ? 'Replacement owed' : `Replacement owed (${remainingDays}d left)`,
      badgeClass: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 border border-red-300 dark:border-red-800'
    };
  }

  if (remainingDays < 0) {
    return {
      replacementEndDate,
      replacementEndStr: formatDateIST(replacementEndDate),
      remainingDays,
      isExpired: true,
      replacementOwed: false,
      statusLabel: 'Expired',
      badgeClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border border-slate-300 dark:border-slate-700'
    };
  }

  return {
    replacementEndDate,
    replacementEndStr: formatDateIST(replacementEndDate),
    remainingDays,
    isExpired: false,
    replacementOwed: false,
    statusLabel: `${remainingDays}d left`,
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
  };
}

/**
 * Normalizes phone numbers: strips +91, 0, spaces, hyphens, brackets, non-digits.
 * Returns clean 10-digit phone string for duplicate checks and storage.
 */
export function normalizePhoneNumber(phone: string | null | undefined): string {
  if (!phone) return '';
  let cleaned = String(phone).replace(/\D/g, '');
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    cleaned = cleaned.slice(2);
  }
  if (cleaned.length === 11 && cleaned.startsWith('0')) {
    cleaned = cleaned.slice(1);
  }
  return cleaned.slice(-10);
}

/**
 * Validates a 10-digit Indian mobile number starting with 6, 7, 8, or 9.
 */
export function isValidIndianMobile(phone: string | null | undefined): boolean {
  const digits = normalizePhoneNumber(phone);
  return /^[6-9]\d{9}$/.test(digits);
}

/**
 * Formats a phone number for click-to-call via Microsoft Phone Link in full international format.
 * Strips spaces, dashes, leading 0, duplicate +91/91, producing `tel:+91XXXXXXXXXX`.
 * Returns null if missing or not a valid 10-digit mobile number.
 */
export function formatPhoneLinkTel(phone: string | number | null | undefined): string | null {
  if (!phone) return null;
  const digits = normalizePhoneNumber(String(phone));
  if (!digits || digits.length !== 10) {
    return null;
  }
  return `tel:+91${digits}`;
}

/**
 * Calculates a percentage rate rounded to 1 decimal place (e.g. "29.9%").
 * Caps display at 100% by default (capAt100 = true) and returns "—" if denominator <= 0 or non-finite.
 */
export function calcRate(numerator: number, denominator: number, capAt100: boolean = true): string {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return '—';
  }
  const rawPct = Math.max(0, (numerator / denominator) * 100);
  if (!Number.isFinite(rawPct)) return '—';
  const pct = capAt100 ? Math.min(100, rawPct) : rawPct;
  return `${pct.toFixed(1)}%`;
}

/**
 * Returns Tailwind text color class for a percentage rate:
 * green >= 50%, amber 25–49.9%, red < 25%, muted if denominator <= 0.
 */
export function getRateColorClass(numerator: number, denominator: number): string {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 'text-muted-foreground';
  }
  const pct = (numerator / denominator) * 100;
  if (!Number.isFinite(pct)) return 'text-muted-foreground';
  if (pct >= 50) return 'text-emerald-600 dark:text-emerald-400';
  if (pct >= 25) return 'text-amber-600 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}

const ACTIVE_PENDING_INTERVIEW_STATUSES = new Set(['', 'pending', 'scheduled', 'rescheduled']);

/**
 * Overdue ONLY when interviewDate < today AND status is in {Pending, Scheduled, Rescheduled}.
 * Completed/terminal interviews (Attended, No Show, Drop After Lineup, Other) are NEVER overdue.
 */
export function isInterviewOverdue(
  interviewDateStr: string | null | undefined,
  interviewStatus?: string | null,
  referenceNow: Date = new Date()
): boolean {
  const statusNorm = String(interviewStatus || '').trim().toLowerCase();
  if (!ACTIVE_PENDING_INTERVIEW_STATUSES.has(statusNorm)) {
    return false;
  }
  if (!interviewDateStr || interviewDateStr.trim() === '-' || interviewDateStr.trim() === '') {
    return true;
  }
  const d = parseDateIST(interviewDateStr);
  if (!d) return true;
  const currentToday = getTodayIST(referenceNow);
  return getDaysDifference(currentToday, d) < 0;
}

/**
 * Calculates interview time bucket using Asia/Kolkata (IST).
 * Uses the same predicate as isInterviewOverdue so Invoices/Reports/Interviews match 100%.
 */
export function calculateInterviewTimeBucket(
  interviewDateStr: string | null | undefined,
  interviewStatus?: string,
  referenceNow: Date = new Date()
): 'Today' | 'Tomorrow' | 'This Week' | 'Overdue' | 'Upcoming' | 'Past' {
  const statusNorm = String(interviewStatus || '').trim().toLowerCase();
  const isPendingOrScheduled = ACTIVE_PENDING_INTERVIEW_STATUSES.has(statusNorm);

  if (!interviewDateStr || interviewDateStr.trim() === '-' || interviewDateStr.trim() === '') {
    return isPendingOrScheduled ? 'Overdue' : 'Past';
  }
  const d = parseDateIST(interviewDateStr);
  if (!d) return isPendingOrScheduled ? 'Overdue' : 'Past';

  const currentToday = getTodayIST(referenceNow);
  const diffDays = getDaysDifference(currentToday, d);

  if (diffDays < 0) {
    return isPendingOrScheduled ? 'Overdue' : 'Past';
  }
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays <= 7) return 'This Week';
  return 'Upcoming';
}

/**
 * Returns true if the interview falls in the current 7-day IST window [today .. today + 6 days]
 * AND is not overdue/past — ensuring "This Week" always includes Today and Tomorrow.
 */
export function isInterviewInThisWeekIST(
  interviewDateStr: string | null | undefined,
  interviewStatusOrOverdue?: string | boolean | null,
  referenceNow: Date = new Date()
): boolean {
  if (!interviewDateStr || interviewDateStr.trim() === '-' || interviewDateStr.trim() === '') {
    return false;
  }
  const overdue =
    typeof interviewStatusOrOverdue === 'boolean'
      ? interviewStatusOrOverdue
      : isInterviewOverdue(interviewDateStr, interviewStatusOrOverdue, referenceNow);
  if (overdue) {
    return false;
  }
  const d = parseDateIST(interviewDateStr);
  if (!d) return false;
  const currentToday = getTodayIST(referenceNow);
  const diffDays = getDaysDifference(currentToday, d);
  return diffDays >= 0 && diffDays <= 6;
}

/**
 * Validates that scheduling an interview has all required business fields
 * (Client Name, Assigned HR, Candidate Role/Designation, and Interview Date when requested).
 */
export function validateInterviewSchedulingFields(params: {
  clientName?: string | null;
  assignedHR?: string | null;
  designation?: string | null;
  interviewDate?: string | null;
  requireDate?: boolean;
}): { valid: boolean; error?: string; normalized: { clientName: string; assignedHR: string; designation: string } } {
  const clientName = String(params.clientName || '').trim();
  const assignedHR = String(params.assignedHR || '').trim();
  const designation = formatRoleDisplay(params.designation);
  const interviewDate = String(params.interviewDate || '').trim();

  if (params.requireDate && (!interviewDate || interviewDate === '-')) {
    return {
      valid: false,
      error: 'Interview Date is required when scheduling an interview.',
      normalized: { clientName, assignedHR, designation }
    };
  }
  if (!clientName || clientName === '-' || clientName.toLowerCase() === 'client not set') {
    return {
      valid: false,
      error: 'Cannot schedule interview: Client Name is required.',
      normalized: { clientName, assignedHR, designation }
    };
  }
  if (!assignedHR || assignedHR === '-' || assignedHR.toLowerCase() === 'unassigned') {
    return {
      valid: false,
      error: 'Cannot schedule interview: Assigned HR is required.',
      normalized: { clientName, assignedHR, designation }
    };
  }
  if (!designation || designation === '-') {
    return {
      valid: false,
      error: 'Cannot schedule interview: Candidate Role / Designation is required.',
      normalized: { clientName, assignedHR, designation }
    };
  }

  return {
    valid: true,
    normalized: { clientName, assignedHR, designation }
  };
}
