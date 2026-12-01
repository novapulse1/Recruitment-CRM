import React, { useState, useEffect } from 'react';
import {
  Briefcase,
  Building2,
  MapPin,
  Clock,
  IndianRupee,
  Users,
  Search,
  Filter,
  Plus,
  Edit2,
  X,
  UserPlus,
  CheckCircle2,
  Download
} from 'lucide-react';
import type { Client, Opening, User } from '../types';
import { api } from '../services/api';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import { normalizeClientRecord } from '../utils/crmMetrics';

const OPENING_CSV_COLUMNS: CSVColumn<Opening>[] = [
  { key: 'Opening ID', label: 'Opening ID', format: 'text' },
  { key: 'Status', label: 'Status' },
  { key: 'Position / Role', label: 'Position / Role' },
  { key: 'Client Name', label: 'Client Name' },
  { key: 'Job Location (City)', label: 'Job Location (City)' },
  { key: 'Salary Slab (₹ / month)', label: 'Salary Slab' },
  { key: 'No. of Vacancies', label: 'No. of Vacancies', format: 'number' },
  { key: 'Skills Required', label: 'Skills Required' },
  { key: 'Qualification', label: 'Qualification' },
  { key: 'Experience Required', label: 'Experience Required' },
  { key: 'Shift / Timings', label: 'Shift / Timings' },
  { key: 'Working Days', label: 'Working Days' },
  { key: 'Interview Mode / Process', label: 'Interview Mode / Process' },
  { key: 'Posted On', label: 'Posted On' }
];

export function normalizeOpening(raw: any): Opening {
  if (!raw) return {} as Opening;
  const openingId = raw['Opening ID'] || raw.openingId || raw.id || '';
  const status = raw['Status'] || raw.status || 'Open';
  const role = raw['Position / Role'] || raw.role || raw.position || raw.positionRole || '';
  const clientName = raw['Client Name'] || raw.clientName || '';
  const location = raw['Job Location (City)'] || raw.location || raw.city || '';
  const officeAddress = raw['Office / Interview Address'] || raw.officeAddress || raw.address || '';
  const skills = raw['Skills Required'] || raw.skillsRequired || raw.skills || '';
  const qualification = raw['Qualification'] || raw.qualification || '';
  const experience = raw['Experience Required'] || raw.experienceRequired || raw.experience || '';
  const rawSalary = raw['Salary Slab (₹ / month)'] ?? raw.salarySlab ?? raw.salary ?? '';
  const salarySlab = rawSalary && String(rawSalary).trim() !== '-' && String(rawSalary).trim() !== '' ? String(rawSalary).trim() : 'Not disclosed';
  const vacancies = raw['No. of Vacancies'] ?? raw.vacancies ?? raw.numberOfVacancies ?? 1;

  return {
    ...raw,
    'Opening ID': openingId,
    'Status': status,
    'Position / Role': role,
    'Client Name': clientName,
    'Job Location (City)': location,
    'Office / Interview Address': officeAddress,
    'Skills Required': skills,
    'Qualification': qualification,
    'Experience Required': experience,
    'Salary Slab (₹ / month)': salarySlab,
    'No. of Vacancies': vacancies !== '' && vacancies !== undefined ? Number(vacancies) || 1 : 1,
    'Shift / Timings': raw['Shift / Timings'] || raw.shiftTimings || raw.shift || 'Day Shift',
    'Working Days': raw['Working Days'] || raw.workingDays || 'Mon–Sat',
    'Interview Mode / Process': raw['Interview Mode / Process'] || raw.interviewMode || 'Face to Face',
    'Other Details / Perks': raw['Other Details / Perks'] || raw.otherDetails || '',
    'Posted On': raw['Posted On'] || raw.postedOn || '',
    'Last Updated': raw['Last Updated'] || raw.lastUpdated || ''
  };
}

interface OpeningsViewProps {
  openings: Opening[];
  clients?: Client[];
  currentUser: User;
  onLineUpCandidate: (opening: Opening) => void;
  onRefresh: () => void;
}

