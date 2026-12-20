import { EXPENSE_CATEGORIES, EXPENSE_DESCRIPTION_LIMIT, toPaise } from '../finance';
import { ApiError } from './apiErrors';
import api from './axiosConfig';
import { browserSessionsEnabled, browserSignIn } from './browserAuth';

const RECORD_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const SPREADSHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_SAFE_MONEY = Number.MAX_SAFE_INTEGER / 100;
const MAX_LIST_ROWS = 1000;
const AUTH_TIMEOUT_MS = 60_000;
const AI_TIMEOUT_MS = 45_000;
const RECEIPT_TIMEOUT_MS = 75_000;
const BULK_TIMEOUT_MS = 45_000;
const RECEIPT_AMOUNT = /^\d{1,10}(?:\.\d{1,2})?$/;
const INSIGHT_FALLBACK = 'Unable to generate suggestion right now.';
const MODEL_ROLE_PREFIX = /(?:^|\n)[ \t]*(?:<\|(?:system|developer|im_start|start_header_id)\|>|(?:system|developer)(?:[ \t]+(?:prompt|message|instructions?))?[ \t]*:)/i;
const STACK_TRACE = /(?:^|\n)[ \t]*(?:Caused by:[ \t]*)?[\w.$]*(?:Error|Exception):[^\n]*\n[ \t]+at[ \t]+/;

function invalidResponse(message = 'The API returned unreadable data. Please try again.') {
  return new ApiError(message, { kind: 'invalid-response' });
}

function recordId(value) {
  if (typeof value !== 'string' || !RECORD_ID.test(value)) {
    throw new ApiError('The record could not be identified. Refresh your data and try again.');
  }
  return value;
}

function readDate(value) {
  if (value == null) {
    return null;
  }
  if (typeof value === 'string' && ISO_DATE.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value) {
      return value;
    }
  }
  throw invalidResponse();
}

function readMoney(value) {
  const amount = typeof value === 'string' && value.length <= 32 && DECIMAL.test(value)
    ? Number(value) : value;
  if (!Number.isFinite(amount) || Math.abs(amount) > MAX_SAFE_MONEY) {
    throw invalidResponse();
  }
  const paise = toPaise(value);
  if (paise === null) {
    throw invalidResponse();
  }
  return paise;
}

function readExpense(row) {
  if (typeof row?.description !== 'string' || (row.category != null && typeof row.category !== 'string')) {
    throw invalidResponse();
  }
  return {
    id: recordId(row.id),
    description: row.description,
    category: row.category ?? 'Other',
    amountPaise: row.amountExact === undefined ? readMoney(row.amount) : summaryAmount(row.amountExact),
    expenseDate: readDate(row.expenseDate ?? row.date),
  };
}

function readArchive(row) {
  if (typeof row?.monthLabel !== 'string') {
    throw invalidResponse();
  }
  const totalPaise = row.totalAmountExact === undefined ? readMoney(row.totalAmount) : summaryAmount(row.totalAmountExact);
  return { id: recordId(row.id), monthLabel: row.monthLabel, totalPaise };
}

function readList(value, readRow) {
  if (!Array.isArray(value) || value.length > MAX_LIST_ROWS) {
    throw invalidResponse();
  }
  const records = value.map(readRow);
  if (new Set(records.map((row) => row.id)).size !== records.length) {
    throw invalidResponse();
  }
  return records;
}

export async function authenticate(mode, credentials, signal) {
  const path = mode === 'register' ? '/auth/register' : '/auth/login';
  if (mode === 'login' && browserSessionsEnabled()) return browserSignIn(credentials, signal);
  const { data, status } = await api.post(path, credentials, { signal, timeout: AUTH_TIMEOUT_MS });
  if (mode === 'register' && status === 202) return { registrationAccepted: true };
  if (typeof data?.token !== 'string' || typeof data.user?.email !== 'string' || !data.user.email
    || data.user.email.length > 254) {
    throw invalidResponse('The server did not return a valid session. Please try again.');
  }
  return { token: data.token, user: { email: data.user.email, emailVerified: data.user.emailVerified === true } };
}

function summaryAmount(value) {
  if (typeof value !== 'string' || value.length > 62 || !DECIMAL.test(value)) throw invalidResponse();
  const paise = toPaise(value);
  if (paise === null) throw invalidResponse();
  return paise;
}

