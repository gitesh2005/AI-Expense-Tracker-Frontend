import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import { mockToken } from './session-fixtures.js';

const firstEmail = 'workflow-first@example.invalid';
const secondEmail = 'workflow-second@example.invalid';
const fixedTime = new Date('2026-07-18T12:00:00Z');
const firstExpense = {
  id: 'workflow-first', description: 'First account expense', amount: 0.1, category: 'Food', expenseDate: '2026-07-02',
};
const secondExpense = {
  id: 'workflow-second', description: 'Second account expense', amount: 42, category: 'Health', expenseDate: '2026-07-05',
};
const archive = { id: 'workflow-archive', monthLabel: 'Mock July archive', totalAmount: 80 };
const receipt = {
  name: 'mock-receipt.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64'),
};

async function mockWorkflows(page, baseURL, overrides = {}) {
  const origin = new URL(baseURL).origin;
  const calls = [];
  const blockedOrigins = [];
  const exp = Math.floor(fixedTime.getTime() / 1000) + 3600;
  const tokens = new Map([firstEmail, secondEmail].map((email) => [email, mockToken({ email, exp })]));
  const accounts = new Map([...tokens].map(([email, token]) => ['Bearer ' + token, email]));
  await page.context().route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      blockedOrigins.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const key = request.method() + ' ' + url.pathname;
    const authorization = request.headers().authorization;
    const email = accounts.get(authorization);
    calls.push({ key, email, hasAuthorization: Boolean(authorization) });
    if (key === 'POST /api/auth/login' || key === 'POST /api/auth/register') {
      const { email: submittedEmail } = request.postDataJSON();
      const token = tokens.get(submittedEmail);
      return token && !authorization
        ? route.fulfill({ status: key.endsWith('/register') ? 201 : 200, json: { token, user: { email: submittedEmail } } })
        : route.fulfill({ status: 401, json: {} });
    }
    if (!email) return route.fulfill({ status: 401, json: {} });
    if (overrides[key]) return overrides[key](route, email);
    if (key === 'GET /api/expenses') {
      return route.fulfill({ json: [email === firstEmail ? firstExpense : secondExpense] });
    }
    if (key === 'GET /api/expenses/archives') return route.fulfill({ json: email === firstEmail ? [archive] : [] });
    return route.fulfill({ status: 404, json: {} });
  });
  return { calls, blockedOrigins };
}

async function enterDashboard(page, email, register = false) {
  if (register) await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('mock-workflow-password');
  await page.getByRole('button', { name: register ? 'Create account' : 'Sign in', exact: true }).click();
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
}

test.use({ viewport: { width: 375, height: 812 }, timezoneId: 'UTC' });

test('registers, renders exact monthly totals and archives, then signs out at mobile width', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(fixedTime);
  const { calls, blockedOrigins } = await mockWorkflows(page, baseURL, {
    'GET /api/expenses': (route) => route.fulfill({ json: [
      firstExpense,
      { ...firstExpense, id: 'july-second-row', description: 'Another July row', amount: 0.2 },
      { ...firstExpense, id: 'june-row', description: 'A June row', amount: 12.34, expenseDate: '2026-06-02' },
    ] }),
  });
  await page.goto('/');
  await enterDashboard(page, firstEmail, true);
  await expect(page.getByText(firstExpense.description)).toBeVisible();
  await expect(page.getByText(archive.monthLabel)).toBeVisible();
  await expect(page.getByTitle('Jun 2026: ₹12.34')).toBeVisible();
  await expect(page.getByTitle('Jul 2026: ₹0.30')).toBeVisible();
  await expect(page.locator('.month-column')).toHaveCount(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  await expect(page.getByText(firstExpense.description)).toHaveCount(0);
  await expect(page.getByText(archive.monthLabel)).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
  expect(calls).toEqual([
    { key: 'POST /api/auth/register', email: undefined, hasAuthorization: false },
    { key: 'GET /api/expenses', email: firstEmail, hasAuthorization: true },
    { key: 'GET /api/expenses/archives', email: firstEmail, hasAuthorization: true },
  ]);
  expect(blockedOrigins).toEqual([]);
});

