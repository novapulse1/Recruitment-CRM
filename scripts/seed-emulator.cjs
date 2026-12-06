/**
 * NovaPulse CRM - Firebase Emulator Seed Script
 *
 * Populates local Auth Emulator (127.0.0.1:9099) & Firestore Emulator (127.0.0.1:8080)
 * with realistic test accounts (all 6 roles), HRs, clients, openings, ~50 candidates
 * (including intentional regression cases & legacy edge cases), matching candidateKeys,
 * interviews, joinings, leads, dropdowns, and config docs.
 *
 * STRICTLY EMULATOR-ONLY.
 */

const path = require('path');
const { initializeApp } = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'app'));
const {
  getFirestore,
  connectFirestoreEmulator,
  Timestamp,
  doc,
  deleteDoc,
  updateDoc,
  writeBatch
} = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'firestore'));
const {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword
} = require(path.resolve(__dirname, '..', 'frontend', 'node_modules', 'firebase', 'auth'));

const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const PROJECT_ID = 'novapulse-crm';
const TEST_PASS = 'TestPass@123';

if (!AUTH_HOST.startsWith('127.0.0.1') && !AUTH_HOST.startsWith('localhost')) {
  throw new Error(`Refusing to seed non-local Auth host: ${AUTH_HOST}`);
}
if (!FIRESTORE_HOST.startsWith('127.0.0.1') && !FIRESTORE_HOST.startsWith('localhost')) {
  throw new Error(`Refusing to seed non-local Firestore host: ${FIRESTORE_HOST}`);
}

const TEAM_ACCOUNTS = [
  { uid: 'uid-superadmin', user_id: 'superadmin', email: 'novapulse739@gmail.com', name: 'Super Administrator', role: 'SUPER_ADMIN', status: 'Active' },
  { uid: 'uid-admin', user_id: 'admin', email: 'admin@novapulse.co.in', name: 'Recruitment Admin', role: 'ADMIN', status: 'Active' },
  { uid: 'uid-manager', user_id: 'manager', email: 'manager@novapulse.co.in', name: 'Recruitment Manager', role: 'RECRUITMENT_MANAGER', status: 'Active', teamRecruiterEmails: ['hr@novapulse.co.in', 'ayushithapa58@gmail.com'] },
  { uid: 'uid-anshu', user_id: 'NP-HR-001', email: 'hr@novapulse.co.in', name: 'Anshu', role: 'HR_RECRUITER', status: 'Active', hrId: 'NP-HR-001' },
  { uid: 'uid-jigyasha', user_id: 'NP-HR-002', email: 'gjigyasa11@gmail.com', name: 'Jigyasha', role: 'HR_RECRUITER', status: 'Active', hrId: 'NP-HR-002' },
  { uid: 'uid-ayushi', user_id: 'NP-HR-003', email: 'ayushithapa58@gmail.com', name: 'Ayushi Thapa', role: 'HR_RECRUITER', status: 'Active', hrId: 'NP-HR-003' },
  { uid: 'uid-finance', user_id: 'finance', email: 'finance@novapulse.co.in', name: 'Finance Officer', role: 'FINANCE', status: 'Active' }
];

