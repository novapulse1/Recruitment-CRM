import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  AlertTriangle,
  UserPlus,
  CheckCircle2,
  Send,
  Search,
  Users,
  Briefcase
} from 'lucide-react';
import type { Candidate, Client, DropdownOption, HRRecord, Opening, RBACUser, User } from '../types';
import { PIPELINE_STAGES } from '../config';
import { api } from '../services/api';
import { can } from '../services/permissions';
import {
  formatDateDDMMYYYY,
  isValidIndianMobile,
  matchesFuzzySearch,
  normalizePersonName,
  normalizePhoneNumber,
  resolveAutoPipelineStage,
  shouldAutoConnectCandidate,
  validateInterviewSchedulingFields
} from '../utils/formatters';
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
}

const buildEmptyForm = (currentUser: User): Partial<Candidate> => {
  const isRecruiterRole = currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER';
  return {
    'Candidate Name': '',
    'Mobile Number': '',
    'Alternate Mobile': '',
    'Email ID': '',
    'Designation Applied': '',
    'Current Location': '',
    Experience: '',
    'Current Salary': '',
    'Expected Salary': '',
    'Notice Period': '',
    Source: 'Apna',
    'Client Name': '',
    clientId: '',
    'Opening ID': '',
    Industry: '',
    Remarks: '',
    'Pipeline Stage': isRecruiterRole ? 'Assigned – Not Called' : 'Unassigned',
    'Assigned HR': isRecruiterRole ? currentUser.name : '',
    'HR Email': isRecruiterRole ? currentUser.email : '',
    'Interview Date': ''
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
  onCandidateAdded
}) => {
  const [activeTab, setActiveTab] = useState<'existing' | 'new'>('new');
  const [formData, setFormData] = useState<Partial<Candidate>>(() => buildEmptyForm(currentUser));
  const [customDesignation, setCustomDesignation] = useState(false);
  const [duplicateMatch, setDuplicateMatch] = useState<Candidate | null>(null);
  const [matchField, setMatchField] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [allowOverride, setAllowOverride] = useState(false);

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
        'Assigned HR': initialData['Assigned HR'] || base['Assigned HR'] || (isRecruiterRole ? currentUser.name : ''),
        'HR Email': initialData['HR Email'] || base['HR Email'] || (isRecruiterRole ? currentUser.email : '')
      });
    } else {
      setFormData(base);
    }
    setCustomDesignation(false);
    setDuplicateMatch(null);
    setMatchField('');
    setAllowOverride(false);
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
        const email = String(c['HR Email'] || '').trim().toLowerCase();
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
          c['Candidate ID'],
          c['Candidate Name'],
          c['Mobile Number'],
          c['Designation Applied'],
          c['Client Name'],
          c['Pipeline Stage']
        ])
      )
      .slice(0, 60);
  }, [candidates, existingSearch, isRecruiterRole, currentUser.email]);

  const selectedExistingCandidate = useMemo(
    () => (candidates || []).find((c) => c['Candidate ID'] === selectedExistingId) || null,
    [candidates, selectedExistingId]
  );

  // Auto-default Assigned HR from chosen existing candidate if not explicitly chosen
  useEffect(() => {
    if (selectedExistingCandidate) {
      if (selectedExistingCandidate['Assigned HR']) {
        setLineUpAssignedHR(selectedExistingCandidate['Assigned HR']);
      } else if (isRecruiterRole) {
        setLineUpAssignedHR(currentUser.name);
      }
      if (selectedExistingCandidate['Interview Date'] && selectedExistingCandidate['Interview Date'] !== '-') {
        setLineUpInterviewDate((prev) => prev || selectedExistingCandidate['Interview Date']);
      }
    }
  }, [selectedExistingCandidate, isRecruiterRole, currentUser.name]);

  if (!isOpen) return null;

  // Real-time live duplicate check
  const checkDuplicate = (phone: string, altPhone: string, email: string) => {
    const cleanP = normalizePhoneNumber(phone);
    const cleanAlt = normalizePhoneNumber(altPhone);
    const cleanE = email ? email.trim().toLowerCase() : '';

    if (!cleanP && !cleanAlt && !cleanE) {
      setDuplicateMatch(null);
      setMatchField('');
      return;
    }

    const match = (candidates || []).find((c) => {
      const cP = normalizePhoneNumber(c['Mobile Number']);
      const cAlt = normalizePhoneNumber(c['Alternate Mobile']);
      const cE = String(c['Email ID'] || '').trim().toLowerCase();

      if (cleanP && (cleanP === cP || cleanP === cAlt)) {
        setMatchField('Mobile Number');
        return true;
      }
      if (cleanAlt && (cleanAlt === cP || cleanAlt === cAlt)) {
        setMatchField('Alternate Mobile');
        return true;
      }
      if (cleanE && cleanE !== '-' && cleanE === cE) {
        setMatchField('Email ID');
        return true;
      }
      return false;
    });

    if (match) {
      setDuplicateMatch(match);
    } else {
      setDuplicateMatch(null);
      setMatchField('');
    }
  };

  const handleChange = (field: string, value: string) => {
    let sanitizedValue = value;
    if (field === 'Mobile Number' || field === 'Alternate Mobile') {
      sanitizedValue = value.replace(/\D/g, '').slice(0, 10);
    }

    const next: Partial<Candidate> = { ...formData, [field]: sanitizedValue };

    if (field === 'Assigned HR') {
      const resolved = resolveRecruiterByNameOrEmail(sanitizedValue, hrs, users);
      if (resolved) {
        next['Assigned HR'] = resolved.hrName;
        next['HR Email'] = resolved.hrEmail;
      } else if (!sanitizedValue) {
        next['HR Email'] = '';
      }
      const autoStage = resolveAutoPipelineStage({
        assignedHR: next['Assigned HR'],
        currentStage: formData['Pipeline Stage'],
        previousHR: formData['Assigned HR']
      });
      if (autoStage) {
        next['Pipeline Stage'] = autoStage;
      }
    }

    if (shouldAutoConnectCandidate(next)) {
      next['Connect Status'] = 'Connect';
    }

    setFormData(next);

    if (field === 'Mobile Number' || field === 'Alternate Mobile' || field === 'Email ID') {
      checkDuplicate(
        field === 'Mobile Number' ? sanitizedValue : formData['Mobile Number'] || '',
        field === 'Alternate Mobile' ? sanitizedValue : formData['Alternate Mobile'] || '',
        field === 'Email ID' ? sanitizedValue : formData['Email ID'] || ''
      );
    }
  };

  const handleSubmitExistingLineUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lineUpOpening) return;
    if (!selectedExistingCandidate) {
      alert('Please search and select a candidate to line up.');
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

    const chosenHR = lineUpAssignedHR || selectedExistingCandidate['Assigned HR'] || (isRecruiterRole ? currentUser.name : '');
    const resolvedHR = resolveRecruiterByNameOrEmail(chosenHR, hrs, users);

    const ivCheck = validateInterviewSchedulingFields({
      clientName,
      assignedHR: resolvedHR?.hrName || chosenHR,
      designation,
      interviewDate: lineUpInterviewDate,
      requireDate: true
    });
    if (!ivCheck.valid) {
      alert(ivCheck.error);
      return;
    }

    try {
      setSubmitting(true);
      const hrName = resolvedHR?.hrName || chosenHR;
      const hrEmail = resolvedHR?.hrEmail || selectedExistingCandidate['HR Email'] || currentUser.email;

      const patch: Partial<Candidate> = {
        'Opening ID': lineUpOpening['Opening ID'],
        openingId: lineUpOpening['Opening ID'],
        'Client Name': clientName,
        ...(clientId ? { clientId } : {}),
        'Designation Applied': designation,
        'Assigned HR': hrName,
        'HR Email': hrEmail,
        ...(resolvedHR?.uid ? { hrUid: resolvedHR.uid } : {}),
        'Connect Status': 'Connect',
        'Calling Disposition': 'Interested',
        'Sub-Disposition': 'Interview Schedule',
        'Call Status': 'Lineup',
        'Pipeline Stage': 'Interview Scheduled',
        'Interview Date': lineUpInterviewDate,
        'Interview Status': 'Pending',
        ...(lineUpNote.trim() ? { Remarks: lineUpNote.trim() } : {})
      };

      await api.updateCandidate(
        selectedExistingCandidate['Candidate ID'],
        patch,
        selectedExistingCandidate['Record Version']
      );

      await api.scheduleInterview(selectedExistingCandidate['Candidate ID'], {
        candidateName: selectedExistingCandidate['Candidate Name'],
        mobile: selectedExistingCandidate['Mobile Number'],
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

      alert(
        `${selectedExistingCandidate['Candidate Name']} (${selectedExistingCandidate['Candidate ID']}) lined up for ${designation} on ${formatDateDDMMYYYY(lineUpInterviewDate) || lineUpInterviewDate}.`
      );
      onCandidateAdded();
      onClose();
    } catch (err: any) {
      alert('Error lining up candidate: ' + (err?.message || 'Unknown error'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = normalizePersonName(formData['Candidate Name']);
    if (!cleanedName || !formData['Mobile Number']) {
      alert('Candidate Name and Mobile Number are required.');
      return;
    }

    const phoneDigits = normalizePhoneNumber(formData['Mobile Number']);
    if (!isValidIndianMobile(phoneDigits)) {
      alert('Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      return;
    }

    const altPhoneRaw = String(formData['Alternate Mobile'] || '').trim();
    const altPhoneDigits = altPhoneRaw ? normalizePhoneNumber(altPhoneRaw) : '';
    if (altPhoneRaw && !isValidIndianMobile(altPhoneDigits)) {
      alert('Alternate Mobile must be a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      return;
    }

    if (formData['Pipeline Stage'] === 'Interview Scheduled') {
      const ivCheck = validateInterviewSchedulingFields({
        clientName: formData['Client Name'],
        assignedHR: formData['Assigned HR'],
        designation: formData['Designation Applied'],
        interviewDate: formData['Interview Date'],
        requireDate: true
      });
      if (!ivCheck.valid) {
        alert(ivCheck.error);
        return;
      }
    }

    const autoStage = resolveAutoPipelineStage({
      assignedHR: formData['Assigned HR'],
      currentStage: formData['Pipeline Stage']
    });
    const nextStage = autoStage || formData['Pipeline Stage'];
    const payload: Partial<Candidate> = {
      ...formData,
      'Candidate Name': cleanedName,
      'Mobile Number': phoneDigits,
      'Alternate Mobile': altPhoneDigits,
      'Pipeline Stage': nextStage,
      ...(nextStage === 'Interview Scheduled'
        ? {
            'Sub-Disposition': 'Interview Schedule',
            'Call Status': 'Lineup',
            'Interview Status': formData['Interview Status'] || 'Pending'
          }
        : {}),
      ...(shouldAutoConnectCandidate({ ...formData, 'Pipeline Stage': nextStage }) ? { 'Connect Status': 'Connect' } : {})
    };

    const isSuperAdmin = currentUser.role === 'SUPER_ADMIN';
    if (duplicateMatch && (!isSuperAdmin || !allowOverride)) {
      try {
        setSubmitting(true);
        const leadRes = await api.submitLead({
          'Request Type': 'DUPLICATE_HOLD',
          'Candidate Name': cleanedName,
          'Mobile Number': phoneDigits,
          'Alternate Mobile': altPhoneDigits,
          'Email ID': payload['Email ID'] || '',
          Designation: payload['Designation Applied'] || '',
          Location: payload['Current Location'] || '',
          Experience: payload['Experience'] || '',
          'Current Salary': payload['Current Salary'] || '',
          'Expected Salary': payload['Expected Salary'] || '',
          'Notice Period': payload['Notice Period'] || '',
          Source: payload['Source'] || '',
          'Client Name': payload['Client Name'] || '',
          Remarks: payload['Remarks'] || '',
          'Duplicate Of': duplicateMatch['Candidate ID'],
          'Duplicate With HR': duplicateMatch['Assigned HR'] || '',
          Industry: payload['Industry'] || ''
        });
        alert(
          `Duplicate detected (${duplicateMatch['Candidate ID']}). Routed to Lead Approvals / Duplicate Hold queue (${leadRes.leadId}).`
        );
        onCandidateAdded();
        onClose();
      } catch (err: any) {
        alert('Error submitting duplicate hold lead: ' + (err?.message || 'Unknown error'));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      setSubmitting(true);
      if (isRecruiterRole) {
        const leadRes = await api.submitLead({
          'Request Type': 'NEW_CANDIDATE',
          'Candidate Name': cleanedName,
          'Mobile Number': phoneDigits,
          'Alternate Mobile': altPhoneDigits,
          'Email ID': payload['Email ID'] || '',
          Designation: payload['Designation Applied'] || '',
          Location: payload['Current Location'] || '',
          Experience: payload['Experience'] || '',
          'Current Salary': payload['Current Salary'] || '',
          'Expected Salary': payload['Expected Salary'] || '',
          'Notice Period': payload['Notice Period'] || '',
          Source: payload['Source'] || '',
          'Client Name': payload['Client Name'] || '',
          Remarks: payload['Remarks'] || '',
          Industry: payload['Industry'] || ''
        });
        alert(`Lead ${leadRes.leadId} submitted for management approval!`);
      } else {
        const res = await api.createCandidate(payload, allowOverride);
        if (nextStage === 'Interview Scheduled' && payload['Interview Date']) {
          await api.scheduleInterview(res.candidateId, {
            candidateName: cleanedName,
            mobile: phoneDigits,
            designation: payload['Designation Applied'] || '',
            clientName: payload['Client Name'] || '',
            ...(payload.clientId ? { clientId: payload.clientId } : {}),
            assignedHR: payload['Assigned HR'] || currentUser.name,
            hrEmail: payload['HR Email'] || currentUser.email,
            interviewDate: payload['Interview Date'],
            interviewStatus: 'Pending',
            rescheduleCount: 0
          });
        }
        alert(`Candidate added successfully with ID ${res.candidateId}`);
      }

      onCandidateAdded();
      onClose();
    } catch (err: any) {
      alert('Error adding candidate: ' + err.message);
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
                  const isPicked = selectedExistingId === c['Candidate ID'];
                  return (
                    <button
                      key={c['Candidate ID']}
                      type="button"
                      onClick={() => setSelectedExistingId(c['Candidate ID'])}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                        isPicked ? 'bg-primary/10 border-l-4 border-l-primary' : 'hover:bg-muted/50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-foreground flex items-center gap-2">
                          <span>{c['Candidate Name']}</span>
                          <span className="text-[10px] font-mono text-muted-foreground">{c['Candidate ID']}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {c['Mobile Number'] || 'No mobile'} · HR: {c['Assigned HR'] || 'Unassigned'}
                          {c['Client Name'] ? ` · Client: ${c['Client Name']}` : ''}
                        </div>
                      </div>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-muted text-foreground shrink-0">
                        {c['Pipeline Stage'] || 'Unassigned'}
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

            {duplicateMatch && (
              <div className="px-6 py-3 bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <div className="font-bold">Duplicate Candidate Match Detected ({matchField})!</div>
                  <div className="mt-1 space-y-0.5 text-[11px]">
                    <div>
                      Existing Candidate:{' '}
                      <strong>
                        {duplicateMatch['Candidate Name']} ({duplicateMatch['Candidate ID']})
                      </strong>
                    </div>
                    <div>
                      Owner HR: <strong>{duplicateMatch['Assigned HR']}</strong> ({duplicateMatch['HR Email']})
                    </div>
                    <div>
                      Client: <strong>{duplicateMatch['Client Name'] || 'None'}</strong> • Stage:{' '}
                      <strong>{duplicateMatch['Pipeline Stage']}</strong>
                    </div>
                  </div>

                  {can(currentUser, 'duplicates.override') ? (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="checkbox"
                        id="override"
                        checked={allowOverride}
                        onChange={(e) => setAllowOverride(e.target.checked)}
                        className="rounded border-amber-400 text-primary"
                      />
                      <label htmlFor="override" className="font-semibold cursor-pointer">
                        Super Admin Override (Force-create duplicate and link to existing record)
                      </label>
                    </div>
                  ) : (
                    <div className="mt-1 font-semibold text-red-600 dark:text-red-400">
                      Duplicate candidate detected. Only Super Admin has authority to override duplicate restrictions.
                    </div>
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
                    value={formData['Candidate Name']}
                    onChange={(e) => handleChange('Candidate Name', e.target.value)}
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
                    value={formData['Mobile Number']}
                    onChange={(e) => handleChange('Mobile Number', e.target.value)}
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
                    value={formData['Alternate Mobile']}
                    onChange={(e) => handleChange('Alternate Mobile', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground font-mono outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Email ID</label>
                  <input
                    type="email"
                    placeholder="candidate@email.com"
                    value={formData['Email ID']}
                    onChange={(e) => handleChange('Email ID', e.target.value)}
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
                            : openings.some((o) => o['Position / Role'] === formData['Designation Applied'])
                            ? formData['Designation Applied']
                            : formData['Designation Applied']
                            ? '__CUSTOM__'
                            : ''
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__CUSTOM__') {
                            setCustomDesignation(true);
                            setFormData((prev) => ({ ...prev, 'Designation Applied': '' }));
                          } else {
                            setCustomDesignation(false);
                            const matchedOp = openings.find((o) => o['Position / Role'] === val);
                            setFormData((prev) => {
                              const next = {
                                ...prev,
                                'Designation Applied': val,
                                'Opening ID': matchedOp ? matchedOp['Opening ID'] : prev['Opening ID']
                              };
                              if (matchedOp && matchedOp['Client Name'] && !prev['Client Name']) {
                                next['Client Name'] = matchedOp['Client Name'];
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
                          value={formData['Designation Applied'] || ''}
                          onChange={(e) => handleChange('Designation Applied', e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground outline-none focus:ring-2 focus:ring-primary/20 animate-in fade-in"
                        />
                      )}
                    </div>
                  ) : (
                    <input
                      type="text"
                      spellCheck={true}
                      placeholder="e.g. MIS Executive"
                      value={formData['Designation Applied'] || ''}
                      onChange={(e) => handleChange('Designation Applied', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Client Name</label>
                  {clients && clients.length > 0 ? (
                    <select
                      value={formData['Client Name'] || ''}
                      onChange={(e) => {
                        const selClient = e.target.value;
                        const matched = clients.find((c) => c.clientName === selClient);
                        setFormData((prev) => ({
                          ...prev,
                          'Client Name': selClient,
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
                      value={formData['Client Name'] || ''}
                      onChange={(e) => handleChange('Client Name', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  )}
                </div>

                {!isRecruiterRole && assignableRecruiters.length > 0 && (
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">Assigned HR</label>
                    <select
                      value={formData['Assigned HR'] || ''}
                      onChange={(e) => handleChange('Assigned HR', e.target.value)}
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
                    value={formData['Pipeline Stage'] || 'Unassigned'}
                    onChange={(e) => handleChange('Pipeline Stage', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  >
                    {PIPELINE_STAGES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                {formData['Pipeline Stage'] === 'Interview Scheduled' && (
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">Interview Date * (dd/mm/yyyy)</label>
                    <DateInputIN
                      required
                      value={formData['Interview Date'] || ''}
                      onChange={(iso) => handleChange('Interview Date', iso)}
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
                    value={formData['Current Location']}
                    onChange={(e) => handleChange('Current Location', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Experience</label>
                  <input
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. 2 Years"
                    value={formData['Experience']}
                    onChange={(e) => handleChange('Experience', e.target.value)}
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
                    value={formData['Current Salary']}
                    onChange={(e) => handleChange('Current Salary', e.target.value)}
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
                    value={formData['Expected Salary']}
                    onChange={(e) => handleChange('Expected Salary', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Notice Period</label>
                  <input
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. Immediate / 15 Days"
                    value={formData['Notice Period']}
                    onChange={(e) => handleChange('Notice Period', e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Source</label>
                  <select
                    value={formData['Source']}
                    onChange={(e) => handleChange('Source', e.target.value)}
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
                    value={formData['Industry']}
                    onChange={(e) => handleChange('Industry', e.target.value)}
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
                    value={formData['Remarks']}
                    onChange={(e) => handleChange('Remarks', e.target.value)}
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
                  disabled={submitting}
                  className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 shadow-md shadow-primary/20"
                >
                  {duplicateMatch && (currentUser.role !== 'SUPER_ADMIN' || !allowOverride) ? (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      {submitting ? 'Submitting...' : 'Submit to Duplicate Hold'}
                    </>
                  ) : isRecruiterRole ? (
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
