# NovaPulse CRM Changelog — 02-Dec-2026 Engineering Hardening Pass

This release hardens **NovaPulse CRM** (`novapulse-crm`, `asia-south1`) across CSV bulk import integrity, accidental data-loss protection, security rules, dashboard metric correctness, shared Connect Status normalization, HR Registry consolidation, Firestore Timestamps, and query performance.

---

## 1. CSV Import — ID Preservation, Upsert & Validation
- **Files:** `frontend/src/utils/csvImportSchema.ts`, `frontend/src/utils/csvImportEngine.ts`, `frontend/src/components/CsvImportModal.tsx`, `frontend/src/services/firestoreService.ts`, `frontend/src/services/api.ts`
- **Changes:**
  - Added `'Candidate ID'`, `'Connect Status'`, `'Interview Date'`, and `'Joining Date'` to the CSV mapping schema.
  - Preserves valid non-existent `NP-CAN-\d{6}` IDs supplied in the CSV; calls `reserveCandidateIds()` **only** for rows missing a Candidate ID.
  - Removed the hardcoded `1158` floor from `reserveCandidateIds()` so it reads strictly from `config/counters.lastCandidateNum` (`0` default if unconfigured).
  - Replaced per-ID 3-read collision loops with `batchCheckExistingCandidateIds()` using batched `in` queries (`30` IDs per query) across `candidates` and `joinings`.
  - Added `syncCandidateCounterMax()` setting `config/counters.lastCandidateNum = max(existing, highestImportedId)`.
  - Added **Upsert by Candidate ID** mode and a 5-card dry-run breakdown (**Total**, **New Inserts** showing preserved vs auto-IDs, **Updated**, **Duplicate (Phone/Email)**, **Invalid Rows**).
  - Normalizes candidate names (`normalizePersonName`, stripping stray punctuation such as `"Kour.("`), validates 10-digit Indian mobile numbers & emails, maps role synonyms via `ROLE_SYNONYM_MAP`, logs phone/email duplicates into `duplicates`, and writes 1 `Action: "IMPORT"` audit record per created/updated candidate.
  - Increased `writeBatch` chunk size to `450` ops with progress UI and a **Retry Failed Chunks** button for resumable partial retries.
- **Verification:** `frontend/src/tests/csvImportEngine.test.ts`, `frontend/src/tests/idGenerator.test.ts` (`npm test`).

---

## 2. Data-Loss Protection, Soft Delete, Backup & Hardened Rules
- **Files:** `firestore.rules`, `tests/firestore.rules.test.ts`, `frontend/src/tests/firestoreRules.test.ts`, `BACKUP_AND_RECOVERY.md`, `frontend/src/services/firestoreService.ts`, `frontend/src/App.tsx`, `frontend/src/components/CandidateDrawer.tsx`, `frontend/src/components/AdminSettingsView.tsx`
- **Changes:**
  - Replaced `0 documents` heuristic with `detectDataIntegrityIssues()` checking `config/health.lastKnownCounts` (alerts on `>20%` candidate drop without lowering the saved watermark) and identifying orphan `interviews` / `joinings` with an in-app **Repair Orphans** relink modal.
  - Implemented candidate **Soft Delete** (`Record Status = "Deleted"`, `deletedAt`, `deletedBy`, `'SOFT_DELETE'` audit log); excluded everywhere via `isActiveCandidate()` / `isSoftDeletedRecord()`.
  - Added **Export Full Backup (JSON)** in `Admin & System → Backend Setup` and documented Blaze PITR + daily GCS backup commands in `BACKUP_AND_RECOVERY.md`.
  - Hardened `firestore.rules`: `allow delete: if false;` on `candidates`, `interviews`, `joinings`, and `audits`; HR `HR Email`-scoped read/create/update (preventing HR soft-deletes); append-only `audits`; explicit `config/counters` and `config/health` write rules.
- **Verification:**
  - Offline policy check in `frontend/src/tests/firestoreRules.test.ts` (`npm test`).
  - Emulator suite ready in `tests/firestore.rules.test.ts` (`npx firebase emulators:exec --only firestore "node --experimental-strip-types --test tests/firestore.rules.test.ts"`, requires JDK 11+).

---

## 3. Dashboard Metric Bugs
- **Files:** `frontend/src/utils/crmMetrics.ts`, `frontend/src/components/DashboardView.tsx`, `frontend/src/components/ReportsView.tsx`
- **Changes:**
  - Replaced inline dashboard math with `computeDashboardAnalytics()`:
    - `Overall Conversion` computes `cohortJoined / sourced` from the same filtered cohort, caps percentages at `100%`, and returns `'—'` when denominator is `0`.
    - Unified `computeInterviewHealth()` so `Lineups / Scheduled` and `Interview Attendance & Velocity` always match, with `attended` strictly checking `Interview Status === "Attended"`.
    - Updated `buildNormalizedInterviews(..., referenceNow, openings)` so High Reschedule items resolve client via `interview -> candidate -> opening -> 'Client not set'`.
- **Verification:** `frontend/src/tests/crmMetrics.test.ts` (`npm test`).

---

## 4. Connect Status Normalization
- **Files:** `frontend/src/config.ts`, `frontend/src/utils/formatters.ts`, `frontend/src/components/CandidateDrawer.tsx`, `frontend/src/components/CandidatesView.tsx`, `scripts/migrate-connect-status.cjs`
- **Changes:**
  - Added canonical `CONNECT_STATUS` enum (`'Connect' | 'Not Connect' | 'Pending'`) and `normalizeConnectStatus()`.
  - Updated `CandidateDrawer` from `'Not Connected'` to `CONNECT_STATUS_OPTIONS` (`Pending`, `Connect`, `Not Connect`).
  - Added dry-run-by-default migration script `scripts/migrate-connect-status.cjs`.

