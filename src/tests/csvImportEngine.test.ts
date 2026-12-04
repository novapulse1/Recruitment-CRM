import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { Candidate, Client, HRRecord } from '../types';
import { validateAndNormalizeCsvRows, buildCsvImportPlan, chunkArray } from '../utils/csvImportEngine.ts';

describe('CSV Import Engine (ID preservation, Upsert, Validation & Normalization)', () => {
  const existingCandidates: Candidate[] = [
    {
      'Candidate ID': 'NP-CAN-000043',
      'Candidate Name': 'Deepak Kumar',
      'Mobile Number': '9876543210',
      'Alternate Mobile': '',
      'Email ID': 'deepak@example.com',
      'Pipeline Stage': 'Interested',
      'Record Version': 2
    } as Candidate
  ];

  const clients: Client[] = [
    { clientId: 'CL-001', clientName: 'HDFC Bank' } as Client
  ];

  const mapping: Record<string, string> = {
    'Candidate ID': 'Candidate ID',
    'Candidate Name': 'Candidate Name',
    'Mobile Number': 'Mobile Number',
    'Email ID': 'Email ID',
    'Role': 'Designation Applied',
    'Client Name': 'Client Name',
    'Connect Status': 'Connect Status'
  };

  it('preserves valid non-existent Candidate IDs and only marks rows without IDs as needing ID reservation', () => {
    const rawRows = [
      {
        'Candidate ID': 'NP-CAN-000012',
        'Candidate Name': 'Manpreet Kour.(',
        'Mobile Number': '+91 9811122233',
        'Email ID': 'manpreet@example.com',
        'Role': 'tele caller',
        'Client Name': 'HDFC Bank',
        'Connect Status': 'Not Connected'
      },
      {
        'Candidate ID': '',
        'Candidate Name': 'Ravi Verma',
        'Mobile Number': '9822233344',
        'Email ID': 'ravi@example.com',
        'Role': 'bda',
        'Client Name': 'HDFC Bank',
        'Connect Status': 'Connect'
      }
    ];

    const validated = validateAndNormalizeCsvRows({
      rawRows,
      columnMapping: mapping,
      existingCandidates,
      allowedRoles: ['Telecalling / Inside Sales', 'Business Development Associate']
    });

    assert.strictEqual(validated[0].extracted['Candidate Name'], 'Manpreet Kour');
    assert.strictEqual(validated[0].extracted['Designation Applied'], 'Telecalling / Inside Sales');
    assert.strictEqual(validated[0].extracted['Connect Status'], 'Not Connect');
    assert.strictEqual(validated[1].extracted['Designation Applied'], 'Business Development Associate');

    const plan = buildCsvImportPlan({
      validatedRows: validated,
      duplicateStrategy: 'skip',
      clients,
      detectedByEmail: 'admin@novapulse.co.in'
    });

    assert.strictEqual(plan.toCreateWithPreservedId.length, 1);
    assert.strictEqual(plan.toCreateWithPreservedId[0]['Candidate ID'], 'NP-CAN-000012');
    assert.strictEqual(plan.toCreateNeedingNewId.length, 1);
    assert.strictEqual(plan.highestImportedIdNum, 12);
  });

  it('supports Upsert by Candidate ID (updates existing matching ID, creates missing ID)', () => {
    const rawRows = [
      {
        'Candidate ID': 'NP-CAN-000043',
        'Candidate Name': 'Deepak Kumar',
        'Mobile Number': '9876543210',
        'Email ID': 'deepak@example.com',
        'Role': 'Sales Executive',
        'Client Name': 'HDFC Bank',
        'Connect Status': 'Connect'
      },
      {
        'Candidate ID': 'NP-CAN-000250',
        'Candidate Name': 'Neha Singh',
        'Mobile Number': '9833344455',
        'Email ID': 'neha@example.com',
        'Role': 'Customer Support',
        'Client Name': 'HDFC Bank',
        'Connect Status': 'Pending'
      }
    ];

    const validated = validateAndNormalizeCsvRows({
      rawRows,
      columnMapping: mapping,
      existingCandidates,
      upsertById: true
    });

    assert.strictEqual(validated[0].status, 'UpsertUpdate');
    assert.strictEqual(validated[1].status, 'Ready');

    const plan = buildCsvImportPlan({
      validatedRows: validated,
      duplicateStrategy: 'skip',
      clients,
      detectedByEmail: 'admin@novapulse.co.in'
    });

    assert.strictEqual(plan.toUpdate.length, 1);
    assert.strictEqual(plan.toUpdate[0].candidateId, 'NP-CAN-000043');
    assert.strictEqual(plan.updatedByIdCount, 1);
    assert.strictEqual(plan.toCreateWithPreservedId.length, 1);
    assert.strictEqual(plan.toCreateWithPreservedId[0]['Candidate ID'], 'NP-CAN-000250');
    assert.strictEqual(plan.highestImportedIdNum, 250);
  });

  it('detects invalid mobile, email, Candidate ID format and logs phone/email duplicates', () => {
    const rawRows = [
      {
        'Candidate ID': 'BAD-ID',
        'Candidate Name': 'Invalid Row',
        'Mobile Number': '12345',
        'Email ID': 'not-an-email'
      },
      {
        'Candidate ID': '',
        'Candidate Name': 'Deepak Clone',
        'Mobile Number': '9876543210',
        'Email ID': 'clone@example.com'
      }
    ];

    const validated = validateAndNormalizeCsvRows({
      rawRows,
      columnMapping: mapping,
      existingCandidates
    });

    assert.strictEqual(validated[0].status, 'Error');
    assert.ok(validated[0].errorMessages.length >= 3);
    assert.strictEqual(validated[1].status, 'Duplicate');

    const plan = buildCsvImportPlan({
      validatedRows: validated,
      duplicateStrategy: 'skip',
      clients,
      detectedByEmail: 'admin@novapulse.co.in'
    });

    assert.strictEqual(plan.invalidCount, 1);
    assert.strictEqual(plan.duplicateByPhoneOrEmailCount, 1);
    assert.strictEqual(plan.duplicateLogs.length, 1);
    assert.strictEqual(plan.duplicateLogs[0]['Matched Candidate ID'], 'NP-CAN-000043');
    assert.strictEqual(plan.duplicateLogs[0]['Match Type'], 'Mobile Number');
  });

  it('chunks arrays into batches of 30 and 450 cleanly', () => {
    const items = Array.from({ length: 950 }, (_, i) => i + 1);
    assert.strictEqual(chunkArray(items, 450).length, 3);
    assert.strictEqual(chunkArray(items, 450)[0].length, 450);
    assert.strictEqual(chunkArray(items, 450)[2].length, 50);
    assert.strictEqual(chunkArray(items.slice(0, 65), 30).length, 3);
  });

  it('auto-resolves HR Email, assigns Assigned – Not Called when HR present, auto-connects progressed rows, and counts missing optional fields', () => {
    const rawRows = [
      {
        'Candidate ID': '',
        'Candidate Name': 'Ritu Sharma!!',
        'Mobile Number': '9822334455',
        'Email ID': 'ritu@example.com',
        'Role': 'Telecaller',
        'Client Name': 'HDFC Bank',
        'Assigned HR': 'Ayushi Thapa',
        'Calling Disposition': 'Interested',
        'Connect Status': 'Pending'
      },
      {
        'Candidate ID': '',
        'Candidate Name': 'Aman Gupta',
        'Mobile Number': '9822334466',
        'Email ID': '',
        'Role': '',
        'Client Name': '',
        'Assigned HR': '',
        'Calling Disposition': '',
        'Connect Status': ''
      }
    ];

    const extendedMapping = {
      ...mapping,
      'Assigned HR': 'Assigned HR',
      'Calling Disposition': 'Calling Disposition'
    };

    const validated = validateAndNormalizeCsvRows({
      rawRows,
      columnMapping: extendedMapping,
      existingCandidates,
      availableClientNames: ['HDFC Bank'],
      uniqueHRs: ['Ayushi Thapa'],
      hrs: [{ 'HR ID': 'HR-1', 'HR Name': 'Ayushi Thapa', 'HR Email': 'ayushithapa58@gmail.com', 'Active Status': 'Active' } as HRRecord],
      allowedRoles: ['Telecaller']
    });

    assert.strictEqual(validated[0].extracted['Candidate Name'], 'Ritu Sharma');
    assert.strictEqual(validated[0].extracted['HR Email'], 'ayushithapa58@gmail.com');
    assert.strictEqual(validated[0].extracted['Pipeline Stage'], 'Assigned – Not Called');
    assert.strictEqual(validated[0].extracted['Connect Status'], 'Connect');

    assert.strictEqual(validated[1].extracted['Pipeline Stage'], 'Unassigned');

    const plan = buildCsvImportPlan({
      validatedRows: validated,
      duplicateStrategy: 'skip',
      clients,
      detectedByEmail: 'admin@novapulse.co.in'
    });

    assert.strictEqual(plan.missingFieldCounts.missingClient, 1);
    assert.strictEqual(plan.missingFieldCounts.missingHR, 1);
    assert.strictEqual(plan.missingFieldCounts.missingRole, 1);
    assert.strictEqual(plan.missingFieldCounts.missingIndustry, 2);
  });
});
