/**
 * NovaPulse Hiring CRM - Typed Domain Models (Canonical camelCase Schema)
 */

export type UserRole =
  | 'SUPER_ADMIN'
  | 'ADMIN'
  | 'RECRUITMENT_MANAGER'
  | 'HR_RECRUITER'
  | 'FINANCE'
  | 'DENIED'
  | 'HR'; // legacy alias for HR_RECRUITER backwards compatibility

export type ConnectStatus = 'Connect' | 'Not Connect' | 'Pending';

export interface User {
  authenticated: boolean;
  user_id?: string;
  email: string;
  name: string;
  role: UserRole;
  permissions: string[];
  teamRecruiterEmails?: string[];
  hrId?: string;
  canEditAll?: boolean;
  editableFields?: string[] | null;
  assignedCandidateCount?: string | number;
  must_change_password?: boolean;
  failed_attempts?: number;
  locked_until?: string;
  isLocked?: boolean;
  last_login?: string;
  token?: string;
  error?: string;
}

export interface RBACUser {
  uid?: string;
  user_id?: string;
  email: string;
  name: string;
  role: UserRole;
  status: 'Active' | 'Inactive';
  must_change_password?: boolean;
  failed_attempts?: number;
  locked_until?: string;
  isLocked?: boolean;
  last_login?: string;
  password_updated_at?: string;
  password_updated_by?: string;
  teamRecruiterEmails?: string[];
}

export interface RBACOverview {
  users: RBACUser[];
  rolePermissions: Record<string, string[]>;
  allPermissions: Record<string, string>;
  teamMapping: Record<string, string[]>;
  rbacEnabled: boolean;
}

export interface Candidate {
  candidateId: string;
  entryDate: string;
  entryDateTs?: any;
  candidateName: string;
  mobile: string;
  alternateMobile: string;
  email: string;
  designation: string;
  currentLocation: string;
  experience: string;
  currentSalary: string;
  expectedSalary: string;
  noticePeriod: string;
  source: string;
  clientName: string;
  clientId?: string;
  openingId?: string;
  assignedHR: string;
  hrEmail: string;
  hrUid?: string;
  connectStatus: ConnectStatus | string;
  callingDisposition: string;
  subDisposition: string;
  callStatus: string;
  interviewStatus: string;
  interviewDate: string;
  interviewDateTs?: any;
  selectionStatus: string;
  joiningStatus: string;
  joiningDate: string;
  joiningDateTs?: any;
  remarks: string;
  createdBy: string;
  createdAt?: any;
  updatedAt: string;
  updatedAtTs?: any;
  updatedBy: string;
  pipelineStage: string;
  recordStatus: 'Active' | 'Deleted' | 'Archived' | string;
  industry: string;
  deletedAt?: any;
  deletedBy?: string;
  deletedReason?: string;
  isTest?: boolean;
  [key: string]: any;
}

export interface AssignedRecruiterRef {
  hrEmail: string;
  hrName: string;
  hrId?: string;
}

export interface OpeningJDFile {
  name: string;
  size: number;
  mimeType: string;
  url?: string;
  dataUrl?: string;
}

export type OpeningPriority = 'Urgent' | 'High' | 'Normal' | 'Low';

export interface Opening {
  'Opening ID': string;
  'Status': 'open' | 'on_hold' | 'closed' | 'Open' | 'Closed' | 'Hold' | 'On Hold' | string;
  'Posted On': string;
  'Position / Role': string;
  'Client Name': string;
  clientId?: string;
  department?: string;
  employmentType?: 'Full-time' | 'Part-time' | 'Contract' | 'Internship' | string;
  hiringType?: 'New Position' | 'Replacement' | string;
  'Job Location (City)': string;
  area?: string;
  priority?: OpeningPriority | string;
  targetCloseDate?: string;
  assignMode?: 'all_hr' | 'specific' | 'unassigned';
  assignedRecruiters?: AssignedRecruiterRef[];
  'Office / Interview Address': string;
  'Skills Required': string;
  skills?: string[];
  'Qualification': string;
  'Experience Required': string;
  experienceMin?: number | null;
  experienceMax?: number | null;
  languagesRequired?: string[];
  noticePeriodAccepted?: string;
  mustHaves?: string[];
  'Salary Slab (₹ / month)': string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryType?: 'In-hand' | 'CTC' | string;
  hasIncentives?: boolean;
  incentiveDetails?: string;
  benefits?: string[];
  probationPeriod?: string;
  salaryNotes?: string;
  'No. of Vacancies': string | number;
  'Shift / Timings': string;
  'Working Days': string;
  'Interview Mode / Process': string;
  clientContactPerson?: string;
  clientContactPhone?: string;
  clientContactEmail?: string;
  feeType?: '% of CTC' | 'Fixed Amount' | 'One Month Salary' | string;
  feeValue?: number | null;
  replacementGuarantee?: string;
  paymentTerms?: string;
  paymentTermsCustomDays?: number | null;
  jobDescription?: string;
  jdFile?: OpeningJDFile | null;
  notes?: string;
  'Other Details / Perks': string;
  'Last Updated': string;
}

