import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Calendar as CalendarIcon,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
  Phone,
  Building,
  Briefcase,
  Search,
  Download,
  LayoutGrid,
  Table as TableIcon,
  MessageCircle,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  X,
  Edit3,
  MoreHorizontal
} from 'lucide-react';
import type { Candidate, InterviewItem, Opening, User as AuthUser } from '../types';
import {
  formatDateTimeIST,
  formatPhoneLinkTel,
  formatRoleDisplay,
  isInterviewInThisWeekIST,
  normalizePhoneNumber,
  parseDateIST,
  validateInterviewSchedulingFields
} from '../utils/formatters';
import { buildNormalizedInterviews, type NormalizedInterview } from '../utils/crmMetrics';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import { api } from '../services/api';
import { DateInputIN } from './DateInputIN';

const INTERVIEWS_VIEW_STORAGE_KEY = 'novapulse_interviews_view_mode';

const INTERVIEW_CSV_COLUMNS: CSVColumn<InterviewItem>[] = [
  { key: 'candidateId', label: 'Candidate ID', format: 'text' },
  { key: 'candidateName', label: 'Candidate Name' },
  { key: 'clientName', label: 'Client Name' },
  { key: 'designation', label: 'Designation' },
  { key: 'interviewDate', label: 'Interview Date' },
  { key: 'interviewStatus', label: 'Interview Status' },
  { key: 'timeBucket', label: 'Time Bucket' },
  { key: 'rescheduleCount', label: 'Reschedule Count', format: 'number' },
  { key: 'mobile', label: 'Mobile Number', format: 'text' },
  { key: 'assignedHR', label: 'Assigned HR' },
  { key: 'hrEmail', label: 'HR Email' }
];

const QUICK_INTERVIEW_STATUSES = [
  'Scheduled',
  'Pending',
  'Attended',
  'No Show',
  'Rescheduled',
  'Drop After Lineup',
  'Other'
] as const;

type ProcessedInterview = NormalizedInterview;

type SortField =
  | 'candidateId'
  | 'candidateName'
  | 'designation'
  | 'clientName'
  | 'interviewDate'
  | 'assignedHR'
  | 'interviewStatus'
  | 'attempts';

interface InterviewsViewProps {
  interviews: InterviewItem[];
  candidates?: Candidate[];
  openings?: Opening[];
  currentUser: AuthUser;
  onSelectCandidate: (candidateId: string) => void;
  onRefresh: () => void;
}

function getInterviewAttempts(item: { attemptCount?: number; rescheduleCount?: number }): number {
  return Math.max(0, Number(item.rescheduleCount ?? item.attemptCount) || 0);
}

function getStatusBadgeClass(status: string): string {
  const s = (status || '').toLowerCase();
  if (s === 'attended') {
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
  }
  if (s === 'no show' || s === 'drop after lineup') {
    return 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 border-red-200 dark:border-red-800';
  }
  if (s === 'rescheduled') {
    return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800';
  }
  if (s === 'scheduled' || s === 'pending') {
    return 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border-blue-200 dark:border-blue-800';
  }
  return 'bg-muted text-muted-foreground border-border';
}

