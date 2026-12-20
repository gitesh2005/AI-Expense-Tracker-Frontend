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
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64'),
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
    'POST /api/expenses/receipt-preview': (route) => {
      return route.fulfill({ json: receiptResult });
    },
    'POST /api/expenses': (route) => {
      saved = true;
      return route.fulfill({ json: { ...receiptResult, ...route.request().postDataJSON() } });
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
  await expect(confirmation).toContainText('before saving');
  expect(calls).not.toContain('POST /api/expenses/receipt-preview');
  await confirmation.getByRole('button', { name: 'Cancel receipt' }).click();
  await expect(confirmation).toHaveCount(0);
  expect(calls).not.toContain('POST /api/expenses/receipt-preview');

  await fileInput.setInputFiles(file);
  await confirmation.getByRole('button', { name: 'Extract receipt details' }).evaluate((button) => {
    button.click();
    button.click();
  });
  const review = page.getByRole('form', { name: 'Review receipt' });
  await expect(review.getByLabel('Receipt description')).toHaveValue(receiptResult.description);
  await expect(review.getByLabel('Receipt amount (₹)')).toHaveValue('12.34');
  await expect(review.getByLabel('Receipt date')).toHaveValue('2026-03-04');
  expect(calls).not.toContain('POST /api/expenses');
  await review.getByLabel('Receipt amount (₹)').fill('9.99');
  const write = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/expenses');
  await review.getByRole('button', { name: 'Save receipt expense' }).evaluate((button) => {
    button.click();
    button.click();
  });
  const request = await write;
  expect(request.postDataJSON()).toEqual({ description: receiptResult.description, amount: 9.99, expenseDate: '2026-03-04' });
  expect(request.headers()['idempotency-key']).toBeTruthy();
  await expect(page.getByText('Receipt expense saved.', { exact: true })).toBeVisible();
  await expect(page.locator('[data-receipt-probe]')).toHaveCount(0);
  await expect(description).toHaveValue('Keep this manual description');
  await expect(amount).toHaveValue('25.00');
  expect(calls.filter((call) => call === 'POST /api/expenses/receipt-preview')).toHaveLength(1);
  expect(calls.filter((call) => call === 'POST /api/expenses')).toHaveLength(1);
});

test('discarding extracted details does not create an expense', async ({ page }) => {
  const calls = await openDashboard(page, { 'POST /api/expenses/receipt-preview': { json: receiptResult } });
  await page.locator('input[type="file"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Extract receipt details' }).click();
  await page.getByRole('button', { name: 'Discard receipt draft' }).click();
  await expect(page.getByRole('form', { name: 'Review receipt' })).toHaveCount(0);
  expect(calls).not.toContain('POST /api/expenses');
});

