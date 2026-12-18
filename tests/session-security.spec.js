import { expect, test } from '@playwright/test';
import { mockToken } from './session-fixtures.js';

const SESSION_KEY = 'expense-tracker-auth';
const SESSION_GROUP_KEY = 'expense-tracker-session-group';
const email = 'test@example.com';

async function mockSessionApi(page, baseURL, overrides = {}) {
  const origin = new URL(baseURL).origin;
  const calls = [];
  const token = mockToken();
  const routes = {
    'POST /api/auth/login': { json: { token, user: { id: 'account-one', email } } },
    'POST /api/auth/register': { status: 201, json: { token, user: { id: 'account-one', email } } },
    'GET /api/expenses': { json: [] },
    'GET /api/expenses/archives': { json: [] },
    ...overrides,
  };
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      calls.push({ path: url.pathname, origin: url.origin, authorization: request.headers().authorization });
      return route.abort();
    }
    if (!url.pathname.startsWith('/api/')) {
      return route.continue();
    }
    calls.push({ path: url.pathname, origin: url.origin, authorization: request.headers().authorization });
    const response = routes[`${request.method()} ${url.pathname}`];
    if (typeof response === 'function') {
      return response(route);
    }
    return response ? route.fulfill(response) : route.abort();
  });
  return { token, calls };
}

async function signIn(page, { register = false } = {}) {
  if (register) {
    await page.getByRole('button', { name: 'Create one' }).click();
  }
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('mock-password');
  await page.getByRole('button', { name: register ? 'Create account' : 'Sign in', exact: true }).click();
}

async function readTokenStorage(page) {
  return page.evaluate((key) => ({
    persistent: localStorage.getItem(key),
    tab: sessionStorage.getItem(key),
  }), SESSION_KEY);
}

async function openDashboard(page) {
  await page.goto('/');
  await signIn(page);
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
}

test('signs in and reloads with only the access token kept in tab storage', async ({ page, baseURL }) => {
  const { token, calls } = await mockSessionApi(page, baseURL);
  const browserLogs = [];
  page.on('console', (message) => browserLogs.push(message.text()));
  await openDashboard(page);

  expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: token });
  expect(calls.find(({ path }) => path === '/api/auth/login').authorization).toBeUndefined();
  expect(calls.find(({ path }) => path === '/api/expenses').authorization).toBe(`Bearer ${token}`);
  expect(browserLogs.some((message) => message.includes(token))).toBe(false);
  expect(page.url()).not.toContain(token);

  await page.reload();
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  expect(calls.filter(({ path }) => path === '/api/expenses')).toHaveLength(2);
});

test('registers through the existing endpoint and authenticates dashboard requests', async ({ page, baseURL }) => {
  const { token, calls } = await mockSessionApi(page, baseURL);
  await page.goto('/');
  await signIn(page, { register: true });

  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
  expect(calls.find(({ path }) => path === '/api/auth/register').authorization).toBeUndefined();
  expect(calls.find(({ path }) => path === '/api/expenses/archives').authorization).toBe(`Bearer ${token}`);
});

test('removes legacy persistent auth without restoring it', async ({ page, baseURL }) => {
  const { calls, token } = await mockSessionApi(page, baseURL);
  await page.addInitScript(({ key, oldToken }) => {
    localStorage.setItem(key, JSON.stringify({ token: oldToken, user: { email: 'legacy@example.com' } }));
  }, { key: SESSION_KEY, oldToken: token });
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: null });
  expect(calls).toEqual([]);
});

