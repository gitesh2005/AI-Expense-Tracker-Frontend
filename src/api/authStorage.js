const AUTH_STORAGE_KEY = 'expense-tracker-auth';
const SESSION_GROUP_KEY = 'expense-tracker-session-group';
const ENDED_SESSION_PREFIX = 'expense-tracker-ended-';
const MAX_TOKEN_LENGTH = 8192;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const SESSION_GROUP = /^[a-f0-9]{32}$/;
const TIMING_KEY = 'expense-tracker-session-timing';
const IDLE_MS = 30 * 60_000;
const MAX_SESSION_MS = 7 * 24 * 60 * 60_000;

export const SESSION_ENDED_EVENT = 'expense-tracker:session-ended';

function decodeJson(segment) {
  const bytes = Uint8Array.from(atob(segment.replaceAll('-', '+').replaceAll('_', '/')), (byte) => byte.charCodeAt(0));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function readClaims(token) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }

  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((segment) => !BASE64URL.test(segment) || segment.length % 4 === 1)) {
    return null;
  }

  try {
    const header = decodeJson(segments[0]);
    const claims = decodeJson(segments[1]);
    if (typeof header?.alg !== 'string' || !header.alg || header.alg.toLowerCase() === 'none'
      || !Number.isSafeInteger(claims?.exp) || claims.exp <= 0
      || !Number.isSafeInteger(claims.exp * 1000)) {
      return null;
    }
    // Claims guide local expiry and display. The API verifies the signature and authorizes requests.
    const sessionId = SESSION_GROUP.test(claims.sid ?? '') ? claims.sid : null;
    const lifetime = (claims.exp - claims.iat) * 1000;
    if (sessionId && (!Number.isSafeInteger(lifetime) || lifetime <= 0 || lifetime > 900_000)) return null;
    return { expiresAt: claims.exp * 1000, lifetime, sessionId, email: typeof claims.email === 'string' ? claims.email : '' };
  } catch {
    return null;
  }
}

function newSessionGroup() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function clearTabStorage() {
  try {
    window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
    window.sessionStorage.removeItem(SESSION_GROUP_KEY);
    window.sessionStorage.removeItem(TIMING_KEY);
  } catch {
    // The active session can still be cleared from memory when storage is unavailable.
  }
}

function persistSession(token, group, timing) {
  try {
    window.sessionStorage.setItem(SESSION_GROUP_KEY, group);
    window.sessionStorage.setItem(AUTH_STORAGE_KEY, token);
    if (timing?.managedBrowser) {
      const { sessionId, expiresAt, lastActivity, absoluteUntil, renewAttempt } = timing;
      window.sessionStorage.setItem(TIMING_KEY, JSON.stringify({ sessionId, expiresAt, lastActivity, absoluteUntil, renewAttempt }));
    }
    return true;
  } catch {
    clearTabStorage();
    return false;
  }
}

function removeExpiredSessionMarkers() {
  try {
    const storage = window.localStorage;
    storage.removeItem(AUTH_STORAGE_KEY);
    for (const key of Object.keys(storage)) {
      if (key.startsWith(ENDED_SESSION_PREFIX) && Number(storage.getItem(key)) <= Date.now()) {
        storage.removeItem(key);
      }
    }
  } catch {
    // Cross-tab coordination is optional when browser storage is restricted.
  }
}

function endedSessionKey(group) {
  return ENDED_SESSION_PREFIX + group;
}

function sessionWasEnded(group) {
  try {
    return Number(window.localStorage.getItem(endedSessionKey(group))) > Date.now();
  } catch {
    return false;
  }
}

