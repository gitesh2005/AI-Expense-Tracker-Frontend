import { expect, test } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { mockToken } from './session-fixtures.js';

const expense = { id: 'expense-one', description: 'Mock groceries', amount: 12.45, category: 'Food', expenseDate: '2026-03-04' };
const archive = { id: 'archive-one', monthLabel: 'March 2026', totalAmount: '12.45' };
const internalMessage = '<em data-internal-error>mock private implementation detail</em>';

async function mockApi(page, baseURL, overrides = {}) {
  const origin = new URL(baseURL).origin;
  const calls = [];
  const email = 'test@example.com';
  const responses = {
    'POST /api/auth/login': { json: { token: mockToken({ email }), user: { email } } },
    'GET /api/expenses': { json: [expense] },
    'GET /api/expenses/archives': { json: [] },
    ...overrides,
  };
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      return route.abort();
    }
    if (!url.pathname.startsWith('/api/')) {
      return route.continue();
    }
    const key = `${request.method()} ${url.pathname}`;
    calls.push(key);
    const response = responses[key];
    return typeof response === 'function' ? response(route) : (response ? route.fulfill(response) : route.abort());
  });
  return calls;
}

async function signIn(page) {
  await page.goto('/');
  await page.getByLabel('Email address').fill('test@example.com');
  await page.getByLabel('Password', { exact: true }).fill('mock-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function openDashboard(page) {
  await signIn(page);
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
}

async function fillExpense(page) {
  await page.getByPlaceholder('What did you spend on?').fill('Mock expense draft');
  await page.getByRole('spinbutton').fill('4.50');
}

test('maps backend statuses to safe notices and keeps a forbidden session signed in', async ({ page, baseURL }) => {
  let status;
  const expected = [
    [400, 'Check the information you entered'],
    [403, 'You do not have permission'],
    [404, 'This resource is no longer available'],
    [409, 'This action conflicts'],
    [413, 'The request is too large'],
    [415, 'This file or request format is not supported'],
    [422, 'Check the information you entered'],
    [500, 'Could not generate an insight right now'],
    [503, 'Could not generate an insight right now'],
  ];
  const calls = await mockApi(page, baseURL, {
    'GET /api/expenses/insights': (route) => route.fulfill({ status, json: { message: internalMessage } }),
  });
  await openDashboard(page);
  const insight = page.getByRole('button', { name: 'Get an insight' });
  for (const [code, message] of expected) {
    status = code;
    const response = page.waitForResponse('**/api/expenses/insights');
    await insight.click();
    expect((await response).status()).toBe(code);
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(page.getByText(internalMessage, { exact: false })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  }
  expect(calls.filter((call) => call === 'GET /api/expenses/insights')).toHaveLength(expected.length);
});

for (const [name, status] of [['delay in seconds', 429], ['HTTP-date', 503], ['malformed header', 429]]) {
  test(`honors the retry cooldown for ${name} without retrying automatically`, async ({ page, baseURL }) => {
    const now = new Date();
    await page.clock.install({ time: now });
    const responseHeader = name === 'HTTP-date' ? new Date(now.getTime() + 10_000).toUTCString()
      : name === 'malformed header' ? '1.5' : '10';
    let reads = 0;
    const calls = await mockApi(page, baseURL, {
      'GET /api/expenses/insights': (route) => route.fulfill(++reads === 1
        ? { status, headers: { 'retry-after': responseHeader }, json: { message: internalMessage } }
        : { json: { suggestion: 'Mock retry succeeded' } }),
    });
    await openDashboard(page);
    const insight = page.getByRole('button', { name: 'Get an insight' });
    await insight.click();
    await expect(page.getByRole('alert')).toContainText('Try again in about');
    await insight.click();
    await expect(page.getByRole('alert')).toContainText('Try again in about');
    expect(calls.filter((call) => call === 'GET /api/expenses/insights')).toHaveLength(1);

    await page.clock.fastForward(11_000);
    expect(reads).toBe(1);
    await insight.click();
    await expect(page.getByText('Mock retry succeeded')).toBeVisible();
    expect(reads).toBe(2);
  });
}

test('times out an unresolved verification request without opening the dashboard or retrying', async ({ page, baseURL }) => {
  await page.clock.install();
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const calls = await mockApi(page, baseURL, {
    'GET /api/expenses': async (route) => {
      await pending;
      await route.fulfill({ json: [] }).catch(() => {});
    },
  });
  const request = page.waitForRequest('**/api/expenses');
  await signIn(page);
  try {
    await request;
    await page.clock.fastForward(15_500);
    await expect(page.getByRole('alert')).toContainText('The request timed out.');
    await expect(page.getByPlaceholder('What did you spend on?')).toHaveCount(0);
    expect(calls).toEqual(['POST /api/auth/login', 'GET /api/expenses']);
  } finally {
    release();
  }
});

for (const [name, data] of [
  ['invalid shape', { expenses: [expense] }],
  ['malformed money', [{ ...expense, amount: '12.45oops' }]],
  ['nonexistent date', [{ ...expense, expenseDate: '2026-02-30' }]],
  ['duplicate ID', [expense, expense]],
  ['unsafe record ID', [{ ...expense, id: 'invalid/record' }]],
]) {
  test(`rejects a ledger with ${name} before rendering data or making more requests`, async ({ page, baseURL }) => {
    const calls = await mockApi(page, baseURL, { 'GET /api/expenses': { json: data } });
    await signIn(page);
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByText(expense.description)).toHaveCount(0);
    expect(calls).toEqual(['POST /api/auth/login', 'GET /api/expenses']);
  });
}

test('rejects invalid archive data without affecting the verified expense list', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, {
    'GET /api/expenses/archives': { json: [{ ...archive, totalAmount: { amount: 100 } }] },
  });
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText('The API returned unreadable data.');
  await expect(page.getByText(expense.description)).toBeVisible();
  await expect(page.getByText(archive.monthLabel)).toHaveCount(0);
  await expect(page.getByText('Data may be out of date')).toBeVisible();
});

