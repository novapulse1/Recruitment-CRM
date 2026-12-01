import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  calculateInvoice,
  enrichJoiningRecord,
  computeBillingSummary,
  buildNormalizedInterviews,
  computeClientLiveStats,
  deduplicateHRRecords
} from '../utils/crmMetrics.ts';
import {
  isInterviewOverdue,
  calculateInterviewTimeBucket,
  formatDateTimeIST,
  getAvailableMonthOptions,
  normalizePersonName
} from '../utils/formatters.ts';
import type { Candidate, Client, HRRecord, InterviewItem, JoiningRecord, Opening } from '../types/index.ts';

// Deterministic "today" = 01-Dec-2026 12:00 IST (06:30 UTC)
const DEC_01_2026 = new Date(Date.UTC(2026, 11, 1, 6, 30, 0));

const ramfirncopClient: Partial<Client> = {
  clientId: 'CL-009',
  clientName: 'Ramfirncop',
  feeType: 'Fixed Amount',
  feeValue: '2000',
  invoiceAfterDays: 45,
  replacementPeriodDays: 45,
  gstPercent: 18
};

const basecopClient: Partial<Client> = {
  clientId: 'CL-006',
  clientName: 'Basecop Luxgery',
  feeType: 'Fixed Amount',
  feeValue: '5500',
  invoiceAfterDays: 7,
  replacementPeriodDays: 30,
  gstPercent: 18
};