test('aborts a pending receipt on sign-out and ignores its late response after account switching', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(fixedTime);
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.receiptUploadAborted = false;
    window.fetch = (request, options) => {
      if (request instanceof Request && new URL(request.url).pathname === '/api/expenses/from-screenshot') {
        request.signal.addEventListener('abort', () => { window.receiptUploadAborted = true; }, { once: true });
      }
      return originalFetch(request, options);
    };
  });
  let releaseReceipt;
  let responseAttempted;
  const receiptPending = new Promise((resolve) => { releaseReceipt = resolve; });
  const receiptFinished = new Promise((resolve) => { responseAttempted = resolve; });
  const lateDescription = 'Late first-account receipt';
  const { calls, blockedOrigins } = await mockWorkflows(page, baseURL, {
    'POST /api/expenses/from-screenshot': async (route) => {
      await receiptPending;
      try {
        await route.fulfill({ json: { ...firstExpense, id: 'late-receipt', description: lateDescription } });
      } catch {
        // The browser may already have closed the intercepted request.
      } finally {
        responseAttempted();
      }
    },
  });
  await page.goto('/');
  await enterDashboard(page, firstEmail);
  await page.locator('input[type="file"]').setInputFiles(receipt);
  const upload = page.waitForRequest('**/api/expenses/from-screenshot');
  try {
    await page.getByRole('button', { name: 'Send and save receipt' }).click();
    await upload;
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect.poll(() => page.evaluate(() => window.receiptUploadAborted)).toBe(true);
    await enterDashboard(page, secondEmail);
  } finally {
    releaseReceipt();
  }
  await receiptFinished;
  await expect(page.getByText(secondExpense.description)).toBeVisible();
  await expect(page.getByText(firstExpense.description)).toHaveCount(0);
  await expect(page.getByText(archive.monthLabel)).toHaveCount(0);
  await expect(page.getByText(lateDescription)).toHaveCount(0);
  await expect(page.getByText('Receipt expense saved. Review the details below.')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Confirm receipt upload' })).toHaveCount(0);
  expect(calls.filter(({ key }) => key === 'POST /api/expenses/from-screenshot')).toEqual([
    { key: 'POST /api/expenses/from-screenshot', email: firstEmail, hasAuthorization: true },
  ]);
  expect(calls.filter(({ key }) => key === 'GET /api/expenses').map(({ email }) => email)).toEqual([firstEmail, secondEmail]);
  expect(blockedOrigins).toEqual([]);
});

test('keeps an insight rate-limit cooldown isolated to the account that received it', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(fixedTime);
  const { calls, blockedOrigins } = await mockWorkflows(page, baseURL, {
    'GET /api/expenses/insights': (route, email) => email === firstEmail
      ? route.fulfill({ status: 429, headers: { 'retry-after': '60' }, json: { message: 'Mock internal limit' } })
      : route.fulfill({ json: { suggestion: 'Second account insight' } }),
  });
  await page.goto('/');
  await enterDashboard(page, firstEmail);
  const insight = page.getByRole('button', { name: 'Get an insight' });
  await insight.click();
  await expect(page.getByRole('alert')).toContainText('Try again in about 1 minute.');
  await insight.click();
  await expect(page.getByRole('alert')).toContainText('Try again in about 1 minute.');
  expect(calls.filter(({ key }) => key === 'GET /api/expenses/insights').map(({ email }) => email)).toEqual([firstEmail]);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await enterDashboard(page, secondEmail);
  await insight.click();
  await expect(page.getByText('Second account insight')).toBeVisible();
  await expect(page.getByText('Mock internal limit')).toHaveCount(0);
  expect(calls.filter(({ key }) => key === 'GET /api/expenses/insights').map(({ email }) => email)).toEqual([firstEmail, secondEmail]);
  expect(blockedOrigins).toEqual([]);
});
