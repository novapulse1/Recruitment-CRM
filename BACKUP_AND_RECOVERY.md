# NovaPulse CRM — Backup, PITR & Disaster Recovery Runbook

Project: `novapulse-crm`  
Database: `(default)` (`asia-south1`)  
Backup GCS Bucket (recommended): `gs://novapulse-crm-firestore-backups`

---

## 1. Enable Point-in-Time Recovery (PITR) on Firebase Blaze Plan

PITR protects against accidental bulk deletions or corrupt writes by letting you recover documents as of any minute in the past 7 days:

```bash
gcloud firestore databases update \
  --project=novapulse-crm \
  --database="(default)" \
  --enable-pitr
```

Verify PITR status:

```bash
gcloud firestore databases describe \
  --project=novapulse-crm \
  --database="(default)" \
  --format="value(pointInTimeRecoveryEnablement,earliestVersionTime)"
```

---

## 2. Configure Automated Daily Firestore Backups to Cloud Storage

Create a regional GCS bucket in `asia-south1` (matching Firestore location) and enable daily managed backups with 30-day retention:

```bash
# 1. Create backup bucket in asia-south1 (run once)
gcloud storage buckets create gs://novapulse-crm-firestore-backups \
  --project=novapulse-crm \
  --location=asia-south1 \
  --uniform-bucket-level-access

# 2. Create daily backup schedule (retains 30 days)
gcloud firestore backups schedules create \
  --project=novapulse-crm \
  --database="(default)" \
  --recurrence=daily \
  --retention=30d
```

Or run an immediate manual snapshot export before any bulk migration:

```bash
gcloud firestore export gs://novapulse-crm-firestore-backups/manual-$(date +%Y%m%d-%H%M%S) \
  --project=novapulse-crm \
  --database="(default)"
```

---

## 3. In-App Full JSON Backup (Super Admin / Admin)

Admins can download a point-in-time JSON snapshot directly from:
**Admin & System → Backend Setup → Export Full Backup (JSON)**

The export reads `candidates`, `interviews`, `joinings`, `hrs`, `clients`, `openings`, `leads`, `dropdowns`, `audits`, `duplicates`, and `config` (`counters`, `health`, `team_mappings`) into a timestamped `novapulse-backup-YYYY-MM-DDTHH-MM-SS.json` file.

---

## 4. Safe Restoration & Orphan Repair Checklist

1. Never delete documents directly from Firebase Console — use soft delete (`Record Status = "Deleted"`).
2. Always run migration/repair scripts in default `--dry-run` mode first and review the printed summary.
3. Pass `--live --apply` only after verifying dry-run output and exporting a fresh backup.
4. Use **Integrity Guard → Repair Orphans** in the CRM UI if orphaned `interviews` or `joinings` reference an unlinked `Candidate ID`.