describe('CRM Domain Logic & Metrics (crmMetrics.ts)', () => {
  describe('calculateInvoice (Fee & GST)', () => {
    it('calculates Ramfirncop ₹2,000 + 18% GST = ₹2,360', () => {
      const joining: Partial<JoiningRecord> = {
        candidateId: 'NP-CAN-000043',
        clientName: 'Ramfirncop',
        feeType: 'Fixed Amount',
        feeValue: '2000',
        invoiceAmount: '₹2,000'
      };
      const inv = calculateInvoice(joining, ramfirncopClient);
      assert.strictEqual(inv.hasFee, true);
      assert.strictEqual(inv.baseAmount, 2000);
      assert.strictEqual(inv.gstAmount, 360);
      assert.strictEqual(inv.totalAmount, 2360);
      assert.strictEqual(inv.displayTotal, '₹ 2,360');
    });

    it('calculates Basecop ₹5,500 + 18% GST = ₹6,490 even if stale invoiceAmount is ₹29,500', () => {
      const joining: Partial<JoiningRecord> = {
        candidateId: 'NP-CAN-001054',
        clientName: 'Basecop Luxgery',
        invoiceAmount: '₹29,500'
      };
      const inv = calculateInvoice(joining, basecopClient);
      assert.strictEqual(inv.hasFee, true);
      assert.strictEqual(inv.baseAmount, 5500);
      assert.strictEqual(inv.gstAmount, 990);
      assert.strictEqual(inv.totalAmount, 6490);
      assert.strictEqual(inv.displayTotal, '₹ 6,490');
    });

    it('returns "Fee not set" safely and never NaN when fee is missing or unparseable', () => {
      const inv = calculateInvoice({ candidateId: 'X', feeValue: 'N/A', invoiceAmount: 'TBD' }, null);
      assert.strictEqual(inv.hasFee, false);
      assert.strictEqual(inv.totalAmount, null);
      assert.strictEqual(inv.displayTotal, 'Fee not set');
    });
  });

  describe('enrichJoiningRecord (Replacement & Invoice Due on 01-Dec-2026)', () => {
    it('Joined 20-Nov-2026, 30-day replacement -> ends 20-Dec-2026, 19 days left, due 27-Nov-2026 (Overdue)', () => {
      const joining = {
        candidateId: 'NP-CAN-001100',
        candidateName: 'Rahul Verma',
        clientName: 'Basecop Luxgery',
        designation: 'MIS Executive',
        assignedHR: 'Jigyasha',
        joiningDate: '20-Nov-2026',
        annualCtc: '',
        feeType: 'Fixed',
        feeValue: '5500',
        daysCompleted: 2,
        invoiceDueDate: '05-Dec-2026',
        replacementEnds: '19-Jan-2027',
        invoiceAmount: '29500',
        employmentStatus: 'Working',
        exitDate: '',
        earlyExitDecision: '',
        invoiceStatus: 'Not Raised',
        invoiceNo: '',
        invoiceDate: '',
        paymentReceivedOn: '',
        replacementCandidateId: '',
        billingStatus: '',
        replacementStatus: '',
        remarks: ''
      } as JoiningRecord;

      const enriched = enrichJoiningRecord(joining, [basecopClient as Client], DEC_01_2026);
      assert.strictEqual(enriched.daysCompleted, 11);
      assert.strictEqual(enriched.replacementEndStr, '20-Dec-2026');
      assert.strictEqual(enriched.replacementRemainingDays, 19);
      assert.strictEqual(enriched.replacementBadgeLabel, '19d left');
      assert.strictEqual(enriched.computedInvoiceDueDate, '27-Nov-2026');
      assert.strictEqual(enriched.isInvoiceOverdue, true);
      assert.strictEqual(enriched.normalizedInvoiceStatus, 'Overdue');
      assert.strictEqual(enriched.invoice.totalAmount, 6490);
    });

    it('flags Expired when replacement end < today and Replacement owed when Left inside window', () => {
      const shalu = {
        candidateId: 'NP-CAN-000053',
        candidateName: 'Shalu',
        clientName: 'Ramfirncop',
        joiningDate: '12-Oct-2026',
        employmentStatus: 'Left',
        invoiceStatus: 'Not Raised'
      } as JoiningRecord;
      const shaluEnriched = enrichJoiningRecord(shalu, [ramfirncopClient as Client], DEC_01_2026);
      assert.strictEqual(shaluEnriched.replacementEndStr, '26-Nov-2026');
      assert.strictEqual(shaluEnriched.isReplacementExpired, true);
      assert.strictEqual(shaluEnriched.replacementBadgeLabel, 'Expired');
      assert.strictEqual(shaluEnriched.replacementOwed, false);

      const deepak = {
        candidateId: 'NP-CAN-000043',
        candidateName: 'Deepak',
        clientName: 'Ramfirncop',
        joiningDate: '14-Nov-2026',
        employmentStatus: 'Left',
        invoiceStatus: 'Not Raised'
      } as JoiningRecord;
      const deepakEnriched = enrichJoiningRecord(deepak, [ramfirncopClient as Client], DEC_01_2026);
      assert.strictEqual(deepakEnriched.daysCompleted, 17);
      assert.strictEqual(deepakEnriched.replacementEndStr, '29-Dec-2026');
      assert.strictEqual(deepakEnriched.replacementRemainingDays, 28);
      assert.strictEqual(deepakEnriched.replacementOwed, true);
      assert.ok(deepakEnriched.replacementBadgeLabel.includes('Replacement owed'));

      const summary = computeBillingSummary([shaluEnriched, deepakEnriched]);
      assert.strictEqual(summary.totalInvoiced, 4720);
      assert.strictEqual(summary.replacementOwedCount, 1);
      assert.strictEqual(summary.activeGuarantees, 0);
    });
  });

  describe('Interview Overdue & Join with Candidate', () => {
    it('Attended interview dated in the past is NOT overdue', () => {
      assert.strictEqual(isInterviewOverdue('01-Nov-2026', 'Attended', DEC_01_2026), false);
      assert.strictEqual(calculateInterviewTimeBucket('01-Nov-2026', 'Attended', DEC_01_2026), 'Past');
      assert.strictEqual(isInterviewOverdue('01-Nov-2026', 'No Show', DEC_01_2026), false);
    });

    it('Pending/Scheduled/Rescheduled interview dated in the past IS overdue', () => {
      assert.strictEqual(isInterviewOverdue('25-Nov-2026', 'Pending', DEC_01_2026), true);
      assert.strictEqual(isInterviewOverdue('25-Nov-2026', 'Scheduled', DEC_01_2026), true);
      assert.strictEqual(isInterviewOverdue('25-Nov-2026', 'Rescheduled', DEC_01_2026), true);
      assert.strictEqual(calculateInterviewTimeBucket('25-Nov-2026', 'Scheduled', DEC_01_2026), 'Overdue');
    });

    it('hydrates Role, Client, and Phone from Candidate Master onto interview rows', () => {
      const candidates = [
        {
          'Candidate ID': 'NP-CAN-000043',
          'Candidate Name': 'Deepak',
          'Mobile Number': '9876543210',
          'Designation Applied': 'Field Sales',
          'Client Name': 'Ramfirncop',
          'Assigned HR': 'Jigyasha',
          'HR Email': 'gjigyasa11@gmail.com',
          'Interview Status': 'Attended',
          'Interview Date': '10-Nov-2026'
        } as Candidate
      ];
      const interviews: InterviewItem[] = [
        {
          candidateId: 'NP-CAN-000043',
          candidateName: 'Deepak',
          mobile: '',
          designation: 'General',
          clientName: 'Client not set',
          assignedHR: 'Jigyasha',
          hrEmail: 'gjigyasa11@gmail.com',
          interviewDate: '10-Nov-2026',
          interviewStatus: 'Attended',
          timeBucket: 'Overdue'
        }
      ];

      const normalized = buildNormalizedInterviews(interviews, candidates, DEC_01_2026);
      assert.strictEqual(normalized.length, 1);
      assert.strictEqual(normalized[0].designation, 'Field Sales');
      assert.strictEqual(normalized[0].clientName, 'Ramfirncop');
      assert.strictEqual(normalized[0].mobile, '9876543210');
      assert.strictEqual(normalized[0].isOverdue, false);
      assert.strictEqual(normalized[0].timeBucket, 'Past');
    });
  });

  describe('Live Client Stats & HR Deduplication', () => {
    it('computes live open roles, lined up, selected, and joined per client ignoring stale fields', () => {
      const clients = [
        { clientId: 'CL-001', clientName: 'Devi Industrial Engineers', activeOpeningsCount: 1, linedUpCount: 2, selectedCount: 1 } as Client,
        { clientId: 'CL-007', clientName: 'Fabiano Appliances', activeOpeningsCount: 0 } as Client
      ];
      const openings = [
        { 'Opening ID': 'OP-002', Status: 'Open', 'Client Name': 'Fabiano Appliances' } as Opening,
        { 'Opening ID': 'OP-003', Status: 'Open', 'Client Name': 'Fabiano Appliances' } as Opening,
        { 'Opening ID': 'OP-004', Status: 'Closed', 'Client Name': 'Fabiano Appliances' } as Opening
      ];
      const stats = computeClientLiveStats(clients, openings, [], []);
      assert.strictEqual(stats[0].activeOpeningsCount, 0);
      assert.strictEqual(stats[0].linedUpCount, 0);
      assert.strictEqual(stats[1].activeOpeningsCount, 2);
    });

    it('deduplicates HR records by email and recalculates assigned candidate count', () => {
      const hrs = [
        { 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Assigned Candidate Count': '319' } as HRRecord,
        { 'HR ID': 'HR-9999', 'HR Name': 'Anshu', 'HR Email': 'HR@NOVAPULSE.CO.IN', 'Assigned Candidate Count': '75' } as HRRecord
      ];
      const deduped = deduplicateHRRecords(hrs, []);
      assert.strictEqual(deduped.length, 1);
      assert.strictEqual(deduped[0]['Assigned Candidate Count'], '394');
    });
  });

  describe('Formatters: Timestamps, Months, Names', () => {
    it('formats Firestore Timestamp objects cleanly without printing Timestamp(...)', () => {
      const formatted = formatDateTimeIST({ seconds: 1795944958, nanoseconds: 0 });
      assert.ok(/^\d{2}-[A-Za-z]{3}-\d{4} \d{2}:\d{2}$/.test(formatted));
      assert.ok(!formatted.includes('Timestamp('));
    });

    it('includes current month Dec-2026 in available months sorted newest first', () => {
      const opts = getAvailableMonthOptions([{ 'Last Updated': '15-Oct-2026' }], DEC_01_2026);
      assert.strictEqual(opts[0].value, 'Dec-2026');
      assert.strictEqual(opts[1].value, 'Oct-2026');
    });

    it('normalizes person names cleanly', () => {
      assert.strictEqual(normalizePersonName('  praveen   kumar '), 'Praveen Kumar');
      assert.strictEqual(normalizePersonName('JUNAID AHMED'), 'Junaid Ahmed');
    });
  });
});
