import React, { useState, useMemo, useEffect } from 'react';
import {
  Building2,
  Phone,
  Plus,
  Edit2,
  Search,
  X,
  Download,
  LayoutGrid,
  Table as TableIcon,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Eye,
  MapPin
} from 'lucide-react';
import type { Candidate, Client, InterviewItem, JoiningRecord, Opening, User as AuthUser } from '../types';
import { api } from '../services/api';
import { downloadCSV, type CSVColumn } from '../utils/csvExport';
import { formatINR, formatPhoneLinkTel, getInitials, matchesFuzzySearch, normalizeOpeningStatus, parseCurrency } from '../utils/formatters';
import { computeClientLiveStats, normalizeClientRecord, type ClientWithLiveStats } from '../utils/crmMetrics';

export const normalizeClient = normalizeClientRecord;

const CLIENTS_VIEW_STORAGE_KEY = 'novapulse_clients_view_mode';

const CLIENT_CSV_COLUMNS: CSVColumn<Client>[] = [
  { key: 'clientId', label: 'Client ID', format: 'text' },
  { key: 'clientName', label: 'Client Name' },
  { key: 'status', label: 'Status' },
  { key: 'industry', label: 'Industry' },
  { key: 'city', label: 'City' },
  { key: 'area', label: 'Area' },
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

type ClientSortField = 'clientName' | 'industry' | 'cityArea' | 'contactPerson' | 'openOpenings' | 'totalJoinings' | 'status';

interface ClientsViewProps {
  clients: Client[];
  openings?: Opening[];
  candidates?: Candidate[];
  joinings?: JoiningRecord[];
  interviews?: InterviewItem[];
  currentUser: AuthUser;
  onRefresh: () => void;
}

function getClientCityArea(cl: Client): string {
  const parts = [cl.city, cl.area].map((s) => String(s || '').trim()).filter(Boolean);
  if (parts.length > 0) return parts.join(', ');
  const addr = String(cl.billingAddress || '').trim();
  if (addr && addr !== '-') return addr.split(',')[0].trim();
  return '';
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
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem(CLIENTS_VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });

  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<'' | 'Active' | 'Inactive'>('');
  const [filterIndustry, setFilterIndustry] = useState('');
  const [sortConfig, setSortConfig] = useState<{ field: ClientSortField; dir: 'asc' | 'desc' }>({
    field: 'clientName',
    dir: 'asc'
  });
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);

  const [selectedClient, setSelectedClient] = useState<ClientWithLiveStats | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [clientFormData, setClientFormData] = useState<Partial<Client>>({});

  useEffect(() => {
    try {
      localStorage.setItem(CLIENTS_VIEW_STORAGE_KEY, viewMode);
    } catch {
      // Ignore storage failures
    }
  }, [viewMode]);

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

  useEffect(() => {
    setCurrentPage(1);
  }, [search, filterStatus, filterIndustry, sortConfig]);

  const isAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';

  const normalizedClients = useMemo(
    () => computeClientLiveStats(clients, openings, candidates, joinings, interviews),
    [clients, openings, candidates, joinings, interviews]
  );

  const industryOptions = useMemo(() => {
    const set = new Set<string>();
    normalizedClients.forEach((c) => {
      const ind = String(c.industry || '').trim();
      if (ind) set.add(ind);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [normalizedClients]);

  const clientsWithCommercialsCount = useMemo(
    () =>
      normalizedClients.filter((cl) => {
        const val = parseCurrency(cl.feeValue);
        return val !== null && val > 0;
      }).length,
    [normalizedClients]
  );

  const filteredAndSorted = useMemo(() => {
    const matched = normalizedClients.filter((cl) => {
      if (filterStatus) {
        const isActive = String(cl.status || 'Active').trim().toLowerCase() === 'active';
        if (filterStatus === 'Active' && !isActive) return false;
        if (filterStatus === 'Inactive' && isActive) return false;
      }
      if (filterIndustry && String(cl.industry || '').trim().toLowerCase() !== filterIndustry.toLowerCase()) {
        return false;
      }
      if (search.trim()) {
        return matchesFuzzySearch(search, [
          cl.clientName,
          cl.contactPerson,
          cl.contactPhone,
          cl.industry,
          cl.clientId,
          cl.city,
          cl.area,
          cl.billingAddress
        ]);
      }
      return true;
    });

    const mult = sortConfig.dir === 'asc' ? 1 : -1;
    return [...matched].sort((a, b) => {
      switch (sortConfig.field) {
        case 'industry':
          return String(a.industry || '').localeCompare(String(b.industry || '')) * mult;
        case 'cityArea':
          return getClientCityArea(a).localeCompare(getClientCityArea(b)) * mult;
        case 'contactPerson':
          return String(a.contactPerson || '').localeCompare(String(b.contactPerson || '')) * mult;
        case 'openOpenings':
          return ((a.activeOpeningsCount || 0) - (b.activeOpeningsCount || 0)) * mult;
        case 'totalJoinings':
          return ((a.joinedCount || 0) - (b.joinedCount || 0)) * mult;
        case 'status':
          return String(a.status || 'Active').localeCompare(String(b.status || 'Active')) * mult;
        case 'clientName':
        default:
          return String(a.clientName || '').localeCompare(String(b.clientName || '')) * mult;
      }
    });
  }, [normalizedClients, filterStatus, filterIndustry, search, sortConfig]);

  const totalItems = filteredAndSorted.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredAndSorted.slice(start, start + pageSize);
  }, [filteredAndSorted, safePage, pageSize]);

  const toggleSort = (field: ClientSortField) => {
    setSortConfig((prev) =>
      prev.field === field ? { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' }
    );
  };

  const renderSortIcon = (field: ClientSortField) => {
    if (sortConfig.field !== field) return <ArrowUpDown className="h-3 w-3 inline ml-1 opacity-40" />;
    return sortConfig.dir === 'asc'
      ? <ArrowUp className="h-3 w-3 inline ml-1 text-primary" />
      : <ArrowDown className="h-3 w-3 inline ml-1 text-primary" />;
  };

  const handleOpenAdd = () => {
    setClientFormData({
      clientName: '',
      status: 'Active',
      city: '',
      area: '',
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
    } catch (err: any) {
      alert('Failed to save client: ' + err.message);
    }
  };

  const handleExportClients = async () => {
    if (!isAdmin) return;
    const nowStamp = new Date().toISOString().slice(0, 10);
    await downloadCSV({
      filename: `NovaPulse_Clients_${nowStamp}.csv`,
      columns: CLIENT_CSV_COLUMNS,
      data: filteredAndSorted,
      moduleName: 'Clients',
      currentUserEmail: currentUser.email
    });
  };

  const renderPhoneCell = (phone: string | undefined) => {
    const tel = formatPhoneLinkTel(phone);
    if (!tel) {
      return <span className="text-muted-foreground">{phone || '—'}</span>;
    }
    return (
      <a
        href={tel}
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline font-mono font-medium"
        title="Calls via Phone Link"
      >
        <Phone className="h-3 w-3 shrink-0" />
        <span>{phone}</span>
      </a>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2 whitespace-nowrap">
            <Building2 className="h-5 w-5 text-primary shrink-0" />
            <span>Client Accounts &amp; Commercials</span>
          </h1>
          <p className="text-xs text-muted-foreground">
            {normalizedClients.length} client{normalizedClients.length === 1 ? '' : 's'} ({clientsWithCommercialsCount} with commercials set
            {filteredAndSorted.length !== normalizedClients.length ? ` · ${filteredAndSorted.length} shown` : ''})
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={handleExportClients}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
                title="Export Clients to CSV"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export</span>
              </button>
              <button
                type="button"
                onClick={handleOpenAdd}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm shadow-primary/20 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" /> Add Client
              </button>
            </>
          )}
        </div>
      </div>

      {/* Filter & View Bar */}
      <div className="p-2.5 rounded-xl border border-border bg-card shadow-sm flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search client name, industry, city, contact..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            spellCheck={true}
            className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none focus:ring-2 focus:ring-primary/20"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear client search"
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <select
          aria-label="Filter clients by status"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value as any)}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="">All Statuses</option>
          <option value="Active">Active</option>
          <option value="Inactive">Inactive</option>
        </select>

        <select
          aria-label="Filter clients by industry"
          value={filterIndustry}
          onChange={(e) => setFilterIndustry(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none max-w-[160px]"
        >
          <option value="">All Industries</option>
          {industryOptions.map((ind) => (
            <option key={ind} value={ind}>{ind}</option>
          ))}
        </select>

        <select
          aria-label="Sort clients"
          value={`${sortConfig.field}:${sortConfig.dir}`}
          onChange={(e) => {
            const [field, dir] = e.target.value.split(':') as [ClientSortField, 'asc' | 'desc'];
            setSortConfig({ field, dir });
          }}
          className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground outline-none"
        >
          <option value="clientName:asc">Client Name A–Z</option>
          <option value="clientName:desc">Client Name Z–A</option>
          <option value="openOpenings:desc">Most Open Openings</option>
          <option value="totalJoinings:desc">Most Joinings</option>
        </select>

        {/* Grid / List Toggle matching OpeningsView style */}
        <div className="flex items-center rounded-lg border border-border p-0.5 bg-muted/40 ml-auto">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
              viewMode === 'grid' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
            title="Grid View"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Grid</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`p-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
              viewMode === 'list' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
            title="List Table View"
          >
            <TableIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">List</span>
          </button>
        </div>
      </div>

      {/* Empty State OR Content */}
      {totalItems === 0 ? (
        <div className="py-12 px-4 text-center text-muted-foreground text-xs bg-card rounded-xl border border-border space-y-2">
          <div className="font-semibold text-foreground">No clients found matching the active filters.</div>
          {(search || filterStatus || filterIndustry) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setFilterStatus('');
                setFilterIndustry('');
              }}
              className="px-3 py-1.5 rounded-lg border border-border bg-muted/40 hover:bg-muted text-foreground font-semibold"
            >
              Clear filters
            </button>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        /* Responsive 4/2/1 Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {paginatedRows.map((cl) => {
            const isActive = String(cl.status || 'Active').trim().toLowerCase() === 'active';
            const cityArea = getClientCityArea(cl);
            return (
              <div
                key={cl.clientId}
                onClick={() => setSelectedClient(cl)}
                className="p-4 rounded-2xl border border-border bg-card shadow-sm hover:shadow-md hover:border-primary/40 transition-all cursor-pointer flex flex-col justify-between space-y-3 group relative"
              >
                <div className="space-y-2.5">
                  {/* Avatar + Name + Status */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="h-9 w-9 rounded-xl bg-primary/15 text-primary flex items-center justify-center font-bold text-xs shrink-0">
                        {getInitials(cl.clientName)}
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-bold text-sm text-foreground truncate group-hover:text-primary transition-colors">
                          {cl.clientName}
                        </h3>
                        <span className="text-[10px] font-mono text-muted-foreground">{cl.clientId}</span>
                      </div>
                    </div>

                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                        isActive
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {isActive ? 'Active' : cl.status || 'Inactive'}
                    </span>
                  </div>

                  {/* Industry + City / Area */}
                  <div className="text-xs text-muted-foreground space-y-1">
                    <div className="truncate font-medium text-foreground/80">{cl.industry || 'General Industry'}</div>
                    {cityArea && (
                      <div className="flex items-center gap-1 text-[11px] truncate">
                        <MapPin className="h-3 w-3 shrink-0" />
                        <span className="truncate">{cityArea}</span>
                      </div>
                    )}
                  </div>

                  {/* Contact Person + Click-to-call */}
                  <div className="text-xs pt-1 border-t border-border/60 space-y-0.5">
                    <div className="font-medium text-foreground truncate">{cl.contactPerson || 'POC Unassigned'}</div>
                    <div className="text-[11px]">{renderPhoneCell(cl.contactPhone)}</div>
                  </div>
                </div>

                {/* Stats Row + Hover Edit */}
                <div className="pt-2.5 border-t border-border flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-4">
                    <div>
                      <span className="font-bold text-primary">{cl.activeOpeningsCount || 0}</span>
                      <span className="text-[10px] text-muted-foreground ml-1">Open</span>
                    </div>
                    <div>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">{cl.joinedCount || 0}</span>
                      <span className="text-[10px] text-muted-foreground ml-1">Joinings</span>
                    </div>
                  </div>

                  {isAdmin && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEdit(cl);
                      }}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-opacity"
                      title="Edit Client"
                      aria-label={`Edit client ${cl.clientName}`}
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Dense Horizontally Scrollable List View */
        <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-muted/60 border-b border-border text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th onClick={() => toggleSort('clientName')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Client Name {renderSortIcon('clientName')}
                  </th>
                  <th onClick={() => toggleSort('industry')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Industry {renderSortIcon('industry')}
                  </th>
                  <th onClick={() => toggleSort('cityArea')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    City / Area {renderSortIcon('cityArea')}
                  </th>
                  <th onClick={() => toggleSort('contactPerson')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Contact Person {renderSortIcon('contactPerson')}
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">Phone</th>
                  <th onClick={() => toggleSort('openOpenings')} className="px-3 py-2.5 whitespace-nowrap text-center cursor-pointer hover:text-foreground">
                    Open Openings {renderSortIcon('openOpenings')}
                  </th>
                  <th onClick={() => toggleSort('totalJoinings')} className="px-3 py-2.5 whitespace-nowrap text-center cursor-pointer hover:text-foreground">
                    Total Joinings {renderSortIcon('totalJoinings')}
                  </th>
                  <th onClick={() => toggleSort('status')} className="px-3 py-2.5 whitespace-nowrap cursor-pointer hover:text-foreground">
                    Status {renderSortIcon('status')}
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginatedRows.map((cl) => {
                  const isActive = String(cl.status || 'Active').trim().toLowerCase() === 'active';
                  return (
                    <tr
                      key={cl.clientId}
                      onClick={() => setSelectedClient(cl)}
                      className="h-[44px] hover:bg-muted/50 cursor-pointer transition-colors"
                    >
                      <td className="px-3 py-1.5 font-semibold text-foreground whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="h-6 w-6 rounded-lg bg-primary/15 text-primary flex items-center justify-center text-[10px] font-bold shrink-0">
                            {getInitials(cl.clientName)}
                          </span>
                          <div>
                            <div>{cl.clientName}</div>
                            <div className="text-[10px] font-mono text-muted-foreground">{cl.clientId}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground whitespace-nowrap">
                        {cl.industry || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground whitespace-nowrap max-w-[160px] truncate">
                        {getClientCityArea(cl) || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-foreground whitespace-nowrap">
                        {cl.contactPerson || '—'}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {renderPhoneCell(cl.contactPhone)}
                      </td>
                      <td className="px-3 py-1.5 text-center font-mono font-bold text-primary whitespace-nowrap">
                        {cl.activeOpeningsCount || 0}
                      </td>
                      <td className="px-3 py-1.5 text-center font-mono font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                        {cl.joinedCount || 0}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            isActive
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {isActive ? 'Active' : cl.status || 'Inactive'}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedClient(cl)}
                            className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
                            title="View Client"
                            aria-label={`View ${cl.clientName}`}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(cl)}
                              className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
                              title="Edit Client"
                              aria-label={`Edit ${cl.clientName}`}
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pagination Controls */}
      {totalItems > 0 && (
        <div className="p-3 rounded-xl border border-border bg-card flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="text-muted-foreground">
            Showing <strong className="text-foreground">{(safePage - 1) * pageSize + 1}</strong> to{' '}
            <strong className="text-foreground">{Math.min(safePage * pageSize, totalItems)}</strong> of{' '}
            <strong className="text-foreground">{totalItems}</strong> clients
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Clients per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setCurrentPage(1);
              }}
              className="px-2 py-1 rounded border border-border bg-background text-xs font-semibold outline-none"
            >
              <option value={12}>12 / page</option>
              <option value={24}>24 / page</option>
              <option value={48}>48 / page</option>
              <option value={100}>100 / page</option>
            </select>

            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded border border-border hover:bg-muted disabled:opacity-40 font-semibold"
            >
              Prev
            </button>
            <span className="font-mono text-muted-foreground">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded border border-border hover:bg-muted disabled:opacity-40 font-semibold"
            >
              Next
            </button>
          </div>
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
                <div className="text-xs text-muted-foreground">
                  {[selectedClient.industry, getClientCityArea(selectedClient)].filter(Boolean).join(' · ')}
                </div>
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
                  {selectedClient.clientOpenings.map((op) => {
                    const st = normalizeOpeningStatus(op.Status);
                    return (
                      <div key={op['Opening ID']} className="flex items-center justify-between p-2 rounded-lg bg-card border border-border/60">
                        <div>
                          <span className="font-mono text-[10px] text-muted-foreground mr-2">{op['Opening ID']}</span>
                          <span className="font-semibold text-foreground">{op['Position / Role']}</span>
                        </div>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            st === 'open'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {st === 'open' ? 'Open' : st === 'on_hold' ? 'On Hold' : 'Closed'}
                        </span>
                      </div>
                    );
                  })}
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

            <div className="pt-3 border-t border-border flex justify-end gap-2">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    const cl = selectedClient;
                    setSelectedClient(null);
                    handleOpenEdit(cl);
                  }}
                  className="px-4 py-2 rounded-lg border border-border text-xs font-semibold hover:bg-muted flex items-center gap-1"
                >
                  <Edit2 className="h-3.5 w-3.5" /> Edit
                </button>
              )}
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                  <label htmlFor="cl-city" className="font-semibold block mb-1">City</label>
                  <input
                    id="cl-city"
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. New Delhi"
                    value={clientFormData.city || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, city: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-area" className="font-semibold block mb-1">Area / Locality</label>
                  <input
                    id="cl-area"
                    type="text"
                    spellCheck={true}
                    placeholder="e.g. Okhla Phase 2"
                    value={clientFormData.area || ''}
                    onChange={(e) => setClientFormData({ ...clientFormData, area: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="cl-status" className="font-semibold block mb-1">Status</label>
                  <select
                    id="cl-status"
                    value={clientFormData.status || 'Active'}
                    onChange={(e) => setClientFormData({ ...clientFormData, status: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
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

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