---

## 5. HR Registry Duplicates & Types
- **Files:** `frontend/src/services/firestoreService.ts`, `frontend/src/utils/crmMetrics.ts`, `scripts/migrate-hr-registry.cjs`
- **Changes:**
  - Enforced canonical `HR ID` (`NP-HR-00X`) as the Firestore document ID, deduplicated HR records by lowercase email/HR ID, and switched `'Assigned Candidate Count'` to numeric `number` values computed from active candidates.
  - Added dry-run-by-default consolidation script `scripts/migrate-hr-registry.cjs`.

---

## 6. Firestore Timestamps
- **Files:** `frontend/src/services/firestoreService.ts`, `frontend/src/utils/formatters.ts`, `frontend/src/components/CandidatesView.tsx`, `scripts/migrate-timestamps.cjs`
- **Changes:**
  - Populated native Firestore `Timestamp` / `serverTimestamp()` fields (`createdAt`, `updatedAt`, `entryDate`, `interviewDate`, `joiningDate`) across writes while formatting display strings cleanly via `formatDateIST()` / `formatDateTimeIST()`.
  - Updated `extractMonthKey()`, `getAvailableMonthOptions()`, and `matchesMonthFilter()` to read Firestore `Timestamp` fields directly.
  - Added dry-run-by-default script `scripts/migrate-timestamps.cjs`.

---

## 7. Performance & Security Cleanup
- **Files:** `frontend/src/services/firestoreService.ts`, `frontend/src/components/DashboardView.tsx`, `frontend/src/components/AdminSettingsView.tsx`, `frontend/src/components/CandidatesView.tsx`
- **Changes:**
  - Added `getKpiCountsFromFirestore()` using `getCountFromServer()` for fast KPI tile aggregates.
  - Added cursor-based `getCandidatesPageFromFirestore()` and `getAuditsPageFromFirestore()` using `limit()` + `startAfter()` (wired to paginated "Load Older Audits" in `AdminSettingsView`).
  - Scoped `onSnapshot` listeners strictly to pending leads (`subscribeToPendingLeadsCount`) and `config/health` (`subscribeToHealthConfig`).
  - Added 5-minute TTL caching for `dropdowns` and `config/team_mappings`.
  - Removed hardcoded recruiter email arrays from `CandidatesView`.

---

## 8. HR Registry -> RBAC Account Sync
- **Files:** `frontend/src/utils/crmMetrics.ts`, `frontend/src/services/firestoreService.ts`, `frontend/src/services/api.ts`, `frontend/src/components/AdminSettingsView.tsx`, `scripts/sync-hrs-to-rbac.cjs`
- **Changes:**
  - Added `ensureRecruiterRBACAccountInFirestore()` inside `addHRToFirestore()` so registering a recruiter via **Register HR** also creates their Firestore `users` account (`role: 'HR_RECRUITER'`, `status: 'Active'`, `must_change_password: true`, `dataScope: 'Self Pipeline (<email>)'`) if none exists yet.
  - Existing accounts in `users` are never modified or overwritten.
  - Added a **Sync to RBAC** button (with missing-account badge indicators) in **Admin & System → HR Registry** plus standalone dry-run-default script `scripts/sync-hrs-to-rbac.cjs` to backfill missing accounts for existing HR Registry entries such as `NP-HR-003`.
- **Verification:** `frontend/src/tests/crmMetrics.test.ts` (`npm test`) and `node scripts/sync-hrs-to-rbac.cjs`.

---

## 9. Bulk Reassign HR, Undefined Field Guard & Scoped Integrity Alert Fix
- **Files:** `frontend/src/types/index.ts`, `frontend/src/utils/crmMetrics.ts`, `frontend/src/services/firestoreService.ts`, `frontend/src/services/api.ts`, `frontend/src/components/CandidatesView.tsx`, `frontend/src/components/CandidateDrawer.tsx`, `frontend/src/components/AddCandidateModal.tsx`, `frontend/src/App.tsx`
- **Changes:**
  - Aligned bulk `REASSIGN_HR` payload keys (`assignedHR` / `hrName` + `hrEmail` + optional `hrUid`) between `CandidatesView.executeBulkAction` and `api.bulkCandidateAction`, guarding against empty/unresolved values before writing.
  - Replaced the hardcoded Anshu/Jigyasha email ternary with `resolveRecruiterByNameOrEmail()` and `getAssignableRecruiters()` backed by `users` (RBAC directory) + `hrs` (HR Registry).
  - Updated `updateCandidateInFirestore()` to strip `undefined` fields and perform targeted `updateDoc()` writes rather than full-merge `setDoc()`.
  - Synced `HR Email` automatically when `Assigned HR` is changed in `CandidateDrawer`, exposed editable `Assigned HR` dropdown for Admins in Candidate Drawer Details tab, and fixed `HR_RECRUITER` initial defaults in `AddCandidateModal`.
  - Restricted global `detectDataIntegrityIssues()` (`candidateDropAlert`, orphan checks, and `0 documents` check) to `SUPER_ADMIN` and `ADMIN` so recruiters with role-scoped queries never trigger false `"100% drop vs baseline"` alarms.
- **Verification:** `frontend/src/tests/crmMetrics.test.ts` (`npm test`), `npm run lint`, and `npm run build`.
