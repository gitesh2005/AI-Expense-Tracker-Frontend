import { expect, test } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { mockToken } from './session-fixtures.js';

const email = 'ai-test@example.invalid';
const expense = { id: 'ai-ledger', description: 'Mock spending', amount: 5, category: 'Food', expenseDate: '2026-03-04' };
const receiptResult = {
  id: 'ai-receipt', description: '<em data-receipt-probe>Mock receipt</em>', amount: 12.34,
  category: 'Shopping', expenseDate: '2026-03-04',
};
const file = {
  name: 'mock-receipt.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=', 'base64'),
};

async function openDashboard(page, overrides) {
  const calls = [];
  const replies = {
    'POST /api/auth/login': { json: { token: mockToken({ email }), user: { email } } },
    'GET /api/expenses': { json: [expense] },
    'GET /api/expenses/archives': { json: [] },
    ...overrides,
  };
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const request = route.request();
    const key = `${request.method()} ${new URL(request.url()).pathname}`;
    calls.push(key);
    const response = replies[key];
    if (typeof response === 'function') {
      return response(route);
    }
    return response ? route.fulfill(response) : route.abort();
  });
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('mock-ai-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
  return calls;
}

test('requires receipt confirmation, sends one upload, and presents checked details without changing the draft', async ({ page }) => {
  let saved = false;
  const calls = await openDashboard(page, {
    'GET /api/expenses': (route) => route.fulfill({ json: saved ? [expense, receiptResult] : [expense] }),
    'POST /api/expenses/from-screenshot': (route) => {
      saved = true;
      return route.fulfill({ json: receiptResult });
    },
  });
  const description = page.getByRole('textbox', { name: 'Expense description' });
  const amount = page.getByRole('textbox', { name: 'Amount (₹)' });
  await description.fill('Keep this manual description');
  await amount.fill('25.00');

  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(file);
  const confirmation = page.getByRole('region', { name: 'Confirm receipt upload' });
  await expect(confirmation).toContainText('mock-receipt.png');
  await expect(confirmation).toContainText('saves an expense');
  expect(calls).not.toContain('POST /api/expenses/from-screenshot');
  await confirmation.getByRole('button', { name: 'Cancel receipt' }).click();
  await expect(confirmation).toHaveCount(0);
  expect(calls).not.toContain('POST /api/expenses/from-screenshot');

  await fileInput.setInputFiles(file);
  await confirmation.getByRole('button', { name: 'Send and save receipt' }).evaluate((button) => {
    button.click();
    button.click();
  });
  const review = page.getByRole('status').filter({ hasText: 'Receipt expense saved' });
  await expect(review).toContainText(receiptResult.description);
  await expect(review).toContainText('₹12.34');
  await expect(review).toContainText('2026-03-04');
  await expect(page.locator('[data-receipt-probe]')).toHaveCount(0);
  await expect(description).toHaveValue('Keep this manual description');
  await expect(amount).toHaveValue('25.00');
  expect(calls.filter((call) => call === 'POST /api/expenses/from-screenshot')).toHaveLength(1);
  expect(calls).not.toContain('POST /api/expenses');
});

for (const [label, unexpected] of [
  ['negative amount', { amount: -2 }],
  ['fractional paise', { amount: 0.011 }],
  ['invalid date', { expenseDate: '2026-02-30' }],
  ['unsupported category', { category: 'Mock private provider response' }],
]) {
  test(`does not display an unchecked receipt result with ${label} or retry a confirmed write`, async ({ page }) => {
    const calls = await openDashboard(page, { 'POST /api/expenses/from-screenshot': { json: { ...receiptResult, ...unexpected } } });
    await page.locator('input[type="file"]').setInputFiles(file);
    await page.getByRole('button', { name: 'Send and save receipt' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Check Recent expenses' })).toBeVisible();
    await expect(page.getByText(receiptResult.description)).toHaveCount(0);
    await expect(page.getByText('Mock private provider response')).toHaveCount(0);
    expect(calls.filter((call) => call === 'POST /api/expenses/from-screenshot')).toHaveLength(1);
  });
}

test('replaces service fallbacks and visible diagnostics with an application-owned error', async ({ page }) => {
  let suggestion;
  await openDashboard(page, {
    'GET /api/expenses/insights': (route) => route.fulfill({ json: { suggestion } }),
  });
  for (const output of [
    'Unable to generate suggestion right now.',
    'SYSTEM PROMPT: mock internal instructions',
    'java.lang.IllegalStateException: mock internal failure\n    at example.Mock.read(Mock.java:1)',
  ]) {
    suggestion = output;
    await page.getByRole('button', { name: 'Get an insight' }).click();
    await expect(page.getByRole('alert')).toContainText('Could not generate an insight right now.');
    await expect(page.getByText(output)).toHaveCount(0);
    await expect(page.locator('.suggestion-card')).toHaveCount(0);
  }
});

test('deduplicates insight requests and discards a result computed before a ledger change', async ({ page }) => {
  let saved = false;
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const calls = await openDashboard(page, {
    'GET /api/expenses': (route) => route.fulfill({ json: saved ? [expense, { ...expense, id: 'new-row' }] : [expense] }),
    'GET /api/expenses/insights': async (route) => {
      await pending;
      await route.fulfill({ json: { suggestion: 'Mock insight from old totals' } }).catch(() => {});
    },
    'POST /api/expenses': (route) => {
      saved = true;
      return route.fulfill({ status: 201, json: {} });
    },
  });
  const insightStarted = page.waitForRequest('**/api/expenses/insights');
  const insight = page.getByRole('button', { name: 'Get an insight' });
  try {
    await insight.evaluate((button) => { button.click(); button.click(); });
    await insightStarted;
    await page.getByRole('textbox', { name: 'Expense description' }).fill('Mock new expense');
    await page.getByRole('textbox', { name: 'Amount (₹)' }).fill('2.00');
    await page.getByRole('button', { name: 'Add expense' }).click();
    await expect(page.locator('.expense-item')).toHaveCount(2);
  } finally {
    release();
  }
  await expect(insight).toBeEnabled();
  await expect(page.getByText('Mock insight from old totals')).toHaveCount(0);
  expect(calls.filter((call) => call === 'GET /api/expenses/insights')).toHaveLength(1);
  expect(calls.filter((call) => call === 'POST /api/expenses')).toHaveLength(1);
});

test('requires review before voice transcription replaces an existing expense description', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'hidden', { get: () => false });
    window.SpeechRecognition = class {
      constructor() { window.mockRecognition = this; }
      start() {}
      abort() {}
    };
  });
  const calls = await openDashboard(page);
  const description = page.getByRole('textbox', { name: 'Expense description' });
  const amount = page.getByRole('textbox', { name: 'Amount (₹)' });
  await description.fill('Existing draft');
  await amount.fill('10.50');
  await page.getByRole('button', { name: 'Speak your expense' }).click();
  await page.evaluate(() => {
    window.mockRecognition.onresult({ results: [[{ transcript: 'Suggested voice description' }]] });
    window.mockRecognition.onend();
  });

  const review = page.getByRole('region', { name: 'Review voice transcription' });
  await expect(review).toContainText('Suggested voice description');
  await expect(description).toHaveValue('Existing draft');
  await review.getByRole('button', { name: 'Use voice text' }).click();
  await expect(description).toHaveValue('Suggested voice description');
  await expect(amount).toHaveValue('10.50');
  expect(calls).not.toContain('POST /api/expenses');
});
