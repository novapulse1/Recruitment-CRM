import React, { useState, useMemo, useEffect } from 'react';
import {
  Building2,
  Phone,
  Mail,
  User,
  Plus,
  Edit2,
  FileText,
  Percent,
  Calendar,
  CheckCircle2,
  Clock,
  Search,
  X,
  Download
} from 'lucide-react';
import type { Candidate, Client, InterviewItem, JoiningRecord, Opening, User as AuthUser } from '../types';
import { api } from '../services/api';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import { formatINR, parseCurrency } from '../utils/formatters';
import { computeClientLiveStats, normalizeClientRecord, type ClientWithLiveStats } from '../utils/crmMetrics';

const CLIENT_CSV_COLUMNS: CSVColumn<Client>[] = [
  { key: 'clientId', label: 'Client ID', format: 'text' },
  { key: 'clientName', label: 'Client Name' },
  { key: 'status', label: 'Status' },
  { key: 'industry', label: 'Industry' },
  { key: 'feeType', label: 'Fee Type' },
  { key: 'feeValue', label: 'Fee Value', format: 'number' },
  { key: 'invoiceAfterDays', label: 'Invoice After (Days)', format: 'number' },
  { key: 'replacementPeriodDays', label: 'Replacement Period (Days)', format: 'number' },
  { key: 'gstPercent', label: 'GST %', format: 'number' },
  { key: 'contactPerson', label: 'Contact Person' },
  { key: 'contactPhone', label: 'Contact Phone', format: 'text' },
  { key: 'contactEmail', label: 'Contact Email' },
  { key: 'payrollType', label: 'Payroll Type' },
  { key: 'billingAddress', label: 'Billing Address' },
  { key: 'gstNo', label: 'GST Number', format: 'text' }
];

export const normalizeClient = normalizeClientRecord;

interface ClientsViewProps {
  clients: Client[];
  openings?: Opening[];
  candidates?: Candidate[];
  joinings?: JoiningRecord[];
  interviews?: InterviewItem[];
  currentUser: AuthUser;
  onRefresh: () => void;
}

