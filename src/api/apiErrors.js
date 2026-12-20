const STATUS_MESSAGES = {
  400: 'Check the information you entered and try again.',
  401: 'Sign in to continue.',
  403: 'You do not have permission to complete this action.',
  404: 'This resource is no longer available.',
  409: 'This action conflicts with a recent change. Refresh your data and try again.',
  413: 'The request is too large. Try a smaller file.',
  415: 'This file or request format is not supported.',
  422: 'Check the information you entered and try again.',
  429: 'Too many requests. Please wait before trying again.',
  500: 'The server could not complete the request.',
  503: 'The service is temporarily unavailable.',
};
const HTTP_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

export class ApiError extends Error {
  constructor(message, { status, kind, retryAt } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

export function getErrorMessage(error, fallback) {
  if (!(error instanceof ApiError)) {
    return fallback;
  }
  if (error.retryAt > Date.now()) {
    const seconds = Math.ceil((error.retryAt - Date.now()) / 1000);
    const unit = seconds < 60 ? 'seconds' : 'minutes';
    const wait = seconds < 60 ? seconds : Math.ceil(seconds / 60);
    const message = error.status === 429 ? 'Too many requests.' : 'The service is temporarily unavailable.';
    return `${message} Try again in about ${wait} ${wait === 1 ? unit.slice(0, -1) : unit}.`;
  }
  return error.kind === 'server' ? fallback || error.message : error.message || fallback;
}

export function requestError(error, retryAt) {
  const status = error.response?.status;
  if (status) {
    return new ApiError(STATUS_MESSAGES[status] ?? 'The request could not be completed.', {
      status,
      kind: status >= 500 ? 'server' : 'http',
      retryAt,
    });
  }
  if (error.code === 'ERR_CANCELED') {
    return new ApiError('', { kind: 'canceled' });
  }
  if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
    return new ApiError('The request timed out. Please try again.', { kind: 'timeout' });
  }
  if (error.code === 'ERR_NETWORK' || error.request) {
    return new ApiError('Unable to reach the API. Try again in a moment.', { kind: 'network' });
  }
  return new ApiError('The request could not be completed.');
}

export function retryDeadline(value, now) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const header = value.trim();
  let deadline;
  if (/^\d+$/.test(header)) {
    deadline = now + Number(header) * 1000;
  } else if (HTTP_DATE.test(header)) {
    deadline = Date.parse(header);
  }
  if (!Number.isSafeInteger(deadline)) {
    return undefined;
  }
  return Math.max(deadline, now);
}
