import axios from 'axios';

import { ApiError, requestError, retryDeadline } from './apiErrors';
import { checkSession, endSession, getSession } from './authStorage';
import { ensureFreshSession } from './browserAuth';

const approvedApi = import.meta.env.APP_APPROVED_API_BASE;
const baseURL = import.meta.env.VITE_API_BASE_URL?.trim() || approvedApi;
const approvedBase = new URL(
  import.meta.env.DEV && /^\/api\/?$/.test(baseURL) ? '/api' : approvedApi,
  window.location.origin,
);
const PUBLIC_PATHS = new Set(['/api/auth/login', '/api/auth/register', '/api/auth/forgot-password', '/api/auth/reset-password', '/api/auth/verify-email']);
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RATE_LIMIT_MS = 5_000;
const publicCooldowns = new Map();
const sessionCooldowns = new WeakMap();
const cooldownScopes = new WeakMap();

const api = axios.create({ baseURL, timeout: DEFAULT_TIMEOUT_MS });

function applyCooldown(config, destination, session) {
  let cooldowns = publicCooldowns;
  if (session) {
    if (!sessionCooldowns.has(session)) {
      sessionCooldowns.set(session, new Map());
    }
    cooldowns = sessionCooldowns.get(session);
  }

  const now = Date.now();
  for (const [key, limit] of cooldowns) {
    if (limit.retryAt <= now) {
      cooldowns.delete(key);
    }
  }
  const key = `${config.method} ${destination.pathname}`;
  const limit = cooldowns.get(key);
  if (limit) {
    throw new ApiError('', { ...limit, kind: 'cooldown' });
  }
  cooldownScopes.set(config, { key, cooldowns });
}

api.interceptors.request.use(async (config) => {
  if (import.meta.env.APP_REQUIRED_SITE_ORIGIN
    && window.location.origin !== import.meta.env.APP_REQUIRED_SITE_ORIGIN) {
    throw new ApiError('The API destination is unavailable.');
  }
  const configuredBase = new URL(baseURL, window.location.origin);
  const destination = new URL(api.getUri(config), window.location.origin);
  if (configuredBase.origin !== approvedBase.origin
    || configuredBase.pathname.replace(/\/$/, '') !== approvedBase.pathname
    || configuredBase.username || configuredBase.password || configuredBase.search || configuredBase.hash
    || destination.origin !== approvedBase.origin
    || !destination.pathname.startsWith(`${approvedBase.pathname}/`)
    || destination.username || destination.password || destination.search || destination.hash) {
    throw new ApiError('The API destination is unavailable.');
  }

  config.url = destination.href;
  config.baseURL = undefined;
  config.allowAbsoluteUrls = true;
  config.params = undefined;
  config.adapter = 'fetch';
  config.fetchOptions = { redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' };
  config.withCredentials = false;
  delete config.auth;
  config.headers.delete('Authorization');

  if (PUBLIC_PATHS.has(destination.pathname)) {
    applyCooldown(config, destination);
    return config;
  }

  const session = getSession();
  if (!checkSession(session) || session.controller.signal.aborted
    || (config.signal && config.signal !== session.controller.signal)) {
    throw new axios.CanceledError('The session is no longer active.');
  }

  await ensureFreshSession(session);
  if (!checkSession(session) || session.controller.signal.aborted || session.expiresAt <= Date.now()) {
    throw new axios.CanceledError('The session is no longer active.');
  }
  applyCooldown(config, destination, session);
  config.signal = session.controller.signal;
  config.headers.set('Authorization', `Bearer ${session.token}`);
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const session = getSession();
    if (error.response?.status === 401 && session && error.config?.signal === session.controller.signal
      && error.config?.headers?.get('Authorization') === `Bearer ${session.token}`) {
      endSession(session, 'expired');
    }
    const status = error.response?.status;
    const scope = error.config && cooldownScopes.get(error.config);
    let retryAt;
    if (scope && (status === 429 || status === 503)) {
      const now = Date.now();
      retryAt = retryDeadline(error.response.headers.get('retry-after'), now);
      if (retryAt === undefined && status === 429) {
        retryAt = now + DEFAULT_RATE_LIMIT_MS;
      }
      const existing = scope.cooldowns.get(scope.key);
      if (retryAt > now && (!existing || existing.retryAt < retryAt)) {
        scope.cooldowns.set(scope.key, { status, retryAt });
      }
    }
    throw error instanceof ApiError ? error : requestError(error, retryAt);
  },
);

export async function revokeDirectAccess(token) {
  const site = import.meta.env.APP_REQUIRED_SITE_ORIGIN;
  if (site && site !== window.location.origin) return false;
  try {
    const response = await fetch(new URL(approvedBase.pathname + '/auth/logout', approvedBase), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    return response.status === 204 || response.status === 401;
  } catch {
    return false;
  }
}

export default api;
