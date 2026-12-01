import React, { useState, useMemo } from 'react';
import {
  TrendingUp,
  Users,
  PhoneCall,
  Calendar,
  CheckCircle2,
  DollarSign,
  Award,
  AlertOctagon,
  Building,
  Target,
  ArrowUpRight,
  RefreshCw,
  IndianRupee,
  Activity,
  RotateCcw,
  Clock,
  PieChart as PieIcon,
  Filter,
  ShieldCheck,
  UserCheck,
  ChevronRight,
  ThumbsUp
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  PieChart,
  Pie,
  Cell,
  Legend
} from 'recharts';
import type { DashboardMetrics, Candidate, InterviewItem, JoiningRecord, Client, HRRecord, RBACUser, User } from '../types';
import { calcRate, getRateColorClass, getAvailableMonthOptions } from '../utils/formatters';
import {
  buildNormalizedInterviews,
  computeBillingSummary,
  computeRecruiterScorecards,
  enrichJoiningRecord,
  getActiveRecruiterNames,
  isTestCandidate
} from '../utils/crmMetrics';

interface DashboardViewProps {
  metrics: DashboardMetrics | null;
  currentUser: User;
  candidates: Candidate[];
  interviews: InterviewItem[];
  joinings: JoiningRecord[];
  clients: Client[];
  hrs?: HRRecord[];
  users?: RBACUser[];
  onRefresh: () => void;
  onSelectCandidate: (candidateId: string) => void;
  onNavigate?: (tab: string, queryParams?: Record<string, string>) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  metrics,
  currentUser,
  candidates = [],
  interviews = [],
  joinings = [],
  clients = [],
  hrs = [],
  users = [],
  onRefresh,
  onSelectCandidate,
  onNavigate
}) => {
  const safeCandidates = useMemo(() => candidates || [], [candidates]);
  const safeInterviews = useMemo(() => interviews || [], [interviews]);
  const safeJoinings = useMemo(() => joinings || [], [joinings]);
  const safeClients = useMemo(() => clients || [], [clients]);

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';

  const [selectedMonth, setSelectedMonth] = useState('All');
  const [filterHR, setFilterHR] = useState('');
  const [filterClient, setFilterClient] = useState('');

  // Drill-down navigation helper carrying active dashboard filters (HR, Client, Month)
  const drillDown = (tab: string, specificFilters: Record<string, string> = {}) => {
    if (!onNavigate) return;
    const baseFilters: Record<string, string> = {};
    if (filterHR) baseFilters.hr = filterHR;
    if (filterClient) baseFilters.client = filterClient;
    if (selectedMonth && selectedMonth !== 'All') baseFilters.month = selectedMonth;
    onNavigate(tab, { ...baseFilters, ...specificFilters });
  };

  // Extract unique active recruiters, clients, and dynamic months for dashboard filtering
  const hrNames = useMemo(
    () => getActiveRecruiterNames(hrs, users, safeCandidates),
    [hrs, users, safeCandidates]
  );

  const clientNames = useMemo(() => {
    const set = new Set<string>();
    safeClients.forEach((c) => { if (c && c.clientName) set.add(c.clientName); });
    return Array.from(set).sort();
  }, [safeClients]);

  const monthOptions = useMemo(
    () => getAvailableMonthOptions(safeCandidates),
    [safeCandidates]
  );

  // Filter candidates based on dashboard selections (excluding test records)
  const filteredCandidates = useMemo(() => {
    return safeCandidates.filter((c) => {
      if (!c || isTestCandidate(c)) return false;
      if ((currentUser?.role === 'HR' || currentUser?.role === 'HR_RECRUITER') && String(c['HR Email'] || '').toLowerCase() !== currentUser?.email?.toLowerCase()) {
        return false;
      }
      if (filterHR && String(c['Assigned HR'] || '').trim().toLowerCase() !== filterHR.trim().toLowerCase()) return false;
      if (filterClient && String(c['Client Name'] || '').trim().toLowerCase() !== filterClient.trim().toLowerCase()) return false;

      // Month filter
      if (selectedMonth && selectedMonth !== 'All') {
        const lastUpdated = c['Last Updated'] || '';
        const interviewDate = c['Interview Date'] || '';
        const joiningDate = c['Joining Date'] || '';
        const targetNorm = selectedMonth.toLowerCase().replace('-', '');
        const dateStr = `${lastUpdated} ${interviewDate} ${joiningDate}`.toLowerCase().replace('-', '');
        if (!dateStr.includes(targetNorm) && !dateStr.includes(selectedMonth.toLowerCase())) {
          return false;
        }
      }

      return true;
    });
  }, [safeCandidates, currentUser, filterHR, filterClient, selectedMonth]);

  const filteredJoinings = useMemo(() => {
    return safeJoinings.filter((j) => {
      if (!j) return false;
      if (filterHR && String(j.assignedHR || '').trim().toLowerCase() !== filterHR.trim().toLowerCase()) return false;
      if (filterClient && String(j.clientName || '').trim().toLowerCase() !== filterClient.trim().toLowerCase()) return false;
      if (selectedMonth && selectedMonth !== 'All') {
        const jDate = String(j.joiningDate || '').toLowerCase().replace('-', '');
        const targetNorm = selectedMonth.toLowerCase().replace('-', '');
        if (!jDate.includes(targetNorm) && !jDate.includes(selectedMonth.toLowerCase())) {
          return false;
        }
      }
      return true;
    });
  }, [safeJoinings, filterHR, filterClient, selectedMonth]);

  // Dynamic funnel calculation synchronized with Joinings, Interviews, and Candidate Master
  const funnel = useMemo(() => {
    const sourced = filteredCandidates.length;
    const connected = filteredCandidates.filter((c) => c['Connect Status'] === 'Connect').length;
    const interested = filteredCandidates.filter((c) => c['Calling Disposition'] === 'Interested' || c['Sub-Disposition'] === 'Interview Schedule').length;
    const candScheduled = filteredCandidates.filter((c) => (c['Interview Date'] && c['Interview Date'] !== '-') || c['Pipeline Stage'] === 'Interview Scheduled' || c['Sub-Disposition'] === 'Interview Schedule').length;
    const candAttended = filteredCandidates.filter((c) => c['Interview Status'] === 'Attended' || c['Pipeline Stage'] === 'Interview Attended').length;

    const joinedIds = new Set<string>();
    filteredJoinings.forEach((j, idx) => joinedIds.add(String(j.candidateId || `join-${idx}`).trim()));
    filteredCandidates.forEach((c) => {
      if (c['Joining Status'] === 'Joined' && c['Candidate ID']) {
        joinedIds.add(String(c['Candidate ID']).trim());
      }
    });
    const joined = joinedIds.size;

    const selectedIds = new Set<string>(joinedIds);
    filteredCandidates.forEach((c) => {
      if ((c['Selection Status'] === 'Selected' || c['Joining Status'] === 'Joined') && c['Candidate ID']) {
        selectedIds.add(String(c['Candidate ID']).trim());
      }
    });
    const selected = selectedIds.size;

    const interviewScheduled = Math.max(candScheduled, safeInterviews.length > 0 && !selectedMonth || selectedMonth === 'All' ? buildNormalizedInterviews(safeInterviews, filteredCandidates).filter((i) => {
      if (filterHR && String(i.assignedHR || '').trim().toLowerCase() !== filterHR.trim().toLowerCase()) return false;
      if (filterClient && String(i.clientName || '').trim().toLowerCase() !== filterClient.trim().toLowerCase()) return false;
      return true;
    }).length : candScheduled);

    const interviewAttended = Math.max(candAttended, safeInterviews.length > 0 && (!selectedMonth || selectedMonth === 'All') ? buildNormalizedInterviews(safeInterviews, filteredCandidates).filter((i) => {
      if (filterHR && String(i.assignedHR || '').trim().toLowerCase() !== filterHR.trim().toLowerCase()) return false;
      if (filterClient && String(i.clientName || '').trim().toLowerCase() !== filterClient.trim().toLowerCase()) return false;
      return String(i.interviewStatus || '').toLowerCase() === 'attended';
    }).length : candAttended);

    return { sourced, connected, interested, interviewScheduled, interviewAttended, selected, joined };
  }, [filteredCandidates, filteredJoinings, safeInterviews, filterHR, filterClient, selectedMonth]);

  const funnelData = [
    { name: 'Sourced', count: funnel.sourced, fill: '#6366f1' },
    { name: 'Connected', count: funnel.connected, fill: '#3b82f6' },
    { name: 'Interested', count: funnel.interested, fill: '#06b6d4' },
    { name: 'Scheduled', count: funnel.interviewScheduled, fill: '#0284c7' },
    { name: 'Attended', count: funnel.interviewAttended, fill: '#10b981' },
    { name: 'Selected', count: funnel.selected, fill: '#8b5cf6' },
    { name: 'Joined', count: funnel.joined, fill: '#059669' }
  ];

  const handleFunnelClick = (stageName: string) => {
    switch (stageName) {
      case 'Sourced':
        drillDown('candidates', {});
        break;
      case 'Connected':
        drillDown('candidates', { connectStatus: 'Connect' });
        break;
      case 'Interested':
        drillDown('candidates', { disposition: 'Interested' });
        break;
      case 'Scheduled':
        drillDown('candidates', { interviewScheduled: 'true' });
        break;
      case 'Attended':
        drillDown('candidates', { interviewStatus: 'Attended' });
        break;
      case 'Selected':
        drillDown('candidates', { selectionStatus: 'Selected' });
        break;
      case 'Joined':
        drillDown('candidates', { joiningStatus: 'Joined' });
        break;
      default:
        drillDown('candidates', {});
    }
  };

  // Pipeline Stage Distribution (Pie / Donut Chart)
  const stageDistribution = useMemo(() => {
    const map: Record<string, number> = {};
    filteredCandidates.forEach((c) => {
      const stage = c['Pipeline Stage'] || 'Sourced';
      map[stage] = (map[stage] || 0) + 1;
    });
    return Object.keys(map).map((stage) => ({ name: stage, value: map[stage] }));
  }, [filteredCandidates]);

  // Commercial Revenue Pipeline Projections (using unified calculateInvoice + GST + IST terms)
  const commercialHealth = useMemo(() => {
    const matchingJoinings = safeJoinings.filter((j) => {
      if (!j) return false;
      if (filterHR && String(j.assignedHR || '').trim().toLowerCase() !== filterHR.trim().toLowerCase()) return false;
      if (filterClient && String(j.clientName || '').trim().toLowerCase() !== filterClient.trim().toLowerCase()) return false;
      return true;
    });
    const enriched = matchingJoinings.map((j) => enrichJoiningRecord(j, safeClients));
    const summary = computeBillingSummary(enriched);

    // Projected revenue from candidates who are currently Selected but not yet in Joining Tracker
    const selectedCandidates = filteredCandidates.filter(
      (c) => c && (c['Selection Status'] === 'Selected' || c['Pipeline Stage'] === 'Selected – Joining Pending') && c['Joining Status'] !== 'Joined'
    );
    const projectedSelected = selectedCandidates.length * 25000;

    return {
      totalInvoiced: summary.totalInvoiced,
      paidRevenue: summary.realizedPaid,
      pendingDue: summary.invoicedPending,
      projectedSelected,
      totalPipelinePotential: summary.totalInvoiced + projectedSelected,
      dueSoonCount: summary.dueSoonCount,
      overdueCount: summary.overdueCount
    };
  }, [safeJoinings, safeClients, filteredCandidates, filterHR, filterClient]);

  // Normalized Interviews joined with Candidate Master
  const normalizedInterviews = useMemo(() => {
    const allNorm = buildNormalizedInterviews(safeInterviews, safeCandidates);
    return allNorm.filter((i) => {
      if (filterHR && String(i.assignedHR || '').trim().toLowerCase() !== filterHR.trim().toLowerCase()) return false;
      if (filterClient && String(i.clientName || '').trim().toLowerCase() !== filterClient.trim().toLowerCase()) return false;
      return true;
    });
  }, [safeInterviews, safeCandidates, filterHR, filterClient]);

  // Interview Attendance & Reschedule Health
  const interviewMetrics = useMemo(() => {
    const totalLineups = filteredCandidates.filter(
      (c) =>
        (c['Interview Date'] && c['Interview Date'] !== '-') ||
        c['Pipeline Stage'] === 'Interview Scheduled' ||
        c['Sub-Disposition'] === 'Interview Schedule'
    ).length;
    const attended = filteredCandidates.filter(
      (c) => c['Interview Status'] === 'Attended' || c['Pipeline Stage'] === 'Interview Attended'
    ).length;
    const pending = filteredCandidates.filter(
      (c) =>
        ((c['Interview Date'] && c['Interview Date'] !== '-') || c['Pipeline Stage'] === 'Interview Scheduled') &&
        (!c['Selection Status'] || c['Selection Status'] === 'Pending') &&
        c['Interview Status'] !== 'Attended'
    ).length;
    const dropped = filteredCandidates.filter(
      (c) =>
        c['Pipeline Stage'] === 'Interview No Show' ||
        c['Pipeline Stage'] === 'Dropped / Not Joined' ||
        c['Interview Status'] === 'Drop After Lineup'
    ).length;
    const highRescheduled = normalizedInterviews.filter(
      (i) => i.attemptCount >= 2 || (i.rescheduleCount || 0) >= 2
    );
    const attendanceRate = calcRate(attended, totalLineups);

    return { totalLineups, attended, pending, dropped, highRescheduled, attendanceRate };
  }, [filteredCandidates, normalizedInterviews]);

  // Live Recruiter Productivity Leaderboard synced with active filters
  const leaderboardRows = useMemo(() => {
    const computed = computeRecruiterScorecards(hrNames, filteredCandidates, normalizedInterviews, safeJoinings);
    if (computed.length > 0) return computed;
    return metrics?.leaderboard || [];
  }, [hrNames, filteredCandidates, normalizedInterviews, safeJoinings, metrics]);

  // Drop Reasons Breakdown (Filtered to true negative drop/rejections only)
  const activeDropReasons = useMemo(() => {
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

    const map: Record<string, number> = {};
    filteredCandidates.forEach((c) => {
      if (!c) return;
      const stage = c['Pipeline Stage'] || '';
      const disp = c['Calling Disposition'] || '';
      const status = c['Interview Status'] || '';
      const subDisp = (c['Sub-Disposition'] || '').trim();

      const isDrop =
        stage === 'Rejected' ||
        stage === 'Dropped / Not Joined' ||
        stage === 'Not Interested / Closed' ||
        stage === 'Interview No Show' ||
        disp === 'Not Interested' ||
        disp === 'Not Reachable' ||
        status === 'Drop After Lineup' ||
        c['Selection Status'] === 'Rejected';

      if (isDrop) {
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
        map[reason] = (map[reason] || 0) + 1;
      }
    });

    return Object.keys(map)
      .map((reason) => ({ reason, count: map[reason] }))
      .sort((a, b) => b.count - a.count);
  }, [filteredCandidates]);

  // Industry Diversity Breakdown
  const industryBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    filteredCandidates.forEach((c) => {
      const ind = c['Industry'] || 'Other';
      map[ind] = (map[ind] || 0) + 1;
    });
    return Object.keys(map)
      .map((k) => ({ industry: k, count: map[k] }))
      .sort((a, b) => b.count - a.count);
  }, [filteredCandidates]);

  const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

  return (
    <div className="space-y-6">
      {/* Top Header & Interactive Dashboard Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-primary" />
            {isAdmin ? 'Executive Recruitment Dashboard' : 'My Recruiter Workspace'}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Real-time pipeline visibility, commercial revenue forecasting, and recruiter analytics
          </p>
        </div>

        {/* Dashboard Filters */}
        <div className="flex items-center gap-2 flex-wrap">
          {isAdmin && (
            <select
              value={filterHR}
              onChange={(e) => setFilterHR(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-border bg-card text-xs font-semibold text-foreground outline-none shadow-sm"
            >
              <option value="">All Recruiters</option>
              {hrNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}

          <select
            value={filterClient}
            onChange={(e) => setFilterClient(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-border bg-card text-xs font-semibold text-foreground outline-none shadow-sm"
          >
            <option value="">All Clients</option>
            {clientNames.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Month"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-border bg-card text-xs font-semibold text-foreground outline-none shadow-sm"
          >
            <option value="All">All Months</option>
            {monthOptions.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onRefresh}
            className="p-2 rounded-xl border border-border hover:bg-muted text-muted-foreground shadow-sm transition-colors"
            title="Refresh Metrics"
            aria-label="Refresh Dashboard Metrics"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Primary KPI Funnel Row (5 Stages) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 lg:gap-5">
        {/* 1. Candidates */}
        <div className="relative flex flex-col">
          <div
            onClick={() => drillDown('candidates', {})}
            className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-primary/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
            title="Click to view all matching candidates in Candidate Master"
          >
            <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
              <span className="text-xs font-semibold group-hover:text-primary transition-colors">Candidates</span>
              <Users className="h-4 w-4 text-blue-500 shrink-0" />
            </div>
            <div className="text-2xl font-bold text-foreground mt-2">{funnel.sourced}</div>
            <div className="text-[11px] text-muted-foreground mt-1">Active in portfolio →</div>
          </div>
          <div
            aria-hidden="true"
            className="hidden lg:flex absolute -right-5 top-1/2 -translate-y-1/2 z-10 h-5 w-5 items-center justify-center rounded-full bg-card border border-border shadow-sm text-muted-foreground pointer-events-none"
          >
            <ChevronRight className="h-3 w-3" />
          </div>
        </div>

        {/* 2. Connected */}
        <div className="relative flex flex-col">
          <div
            onClick={() => drillDown('candidates', { connectStatus: 'Connect' })}
            className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-emerald-500/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
            title="Click to view connected candidates (Connect Status = Connect)"
          >
            <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
              <span className="text-xs font-semibold group-hover:text-emerald-600 transition-colors">Connected</span>
              <PhoneCall className="h-4 w-4 text-emerald-500 shrink-0" />
            </div>
            <div className="text-2xl font-bold text-foreground mt-2">{funnel.connected}</div>
            <div
              className="text-[11px] text-muted-foreground mt-1"
              title={`Connected ${funnel.connected} ÷ Candidates ${funnel.sourced}`}
            >
              <span className={`font-bold ${getRateColorClass(funnel.connected, funnel.sourced)}`}>
                {calcRate(funnel.connected, funnel.sourced)}
              </span>{' '}
              Outreach / Connectivity rate →
            </div>
          </div>
          <div
            aria-hidden="true"
            className="hidden lg:flex absolute -right-5 top-1/2 -translate-y-1/2 z-10 h-5 w-5 items-center justify-center rounded-full bg-card border border-border shadow-sm text-muted-foreground pointer-events-none"
          >
            <ChevronRight className="h-3 w-3" />
          </div>
        </div>

        {/* 3. Interested */}
        <div className="relative flex flex-col">
          <div
            onClick={() => drillDown('candidates', { disposition: 'Interested' })}
            className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-cyan-500/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
            title="Click to view interested candidates (Calling Disposition = Interested)"
          >
            <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
              <span className="text-xs font-semibold group-hover:text-cyan-600 transition-colors">Interested</span>
              <ThumbsUp className="h-4 w-4 text-cyan-500 shrink-0" />
            </div>
            <div className="text-2xl font-bold text-foreground mt-2">{funnel.interested}</div>
            <div
              className="text-[11px] text-muted-foreground mt-1"
              title={`Interested ${funnel.interested} ÷ Connected ${funnel.connected}`}
            >
              <span className={`font-bold ${getRateColorClass(funnel.interested, funnel.connected)}`}>
                {calcRate(funnel.interested, funnel.connected)}
              </span>{' '}
              of connected →
            </div>
          </div>
          <div
            aria-hidden="true"
            className="hidden lg:flex absolute -right-5 top-1/2 -translate-y-1/2 z-10 h-5 w-5 items-center justify-center rounded-full bg-card border border-border shadow-sm text-muted-foreground pointer-events-none"
          >
            <ChevronRight className="h-3 w-3" />
          </div>
        </div>

        {/* 4. Lineups / Interview Scheduled */}
        <div className="relative flex flex-col">
          <div
            onClick={() => drillDown('candidates', { interviewScheduled: 'true' })}
            className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-purple-500/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
            title="Lineups / Interview Scheduled — Click to view scheduled interview lineups in Candidate Master"
          >
            <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
              <span className="text-xs font-semibold group-hover:text-purple-600 transition-colors">Lineups / Scheduled</span>
              <Calendar className="h-4 w-4 text-purple-500 shrink-0" />
            </div>
            <div className="text-2xl font-bold text-foreground mt-2">{funnel.interviewScheduled}</div>
            <div
              className="text-[11px] text-muted-foreground mt-1"
              title={`Lineups ${funnel.interviewScheduled} ÷ Interested ${funnel.interested}`}
            >
              <span className={`font-bold ${getRateColorClass(funnel.interviewScheduled, funnel.interested)}`}>
                {calcRate(funnel.interviewScheduled, funnel.interested)}
              </span>{' '}
              of interested →
            </div>
          </div>
          <div
            aria-hidden="true"
            className="hidden lg:flex absolute -right-5 top-1/2 -translate-y-1/2 z-10 h-5 w-5 items-center justify-center rounded-full bg-card border border-border shadow-sm text-muted-foreground pointer-events-none"
          >
            <ChevronRight className="h-3 w-3" />
          </div>
        </div>

        {/* 5. Attended */}
        <div className="relative flex flex-col">
          <div
            onClick={() => drillDown('candidates', { interviewStatus: 'Attended' })}
            className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-indigo-500/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
            title="Click to view candidates who attended interviews (Interview Status = Attended)"
          >
            <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
              <span className="text-xs font-semibold group-hover:text-indigo-600 transition-colors">Attended</span>
              <UserCheck className="h-4 w-4 text-indigo-500 shrink-0" />
            </div>
            <div className="text-2xl font-bold text-foreground mt-2">{funnel.interviewAttended}</div>
            <div
              className="text-[11px] text-muted-foreground mt-1"
              title={`Attended ${funnel.interviewAttended} ÷ Lineups ${funnel.interviewScheduled}`}
            >
              <span className={`font-bold ${getRateColorClass(funnel.interviewAttended, funnel.interviewScheduled)}`}>
                {calcRate(funnel.interviewAttended, funnel.interviewScheduled)}
              </span>{' '}
              attendance rate (of lineups) →
            </div>
          </div>
        </div>
      </div>

      {/* Selections & Placements Module */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Award className="h-4 w-4 text-amber-500" />
            Selections &amp; Placements
          </h2>
          <span className="text-[11px] text-muted-foreground">Post-interview conversion &amp; joining yield</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 lg:gap-5">
          {/* Selections */}
          <div className="relative flex flex-col">
            <div
              onClick={() => drillDown('candidates', { selectionStatus: 'Selected' })}
              className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-amber-500/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
              title="Click to view selected candidates (Selection Status = Selected)"
            >
              <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
                <span className="text-xs font-semibold group-hover:text-amber-600 transition-colors">Selections</span>
                <Award className="h-4 w-4 text-amber-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-foreground mt-2">{funnel.selected}</div>
              <div className="mt-1 space-y-0.5">
                <div
                  className="text-[11px] text-muted-foreground"
                  title={`Selections ${funnel.selected} ÷ Attended ${funnel.interviewAttended}`}
                >
                  <span className={`font-bold ${getRateColorClass(funnel.selected, funnel.interviewAttended)}`}>
                    {calcRate(funnel.selected, funnel.interviewAttended)}
                  </span>{' '}
                  selection rate (of attended)
                </div>
                <div className="text-[10px] text-muted-foreground">Client offers extended →</div>
              </div>
            </div>
            <div
              aria-hidden="true"
              className="hidden sm:flex absolute -right-4 lg:-right-5 top-1/2 -translate-y-1/2 z-10 h-5 w-5 items-center justify-center rounded-full bg-card border border-border shadow-sm text-muted-foreground pointer-events-none"
            >
              <ChevronRight className="h-3 w-3" />
            </div>
          </div>

          {/* Joined Placements */}
          <div className="relative flex flex-col">
            <div
              onClick={() => drillDown('candidates', { joiningStatus: 'Joined' })}
              className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-green-500/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
              title="Click to view joined candidates (Joining Status = Joined)"
            >
              <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
                <span className="text-xs font-semibold group-hover:text-green-600 transition-colors">Joined Placements</span>
                <CheckCircle2 className="h-4 w-4 text-green-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-2">{funnel.joined}</div>
              <div className="mt-1 space-y-0.5">
                <div
                  className="text-[11px] text-muted-foreground"
                  title={`Joined ${funnel.joined} ÷ Selections ${funnel.selected}`}
                >
                  <span className={`font-bold ${getRateColorClass(funnel.joined, funnel.selected)}`}>
                    {calcRate(funnel.joined, funnel.selected)}
                  </span>{' '}
                  joining rate (of selections)
                </div>
                <div className="text-[10px] text-muted-foreground">Under guarantee window →</div>
              </div>
            </div>
            <div
              aria-hidden="true"
              className="hidden sm:flex absolute -right-4 lg:-right-5 top-1/2 -translate-y-1/2 z-10 h-5 w-5 items-center justify-center rounded-full bg-card border border-border shadow-sm text-muted-foreground pointer-events-none"
            >
              <ChevronRight className="h-3 w-3" />
            </div>
          </div>

          {/* Overall Conversion */}
          <div className="relative flex flex-col">
            <div
              onClick={() => drillDown('candidates', { joiningStatus: 'Joined' })}
              className="flex-1 p-4 rounded-2xl bg-card border border-border shadow-sm hover:border-primary/60 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
              title={`Joined ${funnel.joined} ÷ Candidates ${funnel.sourced} — Click to view joined candidates`}
            >
              <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
                <span className="text-xs font-semibold group-hover:text-primary transition-colors">Overall Conversion</span>
                <Target className="h-4 w-4 text-primary shrink-0" />
              </div>
              <div
                className={`text-2xl font-bold mt-2 ${getRateColorClass(funnel.joined, funnel.sourced)}`}
                title={`Joined ${funnel.joined} ÷ Candidates ${funnel.sourced}`}
              >
                {funnel.sourced === 0 ? 'No data' : calcRate(funnel.joined, funnel.sourced)}
              </div>
              <div className="mt-1 space-y-0.5">
                <div className="text-[11px] text-muted-foreground font-medium">
                  Sourced → Joined conversion yield
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {funnel.joined} joined of {funnel.sourced} sourced →
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Commercial Health Forecast & Pipeline Stage Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Commercial Revenue & Cashflow Pipeline Widget (High Visibility) */}
        {isAdmin && (
          <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-emerald-600" />
                  Commercial Health & Cashflow
                </h3>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                  Billing Active
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Realized collections vs pending client invoices & pipeline
              </p>

              <div className="mt-4 space-y-3">
                <div
                  onClick={() => drillDown('joinings', { status: 'Paid' })}
                  className="p-3 rounded-xl bg-muted/30 border border-border flex items-center justify-between cursor-pointer hover:border-emerald-500/60 hover:bg-muted/50 transition-all group"
                  title="Click to view paid invoices in Joinings & Billing"
                >
                  <div>
                    <div className="text-[11px] text-muted-foreground group-hover:text-foreground">Realized Cash (Paid) →</div>
                    <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                      ₹ {commercialHealth.paidRevenue.toLocaleString('en-IN')}
                    </div>
                  </div>
                  <CheckCircle2 className="h-6 w-6 text-emerald-500/40 group-hover:text-emerald-500 transition-colors" />
                </div>

                <div
                  onClick={() => drillDown('joinings', { status: 'Pending' })}
                  className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 flex items-center justify-between cursor-pointer hover:border-amber-500/60 hover:bg-amber-100/50 transition-all group"
                  title="Click to view pending invoices in Joinings & Billing"
                >
                  <div>
                    <div className="text-[11px] text-amber-900 dark:text-amber-300 font-medium">Invoiced & Pending Collection →</div>
                    <div className="text-lg font-bold text-amber-700 dark:text-amber-200">
                      ₹ {commercialHealth.pendingDue.toLocaleString('en-IN')}
                    </div>
                  </div>
                  <Clock className="h-6 w-6 text-amber-500/40 group-hover:text-amber-500 transition-colors" />
                </div>

                <div
                  onClick={() => drillDown('candidates', { selectionStatus: 'Selected', joiningStatus: 'Pending' })}
                  className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900 flex items-center justify-between cursor-pointer hover:border-indigo-500/60 hover:bg-indigo-100/50 transition-all group"
                  title="Click to view candidates with offers pending joining"
                >
                  <div>
                    <div className="text-[11px] text-indigo-900 dark:text-indigo-300 font-medium">Projected Pipeline (Selected) →</div>
                    <div className="text-lg font-bold text-indigo-700 dark:text-indigo-200">
                      ₹ {commercialHealth.projectedSelected.toLocaleString('en-IN')}
                    </div>
                  </div>
                  <TrendingUp className="h-6 w-6 text-indigo-500/40 group-hover:text-indigo-500 transition-colors" />
                </div>
              </div>
            </div>

            {(commercialHealth.dueSoonCount > 0 || commercialHealth.overdueCount > 0) && (
              <div className="space-y-1.5">
                {commercialHealth.overdueCount > 0 && (
                  <div
                    onClick={() => drillDown('joinings', { status: 'Overdue' })}
                    className="text-xs p-2.5 rounded-xl bg-red-100/80 text-red-900 dark:bg-red-950 dark:text-red-200 font-medium flex items-center gap-1.5 cursor-pointer hover:bg-red-200/80 transition-colors"
                    title="Click to view overdue client invoices"
                  >
                    <AlertOctagon className="h-3.5 w-3.5 text-red-600 shrink-0" />
                    <span>{commercialHealth.overdueCount} client invoice(s) are overdue!</span>
                  </div>
                )}
                {commercialHealth.dueSoonCount > 0 && (
                  <div
                    onClick={() => drillDown('joinings', { status: 'Pending' })}
                    className="text-xs p-2.5 rounded-xl bg-amber-100/70 text-amber-900 dark:bg-amber-950 dark:text-amber-200 font-medium flex items-center gap-1.5 cursor-pointer hover:bg-amber-200 transition-colors"
                    title="Click to view due invoices"
                  >
                    <AlertOctagon className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                    <span>{commercialHealth.dueSoonCount} client invoice(s) due within 7 days.</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Pipeline Stage Distribution Donut Chart */}
        <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <PieIcon className="h-4 w-4 text-primary" />
              Pipeline Stage Distribution
            </h3>
            <span
              onClick={() => drillDown('candidates', {})}
              className="text-xs text-muted-foreground cursor-pointer hover:text-primary transition-colors"
              title="View all candidates in pipeline"
            >
              {filteredCandidates.length} Candidates →
            </span>
          </div>

          {stageDistribution.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-xs text-muted-foreground">
              No candidates in pipeline yet.
            </div>
          ) : (
            <>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={stageDistribution}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={75}
                      paddingAngle={4}
                      dataKey="value"
                      onClick={(entry: any) => entry?.name && drillDown('candidates', { stage: entry.name })}
                      className="cursor-pointer"
                    >
                      {stageDistribution.map((entry, index) => (
                        <Cell
                          key={`cell-${index}`}
                          fill={COLORS[index % COLORS.length]}
                          className="cursor-pointer hover:opacity-80 transition-opacity"
                        />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              <div className="flex flex-wrap gap-2 text-[10px] justify-center">
                {stageDistribution.map((item, index) => (
                  <div
                    key={item.name}
                    onClick={() => drillDown('candidates', { stage: item.name })}
                    className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-muted cursor-pointer hover:bg-muted/80 hover:scale-105 transition-all"
                    title={`Click to view ${item.name} candidates`}
                  >
                    <div className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                    <span className="text-foreground font-semibold">{item.name}:</span>
                    <span className="text-muted-foreground font-bold">{item.value}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Interview Health & High Reschedule Warning Card */}
        <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <RotateCcw className="h-4 w-4 text-purple-600" />
                Interview Attendance & Velocity
              </h3>
              <span
                className="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300"
                title={`Attended ${interviewMetrics.attended} ÷ Lineups ${interviewMetrics.totalLineups}`}
              >
                {interviewMetrics.attendanceRate} Attended
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Candidate lineup attendance vs reschedule attempts
            </p>

            <div className="grid grid-cols-3 gap-2 mt-4 text-center text-xs">
              <div
                onClick={() => drillDown('candidates', { interviewScheduled: 'true' })}
                className="p-2.5 rounded-xl bg-muted/40 border border-border cursor-pointer hover:border-primary/60 hover:bg-muted/70 transition-all group"
                title="Click to view all scheduled lineup candidates"
              >
                <div className="text-[10px] text-muted-foreground group-hover:text-foreground">Lineups</div>
                <div className="font-bold text-foreground text-sm">{interviewMetrics.totalLineups}</div>
              </div>
              <div
                onClick={() => drillDown('candidates', { interviewStatus: 'Attended' })}
                className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 cursor-pointer hover:border-emerald-500 hover:bg-emerald-100/50 transition-all group"
                title="Click to view attended lineup candidates"
              >
                <div className="text-[10px] text-emerald-700 dark:text-emerald-300 font-medium">Attended</div>
                <div className="font-bold text-emerald-600 dark:text-emerald-400 text-sm">{interviewMetrics.attended}</div>
              </div>
              <div
                onClick={() => drillDown('candidates', { interviewDropped: 'true' })}
                className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 cursor-pointer hover:border-red-500 hover:bg-red-100/50 transition-all group"
                title="Click to view dropped lineup candidates"
              >
                <div className="text-[10px] text-red-700 dark:text-red-300 font-medium">Dropped</div>
                <div className="font-bold text-red-600 dark:text-red-400 text-sm">{interviewMetrics.dropped}</div>
              </div>
            </div>

            {/* High Reschedule Attention List */}
            <div className="mt-4 space-y-2">
              <div className="text-xs font-bold text-foreground">High Reschedules Needing Attention:</div>
              {interviewMetrics.highRescheduled.length === 0 ? (
                <div className="text-xs text-muted-foreground italic py-2">No candidates with ≥ 2 interview attempts.</div>
              ) : (
                interviewMetrics.highRescheduled.map((item) => (
                  <div
                    key={item.candidateId}
                    onClick={() => onSelectCandidate(item.candidateId)}
                    className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 flex items-center justify-between text-xs cursor-pointer hover:bg-amber-100 transition-colors"
                  >
                    <div>
                      <div className="font-bold text-foreground">{item.candidateName}</div>
                      <div className="text-[10px] text-muted-foreground">{item.clientName} • HR: {item.assignedHR}</div>
                    </div>
                    <span className="font-bold px-2 py-0.5 rounded bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-100 text-[10px]">
                      {item.attemptCount} Attempts
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Conversion Funnel & Recruiter Leaderboard */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recruitment Conversion Funnel */}
        <div className="lg:col-span-2 p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <Target className="h-4 w-4 text-primary" />
              Recruitment Conversion Funnel
            </h2>
            <span className="text-xs text-muted-foreground">Full Candidate Trajectory</span>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={funnelData} layout="vertical" margin={{ left: 20, right: 30 }}>
                <XAxis type="number" hide />
                <YAxis dataKey="name" type="category" axisLine={false} tickLine={false} width={80} textAnchor="end" />
                <Tooltip
                  cursor={{ fill: 'rgba(0,0,0,0.05)' }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="p-2.5 bg-card border border-border shadow-xl rounded-xl text-xs">
                          <div className="font-bold text-foreground">{data.name}</div>
                          <div className="text-primary font-semibold">{data.count} candidates</div>
                          <div className="text-[10px] text-muted-foreground mt-1">Click to view candidates →</div>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <Bar
                  dataKey="count"
                  radius={[0, 8, 8, 0]}
                  label={{ position: 'right', fill: '#64748b', fontSize: 11 }}
                  onClick={(entry: any) => entry?.name && handleFunnelClick(entry.name)}
                  className="cursor-pointer hover:opacity-80 transition-opacity"
                />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Quick Funnel Stage Click Chips */}
          <div className="flex flex-wrap gap-2 text-[10px] justify-center pt-1 border-t border-border">
            {funnelData.map((f) => (
              <button
                key={f.name}
                onClick={() => handleFunnelClick(f.name)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border bg-card hover:bg-muted hover:border-primary/50 text-foreground transition-all cursor-pointer"
                title={`Click to view ${f.name} candidates (${f.count})`}
              >
                <span className="font-semibold">{f.name}:</span>
                <span className="font-mono font-bold text-primary">{f.count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Drop Reasons Analysis */}
        <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-red-500" />
              Drop Reasons Breakdown
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">Logged sub-disposition root causes</p>

            <div className="mt-4 space-y-2.5">
              {activeDropReasons.length === 0 ? (
                <div className="py-8 text-center text-muted-foreground text-xs">No drop reasons logged yet.</div>
              ) : (
                activeDropReasons.slice(0, 8).map((dr, idx) => (
                  <div
                    key={idx}
                    onClick={() => drillDown('candidates', { dropReason: dr.reason })}
                    className="flex items-center justify-between text-xs p-1.5 rounded-lg hover:bg-muted/60 cursor-pointer transition-colors group"
                    title={`Click to view candidates with drop reason: ${dr.reason}`}
                  >
                    <span className="text-foreground truncate max-w-[170px] group-hover:text-red-600 transition-colors">{dr.reason}</span>
                    <div className="flex items-center gap-2">
                      <div className="w-16 bg-muted rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-red-500 h-1.5 rounded-full"
                          style={{ width: `${Math.min(100, Math.max(15, (dr.count / (activeDropReasons[0]?.count || 1)) * 100))}%` }}
                        />
                      </div>
                      <span className="font-bold text-foreground group-hover:text-red-600">{dr.count}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Row 4: Recruiter Leaderboard & Industry Breakdown */}
      {isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Recruiter Leaderboard */}
          <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Award className="h-4 w-4 text-amber-500" />
                Recruiter Productivity Leaderboard
              </h2>
              <span className="text-xs text-muted-foreground">Ranked by placements</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="text-[10px] uppercase font-semibold text-muted-foreground border-b border-border">
                  <tr>
                    <th className="py-2">Recruiter</th>
                    <th className="py-2 text-center">Sourced</th>
                    <th className="py-2 text-center">Connected</th>
                    <th className="py-2 text-center">Interviews</th>
                    <th className="py-2 text-center">Selected</th>
                    <th className="py-2 text-right">Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {leaderboardRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-muted-foreground text-xs">
                        No recruiter performance recorded yet.
                      </td>
                    </tr>
                  ) : (
                    leaderboardRows.map((hr, idx) => (
                      <tr key={hr?.hrName || idx} className="hover:bg-muted/40">
                        <td
                          onClick={() => drillDown('candidates', { hr: hr?.hrName || '' })}
                          className="py-2.5 font-semibold text-foreground flex items-center gap-2 cursor-pointer hover:text-primary transition-colors"
                          title={`View all candidates assigned to ${hr?.hrName || 'Recruiter'}`}
                        >
                          <span className="h-5 w-5 rounded-full bg-primary/10 text-primary flex items-center justify-center text-[10px] font-bold">
                            {idx + 1}
                          </span>
                          {hr?.hrName || 'Recruiter'}
                        </td>
                        <td
                          onClick={() => drillDown('candidates', { hr: hr?.hrName || '' })}
                          className="py-2.5 text-center text-muted-foreground hover:text-foreground hover:font-bold cursor-pointer transition-colors"
                          title="View sourced candidates"
                        >
                          {hr?.sourced || 0}
                        </td>
                        <td
                          onClick={() => drillDown('candidates', { hr: hr?.hrName || '', connectStatus: 'Connect' })}
                          className="py-2.5 text-center text-muted-foreground hover:text-emerald-600 hover:font-bold cursor-pointer transition-colors"
                          title="View connected candidates"
                        >
                          {hr?.connected || 0}
                        </td>
                        <td
                          onClick={() => drillDown('candidates', { hr: hr?.hrName || '', interviewScheduled: 'true' })}
                          className="py-2.5 text-center text-muted-foreground hover:text-purple-600 hover:font-bold cursor-pointer transition-colors"
                          title="View scheduled interview candidates"
                        >
                          {hr?.interviews || 0}
                        </td>
                        <td
                          onClick={() => drillDown('candidates', { hr: hr?.hrName || '', selectionStatus: 'Selected' })}
                          className="py-2.5 text-center font-semibold text-foreground hover:text-amber-600 cursor-pointer transition-colors"
                          title="View selected candidates"
                        >
                          {hr?.selected || 0}
                        </td>
                        <td
                          onClick={() => drillDown('candidates', { hr: hr?.hrName || '', joiningStatus: 'Joined' })}
                          className="py-2.5 text-right font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer transition-colors"
                          title="View joined candidates"
                        >
                          {hr?.joined || 0}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Industry Distribution Breakdown */}
          <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Building className="h-4 w-4 text-primary" />
                Industry Sector Distribution
              </h2>
              <span className="text-xs text-muted-foreground">Candidate Domain Diversity</span>
            </div>

            <div className="space-y-3">
              {industryBreakdown.length === 0 ? (
                <div className="py-8 text-center text-muted-foreground text-xs">No candidate industry data yet.</div>
              ) : (
                industryBreakdown.map((ib) => (
                  <div
                    key={ib.industry}
                    onClick={() => drillDown('candidates', { industry: ib.industry })}
                    className="flex items-center justify-between text-xs p-1.5 rounded-lg hover:bg-muted/60 cursor-pointer transition-colors group"
                    title={`Click to view candidates in ${ib.industry}`}
                  >
                    <span className="font-semibold text-foreground truncate max-w-[200px] group-hover:text-primary transition-colors">{ib.industry}</span>
                    <div className="flex items-center gap-3">
                      <div className="w-32 bg-muted rounded-full h-2 overflow-hidden">
                        <div
                          className="bg-primary h-2 rounded-full"
                          style={{ width: `${filteredCandidates.length ? Math.min(100, (ib.count / filteredCandidates.length) * 100) : 0}%` }}
                        />
                      </div>
                      <span className="font-bold text-foreground w-6 text-right group-hover:text-primary">{ib.count}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
