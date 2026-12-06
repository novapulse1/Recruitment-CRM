/**
 * NovaPulse Hiring CRM - Central Configuration
 */

export const APP_CONFIG = {
  BRAND_NAME: 'NovaPulse',
  TAGLINE: 'Recruitment & Staffing CRM',
  TIMEZONE: 'Asia/Kolkata',
  CURRENCY_SYMBOL: '₹'
};

export const PIPELINE_STAGES = [
  'Unassigned',
  'Assigned – Not Called',
  'Interested',
  'Callback',
  'Not Reachable',
  'Not Interested / Closed',
  'Interview Scheduled',
  'Interview Attended',
  'Interview No Show',
  'Selected – Joining Pending',
  'Joined',
  'On Hold',
  'Rejected',
  'Dropped / Not Joined'
] as const;

export type PipelineStage = typeof PIPELINE_STAGES[number];

export interface StageDefinition {
  id: PipelineStage;
  label: string;
  category: 'sourcing' | 'contact' | 'interview' | 'offer' | 'joined' | 'drop' | 'hold';
  color: string;
  badgeClass: string;
}

export const STAGE_DEFINITIONS: Record<PipelineStage, StageDefinition> = {
  'Unassigned': {
    id: 'Unassigned',
    label: 'Unassigned',
    category: 'sourcing',
    color: '#64748b',
    badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300 dark:border-slate-700'
  },
  'Assigned – Not Called': {
    id: 'Assigned – Not Called',
    label: 'Assigned – Not Called',
    category: 'sourcing',
    color: '#3b82f6',
    badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300 border-blue-300 dark:border-blue-800'
  },
  'Interested': {
    id: 'Interested',
    label: 'Interested',
    category: 'contact',
    color: '#06b6d4',
    badgeClass: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-300 border-cyan-300 dark:border-cyan-800'
  },
  'Callback': {
    id: 'Callback',
    label: 'Callback',
    category: 'contact',
    color: '#f59e0b',
    badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border-amber-300 dark:border-amber-800'
  },
  'Not Reachable': {
    id: 'Not Reachable',
    label: 'Not Reachable',
    category: 'contact',
    color: '#ea580c',
    badgeClass: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300 border-orange-300 dark:border-orange-800'
  },
  'Not Interested / Closed': {
    id: 'Not Interested / Closed',
    label: 'Not Interested / Closed',
    category: 'drop',
    color: '#ef4444',
    badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  },
  'Interview Scheduled': {
    id: 'Interview Scheduled',
    label: 'Interview Scheduled',
    category: 'interview',
    color: '#8b5cf6',
    badgeClass: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300 border-purple-300 dark:border-purple-800'
  },
  'Interview Attended': {
    id: 'Interview Attended',
    label: 'Interview Attended',
    category: 'interview',
    color: '#6366f1',
    badgeClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800'
  },
  'Interview No Show': {
    id: 'Interview No Show',
    label: 'Interview No Show',
    category: 'drop',
    color: '#dc2626',
    badgeClass: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300 border-red-300 dark:border-red-800'
  },
  'Selected – Joining Pending': {
    id: 'Selected – Joining Pending',
    label: 'Selected – Joining Pending',
    category: 'offer',
    color: '#10b981',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
  },
  'Joined': {
    id: 'Joined',
    label: 'Joined',
    category: 'joined',
    color: '#059669',
    badgeClass: 'bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300 border-teal-300 dark:border-teal-800'
  },
  'On Hold': {
    id: 'On Hold',
    label: 'On Hold',
    category: 'hold',
    color: '#d97706',
    badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border-amber-300 dark:border-amber-800'
  },
  'Rejected': {
    id: 'Rejected',
    label: 'Rejected',
    category: 'drop',
    color: '#e11d48',
    badgeClass: 'bg-pink-100 text-pink-800 dark:bg-pink-900/40 dark:text-pink-300 border-pink-300 dark:border-pink-800'
  },
  'Dropped / Not Joined': {
    id: 'Dropped / Not Joined',
    label: 'Dropped / Not Joined',
    category: 'drop',
    color: '#991b1b',
    badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  }
};

