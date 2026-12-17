import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { build } from 'vite';
import { mockToken } from './session-fixtures.js';

const stagingSite = 'https://ai-expense-tracker-staging.netlify.app';
const stagingApi = 'https://ai-expense-tracker-staging.onrender.com';
const productionApi = 'https://ai-expense-tracker-ow9p.onrender.com';
const fixtureEmail = 'staging-browser@example.invalid';
const token = mockToken({ email: fixtureEmail });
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

async function openStagingBuild(page, origin) {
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
    if (url.origin !== stagingApi) return route.abort();
    const headers = {
      'access-control-allow-origin': stagingSite,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/api/auth/login') {
      return route.fulfill({ headers, json: { token, user: { email: fixtureEmail } } });
    }
    if (url.pathname === '/api/expenses') return route.fulfill({ headers, json: ledger });
    if (url.pathname === '/api/expenses/archives') return route.fulfill({ headers, json: [] });
    return route.abort();
  });
  await page.goto(origin + '/');
  await page.getByLabel('Email address').fill(fixtureEmail);
  await page.getByLabel('Password', { exact: true }).fill('synthetic-staging-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  return requests;
}

test('staging build binds CSP and bearer requests to the staging API', async ({ page }) => {
  expect(policy).toContain(`connect-src ${stagingApi};`);
  expect(policy).not.toContain(productionApi);
  const requests = await openStagingBuild(page, stagingSite);

  await expect(page.getByText('Synthetic staging expense', { exact: true })).toBeVisible();
  const protectedGet = requests.find((request) => request.url() === stagingApi + '/api/expenses');
  expect(protectedGet.headers().authorization).toBe('Bearer ' + token);
  const login = requests.find((request) => request.url() === stagingApi + '/api/auth/login');
  expect(login.headers().authorization).toBeUndefined();
  expect(requests.every((request) => new URL(request.url()).origin === stagingApi)).toBe(true);
});

test('staging build refuses to submit credentials from an unrelated site', async ({ page }) => {
  const requests = await openStagingBuild(page, 'https://unrelated.example.invalid');

  await expect(page.getByRole('alert')).toContainText('The API destination is unavailable.');
  expect(requests).toHaveLength(0);
});