export const OpeningsView: React.FC<OpeningsViewProps> = ({
  openings = [],
  clients = [],
  currentUser,
  onLineUpCandidate,
  onRefresh
}) => {
  const [search, setSearch] = useState('');
  const [filterCity, setFilterCity] = useState('');
  const [filterStatus, setFilterStatus] = useState('Open');
  const [selectedOpening, setSelectedOpening] = useState<Opening | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editFormData, setEditFormData] = useState<Partial<Opening>>({});

  useEffect(() => {
    if (!selectedOpening && !isEditModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isEditModalOpen) setIsEditModalOpen(false);
        else if (selectedOpening) setSelectedOpening(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedOpening, isEditModalOpen]);

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';

  const normalizedClients = (clients || []).map(normalizeClientRecord);
  const normalizedOpenings = (openings || []).map(normalizeOpening);
  const openCount = normalizedOpenings.filter((o) => String(o.Status || '').toLowerCase() === 'open').length;

  const filtered = normalizedOpenings.filter((op) => {
    if (filterStatus && String(op['Status']).toLowerCase() !== filterStatus.toLowerCase()) return false;
    if (filterCity && !op['Job Location (City)']?.toLowerCase().includes(filterCity.toLowerCase())) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        op['Opening ID']?.toLowerCase().includes(q) ||
        op['Position / Role']?.toLowerCase().includes(q) ||
        op['Client Name']?.toLowerCase().includes(q) ||
        op['Skills Required']?.toLowerCase().includes(q) ||
        op['Job Location (City)']?.toLowerCase().includes(q) ||
        op['Office / Interview Address']?.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleOpenAdd = () => {
    setEditFormData({
      'Status': 'Open',
      'Position / Role': '',
      'Client Name': '',
      'Job Location (City)': '',
      'Office / Interview Address': '',
      'Skills Required': '',
      'Qualification': 'Graduate',
      'Experience Required': '1–3 years',
      'Salary Slab (₹ / month)': '',
      'No. of Vacancies': '1',
      'Shift / Timings': 'Day Shift',
      'Working Days': 'Mon–Sat',
      'Interview Mode / Process': 'Face to Face',
      'Other Details / Perks': ''
    });
    setIsEditModalOpen(true);
  };

  const handleOpenEdit = (op: Opening) => {
    setEditFormData(op);
    setIsEditModalOpen(true);
  };

  const handleSaveOpening = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.saveOpening(editFormData);
      alert('Opening saved successfully.');
      setIsEditModalOpen(false);
      onRefresh();
    } catch (err: any) {
      alert('Error saving opening: ' + err.message);
    }
  };

  const handleExportOpenings = async () => {
    if (!isAdmin) return;
    const nowStamp = new Date().toISOString().slice(0, 10);
    await downloadCSV({
      filename: `NovaPulse_Openings_${nowStamp}.csv`,
      columns: OPENING_CSV_COLUMNS,
      data: filtered,
      moduleName: 'Openings',
      currentUserEmail: currentUser.email
    });
  };

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Briefcase className="h-5 w-5 text-primary" />
            Active Job Openings
          </h1>
          <p className="text-xs text-muted-foreground">
            {openCount} open mandate{openCount === 1 ? '' : 's'} ({normalizedOpenings.length} total across clients • {filtered.length} shown)
          </p>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleExportOpenings}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
              title="Export Openings to CSV"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Openings</span>
            </button>
            <button
              onClick={handleOpenAdd}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-md shadow-primary/20"
            >
              <Plus className="h-4 w-4" /> Add Opening
            </button>
          </div>
        )}
      </div>

      {/* Filter Bar */}
      <div className="p-3 rounded-xl border border-border bg-card shadow-sm flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search role, skills, client..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
          />
        </div>

        <select
          aria-label="Filter openings by status"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
          className="px-3 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Statuses</option>
          <option value="Open">Open Only</option>
          <option value="Hold">On Hold</option>
          <option value="Closed">Closed</option>
        </select>
      </div>

      {/* Cards Grid */}
      {filtered.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground text-xs bg-card rounded-xl border border-border">
          No job openings found matching the criteria.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((op) => (
          <div
            key={op['Opening ID']}
            className="p-5 rounded-2xl border border-border bg-card shadow-sm hover:shadow-md transition-all flex flex-col justify-between space-y-4"
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                    {op['Opening ID']}
                  </span>
                  <h3 className="font-bold text-base text-foreground mt-1.5 leading-snug">
                    {op['Position / Role']}
                  </h3>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-primary mt-0.5">
                    <Building2 className="h-3.5 w-3.5" /> {op['Client Name']}
                  </div>
                </div>

                <span
                  className={`text-[10px] font-bold px-2.5 py-1 rounded-full ${
                    op['Status'] === 'Open'
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {op['Status']}
                </span>
              </div>

              {/* Location & Perks */}
              <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span>{op['Job Location (City)'] || 'Not specified'}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <IndianRupee className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span className="font-semibold text-foreground">{op['Salary Slab (₹ / month)']}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span>{op['No. of Vacancies']} Vacanc{op['No. of Vacancies'] === 1 ? 'y' : 'ies'}</span>
                </div>
              </div>

              {/* Skills */}
              {op['Skills Required'] && (
                <div className="mt-3 text-[11px] bg-muted/30 p-2.5 rounded-lg border border-border/50 text-muted-foreground line-clamp-2">
                  <strong>Skills:</strong> {op['Skills Required']}
                </div>
              )}
            </div>

            {/* Bottom Actions */}
            <div className="pt-3 border-t border-border flex items-center justify-between gap-2">
              <button
                onClick={() => setSelectedOpening(op)}
                className="text-xs text-muted-foreground hover:text-foreground font-medium"
              >
                View Details
              </button>

              <div className="flex items-center gap-2">
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(op)}
                    className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
                    title="Edit Opening"
                    aria-label={`Edit opening ${op['Opening ID']} ${op['Position / Role']}`}
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                  </button>
                )}

                {/* Line Up Candidate Button */}
                <button
                  onClick={() => onLineUpCandidate(op)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm"
                >
                  <UserPlus className="h-3.5 w-3.5" /> Line up
                </button>
              </div>
            </div>
          </div>
        ))}
        </div>
      )}

      {/* Opening Details Modal */}
      {selectedOpening && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="opening-details-title"
          onClick={() => setSelectedOpening(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4 max-h-[85vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between">
              <div>
                <span className="text-xs font-mono text-muted-foreground font-semibold">
                  {selectedOpening['Opening ID']}
                </span>
                <h2 id="opening-details-title" className="text-lg font-bold text-foreground mt-1">
                  {selectedOpening['Position / Role']}
                </h2>
                <div className="text-sm font-semibold text-primary">{selectedOpening['Client Name'] || '—'}</div>
              </div>
              <button
                type="button"
                aria-label="Close opening details"
                onClick={() => setSelectedOpening(null)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs bg-muted/20 p-4 rounded-xl border border-border">
              <div><strong>Location:</strong> {selectedOpening['Job Location (City)'] || '—'}</div>
              <div><strong>Salary:</strong> {selectedOpening['Salary Slab (₹ / month)'] || '—'}</div>
              <div><strong>Experience:</strong> {selectedOpening['Experience Required'] || '—'}</div>
              <div><strong>Qualification:</strong> {selectedOpening['Qualification'] || '—'}</div>
              <div><strong>Timings:</strong> {selectedOpening['Shift / Timings'] || '—'}</div>
              <div><strong>Working Days:</strong> {selectedOpening['Working Days'] || '—'}</div>
              <div><strong>Vacancies:</strong> {selectedOpening['No. of Vacancies'] ?? '—'}</div>
              <div><strong>Process:</strong> {selectedOpening['Interview Mode / Process'] || '—'}</div>
            </div>

            {selectedOpening['Office / Interview Address'] && (
              <div className="text-xs space-y-1">
                <strong>Interview / Office Address:</strong>
                <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/50">
                  {selectedOpening['Office / Interview Address']}
                </p>
              </div>
            )}

            {selectedOpening['Skills Required'] && (
              <div className="text-xs space-y-1">
                <strong>Skills Required:</strong>
                <p className="text-muted-foreground bg-muted/30 p-2.5 rounded-lg border border-border/50">
                  {selectedOpening['Skills Required']}
                </p>
              </div>
            )}

            <div className="pt-4 border-t border-border flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setSelectedOpening(null)}
                className="px-4 py-2 rounded-lg border border-border text-xs font-semibold hover:bg-muted"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const op = selectedOpening;
                  setSelectedOpening(null);
                  onLineUpCandidate(op);
                }}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
              >
                <UserPlus className="h-4 w-4" /> Line up Candidate
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Add/Edit Opening Modal */}
      {isEditModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="opening-edit-title"
          onClick={() => setIsEditModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 id="opening-edit-title" className="text-base font-bold text-foreground">
                {editFormData['Opening ID'] ? `Edit Opening (${editFormData['Opening ID']})` : 'New Opening'}
              </h2>
              <button
                type="button"
                aria-label="Close edit opening modal"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveOpening} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="op-role" className="font-semibold block mb-1">Role / Position *</label>
                  <input
                    id="op-role"
                    type="text"
                    required
                    value={editFormData['Position / Role'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Position / Role': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-client" className="font-semibold block mb-1">Client *</label>
                  {normalizedClients.length > 0 ? (
                    <select
                      id="op-client"
                      required
                      value={editFormData.clientId || editFormData['Client Name'] || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const match = normalizedClients.find(
                          (c) => c.clientId === val || c.clientName === val
                        );
                        setEditFormData({
                          ...editFormData,
                          clientId: match?.clientId || '',
                          'Client Name': match?.clientName || val
                        });
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    >
                      <option value="">Select Client from Master...</option>
                      {normalizedClients.map((c) => (
                        <option key={c.clientId || c.clientName} value={c.clientId || c.clientName}>
                          {c.clientName} {c.clientId ? `(${c.clientId})` : ''}
                        </option>
                      ))}
                      {editFormData['Client Name'] &&
                        !normalizedClients.some(
                          (c) =>
                            c.clientId === editFormData.clientId ||
                            c.clientName.toLowerCase() === String(editFormData['Client Name']).toLowerCase()
                        ) && (
                          <option value={editFormData['Client Name']}>
                            {editFormData['Client Name']} (Unlinked Legacy)
                          </option>
                        )}
                    </select>
                  ) : (
                    <input
                      id="op-client"
                      type="text"
                      required
                      value={editFormData['Client Name'] || ''}
                      onChange={(e) => setEditFormData({ ...editFormData, 'Client Name': e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  )}
                </div>
                <div>
                  <label htmlFor="op-city" className="font-semibold block mb-1">Location (City)</label>
                  <input
                    id="op-city"
                    type="text"
                    value={editFormData['Job Location (City)'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Job Location (City)': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-salary" className="font-semibold block mb-1">Salary Slab (₹ / month)</label>
                  <input
                    id="op-salary"
                    type="text"
                    value={editFormData['Salary Slab (₹ / month)'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Salary Slab (₹ / month)': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-exp" className="font-semibold block mb-1">Experience Required</label>
                  <input
                    id="op-exp"
                    type="text"
                    placeholder="e.g. 1–3 years"
                    value={editFormData['Experience Required'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Experience Required': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-qual" className="font-semibold block mb-1">Qualification</label>
                  <input
                    id="op-qual"
                    type="text"
                    placeholder="e.g. Graduate / 12th Pass"
                    value={editFormData['Qualification'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, Qualification: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-timings" className="font-semibold block mb-1">Shift / Timings</label>
                  <input
                    id="op-timings"
                    type="text"
                    placeholder="e.g. 9:30 AM – 6:30 PM"
                    value={editFormData['Shift / Timings'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Shift / Timings': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-days" className="font-semibold block mb-1">Working Days</label>
                  <input
                    id="op-days"
                    type="text"
                    placeholder="e.g. Mon–Sat"
                    value={editFormData['Working Days'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Working Days': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="op-process" className="font-semibold block mb-1">Interview Mode / Process</label>
                  <input
                    id="op-process"
                    type="text"
                    placeholder="e.g. Face to Face / Telephonic + F2F"
                    value={editFormData['Interview Mode / Process'] || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, 'Interview Mode / Process': e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="op-status" className="font-semibold block mb-1">Status</label>
                    <select
                      id="op-status"
                      value={editFormData['Status'] || 'Open'}
                      onChange={(e) => setEditFormData({ ...editFormData, Status: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    >
                      <option value="Open">Open</option>
                      <option value="Hold">Hold</option>
                      <option value="Closed">Closed</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="op-vacancies" className="font-semibold block mb-1">Vacancies</label>
                    <input
                      id="op-vacancies"
                      type="number"
                      min={1}
                      value={editFormData['No. of Vacancies'] || '1'}
                      onChange={(e) => setEditFormData({ ...editFormData, 'No. of Vacancies': e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="op-address" className="font-semibold block mb-1">Office / Interview Address</label>
                <textarea
                  id="op-address"
                  rows={2}
                  value={editFormData['Office / Interview Address'] || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, 'Office / Interview Address': e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
                />
              </div>

              <div>
                <label htmlFor="op-skills" className="font-semibold block mb-1">Skills Required</label>
                <textarea
                  id="op-skills"
                  rows={2}
                  value={editFormData['Skills Required'] || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, 'Skills Required': e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm resize-none"
                />
              </div>

              <div className="pt-3 border-t border-border flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-border font-semibold hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90"
                >
                  Save Opening
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
