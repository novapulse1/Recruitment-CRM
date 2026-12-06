import React, { useState, useMemo } from 'react';
import {
  BarChart3,
  Calendar,
  Receipt,
  Users,
  Building,
  AlertTriangle,
  Download,
  Filter,
  Search,
  CheckCircle2,
  Clock,
  IndianRupee,
  Briefcase,
  Layers,
  Table,
  PieChart as PieIcon,
  RotateCcw,
  TrendingUp,
  FileSpreadsheet,
  Printer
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
import type { Candidate, Client, Opening, JoiningRecord, InterviewItem, HRRecord, RBACUser, User } from '../types';
import {
  calcRate,
  formatINR,
  getTodayIST,
  isInterviewInThisWeekIST,
  parseDateIST,
  normalizeConnectStatus
} from '../utils/formatters';
import {
  isActiveCandidate,
  getActiveRecruiterNames,
  buildNormalizedInterviews,
  enrichJoiningRecord,
  computeBillingSummary,
  computeRecruiterScorecards,
  computeClientLiveStats
} from '../utils/crmMetrics';

interface ReportsViewProps {
  candidates: Candidate[];
  clients: Client[];
  openings?: Opening[];
  joinings: JoiningRecord[];
  interviews: InterviewItem[];
  hrs: HRRecord[];
  users?: (User | RBACUser)[];
  currentUser: User;
}

type ReportType =
  | 'interviews'
  | 'joinings'
  | 'recruiters'
  | 'clients'
  | 'dropoffs';

type ViewMode = 'visual' | 'table' | 'summary';

export const ReportsView: React.FC<ReportsViewProps> = ({
  candidates = [],
  clients = [],
  openings = [],
  joinings = [],
  interviews = [],
  hrs = [],
  users = [],
  currentUser
}) => {
  const safeCandidates = useMemo(
    () => (candidates || []).filter((c) => c && isActiveCandidate(c)),
    [candidates]
  );
  const safeClients = useMemo(() => clients || [], [clients]);
  const safeOpenings = useMemo(() => openings || [], [openings]);
  const safeJoinings = useMemo(() => joinings || [], [joinings]);
  const safeInterviews = useMemo(() => interviews || [], [interviews]);
  const safeHrs = useMemo(() => hrs || [], [hrs]);
  const safeUsers = useMemo(() => users || [], [users]);

  const [activeReport, setActiveReport] = useState<ReportType>('interviews');
  const [viewMode, setViewMode] = useState<ViewMode>('visual');
  const [filterHR, setFilterHR] = useState('');
  const [filterClient, setFilterClient] = useState('');
  const [search, setSearch] = useState('');

  const reportTabs = [
    { id: 'interviews', label: 'Interview Report', icon: Calendar, desc: 'Date-wise lineups, attendance & reschedules' },
    { id: 'joinings', label: 'Joining & Billing', icon: Receipt, desc: 'Placements, fees, replacement countdown' },
    { id: 'recruiters', label: 'Recruiter Scorecard', icon: Users, desc: 'HR productivity, conversion & metrics' },
    { id: 'clients', label: 'Client Conversion', icon: Building, desc: 'Hiring funnel & efficiency per client' },
    { id: 'dropoffs', label: 'Drop & Rejection Analysis', icon: AlertTriangle, desc: 'Sub-disposition root causes' }
  ];

  const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

  // Filter HR / Client lists
  const hrNames = useMemo(
    () => getActiveRecruiterNames(safeHrs, safeUsers, safeCandidates),
    [safeHrs, safeUsers, safeCandidates]
  );

  const clientNames = useMemo(() => {
    const set = new Set<string>();
    safeClients.forEach((c) => { if (c && c.clientName) set.add(c.clientName); });
    return Array.from(set).sort();
  }, [safeClients]);

  // Export current report dataset to CSV
  const exportToCSV = () => {
    let headers: string[] = [];
    let rows: string[][] = [];
    const filename = `NovaPulse_${activeReport}_report.csv`;

    if (activeReport === 'interviews') {
      headers = ['Candidate ID', 'Candidate Name', 'Phone', 'Role', 'Client', 'Assigned HR', 'Interview Date', 'Status', 'Timeframe', 'Attempts'];
      rows = interviewData.list.map((i) => [
        i.candidateId,
        `"${i.candidateName}"`,
        `"${i.mobile}"`,
        `"${i.designation}"`,
        `"${i.clientName}"`,
        `"${i.assignedHR}"`,
        `"${i.interviewDate}"`,
        `"${i.interviewStatus}"`,
        `"${i.timeBucket}"`,
        String(i.attemptCount || 1)
      ]);
    } else if (activeReport === 'joinings') {
      headers = ['Candidate ID', 'Candidate Name', 'Client', 'Designation', 'Joining Date', 'Annual CTC', 'Fee Model', 'Base Fee', 'GST (18%)', 'Total Invoice', 'Invoice Status', 'Days Completed', 'Replacement Status', 'Invoice Due Date'];
      rows = joiningData.list.map((j) => [
        j.candidateId,
        `"${j.candidateName}"`,
        `"${j.clientName}"`,
        `"${j.designation}"`,
        `"${j.joiningDate}"`,
        j.annualCtc ? String(j.annualCtc) : 'Not Set',
        `"${j.invoice.feeModelLabel}"`,
        j.invoice.baseAmount !== null ? String(j.invoice.baseAmount) : 'Fee not set',
        j.invoice.gstAmount !== null ? String(j.invoice.gstAmount) : '—',
        j.invoice.totalAmount !== null ? String(j.invoice.totalAmount) : 'Fee not set',
        `"${j.normalizedInvoiceStatus}"`,
        String(j.daysCompleted),
        `"${j.replacementBadgeLabel}"`,
        `"${j.computedInvoiceDueDate}"`
      ]);
    } else if (activeReport === 'recruiters') {
      headers = ['Recruiter Name', 'Total Candidates', 'Connected', 'Interviews', 'Selected', 'Joined', 'Conversion %'];
      rows = recruiterData.map((r) => [
        `"${r.hrName}"`,
        String(r.sourced),
        String(r.connected),
        String(r.interviews),
        String(r.selected),
        String(r.joined),
        calcRate(r.joined, r.sourced)
      ]);
    } else if (activeReport === 'clients') {
      headers = ['Client Name', 'Industry', 'Active Openings', 'Lined Up', 'Selected', 'Joined', 'Conversion %'];
      rows = clientData.map((cl) => [
        `"${cl.clientName}"`,
        `"${cl.industry}"`,
        String(cl.activeOpenings),
        String(cl.linedUp),
        String(cl.selected),
        String(cl.joined),
        cl.conversionRate
      ]);
    } else if (activeReport === 'dropoffs') {
      headers = ['Drop Reason (Sub-Disposition)', 'Count', 'Category'];
      rows = dropoffData.map((d) => [`"${d.reason}"`, String(d.count), 'Calling / Interview Drop']);
    }

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // 1. INTERVIEWS DATA (joined with Candidates + Openings + unified overdue rule)
  const normInterviews = useMemo(
    () => buildNormalizedInterviews(safeInterviews, safeCandidates, new Date(), safeOpenings),
    [safeInterviews, safeCandidates, safeOpenings]
  );

  const interviewData = useMemo(() => {
    let list = normInterviews;
    if (filterHR) list = list.filter((i) => i.assignedHR === filterHR);
    if (filterClient) list = list.filter((i) => i.clientName === filterClient);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((i) => i.candidateName?.toLowerCase().includes(q) || i.candidateId?.toLowerCase().includes(q));
    }

    const byBucket = {
      Today: list.filter((i) => i.timeBucket === 'Today').length,
      Tomorrow: list.filter((i) => i.timeBucket === 'Tomorrow').length,
      'This Week': list.filter((i) => isInterviewInThisWeekIST(i.interviewDate, i.isOverdue)).length,
      Overdue: list.filter((i) => Boolean(i.isOverdue)).length,
      Upcoming: list.filter((i) => i.timeBucket === 'Upcoming').length,
      Past: list.filter((i) => i.timeBucket === 'Past').length
    };

    // Weekly attended count (IST Mon–Sun of current week) instead of all-time attended
    const todayIst = getTodayIST();
    const dayOfWeek = (todayIst.getUTCDay() + 6) % 7; // Mon=0..Sun=6
    const weekStartMs = todayIst.getTime() - dayOfWeek * 86400000;
    const weekEndMs = weekStartMs + 6 * 86400000;
    const thisWeekAttendedCount = list.filter((i) => {
      if (String(i.interviewStatus || '').trim().toLowerCase() !== 'attended') return false;
      const d = parseDateIST(i.interviewDate);
      return d !== null && d.getTime() >= weekStartMs && d.getTime() <= weekEndMs;
    }).length;

    const highRescheduleList = list.filter((i) => (i.rescheduleCount ?? 0) >= 2);
    const highRescheduleCount = highRescheduleList.length;
    const droppedHighReschedule = highRescheduleList.filter((i) => {
      const st = String(i.interviewStatus || '').toLowerCase();
      return st === 'drop after lineup' || st === 'no show';
    }).length;
    const highRescheduleDropRate = calcRate(droppedHighReschedule, highRescheduleCount);
    const attendedCount = list.filter((i) => i.interviewStatus === 'Attended').length;

    return {
      list,
      byBucket,
      highRescheduleCount,
      highRescheduleDropRate,
      attendedCount,
      thisWeekAttendedCount
    };
  }, [normInterviews, filterHR, filterClient, search]);

  // 2. JOININGS DATA (shared enrichment + GST + replacement metrics)
  const joiningData = useMemo(() => {
    let list = safeJoinings.map((j) => enrichJoiningRecord(j, safeClients, new Date(), safeOpenings));
    if (filterClient) list = list.filter((j) => j.clientName === filterClient);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((j) => j.candidateName?.toLowerCase().includes(q) || j.candidateId?.toLowerCase().includes(q));
    }

    const summary = computeBillingSummary(list);

    return {
      list,
      totalRevenue: summary.totalInvoiced,
      paidRevenue: summary.realizedPaid,
      pendingRevenue: summary.invoicedPending,
      notRaisedRevenue: summary.notRaised,
      notRaisedCount: summary.notRaisedCount,
      activeGuarantees: summary.activeGuarantees,
      dueSoon: summary.dueSoonCount,
      overdueCount: summary.overdueCount,
      replacementOwedCount: summary.replacementOwedCount
    };
  }, [safeJoinings, safeClients, safeOpenings, filterClient, search]);

  // 3. RECRUITER DATA (shared active recruiter + scorecard selector)
  const recruiterData = useMemo(() => {
    const cards = computeRecruiterScorecards(hrNames, safeCandidates, normInterviews, safeJoinings);
    return filterHR ? cards.filter((r) => r.hrName === filterHR) : cards;
  }, [hrNames, safeCandidates, normInterviews, safeJoinings, filterHR]);

  // 4. CLIENT CONVERSION DATA (live stats matching ClientsView + joinings/interviews)
  const clientData = useMemo(() => {
    const liveClients = computeClientLiveStats(safeClients, safeOpenings, safeCandidates, safeJoinings, safeInterviews);
    const filteredClients = filterClient
      ? liveClients.filter((cl) => cl.clientName === filterClient)
      : liveClients;

    return filteredClients.map((cl) => ({
      clientName: cl.clientName,
      industry: cl.industry,
      feeType: cl.feeType,
      feeValue: cl.feeValue,
      activeOpenings: cl.activeOpeningsCount,
      linedUp: cl.linedUpCount,
      selected: cl.selectedCount,
      joined: cl.joinedCount,
      conversionRate: calcRate(cl.joinedCount, cl.linedUpCount)
    }));
  }, [safeClients, safeOpenings, safeCandidates, safeJoinings, safeInterviews, filterClient]);

  // 5. DROP-OFFS DATA
  const dropoffData = useMemo(() => {
    const map: Record<string, number> = {};
    safeCandidates.forEach((c) => {
      const disp = c['Calling Disposition'] || '';
      const intStat = c['Interview Status'] || '';
      if (disp === 'Not Interested' || normalizeConnectStatus(c['Connect Status']) === 'Not Connect' || disp === 'Not Connected' || intStat === 'Drop After Lineup') {
        const reason = c['Sub-Disposition'] || disp || 'Other';
        map[reason] = (map[reason] || 0) + 1;
      }
    });

    return Object.keys(map).map((k) => ({ reason: k, count: map[k] })).sort((a, b) => b.count - a.count);
  }, [safeCandidates]);

  const totalDropoffs = useMemo(
    () => dropoffData.reduce((acc, d) => acc + d.count, 0),
    [dropoffData]
  );

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-primary" />
            Intelligence & Reporting Center
          </h1>
          <p className="text-xs text-muted-foreground">
            Multi-perspective analytical reports with visual dashboards, summary cards & exportable data
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* View Mode Switcher */}
          <div className="flex items-center rounded-xl border border-border p-0.5 bg-muted/40">
            <button
              onClick={() => setViewMode('visual')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                viewMode === 'visual' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <PieIcon className="h-3.5 w-3.5" />
              <span>Visuals</span>
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                viewMode === 'table' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Table className="h-3.5 w-3.5" />
              <span>Data Grid</span>
            </button>
            <button
              onClick={() => setViewMode('summary')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                viewMode === 'summary' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Cards</span>
            </button>
          </div>

          {/* Export to CSV */}
          <button
            onClick={exportToCSV}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground shadow-sm transition-all"
            title="Download Report as CSV"
          >
            <Download className="h-3.5 w-3.5 text-primary" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Report Selection Tabs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        {reportTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeReport === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveReport(tab.id as ReportType)}
              className={`p-3 rounded-2xl border text-left transition-all flex flex-col justify-between ${
                isActive
                  ? 'border-primary bg-primary/5 text-primary shadow-sm'
                  : 'border-border bg-card hover:bg-muted/60 text-muted-foreground'
              }`}
            >
              <div className="flex items-center justify-between">
                <Icon className={`h-4 w-4 ${isActive ? 'text-primary' : 'text-muted-foreground'}`} />
                {isActive && <div className="h-1.5 w-1.5 rounded-full bg-primary" />}
              </div>
              <div className="mt-2.5">
                <div className={`text-xs font-bold ${isActive ? 'text-foreground' : 'text-foreground'}`}>
                  {tab.label}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5 truncate">{tab.desc}</div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Global Report Filters Bar */}
      <div className="p-3 rounded-2xl border border-border bg-card shadow-sm flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search within report..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-border bg-background text-xs text-foreground outline-none"
          />
        </div>

        {(activeReport === 'interviews' || activeReport === 'recruiters') && (
          <select
            value={filterHR}
            onChange={(e) => setFilterHR(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-border bg-background text-xs text-foreground outline-none font-medium"
          >
            <option value="">All Recruiters</option>
            {hrNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}

        {(activeReport === 'interviews' || activeReport === 'joinings' || activeReport === 'clients') && (
          <select
            value={filterClient}
            onChange={(e) => setFilterClient(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-border bg-background text-xs text-foreground outline-none font-medium"
          >
            <option value="">All Clients</option>
            {clientNames.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}

        {(filterHR || filterClient || search) && (
          <button
            onClick={() => {
              setFilterHR('');
              setFilterClient('');
              setSearch('');
            }}
            className="text-xs text-primary hover:underline px-2 font-medium"
          >
            Reset Filters
          </button>
        )}
      </div>

      {/* ========================================================================= */}
      {/* REPORT 1: INTERVIEW REPORT (Date-wise, Attendance, Reschedule Tracker)    */}
      {/* ========================================================================= */}
      {activeReport === 'interviews' && (
        <div className="space-y-4">
          {/* Top Quick Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">Today's Lineups</span>
              <div className="text-2xl font-bold text-foreground mt-1">{interviewData.byBucket.Today}</div>
              <div className="text-[10px] text-muted-foreground">{interviewData.byBucket.Tomorrow} scheduled tomorrow</div>
            </div>

            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">This Week Total</span>
              <div className="text-2xl font-bold text-foreground mt-1">{interviewData.byBucket['This Week']}</div>
              <div className="text-[10px] text-emerald-600 font-semibold">{interviewData.thisWeekAttendedCount} Attended this week</div>
            </div>

            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">Overdue / Action Needed</span>
              <div className="text-2xl font-bold text-red-600 dark:text-red-400 mt-1">{interviewData.byBucket.Overdue}</div>
              <div className="text-[10px] text-muted-foreground">Passed date with pending status</div>
            </div>

            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">High Reschedule Candidates</span>
              <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{interviewData.highRescheduleCount}</div>
              <div className="text-[10px] text-muted-foreground">≥ 2 interview attempts</div>
            </div>
          </div>

          {/* VISUAL CHARTS VIEW */}
          {viewMode === 'visual' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-primary" /> Interview Schedule Distribution
                </h3>
                <div className="h-64 w-full">
                  {interviewData.list.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                      No interviews match the current filters.
                    </div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={[
                          { name: 'Today', count: interviewData.byBucket.Today },
                          { name: 'Tomorrow', count: interviewData.byBucket.Tomorrow },
                          { name: 'This Week', count: interviewData.byBucket['This Week'] },
                          { name: 'Overdue', count: interviewData.byBucket.Overdue },
                          { name: 'Upcoming', count: interviewData.byBucket.Upcoming },
                          { name: 'Past', count: interviewData.byBucket.Past }
                        ]}
                        margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                      >
                        <XAxis dataKey="name" stroke="#888888" fontSize={11} tickLine={false} />
                        <YAxis stroke="#888888" fontSize={11} tickLine={false} allowDecimals={false} />
                        <Tooltip />
                        <Bar dataKey="count" fill="#3b82f6" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <RotateCcw className="h-4 w-4 text-amber-500" /> Reschedule & Attendance Velocity
                  </h3>
                  <p className="text-xs text-muted-foreground mt-1">
                    {interviewData.highRescheduleCount > 0
                      ? `${interviewData.highRescheduleCount} candidate(s) with ≥ 2 interview attempts (drop/no-show rate: ${interviewData.highRescheduleDropRate}).`
                      : `No repeated interview reschedules detected (drop/no-show rate: ${interviewData.highRescheduleDropRate}).`}
                  </p>

                  <div className="mt-5 space-y-3">
                    {interviewData.list.filter((i) => (i.attemptCount || 1) >= 2).map((item) => (
                      <div key={item.candidateId} className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs flex items-center justify-between">
                        <div>
                          <div className="font-bold text-foreground">{item.candidateName}</div>
                          <div className="text-[11px] text-muted-foreground">{item.clientName} • {item.designation}</div>
                        </div>
                        <span className="font-bold px-2 py-1 rounded bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-100 text-[10px]">
                          {item.attemptCount} Attempts
                        </span>
                      </div>
                    ))}
                    {interviewData.highRescheduleCount === 0 && (
                      <div className="py-8 text-center text-muted-foreground text-xs">No high reschedule warnings currently!</div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TABLE VIEW */}
          {viewMode === 'table' && (
            <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground uppercase text-[10px]">
                    <tr>
                      <th className="p-3">ID</th>
                      <th className="p-3">Candidate</th>
                      <th className="p-3">Client & Role</th>
                      <th className="p-3">Assigned HR</th>
                      <th className="p-3">Interview Date</th>
                      <th className="p-3">Timeframe</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Reschedule #</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {interviewData.list.map((item) => (
                      <tr key={item.candidateId} className="hover:bg-muted/40">
                        <td className="p-3 font-mono font-medium text-foreground">{item.candidateId}</td>
                        <td className="p-3 font-semibold text-foreground">{item.candidateName}</td>
                        <td className="p-3 text-foreground">{item.clientName} ({item.designation})</td>
                        <td className="p-3 text-muted-foreground">{item.assignedHR}</td>
                        <td className="p-3 font-mono text-primary font-bold">{item.interviewDate}</td>
                        <td className="p-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            item.timeBucket === 'Today' ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' :
                            item.timeBucket === 'Overdue' ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' : 'bg-muted text-muted-foreground'
                          }`}>
                            {item.timeBucket}
                          </span>
                        </td>
                        <td className="p-3">{item.interviewStatus || 'Pending'}</td>
                        <td className="p-3 text-right font-bold">{item.rescheduleCount || 1}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUMMARY CARDS VIEW */}
          {viewMode === 'summary' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {interviewData.list.map((item) => (
                <div key={item.candidateId} className="p-4 rounded-2xl bg-card border border-border shadow-sm space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] font-bold text-muted-foreground">{item.candidateId}</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-muted text-foreground">{item.timeBucket}</span>
                  </div>
                  <div className="font-bold text-base text-foreground">{item.candidateName}</div>
                  <div className="text-xs text-muted-foreground">{item.designation} at <strong className="text-foreground">{item.clientName}</strong></div>
                  <div className="pt-2 border-t border-border flex items-center justify-between text-xs">
                    <span>📅 {item.interviewDate}</span>
                    <span className="text-muted-foreground">HR: {item.assignedHR}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* REPORT 2: JOINING & BILLING REPORT (Commercials, Replacement Guarantee)   */}
      {/* ========================================================================= */}
      {activeReport === 'joinings' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">Total Invoiced + Pipeline (incl. 18% GST)</span>
              <div className="text-2xl font-bold text-foreground mt-1">{formatINR(joiningData.totalRevenue)}</div>
              <div className="text-[10px] text-muted-foreground">
                {joiningData.list.length} placements • Realized: {formatINR(joiningData.paidRevenue)}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">Invoiced & Pending Collection</span>
              <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{formatINR(joiningData.pendingRevenue)}</div>
              <div className="text-[10px] text-muted-foreground">
                {joiningData.overdueCount > 0 ? `${joiningData.overdueCount} overdue • ` : ''}
                {joiningData.notRaisedRevenue > 0 ? `${formatINR(joiningData.notRaisedRevenue)} not raised` : 'Awaiting client payment'}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">Active Guarantees</span>
              <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{joiningData.activeGuarantees}</div>
              <div className="text-[10px] text-muted-foreground">
                {joiningData.replacementOwedCount > 0
                  ? `${joiningData.replacementOwedCount} replacement owed`
                  : 'Under replacement warranty'}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <span className="text-xs font-semibold text-muted-foreground">Invoices Due in 7 Days</span>
              <div className="text-2xl font-bold text-purple-600 dark:text-purple-400 mt-1">{joiningData.dueSoon}</div>
              <div className="text-[10px] text-muted-foreground">Approaching payment milestone</div>
            </div>
          </div>

          {/* TABLE VIEW */}
          {viewMode === 'table' ? (
            <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground uppercase text-[10px]">
                    <tr>
                      <th className="p-3 sticky left-0 z-10 bg-muted/95 whitespace-nowrap">Candidate</th>
                      <th className="p-3 whitespace-nowrap">Client</th>
                      <th className="p-3 whitespace-nowrap">Joining Date</th>
                      <th className="p-3 whitespace-nowrap">Annual CTC</th>
                      <th className="p-3 whitespace-nowrap">Fee Model</th>
                      <th className="p-3 whitespace-nowrap">Invoice (incl. GST)</th>
                      <th className="p-3 whitespace-nowrap">Days Completed</th>
                      <th className="p-3 whitespace-nowrap">Replacement</th>
                      <th className="p-3 whitespace-nowrap">Invoice Due</th>
                      <th className="p-3 whitespace-nowrap">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {joiningData.list.map((j) => (
                      <tr key={j.candidateId} className="hover:bg-muted/40">
                        <td className="p-3 sticky left-0 z-10 bg-card font-semibold text-foreground whitespace-nowrap">
                          {j.candidateName}
                          <div className="text-[10px] font-mono text-muted-foreground">{j.candidateId}</div>
                        </td>
                        <td className="p-3 text-foreground whitespace-nowrap">{j.clientName}</td>
                        <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">{j.joiningDate}</td>
                        <td className="p-3 font-mono font-semibold whitespace-nowrap">
                          {Number(j.annualCtc) > 0 ? formatINR(j.annualCtc) : 'CTC not set'}
                        </td>
                        <td className="p-3 text-muted-foreground whitespace-nowrap">{j.invoice.feeModelLabel}</td>
                        <td className="p-3 font-mono whitespace-nowrap">
                          <div className="font-bold text-foreground">{j.invoice.displayTotal}</div>
                          {j.invoice.hasFee && (
                            <div className="text-[10px] text-muted-foreground font-sans">
                              Base {j.invoice.displayBase} + GST {j.invoice.displayGst}
                            </div>
                          )}
                        </td>
                        <td className="p-3 font-bold whitespace-nowrap">{j.daysCompleted} days</td>
                        <td className="p-3 whitespace-nowrap">
                          <div className="font-mono text-muted-foreground">{j.replacementEndStr || '-'}</div>
                          <span className={`inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-semibold ${j.replacementBadgeClass}`}>
                            {j.replacementBadgeLabel}
                          </span>
                        </td>
                        <td className="p-3 font-mono whitespace-nowrap">
                          <div className={j.isInvoiceOverdue ? 'text-red-600 dark:text-red-400 font-bold' : 'text-muted-foreground'}>
                            {j.computedInvoiceDueDate}
                          </div>
                          {j.isInvoiceOverdue && (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 text-[10px] font-bold">
                              Overdue
                            </span>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            j.normalizedInvoiceStatus === 'Paid' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' :
                            j.normalizedInvoiceStatus === 'Overdue' ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' :
                            j.normalizedInvoiceStatus === 'Invoiced' ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' :
                            'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
                          }`}>
                            {j.normalizedInvoiceStatus}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {joiningData.list.map((j) => (
                <div key={j.candidateId} className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-bold text-base text-foreground">{j.candidateName}</h4>
                      <div className="text-xs text-muted-foreground">{j.designation} at <strong>{j.clientName}</strong></div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                        {j.invoice.displayTotal}
                      </span>
                      {j.invoice.hasFee && (
                        <div className="text-[10px] text-muted-foreground mt-1">
                          Base {j.invoice.displayBase} + GST {j.invoice.displayGst}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs bg-muted/20 p-3 rounded-xl border border-border/50">
                    <div>Joining Date: <strong>{j.joiningDate}</strong></div>
                    <div>Days Active: <strong>{j.daysCompleted} days</strong></div>
                    <div>
                      Invoice Due:{' '}
                      <strong className={j.isInvoiceOverdue ? 'text-red-600 dark:text-red-400' : ''}>
                        {j.computedInvoiceDueDate}
                      </strong>
                      {j.isInvoiceOverdue && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 text-[10px] font-bold">
                          Overdue
                        </span>
                      )}
                    </div>
                    <div>
                      Replacement:{' '}
                      <strong className={j.replacementOwed ? 'text-red-600 dark:text-red-400' : ''}>
                        {j.replacementEndStr} ({j.replacementBadgeLabel})
                      </strong>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-xs pt-2 border-t border-border">
                    <span className="text-muted-foreground">Invoice No: {j.invoiceNo || 'Draft'}</span>
                    <span className="font-semibold text-primary">{j.normalizedInvoiceStatus}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* REPORT 3: RECRUITER SCORECARD REPORT                                      */}
      {/* ========================================================================= */}
      {activeReport === 'recruiters' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
                <Users className="h-4 w-4 text-primary" /> Recruiter Productivity Matrix & Conversion Scorecard
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground uppercase text-[10px]">
                  <tr>
                    <th className="p-3">Recruiter</th>
                    <th className="p-3 text-center">Sourced</th>
                    <th className="p-3 text-center">Connected</th>
                    <th className="p-3 text-center">Interviews</th>
                    <th className="p-3 text-center">Selected</th>
                    <th className="p-3 text-center">Joined</th>
                    <th className="p-3 text-right">Sourced → Joined %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {recruiterData.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-muted-foreground">
                        No recruiter performance recorded yet.
                      </td>
                    </tr>
                  ) : (
                    recruiterData.map((rec) => (
                      <tr key={rec.hrName} className="hover:bg-muted/40">
                        <td className="p-3 font-bold text-foreground flex items-center gap-2 whitespace-nowrap">
                          <div className="h-6 w-6 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold">
                            {rec.hrName.slice(0, 1)}
                          </div>
                          {rec.hrName}
                        </td>
                        <td className="p-3 text-center font-semibold">{rec.sourced}</td>
                        <td className="p-3 text-center">{rec.connected}</td>
                        <td className="p-3 text-center font-semibold text-blue-600 dark:text-blue-400">{rec.interviews}</td>
                        <td className="p-3 text-center font-semibold text-indigo-600 dark:text-indigo-400">{rec.selected}</td>
                        <td className="p-3 text-center font-bold text-emerald-600 dark:text-emerald-400">{rec.joined}</td>
                        <td className="p-3 text-right font-bold text-primary">{calcRate(rec.joined, rec.sourced)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* REPORT 4: CLIENT CONVERSION & EFFICIENCY REPORT                           */}
      {/* ========================================================================= */}
      {activeReport === 'clients' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
                <Building className="h-4 w-4 text-primary" /> Corporate Client Conversion & Hiring Performance
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground uppercase text-[10px]">
                  <tr>
                    <th className="p-3">Client Name</th>
                    <th className="p-3">Industry</th>
                    <th className="p-3 text-center">Openings</th>
                    <th className="p-3 text-center">Lined up</th>
                    <th className="p-3 text-center">Selected</th>
                    <th className="p-3 text-center">Joined</th>
                    <th className="p-3 text-right">Lineup → Joined %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {clientData.map((cl) => (
                    <tr key={cl.clientName} className="hover:bg-muted/40">
                      <td className="p-3 font-bold text-foreground">{cl.clientName}</td>
                      <td className="p-3 text-muted-foreground">{cl.industry}</td>
                      <td className="p-3 text-center font-semibold">{cl.activeOpenings}</td>
                      <td className="p-3 text-center">{cl.linedUp}</td>
                      <td className="p-3 text-center font-semibold text-indigo-600 dark:text-indigo-400">{cl.selected}</td>
                      <td className="p-3 text-center font-bold text-emerald-600 dark:text-emerald-400">{cl.joined}</td>
                      <td className="p-3 text-right font-bold text-primary">{cl.conversionRate}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* REPORT 5: DROP & REJECTION ROOT CAUSE ANALYSIS                            */}
      {/* ========================================================================= */}
      {activeReport === 'dropoffs' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
              <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-500" /> Root-Cause Drop Breakdown
              </h3>
              <div className="space-y-3">
                {dropoffData.map((d, i) => (
                  <div key={d.reason} className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">{d.reason}</span>
                    <div className="flex items-center gap-3">
                      <div className="w-32 bg-muted rounded-full h-2 overflow-hidden">
                        <div
                          className="bg-red-500 h-2 rounded-full"
                          style={{ width: `${Math.min(100, d.count * 30)}%` }}
                        />
                      </div>
                      <span className="font-bold text-foreground w-6 text-right">{d.count}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4 flex flex-col justify-between">
              <div>
                <h3 className="font-bold text-sm text-foreground">Operational Insights</h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Live summary from {totalDropoffs} logged drop/rejection records across Sub-Disposition &amp; Interview outcomes:
                </p>
                {dropoffData.length === 0 ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    No drop-off or not-interested Sub-Dispositions recorded yet.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2 text-xs text-muted-foreground list-disc list-inside">
                    {dropoffData.slice(0, 4).map((d) => {
                      const share = totalDropoffs > 0 ? Math.round((d.count / totalDropoffs) * 100) : 0;
                      return (
                        <li key={d.reason}>
                          <strong className="text-foreground">{d.reason}:</strong> {d.count} candidate{d.count === 1 ? '' : 's'} ({share}% of recorded drops)
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="p-3 rounded-xl bg-primary/10 text-primary text-xs font-medium">
                {dropoffData.length > 0
                  ? `Top focus area: "${dropoffData[0].reason}" (${dropoffData[0].count} candidates) — address during screening before lineup confirmation.`
                  : 'Log Sub-Dispositions during calling to populate live root-cause insights.'}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
