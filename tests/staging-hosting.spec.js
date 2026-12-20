import { expect, test } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { build } from 'vite';
import { mockToken } from './session-fixtures.js';

const stagingSite = 'https://ai-expense-tracker-staging.netlify.app';
const stagingApi = 'https://ai-expense-tracker-staging.onrender.com';
const productionApi = 'https://ai-expense-tracker-ow9p.onrender.com';
const fixtureEmail = 'staging-browser@example.invalid';
const sessionId = '0'.repeat(31) + '1';
function mintToken() {
  const now = Math.floor(Date.now() / 1000);
  const [header, , signature] = mockToken({ email: fixtureEmail }).split('.');
  const payload = Buffer.from(JSON.stringify({ exp: now + 120, iat: now, sid: sessionId, nonce: randomUUID() })).toString('base64url');
  return [header, payload, signature].join('.');
}
const ledger = [{ id: 'staging-1', description: 'Synthetic staging expense', amount: 12.34, category: 'Food', expenseDate: '2026-01-01' }];
let outDir;
let policy;

test.beforeAll(async () => {
  const root = test.info().project.outputDir;
  await mkdir(root, { recursive: true });
  outDir = await mkdtemp(join(root, 'staging-build-'));
  const previousNodeEnv = process.env.NODE_ENV;
  const previousApi = process.env.VITE_API_BASE_URL;
  process.env.NODE_ENV = 'production';
  process.env.VITE_API_BASE_URL = stagingApi + '/api';
  try {
    await build({ mode: 'staging', build: { outDir }, logLevel: 'silent' });
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousApi === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = previousApi;
  }
  const headers = await readFile(join(outDir, '_headers'), 'utf8');
  policy = headers.match(/^\s*Content-Security-Policy: (.+)$/m)[1].trim();
});

async function openStagingBuild(page, origin, onRenew) {
  const auth = { token: mintToken(), user: { email: fixtureEmail } };
  const requests = [];
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && (url.pathname === '/' || /^\/assets\/[\w.-]+\.(js|css)$/.test(url.pathname))) {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const mime = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
      return route.fulfill({
        body: await readFile(join(outDir, file)),
        contentType: mime,
        headers: { 'content-security-policy': policy },
      });
    }

    if (url.pathname.startsWith('/api/')) requests.push(request);
    if (url.origin === origin && url.pathname === '/api/auth/browser/login') {
      return route.fulfill({ json: auth });
    }
    if (url.origin === origin && url.pathname === '/api/auth/browser/' + sessionId + '/refresh') {
      return onRenew ? onRenew(route, auth) : route.abort();
    }
    if (url.origin === origin && url.pathname === '/api/auth/browser/' + sessionId + '/logout') {
      return route.fulfill({ status: 204 });
    }
    if (url.origin !== stagingApi) return route.abort();
    const headers = {
      'access-control-allow-origin': stagingSite,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/api/auth/login') {
      return route.fulfill({ headers, json: auth });
    }
    if (url.pathname === '/api/expenses') return route.fulfill({ headers, json: ledger });
    if (url.pathname === '/api/expenses/archives') return route.fulfill({ headers, json: [] });
    if (url.pathname === '/api/expenses/insights') return route.fulfill({ headers, json: { suggestion: 'Synthetic hosted insight' } });
    if (url.pathname === '/api/expenses/export') {
      return route.fulfill({ headers, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'PK synthetic' });
    }
    return route.abort();
  });
  await page.goto(origin + '/');
  await page.getByLabel('Email address').fill(fixtureEmail);
  await page.getByLabel('Password', { exact: true }).fill('synthetic-staging-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  return requests;
}

test('staging build binds CSP and bearer requests to the staging API', async ({ page }) => {
  expect(policy).toContain(`connect-src 'self' ${stagingApi};`);
  expect(policy).not.toContain(productionApi);
  const requests = await openStagingBuild(page, stagingSite);

  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  const protectedGet = requests.find((request) => request.url() === stagingApi + '/api/expenses');
  expect(protectedGet.headers().authorization).toMatch(/^Bearer \S+$/);
  const login = requests.find((request) => request.url() === stagingSite + '/api/auth/browser/login');
  expect(login.headers().authorization).toBeUndefined();
  expect(requests.every((request) => request === login || new URL(request.url()).origin === stagingApi)).toBe(true);
});

test('staging build refuses to submit credentials from an unrelated site', async ({ page }) => {
  const requests = await openStagingBuild(page, 'https://unrelated.example.invalid');

  await expect(page.getByRole('alert')).toContainText('The API destination is unavailable.');
  expect(requests).toHaveLength(0);
});


test('active use survives the two-minute access deadline and a lost renewal response', async ({ page }) => {
  await page.clock.install();
  const attempts = [];
  await openStagingBuild(page, stagingSite, (route, auth) => {
    attempts.push(route.request().postDataJSON().attempt);
    if (attempts.length === 1) return route.abort();
    return route.fulfill({ json: { ...auth, token: mintToken() } });
  });
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  await page.clock.runFor(111_000);
  await expect.poll(() => attempts.length).toBe(1);
  await expect(page.getByLabel('Email address')).toHaveCount(0);
  await page.clock.runFor(10_000);
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[1]).toBe(attempts[0]);
  await page.reload();
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
});

test('refresh rejection returns the user to sign-in without rendering the ledger', async ({ page }) => {
  await page.clock.install();
  await openStagingBuild(page, stagingSite, (route) => route.fulfill({ status: 401 }));
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  await page.clock.runFor(111_000);
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toHaveCount(0);
});

test('manual sign-out clears the ledger and requests server-side revocation', async ({ page }) => {
  const requests = await openStagingBuild(page, stagingSite);
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect.poll(() => requests.some(request => request.url().endsWith('/' + sessionId + '/logout'))).toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem('expense-tracker-auth'))).toBeNull();
});

test('concurrent protected actions share one near-expiry renewal', async ({ page }) => {
  await page.clock.install();
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let renewals = 0;
  const requests = await openStagingBuild(page, stagingSite, async (route, auth) => {
    renewals++;
    await pending;
    return route.fulfill({ json: { ...auth, token: mintToken() } });
  });
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  await page.clock.runFor(111_000);
  await expect.poll(() => renewals).toBe(1);
  await page.getByRole('button', { name: /^Get an insight/ }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export Excel/ }).click();
  release();
  await expect(page.getByText('Synthetic hosted insight')).toBeVisible();
  await download;
  const insight = requests.find((request) => request.url().endsWith('/api/expenses/insights'));
  const exportFile = requests.find((request) => request.url().endsWith('/api/expenses/export'));
  const initial = requests.find((request) => request.url().endsWith('/api/expenses'));
  expect(renewals).toBe(1);
  expect(insight.headers().authorization === exportFile.headers().authorization).toBe(true);
  expect(initial.headers().authorization !== insight.headers().authorization).toBe(true);
});

test('an inactive managed session expires without polling the refresh endpoint', async ({ page }) => {
  await page.clock.install();
  let renewals = 0;
  await openStagingBuild(page, stagingSite, () => { renewals++; throw new Error('Unexpected idle refresh'); });
  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  await page.clock.fastForward(30 * 60_000 + 2_000);
  await expect(page.getByLabel('Email address')).toBeVisible();
  expect(renewals).toBe(0);
});