function toHtmlDateInput(dateStr: string | undefined): string {
  if (!dateStr || dateStr === '-' || dateStr === 'Date missing') return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr.slice(0, 10);
  const parsed = parseDateIST(dateStr);
  if (!parsed || isNaN(parsed.getTime())) return '';
  const y = parsed.getUTCFullYear();
  const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const d = String(parsed.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const InterviewsView: React.FC<InterviewsViewProps> = ({
  interviews = [],
  candidates = [],
  openings = [],
  currentUser,
  onSelectCandidate,
  onRefresh
}) => {
  const [activeBucket, setActiveBucket] = useState<'All' | 'Today' | 'Tomorrow' | 'This Week' | 'Overdue'>('All');
  const [search, setSearch] = useState('');

  const [viewMode, setViewMode] = useState<'cards' | 'grid'>(() => {
    try {
      const saved = localStorage.getItem(INTERVIEWS_VIEW_STORAGE_KEY);
      return saved === 'grid' ? 'grid' : 'cards';
    } catch {
      return 'cards';
    }
  });

  const [sortConfig, setSortConfig] = useState<{ field: SortField; direction: 'asc' | 'desc' } | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [actionNotice, setActionNotice] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  // Quick Reschedule Modal state
  const [rescheduleTarget, setRescheduleTarget] = useState<ProcessedInterview | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleNote, setRescheduleNote] = useState('');

  // Quick Status Update Modal state
  const [statusTarget, setStatusTarget] = useState<ProcessedInterview | null>(null);
  const [newInterviewStatus, setNewInterviewStatus] = useState('Scheduled');
  const [statusNote, setStatusNote] = useState('');

  const [actionSaving, setActionSaving] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const lastCallLogRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!rescheduleTarget && !statusTarget) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !actionSaving) {
        setRescheduleTarget(null);
        setStatusTarget(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [rescheduleTarget, statusTarget, actionSaving]);

  const handleViewModeChange = (mode: 'cards' | 'grid') => {
    setViewMode(mode);
    try {
      localStorage.setItem(INTERVIEWS_VIEW_STORAGE_KEY, mode);
    } catch {
      // Ignore storage failures (private mode / restricted storage)
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [activeBucket, search, sortConfig]);

  const processedInterviews = useMemo(() => {
    return buildNormalizedInterviews(interviews, candidates, new Date(), openings);
  }, [interviews, candidates, openings]);

  const filtered = useMemo(() => {
    return processedInterviews.filter((item) => {
      if (activeBucket === 'Overdue') {
        if (!item.isOverdue) return false;
      } else if (activeBucket === 'This Week') {
        if (!isInterviewInThisWeekIST(item.interviewDate, item.isOverdue)) return false;
      } else if (activeBucket !== 'All' && item.timeBucket !== activeBucket) {
        return false;
      }
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          item.candidateName?.toLowerCase().includes(q) ||
          item.candidateId?.toLowerCase().includes(q) ||
          item.clientName?.toLowerCase().includes(q) ||
          item.designation?.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [processedInterviews, activeBucket, search]);

  const sortedFiltered = useMemo(() => {
    if (!sortConfig) return filtered;
    const { field, direction } = sortConfig;
    const mult = direction === 'asc' ? 1 : -1;

    return [...filtered].sort((a, b) => {
      if (field === 'interviewDate') {
        const da = parseDateIST(a.interviewDate)?.getTime() || 0;
        const db = parseDateIST(b.interviewDate)?.getTime() || 0;
        return (da - db) * mult;
      }
      if (field === 'attempts') {
        const aa = getInterviewAttempts(a);
        const ab = getInterviewAttempts(b);
        return (aa - ab) * mult;
      }
      const va = String(a[field] || '').toLowerCase();
      const vb = String(b[field] || '').toLowerCase();
      return va.localeCompare(vb) * mult;
    });
  }, [filtered, sortConfig]);

  const totalItems = sortedFiltered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const validCurrentPage = Math.min(currentPage, totalPages);

  const paginatedRows = useMemo(() => {
    const start = (validCurrentPage - 1) * pageSize;
    return sortedFiltered.slice(start, start + pageSize);
  }, [sortedFiltered, validCurrentPage, pageSize]);

  const bucketCounts = useMemo(
    () => ({
      Today: processedInterviews.filter((i) => i.timeBucket === 'Today').length,
      Tomorrow: processedInterviews.filter((i) => i.timeBucket === 'Tomorrow').length,
      'This Week': processedInterviews.filter((i) => isInterviewInThisWeekIST(i.interviewDate, i.isOverdue)).length,
      Overdue: processedInterviews.filter((i) => Boolean(i.isOverdue)).length
    }),
    [processedInterviews]
  );

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';

  const canEditInterview = (item: ProcessedInterview) => {
    if (isAdmin) return true;
    const itemHrEmail = String(item.hrEmail || '').toLowerCase();
    const userEmail = String(currentUser.email || '').toLowerCase();
    if (currentUser.role === 'HR_RECRUITER' || currentUser.role === 'HR') {
      return itemHrEmail === userEmail;
    }
    if (currentUser.role === 'RECRUITMENT_MANAGER') {
      const team = (currentUser.teamRecruiterEmails || []).map((e) => e.toLowerCase());
      return team.includes(itemHrEmail) || itemHrEmail === userEmail;
    }
    return false;
  };

  const handleSort = (field: SortField) => {
    setSortConfig((prev) => {
      if (!prev || prev.field !== field) return { field, direction: 'asc' };
      if (prev.direction === 'asc') return { field, direction: 'desc' };
      return null;
    });
  };

  const renderSortIcon = (field: SortField) => {
    if (!sortConfig || sortConfig.field !== field) {
      return <ArrowUpDown className="h-3 w-3 opacity-40 inline ml-1" />;
    }
    return sortConfig.direction === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-primary inline ml-1" />
    ) : (
      <ArrowDown className="h-3 w-3 text-primary inline ml-1" />
    );
  };

  const showNotice = (type: 'error' | 'success', text: string) => {
    setActionNotice({ type, text });
    setTimeout(() => setActionNotice(null), 3500);
  };

  const handleCall = (item: ProcessedInterview, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      const telUri = formatPhoneLinkTel(item.mobile);
      if (!telUri) {
        showNotice('error', `Invalid or missing 10-digit mobile number for ${item.candidateName}.`);
        return;
      }

      const digits = normalizePhoneNumber(item.mobile);
      const now = Date.now();
      const prevLoggedAt = lastCallLogRef.current.get(item.candidateId) || 0;
      if (now - prevLoggedAt >= 2500) {
        lastCallLogRef.current.set(item.candidateId, now);
        api
          .logAuditEntry({
            Timestamp: formatDateTimeIST(new Date()),
            'Candidate ID': item.candidateId,
            'Candidate Name': item.candidateName,
            Action: 'CALL_ATTEMPT',
            'Action Type': 'CALL',
            'Previous Value': item.interviewStatus || 'Scheduled',
            'New Value': `Call dialed to +91${digits} via Microsoft Phone Link`,
            'Updated By': currentUser.email,
            'HR Name': currentUser.name,
            'Source Spreadsheet': 'INTERVIEWS'
          })
          .catch((err) => console.warn('Audit log failed non-critically:', err));
      }

      const link = document.createElement('a');
      link.href = telUri;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not initiate phone call.');
    }
  };

  const openRescheduleModal = (item: ProcessedInterview, e: React.MouseEvent) => {
    e.stopPropagation();
    setRescheduleTarget(item);
    setRescheduleDate(toHtmlDateInput(item.interviewDate));
    setRescheduleNote('');
  };

  const handleSaveReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleTarget) return;
    if (!rescheduleDate) {
      showNotice('error', 'Please select a new interview date.');
      return;
    }

    const ivCheck = validateInterviewSchedulingFields({
      clientName: rescheduleTarget.clientName,
      assignedHR: rescheduleTarget.assignedHR,
      designation: rescheduleTarget.designation,
      interviewDate: rescheduleDate,
      requireDate: true
    });
    if (!ivCheck.valid) {
      showNotice('error', ivCheck.error || 'Missing required interview fields.');
      return;
    }

    try {
      setActionSaving(true);
      const patch: Partial<Candidate> = {
        'Interview Date': rescheduleDate,
        'Interview Status': 'Rescheduled',
        'Pipeline Stage': 'Interview Scheduled'
      };
      if (rescheduleNote.trim()) {
        patch.Remarks = rescheduleNote.trim();
      }

      await api.updateCandidate(
        rescheduleTarget.candidateId,
        patch,
        rescheduleTarget.recordVersion || 1
      );

      await api.scheduleInterview(rescheduleTarget.candidateId, {
        candidateName: rescheduleTarget.candidateName,
        mobile: rescheduleTarget.mobile,
        designation: rescheduleTarget.designation,
        clientName: rescheduleTarget.clientName,
        assignedHR: rescheduleTarget.assignedHR,
        hrEmail: rescheduleTarget.hrEmail,
        interviewDate: rescheduleDate,
        interviewStatus: 'Rescheduled',
        rescheduleCount: getInterviewAttempts(rescheduleTarget) + 1,
        ...(rescheduleNote.trim() ? { remarks: rescheduleNote.trim() } : {})
      });

      const name = rescheduleTarget.candidateName;
      setRescheduleTarget(null);
      showNotice('success', `Interview rescheduled for ${name} to ${rescheduleDate}.`);
      onRefresh();
    } catch (err: any) {
      showNotice('error', 'Failed to reschedule: ' + (err?.message || 'Unknown error'));
    } finally {
      setActionSaving(false);
    }
  };

  const openStatusModal = (item: ProcessedInterview, e: React.MouseEvent) => {
    e.stopPropagation();
    setStatusTarget(item);
    setNewInterviewStatus(item.interviewStatus || 'Scheduled');
    setStatusNote('');
  };

  const handleSaveStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusTarget) return;

    try {
      setActionSaving(true);
      const patch: Partial<Candidate> = {
        'Interview Status': newInterviewStatus
      };
      if (newInterviewStatus === 'Attended') {
        patch['Pipeline Stage'] = 'Interview Attended';
      } else if (newInterviewStatus === 'No Show') {
        patch['Pipeline Stage'] = 'Interview No Show';
      } else if (newInterviewStatus === 'Drop After Lineup') {
        patch['Pipeline Stage'] = 'Dropped / Not Joined';
      } else if (newInterviewStatus === 'Scheduled' || newInterviewStatus === 'Rescheduled') {
        patch['Pipeline Stage'] = 'Interview Scheduled';
      }
      if (statusNote.trim()) {
        patch.Remarks = statusNote.trim();
      }

      await api.updateCandidate(
        statusTarget.candidateId,
        patch,
        statusTarget.recordVersion || 1
      );

      if (statusTarget.interviewId) {
        await api.updateInterview(statusTarget.interviewId, {
          interviewStatus: newInterviewStatus
        });
      }

      const name = statusTarget.candidateName;
      setStatusTarget(null);
      showNotice('success', `Interview status for ${name} updated to ${newInterviewStatus}.`);
      onRefresh();
    } catch (err: any) {
      showNotice('error', 'Failed to update status: ' + (err?.message || 'Unknown error'));
    } finally {
      setActionSaving(false);
    }
  };

  const handleExportInterviews = async () => {
    if (!isAdmin) return;
    const nowStamp = new Date().toISOString().slice(0, 10);
    const bucketSuffix = activeBucket === 'All' ? 'All' : activeBucket.replace(/\s+/g, '_');
    await downloadCSV({
      filename: `NovaPulse_Interviews_${bucketSuffix}_${nowStamp}.csv`,
      columns: INTERVIEW_CSV_COLUMNS,
      data: sortedFiltered,
      moduleName: 'Interviews',
      currentUserEmail: currentUser.email
    });
  };

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2 whitespace-nowrap">
            <CalendarIcon className="h-5 w-5 text-primary shrink-0" />
            Interview Schedule &amp; Pipeline
          </h1>
          <p className="text-xs text-muted-foreground">
            Track upcoming lineups, client interviews, and reschedule flags ({totalItems} shown)
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Time Bucket Tabs */}
          <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-xl border border-border overflow-x-auto max-w-full">
            {(['All', 'Today', 'Tomorrow', 'This Week', 'Overdue'] as const).map((b) => (
              <button
                key={b}
                onClick={() => setActiveBucket(b)}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  activeBucket === b
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span>{b}</span>
                {b !== 'All' && (
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                      b === 'Overdue' && bucketCounts.Overdue > 0
                        ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {bucketCounts[b]}
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* View Toggle: Cards | Grid */}
          <div className="flex items-center rounded-lg border border-border p-0.5 bg-muted/40 shrink-0">
            <button
              type="button"
              onClick={() => handleViewModeChange('cards')}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                viewMode === 'cards' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="Cards View"
            >
              <LayoutGrid className="h-4 w-4" />
              <span className="hidden sm:inline">Cards</span>
            </button>
            <button
              type="button"
              onClick={() => handleViewModeChange('grid')}
              className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                viewMode === 'grid' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="Table Grid View"
            >
              <TableIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Grid</span>
            </button>
          </div>

          {/* Export Interviews Button (Admin only) */}
          {isAdmin && (
            <>
              <button
                onClick={handleExportInterviews}
                className="hidden min-[1100px]:flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors whitespace-nowrap"
                title="Export Interviews to CSV"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export CSV</span>
              </button>
              <div className="relative min-[1100px]:hidden">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  aria-label="More interview actions"
                  title="More actions"
                  className="p-2 rounded-lg border border-border hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                {moreMenuOpen && (
                  <div className="absolute right-0 mt-2 w-44 rounded-xl border border-border bg-card p-1.5 shadow-xl z-30 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleExportInterviews();
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-muted flex items-center gap-2 text-foreground"
                    >
                      <Download className="h-3.5 w-3.5" /> Export CSV
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Action Feedback Banner */}
      {actionNotice && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            actionNotice.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900 text-red-700 dark:text-red-200'
              : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-200'
          }`}
        >
          <span>{actionNotice.text}</span>
          <button onClick={() => setActionNotice(null)} className="hover:opacity-70">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Overdue Warning Alert */}
      {bucketCounts.Overdue > 0 && activeBucket === 'Overdue' && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-200 text-xs flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
          <span>
            <strong>Attention:</strong> {bucketCounts.Overdue} interview(s) have passed their scheduled date but
            are still marked as Pending. Please follow up with candidates and update outcomes.
          </span>
        </div>
      )}

      {/* Search Input */}
      <div className="p-3 rounded-xl border border-border bg-card shadow-sm flex items-center gap-3">
        <div className="relative max-w-md w-full">
          <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search candidate, role, client..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
          />
        </div>
      </div>

      {/* CARDS VIEW (Default) */}
      {viewMode === 'cards' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.length === 0 ? (
            <div className="col-span-full py-16 text-center text-muted-foreground text-sm">
              No interviews found in this view.
            </div>
          ) : (
            filtered.map((item) => (
              <div
                key={item.candidateId}
                onClick={() => onSelectCandidate(item.candidateId)}
                className="p-5 rounded-2xl border border-border bg-card shadow-sm hover:shadow-md transition-all cursor-pointer flex flex-col justify-between space-y-3 group"
              >
                <div>
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                        {item.candidateId}
                      </span>
                      <h3 className="font-bold text-base text-foreground mt-1 group-hover:text-primary transition-colors">
                        {item.candidateName}
                      </h3>
                      <div className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                        <Briefcase className="h-3.5 w-3.5" /> {formatRoleDisplay(item.designation)}
                      </div>
                    </div>

                    <span
                      className={`text-[10px] font-bold px-2.5 py-1 rounded-full ${
                        item.timeBucket === 'Today'
                          ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                          : item.timeBucket === 'Tomorrow'
                          ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                          : item.timeBucket === 'Overdue'
                          ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {item.timeBucket}
                    </span>
                  </div>

                  {/* Reschedule Alert Tag */}
                  {getInterviewAttempts(item) >= 1 && (
                    <div className="mt-2 text-[10px] font-semibold px-2 py-1 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                      <RotateCcw className="h-3 w-3 text-amber-600 shrink-0" />
                      <span>
                        {getInterviewAttempts(item) === 1
                          ? 'Rescheduled (1st time)'
                          : `Rescheduled (${getInterviewAttempts(item)} times)`}
                        {item.earlierAttempts.length > 0 && ` — Previously ${item.earlierAttempts[item.earlierAttempts.length - 1]}`}
                      </span>
                    </div>
                  )}

                  {/* Details */}
                  <div className="mt-3 text-xs space-y-1.5 text-muted-foreground">
                    <div className="flex items-center gap-1.5 font-semibold text-foreground">
                      <Building className="h-3.5 w-3.5 text-primary" /> {item.clientName || 'Client not set'}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-primary font-bold">
                      <CalendarIcon className="h-3.5 w-3.5" /> {item.interviewDate}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono">
                      <Phone className="h-3.5 w-3.5" /> {item.mobile}
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-border flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">HR: {item.assignedHR}</span>
                  <span className="font-semibold text-primary group-hover:underline">View Profile →</span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* GRID VIEW (Compact Table) */}
      {viewMode === 'grid' && (
        <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
          {paginatedRows.length === 0 ? (
            <div className="py-12 px-4 text-center text-muted-foreground text-xs">
              No interviews found matching the active filters.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[68vh] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs border-b border-border font-semibold text-muted-foreground uppercase text-[10px] tracking-wider shadow-2xs">
                  <tr>
                    <th
                      onClick={() => handleSort('candidateId')}
                      className="p-3 sticky left-0 z-20 bg-muted/95 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Candidate ID {renderSortIcon('candidateId')}
                    </th>
                    <th
                      onClick={() => handleSort('candidateName')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Candidate Name {renderSortIcon('candidateName')}
                    </th>
                    <th
                      onClick={() => handleSort('designation')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Role {renderSortIcon('designation')}
                    </th>
                    <th
                      onClick={() => handleSort('clientName')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Client {renderSortIcon('clientName')}
                    </th>
                    <th
                      onClick={() => handleSort('interviewDate')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Interview Date {renderSortIcon('interviewDate')}
                    </th>
                    <th className="p-3 whitespace-nowrap">Phone</th>
                    <th
                      onClick={() => handleSort('assignedHR')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Recruiter {renderSortIcon('assignedHR')}
                    </th>
                    <th
                      onClick={() => handleSort('interviewStatus')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Interview Status {renderSortIcon('interviewStatus')}
                    </th>
                    <th
                      onClick={() => handleSort('attempts')}
                      className="p-3 whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    >
                      Reschedule Attempts {renderSortIcon('attempts')}
                    </th>
                    <th className="p-3 whitespace-nowrap">Overdue</th>
                    <th className="p-3 whitespace-nowrap text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedRows.map((item) => {
                    const isOverdue = Boolean(item.isOverdue);
                    const attempts = getInterviewAttempts(item);
                    const hasHighReschedule = attempts >= 2 || (item.rescheduleCount || 0) >= 2;
                    const cleanDigits = normalizePhoneNumber(item.mobile);
                    const hasValidPhone = cleanDigits.length === 10;
                    const editable = canEditInterview(item);

                    return (
                      <tr
                        key={item.candidateId}
                        onClick={() => onSelectCandidate(item.candidateId)}
                        className={`cursor-pointer transition-colors ${
                          isOverdue
                            ? 'bg-red-50/70 hover:bg-red-100/70 dark:bg-red-950/25 dark:hover:bg-red-950/40'
                            : 'hover:bg-muted/50'
                        }`}
                      >
                        <td
                          className={`p-3 sticky left-0 z-10 font-mono font-medium text-foreground whitespace-nowrap ${
                            isOverdue ? 'bg-red-50 dark:bg-red-950/60' : 'bg-card'
                          }`}
                        >
                          {item.candidateId}
                        </td>
                        <td className="p-3 font-semibold text-foreground whitespace-nowrap">
                          {item.candidateName}
                        </td>
                        <td className="p-3 text-foreground whitespace-nowrap">
                          {formatRoleDisplay(item.designation)}
                        </td>
                        <td className="p-3 text-foreground whitespace-nowrap">
                          {item.clientName || 'Client not set'}
                        </td>
                        <td className="p-3 font-mono font-semibold text-primary whitespace-nowrap">
                          {item.interviewDate}
                        </td>
                        <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">
                          {item.mobile || '-'}
                        </td>
                        <td className="p-3 text-muted-foreground whitespace-nowrap">
                          {item.assignedHR || 'Unassigned'}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getStatusBadgeClass(
                              item.interviewStatus
                            )}`}
                          >
                            {item.interviewStatus || 'Scheduled'}
                          </span>
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          {hasHighReschedule ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-200 dark:border-amber-800"
                              title={
                                item.earlierAttempts.length > 0
                                  ? `Earlier attempts: ${item.earlierAttempts.join(', ')}`
                                  : 'Multiple reschedule attempts'
                              }
                            >
                              <RotateCcw className="h-3 w-3 shrink-0" />
                              {attempts} Reschedules
                            </span>
                          ) : attempts === 1 ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                              1 Reschedule
                            </span>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">
                              No reschedules
                            </span>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          {isOverdue ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 border border-red-200 dark:border-red-800">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              Overdue
                            </span>
                          ) : (
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                                item.timeBucket === 'Today'
                                  ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                                  : item.timeBucket === 'Tomorrow'
                                  ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                                  : 'bg-muted text-muted-foreground'
                              }`}
                            >
                              {item.timeBucket}
                            </span>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            {/* Call */}
                            <button
                              type="button"
                              onClick={(e) => handleCall(item, e)}
                              disabled={!hasValidPhone}
                              aria-label={`Call ${item.candidateName}`}
                              title={
                                hasValidPhone
                                  ? 'Calls via Phone Link – set Phone Link as default app for TEL in Windows Settings'
                                  : 'Missing valid 10-digit phone number'
                              }
                              className="p-1.5 rounded-md bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900 border border-emerald-200 dark:border-emerald-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <Phone className="h-3.5 w-3.5" />
                            </button>

                            {/* WhatsApp */}
                            {hasValidPhone ? (
                              <a
                                href={`https://wa.me/91${cleanDigits}?text=${encodeURIComponent(
                                  `Hello ${item.candidateName}, following up regarding your interview with ${item.clientName} (${item.designation}) scheduled for ${item.interviewDate}.`
                                )}`}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                aria-label={`Message ${item.candidateName} on WhatsApp`}
                                title="Message on WhatsApp"
                                className="p-1.5 rounded-md bg-green-50 text-green-700 hover:bg-green-100 dark:bg-green-950/60 dark:text-green-300 dark:hover:bg-green-900 border border-green-200 dark:border-green-800 transition-colors"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                              </a>
                            ) : (
                              <span
                                title="Missing valid 10-digit phone number"
                                aria-label="Missing valid 10-digit phone number"
                                className="p-1.5 rounded-md bg-muted text-muted-foreground opacity-40 cursor-not-allowed border border-border"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                              </span>
                            )}

                            {/* Reschedule */}
                            {editable && (
                              <button
                                type="button"
                                onClick={(e) => openRescheduleModal(item, e)}
                                aria-label={`Reschedule interview for ${item.candidateName}`}
                                title="Reschedule Interview"
                                className="p-1.5 rounded-md bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900 border border-amber-200 dark:border-amber-800 transition-colors"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}

                            {/* Update Status */}
                            {editable && (
                              <button
                                type="button"
                                onClick={(e) => openStatusModal(item, e)}
                                aria-label={`Update interview status for ${item.candidateName}`}
                                title="Update Interview Status"
                                className="p-1.5 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900 border border-blue-200 dark:border-blue-800 transition-colors"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Controls */}
          {totalItems > 0 && (
            <div className="p-3 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 text-xs bg-card">
              <div className="text-muted-foreground">
                Showing <strong className="text-foreground">{(validCurrentPage - 1) * pageSize + 1}</strong> to{' '}
                <strong className="text-foreground">{Math.min(validCurrentPage * pageSize, totalItems)}</strong> of{' '}
                <strong className="text-foreground">{totalItems}</strong> interviews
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
                  <span className="px-2 py-1 rounded bg-primary/10 text-primary font-bold">{validCurrentPage}</span>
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

      {/* Quick Reschedule Modal */}
      {rescheduleTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reschedule Interview"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !actionSaving && setRescheduleTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <RotateCcw className="h-4 w-4 text-amber-500" />
                  Reschedule Interview
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {rescheduleTarget.candidateName} ({rescheduleTarget.candidateId}) • {rescheduleTarget.clientName}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close reschedule modal"
                onClick={() => !actionSaving && setRescheduleTarget(null)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveReschedule} className="space-y-3">
              <div>
                <label htmlFor="reschedule-date-input" className="block text-xs font-semibold text-foreground mb-1">
                  New Interview Date * (dd/mm/yyyy)
                </label>
                <DateInputIN
                  id="reschedule-date-input"
                  required
                  value={rescheduleDate}
                  onChange={(iso) => setRescheduleDate(iso)}
                  className="px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
                />
              </div>

              <div>
                <label htmlFor="reschedule-note-input" className="block text-xs font-semibold text-foreground mb-1">
                  Reason / Remarks (Optional)
                </label>
                <textarea
                  id="reschedule-note-input"
                  rows={2}
                  value={rescheduleNote}
                  onChange={(e) => setRescheduleNote(e.target.value)}
                  placeholder="e.g., Candidate requested afternoon slot..."
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground outline-none resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={actionSaving}
                  onClick={() => setRescheduleTarget(null)}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium text-foreground hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionSaving}
                  className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {actionSaving ? 'Saving...' : 'Save Reschedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Update Status Modal */}
      {statusTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Update Interview Status"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !actionSaving && setStatusTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                  Update Interview Status
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {statusTarget.candidateName} ({statusTarget.candidateId}) • {statusTarget.interviewDate}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close update status modal"
                onClick={() => !actionSaving && setStatusTarget(null)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveStatus} className="space-y-3">
              <div>
                <label htmlFor="interview-status-select" className="block text-xs font-semibold text-foreground mb-1">
                  Interview Status
                </label>
                <select
                  id="interview-status-select"
                  value={newInterviewStatus}
                  onChange={(e) => setNewInterviewStatus(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
                >
                  {QUICK_INTERVIEW_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="interview-status-note" className="block text-xs font-semibold text-foreground mb-1">
                  Notes / Feedback (Optional)
                </label>
                <textarea
                  id="interview-status-note"
                  rows={2}
                  value={statusNote}
                  onChange={(e) => setStatusNote(e.target.value)}
                  placeholder="Optional outcome remarks..."
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground outline-none resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={actionSaving}
                  onClick={() => setStatusTarget(null)}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium text-foreground hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionSaving}
                  className="px-4 py-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold disabled:opacity-50"
                >
                  {actionSaving ? 'Updating...' : 'Update Status'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
