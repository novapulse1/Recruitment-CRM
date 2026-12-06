import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Briefcase,
  Building2,
  MapPin,
  IndianRupee,
  Users,
  Search,
  Filter,
  Plus,
  Edit2,
  X,
  UserPlus,
  Download,
  LayoutGrid,
  Table as TableIcon,
  MoreHorizontal,
  Copy,
  Check,
  ExternalLink,
  Share2,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  PauseCircle,
  XCircle,
  RotateCcw,
  Layers,
  AlertCircle,
  UploadCloud,
  FileText,
  ChevronDown,
  Phone,
  Mail,
  Flag,
  Calendar
} from 'lucide-react';
import type {
  Candidate,
  Client,
  HRRecord,
  InterviewItem,
  JoiningRecord,
  Opening,
  OpeningPriority,
  RBACUser,
  User
} from '../types';
import { api } from '../services/api';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import {
  formatDateDDMMYYYY,
  formatDateIST,
  formatExperienceDisplay,
  formatOpeningSalaryDisplay,
  formatOpeningStatusLabel,
  getDaysDifference,
  getInitials,
  getTodayIST,
  isOpeningOverdue,
  matchesFuzzySearch,
  normalizeOpeningPriority,
  normalizeOpeningStatus,
  parseAnyTimestamp,
  parseDateIST,
  parseExperienceRangeFromText,
  parseSalaryRangeFromText,
  toTitleCaseRole,
  type CanonicalOpeningStatus
} from '../utils/formatters';
import {
  computeOpeningPipelineCounts,
  getAssignableRecruiters,
  normalizeClientRecord,
  normalizeOpeningRecord
} from '../utils/crmMetrics';
import { DateInputIN } from './DateInputIN';

export const normalizeOpening = normalizeOpeningRecord;

const OPENINGS_PREFS_STORAGE_KEY = 'novapulse_openings_prefs_v3';

const DEPARTMENT_OPTIONS = ['Sales', 'Accounts', 'Operations', 'Customer Support', 'HR', 'Admin', 'IT', 'Other'];
const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Contract', 'Internship'];
const HIRING_TYPES = ['New Position', 'Replacement'];
const PRIORITY_OPTIONS: OpeningPriority[] = ['Urgent', 'High', 'Normal', 'Low'];
const BENEFIT_OPTIONS = ['PF', 'ESI', 'Travel Allowance', 'Food', 'Accommodation', 'Medical Insurance', 'Other'];
const PROBATION_OPTIONS = ['None', '1 month', '3 months', '6 months'];
const LANGUAGE_OPTIONS = ['Hindi', 'English', 'Punjabi', 'Other'];
const NOTICE_PERIOD_OPTIONS = ['Immediate only', 'Up to 15 days', 'Up to 30 days', 'Up to 60 days', 'Any'];
const MUST_HAVE_OPTIONS = ['Two-wheeler', 'Driving Licence', 'Own Laptop', 'Smartphone'];
const FEE_TYPE_OPTIONS = ['% of CTC', 'Fixed Amount', 'One Month Salary'];
const GUARANTEE_OPTIONS = ['None', '30 days', '60 days', '90 days'];
const PAYMENT_TERMS_OPTIONS = ['On joining', '15 days after joining', '30 days after joining', 'Custom'];

type ViewMode = 'grid' | 'list';
type StatusFilter = 'open' | 'on_hold' | 'closed' | 'all';
type SortOption = 'newest' | 'oldest' | 'role_asc' | 'client_asc' | 'most_vacancies' | 'priority' | 'target_close';
type TableSortField =
  | 'id'
  | 'role'
  | 'client'
  | 'location'
  | 'salary'
  | 'exp'
  | 'seats'
  | 'linedUp'
  | 'priority'
  | 'employment'
  | 'recruiter'
  | 'targetClose'
  | 'status'
  | 'age';

type FormSectionId = 'basics' | 'compensation' | 'requirements' | 'interview' | 'commercials' | 'notes';

interface OpeningCsvRow extends Opening {
  assignedRecruiterLabel?: string;
  targetCloseDisplay?: string;
}

const OPENING_CSV_COLUMNS: CSVColumn<OpeningCsvRow>[] = [
  { key: 'Opening ID', label: 'Opening ID', format: 'text' },
  { key: 'Status', label: 'Status' },
  { key: 'priority', label: 'Priority' },
  { key: 'Position / Role', label: 'Position / Role' },
  { key: 'Client Name', label: 'Client Name' },
  { key: 'department', label: 'Department' },
  { key: 'employmentType', label: 'Employment Type' },
  { key: 'hiringType', label: 'Hiring Type' },
  { key: 'Job Location (City)', label: 'City' },
  { key: 'area', label: 'Area / Locality' },
  { key: 'targetCloseDisplay', label: 'Target Close Date' },
  { key: 'assignedRecruiterLabel', label: 'Assigned Recruiter' },
  { key: 'Salary Slab (₹ / month)', label: 'Salary' },
  { key: 'salaryType', label: 'Salary Type' },
  { key: 'incentiveDetails', label: 'Incentive Details' },
  { key: 'salaryNotes', label: 'Salary Notes / Perks' },
  { key: 'probationPeriod', label: 'Probation Period' },
  { key: 'No. of Vacancies', label: 'No. of Vacancies', format: 'number' },
  { key: 'Experience Required', label: 'Experience Required' },
  { key: 'Qualification', label: 'Qualification' },
  { key: 'Skills Required', label: 'Skills Required' },
  { key: 'noticePeriodAccepted', label: 'Notice Period Accepted' },
  { key: 'Shift / Timings', label: 'Shift / Timings' },
  { key: 'Working Days', label: 'Working Days' },
  { key: 'Interview Mode / Process', label: 'Interview Mode / Process' },
  { key: 'clientContactPerson', label: 'Client Contact Person' },
  { key: 'clientContactPhone', label: 'Client Contact Phone', format: 'text' },
  { key: 'clientContactEmail', label: 'Client Contact Email' },
  { key: 'feeType', label: 'Fee Type' },
  { key: 'feeValue', label: 'Fee Value', format: 'number' },
  { key: 'replacementGuarantee', label: 'Replacement Guarantee' },
  { key: 'paymentTerms', label: 'Payment Terms' },
  { key: 'notes', label: 'Notes' },
  { key: 'Posted On', label: 'Posted On' }
];

interface OpeningsViewProps {
  openings: Opening[];
  clients?: Client[];
  candidates?: Candidate[];
  interviews?: InterviewItem[];
  joinings?: JoiningRecord[];
  hrs?: HRRecord[];
  users?: (User | RBACUser)[];
  currentUser: User;
  onLineUpCandidate: (opening: Opening) => void;
  onSelectCandidate?: (candidateId: string) => void;
  onNavigate?: (tab: string, queryParams?: Record<string, string>) => void;
  onRefresh: () => void;
}

interface StoredPrefs {
  view: ViewMode;
  status: StatusFilter;
  sort: SortOption;
  groupByClient: boolean;
}

function loadInitialPrefs(): {
  view: ViewMode;
  status: StatusFilter;
  sort: SortOption;
  groupByClient: boolean;
  client: string;
  city: string;
  recruiter: string;
  q: string;
} {
  let stored: Partial<StoredPrefs> = {};
  try {
    const raw = localStorage.getItem(OPENINGS_PREFS_STORAGE_KEY);
    if (raw) stored = JSON.parse(raw);
  } catch {
    stored = {};
  }

  const sp = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const urlView = sp?.get('view');
  const urlStatus = sp?.get('status');
  const urlSort = sp?.get('sort');
  const urlGroup = sp?.get('group');

  const validView: ViewMode = urlView === 'list' || (!urlView && stored.view === 'list') ? 'list' : 'grid';
  const normalizedUrlStatus = urlStatus ? (urlStatus === 'all' ? 'all' : normalizeOpeningStatus(urlStatus)) : null;
  const validStatus: StatusFilter =
    normalizedUrlStatus ||
    (stored.status === 'open' || stored.status === 'on_hold' || stored.status === 'closed' || stored.status === 'all'
      ? stored.status
      : 'open');

  const validSorts: SortOption[] = ['newest', 'oldest', 'role_asc', 'client_asc', 'most_vacancies', 'priority', 'target_close'];
  const validSort: SortOption =
    (urlSort && validSorts.includes(urlSort as SortOption) ? (urlSort as SortOption) : null) ||
    (stored.sort && validSorts.includes(stored.sort) ? stored.sort : 'newest');

  return {
    view: validView,
    status: validStatus,
    sort: validSort,
    groupByClient: urlGroup === '1' || (!urlGroup && Boolean(stored.groupByClient)),
    client: sp?.get('client') || '',
    city: sp?.get('city') || '',
    recruiter: sp?.get('hr') || '',
    q: sp?.get('q') || ''
  };
}

function getOpeningAgeDays(op: Opening): number | null {
  const posted = parseDateIST(op['Posted On']) || parseAnyTimestamp(op['Posted On']);
  if (!posted || isNaN(posted.getTime())) return null;
  const today = getTodayIST();
  const postedDay = parseDateIST(formatDateIST(posted));
  if (!postedDay) return null;
  return Math.max(0, getDaysDifference(postedDay, today));
}

function getNumericIdRank(id: string): number {
  const m = /(\d+)/.exec(String(id || ''));
  return m ? parseInt(m[1], 10) : 0;
}

function getPriorityRank(p: string | undefined): number {
  switch (normalizeOpeningPriority(p)) {
    case 'Urgent':
      return 0;
    case 'High':
      return 1;
    case 'Normal':
      return 2;
    case 'Low':
      return 3;
  }
}

function getPriorityBadgeClasses(p: string | undefined): string {
  switch (normalizeOpeningPriority(p)) {
    case 'Urgent':
      return 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300 border-red-200 dark:border-red-800';
    case 'High':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    case 'Low':
      return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700';
    case 'Normal':
    default:
      return 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border-blue-200 dark:border-blue-800';
  }
}

function getStatusBadgeClasses(status: CanonicalOpeningStatus): string {
  switch (status) {
    case 'open':
      return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
    case 'on_hold':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    case 'closed':
      return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700';
  }
}

function formatAssignedRecruiterSummary(op: Opening): string {
  if (op.assignMode === 'all_hr') return 'All HR';
  if (op.assignedRecruiters && op.assignedRecruiters.length > 0) {
    return op.assignedRecruiters.map((r) => r.hrName).join(', ');
  }
  return 'Unassigned';
}

interface EditOpeningFormState extends Partial<Opening> {
  _salaryMinStr?: string;
  _salaryMaxStr?: string;
  _expMinStr?: string;
  _expMaxStr?: string;
  _feeValStr?: string;
  _customPaymentDaysStr?: string;
  _customDepartment?: boolean;
}

