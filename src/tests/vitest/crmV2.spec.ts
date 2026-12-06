import { describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import {
  isValidIndianMobile,
  normalizePhoneNumber
} from '../../utils/formatters';
import {
  buildCandidateKeyDocs,
  extractCandidateKeys,
  findCandidateDuplicateMatch,
  formatCsvDuplicateReason,
  formatDuplicateBlockError,
  normalizeEmailStrict
} from '../../utils/candidateKeys';
import {
  applyCandidateSaveRules,
  DEFAULT_DISPOSITION_RULES,
  getAllowedSubDispositions
} from '../../utils/dispositionRules';
import {
  auditFromFirestore,
  candidateFromFirestore,
  candidateToFirestore,
  duplicateFromFirestore,
  hrFromFirestore,
  toTimestampOrNull
} from '../../utils/crmSchema';
import { computeDashboardAnalytics } from '../../utils/crmMetrics';
import type { Candidate } from '../../types';

describe('Part 1 — Strict Normalization, Unique Candidate Keys & Duplicate Blocking', () => {
  it('normalizes valid Indian mobile formats strictly without slicing >12-digit numbers', () => {
    expect(normalizePhoneNumber('+91 98765 43210')).toBe('9876543210');
    expect(normalizePhoneNumber('09876543210')).toBe('9876543210');
    expect(normalizePhoneNumber('9109876543210')).toBe('9876543210');
    expect(isValidIndianMobile('9876543210')).toBe(true);
    expect(isValidIndianMobile('5876543210')).toBe(false);
    // 14-digit invalid number is NOT sliced to 10 digits anymore
    expect(isValidIndianMobile('99919876543210')).toBe(false);
  });

  it('normalizes email strictly and extracts all candidateKeys across phone/alt/email', () => {
    expect(normalizeEmailStrict('  Deepak.Kumar@GMAIL.com ')).toBe('deepak.kumar@gmail.com');
    expect(normalizeEmailStrict('-')).toBe('');

    const keys = extractCandidateKeys({
      candidateId: 'NP-CAN-001162',
      mobile: '+91 98765 43210',
      alternateMobile: '09123456789',
      email: 'DEEPAK@EXAMPLE.COM'
    });
    expect(keys.map((k) => k.keyId)).toEqual([
      'phone_9876543210',
      'phone_9123456789',
      'email_deepak@example.com'
    ]);

    const keyDocs = buildCandidateKeyDocs({
      candidateId: 'NP-CAN-001162',
      candidateName: 'Deepak',
      assignedHR: 'Ayushi Thapa',
      hrEmail: 'ayushithapa58@gmail.com',
      mobile: '9876543210'
    });
    expect(keyDocs[0]).toMatchObject({
      keyId: 'phone_9876543210',
      candidateId: 'NP-CAN-001162',
      candidateName: 'Deepak',
      ownerHr: 'Ayushi Thapa',
      ownerHrEmail: 'ayushithapa58@gmail.com'
    });
  });

  it('cross-matches active candidates and skips soft-deleted or self-ID during edit', () => {
    const existing = [
      {
        candidateId: 'NP-CAN-001162',
        candidateName: 'Deepak',
        mobile: '9876543210',
        alternateMobile: '9123456789',
        email: 'deepak@example.com',
        assignedHR: 'Ayushi Thapa',
        recordStatus: 'Active'
      },
      {
        candidateId: 'NP-CAN-009999',
        candidateName: 'Deleted User',
        mobile: '9000011111',
        alternateMobile: '',
        email: 'deleted@example.com',
        assignedHR: 'Anshu',
        recordStatus: 'Deleted'
      }
    ] as Candidate[];

    const match1 = findCandidateDuplicateMatch({
      mobile: '+91 9123456789',
      existingCandidates: existing
    });
    expect(match1?.matchedCandidateId).toBe('NP-CAN-001162');
    expect(match1?.matchField).toBe('Mobile Number');
    expect(formatDuplicateBlockError({
      candidateId: 'NP-CAN-001162',
      candidateName: 'Deepak',
      ownerHr: 'Ayushi Thapa'
    })).toBe('Candidate already exists: NP-CAN-001162 – Deepak (Owner HR: Ayushi Thapa)');
    expect(formatCsvDuplicateReason({
      candidateId: 'NP-CAN-001162',
      candidateName: 'Deepak',
      ownerHr: 'Ayushi Thapa'
    })).toBe('Already exists as NP-CAN-001162 – Deepak (Owner HR: Ayushi Thapa)');

    // Ignore deleted candidates
    const deletedMatch = findCandidateDuplicateMatch({
      mobile: '9000011111',
      existingCandidates: existing
    });
    expect(deletedMatch).toBeNull();

    // Ignore same candidateId during edit
    const selfEdit = findCandidateDuplicateMatch({
      candidateIdToIgnore: 'NP-CAN-001162',
      mobile: '9876543210',
      email: 'deepak@example.com',
      existingCandidates: existing
    });
    expect(selfEdit).toBeNull();
  });
});

describe('Part 2 — Typed Canonical Schema, Zero Read Mutation & Timestamps', () => {
  it('converts dates into Firestore Timestamps and reads legacy/camelCase without mutating calling fields', () => {
    const legacyRaw = {
      'Candidate ID': 'NP-CAN-001162',
      'Candidate Name': 'Deepak',
      'Mobile Number': '9876543210',
      'Calling Disposition': 'Interested',
      'Connect Status': 'Pending',
      'Pipeline Stage': 'Unassigned',
      'Assigned HR': 'Ayushi Thapa',
      'Entry Date': '2026-12-01',
      'Record Status': 'Active'
    };

    const parsed = candidateFromFirestore('NP-CAN-001162', legacyRaw);
    // CRITICAL Part 3 guarantee: reading NEVER silently rewrites Connect Status or Pipeline Stage
    expect(parsed.connectStatus).toBe('Pending');
    expect(parsed.pipelineStage).toBe('Unassigned');
    expect(parsed.callingDisposition).toBe('Interested');
    expect(parsed.entryDate).toBe('01-Dec-2026');

    const written = candidateToFirestore(parsed, { isCreate: true, userEmail: 'admin@novapulse.co.in' });
    expect(written.candidateId).toBe('NP-CAN-001162');
    expect(written.entryDate).toBeInstanceOf(Timestamp);
    expect(written['Candidate ID']).toBeUndefined();
    expect(written['Record Version']).toBeUndefined();
    expect(written['Source Spreadsheet']).toBeUndefined();
  });

  it('converts HRs, audits (with entity), and duplicates cleanly', () => {
    const hr = hrFromFirestore('NP-HR-003', {
      'HR Name': 'Ayushi Thapa',
      'HR Email': 'AYUSHITHAPA58@GMAIL.COM',
      'Active Status': 'Active',
      'Assigned Candidate Count': '12'
    });
    expect(hr.hrEmail).toBe('ayushithapa58@gmail.com');
    expect(hr.assignedCandidateCount).toBe(12);

    const audit = auditFromFirestore('aud-1', {
      'Candidate ID': 'NP-CAN-001162',
      Action: 'RULE_DERIVED',
      'Updated By': 'admin@novapulse.co.in',
      'Source Spreadsheet': 'CANDIDATES'
    });
    expect(audit.entity).toBe('candidates');

    const dup = duplicateFromFirestore('dup-1', {
      'Matched Candidate ID': 'NP-CAN-001162',
      'Action Source': 'CSV_IMPORT',
      Decision: 'REJECTED'
    });
    expect(dup.matchedCandidateId).toBe('NP-CAN-001162');
    expect(dup.decision).toBe('REJECTED');

    expect(toTimestampOrNull('02/12/2026 22:37:55')).toBeInstanceOf(Timestamp);
  });
});

describe('Part 3 — Explicit Save-Time Disposition Rules & Raw Unclamped Dashboard', () => {
  it('defines canonical 6 Calling Dispositions starting with Not Called', () => {
    expect(DEFAULT_DISPOSITION_RULES.map((d) => d.disposition)).toEqual([
      'Not Called',
      'Interested',
      'Call Back',
      'Not Interested',
      'Not Prospect',
      'Not Connected'
    ]);
    expect(getAllowedSubDispositions('Interested').map((s) => s.subDisposition)).toEqual([
      'Interested',
      'Interview Schedule'
    ]);
  });

  it('derives Interview Schedule fields + audits cleanly when saved by user', () => {
    const res = applyCandidateSaveRules({
      existing: {
        candidateId: 'NP-CAN-001',
        callingDisposition: 'Not Called',
        connectStatus: 'Pending',
        pipelineStage: 'Assigned – Not Called',
        interviewStatus: ''
      },
      incomingPatch: {
        callingDisposition: 'Interested',
        subDisposition: 'Interview Schedule'
      }
    });

    expect(res.resolvedPatch.callStatus).toBe('Lineup');
    expect(res.resolvedPatch.pipelineStage).toBe('Interview Scheduled');
    expect(res.resolvedPatch.connectStatus).toBe('Connect');
    expect(res.resolvedPatch.interviewStatus).toBe('Pending');
    expect(res.derivedChanges.length).toBeGreaterThanOrEqual(3);
    expect(res.derivedChanges.some((d) => d.field === 'pipelineStage' && d.newValue === 'Interview Scheduled')).toBe(true);
  });

  it('does not clamp dashboard funnel numbers with min/max when stored data has gaps', () => {
    const analytics = computeDashboardAnalytics({
      candidates: [
        {
          candidateId: 'NP-CAN-001',
          candidateName: 'Unmigrated Record',
          connectStatus: 'Pending',
          callingDisposition: 'Interested',
          pipelineStage: 'Interview Scheduled',
          assignedHR: 'Ayushi Thapa',
          recordStatus: 'Active'
        } as Candidate
      ],
      interviews: [],
      joinings: [],
      clients: []
    });

    // Stored Connect Status = Pending => connected MUST be 0 even if interested = 1 and interviewScheduled = 1
    expect(analytics.funnel.sourced).toBe(1);
    expect(analytics.funnel.connected).toBe(0);
    expect(analytics.funnel.interested).toBe(1);
    expect(analytics.funnel.interviewScheduled).toBe(1);
  });
});
