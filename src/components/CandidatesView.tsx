import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Users,
  Search,
  Filter,
  Download,
  Plus,
  LayoutGrid,
  Kanban,
  Columns,
  CheckSquare,
  Square,
  ChevronRight,
  Phone,
  Mail,
  Building,
  UserCheck,
  Calendar,
  AlertCircle,
  MoreHorizontal,
  Archive,
  RefreshCw,
  UploadCloud,
  X
} from 'lucide-react';
import type { Candidate, Client, DropdownOption, HRRecord, Opening, RBACUser, User } from '../types';
import {
  PIPELINE_STAGES,
  STAGE_DEFINITIONS,
  DEFAULT_CALLING_DISPOSITIONS,
  DEFAULT_SUB_DISPOSITIONS,
  DEFAULT_INTERVIEW_STATUSES,
  CONNECT_STATUS_OPTIONS,
  type PipelineStage
} from '../config';
import { api } from '../services/api';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import {
  formatDateTimeIST,
  formatPhoneLinkTel,
  formatRoleDisplay,
  getAvailableMonthOptions,
  matchesMonthFilter,
  normalizeConnectStatus
} from '../utils/formatters';
import { getActiveRecruiterNames, getAssignableRecruiters, isActiveCandidate, resolveRecruiterByNameOrEmail } from '../utils/crmMetrics';
import { CsvImportModal } from './CsvImportModal';

const CANDIDATE_CSV_COLUMNS: CSVColumn<Candidate>[] = [
  { key: 'Candidate ID', label: 'Candidate ID', format: 'text' },
  { key: 'Candidate Name', label: 'Candidate Name' },
  { key: 'Mobile Number', label: 'Mobile Number', format: 'text' },
  { key: 'Alternate Mobile', label: 'Alternate Mobile', format: 'text' },
  { key: 'Email ID', label: 'Email ID' },
  { key: 'Designation Applied', label: 'Designation Applied' },
  { key: 'Client Name', label: 'Client Name' },
  { key: 'Assigned HR', label: 'Assigned HR' },
  { key: 'HR Email', label: 'HR Email' },
  { key: 'Calling Disposition', label: 'Calling Disposition' },
  { key: 'Sub-Disposition', label: 'Sub-Disposition' },
  { key: 'Pipeline Stage', label: 'Pipeline Stage' },
  { key: 'Interview Date', label: 'Interview Date' },
  { key: 'Selection Status', label: 'Selection Status' },
  { key: 'Joining Status', label: 'Joining Status' },
  { key: 'Joining Date', label: 'Joining Date' },
  { key: 'Current Location', label: 'Current Location' },
  { key: 'Experience', label: 'Experience' },
  { key: 'Current Salary', label: 'Current Salary', format: 'number' },
  { key: 'Expected Salary', label: 'Expected Salary', format: 'number' },
  { key: 'Notice Period', label: 'Notice Period' },
  { key: 'Source', label: 'Source' },
  { key: 'Industry', label: 'Industry' },
  { key: 'Remarks', label: 'Remarks' },
  { key: 'Last Updated', label: 'Last Updated' },
  { key: 'Created By', label: 'Created By' }
];

interface CandidatesViewProps {
  candidates: Candidate[];
  currentUser: User;
  dropdowns: Record<string, DropdownOption[]>;
  clients?: Client[];
  openings?: Opening[];
  hrs?: HRRecord[];
  users?: RBACUser[];
  onSelectCandidate: (candidateId: string) => void;
  onOpenAddModal: () => void;
  onRefresh: () => void;
  onCandidateUpdated: (c: Candidate) => void;
}

