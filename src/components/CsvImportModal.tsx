import React, { useState, useEffect, useMemo, useRef } from 'react';
import Papa from 'papaparse';
import {
  X,
  UploadCloud,
  FileText,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Download,
  Search,
  ArrowLeft,
  ChevronRight,
  RefreshCw,
  AlertCircle,
  ExternalLink
} from 'lucide-react';
import type { Candidate, Client, DropdownOption, HRRecord, RBACUser, User } from '../types';
import { api } from '../services/api';
import { parseCandidateIdNumber, isValidCandidateId } from '../utils/formatters';
import { STANDARD_FIELDS, type StandardFieldDef } from '../utils/csvImportSchema';
import {
  validateAndNormalizeCsvRows,
  buildCsvImportPlan,
  type CsvRejectedRow,
  type CsvValidationRow
} from '../utils/csvImportEngine';

export interface CsvImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User;
  existingCandidates: Candidate[];
  clients?: Client[];
  dropdowns?: Record<string, DropdownOption[]>;
  uniqueHRs?: string[];
  hrs?: HRRecord[];
  users?: (User | RBACUser)[];
  onSuccess: () => void;
  onViewCandidate?: (candidateId: string) => void;
}

type ImportStep = 'upload' | 'mapping' | 'preview' | 'importing' | 'complete';

