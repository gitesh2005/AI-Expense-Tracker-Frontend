import { expect, test } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { mockToken } from './session-fixtures.js';

const marker = '<strong data-rendering-probe>sample</strong>';
const description = `Coffee & cake "for two" < 300 ${marker}`;
const spreadsheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const expense = { id: 'expense-one', description, category: 'Food', amount: 90.25, expenseDate: '2025-03-04' };

async function mockApi(page, baseURL, overrides = {}) {
  const appOrigin = new URL(baseURL).origin;
  const responses = {
    'POST /api/auth/login': { json: { token: mockToken(), user: { email: 'test@example.com' } } },
    'GET /api/expenses': { json: [expense] },
    'GET /api/expenses/archives': { json: [] },
    ...overrides,
  };
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) {
      return route.abort();
    }
    if (!url.pathname.startsWith('/api/')) {
      return route.continue();
    }
    const response = responses[`${route.request().method()} ${url.pathname}`];
    if (typeof response === 'function') {
      return route.fulfill(response(route.request()));
    }
    return response ? route.fulfill(response) : route.abort();
  });
}

async function submitLogin(page) {
  await page.goto('/');
  await page.getByLabel('Email address').fill('test@example.com');
  await page.getByLabel('Password', { exact: true }).fill('mock-password');
  await page.getByRole('button', { name: 'Sign in', exact: false }).click();
}