for (const [label, token] of [
  ['expired', mockToken({ exp: 1 })],
  ['malformed', 'mock-not-a-jwt'],
  ['invalid JSON', 'bnVsbA.bnVsbA.c2ln'],
  ['missing expiry', mockToken({ exp: null })],
]) {
  test(`clears a stored ${label} JWT before making protected requests`, async ({ page, baseURL }) => {
    const { calls } = await mockSessionApi(page, baseURL);
    await page.addInitScript(({ key, storedToken }) => sessionStorage.setItem(key, storedToken), {
      key: SESSION_KEY, storedToken: token,
    });
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
    if (label === 'expired') {
      await expect(page.getByText('Your session expired. Please sign in again.')).toBeVisible();
    }
    expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: null });
    expect(calls).toEqual([]);
  });
}

test('rejects a malformed token received at sign-in', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL, {
    'POST /api/auth/login': { json: { token: 'malformed-mock-token', user: { email } } },
  });
  await page.goto('/');
  await signIn(page);

  await expect(page.getByRole('alert')).toHaveText('The server did not return a valid session. Please try again.');
  expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: null });
  expect(calls.map(({ path }) => path)).toEqual(['/api/auth/login']);
});

test('expires the open dashboard without making a new request', async ({ page, baseURL }) => {
  const now = new Date();
  const token = mockToken({ exp: Math.floor(now.getTime() / 1000) + 30 });
  await page.clock.install({ time: now });
  const { calls } = await mockSessionApi(page, baseURL, {
    'POST /api/auth/login': { json: { token, user: { email } } },
    'GET /api/expenses': { json: [{ id: 'expiry-test', description: 'Private draft deletion', amount: 1, category: 'Food' }] },
  });
  await openDashboard(page);
  const before = calls.length;
  await page.getByRole('button', { name: 'Delete expense' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Private draft deletion');

  await page.clock.fastForward(31_000);
  await expect(page.getByText('Your session expired. Please sign in again.')).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByText('Private draft deletion')).toHaveCount(0);
  expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: null });
  expect(calls).toHaveLength(before);
});

test('clears the session on an authenticated 401 without retrying', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL, {
    'GET /api/expenses': { status: 401, json: { message: 'mock backend detail' } },
  });
  await page.goto('/');
  await signIn(page);

  await expect(page.getByText('Your session expired. Please sign in again.')).toBeVisible();
  expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: null });
  expect(calls.filter(({ path }) => path === '/api/expenses')).toHaveLength(1);
});

test('signs out and discards account data and unsaved drafts', async ({ page, baseURL }) => {
  let signedIn = 0;
  const firstRecord = { id: 'first', description: 'First user expense', category: 'Food', amount: 10 };
  await mockSessionApi(page, baseURL, {
    'POST /api/auth/login': (route) => {
      signedIn += 1;
      const accountEmail = signedIn === 1 ? email : 'second@example.com';
      return route.fulfill({ json: { token: mockToken({ email: accountEmail }), user: { email: accountEmail } } });
    },
    'GET /api/expenses': (route) => route.fulfill({ json: signedIn === 1 ? [firstRecord] : [] }),
  });
  await openDashboard(page);
  await expect(page.getByText(firstRecord.description)).toBeVisible();
  await page.getByPlaceholder('What did you spend on?').fill('Personal draft');
  await page.getByRole('textbox', { name: 'Amount (₹)' }).fill('31');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect(await readTokenStorage(page)).toEqual({ persistent: null, tab: null });
  await signIn(page);
  await expect(page.getByText('second@example.com')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Amount (₹)' })).toHaveValue('');
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveValue('');
  await expect(page.getByText(firstRecord.description)).toHaveCount(0);
});

test('keeps independently opened tabs separate', async ({ page, context, baseURL }) => {
  const first = await mockSessionApi(page, baseURL);
  const secondPage = await context.newPage();
  const second = await mockSessionApi(secondPage, baseURL);
  await openDashboard(page);
  await secondPage.goto('/');

  await expect(secondPage.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect(second.calls).toEqual([]);
  expect((await readTokenStorage(page)).tab).toBe(first.token);
  expect((await readTokenStorage(secondPage)).tab).toBeNull();
});

test('cancels a pending account request at logout and keeps the next session active', async ({ page, baseURL }) => {
  let currentEmail = email;
  let releaseResponse;
  const pendingResponse = new Promise((resolve) => { releaseResponse = resolve; });
  const expense = { id: 'current', description: 'Mock expense', category: 'Food', amount: 5 };
  await mockSessionApi(page, baseURL, {
    'POST /api/auth/login': (route) => route.fulfill({
      json: { token: mockToken({ email: currentEmail }), user: { email: currentEmail } },
    }),
    'GET /api/expenses': { json: [expense] },
    'GET /api/expenses/insights': async (route) => {
      await pendingResponse;
      // This old-session response arrives after the browser has aborted its request.
      await route.fulfill({ status: 401, json: { message: 'mock old-session detail' } }).catch(() => {});
    },
  });
  await openDashboard(page);
  const insightStarted = page.waitForRequest('**/api/expenses/insights');
  await page.getByRole('button', { name: 'Get an insight' }).click();
  await insightStarted;

  const aborted = page.waitForEvent('requestfailed', (request) => new URL(request.url()).pathname === '/api/expenses/insights');
  try {
    await page.getByRole('button', { name: 'Sign out' }).click();
    expect((await aborted).failure()?.errorText).toBe('net::ERR_ABORTED');
    currentEmail = 'next@example.com';
    await signIn(page);
    await expect(page.getByText(currentEmail)).toBeVisible();
  } finally {
    releaseResponse();
  }
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByText('mock old-session detail')).toHaveCount(0);
});

test('supports in-memory sign-in when tab storage is blocked', async ({ page, baseURL }) => {
  await mockSessionApi(page, baseURL);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('Unavailable in this mock', 'SecurityError'); },
    });
  });
  await openDashboard(page);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
});