export const CsvImportModal: React.FC<CsvImportModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  existingCandidates = [],
  clients = [],
  dropdowns = {},
  uniqueHRs = [],
  hrs = [],
  users = [],
  onSuccess,
  onViewCandidate
}) => {
  const isSuperAdmin = currentUser.role === 'SUPER_ADMIN';
  const [step, setStep] = useState<ImportStep>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [csvRawData, setCsvRawData] = useState<Record<string, any>[]>([]);
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({}); // CSV Header -> Standard Field Key
  const [upsertById, setUpsertById] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [remoteExistingIds, setRemoteExistingIds] = useState<Set<string>>(new Set());
  const [checkingRemoteIds, setCheckingRemoteIds] = useState<boolean>(false);
  const [clientRemaps, setClientRemaps] = useState<Record<string, string>>({}); // Unknown Client Name -> Master Client Name / ''

  // Preview filtering & search
  const [previewFilter, setPreviewFilter] = useState<'all' | 'ready' | 'upsert' | 'duplicate' | 'error'>('all');
  const [previewSearch, setPreviewSearch] = useState('');

  // Execution & Progress
  const [importProgress, setImportProgress] = useState<{ current: number; total: number; percent: number }>({
    current: 0,
    total: 0,
    percent: 0
  });
  const [importResult, setImportResult] = useState<{
    createdCount: number;
    updatedCount: number;
    rejectedRows: CsvRejectedRow[];
    failedCount: number;
    errors: { id?: string; error: string }[];
    failedCreate?: Candidate[];
    failedUpdate?: { candidateId: string; patch: Partial<Candidate> }[];
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Reset state when modal opens/closes
  useEffect(() => {
    if (isOpen) {
      setStep('upload');
      setFile(null);
      setCsvHeaders([]);
      setCsvRawData([]);
      setColumnMapping({});
      setUpsertById(false);
      setModalError(null);
      setRemoteExistingIds(new Set());
      setCheckingRemoteIds(false);
      setClientRemaps({});
      setPreviewFilter('all');
      setPreviewSearch('');
      setImportProgress({ current: 0, total: 0, percent: 0 });
      setImportResult(null);
    }
  }, [isOpen]);

  // Keyboard Escape listener and scroll lock
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && step !== 'importing') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen, onClose, step]);

  // Available client names for validation and dropdowns
  const availableClientNames = useMemo(() => {
    return Array.from(new Set(clients.map((c) => c.clientName || c['Client Name']).filter(Boolean))).sort();
  }, [clients]);

  // Allowed role names from dropdown configuration for role synonym normalization
  const allowedRoles = useMemo(() => {
    const roleOpts = [
      ...(dropdowns['Designation Applied'] || []),
      ...(dropdowns['Roles'] || []),
      ...(dropdowns['Role'] || [])
    ];
    return Array.from(
      new Set(
        roleOpts
          .filter((o) => !o.Active || o.Active === 'Yes' || o.Active === 'Active')
          .map((o) => String(o.Option || '').trim())
          .filter(Boolean)
      )
    );
  }, [dropdowns]);

  // Batch-check any Candidate IDs present in the CSV against Firestore (30 IDs per `in` query)
  useEffect(() => {
    if (step !== 'preview') return;
    const idCol = Object.entries(columnMapping).find(([, std]) => std === 'candidateId')?.[0];
    if (!idCol) {
      setRemoteExistingIds(new Set());
      return;
    }

    const csvIds = Array.from(
      new Set(
        csvRawData
          .map((r) => String(r[idCol] || '').trim().toUpperCase())
          .filter((id) => isValidCandidateId(id))
      )
    );
    if (csvIds.length === 0) {
      setRemoteExistingIds(new Set());
      return;
    }

    let cancelled = false;
    setCheckingRemoteIds(true);
    api
      .batchCheckExistingCandidateIds(csvIds)
      .then((found) => {
        if (!cancelled) setRemoteExistingIds(found);
      })
      .catch((err) => {
        console.warn('[CsvImportModal] Failed batched ID collision check:', err);
      })
      .finally(() => {
        if (!cancelled) setCheckingRemoteIds(false);
      });

    return () => {
      cancelled = true;
    };
  }, [step, columnMapping, csvRawData]);

  // Download Sample CSV Template with UTF-8 BOM
  const handleDownloadTemplate = () => {
    const headers = STANDARD_FIELDS.map((f) => f.key);
    const sampleRow1 = [
      'Aakash Sharma',
      '9876543210',
      '9876543211',
      'aakash.sharma@example.com',
      'Software Engineer',
      'Bengaluru',
      '3 Years',
      '₹ 6,00,000',
      '₹ 9,00,000',
      '30 Days',
      'LinkedIn',
      availableClientNames[0] || 'NovaPulse Tech',
      uniqueHRs[0] || 'Anshu',
      'Assigned – Not Called',
      'Experienced in React and Node.js',
      'IT & Software'
    ];
    const sampleRow2 = [
      'Pooja Verma',
      '9123456780',
      '',
      'pooja.verma@example.com',
      'HR Specialist',
      'Mumbai',
      '5 Years',
      '₹ 8,00,000',
      '₹ 12,00,000',
      'Immediate',
      'Naukri',
      availableClientNames[1] || 'Apex Solutions',
      uniqueHRs[1] || 'Jigyasha',
      'Unassigned',
      'Immediate joiner with recruitment experience',
      'HR & Operations'
    ];

    const escapeVal = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const csvContent =
      '\uFEFF' +
      [
        headers.map(escapeVal).join(','),
        sampleRow1.map(escapeVal).join(','),
        sampleRow2.map(escapeVal).join(',')
      ].join('\r\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'NovaPulse_Candidate_Import_Template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Auto-match CSV headers to Standard Fields
  const autoDetectMapping = (headers: string[]): Record<string, string> => {
    const mapping: Record<string, string> = {};
    const usedStandardFields = new Set<string>();

    headers.forEach((header) => {
      const cleanHeader = header.toLowerCase().replace(/[^a-z0-9]/g, '');

      for (const field of STANDARD_FIELDS) {
        if (usedStandardFields.has(field.key)) continue;

        const cleanKey = field.key.toLowerCase().replace(/[^a-z0-9]/g, '');
        const isDirectMatch = cleanHeader === cleanKey;
        const isAliasMatch = field.aliases.some(
          (alias) => cleanHeader === alias.replace(/[^a-z0-9]/g, '')
        );

        if (isDirectMatch || isAliasMatch) {
          mapping[header] = field.key;
          usedStandardFields.add(field.key);
          break;
        }
      }
    });

    return mapping;
  };

  // File Upload & Parse
  const handleFileUpload = (selectedFile: File) => {
    setModalError(null);
    if (!selectedFile.name.toLowerCase().endsWith('.csv')) {
      setModalError('Please upload a valid .csv file.');
      return;
    }

    setFile(selectedFile);

    Papa.parse(selectedFile, {
      header: true,
      skipEmptyLines: 'greedy',
      complete: (results) => {
        const rows = (results.data as Record<string, any>[]).filter((r) => {
          return Object.values(r).some((val) => String(val || '').trim().length > 0);
        });

        if (rows.length === 0) {
          setModalError('The uploaded CSV file is empty.');
          return;
        }

        if (rows.length > 5000) {
          setModalError(`File has ${rows.length} rows. Maximum 5,000 rows supported at once. Please split your file.`);
          return;
        }

        const headers = results.meta.fields || (rows[0] ? Object.keys(rows[0]) : []);
        setCsvHeaders(headers);
        setCsvRawData(rows);

        const initialMapping = autoDetectMapping(headers);
        setColumnMapping(initialMapping);

        setStep('mapping');
      },
      error: (err) => {
        setModalError('Failed to parse CSV: ' + err.message);
      }
    });
  };

  // Validation: Check if Candidate Name and Mobile Number are mapped
  const mappingIsValid = useMemo(() => {
    const mappedValues = Object.values(columnMapping);
    const hasName = mappedValues.includes('candidateName');
    const hasMobile = mappedValues.includes('mobile');
    return hasName && hasMobile;
  }, [columnMapping]);

  // Preview & Row Validation Computation
  const validatedRows: CsvValidationRow[] = useMemo(() => {
    if (step !== 'preview' && step !== 'importing' && step !== 'complete') {
      return [];
    }

    return validateAndNormalizeCsvRows({
      rawRows: csvRawData,
      columnMapping,
      existingCandidates,
      remoteExistingIds,
      availableClientNames,
      clientRemaps,
      uniqueHRs,
      hrs,
      users,
      allowedRoles,
      upsertById: isSuperAdmin && upsertById
    });
  }, [
    step,
    csvRawData,
    columnMapping,
    existingCandidates,
    remoteExistingIds,
    availableClientNames,
    uniqueHRs,
    hrs,
    users,
    allowedRoles,
    isSuperAdmin,
    upsertById,
    clientRemaps
  ]);

  // Statistics
  const counts = useMemo(() => {
    let ready = 0;
    let upsert = 0;
    let duplicate = 0;
    let error = 0;
    validatedRows.forEach((r) => {
      if (r.status === 'Ready') ready++;
      else if (r.status === 'UpsertUpdate') upsert++;
      else if (r.status === 'Duplicate') duplicate++;
      else if (r.status === 'Error') error++;
    });
    return {
      total: validatedRows.length,
      ready,
      upsert,
      duplicate,
      error
    };
  }, [validatedRows]);

  // List of unique unknown clients detected across the file
  const unknownClientsDetected = useMemo(() => {
    const set = new Set<string>();
    validatedRows.forEach((r) => {
      if (r.unknownClient) set.add(r.unknownClient);
    });
    return Array.from(set).sort();
  }, [validatedRows]);

  // Filtered rows for the preview table
  const displayedRows = useMemo(() => {
    return validatedRows.filter((r) => {
      if (previewFilter === 'ready' && r.status !== 'Ready') return false;
      if (previewFilter === 'upsert' && r.status !== 'UpsertUpdate') return false;
      if (previewFilter === 'duplicate' && r.status !== 'Duplicate') return false;
      if (previewFilter === 'error' && r.status !== 'Error') return false;

      if (previewSearch.trim()) {
        const q = previewSearch.toLowerCase();
        const cid = (r.extracted.candidateId || '').toLowerCase();
        const name = (r.extracted.candidateName || '').toLowerCase();
        const phone = (r.extracted.mobile || '').toLowerCase();
        const email = (r.extracted.email || '').toLowerCase();
        const client = (r.extracted.clientName || '').toLowerCase();
        if (!cid.includes(q) && !name.includes(q) && !phone.includes(q) && !email.includes(q) && !client.includes(q)) {
          return false;
        }
      }

      return true;
    });
  }, [validatedRows, previewFilter, previewSearch]);

  // Calculate import plan
  const importPlan = useMemo(() => {
    return buildCsvImportPlan({
      validatedRows,
      clients,
      detectedByEmail: currentUser.email
    });
  }, [validatedRows, clients, currentUser.email]);

  // Download rejected rows CSV (with original columns + Matched Field + Matched Candidate ID + Error Reason)
  const handleDownloadRejectedCsv = () => {
    const rows = importResult?.rejectedRows || importPlan.rejectedRows || [];
    if (rows.length === 0) return;

    const baseHeaders = csvHeaders.length > 0 ? csvHeaders : Object.keys(rows[0].raw || {});
    const exportHeaders = [...baseHeaders, 'CSV Row #', 'Matched Field', 'Matched Candidate ID', 'Error Reason'];
    const escapeCell = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    const lines = [
      exportHeaders.map(escapeCell).join(','),
      ...rows.map((r) =>
        [
          ...baseHeaders.map((h) => escapeCell(r.raw?.[h] ?? '')),
          escapeCell(r.rowNumber),
          escapeCell(r.matchedField),
          escapeCell(r.existingCandidateId || ''),
          escapeCell(r.reason)
        ].join(',')
      )
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `NovaPulse_Rejected_Import_Rows_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Execute Import
  const handleExecuteImport = async () => {
    setModalError(null);
    if (importPlan.totalToProcess === 0) {
      // Still log detected duplicate rows even if all rows were rejected
      if (importPlan.duplicateLogs.length > 0) {
        try {
          await api.bulkImportCandidates([], [], undefined, { duplicateLogs: importPlan.duplicateLogs });
        } catch {
          // Non-fatal
        }
      }
      setImportResult({
        createdCount: 0,
        updatedCount: 0,
        rejectedRows: importPlan.rejectedRows,
        failedCount: 0,
        errors: []
      });
      setStep('complete');
      return;
    }

    setStep('importing');
    setImportProgress({ current: 0, total: importPlan.totalToProcess, percent: 0 });

    try {
      // 1. Reserve sequential IDs ONLY for rows without a valid preserved Candidate ID
      if (importPlan.toCreateNeedingNewId.length > 0) {
        const allocatedIds = await api.reserveCandidateIds(importPlan.toCreateNeedingNewId.length);
        if (allocatedIds.length !== importPlan.toCreateNeedingNewId.length) {
          throw new Error(
            `Failed to allocate enough Candidate IDs. Expected ${importPlan.toCreateNeedingNewId.length}, received ${allocatedIds.length}.`
          );
        }

        importPlan.toCreateNeedingNewId.forEach((cand, idx) => {
          cand.candidateId = allocatedIds[idx];
        });
      }

      const allToCreate = [...importPlan.toCreateWithPreservedId, ...importPlan.toCreateNeedingNewId];
      let highestImportedNum = importPlan.highestImportedIdNum;
      allToCreate.forEach((c) => {
        const parsed = parseCandidateIdNumber(c.candidateId);
        if (parsed !== null && parsed > highestImportedNum) {
          highestImportedNum = parsed;
        }
      });

      // 2. Perform per-row atomic transactions + IMPORT audit + duplicate log
      const result = await api.bulkImportCandidates(
        allToCreate,
        importPlan.toUpdate,
        (progress) => {
          setImportProgress(progress);
        },
        { duplicateLogs: importPlan.duplicateLogs }
      );

      // 3. Ensure config/counters.lastCandidateNum >= highest imported/preserved ID
      if (highestImportedNum > 0) {
        await api.syncCandidateCounterMax(highestImportedNum);
      }

      const combinedRejected = [...importPlan.rejectedRows, ...(result.runtimeRejectedRows || [])].sort(
        (a, b) => a.rowNumber - b.rowNumber
      );

      setImportResult({
        createdCount: result.createdCount,
        updatedCount: result.updatedCount,
        rejectedRows: combinedRejected,
        failedCount: result.failedCount,
        errors: result.failedErrors,
        failedCreate: result.failedCreate,
        failedUpdate: result.failedUpdate
      });

      setStep('complete');
    } catch (err: any) {
      setModalError('Import failed: ' + (err?.message || 'Unknown error'));
      setStep('preview');
    }
  };

  // Resumable retry for only the failed batches
  const handleRetryFailedChunks = async () => {
    if (!importResult) return;
    setModalError(null);
    const retryCreate = importResult.failedCreate || [];
    const retryUpdate = importResult.failedUpdate || [];
    const retryTotal = retryCreate.length + retryUpdate.length;
    if (retryTotal === 0) return;

    setStep('importing');
    setImportProgress({ current: 0, total: retryTotal, percent: 0 });

    try {
      const retryRes = await api.bulkImportCandidates(retryCreate, retryUpdate, (progress) => {
        setImportProgress(progress);
      });

      setImportResult((prev) => ({
        createdCount: (prev?.createdCount || 0) + retryRes.createdCount,
        updatedCount: (prev?.updatedCount || 0) + retryRes.updatedCount,
        rejectedRows: [...(prev?.rejectedRows || []), ...(retryRes.runtimeRejectedRows || [])].sort(
          (a, b) => a.rowNumber - b.rowNumber
        ),
        failedCount: retryRes.failedCount,
        errors: retryRes.failedErrors,
        failedCreate: retryRes.failedCreate,
        failedUpdate: retryRes.failedUpdate
      }));
      setStep('complete');
    } catch (err: any) {
      setModalError('Retry failed: ' + (err?.message || 'Unknown error'));
      setStep('complete');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
      <div className="relative w-full max-w-5xl rounded-2xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-6 py-4 bg-muted/40">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <UploadCloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-foreground">Import Candidates from CSV</h2>
              <p className="text-xs text-muted-foreground">
                Bulk upload, column mapping, live duplicate checking and collision-safe Firestore import
              </p>
            </div>
          </div>

          {/* Stepper indicator */}
          <div className="hidden md:flex items-center gap-2 text-xs font-medium">
            <span
              className={`px-2.5 py-1 rounded-full ${
                step === 'upload' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
              }`}
            >
              1. Upload
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            <span
              className={`px-2.5 py-1 rounded-full ${
                step === 'mapping' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
              }`}
            >
              2. Map
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            <span
              className={`px-2.5 py-1 rounded-full ${
                step === 'preview' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
              }`}
            >
              3. Validate
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            <span
              className={`px-2.5 py-1 rounded-full ${
                step === 'importing' || step === 'complete'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground'
              }`}
            >
              4. Import
            </span>
          </div>

          <button
            onClick={onClose}
            disabled={step === 'importing'}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {modalError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-2"
            >
              <span className="font-semibold">{modalError}</span>
              <button
                type="button"
                onClick={() => setModalError(null)}
                className="p-0.5 rounded hover:bg-rose-200/50 dark:hover:bg-rose-900/50"
                aria-label="Dismiss error"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* STEP 1: UPLOAD */}
          {step === 'upload' && (
            <div className="space-y-6 py-4">
              <div className="text-center max-w-lg mx-auto space-y-2">
                <h3 className="text-base font-semibold text-foreground">Choose a CSV file to upload</h3>
                <p className="text-xs text-muted-foreground">
                  Supports .csv files up to 5,000 rows. If you don't have a template ready, download the
                  standard NovaPulse format below.
                </p>
                <div className="pt-2">
                  <button
                    onClick={handleDownloadTemplate}
                    type="button"
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-xs font-medium text-foreground transition-colors shadow-sm"
                  >
                    <Download className="h-3.5 w-3.5 text-primary" />
                    Download Sample CSV Template
                  </button>
                </div>
              </div>

              {/* Drag and Drop Zone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                className="mx-auto max-w-xl border-2 border-dashed border-border hover:border-primary/60 rounded-2xl p-10 text-center cursor-pointer bg-muted/20 hover:bg-muted/40 transition-all flex flex-col items-center justify-center space-y-3"
              >
                <div className="h-14 w-14 rounded-2xl bg-primary/10 flex items-center justify-center text-primary">
                  <FileText className="h-7 w-7" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    Click to browse or drag & drop your CSV file here
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">.csv format only, max 5,000 records</p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileUpload(f);
                  }}
                />
              </div>

              {/* Guidelines Info Card */}
              <div className="max-w-xl mx-auto rounded-xl border border-border/80 bg-muted/30 p-4 text-xs space-y-2 text-muted-foreground">
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 text-primary" />
                  Import Specifications
                </div>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    <strong>Required Columns:</strong> Candidate Name and Mobile Number.
                  </li>
                  <li>
                    <strong>Mobile Number:</strong> Must be 10 digits (e.g. 9876543210). Leading zeros or country
                    codes (+91) will be cleanly normalized.
                  </li>
                  <li>
                    <strong>Sequential & Preserved IDs:</strong> Valid existing CSV IDs (<span className="font-mono">NP-CAN-000123</span>) not yet in Firestore are preserved; missing IDs are reserved from the official counter.
                  </li>
                  <li>
                    <strong>Duplicates:</strong> Cross-referenced automatically against phone, alternate phone, and
                    email.
                  </li>
                </ul>
              </div>
            </div>
          )}

          {/* STEP 2: COLUMN MAPPING */}
          {step === 'mapping' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-muted/30 p-3 rounded-xl border border-border">
                <div>
                  <div className="text-sm font-semibold text-foreground">
                    Map CSV Columns to Candidate Fields
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {csvRawData.length} records detected from <span className="font-mono">{file?.name}</span>
                  </div>
                </div>
                {!mappingIsValid && (
                  <div className="text-xs text-rose-500 font-medium flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4" />
                    Candidate Name and Mobile Number must be mapped.
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-border overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted text-muted-foreground border-b border-border">
                    <tr>
                      <th className="py-2.5 px-4 font-semibold">CSV Column in File</th>
                      <th className="py-2.5 px-4 font-semibold">Sample Data (Row 1)</th>
                      <th className="py-2.5 px-4 font-semibold">Maps to NovaPulse Field</th>
                      <th className="py-2.5 px-4 font-semibold w-24">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {csvHeaders.map((header) => {
                      const sampleVal = csvRawData[0]?.[header];
                      const currentMapped = columnMapping[header] || '';
                      const isMapped = currentMapped && currentMapped !== '__SKIP__';
                      const stdField = STANDARD_FIELDS.find((f) => f.key === currentMapped);

                      return (
                        <tr key={header} className="hover:bg-muted/30">
                          <td className="py-3 px-4 font-semibold text-foreground">{header}</td>
                          <td className="py-3 px-4 text-muted-foreground font-mono text-[11px] truncate max-w-xs">
                            {sampleVal !== undefined && sampleVal !== '' ? String(sampleVal) : <em>(empty)</em>}
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={currentMapped || '__SKIP__'}
                              onChange={(e) => {
                                const val = e.target.value;
                                setColumnMapping((prev) => ({
                                  ...prev,
                                  [header]: val === '__SKIP__' ? '' : val
                                }));
                              }}
                              className="w-full sm:w-64 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                            >
                              <option value="__SKIP__">-- Skip Column (Do Not Import) --</option>
                              {STANDARD_FIELDS.map((f) => (
                                <option key={f.key} value={f.key}>
                                  {f.label} {f.required ? '(Required)' : ''}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-4">
                            {isMapped ? (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold ${
                                  stdField?.required
                                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                                    : 'bg-primary/10 text-primary'
                                }`}
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                {stdField?.required ? 'Required' : 'Mapped'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] bg-muted text-muted-foreground">
                                Skipped
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* STEP 3: PREVIEW & VALIDATE */}
          {step === 'preview' && (
            <div className="space-y-4">
              {/* Dry-run Breakdown Cards */}
              <div className={`grid grid-cols-2 ${isSuperAdmin ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-3`}>
                <div className="p-3 rounded-xl border border-border bg-card shadow-sm">
                  <div className="text-[11px] text-muted-foreground">Total Rows</div>
                  <div className="text-xl font-bold text-foreground">{counts.total}</div>
                  {checkingRemoteIds && (
                    <div className="text-[10px] text-primary mt-0.5">Checking IDs in Firestore...</div>
                  )}
                </div>
                <div className="p-3 rounded-xl border border-emerald-300/40 bg-emerald-50/50 dark:bg-emerald-950/20 shadow-sm">
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">Ready to Import</div>
                  <div className="text-xl font-bold text-emerald-800 dark:text-emerald-300">
                    {importPlan.toCreate.length}
                  </div>
                  <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80">
                    {importPlan.newByPreservedIdCount} preserved ID · {importPlan.newGeneratedIdCount} auto-ID
                  </div>
                </div>
                {isSuperAdmin && (
                  <div className="p-3 rounded-xl border border-blue-300/40 bg-blue-50/50 dark:bg-blue-950/20 shadow-sm">
                    <div className="text-[11px] text-blue-700 dark:text-blue-400 font-medium">ID Upsert Updates</div>
                    <div className="text-xl font-bold text-blue-800 dark:text-blue-300">
                      {importPlan.toUpdate.length}
                    </div>
                    <div className="text-[10px] text-blue-700/80 dark:text-blue-300/80">
                      Super Admin only
                    </div>
                  </div>
                )}
                <div className="p-3 rounded-xl border border-rose-300/50 bg-rose-50/60 dark:bg-rose-950/25 shadow-sm">
                  <div className="text-[11px] text-rose-700 dark:text-rose-400 font-medium">
                    Duplicates (Rejected)
                  </div>
                  <div className="text-xl font-bold text-rose-800 dark:text-rose-300">
                    {importPlan.duplicateByPhoneOrEmailCount}
                  </div>
                  <div className="text-[10px] text-rose-700/80 dark:text-rose-300/80">
                    Excluded · logged to Duplicate Log
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-rose-300/40 bg-rose-50/50 dark:bg-rose-950/20 shadow-sm">
                  <div className="text-[11px] text-rose-700 dark:text-rose-400 font-medium">Invalid Rows (Rejected)</div>
                  <div className="text-xl font-bold text-rose-800 dark:text-rose-300">{counts.error}</div>
                </div>
              </div>

              {/* Missing / Unmapped Key Fields Warning Banner */}
              {(importPlan.missingFieldCounts.missingClient > 0 ||
                importPlan.missingFieldCounts.missingHR > 0 ||
                importPlan.missingFieldCounts.missingRole > 0 ||
                importPlan.missingFieldCounts.missingIndustry > 0) && (
                <div className="rounded-xl border border-amber-300/60 bg-amber-50/60 dark:bg-amber-950/25 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <AlertCircle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-bold">Some rows are missing important optional fields (won't block import):</div>
                    <div className="flex flex-wrap gap-3 text-[11px]">
                      {importPlan.missingFieldCounts.missingClient > 0 && (
                        <span>Client blank: <strong>{importPlan.missingFieldCounts.missingClient}</strong></span>
                      )}
                      {importPlan.missingFieldCounts.missingHR > 0 && (
                        <span>Assigned HR blank (will be Unassigned): <strong>{importPlan.missingFieldCounts.missingHR}</strong></span>
                      )}
                      {importPlan.missingFieldCounts.missingRole > 0 && (
                        <span>Role / Designation blank: <strong>{importPlan.missingFieldCounts.missingRole}</strong></span>
                      )}
                      {importPlan.missingFieldCounts.missingIndustry > 0 && (
                        <span>Industry blank: <strong>{importPlan.missingFieldCounts.missingIndustry}</strong></span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Super-Admin-Only Update by Candidate ID Toggle (Off by default) */}
              {isSuperAdmin && (
                <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <label className="flex items-start sm:items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={upsertById}
                      onChange={(e) => setUpsertById(e.target.checked)}
                      className="h-4 w-4 rounded border-border text-primary"
                    />
                    <span>
                      <strong className="text-foreground">Super Admin Only — Update Existing by Candidate ID:</strong>{' '}
                      <span className="text-muted-foreground">
                        Patch records matching CSV <code className="font-mono">Candidate ID</code> (phone/email duplicates are still strictly rejected).
                      </span>
                    </span>
                  </label>
                  {importPlan.highestImportedIdNum > 0 && (
                    <span className="text-[11px] font-mono text-primary shrink-0">
                      Max ID floor sync: {`NP-CAN-${String(importPlan.highestImportedIdNum).padStart(6, '0')}`}
                    </span>
                  )}
                </div>
              )}

              {/* Strict Duplicate Rejection Notice */}
              {counts.duplicate > 0 && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-300/60 bg-rose-50/70 dark:bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-900 dark:text-rose-200"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold">
                        {counts.duplicate} duplicate row(s) detected and excluded from import.
                      </div>
                      <div className="text-[11px] opacity-90 mt-0.5">
                        Duplicate mobile, alternate mobile, or email rows are rejected cleanly (never created, updated, or put on hold) and recorded in Duplicate Detection Log.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadRejectedCsv}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 bg-white dark:bg-rose-950/60 text-rose-700 dark:text-rose-200 hover:bg-rose-100/70 font-semibold shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" /> Download rejected rows (CSV)
                  </button>
                </div>
              )}

              {/* Unknown Client Name Bulk Re-mapper */}
              {unknownClientsDetected.length > 0 && (
                <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <AlertCircle className="h-4 w-4 text-primary" />
                    Unrecognized Clients Detected ({unknownClientsDetected.length}):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {unknownClientsDetected.map((uClient) => (
                      <div key={uClient} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-card border border-border">
                        <span className="font-semibold truncate max-w-[150px]">{uClient}</span>
                        <select
                          value={clientRemaps[uClient] ?? uClient}
                          onChange={(e) => {
                            const val = e.target.value;
                            setClientRemaps((prev) => ({
                              ...prev,
                              [uClient]: val
                            }));
                          }}
                          className="rounded-lg border border-border bg-background px-2 py-1 text-xs"
                        >
                          <option value={uClient}>Keep as "{uClient}"</option>
                          <option value="">Leave blank</option>
                          {availableClientNames.map((cName) => (
                            <option key={cName} value={cName}>
                              Map to: {cName}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Filter Tabs & Search */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 p-1 rounded-xl bg-muted border border-border text-xs">
                  <button
                    onClick={() => setPreviewFilter('all')}
                    className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                      previewFilter === 'all' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    All ({counts.total})
                  </button>
                  <button
                    onClick={() => setPreviewFilter('ready')}
                    className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                      previewFilter === 'ready' ? 'bg-card text-emerald-600 shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    New ({counts.ready})
                  </button>
                  {isSuperAdmin && (
                    <button
                      onClick={() => setPreviewFilter('upsert')}
                      className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                        previewFilter === 'upsert' ? 'bg-card text-blue-600 shadow-sm' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Updates ({counts.upsert})
                    </button>
                  )}
                  <button
                    onClick={() => setPreviewFilter('duplicate')}
                    className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                      previewFilter === 'duplicate' ? 'bg-card text-rose-600 shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    Duplicates ({counts.duplicate})
                  </button>
                  <button
                    onClick={() => setPreviewFilter('error')}
                    className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                      previewFilter === 'error' ? 'bg-card text-rose-600 shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    Errors ({counts.error})
                  </button>
                </div>

                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder="Search preview rows..."
                    value={previewSearch}
                    onChange={(e) => setPreviewSearch(e.target.value)}
                    className="pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground w-full sm:w-64"
                  />
                </div>
              </div>

              {/* Data Table */}
              <div className="rounded-xl border border-border overflow-hidden max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted text-muted-foreground border-b border-border sticky top-0 z-10">
                    <tr>
                      <th className="py-2 px-3 font-semibold w-12">#</th>
                      <th className="py-2 px-3 font-semibold w-28">Status</th>
                      <th className="py-2 px-3 font-semibold">Candidate Name</th>
                      <th className="py-2 px-3 font-semibold">Mobile Number</th>
                      <th className="py-2 px-3 font-semibold">Client</th>
                      <th className="py-2 px-3 font-semibold">Assigned HR</th>
                      <th className="py-2 px-3 font-semibold">Stage</th>
                      <th className="py-2 px-3 font-semibold">Validation Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {displayedRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-muted-foreground">
                          No rows match the filter criteria.
                        </td>
                      </tr>
                    ) : (
                      displayedRows.map((row) => (
                        <tr
                          key={row.rowIndex}
                          className={`hover:bg-muted/20 ${
                            row.status === 'Error' || row.status === 'Duplicate'
                              ? 'bg-rose-50/40 dark:bg-rose-950/20'
                              : ''
                          }`}
                        >
                          <td className="py-2 px-3 text-muted-foreground font-mono">{row.rowIndex + 1}</td>
                          <td className="py-2 px-3">
                            {row.status === 'Ready' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" />
                                {row.candidateIdProvided ? 'Preserved ID' : 'Ready'}
                              </span>
                            )}
                            {row.status === 'UpsertUpdate' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
                                <RefreshCw className="h-3 w-3" />
                                Upsert Update
                              </span>
                            )}
                            {row.status === 'Duplicate' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300">
                                <XCircle className="h-3 w-3" />
                                Duplicate (Excluded)
                              </span>
                            )}
                            {row.status === 'Error' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300">
                                <XCircle className="h-3 w-3" />
                                Invalid (Excluded)
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-semibold text-foreground">
                            {row.extracted.candidateName || <em className="text-rose-500">(missing)</em>}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px]">
                            {row.normalizedPhone || row.extracted.mobile || (
                              <em className="text-rose-500">(missing)</em>
                            )}
                          </td>
                          <td className="py-2 px-3 text-muted-foreground">
                            {row.extracted.clientName || '-'}
                            {row.unknownClient && (
                              <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                                (Unknown)
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-muted-foreground">{row.extracted.assignedHR || '-'}</td>
                          <td className="py-2 px-3 text-muted-foreground">{row.extracted.pipelineStage || '-'}</td>
                          <td className="py-2 px-3 text-[11px]">
                            {row.errorMessages.length > 0 && (
                              <span className="text-rose-600 dark:text-rose-400 font-medium">
                                {row.errorMessages.join(', ')}
                              </span>
                            )}
                            {row.duplicateReason && (
                              <div className="flex flex-wrap items-center gap-2 text-rose-700 dark:text-rose-300 font-medium">
                                <span>{row.duplicateReason}</span>
                                {row.duplicateMatch?.candidateId && onViewCandidate && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      onViewCandidate(row.duplicateMatch!.candidateId);
                                    }}
                                    className="inline-flex items-center gap-0.5 text-primary hover:underline font-semibold"
                                  >
                                    <ExternalLink className="h-3 w-3" /> View
                                  </button>
                                )}
                              </div>
                            )}
                            {row.status === 'Ready' && (
                              <span className="text-muted-foreground">
                                {row.candidateIdProvided
                                  ? `Preserves ID ${row.candidateIdProvided}`
                                  : 'Will assign sequential ID'}
                              </span>
                            )}
                            {row.status === 'UpsertUpdate' && (
                              <span className="text-blue-700 dark:text-blue-300">
                                Updates existing {row.candidateIdProvided}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* STEP 4: IMPORTING IN PROGRESS */}
          {step === 'importing' && (
            <div className="py-12 text-center max-w-md mx-auto space-y-4">
              <div className="flex justify-center">
                <RefreshCw className="h-10 w-10 text-primary animate-spin" />
              </div>
              <h3 className="text-base font-bold text-foreground">Importing Candidates to Firestore...</h3>
              <p className="text-xs text-muted-foreground">
                Preserving valid CSV Candidate IDs, reserving missing IDs, and committing atomic key transactions per row with
                automatic retry handling.
              </p>

              {/* Progress bar */}
              <div className="w-full bg-muted rounded-full h-3 overflow-hidden border border-border">
                <div
                  className="bg-primary h-full transition-all duration-300"
                  style={{ width: `${importProgress.percent}%` }}
                />
              </div>

              <div className="flex justify-between text-xs text-muted-foreground font-mono">
                <span>
                  {importProgress.current} / {importProgress.total} processed
                </span>
                <span>{importProgress.percent}%</span>
              </div>
            </div>
          )}

          {/* STEP 5: IMPORT COMPLETE */}
          {step === 'complete' && importResult && (
            <div className="py-4 max-w-4xl mx-auto space-y-5">
              <div className="text-center space-y-2">
                <div className="h-14 w-14 bg-emerald-100 dark:bg-emerald-950/60 rounded-full flex items-center justify-center mx-auto text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-8 w-8" />
                </div>
                <h3 className="text-lg font-bold text-foreground">
                  {importResult.createdCount + importResult.updatedCount} imported · {importResult.rejectedRows.length} rejected
                  {importResult.rejectedRows.some((r) => r.matchedField !== 'Validation') ? ' (already exist)' : ''}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Unique rows were synced atomically to Firestore. Duplicate and invalid rows were blocked and logged.
                </p>
              </div>

              {/* Results Breakdown Grid */}
              <div className={`grid grid-cols-2 ${isSuperAdmin && importResult.updatedCount > 0 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'} gap-3 text-left`}>
                <div className="p-3 rounded-xl border border-emerald-300/40 bg-emerald-50/50 dark:bg-emerald-950/20">
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">Imported (Created)</div>
                  <div className="text-xl font-bold text-emerald-800 dark:text-emerald-300">
                    {importResult.createdCount}
                  </div>
                </div>
                {isSuperAdmin && importResult.updatedCount > 0 && (
                  <div className="p-3 rounded-xl border border-blue-300/40 bg-blue-50/50 dark:bg-blue-950/20">
                    <div className="text-[11px] text-blue-700 dark:text-blue-400 font-medium">Updated (By ID)</div>
                    <div className="text-xl font-bold text-blue-800 dark:text-blue-300">
                      {importResult.updatedCount}
                    </div>
                  </div>
                )}
                <div className="p-3 rounded-xl border border-rose-300/40 bg-rose-50/50 dark:bg-rose-950/20">
                  <div className="text-[11px] text-rose-700 dark:text-rose-400 font-medium">Rejected (Duplicates / Invalid)</div>
                  <div className="text-xl font-bold text-rose-800 dark:text-rose-300">
                    {importResult.rejectedRows.length}
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-border bg-muted/30">
                  <div className="text-[11px] text-muted-foreground font-medium">System Errors</div>
                  <div className="text-xl font-bold text-foreground">
                    {importResult.failedCount}
                  </div>
                </div>
              </div>

              {/* Rejected Rows Breakdown Table + Download CSV */}
              {importResult.rejectedRows.length > 0 && (
                <div className="space-y-2.5 text-left">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-rose-600" />
                      Rejected Rows ({importResult.rejectedRows.length})
                    </h4>
                    <button
                      type="button"
                      onClick={handleDownloadRejectedCsv}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200 hover:bg-rose-100/80 text-xs font-semibold"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download rejected rows (CSV)
                    </button>
                  </div>

                  <div className="rounded-xl border border-border overflow-hidden max-h-64 overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted text-muted-foreground border-b border-border sticky top-0 z-10">
                        <tr>
                          <th className="py-2 px-3 font-semibold w-16">Row #</th>
                          <th className="py-2 px-3 font-semibold">Candidate Name</th>
                          <th className="py-2 px-3 font-semibold">Matched Phone / Email</th>
                          <th className="py-2 px-3 font-semibold">Reason</th>
                          <th className="py-2 px-3 font-semibold text-right">Existing Record</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {importResult.rejectedRows.map((rej, idx) => (
                          <tr key={`${rej.rowNumber}-${idx}`} className="bg-rose-50/30 dark:bg-rose-950/15">
                            <td className="py-2 px-3 font-mono text-muted-foreground">{rej.rowNumber}</td>
                            <td className="py-2 px-3 font-semibold text-foreground">{rej.candidateName}</td>
                            <td className="py-2 px-3 font-mono text-[11px]">
                              {rej.matchedValue ? `${rej.matchedField}: ${rej.matchedValue}` : rej.matchedField}
                            </td>
                            <td className="py-2 px-3 text-rose-700 dark:text-rose-300">{rej.reason}</td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              {rej.existingCandidateId && onViewCandidate ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onSuccess();
                                    onClose();
                                    onViewCandidate(rej.existingCandidateId!);
                                  }}
                                  className="inline-flex items-center gap-1 text-primary hover:underline font-semibold"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  {rej.existingCandidateId}
                                </button>
                              ) : rej.existingCandidateId ? (
                                <span className="font-mono text-muted-foreground">{rej.existingCandidateId}</span>
                              ) : (
                                <span className="text-muted-foreground">-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* System Batch Errors if any */}
              {importResult.errors.length > 0 && (
                <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/30 text-left text-xs text-rose-800 dark:text-rose-200">
                  <div className="font-semibold mb-1">System Errors:</div>
                  <ul className="list-disc pl-4 space-y-1">
                    {importResult.errors.map((e, idx) => (
                      <li key={idx}>
                        <strong>{e.id}:</strong> {e.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer Controls */}
        <div className="flex items-center justify-between border-t border-border px-6 py-4 bg-muted/20">
          <div>
            {step === 'mapping' && (
              <button
                onClick={() => setStep('upload')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-xs font-medium text-foreground transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Upload
              </button>
            )}
            {step === 'preview' && (
              <button
                onClick={() => setStep('mapping')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-xs font-medium text-foreground transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Mapping
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step !== 'importing' && step !== 'complete' && (
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors"
              >
                Cancel
              </button>
            )}

            {step === 'mapping' && (
              <button
                onClick={() => setStep('preview')}
                disabled={!mappingIsValid}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm transition-colors disabled:opacity-50"
              >
                Proceed to Preview & Validate
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )}

            {step === 'preview' && (
              <button
                onClick={handleExecuteImport}
                disabled={importPlan.totalToProcess === 0 && importPlan.rejectedRows.length === 0}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm transition-colors disabled:opacity-50"
              >
                <UploadCloud className="h-4 w-4" />
                {importPlan.totalToProcess > 0
                  ? `Import ${importPlan.totalToProcess} Candidate${importPlan.totalToProcess === 1 ? '' : 's'}${importPlan.rejectedRows.length > 0 ? ` (${importPlan.rejectedRows.length} rejected)` : ''}`
                  : `Log & Review ${importPlan.rejectedRows.length} Rejected Row(s)`}
              </button>
            )}

            {step === 'complete' && (
              <div className="flex items-center gap-2">
                {importResult &&
                  importResult.failedCount > 0 &&
                  ((importResult.failedCreate?.length || 0) + (importResult.failedUpdate?.length || 0)) > 0 && (
                    <button
                      onClick={handleRetryFailedChunks}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-sm transition-colors"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry Failed Chunks ({(importResult.failedCreate?.length || 0) + (importResult.failedUpdate?.length || 0)})
                    </button>
                  )}
                <button
                  onClick={() => {
                    onSuccess();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold shadow-sm transition-colors"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Done & View Candidates
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
