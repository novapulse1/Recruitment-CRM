import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  Phone,
  MessageCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Building,
  User,
  History,
  AlertTriangle,
  Save,
  Lock,
  ExternalLink,
  Tag,
  Mail,
  MapPin,
  Briefcase,
  IndianRupee,
  RefreshCw
} from 'lucide-react';
import type { Candidate, Client, DropdownOption, HRRecord, Opening, RBACUser, User as AuthUser, AuditLogEntry } from '../types';
import {
  PIPELINE_STAGES,
  DEFAULT_CALLING_DISPOSITIONS,
  DEFAULT_SUB_DISPOSITIONS,
  DEFAULT_INTERVIEW_STATUSES,
  CONNECT_STATUS_OPTIONS
} from '../config';
import { api } from '../services/api';
import {
  formatDateTimeIST,
  isValidEmail,
  isValidIndianMobile,
  normalizeConnectStatus,
  normalizePhoneNumber,
  validateInterviewSchedulingFields
} from '../utils/formatters';
import { findCandidateDuplicateMatch } from '../utils/candidateKeys';
import { applyCandidateSaveRules } from '../utils/dispositionRules';
import { DateInputIN } from './DateInputIN';
import { getAssignableRecruiters, resolveRecruiterByNameOrEmail } from '../utils/crmMetrics';

interface CandidateDrawerProps {
  candidateId: string | null;
  onClose: () => void;
  currentUser: AuthUser;
  dropdowns: Record<string, DropdownOption[]>;
  candidates?: Candidate[];
  clients?: Client[];
  openings?: Opening[];
  hrs?: HRRecord[];
  users?: RBACUser[];
  onCandidateUpdated: (updated: Candidate) => void;
  onSelectCandidate?: (candidateId: string) => void;
}