function summaryTotals(value, max, validKey) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidResponse();
  const entries = Object.entries(value);
  if (entries.length > max || entries.some(([key]) => !validKey(key))) throw invalidResponse();
  return new Map(entries.map(([key, amount]) => [key, summaryAmount(amount)]));
}

export async function listExpenses(signal, cursor) {
  const headers = { 'X-Expense-Ledger': '1', ...(cursor ? { 'X-Ledger-Cursor': cursor } : {}) };
  const { data } = await api.get('/expenses', { headers, signal });
  if (!cursor && Array.isArray(data)) {
    return { rows: readList(data, readExpense), summary: null, nextCursor: null };
  }
  if (data?.nextCursor !== null && (typeof data?.nextCursor !== 'string'
      || !/^(?:none|-?\d{1,16})\.[os]\.[A-Za-z0-9_-]{1,128}$/.test(data.nextCursor))) {
    throw invalidResponse();
  }
  const rows = readList(data.expenses, readExpense);
  if (data.nextCursor && (!rows.length || data.nextCursor === cursor)) throw invalidResponse();
  if (cursor) return { rows, summary: null, nextCursor: data.nextCursor };
  const summary = data.summary;
  if (!Number.isSafeInteger(summary?.count) || summary.count < rows.length) throw invalidResponse();
  return {
    rows, nextCursor: data.nextCursor,
    summary: {
      count: summary.count, total: summaryAmount(summary.total), average: summaryAmount(summary.average),
      categories: summaryTotals(summary.categories, 7, (key) => EXPENSE_CATEGORIES.includes(key)),
      months: summaryTotals(summary.months, 8, (key) => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(key)),
    },
  };
}

export async function listArchives(signal) {
  const { data } = await api.get('/expenses/archives', { signal });
  return readList(data, readArchive);
}

// Confirm writes by their HTTP status. The dashboard reloads the validated account data.
export function createExpense(expense, signal, requestKey) {
  return api.post('/expenses', expense, {
    signal,
    timeout: AI_TIMEOUT_MS,
    headers: { 'Idempotency-Key': requestKey },
  });
}

export function deleteExpense(id, signal) {
  return api.delete(`/expenses/${recordId(id)}`, { signal });
}

export function deleteArchive(id, signal) {
  return api.delete(`/expenses/archives/${recordId(id)}`, { signal });
}

export async function previewScreenshot(image, signal) {
  const formData = new FormData();
  formData.append('image', image);
  const { data } = await api.post('/expenses/receipt-preview', formData, { signal, timeout: RECEIPT_TIMEOUT_MS });
  const date = readDate(data?.expenseDate);
  const amount = String(data?.amount);
  if (typeof data?.description !== 'string' || !data.description.trim()
    || data.description.length > EXPENSE_DESCRIPTION_LIMIT || !date
    || !RECEIPT_AMOUNT.test(amount) || Number(amount) <= 0) {
    throw invalidResponse('The API returned unreadable receipt details.');
  }
  return { description: data.description, amount, expenseDate: date };
}

export function updateCategory(id, category, signal) {
  if (!EXPENSE_CATEGORIES.includes(category)) {
    throw new ApiError('Choose a supported expense category.');
  }
  return api.put(`/expenses/${recordId(id)}/category`, { category }, { signal });
}

export function archiveExpenses(signal) {
  return api.delete('/expenses', { signal, timeout: BULK_TIMEOUT_MS });
}

export async function downloadExpenses(signal) {
  const { data } = await api.get('/expenses/export', { signal, timeout: BULK_TIMEOUT_MS, responseType: 'blob' });
  if (!(data instanceof Blob) || data.type !== SPREADSHEET_TYPE || !data.size) {
    throw invalidResponse('The API did not return a spreadsheet. Please try again.');
  }
  return data;
}

export async function getInsight(signal) {
  const { data } = await api.get('/expenses/insights', { signal, timeout: AI_TIMEOUT_MS });
  if (typeof data?.suggestion !== 'string' || !data.suggestion.trim() || data.suggestion.length > 32768) {
    throw invalidResponse('No insight was returned. Please try again.');
  }
  const suggestion = data.suggestion.trim();
  if (suggestion === INSIGHT_FALLBACK || MODEL_ROLE_PREFIX.test(suggestion) || STACK_TRACE.test(suggestion)) {
    throw invalidResponse('Could not generate an insight right now. Please try again.');
  }
  return suggestion;
}