for (const [label, unexpected] of [
  ['negative amount', { amount: -2 }],
  ['fractional paise', { amount: 0.011 }],
  ['invalid date', { expenseDate: '2026-02-30' }],
  ['missing description', { description: null }],
]) {
  test(`does not display an unchecked receipt result with ${label} or retry a confirmed write`, async ({ page }) => {
    const calls = await openDashboard(page, { 'POST /api/expenses/receipt-preview': { json: { ...receiptResult, ...unexpected } } });
    await page.locator('input[type="file"]').setInputFiles(file);
    await page.getByRole('button', { name: 'Extract receipt details' }).click();
    await expect(page.getByRole('alert')).toContainText('unreadable');
    await expect(page.getByRole('form', { name: 'Review receipt' })).toHaveCount(0);
    expect(calls).not.toContain('POST /api/expenses');
    await expect(page.getByText(receiptResult.description)).toHaveCount(0);
    await expect(page.getByText('Mock private provider response')).toHaveCount(0);
    expect(calls.filter((call) => call === 'POST /api/expenses/receipt-preview')).toHaveLength(1);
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

for (const [label, type, name] of [
  ['PNG', 'image/png', 'receipt.PNG'],
  ['JPEG', 'image/jpeg', 'receipt.jpg'],
  ['WebP', 'image/webp', 'receipt.webp'],
]) {
  test('validates a real ' + label + ' and sends it as one multipart image after confirmation', async ({ page }) => {
    const calls = await openDashboard(page, { 'POST /api/expenses/receipt-preview': { json: receiptResult } });
    const image = await page.evaluate((mimeType) => {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 16;
      const context = canvas.getContext('2d');
      context.fillStyle = 'white';
      context.fillRect(0, 0, 32, 16);
      return canvas.toDataURL(mimeType);
    }, type);
    expect(image.startsWith('data:' + type + ';base64,')).toBe(true);
    await page.locator('input[type="file"]').setInputFiles({
      name, mimeType: type, buffer: Buffer.from(image.split(',')[1], 'base64'),
    });
    const confirm = page.getByRole('button', { name: 'Extract receipt details' });
    await expect(confirm).toBeVisible();
    expect(calls).not.toContain('POST /api/expenses/receipt-preview');
    const request = page.waitForRequest('**/api/expenses/receipt-preview');
    await confirm.click();
    expect((await request).postDataBuffer().includes(Buffer.from('name="image"; filename="' + name + '"'))).toBe(true);
    await expect(page.getByRole('form', { name: 'Review receipt' })).toBeVisible();
    expect(calls.filter((call) => call === 'POST /api/expenses/receipt-preview')).toHaveLength(1);
  });
}

function pngHeaderWithDimensions(width, height) {
  const header = Buffer.from(file.buffer.subarray(0, 24));
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

for (const { label, changes, message } of [
  { label: 'empty file', changes: { buffer: Buffer.alloc(0) }, message: 'receipt is empty' },
  { label: 'oversized multipart body', changes: { buffer: Buffer.alloc(5 * 1024 * 1024) }, message: 'smaller than 5 MiB' },
  { label: 'unsupported extension', changes: { name: 'receipt.svg' }, message: 'matching file type and extension' },
  { label: 'unsupported MIME type', changes: { mimeType: 'image/svg+xml' }, message: 'matching file type and extension' },
  { label: 'mismatched MIME and extension', changes: { name: 'receipt.jpg' }, message: 'matching file type and extension' },
  { label: 'SVG text presented as PNG', changes: { buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>Sample</text></svg>') }, message: 'does not match its image format' },
  { label: 'truncated PNG with valid header', changes: { buffer: file.buffer.subarray(0, 24) }, message: 'does not match its image format' },
  { label: 'oversized image edge', changes: { buffer: pngHeaderWithDimensions(8193, 1) }, message: '8192 pixels per side' },
  { label: 'oversized pixel count', changes: { buffer: pngHeaderWithDimensions(8000, 4000) }, message: '24 million pixels' },
]) {
  test('blocks a receipt with ' + label + ' before it can be confirmed or sent', async ({ page }) => {
    const calls = await openDashboard(page);
    await page.locator('input[type="file"]').setInputFiles({ ...file, ...changes });
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(page.getByRole('region', { name: 'Confirm receipt upload' })).toHaveCount(0);
    expect(calls).not.toContain('POST /api/expenses/receipt-preview');
  });
}

test('blocks multiple files and clears the previously staged receipt', async ({ page }) => {
  const calls = await openDashboard(page);
  const input = page.locator('input[type="file"]');
  const confirmation = page.getByRole('region', { name: 'Confirm receipt upload' });
  await input.setInputFiles(file);
  await expect(confirmation).toBeVisible();
  await input.evaluate((element) => {
    const files = new DataTransfer();
    files.items.add(new File(['first'], 'one.png', { type: 'image/png' }));
    files.items.add(new File(['second'], 'two.png', { type: 'image/png' }));
    element.files = files.files;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByRole('alert')).toContainText('one receipt image at a time');
  await expect(confirmation).toHaveCount(0);
  expect(calls).not.toContain('POST /api/expenses/receipt-preview');
});

test('discards a receipt if validation completes after sign-out and releases its bitmap', async ({ page }) => {
  await page.addInitScript(() => {
    const decode = window.createImageBitmap;
    window.createImageBitmap = async (blob) => {
      const bitmap = await decode(blob);
      await new Promise((resolve) => { window.releaseReceiptDecode = resolve; });
      return {
        width: bitmap.width,
        height: bitmap.height,
        close() {
          bitmap.close();
          window.receiptBitmapClosed = true;
        },
      };
    };
  });
  const calls = await openDashboard(page);
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect.poll(() => page.evaluate(() => typeof window.releaseReceiptDecode)).toBe('function');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.evaluate(() => window.releaseReceiptDecode());
  await expect.poll(() => page.evaluate(() => window.receiptBitmapClosed)).toBe(true);
  await expect(page.getByRole('textbox', { name: 'Email address' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Confirm receipt upload' })).toHaveCount(0);
  expect(calls).not.toContain('POST /api/expenses/receipt-preview');
});