export const OpeningsView: React.FC<OpeningsViewProps> = ({
  openings = [],
  clients = [],
  candidates = [],
  interviews = [],
  joinings = [],
  hrs = [],
  users = [],
  currentUser,
  onLineUpCandidate,
  onSelectCandidate,
  onNavigate,
  onRefresh
}) => {
  const initialPrefs = useMemo(() => loadInitialPrefs(), []);
  const isHrRole = currentUser.role === 'HR_RECRUITER' || currentUser.role === 'HR';
  const isCommercialAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';
  const canManageOpenings = isCommercialAdmin || currentUser.role === 'RECRUITMENT_MANAGER';

  const [viewMode, setViewMode] = useState<ViewMode>(initialPrefs.view);
  const [filterStatus, setFilterStatus] = useState<StatusFilter>(initialPrefs.status);
  const [sortBy, setSortBy] = useState<SortOption>(initialPrefs.sort);
  const [groupByClient, setGroupByClient] = useState<boolean>(initialPrefs.groupByClient);
  const [filterClient, setFilterClient] = useState<string>(initialPrefs.client);
  const [filterCity, setFilterCity] = useState<string>(initialPrefs.city);
  const [filterRecruiter, setFilterRecruiter] = useState<string>(initialPrefs.recruiter);
  const [myOpeningsOnly, setMyOpeningsOnly] = useState<boolean>(false);
  const [search, setSearch] = useState<string>(initialPrefs.q);
  const [tableSort, setTableSort] = useState<{ field: TableSortField; dir: 'asc' | 'desc' } | null>(null);

  const [selectedOpening, setSelectedOpening] = useState<Opening | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [activeFormSection, setActiveFormSection] = useState<FormSectionId>('basics');
  const [editFormData, setEditFormData] = useState<EditOpeningFormState>({});
  const [skillDraft, setSkillDraft] = useState('');
  const [hrDropdownOpen, setHrDropdownOpen] = useState(false);
  const [hrSearch, setHrSearch] = useState('');
  const [jdUploading, setJdUploading] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const hrDropdownRef = useRef<HTMLDivElement | null>(null);

  const assignableRecruiters = useMemo(() => getAssignableRecruiters(hrs, users), [hrs, users]);

  // Persist user preferences in localStorage and URL query cleanly
  useEffect(() => {
    try {
      const payload: StoredPrefs = {
        view: viewMode,
        status: filterStatus,
        sort: sortBy,
        groupByClient
      };
      localStorage.setItem(OPENINGS_PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage failures
    }

    if (typeof window !== 'undefined' && window.location.pathname.includes('openings')) {
      const url = new URL(window.location.href);
      url.searchParams.set('view', viewMode);
      url.searchParams.set('status', filterStatus);
      url.searchParams.set('sort', sortBy);
      if (groupByClient) url.searchParams.set('group', '1');
      else url.searchParams.delete('group');
      if (filterClient) url.searchParams.set('client', filterClient);
      else url.searchParams.delete('client');
      if (filterCity) url.searchParams.set('city', filterCity);
      else url.searchParams.delete('city');
      if (filterRecruiter) url.searchParams.set('hr', filterRecruiter);
      else url.searchParams.delete('hr');
      if (search.trim()) url.searchParams.set('q', search.trim());
      else url.searchParams.delete('q');
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  }, [viewMode, filterStatus, sortBy, groupByClient, filterClient, filterCity, filterRecruiter, search]);

  // Esc key & outside click handler for drawer, modals, HR dropdown, and ⋯ action menus
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (hrDropdownOpen) setHrDropdownOpen(false);
        else if (openMenuId) setOpenMenuId(null);
        else if (isEditModalOpen) setIsEditModalOpen(false);
        else if (mobileFiltersOpen) setMobileFiltersOpen(false);
        else if (selectedOpening) setSelectedOpening(null);
      }
    };
    const handleDocClick = (e: MouseEvent) => {
      if (openMenuId) setOpenMenuId(null);
      if (hrDropdownOpen && hrDropdownRef.current && !hrDropdownRef.current.contains(e.target as Node)) {
        setHrDropdownOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('click', handleDocClick);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleDocClick);
    };
  }, [selectedOpening, isEditModalOpen, mobileFiltersOpen, openMenuId, hrDropdownOpen]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setToastMsg({ type, text });
    setTimeout(() => setToastMsg(null), 3500);
  };

  const normalizedClients = useMemo(() => (clients || []).map(normalizeClientRecord), [clients]);
  const normalizedOpenings = useMemo(() => (openings || []).map(normalizeOpeningRecord), [openings]);

  const pipelineByOpening = useMemo(
    () => computeOpeningPipelineCounts(normalizedOpenings, candidates, interviews, joinings),
    [normalizedOpenings, candidates, interviews, joinings]
  );

  const resolveClientForOpening = useCallback(
    (op: Partial<Opening>) => {
      const cid = String(op.clientId || '').trim();
      const cname = String(op['Client Name'] || '').trim().toLowerCase();
      return normalizedClients.find(
        (c) => (cid && c.clientId === cid) || (cname && c.clientName.trim().toLowerCase() === cname)
      );
    },
    [normalizedClients]
  );

  const clientFilterOptions = useMemo(() => {
    const map = new Map<string, { value: string; label: string }>();
    normalizedOpenings.forEach((op) => {
      const matched = resolveClientForOpening(op);
      const val = matched?.clientId || op.clientId || op['Client Name'];
      const label = matched?.clientName || op['Client Name'];
      if (val && label && !map.has(val)) {
        map.set(val, { value: val, label });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [normalizedOpenings, resolveClientForOpening]);

  const cityFilterOptions = useMemo(() => {
    const set = new Set<string>();
    normalizedOpenings.forEach((op) => {
      const city = String(op['Job Location (City)'] || '').trim();
      if (city) set.add(city);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [normalizedOpenings]);

  const openingMatchesHrEmail = (op: Opening, hrEmailLower: string, hrNameLower?: string) => {
    if (op.assignMode === 'all_hr') return true;
    return (op.assignedRecruiters || []).some(
      (r) =>
        (hrEmailLower && String(r.hrEmail || '').trim().toLowerCase() === hrEmailLower) ||
        (hrNameLower && String(r.hrName || '').trim().toLowerCase() === hrNameLower)
    );
  };

  // Pre-filter (search + client + city + recruiter + My Openings) for accurate status counts
  const baseMatched = useMemo(() => {
    return normalizedOpenings.filter((op) => {
      if (filterClient) {
        const matched = resolveClientForOpening(op);
        const matchesClientFilter =
          op.clientId === filterClient ||
          matched?.clientId === filterClient ||
          op['Client Name']?.trim().toLowerCase() === filterClient.trim().toLowerCase();
        if (!matchesClientFilter) return false;
      }
      if (filterCity && String(op['Job Location (City)'] || '').trim().toLowerCase() !== filterCity.trim().toLowerCase()) {
        return false;
      }
      if (filterRecruiter) {
        if (filterRecruiter === '__ALL_HR__') {
          if (op.assignMode !== 'all_hr') return false;
        } else if (filterRecruiter === '__UNASSIGNED__') {
          if (op.assignMode === 'all_hr' || (op.assignedRecruiters && op.assignedRecruiters.length > 0)) {
            return false;
          }
        } else {
          const targetEmail = filterRecruiter.trim().toLowerCase();
          const hrObj = assignableRecruiters.find((r) => r.hrEmail === targetEmail);
          const targetName = hrObj?.hrName.toLowerCase();
          if (!openingMatchesHrEmail(op, targetEmail, targetName)) return false;
        }
      }
      if (myOpeningsOnly && isHrRole) {
        if (
          !openingMatchesHrEmail(
            op,
            String(currentUser.email || '').trim().toLowerCase(),
            String(currentUser.name || '').trim().toLowerCase()
          )
        ) {
          return false;
        }
      }
      if (search.trim()) {
        return matchesFuzzySearch(search, [
          op['Opening ID'],
          op['Position / Role'],
          op['Client Name'],
          op.department,
          op.employmentType,
          op.priority,
          op.area,
          op['Skills Required'],
          op['Job Location (City)'],
          op['Office / Interview Address'],
          op.salaryNotes,
          op.notes,
          op.jobDescription,
          formatAssignedRecruiterSummary(op)
        ]);
      }
      return true;
    });
  }, [
    normalizedOpenings,
    filterClient,
    filterCity,
    filterRecruiter,
    myOpeningsOnly,
    isHrRole,
    currentUser.email,
    currentUser.name,
    search,
    resolveClientForOpening,
    assignableRecruiters
  ]);

  const statusCounts = useMemo(() => {
    const counts = { open: 0, on_hold: 0, closed: 0, all: baseMatched.length };
    baseMatched.forEach((op) => {
      const st = normalizeOpeningStatus(op.Status);
      counts[st]++;
    });
    return counts;
  }, [baseMatched]);

  const filtered = useMemo(() => {
    const statusFiltered =
      filterStatus === 'all'
        ? baseMatched
        : baseMatched.filter((op) => normalizeOpeningStatus(op.Status) === filterStatus);

    return [...statusFiltered].sort((a, b) => {
      if (viewMode === 'list' && tableSort) {
        const mult = tableSort.dir === 'asc' ? 1 : -1;
        switch (tableSort.field) {
          case 'id':
            return (getNumericIdRank(a['Opening ID']) - getNumericIdRank(b['Opening ID'])) * mult;
          case 'role':
            return a['Position / Role'].localeCompare(b['Position / Role']) * mult;
          case 'client':
            return a['Client Name'].localeCompare(b['Client Name']) * mult;
          case 'location':
            return `${a['Job Location (City)']} ${a.area || ''}`.localeCompare(`${b['Job Location (City)']} ${b.area || ''}`) * mult;
          case 'salary': {
            const sa = a.salaryMax || a.salaryMin || 0;
            const sb = b.salaryMax || b.salaryMin || 0;
            return (sa - sb) * mult;
          }
          case 'exp':
            return ((a.experienceMin ?? 99) - (b.experienceMin ?? 99)) * mult;
          case 'seats':
            return ((Number(a['No. of Vacancies']) || 1) - (Number(b['No. of Vacancies']) || 1)) * mult;
          case 'linedUp': {
            const la = pipelineByOpening[a['Opening ID']]?.linedUp || 0;
            const lb = pipelineByOpening[b['Opening ID']]?.linedUp || 0;
            return (la - lb) * mult;
          }
          case 'priority':
            return (getPriorityRank(a.priority) - getPriorityRank(b.priority)) * mult;
          case 'employment':
            return String(a.employmentType || '').localeCompare(String(b.employmentType || '')) * mult;
          case 'recruiter':
            return formatAssignedRecruiterSummary(a).localeCompare(formatAssignedRecruiterSummary(b)) * mult;
          case 'targetClose': {
            const da = parseDateIST(a.targetCloseDate)?.getTime() || Number.MAX_SAFE_INTEGER;
            const db = parseDateIST(b.targetCloseDate)?.getTime() || Number.MAX_SAFE_INTEGER;
            return (da - db) * mult;
          }
          case 'status':
            return normalizeOpeningStatus(a.Status).localeCompare(normalizeOpeningStatus(b.Status)) * mult;
          case 'age': {
            const aa = getOpeningAgeDays(a) ?? -1;
            const ab = getOpeningAgeDays(b) ?? -1;
            return (aa - ab) * mult;
          }
        }
      }

      switch (sortBy) {
        case 'oldest': {
          const da = parseDateIST(a['Posted On'])?.getTime() || getNumericIdRank(a['Opening ID']);
          const db = parseDateIST(b['Posted On'])?.getTime() || getNumericIdRank(b['Opening ID']);
          return da - db;
        }
        case 'role_asc':
          return a['Position / Role'].localeCompare(b['Position / Role']);
        case 'client_asc':
          return a['Client Name'].localeCompare(b['Client Name']);
        case 'most_vacancies':
          return (Number(b['No. of Vacancies']) || 1) - (Number(a['No. of Vacancies']) || 1);
        case 'priority':
          return getPriorityRank(a.priority) - getPriorityRank(b.priority);
        case 'target_close': {
          const da = parseDateIST(a.targetCloseDate)?.getTime() || Number.MAX_SAFE_INTEGER;
          const db = parseDateIST(b.targetCloseDate)?.getTime() || Number.MAX_SAFE_INTEGER;
          return da - db;
        }
        case 'newest':
        default: {
          const da = parseDateIST(a['Posted On'])?.getTime() || 0;
          const db = parseDateIST(b['Posted On'])?.getTime() || 0;
          if (db !== da) return db - da;
          return getNumericIdRank(b['Opening ID']) - getNumericIdRank(a['Opening ID']);
        }
      }
    });
  }, [baseMatched, filterStatus, sortBy, viewMode, tableSort, pipelineByOpening]);

  const groupedByClient = useMemo(() => {
    if (!groupByClient) return null;
    const groups = new Map<string, Opening[]>();
    filtered.forEach((op) => {
      const key = op['Client Name'] || 'Unassigned Client';
      const arr = groups.get(key) || [];
      arr.push(op);
      groups.set(key, arr);
    });
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered, groupByClient]);

  const dynamicTitle =
    filterStatus === 'open'
      ? 'Open Openings'
      : filterStatus === 'on_hold'
      ? 'On Hold Openings'
      : filterStatus === 'closed'
      ? 'Closed Openings'
      : 'All Openings';

  const activeMobileFilterCount =
    (filterClient ? 1 : 0) +
    (filterCity ? 1 : 0) +
    (filterRecruiter ? 1 : 0) +
    (myOpeningsOnly ? 1 : 0) +
    (sortBy !== 'newest' ? 1 : 0) +
    (groupByClient ? 1 : 0);

  const clearAllFilters = () => {
    setSearch('');
    setFilterClient('');
    setFilterCity('');
    setFilterRecruiter('');
    setMyOpeningsOnly(false);
    setFilterStatus('all');
    setSortBy('newest');
    setGroupByClient(false);
    setTableSort(null);
  };

  // Add Opening with clean empty optional fields (placeholders only)
  const handleOpenAdd = () => {
    setFormErrors({});
    setSkillDraft('');
    setHrDropdownOpen(false);
    setHrSearch('');
    setActiveFormSection('basics');
    setEditFormData({
      Status: 'open',
      'Position / Role': '',
      'Client Name': '',
      clientId: '',
      department: '',
      employmentType: '',
      hiringType: '',
      'Job Location (City)': '',
      area: '',
      priority: 'Normal',
      targetCloseDate: '',
      assignMode: 'unassigned',
      assignedRecruiters: [],
      'Office / Interview Address': '',
      'Skills Required': '',
      skills: [],
      Qualification: '',
      'Experience Required': '',
      _expMinStr: '',
      _expMaxStr: '',
      languagesRequired: [],
      noticePeriodAccepted: '',
      mustHaves: [],
      'Salary Slab (₹ / month)': '',
      _salaryMinStr: '',
      _salaryMaxStr: '',
      salaryType: 'In-hand',
      hasIncentives: false,
      incentiveDetails: '',
      benefits: [],
      probationPeriod: '',
      salaryNotes: '',
      'No. of Vacancies': '1',
      'Shift / Timings': '',
      'Working Days': '',
      'Interview Mode / Process': '',
      clientContactPerson: '',
      clientContactPhone: '',
      clientContactEmail: '',
      feeType: '',
      _feeValStr: '',
      replacementGuarantee: '',
      paymentTerms: '',
      _customPaymentDaysStr: '',
      jobDescription: '',
      jdFile: null,
      notes: '',
      'Other Details / Perks': '',
      _customDepartment: false
    });
    setIsEditModalOpen(true);
  };

  const buildFormStateFromOpening = (op: Opening, asDuplicate: boolean = false): EditOpeningFormState => {
    const matchedClient = resolveClientForOpening(op);
    const parsedSal = parseSalaryRangeFromText(op['Salary Slab (₹ / month)']);
    const minSal = op.salaryMin ?? parsedSal.min;
    const maxSal = op.salaryMax ?? parsedSal.max;

    const parsedExp = parseExperienceRangeFromText(op['Experience Required']);
    const minExp = op.experienceMin ?? parsedExp.min;
    const maxExp = op.experienceMax ?? parsedExp.max;
    let migratedNotes = op.notes || '';
    if (op.experienceMin === undefined && op.experienceMax === undefined && parsedExp.unparseableText) {
      const line = `[Migrated Experience Note]: ${parsedExp.unparseableText}`;
      if (!migratedNotes.includes(parsedExp.unparseableText)) {
        migratedNotes = migratedNotes ? `${migratedNotes}\n${line}` : line;
      }
    }

    const existingDept = String(op.department || '').trim();
    const isCustomDept = Boolean(existingDept && !DEPARTMENT_OPTIONS.includes(existingDept));

    return {
      ...op,
      ...(asDuplicate ? { 'Opening ID': '', 'Posted On': '', 'Last Updated': '', Status: 'open' } : {}),
      Status: asDuplicate ? 'open' : normalizeOpeningStatus(op.Status),
      clientId: op.clientId || matchedClient?.clientId || '',
      'Client Name': matchedClient?.clientName || op['Client Name'] || '',
      department: existingDept,
      _customDepartment: isCustomDept,
      priority: normalizeOpeningPriority(op.priority),
      assignMode: op.assignMode || (op.assignedRecruiters && op.assignedRecruiters.length > 0 ? 'specific' : 'unassigned'),
      assignedRecruiters: op.assignedRecruiters || [],
      skills: op.skills || [],
      languagesRequired: op.languagesRequired || [],
      mustHaves: op.mustHaves || [],
      benefits: op.benefits || [],
      _salaryMinStr: minSal !== null && minSal !== undefined ? String(minSal) : '',
      _salaryMaxStr: maxSal !== null && maxSal !== undefined ? String(maxSal) : '',
      salaryType: op.salaryType || 'In-hand',
      hasIncentives: Boolean(op.hasIncentives),
      incentiveDetails: op.incentiveDetails || '',
      salaryNotes: op.salaryNotes ?? op['Other Details / Perks'] ?? '',
      _expMinStr: minExp !== null && minExp !== undefined ? String(minExp) : '',
      _expMaxStr: maxExp !== null && maxExp !== undefined ? String(maxExp) : '',
      clientContactPerson: op.clientContactPerson || matchedClient?.contactPerson || '',
      clientContactPhone: op.clientContactPhone || matchedClient?.contactPhone || '',
      clientContactEmail: op.clientContactEmail || matchedClient?.contactEmail || '',
      _feeValStr: op.feeValue !== null && op.feeValue !== undefined ? String(op.feeValue) : '',
      _customPaymentDaysStr:
        op.paymentTermsCustomDays !== null && op.paymentTermsCustomDays !== undefined
          ? String(op.paymentTermsCustomDays)
          : '',
      notes: migratedNotes
    };
  };

  const handleOpenEdit = (op: Opening) => {
    setFormErrors({});
    setSkillDraft('');
    setHrDropdownOpen(false);
    setHrSearch('');
    setActiveFormSection('basics');
    setEditFormData(buildFormStateFromOpening(op, false));
    setIsEditModalOpen(true);
  };

  const handleDuplicateOpening = (op: Opening) => {
    setFormErrors({});
    setSkillDraft('');
    setHrDropdownOpen(false);
    setHrSearch('');
    setActiveFormSection('basics');
    setEditFormData(buildFormStateFromOpening(op, true));
    setIsEditModalOpen(true);
  };

  const handleQuickStatusChange = async (op: Opening, nextStatus: CanonicalOpeningStatus) => {
    try {
      await api.saveOpening({
        'Opening ID': op['Opening ID'],
        Status: nextStatus
      });
      if (selectedOpening?.['Opening ID'] === op['Opening ID']) {
        setSelectedOpening({ ...selectedOpening, Status: nextStatus });
      }
      showToast('success', `${op['Opening ID']} marked ${formatOpeningStatusLabel(nextStatus)}.`);
      onRefresh();
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to update opening status.');
    }
  };

  const handleAddSkillChip = () => {
    const tokens = skillDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;
    setEditFormData((prev) => {
      const existing = prev.skills || [];
      const existingLower = new Set(existing.map((s) => s.toLowerCase()));
      const merged = [...existing];
      for (const t of tokens) {
        if (!existingLower.has(t.toLowerCase())) {
          existingLower.add(t.toLowerCase());
          merged.push(t);
        }
      }
      return {
        ...prev,
        skills: merged,
        'Skills Required': merged.join(', ')
      };
    });
    setSkillDraft('');
  };

  const handleRemoveSkillChip = (skillToRemove: string) => {
    setEditFormData((prev) => {
      const nextSkills = (prev.skills || []).filter((s) => s !== skillToRemove);
      return {
        ...prev,
        skills: nextSkills,
        'Skills Required': nextSkills.join(', ')
      };
    });
  };

  const handleToggleArrayChip = (field: 'benefits' | 'languagesRequired' | 'mustHaves', val: string) => {
    setEditFormData((prev) => {
      const curr = prev[field] || [];
      const next = curr.includes(val) ? curr.filter((x) => x !== val) : [...curr, val];
      return { ...prev, [field]: next };
    });
  };

  const handleJdFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setJdUploading(true);
      const uploaded = await api.uploadOpeningJdFile(editFormData['Opening ID'] || 'new', file);
      setEditFormData((prev) => ({ ...prev, jdFile: uploaded }));
      showToast('success', `Attached JD file "${uploaded.name}".`);
    } catch (err: any) {
      showToast('error', err?.message || 'Could not attach JD file.');
    } finally {
      setJdUploading(false);
      e.target.value = '';
    }
  };

  const handleSaveOpening = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const roleVal = String(editFormData['Position / Role'] || '').trim();
    const clientNameVal = String(editFormData['Client Name'] || '').trim();
    const locationVal = String(editFormData['Job Location (City)'] || '').trim();
    const vacanciesNum = Number(editFormData['No. of Vacancies']);

    if (!roleVal) errs.role = 'Role / Position is required.';
    if (!clientNameVal) errs.client = 'Please select a Client.';
    if (!locationVal) errs.location = 'City is required.';
    if (!Number.isFinite(vacanciesNum) || vacanciesNum < 1) errs.vacancies = 'Vacancies must be at least 1.';

    const minSal = editFormData._salaryMinStr?.trim() ? Number(editFormData._salaryMinStr) : null;
    const maxSal = editFormData._salaryMaxStr?.trim() ? Number(editFormData._salaryMaxStr) : null;
    if (minSal !== null && (!Number.isFinite(minSal) || minSal < 0)) {
      errs.salary = 'Enter a valid minimum monthly salary.';
    }
    if (maxSal !== null && (!Number.isFinite(maxSal) || maxSal < 0)) {
      errs.salary = 'Enter a valid maximum monthly salary.';
    }
    if (minSal !== null && maxSal !== null && maxSal < minSal) {
      errs.salary = 'Salary Max must be greater than or equal to Salary Min.';
    }

    const minExp = editFormData._expMinStr?.trim() !== '' && editFormData._expMinStr !== undefined ? Number(editFormData._expMinStr) : null;
    const maxExp = editFormData._expMaxStr?.trim() !== '' && editFormData._expMaxStr !== undefined ? Number(editFormData._expMaxStr) : null;
    if (minExp !== null && (!Number.isFinite(minExp) || minExp < 0)) {
      errs.experience = 'Min years cannot be negative.';
    }
    if (maxExp !== null && (!Number.isFinite(maxExp) || maxExp < 0)) {
      errs.experience = 'Max years cannot be negative.';
    }
    if (minExp !== null && maxExp !== null && maxExp < minExp) {
      errs.experience = 'Experience Max must be greater than or equal to Experience Min.';
    }

    if (Object.keys(errs).length > 0) {
      setFormErrors(errs);
      if (errs.role || errs.client || errs.location || errs.vacancies) setActiveFormSection('basics');
      else if (errs.salary) setActiveFormSection('compensation');
      else if (errs.experience) setActiveFormSection('requirements');
      return;
    }

    const {
      _salaryMinStr,
      _salaryMaxStr,
      _expMinStr,
      _expMaxStr,
      _feeValStr,
      _customPaymentDaysStr,
      _customDepartment,
      ...cleanBase
    } = editFormData;

    const skillsArr = cleanBase.skills || [];
    const formattedSlab = formatOpeningSalaryDisplay({
      salaryMin: minSal,
      salaryMax: maxSal,
      'Salary Slab (₹ / month)': ''
    });
    const expDisplay = formatExperienceDisplay({
      experienceMin: minExp,
      experienceMax: maxExp,
      'Experience Required': ''
    });

    const feeValNum = _feeValStr?.trim() ? Number(_feeValStr) : null;
    const customPayNum = _customPaymentDaysStr?.trim() ? Number(_customPaymentDaysStr) : null;

    const payload: Partial<Opening> = {
      ...cleanBase,
      'Position / Role': roleVal,
      'Client Name': clientNameVal,
      'Job Location (City)': locationVal,
      area: String(cleanBase.area || '').trim(),
      'No. of Vacancies': Math.floor(vacanciesNum),
      Status: normalizeOpeningStatus(cleanBase.Status),
      priority: normalizeOpeningPriority(cleanBase.priority),
      skills: skillsArr,
      'Skills Required': skillsArr.join(', '),
      experienceMin: minExp,
      experienceMax: maxExp,
      'Experience Required': expDisplay,
      salaryMin: minSal,
      salaryMax: maxSal,
      salaryNotes: String(cleanBase.salaryNotes || '').trim(),
      'Other Details / Perks': String(cleanBase.salaryNotes || '').trim(),
      notes: String(cleanBase.notes || '').trim(),
      'Salary Slab (₹ / month)': formattedSlab || String(cleanBase['Salary Slab (₹ / month)'] || '').trim(),
      ...(cleanBase.hasIncentives ? { incentiveDetails: String(cleanBase.incentiveDetails || '').trim() } : { incentiveDetails: '' }),
      feeValue: feeValNum !== null && Number.isFinite(feeValNum) ? feeValNum : null,
      paymentTermsCustomDays: cleanBase.paymentTerms === 'Custom' && customPayNum !== null && Number.isFinite(customPayNum) ? customPayNum : null
    };

    try {
      setSaving(true);
      await api.saveOpening(payload);
      setIsEditModalOpen(false);
      showToast('success', cleanBase['Opening ID'] ? `Updated ${cleanBase['Opening ID']}.` : 'New opening created.');
      onRefresh();
    } catch (err: any) {
      showToast('error', 'Error saving opening: ' + (err?.message || 'Unknown error'));
    } finally {
      setSaving(false);
    }
  };

  const buildWhatsAppJDText = (op: Opening): string => {
    const sal = formatOpeningSalaryDisplay(op);
    const exp = formatExperienceDisplay(op);
    const loc = [op['Job Location (City)'], op.area].filter(Boolean).join(' — ');
    const lines = [
      `*Job Opening: ${toTitleCaseRole(op['Position / Role'])}* (${op['Opening ID']})`,
      `Company: ${op['Client Name'] || '-'}`,
      op.employmentType ? `Type: ${op.employmentType}` : null,
      `Location: ${loc || '-'}`,
      sal ? `Salary: ${sal}/month${op.salaryType ? ` (${op.salaryType})` : ''}` : null,
      op.hasIncentives && op.incentiveDetails ? `Incentives: ${op.incentiveDetails}` : null,
      op.salaryNotes ? `Perks / Bonus: ${op.salaryNotes}` : null,
      op.benefits && op.benefits.length > 0 ? `Benefits: ${op.benefits.join(', ')}` : null,
      exp ? `Experience: ${exp}` : null,
      op.Qualification ? `Qualification: ${op.Qualification}` : null,
      op.languagesRequired && op.languagesRequired.length > 0 ? `Languages: ${op.languagesRequired.join(', ')}` : null,
      op['Shift / Timings'] ? `Timings: ${op['Shift / Timings']}` : null,
      op['Working Days'] ? `Working Days: ${op['Working Days']}` : null,
      op['Interview Mode / Process'] ? `Interview Process: ${op['Interview Mode / Process']}` : null,
      op['Office / Interview Address'] ? `Address: ${op['Office / Interview Address']}` : null,
      op['Skills Required'] ? `Skills: ${op['Skills Required']}` : null,
      op.jobDescription ? `\n${op.jobDescription}` : null
    ].filter(Boolean);
    return lines.join('\n');
  };

  const handleCopyText = async (text: string, flagKey: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFlag(flagKey);
      showToast('success', `${label} copied to clipboard.`);
      setTimeout(() => setCopiedFlag(null), 2000);
    } catch {
      showToast('error', 'Clipboard copy not permitted in this browser.');
    }
  };

  const handleExportOpenings = async () => {
    if (!canManageOpenings) return;
    const nowStamp = new Date().toISOString().slice(0, 10);
    const exportRows: OpeningCsvRow[] = filtered.map((op) => ({
      ...op,
      assignedRecruiterLabel: formatAssignedRecruiterSummary(op),
      targetCloseDisplay: op.targetCloseDate ? formatDateDDMMYYYY(op.targetCloseDate) : ''
    }));
    await downloadCSV({
      filename: `NovaPulse_Openings_${filterStatus}_${nowStamp}.csv`,
      columns: OPENING_CSV_COLUMNS,
      data: exportRows,
      moduleName: 'Openings',
      currentUserEmail: currentUser.email
    });
  };

  const toggleTableSort = (field: TableSortField) => {
    setTableSort((prev) => {
      if (prev && prev.field === field) {
        return { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      }
      return { field, dir: 'asc' };
    });
  };

  const renderSortChevron = (field: TableSortField) => {
    if (!tableSort || tableSort.field !== field) return <ArrowUpDown className="h-3 w-3 inline ml-1 opacity-40" />;
    return tableSort.dir === 'asc'
      ? <ArrowUp className="h-3 w-3 inline ml-1 text-primary" />
      : <ArrowDown className="h-3 w-3 inline ml-1 text-primary" />;
  };

  const renderRecruiterAvatars = (op: Opening) => {
    if (op.assignMode === 'all_hr') {
      return (
        <span
          title="Assigned to All HR Recruiters"
          className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800"
        >
          All HR
        </span>
      );
    }
    const list = op.assignedRecruiters || [];
    if (list.length === 0) {
      return <span className="text-[10px] text-muted-foreground">Unassigned</span>;
    }
    const visible = list.slice(0, 3);
    const extra = list.length - visible.length;
    const fullTooltip = list.map((r) => r.hrName).join(', ');
    return (
      <div className="inline-flex items-center -space-x-1.5" title={`Assigned HR: ${fullTooltip}`}>
        {visible.map((r) => (
          <span
            key={r.hrEmail || r.hrName}
            className="h-5 w-5 rounded-full bg-primary/15 text-primary border border-card flex items-center justify-center text-[9px] font-bold uppercase"
          >
            {getInitials(r.hrName)}
          </span>
        ))}
        {extra > 0 && (
          <span className="h-5 px-1.5 rounded-full bg-muted text-foreground border border-card flex items-center justify-center text-[9px] font-bold">
            +{extra}
          </span>
        )}
      </div>
    );
  };

  const renderMenuItems = (op: Opening, st: CanonicalOpeningStatus) => (
    <div
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 bottom-full mb-1 w-48 rounded-xl border border-border bg-card shadow-xl p-1.5 z-40 text-xs space-y-0.5"
    >
      {canManageOpenings && (
        <>
          <button
            type="button"
            onClick={() => {
              setOpenMenuId(null);
              handleOpenEdit(op);
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
          >
            <Edit2 className="h-3.5 w-3.5 text-muted-foreground" /> Edit opening
          </button>
          <button
            type="button"
            onClick={() => {
              setOpenMenuId(null);
              handleDuplicateOpening(op);
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
          >
            <Copy className="h-3.5 w-3.5 text-muted-foreground" /> Duplicate
          </button>
          {st !== 'on_hold' ? (
            <button
              type="button"
              onClick={() => {
                setOpenMenuId(null);
                handleQuickStatusChange(op, 'on_hold');
              }}
              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 text-amber-700 dark:text-amber-300"
            >
              <PauseCircle className="h-3.5 w-3.5" /> Put on hold
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setOpenMenuId(null);
                handleQuickStatusChange(op, 'open');
              }}
              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 text-emerald-700 dark:text-emerald-300"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reopen
            </button>
          )}
          {st !== 'closed' && (
            <button
              type="button"
              onClick={() => {
                setOpenMenuId(null);
                handleQuickStatusChange(op, 'closed');
              }}
              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 text-red-600 dark:text-red-400"
            >
              <XCircle className="h-3.5 w-3.5" /> Close opening
            </button>
          )}
        </>
      )}
      <button
        type="button"
        onClick={() => {
          setOpenMenuId(null);
          handleCopyText(buildWhatsAppJDText(op), `jd-${op['Opening ID']}`, 'WhatsApp JD');
        }}
        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
      >
        <Share2 className="h-3.5 w-3.5 text-emerald-600" /> Copy JD to WhatsApp
      </button>
    </div>
  );

  const renderGridCard = (op: Opening) => {
    const st = normalizeOpeningStatus(op.Status);
    const sal = formatOpeningSalaryDisplay(op);
    const exp = formatExperienceDisplay(op);
    const seats = Number(op['No. of Vacancies']) || 1;
    const priority = normalizeOpeningPriority(op.priority);
    const overdue = isOpeningOverdue(op.targetCloseDate, st);
    const targetCloseDisplay = op.targetCloseDate ? formatDateDDMMYYYY(op.targetCloseDate) : '';
    const stats = pipelineByOpening[op['Opening ID']] || { linedUp: 0, interviewed: 0, selected: 0, joined: 0 };
    const isMenuOpen = openMenuId === `card-${op['Opening ID']}`;
    const locationLabel = [op['Job Location (City)'], op.area].filter(Boolean).join(', ');

    return (
      <div
        key={op['Opening ID']}
        onClick={() => setSelectedOpening(op)}
        title={op['Skills Required'] ? `Skills: ${op['Skills Required']}` : undefined}
        className={`p-4 rounded-2xl border bg-card shadow-sm hover:shadow-md transition-all cursor-pointer flex flex-col justify-between min-h-[180px] group ${
          overdue
            ? 'border-red-400 dark:border-red-700 bg-red-50/30 dark:bg-red-950/15 hover:border-red-500'
            : 'border-border hover:border-primary/40'
        }`}
      >
        <div className="space-y-2">
          {/* 1. ID + Priority + Status */}
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                {op['Opening ID']}
              </span>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getPriorityBadgeClasses(priority)}`}>
                {priority}
              </span>
            </div>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${getStatusBadgeClasses(st)}`}>
              {formatOpeningStatusLabel(st)}
            </span>
          </div>

          {/* 2. Role Title (1 line ellipsis, Title Case) */}
          <h3 className="font-bold text-sm text-foreground truncate group-hover:text-primary transition-colors">
            {toTitleCaseRole(op['Position / Role']) || 'Untitled Role'}
          </h3>

          {/* 3. Client + Location on ONE line */}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground truncate">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNavigate?.('clients');
              }}
              className="font-semibold text-primary hover:underline truncate max-w-[50%]"
              title={op['Client Name']}
            >
              {op['Client Name'] || 'Client not set'}
            </button>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 truncate">
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="truncate">{locationLabel || '—'}</span>
            </span>
          </div>

          {/* 4. Compact Chips */}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
            {sal && (
              <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 font-semibold">
                {sal}
              </span>
            )}
            {exp && (
              <span className="px-2 py-0.5 rounded-md bg-muted text-muted-foreground font-medium truncate max-w-[115px]">
                {exp}
              </span>
            )}
            {op.employmentType && (
              <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 font-medium">
                {op.employmentType}
              </span>
            )}
            <span className="px-2 py-0.5 rounded-md bg-muted/70 text-foreground font-medium">
              {seats} {seats === 1 ? 'seat' : 'seats'}
            </span>
          </div>

          {/* 5. Target Close + Assigned Recruiter */}
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
            <div>{renderRecruiterAvatars(op)}</div>
            {targetCloseDisplay && (
              <span
                className={`inline-flex items-center gap-1 font-mono text-[10px] font-semibold ${
                  overdue ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
                }`}
                title={overdue ? 'Target Close Date overdue' : 'Target Close Date'}
              >
                <Calendar className="h-3 w-3" />
                {targetCloseDisplay}
                {overdue && ' (Overdue)'}
              </span>
            )}
          </div>

          {/* 6. Mini Pipeline */}
          <div className="text-[11px] text-muted-foreground pt-0.5 truncate">
            <span>Lined up <strong className="text-foreground">{stats.linedUp}</strong></span>
            {' · '}
            <span>Interviewed <strong className="text-foreground">{stats.interviewed}</strong></span>
            {' · '}
            <span>Selected <strong className="text-foreground">{stats.selected}</strong></span>
            {' · '}
            <span>Joined <strong className="text-foreground">{stats.joined}</strong></span>
          </div>
        </div>

        {/* Footer Actions */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="pt-2.5 mt-2.5 border-t border-border/70 flex items-center justify-between gap-2 relative"
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onLineUpCandidate(op)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[11px] font-semibold shadow-sm"
            >
              <UserPlus className="h-3 w-3" /> Line up
            </button>
            <button
              type="button"
              onClick={() => setSelectedOpening(op)}
              className="px-2 py-1 rounded-lg text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              Details
            </button>
          </div>

          <div className="relative">
            <button
              type="button"
              aria-label={`More actions for ${op['Opening ID']}`}
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(isMenuOpen ? null : `card-${op['Opening ID']}`);
              }}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {isMenuOpen && renderMenuItems(op, st)}
          </div>
        </div>
      </div>
    );
  };

  const drawerCandidateGroups = useMemo(() => {
    if (!selectedOpening) return [];
    const list = pipelineByOpening[selectedOpening['Opening ID']]?.candidates || [];
    const map = new Map<string, Candidate[]>();
    list.forEach((c) => {
      const st = String(c['Pipeline Stage'] || 'Other').trim();
      const arr = map.get(st) || [];
      arr.push(c);
      map.set(st, arr);
    });
    return Array.from(map.entries());
  }, [selectedOpening, pipelineByOpening]);

  const modalClientValue = useMemo(() => {
    const matched = resolveClientForOpening(editFormData);
    return matched?.clientId || editFormData.clientId || editFormData['Client Name'] || '';
  }, [editFormData, resolveClientForOpening]);

  const modalSections: Array<{ id: FormSectionId; label: string; hasError?: boolean }> = useMemo(
    () => [
      { id: 'basics', label: 'Basics', hasError: Boolean(formErrors.role || formErrors.client || formErrors.location || formErrors.vacancies) },
      { id: 'compensation', label: 'Compensation', hasError: Boolean(formErrors.salary) },
      { id: 'requirements', label: 'Requirements', hasError: Boolean(formErrors.experience) },
      { id: 'interview', label: 'Interview' },
      ...(isCommercialAdmin ? [{ id: 'commercials' as FormSectionId, label: 'Commercials' }] : []),
      { id: 'notes', label: 'Notes' }
    ],
    [formErrors, isCommercialAdmin]
  );

  const filteredModalHrs = useMemo(() => {
    const q = hrSearch.trim().toLowerCase();
    if (!q) return assignableRecruiters;
    return assignableRecruiters.filter(
      (r) => r.hrName.toLowerCase().includes(q) || r.hrEmail.toLowerCase().includes(q)
    );
  }, [assignableRecruiters, hrSearch]);

  const toggleHrInOpening = (hr: { hrEmail: string; hrName: string; hrId?: string }) => {
    setEditFormData((prev) => {
      const curr = prev.assignMode === 'all_hr' ? [] : prev.assignedRecruiters || [];
      const exists = curr.some((r) => r.hrEmail.toLowerCase() === hr.hrEmail.toLowerCase());
      const next = exists
        ? curr.filter((r) => r.hrEmail.toLowerCase() !== hr.hrEmail.toLowerCase())
        : [...curr, { hrEmail: hr.hrEmail, hrName: hr.hrName, ...(hr.hrId ? { hrId: hr.hrId } : {}) }];
      return {
        ...prev,
        assignMode: next.length > 0 ? 'specific' : 'unassigned',
        assignedRecruiters: next
      };
    });
  };

  return (
    <div className="space-y-4 pb-16 md:pb-4">
      {/* Toast Notification */}
      {toastMsg && (
        <div
          role="status"
          className={`fixed bottom-20 md:bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl border shadow-lg text-xs font-semibold flex items-center gap-2 animate-in fade-in ${
            toastMsg.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950 dark:border-red-800 dark:text-red-200'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-200'
          }`}
        >
          {toastMsg.type === 'error' ? <AlertCircle className="h-4 w-4" /> : <Check className="h-4 w-4" />}
          <span>{toastMsg.text}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2 whitespace-nowrap">
            <Briefcase className="h-5 w-5 text-primary shrink-0" />
            <span>{dynamicTitle}</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {filtered.length} shown · {statusCounts.open} open · {statusCounts.on_hold} on hold · {statusCounts.closed} closed
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canManageOpenings && (
            <button
              type="button"
              onClick={handleExportOpenings}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
              title="Export Openings to CSV"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export</span>
            </button>
          )}
          {canManageOpenings && (
            <button
              type="button"
              onClick={handleOpenAdd}
              className="hidden md:flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm shadow-primary/20 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" /> Add Opening
            </button>
          )}
        </div>
      </div>

      {/* Sticky Toolbar */}
      <div className="sticky top-0 z-10 p-2.5 rounded-xl border border-border bg-card/95 backdrop-blur shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Fuzzy Search */}
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search role, client, city, skills..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              spellCheck={true}
              className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-2 focus:ring-primary/20"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Segmented Status Pills with Counts */}
          <div className="flex items-center rounded-lg border border-border p-0.5 bg-muted/40 overflow-x-auto max-w-full">
            {(
              [
                { id: 'open', label: 'Open', count: statusCounts.open },
                { id: 'on_hold', label: 'On Hold', count: statusCounts.on_hold },
                { id: 'closed', label: 'Closed', count: statusCounts.closed },
                { id: 'all', label: 'All', count: statusCounts.all }
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilterStatus(pill.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 whitespace-nowrap transition-colors ${
                  filterStatus === pill.id
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span>{pill.label}</span>
                <span className="text-[10px] px-1.5 py-0 rounded-full bg-muted text-muted-foreground font-mono">
                  {pill.count}
                </span>
              </button>
            ))}
          </div>

          {/* HR "My Openings" quick filter */}
          {isHrRole && (
            <button
              type="button"
              onClick={() => setMyOpeningsOnly((v) => !v)}
              aria-pressed={myOpeningsOnly}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
                myOpeningsOnly
                  ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                  : 'border-border bg-background text-foreground hover:bg-muted'
              }`}
            >
              My Openings
            </button>
          )}

          {/* Desktop Filters */}
          <div className="hidden md:flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by client"
              value={filterClient}
              onChange={(e) => setFilterClient(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none max-w-[150px]"
            >
              <option value="">All Clients</option>
              {clientFilterOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by location"
              value={filterCity}
              onChange={(e) => setFilterCity(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none max-w-[130px]"
            >
              <option value="">All Cities</option>
              {cityFilterOptions.map((city) => (
                <option key={city} value={city}>
                  {city}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by assigned recruiter"
              value={filterRecruiter}
              onChange={(e) => setFilterRecruiter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none max-w-[150px]"
            >
              <option value="">All Recruiters</option>
              <option value="__ALL_HR__">All HR</option>
              {assignableRecruiters.map((r) => (
                <option key={r.hrEmail} value={r.hrEmail}>
                  {r.hrName}
                </option>
              ))}
              <option value="__UNASSIGNED__">Unassigned</option>
            </select>

            <select
              aria-label="Sort openings"
              value={sortBy}
              onChange={(e) => {
                setTableSort(null);
                setSortBy(e.target.value as SortOption);
              }}
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
            >
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="priority">Priority</option>
              <option value="target_close">Target Close</option>
              <option value="role_asc">Role A–Z</option>
              <option value="client_asc">Client A–Z</option>
              <option value="most_vacancies">Most vacancies</option>
            </select>

            <button
              type="button"
              onClick={() => setGroupByClient((v) => !v)}
              aria-pressed={groupByClient}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                groupByClient
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
              title="Group openings by client"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Group by client</span>
            </button>
          </div>

          {/* Mobile Filters Button */}
          <button
            type="button"
            onClick={() => setMobileFiltersOpen(true)}
            className="md:hidden flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs font-medium text-foreground"
          >
            <Filter className="h-3.5 w-3.5" />
            <span>Filters</span>
            {activeMobileFilterCount > 0 && (
              <span className="px-1.5 rounded-full bg-primary text-primary-foreground text-[10px] font-bold">
                {activeMobileFilterCount}
              </span>
            )}
          </button>

          {/* View Toggle: Grid | List */}
          <div className="flex items-center rounded-lg border border-border p-0.5 bg-muted/40 ml-auto">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                viewMode === 'grid' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="Grid View"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Grid</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                viewMode === 'list' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="List Table View"
            >
              <TableIcon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">List</span>
            </button>
          </div>
        </div>
      </div>

      {/* Empty State OR Content */}
      {filtered.length === 0 ? (
        <div className="py-14 px-4 text-center bg-card rounded-2xl border border-border space-y-3">
          <div className="text-sm font-semibold text-foreground">
            {search.trim()
              ? `No openings match "${search.trim()}"`
              : 'No openings match the active filters.'}
          </div>
          <p className="text-xs text-muted-foreground">
            Try clearing filters or switching the status tab above.
          </p>
          <button
            type="button"
            onClick={clearAllFilters}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border bg-muted/40 hover:bg-muted text-xs font-semibold text-foreground transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Clear filters
          </button>
        </div>
      ) : viewMode === 'grid' ? (
        groupByClient && groupedByClient ? (
          <div className="space-y-5">
            {groupedByClient.map(([clientLabel, list]) => (
              <div key={clientLabel} className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-primary" />
                    <span>{clientLabel}</span>
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground">
                      {list.length}
                    </span>
                  </h2>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3.5">
                  {list.map(renderGridCard)}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3.5">
            {filtered.map(renderGridCard)}
          </div>
        )
      ) : (
        /* Dense List View Table */
        <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
          <div className="overflow-x-auto max-h-[75vh] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur border-b border-border text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th onClick={() => toggleTableSort('id')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    ID {renderSortChevron('id')}
                  </th>
                  <th onClick={() => toggleTableSort('priority')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Priority {renderSortChevron('priority')}
                  </th>
                  <th onClick={() => toggleTableSort('role')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Role {renderSortChevron('role')}
                  </th>
                  <th onClick={() => toggleTableSort('client')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Client {renderSortChevron('client')}
                  </th>
                  <th onClick={() => toggleTableSort('employment')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Type {renderSortChevron('employment')}
                  </th>
                  <th onClick={() => toggleTableSort('location')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Location {renderSortChevron('location')}
                  </th>
                  <th onClick={() => toggleTableSort('salary')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Salary {renderSortChevron('salary')}
                  </th>
                  <th onClick={() => toggleTableSort('exp')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Exp {renderSortChevron('exp')}
                  </th>
                  <th onClick={() => toggleTableSort('seats')} className="px-3 py-2.5 whitespace-nowrap text-center cursor-pointer hover:text-foreground">
                    Seats {renderSortChevron('seats')}
                  </th>
                  <th onClick={() => toggleTableSort('linedUp')} className="px-3 py-2.5 whitespace-nowrap text-center cursor-pointer hover:text-foreground">
                    Lined up {renderSortChevron('linedUp')}
                  </th>
                  <th onClick={() => toggleTableSort('recruiter')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Assigned HR {renderSortChevron('recruiter')}
                  </th>
                  <th onClick={() => toggleTableSort('targetClose')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Target Close {renderSortChevron('targetClose')}
                  </th>
                  <th onClick={() => toggleTableSort('status')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Status {renderSortChevron('status')}
                  </th>
                  <th onClick={() => toggleTableSort('age')} className="px-3 py-2.5 whitespace-nowrap text-center cursor-pointer hover:text-foreground">
                    Age {renderSortChevron('age')}
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((op) => {
                  const st = normalizeOpeningStatus(op.Status);
                  const priority = normalizeOpeningPriority(op.priority);
                  const overdue = isOpeningOverdue(op.targetCloseDate, st);
                  const sal = formatOpeningSalaryDisplay(op);
                  const exp = formatExperienceDisplay(op);
                  const seats = Number(op['No. of Vacancies']) || 1;
                  const stats = pipelineByOpening[op['Opening ID']] || { linedUp: 0 };
                  const ageDays = getOpeningAgeDays(op);
                  const isMenuOpen = openMenuId === `row-${op['Opening ID']}`;
                  const locText = [op['Job Location (City)'], op.area].filter(Boolean).join(', ');
                  const targetCloseDisplay = op.targetCloseDate ? formatDateDDMMYYYY(op.targetCloseDate) : '';

                  return (
                    <tr
                      key={op['Opening ID']}
                      onClick={() => setSelectedOpening(op)}
                      className={`h-[44px] cursor-pointer transition-colors ${
                        overdue
                          ? 'bg-red-50/70 hover:bg-red-100/70 dark:bg-red-950/25 dark:hover:bg-red-950/40'
                          : 'hover:bg-muted/50'
                      }`}
                    >
                      <td className="px-3 py-1.5 font-mono font-semibold text-foreground whitespace-nowrap">
                        {op['Opening ID']}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getPriorityBadgeClasses(priority)}`}>
                          {priority}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 font-semibold text-foreground max-w-[190px] truncate" title={op['Position / Role']}>
                        {toTitleCaseRole(op['Position / Role']) || 'Untitled Role'}
                      </td>
                      <td className="px-3 py-1.5 text-primary font-medium whitespace-nowrap">
                        {op['Client Name'] || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">
                        {op.employmentType || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground whitespace-nowrap max-w-[150px] truncate" title={locText}>
                        {locText || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap font-medium text-foreground">
                        {sal || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">
                        {exp || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-center font-mono">
                        {seats}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-center font-mono font-semibold text-foreground">
                        {stats.linedUp}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        {renderRecruiterAvatars(op)}
                      </td>
                      <td
                        className={`px-3 py-1.5 whitespace-nowrap font-mono ${
                          overdue ? 'text-red-600 dark:text-red-400 font-bold' : 'text-muted-foreground'
                        }`}
                      >
                        {targetCloseDisplay ? `${targetCloseDisplay}${overdue ? ' !' : ''}` : '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {canManageOpenings ? (
                          <select
                            aria-label={`Change status for ${op['Opening ID']}`}
                            value={st}
                            onChange={(e) => handleQuickStatusChange(op, e.target.value as CanonicalOpeningStatus)}
                            className={`text-[11px] font-bold px-2 py-0.5 rounded-full border cursor-pointer outline-none ${getStatusBadgeClasses(st)}`}
                          >
                            <option value="open">Open</option>
                            <option value="on_hold">On Hold</option>
                            <option value="closed">Closed</option>
                          </select>
                        ) : (
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getStatusBadgeClasses(st)}`}>
                            {formatOpeningStatusLabel(st)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-center font-mono text-muted-foreground">
                        {ageDays !== null ? `${ageDays}d` : '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-right relative" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5 relative">
                          <button
                            type="button"
                            onClick={() => onLineUpCandidate(op)}
                            className="px-2 py-1 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground text-[11px] font-semibold"
                          >
                            Line up
                          </button>
                          <button
                            type="button"
                            aria-label={`More actions for ${op['Opening ID']}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuId(isMenuOpen ? null : `row-${op['Opening ID']}`);
                            }}
                            className="p-1 rounded-md hover:bg-muted text-muted-foreground"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                          {isMenuOpen && renderMenuItems(op, st)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Mobile Sticky Add Opening FAB */}
      {canManageOpenings && (
        <button
          type="button"
          onClick={handleOpenAdd}
          className="md:hidden fixed bottom-5 right-5 z-30 flex items-center gap-1.5 px-4 py-3 rounded-full bg-primary text-primary-foreground text-xs font-bold shadow-xl shadow-primary/30"
        >
          <Plus className="h-4 w-4" /> Add Opening
        </button>
      )}

      {/* Mobile Filters Bottom Sheet */}
      {mobileFiltersOpen && (
        <div
          onClick={() => setMobileFiltersOpen(false)}
          className="md:hidden fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-card rounded-t-2xl border-t border-border p-5 space-y-4 max-h-[80vh] overflow-y-auto animate-in slide-in-from-bottom"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-foreground">Filter &amp; Sort Openings</h3>
              <button
                type="button"
                aria-label="Close mobile filters"
                onClick={() => setMobileFiltersOpen(false)}
                className="p-1 rounded-lg hover:bg-muted text-muted-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">Client</label>
                <select
                  value={filterClient}
                  onChange={(e) => setFilterClient(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="">All Clients</option>
                  {clientFilterOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="font-semibold block mb-1">City</label>
                <select
                  value={filterCity}
                  onChange={(e) => setFilterCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="">All Cities</option>
                  {cityFilterOptions.map((city) => (
                    <option key={city} value={city}>{city}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="font-semibold block mb-1">Assigned Recruiter</label>
                <select
                  value={filterRecruiter}
                  onChange={(e) => setFilterRecruiter(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="">All Recruiters</option>
                  <option value="__ALL_HR__">All HR</option>
                  {assignableRecruiters.map((r) => (
                    <option key={r.hrEmail} value={r.hrEmail}>{r.hrName}</option>
                  ))}
                  <option value="__UNASSIGNED__">Unassigned</option>
                </select>
              </div>
              <div>
                <label className="font-semibold block mb-1">Sort By</label>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="newest">Newest</option>
                  <option value="oldest">Oldest</option>
                  <option value="priority">Priority</option>
                  <option value="target_close">Target Close</option>
                  <option value="role_asc">Role A–Z</option>
                  <option value="client_asc">Client A–Z</option>
                  <option value="most_vacancies">Most vacancies</option>
                </select>
              </div>
              <label className="flex items-center gap-2 pt-1 font-medium">
                <input
                  type="checkbox"
                  checked={groupByClient}
                  onChange={(e) => setGroupByClient(e.target.checked)}
                  className="rounded border-border text-primary"
                />
                <span>Group openings by client</span>
              </label>
            </div>
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-border">
              <button
                type="button"
                onClick={() => {
                  clearAllFilters();
                  setMobileFiltersOpen(false);
                }}
                className="px-4 py-2 rounded-lg border border-border text-xs font-semibold"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(false)}
                className="flex-1 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold"
              >
                Show {filtered.length} Opening{filtered.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Right-Side Details Drawer (480px) */}
      {selectedOpening && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="opening-drawer-title"
          onClick={() => setSelectedOpening(null)}
          className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[480px] h-full bg-card border-l border-border shadow-2xl flex flex-col"
          >
            {/* Drawer Header */}
            <div className="px-5 py-4 border-b border-border flex items-start justify-between gap-3 bg-muted/20">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                    {selectedOpening['Opening ID']}
                  </span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getPriorityBadgeClasses(selectedOpening.priority)}`}>
                    {normalizeOpeningPriority(selectedOpening.priority)}
                  </span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getStatusBadgeClasses(normalizeOpeningStatus(selectedOpening.Status))}`}>
                    {formatOpeningStatusLabel(selectedOpening.Status)}
                  </span>
                </div>
                <h2 id="opening-drawer-title" className="text-lg font-bold text-foreground mt-1.5 leading-snug">
                  {toTitleCaseRole(selectedOpening['Position / Role'])}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedOpening(null);
                    onNavigate?.('clients');
                  }}
                  className="text-xs font-semibold text-primary hover:underline flex items-center gap-1 mt-0.5"
                >
                  <Building2 className="h-3.5 w-3.5" />
                  <span>{selectedOpening['Client Name'] || '—'}</span>
                </button>
              </div>
              <button
                type="button"
                aria-label="Close opening details"
                onClick={() => setSelectedOpening(null)}
                className="p-1.5 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Key Fields Grid */}
              <div className="grid grid-cols-2 gap-3 bg-muted/20 p-4 rounded-xl border border-border">
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Location</span>
                  <div className="font-semibold text-foreground mt-0.5">
                    {[selectedOpening['Job Location (City)'], selectedOpening.area].filter(Boolean).join(', ') || '—'}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Department / Type</span>
                  <div className="font-semibold text-foreground mt-0.5">
                    {[selectedOpening.department, selectedOpening.employmentType, selectedOpening.hiringType].filter(Boolean).join(' · ') || '—'}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Salary (Monthly)</span>
                  <div className="font-semibold text-foreground mt-0.5">
                    {formatOpeningSalaryDisplay(selectedOpening) || '—'}
                    {selectedOpening.salaryType ? ` (${selectedOpening.salaryType})` : ''}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Experience</span>
                  <div className="font-semibold text-foreground mt-0.5">{formatExperienceDisplay(selectedOpening) || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Qualification</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening.Qualification || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Notice Accepted</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening.noticePeriodAccepted || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Timings &amp; Days</span>
                  <div className="font-semibold text-foreground mt-0.5">
                    {[selectedOpening['Shift / Timings'], selectedOpening['Working Days']].filter(Boolean).join(' · ') || '—'}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Interview Process</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['Interview Mode / Process'] || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Target Close</span>
                  <div
                    className={`font-semibold mt-0.5 ${
                      isOpeningOverdue(selectedOpening.targetCloseDate, selectedOpening.Status)
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-foreground'
                    }`}
                  >
                    {selectedOpening.targetCloseDate ? formatDateDDMMYYYY(selectedOpening.targetCloseDate) : '—'}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Vacancies / Probation</span>
                  <div className="font-semibold text-foreground mt-0.5">
                    {selectedOpening['No. of Vacancies'] ?? '1'} seat(s)
                    {selectedOpening.probationPeriod ? ` · Probation: ${selectedOpening.probationPeriod}` : ''}
                  </div>
                </div>
              </div>

              {/* Assigned Recruiters */}
              <div className="space-y-1.5">
                <span className="font-semibold text-foreground flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-primary" /> Assigned Recruiters
                </span>
                <div className="text-muted-foreground bg-muted/20 p-2.5 rounded-lg border border-border/60">
                  {formatAssignedRecruiterSummary(selectedOpening)}
                </div>
              </div>

              {/* Incentives / Benefits / Salary Notes */}
              {(selectedOpening.hasIncentives || (selectedOpening.benefits && selectedOpening.benefits.length > 0) || selectedOpening.salaryNotes) && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-foreground flex items-center gap-1.5">
                    <IndianRupee className="h-3.5 w-3.5 text-emerald-600" /> Compensation Perks &amp; Benefits
                  </div>
                  <div className="bg-muted/20 p-3 rounded-lg border border-border/60 space-y-1.5">
                    {selectedOpening.hasIncentives && (
                      <div>
                        <strong>Incentives:</strong> {selectedOpening.incentiveDetails || 'Yes'}
                      </div>
                    )}
                    {selectedOpening.benefits && selectedOpening.benefits.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {selectedOpening.benefits.map((b) => (
                          <span key={b} className="px-2 py-0.5 rounded bg-card border border-border text-[10px] font-medium">
                            {b}
                          </span>
                        ))}
                      </div>
                    )}
                    {selectedOpening.salaryNotes && <p className="text-muted-foreground">{selectedOpening.salaryNotes}</p>}
                  </div>
                </div>
              )}

              {/* Languages & Must-haves */}
              {((selectedOpening.languagesRequired && selectedOpening.languagesRequired.length > 0) ||
                (selectedOpening.mustHaves && selectedOpening.mustHaves.length > 0)) && (
                <div className="space-y-1.5">
                  <strong className="text-foreground">Requirements &amp; Must-haves</strong>
                  <div className="flex flex-wrap gap-1.5">
                    {(selectedOpening.languagesRequired || []).map((lang) => (
                      <span key={lang} className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 text-[10px] font-semibold">
                        Lang: {lang}
                      </span>
                    ))}
                    {(selectedOpening.mustHaves || []).map((mh) => (
                      <span key={mh} className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-semibold">
                        ✓ {mh}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Skills Tags */}
              {((selectedOpening.skills && selectedOpening.skills.length > 0) || selectedOpening['Skills Required']) && (
                <div className="space-y-1.5">
                  <strong className="text-foreground">Skills Required</strong>
                  <div className="flex flex-wrap gap-1.5">
                    {(selectedOpening.skills && selectedOpening.skills.length > 0
                      ? selectedOpening.skills
                      : String(selectedOpening['Skills Required'] || '').split(',').map((s) => s.trim()).filter(Boolean)
                    ).map((sk) => (
                      <span key={sk} className="px-2 py-0.5 rounded-md bg-muted text-foreground text-[11px] font-medium">
                        {sk}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Office Address */}
              {selectedOpening['Office / Interview Address'] && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-primary" /> Office / Interview Address
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(
                            selectedOpening['Office / Interview Address'],
                            `addr-${selectedOpening['Opening ID']}`,
                            'Address'
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border hover:bg-muted text-[11px] font-medium"
                      >
                        {copiedFlag === `addr-${selectedOpening['Opening ID']}` ? (
                          <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                        ) : (
                          <><Copy className="h-3 w-3" /> Copy</>
                        )}
                      </button>
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                          `${selectedOpening['Office / Interview Address']} ${selectedOpening['Job Location (City)'] || ''}`.trim()
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border hover:bg-muted text-[11px] font-medium text-primary"
                      >
                        <ExternalLink className="h-3 w-3" /> Maps
                      </a>
                    </div>
                  </div>
                  <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/60">
                    {selectedOpening['Office / Interview Address']}
                  </p>
                </div>
              )}

              {/* Client Contact POC */}
              {(selectedOpening.clientContactPerson || selectedOpening.clientContactPhone || selectedOpening.clientContactEmail) && (
                <div className="space-y-1">
                  <strong className="text-foreground">Client Interview Contact</strong>
                  <div className="bg-muted/20 p-2.5 rounded-lg border border-border/60 space-y-0.5">
                    {selectedOpening.clientContactPerson && <div className="font-semibold">{selectedOpening.clientContactPerson}</div>}
                    <div className="flex flex-wrap gap-3 text-muted-foreground">
                      {selectedOpening.clientContactPhone && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3 w-3" /> {selectedOpening.clientContactPhone}
                        </span>
                      )}
                      {selectedOpening.clientContactEmail && (
                        <span className="inline-flex items-center gap-1">
                          <Mail className="h-3 w-3" /> {selectedOpening.clientContactEmail}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Commercials (Admin / Super Admin only) */}
              {isCommercialAdmin &&
                (selectedOpening.feeType || selectedOpening.feeValue || selectedOpening.replacementGuarantee || selectedOpening.paymentTerms) && (
                  <div className="space-y-1">
                    <strong className="text-foreground">Opening Commercials (Admin Only)</strong>
                    <div className="bg-muted/20 p-2.5 rounded-lg border border-border/60 grid grid-cols-2 gap-2">
                      <div>
                        Fee: <strong>{selectedOpening.feeType || 'Client Default'}</strong>{' '}
                        {selectedOpening.feeValue !== null && selectedOpening.feeValue !== undefined && selectedOpening.feeType !== 'One Month Salary'
                          ? selectedOpening.feeType === '% of CTC'
                            ? `(${selectedOpening.feeValue}%)`
                            : `(₹${Number(selectedOpening.feeValue).toLocaleString('en-IN')})`
                          : ''}
                      </div>
                      <div>Guarantee: <strong>{selectedOpening.replacementGuarantee || 'Client Default'}</strong></div>
                      <div className="col-span-2">
                        Payment Terms: <strong>{selectedOpening.paymentTerms || 'Client Default'}</strong>
                        {selectedOpening.paymentTerms === 'Custom' && selectedOpening.paymentTermsCustomDays !== null
                          ? ` (${selectedOpening.paymentTermsCustomDays} days)`
                          : ''}
                      </div>
                    </div>
                  </div>
                )}

              {/* Job Description & Attachment */}
              {(selectedOpening.jobDescription || selectedOpening.jdFile) && (
                <div className="space-y-1.5">
                  <strong className="text-foreground">Job Description</strong>
                  {selectedOpening.jobDescription && (
                    <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/60 whitespace-pre-line">
                      {selectedOpening.jobDescription}
                    </p>
                  )}
                  {selectedOpening.jdFile && (
                    <a
                      href={selectedOpening.jdFile.url || selectedOpening.jdFile.dataUrl}
                      download={selectedOpening.jdFile.name}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-muted/20 hover:bg-muted text-primary font-semibold"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span>{selectedOpening.jdFile.name}</span>
                    </a>
                  )}
                </div>
              )}

              {selectedOpening.notes && (
                <div className="space-y-1">
                  <strong className="text-foreground">Internal Notes</strong>
                  <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/60 whitespace-pre-line">
                    {selectedOpening.notes}
                  </p>
                </div>
              )}

              {/* Candidates Linked to this Opening */}
              <div className="space-y-2.5 pt-2 border-t border-border">
                <h3 className="font-bold text-foreground flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-primary" />
                  <span>
                    Candidates for this opening ({pipelineByOpening[selectedOpening['Opening ID']]?.candidates.length || 0})
                  </span>
                </h3>

                {drawerCandidateGroups.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground italic">
                    No candidates lined up for this opening yet.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {drawerCandidateGroups.map(([stageName, list]) => (
                      <div key={stageName} className="space-y-1">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
                          <span>{stageName}</span>
                          <span className="font-mono">{list.length}</span>
                        </div>
                        <div className="space-y-1">
                          {list.map((c) => (
                            <button
                              key={c['Candidate ID']}
                              type="button"
                              onClick={() => onSelectCandidate?.(c['Candidate ID'])}
                              className="w-full text-left px-3 py-2 rounded-lg border border-border bg-muted/20 hover:bg-muted/50 flex items-center justify-between gap-2 transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-foreground truncate">{c['Candidate Name']}</div>
                                <div className="text-[10px] text-muted-foreground font-mono truncate">
                                  {c['Candidate ID']} · {c['Assigned HR'] || 'Unassigned'}
                                </div>
                              </div>
                              <span className="text-[10px] text-primary font-medium shrink-0">View →</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="px-5 py-3.5 border-t border-border bg-muted/20 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  handleCopyText(
                    buildWhatsAppJDText(selectedOpening),
                    `jd-drawer-${selectedOpening['Opening ID']}`,
                    'WhatsApp JD'
                  )
                }
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold"
              >
                {copiedFlag === `jd-drawer-${selectedOpening['Opening ID']}` ? (
                  <><Check className="h-3.5 w-3.5 text-emerald-600" /> Copied JD</>
                ) : (
                  <><Share2 className="h-3.5 w-3.5 text-emerald-600" /> Copy JD for WhatsApp</>
                )}
              </button>

              <div className="flex items-center gap-2">
                {canManageOpenings && (
                  <button
                    type="button"
                    onClick={() => {
                      const op = selectedOpening;
                      setSelectedOpening(null);
                      handleOpenEdit(op);
                    }}
                    className="flex items-center gap-1 px-3 py-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold"
                  >
                    <Edit2 className="h-3.5 w-3.5" /> Edit
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const op = selectedOpening;
                    setSelectedOpening(null);
                    onLineUpCandidate(op);
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
                >
                  <UserPlus className="h-3.5 w-3.5" /> Line up candidate
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 6-Section Add / Edit Opening Modal */}
      {isEditModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="opening-edit-title"
          onClick={() => setIsEditModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl bg-card rounded-2xl border border-border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-muted/20">
              <div>
                <h2 id="opening-edit-title" className="text-base font-bold text-foreground">
                  {editFormData['Opening ID'] ? `Edit Opening (${editFormData['Opening ID']})` : 'New Opening'}
                </h2>
                <p className="text-[11px] text-muted-foreground">
                  Complete Basics (* required) and optional compensation, requirements, interview &amp; notes sections.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close edit opening modal"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Section Stepper Tabs */}
            <div className="px-6 pt-2.5 border-b border-border bg-muted/10 flex items-center gap-1 overflow-x-auto">
              {modalSections.map((sec) => {
                const isActive = activeFormSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => setActiveFormSection(sec.id)}
                    className={`px-3 py-2 text-xs font-semibold border-b-2 whitespace-nowrap flex items-center gap-1.5 transition-colors ${
                      isActive
                        ? 'border-primary text-primary'
                        : 'border-transparent text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <span>{sec.label}</span>
                    {sec.hasError && <span className="h-2 w-2 rounded-full bg-red-500" title="Validation error" />}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSaveOpening} noValidate className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              {/* SECTION 1: BASICS */}
              {activeFormSection === 'basics' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="op-role" className="font-semibold block mb-1">Role / Position *</label>
                    <input
                      id="op-role"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. MIS Executive"
                      value={editFormData['Position / Role'] || ''}
                      onChange={(e) => {
                        setFormErrors((prev) => ({ ...prev, role: '' }));
                        setEditFormData({ ...editFormData, 'Position / Role': e.target.value });
                      }}
                      className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                        formErrors.role ? 'border-red-500' : 'border-border'
                      }`}
                    />
                    {formErrors.role && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.role}</p>}
                  </div>

                  <div>
                    <label htmlFor="op-client" className="font-semibold block mb-1">Client *</label>
                    {normalizedClients.length > 0 ? (
                      <select
                        id="op-client"
                        value={modalClientValue}
                        onChange={(e) => {
                          setFormErrors((prev) => ({ ...prev, client: '' }));
                          const val = e.target.value;
                          const match = normalizedClients.find((c) => c.clientId === val || c.clientName === val);
                          setEditFormData((prev) => ({
                            ...prev,
                            clientId: match?.clientId || '',
                            'Client Name': match?.clientName || val,
                            clientContactPerson: prev.clientContactPerson || match?.contactPerson || '',
                            clientContactPhone: prev.clientContactPhone || match?.contactPhone || '',
                            clientContactEmail: prev.clientContactEmail || match?.contactEmail || ''
                          }));
                        }}
                        className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                          formErrors.client ? 'border-red-500' : 'border-border'
                        }`}
                      >
                        <option value="">Select Client from Master...</option>
                        {normalizedClients.map((c) => (
                          <option key={c.clientId || c.clientName} value={c.clientId || c.clientName}>
                            {c.clientName} {c.clientId ? `(${c.clientId})` : ''}
                          </option>
                        ))}
                        {editFormData['Client Name'] &&
                          !normalizedClients.some(
                            (c) =>
                              c.clientId === editFormData.clientId ||
                              c.clientName.trim().toLowerCase() === String(editFormData['Client Name']).trim().toLowerCase()
                          ) && (
                            <option value={editFormData['Client Name']}>
                              {editFormData['Client Name']} (Legacy)
                            </option>
                          )}
                      </select>
                    ) : (
                      <input
                        id="op-client"
                        type="text"
                        spellCheck={true}
                        placeholder="Client Name"
                        value={editFormData['Client Name'] || ''}
                        onChange={(e) => {
                          setFormErrors((prev) => ({ ...prev, client: '' }));
                          setEditFormData({ ...editFormData, 'Client Name': e.target.value });
                        }}
                        className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                          formErrors.client ? 'border-red-500' : 'border-border'
                        }`}
                      />
                    )}
                    {formErrors.client && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.client}</p>}
                  </div>

                  <div>
                    <label htmlFor="op-dept" className="font-semibold block mb-1">Department</label>
                    {editFormData._customDepartment ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          id="op-dept"
                          type="text"
                          spellCheck={true}
                          placeholder="Custom department name"
                          value={editFormData.department || ''}
                          onChange={(e) => setEditFormData({ ...editFormData, department: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setEditFormData({ ...editFormData, _customDepartment: false, department: '' })}
                          className="px-2 py-2 rounded-lg border border-border hover:bg-muted text-[11px]"
                        >
                          List
                        </button>
                      </div>
                    ) : (
                      <select
                        id="op-dept"
                        value={editFormData.department || ''}
                        onChange={(e) => {
                          if (e.target.value === '__ADD_NEW__') {
                            setEditFormData({ ...editFormData, _customDepartment: true, department: '' });
                          } else {
                            setEditFormData({ ...editFormData, department: e.target.value });
                          }
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      >
                        <option value="">Select Department</option>
                        {DEPARTMENT_OPTIONS.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                        <option value="__ADD_NEW__">+ Add new...</option>
                      </select>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="op-emp-type" className="font-semibold block mb-1">Employment Type</label>
                      <select
                        id="op-emp-type"
                        value={editFormData.employmentType || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, employmentType: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      >
                        <option value="">Select Type</option>
                        {EMPLOYMENT_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="op-hire-type" className="font-semibold block mb-1">Hiring Type</label>
                      <select
                        id="op-hire-type"
                        value={editFormData.hiringType || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, hiringType: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      >
                        <option value="">Select Type</option>
                        {HIRING_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="op-city" className="font-semibold block mb-1">City *</label>
                    <input
                      id="op-city"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. New Delhi"
                      value={editFormData['Job Location (City)'] || ''}
                      onChange={(e) => {
                        setFormErrors((prev) => ({ ...prev, location: '' }));
                        setEditFormData({ ...editFormData, 'Job Location (City)': e.target.value });
                      }}
                      className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                        formErrors.location ? 'border-red-500' : 'border-border'
                      }`}
                    />
                    {formErrors.location && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.location}</p>}
                  </div>

                  <div>
                    <label htmlFor="op-area" className="font-semibold block mb-1">Area / Locality</label>
                    <input
                      id="op-area"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. Karol Bagh, Lajpat Nagar"
                      value={editFormData.area || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, area: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="op-status" className="font-semibold block mb-1">Status</label>
                      <select
                        id="op-status"
                        value={normalizeOpeningStatus(editFormData.Status)}
                        onChange={(e) => setEditFormData({ ...editFormData, Status: e.target.value as CanonicalOpeningStatus })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      >
                        <option value="open">Open</option>
                        <option value="on_hold">On Hold</option>
                        <option value="closed">Closed</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="op-vacancies" className="font-semibold block mb-1">Vacancies *</label>
                      <input
                        id="op-vacancies"
                        type="number"
                        min={1}
                        value={editFormData['No. of Vacancies'] ?? '1'}
                        onChange={(e) => {
                          setFormErrors((prev) => ({ ...prev, vacancies: '' }));
                          setEditFormData({ ...editFormData, 'No. of Vacancies': e.target.value });
                        }}
                        className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                          formErrors.vacancies ? 'border-red-500' : 'border-border'
                        }`}
                      />
                      {formErrors.vacancies && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.vacancies}</p>}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="op-priority" className="font-semibold block mb-1">Priority</label>
                      <select
                        id="op-priority"
                        value={normalizeOpeningPriority(editFormData.priority)}
                        onChange={(e) => setEditFormData({ ...editFormData, priority: e.target.value as OpeningPriority })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      >
                        {PRIORITY_OPTIONS.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="op-target-close" className="font-semibold block mb-1">Target Close Date</label>
                      <DateInputIN
                        id="op-target-close"
                        value={editFormData.targetCloseDate || ''}
                        onChange={(iso) => setEditFormData({ ...editFormData, targetCloseDate: iso })}
                        className="px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      />
                    </div>
                  </div>

                  {/* Assigned Recruiter Multi-Select */}
                  <div className="sm:col-span-2 relative" ref={hrDropdownRef}>
                    <label className="font-semibold block mb-1">Assigned Recruiter(s)</label>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHrDropdownOpen((v) => !v);
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-left flex items-center justify-between gap-2"
                    >
                      <span className="truncate">
                        {editFormData.assignMode === 'all_hr'
                          ? 'All HR (Assigned to every recruiter)'
                          : editFormData.assignedRecruiters && editFormData.assignedRecruiters.length > 0
                          ? editFormData.assignedRecruiters.map((r) => r.hrName).join(', ')
                          : 'Select Assigned Recruiter(s)...'}
                      </span>
                      <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                    </button>

                    {hrDropdownOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="mt-1 w-full rounded-xl border border-border bg-card shadow-xl p-2 space-y-1.5 z-40"
                      >
                        <div className="relative">
                          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            placeholder="Search recruiters..."
                            value={hrSearch}
                            onChange={(e) => setHrSearch(e.target.value)}
                            className="w-full pl-8 pr-2 py-1.5 rounded-lg border border-border bg-background text-xs outline-none"
                          />
                        </div>

                        <div className="max-h-44 overflow-y-auto space-y-1">
                          {/* First Option: All HR */}
                          <label className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-muted cursor-pointer font-semibold text-primary">
                            <input
                              type="checkbox"
                              checked={editFormData.assignMode === 'all_hr'}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setEditFormData((prev) => ({
                                    ...prev,
                                    assignMode: 'all_hr',
                                    assignedRecruiters: []
                                  }));
                                } else {
                                  setEditFormData((prev) => ({
                                    ...prev,
                                    assignMode: 'unassigned',
                                    assignedRecruiters: []
                                  }));
                                }
                              }}
                              className="rounded border-border text-primary"
                            />
                            <span>All HR (Assign to every recruiter)</span>
                          </label>

                          <div className="border-t border-border my-1" />

                          {filteredModalHrs.length === 0 ? (
                            <div className="px-2 py-2 text-center text-muted-foreground text-[11px]">
                              No matching HR users found.
                            </div>
                          ) : (
                            filteredModalHrs.map((r) => {
                              const isChecked =
                                editFormData.assignMode !== 'all_hr' &&
                                (editFormData.assignedRecruiters || []).some(
                                  (sel) => sel.hrEmail.toLowerCase() === r.hrEmail.toLowerCase()
                                );
                              return (
                                <label
                                  key={r.hrEmail}
                                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-muted cursor-pointer"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={() => toggleHrInOpening(r)}
                                      className="rounded border-border text-primary"
                                    />
                                    <span className="font-medium text-foreground truncate">{r.hrName}</span>
                                  </div>
                                  <span className="text-[10px] text-muted-foreground font-mono truncate">{r.hrEmail}</span>
                                </label>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SECTION 2: COMPENSATION */}
              {activeFormSection === 'compensation' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="op-sal-min" className="font-semibold block mb-1">Salary Min (₹/month)</label>
                    <input
                      id="op-sal-min"
                      type="number"
                      min={0}
                      placeholder="e.g. 18000"
                      value={editFormData._salaryMinStr || ''}
                      onChange={(e) => {
                        setFormErrors((prev) => ({ ...prev, salary: '' }));
                        setEditFormData({ ...editFormData, _salaryMinStr: e.target.value });
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="op-sal-max" className="font-semibold block mb-1">Salary Max (₹/month)</label>
                    <input
                      id="op-sal-max"
                      type="number"
                      min={0}
                      placeholder="e.g. 25000"
                      value={editFormData._salaryMaxStr || ''}
                      onChange={(e) => {
                        setFormErrors((prev) => ({ ...prev, salary: '' }));
                        setEditFormData({ ...editFormData, _salaryMaxStr: e.target.value });
                      }}
                      className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                        formErrors.salary ? 'border-red-500' : 'border-border'
                      }`}
                    />
                    {formErrors.salary && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.salary}</p>}
                  </div>

                  <div>
                    <span className="font-semibold block mb-1">Salary Type</span>
                    <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
                      {(['In-hand', 'CTC'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setEditFormData({ ...editFormData, salaryType: t })}
                          className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                            (editFormData.salaryType || 'In-hand') === t
                              ? 'bg-card text-foreground shadow-xs'
                              : 'text-muted-foreground'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="op-probation" className="font-semibold block mb-1">Probation Period</label>
                    <select
                      id="op-probation"
                      value={editFormData.probationPeriod || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, probationPeriod: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    >
                      <option value="">Select Probation Period</option>
                      {PROBATION_OPTIONS.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2 space-y-2">
                    <div className="flex items-center gap-3">
                      <span className="font-semibold">Incentives:</span>
                      <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
                        {[
                          { label: 'No', val: false },
                          { label: 'Yes', val: true }
                        ].map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => setEditFormData({ ...editFormData, hasIncentives: opt.val })}
                            className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                              Boolean(editFormData.hasIncentives) === opt.val
                                ? 'bg-card text-foreground shadow-xs'
                                : 'text-muted-foreground'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {editFormData.hasIncentives && (
                      <input
                        type="text"
                        spellCheck={true}
                        placeholder="Incentive details (e.g. Monthly target bonus up to ₹5,000)"
                        value={editFormData.incentiveDetails || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, incentiveDetails: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      />
                    )}
                  </div>

                  <div className="sm:col-span-2 space-y-1.5">
                    <span className="font-semibold block">Benefits</span>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {BENEFIT_OPTIONS.map((b) => (
                        <label key={b} className="flex items-center gap-2 p-2 rounded-lg border border-border bg-muted/10 hover:bg-muted/30 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={(editFormData.benefits || []).includes(b)}
                            onChange={() => handleToggleArrayChip('benefits', b)}
                            className="rounded border-border text-primary"
                          />
                          <span>{b}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="op-sal-notes" className="font-semibold block mb-1">Salary Notes / Perks</label>
                    <input
                      id="op-sal-notes"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. + ₹2,000 attendance bonus & cab facility"
                      value={editFormData.salaryNotes || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, salaryNotes: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                </div>
              )}

              {/* SECTION 3: REQUIREMENTS */}
              {activeFormSection === 'requirements' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="op-exp-min" className="font-semibold block mb-1">
                        Experience Min (years)
                      </label>
                      <input
                        id="op-exp-min"
                        type="number"
                        min={0}
                        step={0.5}
                        placeholder="0 for Fresher"
                        value={editFormData._expMinStr ?? ''}
                        onChange={(e) => {
                          setFormErrors((prev) => ({ ...prev, experience: '' }));
                          setEditFormData({ ...editFormData, _expMinStr: e.target.value });
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="op-exp-max" className="font-semibold block mb-1">
                        Experience Max (years)
                      </label>
                      <input
                        id="op-exp-max"
                        type="number"
                        min={0}
                        step={0.5}
                        placeholder="0 for Fresher"
                        value={editFormData._expMaxStr ?? ''}
                        onChange={(e) => {
                          setFormErrors((prev) => ({ ...prev, experience: '' }));
                          setEditFormData({ ...editFormData, _expMaxStr: e.target.value });
                        }}
                        className={`w-full px-3 py-2 rounded-lg border bg-background text-sm ${
                          formErrors.experience ? 'border-red-500' : 'border-border'
                        }`}
                      />
                      {editFormData._expMinStr === '0' && editFormData._expMaxStr === '0' && (
                        <span className="inline-block mt-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300 text-[10px] font-bold">
                          Fresher Eligible
                        </span>
                      )}
                      {formErrors.experience && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.experience}</p>}
                    </div>

                    <div>
                      <label htmlFor="op-qual" className="font-semibold block mb-1">Qualification</label>
                      <input
                        id="op-qual"
                        type="text"
                        spellCheck={true}
                        placeholder="e.g. Graduate / 12th Pass"
                        value={editFormData.Qualification || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, Qualification: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      />
                    </div>

                    <div>
                      <label htmlFor="op-notice" className="font-semibold block mb-1">Notice Period Accepted</label>
                      <select
                        id="op-notice"
                        value={editFormData.noticePeriodAccepted || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, noticePeriodAccepted: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      >
                        <option value="">Select Notice Period</option>
                        {NOTICE_PERIOD_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Skills Tag Input */}
                  <div>
                    <label htmlFor="op-skill-tag-input" className="font-semibold block mb-1">
                      Skills Required (type + Enter to add)
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg border border-border bg-background">
                      {(editFormData.skills || []).map((sk) => (
                        <span
                          key={sk}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-primary/10 text-primary text-xs font-semibold"
                        >
                          <span>{sk}</span>
                          <button
                            type="button"
                            aria-label={`Remove skill ${sk}`}
                            onClick={() => handleRemoveSkillChip(sk)}
                            className="hover:text-red-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        id="op-skill-tag-input"
                        type="text"
                        spellCheck={true}
                        placeholder="e.g. Excel, VLOOKUP, Tally..."
                        value={skillDraft}
                        onChange={(e) => setSkillDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddSkillChip();
                          }
                        }}
                        onBlur={handleAddSkillChip}
                        className="flex-1 min-w-[140px] bg-transparent outline-none text-sm py-0.5"
                      />
                    </div>
                  </div>

                  {/* Languages Required */}
                  <div className="space-y-1.5">
                    <span className="font-semibold block">Languages Required</span>
                    <div className="flex flex-wrap gap-2">
                      {LANGUAGE_OPTIONS.map((lang) => {
                        const selected = (editFormData.languagesRequired || []).includes(lang);
                        return (
                          <button
                            key={lang}
                            type="button"
                            onClick={() => handleToggleArrayChip('languagesRequired', lang)}
                            className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                              selected
                                ? 'bg-primary text-primary-foreground border-primary'
                                : 'bg-background text-foreground border-border hover:bg-muted'
                            }`}
                          >
                            {lang}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Must-haves */}
                  <div className="space-y-1.5">
                    <span className="font-semibold block">Must-haves</span>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {MUST_HAVE_OPTIONS.map((mh) => (
                        <label key={mh} className="flex items-center gap-2 p-2 rounded-lg border border-border bg-muted/10 hover:bg-muted/30 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={(editFormData.mustHaves || []).includes(mh)}
                            onChange={() => handleToggleArrayChip('mustHaves', mh)}
                            className="rounded border-border text-primary"
                          />
                          <span>{mh}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 4: INTERVIEW */}
              {activeFormSection === 'interview' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="op-timings" className="font-semibold block mb-1">Shift / Timings</label>
                    <input
                      id="op-timings"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. 9:30 AM – 6:30 PM"
                      value={editFormData['Shift / Timings'] || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, 'Shift / Timings': e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="op-days" className="font-semibold block mb-1">Working Days</label>
                    <input
                      id="op-days"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. Mon–Sat"
                      value={editFormData['Working Days'] || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, 'Working Days': e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="op-process" className="font-semibold block mb-1">Interview Mode / Process</label>
                    <input
                      id="op-process"
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. Telephonic + Face to Face"
                      value={editFormData['Interview Mode / Process'] || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, 'Interview Mode / Process': e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="op-address" className="font-semibold block mb-1">Office / Interview Address</label>
                    <textarea
                      id="op-address"
                      rows={2}
                      spellCheck={true}
                      placeholder="Full office / interview venue address"
                      value={editFormData['Office / Interview Address'] || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, 'Office / Interview Address': e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
                    />
                  </div>

                  <div className="sm:col-span-2 pt-2 border-t border-border">
                    <div className="font-bold text-foreground mb-2">Client Contact Person for Interview</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label htmlFor="op-poc-name" className="font-semibold block mb-1">Contact Name</label>
                        <input
                          id="op-poc-name"
                          type="text"
                          spellCheck={true}
                          placeholder="POC Name"
                          value={editFormData.clientContactPerson || ''}
                          onChange={(e) => setEditFormData({ ...editFormData, clientContactPerson: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                        />
                      </div>
                      <div>
                        <label htmlFor="op-poc-phone" className="font-semibold block mb-1">Contact Phone</label>
                        <input
                          id="op-poc-phone"
                          type="tel"
                          placeholder="POC Phone"
                          value={editFormData.clientContactPhone || ''}
                          onChange={(e) => setEditFormData({ ...editFormData, clientContactPhone: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                        />
                      </div>
                      <div>
                        <label htmlFor="op-poc-email" className="font-semibold block mb-1">Contact Email</label>
                        <input
                          id="op-poc-email"
                          type="email"
                          placeholder="poc@client.com"
                          value={editFormData.clientContactEmail || ''}
                          onChange={(e) => setEditFormData({ ...editFormData, clientContactEmail: e.target.value })}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 5: COMMERCIALS (Admin / Super Admin Only) */}
              {activeFormSection === 'commercials' && isCommercialAdmin && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="op-fee-type" className="font-semibold block mb-1">Fee Type</label>
                    <select
                      id="op-fee-type"
                      value={editFormData.feeType || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, feeType: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    >
                      <option value="">Use Client Master Default</option>
                      {FEE_TYPE_OPTIONS.map((ft) => (
                        <option key={ft} value={ft}>{ft}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="op-fee-val" className="font-semibold block mb-1">
                      Fee Value {editFormData.feeType === '% of CTC' ? '(%)' : editFormData.feeType === 'One Month Salary' ? '(Auto Monthly Salary)' : '(₹)'}
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground font-semibold">
                        {editFormData.feeType === '% of CTC' ? '%' : '₹'}
                      </span>
                      <input
                        id="op-fee-val"
                        type="number"
                        min={0}
                        step="0.01"
                        disabled={editFormData.feeType === 'One Month Salary'}
                        placeholder={editFormData.feeType === '% of CTC' ? 'e.g. 8.33' : 'e.g. 15000'}
                        value={editFormData._feeValStr || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, _feeValStr: e.target.value })}
                        className="w-full pl-7 pr-3 py-2 rounded-lg border border-border bg-background text-sm disabled:bg-muted"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="op-guarantee" className="font-semibold block mb-1">Replacement Guarantee</label>
                    <select
                      id="op-guarantee"
                      value={editFormData.replacementGuarantee || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, replacementGuarantee: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    >
                      <option value="">Use Client Default</option>
                      {GUARANTEE_OPTIONS.map((g) => (
                        <option key={g} value={g}>{g}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="op-pay-terms" className="font-semibold block mb-1">Payment Terms</label>
                    <select
                      id="op-pay-terms"
                      value={editFormData.paymentTerms || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, paymentTerms: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    >
                      <option value="">Use Client Default</option>
                      {PAYMENT_TERMS_OPTIONS.map((pt) => (
                        <option key={pt} value={pt}>{pt}</option>
                      ))}
                    </select>
                  </div>

                  {editFormData.paymentTerms === 'Custom' && (
                    <div>
                      <label htmlFor="op-pay-custom" className="font-semibold block mb-1">Custom Days After Joining</label>
                      <input
                        id="op-pay-custom"
                        type="number"
                        min={0}
                        placeholder="e.g. 45"
                        value={editFormData._customPaymentDaysStr || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, _customPaymentDaysStr: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* SECTION 6: NOTES */}
              {activeFormSection === 'notes' && (
                <div className="space-y-4">
                  <div>
                    <label htmlFor="op-jd" className="font-semibold block mb-1">Job Description</label>
                    <textarea
                      id="op-jd"
                      rows={5}
                      spellCheck={true}
                      placeholder="Detailed role responsibilities, deliverables, and job overview..."
                      value={editFormData.jobDescription || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, jobDescription: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>

                  <div>
                    <span className="font-semibold block mb-1">Optional JD Attachment (PDF / DOC, max 5 MB)</span>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold cursor-pointer">
                        <UploadCloud className="h-4 w-4 text-primary" />
                        <span>{jdUploading ? 'Uploading...' : editFormData.jdFile ? 'Replace JD File' : 'Upload JD File'}</span>
                        <input
                          type="file"
                          accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                          disabled={jdUploading}
                          onChange={handleJdFileUpload}
                          className="sr-only"
                        />
                      </label>
                      {editFormData.jdFile && (
                        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted/40 border border-border text-xs">
                          <FileText className="h-3.5 w-3.5 text-primary" />
                          <span className="font-medium truncate max-w-[200px]">{editFormData.jdFile.name}</span>
                          <button
                            type="button"
                            aria-label="Remove attached JD file"
                            onClick={() => setEditFormData({ ...editFormData, jdFile: null })}
                            className="text-muted-foreground hover:text-red-600"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="op-notes" className="font-semibold block mb-1">Internal Notes</label>
                    <textarea
                      id="op-notes"
                      rows={3}
                      spellCheck={true}
                      placeholder="Internal hiring notes or special instructions"
                      value={editFormData.notes || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, notes: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
                    />
                  </div>
                </div>
              )}

              {/* Footer Actions */}
              <div className="pt-3 border-t border-border flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  {Object.values(formErrors).filter(Boolean).length > 0 && (
                    <span className="text-[11px] text-red-600 font-semibold flex items-center gap-1">
                      <Flag className="h-3.5 w-3.5" /> Please fix highlighted fields before saving.
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 ml-auto">
                  <button
                    type="button"
                    onClick={() => setIsEditModalOpen(false)}
                    className="px-4 py-2 rounded-lg border border-border font-semibold hover:bg-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || jdUploading}
                    className="px-5 py-2 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90 disabled:opacity-50"
                  >
                    {saving ? 'Saving...' : 'Save Opening'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
