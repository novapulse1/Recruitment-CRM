import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { DashboardView } from './components/DashboardView';
import { CandidatesView } from './components/CandidatesView';
import { CandidateDrawer } from './components/CandidateDrawer';
import { AddCandidateModal } from './components/AddCandidateModal';
import { OpeningsView } from './components/OpeningsView';
import { ClientsView } from './components/ClientsView';
import { InterviewsView } from './components/InterviewsView';
import { ReportsView } from './components/ReportsView';
import { LeadApprovalsView } from './components/LeadApprovalsView';
import { JoiningsBillingView } from './components/JoiningsBillingView';
import { AdminSettingsView } from './components/AdminSettingsView';
import { RBACManagementView } from './components/RBACManagementView';
import { AccessDenied } from './components/AccessDenied';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { LoginPage } from './components/LoginPage';
import { ForceChangePasswordView } from './components/ForceChangePasswordView';
import { InactivityWarningModal } from './components/InactivityWarningModal';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { FirebaseConfigMissing } from './components/FirebaseConfigMissing';
import { ErrorBoundary } from './components/ErrorBoundary';
import { isFirebaseConfigured } from './services/firebase';
import { api } from './services/api';
import { can, canAccessModule } from './services/permissions';
import {
  buildNormalizedInterviews,
  computeDashboardMetricsFromCollections,
  isTestCandidate
} from './utils/crmMetrics';
import type {
  Candidate,
  Opening,
  Client,
  InterviewItem,
  LeadItem,
  JoiningRecord,
  HRRecord,
  DropdownOption,
  RBACUser,
  User
} from './types';

