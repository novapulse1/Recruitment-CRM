import React, { useState, useEffect, useCallback } from 'react';
import {
  Settings,
  Users,
  ListFilter,
  History,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Database
} from 'lucide-react';
import type { Candidate, HRRecord, DropdownOption, User } from '../types';
import { api } from '../services/api';
import { firebaseConfig, isFirebaseConfigured } from '../services/firebase';
import { formatDateTimeIST } from '../utils/formatters';
import { deduplicateHRRecords } from '../utils/crmMetrics';

interface AdminSettingsViewProps {
  currentUser: User;
  candidates?: Candidate[];
  initialHrs?: HRRecord[];
  loadErrors?: string[];
  onRefresh: () => void;
}

export const AdminSettingsView: React.FC<AdminSettingsViewProps> = ({
  currentUser,
  candidates = [],
  initialHrs = [],
  loadErrors = [],
  onRefresh
}) => {
  const [activeSection, setActiveSection] = useState<'hrs' | 'dropdowns' | 'logs' | 'connection'>('hrs');
  const [hrs, setHrs] = useState<HRRecord[]>([]);
  const [rbacEmails, setRbacEmails] = useState<Set<string>>(new Set());
  const [syncingRBAC, setSyncingRBAC] = useState(false);
  const [dropdowns, setDropdowns] = useState<DropdownOption[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [logsCursor, setLogsCursor] = useState<any>(null);
  const [hasMoreLogs, setHasMoreLogs] = useState(false);
  const [loadingMoreLogs, setLoadingMoreLogs] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [selectedLogType, setSelectedLogType] = useState('AUDIT_LOG');
  const [loading, setLoading] = useState(false);
  const [backendHealth, setBackendHealth] = useState<{
    checked: boolean;
    connected: boolean;
    latencyMs?: number;
    error?: string;
  }>({ checked: false, connected: false });

  // New HR Modal
  const [isAddHROpen, setIsAddHROpen] = useState(false);
  const [newHRName, setNewHRName] = useState('');
  const [newHREmail, setNewHREmail] = useState('');

  // New Dropdown Option Modal
  const [isAddOptionOpen, setIsAddOptionOpen] = useState(false);
  const [newOptionList, setNewOptionList] = useState('Industry');
  const [newOptionValue, setNewOptionValue] = useState('');
  const [newParentDisp, setNewParentDisp] = useState('');
  const [newCallStatus, setNewCallStatus] = useState('');

  const loadSectionData = useCallback(async () => {
    setLoading(true);
    try {
      if (activeSection === 'hrs') {
        const [res, rbacRes] = await Promise.all([
          api.getHRs(candidates),
          api.getRBAC().catch(() => null)
        ]);
        const rawHrs = (res.hrs && res.hrs.length > 0 ? res.hrs : initialHrs) || [];
        setHrs(deduplicateHRRecords(rawHrs, candidates));
        if (rbacRes?.users) {
          setRbacEmails(
            new Set(
              rbacRes.users
                .map((u) => String(u.email || '').trim().toLowerCase())
                .filter(Boolean)
            )
          );
        }
      } else if (activeSection === 'dropdowns') {
        const res = await api.getDropdowns();
        const grouped = res.dropdowns || {};
        setDropdowns(Object.values(grouped).flat());
      } else if (activeSection === 'logs') {
        if (selectedLogType === 'AUDIT_LOG') {
          const res = await api.getAuditsPage(50, null);
          setLogs(res.audits || []);
          setLogsCursor(res.nextCursor || null);
          setHasMoreLogs(Boolean(res.hasMore));
        } else {
          const res = await api.getLogs(selectedLogType, 50);
          setLogs(res.logs || []);
          setLogsCursor(null);
          setHasMoreLogs(false);
        }
      } else if (activeSection === 'connection') {
        const health = await api.pingBackend();
        setBackendHealth({ checked: true, ...health });
      }
    } catch (e: any) {
      if (activeSection === 'connection') {
        setBackendHealth({ checked: true, connected: false, error: e?.message || 'Connection test failed' });
      } else {
        alert('Failed to load settings data: ' + e.message);
      }
    } finally {
      setLoading(false);
    }
  }, [activeSection, selectedLogType, initialHrs, candidates]);

  useEffect(() => {
    loadSectionData();
  }, [loadSectionData]);

  useEffect(() => {
    if (!isAddHROpen && !isAddOptionOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsAddHROpen(false);
        setIsAddOptionOpen(false);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isAddHROpen, isAddOptionOpen]);

  const handleLoadMoreAudits = async () => {
    if (!hasMoreLogs || !logsCursor || loadingMoreLogs) return;
    setLoadingMoreLogs(true);
    try {
      const res = await api.getAuditsPage(50, logsCursor);
      setLogs((prev) => [...prev, ...(res.audits || [])]);
      setLogsCursor(res.nextCursor || null);
      setHasMoreLogs(Boolean(res.hasMore));
    } catch (e: any) {
      alert('Failed to load older audits: ' + e.message);
    } finally {
      setLoadingMoreLogs(false);
    }
  };

  const handleExportFullBackup = async () => {
    setExportingBackup(true);
    try {
      const snapshot = await api.exportFullBackup();
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `novapulse-backup-${ts}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      alert('Backup export failed: ' + (e?.message || 'Unknown error'));
    } finally {
      setExportingBackup(false);
    }
  };

  const handleToggleHR = async (hr: HRRecord) => {
    const nextStatus = hr['Active Status'] === 'Active' ? 'Inactive' : 'Active';
    if (!confirm(`Are you sure you want to change ${hr['HR Name']} status to ${nextStatus}?`)) return;
    try {
      await api.toggleHRStatus(hr['HR ID'], nextStatus);
      loadSectionData();
    } catch (e: any) {
      alert('Error updating HR status: ' + e.message);
    }
  };

  const handleAddHR = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHRName || !newHREmail) return;
    try {
      const res = await api.addHR({ hrName: newHRName, hrEmail: newHREmail });
      alert(
        res.rbacAccountCreated
          ? `HR ${newHRName} registered and RBAC user account created (HR Recruiter • Active • Must Change Password • Self Pipeline).`
          : `HR ${newHRName} saved in HR Registry (existing RBAC account preserved).`
      );
      setIsAddHROpen(false);
      setNewHRName('');
      setNewHREmail('');
      await Promise.all([loadSectionData(), onRefresh()]);
    } catch (e: any) {
      alert('Error adding HR: ' + e.message);
    }
  };

  const handleSyncHRsToRBAC = async () => {
    if (syncingRBAC) return;
    setSyncingRBAC(true);
    try {
      const res = await api.syncHRsToRBAC();
      await Promise.all([loadSectionData(), onRefresh()]);
      if (res.createdCount === 0) {
        alert(`All HR Registry recruiters already have RBAC accounts (${res.skippedCount} existing preserved).`);
      } else {
        alert(
          `Created ${res.createdCount} missing RBAC account(s) (HR Recruiter • Active • Must Change Password • Self Pipeline):\n${res.createdEmails.join('\n')}\n\n${res.skippedCount} existing account(s) untouched.`
        );
      }
    } catch (e: any) {
      alert('Error syncing HRs to RBAC: ' + (e?.message || 'Unknown error'));
    } finally {
      setSyncingRBAC(false);
    }
  };

  const handleToggleDropdown = async (opt: DropdownOption) => {
    if (String(opt.System).toUpperCase() === 'TRUE' && opt.Active === 'TRUE') {
      alert('System-reserved options cannot be deactivated.');
      return;
    }
    const nextActive = opt.Active !== 'TRUE';
    try {
      await api.toggleDropdownOption(opt.List, opt.Option, nextActive);
      loadSectionData();
    } catch (e: any) {
      alert('Error updating dropdown: ' + e.message);
    }
  };

  const handleAddDropdownOption = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOptionValue) return;
    try {
      await api.addDropdownOption(newOptionList, newOptionValue, newParentDisp, newCallStatus);
      alert('Option added successfully.');
      setIsAddOptionOpen(false);
      setNewOptionValue('');
      setNewParentDisp('');
      setNewCallStatus('');
      loadSectionData();
    } catch (e: any) {
      alert('Error adding option: ' + e.message);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Settings className="h-5 w-5 text-primary" />
            Admin & System Controls
          </h1>
          <p className="text-xs text-muted-foreground">
            HR Registry management, dropdown option lists, audit logs, and backend connection
          </p>
        </div>

        {/* Section Navigation Tabs */}
        <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-xl border border-border">
          {[
            { id: 'hrs', label: 'HR Registry', icon: Users },
            { id: 'dropdowns', label: 'Dropdowns', icon: ListFilter },
            { id: 'logs', label: 'System Logs', icon: History },
            { id: 'connection', label: 'Backend Setup', icon: Database }
          ].map((sec) => {
            const Icon = sec.icon;
            return (
              <button
                key={sec.id}
                onClick={() => setActiveSection(sec.id as any)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  activeSection === sec.id
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{sec.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* HR REGISTRY SECTION */}
      {activeSection === 'hrs' && (() => {
        const missingRbacCount = hrs.filter((hr) => {
          const email = String(hr['HR Email'] || '').trim().toLowerCase();
          return Boolean(email) && rbacEmails.size > 0 && !rbacEmails.has(email);
        }).length;

        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-foreground">Registered Recruiter Accounts (HR REGISTRY)</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSyncHRsToRBAC}
                disabled={syncingRBAC}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors disabled:opacity-50 ${
                  missingRbacCount > 0
                    ? 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700'
                    : 'border-border bg-card text-foreground hover:bg-muted'
                }`}
                title="Create missing RBAC accounts (HR Recruiter, Active, Must Change Password, Self Pipeline) for existing recruiters without altering existing accounts"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncingRBAC ? 'animate-spin' : ''}`} />
                {syncingRBAC
                  ? 'Syncing...'
                  : missingRbacCount > 0
                  ? `Sync to RBAC (${missingRbacCount} missing)`
                  : 'Sync to RBAC'}
              </button>
              <button
                onClick={() => setIsAddHROpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
              >
                <Plus className="h-3.5 w-3.5" /> Register HR
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card shadow-sm overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground text-[10px] uppercase">
                <tr>
                  <th className="p-3 sticky left-0 z-10 bg-muted/95 whitespace-nowrap">HR ID</th>
                  <th className="p-3 whitespace-nowrap">Recruiter Name</th>
                  <th className="p-3 whitespace-nowrap">Email Address</th>
                  <th className="p-3 whitespace-nowrap">Status</th>
                  <th className="p-3 whitespace-nowrap">Assigned Candidates</th>
                  <th className="p-3 whitespace-nowrap">Sync Mode</th>
                  <th className="p-3 whitespace-nowrap">Registration Date</th>
                  <th className="p-3 whitespace-nowrap text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {hrs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-muted-foreground">
                      No HR recruiters registered yet.
                    </td>
                  </tr>
                ) : (
                  hrs.map((hr) => (
                    <tr key={hr['HR ID']} className="hover:bg-muted/40">
                    <td className="p-3 sticky left-0 z-10 bg-card font-mono font-bold text-foreground whitespace-nowrap">{hr['HR ID']}</td>
                    <td className="p-3 font-semibold text-foreground whitespace-nowrap">{hr['HR Name']}</td>
                    <td className="p-3 text-muted-foreground whitespace-nowrap">{hr['HR Email']}</td>
                    <td className="p-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          hr['Active Status'] === 'Active'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {hr['Active Status']}
                      </span>
                    </td>
                    <td className="p-3 font-bold text-foreground whitespace-nowrap">{hr['Assigned Candidate Count']}</td>
                    <td className="p-3 text-muted-foreground whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span>{hr['Sync Mode'] || 'EDIT TRIGGER'}</span>
                        {rbacEmails.size > 0 && !rbacEmails.has(String(hr['HR Email'] || '').trim().toLowerCase()) && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 text-[10px] font-semibold">
                            Missing RBAC
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3 text-muted-foreground text-[11px] whitespace-nowrap">
                      {formatDateTimeIST(hr['Registration Date'])}
                    </td>
                    <td className="p-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => handleToggleHR(hr)}
                        className={`px-2.5 py-1 rounded text-[11px] font-semibold border ${
                          hr['Active Status'] === 'Active'
                            ? 'border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950'
                            : 'border-emerald-300 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950'
                        }`}
                      >
                        {hr['Active Status'] === 'Active' ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}

      {/* DROPDOWNS SECTION */}
      {activeSection === 'dropdowns' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-foreground">Dynamic Picklist Options (DROPDOWN LISTS)</h2>
            <button
              onClick={() => setIsAddOptionOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
            >
              <Plus className="h-3.5 w-3.5" /> Add Option
            </button>
          </div>

          <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden max-h-[65vh] overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-muted/50 border-b border-border font-semibold text-muted-foreground text-[10px] uppercase sticky top-0 bg-card">
                <tr>
                  <th className="p-3">List Name</th>
                  <th className="p-3">Option Value</th>
                  <th className="p-3">Parent Disposition</th>
                  <th className="p-3">Auto Call Status</th>
                  <th className="p-3">Type</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Toggle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {dropdowns.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-muted-foreground">
                      No dropdown options configured yet.
                    </td>
                  </tr>
                ) : (
                  dropdowns.map((opt, i) => (
                    <tr key={i} className="hover:bg-muted/40">
                    <td className="p-3 font-semibold text-foreground">{opt.List}</td>
                    <td className="p-3 font-bold text-primary">{opt.Option}</td>
                    <td className="p-3 text-muted-foreground">{opt['Parent Disposition'] || '-'}</td>
                    <td className="p-3 text-muted-foreground font-mono">{opt['Call Status'] || '-'}</td>
                    <td className="p-3">
                      {String(opt.System).toUpperCase() === 'TRUE' ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                          System
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 font-semibold">
                          Custom
                        </span>
                      )}
                    </td>
                    <td className="p-3">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          opt.Active === 'TRUE'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {opt.Active === 'TRUE' ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="p-3 text-right">
                      <button
                        onClick={() => handleToggleDropdown(opt)}
                        disabled={String(opt.System).toUpperCase() === 'TRUE' && opt.Active === 'TRUE'}
                        className="px-2 py-1 rounded text-[11px] font-medium border border-border hover:bg-muted disabled:opacity-30"
                      >
                        {opt.Active === 'TRUE' ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SYSTEM LOGS SECTION */}
      {activeSection === 'logs' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-foreground">Select Log:</span>
              <select
                value={selectedLogType}
                onChange={(e) => setSelectedLogType(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground outline-none"
              >
                <option value="AUDIT_LOG">Audit Log (Field Changes)</option>
                <option value="DUPLICATE_LOG">Duplicate Detection Log</option>
                <option value="SYNC_QUEUE">Sync Queue</option>
                <option value="CONFLICT_QUEUE">Conflict Queue</option>
              </select>
            </div>

            <button onClick={loadSectionData} className="p-2 rounded-lg border border-border hover:bg-muted">
              <RefreshCw className="h-4 w-4 text-muted-foreground" />
            </button>
          </div>

          <div className="rounded-xl border border-border bg-card shadow-sm overflow-auto max-h-[60vh]">
            {logs.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground text-xs">No records found in {selectedLogType}.</div>
            ) : (() => {
              const hiddenCols = new Set(['createdAt', 'Action Type', 'Source Spreadsheet', 'id']);
              const visibleHeaders = Object.keys(logs[0] || {})
                .filter((k) => !k.startsWith('_') && !k.startsWith('MOVED:') && !hiddenCols.has(k))
                .slice(0, 7);
              return (
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-muted/95 border-b border-border font-semibold text-muted-foreground text-[10px] uppercase sticky top-0 z-10">
                    <tr>
                      {visibleHeaders.map((h, idx) => (
                        <th
                          key={h}
                          className={`p-3 whitespace-nowrap ${idx === 0 ? 'sticky left-0 z-20 bg-muted/95' : ''}`}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {logs.map((row, i) => (
                      <tr key={row.id || i} className="hover:bg-muted/40 font-mono text-[11px]">
                        {visibleHeaders.map((h, idx) => {
                          let displayVal: string;
                          if (h === 'Timestamp') {
                            displayVal = formatDateTimeIST(row.Timestamp || row.createdAt);
                          } else if (h === 'Action') {
                            const act = String(row.Action || '').trim();
                            const actType = String(row['Action Type'] || '').trim();
                            displayVal = actType && actType !== act && !act.includes(actType)
                              ? `${act} (${actType})`
                              : act || actType || '-';
                          } else {
                            displayVal = String(row[h] ?? '-');
                          }
                          return (
                            <td
                              key={h}
                              title={displayVal}
                              className={`p-3 max-w-[220px] truncate whitespace-nowrap ${
                                idx === 0 ? 'sticky left-0 z-10 bg-card font-semibold' : ''
                              }`}
                            >
                              {displayVal}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            })()}
          </div>
          {selectedLogType === 'AUDIT_LOG' && hasMoreLogs && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={handleLoadMoreAudits}
                disabled={loadingMoreLogs}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingMoreLogs ? 'animate-spin' : ''}`} />
                {loadingMoreLogs ? 'Loading...' : 'Load Older Audits (Paginated)'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* CLOUD FIRESTORE DATABASE STATUS */}
      {activeSection === 'connection' && (() => {
        const configured = isFirebaseConfigured();
        const isLiveOk = configured && backendHealth.checked && backendHealth.connected && loadErrors.length === 0;
        const isDegraded = configured && (!backendHealth.checked || (backendHealth.connected && loadErrors.length > 0));
        return (
          <div className="space-y-6 max-w-3xl">
            <div className="p-5 rounded-2xl bg-card border border-border shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-foreground flex items-center gap-2">
                  <Database className="h-5 w-5 text-indigo-500" /> Cloud Firestore Connection Status
                </h2>
                <div className="flex items-center gap-2">
                  {!configured || (backendHealth.checked && !backendHealth.connected) ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
                      <span className="w-2 h-2 rounded-full bg-red-500"></span>
                      Disconnected
                    </span>
                  ) : isLiveOk ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                      Connected{backendHealth.latencyMs !== undefined ? ` (${backendHealth.latencyMs}ms)` : ''}
                    </span>
                  ) : isDegraded && backendHealth.checked ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                      <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                      Degraded ({loadErrors.length} alert{loadErrors.length === 1 ? '' : 's'})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-muted text-muted-foreground border border-border">
                      Checking...
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={handleExportFullBackup}
                    disabled={exportingBackup}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50"
                  >
                    {exportingBackup ? 'Exporting JSON...' : 'Export Full Backup (JSON)'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      loadSectionData();
                      onRefresh();
                    }}
                    disabled={loading}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border text-xs font-semibold hover:bg-muted disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    Test Connection
                  </button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                NovaPulse CRM communicates directly with Google Cloud Firestore with real-time synchronization and secure role-based access control.
              </p>

              {backendHealth.checked && !backendHealth.connected && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <strong>Connection Error:</strong> {backendHealth.error || 'Could not reach Cloud Firestore.'}
                  </div>
                </div>
              )}

              {loadErrors.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    Data Load Warnings / Collection Issues
                  </div>
                  <ul className="list-disc list-inside space-y-0.5">
                    {loadErrors.map((err, idx) => (
                      <li key={idx}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-muted/20 p-4 rounded-xl border border-border">
                <div>
                  <span className="text-muted-foreground">Firebase Project ID:</span>
                  <div className="font-mono font-bold text-foreground truncate mt-0.5">{firebaseConfig.projectId || 'Not configured'}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Auth Domain:</span>
                  <div className="font-mono font-bold text-foreground truncate mt-0.5">{firebaseConfig.authDomain || 'Not configured'}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Signed-In Administrator:</span>
                  <div className="font-mono font-bold text-primary truncate mt-0.5">{currentUser.email} ({currentUser.role})</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Loaded Records Snapshot:</span>
                  <div className="font-mono font-bold text-foreground mt-0.5">
                    {candidates.length} candidates • {hrs.length} HRs
                  </div>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-indigo-500/5 border border-indigo-500/15 text-xs text-muted-foreground flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
                <span>
                  All core collections (candidates, openings, clients, joinings, interviews, and audits) are managed directly through Cloud Firestore security rules. Legacy Google Apps Script Web App endpoints have been fully decommissioned.
                </span>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Add HR Modal */}
      {isAddHROpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Register New Recruiter"
          onClick={() => setIsAddHROpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4"
          >
            <h3 className="text-base font-bold text-foreground">Register New Recruiter (HR)</h3>
            <form onSubmit={handleAddHR} className="space-y-3 text-xs">
              <div>
                <label htmlFor="admin-hr-name" className="font-semibold block mb-1">HR Recruiter Name *</label>
                <input
                  id="admin-hr-name"
                  type="text"
                  required
                  placeholder="e.g. Priyanshu Sharma"
                  value={newHRName}
                  onChange={(e) => setNewHRName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                />
              </div>
              <div>
                <label htmlFor="admin-hr-email" className="font-semibold block mb-1">HR Google Email *</label>
                <input
                  id="admin-hr-email"
                  type="email"
                  required
                  placeholder="e.g. recruiter@novapulse.co.in"
                  value={newHREmail}
                  onChange={(e) => setNewHREmail(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                />
              </div>
              <div className="pt-3 border-t border-border flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsAddHROpen(false)}
                  className="px-4 py-2 rounded-lg border border-border font-semibold hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90"
                >
                  Register
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Option Modal */}
      {isAddOptionOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add Custom Dropdown Option"
          onClick={() => setIsAddOptionOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4"
          >
            <h3 className="text-base font-bold text-foreground">Add Custom Dropdown Option</h3>
            <form onSubmit={handleAddDropdownOption} className="space-y-3 text-xs">
              <div>
                <label htmlFor="admin-opt-list" className="font-semibold block mb-1">Target List</label>
                <select
                  id="admin-opt-list"
                  value={newOptionList}
                  onChange={(e) => setNewOptionList(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                >
                  <option value="Industry">Industry</option>
                  <option value="Calling Disposition">Calling Disposition</option>
                  <option value="Sub-Disposition">Sub-Disposition</option>
                  <option value="Interview Status">Interview Status</option>
                  <option value="Selection Status">Selection Status</option>
                  <option value="Joining Status">Joining Status</option>
                </select>
              </div>
              <div>
                <label htmlFor="admin-opt-value" className="font-semibold block mb-1">Option Value *</label>
                <input
                  id="admin-opt-value"
                  type="text"
                  required
                  placeholder="e.g. FinTech / Payments"
                  value={newOptionValue}
                  onChange={(e) => setNewOptionValue(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                />
              </div>
              {newOptionList === 'Sub-Disposition' && (
                <>
                  <div>
                    <label htmlFor="admin-opt-parent" className="font-semibold block mb-1">Parent Disposition</label>
                    <input
                      id="admin-opt-parent"
                      type="text"
                      placeholder="e.g. Not Interested"
                      value={newParentDisp}
                      onChange={(e) => setNewParentDisp(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-opt-callstatus" className="font-semibold block mb-1">Auto Call Status</label>
                    <input
                      id="admin-opt-callstatus"
                      type="text"
                      placeholder="e.g. Salary Issue"
                      value={newCallStatus}
                      onChange={(e) => setNewCallStatus(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                </>
              )}
              <div className="pt-3 border-t border-border flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsAddOptionOpen(false)}
                  className="px-4 py-2 rounded-lg border border-border font-semibold hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90"
                >
                  Add Option
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