test('sends one create request on duplicate submission and separates success from a failed refresh', async ({ page, baseURL }) => {
  let release;
  let saved = false;
  const pending = new Promise((resolve) => { release = resolve; });
  const calls = await mockApi(page, baseURL, {
    'GET /api/expenses': (route) => route.fulfill(saved ? { status: 500, json: { message: internalMessage } } : { json: [expense] }),
    'POST /api/expenses': async (route) => {
      await pending;
      saved = true;
      await route.fulfill({ status: 201, json: {} });
    },
  });
  await openDashboard(page);
  await fillExpense(page);
  const firstWrite = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/expenses'));
  try {
    await page.locator('.expense-form').evaluate((form) => {
      form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    });
    expect((await firstWrite).postDataJSON()).toEqual({ description: 'Mock expense draft', amount: 4.5 });
    await expect(page.getByRole('button', { name: 'Categorizing' })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole('alert')).toContainText('Your change was saved.');
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveValue('');
  await expect(page.getByText(expense.description)).toBeVisible();
  expect(calls.filter((call) => call === 'POST /api/expenses')).toHaveLength(1);
});

test('does not retry a failed mutation or clear the draft when the network fails', async ({ page, baseURL }) => {
  const calls = await mockApi(page, baseURL, { 'POST /api/expenses': (route) => route.abort('failed') });
  await openDashboard(page);
  await fillExpense(page);
  await page.getByRole('button', { name: 'Add expense' }).click();

  await expect(page.getByRole('alert')).toContainText('The API did not confirm this change.');
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveValue('Mock expense draft');
  expect(calls.filter((call) => call === 'POST /api/expenses')).toHaveLength(1);
  expect(calls.filter((call) => call === 'GET /api/expenses')).toHaveLength(1);
});

test('uses the existing multipart image contract and presents a safe upload error', async ({ page, baseURL }) => {
  const calls = await mockApi(page, baseURL, {
    'POST /api/expenses/from-screenshot': { status: 413, json: { message: internalMessage } },
  });
  await openDashboard(page);
  const upload = page.waitForRequest('**/api/expenses/from-screenshot');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=', 'base64'),
  });
  const request = await upload;
  expect(request.headers()['content-type']).toMatch(/^multipart\/form-data;\s*boundary=/i);
  expect(request.postDataBuffer().includes(Buffer.from('name="image"; filename="receipt.png"'))).toBe(true);
  await expect(page.getByRole('alert')).toContainText('The request is too large.');
  expect(calls.filter((call) => call === 'POST /api/expenses/from-screenshot')).toHaveLength(1);
});

test('rejects with a safe application error without retaining the backend body or request config', async ({ page, baseURL }) => {
  await mockApi(page, baseURL, {
    'GET /api/expenses/insights': { status: 403, json: { message: internalMessage } },
  });
  await openDashboard(page);
  const errorShape = await page.evaluate(async () => {
    const clientModule = '/src/api/axiosConfig.js';
    const { default: api } = await import(clientModule);
    try {
      await api.get('/expenses/insights');
      return null;
    } catch (error) {
      return { name: error.name, status: error.status, hasRawDetails: Boolean(error.config || error.response || error.cause) };
    }
  });
  expect(errorShape).toEqual({ name: 'ApiError', status: 403, hasRawDetails: false });
});

test('retains the category, expense deletion, bulk archive, and archive deletion endpoints', async ({ page, baseURL }) => {
  let expenses = [expense, { ...expense, id: 'expense-two', description: 'Mock second expense' }];
  let archives = [];
  const calls = await mockApi(page, baseURL, {
    'GET /api/expenses': (route) => route.fulfill({ json: expenses }),
    'GET /api/expenses/archives': (route) => route.fulfill({ json: archives }),
    'PUT /api/expenses/expense-one/category': (route) => {
      const category = route.request().postDataJSON().category;
      expenses = expenses.map((row) => row.id === expense.id ? { ...row, category } : row);
      return route.fulfill({ status: 200, json: expenses[0] });
    },
    'DELETE /api/expenses/expense-two': (route) => {
      expenses = expenses.filter((row) => row.id !== 'expense-two');
      return route.fulfill({ status: 204 });
    },
    'DELETE /api/expenses': (route) => {
      expenses = [];
      archives = [archive];
      return route.fulfill({ status: 200 });
    },
    'DELETE /api/expenses/archives/archive-one': (route) => {
      archives = [];
      return route.fulfill({ status: 204 });
    },
  });
  await openDashboard(page);
  const first = page.getByRole('listitem').filter({ hasText: expense.description });
  await first.getByText('Food · edit').click();
  await first.getByRole('combobox').selectOption('Travel');
  await expect(first.getByText('Travel · edit')).toBeVisible();

  const second = page.getByRole('listitem').filter({ hasText: 'Mock second expense' });
  await second.getByTitle('Delete expense').click();
  await expect(second).toHaveCount(0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Archive & clear current month' }).click();
  await expect(page.locator('.archive-card').getByText(archive.monthLabel)).toBeVisible();
  await expect(first).toHaveCount(0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByTitle('Delete this record').click();
  await expect(page.locator('.archive-card')).toHaveCount(0);
  expect(calls.filter((call) => /^(?:PUT|DELETE) /.test(call))).toEqual([
    'PUT /api/expenses/expense-one/category',
    'DELETE /api/expenses/expense-two',
    'DELETE /api/expenses',
    'DELETE /api/expenses/archives/archive-one',
  ]);
});