export const App: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User>(api.getCurrentUser());
  const [activeTab, setActiveTab] = useState<string>(() => {
    const user = api.getCurrentUser();
    if (user.role === 'FINANCE') return 'joinings';
    const path = window.location.pathname.replace(/^\/+/, '').split('/')[0];
    const validTabs = ['dashboard', 'candidates', 'openings', 'clients', 'interviews', 'reports', 'leads', 'joinings', 'admin', 'rbac'];
    if (validTabs.includes(path)) return path;
    const sp = new URLSearchParams(window.location.search);
    const tabParam = sp.get('tab');
    if (tabParam && validTabs.includes(tabParam)) return tabParam;
    return 'dashboard';
  });

  const handleNavigate = (tab: string, queryParams?: Record<string, string>) => {
    let url = `/${tab}`;
    if (queryParams && Object.keys(queryParams).length > 0) {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(queryParams)) {
        if (v !== undefined && v !== null && v !== '') {
          sp.set(k, v);
        }
      }
      const qs = sp.toString();
      if (qs) {
        url += `?${qs}`;
      }
    }
    window.history.pushState(null, '', url);
    setActiveTab(tab);
  };

  const handleTabChange = (newTab: string) => {
    handleNavigate(newTab);
  };

  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname.replace(/^\/+/, '').split('/')[0];
      const validTabs = ['dashboard', 'candidates', 'openings', 'clients', 'interviews', 'reports', 'leads', 'joinings', 'admin', 'rbac'];
      if (validTabs.includes(path)) {
        setActiveTab(path);
      } else {
        const sp = new URLSearchParams(window.location.search);
        const tabParam = sp.get('tab');
        if (tabParam && validTabs.includes(tabParam)) {
          setActiveTab(tabParam);
        }
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    return localStorage.getItem('novapulse_theme') === 'dark' ||
      (!localStorage.getItem('novapulse_theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);
  });

  // Data states
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [openings, setOpenings] = useState<Opening[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [interviews, setInterviews] = useState<InterviewItem[]>([]);
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [joinings, setJoinings] = useState<JoiningRecord[]>([]);
  const [hrs, setHrs] = useState<HRRecord[]>([]);
  const [rbacUsers, setRbacUsers] = useState<RBACUser[]>([]);
  const [dropdowns, setDropdowns] = useState<Record<string, DropdownOption[]>>({});
  const [loading, setLoading] = useState(false);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const inFlightLoadRef = useRef(false);
  const loadedUserKeyRef = useRef<string>('');

  // Modals & Drawers
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [lineUpInitialData, setLineUpInitialData] = useState<Partial<Candidate> | undefined>(undefined);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsubscribe = api.onAuthStateChanged((user) => {
      setCurrentUser(user);
    });
    return () => unsubscribe();
  }, []);

  // Apply dark mode class to html
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('novapulse_theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('novapulse_theme', 'light');
    }
  }, [darkMode]);

  // Keyboard shortcut Ctrl+K / Cmd+K for global search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (can(currentUser, 'candidates.view')) {
          setIsSearchModalOpen((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentUser]);

  const loadAllData = useCallback(
    async (force: boolean = false) => {
      if (!currentUser.authenticated) {
        setLoading(false);
        return;
      }
      const userKey = `${currentUser.email}|${currentUser.role}`;
      if (!force && (inFlightLoadRef.current || loadedUserKeyRef.current === userKey)) {
        return;
      }

      inFlightLoadRef.current = true;
      setLoading(true);
      setLoadErrors([]);

      try {
        const tasks = [
          { label: 'Dropdowns', promise: api.getBootstrap() },
          {
            label: 'Candidates',
            promise: can(currentUser, 'candidates.view')
              ? api.getCandidates()
              : Promise.resolve({ candidates: [] as Candidate[] })
          },
          {
            label: 'Openings',
            promise: can(currentUser, 'openings.view')
              ? api.getOpenings()
              : Promise.resolve({ openings: [] as Opening[] })
          },
          {
            label: 'Clients',
            promise: can(currentUser, 'clients.view')
              ? api.getClients()
              : Promise.resolve({ clients: [] as Client[] })
          },
          {
            label: 'Interviews',
            promise: can(currentUser, 'interviews.view')
              ? api.getInterviews()
              : Promise.resolve({ interviews: [] as InterviewItem[] })
          },
          {
            label: 'Leads',
            promise: can(currentUser, 'leads.view')
              ? api.getLeads()
              : Promise.resolve({ leads: [] as LeadItem[] })
          },
          {
            label: 'Joinings & Billing',
            promise:
              can(currentUser, 'joinings.view') || can(currentUser, 'billing.view')
                ? api.getJoinings()
                : Promise.resolve({ joinings: [] as JoiningRecord[] })
          },
          {
            label: 'HR Registry',
            promise:
              can(currentUser, 'hr_registry.manage') || can(currentUser, 'candidates.view') || can(currentUser, 'reports.view')
                ? api.getHRs()
                : Promise.resolve({ hrs: [] as HRRecord[] })
          },
          {
            label: 'RBAC Users',
            promise:
              can(currentUser, 'rbac.manage') || can(currentUser, 'reports.view') || can(currentUser, 'candidates.view')
                ? api.getRBAC()
                : Promise.resolve({ users: [] as RBACUser[] })
          }
        ];

        const results = await Promise.allSettled(tasks.map((t) => t.promise));
        const errors: string[] = [];

        results.forEach((res, idx) => {
          if (res.status === 'rejected') {
            const msg = res.reason?.message || 'Permission or network error';
            console.error(`[NovaPulse] Failed to load ${tasks[idx].label}:`, res.reason);
            errors.push(`${tasks[idx].label}: ${msg}`);
          }
        });

        const loadedCandidates =
          results[1].status === 'fulfilled' ? (((results[1].value as any)?.candidates as Candidate[]) || []) : [];
        const loadedOpenings =
          results[2].status === 'fulfilled' ? (((results[2].value as any)?.openings as Opening[]) || []) : [];
        const loadedClients =
          results[3].status === 'fulfilled' ? (((results[3].value as any)?.clients as Client[]) || []) : [];
        const loadedInterviews =
          results[4].status === 'fulfilled' ? (((results[4].value as any)?.interviews as InterviewItem[]) || []) : [];
        const loadedLeads =
          results[5].status === 'fulfilled' ? (((results[5].value as any)?.leads as LeadItem[]) || []) : [];
        const loadedJoinings =
          results[6].status === 'fulfilled' ? (((results[6].value as any)?.joinings as JoiningRecord[]) || []) : [];
        const loadedHrs =
          results[7].status === 'fulfilled' ? (((results[7].value as any)?.hrs as HRRecord[]) || []) : [];
        const loadedRbacUsers =
          results[8].status === 'fulfilled' ? (((results[8].value as any)?.users as RBACUser[]) || []) : [];

        if (results[0].status === 'fulfilled' && (results[0].value as any)?.dropdowns) {
          setDropdowns((results[0].value as any).dropdowns);
        }
        if (results[1].status === 'fulfilled') setCandidates(loadedCandidates);
        if (results[2].status === 'fulfilled') setOpenings(loadedOpenings);
        if (results[3].status === 'fulfilled') setClients(loadedClients);
        if (results[4].status === 'fulfilled') setInterviews(loadedInterviews);
        if (results[5].status === 'fulfilled') setLeads(loadedLeads);
        if (results[6].status === 'fulfilled') setJoinings(loadedJoinings);
        if (results[7].status === 'fulfilled') setHrs(loadedHrs);
        if (results[8].status === 'fulfilled') setRbacUsers(loadedRbacUsers);

        // Detect collections that returned 0 records even though related CRM records reference them
        const totalHrAssigned = loadedHrs.reduce(
          (sum, h) => sum + (parseInt(String(h?.['Assigned Candidate Count'] || '0'), 10) || 0),
          0
        );
        if (
          can(currentUser, 'candidates.view') &&
          results[1].status === 'fulfilled' &&
          loadedCandidates.length === 0 &&
          (loadedInterviews.length > 0 || loadedJoinings.length > 0 || totalHrAssigned > 0)
        ) {
          errors.push(
            `Candidates: Cloud Firestore returned 0 documents (${loadedInterviews.length} interviews, ${loadedJoinings.length} joinings, and ${totalHrAssigned} HR-assigned candidates reference existing data). Verify the "candidates" collection in Firebase Console.`
          );
        }
        if (
          can(currentUser, 'clients.view') &&
          results[3].status === 'fulfilled' &&
          loadedClients.length === 0 &&
          (loadedOpenings.length > 0 || loadedJoinings.length > 0)
        ) {
          errors.push(
            `Clients: Cloud Firestore returned 0 documents even though ${loadedOpenings.length} openings and ${loadedJoinings.length} joinings exist.`
          );
        }

        if (errors.length > 0) {
          setLoadErrors(errors);
        } else {
          loadedUserKeyRef.current = userKey;
        }
      } catch (e: any) {
        console.error('Failed to load CRM data:', e);
        setLoadErrors([e?.message || 'Failed to load CRM data from Cloud Firestore.']);
      } finally {
        inFlightLoadRef.current = false;
        setLoading(false);
      }
    },
    [currentUser]
  );

  // Load CRM data only when authenticated
  useEffect(() => {
    if (currentUser.authenticated) {
      loadAllData(false);
    } else {
      loadedUserKeyRef.current = '';
      setCandidates([]);
      setOpenings([]);
      setClients([]);
      setInterviews([]);
      setLeads([]);
      setJoinings([]);
      setHrs([]);
      setRbacUsers([]);
      setLoadErrors([]);
    }
  }, [currentUser, loadAllData]);

  // Single centralized metrics calculation shared across views (eliminates duplicate Firestore reads)
  const dashboardMetrics = useMemo(() => {
    if (!currentUser.authenticated || currentUser.role === 'FINANCE') return null;
    return computeDashboardMetricsFromCollections(candidates, interviews, joinings, clients, hrs, rbacUsers);
  }, [currentUser.authenticated, currentUser.role, candidates, interviews, joinings, clients, hrs, rbacUsers]);

  const normalizedInterviewsForBadge = useMemo(
    () => buildNormalizedInterviews(interviews, candidates),
    [interviews, candidates]
  );

  const activeCandidatesCount = useMemo(
    () => candidates.filter((c) => !isTestCandidate(c)).length,
    [candidates]
  );

  const handleSwitchUser = async (email: string) => {
    try {
      const user = await api.loginWithEmail(email);
      setCurrentUser(user);
      // Auto-switch to permitted tab
      if (user.role === 'FINANCE') {
        setActiveTab('joinings');
      } else if (!canAccessModule(user, activeTab)) {
        setActiveTab('dashboard');
      }
    } catch (err: any) {
      alert('Login error: ' + err.message);
    }
  };

  const handleLineUpCandidate = (op: Opening) => {
    const matchedClient = clients.find(
      (c) =>
        (op.clientId && c.clientId === op.clientId) ||
        String(c.clientName || '').trim().toLowerCase() === String(op['Client Name'] || '').trim().toLowerCase()
    );
    setLineUpInitialData({
      'Client Name': matchedClient?.clientName || op['Client Name'],
      clientId: op.clientId || matchedClient?.clientId || '',
      'Designation Applied': op['Position / Role'],
      'Current Location': '',
      'Pipeline Stage': 'Interview Scheduled'
    });
    setIsAddModalOpen(true);
  };

  const handleCandidateUpdated = (updated: Candidate) => {
    setCandidates((prev) =>
      prev.map((c) => (c['Candidate ID'] === updated['Candidate ID'] ? updated : c))
    );
  };

  const handleLoginSuccess = (user: User) => {
    setCurrentUser(user);
    if (user.role === 'FINANCE') {
      setActiveTab('joinings');
    } else {
      setActiveTab('dashboard');
    }
  };

  const handlePasswordChanged = (updatedUser: User) => {
    setCurrentUser(updatedUser);
  };

  const handleLogout = () => {
    api.logout();
    setCurrentUser(api.getCurrentUser());
  };

  // Configuration Guard: Firebase credentials missing -> render FirebaseConfigMissing
  if (!isFirebaseConfigured()) {
    return <FirebaseConfigMissing />;
  }

  // Auth Guard: Unauthenticated user -> render LoginPage
  if (!currentUser.authenticated) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  // Auth Guard: Temporary password must be changed first
  if (currentUser.must_change_password) {
    return (
      <ForceChangePasswordView
        user={currentUser}
        onPasswordChanged={handlePasswordChanged}
      />
    );
  }

  const isCurrentTabAllowed = canAccessModule(currentUser, activeTab);

  return (
    <div className="flex h-screen w-full overflow-hidden bg-background text-foreground font-sans transition-colors duration-150">
      {/* Left Sidebar */}
      <Sidebar
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        currentUser={currentUser}
        onSwitchUser={handleSwitchUser}
        onOpenSearch={() => setIsSearchModalOpen(true)}
        onOpenChangePassword={() => setIsChangePasswordOpen(true)}
        onLogout={handleLogout}
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        counts={{
          candidates: activeCandidatesCount,
          openings: openings.filter((o) => String(o.Status || '').toLowerCase() === 'open').length,
          clients: clients.length,
          pendingLeads: leads.filter((l) => (l.Status || 'Pending') === 'Pending').length,
          interviewsToday: normalizedInterviewsForBadge.filter((i) => i.timeBucket === 'Today' || i.isOverdue).length
        }}
        mobileOpen={mobileOpen}
        setMobileOpen={setMobileOpen}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden">
        {/* Top Header */}
        <Header
          activeTab={activeTab}
          currentUser={currentUser}
          onOpenMobileSidebar={() => setMobileOpen(true)}
          onOpenSearch={() => setIsSearchModalOpen(true)}
          onOpenAddModal={() => {
            setLineUpInitialData(undefined);
            setIsAddModalOpen(true);
          }}
          onRefresh={() => loadAllData(true)}
        />

        {/* View Content Body */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 scrollbar-thin">
          <div className="max-w-7xl mx-auto w-full space-y-4">
            {loadErrors.length > 0 && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-800 dark:text-red-200 text-xs flex items-start justify-between gap-3 shadow-sm"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Cloud Firestore Data Load Error</div>
                    <ul className="mt-1 list-disc list-inside space-y-0.5">
                      {loadErrors.map((err, idx) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => loadAllData(true)}
                    disabled={loading}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
                  >
                    <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                    Retry
                  </button>
                  <button
                    type="button"
                    aria-label="Dismiss data load errors"
                    onClick={() => setLoadErrors([])}
                    className="p-1 rounded hover:bg-red-200/50 dark:hover:bg-red-900/50"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {!isCurrentTabAllowed ? (
              <AccessDenied
                user={currentUser}
                moduleName={activeTab.toUpperCase()}
                onGoToAllowed={() => handleNavigate(currentUser.role === 'FINANCE' ? 'joinings' : 'dashboard')}
                onSwitchPersona={handleSwitchUser}
              />
            ) : (
              <ErrorBoundary
                key={activeTab}
                resetKey={activeTab}
                pageName={activeTab.toUpperCase()}
                fallbackTitle={`Error Loading ${activeTab.toUpperCase()}`}
              >
                {activeTab === 'dashboard' && (
                  <DashboardView
                    metrics={dashboardMetrics}
                    currentUser={currentUser}
                    candidates={candidates}
                    interviews={interviews}
                    joinings={joinings}
                    clients={clients}
                    hrs={hrs}
                    users={rbacUsers}
                    onRefresh={() => loadAllData(true)}
                    onSelectCandidate={(id) => setSelectedCandidateId(id)}
                    onNavigate={handleNavigate}
                  />
                )}

                {activeTab === 'candidates' && (
                  <CandidatesView
                    candidates={candidates}
                    currentUser={currentUser}
                    dropdowns={dropdowns}
                    clients={clients}
                    openings={openings}
                    hrs={hrs}
                    users={rbacUsers}
                    onSelectCandidate={(id) => setSelectedCandidateId(id)}
                    onOpenAddModal={() => {
                      setLineUpInitialData(undefined);
                      setIsAddModalOpen(true);
                    }}
                    onRefresh={() => loadAllData(true)}
                    onCandidateUpdated={handleCandidateUpdated}
                  />
                )}

                {activeTab === 'openings' && (
                  <OpeningsView
                    openings={openings}
                    clients={clients}
                    currentUser={currentUser}
                    onLineUpCandidate={handleLineUpCandidate}
                    onRefresh={() => loadAllData(true)}
                  />
                )}

                {activeTab === 'clients' && (
                  <ClientsView
                    clients={clients}
                    openings={openings}
                    candidates={candidates}
                    joinings={joinings}
                    currentUser={currentUser}
                    onRefresh={() => loadAllData(true)}
                  />
                )}

                {activeTab === 'interviews' && (
                  <InterviewsView
                    interviews={interviews}
                    candidates={candidates}
                    currentUser={currentUser}
                    onSelectCandidate={(id) => setSelectedCandidateId(id)}
                    onRefresh={() => loadAllData(true)}
                  />
                )}

                {activeTab === 'reports' && (
                  <ReportsView
                    candidates={candidates}
                    clients={clients}
                    openings={openings}
                    joinings={joinings}
                    interviews={interviews}
                    hrs={hrs}
                    users={rbacUsers}
                    currentUser={currentUser}
                  />
                )}

                {activeTab === 'leads' && (
                  <LeadApprovalsView
                    leads={leads}
                    hrs={hrs}
                    currentUser={currentUser}
                    onRefresh={() => loadAllData(true)}
                  />
                )}

                {activeTab === 'joinings' && (
                  <JoiningsBillingView
                    joinings={joinings}
                    clients={clients}
                    currentUser={currentUser}
                    onSelectCandidate={(id) => setSelectedCandidateId(id)}
                    onRefresh={() => loadAllData(true)}
                  />
                )}

                {activeTab === 'admin' && (
                  <AdminSettingsView
                    currentUser={currentUser}
                    candidates={candidates}
                    initialHrs={hrs}
                    loadErrors={loadErrors}
                    onRefresh={() => loadAllData(true)}
                  />
                )}

                {activeTab === 'rbac' && (
                  <RBACManagementView
                    currentUser={currentUser}
                  />
                )}
              </ErrorBoundary>
            )}
          </div>
        </main>
      </div>

      {/* Candidate Profile Drawer */}
      <CandidateDrawer
        candidateId={selectedCandidateId}
        onClose={() => setSelectedCandidateId(null)}
        currentUser={currentUser}
        dropdowns={dropdowns}
        clients={clients}
        openings={openings}
        onCandidateUpdated={handleCandidateUpdated}
      />

      {/* Add Candidate Modal */}
      <AddCandidateModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        currentUser={currentUser}
        candidates={candidates}
        dropdowns={dropdowns}
        clients={clients}
        openings={openings}
        initialData={lineUpInitialData}
        onCandidateAdded={() => loadAllData(true)}
      />

      {/* Global Search Modal */}
      <GlobalSearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        candidates={candidates}
        onSelectCandidate={(id) => setSelectedCandidateId(id)}
      />

      {/* 30-Minute Inactivity Warning & Auto-Logout Modal */}
      <InactivityWarningModal onLogout={handleLogout} />

      {/* Self-Service Change Password Modal */}
      <ChangePasswordModal
        isOpen={isChangePasswordOpen}
        onClose={() => setIsChangePasswordOpen(false)}
        onSuccess={() => setCurrentUser(api.getCurrentUser())}
      />
    </div>
  );
};

export default App;
