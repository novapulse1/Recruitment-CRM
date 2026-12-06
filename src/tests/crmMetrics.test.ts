import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  calculateInvoice,
  enrichJoiningRecord,
  computeBillingSummary,
  buildNormalizedInterviews,
  computeClientLiveStats,
  deduplicateHRRecords,
  computeInterviewHealth,
  computeDashboardAnalytics,
  detectDataIntegrityIssues,
  normalizeRoleWithSynonyms,
  buildRecruiterRBACProfile,
  planMissingRBACAccountsFromHRs,
  getAssignableRecruiters,
  resolveRecruiterByNameOrEmail,
  computeRecruiterScorecards,
  normalizeOpeningRecord,
  computeOpeningPipelineCounts
} from '../utils/crmMetrics.ts';
import {
  calcRate,
  isInterviewOverdue,
  isInterviewInThisWeekIST,
  calculateInterviewTimeBucket,
  formatDateTimeIST,
  formatRoleDisplay,
  getAvailableMonthOptions,
  matchesMonthFilter,
  normalizeConnectStatus,
  normalizePersonName,
  resolveAutoPipelineStage,
  shouldAutoConnectCandidate,
  validateInterviewSchedulingFields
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
    it('Joined 20-Nov-2026, 30-day replacement -> ends 20-Dec-2026, 19 days left; Draft Not Raised stays Not Raised and raised INV past due becomes Overdue', () => {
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
      assert.strictEqual(enriched.normalizedInvoiceStatus, 'Not Raised');
      assert.strictEqual(enriched.isInvoiceOverdue, false);
      assert.strictEqual(enriched.invoice.baseAmount, 5500);
      assert.strictEqual(enriched.invoice.displayBase, '₹ 5,500');
      assert.strictEqual(enriched.invoice.totalAmount, 6490);

      // Raised invoice with invoiceNo past due date IS Overdue & included in totalInvoiced
      const raisedOverdue = enrichJoiningRecord(
        { ...joining, invoiceNo: 'INV-2026-009', invoiceStatus: 'Invoiced' },
        [basecopClient as Client],
        DEC_01_2026
      );
      assert.strictEqual(raisedOverdue.normalizedInvoiceStatus, 'Overdue');
      assert.strictEqual(raisedOverdue.isInvoiceOverdue, true);
    });

    it('stops Days Completed at exitDate when Left, flags Expired/Replacement owed, and excludes Not Raised from Invoiced totals', () => {
      const shalu = {
        candidateId: 'NP-CAN-000053',
        candidateName: 'Shalu',
        clientName: 'Ramfirncop',
        joiningDate: '12-Oct-2026',
        employmentStatus: 'Left',
        exitDate: '20-Nov-2026',
        invoiceStatus: 'Not Raised',
        invoiceNo: ''
      } as JoiningRecord;
      const shaluEnriched = enrichJoiningRecord(shalu, [ramfirncopClient as Client], DEC_01_2026);
      assert.strictEqual(shaluEnriched.daysCompleted, 39);
      assert.strictEqual(shaluEnriched.replacementEndStr, '26-Nov-2026');
      assert.strictEqual(shaluEnriched.isReplacementExpired, true);
      assert.strictEqual(shaluEnriched.replacementBadgeLabel, 'Replacement owed');
      assert.strictEqual(shaluEnriched.replacementOwed, true); // Left on 20-Nov before 26-Nov expiry
      assert.strictEqual(shaluEnriched.normalizedInvoiceStatus, 'Not Raised');

      const postWindowExit = enrichJoiningRecord(
        { ...shalu, exitDate: '29-Nov-2026' },
        [ramfirncopClient as Client],
        DEC_01_2026
      );
      assert.strictEqual(postWindowExit.isReplacementExpired, true);
      assert.strictEqual(postWindowExit.replacementOwed, false);
      assert.strictEqual(postWindowExit.replacementBadgeLabel, 'Expired');

      const deepak = {
        candidateId: 'NP-CAN-000043',
        candidateName: 'Deepak',
        clientName: 'Ramfirncop',
        joiningDate: '14-Nov-2026',
        employmentStatus: 'Left',
        exitDate: '',
        daysCompleted: 12,
        invoiceStatus: 'Invoiced',
        invoiceNo: 'INV-043'
      } as JoiningRecord;
      const deepakEnriched = enrichJoiningRecord(deepak, [ramfirncopClient as Client], DEC_01_2026);
      assert.strictEqual(deepakEnriched.daysCompleted, 12);
      assert.strictEqual(deepakEnriched.replacementEndStr, '29-Dec-2026');
      assert.strictEqual(deepakEnriched.replacementRemainingDays, 28);
      assert.strictEqual(deepakEnriched.replacementOwed, true);
      assert.ok(deepakEnriched.replacementBadgeLabel.includes('Replacement owed'));

      const summary = computeBillingSummary([shaluEnriched, deepakEnriched]);
      assert.strictEqual(summary.totalInvoiced, 2360); // Only raised invoice (Deepak), excludes Shalu's Not Raised
      assert.strictEqual(summary.notRaised, 2360);
      assert.strictEqual(summary.notRaisedCount, 1);
      assert.strictEqual(summary.replacementOwedCount, 2);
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

      // Joinings and interviews also roll up into Lined Up & Selected
      const statsWithJoinings = computeClientLiveStats(
        [ramfirncopClient as Client],
        [],
        [],
        [{ candidateId: 'NP-CAN-000043', clientName: 'Ramfirncop' } as JoiningRecord],
        [{ candidateId: 'NP-CAN-000099', clientName: 'Ramfirncop', interviewDate: '01-Dec-2026' } as InterviewItem]
      );
      assert.strictEqual(statsWithJoinings[0].joinedCount, 1);
      assert.strictEqual(statsWithJoinings[0].selectedCount, 1);
      assert.strictEqual(statsWithJoinings[0].linedUpCount, 2);
    });

    it('deduplicates HR records by email and recalculates assigned candidate count', () => {
      const hrs = [
        { 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Assigned Candidate Count': '319' } as HRRecord,
        { 'HR ID': 'HR-9999', 'HR Name': 'Anshu', 'HR Email': 'HR@NOVAPULSE.CO.IN', 'Assigned Candidate Count': '75' } as HRRecord
      ];
      const deduped = deduplicateHRRecords(hrs, []);
      assert.strictEqual(deduped.length, 1);
      assert.strictEqual(deduped[0]['Assigned Candidate Count'], 394);
    });
  });

  describe('Formatters: Timestamps, Months, Names, Connect Status & Synonyms', () => {
    it('formats Firestore Timestamp objects cleanly without printing Timestamp(...)', () => {
      const formatted = formatDateTimeIST({ seconds: 1795944958, nanoseconds: 0 });
      assert.ok(/^\d{2}-[A-Za-z]{3}-\d{4} \d{2}:\d{2}$/.test(formatted));
      assert.ok(!formatted.includes('Timestamp('));
    });

    it('includes current month Dec-2026 in available months sorted newest first and reads Timestamps', () => {
      const novTs = { seconds: Math.floor(Date.UTC(2026, 10, 18, 6, 0, 0) / 1000), nanoseconds: 0 };
      const opts = getAvailableMonthOptions(
        [{ 'Last Updated': '15-Oct-2026' }, { updatedAt: novTs }],
        DEC_01_2026
      );
      assert.strictEqual(opts[0].value, 'Dec-2026');
      assert.strictEqual(opts[1].value, 'Nov-2026');
      assert.strictEqual(opts[2].value, 'Oct-2026');
      assert.strictEqual(matchesMonthFilter({ updatedAt: novTs }, 'Nov-2026'), true);
      assert.strictEqual(matchesMonthFilter({ updatedAt: novTs }, 'Oct-2026'), false);
    });

    it('normalizes person names and strips stray punctuation like Kour.(', () => {
      assert.strictEqual(normalizePersonName('  praveen   kumar '), 'Praveen Kumar');
      assert.strictEqual(normalizePersonName('JUNAID AHMED'), 'Junaid Ahmed');
      assert.strictEqual(normalizePersonName('Manpreet Kour.('), 'Manpreet Kour');
      assert.strictEqual(normalizePersonName('  Asha )  verma. '), 'Asha Verma');
    });

    it('normalizes Connect Status variants into canonical enum', () => {
      assert.strictEqual(normalizeConnectStatus('Not Connected'), 'Not Connect');
      assert.strictEqual(normalizeConnectStatus('not_connected'), 'Not Connect');
      assert.strictEqual(normalizeConnectStatus('Connected'), 'Connect');
      assert.strictEqual(normalizeConnectStatus('Connect'), 'Connect');
      assert.strictEqual(normalizeConnectStatus(''), 'Pending');
    });

    it('maps role synonyms cleanly against dropdown list', () => {
      assert.strictEqual(normalizeRoleWithSynonyms('telecaller'), 'Telecalling / Inside Sales');
      assert.strictEqual(normalizeRoleWithSynonyms('MIS'), 'MIS Executive');
      assert.strictEqual(
        normalizeRoleWithSynonyms('hr', ['HR Executive', 'HR Recruiter', 'Accountant']),
        'HR Recruiter'
      );
    });
  });

  describe('Dashboard Metrics, Interview Health, Soft Delete & Integrity', () => {
    it('caps conversion rates at 100% and computes Overall Conversion from same filtered cohort', () => {
      assert.strictEqual(calcRate(14, 10), '100.0%');
      assert.strictEqual(calcRate(5, 0), '—');

      const candidates = [
        { 'Candidate ID': 'NP-CAN-000001', 'Assigned HR': 'Anshu', 'Client Name': 'Ramfirncop', 'Joining Status': 'Joined', 'Connect Status': 'Connect' },
        { 'Candidate ID': 'NP-CAN-000002', 'Assigned HR': 'Anshu', 'Client Name': 'Ramfirncop', 'Connect Status': 'Connect' },
        { 'Candidate ID': 'NP-CAN-000003', 'Assigned HR': 'Jigyasha', 'Client Name': 'Basecop', 'Record Status': 'Deleted' }
      ] as Candidate[];

      const analytics = computeDashboardAnalytics({
        candidates,
        interviews: [],
        joinings: [
          { candidateId: 'NP-CAN-000001', assignedHR: 'Anshu', clientName: 'Ramfirncop' } as JoiningRecord,
          { candidateId: 'NP-CAN-009999', assignedHR: 'Anshu', clientName: 'Ramfirncop' } as JoiningRecord
        ],
        clients: [ramfirncopClient as Client],
        referenceNow: DEC_01_2026
      });

      // Soft-deleted record NP-CAN-000003 is excluded -> 2 active candidates, 1 cohortJoined -> 50.0%
      assert.strictEqual(analytics.funnel.sourced, 2);
      assert.strictEqual(analytics.funnel.cohortJoined, 1);
      assert.strictEqual(analytics.funnel.joined, 2);
      assert.strictEqual(analytics.overallConversion, '50.0%');
    });

    it('computes Lineups / Scheduled and Interview Attendance from one selector where Attended checks Interview Status only', () => {
      const candidates = [
        { 'Candidate ID': 'NP-CAN-000101', 'Interview Date': '01-Dec-2026', 'Pipeline Stage': 'Interview Attended', 'Interview Status': 'Pending' },
        { 'Candidate ID': 'NP-CAN-000102', 'Interview Date': '01-Dec-2026', 'Interview Status': 'Attended' }
      ] as Candidate[];
      const interviews = [
        { candidateId: 'NP-CAN-000101', interviewDate: '01-Dec-2026', interviewStatus: 'Pending' },
        { candidateId: 'NP-CAN-000102', interviewDate: '01-Dec-2026', interviewStatus: 'Attended' },
        { candidateId: 'NP-CAN-000103', interviewDate: '02-Dec-2026', interviewStatus: 'Rescheduled', designation: 'MIS Executive' }
      ] as InterviewItem[];
      const openings = [
        { 'Opening ID': 'OP-001', 'Position / Role': 'MIS Executive', 'Client Name': 'Basecop Luxgery' } as Opening
      ];

      const norm = buildNormalizedInterviews(interviews, candidates, DEC_01_2026, openings);
      // Opening fallback resolves client for NP-CAN-000103
      const third = norm.find((i) => i.candidateId === 'NP-CAN-000103');
      assert.strictEqual(third?.clientName, 'Basecop Luxgery');

      const health = computeInterviewHealth(candidates, norm);
      assert.strictEqual(health.totalLineups, 3);
      assert.strictEqual(health.attended, 1); // ONLY NP-CAN-000102 has Interview Status === 'Attended'
      assert.strictEqual(health.attendanceRate, '33.3%');
    });

    it('detects >20% candidate drop and orphan interviews/joinings', () => {
      const report = detectDataIntegrityIssues({
        currentCandidateCount: 100,
        lastKnownCandidateCount: 1057,
        candidates: [{ 'Candidate ID': 'NP-CAN-000043' } as Candidate],
        interviews: [
          { candidateId: 'NP-CAN-000043' } as InterviewItem,
          { candidateId: 'NP-CAN-000999' } as InterviewItem
        ],
        joinings: [{ candidateId: 'NP-CAN-000888' } as JoiningRecord]
      });

      assert.ok(report.candidateDropAlert?.triggered);
      assert.ok((report.candidateDropAlert?.dropPercent || 0) > 20);
      assert.strictEqual(report.orphanInterviews.length, 1);
      assert.strictEqual(report.orphanJoinings.length, 1);
      assert.strictEqual(report.totalOrphans, 2);
    });
  });

  describe('HR Registry -> RBAC Account Sync', () => {
    it('builds HR_RECRUITER profile with Active, Must Change Password, and Self Pipeline scope', () => {
      const profile = buildRecruiterRBACProfile({
        hrId: 'NP-HR-003',
        name: 'Ayushi Thapa',
        email: 'AyushiThapa58@gmail.com ',
        activeStatus: 'Active'
      });

      assert.deepStrictEqual(profile, {
        user_id: 'NP-HR-003',
        email: 'ayushithapa58@gmail.com',
        name: 'Ayushi Thapa',
        role: 'HR_RECRUITER',
        status: 'Active',
        dataScope: 'Self Pipeline (ayushithapa58@gmail.com)',
        must_change_password: true,
        failed_attempts: 0,
        locked_until: '',
        last_login: '',
        hrId: 'NP-HR-003'
      });
    });

    it('creates accounts only for missing HRs like Ayushi and never modifies existing accounts', () => {
      const hrs = [
        { 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Active Status': 'Active' },
        { 'HR ID': 'NP-HR-002', 'HR Name': 'Jigyasha', 'HR Email': 'gjigyasa11@gmail.com', 'Active Status': 'Active' },
        { 'HR ID': 'NP-HR-003', 'HR Name': 'Ayushi Thapa', 'HR Email': 'ayushithapa58@gmail.com', 'Active Status': 'Active' }
      ] as HRRecord[];

      const existingUsers = [
        { email: 'HR@novapulse.co.in' },
        { email: 'gjigyasa11@gmail.com' },
        { email: 'novapulse739@gmail.com' }
      ];

      const plan = planMissingRBACAccountsFromHRs(hrs, existingUsers);
      assert.strictEqual(plan.skippedExistingCount, 2);
      assert.strictEqual(plan.toCreate.length, 1);
      assert.strictEqual(plan.toCreate[0].email, 'ayushithapa58@gmail.com');
      assert.strictEqual(plan.toCreate[0].role, 'HR_RECRUITER');
      assert.strictEqual(plan.toCreate[0].must_change_password, true);
      assert.strictEqual(plan.toCreate[0].dataScope, 'Self Pipeline (ayushithapa58@gmail.com)');
    });
  });

  describe('HR Reassignment Resolution & Leaderboard Scoping', () => {
    const hrs = [
      { 'HR ID': 'NP-HR-001', 'HR Name': 'Anshu', 'HR Email': 'hr@novapulse.co.in', 'Active Status': 'Active' },
      { 'HR ID': 'NP-HR-002', 'HR Name': 'Jigyasha', 'HR Email': 'gjigyasa11@gmail.com', 'Active Status': 'Active' },
      { 'HR ID': 'NP-HR-003', 'HR Name': 'Ayushi Thapa', 'HR Email': 'ayushithapa58@gmail.com', 'Active Status': 'Active' }
    ] as HRRecord[];

    const rbacUsers = [
      { uid: 'uid-anshu', name: 'Anshu', email: 'hr@novapulse.co.in', role: 'HR_RECRUITER' as const, status: 'Active' as const },
      { uid: 'uid-jigyasa', name: 'Jigyasha', email: 'gjigyasa11@gmail.com', role: 'HR_RECRUITER' as const, status: 'Active' as const },
      { uid: 'uid-ayushi', name: 'Ayushi Thapa', email: 'ayushithapa58@gmail.com', role: 'HR_RECRUITER' as const, status: 'Active' as const }
    ];

    it('resolves Anshu, Ayushi Thapa, and Jigyasha to their exact emails and returns null for unknown HR', () => {
      assert.deepStrictEqual(resolveRecruiterByNameOrEmail('Ayushi Thapa', hrs, rbacUsers), {
        hrName: 'Ayushi Thapa',
        hrEmail: 'ayushithapa58@gmail.com',
        uid: 'uid-ayushi'
      });
      assert.deepStrictEqual(resolveRecruiterByNameOrEmail('Anshu', hrs, rbacUsers), {
        hrName: 'Anshu',
        hrEmail: 'hr@novapulse.co.in',
        uid: 'uid-anshu'
      });
      assert.deepStrictEqual(resolveRecruiterByNameOrEmail('Jigyasha', hrs, rbacUsers), {
        hrName: 'Jigyasha',
        hrEmail: 'gjigyasa11@gmail.com',
        uid: 'uid-jigyasa'
      });
      assert.strictEqual(resolveRecruiterByNameOrEmail('Unknown Recruiter', hrs, rbacUsers), null);
      assert.strictEqual(resolveRecruiterByNameOrEmail('', hrs, rbacUsers), null);
    });

    it('computes Sourced = 5 on leaderboard for Ayushi Thapa after reassigning 5 candidates', () => {
      const assignable = getAssignableRecruiters(hrs, rbacUsers);
      assert.strictEqual(assignable.length, 3);

      const candidates = ['NP-CAN-001163', 'NP-CAN-001164', 'NP-CAN-001165', 'NP-CAN-001166', 'NP-CAN-001167'].map(
        (id) =>
          ({
            'Candidate ID': id,
            'Assigned HR': 'Ayushi Thapa',
            'HR Email': 'ayushithapa58@gmail.com',
            'Record Status': 'Active'
          }) as Candidate
      );

      const cards = computeRecruiterScorecards(
        assignable.map((r) => r.hrName),
        candidates,
        [],
        []
      );
      const ayushiCard = cards.find((c) => c.hrName === 'Ayushi Thapa');
      assert.strictEqual(ayushiCard?.sourced, 5);
    });
  });

  describe('Pipeline Logic, Validation, Test Flagging & Filter Consistency', () => {
    it('auto-sets Connect Status = Connect for progressed dispositions and stages', () => {
      assert.strictEqual(
        shouldAutoConnectCandidate({
          'Connect Status': 'Pending',
          'Calling Disposition': 'Interested'
        }),
        true
      );
      assert.strictEqual(
        shouldAutoConnectCandidate({
          'Connect Status': 'Pending',
          'Calling Disposition': 'Call Back'
        }),
        true
      );
      assert.strictEqual(
        shouldAutoConnectCandidate({
          'Connect Status': 'Pending',
          'Calling Disposition': 'Not Interested'
        }),
        true
      );
      assert.strictEqual(
        shouldAutoConnectCandidate({
          'Connect Status': 'Pending',
          'Pipeline Stage': 'Interview Scheduled'
        }),
        true
      );
      assert.strictEqual(
        shouldAutoConnectCandidate({
          'Connect Status': 'Pending',
          'Calling Disposition': 'Ringing No Response',
          'Pipeline Stage': 'Assigned – Not Called'
        }),
        false
      );
    });

    it('auto-transitions Unassigned <-> Assigned – Not Called on HR assignment/unassignment', () => {
      assert.strictEqual(
        resolveAutoPipelineStage({
          assignedHR: 'Ayushi Thapa',
          currentStage: 'Unassigned'
        }),
        'Assigned – Not Called'
      );
      assert.strictEqual(
        resolveAutoPipelineStage({
          assignedHR: '',
          previousHR: 'Ayushi Thapa',
          currentStage: 'Assigned – Not Called'
        }),
        'Unassigned'
      );
      // Preserves advanced stages when HR is reassigned
      assert.strictEqual(
        resolveAutoPipelineStage({
          assignedHR: 'Jigyasha',
          previousHR: 'Ayushi Thapa',
          currentStage: 'Interview Scheduled'
        }),
        undefined
      );
    });

    it('rejects scheduling interviews with missing Client Name, Assigned HR, or Role', () => {
      assert.strictEqual(
        validateInterviewSchedulingFields({
          clientName: 'Client not set',
          assignedHR: 'Ayushi Thapa',
          designation: 'Telecaller',
          interviewDate: '2026-12-02',
          requireDate: true
        }).valid,
        false
      );
      assert.strictEqual(
        validateInterviewSchedulingFields({
          clientName: 'HDFC Bank',
          assignedHR: 'Unassigned',
          designation: 'Telecaller',
          interviewDate: '2026-12-02',
          requireDate: true
        }).valid,
        false
      );
      assert.strictEqual(
        validateInterviewSchedulingFields({
          clientName: 'HDFC Bank',
          assignedHR: 'Ayushi Thapa',
          designation: 'General',
          interviewDate: '2026-12-02',
          requireDate: true
        }).valid,
        false
      );
      assert.strictEqual(
        validateInterviewSchedulingFields({
          clientName: 'HDFC Bank',
          assignedHR: 'Ayushi Thapa',
          designation: 'Telecaller',
          interviewDate: '2026-12-02',
          requireDate: true
        }).valid,
        true
      );
    });

    it('treats initial booking as 0 reschedules and flags >= 2 reschedules cleanly', () => {
      const candidates: Candidate[] = [
        {
          'Candidate ID': 'NP-CAN-001001',
          'Candidate Name': 'Asha Devi',
          'Assigned HR': 'Ayushi Thapa',
          'Client Name': 'HDFC Bank',
          'Interview Date': '2026-12-02',
          'Interview Status': 'Scheduled',
          'Record Status': 'Active'
        } as Candidate,
        {
          'Candidate ID': 'NP-CAN-001002',
          'Candidate Name': 'Rohan Verma',
          'Assigned HR': 'Ayushi Thapa',
          'Client Name': 'HDFC Bank',
          'Interview Date': '2026-12-03',
          'Interview Status': 'Rescheduled',
          'Record Status': 'Active'
        } as Candidate
      ];
      const interviews: InterviewItem[] = [
        {
          interviewId: 'INT-1',
          candidateId: 'NP-CAN-001001',
          candidateName: 'Asha Devi',
          interviewDate: '2026-12-02',
          interviewStatus: 'Scheduled',
          assignedHR: 'Anshu'
        } as InterviewItem,
        {
          interviewId: 'INT-2',
          candidateId: 'NP-CAN-001002',
          candidateName: 'Rohan Verma',
          interviewDate: '2026-12-03',
          interviewStatus: 'Rescheduled',
          rescheduleCount: 2,
          assignedHR: 'Ayushi Thapa'
        } as InterviewItem
      ];

      const normalized = buildNormalizedInterviews(interviews, candidates, DEC_01_2026);
      const first = normalized.find((i) => i.candidateId === 'NP-CAN-001001');
      const second = normalized.find((i) => i.candidateId === 'NP-CAN-001002');
      assert.strictEqual(first?.rescheduleCount, 0);
      assert.strictEqual(first?.attemptCount, 0);
      // Credits current Assigned HR from Candidate Master rather than stale interview snapshot
      assert.strictEqual(first?.assignedHR, 'Ayushi Thapa');
      assert.strictEqual(formatRoleDisplay(first?.designation), '-');
      assert.strictEqual(second?.rescheduleCount, 2);

      const health = computeInterviewHealth(candidates, normalized);
      assert.strictEqual(health.highRescheduled.length, 1);
    });

    it('includes Today and Tomorrow in This Week IST filter', () => {
      assert.strictEqual(isInterviewInThisWeekIST('2026-12-01', 'Pending', DEC_01_2026), true);
      assert.strictEqual(isInterviewInThisWeekIST('2026-12-02', 'Scheduled', DEC_01_2026), true);
      assert.strictEqual(isInterviewInThisWeekIST('2026-12-07', 'Scheduled', DEC_01_2026), true);
      assert.strictEqual(isInterviewInThisWeekIST('2026-12-08', 'Scheduled', DEC_01_2026), false);
      assert.strictEqual(isInterviewInThisWeekIST('2026-11-30', 'Pending', DEC_01_2026), false);
    });

    it('excludes test candidates (NP-CAN-002516 / Anshu Test), enforces subset funnel invariant, and filters leaderboard', () => {
      const candidates: Candidate[] = [
        {
          'Candidate ID': 'NP-CAN-002516',
          'Candidate Name': 'Anshu Test',
          'Connect Status': 'Connect',
          'Calling Disposition': 'Interested',
          'Pipeline Stage': 'Interview Scheduled',
          'Assigned HR': 'Anshu',
          'Client Name': 'HDFC Bank',
          'Record Status': 'Active'
        } as Candidate,
        {
          'Candidate ID': 'NP-CAN-001010',
          'Candidate Name': 'Deepak Sharma',
          'Connect Status': 'Pending', // Legacy bug: Interested without Connect Status = Connect
          'Calling Disposition': 'Interested',
          'Pipeline Stage': 'Interview Scheduled',
          'Interview Date': '2026-12-02',
          'Interview Status': 'Scheduled',
          'Assigned HR': 'Ayushi Thapa',
          'Client Name': 'HDFC Bank',
          'Entry Date': '2026-12-01',
          'Record Status': 'Active'
        } as Candidate,
        {
          'Candidate ID': 'NP-CAN-001011',
          'Candidate Name': 'Priya Singh',
          'Connect Status': 'Connect',
          'Calling Disposition': 'Interested',
          'Pipeline Stage': 'Joined',
          'Selection Status': 'Selected',
          'Joining Status': 'Joined',
          'Assigned HR': 'Jigyasha',
          'Client Name': 'Axis Bank',
          'Entry Date': '2026-12-01',
          'Record Status': 'Active'
        } as Candidate
      ];

      const metrics = computeDashboardAnalytics({
        candidates,
        interviews: [],
        joinings: [],
        clients: [],
        hrs: [
          { 'HR ID': 'HR-1', 'HR Name': 'Ayushi Thapa', 'HR Email': 'ayushithapa58@gmail.com', 'Active Status': 'Active' } as HRRecord,
          { 'HR ID': 'HR-2', 'HR Name': 'Jigyasha', 'HR Email': 'gjigyasa11@gmail.com', 'Active Status': 'Active' } as HRRecord
        ],
        filters: { hr: 'Ayushi Thapa', client: '', month: '2026-12' },
        referenceNow: DEC_01_2026
      });

      // Only Deepak matches Ayushi Thapa (Anshu Test excluded; Priya is Jigyasha)
      assert.strictEqual(metrics.funnel.sourced, 1);
      assert.ok(metrics.funnel.connected >= metrics.funnel.interested);
      assert.ok(metrics.funnel.interested >= metrics.funnel.interviewScheduled);
      assert.strictEqual(metrics.leaderboard.length, 1);
      assert.strictEqual(metrics.leaderboard[0].hrName, 'Ayushi Thapa');
      assert.strictEqual(metrics.leaderboard[0].rank, 1);
      assert.strictEqual(calcRate(1, 0), '—');
    });

    it('computes opening & client pipeline counts across Opening ID, Lined up alias, and Client+Role matching', () => {
      const op: Partial<Opening> = normalizeOpeningRecord({
        'Opening ID': 'OP-001',
        'Position / Role': 'MIS Executive',
        'Client Name': 'Basecop Luxgery',
        clientId: 'CL-008',
        Status: 'Open',
        'No. of Vacancies': 2
      });

      const candidates: Candidate[] = [
        {
          'Candidate ID': 'NP-CAN-002001',
          'Candidate Name': 'Aarav',
          'Opening ID': 'OP-001',
          'Client Name': 'Basecop Luxgery',
          clientId: 'CL-008',
          'Designation Applied': 'MIS Executive',
          'Pipeline Stage': 'Lined up',
          'Interview Date': '2026-12-05',
          'Record Status': 'Active'
        } as Candidate,
        {
          'Candidate ID': 'NP-CAN-002002',
          'Candidate Name': 'Neha',
          'Client Name': 'Basecop Luxgery',
          'Designation Applied': 'MIS Executive',
          'Pipeline Stage': 'Joined',
          'Selection Status': 'Selected',
          'Joining Status': 'Joined',
          'Record Status': 'Active'
        } as Candidate
      ];

      const opCounts = computeOpeningPipelineCounts([op as Opening], candidates, [], []);
      assert.strictEqual(opCounts['OP-001'].linedUp, 2);
      assert.strictEqual(opCounts['OP-001'].selected, 1);
      assert.strictEqual(opCounts['OP-001'].joined, 1);

      const clientStats = computeClientLiveStats(
        [{ clientId: 'CL-008', clientName: 'Basecop Luxgery' } as Client],
        [op as Opening],
        candidates,
        []
      );
      assert.strictEqual(clientStats[0].activeOpeningsCount, 1);
      assert.strictEqual(clientStats[0].linedUpCount, 2);
      assert.strictEqual(clientStats[0].selectedCount, 1);
      assert.strictEqual(clientStats[0].joinedCount, 1);
    });

    it('applies Opening Commercials (One Month Salary / Fixed / % CTC, Guarantee, Payment Terms) to Billing & Joinings', () => {
      const opWithCommercials = normalizeOpeningRecord({
        'Opening ID': 'OP-099',
        'Position / Role': 'Accountant',
        'Client Name': 'Mediseller',
        clientId: 'CL-018',
        salaryMin: 28000,
        salaryMax: 32000,
        feeType: 'One Month Salary',
        replacementGuarantee: '60 days',
        paymentTerms: '15 days after joining',
        'Experience Required': 'Fluent Excel + Tally preferred',
        'Skills Required': 'Tally, GST, Excel',
        assignMode: 'all_hr'
      });

      assert.strictEqual(opWithCommercials.assignMode, 'all_hr');
      assert.deepStrictEqual(opWithCommercials.skills, ['Tally', 'GST', 'Excel']);
      assert.ok(opWithCommercials.notes?.includes('Fluent Excel + Tally preferred'));

      const joining: JoiningRecord = {
        candidateId: 'NP-CAN-002900',
        candidateName: 'Ramesh',
        clientId: 'CL-018',
        clientName: 'Mediseller',
        openingId: 'OP-099',
        designation: 'Accountant',
        assignedHR: 'Ayushi Thapa',
        joiningDate: '2026-12-01',
        annualCtc: 360000,
        feeType: '',
        feeValue: '',
        daysCompleted: 0,
        invoiceDueDate: '',
        replacementEnds: '',
        invoiceAmount: '',
        employmentStatus: 'Active',
        exitDate: '',
        earlyExitDecision: '',
        invoiceStatus: 'Invoiced',
        invoiceNo: 'INV-099',
        invoiceDate: '2026-12-02',
        paymentReceivedOn: '',
        replacementCandidateId: '',
        billingStatus: '',
        replacementStatus: '',
        remarks: ''
      };

      const enriched = enrichJoiningRecord(joining, [], new Date(Date.UTC(2026, 11, 5, 6, 30, 0)), [opWithCommercials]);
      assert.strictEqual(enriched.invoice.baseAmount, 30000);
      assert.strictEqual(enriched.invoice.totalAmount, 35400);
      assert.strictEqual(enriched.replacementEndStr, '30-Jan-2027');
      assert.strictEqual(enriched.computedInvoiceDueDate, '16-Dec-2026');
    });
  });
});