function restoreSession() {
  removeExpiredSessionMarkers();

  const hasOpener = window.opener !== null;
  if (hasOpener) {
    window.opener = null;
  }
  try {
    const storage = window.sessionStorage;
    const token = storage.getItem(AUTH_STORAGE_KEY);
    if (token === null) {
      return { session: null, expired: false };
    }

    const claims = readClaims(token);
    const savedTiming = claims?.sessionId ? JSON.parse(storage.getItem(TIMING_KEY) || 'null') : null;
    const timing = savedTiming?.sessionId === claims?.sessionId ? savedTiming : null;
    const now = Date.now();
    const expired = claims !== null && (timing
      ? !(timing.expiresAt > 0)
        || !(timing.absoluteUntil > now) || !(timing.lastActivity + IDLE_MS > now)
      : claims.expiresAt <= now);
    const storedGroup = storage.getItem(SESSION_GROUP_KEY);
    if (!claims || expired || hasOpener || sessionWasEnded(storedGroup)) {
      clearTabStorage();
      return { session: null, expired };
    }
    const group = SESSION_GROUP.test(storedGroup) ? storedGroup : newSessionGroup();
    const session = { token, ...claims, group, controller: new AbortController() };
    if (timing) {
      session.managedBrowser = true;
      session.expiresAt = timing.expiresAt;
      session.lastActivity = timing.lastActivity;
      session.absoluteUntil = timing.absoluteUntil;
      session.renewAttempt = SESSION_GROUP.test(timing.renewAttempt ?? '') ? timing.renewAttempt : null;
    }
    session.persisted = persistSession(token, group, session);
    return { session, expired: false };
  } catch {
    return { session: null, expired: false };
  }
}

const restored = restoreSession();
let activeSession = restored.session;
export const initialSessionExpired = restored.expired;

export function getSession() {
  return activeSession;
}

export function checkSession(session) {
  if (!session || session !== activeSession) {
    return false;
  }
  const now = Date.now();
  if (session.managedBrowser ? now >= session.absoluteUntil || now >= session.lastActivity + IDLE_MS
    : now >= session.expiresAt) {
    endSession(session, 'expired');
    return false;
  }
  if (sessionWasEnded(session.group) || !matchesTabStorage(session)) {
    clearSession(session, 'signed-out');
    return false;
  }
  return true;
}

function matchesTabStorage(session) {
  if (!session.persisted) {
    return true;
  }
  try {
    const storage = window.sessionStorage;
    return storage.getItem(AUTH_STORAGE_KEY) === session.token
      && storage.getItem(SESSION_GROUP_KEY) === session.group;
  } catch {
    return false;
  }
}

export function onSessionStorageChange(event) {
  const session = activeSession;
  if (session && event.key === endedSessionKey(session.group)) {
    checkSession(session);
  }
}

export function startSession(auth) {
  const token = auth?.token;
  const claims = readClaims(token);
  const now = Date.now();
  const managedBrowser = auth?.managedBrowser === true;
  if (!claims || (managedBrowser && !claims.sessionId) || (!managedBrowser && claims.expiresAt <= now)) {
    return null;
  }

  if (activeSession) {
    endSession(activeSession);
  }
  const group = newSessionGroup();
  activeSession = {
    token,
    expiresAt: managedBrowser ? now + claims.lifetime : claims.expiresAt,
    sessionId: claims.sessionId,
    managedBrowser,
    lastActivity: now,
    absoluteUntil: now + MAX_SESSION_MS,
    emailVerified: auth.user?.emailVerified === true,
    email: typeof auth.user?.email === 'string' ? auth.user.email : claims.email,
    group,
    controller: new AbortController(),
  };
  activeSession.persisted = persistSession(token, group, activeSession);
  return activeSession;
}

export function prepareRenewalAttempt(session) {
  if (!session.renewAttempt) {
    session.renewAttempt = newSessionGroup();
    session.persisted = persistSession(session.token, session.group, session);
  }
  return session.renewAttempt;
}

export function replaceAccessToken(session, auth) {
  const claims = readClaims(auth?.token);
  if (!checkSession(session) || !claims || claims.sessionId !== session.sessionId) return false;
  session.token = auth.token;
  session.expiresAt = Date.now() + claims.lifetime;
  session.renewAfter = 0;
  session.renewAttempt = null;
  session.persisted = persistSession(session.token, session.group, session);
  return true;
}

export function markSessionActivity(session) {
  if (!session?.managedBrowser || !checkSession(session) || Date.now() - session.lastActivity < 15_000) return;
  session.lastActivity = Date.now();
  session.persisted = persistSession(session.token, session.group, session);
}

export function endSession(session, reason = 'signed-out') {
  if (!session || session !== activeSession) {
    return;
  }

  const endedUntil = session.managedBrowser ? session.absoluteUntil : session.expiresAt;
  if (endedUntil > Date.now()) {
    try {
      window.localStorage.setItem(endedSessionKey(session.group), String(endedUntil));
    } catch {
      // The current tab still signs out if shared storage is unavailable.
    }
  }
  clearSession(session, reason);
}

function clearSession(session, reason) {
  activeSession = null;
  clearTabStorage();
  session.controller.abort();
  window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT, { detail: reason }));
}
