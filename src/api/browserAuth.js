import { ApiError, retryDeadline } from './apiErrors';
import { checkSession, endSession, prepareRenewalAttempt, replaceAccessToken } from './authStorage';

const SITE = import.meta.env.APP_BROWSER_SESSION_SITE;
const ID = /^[a-f0-9]{32}$/;
const RENEWAL_MARGIN_MS = 10_000;
const flights = new WeakMap();

export function browserSessionsEnabled() {
  return !!SITE && window.location.origin === SITE;
}

async function sessionRequest(path, body, signal) {
  if (!browserSessionsEnabled()) throw new ApiError('The session destination is unavailable.');
  let response;
  try {
    const timeout = AbortSignal.timeout(25_000);
    response = await fetch('/api/auth/browser/' + path, {
      method: 'POST',
      headers: { 'X-Expense-Session': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new ApiError('The session service could not be reached. Please try again.');
  }

  if (!response.ok) {
    throw new ApiError('', {
      status: response.status,
      retryAt: retryDeadline(response.headers.get('Retry-After'), Date.now()),
    });
  }
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    throw new ApiError('The server did not return a valid session. Please try again.');
  }
}

export async function browserSignIn(credentials, signal) {
  const auth = await sessionRequest('login', credentials, signal);
  return { ...auth, managedBrowser: true };
}

function withSessionLock(id, action) {
  return navigator.locks
    ? navigator.locks.request('expense-session-' + id, action)
    : action();
}

export async function ensureFreshSession(session) {
  if (!session?.managedBrowser || !browserSessionsEnabled()) return;
  if (session.expiresAt > Date.now() + RENEWAL_MARGIN_MS) return;
  if (session.renewAfter > Date.now()) {
    if (session.expiresAt > Date.now()) return;
    throw new ApiError('Session renewal is temporarily unavailable. Try again shortly.');
  }
  if (flights.has(session)) return flights.get(session);

  const id = session.sessionId;
  if (!ID.test(id)) throw new ApiError('The session is no longer active.');
  const operation = withSessionLock(id, async () => {
    if (!checkSession(session) || session.controller.signal.aborted) return;
    try {
      const attempt = prepareRenewalAttempt(session);
      const auth = await sessionRequest(id + '/refresh', { attempt }, session.controller.signal);
      if (checkSession(session) && !session.controller.signal.aborted && !replaceAccessToken(session, auth)) {
        endSession(session, 'expired');
      }
    } catch (error) {
      if (!checkSession(session) || session.controller.signal.aborted) return;
      if (error.status === 401) {
        endSession(session, 'expired');
        throw error;
      }
      session.renewAfter = error.retryAt || Date.now() + 5_000;
      if (session.expiresAt <= Date.now()) throw error;
    }
  });
  flights.set(session, operation);
  try {
    await operation;
  } finally {
    flights.delete(session);
  }
}

export async function signOutSession(session, revokeDirectAccess) {
  const id = session?.sessionId;
  endSession(session);
  if (!id || !ID.test(id)) return true;
  if (!session.managedBrowser) return revokeDirectAccess(session.token);
  if (!browserSessionsEnabled()) return false;

  const revoke = () => withSessionLock(id, () => sessionRequest(id + '/logout'));
  try {
    await revoke();
    return true;
  } catch {
    window.addEventListener('online', () => { void revoke().catch(() => {}); }, { once: true });
    return false;
  }
}