test('blocks unrelated destinations and redirects before sending credentials', async ({ page, baseURL }) => {
  const external = 'https://unrelated.invalid';
  const expense = { id: 'one', description: 'Mock purchase', category: 'Food', amount: 10 };
  const { calls } = await mockSessionApi(page, baseURL, {
    'GET /api/expenses': { json: [expense] },
    'GET /api/expenses/insights': { status: 307, headers: { location: `${external}/mock-redirect` } },
  });
  await openDashboard(page);

  const blocked = await page.evaluate(async (url) => {
    const clientModule = '/src/api/axiosConfig.js';
    const { default: api } = await import(clientModule);
    const requests = await Promise.allSettled([api.get(url), api.get('/expenses', { baseURL: url })]);
    return requests.every((request) => request.status === 'rejected');
  }, external);
  expect(blocked).toBe(true);
  await page.getByRole('button', { name: 'Get an insight' }).click();
  await expect(page.getByRole('alert')).toContainText('Unable to reach the API.');
  expect(calls.filter(({ origin }) => origin === external)).toEqual([]);
});

test('keeps signed-out navigation on the sign-in screen without protected requests', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL);
  await page.goto('/?next=https%3A%2F%2Funrelated.invalid%2Fdashboard#dashboard');

  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveCount(0);
  expect(calls).toEqual([]);
  expect(new URL(page.url()).origin).toBe(new URL(baseURL).origin);
});

test('waits for a protected response before showing the account or loading archives', async ({ page, baseURL }) => {
  let resolveExpenses;
  const expenseReply = new Promise((resolve) => { resolveExpenses = resolve; });
  const token = mockToken();
  const { calls } = await mockSessionApi(page, baseURL, {
    'GET /api/expenses': async (route) => {
      await expenseReply;
      await route.fulfill({ json: [] });
    },
  });
  await page.addInitScript(({ key, value }) => sessionStorage.setItem(key, value), { key: SESSION_KEY, value: token });
  const request = page.waitForRequest('**/api/expenses');
  await page.goto('/');
  try {
    await request;
    await expect(page.getByRole('heading', { name: 'Checking your session' })).toBeVisible();
    await expect(page.getByText(email, { exact: true })).toHaveCount(0);
    await expect(page.getByPlaceholder('What did you spend on?')).toHaveCount(0);
    expect(calls.filter(({ path }) => path === '/api/expenses/archives')).toHaveLength(0);
  } finally {
    resolveExpenses();
  }
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
  expect(calls.filter(({ path }) => path === '/api/expenses')).toHaveLength(1);
});

