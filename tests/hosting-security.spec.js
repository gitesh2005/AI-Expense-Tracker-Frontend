import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { build, preview } from 'vite';
import { mockToken } from './session-fixtures.js';

const apiOrigin = 'https://ai-expense-tracker-ow9p.onrender.com';
let server;
let site;
let rules;

function parseHeaders(file) {
  return new Map(file.trim().split(/\r?\n\r?\n/).map((block) => {
    const [path, ...lines] = block.split(/\r?\n/);
    const headers = Object.fromEntries(lines.map((line) => {
      const separator = line.indexOf(':');
      return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
    }));
    return [path, headers];
  }));
}

test.beforeAll(async () => {
  const useReleaseArtifact = process.env.PLAYWRIGHT_USE_DIST === '1';
  let outDir = resolve('dist');
  if (!useReleaseArtifact) {
    const outputRoot = test.info().project.outputDir;
    await mkdir(outputRoot, { recursive: true });
    outDir = await mkdtemp(join(outputRoot, 'hosting-build-'));
  }
  const config = {
    build: { outDir },
    define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify(apiOrigin + '/api') },
    logLevel: 'silent',
  };
  if (!useReleaseArtifact) {
    const previousMode = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await build(config);
    } finally {
      if (previousMode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousMode;
    }
  }
  rules = parseHeaders(await readFile(join(outDir, '_headers'), 'utf8'));
  server = await preview({
    ...config,
    plugins: [{
      name: 'test-netlify-static-headers',
      configurePreviewServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          const path = request.url.split('?')[0];
          if (path === '/api' || path.startsWith('/api/')) {
            response.writeHead(404).end('Release tests mock the approved backend origin.');
            return;
          }
          for (const [key, value] of Object.entries({ ...rules.get('/*'), ...rules.get(path) })) {
            response.setHeader(key, value);
          }
          next();
        });
      },
    }],
    preview: { host: '127.0.0.1', port: 4174, strictPort: true },
  });
  site = 'http://127.0.0.1:4174';
});

test.afterAll(async () => {
  await server?.close();
});

function recordViolations() {
  window.cspViolations = [];
  window.addEventListener('securitypolicyviolation', (event) => {
    window.cspViolations.push(event.effectiveDirective);
  });
}

for (const reportOnly of [true, false]) {
  test('loads the production app under ' + (reportOnly ? 'report-only' : 'enforced') + ' CSP', async ({ page }) => {
    await page.addInitScript(recordViolations);
    if (reportOnly) {
      await page.route(site + '/', async (route) => {
        const response = await route.fetch();
        const headers = response.headers();
        headers['content-security-policy-report-only'] = headers['content-security-policy'];
        delete headers['content-security-policy'];
        await route.fulfill({ response, headers });
      });
    }
    const email = 'headers-test@example.invalid';
    const requests = new Set();
    const ledger = [{ id: 'headers-row', description: 'Test meal', amount: 43.2, category: 'Food', expenseDate: '2026-07-01' }];
    const responses = {
      'POST /api/auth/login': { json: { token: mockToken({ email }), user: { email } } },
      'GET /api/expenses': { json: ledger },
      'GET /api/expenses/archives': { json: [{ id: 'july', monthLabel: 'July test snapshot', totalAmount: 50 }] },
      'GET /api/expenses/insights': { json: { suggestion: 'Test budget advice' } },
      'POST /api/expenses/receipt-preview': { json: ledger[0] },
      'GET /api/expenses/export': { body: 'synthetic spreadsheet', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    };
    await page.route(apiOrigin + '/api/**', (route) => {
      const request = route.request();
      const key = request.method() + ' ' + new URL(request.url()).pathname;
      const headers = {
        'access-control-allow-origin': site,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-expose-headers': 'content-type',
      };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      requests.add(key);
      return responses[key] ? route.fulfill({ ...responses[key], headers }) : route.abort();
    });
    const response = await page.goto(site);
    const headers = response.headers();
    expect(headers[reportOnly ? 'content-security-policy-report-only' : 'content-security-policy']).toContain("script-src 'self'");
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['permissions-policy']).toContain('microphone=(self)');
    // Vite preview sets its own cache header. Check the published Netlify rules.
    expect(rules.get('/')['Cache-Control']).toBe('public, max-age=0, must-revalidate');
    expect(rules.get('/index.html')).toEqual(rules.get('/'));
    const explicitIndex = await page.request.get(site + '/index.html');
    expect(explicitIndex.headers()['content-security-policy']).toContain("script-src 'self'");
    expect(await page.evaluate(() => document.featurePolicy.allowsFeature('microphone'))).toBe(true);
    expect(await page.evaluate(() => document.featurePolicy.allowsFeature('camera'))).toBe(false);

    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('mock-headers-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText('Test meal', { exact: true })).toBeVisible();
    await expect(page.getByText('July test snapshot')).toBeVisible();
    await expect(page.locator('.recharts-sector').first()).toBeVisible();
    await page.getByRole('button', { name: 'Archive & clear all expenses' }).click();
    const archiveConfirmation = page.getByRole('alertdialog', { name: 'Archive and clear all expenses?' });
    await expect(archiveConfirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(archiveConfirmation).toHaveCount(0);
    await page.getByRole('button', { name: 'Get an insight' }).click();
    await expect(page.getByText('Test budget advice')).toBeVisible();

    const receipt = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64');
    await page.locator('input[type="file"]').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: receipt });
    await page.getByRole('button', { name: 'Extract receipt details' }).click();
    await expect(page.getByRole('form', { name: 'Review receipt' })).toBeVisible();
    await page.getByRole('button', { name: 'Discard receipt draft' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
    expect(requests).toEqual(new Set(Object.keys(responses)));
    expect(await page.evaluate(() => window.cspViolations)).toEqual([]);
  });
}

test('blocks inline JavaScript and browser connections to unrelated origins', async ({ page }) => {
  await page.addInitScript(recordViolations);
  let outgoing = false;
  await page.route('https://policy-test.example.invalid/**', (route) => {
    outgoing = true;
    return route.abort();
  });
  await page.goto(site);
  await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'document.body.dataset.inlineProbe = "ran"';
    document.head.append(script);
    await fetch('https://policy-test.example.invalid/check').catch(() => {});
  });
  await expect.poll(() => page.evaluate(() => window.cspViolations)).toEqual(expect.arrayContaining(['script-src-elem', 'connect-src']));
  await expect(page.locator('[data-inline-probe]')).toHaveCount(0);
  expect(outgoing).toBe(false);
});

test('prevents the production document from rendering inside a frame', async ({ page }) => {
  await page.route(site + '/frame-parent', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<iframe title="Frame test" src="/"></iframe>',
  }));
  const documentResponse = page.waitForResponse((response) => response.url() === site + '/' && response.request().isNavigationRequest());
  await page.goto(site + '/frame-parent');
  const headers = (await documentResponse).headers();
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(await page.locator('iframe').evaluate((frame) => frame.contentDocument === null)).toBe(true);
});
