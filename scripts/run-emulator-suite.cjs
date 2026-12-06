/**
 * Orchestrates the full local Firebase Emulator test suite when invoked inside
 * `firebase emulators:exec --only auth,firestore --project novapulse-crm "node scripts/run-emulator-suite.cjs"`.
 */

const { execSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FRONTEND = path.join(ROOT, 'frontend');

function runStep(title, cmd, cwd = ROOT) {
  console.log(`\n==================== ${title} ====================`);
  execSync(cmd, {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080',
      FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099',
      FIREBASE_ADMIN_EMAIL: 'novapulse739@gmail.com',
      FIREBASE_ADMIN_PASSWORD: 'TestPass@123'
    }
  });
}

runStep('1. Security Rules Integration Tests (@firebase/rules-unit-testing)', 'node --test tests/rules.test.cjs');
runStep('2. Seed Auth + Firestore Emulators (~50 realistic candidates)', 'node scripts/seed-emulator.cjs');
runStep('3a. Migration Dry-Run: Audit DUPLICATE HOLD', 'node scripts/audit-duplicate-hold.cjs --live');
runStep('3b. Migration Dry-Run: Backfill candidateKeys', 'node scripts/backfill-candidate-keys.cjs --live');
runStep('3c. Migration Dry-Run: camelCase & Timestamps', 'node scripts/migrate-camel-case-and-timestamps.cjs --emulator');
runStep('3d. Migration Dry-Run: Dispositions & Pipeline Stages', 'node scripts/migrate-dispositions-statuses.cjs --emulator');
runStep('4. Playwright E2E Regression Tests (Emulator UI + Concurrent Race)', 'npx playwright test --reporter=list', FRONTEND);

console.log('\nALL EMULATOR SECURITY RULES, MIGRATION DRY-RUNS, AND E2E TESTS PASSED!');