test('keeps the dashboard locked after a verification failure and permits an explicit retry', async ({ page, baseURL }) => {
  let attempts = 0;
  const { calls } = await mockSessionApi(page, baseURL, {
    'GET /api/expenses': (route) => route.fulfill(
      ++attempts === 1 ? { status: 503, json: { message: 'mock private detail' } } : { json: [] },
    ),
  });
  await page.goto('/');
  await signIn(page);

  await expect(page.getByRole('alert')).toContainText('Could not verify your session.');
  await expect(page.getByText(email, { exact: true })).toHaveCount(0);
  expect(calls.map(({ path }) => path)).toEqual(['/api/auth/login', '/api/expenses']);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Data is up to date', { exact: false })).toBeVisible();
  expect(attempts).toBe(2);
});

test('discards the inherited token in a real opener tab', async ({ page, context, baseURL }) => {
  await mockSessionApi(page, baseURL);
  await openDashboard(page);
  await context.addInitScript((key) => {
    if (window.opener) {
      window.name = sessionStorage.getItem(key) ? 'copied session' : 'empty session';
    }
  }, SESSION_KEY);
  const popup = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => { window.open('/', '_blank'); }),
  ]).then(([child]) => child);

  await expect(popup.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect(await popup.evaluate(() => ({ name: window.name, hasOpener: Boolean(window.opener) })))
    .toEqual({ name: 'copied session', hasOpener: false });
  expect(await readTokenStorage(popup)).toEqual({ persistent: null, tab: null });
  await expect(page.getByText(email, { exact: true })).toBeVisible();
});

test('signs out another tab with cloned storage while preserving an independently issued tab session', async ({ page, context, baseURL }) => {
  await mockSessionApi(page, baseURL);
  await openDashboard(page);
  const clonedStorage = await page.evaluate(() => Object.entries(sessionStorage));
  const clonedTab = await context.newPage();
  const clonedApi = await mockSessionApi(clonedTab, baseURL);
  await clonedTab.addInitScript((entries) => {
    for (const [key, value] of entries) {
      sessionStorage.setItem(key, value);
    }
  }, clonedStorage);
  await clonedTab.goto('/');
  await expect(clonedTab.getByText('Data is up to date', { exact: false })).toBeVisible();

  const independentTab = await context.newPage();
  await mockSessionApi(independentTab, baseURL);
  await openDashboard(independentTab);
  await page.getByRole('button', { name: 'Sign out' }).click();

  await expect(clonedTab.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect((await readTokenStorage(clonedTab)).tab).toBeNull();
  await expect(independentTab.getByText(email, { exact: true })).toBeVisible();
  const protectedCalls = clonedApi.calls.length;
  await clonedTab.reload();
  await expect(clonedTab.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect(clonedApi.calls).toHaveLength(protectedCalls);
});

test('keeps a signed-out dashboard hidden when navigating back in browser history', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL);
  await page.route('**/history-away', (route) => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>History test page</title><p>Away</p>',
  }));
  await openDashboard(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  const afterLogout = calls.length;

  await page.goto('/history-away');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveCount(0);
  expect(calls).toHaveLength(afterLogout);
});