async function createAuthUsersViaEmulatorRest() {
  for (const acc of TEAM_ACCOUNTS) {
    // Delete existing user if re-seeding cleanly via Auth Emulator REST API
    const lookupRes = await fetch(
      `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:lookup?key=fake-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({ email: [acc.email] })
      }
    );
    const lookupJson = await lookupRes.json();
    if (lookupJson.users && lookupJson.users.length > 0) {
      await fetch(
        `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:delete?key=fake-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
          body: JSON.stringify({ localId: lookupJson.users[0].localId })
        }
      );
    }

    const createRes = await fetch(
      `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts?key=fake-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({
          localId: acc.uid,
          email: acc.email,
          password: TEST_PASS,
          displayName: acc.name,
          emailVerified: true
        })
      }
    );
    if (!createRes.ok) {
      throw new Error(`Failed creating auth user ${acc.email}: ${await createRes.text()}`);
    }
  }
}

async function seed() {
  await createAuthUsersViaEmulatorRest();
  console.log(`Created ${TEAM_ACCOUNTS.length} test accounts in Auth Emulator (${AUTH_HOST}).`);

  const app = initializeApp({ apiKey: 'fake-key', projectId: PROJECT_ID });
  const db = getFirestore(app);
  const auth = getAuth(app);
  const [fHost, fPort] = FIRESTORE_HOST.split(':');
  connectFirestoreEmulator(db, fHost, Number(fPort) || 8080);
  connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, 'novapulse739@gmail.com', TEST_PASS);

  // Clear existing emulator Firestore data first for clean deterministic seed
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, {
    method: 'DELETE'
  });

  const now = Timestamp.now();
  const batch = writeBatch(db);

  // 1. Users & Team Mapping
  for (const acc of TEAM_ACCOUNTS) {
    batch.set(doc(db, 'users', acc.email), {
      ...acc,
      must_change_password: false,
      createdAt: now,
      updatedAt: now
    });
    batch.set(doc(db, 'users', acc.uid), {
      ...acc,
      must_change_password: false,
      createdAt: now,
      updatedAt: now
    });
  }

  batch.set(doc(db, 'config', 'team_mappings'), {
    'manager@novapulse.co.in': ['hr@novapulse.co.in', 'ayushithapa58@gmail.com']
  });

  // 2. HRs
  const hrs = [
    { hrId: 'NP-HR-001', hrName: 'Anshu', hrEmail: 'hr@novapulse.co.in', activeStatus: 'Active', assignedCandidateCount: 16, registrationDate: now },
    { hrId: 'NP-HR-002', hrName: 'Jigyasha', hrEmail: 'gjigyasa11@gmail.com', activeStatus: 'Active', assignedCandidateCount: 16, registrationDate: now },
    { hrId: 'NP-HR-003', hrName: 'Ayushi Thapa', hrEmail: 'ayushithapa58@gmail.com', activeStatus: 'Active', assignedCandidateCount: 16, registrationDate: now }
  ];
  for (const h of hrs) {
    batch.set(doc(db, 'hrs', h.hrId), { ...h, createdAt: now, updatedAt: now });
  }

  // 3. Clients & Openings
  const clients = [
    { clientId: 'CL-001', clientName: 'HDFC Bank', industry: 'BFSI', status: 'Active', feeType: 'Fixed Amount', feeValue: '5000', gstPercent: 18, invoiceAfterDays: 30, replacementPeriodDays: 45 },
    { clientId: 'CL-002', clientName: 'Basecop Luxury', industry: 'Retail', status: 'Active', feeType: 'Fixed Amount', feeValue: '5500', gstPercent: 18, invoiceAfterDays: 7, replacementPeriodDays: 30 },
    { clientId: 'CL-003', clientName: 'Ramfirncop', industry: 'ITES / BPO / KPO', status: 'Active', feeType: 'Fixed Amount', feeValue: '2000', gstPercent: 18, invoiceAfterDays: 45, replacementPeriodDays: 45 }
  ];
  for (const cl of clients) {
    batch.set(doc(db, 'clients', cl.clientId), cl);
  }

  const openings = [
    { 'Opening ID': 'OP-001', clientId: 'CL-001', 'Client Name': 'HDFC Bank', 'Position / Role': 'Telecalling / Inside Sales', Status: 'Open', 'No. of Vacancies': 5, Location: 'Delhi NCR' },
    { 'Opening ID': 'OP-002', clientId: 'CL-002', 'Client Name': 'Basecop Luxury', 'Position / Role': 'MIS Executive', Status: 'Open', 'No. of Vacancies': 2, Location: 'Karol Bagh' },
    { 'Opening ID': 'OP-003', clientId: 'CL-003', 'Client Name': 'Ramfirncop', 'Position / Role': 'Field Sales', Status: 'Open', 'No. of Vacancies': 3, Location: 'Lajpat Nagar' }
  ];
  for (const op of openings) {
    batch.set(doc(db, 'openings', op['Opening ID']), op);
  }

  // 4. Dropdowns & Rules Config
  batch.set(doc(db, 'dropdowns', 'categories'), {
    'Calling Disposition': [
      { List: 'Calling Disposition', Option: 'Not Called', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Interested', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Call Back', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Prospect', Active: 'TRUE', System: 'TRUE' },
      { List: 'Calling Disposition', Option: 'Not Connected', Active: 'TRUE', System: 'TRUE' }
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
    Industry: [
      { List: 'Industry', Option: 'IT / Software', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'ITES / BPO / KPO', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'BFSI', Active: 'TRUE', System: 'FALSE' },
      { List: 'Industry', Option: 'Retail', Active: 'TRUE', System: 'FALSE' }
    ]
  });

  // 5. Generate 50 realistic seeded candidates + candidateKeys
  const hrPool = hrs;
  const stageStates = [
    { callingDisposition: 'Not Called', subDisposition: '', callStatus: '', connectStatus: 'Pending', pipelineStage: 'Assigned – Not Called', interviewStatus: '' },
    { callingDisposition: 'Interested', subDisposition: 'Interested', callStatus: 'Interested', connectStatus: 'Connect', pipelineStage: 'Interested', interviewStatus: '' },
    { callingDisposition: 'Interested', subDisposition: 'Interview Schedule', callStatus: 'Lineup', connectStatus: 'Connect', pipelineStage: 'Interview Scheduled', interviewStatus: 'Pending', interviewDate: now },
    { callingDisposition: 'Interested', subDisposition: 'Interview Schedule', callStatus: 'Lineup', connectStatus: 'Connect', pipelineStage: 'Interview Attended', interviewStatus: 'Attended', interviewDate: now },
    { callingDisposition: 'Call Back', subDisposition: 'Call Back', callStatus: 'Call Back', connectStatus: 'Connect', pipelineStage: 'Callback', interviewStatus: '' },
    { callingDisposition: 'Not Interested', subDisposition: 'Salary Issue', callStatus: 'Not Interested', connectStatus: 'Connect', pipelineStage: 'Not Interested / Closed', interviewStatus: '' },
    { callingDisposition: 'Not Connected', subDisposition: 'Ringing', callStatus: 'Ringing', connectStatus: 'Not Connect', pipelineStage: 'Not Reachable', interviewStatus: '' },
    { callingDisposition: 'Interested', subDisposition: 'Interview Schedule', callStatus: 'Lineup', connectStatus: 'Connect', pipelineStage: 'Joined', interviewStatus: 'Attended', selectionStatus: 'Selected', joiningStatus: 'Joined', interviewDate: now, joiningDate: now }
  ];

  // Key regression scenarios in first few IDs:
  // NP-CAN-001162 -> Deepak (Ayushi Thapa, alt mobile 9123456789, email deepak.k@example.com, intentionally left Unassigned for migration test OR active baseline)
  // NP-CAN-001163 -> Rohan Sharma (Unassigned, used for bulk HR reassignment regression)
  // NP-CAN-001199 -> Soft-deleted record (mobile 9890001199, email deleted1199@example.com — NOT claimed in candidateKeys so re-add MUST succeed!)
  // NP-CAN-002516 -> Test record ("Anshu Test", excluded from Candidate Master & Dashboard active metrics)
  const fixedSpecial = [
    {
      candidateId: 'NP-CAN-001162',
      candidateName: 'Deepak',
      mobile: '9876543210',
      alternateMobile: '9123456789',
      email: 'deepak.k@example.com',
      designation: 'Telecalling / Inside Sales',
      clientName: 'HDFC Bank',
      clientId: 'CL-001',
      openingId: 'OP-001',
      assignedHR: 'Ayushi Thapa',
      hrEmail: 'ayushithapa58@gmail.com',
      callingDisposition: 'Not Called',
      connectStatus: 'Pending',
      pipelineStage: 'Assigned – Not Called',
      recordStatus: 'Active'
    },
    {
      candidateId: 'NP-CAN-001163',
      candidateName: 'Rohan Sharma',
      mobile: '9811111163',
      alternateMobile: '',
      email: 'rohan1163@example.com',
      designation: 'MIS Executive',
      clientName: 'Basecop Luxury',
      clientId: 'CL-002',
      openingId: 'OP-002',
      assignedHR: '',
      hrEmail: '',
      callingDisposition: 'Not Called',
      connectStatus: 'Pending',
      pipelineStage: 'Unassigned',
      recordStatus: 'Active'
    },
    {
      candidateId: 'NP-CAN-001164',
      candidateName: 'Preeti Verma',
      mobile: '9811111164',
      alternateMobile: '',
      email: 'preeti1164@example.com',
      designation: 'Field Sales',
      clientName: 'Ramfirncop',
      clientId: 'CL-003',
      openingId: 'OP-003',
      assignedHR: 'Anshu',
      hrEmail: 'hr@novapulse.co.in',
      callingDisposition: 'Interested',
      subDisposition: 'Interested',
      callStatus: 'Interested',
      connectStatus: 'Connect',
      pipelineStage: 'Interested',
      recordStatus: 'Active'
    },
    {
      candidateId: 'NP-CAN-001199',
      candidateName: 'Archived Candidate Deleted',
      mobile: '9890001199',
      alternateMobile: '',
      email: 'deleted1199@example.com',
      designation: 'Telecalling / Inside Sales',
      clientName: 'HDFC Bank',
      assignedHR: 'Anshu',
      hrEmail: 'hr@novapulse.co.in',
      callingDisposition: 'Not Called',
      connectStatus: 'Pending',
      pipelineStage: 'Unassigned',
      recordStatus: 'Deleted'
    },
    {
      candidateId: 'NP-CAN-002516',
      candidateName: 'Anshu Test',
      mobile: '9890002516',
      alternateMobile: '',
      email: 'test2516@example.com',
      designation: 'Telecalling / Inside Sales',
      clientName: 'HDFC Bank',
      assignedHR: 'Anshu',
      hrEmail: 'hr@novapulse.co.in',
      callingDisposition: 'Interested',
      connectStatus: 'Connect',
      pipelineStage: 'Interview Scheduled',
      recordStatus: 'Active',
      isTest: true
    }
  ];

  const allCandidates = [...fixedSpecial];
  for (let i = 1; i <= 45; i++) {
    const num = 1200 + i;
    const cid = `NP-CAN-${String(num).padStart(6, '0')}`;
    const hr = hrPool[i % hrPool.length];
    const cl = clients[i % clients.length];
    const op = openings[i % openings.length];
    const st = stageStates[i % stageStates.length];
    const mobile = `98${String(10000000 + num).slice(0, 8)}`;
    allCandidates.push({
      candidateId: cid,
      candidateName: `Seed Candidate ${i}`,
      mobile,
      alternateMobile: i % 5 === 0 ? `97${String(10000000 + num).slice(0, 8)}` : '',
      email: `seed${num}@example.com`,
      designation: op['Position / Role'],
      currentLocation: 'New Delhi',
      experience: `${(i % 5) + 1} Years`,
      currentSalary: String(15000 + (i % 6) * 2000),
      expectedSalary: String(20000 + (i % 6) * 2500),
      noticePeriod: 'Immediate',
      source: i % 2 === 0 ? 'Apna' : 'WorkIndia',
      clientName: cl.clientName,
      clientId: cl.clientId,
      openingId: op['Opening ID'],
      assignedHR: hr.hrName,
      hrEmail: hr.hrEmail,
      ...st,
      recordStatus: 'Active'
    });
  }

  for (const c of allCandidates) {
    batch.set(doc(db, 'candidates', c.candidateId), {
      ...c,
      // Create NP-CAN-001199 initially Active so candidateKeys atomic rules validate, then soft-delete cleanly below
      recordStatus: c.candidateId === 'NP-CAN-001199' ? 'Active' : c.recordStatus,
      entryDate: now,
      createdAt: now,
      updatedAt: now,
      createdBy: 'novapulse739@gmail.com',
      updatedBy: 'novapulse739@gmail.com'
    });

    {
      const k1 = `phone_${c.mobile}`;
      batch.set(doc(db, 'candidateKeys', k1), {
        keyId: k1,
        keyType: 'phone',
        field: 'Mobile Number',
        value: c.mobile,
        candidateId: c.candidateId,
        candidateName: c.candidateName,
        ownerHr: c.assignedHR || 'Unassigned',
        ownerHrEmail: c.hrEmail || '',
        updatedAt: now
      });
      if (c.alternateMobile) {
        const k2 = `phone_${c.alternateMobile}`;
        batch.set(doc(db, 'candidateKeys', k2), {
          keyId: k2,
          keyType: 'phone',
          field: 'Alternate Mobile',
          value: c.alternateMobile,
          candidateId: c.candidateId,
          candidateName: c.candidateName,
          ownerHr: c.assignedHR || 'Unassigned',
          ownerHrEmail: c.hrEmail || '',
          updatedAt: now
        });
      }
      if (c.email) {
        const k3 = `email_${c.email.toLowerCase()}`;
        batch.set(doc(db, 'candidateKeys', k3), {
          keyId: k3,
          keyType: 'email',
          field: 'Email ID',
          value: c.email.toLowerCase(),
          candidateId: c.candidateId,
          candidateName: c.candidateName,
          ownerHr: c.assignedHR || 'Unassigned',
          ownerHrEmail: c.hrEmail || '',
          updatedAt: now
        });
      }
    }

    if (c.pipelineStage === 'Interview Scheduled' && !c.isTest) {
      batch.set(doc(db, 'interviews', `INT-${c.candidateId}`), {
        interviewId: `INT-${c.candidateId}`,
        candidateId: c.candidateId,
        candidateName: c.candidateName,
        mobile: c.mobile,
        designation: c.designation,
        clientName: c.clientName,
        assignedHR: c.assignedHR,
        hrEmail: c.hrEmail,
        interviewDate: '06/12/2026',
        interviewDateTs: now,
        interviewStatus: 'Pending',
        rescheduleCount: 0,
        createdAt: now,
        updatedAt: now
      });
    }

    if (c.joiningStatus === 'Joined') {
      batch.set(doc(db, 'joinings', c.candidateId), {
        candidateId: c.candidateId,
        candidateName: c.candidateName,
        clientName: c.clientName,
        clientId: c.clientId,
        openingId: c.openingId,
        designation: c.designation,
        assignedHR: c.assignedHR,
        joiningDate: '01-Dec-2026',
        joiningDateTs: now,
        invoiceStatus: 'Not Raised',
        employmentStatus: 'Active',
        updatedAt: now
      });
    }
  }

  // Counters above highest seeded ID
  batch.set(doc(db, 'config', 'counters'), {
    lastCandidateNum: 2600,
    nextCandidateId: 'NP-CAN-002601',
    lastOpeningNum: 3,
    lastClientNum: 3,
    updatedAt: now
  });

  await batch.commit();

  // Now soft-delete NP-CAN-001199 and release its keys so deleted records' numbers can be reused
  await updateDoc(doc(db, 'candidates', 'NP-CAN-001199'), {
    recordStatus: 'Deleted',
    deletedBy: 'novapulse739@gmail.com',
    deletedReason: 'Seeded soft-delete fixture',
    deletedAt: now
  });
  await deleteDoc(doc(db, 'candidateKeys', 'phone_9890001199'));
  await deleteDoc(doc(db, 'candidateKeys', 'email_deleted1199@example.com'));

  console.log(`Seeded ${allCandidates.length} candidates + candidateKeys + interviews + joinings + config into Firestore Emulator (${FIRESTORE_HOST}).`);
  process.exit(0);
}

seed().catch((err) => {
  console.error('[seed-emulator] Fatal error:', err);
  process.exit(1);
});
