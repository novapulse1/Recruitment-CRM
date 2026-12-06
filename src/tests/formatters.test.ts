import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  parseCurrency,
  formatINR,
  parseDateIST,
  formatDateIST,
  getTodayIST,
  getDaysDifference,
  normalizePhoneNumber,
  formatPhoneLinkTel,
  calcRate,
  getRateColorClass,
  calculateInterviewTimeBucket,
  normalizeOpeningStatus,
  formatOpeningStatusLabel,
  formatOpeningSalaryDisplay,
  toTitleCaseRole,
  matchesFuzzySearch,
  formatDateDDMMYYYY,
  parseExperienceRangeFromText,
  formatExperienceDisplay,
  parseReplacementGuaranteeDays,
  parsePaymentTermsDays,
  isOpeningOverdue,
  getInitials
} from '../utils/formatters.ts';

describe('Formatters & Normalizers', () => {
  describe('parseCurrency', () => {
    it('parses valid numeric values and Indian rupee formats', () => {
      assert.strictEqual(parseCurrency(2000), 2000);
      assert.strictEqual(parseCurrency('2000'), 2000);
      assert.strictEqual(parseCurrency('₹2,000'), 2000);
      assert.strictEqual(parseCurrency('₹ 50,000'), 50000);
      assert.strictEqual(parseCurrency('₹ 1,50,000.50'), 150000.5);
    });

    it('returns null for empty, undefined or invalid inputs without throwing NaN', () => {
      assert.strictEqual(parseCurrency(''), null);
      assert.strictEqual(parseCurrency(null), null);
      assert.strictEqual(parseCurrency(undefined), null);
      assert.strictEqual(parseCurrency('N/A'), null);
      assert.strictEqual(parseCurrency('TBD'), null);
    });
  });

  describe('formatINR', () => {
    it('formats numbers into Indian Rupee strings', () => {
      assert.strictEqual(formatINR(2000), '₹ 2,000');
      assert.strictEqual(formatINR(50000), '₹ 50,000');
      assert.strictEqual(formatINR('150000'), '₹ 1,50,000');
    });

    it('handles missing values cleanly without displaying "₹ NaN"', () => {
      assert.strictEqual(formatINR(null), 'Fee not set');
      assert.strictEqual(formatINR(undefined), 'Fee not set');
      assert.strictEqual(formatINR(''), 'Fee not set');
      assert.strictEqual(formatINR(null, 'Not set'), 'Not set');
      assert.strictEqual(formatINR('invalid', '-'), '-');
    });
  });

  describe('normalizePhoneNumber', () => {
    it('cleans 10-digit Indian phone numbers', () => {
      assert.strictEqual(normalizePhoneNumber('9876543210'), '9876543210');
      assert.strictEqual(normalizePhoneNumber('+91 9876543210'), '9876543210');
      assert.strictEqual(normalizePhoneNumber('+91-98765-43210'), '9876543210');
      assert.strictEqual(normalizePhoneNumber('09876543210'), '9876543210');
      assert.strictEqual(normalizePhoneNumber('919876543210'), '9876543210');
      assert.strictEqual(normalizePhoneNumber('  98765 43210  '), '9876543210');
    });

    it('returns empty string for missing or non-digit input', () => {
      assert.strictEqual(normalizePhoneNumber(''), '');
      assert.strictEqual(normalizePhoneNumber(null as any), '');
      assert.strictEqual(normalizePhoneNumber(undefined as any), '');
    });
  });

  describe('formatPhoneLinkTel (Microsoft Phone Link TEL protocol)', () => {
    it('formats valid 10-digit Indian numbers into tel:+91XXXXXXXXXX', () => {
      assert.strictEqual(formatPhoneLinkTel('9876543210'), 'tel:+919876543210');
      assert.strictEqual(formatPhoneLinkTel('+91 9876543210'), 'tel:+919876543210');
      assert.strictEqual(formatPhoneLinkTel('+91-98765-43210'), 'tel:+919876543210');
      assert.strictEqual(formatPhoneLinkTel('09876543210'), 'tel:+919876543210');
      assert.strictEqual(formatPhoneLinkTel('919876543210'), 'tel:+919876543210');
      assert.strictEqual(formatPhoneLinkTel('  98765 43210  '), 'tel:+919876543210');
    });

    it('returns null for missing or invalid phone numbers (< 10 digits)', () => {
      assert.strictEqual(formatPhoneLinkTel(''), null);
      assert.strictEqual(formatPhoneLinkTel('12345'), null);
      assert.strictEqual(formatPhoneLinkTel('abcdefghij'), null);
      assert.strictEqual(formatPhoneLinkTel(null as any), null);
      assert.strictEqual(formatPhoneLinkTel(undefined as any), null);
    });
  });

  describe('parseDateIST & formatDateIST', () => {
    it('correctly parses DD-MMM-YYYY dates', () => {
      const d = parseDateIST('16-Oct-2026');
      assert.ok(d instanceof Date);
      assert.ok(!isNaN(d.getTime()));
      assert.strictEqual(d.getFullYear(), 2026);
      assert.strictEqual(d.getMonth(), 9); // October is month 9 (0-indexed)
      assert.strictEqual(d.getDate(), 16);
    });

    it('formats dates consistently', () => {
      const d = new Date(2026, 9, 16);
      const formatted = formatDateIST(d);
      assert.ok(formatted.includes('Oct') && formatted.includes('2026'));
    });
  });

  describe('calculateInterviewTimeBucket', () => {
    it('returns Overdue for past or missing dates without throwing', () => {
      const pastBucket = calculateInterviewTimeBucket('01-Jan-2020');
      assert.strictEqual(pastBucket, 'Overdue');

      const emptyBucket = calculateInterviewTimeBucket('');
      assert.strictEqual(emptyBucket, 'Overdue');

      const nullBucket = calculateInterviewTimeBucket(null);
      assert.strictEqual(nullBucket, 'Overdue');
    });
  });

  describe('calcRate & getRateColorClass', () => {
    it('calculates rates to 1 decimal place matching funnel sanity checks', () => {
      assert.strictEqual(calcRate(314, 1051), '29.9%');
      assert.strictEqual(calcRate(234, 314), '74.5%');
      assert.strictEqual(calcRate(229, 234), '97.9%');
      assert.strictEqual(calcRate(59, 229), '25.8%');
      assert.strictEqual(calcRate(23, 59), '39.0%');
      assert.strictEqual(calcRate(12, 23), '52.2%');
      assert.strictEqual(calcRate(12, 1051), '1.1%');
    });

    it('returns "—" safely when denominator is 0 or non-finite', () => {
      assert.strictEqual(calcRate(0, 0), '—');
      assert.strictEqual(calcRate(15, 0), '—');
      assert.strictEqual(calcRate(10, -5), '—');
      assert.strictEqual(calcRate(NaN, 10), '—');
      assert.strictEqual(calcRate(10, NaN), '—');
      assert.strictEqual(calcRate(Infinity, 10), '—');
    });

    it('assigns green >= 50%, amber 25-49%, red < 25% color classes', () => {
      assert.ok(getRateColorClass(234, 314).includes('emerald'));
      assert.ok(getRateColorClass(50, 100).includes('emerald'));
      assert.ok(getRateColorClass(314, 1051).includes('amber'));
      assert.ok(getRateColorClass(25, 100).includes('amber'));
      assert.ok(getRateColorClass(12, 1051).includes('red'));
      assert.ok(getRateColorClass(0, 0).includes('muted'));
    });
  });

  describe('Opening Status Enum, Salary Display, Fuzzy Search & dd/mm/yyyy Formatting', () => {
    it('unifies Hold / On Hold / Open / Closed statuses into open | on_hold | closed enum', () => {
      assert.strictEqual(normalizeOpeningStatus('Open'), 'open');
      assert.strictEqual(normalizeOpeningStatus('Hold'), 'on_hold');
      assert.strictEqual(normalizeOpeningStatus('On Hold'), 'on_hold');
      assert.strictEqual(normalizeOpeningStatus('on_hold'), 'on_hold');
      assert.strictEqual(normalizeOpeningStatus('Closed'), 'closed');
      assert.strictEqual(formatOpeningStatusLabel('Hold'), 'On Hold');
    });

    it('formats Indian monthly salary cleanly and returns empty string when unset', () => {
      assert.strictEqual(formatOpeningSalaryDisplay({ salaryMin: 18000, salaryMax: 25000 }), '₹18,000 – ₹25,000');
      assert.strictEqual(formatOpeningSalaryDisplay({ 'Salary Slab (₹ / month)': '30000' }), '₹30,000');
      assert.strictEqual(formatOpeningSalaryDisplay({ 'Salary Slab (₹ / month)': 'Not disclosed' }), '');
      assert.strictEqual(formatOpeningSalaryDisplay({ 'Salary Slab (₹ / month)': '' }), '');
    });

    it('Title Cases roles while preserving acronyms and existing data spellings', () => {
      assert.strictEqual(toTitleCaseRole('MIS Executive'), 'MIS Executive');
      assert.strictEqual(toTitleCaseRole('inventry or stock manager'), 'Inventry or Stock Manager');
      assert.strictEqual(toTitleCaseRole('EA'), 'EA');
    });

    it('matches fuzzy typo queries (fabric->febric, inventory->inventry, karol, excel)', () => {
      assert.strictEqual(matchesFuzzySearch('fabric', ['Retail febric sales', 'Hasthkala']), true);
      assert.strictEqual(matchesFuzzySearch('inventory', ['inventry or stock manager', 'Fabiano Appliances']), true);
      assert.strictEqual(matchesFuzzySearch('karol', ['Delhi (Karol Bagh)', 'Basecop']), true);
      assert.strictEqual(matchesFuzzySearch('excel', ['Advanced Excel (VLOOKUP)', 'MIS Executive']), true);
      assert.strictEqual(matchesFuzzySearch('java', ['Retail febric sales', 'Hasthkala']), false);
    });

    it('formats dates as Indian dd/mm/yyyy in Asia/Kolkata', () => {
      assert.strictEqual(formatDateDDMMYYYY('2026-12-04'), '04/12/2026');
      assert.strictEqual(formatDateDDMMYYYY('05-Dec-2026'), '05/12/2026');
    });

    it('parses and formats numeric Experience min/max including Fresher and unparseable text migration', () => {
      assert.strictEqual(formatExperienceDisplay({ experienceMin: 0, experienceMax: 0 }), 'Fresher');
      assert.strictEqual(formatExperienceDisplay({ experienceMin: 1, experienceMax: 3 }), '1–3 yrs');
      const parsed = parseExperienceRangeFromText('2-4 years');
      assert.strictEqual(parsed.min, 2);
      assert.strictEqual(parsed.max, 4);
      const unparseable = parseExperienceRangeFromText('Prior retail counter exposure preferred');
      assert.strictEqual(unparseable.min, null);
      assert.strictEqual(unparseable.unparseableText, 'Prior retail counter exposure preferred');
    });

    it('parses replacement guarantee days, payment terms, initials, and overdue target dates', () => {
      assert.strictEqual(parseReplacementGuaranteeDays('None'), 0);
      assert.strictEqual(parseReplacementGuaranteeDays('60 days'), 60);
      assert.strictEqual(parsePaymentTermsDays('On joining'), 0);
      assert.strictEqual(parsePaymentTermsDays('15 days after joining'), 15);
      assert.strictEqual(parsePaymentTermsDays('Custom', 45), 45);
      assert.strictEqual(getInitials('Ayushi Thapa'), 'AT');
      assert.strictEqual(getInitials('Hasthkala'), 'HA');
      const dec5 = new Date(Date.UTC(2026, 11, 5, 6, 30, 0));
      assert.strictEqual(isOpeningOverdue('2026-12-01', 'open', dec5), true);
      assert.strictEqual(isOpeningOverdue('2026-12-01', 'closed', dec5), false);
      assert.strictEqual(isOpeningOverdue('2026-12-10', 'open', dec5), false);
    });
  });
});