export const CandidateDrawer: React.FC<CandidateDrawerProps> = ({
  candidateId,
  onClose,
  currentUser,
  dropdowns = {},
  candidates = [],
  clients = [],
  openings = [],
  hrs = [],
  users = [],
  onCandidateUpdated,
  onSelectCandidate
}) => {
  // All hooks MUST be declared at the top level unconditionally (Rules of Hooks)
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [formData, setFormData] = useState<Partial<Candidate>>({});
  const [audits, setAudits] = useState<AuditLogEntry[]>([]);
  const [interviews, setInterviews] = useState<any[]>([]);
  const [reschedule, setReschedule] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [softDeleting, setSoftDeleting] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'details' | 'calling' | 'interview' | 'timeline'>('calling');
  const [callError, setCallError] = useState<string | null>(null);
  const lastCallAttemptRef = useRef<{ id: string; at: number } | null>(null);

  useEffect(() => {
    if (!candidateId) {
      setCandidate(null);
      setFormData({});
      return;
    }
    loadCandidateData(candidateId);
  }, [candidateId]);

  // Keyboard Escape listener and scroll lock
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    if (candidateId) {
      window.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'unset';
    };
  }, [candidateId, onClose]);

  const callingDispositions: { Option: string }[] = useMemo(() => {
    const fromApi = dropdowns?.['Calling Disposition'];
    if (fromApi && fromApi.length > 0) {
      const cleaned = fromApi.filter((d) => d.Option !== 'Interview Schedule');
      if (!cleaned.some((d) => d.Option === 'Not Called')) {
        return [{ Option: 'Not Called' }, ...cleaned];
      }
      return cleaned;
    }
    return DEFAULT_CALLING_DISPOSITIONS.map((opt) => ({ Option: opt }));
  }, [dropdowns]);

  const activeCallingDisp = formData.callingDisposition || 'Not Called';
  const filteredSubDispositions: { Option: string }[] = useMemo(() => {
    if (!activeCallingDisp || activeCallingDisp === 'Not Called') return [];

    if (activeCallingDisp === 'Interested') {
      return [
        { Option: 'Interested' },
        { Option: 'Interview Schedule' }
      ];
    }

    if (activeCallingDisp === 'Not Interested') {
      const existing = (dropdowns?.['Sub-Disposition'] || [])
        .filter((s) => s['Parent Disposition'] === 'Not Interested')
        .map((s) => s.Option);
      const combined = Array.from(new Set(['Salary Issue', 'Location Issue', 'Not Interested', 'Working', 'Other', ...existing]));
      return combined.map((opt) => ({ Option: opt }));
    }

    const fromApi = (dropdowns?.['Sub-Disposition'] || []).filter((s) => s['Parent Disposition'] === activeCallingDisp);
    if (fromApi.length > 0) return fromApi;

    return DEFAULT_SUB_DISPOSITIONS
      .filter((s) => s.parentDisposition === activeCallingDisp)
      .map((s) => ({ Option: s.option }));
  }, [dropdowns, activeCallingDisp]);

  const interviewStatuses: { Option: string }[] = useMemo(() => {
    const fromApi = dropdowns?.['Interview Status'];
    if (fromApi && fromApi.length > 0) {
      const filtered = fromApi.map((i) => i.Option).filter(Boolean);
      if (!filtered.includes('Other')) filtered.push('Other');
      return filtered.map((opt) => ({ Option: opt }));
    }
    return DEFAULT_INTERVIEW_STATUSES.map((opt) => ({ Option: opt }));
  }, [dropdowns]);

  const loadCandidateData = async (id: string) => {
    try {
      setLoading(true);
      setConflictError(null);
      const res = await api.getCandidate(id);
      setCandidate(res?.candidate || null);
      setFormData(res?.candidate || {});
      setAudits(res?.audits || []);
      setInterviews(res?.interviews || []);
      setReschedule(null);
    } catch (e: any) {
      setConflictError('Failed to load candidate: ' + (e?.message || 'Unknown error'));
    } finally {
      setLoading(false);
    }
  };

  const isHR = currentUser.role === 'HR_RECRUITER' || currentUser.role === 'HR';
  const isManager = currentUser.role === 'RECRUITMENT_MANAGER';
  const isOwnerHR = candidate && String(candidate.hrEmail || '').toLowerCase() === currentUser.email.toLowerCase();
  const isTeamHR = candidate && (currentUser.teamRecruiterEmails || []).includes(String(candidate.hrEmail || '').toLowerCase());
  const canEdit = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN' || (isHR && isOwnerHR) || (isManager && (isTeamHR || isOwnerHR));

  const hrAllowedFields = [
    'designation', 'currentLocation', 'experience', 'currentSalary',
    'expectedSalary', 'noticePeriod', 'source', 'clientName', 'industry',
    'callingDisposition', 'subDisposition', 'interviewStatus', 'interviewDate',
    'selectionStatus', 'joiningStatus', 'joiningDate', 'remarks', 'pipelineStage'
  ];

  const isFieldEditable = (fieldName: string) => {
    if (!canEdit) return false;
    if (currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN') return true;
    return hrAllowedFields.includes(fieldName);
  };

  const editDuplicateMatch = useMemo(() => {
    if (!candidate) return null;
    const mobile = formData.mobile !== undefined ? formData.mobile : candidate.mobile;
    const altMobile = formData.alternateMobile !== undefined ? formData.alternateMobile : candidate.alternateMobile;
    const email = formData.email !== undefined ? formData.email : candidate.email;
    return findCandidateDuplicateMatch({
      candidateIdToIgnore: candidate.candidateId,
      mobile,
      altMobile,
      email,
      existingCandidates: candidates
    });
  }, [candidate, formData, candidates]);

  const rulePreview = useMemo(() => {
    if (!candidate) return null;
    const diffPatch: Partial<Candidate> = {};
    for (const k of Object.keys(formData) as Array<keyof Candidate>) {
      if (formData[k] !== undefined && formData[k] !== candidate[k] && !String(k).startsWith('_')) {
        (diffPatch as any)[k] = formData[k];
      }
    }
    if (Object.keys(diffPatch).length === 0) return null;
    return applyCandidateSaveRules({ existing: candidate, incomingPatch: diffPatch });
  }, [candidate, formData]);

  const handleFieldChange = (field: keyof Candidate, value: string) => {
    setConflictError(null);
    setFormData((prev) => {
      let sanitizedValue = value;
      if (field === 'mobile' || field === 'alternateMobile') {
        sanitizedValue = value.replace(/\D/g, '').slice(0, 10);
      }

      const next: Partial<Candidate> = { ...prev, [field]: sanitizedValue };

      if (field === 'assignedHR') {
        if (!sanitizedValue) {
          next.hrEmail = '';
          delete next.hrUid;
        } else {
          const resolved = resolveRecruiterByNameOrEmail(sanitizedValue, hrs, users);
          if (resolved) {
            next.assignedHR = resolved.hrName;
            next.hrEmail = resolved.hrEmail;
            if (resolved.uid) next.hrUid = resolved.uid;
            else delete next.hrUid;
          }
        }
      }

      if (field === 'clientName') {
        const matchedClient = clients.find((c) => c.clientName === sanitizedValue);
        if (matchedClient) {
          next.clientId = matchedClient.clientId;
        }
      }

      return next;
    });
  };

  const canSoftDelete =
    currentUser.role === 'SUPER_ADMIN' ||
    currentUser.role === 'ADMIN' ||
    currentUser.role === 'RECRUITMENT_MANAGER';

  const handleSoftDelete = async () => {
    if (!candidate || !canSoftDelete || softDeleting) return;
    if (
      !confirm(
        `Soft-delete ${candidate.candidateName} (${candidate.candidateId})?\n\nThe record will be marked Deleted, hidden from active lists & dashboard metrics, and preserved safely in Firestore.`
      )
    ) {
      return;
    }
    try {
      setSoftDeleting(true);
      const res = await api.softDeleteCandidate(candidate.candidateId);
      onCandidateUpdated(res.candidate);
      onClose();
    } catch (err: any) {
      setConflictError('Failed to soft-delete candidate: ' + (err?.message || 'Unknown error'));
    } finally {
      setSoftDeleting(false);
    }
  };

  const handleSave = async () => {
    if (!candidate) return;
    try {
      setSaving(true);
      setConflictError(null);

      const nextMobileRaw = formData.mobile !== undefined ? formData.mobile : candidate.mobile;
      const nextAltRaw = formData.alternateMobile !== undefined ? formData.alternateMobile : candidate.alternateMobile;
      const nextEmailRaw = formData.email !== undefined ? formData.email : candidate.email;

      const cleanMobile = normalizePhoneNumber(nextMobileRaw);
      if (formData.mobile !== undefined && !isValidIndianMobile(cleanMobile)) {
        setConflictError('Mobile Number must be a valid 10-digit Indian mobile starting with 6, 7, 8, or 9.');
        setSaving(false);
        return;
      }

      const cleanAlt = String(nextAltRaw || '').trim() ? normalizePhoneNumber(nextAltRaw) : '';
      if (formData.alternateMobile !== undefined && String(nextAltRaw || '').trim() && !isValidIndianMobile(cleanAlt)) {
        setConflictError('Alternate Mobile must be a valid 10-digit Indian mobile starting with 6, 7, 8, or 9.');
        setSaving(false);
        return;
      }

      const cleanEmail = String(nextEmailRaw || '').trim().toLowerCase();
      if (formData.email !== undefined && cleanEmail && cleanEmail !== '-' && !isValidEmail(cleanEmail)) {
        setConflictError(`Invalid Email ID "${nextEmailRaw}".`);
        setSaving(false);
        return;
      }

      if (editDuplicateMatch) {
        await api.logDuplicateAttempt({
          incomingCandidateId: candidate.candidateId,
          incomingName: String(formData.candidateName || candidate.candidateName || ''),
          matchedCandidateId: editDuplicateMatch.matchedCandidateId,
          matchedCandidateName: editDuplicateMatch.matchedCandidateName,
          matchedOwnerHr: editDuplicateMatch.matchedOwnerHr,
          matchType: editDuplicateMatch.matchField,
          matchedValue: editDuplicateMatch.matchedValue,
          actionSource: 'EDIT_CANDIDATE',
          notes: editDuplicateMatch.errorMessage
        });
        setConflictError(editDuplicateMatch.errorMessage);
        setSaving(false);
        return;
      }

      const targetStage = formData.pipelineStage || candidate.pipelineStage;
      const targetSubDisp = formData.subDisposition !== undefined ? formData.subDisposition : candidate.subDisposition;
      const interviewDate = formData.interviewDate !== undefined ? formData.interviewDate : candidate.interviewDate;
      const targetClient = String(formData.clientName !== undefined ? formData.clientName : candidate.clientName || '').trim();
      const targetHR = String(formData.assignedHR !== undefined ? formData.assignedHR : candidate.assignedHR || '').trim();
      const targetRole = String(formData.designation !== undefined ? formData.designation : candidate.designation || '').trim();

      if (targetStage === 'Interview Scheduled' || targetSubDisp === 'Interview Schedule') {
        const ivCheck = validateInterviewSchedulingFields({
          clientName: targetClient,
          assignedHR: targetHR,
          designation: targetRole,
          interviewDate,
          requireDate: true
        });
        if (!ivCheck.valid) {
          setConflictError(ivCheck.error || 'Please complete all required interview scheduling fields.');
          setSaving(false);
          return;
        }
      }

      const patch: Partial<Candidate> = {};
      for (const k of Object.keys(formData) as Array<keyof Candidate>) {
        if (formData[k] !== undefined && formData[k] !== candidate[k] && !String(k).startsWith('_')) {
          (patch as any)[k] = formData[k];
        }
      }

      if (patch.assignedHR) {
        const resolved = resolveRecruiterByNameOrEmail(String(patch.assignedHR), hrs, users);
        if (!resolved || !resolved.hrEmail) {
          setConflictError(`Cannot save Assigned HR "${patch.assignedHR}": recruiter email could not be resolved.`);
          setSaving(false);
          return;
        }
        patch.assignedHR = resolved.hrName;
        patch.hrEmail = resolved.hrEmail;
        if (resolved.uid) patch.hrUid = resolved.uid;
      }

      if (Object.keys(patch).length === 0) {
        setSuccessToast('No changes detected.');
        setTimeout(() => setSuccessToast(null), 2500);
        setSaving(false);
        return;
      }

      const res = await api.updateCandidate(candidate.candidateId, patch);
      setSuccessToast('Changes saved successfully!');
      setTimeout(() => setSuccessToast(null), 3000);

      await loadCandidateData(candidate.candidateId);
      const updated = res.updatedCandidate || res.candidate;
      if (updated) {
        onCandidateUpdated(updated);
      }
    } catch (err: any) {
      if (err.statusCode === 409 || err.message?.includes('someone else')) {
        setConflictError('This record was updated by someone else — reload to get the latest version.');
      } else {
        setConflictError(err?.message || 'Error saving candidate');
      }
    } finally {
      setSaving(false);
    }
  };

  // Section 2: Click-to-call via Microsoft Phone Link with full international format and audit log
  const handleInitiateCall = async () => {
    try {
      setCallError(null);
      const rawNumber = candidate?.mobile;
      let digits = String(rawNumber || '').replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('91')) {
        digits = digits.slice(2);
      } else if (digits.length === 11 && digits.startsWith('0')) {
        digits = digits.slice(1);
      } else if (digits.length > 10) {
        digits = digits.slice(-10);
      }

      if (!digits || digits.length !== 10) {
        setCallError('Missing or invalid 10-digit mobile number for calling.');
        setTimeout(() => setCallError(null), 4000);
        return;
      }

      const telUri = `tel:+91${digits}`;

      try {
        setActiveTab('calling');
      } catch (tabErr) {
        console.warn('Could not switch to calling tab:', tabErr);
      }

      const nowMs = Date.now();
      const candId = candidate?.candidateId || '-';
      const shouldLog =
        !lastCallAttemptRef.current ||
        lastCallAttemptRef.current.id !== candId ||
        nowMs - lastCallAttemptRef.current.at > 2500;

      if (shouldLog) {
        lastCallAttemptRef.current = { id: candId, at: nowMs };
        try {
          const auditEntry: Partial<AuditLogEntry> = {
            timestamp: formatDateTimeIST(new Date()),
            candidateId: candId,
            candidateName: candidate?.candidateName || 'Candidate',
            action: 'CALL_ATTEMPT',
            actionType: 'CALL',
            previousValue: candidate?.callingDisposition || 'Not Called',
            newValue: `Call dialed to +91${digits} via Microsoft Phone Link`,
            updatedBy: currentUser.email,
            hrName: currentUser.name,
            entity: 'candidates'
          };

          api.logAuditEntry(auditEntry).then(() => {
            setAudits((prev) => [auditEntry as AuditLogEntry, ...prev]);
          }).catch((e) => console.warn('Failed to log call audit entry:', e));
        } catch (auditErr) {
          console.warn('Failed to dispatch call audit:', auditErr);
        }
      }

      const link = document.createElement('a');
      link.href = telUri;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (e: any) {
      console.error('Call initiation error:', e);
      setCallError('Call could not be initiated: ' + (e?.message || 'Unknown error'));
    }
  };

  // Quick Action Buttons
  const cleanMobile = String(candidate?.mobile || '').replace(/\D/g, '').slice(-10);
  const selectionStatuses = dropdowns?.['Selection Status'] || [];
  const joiningStatuses = dropdowns?.['Joining Status'] || [];

  if (!candidateId) return null;

  return (
    <>
      {/* Backdrop overlay */}
      <div
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />
      <div className="fixed inset-y-0 right-0 z-50 w-full sm:max-w-2xl bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right duration-200">
        {/* Top Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-muted/20">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold text-foreground">
                {candidate ? candidate.candidateName : 'Candidate Profile'}
              </h2>
              {candidate && (
                <span className="text-xs px-2.5 py-0.5 rounded-md bg-muted text-muted-foreground font-mono font-medium">
                  {candidate.candidateId}
                </span>
              )}
              {candidate && (
                <select
                  value={formData.pipelineStage || candidate.pipelineStage || 'Unassigned'}
                  onChange={(e) => handleFieldChange('pipelineStage', e.target.value)}
                  disabled={!canEdit}
                  className="text-xs px-2.5 py-1 rounded-md border border-border bg-background text-foreground font-semibold outline-none focus:ring-1 focus:ring-primary cursor-pointer disabled:cursor-not-allowed"
                >
                  {PIPELINE_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              )}
            </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Assigned to: <strong className="text-foreground">{candidate?.assignedHR || 'Unassigned'}</strong>
            {candidate?.clientName && <> • Client: <strong className="text-foreground">{candidate.clientName}</strong></>}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Close drawer"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Conflict / Notification Banner */}
      {conflictError && (
        <div role="alert" className="p-3 bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-900 text-red-700 dark:text-red-200 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{conflictError}</span>
          </div>
          <button
            onClick={() => candidate && loadCandidateData(candidate.candidateId)}
            className="px-2.5 py-1 rounded bg-red-600 text-white font-medium hover:bg-red-700 flex items-center gap-1 shrink-0"
          >
            <RefreshCw className="h-3 w-3" /> Reload
          </button>
        </div>
      )}

      {editDuplicateMatch && (
        <div role="alert" className="p-3 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-300 dark:border-rose-900 text-rose-800 dark:text-rose-200 text-xs flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
            <div>
              <div className="font-bold">{editDuplicateMatch.errorMessage}</div>
              <div className="text-[11px] opacity-90">
                Conflict on {editDuplicateMatch.matchField} ({editDuplicateMatch.matchedValue}).
              </div>
            </div>
          </div>
          {onSelectCandidate && (
            <button
              type="button"
              onClick={() => onSelectCandidate(editDuplicateMatch.matchedCandidateId)}
              className="px-2.5 py-1 rounded bg-primary text-primary-foreground font-semibold text-[11px] flex items-center gap-1 shrink-0 hover:bg-primary/90"
            >
              <ExternalLink className="h-3 w-3" /> View existing
            </button>
          )}
        </div>
      )}

      {successToast && (
        <div className="p-2.5 bg-emerald-50 dark:bg-emerald-950/60 border-b border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-200 text-xs flex items-center gap-2 font-medium">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          {successToast}
        </div>
      )}

      {/* Quick Action Floating Bar */}
      {candidate && (
        <div className="px-6 py-2.5 bg-muted/40 border-b border-border flex items-center justify-between gap-2 overflow-x-auto">
          <div className="flex items-center gap-2">
            <div className="relative inline-block">
              <button
                type="button"
                onClick={handleInitiateCall}
                title="Calls via Phone Link – set Phone Link as default app for TEL in Windows Settings"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
              >
                <Phone className="h-3.5 w-3.5" /> Call
              </button>
              {callError && (
                <div className="absolute left-0 top-full mt-1.5 z-20 whitespace-nowrap px-2.5 py-1 rounded bg-rose-600 text-white text-[11px] shadow-lg animate-in fade-in">
                  {callError}
                </div>
              )}
            </div>

            <a
              href={`https://wa.me/91${cleanMobile}?text=Hello%20${encodeURIComponent(candidate.candidateName)},%20regarding%20your%20application%20at%20NovaPulse...`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-xs font-semibold shadow-sm transition-colors"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
            </a>

            {candidate.updatedAt && (
              <span className="text-xs text-muted-foreground flex items-center gap-1 ml-2">
                <Clock className="h-3.5 w-3.5" /> Updated: {candidate.updatedAt}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {canSoftDelete && (
              <button
                type="button"
                onClick={handleSoftDelete}
                disabled={softDeleting || saving}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold transition-colors disabled:opacity-50"
              >
                {softDeleting ? 'Deleting...' : 'Soft Delete'}
              </button>
            )}
            {canEdit && (
              <button
                onClick={handleSave}
                disabled={saving || Boolean(editDuplicateMatch)}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save Changes'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tab Navigation */}
      <div className="flex border-b border-border px-6">
        {[
          { id: 'calling', label: 'Calling & Status' },
          { id: 'interview', label: 'Interview & Joining' },
          { id: 'details', label: 'Profile Details' },
          { id: 'timeline', label: 'Audit Timeline' }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className={`py-3 px-3 text-xs font-medium border-b-2 transition-colors ${
              activeTab === tab.id
                ? 'border-primary text-primary font-semibold'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Drawer Body */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {loading ? (
          <div className="py-20 text-center text-muted-foreground text-sm flex items-center justify-center gap-2">
            <RefreshCw className="h-4 w-4 animate-spin text-primary" /> Loading candidate details...
          </div>
        ) : !candidate ? (
          <div className="text-center py-20 text-muted-foreground">Candidate not found</div>
        ) : (
          <>
            {/* CALLING & DISPOSITION TAB */}
            {activeTab === 'calling' && (
              <div className="space-y-5">
                {rulePreview && rulePreview.derivedChanges.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-blue-800 dark:text-blue-200 text-xs space-y-1">
                    <div className="font-semibold">Rule Engine (will apply &amp; audit on save):</div>
                    {rulePreview.derivedChanges.map((d, idx) => (
                      <div key={idx} className="text-[11px]">• {d.auditMessage}</div>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Calling Disposition */}
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5">
                      Calling Disposition
                    </label>
                    <select
                      value={formData.callingDisposition || 'Not Called'}
                      onChange={(e) => handleFieldChange('callingDisposition', e.target.value)}
                      disabled={!isFieldEditable('callingDisposition')}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                    >
                      {callingDispositions.map((d) => (
                        <option key={d.Option} value={d.Option}>
                          {d.Option}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Sub-Disposition */}
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5">
                      Sub-Disposition
                    </label>
                    <select
                      value={formData.subDisposition || ''}
                      onChange={(e) => handleFieldChange('subDisposition', e.target.value)}
                      disabled={!isFieldEditable('subDisposition')}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                    >
                      <option value="">Select Sub-Disposition</option>
                      {filteredSubDispositions.map((s) => (
                        <option key={s.Option} value={s.Option}>
                          {s.Option}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Call Status (Auto-filled) */}
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5 flex items-center gap-1">
                      Call Status (Auto)
                      <Lock className="h-3 w-3 text-muted-foreground" />
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={rulePreview?.resolvedPatch?.callStatus ?? formData.callStatus ?? ''}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-muted/60 text-sm text-muted-foreground font-mono outline-none cursor-not-allowed"
                    />
                  </div>

                  {/* Connect Status */}
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5">Connect Status</label>
                    <select
                      value={normalizeConnectStatus(formData.connectStatus)}
                      onChange={(e) => handleFieldChange('connectStatus', e.target.value)}
                      disabled={!isFieldEditable('connectStatus')}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                    >
                      {CONNECT_STATUS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Candidate Remarks */}
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">
                    Calling Remarks / Notes
                  </label>
                  <textarea
                    rows={4}
                    value={formData.remarks || ''}
                    onChange={(e) => handleFieldChange('remarks', e.target.value)}
                    disabled={!isFieldEditable('remarks')}
                    placeholder="Enter candidate communication notes, callback time, issues, etc..."
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none resize-none disabled:bg-muted"
                  />
                </div>

                {formData.subDisposition === 'Interview Schedule' && (
                  <div className="p-4 rounded-xl border-2 border-primary/30 bg-primary/5 space-y-3 animate-in fade-in">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-primary flex items-center gap-1.5">
                        <Calendar className="h-4 w-4" /> Interview Lineup Details
                      </h4>
                      <span className="text-[10px] font-semibold text-primary/80 bg-primary/10 px-2 py-0.5 rounded-full">
                        Required for Scheduled Lineup
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <label className="block text-xs font-semibold text-foreground mb-1">
                          Interview Date * (dd/mm/yyyy)
                        </label>
                        <DateInputIN
                          value={formData.interviewDate || ''}
                          onChange={(iso) => handleFieldChange('interviewDate', iso)}
                          disabled={!isFieldEditable('interviewDate')}
                          className="px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-foreground mb-1">
                          Interview Status (Default: Pending)
                        </label>
                        <select
                          value={formData.interviewStatus || 'Pending'}
                          onChange={(e) => handleFieldChange('interviewStatus', e.target.value)}
                          disabled={!isFieldEditable('interviewStatus')}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                        >
                          {interviewStatuses.map((i) => (
                            <option key={i.Option} value={i.Option}>
                              {i.Option}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* INTERVIEW & JOINING TAB */}
            {activeTab === 'interview' && (
              <div className="space-y-6">
                {reschedule && parseInt(reschedule['Reschedule Count'], 10) >= 2 && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-200 text-xs flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                    <div>
                      <strong>High Reschedule Alert:</strong> This candidate has been rescheduled{' '}
                      <strong>{reschedule['Reschedule Count']} times</strong>. (First scheduled for{' '}
                      {reschedule['First Scheduled For']}).
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-border p-4 bg-muted/10 space-y-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Calendar className="h-4 w-4 text-primary" /> Interview Details
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1.5">Interview Date (dd/mm/yyyy)</label>
                      <DateInputIN
                        value={formData.interviewDate || ''}
                        onChange={(iso) => handleFieldChange('interviewDate', iso)}
                        disabled={!isFieldEditable('interviewDate')}
                        className="px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1.5">Interview Status</label>
                      <select
                        value={formData.interviewStatus || ''}
                        onChange={(e) => handleFieldChange('interviewStatus', e.target.value)}
                        disabled={!isFieldEditable('interviewStatus')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                      >
                        <option value="">Select Status</option>
                        {interviewStatuses.map((i) => (
                          <option key={i.Option} value={i.Option}>
                            {i.Option}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-border p-4 bg-muted/10 space-y-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Selection & Joining Details
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1.5">Selection Status</label>
                      <select
                        value={formData.selectionStatus || ''}
                        onChange={(e) => handleFieldChange('selectionStatus', e.target.value)}
                        disabled={!isFieldEditable('selectionStatus')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                      >
                        <option value="">Select</option>
                        {selectionStatuses.map((s) => (
                          <option key={s.Option} value={s.Option}>
                            {s.Option}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1.5">Joining Status</label>
                      <select
                        value={formData.joiningStatus || ''}
                        onChange={(e) => handleFieldChange('joiningStatus', e.target.value)}
                        disabled={!isFieldEditable('joiningStatus')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                      >
                        <option value="">Select</option>
                        {joiningStatuses.map((j) => (
                          <option key={j.Option} value={j.Option}>
                            {j.Option}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-foreground mb-1.5">Joining Date (dd/mm/yyyy)</label>
                      <DateInputIN
                        value={formData.joiningDate || ''}
                        onChange={(iso) => handleFieldChange('joiningDate', iso)}
                        disabled={!isFieldEditable('joiningDate')}
                        className="px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:ring-2 focus:ring-primary/20 outline-none disabled:bg-muted"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* DETAILS TAB */}
            {activeTab === 'details' && (
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1.5">
                    <User className="h-3.5 w-3.5" /> Personal & Contact Info
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Candidate Name</label>
                      <input
                        type="text"
                        value={formData.candidateName || ''}
                        onChange={(e) => handleFieldChange('candidateName', e.target.value)}
                        disabled={!isFieldEditable('candidateName')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Mobile Number</label>
                      <input
                        type="text"
                        value={formData.mobile || ''}
                        onChange={(e) => handleFieldChange('mobile', e.target.value)}
                        disabled={!isFieldEditable('mobile')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground font-mono outline-none disabled:bg-muted"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Alternate Mobile</label>
                      <input
                        type="text"
                        value={formData.alternateMobile || ''}
                        onChange={(e) => handleFieldChange('alternateMobile', e.target.value)}
                        disabled={!isFieldEditable('alternateMobile')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground font-mono outline-none disabled:bg-muted"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Email ID</label>
                      <input
                        type="email"
                        value={formData.email || ''}
                        onChange={(e) => handleFieldChange('email', e.target.value)}
                        disabled={!isFieldEditable('email')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Current Location</label>
                      <input
                        type="text"
                        value={formData.currentLocation || ''}
                        onChange={(e) => handleFieldChange('currentLocation', e.target.value)}
                        disabled={!isFieldEditable('currentLocation')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-border">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1.5">
                    <Briefcase className="h-3.5 w-3.5" /> Job & Commercials
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Designation Applied</label>
                      {openings && openings.length > 0 && isFieldEditable('designation') ? (
                        <div className="space-y-1.5">
                          <select
                            value={
                              openings.some((o) => o['Position / Role'] === formData.designation)
                                ? formData.designation
                                : formData.designation
                                ? '__CUSTOM__'
                                : ''
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val !== '__CUSTOM__') {
                                const matchedOp = openings.find((o) => o['Position / Role'] === val);
                                handleFieldChange('designation', val);
                                if (matchedOp && matchedOp['Client Name'] && !formData.clientName) {
                                  handleFieldChange('clientName', matchedOp['Client Name']);
                                }
                              }
                            }}
                            className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                          >
                            <option value="">Select from Active Openings</option>
                            {openings.map((op) => (
                              <option key={op['Opening ID']} value={op['Position / Role']}>
                                {op['Position / Role']} {op['Client Name'] ? `(${op['Client Name']})` : ''}
                              </option>
                            ))}
                            <option value="__CUSTOM__">Other / Custom Designation</option>
                          </select>
                          {(!openings.some((o) => o['Position / Role'] === formData.designation) || !formData.designation) && (
                            <input
                              type="text"
                              placeholder="Custom Designation"
                              value={formData.designation || ''}
                              onChange={(e) => handleFieldChange('designation', e.target.value)}
                              className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                            />
                          )}
                        </div>
                      ) : (
                        <input
                          type="text"
                          value={formData.designation || ''}
                          onChange={(e) => handleFieldChange('designation', e.target.value)}
                          disabled={!isFieldEditable('designation')}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Client Name</label>
                      {clients && clients.length > 0 && isFieldEditable('clientName') ? (
                        <select
                          value={formData.clientName || ''}
                          onChange={(e) => handleFieldChange('clientName', e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                        >
                          <option value="">Select Client (from Master)</option>
                          {clients.map((c) => (
                            <option key={c.clientId || c.clientName} value={c.clientName}>
                              {c.clientName} {c.clientId ? `(${c.clientId})` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={formData.clientName || ''}
                          onChange={(e) => handleFieldChange('clientName', e.target.value)}
                          disabled={!isFieldEditable('clientName')}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Assigned HR</label>
                      {isFieldEditable('assignedHR') ? (
                        <select
                          value={formData.assignedHR || ''}
                          onChange={(e) => handleFieldChange('assignedHR', e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none"
                        >
                          <option value="">Unassigned</option>
                          {getAssignableRecruiters(hrs, users).map((rec) => (
                            <option key={rec.hrEmail} value={rec.hrName}>
                              {rec.hrName} ({rec.hrEmail})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={formData.assignedHR || ''}
                          disabled
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Experience</label>
                      <input
                        type="text"
                        value={formData.experience || ''}
                        onChange={(e) => handleFieldChange('experience', e.target.value)}
                        disabled={!isFieldEditable('experience')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Notice Period</label>
                      <input
                        type="text"
                        value={formData.noticePeriod || ''}
                        onChange={(e) => handleFieldChange('noticePeriod', e.target.value)}
                        disabled={!isFieldEditable('noticePeriod')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Current Salary (₹)</label>
                      <input
                        type="text"
                        value={formData.currentSalary || ''}
                        onChange={(e) => handleFieldChange('currentSalary', e.target.value)}
                        disabled={!isFieldEditable('currentSalary')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">Expected Salary (₹)</label>
                      <input
                        type="text"
                        value={formData.expectedSalary || ''}
                        onChange={(e) => handleFieldChange('expectedSalary', e.target.value)}
                        disabled={!isFieldEditable('expectedSalary')}
                        className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                      />
                    </div>
                  </div>
                </div>

                {/* System Info */}
                <div className="pt-4 border-t border-border text-xs text-muted-foreground space-y-1 bg-muted/20 p-3 rounded-lg">
                  <div>Entry Date: <strong>{candidate.entryDate}</strong></div>
                  <div>Last Updated: <strong>{candidate.updatedAt}</strong> by {candidate.updatedBy}</div>
                  <div>Created By: <strong>{candidate.createdBy}</strong></div>
                </div>
              </div>
            )}

            {/* TIMELINE TAB */}
            {activeTab === 'timeline' && (
              <div className="space-y-4">
                <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <History className="h-4 w-4" /> Activity & Audit Log
                </h4>

                {!audits || audits.length === 0 ? (
                  <div className="py-12 text-center text-muted-foreground text-xs">
                    No logged changes recorded for this candidate yet.
                  </div>
                ) : (
                  <div className="relative pl-6 space-y-4 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-border">
                    {(audits || []).map((a, i) => (
                      <div key={i} className="relative">
                        <div className="absolute -left-6 top-1 h-3 w-3 rounded-full bg-primary ring-4 ring-card" />
                        <div className="text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-foreground">{a.action}</span>
                            <span className="text-[10px] text-muted-foreground">{formatDateTimeIST(a.timestamp)}</span>
                          </div>
                          <div className="text-muted-foreground mt-0.5">
                            By: <span className="font-medium text-foreground">{a.updatedBy}</span>
                          </div>
                          {a.previousValue && (
                            <div className="mt-1 text-[11px] p-2 rounded bg-muted/60 font-mono text-xs">
                              <span className="text-red-500">- {a.previousValue}</span>
                              <br />
                              <span className="text-emerald-500">+ {a.newValue}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
    </>
  );
};