export interface Client {
  clientId: string;
  clientName: string;
  status: string;
  city?: string;
  area?: string;
  feeType: string;
  feeValue: string;
  invoiceAfterDays: string | number;
  replacementPeriodDays: string | number;
  gstPercent: string | number;
  contactPerson: string;
  contactEmail: string;
  contactPhone: string;
  billingAddress: string;
  agreementNotes: string;
  addedOn: string;
  industry: string;
  hiringStatus: string;
  payrollType: string;
  agreement: string;
  clientRank: string;
  gstNo: string;
  secondaryPOCName: string;
  secondaryPOCNumber: string;
  remarks: string;
  activeOpeningsCount?: number;
  linedUpCount?: number;
  selectedCount?: number;
  joinedCount?: number;
}

export interface JoiningRecord {
  candidateId: string;
  clientId?: string;
  openingId?: string;
  candidateName: string;
  clientName: string;
  designation: string;
  assignedHR: string;
  joiningDate: string;
  annualCtc: string | number;
  monthlySalary?: string | number;
  feeType: string;
  feeValue: string | number;
  replacementPeriodDays?: string | number;
  invoiceAfterDays?: string | number;
  daysCompleted: number;
  invoiceDueDate: string;
  replacementEnds: string;
  invoiceAmount: string | number;
  employmentStatus: string;
  exitDate: string;
  earlyExitDecision: string;
  invoiceStatus: 'Not Raised' | 'Pending' | 'Invoiced' | 'Paid' | 'Overdue' | string;
  invoiceNo: string;
  invoiceDate: string;
  paymentReceivedOn: string;
  replacementCandidateId: string;
  billingStatus: string;
  replacementStatus: string;
  remarks: string;
  daysUntilInvoiceDue?: number;
  invoiceDueSoon?: boolean;
  replacementRemainingDays?: number;
}

export interface InterviewItem {
  interviewId?: string;
  clientId?: string;
  candidateId: string;
  candidateName: string;
  mobile: string;
  designation: string;
  clientName: string;
  assignedHR: string;
  hrEmail: string;
  interviewDate: string;
  interviewStatus: string;
  timeBucket: 'Today' | 'Tomorrow' | 'This Week' | 'Overdue' | 'Upcoming' | 'Past';
  rescheduleCount?: number;
  rescheduleFlag?: string;
  remarks?: string;
}

export interface LeadItem {
  leadId: string;
  received: string;
  submittedByHR: string;
  requestType: 'NEW_CANDIDATE' | string;
  candidateName: string;
  mobile: string;
  alternateMobile: string;
  email: string;
  designation: string;
  location: string;
  experience: string;
  currentSalary: string;
  expectedSalary: string;
  noticePeriod: string;
  source: string;
  clientName: string;
  remarks: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Merged' | string;
  decision: string;
  adminNote: string;
  processedBy: string;
  processedAt: string;
  candidateId: string;
  industry: string;
  assignToHR: string;
}

export interface HRRecord {
  hrId: string;
  hrName: string;
  hrEmail: string;
  activeStatus: 'Active' | 'Inactive' | string;
  registrationDate: string;
  assignedCandidateCount: number;
}

export interface AuditLogEntry {
  id?: string;
  timestamp: string;
  candidateId: string;
  candidateName: string;
  previousValue: string;
  newValue: string;
  action: string;
  updatedBy: string;
  hrName: string;
  entity: 'candidates' | 'interviews' | 'joinings' | 'hrs' | 'openings' | 'clients' | 'users' | 'leads' | string;
  actionType: string;
}

export interface DuplicateLogEntry {
  id?: string;
  timestamp: string;
  incomingCandidateId: string;
  candidateName: string;
  matchedCandidateId: string;
  matchedCandidateName: string;
  matchType: string;
  matchedValue: string;
  detectedBy: string;
  decision: string;
  actionSource?: string;
  reviewedBy: string;
  reviewDate: string;
  notes: string;
}

export interface DropdownOption {
  List: string;
  Option: string;
  'Parent Disposition'?: string;
  'Call Status'?: string;
  Active: string;
  System: string;
}

export interface DashboardMetrics {
  funnel: {
    sourced: number;
    connected: number;
    interested: number;
    interviewScheduled: number;
    interviewAttended: number;
    selected: number;
    joined: number;
  };
  conversionRates: {
    sourcedToConnected: number;
    connectedToInterested: number;
    interestedToInterview: number;
    interviewToAttended: number;
    attendedToSelected: number;
    selectedToJoined: number;
    overallConversion: number;
  };
  quickStats: {
    totalCandidates: number;
    callsToday: number;
    interviewsToday: number;
    interviewsThisWeek: number;
    selectionsThisMonth: number;
    joiningsThisMonth: number;
    totalRevenue: number;
    pendingInvoiceAmount: number;
    receivedRevenue: number;
  };
  leaderboard: Array<{
    rank?: number;
    hrName: string;
    sourced: number;
    connected: number;
    interviews: number;
    selected: number;
    joined: number;
  }>;
  dropReasons: Array<{
    reason: string;
    count: number;
  }>;
  clientBreakdown: Array<{
    client: string;
    count: number;
  }>;
  sourceBreakdown: Array<{
    source: string;
    count: number;
  }>;
  totalSourced?: number;
  connected?: number;
  linedUp?: number;
  attended?: number;
  selected?: number;
  joined?: number;
  interviewsToday?: number;
  interviewsTomorrow?: number;
  interviewsThisWeek?: number;
  overdueFollowups?: number;
  pendingLeads?: number;
  totalRevenue?: number;
  pendingRevenue?: number;
  activeGuarantees?: number;
}
