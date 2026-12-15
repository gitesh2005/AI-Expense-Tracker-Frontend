import axios from 'axios';

import { endSession, getSession } from './authStorage';

const PRODUCTION_API = 'https://ai-expense-tracker-ow9p.onrender.com/api';
const baseURL = import.meta.env.VITE_API_BASE_URL?.trim() || PRODUCTION_API;
const approvedBase = new URL(
  import.meta.env.DEV && /^\/api\/?$/.test(baseURL) ? '/api' : PRODUCTION_API,
  window.location.origin,
);
const PUBLIC_PATHS = new Set(['/api/auth/login', '/api/auth/register']);

const api = axios.create({ baseURL });

api.interceptors.request.use((config) => {
  const configuredBase = new URL(baseURL, window.location.origin);
  const destination = new URL(api.getUri(config), window.location.origin);
  if (configuredBase.origin !== approvedBase.origin
    || configuredBase.pathname.replace(/\/$/, '') !== approvedBase.pathname
    || configuredBase.username || configuredBase.password || configuredBase.search || configuredBase.hash
    || destination.origin !== approvedBase.origin
    || !destination.pathname.startsWith(`${approvedBase.pathname}/`)
    || destination.username || destination.password || destination.hash) {
    throw new Error('The API destination is unavailable.');
  }

  config.url = destination.href;
  config.baseURL = undefined;
  config.allowAbsoluteUrls = true;
  config.params = undefined;
  config.adapter = 'fetch';
  config.fetchOptions = { redirect: 'error' };
  config.withCredentials = false;
  delete config.auth;
  config.headers.delete('Authorization');

  if (PUBLIC_PATHS.has(destination.pathname)) {
    return config;
  }

  const session = getSession();
  if (session && session.expiresAt <= Date.now()) {
    endSession(session, 'expired');
    throw new axios.CanceledError('The session has expired.');
  }
  if (!session || (config.signal && config.signal !== session.controller.signal)) {
    throw new axios.CanceledError('The session is no longer active.');
  }

  config.signal = session.controller.signal;
  config.headers.set('Authorization', `Bearer ${session.token}`);
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const session = getSession();
    if (error.response?.status === 401 && session && error.config?.signal === session.controller.signal) {
      endSession(session, 'expired');
    }
    return Promise.reject(error);
  },
);

export default api;