test('renders expense descriptions, account details, and archives as literal text', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, {
    'POST /api/auth/login': { json: { token: mockToken(), user: { email: marker } } },
    'GET /api/expenses/archives': { json: [{ id: 'archive-one', monthLabel: marker, totalAmount: 90.25 }] },
  });
  await submitLogin(page);

  await expect(page.locator('.exp-desc')).toHaveText(description);
  await expect(page.locator('.account-email')).toHaveText(marker);
  await expect(page.locator('.account-email')).toHaveAttribute('title', marker);
  await expect(page.locator('.archive-card h3')).toHaveText(marker);
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('does not reflect URL query or fragment text into the login screen', async ({ page, baseURL }) => {
  await mockApi(page, baseURL);
  const input = encodeURIComponent(marker);
  await page.goto(`/?description=${input}#${input}`);

  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('renders category and chart labels as text and limits category styling', async ({ page, baseURL }) => {
  const category = `extra-class ${marker}`;
  await mockApi(page, baseURL, {
    'GET /api/expenses': { json: [
      { ...expense, category },
      { ...expense, id: 'expense-two', category: '__proto__', amount: 10.25 },
    ] },
  });
  await submitLogin(page);

  const categoryBadge = page.locator('.exp-category').filter({ hasText: category });
  await expect(categoryBadge).toHaveText(`${category} · edit`);
  await expect(categoryBadge).toHaveClass('exp-category cat-other');
  await expect(page.locator('.recharts-legend-item-text').filter({ hasText: category })).toBeVisible();
  await expect(page.locator('.recharts-legend-item-text').filter({ hasText: '__proto__' })).toBeVisible();
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('renders AI insights as text without creating markup', async ({ page, baseURL }) => {
  const suggestion = `Compare prices & save. <a href="javascript:void(0)">sample link</a> ${marker}`;
  await mockApi(page, baseURL, { 'GET /api/expenses/insights': { json: { suggestion } } });
  await submitLogin(page);
  await page.getByRole('button', { name: 'Get an insight' }).click();

  await expect(page.locator('.suggestion-card')).toHaveText(suggestion);
  await expect(page.locator('.suggestion-card a')).toHaveCount(0);
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('preserves literal special characters through expense entry and display', async ({ page, baseURL }) => {
  const entered = 'R&D "lunch" < 300 — café';
  let saved;
  await mockApi(page, baseURL, {
    'GET /api/expenses': () => ({ json: saved ? [saved] : [] }),
    'POST /api/expenses': (request) => {
      const body = request.postDataJSON();
      saved = { ...expense, description: body.description, amount: body.amount };
      return { json: saved };
    },
  });
  await submitLogin(page);
  await expect(page.getByText('Your latest activity will show up here.', { exact: false })).toBeVisible();
  await page.getByPlaceholder('What did you spend on?').fill(entered);
  await page.getByRole('textbox', { name: 'Amount (₹)' }).fill('12.50');
  await page.getByRole('button', { name: 'Add expense' }).click();

  await expect(page.locator('.exp-desc')).toHaveText(entered);
  expect(saved.description).toBe(entered);
  expect(saved.amount).toBe(12.5);
});

test('rejects a non-text AI insight without crashing the dashboard', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, { 'GET /api/expenses/insights': { json: { suggestion: { message: marker } } } });
  await submitLogin(page);
  await page.getByRole('button', { name: 'Get an insight' }).click();

  await expect(page.getByRole('alert')).toContainText('No insight was returned.');
  await expect(page.locator('.exp-desc')).toHaveText(description);
  await expect(page.locator('.suggestion-card')).toHaveCount(0);
});

test('renders an extracted receipt description as text after reloading expenses', async ({ page, baseURL }) => {
  const extracted = `Receipt & change ${marker}`;
  let uploadedExpense;
  await mockApi(page, baseURL, {
    'GET /api/expenses': () => ({ json: uploadedExpense ? [uploadedExpense] : [] }),
    'POST /api/expenses/receipt-preview': { json: { ...expense, description: extracted, expenseDate: '2026-03-04' } },
    'POST /api/expenses': () => {
      uploadedExpense = { ...expense, description: extracted };
      return { json: uploadedExpense };
    },
  });
  await submitLogin(page);
  await expect(page.getByText('Your latest activity will show up here.', { exact: false })).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64'),
  });
  await page.getByRole('button', { name: 'Extract receipt details' }).click();
  await expect(page.getByLabel('Receipt description')).toHaveValue(extracted);
  await page.getByRole('button', { name: 'Save receipt expense' }).click();

  await expect(page.locator('.exp-desc')).toHaveText(extracted);
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('shows a local login error without rendering backend messages', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, {
    'POST /api/auth/login': { status: 401, json: { message: marker, fieldErrors: { email: marker } } },
  });
  await submitLogin(page);

  await expect(page.getByRole('alert')).toHaveText('The email or password is incorrect.');
  await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('shows a local dashboard error without rendering backend messages', async ({ page, baseURL }) => {
  const backendMessage = '<em data-rendering-probe>mock internal service detail</em>';
  await mockApi(page, baseURL, { 'GET /api/expenses/insights': { status: 500, json: { message: backendMessage } } });
  await submitLogin(page);
  await page.getByRole('button', { name: 'Get an insight' }).click();

  await expect(page.getByRole('alert')).toContainText('Could not generate an insight right now.');
  await expect(page.getByText(backendMessage, { exact: false })).toHaveCount(0);
  await expect(page.locator('[data-rendering-probe]')).toHaveCount(0);
});

test('rejects a URL-like export response without navigating or downloading', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, {
    'GET /api/expenses/export': { contentType: 'text/plain', body: 'javascript:void(0)' },
  });
  await submitLogin(page);
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await page.getByRole('button', { name: 'Export Excel' }).click();

  await expect(page.getByRole('alert')).toContainText('The API did not return a spreadsheet.');
  await expect(page).toHaveURL('/');
  await expect(page.locator('a[href^="javascript:" i]')).toHaveCount(0);
  expect(downloads).toBe(0);
});

test('downloads the expected spreadsheet response through a local blob URL', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, {
    'GET /api/expenses/export': { contentType: spreadsheetType, body: 'mock spreadsheet bytes' },
  });
  await submitLogin(page);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel' }).click();
  const download = await downloadEvent;

  expect(download.url()).toMatch(/^blob:/);
  expect(download.suggestedFilename()).toMatch(/^expenses-\d{4}-\d{2}-\d{2}\.xlsx$/);
  expect(await download.failure()).toBeNull();
});
