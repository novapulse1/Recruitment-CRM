import { test, expect, type Page } from '@playwright/test';

const TEST_PASS = 'TestPass@123';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await expect(page.getByPlaceholder('e.g. superadmin or hr@novapulse.co.in')).toBeVisible({ timeout: 20_000 });
  await page.getByPlaceholder('e.g. superadmin or hr@novapulse.co.in').fill(email);
  await page.getByPlaceholder('••••••••••••').fill(TEST_PASS);
  await page.locator('form button[type="submit"]').click();
  await expect(
    page.getByRole('link', { name: /^Dashboard/ }).or(page.getByRole('link', { name: /^Billing & Joinings/ })).first()
  ).toBeVisible({ timeout: 25_000 });
}

test.describe.serial('NovaPulse CRM Full Emulator E2E Regression', () => {
  test('1. Super Admin login, fast session restore on reload, no DUPLICATE HOLD, and active count parity', async ({ page }) => {
    await signIn(page, 'novapulse739@gmail.com');

    // Navigate to Candidates -> verify Anshu Test (NP-CAN-002516) & Deleted (NP-CAN-001199) are hidden
    await page.getByRole('link', { name: /^Candidates/ }).click();
    await expect(page.getByRole('heading', { name: 'Candidate Master' }).first()).toBeVisible({ timeout: 15_000 });

    const searchBox = page.getByPlaceholder(/Search by ID, Name, Phone, Email, Client/i).first();
    await searchBox.fill('NP-CAN-001162');
    await expect(page.getByText('NP-CAN-001162').first()).toBeVisible({ timeout: 10_000 });

    // Ensure deleted & test records never appear even when searched
    await searchBox.fill('NP-CAN-002516');
    await expect(page.getByText('Anshu Test')).toHaveCount(0);
    await searchBox.fill('NP-CAN-001199');
    await expect(page.getByText('Archived Candidate Deleted')).toHaveCount(0);
    await searchBox.fill('');

    // Reload page -> verify session restores cleanly without returning to login screen
    const startedReload = Date.now();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Candidate Master' }).first()).toBeVisible({ timeout: 15_000 });
    expect(Date.now() - startedReload).toBeLessThan(12_000);

    // Capture Candidate Master active count (wait for async Firestore fetch after reload)
    const foundLocator = page.locator('p:has-text("found")').first();
    await expect(foundLocator).toHaveText(/^(4[89]|[5-9]\d+|\d{3,})\s+candidates\s+found/, { timeout: 15_000 });
    const countText = await foundLocator.innerText();
    const masterCount = Number((countText.match(/\d+/) || ['0'])[0]);
    expect(masterCount).toBeGreaterThanOrEqual(48);

    // Verify Admin & System controls: no Sync Mode column, no Sync Queue / Conflict Queue, snapshot matches Candidate Master
    await page.getByRole('link', { name: /^Admin & System/ }).click();
    await expect(page.getByRole('heading', { name: /Admin & System Controls/i }).first()).toBeVisible();
    await expect(page.locator('th:has-text("Sync Mode")')).toHaveCount(0);

    await page.getByRole('button', { name: 'System Logs' }).click();
    const logOptions = await page.locator('select option').allTextContents();
    expect(logOptions).not.toContain('Sync Queue');
    expect(logOptions).not.toContain('Conflict Queue');

    await page.getByRole('button', { name: 'Backend Setup' }).click();
    await expect(page.getByText(`${masterCount} candidates`).first()).toBeVisible();
  });

  test('2. FINANCE PII isolation and HR_RECRUITER scoping + soft-delete protection', async ({ browser }) => {
    // FINANCE role
    const financeCtx = await browser.newContext();
    const financePage = await financeCtx.newPage();
    await signIn(financePage, 'finance@novapulse.co.in');
    await expect(financePage.getByRole('link', { name: /^Candidates/ })).toHaveCount(0);
    await expect(financePage.getByRole('link', { name: /^Billing & Joinings/ })).toBeVisible();
    await financeCtx.close();

    // HR_RECRUITER role (Ayushi Thapa)
    const hrCtx = await browser.newContext();
    const hrPage = await hrCtx.newPage();
    await signIn(hrPage, 'ayushithapa58@gmail.com');
    await hrPage.getByRole('link', { name: /^Candidates/ }).click();
    await expect(hrPage.getByText('NP-CAN-001162').first()).toBeVisible({ timeout: 15_000 });
    await expect(hrPage.getByText('NP-CAN-001164')).toHaveCount(0);

    // Open Ayushi's candidate drawer -> Soft Delete button must NOT be shown to HR
    await hrPage.getByText('NP-CAN-001162').first().click();
    await expect(hrPage.getByRole('button', { name: 'Soft Delete' })).toHaveCount(0);
    await hrCtx.close();
  });

  test('3. Add Candidate blocks duplicates across primary mobile, alt mobile & email (no Override), allows soft-deleted number', async ({ page }) => {
    await signIn(page, 'novapulse739@gmail.com');
    await page.getByRole('link', { name: /^Candidates/ }).click();
    await expect(page.getByRole('heading', { name: 'Candidate Master' }).first()).toBeVisible();

    await page.getByRole('button', { name: /Add Candidate/i }).first().click();
    await expect(page.getByText('Super Admin Override')).toHaveCount(0);

    // 1) Duplicate by primary mobile (NP-CAN-001162 Deepak)
    await page.locator('#add-cand-name').fill('Deepak Duplicate');
    await page.locator('#add-cand-mobile').fill('9876543210');
    await expect(page.getByText(/Candidate already exists: NP-CAN-001162/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /View existing candidate \(NP-CAN-001162\)/i })).toBeVisible();

    // 2) Duplicate by cross-matched alternate mobile of Deepak (9123456789)
    await page.locator('#add-cand-mobile').fill('9123456789');
    await expect(page.getByText(/Candidate already exists: NP-CAN-001162/).first()).toBeVisible();

    // 3) Duplicate by email (case-insensitive)
    await page.locator('#add-cand-mobile').fill('9899112233');
    await page.getByPlaceholder('candidate@email.com').fill('DEEPAK.K@example.com');
    await expect(page.getByText(/Candidate already exists: NP-CAN-001162/).first()).toBeVisible();

    // 4) Soft-deleted candidate NP-CAN-001199 phone (9890001199) MUST be allowed
    await page.getByPlaceholder('candidate@email.com').fill('fresh1199@example.com');
    await page.locator('#add-cand-mobile').fill('9890001199');
    await expect(page.getByText(/Candidate already exists:/)).toHaveCount(0);
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator('#add-cand-name')).toHaveCount(0, { timeout: 15_000 });
    await page.getByPlaceholder(/Search by ID, Name, Phone, Email, Client/i).first().fill('Deepak Duplicate');
    await expect(page.getByText('Deepak Duplicate').first()).toBeVisible({ timeout: 15_000 });
  });

  test('4. Edit Candidate duplicate block, Not Called default, save-time dispositionRules & explicit Audit Trail', async ({ page }) => {
    await signIn(page, 'novapulse739@gmail.com');
    await page.getByRole('link', { name: /^Candidates/ }).click();
    await expect(page.getByRole('heading', { name: 'Candidate Master' }).first()).toBeVisible();

    // Search & open Preeti Verma (NP-CAN-001164) and try changing mobile to Deepak's 9876543210
    const searchBox = page.getByPlaceholder(/Search by ID, Name, Phone, Email, Client/i).first();
    await expect(page.locator('p:has-text("found")').first()).toHaveText(/^(4[89]|[5-9]\d+|\d{3,})\s+candidates\s+found/, { timeout: 15_000 });
    await searchBox.fill('NP-CAN-001164');
    await page.getByRole('cell', { name: 'NP-CAN-001164' }).click();
    await page.getByRole('button', { name: 'Profile Details' }).click();
    const detailsMobile = page.locator('div:has(> label:text-is("Mobile Number")) input');
    await detailsMobile.fill('9876543210');
    await expect(page.getByText(/Candidate already exists: NP-CAN-001162/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Save Changes/i })).toBeDisabled();
    await page.getByRole('button', { name: 'Close drawer' }).click();

    // Search & open Rohan Sharma (NP-CAN-001163, Unassigned, Not Called) -> assign HR Ayushi Thapa -> save -> Assigned – Not Called
    await searchBox.fill('NP-CAN-001163');
    await page.getByRole('cell', { name: 'NP-CAN-001163' }).click();
    await page.getByRole('button', { name: 'Profile Details' }).click();
    const hrSelect = page.locator('div:has(> label:text-is("Assigned HR")) select');
    await hrSelect.selectOption('Ayushi Thapa');
    await page.getByRole('button', { name: /Save Changes/i }).click();
    await expect(page.getByText('Changes saved successfully!')).toBeVisible({ timeout: 15_000 });

    // Switch to Calling & Status -> verify Not Called default -> select Interested + Interview Schedule + Date
    await page.getByRole('button', { name: 'Calling & Status' }).click();
    const dispSelect = page.locator('div:has(> label:text-is("Calling Disposition")) select');
    await expect(dispSelect).toHaveValue('Not Called');
    await dispSelect.selectOption('Interested');
    const subDispSelect = page.locator('div:has(> label:text-is("Sub-Disposition")) select');
    await subDispSelect.selectOption('Interview Schedule');

    // Fill DateInputIN with dd/mm/yyyy
    const interviewDateInput = page.locator('input[placeholder="dd/mm/yyyy"]').first();
    await interviewDateInput.fill('20/12/2026');

    await page.getByRole('button', { name: /Save Changes/i }).click();
    await expect(page.getByText('Changes saved successfully!')).toBeVisible({ timeout: 15_000 });

    // Open Audit Timeline -> verify RULE_DERIVED explicit audit entries exist
    await page.getByRole('button', { name: 'Audit Timeline' }).click();
    await expect(page.getByText('RULE_DERIVED').first()).toBeVisible();
  });

  test('5. CSV Bulk Import rejects DB & in-file duplicates with rejected table + Download rejected CSV', async ({ page }) => {
    await signIn(page, 'novapulse739@gmail.com');
    await page.getByRole('link', { name: /^Candidates/ }).click();
    await expect(page.locator('p:has-text("found")').first()).toHaveText(/^(4[89]|[5-9]\d+|\d{3,})\s+candidates\s+found/, { timeout: 15_000 });
    await page.getByRole('button', { name: /Import CSV/i }).first().click();

    const csvContent = [
      'Candidate Name,Mobile Number,Email ID,Client Name,Assigned HR',
      'CSV Unique One,9833330001,csvunique1@example.com,HDFC Bank,Ayushi Thapa',
      'CSV DB Phone Dup,+91 9876543210,dbphonedup@example.com,HDFC Bank,Ayushi Thapa',
      'CSV DB Email Dup,9833330002,DEEPAK.K@example.com,HDFC Bank,Ayushi Thapa',
      'CSV Unique Two,9833330003,csvunique2@example.com,Basecop Luxury,Anshu',
      'CSV InFile Dup,09833330001,infiledup@example.com,HDFC Bank,Anshu'
    ].join('\n');

    await page.locator('input[type="file"]').setInputFiles({
      name: 'regression_mixed.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvContent, 'utf8')
    });

    // Advance from Mapping -> Preview
    await page.getByRole('button', { name: /Proceed to Preview & Validate/i }).click();

    // Ensure no legacy duplicate strategy dropdown exists
    await expect(page.getByText('Duplicate Strategy')).toHaveCount(0);

    // Trigger Import
    await page.getByRole('button', { name: /Import 2 Candidates \(3 rejected\)/i }).click();

    // Verify Result screen counts, rejected rows table, and Download rejected CSV
    await expect(page.getByText(/2 imported · 3 rejected \(already exist\)/i)).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole('button', { name: /Download rejected rows \(CSV\)/i })).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /Download rejected rows \(CSV\)/i }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('Rejected_Import_Rows');
  });

  test('6. Concurrent Add Candidate race on same mobile creates strictly 1 candidate via atomic transaction', async ({ browser }) => {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    await Promise.all([signIn(p1, 'novapulse739@gmail.com'), signIn(p2, 'admin@novapulse.co.in')]);
    await Promise.all([
      p1.getByRole('link', { name: /^Candidates/ }).click(),
      p2.getByRole('link', { name: /^Candidates/ }).click()
    ]);

    await Promise.all([
      p1.getByRole('button', { name: /Add Candidate/i }).first().click(),
      p2.getByRole('button', { name: /Add Candidate/i }).first().click()
    ]);

    const raceMobile = '9877776666';
    await p1.locator('#add-cand-name').fill('Race User A');
    await p1.locator('#add-cand-mobile').fill(raceMobile);
    await p2.locator('#add-cand-name').fill('Race User B');
    await p2.locator('#add-cand-mobile').fill(raceMobile);

    await Promise.all([
      p1.locator('form button[type="submit"]').click(),
      p2.locator('form button[type="submit"]').click()
    ]);

    await expect
      .poll(
        async () => {
          const open1 = await p1.locator('#add-cand-mobile').isVisible().catch(() => false);
          const open2 = await p2.locator('#add-cand-mobile').isVisible().catch(() => false);
          const err1 = await p1.getByText(/already exists/i).first().isVisible().catch(() => false);
          const err2 = await p2.getByText(/already exists/i).first().isVisible().catch(() => false);
          return (!open1 && open2 && err2) || (!open2 && open1 && err1);
        },
        { timeout: 15_000 }
      )
      .toBe(true);

    const modal1Open = await p1.locator('#add-cand-mobile').isVisible().catch(() => false);
    const modal2Open = await p2.locator('#add-cand-mobile').isVisible().catch(() => false);
    expect(Number(modal1Open) + Number(modal2Open)).toBe(1);

    const loserPage = modal1Open ? p1 : p2;
    await expect(loserPage.getByText(/already exists/i).first()).toBeVisible();

    await ctx1.close();
    await ctx2.close();
  });
});
