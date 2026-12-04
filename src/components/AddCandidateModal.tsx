import React, { useState, useEffect } from 'react';
import {
  X,
  AlertTriangle,
  UserPlus,
  Building,
  Phone,
  Mail,
  Briefcase,
  IndianRupee,
  CheckCircle2,
  Send
} from 'lucide-react';
import type { Candidate, Client, DropdownOption, Opening, User } from '../types';
import { PIPELINE_STAGES, type PipelineStage } from '../config';
import { api } from '../services/api';
import { can } from '../services/permissions';
import {
  normalizePhoneNumber,
  isValidIndianMobile,
  normalizePersonName,
  resolveAutoPipelineStage,
  shouldAutoConnectCandidate,
  validateInterviewSchedulingFields
} from '../utils/formatters';

interface AddCandidateModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User;
  candidates: Candidate[];
  dropdowns: Record<string, DropdownOption[]>;
  clients?: Client[];
  openings?: Opening[];
  initialData?: Partial<Candidate>;
  onCandidateAdded: () => void;
}

export const AddCandidateModal: React.FC<AddCandidateModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  candidates = [],
  dropdowns = {},
  clients = [],
  openings = [],
  initialData,
  onCandidateAdded
}) => {
  const [formData, setFormData] = useState<Partial<Candidate>>({
    'Candidate Name': '',
    'Mobile Number': '',
    'Alternate Mobile': '',
    'Email ID': '',
    'Designation Applied': '',
    'Current Location': '',
    'Experience': '',
    'Current Salary': '',
    'Expected Salary': '',
    'Notice Period': '',
    'Source': 'Apna',
    'Client Name': '',
    'Industry': '',
    'Remarks': '',
    'Pipeline Stage': (currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER') ? 'Assigned – Not Called' : 'Unassigned',
    'Assigned HR': (currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER') ? currentUser.name : '',
    'HR Email': (currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER') ? currentUser.email : '',
    'Interview Date': ''
  });

  const [customDesignation, setCustomDesignation] = useState(false);
  const [duplicateMatch, setDuplicateMatch] = useState<Candidate | null>(null);
  const [matchField, setMatchField] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [allowOverride, setAllowOverride] = useState(false);

  // Keyboard Escape listener and scroll lock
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

  useEffect(() => {
    if (initialData) {
      setFormData((prev) => ({ ...prev, ...initialData }));
    }
  }, [initialData]);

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

    const next = { ...formData, [field]: sanitizedValue };

    // Auto-transition: Assigning/unassigning HR syncs Unassigned <-> Assigned – Not Called
    if (field === 'Assigned HR') {
      const autoStage = resolveAutoPipelineStage({
        assignedHR: sanitizedValue,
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
      ...(shouldAutoConnectCandidate({ ...formData, 'Pipeline Stage': nextStage }) ? { 'Connect Status': 'Connect' } : {})
    };

    const isSuperAdmin = currentUser.role === 'SUPER_ADMIN';
    if (duplicateMatch && (!isSuperAdmin || !allowOverride)) {
      // Route duplicate to Lead Approvals / Duplicate Hold queue for management review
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
      const isRecruiterRole = currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER';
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
          <div className="flex items-center gap-2">
            <UserPlus className="h-5 w-5 text-primary" />
            <h2 id="add-candidate-modal-title" className="text-base font-bold text-foreground">
              {(currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER') ? 'Submit Candidate Lead' : 'Add Candidate (Direct to Master)'}
            </h2>
          </div>
          <button type="button" aria-label="Close modal" onClick={onClose} className="p-1 rounded-lg text-muted-foreground hover:bg-muted">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* HR Notice Banner */}
        {currentUser.role === 'HR' && (
          <div className="px-6 py-2.5 bg-blue-50 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300 text-xs">
            <strong>Recruiter Protocol:</strong> Candidates submitted by HR are queued in{' '}
            <strong>Lead Approvals</strong> for admin review before entering Master Data.
          </div>
        )}

        {/* Live Duplicate Warning Card */}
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

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="add-cand-name" className="block text-xs font-semibold text-foreground mb-1">
                Candidate Name *
              </label>
              <input
                id="add-cand-name"
                type="text"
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
                  placeholder="e.g. Basecop Luxury"
                  value={formData['Client Name'] || ''}
                  onChange={(e) => handleChange('Client Name', e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20"
                />
              )}
            </div>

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
                <label className="block text-xs font-semibold text-foreground mb-1">Interview Date *</label>
                <input
                  type="date"
                  required
                  value={formData['Interview Date'] ? formData['Interview Date'].split('T')[0] : ''}
                  onChange={(e) => handleChange('Interview Date', e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-primary bg-background text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/20 animate-in fade-in"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-foreground mb-1">
                Current Location
              </label>
              <input
                type="text"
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
              ) : currentUser.role === 'HR' || currentUser.role === 'HR_RECRUITER' ? (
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
      </div>
    </div>
  );
};
