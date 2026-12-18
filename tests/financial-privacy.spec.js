import { expect, test } from '@playwright/test';
import { mockToken } from './session-fixtures.js';

const firstEmail = 'privacy-first@example.invalid';
const secondEmail = 'privacy-second@example.invalid';
const spreadsheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const expense = { id: 'privacy-ledger', description: 'Mock private expense', amount: 12.34, category: 'Food' };

async function signIn(page, email = firstEmail) {
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('mock-privacy-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
}

async function mockAccount(page, exportResponse) {
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/login') {
      const { email } = request.postDataJSON();
      return route.fulfill({ json: { token: mockToken({ email }), user: { email } } });
    }
    if (path === '/api/expenses') {
      return route.fulfill({ json: [expense] });
    }
    if (path === '/api/expenses/archives') {
      return route.fulfill({ json: [] });
    }
    if (path === '/api/expenses/export' && exportResponse) {
      return exportResponse(route);
    }
    return route.abort();
  });
}

test('bypasses a populated browser HTTP cache and keeps account data out of storage, URLs and logs', async ({ page }) => {
  const logs = [];
  const apiRequests = [];
  page.on('console', (message) => logs.push(message.text()));
  page.on('pageerror', (error) => logs.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) {
      apiRequests.push({ url: request.url(), referrer: request.headers().referer });
    }
  });
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.mockPrivacyRequests = [];
    window.fetch = (request, options) => {
      if (request instanceof Request && new URL(request.url).pathname.startsWith('/api/')) {
        window.mockPrivacyRequests.push({
          cache: request.cache,
          referrerPolicy: request.referrerPolicy,
          credentials: request.credentials,
        });
      }
      return originalFetch(request, options);
    };
  });
  await page.goto('/?source=mock-privacy-probe');
  await signIn(page);
  await expect(page.getByText('First private expense 1')).toBeVisible();
  await expect(page.getByText('First private archive')).toBeVisible();

  // No Playwright route interception here. Confirm the fixture is cacheable
  // before proving the app client neither reads nor seeds the cached copy.
  const snapshot = await page.evaluate(async () => {
    const token = sessionStorage.getItem('expense-tracker-auth');
    const headers = { Authorization: `Bearer ${token}` };
    const readNormally = async () => {
      const response = await window.fetch('/api/expenses', { headers, credentials: 'omit', referrerPolicy: 'no-referrer' });
      return (await response.json())[0].description;
    };
    const firstDefault = await readNormally();
    const secondDefault = await readNormally();
    const expenseApiPath = '/src/api/expenseApi.js';
    const { listExpenses } = await import(expenseApiPath);
    const fresh = (await listExpenses()).rows[0].description;
    const thirdDefault = await readNormally();
    return { firstDefault, secondDefault, fresh, thirdDefault, options: window.mockPrivacyRequests };
  });
  expect(snapshot).toMatchObject({
    firstDefault: 'First private expense 2',
    secondDefault: 'First private expense 2',
    fresh: 'First private expense 3',
    thirdDefault: 'First private expense 2',
  });
  expect(snapshot.options.length).toBeGreaterThanOrEqual(4);
  for (const options of snapshot.options) {
    expect(options).toEqual({ cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit' });
  }
  await page.getByRole('textbox', { name: 'Expense description' }).fill('Private mock draft');
  await expect(page.locator('.expense-form')).toHaveAttribute('autocomplete', 'off');
  await expect(page.getByRole('textbox', { name: 'Expense description' })).toHaveAttribute('spellcheck', 'false');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
  await signIn(page, secondEmail);
  await expect(page.getByText('Second private expense 1')).toBeVisible();
  await expect(page.getByText('Second private archive')).toBeVisible();
  await expect(page.getByText('First private', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Expense description' })).toHaveValue('');

  const storage = await page.evaluate(async () => ({
    tabKeys: Object.keys(sessionStorage).sort(),
    persistent: Object.entries(localStorage),
    applicationCaches: await caches.keys(),
    indexedDatabases: await indexedDB.databases(),
  }));
  expect(storage.tabKeys).toEqual(['expense-tracker-auth', 'expense-tracker-session-group']);
  expect(storage.persistent.length).toBe(1);
  expect(storage.persistent[0][0]).toMatch(/^expense-tracker-ended-[a-f0-9]{32}$/);
  expect(storage.persistent[0][1]).toMatch(/^\d+$/);
  expect(storage.applicationCaches).toEqual([]);
  expect(storage.indexedDatabases).toEqual([]);
  expect(apiRequests.filter(({ referrer }) => referrer)).toEqual([]);
  expect(apiRequests.filter(({ url }) => new URL(url).search)).toEqual([]);
  expect(logs.join('\n')).not.toMatch(/private expense|private archive|Private mock draft|privacy-(?:first|second)@/);
});

test('blocks API query strings before dispatch', async ({ page }) => {
  await mockAccount(page);
  const requested = [];
  page.on('request', (request) => requested.push(request.url()));
  await page.goto('/');
  await signIn(page);
  const error = await page.evaluate(async () => {
    const apiPath = '/src/api/axiosConfig.js';
    const { default: api } = await import(apiPath);
    try {
      await api.get('/expenses', { params: { description: 'mock private query' } });
      return '';
    } catch (requestError) {
      return requestError.message;
    }
  });
  expect(error).toBe('The API destination is unavailable.');
  expect(requested.filter((url) => new URL(url).pathname.startsWith('/api/') && new URL(url).search)).toEqual([]);
});

test('cancels a pending XLSX export before a later account can download it', async ({ page }) => {
  let releaseExport;
  const pendingExport = new Promise((resolve) => { releaseExport = resolve; });
  await mockAccount(page, async (route) => {
    await pendingExport;
    await route.fulfill({ contentType: spreadsheetType, body: 'mock private spreadsheet' }).catch(() => {});
  });
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await page.goto('/');
  await signIn(page);
  const exportStarted = page.waitForRequest('**/api/expenses/export');
  await page.getByRole('button', { name: 'Export Excel' }).click();
  await exportStarted;
  const requestFailed = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/expenses/export'));

  try {
    await page.getByRole('button', { name: 'Sign out' }).click();
    expect((await requestFailed).failure()?.errorText).toBe('net::ERR_ABORTED');
    await signIn(page, secondEmail);
  } finally {
    releaseExport();
  }
  await expect(page.getByText(secondEmail)).toBeVisible();
  expect(downloads).toBe(0);
});

test('revokes the object URL after an intentional XLSX download', async ({ page }) => {
  await page.addInitScript(() => {
    const originalRevoke = URL.revokeObjectURL.bind(URL);
    window.mockRevokedUrls = [];
    URL.revokeObjectURL = (url) => {
      window.mockRevokedUrls.push(url);
      originalRevoke(url);
    };
  });
  await mockAccount(page, (route) => route.fulfill({ contentType: spreadsheetType, body: 'mock XLSX data' }));
  await page.goto('/');
  await signIn(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel' }).click();
  const exportFile = await download;
  expect(await exportFile.failure()).toBeNull();
  expect(await page.evaluate(() => window.mockRevokedUrls)).toContain(exportFile.url());
  await expect(page.locator('a[download]')).toHaveCount(0);
});

test('stops voice capture while the tab is hidden and discards a late transcript', async ({ page }) => {
  await mockAccount(page);
  await page.addInitScript(() => {
    window.mockHidden = false;
    Object.defineProperty(document, 'hidden', { get: () => window.mockHidden });
    window.SpeechRecognition = class {
      constructor() {
        window.mockRecognition = this;
        this.aborts = 0;
      }
      start() {}
      abort() { this.aborts += 1; }
    };
  });
  await page.goto('/');
  await signIn(page);
  await page.getByRole('button', { name: 'Speak your expense' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Your browser may process voice input online' })).toBeVisible();
  const aborts = await page.evaluate(() => {
    window.mockHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    window.mockHidden = false;
    window.mockRecognition.onresult({ results: [[{ transcript: 'Late private transcript' }]] });
    return window.mockRecognition.aborts;
  });
  expect(aborts).toBe(1);
  await expect(page.getByRole('textbox', { name: 'Expense description' })).toHaveValue('');
  await expect(page.getByText('Your browser may process voice input online.')).toHaveCount(0);
});
