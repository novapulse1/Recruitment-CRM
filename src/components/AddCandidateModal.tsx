import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  AlertTriangle,
  UserPlus,
  CheckCircle2,
  Send,
  Search,
  Users,
  Briefcase,
  ExternalLink
} from 'lucide-react';
import type { Candidate, Client, DropdownOption, HRRecord, Opening, RBACUser, User } from '../types';
import { PIPELINE_STAGES } from '../config';
import { api } from '../services/api';
import {
  isValidIndianMobile,
  matchesFuzzySearch,
  normalizePersonName,
  normalizePhoneNumber,
  validateInterviewSchedulingFields
} from '../utils/formatters';
import {
  findCandidateDuplicateMatch
} from '../utils/candidateKeys';
import { getAssignableRecruiters, isActiveCandidate, resolveRecruiterByNameOrEmail } from '../utils/crmMetrics';
import { DateInputIN } from './DateInputIN';

interface AddCandidateModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User;
  candidates: Candidate[];
  dropdowns: Record<string, DropdownOption[]>;
  clients?: Client[];
  openings?: Opening[];
  hrs?: HRRecord[];
  users?: (User | RBACUser)[];
  lineUpOpening?: Opening | null;
  initialData?: Partial<Candidate>;
  onCandidateAdded: () => void;
  onViewExistingCandidate?: (candidateId: string) => void;
}

const buildEmptyForm = (currentUser: User): Partial<Candidate> => {
  const isRecruiterRole = currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER';
  return {
    candidateName: '',
    mobile: '',
    alternateMobile: '',
    email: '',
    designation: '',
    currentLocation: '',
    experience: '',
    currentSalary: '',
    expectedSalary: '',
    noticePeriod: '',
    source: 'Apna',
    clientName: '',
    clientId: '',
    openingId: '',
    industry: '',
    remarks: '',
    callingDisposition: 'Not Called',
    connectStatus: 'Pending',
    pipelineStage: isRecruiterRole ? 'Assigned – Not Called' : 'Unassigned',
    assignedHR: isRecruiterRole ? currentUser.name : '',
    hrEmail: isRecruiterRole ? currentUser.email : '',
    interviewDate: ''
  };
};