test('clears the private DOM during pagehide and revalidates before restoring it', async ({ page, baseURL }) => {
  let reads = 0;
  await mockSessionApi(page, baseURL, {
    'GET /api/expenses': (route) => route.fulfill({ json: [{
      id: 'one', category: 'Food', amount: 10, description: ++reads === 1 ? 'Before history' : 'After history',
    }] }),
  });
  await openDashboard(page);
  await expect(page.getByText('Before history')).toBeVisible();
  await page.getByPlaceholder('What did you spend on?').fill('Mock unsaved draft');

  const privateDomExists = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    return Boolean(document.querySelector('.app-shell'));
  });
  expect(privateDomExists).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(page.getByText('After history')).toBeVisible();
  await expect(page.getByText('Before history')).toHaveCount(0);
  await expect(page.getByPlaceholder('What did you spend on?')).toHaveValue('');
  expect(reads).toBe(2);
});

test('does not remount a cached dashboard after its tab session changes', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL);
  await openDashboard(page);
  const initialCalls = calls.length;
  await page.evaluate((groupKey) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    sessionStorage.removeItem(groupKey);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  }, SESSION_GROUP_KEY);

  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  expect((await readTokenStorage(page)).tab).toBeNull();
  expect(calls).toHaveLength(initialCalls);
});

test('cancels a pending sign-in when the document is saved for browser history', async ({ page, baseURL }) => {
  let releaseLogin;
  const pendingLogin = new Promise((resolve) => { releaseLogin = resolve; });
  const { calls } = await mockSessionApi(page, baseURL, {
    'POST /api/auth/login': async (route) => {
      await pendingLogin;
      await route.fulfill({ json: { token: mockToken(), user: { email } } }).catch(() => {});
    },
  });
  await page.goto('/');
  const loginStarted = page.waitForRequest('**/api/auth/login');
  await signIn(page);
  await loginStarted;
  const aborted = page.waitForEvent('requestfailed', (request) => new URL(request.url()).pathname === '/api/auth/login');

  try {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    expect((await aborted).failure()?.errorText).toBe('net::ERR_ABORTED');
  } finally {
    releaseLogin();
  }
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));

  await expect(page.getByRole('heading', { name: 'Sign in to your dashboard' })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
  expect((await readTokenStorage(page)).tab).toBeNull();
  expect(calls.map(({ path }) => path)).toEqual(['/api/auth/login']);
});

test('masks the password by default and remasks it on visibility and mode changes', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL);
  await page.goto('/');
  const password = page.getByLabel('Password', { exact: true });
  await expect(password).toHaveAttribute('type', 'password');
  await password.fill('mock-visible-password');
  await page.getByRole('button', { name: 'Show password' }).press('Enter');
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).press('Enter');
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await page.getByRole('button', { name: 'Create one' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveValue('');
  expect(calls).toEqual([]);
});

test('rejects oversized registration fields without truncating the password or sending a request', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL);
  await page.goto('/');
  await page.getByRole('button', { name: 'Create one' }).click();
  const address = page.getByLabel('Email address');
  const password = page.getByLabel('Password', { exact: true });
  const register = page.getByRole('button', { name: 'Create account', exact: true });
  const oversizedPassword = 'p'.repeat(73);
  await address.fill('a'.repeat(260) + '@example.com');
  await password.fill(oversizedPassword);
  await register.click();
  await expect(page.getByRole('alert')).toContainText('at most 254 characters');
  await address.fill(email);
  await page.getByRole('button', { name: 'Show password' }).click();
  await register.click();
  await expect(page.getByRole('alert')).toContainText('between 8 and 72 characters');
  await expect(password).toHaveValue(oversizedPassword);
  await expect(password).toHaveAttribute('type', 'password');
  expect(calls).toEqual([]);
});


test('neutral registration acknowledgement asks for sign-in without authenticating', async ({ page, baseURL }) => {
  const { calls } = await mockSessionApi(page, baseURL, { 'POST /api/auth/register': { status: 202 } });
  await page.goto('/');
  await signIn(page, { register: true });

  await expect(page.getByRole('status')).toHaveText('If registration succeeded, you can now sign in with your email and password.');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(calls.map(({ path }) => path)).toEqual(['/api/auth/register']);
});