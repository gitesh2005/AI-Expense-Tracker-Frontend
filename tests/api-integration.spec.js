import { expect, test } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { averagePaise, formatMoney, toPaise } from '../src/finance.js';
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
  await page.getByRole('textbox', { name: 'Amount (₹)' }).fill('4.50');
}

test('uses authoritative totals across pages and keeps the cursor outside the URL', async ({ page, baseURL }) => {
  const requests = [];
  await mockApi(page, baseURL, {
    'GET /api/expenses': (route) => {
      const request = route.request();
      const cursor = request.headers()['x-ledger-cursor'];
      requests.push({ url: request.url(), cursor, ledger: request.headers()['x-expense-ledger'] });
      return route.fulfill({ json: cursor
        ? { expenses: [{ ...expense, id: 'older', description: 'Older saved expense' }], nextCursor: null, summary: null }
        : {
          expenses: [{ ...expense, amount: 2, amountExact: '12.45' }], nextCursor: 'none.s.expense-one',
          summary: { count: 1002, total: '1500.03', average: '1.50', categories: { Food: '1500.03' }, months: {} },
        } });
    },
  });
  await openDashboard(page);
  await expect(page.getByText('1,002 total', { exact: true })).toHaveCount(0);
  await expect(page.getByText('1002 total', { exact: true })).toBeVisible();
  await expect(page.locator('.exp-amount')).toHaveText('₹12.45');
  await expect(page.getByText('₹1,500.03', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Load older expenses' }).click();
  await expect(page.getByText('Older saved expense')).toBeVisible();
  await expect(page.getByText('₹1,500.03', { exact: true }).first()).toBeVisible();
  expect(requests.map(({ cursor, ledger }) => ({ cursor, ledger }))).toEqual([
    { cursor: undefined, ledger: '1' }, { cursor: 'none.s.expense-one', ledger: '1' },
  ]);
  expect(requests.every(({ url }) => !new URL(url).search)).toBe(true);
});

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

test('reuses the create key after a committed response is lost and uses a fresh key after success', async ({ page, baseURL }) => {
  const attempts = [];
  const ledger = new Map();
  await mockApi(page, baseURL, {
    'GET /api/expenses': (route) => route.fulfill({ json: [...ledger.values()] }),
    'POST /api/expenses': async (route) => {
      const key = route.request().headers()['idempotency-key'];
      attempts.push(key);
      if (!ledger.has(key)) {
        ledger.set(key, {
          ...expense,
          ...route.request().postDataJSON(),
          id: 'saved-' + ledger.size,
        });
      }
      if (attempts.length === 1) return route.abort('failed');
      await route.fulfill({ json: ledger.get(key) });
    },
  });
  await openDashboard(page);
  await fillExpense(page);
  const add = page.getByRole('button', { name: 'Add expense' });
  await add.click();
  await expect(page.getByRole('alert')).toContainText('retry the same expense');
  expect(attempts).toHaveLength(1);
  await add.click();
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveValue('');
  await expect(page.getByText('Mock expense draft', { exact: true })).toHaveCount(1);
  expect(attempts[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(attempts[1]).toBe(attempts[0]);

  await fillExpense(page);
  await add.click();
  await expect(page.getByText('Mock expense draft', { exact: true })).toHaveCount(2);
  expect(attempts[2]).not.toBe(attempts[0]);
});

test('uses the existing multipart image contract and presents a safe upload error', async ({ page, baseURL }) => {
  const calls = await mockApi(page, baseURL, {
    'POST /api/expenses/receipt-preview': { status: 413, json: { message: internalMessage } },
  });
  await openDashboard(page);
  const upload = page.waitForRequest('**/api/expenses/receipt-preview');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64'),
  });
  await page.getByRole('button', { name: 'Extract receipt details' }).click();
  const request = await upload;
  expect(request.headers()['content-type']).toMatch(/^multipart\/form-data;\s*boundary=/i);
  expect(request.postDataBuffer().includes(Buffer.from('name="image"; filename="receipt.png"'))).toBe(true);
  await expect(page.getByRole('alert')).toContainText('The request is too large.');
  expect(calls.filter((call) => call === 'POST /api/expenses/receipt-preview')).toHaveLength(1);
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
  await first.getByRole('button', { name: 'Food · edit' }).press('Enter');
  await first.getByRole('combobox', { name: 'Expense category' }).selectOption('Travel');
  await expect(first.getByText('Travel · edit')).toBeVisible();

  const second = page.getByRole('listitem').filter({ hasText: 'Mock second expense' });
  await second.getByRole('button', { name: 'Delete expense' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete expense' }).click();
  await expect(second).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Expense deleted.' })).toBeVisible();
  await page.getByRole('button', { name: 'Archive & clear all expenses' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive and clear all', exact: true }).click();
  await expect(page.locator('.archive-card').getByText(archive.monthLabel)).toBeVisible();
  await expect(first).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete archive' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete archive' }).click();
  await expect(page.locator('.archive-card')).toHaveCount(0);
  expect(calls.filter((call) => /^(?:PUT|DELETE) /.test(call))).toEqual([
    'PUT /api/expenses/expense-one/category',
    'DELETE /api/expenses/expense-two',
    'DELETE /api/expenses',
    'DELETE /api/expenses/archives/archive-one',
  ]);
});

test('rejects malformed, negative, zero, excessively precise, and oversized amounts before a request', async ({ page, baseURL }) => {
  const calls = await mockApi(page, baseURL);
  await openDashboard(page);
  await page.getByRole('textbox', { name: 'Expense description' }).fill('Mock expense draft');
  const amount = page.getByRole('textbox', { name: 'Amount (₹)' });
  const cases = [
    ['', 'Enter an amount.'],
    ['0', 'Enter an amount of at least'],
    ['-0.01', 'Enter an amount of at least'],
    ['1e2', 'using digits and a dot'],
    ['+1.00', 'using digits and a dot'],
    ['1,250.00', 'using digits and a dot'],
    ['₹4.50', 'using digits and a dot'],
    ['1.005', 'Use at most two decimal places.'],
    ['10000000000.00', 'Use at most 10 digits'],
    ['1'.repeat(33), 'using digits and a dot'],
  ];
  for (const [value, message] of cases) {
    await amount.fill(value);
    await page.getByRole('button', { name: 'Add expense' }).click();
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await expect(amount).toHaveAttribute('aria-describedby', 'expense-amount-error');
    await expect(amount).toHaveValue(value);
  }
  expect(calls).not.toContain('POST /api/expenses');
});

test('preserves descriptions, sends valid boundary amounts, and lets users correct input', async ({ page, baseURL }) => {
  const saved = [];
  await mockApi(page, baseURL, {
    'POST /api/expenses': (route) => {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: {} });
    },
    'GET /api/expenses': (route) => route.fulfill({
      json: [expense, ...saved.map((row, index) => ({ ...expense, ...row, id: `saved-${index}` }))],
    }),
  });
  await openDashboard(page);
  const description = page.getByRole('textbox', { name: 'Expense description' });
  const amount = page.getByRole('textbox', { name: 'Amount (₹)' });
  const submit = page.getByRole('button', { name: 'Add expense' });
  await amount.fill('.01');

  await description.fill('   ');
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Enter an expense description.');
  await description.fill('x'.repeat(201));
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Keep the description within 200 characters.');
  await expect(description).toHaveValue('x'.repeat(201));
  expect(saved).toHaveLength(0);

  const special = 'Café & chaat < ₹50 — 😀 ';
  const limit = special + 'x'.repeat(200 - special.length);
  await description.fill(limit);
  await expect(description).toHaveAttribute('aria-invalid', 'false');
  await submit.click();
  await expect(page.getByText(limit)).toBeVisible();
  expect(saved[0]).toEqual({ description: limit, amount: 0.01 });

  await description.fill('  Invoice & supplies  ');
  await amount.fill('9999999999.99');
  await submit.click();
  await expect(page.getByText('Invoice & supplies')).toBeVisible();
  expect(saved[1]).toEqual({ description: 'Invoice & supplies', amount: 9999999999.99 });
});

test('retains a valid draft after backend validation fails and keeps the form usable at mobile width', async ({ page, baseURL }) => {
  const calls = await mockApi(page, baseURL, {
    'POST /api/expenses': { status: 422, json: { message: internalMessage } },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openDashboard(page);
  const description = page.getByRole('textbox', { name: 'Expense description' });
  const amount = page.getByRole('textbox', { name: 'Amount (₹)' });
  await description.fill('Mock mobile draft');
  await amount.fill('003.50');
  await page.getByRole('button', { name: 'Add expense' }).click();

  await expect(page.getByRole('alert')).toContainText('Check the information you entered');
  await expect(description).toHaveValue('Mock mobile draft');
  await expect(amount).toHaveValue('003.50');
  await expect(amount).toHaveAttribute('inputmode', 'decimal');
  expect(calls.filter((call) => call === 'POST /api/expenses')).toHaveLength(1);
  const formBounds = await page.locator('.expense-form').boundingBox();
  expect(formBounds.x + formBounds.width).toBeLessThanOrEqual(390);
});

test('rejects unsupported categories before making a request', async ({ page, baseURL }) => {
  const calls = await mockApi(page, baseURL);
  await openDashboard(page);
  const message = await page.evaluate(async () => {
    const apiModule = '/src/api/expenseApi.js';
    const { updateCategory } = await import(apiModule);
    try {
      await updateCategory('expense-one', 'Unsupported mock category');
      return '';
    } catch (error) {
      return error.message;
    }
  });
  expect(message).toBe('Choose a supported expense category.');
  expect(calls.filter((call) => call.startsWith('PUT '))).toEqual([]);
});

test('displays exact dashboard totals and retains signed historical entries and backend archive totals', async ({ page, baseURL }) => {
  const expenses = [0.1, 0.2, '-0.01', '1.005'].map((amount, index) => ({
    ...expense, id: `expense-${index}`, description: `Mock spending ${index}`, amount,
  }));
  await mockApi(page, baseURL, {
    'GET /api/expenses': { json: expenses },
    'GET /api/expenses/archives': { json: [{ ...archive, totalAmount: '9999999999.99' }] },
  });
  await openDashboard(page);
  await expect(page.locator('.metric-card').filter({ hasText: 'Total spent' }).locator('strong')).toHaveText('₹1.30');
  await expect(page.locator('.metric-card').filter({ hasText: 'Average transaction' }).locator('strong')).toHaveText('₹0.33');
  await expect(page.locator('.metric-card').filter({ hasText: 'Top category' })).toContainText('₹1.30');
  await expect(page.getByRole('listitem').filter({ hasText: 'Mock spending 2' })).toContainText('-₹0.01');
  await expect(page.locator('.archive-total')).toHaveText('₹9,99,99,99,999.99');
});

test('formats large paise totals exactly and handles rounding on both sides of zero', () => {
  expect(formatMoney(9007199254740993n)).toBe('₹9,00,71,99,25,47,409.93');
  expect(toPaise('1.005')).toBe(101n);
  expect(toPaise('-1.005')).toBe(-101n);
  expect(toPaise(5e-7)).toBe(0n);
  expect(averagePaise(5n, 2)).toBe(3n);
  expect(averagePaise(-5n, 2)).toBe(-3n);
  expect(averagePaise(0n, 0)).toBe(0n);
});

test('puts keyboard focus on Cancel and dismisses an expense confirmation without a write', async ({ page, baseURL }) => {
  const description = '<b data-confirm-probe>Mock expense</b>';
  const calls = await mockApi(page, baseURL, { 'GET /api/expenses': { json: [{ ...expense, description }] } });
  await openDashboard(page);
  const trigger = page.getByRole('button', { name: 'Delete expense' });
  await trigger.press('Enter');
  const dialog = page.getByRole('alertdialog', { name: 'Delete expense?' });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await expect(dialog).toHaveAccessibleDescription(/Mock expense/);
  await expect(dialog).toContainText(description);
  await expect(page.locator('[data-confirm-probe]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('.exp-desc')).toHaveText(description);
  expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false);
});

test('discloses the account-wide archive scope and supports canceling at mobile width', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const calls = await mockApi(page, baseURL, { 'GET /api/expenses/archives': { json: [archive] } });
  await openDashboard(page);
  await page.getByRole('button', { name: 'Archive & clear all expenses' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Archive and clear all expenses?' });
  await expect(dialog).toHaveAccessibleDescription(/across all months/);
  await expect(dialog).toContainText('Individual expenses cannot be restored');
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Delete archive' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Delete archive?' })).toHaveAccessibleDescription(/March 2026/);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText(archive.monthLabel)).toBeVisible();
  await expect(page.locator('.exp-desc')).toHaveText(expense.description);
  expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false);
});

test('sends one confirmed deletion while pending and shows a safe rejection without claiming success', async ({ page, baseURL }) => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const calls = await mockApi(page, baseURL, {
    'DELETE /api/expenses/expense-one': async (route) => {
      await pending;
      await route.fulfill({ status: 429, headers: { 'retry-after': '20' }, json: { message: internalMessage } });
    },
  });
  await openDashboard(page);
  const trigger = page.getByRole('button', { name: 'Delete expense' });
  await trigger.click();
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'Delete expense' });
  const request = page.waitForRequest((item) => item.method() === 'DELETE');
  try {
    await confirm.evaluate((button) => { button.click(); button.click(); });
    await request;
    await expect(trigger).toBeDisabled();
    await expect(page.locator('.exp-desc')).toBeVisible();
    await expect(page.getByText('Expense deleted.', { exact: true })).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByRole('alert')).toContainText('Too many requests.');
  await expect(page.getByRole('alert')).toContainText('Try again in about');
  await expect(page.getByText(internalMessage, { exact: false })).toHaveCount(0);
  await expect(page.locator('.exp-desc')).toHaveText(expense.description);
  expect(calls.filter((call) => call.startsWith('DELETE'))).toHaveLength(1);
  await page.getByRole('button', { name: 'Dismiss error' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