export const AddCandidateModal: React.FC<AddCandidateModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  candidates = [],
  dropdowns = {},
  clients = [],
  openings = [],
  hrs = [],
  users = [],
  lineUpOpening = null,
  initialData,
  onCandidateAdded,
  onViewExistingCandidate
}) => {
  const [activeTab, setActiveTab] = useState<'existing' | 'new'>('new');
  const [formData, setFormData] = useState<Partial<Candidate>>(() => buildEmptyForm(currentUser));
  const [customDesignation, setCustomDesignation] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Pick-existing-candidate state (for Line up dialog)
  const [existingSearch, setExistingSearch] = useState('');
  const [selectedExistingId, setSelectedExistingId] = useState<string>('');
  const [lineUpInterviewDate, setLineUpInterviewDate] = useState<string>('');
  const [lineUpAssignedHR, setLineUpAssignedHR] = useState<string>('');
  const [lineUpNote, setLineUpNote] = useState<string>('');

  const assignableRecruiters = useMemo(() => getAssignableRecruiters(hrs, users), [hrs, users]);
  const isRecruiterRole = currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER';

  // Keyboard Escape listener & scroll lock
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, onClose]);

  // Reset modal state cleanly whenever opened or opening context changes
  useEffect(() => {
    if (!isOpen) return;
    const base = buildEmptyForm(currentUser);
    if (initialData) {
      setFormData({
        ...base,
        ...initialData,
        assignedHR: initialData.assignedHR || base.assignedHR || (isRecruiterRole ? currentUser.name : ''),
        hrEmail: initialData.hrEmail || base.hrEmail || (isRecruiterRole ? currentUser.email : '')
      });
    } else {
      setFormData(base);
    }
    setCustomDesignation(false);
    setSubmitError(null);
    setExistingSearch('');
    setSelectedExistingId('');
    setLineUpInterviewDate('');
    setLineUpAssignedHR(isRecruiterRole ? currentUser.name : '');
    setLineUpNote('');
    setActiveTab(lineUpOpening ? 'existing' : 'new');
  }, [isOpen, initialData, lineUpOpening, currentUser, isRecruiterRole]);

  const activeCandidatePool = useMemo(() => {
    const pool = (candidates || []).filter((c) => {
      if (!c || !isActiveCandidate(c)) return false;
      if (isRecruiterRole) {
        const email = String(c.hrEmail || '').trim().toLowerCase();
        if (email !== String(currentUser.email || '').trim().toLowerCase()) return false;
      }
      return true;
    });

    if (!existingSearch.trim()) {
      return pool.slice(0, 50);
    }

    return pool
      .filter((c) =>
        matchesFuzzySearch(existingSearch, [
          c.candidateId,
          c.candidateName,
          c.mobile,
          c.designation,
          c.clientName,
          c.pipelineStage
        ])
      )
      .slice(0, 60);
  }, [candidates, existingSearch, isRecruiterRole, currentUser.email]);

  const selectedExistingCandidate = useMemo(
    () => (candidates || []).find((c) => c.candidateId === selectedExistingId) || null,
    [candidates, selectedExistingId]
  );

  // Auto-default Assigned HR from chosen existing candidate if not explicitly chosen
  useEffect(() => {
    if (selectedExistingCandidate) {
      if (selectedExistingCandidate.assignedHR) {
        setLineUpAssignedHR(selectedExistingCandidate.assignedHR);
      } else if (isRecruiterRole) {
        setLineUpAssignedHR(currentUser.name);
      }
      if (selectedExistingCandidate.interviewDate && selectedExistingCandidate.interviewDate !== '-') {
        setLineUpInterviewDate((prev) => prev || selectedExistingCandidate.interviewDate);
      }
    }
  }, [selectedExistingCandidate, isRecruiterRole, currentUser.name]);

  // Real-time reactive cross-field duplicate check (Mobile Number, Alternate Mobile, Email ID)
  const duplicateInfo = useMemo(
    () =>
      findCandidateDuplicateMatch({
        mobile: formData.mobile || '',
        altMobile: formData.alternateMobile || '',
        email: formData.email || '',
        existingCandidates: candidates
      }),
    [formData.mobile, formData.alternateMobile, formData.email, candidates]
  );

  if (!isOpen) return null;

  const handleChange = (field: string, value: string) => {
    setSubmitError(null);
    let sanitizedValue = value;
    if (field === 'mobile' || field === 'alternateMobile') {
      sanitizedValue = value.replace(/\D/g, '').slice(0, 10);
    }

    const next: Partial<Candidate> = { ...formData, [field]: sanitizedValue };

    if (field === 'assignedHR') {
      const resolved = resolveRecruiterByNameOrEmail(sanitizedValue, hrs, users);
      if (resolved) {
        next.assignedHR = resolved.hrName;
        next.hrEmail = resolved.hrEmail;
        if (resolved.uid) next.hrUid = resolved.uid;
        if (!formData.pipelineStage || formData.pipelineStage === 'Unassigned') {
          next.pipelineStage = 'Assigned – Not Called';
        }
      } else if (!sanitizedValue) {
        next.hrEmail = '';
        if (formData.pipelineStage === 'Assigned – Not Called') {
          next.pipelineStage = 'Unassigned';
        }
      }
    }

    setFormData(next);
  };

  const handleSubmitExistingLineUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lineUpOpening) return;
    setSubmitError(null);
    if (!selectedExistingCandidate) {
      setSubmitError('Please search and select a candidate to line up.');
      return;
    }

    const matchedClient = clients.find(
      (c) =>
        (lineUpOpening.clientId && c.clientId === lineUpOpening.clientId) ||
        String(c.clientName || '').trim().toLowerCase() === String(lineUpOpening['Client Name'] || '').trim().toLowerCase()
    );
    const clientName = matchedClient?.clientName || lineUpOpening['Client Name'];
    const clientId = lineUpOpening.clientId || matchedClient?.clientId || '';
    const designation = lineUpOpening['Position / Role'];

    const chosenHR = lineUpAssignedHR || selectedExistingCandidate.assignedHR || (isRecruiterRole ? currentUser.name : '');
    const resolvedHR = resolveRecruiterByNameOrEmail(chosenHR, hrs, users);

    const ivCheck = validateInterviewSchedulingFields({
      clientName,
      assignedHR: resolvedHR?.hrName || chosenHR,
      designation,
      interviewDate: lineUpInterviewDate,
      requireDate: true
    });
    if (!ivCheck.valid) {
      setSubmitError(ivCheck.error || 'Please complete all required interview scheduling fields.');
      return;
    }

    try {
      setSubmitting(true);
      const hrName = resolvedHR?.hrName || chosenHR;
      const hrEmail = resolvedHR?.hrEmail || selectedExistingCandidate.hrEmail || currentUser.email;

      const patch: Partial<Candidate> = {
        openingId: lineUpOpening['Opening ID'],
        clientName,
        ...(clientId ? { clientId } : {}),
        designation,
        assignedHR: hrName,
        hrEmail,
        ...(resolvedHR?.uid ? { hrUid: resolvedHR.uid } : {}),
        callingDisposition: 'Interested',
        subDisposition: 'Interview Schedule',
        callStatus: 'Lineup',
        connectStatus: 'Connect',
        pipelineStage: 'Interview Scheduled',
        interviewDate: lineUpInterviewDate,
        interviewStatus: 'Pending',
        ...(lineUpNote.trim() ? { remarks: lineUpNote.trim() } : {})
      };

      await api.updateCandidate(selectedExistingCandidate.candidateId, patch);

      await api.scheduleInterview(selectedExistingCandidate.candidateId, {
        candidateName: selectedExistingCandidate.candidateName,
        mobile: selectedExistingCandidate.mobile,
        designation,
        clientName,
        ...(clientId ? { clientId } : {}),
        assignedHR: hrName,
        hrEmail,
        interviewDate: lineUpInterviewDate,
        interviewStatus: 'Pending',
        rescheduleCount: 0,
        ...(lineUpNote.trim() ? { remarks: lineUpNote.trim() } : {})
      });

      onCandidateAdded();
      onClose();
    } catch (err: any) {
      setSubmitError('Error lining up candidate: ' + (err?.message || 'Unknown error'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    const cleanedName = normalizePersonName(formData.candidateName);
    if (!cleanedName || !formData.mobile) {
      setSubmitError('Candidate Name and Mobile Number are required.');
      return;
    }

    const phoneDigits = normalizePhoneNumber(formData.mobile);
    if (!isValidIndianMobile(phoneDigits)) {
      setSubmitError('Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      return;
    }

    const altPhoneRaw = String(formData.alternateMobile || '').trim();
    const altPhoneDigits = altPhoneRaw ? normalizePhoneNumber(altPhoneRaw) : '';
    if (altPhoneRaw && !isValidIndianMobile(altPhoneDigits)) {
      setSubmitError('Alternate Mobile must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      return;
    }

    // Strict hard block on duplicates (no override, no DUPLICATE_HOLD lead routing)
    const liveDup = findCandidateDuplicateMatch({
      mobile: phoneDigits,
      altMobile: altPhoneDigits,
      email: String(formData.email || ''),
      existingCandidates: candidates
    });
    if (liveDup) {
      await api.logDuplicateAttempt({
        incomingName: cleanedName,
        matchedCandidateId: liveDup.matchedCandidateId,
        matchedCandidateName: liveDup.matchedCandidateName,
        matchedOwnerHr: liveDup.matchedOwnerHr,
        matchType: liveDup.matchField,
        matchedValue: liveDup.matchedValue,
        actionSource: 'ADD_CANDIDATE',
        notes: liveDup.errorMessage
      });
      setSubmitError(liveDup.errorMessage);
      return;
    }

    if (formData.pipelineStage === 'Interview Scheduled') {
      const ivCheck = validateInterviewSchedulingFields({
        clientName: formData.clientName,
        assignedHR: formData.assignedHR,
        designation: formData.designation,
        interviewDate: formData.interviewDate,
        requireDate: true
      });
      if (!ivCheck.valid) {
        setSubmitError(ivCheck.error || 'Please complete all required interview scheduling fields.');
        return;
      }
    }

    const nextStage =
      formData.assignedHR && (!formData.pipelineStage || formData.pipelineStage === 'Unassigned')
        ? 'Assigned – Not Called'
        : formData.pipelineStage || 'Unassigned';

    const payload: Partial<Candidate> = {
      ...formData,
      candidateName: cleanedName,
      mobile: phoneDigits,
      alternateMobile: altPhoneDigits,
      pipelineStage: nextStage,
      callingDisposition: formData.callingDisposition || 'Not Called',
      ...(nextStage === 'Interview Scheduled'
        ? {
            callingDisposition: 'Interested',
            subDisposition: 'Interview Schedule',
            callStatus: 'Lineup',
            connectStatus: 'Connect',
            interviewStatus: formData.interviewStatus || 'Pending'
          }
        : {})
    };

    try {
      setSubmitting(true);
      if (isRecruiterRole) {
        await api.submitLead({
          requestType: 'NEW_CANDIDATE',
          candidateName: cleanedName,
          mobile: phoneDigits,
          alternateMobile: altPhoneDigits,
          email: payload.email || '',
          designation: payload.designation || '',
          location: payload.currentLocation || '',
          experience: payload.experience || '',
          currentSalary: payload.currentSalary || '',
          expectedSalary: payload.expectedSalary || '',
          noticePeriod: payload.noticePeriod || '',
          source: payload.source || '',
          clientName: payload.clientName || '',
          remarks: payload.remarks || '',
          industry: payload.industry || ''
        });
      } else {
        const res = await api.createCandidate(payload);
        if (nextStage === 'Interview Scheduled' && payload.interviewDate) {
          await api.scheduleInterview(res.candidateId, {
            candidateName: cleanedName,
            mobile: phoneDigits,
            designation: payload.designation || '',
            clientName: payload.clientName || '',
            ...(payload.clientId ? { clientId: payload.clientId } : {}),
            assignedHR: payload.assignedHR || currentUser.name,
            hrEmail: payload.hrEmail || currentUser.email,
            interviewDate: payload.interviewDate,
            interviewStatus: 'Pending',
            rescheduleCount: 0
          });
        }
      }

      onCandidateAdded();
      onClose();
    } catch (err: any) {
      setSubmitError(err?.message || 'Error adding candidate');
    } finally {
      setSubmitting(false);
    }
  };

  const industries = dropdowns?.['Industry'] || [];
  const sources = ['Apna', 'Naukri', 'Indeed', 'LinkedIn', 'Referral', 'Walk-in', 'Direct Application', 'Vendor'];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-candidate-modal-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-card rounded-2xl border border-border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-muted/20">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {lineUpOpening ? <Briefcase className="h-5 w-5 text-primary shrink-0" /> : <UserPlus className="h-5 w-5 text-primary shrink-0" />}
              <h2 id="add-candidate-modal-title" className="text-base font-bold text-foreground truncate">
                {lineUpOpening
                  ? `Line Up — ${lineUpOpening['Position / Role']} (${lineUpOpening['Client Name']})`
                  : isRecruiterRole
                  ? 'Submit Candidate Lead'
                  : 'Add Candidate (Direct to Master)'}
              </h2>
            </div>
            {lineUpOpening && (
              <p className="text-[11px] text-muted-foreground font-mono mt-0.5">
                Opening: {lineUpOpening['Opening ID']} · {lineUpOpening['Job Location (City)'] || 'Location flexible'}
              </p>
            )}
          </div>
          <button type="button" aria-label="Close modal" onClick={onClose} className="p-1 rounded-lg text-muted-foreground hover:bg-muted">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Two-Tab Bar when launched from an Opening's "Line up" */}
        {lineUpOpening && (
          <div className="px-6 pt-3 border-b border-border bg-muted/10 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('existing')}
              className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'existing'
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Users className="h-3.5 w-3.5" /> Pick existing candidate
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('new')}
              className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'new'
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" /> Add new candidate
            </button>
          </div>
        )}

        {/* TAB 1: PICK EXISTING CANDIDATE */}
        {lineUpOpening && activeTab === 'existing' ? (
          <form onSubmit={handleSubmitExistingLineUp} className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
            <div>
              <label htmlFor="lineup-existing-search" className="block text-xs font-semibold text-foreground mb-1">
                Search Master Candidates (Name, Mobile, ID)
              </label>
              <div className="relative">
                <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="lineup-existing-search"
                  type="text"
                  placeholder="Type name, 10-digit phone, or NP-CAN-..."
                  value={existingSearch}
                  onChange={(e) => setExistingSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            </div>

            <div className="border border-border rounded-xl max-h-52 overflow-y-auto divide-y divide-border bg-background">
              {activeCandidatePool.length === 0 ? (
                <div className="p-6 text-center text-muted-foreground">
                  No matching candidates found. Switch to <strong>Add new candidate</strong> to create one.
                </div>
              ) : (
                activeCandidatePool.map((c) => {
                  const isPicked = selectedExistingId === c.candidateId;
                  return (
                    <button
                      key={c.candidateId}
                      type="button"
                      onClick={() => setSelectedExistingId(c.candidateId)}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                        isPicked ? 'bg-primary/10 border-l-4 border-l-primary' : 'hover:bg-muted/50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-foreground flex items-center gap-2">
                          <span>{c.candidateName}</span>
                          <span className="text-[10px] font-mono text-muted-foreground">{c.candidateId}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {c.mobile || 'No mobile'} · HR: {c.assignedHR || 'Unassigned'}
                          {c.clientName ? ` · Client: ${c.clientName}` : ''}
                        </div>
                      </div>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-muted text-foreground shrink-0">
                        {c.pipelineStage || 'Unassigned'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Interview Date * (dd/mm/yyyy)
                </label>
                <DateInputIN
                  required
                  value={lineUpInterviewDate}
                  onChange={(iso) => setLineUpInterviewDate(iso)}
                  className="px-3 py-2 rounded-lg border border-primary/60 bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>

              <div>
                <label htmlFor="lineup-hr" className="block text-xs font-semibold text-foreground mb-1">
                  Assigned Recruiter *
                </label>
                <select
                  id="lineup-hr"
                  required
                  value={lineUpAssignedHR}
                  onChange={(e) => setLineUpAssignedHR(e.target.value)}
                  disabled={isRecruiterRole}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none disabled:bg-muted"
                >
                  <option value="">Select Recruiter...</option>
                  {assignableRecruiters.map((r) => (
                    <option key={r.hrEmail} value={r.hrName}>
                      {r.hrName}
                    </option>
                  ))}
                  {lineUpAssignedHR && !assignableRecruiters.some((r) => r.hrName === lineUpAssignedHR) && (
                    <option value={lineUpAssignedHR}>{lineUpAssignedHR}</option>
                  )}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="lineup-note" className="block text-xs font-semibold text-foreground mb-1">
                Line-up / Interview Remarks (Optional)
              </label>
              <textarea
                id="lineup-note"
                rows={2}
                spellCheck={true}
                placeholder="Shift slot, client POC note, candidate availability..."
                value={lineUpNote}
                onChange={(e) => setLineUpNote(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none resize-none"
              />
            </div>

            <div className="pt-4 border-t border-border flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-border text-xs font-semibold text-muted-foreground hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !selectedExistingCandidate}
                className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 shadow-md shadow-primary/20"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {submitting ? 'Scheduling...' : 'Line Up Candidate'}
              </button>
            </div>
          </form>
        ) : (
          /* TAB 2 / STANDALONE: ADD NEW CANDIDATE */
          <>
            {currentUser.role === 'HR' && (
              <div className="px-6 py-2.5 bg-blue-50 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300 text-xs">
                <strong>Recruiter Protocol:</strong> Candidates submitted by HR are queued in{' '}
                <strong>Lead Approvals</strong> for admin review before entering Master Data.
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                className="px-6 py-3 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between gap-3"
              >
                <span className="font-semibold">{submitError}</span>
                <button
                  type="button"
                  onClick={() => setSubmitError(null)}
                  className="p-0.5 rounded hover:bg-rose-200/50 dark:hover:bg-rose-900/50"
                  aria-label="Dismiss error"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {duplicateInfo && (
              <div
                role="alert"
                className="px-6 py-3 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-300 dark:border-rose-900 text-rose-900 dark:text-rose-200 text-xs flex items-start gap-3"
              >
                <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1 space-y-1">
                  <div className="font-bold text-rose-800 dark:text-rose-200">
                    {duplicateInfo.errorMessage}
                  </div>
                  <div className="text-[11px] text-rose-700 dark:text-rose-300">
                    Matched on <strong>{duplicateInfo.matchField}</strong> ({duplicateInfo.matchedValue}) · Client:{' '}
                    <strong>{duplicateInfo.matchedCandidate.clientName || duplicateInfo.matchedCandidate['Client Name'] || 'None'}</strong> · Stage:{' '}
                    <strong>{duplicateInfo.matchedCandidate.pipelineStage || 'Unassigned'}</strong>
                  </div>
                  {onViewExistingCandidate && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = duplicateInfo.matchedCandidateId;
                        onClose();
                        onViewExistingCandidate(targetId);
                      }}
                      className="mt-1 inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                    >
                      <ExternalLink className="h-3 w-3" />
                      View existing candidate ({duplicateInfo.matchedCandidateId})
                    </button>
                  )}
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="add-cand-name" className="block text-xs font-semibold text-foreground mb-1">
                    Candidate Name *
                  </label>
                  <input
                    id="add-cand-name"
                    type="text"
                    spellCheck={true}
                    required
                    placeholder="Full Name"
                    value={formData.candidateName}
                    onChange={(e) => handleChange('candidateName', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label htmlFor="add-cand-mobile" className="block text-xs font-semibold text-foreground mb-1">
                    Mobile Number *
                  </label>
                  <input
                    id="add-cand-mobile"
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[6-9][0-9]{9}"
                    required
                    placeholder="10-digit mobile (starts with 6-9)"
                    value={formData.mobile}
                    onChange={(e) => handleChange('mobile', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground font-mono outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label htmlFor="add-cand-alt-mobile" className="block text-xs font-semibold text-foreground mb-1">
                    Alternate Mobile
                  </label>
                  <input
                    id="add-cand-alt-mobile"
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[6-9][0-9]{9}"
                    placeholder="Optional 10-digit mobile"
                    value={formData.alternateMobile}
                    onChange={(e) => handleChange('alternateMobile', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground font-mono outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Email ID</label>
                  <input
                    type="email"
                    placeholder="candidate@email.com"
                    value={formData.email}
                    onChange={(e) => handleChange('email', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">
                    Designation Applied
                  </label>
                  {openings && openings.length > 0 ? (
                    <div className="space-y-1.5">
                      <select
                        value={
                          customDesignation
                            ? '__CUSTOM__'
                            : openings.some((o) => o['Position / Role'] === formData.designation)
                            ? formData.designation
                            : formData.designation
                            ? '__CUSTOM__'
                            : ''
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__CUSTOM__') {
                            setCustomDesignation(true);
                            setFormData((prev) => ({ ...prev, designation: '' }));
                          } else {
                            setCustomDesignation(false);
                            const matchedOp = openings.find((o) => o['Position / Role'] === val);
                            setFormData((prev) => {
                              const next = {
                                ...prev,
                                designation: val,
                                openingId: matchedOp ? matchedOp['Opening ID'] : prev.openingId
                              };
                              if (matchedOp && matchedOp['Client Name'] && !prev.clientName) {
                                next.clientName = matchedOp['Client Name'];
                                const matchedClient = clients.find((c) => c.clientName === matchedOp['Client Name']);
                                if (matchedClient) next.clientId = matchedClient.clientId;
                              }
                              return next;
                            });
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
                        <option value="__CUSTOM__">Other / Custom Designation...</option>
                      </select>
                      {customDesignation && (
                        <input
                          type="text"
                          spellCheck={true}
                          placeholder="Type custom designation"
                          value={formData.designation || ''}
                          onChange={(e) => handleChange('designation', e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground outline-none focus:ring-2 focus:ring-primary/20 animate-in fade-in"
                        />
                      )}
                    </div>
                  ) : (
                    <input
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. MIS Executive"
                      value={formData.designation || ''}
                      onChange={(e) => handleChange('designation', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Client Name</label>
                  {clients && clients.length > 0 ? (
                    <select
                      value={formData.clientName || ''}
                      onChange={(e) => {
                        const selClient = e.target.value;
                        const matched = clients.find((c) => c.clientName === selClient);
                        setFormData((prev) => ({
                          ...prev,
                          clientName: selClient,
                          clientId: matched?.clientId || ''
                        }));
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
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
                      spellCheck={true}
                      placeholder="e.g. Basecop Luxury"
                      value={formData.clientName || ''}
                      onChange={(e) => handleChange('clientName', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  )}
                </div>

                {!isRecruiterRole && assignableRecruiters.length > 0 && (
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">Assigned HR</label>
                    <select
                      value={formData.assignedHR || ''}
                      onChange={(e) => handleChange('assignedHR', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="">Unassigned</option>
                      {assignableRecruiters.map((r) => (
                        <option key={r.hrEmail} value={r.hrName}>
                          {r.hrName}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Pipeline Stage</label>
                  <select
                    value={formData.pipelineStage || 'Unassigned'}
                    onChange={(e) => handleChange('pipelineStage', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  >
                    {PIPELINE_STAGES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                {formData.pipelineStage === 'Interview Scheduled' && (
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">Interview Date * (dd/mm/yyyy)</label>
                    <DateInputIN
                      required
                      value={formData.interviewDate || ''}
                      onChange={(iso) => handleChange('interviewDate', iso)}
                      className="px-3 py-2 rounded-lg border border-primary bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">
                    Current Location
                  </label>
                  <input
                    type="text"
                    spellCheck={true}
                    placeholder="City / Area"
                    value={formData.currentLocation}
                    onChange={(e) => handleChange('currentLocation', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Experience</label>
                  <input
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. 2 Years"
                    value={formData.experience}
                    onChange={(e) => handleChange('experience', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label htmlFor="add-cand-curr-sal" className="block text-xs font-semibold text-foreground mb-1">
                    Current Monthly Salary (₹)
                  </label>
                  <input
                    id="add-cand-curr-sal"
                    type="number"
                    min={0}
                    placeholder="e.g. 20000"
                    value={formData.currentSalary}
                    onChange={(e) => handleChange('currentSalary', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label htmlFor="add-cand-exp-sal" className="block text-xs font-semibold text-foreground mb-1">
                    Expected Monthly Salary (₹)
                  </label>
                  <input
                    id="add-cand-exp-sal"
                    type="number"
                    min={0}
                    placeholder="e.g. 25000"
                    value={formData.expectedSalary}
                    onChange={(e) => handleChange('expectedSalary', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Notice Period</label>
                  <input
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. Immediate / 15 Days"
                    value={formData.noticePeriod}
                    onChange={(e) => handleChange('noticePeriod', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Source</label>
                  <select
                    value={formData.source}
                    onChange={(e) => handleChange('source', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  >
                    {sources.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-foreground mb-1">Industry</label>
                  <select
                    value={formData.industry}
                    onChange={(e) => handleChange('industry', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  >
                    <option value="">Select Industry</option>
                    {industries.map((ind) => (
                      <option key={ind.Option} value={ind.Option}>
                        {ind.Option}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-foreground mb-1">Remarks</label>
                  <textarea
                    rows={2}
                    spellCheck={true}
                    placeholder="Any special remarks or background information..."
                    value={formData.remarks}
                    onChange={(e) => handleChange('remarks', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none resize-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-border flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-border text-xs font-semibold text-muted-foreground hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || Boolean(duplicateInfo)}
                  className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-primary/20"
                >
                  {isRecruiterRole ? (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      {submitting ? 'Submitting...' : 'Submit Lead for Approval'}
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {submitting ? 'Adding...' : 'Add to Master Data'}
                    </>
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
