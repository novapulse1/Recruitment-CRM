import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Briefcase,
  Building2,
  MapPin,
  Clock,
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
  AlertCircle
} from 'lucide-react';
import type { Candidate, Client, InterviewItem, JoiningRecord, Opening, User } from '../types';
import { api } from '../services/api';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import {
  formatDateIST,
  formatOpeningSalaryDisplay,
  formatOpeningStatusLabel,
  getDaysDifference,
  getTodayIST,
  matchesFuzzySearch,
  normalizeOpeningStatus,
  parseAnyTimestamp,
  parseDateIST,
  parseSalaryRangeFromText,
  toTitleCaseRole,
  type CanonicalOpeningStatus
} from '../utils/formatters';
import {
  computeOpeningPipelineCounts,
  normalizeClientRecord,
  normalizeOpeningRecord
} from '../utils/crmMetrics';

export const normalizeOpening = normalizeOpeningRecord;

const OPENINGS_PREFS_STORAGE_KEY = 'novapulse_openings_prefs_v2';

type ViewMode = 'grid' | 'list';
type StatusFilter = 'open' | 'on_hold' | 'closed' | 'all';
type SortOption = 'newest' | 'oldest' | 'role_asc' | 'client_asc' | 'most_vacancies';
type TableSortField = 'id' | 'role' | 'client' | 'location' | 'salary' | 'exp' | 'seats' | 'linedUp' | 'status' | 'age';

const OPENING_CSV_COLUMNS: CSVColumn<Opening>[] = [
  { key: 'Opening ID', label: 'Opening ID', format: 'text' },
  { key: 'Status', label: 'Status' },
  { key: 'Position / Role', label: 'Position / Role' },
  { key: 'Client Name', label: 'Client Name' },
  { key: 'Job Location (City)', label: 'Job Location (City)' },
  { key: 'Salary Slab (₹ / month)', label: 'Salary' },
  { key: 'salaryNotes', label: 'Salary Notes / Perks' },
  { key: 'No. of Vacancies', label: 'No. of Vacancies', format: 'number' },
  { key: 'Experience Required', label: 'Experience Required' },
  { key: 'Qualification', label: 'Qualification' },
  { key: 'Shift / Timings', label: 'Shift / Timings' },
  { key: 'Working Days', label: 'Working Days' },
  { key: 'Interview Mode / Process', label: 'Interview Mode / Process' },
  { key: 'Skills Required', label: 'Skills Required' },
  { key: 'notes', label: 'Notes' },
  { key: 'Posted On', label: 'Posted On' }
];

interface OpeningsViewProps {
  openings: Opening[];
  clients?: Client[];
  candidates?: Candidate[];
  interviews?: InterviewItem[];
  joinings?: JoiningRecord[];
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

