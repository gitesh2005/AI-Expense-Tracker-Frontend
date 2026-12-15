const AUTH_STORAGE_KEY = 'expense-tracker-auth';
const SESSION_GROUP_KEY = 'expense-tracker-session-group';
const ENDED_SESSION_PREFIX = 'expense-tracker-ended-';
const MAX_TOKEN_LENGTH = 8192;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const SESSION_GROUP = /^[a-f0-9]{32}$/;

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
    return { expiresAt: claims.exp * 1000, email: typeof claims.email === 'string' ? claims.email : '' };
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
  } catch {
    // The active session can still be cleared from memory when storage is unavailable.
  }
}

function persistSession(token, group) {
  try {
    window.sessionStorage.setItem(SESSION_GROUP_KEY, group);
    window.sessionStorage.setItem(AUTH_STORAGE_KEY, token);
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
    const expired = claims !== null && claims.expiresAt <= Date.now();
    const storedGroup = storage.getItem(SESSION_GROUP_KEY);
    if (!claims || expired || hasOpener || sessionWasEnded(storedGroup)) {
      clearTabStorage();
      return { session: null, expired };
    }
    const group = SESSION_GROUP.test(storedGroup) ? storedGroup : newSessionGroup();
    const persisted = persistSession(token, group);
    const session = { token, ...claims, group, persisted, controller: new AbortController() };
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
  if (session.expiresAt <= Date.now()) {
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
  if (!claims || claims.expiresAt <= Date.now()) {
    return null;
  }

  if (activeSession) {
    endSession(activeSession);
  }
  const group = newSessionGroup();
  activeSession = {
    token,
    expiresAt: claims.expiresAt,
    email: typeof auth.user?.email === 'string' ? auth.user.email : claims.email,
    group,
    persisted: persistSession(token, group),
    controller: new AbortController(),
  };
  return activeSession;
}

export function endSession(session, reason = 'signed-out') {
  if (!session || session !== activeSession) {
    return;
  }

  if (session.expiresAt > Date.now()) {
    try {
      window.localStorage.setItem(endedSessionKey(session.group), String(session.expiresAt));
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