export const DEFAULT_CALLING_DISPOSITIONS = [
  'Not Called',
  'Interested',
  'Not Interested',
  'Call Back',
  'Not Prospect',
  'Not Connected'
] as const;

export type CallingDisposition = typeof DEFAULT_CALLING_DISPOSITIONS[number];

export interface SubDispositionDef {
  option: string;
  parentDisposition: CallingDisposition;
  callStatus: string;
}

export const DEFAULT_SUB_DISPOSITIONS: SubDispositionDef[] = [
  { option: 'Interested', parentDisposition: 'Interested', callStatus: 'Interested' },
  { option: 'Interview Schedule', parentDisposition: 'Interested', callStatus: 'Lineup' },
  { option: 'Salary Issue', parentDisposition: 'Not Interested', callStatus: 'Not Interested' },
  { option: 'Location Issue', parentDisposition: 'Not Interested', callStatus: 'Not Interested' },
  { option: 'Not Interested', parentDisposition: 'Not Interested', callStatus: 'Not Interested' },
  { option: 'Working', parentDisposition: 'Not Interested', callStatus: 'Not Interested' },
  { option: 'Other', parentDisposition: 'Not Interested', callStatus: 'Not Interested' },
  { option: 'Call Back', parentDisposition: 'Call Back', callStatus: 'Call Back' },
  { option: 'Not Eligible', parentDisposition: 'Not Prospect', callStatus: 'Not Prospect' },
  { option: 'Irrelevant Profile', parentDisposition: 'Not Prospect', callStatus: 'Not Prospect' },
  { option: 'Ringing', parentDisposition: 'Not Connected', callStatus: 'Ringing' },
  { option: 'Switched Off', parentDisposition: 'Not Connected', callStatus: 'Switched Off' },
  { option: 'Not Reachable', parentDisposition: 'Not Connected', callStatus: 'Not Reachable' },
  { option: 'Call Disconnected', parentDisposition: 'Not Connected', callStatus: 'Call Disconnected' },
  { option: 'Busy', parentDisposition: 'Not Connected', callStatus: 'Busy' }
];

export const DEFAULT_INTERVIEW_STATUSES = [
  'Pending',
  'Attended',
  'Rescheduled',
  'Drop After Lineup',
  'Other'
] as const;

export type InterviewStatus = typeof DEFAULT_INTERVIEW_STATUSES[number];

export const CONNECT_STATUS = {
  CONNECT: 'Connect',
  NOT_CONNECT: 'Not Connect',
  PENDING: 'Pending'
} as const;

export type ConnectStatus = typeof CONNECT_STATUS[keyof typeof CONNECT_STATUS];

export const CONNECT_STATUS_OPTIONS: readonly ConnectStatus[] = [
  CONNECT_STATUS.PENDING,
  CONNECT_STATUS.CONNECT,
  CONNECT_STATUS.NOT_CONNECT
] as const;

export const ROLE_SYNONYM_MAP: Record<string, string> = {
  hr: 'HR Recruiter',
  'hr recruiter': 'HR Recruiter',
  recruiter: 'HR Recruiter',
  telecaller: 'Telecalling / Inside Sales',
  'tele caller': 'Telecalling / Inside Sales',
  telecalling: 'Telecalling / Inside Sales',
  'inside sales': 'Telecalling / Inside Sales',
  telesales: 'Telecalling / Inside Sales',
  mis: 'MIS Executive',
  'mis executive': 'MIS Executive',
  sales: 'Field Sales',
  'field sales': 'Field Sales',
  bde: 'Business Development Executive',
  bda: 'Business Development Associate',
  'customer support': 'Customer Support',
  'cust support': 'Customer Support',
  'customer care': 'Customer Support',
  bpo: 'Customer Support',
  seo: 'SEO Executive',
  'seo executive': 'SEO Executive',
  accountant: 'Accountant',
  accounts: 'Accountant',
  inventory: 'Inventory / Stock Manager',
  inventry: 'Inventory / Stock Manager',
  'stock manager': 'Inventory / Stock Manager',
  supervisor: 'Supervisor',
  supervisior: 'Supervisor',
  helper: 'Helper',
  ea: 'Executive Assistant',
  'executive assistant': 'Executive Assistant',
  'back office': 'Back Office Executive'
};
