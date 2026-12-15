const AUTH_STORAGE_KEY = 'expense-tracker-auth';
const MAX_TOKEN_LENGTH = 8192;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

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

function removeSessionToken() {
  try {
    window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // The active session can still be cleared from memory when storage is unavailable.
  }
}

function restoreSession() {
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore inaccessible legacy storage.
  }

  try {
    const token = window.sessionStorage.getItem(AUTH_STORAGE_KEY);
    if (token === null) {
      return { session: null, expired: false };
    }

    const claims = readClaims(token);
    const expired = claims !== null && claims.expiresAt <= Date.now();
    if (!claims || expired) {
      removeSessionToken();
      return { session: null, expired };
    }
    return { session: { token, ...claims, controller: new AbortController() }, expired: false };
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

export function startSession(auth) {
  const token = auth?.token;
  const claims = readClaims(token);
  if (!claims || claims.expiresAt <= Date.now()) {
    return null;
  }

  activeSession?.controller.abort();
  activeSession = {
    token,
    expiresAt: claims.expiresAt,
    email: typeof auth.user?.email === 'string' ? auth.user.email : claims.email,
    controller: new AbortController(),
  };
  try {
    window.sessionStorage.setItem(AUTH_STORAGE_KEY, token);
  } catch {
    // Sign-in still works until this document is closed or reloaded.
  }
  return activeSession;
}

export function endSession(session, reason = 'signed-out') {
  if (!session || session !== activeSession) {
    return;
  }

  activeSession = null;
  removeSessionToken();
  session.controller.abort();
  window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT, { detail: reason }));
}