export const ClientsView: React.FC<ClientsViewProps> = ({
  clients = [],
  openings = [],
  candidates = [],
  joinings = [],
  interviews = [],
  currentUser,
  onRefresh
}) => {
  const [search, setSearch] = useState('');
  const [selectedClient, setSelectedClient] = useState<ClientWithLiveStats | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [clientFormData, setClientFormData] = useState<Partial<Client>>({});

  useEffect(() => {
    if (!selectedClient && !isEditModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isEditModalOpen) setIsEditModalOpen(false);
        else if (selectedClient) setSelectedClient(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedClient, isEditModalOpen]);

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';

  const normalizedClients = useMemo(
    () => computeClientLiveStats(clients, openings, candidates, joinings, interviews),
    [clients, openings, candidates, joinings, interviews]
  );

  const clientsWithCommercialsCount = useMemo(
    () => normalizedClients.filter((cl) => {
      const val = parseCurrency(cl.feeValue);
      return val !== null && val > 0;
    }).length,
    [normalizedClients]
  );

  const filtered = normalizedClients.filter((cl) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      cl.clientName?.toLowerCase().includes(q) ||
      cl.contactPerson?.toLowerCase().includes(q) ||
      cl.industry?.toLowerCase().includes(q) ||
      cl.clientId?.toLowerCase().includes(q)
    );
  });

  const handleOpenAdd = () => {
    setClientFormData({
      clientName: '',
      status: 'Active',
      feeType: 'Percentage',
      feeValue: '8.33',
      invoiceAfterDays: 30,
      replacementPeriodDays: 90,
      gstPercent: 18,
      contactPerson: '',
      contactEmail: '',
      contactPhone: '',
      billingAddress: '',
      agreementNotes: '',
      industry: 'IT / Software',
      hiringStatus: 'Open',
      payrollType: 'Novapulse',
      agreement: 'Yes',
      gstNo: '',
      secondaryPOCName: '',
      secondaryPOCNumber: '',
      remarks: ''
    });
    setIsEditModalOpen(true);
  };

  const handleOpenEdit = (cl: Client) => {
    setClientFormData(cl);
    setIsEditModalOpen(true);
  };

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.saveClient(clientFormData);
      alert('Client saved successfully.');
      setIsEditModalOpen(false);
      onRefresh();
    } catch (e: any) {
      alert('Failed to save client: ' + e.message);
    }
  };

  const handleExportClients = async () => {
    if (!isAdmin) return;
    const nowStamp = new Date().toISOString().slice(0, 10);
    await downloadCSV({
      filename: `NovaPulse_Clients_${nowStamp}.csv`,
      columns: CLIENT_CSV_COLUMNS,
      data: filtered,
      moduleName: 'Clients',
      currentUserEmail: currentUser.email
    });
  };

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <Building2 className="h-5 w-5 text-primary" />
            Client Accounts & Commercials
          </h1>
          <p className="text-xs text-muted-foreground">
            {normalizedClients.length} client{normalizedClients.length === 1 ? '' : 's'} ({clientsWithCommercialsCount} with commercials set{filtered.length !== normalizedClients.length ? ` • ${filtered.length} shown` : ''})
          </p>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleExportClients}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
              title="Export Clients to CSV"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Clients</span>
            </button>
            <button
              onClick={handleOpenAdd}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-md shadow-primary/20"
            >
              <Plus className="h-4 w-4" /> Add Client
            </button>
          </div>
        )}
      </div>

      {/* Search */}
      <div className="p-3 rounded-xl border border-border bg-card shadow-sm">
        <div className="relative max-w-md">
          <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by client name, contact, industry..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
          />
        </div>
      </div>

      {/* Cards Grid */}
      {filtered.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground text-xs bg-card rounded-xl border border-border">
          No clients found matching the search criteria.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((cl) => (
          <div
            key={cl.clientId}
            className="p-5 rounded-2xl border border-border bg-card shadow-sm hover:shadow-md transition-all flex flex-col justify-between space-y-4"
          >
            <div>
              <div className="flex items-start justify-between">
                <div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground font-semibold">
                    {cl.clientId}
                  </span>
                  <h3 className="font-bold text-base text-foreground mt-1 leading-snug">
                    {cl.clientName}
                  </h3>
                  <div className="text-xs text-muted-foreground">{cl.industry || 'General Industry'}</div>
                </div>

                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    cl.status === 'Active'
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {cl.status}
                </span>
              </div>

              {/* Commercial Terms Badge Grid */}
              <div className="grid grid-cols-2 gap-2 mt-4 text-[11px] bg-muted/20 p-2.5 rounded-xl border border-border/50">
                <div>
                  <span className="text-muted-foreground">Fee Model:</span>
                  <div className="font-semibold text-foreground">
                    {cl.feeValue
                      ? cl.feeType === 'Percentage'
                        ? `${cl.feeValue}% CTC`
                        : `₹ ${cl.feeValue} Flat`
                      : 'Not set'}{' '}
                    {cl.feeValue && `(+${cl.gstPercent || 18}% GST)`}
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">Invoice Due:</span>
                  <div className="font-semibold text-foreground">
                    {cl.invoiceAfterDays ? `${cl.invoiceAfterDays} Days post-join` : 'Not set'}
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">Replacement:</span>
                  <div className="font-semibold text-foreground">
                    {cl.replacementPeriodDays ? `${cl.replacementPeriodDays} Days` : 'Not set'}
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">Payroll:</span>
                  <div className="font-semibold text-foreground">{cl.payrollType || 'Novapulse'}</div>
                </div>
              </div>

              {/* Performance Metrics */}
              <div className="flex items-center justify-between mt-3 text-xs border-t border-border pt-3">
                <div className="text-center">
                  <div className="font-bold text-primary">{cl.activeOpeningsCount || 0}</div>
                  <div className="text-[10px] text-muted-foreground">Open Roles</div>
                </div>
                <div className="text-center">
                  <div className="font-bold text-blue-600 dark:text-blue-400">{cl.linedUpCount || 0}</div>
                  <div className="text-[10px] text-muted-foreground">Lined up</div>
                </div>
                <div className="text-center">
                  <div className="font-bold text-indigo-600 dark:text-indigo-400">{cl.selectedCount || 0}</div>
                  <div className="text-[10px] text-muted-foreground">Selected</div>
                </div>
                <div className="text-center">
                  <div className="font-bold text-emerald-600 dark:text-emerald-400">{cl.joinedCount || 0}</div>
                  <div className="text-[10px] text-muted-foreground">Joined</div>
                </div>
              </div>
            </div>

            {/* POC & Actions */}
            <div className="pt-3 border-t border-border flex items-center justify-between">
              <div className="text-xs">
                <div className="font-medium text-foreground">{cl.contactPerson || 'POC Unassigned'}</div>
                <div className="text-[11px] text-muted-foreground">{cl.contactPhone || '-'}</div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setSelectedClient(cl)}
                  className="text-xs text-muted-foreground hover:text-foreground font-medium"
                >
                  Details
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(cl)}
                    className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
                    title="Edit Client"
                    aria-label={`Edit client ${cl.clientName}`}
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        </div>
      )}

      {/* Detail Modal */}
      {selectedClient && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="client-details-title"
          onClick={() => setSelectedClient(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4 max-h-[85vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between">
              <div>
                <span className="text-xs font-mono text-muted-foreground">{selectedClient.clientId}</span>
                <h2 id="client-details-title" className="text-lg font-bold text-foreground mt-0.5">{selectedClient.clientName}</h2>
                <div className="text-xs text-muted-foreground">{selectedClient.industry}</div>
              </div>
              <button
                type="button"
                aria-label="Close client details"
                onClick={() => setSelectedClient(null)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="bg-muted/20 p-4 rounded-xl border border-border text-xs space-y-2">
              <h4 className="font-bold uppercase tracking-wider text-muted-foreground">Commercial Agreement</h4>
              <div className="grid grid-cols-2 gap-2">
                <div>Fee Type: <strong>{selectedClient.feeType || 'Not set'}</strong></div>
                <div>
                  Fee Value:{' '}
                  <strong>
                    {selectedClient.feeValue
                      ? String(selectedClient.feeType || '').toLowerCase().includes('percent')
                        ? `${selectedClient.feeValue}% CTC`
                        : formatINR(selectedClient.feeValue, 'Not set')
                      : 'Not set'}
                  </strong>
                </div>
                <div>GST %: <strong>{selectedClient.gstPercent || 18}%</strong></div>
                <div>GST No: <strong>{selectedClient.gstNo || '-'}</strong></div>
                <div>Invoice After: <strong>{selectedClient.invoiceAfterDays ? `${selectedClient.invoiceAfterDays} Days` : 'Not set'}</strong></div>
                <div>Replacement Period: <strong>{selectedClient.replacementPeriodDays ? `${selectedClient.replacementPeriodDays} Days` : 'Not set'}</strong></div>
              </div>
              {selectedClient.agreementNotes && (
                <div className="pt-2 border-t border-border mt-2">
                  <strong>Notes:</strong> {selectedClient.agreementNotes}
                </div>
              )}
            </div>

            <div className="bg-muted/20 p-4 rounded-xl border border-border text-xs space-y-2">
              <h4 className="font-bold uppercase tracking-wider text-muted-foreground">Points of Contact (POC)</h4>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-muted-foreground">Primary POC:</div>
                  <strong>{selectedClient.contactPerson || '-'}</strong>
                  <div>{selectedClient.contactPhone || '-'}</div>
                  <div>{selectedClient.contactEmail || '-'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Secondary POC:</div>
                  <strong>{selectedClient.secondaryPOCName || '-'}</strong>
                  <div>{selectedClient.secondaryPOCNumber || '-'}</div>
                </div>
              </div>
              {selectedClient.billingAddress && (
                <div className="pt-2 border-t border-border mt-2">
                  <strong>Billing Address:</strong> {selectedClient.billingAddress}
                </div>
              )}
            </div>

            {/* Client Openings */}
            <div className="bg-muted/20 p-4 rounded-xl border border-border text-xs space-y-2">
              <h4 className="font-bold uppercase tracking-wider text-muted-foreground">
                Openings ({selectedClient.clientOpenings.length})
              </h4>
              {selectedClient.clientOpenings.length === 0 ? (
                <div className="text-muted-foreground italic">No openings linked to this client yet.</div>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {selectedClient.clientOpenings.map((op) => (
                    <div key={op['Opening ID']} className="flex items-center justify-between p-2 rounded-lg bg-card border border-border/60">
                      <div>
                        <span className="font-mono text-[10px] text-muted-foreground mr-2">{op['Opening ID']}</span>
                        <span className="font-semibold text-foreground">{op['Position / Role']}</span>
                      </div>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        String(op.Status).toLowerCase() === 'open'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-muted text-muted-foreground'
                      }`}>
                        {op.Status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Client Placements */}
            <div className="bg-muted/20 p-4 rounded-xl border border-border text-xs space-y-2">
              <h4 className="font-bold uppercase tracking-wider text-muted-foreground">
                Joined Placements ({selectedClient.clientPlacements.length})
              </h4>
              {selectedClient.clientPlacements.length === 0 ? (
                <div className="text-muted-foreground italic">No joined placements recorded yet.</div>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {selectedClient.clientPlacements.map((pl) => (
                    <div key={pl.candidateId} className="flex items-center justify-between p-2 rounded-lg bg-card border border-border/60">
                      <div>
                        <span className="font-mono text-[10px] text-muted-foreground mr-2">{pl.candidateId}</span>
                        <span className="font-semibold text-foreground">{pl.candidateName}</span>
                        <span className="text-muted-foreground ml-2">({pl.designation})</span>
                      </div>
                      <span className="font-mono text-muted-foreground">{pl.joiningDate}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-border flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedClient(null)}
                className="px-4 py-2 rounded-lg border border-border text-xs font-semibold hover:bg-muted"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Add/Edit Modal */}
      {isEditModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="client-edit-title"
          onClick={() => setIsEditModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-card rounded-2xl border border-border shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 id="client-edit-title" className="text-base font-bold text-foreground">
                {clientFormData.clientId ? `Edit Client (${clientFormData.clientId})` : 'New Client'}
              </h2>
              <button
                type="button"
                aria-label="Close edit client modal"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveClient} className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cl-name" className="font-semibold block mb-1">Client Name *</label>
                  <input
                    id="cl-name"
                    type="text"
                    spellCheck={true}
                    required
                    value={clientFormData.clientName || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, clientName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-ind" className="font-semibold block mb-1">Industry</label>
                  <input
                    id="cl-ind"
                    type="text"
                    spellCheck={true}
                    value={clientFormData.industry || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, industry: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-fee-type" className="font-semibold block mb-1">Fee Type</label>
                  <select
                    id="cl-fee-type"
                    value={clientFormData.feeType || 'Percentage'}
                    onChange={(e) => setClientFormData({ ...clientFormData, feeType: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  >
                    <option value="Percentage">Percentage (% CTC)</option>
                    <option value="Fixed">Fixed Amount (₹ Flat)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cl-fee-val" className="font-semibold block mb-1">Fee Value (% or ₹)</label>
                  <input
                    id="cl-fee-val"
                    type="text"
                    value={clientFormData.feeValue || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, feeValue: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-inv-days" className="font-semibold block mb-1">Invoice After Joining (Days)</label>
                  <input
                    id="cl-inv-days"
                    type="number"
                    min={0}
                    value={clientFormData.invoiceAfterDays ?? 30}
                    onChange={(e) => setClientFormData({ ...clientFormData, invoiceAfterDays: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-rep-days" className="font-semibold block mb-1">Replacement Period (Days)</label>
                  <input
                    id="cl-rep-days"
                    type="number"
                    min={0}
                    value={clientFormData.replacementPeriodDays ?? 90}
                    onChange={(e) => setClientFormData({ ...clientFormData, replacementPeriodDays: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-gst" className="font-semibold block mb-1">GST %</label>
                  <input
                    id="cl-gst"
                    type="number"
                    min={0}
                    value={clientFormData.gstPercent ?? 18}
                    onChange={(e) => setClientFormData({ ...clientFormData, gstPercent: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-gst-no" className="font-semibold block mb-1">GST Number</label>
                  <input
                    id="cl-gst-no"
                    type="text"
                    value={clientFormData.gstNo || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, gstNo: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="cl-poc-name" className="font-semibold block mb-1">POC Name</label>
                  <input
                    id="cl-poc-name"
                    type="text"
                    value={clientFormData.contactPerson || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, contactPerson: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-poc-phone" className="font-semibold block mb-1">POC Phone</label>
                  <input
                    id="cl-poc-phone"
                    type="text"
                    value={clientFormData.contactPhone || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, contactPhone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-poc-email" className="font-semibold block mb-1">POC Email</label>
                  <input
                    id="cl-poc-email"
                    type="email"
                    value={clientFormData.contactEmail || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, contactEmail: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="cl-addr" className="font-semibold block mb-1">Billing Address</label>
                <textarea
                  id="cl-addr"
                  rows={2}
                  spellCheck={true}
                  value={clientFormData.billingAddress || ''}
                  onChange={(e) => setClientFormData({ ...clientFormData, billingAddress: e.target.value })}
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
                  Save Client
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