export const CandidatesView: React.FC<CandidatesViewProps> = ({
  candidates = [],
  currentUser,
  dropdowns = {},
  clients = [],
  openings = [],
  hrs = [],
  users = [],
  onSelectCandidate,
  onOpenAddModal,
  onRefresh,
  onCandidateUpdated
}) => {
  const lastCallAttemptRef = useRef<{ id: string; at: number } | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'kanban'>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterClient, setFilterClient] = useState('');
  const [filterHR, setFilterHR] = useState('');
  const [filterDisposition, setFilterDisposition] = useState('');
  const [filterSubDisposition, setFilterSubDisposition] = useState('');
  const [filterStage, setFilterStage] = useState('');
  const [filterConnectStatus, setFilterConnectStatus] = useState('');
  const [filterInterviewStatus, setFilterInterviewStatus] = useState('');
  const [filterSelectionStatus, setFilterSelectionStatus] = useState('');
  const [filterJoiningStatus, setFilterJoiningStatus] = useState('');
  const [filterIndustry, setFilterIndustry] = useState('');
  const [filterMonth, setFilterMonth] = useState('');
  const [filterInterviewScheduled, setFilterInterviewScheduled] = useState(false);
  const [filterInterviewDropped, setFilterInterviewDropped] = useState(false);
  const [filterDropReason, setFilterDropReason] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkActionOpen, setBulkActionOpen] = useState(false);
  const [bulkTargetHR, setBulkTargetHR] = useState('');
  const [bulkTargetClient, setBulkTargetClient] = useState('');

  // Column visibility
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>({
    'Candidate ID': true,
    'Candidate Name': true,
    'Mobile Number': true,
    'Designation Applied': true,
    'Client Name': true,
    'Assigned HR': true,
    'Calling Disposition': true,
    'Pipeline Stage': true,
    'Interview Date': true,
    'Joining Status': true,
    'Last Updated': true
  });
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);

  // Helper to synchronize URL query parameters
  const updateUrlParams = (newParams: Record<string, string | boolean | undefined>) => {
    const url = new URL(window.location.href);
    Object.entries(newParams).forEach(([k, v]) => {
      if (v === undefined || v === null || v === '' || v === false) {
        url.searchParams.delete(k);
      } else {
        url.searchParams.set(k, String(v));
      }
    });
    window.history.replaceState(null, '', url.pathname + url.search);
  };

  const syncFiltersFromUrl = () => {
    const params = new URLSearchParams(window.location.search);
    setSearchQuery(params.get('search') || '');
    setFilterClient(params.get('client') || '');
    setFilterHR(params.get('hr') || '');
    setFilterDisposition(params.get('disposition') || '');
    setFilterSubDisposition(params.get('subDisposition') || '');
    setFilterStage(params.get('stage') || '');
    setFilterConnectStatus(params.get('connectStatus') || '');
    setFilterInterviewStatus(params.get('interviewStatus') || '');
    setFilterSelectionStatus(params.get('selectionStatus') || '');
    setFilterJoiningStatus(params.get('joiningStatus') || '');
    setFilterIndustry(params.get('industry') || '');
    setFilterMonth(params.get('month') || '');
    setFilterInterviewScheduled(params.get('interviewScheduled') === 'true');
    setFilterInterviewDropped(params.get('interviewDropped') === 'true');
    setFilterDropReason(params.get('dropReason') || '');
  };

  useEffect(() => {
    syncFiltersFromUrl();
    const handlePopState = () => syncFiltersFromUrl();
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Filtered dataset (excludes test & soft-deleted records)
  const nonTestCandidates = useMemo(
    () => (candidates || []).filter((c) => c && isActiveCandidate(c)),
    [candidates]
  );

  const filteredCandidates = useMemo(() => {
    return nonTestCandidates.filter((c) => {
      // Role enforcement
      if (currentUser?.role === 'FINANCE') {
        return false;
      }
      if (currentUser?.role === 'HR_RECRUITER' || currentUser?.role === 'HR') {
        if (String(c['HR Email'] || '').toLowerCase() !== (currentUser?.email || '').toLowerCase()) {
          return false;
        }
      } else if (currentUser?.role === 'RECRUITMENT_MANAGER') {
        const team = (currentUser?.teamRecruiterEmails || []).map((e) => e.trim().toLowerCase());
        const candHREmail = String(c['HR Email'] || '').trim().toLowerCase();
        if (!team.includes(candHREmail) && candHREmail !== (currentUser?.email || '').toLowerCase()) {
          return false;
        }
      }

      // Search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matches =
          c['Candidate ID']?.toLowerCase().includes(q) ||
          c['Candidate Name']?.toLowerCase().includes(q) ||
          c['Mobile Number']?.includes(q) ||
          c['Email ID']?.toLowerCase().includes(q) ||
          c['Client Name']?.toLowerCase().includes(q) ||
          c['Designation Applied']?.toLowerCase().includes(q);
        if (!matches) return false;
      }

      // Filters
      if (filterClient && c['Client Name'] !== filterClient) return false;
      if (filterHR && c['Assigned HR'] !== filterHR) return false;
      if (filterDisposition && c['Calling Disposition'] !== filterDisposition) return false;
      if (filterSubDisposition && c['Sub-Disposition'] !== filterSubDisposition) return false;
      if (filterStage && c['Pipeline Stage'] !== filterStage) return false;
      if (filterConnectStatus && normalizeConnectStatus(c['Connect Status']) !== filterConnectStatus) return false;
      if (filterInterviewStatus && c['Interview Status'] !== filterInterviewStatus) return false;
      if (filterSelectionStatus && c['Selection Status'] !== filterSelectionStatus) return false;
      if (filterJoiningStatus && c['Joining Status'] !== filterJoiningStatus) return false;
      if (filterIndustry && (c['Industry'] || 'Other') !== filterIndustry) return false;

      // Month filter: Timestamp-aware (updatedAt, entryDate, interviewDate, joiningDate, createdAt + string fallbacks)
      if (filterMonth && filterMonth !== 'All') {
        if (!matchesMonthFilter(c, filterMonth)) {
          return false;
        }
      }

      // Interview Scheduled filter (from Dashboard Scheduled Lineups card or Funnel)
      if (filterInterviewScheduled) {
        const isScheduled = Boolean(c['Interview Date'] && c['Interview Date'] !== '-') ||
          c['Pipeline Stage'] === 'Interview Scheduled' ||
          c['Sub-Disposition'] === 'Interview Schedule';
        if (!isScheduled) return false;
      }

      // Interview Dropped filter (from Interview Attendance Dropped card)
      if (filterInterviewDropped) {
        const isDropped = c['Pipeline Stage'] === 'Interview No Show' ||
          c['Pipeline Stage'] === 'Dropped / Not Joined' ||
          c['Interview Status'] === 'Drop After Lineup';
        if (!isDropped) return false;
      }

      // Drop Reason filter (from Drop Reasons Breakdown)
      if (filterDropReason) {
        const stage = c['Pipeline Stage'] || '';
        const disp = c['Calling Disposition'] || '';
        const status = c['Interview Status'] || '';
        const subDisp = (c['Sub-Disposition'] || '').trim();

        const POSITIVE_STATUSES = new Set([
          'interview schedule',
          'interview scheduled',
          'interview attended',
          'interested',
          'call back',
          'callback',
          'connected',
          'shortlisted',
          'selected',
          'joined',
          'none',
          '-'
        ]);

        let reason = 'Other';
        if (subDisp && !POSITIVE_STATUSES.has(subDisp.toLowerCase())) {
          reason = subDisp;
        } else if (stage === 'Interview No Show' || status === 'No Show') {
          reason = 'Interview No Show';
        } else if (status === 'Drop After Lineup') {
          reason = 'Drop After Lineup';
        } else if (c['Selection Status'] === 'Rejected') {
          reason = 'Rejected by Client';
        } else if (disp === 'Not Reachable') {
          reason = 'Not Reachable';
        } else if (disp === 'Not Interested') {
          reason = 'Not Interested';
        } else if (stage === 'Dropped / Not Joined') {
          reason = 'Dropped Before Joining';
        }

        if (reason.toLowerCase() !== filterDropReason.toLowerCase() && subDisp.toLowerCase() !== filterDropReason.toLowerCase()) {
          return false;
        }
      }

      return true;
    });
  }, [
    nonTestCandidates,
    currentUser,
    searchQuery,
    filterClient,
    filterHR,
    filterDisposition,
    filterSubDisposition,
    filterStage,
    filterConnectStatus,
    filterInterviewStatus,
    filterSelectionStatus,
    filterJoiningStatus,
    filterIndustry,
    filterMonth,
    filterInterviewScheduled,
    filterInterviewDropped,
    filterDropReason
  ]);

  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    searchQuery,
    filterClient,
    filterHR,
    filterDisposition,
    filterSubDisposition,
    filterStage,
    filterConnectStatus,
    filterInterviewStatus,
    filterSelectionStatus,
    filterJoiningStatus,
    filterIndustry,
    filterMonth,
    filterInterviewScheduled,
    filterInterviewDropped,
    filterDropReason
  ]);

  const totalCandidates = filteredCandidates.length;
  const totalPages = Math.max(1, Math.ceil(totalCandidates / pageSize));
  const validCurrentPage = Math.min(currentPage, totalPages);

  const paginatedCandidates = useMemo(() => {
    const startIndex = (validCurrentPage - 1) * pageSize;
    return filteredCandidates.slice(startIndex, startIndex + pageSize);
  }, [filteredCandidates, validCurrentPage, pageSize]);

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';

  // Direct Phone Link Call Handler (Windows Microsoft Phone Link handoff)
  const handleInitiateCall = async (candidate: Candidate, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      const rawNumber = candidate['Mobile Number'] || '';
      // Clean to 10-digit number: strip spaces, dashes, leading 0, duplicate 91/+91
      let digits = String(rawNumber).replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('91')) {
        digits = digits.slice(2);
      } else if (digits.length === 11 && digits.startsWith('0')) {
        digits = digits.slice(1);
      } else if (digits.length > 10) {
        digits = digits.slice(-10);
      }

      if (!digits || digits.length !== 10) {
        alert('Invalid or missing phone number: Phone must contain a valid 10-digit Indian mobile number.');
        return;
      }

      const formattedTel = `tel:+91${digits}`;

      // Open candidate drawer (opens in Calling & Status tab)
      try {
        onSelectCandidate(candidate['Candidate ID']);
      } catch (selErr) {
        console.warn('Could not select candidate after call:', selErr);
      }

      // Automatically log call attempt in Audit Timeline (non-blocking & 2.5s debounced per candidate)
      const nowMs = Date.now();
      const shouldLogAudit =
        !lastCallAttemptRef.current ||
        lastCallAttemptRef.current.id !== candidate['Candidate ID'] ||
        nowMs - lastCallAttemptRef.current.at > 2500;

      if (shouldLogAudit) {
        lastCallAttemptRef.current = { id: candidate['Candidate ID'], at: nowMs };
        try {
          api.logAuditEntry({
            Timestamp: formatDateTimeIST(new Date()),
            'Candidate ID': candidate['Candidate ID'],
            'Candidate Name': candidate['Candidate Name'],
            Action: 'CALL_ATTEMPT',
            'Action Type': 'CALL',
            'Previous Value': candidate['Calling Disposition'] || 'Not Called',
            'New Value': `Call dialed to +91${digits} via Microsoft Phone Link`,
            'Updated By': currentUser.email,
            'HR Name': currentUser.name,
            'Source Spreadsheet': 'CANDIDATES'
          }).catch((err) => console.warn('Failed to log call audit:', err));
        } catch (logErr) {
          console.warn('Failed to dispatch call audit:', logErr);
        }
      }

      // Safe navigation to tel: URI for Microsoft Phone Link
      const link = document.createElement('a');
      link.href = formattedTel;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (dialErr) {
      console.error('Error during dialing initiation:', dialErr);
    }
  };

  // Clients & HRs lists for filter dropdowns
  const uniqueClients = useMemo(() => {
    if (clients && clients.length > 0) {
      const fromClients = clients.map((c) => c.clientName).filter(Boolean);
      return Array.from(new Set(fromClients)).sort();
    }
    const set = new Set<string>();
    (candidates || []).forEach((c) => {
      if (c['Client Name']) set.add(c['Client Name']);
    });
    return Array.from(set).sort();
  }, [clients, candidates]);

  const uniqueHRs = useMemo(
    () => getActiveRecruiterNames(hrs, users, nonTestCandidates),
    [hrs, users, nonTestCandidates]
  );

  const assignableRecruiters = useMemo(
    () => getAssignableRecruiters(hrs, users),
    [hrs, users]
  );

  const uniqueSubDispositions = useMemo(() => {
    const set = new Set<string>();
    const configSubs = dropdowns?.['Sub-Disposition'] || [];
    if (configSubs.length > 0) {
      configSubs.forEach((s) => {
        if (s.Active === 'FALSE') return;
        if (!filterDisposition || s['Parent Disposition'] === filterDisposition) {
          if (s.Option) set.add(s.Option);
        }
      });
    } else {
      DEFAULT_SUB_DISPOSITIONS.forEach((s) => {
        if (!filterDisposition || s.parentDisposition === filterDisposition) {
          set.add(s.option);
        }
      });
    }
    nonTestCandidates.forEach((c) => {
      if (filterDisposition && c['Calling Disposition'] !== filterDisposition) return;
      if (c['Sub-Disposition']) set.add(c['Sub-Disposition']);
    });
    return Array.from(set).sort();
  }, [dropdowns, filterDisposition, nonTestCandidates]);

  const monthOptions = useMemo(
    () => getAvailableMonthOptions(nonTestCandidates),
    [nonTestCandidates]
  );

  const uniqueIndustries = useMemo(() => {
    const set = new Set<string>();
    (candidates || []).forEach((c) => {
      if (c['Industry']) set.add(c['Industry']);
    });
    return Array.from(set).sort();
  }, [candidates]);

  // Active filter list for chip removal
  const activeFilterList = useMemo(() => {
    const list: { key: string; label: string; onRemove: () => void }[] = [];
    if (searchQuery) {
      list.push({
        key: 'search',
        label: `Search: "${searchQuery}"`,
        onRemove: () => { setSearchQuery(''); updateUrlParams({ search: '' }); }
      });
    }
    if (filterClient) {
      list.push({
        key: 'client',
        label: `Client: ${filterClient}`,
        onRemove: () => { setFilterClient(''); updateUrlParams({ client: '' }); }
      });
    }
    if (filterHR) {
      list.push({
        key: 'hr',
        label: `HR: ${filterHR}`,
        onRemove: () => { setFilterHR(''); updateUrlParams({ hr: '' }); }
      });
    }
    if (filterStage) {
      list.push({
        key: 'stage',
        label: `Stage: ${filterStage}`,
        onRemove: () => { setFilterStage(''); updateUrlParams({ stage: '' }); }
      });
    }
    if (filterDisposition) {
      list.push({
        key: 'disposition',
        label: `Disp: ${filterDisposition}`,
        onRemove: () => { setFilterDisposition(''); updateUrlParams({ disposition: '' }); }
      });
    }
    if (filterSubDisposition) {
      list.push({
        key: 'subDisposition',
        label: `Sub-Disp: ${filterSubDisposition}`,
        onRemove: () => { setFilterSubDisposition(''); updateUrlParams({ subDisposition: '' }); }
      });
    }
    if (filterConnectStatus) {
      list.push({
        key: 'connectStatus',
        label: `Connect: ${filterConnectStatus}`,
        onRemove: () => { setFilterConnectStatus(''); updateUrlParams({ connectStatus: '' }); }
      });
    }
    if (filterInterviewStatus) {
      list.push({
        key: 'interviewStatus',
        label: `Interview: ${filterInterviewStatus}`,
        onRemove: () => { setFilterInterviewStatus(''); updateUrlParams({ interviewStatus: '' }); }
      });
    }
    if (filterSelectionStatus) {
      list.push({
        key: 'selectionStatus',
        label: `Selection: ${filterSelectionStatus}`,
        onRemove: () => { setFilterSelectionStatus(''); updateUrlParams({ selectionStatus: '' }); }
      });
    }
    if (filterJoiningStatus) {
      list.push({
        key: 'joiningStatus',
        label: `Joining: ${filterJoiningStatus}`,
        onRemove: () => { setFilterJoiningStatus(''); updateUrlParams({ joiningStatus: '' }); }
      });
    }
    if (filterIndustry) {
      list.push({
        key: 'industry',
        label: `Industry: ${filterIndustry}`,
        onRemove: () => { setFilterIndustry(''); updateUrlParams({ industry: '' }); }
      });
    }
    if (filterMonth && filterMonth !== 'All') {
      list.push({
        key: 'month',
        label: `Month: ${filterMonth}`,
        onRemove: () => { setFilterMonth(''); updateUrlParams({ month: '' }); }
      });
    }
    if (filterInterviewScheduled) {
      list.push({
        key: 'interviewScheduled',
        label: 'Scheduled Lineups',
        onRemove: () => { setFilterInterviewScheduled(false); updateUrlParams({ interviewScheduled: false }); }
      });
    }
    if (filterInterviewDropped) {
      list.push({
        key: 'interviewDropped',
        label: 'Dropped Interviews',
        onRemove: () => { setFilterInterviewDropped(false); updateUrlParams({ interviewDropped: false }); }
      });
    }
    if (filterDropReason) {
      list.push({
        key: 'dropReason',
        label: `Drop Reason: ${filterDropReason}`,
        onRemove: () => { setFilterDropReason(''); updateUrlParams({ dropReason: '' }); }
      });
    }
    return list;
  }, [
    searchQuery,
    filterClient,
    filterHR,
    filterStage,
    filterDisposition,
    filterSubDisposition,
    filterConnectStatus,
    filterInterviewStatus,
    filterSelectionStatus,
    filterJoiningStatus,
    filterIndustry,
    filterMonth,
    filterInterviewScheduled,
    filterInterviewDropped,
    filterDropReason
  ]);

  const handleClearAllFilters = () => {
    setSearchQuery('');
    setFilterClient('');
    setFilterHR('');
    setFilterDisposition('');
    setFilterSubDisposition('');
    setFilterStage('');
    setFilterConnectStatus('');
    setFilterInterviewStatus('');
    setFilterSelectionStatus('');
    setFilterJoiningStatus('');
    setFilterIndustry('');
    setFilterMonth('');
    setFilterInterviewScheduled(false);
    setFilterInterviewDropped(false);
    setFilterDropReason('');

    const url = new URL(window.location.href);
    [
      'search',
      'client',
      'hr',
      'disposition',
      'subDisposition',
      'stage',
      'connectStatus',
      'interviewStatus',
      'selectionStatus',
      'joiningStatus',
      'industry',
      'month',
      'interviewScheduled',
      'interviewDropped',
      'dropReason'
    ].forEach((k) => url.searchParams.delete(k));
    window.history.replaceState(null, '', url.pathname + url.search);
  };

  // Bulk selection handlers
  const handleSelectAll = () => {
    if (selectedIds.length === filteredCandidates.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredCandidates.map((c) => c['Candidate ID']));
    }
  };

  const handleToggleSelect = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // Export to CSV (Super Admin & Admin with UTF-8 BOM, text phone protection)
  const runExport = async (exportType: 'filtered' | 'all') => {
    if (!isAdmin) {
      alert('Export is restricted to Administrators.');
      return;
    }
    const dataToExport = exportType === 'filtered' ? filteredCandidates : candidates;
    const nowStamp = new Date().toISOString().slice(0, 10);
    setExportMenuOpen(false);

    await downloadCSV({
      filename: `NovaPulse_Candidates_${exportType}_${nowStamp}.csv`,
      columns: CANDIDATE_CSV_COLUMNS,
      data: dataToExport,
      moduleName: 'Candidates',
      currentUserEmail: currentUser.email
    });
  };

  // Bulk action execution
  const executeBulkAction = async (actionType: 'REASSIGN_HR' | 'CHANGE_CLIENT' | 'ARCHIVE') => {
    if (selectedIds.length === 0) return;
    try {
      const payload: {
        assignedHR?: string;
        hrName?: string;
        hrEmail?: string;
        hrUid?: string;
        clientName?: string;
      } = {};

      if (actionType === 'REASSIGN_HR') {
        if (!bulkTargetHR) {
          alert('Please select a target HR recruiter.');
          return;
        }
        const resolved = resolveRecruiterByNameOrEmail(bulkTargetHR, hrs, users);
        if (!resolved || !resolved.hrName || !resolved.hrEmail) {
          alert(
            `Cannot resolve an active email address for "${bulkTargetHR}". Please verify this recruiter exists in RBAC & Accounts or HR Registry.`
          );
          return;
        }
        payload.assignedHR = resolved.hrName;
        payload.hrName = resolved.hrName;
        payload.hrEmail = resolved.hrEmail;
        if (resolved.uid) payload.hrUid = resolved.uid;
      } else if (actionType === 'CHANGE_CLIENT') {
        if (!bulkTargetClient) {
          alert('Please select a target client.');
          return;
        }
        payload.clientName = bulkTargetClient;
      }

      await api.bulkCandidateAction(actionType, selectedIds, payload);
      alert(
        actionType === 'REASSIGN_HR'
          ? `Successfully reassigned ${selectedIds.length} candidate(s) to ${payload.hrName} (${payload.hrEmail}).`
          : `Bulk action "${actionType}" completed on ${selectedIds.length} candidate(s).`
      );
      setSelectedIds([]);
      setBulkTargetHR('');
      setBulkActionOpen(false);
      await onRefresh();
    } catch (e: any) {
      alert('Bulk action error: ' + (e?.message || 'Unknown error'));
    }
  };

  // Move stage directly in Kanban
  const handleStageMove = async (candidate: Candidate, newStage: PipelineStage) => {
    try {
      const res = await api.updateCandidate(
        candidate['Candidate ID'],
        { 'Pipeline Stage': newStage },
        candidate['Record Version']
      );
      onCandidateUpdated(res.updatedCandidate);
    } catch (e: any) {
      alert('Stage update failed: ' + e.message);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2 whitespace-nowrap">
            <Users className="h-5 w-5 text-primary shrink-0" />
            Candidate Master
          </h1>
          <p className="text-xs text-muted-foreground">
            {filteredCandidates.length} candidate{filteredCandidates.length === 1 ? '' : 's'} found
            {currentUser.role === 'HR' && ' (Filtered to your assigned portfolio)'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* View Toggle */}
          <div className="flex items-center rounded-lg border border-border p-0.5 bg-muted/40">
            <button
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                viewMode === 'grid' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="Table Grid View"
            >
              <LayoutGrid className="h-4 w-4" />
              <span className="hidden sm:inline">Grid</span>
            </button>
            <button
              onClick={() => setViewMode('kanban')}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                viewMode === 'kanban' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="Pipeline Kanban View"
            >
              <Kanban className="h-4 w-4" />
              <span className="hidden sm:inline">Pipeline</span>
            </button>
          </div>

          {/* Desktop Secondary Actions (>= 1100px) */}
          <div className="hidden min-[1100px]:flex items-center gap-2">
            {/* Refresh */}
            <button
              type="button"
              onClick={onRefresh}
              className="p-2 rounded-lg border border-border hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
              title="Refresh candidate data"
              aria-label="Refresh candidate data"
            >
              <RefreshCw className="h-4 w-4" />
            </button>

            {/* Column Toggle (Grid view only) */}
            {viewMode === 'grid' && (
              <div className="relative">
                <button
                  onClick={() => setColumnMenuOpen(!columnMenuOpen)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
                >
                  <Columns className="h-3.5 w-3.5" />
                  <span>Columns</span>
                </button>

                {columnMenuOpen && (
                  <div className="absolute right-0 mt-2 w-48 rounded-xl border border-border bg-card p-2 shadow-xl z-20 space-y-1">
                    <div className="text-[11px] font-semibold text-muted-foreground px-2 py-1">Toggle Columns</div>
                    {Object.keys(visibleColumns).map((col) => (
                      <label
                        key={col}
                        className="flex items-center gap-2 px-2 py-1 rounded-md text-xs hover:bg-muted cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={visibleColumns[col]}
                          onChange={(e) =>
                            setVisibleColumns({ ...visibleColumns, [col]: e.target.checked })
                          }
                          className="rounded border-border text-primary"
                        />
                        <span>{col}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* CSV Export Dropdown (Admin only) */}
            {isAdmin && (
              <div className="relative">
                <button
                  onClick={() => setExportMenuOpen(!exportMenuOpen)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
                  title="Export Candidates to CSV"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export CSV</span>
                </button>

                {exportMenuOpen && (
                  <div className="absolute right-0 mt-2 w-56 rounded-xl border border-border bg-card p-2 shadow-xl z-20 space-y-1">
                    <div className="text-[11px] font-semibold text-muted-foreground px-2 py-1">Export Options</div>
                    <button
                      onClick={() => runExport('filtered')}
                      className="w-full text-left px-2 py-1.5 rounded-md text-xs hover:bg-muted flex items-center justify-between text-foreground"
                    >
                      <span>Export filtered</span>
                      <span className="font-mono text-[10px] text-muted-foreground">({filteredCandidates.length})</span>
                    </button>
                    <button
                      onClick={() => runExport('all')}
                      className="w-full text-left px-2 py-1.5 rounded-md text-xs hover:bg-muted flex items-center justify-between text-foreground"
                    >
                      <span>Export all</span>
                      <span className="font-mono text-[10px] text-muted-foreground">({candidates.length})</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* CSV Import Button (Admin only) */}
            {isAdmin && (
              <button
                onClick={() => setCsvImportOpen(true)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
                title="Import Candidates from CSV"
              >
                <UploadCloud className="h-3.5 w-3.5" />
                <span>Import CSV</span>
              </button>
            )}
          </div>

          {/* Overflow Menu (< 1100px) */}
          <div className="relative min-[1100px]:hidden">
            <button
              type="button"
              onClick={() => setMoreActionsOpen((v) => !v)}
              aria-label="More candidate actions"
              title="More actions"
              className="p-2 rounded-lg border border-border hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {moreActionsOpen && (
              <div className="absolute right-0 mt-2 w-48 rounded-xl border border-border bg-card p-1.5 shadow-xl z-30 space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMoreActionsOpen(false);
                    onRefresh();
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh Data
                </button>
                {viewMode === 'grid' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreActionsOpen(false);
                      setColumnMenuOpen((v) => !v);
                    }}
                    className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
                  >
                    <Columns className="h-3.5 w-3.5" /> Toggle Columns
                  </button>
                )}
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreActionsOpen(false);
                        runExport('filtered');
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
                    >
                      <Download className="h-3.5 w-3.5" /> Export Filtered CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreActionsOpen(false);
                        runExport('all');
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
                    >
                      <Download className="h-3.5 w-3.5" /> Export All CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreActionsOpen(false);
                        setCsvImportOpen(true);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
                    >
                      <UploadCloud className="h-3.5 w-3.5" /> Import CSV
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Add Candidate Button */}
          <button
            onClick={onOpenAddModal}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-md shadow-primary/20 transition-colors whitespace-nowrap"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>{currentUser.role === 'HR' ? 'Submit Lead' : 'Add Candidate'}</span>
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="p-3 rounded-xl border border-border bg-card shadow-sm flex flex-wrap items-center gap-2.5">
        {/* Search Input */}
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by ID, Name, Phone, Email, Client..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              updateUrlParams({ search: e.target.value });
            }}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>

        {/* Client Filter */}
        <select
          value={filterClient}
          onChange={(e) => {
            setFilterClient(e.target.value);
            updateUrlParams({ client: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Clients</option>
          {uniqueClients.map((cl) => (
            <option key={cl} value={cl}>
              {cl}
            </option>
          ))}
        </select>

        {/* HR Filter (Admin only) */}
        {isAdmin && (
          <select
            value={filterHR}
            onChange={(e) => {
              setFilterHR(e.target.value);
              updateUrlParams({ hr: e.target.value });
            }}
            className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
          >
            <option value="">All HRs</option>
            {uniqueHRs.map((hr) => (
              <option key={hr} value={hr}>
                {hr}
              </option>
            ))}
          </select>
        )}

        {/* Pipeline Stage Filter */}
        <select
          value={filterStage}
          onChange={(e) => {
            setFilterStage(e.target.value);
            updateUrlParams({ stage: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Stages</option>
          {PIPELINE_STAGES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        {/* Calling Disposition Filter */}
        <select
          value={filterDisposition}
          onChange={(e) => {
            setFilterDisposition(e.target.value);
            updateUrlParams({ disposition: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Dispositions</option>
          {DEFAULT_CALLING_DISPOSITIONS.map((disp) => (
            <option key={disp} value={disp}>
              {disp}
            </option>
          ))}
        </select>

        {/* Sub-Disposition Filter */}
        <select
          value={filterSubDisposition}
          onChange={(e) => {
            setFilterSubDisposition(e.target.value);
            updateUrlParams({ subDisposition: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Sub-Dispositions</option>
          {uniqueSubDispositions.map((sd) => (
            <option key={sd} value={sd}>
              {sd}
            </option>
          ))}
        </select>

        {/* Connect Status Filter */}
        <select
          value={filterConnectStatus}
          onChange={(e) => {
            setFilterConnectStatus(e.target.value);
            updateUrlParams({ connectStatus: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">Connect Status</option>
          {CONNECT_STATUS_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>

        {/* Interview Status Filter */}
        <select
          value={filterInterviewStatus}
          onChange={(e) => {
            setFilterInterviewStatus(e.target.value);
            updateUrlParams({ interviewStatus: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">Interview Status</option>
          {DEFAULT_INTERVIEW_STATUSES.map((is) => (
            <option key={is} value={is}>
              {is}
            </option>
          ))}
        </select>

        {/* Selection Status Filter */}
        <select
          value={filterSelectionStatus}
          onChange={(e) => {
            setFilterSelectionStatus(e.target.value);
            updateUrlParams({ selectionStatus: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">Selection Status</option>
          <option value="Selected">Selected</option>
          <option value="Rejected">Rejected</option>
          <option value="Hold">Hold</option>
          <option value="Pending">Pending</option>
        </select>

        {/* Joining Status Filter */}
        <select
          value={filterJoiningStatus}
          onChange={(e) => {
            setFilterJoiningStatus(e.target.value);
            updateUrlParams({ joiningStatus: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">Joining Status</option>
          <option value="Joined">Joined</option>
          <option value="Pending">Pending</option>
          <option value="Dropped / Not Joined">Dropped / Not Joined</option>
        </select>

        {/* Industry Filter */}
        {uniqueIndustries.length > 0 && (
          <select
            value={filterIndustry}
            onChange={(e) => {
              setFilterIndustry(e.target.value);
              updateUrlParams({ industry: e.target.value });
            }}
            className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
          >
            <option value="">All Sectors</option>
            {uniqueIndustries.map((ind) => (
              <option key={ind} value={ind}>
                {ind}
              </option>
            ))}
          </select>
        )}

        {/* Month Filter */}
        <select
          aria-label="Filter by Month"
          value={filterMonth}
          onChange={(e) => {
            setFilterMonth(e.target.value);
            updateUrlParams({ month: e.target.value });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Months</option>
          {monthOptions.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>

        {/* Clear Filters (Quick button) */}
        {activeFilterList.length > 0 && (
          <button
            onClick={handleClearAllFilters}
            className="text-xs text-primary hover:underline px-2 font-medium"
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Active Filter Chips Bar */}
      {activeFilterList.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-card border border-border shadow-sm">
          <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
            <Filter className="h-3.5 w-3.5 text-primary" /> Active Filters ({activeFilterList.length}):
          </span>
          {activeFilterList.map((f) => (
            <span
              key={f.key}
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary border border-primary/20"
            >
              <span>{f.label}</span>
              <button
                onClick={f.onRemove}
                className="hover:bg-primary/20 rounded-full p-0.5 text-primary transition-colors"
                title={`Remove ${f.label}`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          <button
            onClick={handleClearAllFilters}
            className="ml-auto text-xs font-semibold text-red-600 hover:text-red-700 dark:text-red-400 hover:underline px-2 py-0.5"
          >
            Clear all
          </button>
        </div>
      )}

      {/* Bulk Action Bar (Admin only) */}
      {isAdmin && selectedIds.length > 0 && (
        <div className="p-3 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-900 flex flex-wrap items-center justify-between gap-3 text-xs animate-in fade-in">
          <div className="flex items-center gap-2 font-semibold text-purple-900 dark:text-purple-200">
            <CheckSquare className="h-4 w-4 text-purple-600" />
            <span>{selectedIds.length} candidate(s) selected</span>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={bulkTargetHR}
              onChange={(e) => setBulkTargetHR(e.target.value)}
              className="px-2 py-1 rounded border border-border bg-background text-xs"
            >
              <option value="">Reassign HR...</option>
              {assignableRecruiters.map((hr) => (
                <option key={hr.hrEmail} value={hr.hrName}>
                  {hr.hrName}
                </option>
              ))}
            </select>
            <button
              onClick={() => executeBulkAction('REASSIGN_HR')}
              className="px-2.5 py-1 rounded bg-purple-600 text-white font-medium hover:bg-purple-700"
            >
              Apply HR
            </button>

            <button
              onClick={() => executeBulkAction('ARCHIVE')}
              className="px-2.5 py-1 rounded bg-red-600 text-white font-medium hover:bg-red-700 flex items-center gap-1"
            >
              <Archive className="h-3 w-3" /> Archive
            </button>
          </div>
        </div>
      )}

      {/* GRID VIEW */}
      {viewMode === 'grid' && (
        <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground uppercase text-[10px] tracking-wider">
                <tr>
                  {isAdmin && (
                    <th className="p-3 w-10 text-center">
                      <button
                        type="button"
                        aria-label="Select all filtered candidates"
                        onClick={handleSelectAll}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        {selectedIds.length === filteredCandidates.length && filteredCandidates.length > 0 ? (
                          <CheckSquare className="h-4 w-4 text-primary" />
                        ) : (
                          <Square className="h-4 w-4" />
                        )}
                      </button>
                    </th>
                  )}
                  {visibleColumns['Candidate ID'] && <th className="p-3 whitespace-nowrap sticky left-0 bg-card z-10">ID</th>}
                  {visibleColumns['Candidate Name'] && <th className="p-3 whitespace-nowrap">Candidate</th>}
                  {visibleColumns['Mobile Number'] && <th className="p-3 whitespace-nowrap">Phone</th>}
                  {visibleColumns['Designation Applied'] && <th className="p-3 whitespace-nowrap">Role</th>}
                  {visibleColumns['Client Name'] && <th className="p-3 whitespace-nowrap">Client</th>}
                  {visibleColumns['Assigned HR'] && <th className="p-3 whitespace-nowrap">Assigned HR</th>}
                  {visibleColumns['Calling Disposition'] && <th className="p-3 whitespace-nowrap">Disposition</th>}
                  {visibleColumns['Pipeline Stage'] && <th className="p-3 whitespace-nowrap">Stage</th>}
                  {visibleColumns['Interview Date'] && <th className="p-3 whitespace-nowrap">Interview Date</th>}
                  {visibleColumns['Joining Status'] && <th className="p-3 whitespace-nowrap">Joining Status</th>}
                  {visibleColumns['Last Updated'] && <th className="p-3 whitespace-nowrap">Last Updated</th>}
                  <th className="p-3 text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredCandidates.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="py-12 text-center text-muted-foreground">
                      {nonTestCandidates.length === 0
                        ? 'No candidates yet.'
                        : 'No candidates match your filters.'}
                    </td>
                  </tr>
                ) : (
                  paginatedCandidates.map((c) => {
                    const isSelected = selectedIds.includes(c['Candidate ID']);
                    return (
                      <tr
                        key={c['Candidate ID']}
                        onClick={() => onSelectCandidate(c['Candidate ID'])}
                        className={`hover:bg-muted/50 cursor-pointer transition-colors ${
                          isSelected ? 'bg-primary/5' : ''
                        }`}
                      >
                        {isAdmin && (
                          <td className="p-3 text-center" onClick={(e) => handleToggleSelect(c['Candidate ID'], e)}>
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4 text-primary" />
                            ) : (
                              <Square className="h-4 w-4 text-muted-foreground" />
                            )}
                          </td>
                        )}
                        {visibleColumns['Candidate ID'] && (
                          <td className="p-3 font-mono font-medium text-foreground whitespace-nowrap sticky left-0 bg-card z-10">
                            {c['Candidate ID']}
                          </td>
                        )}
                        {visibleColumns['Candidate Name'] && (
                          <td className="p-3 font-semibold text-foreground whitespace-nowrap">
                            {c['Candidate Name']}
                          </td>
                        )}
                        {visibleColumns['Mobile Number'] && (
                          <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span>{c['Mobile Number'] || '-'}</span>
                              {c['Mobile Number'] && (
                                <button
                                  type="button"
                                  onClick={(e) => handleInitiateCall(c, e)}
                                  title="Calls via Phone Link – set Phone Link as default app for TEL in Windows Settings"
                                  aria-label={`Call ${c['Candidate Name']}`}
                                  className="p-1 rounded-md bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900 border border-emerald-200 dark:border-emerald-800 transition-colors shadow-sm"
                                >
                                  <Phone className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                        {visibleColumns['Designation Applied'] && (
                          <td className="p-3 text-foreground whitespace-nowrap">
                            {c['Designation Applied'] || '-'}
                          </td>
                        )}
                        {visibleColumns['Client Name'] && (
                          <td className="p-3 text-foreground whitespace-nowrap">
                            {c['Client Name'] || '-'}
                          </td>
                        )}
                        {visibleColumns['Assigned HR'] && (
                          <td className="p-3 text-muted-foreground whitespace-nowrap">
                            {c['Assigned HR'] || '-'}
                          </td>
                        )}
                        {visibleColumns['Calling Disposition'] && (
                          <td className="p-3 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-muted text-foreground">
                              {c['Calling Disposition'] || 'Not Called'}
                            </span>
                          </td>
                        )}
                        {visibleColumns['Pipeline Stage'] && (
                          <td className="p-3 whitespace-nowrap">
                            {(() => {
                              const stage = (c['Pipeline Stage'] || 'Unassigned') as PipelineStage;
                              const stageDef = STAGE_DEFINITIONS[stage] || STAGE_DEFINITIONS['Unassigned'];
                              return (
                                <span
                                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                                    stageDef?.badgeClass || 'bg-muted text-muted-foreground border-border'
                                  }`}
                                >
                                  {stageDef?.label || stage}
                                </span>
                              );
                            })()}
                          </td>
                        )}
                        {visibleColumns['Interview Date'] && (
                          <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">
                            {c['Interview Date'] || '-'}
                          </td>
                        )}
                        {visibleColumns['Joining Status'] && (
                          <td className="p-3 whitespace-nowrap">
                            {c['Joining Status'] || '-'}
                          </td>
                        )}
                        {visibleColumns['Last Updated'] && (
                          <td className="p-3 text-muted-foreground text-[11px] whitespace-nowrap font-mono">
                            {formatDateTimeIST(c['Last Updated'] || c.updatedAt) || '-'}
                          </td>
                        )}
                        <td className="p-3 text-right">
                          <ChevronRight className="h-4 w-4 text-muted-foreground inline" />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls */}
          {totalCandidates > 0 && (
            <div className="p-3 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 text-xs bg-card">
              <div className="text-muted-foreground">
                Showing <strong className="text-foreground">{(validCurrentPage - 1) * pageSize + 1}</strong> to{' '}
                <strong className="text-foreground">{Math.min(validCurrentPage * pageSize, totalCandidates)}</strong> of{' '}
                <strong className="text-foreground">{totalCandidates}</strong> candidates
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1.5 mr-2">
                  <span className="text-muted-foreground text-[11px]">Rows per page:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="px-2 py-1 rounded border border-border bg-background text-xs font-semibold text-foreground outline-none"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </div>

                <button
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={validCurrentPage <= 1}
                  className="px-2.5 py-1 rounded border border-border text-foreground font-medium hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Previous
                </button>

                <div className="flex items-center gap-1 font-semibold text-xs">
                  <span className="px-2 py-1 rounded bg-primary/10 text-primary font-bold">
                    {validCurrentPage}
                  </span>
                  <span className="text-muted-foreground">of</span>
                  <span className="text-muted-foreground">{totalPages}</span>
                </div>

                <button
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={validCurrentPage >= totalPages}
                  className="px-2.5 py-1 rounded border border-border text-foreground font-medium hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* KANBAN VIEW */}
      {viewMode === 'kanban' && (
        <div className="flex gap-4 overflow-x-auto pb-6 scrollbar-thin">
          {PIPELINE_STAGES.map((stage) => {
            const stageCandidates = filteredCandidates.filter((c) => (c['Pipeline Stage'] || 'Unassigned') === stage);
            return (
              <div
                key={stage}
                className="w-72 shrink-0 bg-muted/30 rounded-2xl border border-border flex flex-col max-h-[75vh]"
              >
                {/* Stage Header */}
                <div className="p-3.5 border-b border-border flex items-center justify-between bg-card/60 rounded-t-2xl">
                  <div className="font-bold text-xs text-foreground tracking-tight">{stage}</div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                    {stageCandidates.length}
                  </span>
                </div>

                {/* Cards List */}
                <div className="p-2.5 overflow-y-auto space-y-2.5 flex-1">
                  {stageCandidates.length === 0 ? (
                    <div className="py-8 text-center text-muted-foreground text-[11px]">No candidates</div>
                  ) : (
                    stageCandidates.map((c) => (
                      <div
                        key={c['Candidate ID']}
                        onClick={() => onSelectCandidate(c['Candidate ID'])}
                        className="p-3 rounded-xl bg-card border border-border shadow-sm hover:border-primary/50 transition-all cursor-pointer space-y-2 group"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-xs text-foreground group-hover:text-primary transition-colors">
                            {c['Candidate Name']}
                          </span>
                          <span className="text-[10px] font-mono text-muted-foreground">
                            {c['Candidate ID']}
                          </span>
                        </div>

                        <div className="text-[11px] text-muted-foreground space-y-0.5">
                          <div className="truncate">{formatRoleDisplay(c['Designation Applied'])}</div>
                          {c['Client Name'] && (
                            <div className="font-medium text-foreground truncate">{c['Client Name']}</div>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
                          <span className="font-mono text-[10px]">{c['Mobile Number'] || '-'}</span>
                          {c['Mobile Number'] && (
                            <button
                              type="button"
                              onClick={(e) => handleInitiateCall(c, e)}
                              title="Calls via Phone Link – set Phone Link as default app for TEL in Windows Settings"
                              className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900 border border-emerald-200 dark:border-emerald-800 transition-colors flex items-center gap-1 text-[9px] font-semibold"
                            >
                              <Phone className="h-2.5 w-2.5" /> Call
                            </button>
                          )}
                        </div>

                        <div className="pt-2 border-t border-border flex items-center justify-between text-[10px] text-muted-foreground">
                          <span>HR: {c['Assigned HR']}</span>
                          {c['Interview Date'] && (
                            <span className="font-mono text-blue-600 dark:text-blue-400 font-medium">
                              📅 {c['Interview Date']}
                            </span>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* CSV Bulk Import Modal */}
      {isAdmin && (
        <CsvImportModal
          isOpen={csvImportOpen}
          onClose={() => setCsvImportOpen(false)}
          currentUser={currentUser}
          existingCandidates={candidates}
          clients={clients}
          dropdowns={dropdowns}
          uniqueHRs={uniqueHRs}
          hrs={hrs}
          users={users}
          onSuccess={onRefresh}
        />
      )}
    </div>
  );
};