  const validSorts: SortOption[] = ['newest', 'oldest', 'role_asc', 'client_asc', 'most_vacancies'];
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

export const OpeningsView: React.FC<OpeningsViewProps> = ({
  openings = [],
  clients = [],
  candidates = [],
  interviews = [],
  joinings = [],
  currentUser,
  onLineUpCandidate,
  onSelectCandidate,
  onNavigate,
  onRefresh
}) => {
  const initialPrefs = useMemo(() => loadInitialPrefs(), []);

  const [viewMode, setViewMode] = useState<ViewMode>(initialPrefs.view);
  const [filterStatus, setFilterStatus] = useState<StatusFilter>(initialPrefs.status);
  const [sortBy, setSortBy] = useState<SortOption>(initialPrefs.sort);
  const [groupByClient, setGroupByClient] = useState<boolean>(initialPrefs.groupByClient);
  const [filterClient, setFilterClient] = useState<string>(initialPrefs.client);
  const [filterCity, setFilterCity] = useState<string>(initialPrefs.city);
  const [search, setSearch] = useState<string>(initialPrefs.q);
  const [tableSort, setTableSort] = useState<{ field: TableSortField; dir: 'asc' | 'desc' } | null>(null);

  const [selectedOpening, setSelectedOpening] = useState<Opening | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editFormData, setEditFormData] = useState<Partial<Opening> & { _salaryMinStr?: string; _salaryMaxStr?: string }>({});
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState<'address' | 'jd' | string | null>(null);
  const [toastMsg, setToastMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN' || currentUser.role === 'RECRUITMENT_MANAGER';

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
      // Ignore storage quota / private-browsing failures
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
      if (search.trim()) url.searchParams.set('q', search.trim());
      else url.searchParams.delete('q');
      window.history.replaceState(null, '', url.pathname + url.search);
    }
  }, [viewMode, filterStatus, sortBy, groupByClient, filterClient, filterCity, search]);

  // Esc key & outside click handler for drawer, modals, and ⋯ action menus
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openMenuId) setOpenMenuId(null);
        else if (isEditModalOpen) setIsEditModalOpen(false);
        else if (mobileFiltersOpen) setMobileFiltersOpen(false);
        else if (selectedOpening) setSelectedOpening(null);
      }
    };
    const handleDocClick = () => {
      if (openMenuId) setOpenMenuId(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('click', handleDocClick);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleDocClick);
    };
  }, [selectedOpening, isEditModalOpen, mobileFiltersOpen, openMenuId]);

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

  // Resolve canonical client ID/name for any opening (handles legacy docs missing clientId)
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

  // Distinct dropdown filter lists derived from openings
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

  // Pre-filter (search + client + city) for accurate segmented status counts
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
      if (search.trim()) {
        return matchesFuzzySearch(search, [
          op['Opening ID'],
          op['Position / Role'],
          op['Client Name'],
          op['Skills Required'],
          op['Job Location (City)'],
          op['Office / Interview Address'],
          op.salaryNotes,
          op.notes
        ]);
      }
      return true;
    });
  }, [normalizedOpenings, filterClient, filterCity, search, resolveClientForOpening]);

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
            return a['Job Location (City)'].localeCompare(b['Job Location (City)']) * mult;
          case 'salary': {
            const sa = a.salaryMax || a.salaryMin || 0;
            const sb = b.salaryMax || b.salaryMin || 0;
            return (sa - sb) * mult;
          }
          case 'exp':
            return (a['Experience Required'] || '').localeCompare(b['Experience Required'] || '') * mult;
          case 'seats':
            return ((Number(a['No. of Vacancies']) || 1) - (Number(b['No. of Vacancies']) || 1)) * mult;
          case 'linedUp': {
            const la = pipelineByOpening[a['Opening ID']]?.linedUp || 0;
            const lb = pipelineByOpening[b['Opening ID']]?.linedUp || 0;
            return (la - lb) * mult;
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

  const activeMobileFilterCount = (filterClient ? 1 : 0) + (filterCity ? 1 : 0) + (sortBy !== 'newest' ? 1 : 0) + (groupByClient ? 1 : 0);

  const clearAllFilters = () => {
    setSearch('');
    setFilterClient('');
    setFilterCity('');
    setFilterStatus('all');
    setSortBy('newest');
    setGroupByClient(false);
    setTableSort(null);
  };

  // Add Opening with EMPTY optional fields (placeholders only)
  const handleOpenAdd = () => {
    setFormErrors({});
    setEditFormData({
      Status: 'open',
      'Position / Role': '',
      'Client Name': '',
      clientId: '',
      'Job Location (City)': '',
      'Office / Interview Address': '',
      'Skills Required': '',
      Qualification: '',
      'Experience Required': '',
      'Salary Slab (₹ / month)': '',
      _salaryMinStr: '',
      _salaryMaxStr: '',
      salaryNotes: '',
      notes: '',
      'No. of Vacancies': '1',
      'Shift / Timings': '',
      'Working Days': '',
      'Interview Mode / Process': '',
      'Other Details / Perks': ''
    });
    setIsEditModalOpen(true);
  };

  // Edit Opening pre-selecting Client cleanly by ID OR Client Name fallback
  const handleOpenEdit = (op: Opening) => {
    const matchedClient = resolveClientForOpening(op);
    const parsedSal = parseSalaryRangeFromText(op['Salary Slab (₹ / month)']);
    const minVal = op.salaryMin ?? parsedSal.min;
    const maxVal = op.salaryMax ?? parsedSal.max;

    setFormErrors({});
    setEditFormData({
      ...op,
      Status: normalizeOpeningStatus(op.Status),
      clientId: op.clientId || matchedClient?.clientId || '',
      'Client Name': matchedClient?.clientName || op['Client Name'] || '',
      _salaryMinStr: minVal !== null && minVal !== undefined ? String(minVal) : '',
      _salaryMaxStr: maxVal !== null && maxVal !== undefined ? String(maxVal) : '',
      salaryNotes: op.salaryNotes ?? op['Other Details / Perks'] ?? '',
      notes: op.notes ?? ''
    });
    setIsEditModalOpen(true);
  };

  const handleDuplicateOpening = (op: Opening) => {
    const matchedClient = resolveClientForOpening(op);
    const parsedSal = parseSalaryRangeFromText(op['Salary Slab (₹ / month)']);
    const minVal = op.salaryMin ?? parsedSal.min;
    const maxVal = op.salaryMax ?? parsedSal.max;

    setFormErrors({});
    setEditFormData({
      ...op,
      'Opening ID': '',
      Status: 'open',
      clientId: op.clientId || matchedClient?.clientId || '',
      'Client Name': matchedClient?.clientName || op['Client Name'] || '',
      'Posted On': '',
      'Last Updated': '',
      _salaryMinStr: minVal !== null && minVal !== undefined ? String(minVal) : '',
      _salaryMaxStr: maxVal !== null && maxVal !== undefined ? String(maxVal) : '',
      salaryNotes: op.salaryNotes ?? op['Other Details / Perks'] ?? '',
      notes: op.notes ?? ''
    });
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

  const handleSaveOpening = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const roleVal = String(editFormData['Position / Role'] || '').trim();
    const clientNameVal = String(editFormData['Client Name'] || '').trim();
    const locationVal = String(editFormData['Job Location (City)'] || '').trim();
    const vacanciesNum = Number(editFormData['No. of Vacancies']);

    if (!roleVal) errs.role = 'Role / Position is required.';
    if (!clientNameVal) errs.client = 'Please select a Client.';
    if (!locationVal) errs.location = 'Location is required.';
    if (!Number.isFinite(vacanciesNum) || vacanciesNum < 1) errs.vacancies = 'Vacancies must be at least 1.';

    const minNum = editFormData._salaryMinStr?.trim() ? Number(editFormData._salaryMinStr) : null;
    const maxNum = editFormData._salaryMaxStr?.trim() ? Number(editFormData._salaryMaxStr) : null;
    if (minNum !== null && (!Number.isFinite(minNum) || minNum < 0)) {
      errs.salary = 'Enter a valid minimum monthly salary.';
    }
    if (maxNum !== null && (!Number.isFinite(maxNum) || maxNum < 0)) {
      errs.salary = 'Enter a valid maximum monthly salary.';
    }
    if (minNum !== null && maxNum !== null && maxNum < minNum) {
      errs.salary = 'Salary max cannot be less than salary min.';
    }

    if (Object.keys(errs).length > 0) {
      setFormErrors(errs);
      return;
    }

    const { _salaryMinStr, _salaryMaxStr, ...cleanBase } = editFormData;
    const formattedSlab = formatOpeningSalaryDisplay({
      salaryMin: minNum,
      salaryMax: maxNum,
      'Salary Slab (₹ / month)': ''
    });

    const payload: Partial<Opening> = {
      ...cleanBase,
      'Position / Role': roleVal,
      'Client Name': clientNameVal,
      'Job Location (City)': locationVal,
      'No. of Vacancies': Math.floor(vacanciesNum),
      Status: normalizeOpeningStatus(cleanBase.Status),
      salaryMin: minNum,
      salaryMax: maxNum,
      salaryNotes: String(cleanBase.salaryNotes || '').trim(),
      'Other Details / Perks': String(cleanBase.salaryNotes || '').trim(),
      notes: String(cleanBase.notes || '').trim(),
      'Salary Slab (₹ / month)': formattedSlab || String(cleanBase['Salary Slab (₹ / month)'] || '').trim()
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
    const lines = [
      `*Job Opening: ${toTitleCaseRole(op['Position / Role'])}* (${op['Opening ID']})`,
      `Company: ${op['Client Name'] || '-'}`,
      `Location: ${op['Job Location (City)'] || '-'}`,
      sal ? `Salary: ${sal}/month` : null,
      op.salaryNotes ? `Perks / Bonus: ${op.salaryNotes}` : null,
      op['Experience Required'] ? `Experience: ${op['Experience Required']}` : null,
      op.Qualification ? `Qualification: ${op.Qualification}` : null,
      op['Shift / Timings'] ? `Timings: ${op['Shift / Timings']}` : null,
      op['Working Days'] ? `Working Days: ${op['Working Days']}` : null,
      op['Interview Mode / Process'] ? `Interview Process: ${op['Interview Mode / Process']}` : null,
      op['Office / Interview Address'] ? `Address: ${op['Office / Interview Address']}` : null,
      op['Skills Required'] ? `Skills: ${op['Skills Required']}` : null,
      op.notes ? `Notes: ${op.notes}` : null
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
    if (!isAdmin) return;
    const nowStamp = new Date().toISOString().slice(0, 10);
    await downloadCSV({
      filename: `NovaPulse_Openings_${filterStatus}_${nowStamp}.csv`,
      columns: OPENING_CSV_COLUMNS,
      data: filtered,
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

  const renderMenuItems = (op: Opening, st: CanonicalOpeningStatus) => (
    <div
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 bottom-full mb-1 w-48 rounded-xl border border-border bg-card shadow-xl p-1.5 z-40 text-xs space-y-0.5"
    >
      {isAdmin && (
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
    const seats = Number(op['No. of Vacancies']) || 1;
    const stats = pipelineByOpening[op['Opening ID']] || { linedUp: 0, interviewed: 0, selected: 0, joined: 0 };
    const isMenuOpen = openMenuId === `card-${op['Opening ID']}`;

    return (
      <div
        key={op['Opening ID']}
        onClick={() => setSelectedOpening(op)}
        title={op['Skills Required'] ? `Skills: ${op['Skills Required']}` : undefined}
        className="p-4 rounded-2xl border border-border bg-card shadow-sm hover:shadow-md hover:border-primary/40 transition-all cursor-pointer flex flex-col justify-between min-h-[168px] group"
      >
        <div className="space-y-2">
          {/* 1. ID + Status */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
              {op['Opening ID']}
            </span>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getStatusBadgeClasses(st)}`}>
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
              className="font-semibold text-primary hover:underline truncate max-w-[55%]"
              title={op['Client Name']}
            >
              {op['Client Name'] || 'Client not set'}
            </button>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 truncate">
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="truncate">{op['Job Location (City)'] || '—'}</span>
            </span>
          </div>

          {/* 4. Compact Chips (Salary only if set, Exp, Seats) */}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
            {sal && (
              <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 font-semibold">
                {sal}
              </span>
            )}
            {op['Experience Required'] && (
              <span className="px-2 py-0.5 rounded-md bg-muted text-muted-foreground font-medium truncate max-w-[120px]">
                {op['Experience Required']}
              </span>
            )}
            <span className="px-2 py-0.5 rounded-md bg-muted/70 text-foreground font-medium">
              {seats} {seats === 1 ? 'seat' : 'seats'}
            </span>
          </div>

          {/* 5. Mini Pipeline */}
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

        {/* 6. Footer Actions */}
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

  // Matched candidates grouped by stage for Details Drawer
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

      {/* 1.1 Header (One Compact Row) */}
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
          {isAdmin && (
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
          {isAdmin && (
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

      {/* 1.2 Sticky Toolbar */}
      <div className="sticky top-0 z-10 p-2.5 rounded-xl border border-border bg-card/95 backdrop-blur shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Fuzzy Search */}
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search role, client, location, skills..."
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

          {/* Desktop Filters (hidden below md) */}
          <div className="hidden md:flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by client"
              value={filterClient}
              onChange={(e) => setFilterClient(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none max-w-[160px]"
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
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none max-w-[140px]"
            >
              <option value="">All Locations</option>
              {cityFilterOptions.map((city) => (
                <option key={city} value={city}>
                  {city}
                </option>
              ))}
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

          {/* Mobile Filters Button (< 768px) */}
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

          {/* View Toggle: Grid | List (consistent with Interviews / Candidates) */}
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

      {/* 1.6 Empty State OR Content */}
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
        /* 1.4 Dense List View Table */
        <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
          <div className="overflow-x-auto max-h-[75vh] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur border-b border-border text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th onClick={() => toggleTableSort('id')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    ID {renderSortChevron('id')}
                  </th>
                  <th onClick={() => toggleTableSort('role')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Role {renderSortChevron('role')}
                  </th>
                  <th onClick={() => toggleTableSort('client')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Client {renderSortChevron('client')}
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
                  const sal = formatOpeningSalaryDisplay(op);
                  const seats = Number(op['No. of Vacancies']) || 1;
                  const stats = pipelineByOpening[op['Opening ID']] || { linedUp: 0 };
                  const ageDays = getOpeningAgeDays(op);
                  const isMenuOpen = openMenuId === `row-${op['Opening ID']}`;

                  return (
                    <tr
                      key={op['Opening ID']}
                      onClick={() => setSelectedOpening(op)}
                      className="h-[44px] hover:bg-muted/50 cursor-pointer transition-colors"
                    >
                      <td className="px-3 py-1.5 font-mono font-semibold text-foreground whitespace-nowrap">
                        {op['Opening ID']}
                      </td>
                      <td className="px-3 py-1.5 font-semibold text-foreground max-w-[200px] truncate" title={op['Position / Role']}>
                        {toTitleCaseRole(op['Position / Role']) || 'Untitled Role'}
                      </td>
                      <td className="px-3 py-1.5 text-primary font-medium whitespace-nowrap">
                        {op['Client Name'] || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground whitespace-nowrap max-w-[140px] truncate">
                        {op['Job Location (City)'] || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap font-medium text-foreground">
                        {sal || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">
                        {op['Experience Required'] || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-center font-mono">
                        {seats}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-center font-mono font-semibold text-foreground">
                        {stats.linedUp}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {isAdmin ? (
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

      {/* 1.7 Mobile Sticky Add Opening FAB (< 768px) */}
      {isAdmin && (
        <button
          type="button"
          onClick={handleOpenAdd}
          className="md:hidden fixed bottom-5 right-5 z-30 flex items-center gap-1.5 px-4 py-3 rounded-full bg-primary text-primary-foreground text-xs font-bold shadow-xl shadow-primary/30"
        >
          <Plus className="h-4 w-4" /> Add Opening
        </button>
      )}

      {/* Mobile Filters Bottom Sheet (< 768px) */}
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
                <label className="font-semibold block mb-1">Location</label>
                <select
                  value={filterCity}
                  onChange={(e) => setFilterCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="">All Locations</option>
                  {cityFilterOptions.map((city) => (
                    <option key={city} value={city}>{city}</option>
                  ))}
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

      {/* 1.5 Right-Side Details Drawer (480px) */}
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
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                    {selectedOpening['Opening ID']}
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
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['Job Location (City)'] || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Salary (Monthly)</span>
                  <div className="font-semibold text-foreground mt-0.5">{formatOpeningSalaryDisplay(selectedOpening) || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Experience</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['Experience Required'] || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Qualification</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening.Qualification || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Timings</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['Shift / Timings'] || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Working Days</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['Working Days'] || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Process</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['Interview Mode / Process'] || '—'}</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">Vacancies</span>
                  <div className="font-semibold text-foreground mt-0.5">{selectedOpening['No. of Vacancies'] ?? '—'}</div>
                </div>
              </div>

              {selectedOpening.salaryNotes && (
                <div className="space-y-1">
                  <div className="font-semibold text-foreground flex items-center gap-1.5">
                    <IndianRupee className="h-3.5 w-3.5 text-emerald-600" /> Salary Notes / Perks
                  </div>
                  <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/60">
                    {selectedOpening.salaryNotes}
                  </p>
                </div>
              )}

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

              {selectedOpening['Skills Required'] && (
                <div className="space-y-1">
                  <strong className="text-foreground">Skills Required</strong>
                  <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/60">
                    {selectedOpening['Skills Required']}
                  </p>
                </div>
              )}

              {selectedOpening.notes && (
                <div className="space-y-1">
                  <strong className="text-foreground">Notes</strong>
                  <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/60 whitespace-pre-line">
                    {selectedOpening.notes}
                  </p>
                </div>
              )}

              {/* Candidates Linked to this Opening (Grouped by Stage) */}
              <div className="space-y-2.5 pt-2 border-t border-border">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-foreground flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-primary" />
                    <span>
                      Candidates for this opening ({pipelineByOpening[selectedOpening['Opening ID']]?.candidates.length || 0})
                    </span>
                  </h3>
                </div>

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
                {isAdmin && (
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

      {/* Admin Add / Edit Opening Modal */}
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
            className="w-full max-w-2xl bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 id="opening-edit-title" className="text-base font-bold text-foreground">
                {editFormData['Opening ID'] ? `Edit Opening (${editFormData['Opening ID']})` : 'New Opening'}
              </h2>
              <button
                type="button"
                aria-label="Close edit opening modal"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveOpening} noValidate className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                        setEditFormData({
                          ...editFormData,
                          clientId: match?.clientId || '',
                          'Client Name': match?.clientName || val
                        });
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
                  <label htmlFor="op-city" className="font-semibold block mb-1">Location (City) *</label>
                  <input
                    id="op-city"
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. Delhi (Karol Bagh)"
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

                {/* Structured Monthly Salary Fields */}
                <div>
                  <label htmlFor="op-sal-min" className="font-semibold block mb-1">Salary min (₹/month)</label>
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
                  <label htmlFor="op-sal-max" className="font-semibold block mb-1">Salary max (₹/month)</label>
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
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                  {formErrors.salary && <p className="text-[11px] text-red-600 mt-0.5">{formErrors.salary}</p>}
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="op-sal-notes" className="font-semibold block mb-1">Salary notes / perks</label>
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

                <div>
                  <label htmlFor="op-exp" className="font-semibold block mb-1">Experience Required</label>
                  <input
                    id="op-exp"
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. 1–3 years"
                    value={editFormData['Experience Required'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Experience Required': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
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
              </div>

              <div>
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

              <div>
                <label htmlFor="op-skills" className="font-semibold block mb-1">Skills Required</label>
                <textarea
                  id="op-skills"
                  rows={2}
                  spellCheck={true}
                  placeholder="Key role skills (e.g. Advanced Excel, VLOOKUP, Tally)"
                  value={editFormData['Skills Required'] || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, 'Skills Required': e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
                />
              </div>

              <div>
                <label htmlFor="op-notes" className="font-semibold block mb-1">Notes</label>
                <textarea
                  id="op-notes"
                  rows={2}
                  spellCheck={true}
                  placeholder="Internal hiring notes or special instructions"
                  value={editFormData.notes || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
                />
              </div>

              <div className="pt-3 border-t border-border flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-border font-semibold hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Opening'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
