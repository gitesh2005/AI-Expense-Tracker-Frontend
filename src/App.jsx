import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';

import { getErrorMessage } from './api/apiErrors';
import { ensureFreshSession, signOutSession } from './api/browserAuth';
import { revokeDirectAccess } from './api/axiosConfig';
import {
  checkSession, getSession, initialSessionExpired, markSessionActivity,
  onSessionStorageChange, SESSION_ENDED_EVENT, startSession,
} from './api/authStorage';
import {
  archiveExpenses, authenticate, createExpense, deleteArchive, deleteExpense,
  downloadExpenses, getInsight, listArchives, listExpenses, updateCategory, previewScreenshot,
} from './api/expenseApi';
import {
  averagePaise, EXPENSE_CATEGORIES, EXPENSE_DESCRIPTION_LIMIT, formatMoney, validateExpense,
} from './finance';
import { validateReceipt } from './receipt';
import { AccountSecurity } from './AccountSecurity';
import './App.css';

const COLORS = ['#79e2b0', '#7aa7ff', '#f6b86b', '#ef87a7', '#b393ff', '#70d7e5', '#c49b84'];
const SESSION_EXPIRED_NOTICE = 'Your session expired. Please sign in again.';
const MAX_TIMER_DELAY = 2_147_483_647;

function formatCompactMoney(paise) {
  const value = Number(paise) / 100;
  if (value >= 100000) {
    return `₹${(value / 100000).toFixed(1)}L`;
  }
  if (value >= 1000) {
    return `₹${(value / 1000).toFixed(1)}k`;
  }
  return paise % 100n === 0n ? `₹${paise / 100n}` : formatMoney(paise);
}

async function signOut(session) {
  if (!await signOutSession(session, revokeDirectAccess) && !getSession()) {
    window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT, { detail: 'logout-unconfirmed' }));
  }
}

function displayText(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function getAuthErrorMessage(error, isRegistering) {
  const status = error?.status;
  if (status === 401 && !isRegistering) {
    return 'The email or password is incorrect.';
  }
  if (status === 400 || status === 422) {
    return 'Check your email and password and try again.';
  }
  return getErrorMessage(error, isRegistering
    ? 'Unable to create your account right now. Please try again.'
    : 'Unable to sign in right now. Please try again.');
}

function getDateForExpense(expense) {
  const value = expense?.expenseDate || expense?.date;
  if (!value) {
    return null;
  }

  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(date, short = false) {
  return new Intl.DateTimeFormat('en-IN', {
    month: short ? 'short' : 'long',
    year: 'numeric',
  }).format(date);
}

function ConfirmDestructiveAction({ action, onCancel, onConfirm }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const cancel = () => {
    dialogRef.current.close();
    onCancel();
  };

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-action-title"
      aria-describedby="confirm-action-description"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <h2 id="confirm-action-title">{action.title}</h2>
      <p id="confirm-action-description">{action.description}</p>
      <div className="notice-actions">
        <button type="button" className="ghost-button" autoFocus onClick={cancel}>Cancel</button>
        <button type="button" className="clear-btn confirm-action-button" onClick={() => {
          dialogRef.current.close();
          onConfirm(action);
        }}>{action.confirmLabel}</button>
      </div>
    </dialog>
  );
}

function AuthScreen({ onAuthenticated, onForgot, notice }) {
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [registrationNotice, setRegistrationNotice] = useState('');
  const [error, setError] = useState('');
  const pendingRequest = useRef(null);

  useEffect(() => {
    const cancelPending = () => pendingRequest.current?.abort();
    const concealPassword = () => {
      if (document.hidden) setPasswordVisible(false);
    };
    const handlePageHide = () => {
      setPasswordVisible(false);
      cancelPending();
    };
    document.addEventListener('visibilitychange', concealPassword);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', concealPassword);
      window.removeEventListener('pagehide', handlePageHide);
      cancelPending();
    };
  }, []);

  const isRegistering = mode === 'register';

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (pendingRequest.current) {
      return;
    }
    const values = new FormData(event.currentTarget);
    const normalizedEmail = String(values.get('username')).trim();
    const submittedPassword = String(values.get('password'));
    setPasswordVisible(false);

    if (!normalizedEmail || !submittedPassword.trim()) {
      setError('Enter your email and password to continue.');
      return;
    }

    if (isRegistering && normalizedEmail.length > 254) {
      setError('Use an email address of at most 254 characters.');
      return;
    }
    if (isRegistering && (submittedPassword.length < 8 || new TextEncoder().encode(submittedPassword).length > 72)) {
      setError('Use a password between 8 and 72 characters.');
      return;
    }

    const controller = new AbortController();
    pendingRequest.current = controller;
    setSubmitting(true);
    setError('');

    try {
      const auth = await authenticate(mode, {
        email: normalizedEmail,
        password: submittedPassword,
      }, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      if (auth?.registrationAccepted) {
        setMode('login');
        setPassword('');
        setRegistrationNotice('If registration succeeded, you can now sign in with your email and password.');
        return;
      }
      const session = startSession(auth);
      if (!session) {
        setError('The server did not return a valid session. Please try again.');
        return;
      }

      onAuthenticated(session);
    } catch (requestError) {
      if (!controller.signal.aborted) {
        setError(getAuthErrorMessage(requestError, isRegistering));
      }
    } finally {
      pendingRequest.current = null;
      if (!controller.signal.aborted) {
        setSubmitting(false);
      }
    }
  };

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setRegistrationNotice('');
    setError('');
    setPassword('');
    setPasswordVisible(false);
  };

  return (
    <main className="auth-page">
      <section className="auth-intro">
        <div className="brand-mark">₹</div>
        <p className="eyebrow">AI expense tracker</p>
        <h1>Clarity for every rupee.</h1>
        <p className="auth-copy">
          Capture spending in seconds, understand your habits, and make your next money move with confidence.
        </p>
        <div className="auth-highlights">
          <span>◈ AI categorization</span>
          <span>◷ Monthly insights</span>
          <span>↗ Private by account</span>
        </div>
      </section>

      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-card-header">
          <p className="eyebrow">Welcome back</p>
          <h2 id="auth-title">{isRegistering ? 'Create your account' : 'Sign in to your dashboard'}</h2>
          <p>{isRegistering ? 'Start building a clearer view of your spending.' : 'Your spending snapshot is waiting for you.'}</p>
        </div>

        {(registrationNotice || notice) && <div className="notice-box" role="status">{registrationNotice || notice}</div>}
        {error && <div className="form-error" role="alert">{error}</div>}

        <form key={mode} className="auth-form" method="post" onSubmit={handleSubmit}>
          <label htmlFor="auth-email">Email address</label>
          <input
            id="auth-email"
            type="email"
            name="username"
            autoComplete="username"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />

          <div className="label-row">
            <label htmlFor="auth-password">Password</label>
            <button
              type="button"
              className="password-visibility"
              aria-controls="auth-password"
              disabled={submitting}
              onClick={() => setPasswordVisible((visible) => !visible)}
            >{passwordVisible ? 'Hide password' : 'Show password'}</button>
          </div>
          <input
            id="auth-password"
            name="password"
            type={passwordVisible ? 'text' : 'password'}
            autoComplete={isRegistering ? 'new-password' : 'current-password'}
            placeholder="Enter your password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={isRegistering ? 8 : undefined}
            aria-describedby={isRegistering ? 'password-hint' : undefined}
            required
          />
          {isRegistering && <p id="password-hint" className="password-hint">8 to 72 characters</p>}

          <button className="primary-button auth-submit" type="submit" disabled={submitting}>
            {submitting ? 'Connecting…' : isRegistering ? 'Create account' : 'Sign in'}
            {!submitting && <span aria-hidden="true">→</span>}
          </button>
        </form>

        {!isRegistering && <p className="auth-switch"><button type="button" disabled={submitting}
          onClick={() => onForgot(email)}>Forgot password?</button></p>}
        <p className="auth-switch">
          {isRegistering ? 'Already have an account?' : 'New to Expense Tracker?'}{' '}
          <button type="button" disabled={submitting} onClick={() => changeMode(isRegistering ? 'login' : 'register')}>
            {isRegistering ? 'Sign in' : 'Create one'}
          </button>
        </p>
      </section>
    </main>
  );
}

function readRecoveryLink() {
  const fragment = window.location.hash;
  const prefix = fragment.startsWith('#reset-password=') ? '#reset-password='
    : fragment.startsWith('#verify-email=') ? '#verify-email=' : '';
  return prefix ? { mode: prefix === '#reset-password=' ? 'reset' : 'verify', token: fragment.slice(prefix.length) } : null;
}

function App() {
  const [accountView, setAccountView] = useState(readRecoveryLink);
  useEffect(() => {
    if (window.location.hash && readRecoveryLink()) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }, []);
  const [session, setSession] = useState(getSession);
  const [notice, setNotice] = useState(initialSessionExpired ? SESSION_EXPIRED_NOTICE : '');
  const [pageSuspended, setPageSuspended] = useState(false);
  const suspended = useRef(false);

  useEffect(() => {
    const handleSessionEnded = (event) => {
      setSession(null);
      setNotice(event.detail === 'expired' ? SESSION_EXPIRED_NOTICE : event.detail === 'logout-unconfirmed'
        ? 'Signed out here. The server could not confirm sign-out. Check your network connection.' : '');
    };
    const handlePageHide = () => {
      suspended.current = true;
      getSession()?.controller.abort();
      // Remove private DOM before the browser can save this document for history navigation.
      flushSync(() => setPageSuspended(true));
    };
    const handlePageShow = (event) => {
      if (!suspended.current && !event.persisted) {
        return;
      }
      suspended.current = false;
      const current = getSession();
      if (checkSession(current) && current.controller.signal.aborted) {
        current.controller = new AbortController();
      }
      setPageSuspended(false);
    };
    window.addEventListener(SESSION_ENDED_EVENT, handleSessionEnded);
    window.addEventListener('storage', onSessionStorageChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener(SESSION_ENDED_EVENT, handleSessionEnded);
      window.removeEventListener('storage', onSessionStorageChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  useEffect(() => {
    if (!session) {
      return undefined;
    }

    let timer;
    let active = true;
    const checkExpiry = () => {
      window.clearTimeout(timer);
      if (!active || !checkSession(session)) return;
      if (session.managedBrowser) {
        if (!document.hidden && Date.now() - session.lastActivity <= 120_000) {
          void ensureFreshSession(session).catch(() => {});
        }
        timer = window.setTimeout(checkExpiry, Math.min(15_000, Math.max(1_000, session.expiresAt - Date.now() - 10_000)));
      } else {
        timer = window.setTimeout(checkExpiry, Math.min(Math.max(0, session.expiresAt - Date.now()), MAX_TIMER_DELAY));
      }
    };
    const activity = () => {
      markSessionActivity(session);
      checkExpiry();
    };
    checkExpiry();
    window.addEventListener('focus', checkExpiry);
    window.addEventListener('pointerdown', activity);
    window.addEventListener('keydown', activity);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('focus', checkExpiry);
      window.removeEventListener('pointerdown', activity);
      window.removeEventListener('keydown', activity);
    };
  }, [session]);

  const handleAuthenticated = (nextSession) => {
    setNotice('');
    setSession(nextSession);
  };

  if (pageSuspended) {
    return null;
  }

  if (accountView) {
    return <AccountSecurity mode={accountView.mode} token={accountView.token}
      email={accountView.email ?? session?.email} verified={session?.emailVerified}
      onClose={message => {
        setAccountView(null);
        if (message) setNotice(message);
      }}
      onPasswordChanged={() => {
        if (session) void signOut(session);
        setAccountView(null);
        setNotice('Password updated. Sign in with your new password.');
      }} />;
  }

  return session
    ? <SessionGate key={session.group} session={session} onAccountSecurity={() => setAccountView({ mode: 'change' })} />
    : <AuthScreen onAuthenticated={handleAuthenticated} notice={notice} onForgot={email => setAccountView({ mode: 'forgot', email })} />;
}

function SessionGate({ session, onAccountSecurity }) {
  const { signal } = session.controller;
  const [expenses, setExpenses] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    const timer = window.setTimeout(async () => {
      try {
        const verifiedExpenses = await listExpenses(signal);
        if (mounted && checkSession(session) && !signal.aborted) {
          setExpenses(verifiedExpenses);
        }
      } catch (requestError) {
        if (mounted && !signal.aborted) {
          setError(getErrorMessage(requestError, 'Could not verify your session. Try again or sign out.'));
        }
      }
    }, 0);
    return () => {
      mounted = false;
      window.clearTimeout(timer);
    };
  }, [attempt, session, signal]);

  if (expenses) {
    return <Dashboard session={session} initialExpenses={expenses} onAccountSecurity={onAccountSecurity} />;
  }

  return (
    <main className="session-check-page">
      <section className="auth-card" aria-labelledby="session-check-title">
        <div className="auth-card-header">
          <h1 id="session-check-title">Checking your session</h1>
        </div>
        {error ? (
          <>
            <p className="form-error" role="alert">{error}</p>
            <button type="button" className="primary-button auth-submit" onClick={() => {
              setError('');
              setAttempt((previous) => previous + 1);
            }}>Try again</button>
          </>
        ) : <p className="notice-box" role="status">Loading your dashboard…</p>}
        <button type="button" className="ghost-button" onClick={() => void signOut(session)}>Sign out</button>
      </section>
    </main>
  );
}

function Dashboard({ session, initialExpenses, onAccountSecurity }) {
  const [ledger, setLedger] = useState(initialExpenses);
  const { rows: expenses, summary, nextCursor } = ledger;
  const [loadingMore, setLoadingMore] = useState(false);
  const ledgerRequest = useRef(0);
  const morePending = useRef(false);
  const [archives, setArchives] = useState([]);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [entryErrors, setEntryErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [writing, setWriting] = useState(false);
  const [loadingData, setLoadingData] = useState(true);
  const [dataOutOfDate, setDataOutOfDate] = useState(false);
  const [error, setError] = useState(null);
  const [isListening, setIsListening] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [suggestion, setSuggestion] = useState('');
  const [loadingSuggestion, setLoadingSuggestion] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false);
  const [pendingReceipt, setPendingReceipt] = useState(null);
  const [checkingReceipt, setCheckingReceipt] = useState(false);
  const [receiptReview, setReceiptReview] = useState(null);
  const [editingCategoryId, setEditingCategoryId] = useState(null);
  const [destructiveAction, setDestructiveAction] = useState(null);
  const [mutationNotice, setMutationNotice] = useState('');
  const descriptionInput = useRef(null);
  const recognitionRef = useRef(null);
  const capturingVoice = useRef(false);
  const mutationPending = useRef(false);
  const pendingCreate = useRef(null);
  const pendingReceiptCreate = useRef(null);
  const receiptCheckPending = useRef(false);
  const readPending = useRef({ export: false, insight: false });
  const ledgerRevision = useRef(0);
  const archiveRead = useRef(0);
  const { signal } = session.controller;

  const fetchExpenses = useCallback(async () => {
    const revision = ++ledgerRequest.current;
    const records = await listExpenses(signal);
    if (revision === ledgerRequest.current && checkSession(session)) setLedger(records);
  }, [session, signal]);

  const loadMore = async () => {
    if (!nextCursor || morePending.current || mutationPending.current) return;
    const revision = ledgerRequest.current;
    morePending.current = true;
    setLoadingMore(true);
    try {
      const page = await listExpenses(signal, nextCursor);
      if (revision !== ledgerRequest.current || !checkSession(session)) return;
      const seen = new Set(expenses.map(({ id }) => id));
      setLedger({ rows: [...expenses, ...page.rows.filter(({ id }) => !seen.has(id))],
        summary, nextCursor: page.nextCursor });
    } catch (requestError) {
      if (revision === ledgerRequest.current && checkSession(session)) {
        setError(getErrorMessage(requestError, 'Could not load more expenses.'));
      }
    } finally {
      morePending.current = false;
      if (!signal.aborted) setLoadingMore(false);
    }
  };

  const fetchArchives = useCallback(async () => {
    const request = ++archiveRead.current;
    try {
      const records = await listArchives(signal);
      if (request === archiveRead.current && !signal.aborted && checkSession(session)) {
        setArchives(records);
      }
    } catch (requestError) {
      if (request === archiveRead.current) {
        throw requestError;
      }
    }
  }, [session, signal]);

  useEffect(() => {
    let active = true;
    const loadData = () => {
      fetchArchives()
        .catch((requestError) => {
          if (active && !signal.aborted) {
            setDataOutOfDate(true);
            setError(getErrorMessage(requestError, 'Could not load your archives. Please refresh and try again.'));
          }
        })
        .finally(() => {
          if (active) {
            setLoadingData(false);
          }
        });
    };
    const loadTimer = window.setTimeout(loadData, 0);

    return () => {
      active = false;
      window.clearTimeout(loadTimer);
    };
  }, [fetchArchives, signal]);

  useEffect(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      return undefined;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      if (!capturingVoice.current || document.hidden || mutationPending.current
        || signal.aborted || !checkSession(session)) {
        return;
      }
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (typeof transcript !== 'string' || !transcript.trim() || transcript.trim().length > EXPENSE_DESCRIPTION_LIMIT) {
        setError('The voice result was empty or too long. Try again or enter the description manually.');
        return;
      }
      if (descriptionInput.current?.value.trim()) {
        setVoiceDraft(transcript.trim());
        return;
      }
      setDescription(transcript.trim());
      setEntryErrors((previous) => ({ ...previous, description: '' }));
    };
    const finishListening = () => {
      capturingVoice.current = false;
      setIsListening(false);
    };
    const handleVisibilityChange = () => {
      if (document.hidden && capturingVoice.current) {
        finishListening();
        recognition.abort();
      }
    };
    recognition.onend = finishListening;
    recognition.onerror = finishListening;
    recognitionRef.current = recognition;
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      capturingVoice.current = false;
      recognition.onresult = null;
      recognition.onend = null;
      recognition.onerror = null;
      recognition.abort();
      recognitionRef.current = null;
    };
  }, [session, signal]);

  const metrics = useMemo(() => {
    const now = new Date();
    const currentKey = monthKey(now);
    const categoryTotals = summary?.categories ?? new Map();
    const monthlyTotals = summary?.months ?? new Map();
    let totalSpent = summary?.total ?? 0n;

    if (!summary) expenses.forEach((expense) => {
      const value = expense.amountPaise;
      const category = displayText(expense.category, 'Other');
      categoryTotals.set(category, (categoryTotals.get(category) ?? 0n) + value);
      totalSpent += value;

      const date = getDateForExpense(expense);
      if (date) {
        const key = monthKey(date);
        monthlyTotals.set(key, (monthlyTotals.get(key) ?? 0n) + value);
      }
    });

    const chartData = [...categoryTotals]
      .sort(([, left], [, right]) => (left === right ? 0 : left > right ? -1 : 1))
      .map(([name, paise]) => ({ name, value: Number(paise), formattedAmount: formatMoney(paise) }));
    const topCategory = chartData[0];
    const monthlyData = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - (5 - index), 1);
      return {
        key: monthKey(date),
        label: monthLabel(date, true),
        amountPaise: monthlyTotals.get(monthKey(date)) ?? 0n,
      };
    });

    return {
      chartData,
      currentMonthTotal: monthlyTotals.get(currentKey) ?? 0n,
      monthlyData,
      topCategory,
      totalSpent,
      averageTransaction: summary?.average ?? averagePaise(totalSpent, expenses.length),
    };
  }, [expenses, summary]);

  const handleMicClick = () => {
    if (!recognitionRef.current) {
      window.alert('Voice input is not supported in this browser. Try Chrome.');
      return;
    }
    if (capturingVoice.current || document.hidden || !checkSession(session)) {
      return;
    }

    capturingVoice.current = true;
    setVoiceDraft('');
    setIsListening(true);
    try {
      recognitionRef.current.start();
    } catch {
      capturingVoice.current = false;
      setIsListening(false);
    }
  };

  const invalidateInsight = () => {
    ledgerRevision.current += 1;
    setSuggestion('');
  };

  const performMutation = async (write, refresh, failureMessage, successMessage = '', retryCreate = false) => {
    if (mutationPending.current || signal.aborted || !checkSession(session)) {
      return;
    }
    mutationPending.current = true;
    setWriting(true);
    setError(null);
    setMutationNotice('');
    let confirmed = false;
    try {
      const result = await write();
      confirmed = true;
      if (!signal.aborted && checkSession(session)) {
        invalidateInsight();
        await refresh(result);
        if (!signal.aborted && checkSession(session)) setMutationNotice(successMessage);
      }
    } catch (requestError) {
      if (signal.aborted || !checkSession(session)) {
        return;
      }
      if (confirmed) {
        setDataOutOfDate(true);
        setError('Your change was saved. Refresh the page to update your dashboard.');
      } else if (['network', 'timeout', 'server'].includes(requestError?.kind)) {
        invalidateInsight();
        setDataOutOfDate(true);
        const uncertain = retryCreate
          ? 'The API did not confirm this change. You can retry the same expense without editing it.'
          : 'The API did not confirm this change. Refresh your data before trying again.';
        setError(typeof requestError.retryAt === 'number'
          ? `${getErrorMessage(requestError, failureMessage)} ${uncertain}` : uncertain);
      } else {
        setError(getErrorMessage(requestError, failureMessage));
      }
    } finally {
      mutationPending.current = false;
      setWriting(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (mutationPending.current) {
      return;
    }
    const { expense, errors } = validateExpense(description, amount);
    setEntryErrors(errors);
    if (!expense) {
      setError(null);
      return;
    }

    // The normalized payload defines the draft. A lost response leaves its key available for an explicit retry.
    const { description: draftDescription, amount: draftAmount } = expense;
    if (pendingCreate.current?.description !== draftDescription || pendingCreate.current?.amount !== draftAmount) {
      pendingCreate.current = { description: draftDescription, amount: draftAmount, key: crypto.randomUUID() };
    }
    const { key } = pendingCreate.current;
    setSubmitting(true);
    try {
      await performMutation(
        () => createExpense(expense, signal, key),
        () => {
          pendingCreate.current = null;
          setDescription('');
          setAmount('');
          return fetchExpenses();
        },
        'Failed to add expense. Please try again.',
        '',
        true,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const requestExpenseDeletion = (expense) => {
    setDestructiveAction({
      title: 'Delete expense?',
      description: <>Permanently delete <strong>{displayText(expense.description, 'this expense')}</strong> ({formatMoney(expense.amountPaise)})?</>,
      confirmLabel: 'Delete expense',
      write: () => deleteExpense(expense.id, signal),
      refresh: fetchExpenses,
      failureMessage: 'Failed to delete that expense.',
      successMessage: 'Expense deleted.',
    });
  };

  const requestArchiveDeletion = (archive) => {
    setDestructiveAction({
      title: 'Delete archive?',
      description: <>Permanently delete the <strong>{displayText(archive.monthLabel, 'monthly archive')}</strong> summary?</>,
      confirmLabel: 'Delete archive',
      write: () => deleteArchive(archive.id, signal),
      refresh: fetchArchives,
      failureMessage: 'Failed to delete the monthly record.',
      successMessage: 'Archive deleted.',
    });
  };

  const confirmDestructiveAction = (action) => {
    setDestructiveAction(null);
    void performMutation(action.write, action.refresh, action.failureMessage, action.successMessage);
  };

  const handleScreenshotSelect = async (event) => {
    const input = event.currentTarget;
    const count = input.files.length;
    const file = input.files[0];
    input.value = '';
    if (!count || receiptCheckPending.current || mutationPending.current || signal.aborted || !checkSession(session)) {
      return;
    }
    setPendingReceipt(null);
    setReceiptReview(null);
    pendingReceiptCreate.current = null;
    if (count !== 1) {
      setError('Choose one receipt image at a time.');
      return;
    }
    setError(null);
    receiptCheckPending.current = true;
    setCheckingReceipt(true);
    try {
      const validationError = await validateReceipt(file, signal);
      if (!signal.aborted && checkSession(session)) {
        if (validationError) setError(validationError);
        else setPendingReceipt(file);
      }
    } finally {
      receiptCheckPending.current = false;
      if (!signal.aborted) setCheckingReceipt(false);
    }
  };

  const handleScreenshotUpload = async () => {
    if (!pendingReceipt || receiptCheckPending.current || mutationPending.current || signal.aborted || !checkSession(session)) {
      return;
    }
    mutationPending.current = true;
    setWriting(true);
    setUploadingScreenshot(true);
    setError(null);
    try {
      const receipt = await previewScreenshot(pendingReceipt, signal);
      if (checkSession(session)) {
        setPendingReceipt(null);
        setReceiptReview(receipt);
      }
    } catch (requestError) {
      if (checkSession(session)) {
        setError(getErrorMessage(requestError, 'Could not process the receipt. Try again or enter the expense manually.'));
      }
    } finally {
      mutationPending.current = false;
      setWriting(false);
      setUploadingScreenshot(false);
    }
  };

  const saveReceipt = (event) => {
    event.preventDefault();
    if (!receiptReview || mutationPending.current) return;
    const { expense, errors } = validateExpense(receiptReview.description, receiptReview.amount);
    if (!expense) {
      setError(errors.description || errors.amount);
      return;
    }
    const payload = { ...expense, expenseDate: receiptReview.expenseDate };
    const draft = JSON.stringify(payload);
    if (pendingReceiptCreate.current?.draft !== draft) {
      pendingReceiptCreate.current = { draft, key: crypto.randomUUID() };
    }
    const { key } = pendingReceiptCreate.current;
    void performMutation(
      () => createExpense(payload, signal, key),
      () => {
        setReceiptReview(null);
        pendingReceiptCreate.current = null;
        return fetchExpenses();
      },
      'Could not save the receipt expense.',
      'Receipt expense saved.',
      true,
    );
  };

  const handleCategoryChange = (id, category) => performMutation(
    () => updateCategory(id, category, signal),
    () => {
      setEditingCategoryId(null);
      return fetchExpenses();
    },
    'Failed to update the category.',
  );

  const requestArchiveAll = () => {
    setDestructiveAction({
      title: 'Archive and clear all expenses?',
      description: 'This saves a totals and category summary dated this month, then removes every expense in your account across all months. Individual expenses cannot be restored from the summary.',
      confirmLabel: 'Archive and clear all',
      write: () => archiveExpenses(signal),
      refresh: () => Promise.all([fetchExpenses(), fetchArchives()]),
      failureMessage: 'Failed to archive and clear the expenses.',
      successMessage: 'Expenses archived and cleared.',
    });
  };

  const handleExport = async () => {
    if (readPending.current.export) {
      return;
    }
    readPending.current.export = true;
    setExporting(true);
    setError(null);
    try {
      const spreadsheet = await downloadExpenses(signal);
      if (signal.aborted || !checkSession(session)) {
        return;
      }

      const link = document.createElement('a');
      const url = URL.createObjectURL(spreadsheet);
      try {
        link.href = url;
        link.download = `expenses-${new Date().toISOString().split('T')[0]}.xlsx`;
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        URL.revokeObjectURL(url);
      }
    } catch (requestError) {
      if (!signal.aborted) {
        setError(getErrorMessage(requestError, 'Failed to export your expenses.'));
      }
    } finally {
      readPending.current.export = false;
      setExporting(false);
    }
  };

  const handleGetSuggestion = async () => {
    if (readPending.current.insight || mutationPending.current) {
      return;
    }
    readPending.current.insight = true;
    const revision = ledgerRevision.current;
    setLoadingSuggestion(true);
    setSuggestion('');
    setError(null);
    try {
      const nextSuggestion = await getInsight(signal);
      if (!signal.aborted && revision === ledgerRevision.current && checkSession(session)) {
        setSuggestion(nextSuggestion);
      }
    } catch (requestError) {
      if (!signal.aborted && revision === ledgerRevision.current && checkSession(session)) {
        setError(getErrorMessage(requestError, 'Could not generate an insight right now.'));
      }
    } finally {
      readPending.current.insight = false;
      setLoadingSuggestion(false);
    }
  };

  const recentExpenses = summary ? expenses : [...expenses].reverse();
  const maxMonthlyValue = Math.max(...metrics.monthlyData.map((item) => Number(item.amountPaise)), 1);
  const userEmail = displayText(session.email, 'Your account');
  let dataStatus = '● Data is up to date';
  if (dataOutOfDate) {
    dataStatus = 'Data may be out of date';
  } else if (loadingData || writing) {
    dataStatus = 'Syncing your data…';
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark small">₹</div>
          <div>
            <strong>Expense<span>AI</span></strong>
            <small>Personal finance, simplified</small>
          </div>
        </div>
        <div className="topbar-actions">
          <span className="account-email" title={userEmail}>{userEmail}</span>
          <button className="ghost-button" type="button" onClick={onAccountSecurity}>Account security</button>
          <button className="ghost-button" type="button" onClick={() => void signOut(session)}>Sign out</button>
        </div>
      </header>

      <main className="app-container">
        <section className="dashboard-heading">
          <div>
            <p className="eyebrow">Your overview</p>
            <h1>Make every expense count.</h1>
            <p className="page-subtitle">A calm, clear view of where your money is going.</p>
          </div>
          <div className="data-status">{dataStatus}</div>
        </section>

        {error && <div className="app-error" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError(null)}>×</button></div>}
        <div role="status">{mutationNotice && <p className="notice-box mutation-notice">{mutationNotice}</p>}</div>
        {destructiveAction && (
          <ConfirmDestructiveAction
            action={destructiveAction}
            onCancel={() => setDestructiveAction(null)}
            onConfirm={confirmDestructiveAction}
          />
        )}

        <section className="metric-grid" aria-label="Spending summary">
          <article className="metric-card metric-featured">
            <div className="metric-icon">₹</div>
            <div>
              <p>Total spent</p>
              <strong>{formatMoney(metrics.totalSpent)}</strong>
              <span>Across {expenses.length} {expenses.length === 1 ? 'transaction' : 'transactions'}</span>
            </div>
          </article>
          <article className="metric-card">
            <div className="metric-icon blue">◷</div>
            <div>
              <p>This month</p>
              <strong>{formatMoney(metrics.currentMonthTotal)}</strong>
              <span>{monthLabel(new Date())}</span>
            </div>
          </article>
          <article className="metric-card">
            <div className="metric-icon orange">↗</div>
            <div>
              <p>Average transaction</p>
              <strong>{formatMoney(metrics.averageTransaction)}</strong>
              <span>Per expense</span>
            </div>
          </article>
          <article className="metric-card">
            <div className="metric-icon purple">✦</div>
            <div>
              <p>Top category</p>
              <strong>{metrics.topCategory?.name || '—'}</strong>
              <span>{metrics.topCategory?.formattedAmount ?? 'Add an expense to begin'}</span>
            </div>
          </article>
        </section>

        <section className="dashboard-grid">
          <article className="panel monthly-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Spending trend</p>
                <h2>Monthly activity</h2>
              </div>
              <span className="panel-caption">Last 6 months</span>
            </div>
            {expenses.length === 0 ? (
              <p className="empty-text">Your monthly trend will appear here after your first expense.</p>
            ) : (
              <div className="monthly-bars" aria-label="Monthly spending totals">
                {metrics.monthlyData.map((item) => (
                  <div className="month-column" key={item.key}>
                    <div className="bar-track">
                      <div
                        className={`month-bar ${item.key === monthKey(new Date()) ? 'current' : ''}`}
                        style={{ height: `${item.amountPaise ? Math.max((Number(item.amountPaise) / maxMonthlyValue) * 100, 8) : 3}%` }}
                        title={`${item.label}: ${formatMoney(item.amountPaise)}`}
                      >
                        {item.amountPaise > 0n && <span>{formatCompactMoney(item.amountPaise)}</span>}
                      </div>
                    </div>
                    <small>{item.label}</small>
                  </div>
                ))}
              </div>
            )}
          </article>

          <article className="panel category-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Where it goes</p>
                <h2>Category mix</h2>
              </div>
              <span className="panel-caption">{expenses.length === 1000 ? 'Latest 1,000 expenses' : 'All time'}</span>
            </div>
            {metrics.chartData.length === 0 ? (
              <p className="empty-text">No categories yet. Add an expense to see your mix.</p>
            ) : (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie data={metrics.chartData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={58} outerRadius={82} paddingAngle={3}>
                    {metrics.chartData.map((entry, index) => <Cell key={entry.name} fill={COLORS[index % COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={(_value, _name, entry) => entry.payload?.formattedAmount ?? '—'} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: '12px' }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </article>
        </section>

        <section className="entry-panel panel">
          <div className="panel-heading entry-heading">
            <div>
              <p className="eyebrow">Quick capture</p>
              <h2>Add an expense</h2>
            </div>
            <span className="panel-caption">Type, speak, or upload a receipt</span>
          </div>
          <form onSubmit={handleSubmit} className="expense-form" autoComplete="off">
            <div className="input-with-mic">
              <input
                ref={descriptionInput}
                type="text"
                spellCheck={false}
                aria-label="Expense description"
                aria-invalid={Boolean(entryErrors.description)}
                aria-describedby={entryErrors.description ? 'expense-description-error' : undefined}
                placeholder="What did you spend on?"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setEntryErrors((previous) => ({ ...previous, description: '' }));
                }}
                disabled={submitting}
              />
              <button type="button" className={`mic-btn ${isListening ? 'listening' : ''}`} onClick={handleMicClick} title="Your browser may process voice input online" aria-label="Speak your expense" disabled={submitting}>
                {isListening ? '🔴' : '🎤'}
              </button>
            </div>
            <input
              type="text"
              inputMode="decimal"
              className="expense-amount-input"
              aria-label="Amount (₹)"
              aria-invalid={Boolean(entryErrors.amount)}
              aria-describedby={entryErrors.amount ? 'expense-amount-error' : undefined}
              placeholder="Amount (₹)"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setEntryErrors((previous) => ({ ...previous, amount: '' }));
              }}
              disabled={submitting}
            />
            <button type="submit" className="primary-button add-btn" disabled={writing}>{submitting ? 'Categorizing…' : 'Add expense'}</button>
            <label className="upload-btn">
              {uploadingScreenshot ? '📤 Reading…' : '📸 Receipt'}
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleScreenshotSelect} disabled={writing || checkingReceipt} />
            </label>
          </form>
          {(entryErrors.description || entryErrors.amount) && (
            <div className="form-error" role="alert">
              {entryErrors.description && <div id="expense-description-error">{entryErrors.description}</div>}
              {entryErrors.amount && <div id="expense-amount-error">{entryErrors.amount}</div>}
            </div>
          )}
          {isListening && <p className="listening-text" role="status">🎙️ Listening… Your browser may process voice input online.</p>}
          {voiceDraft && (
            <section className="notice-box" aria-label="Review voice transcription">
              <strong>Review voice transcription</strong>
              <p>{voiceDraft}</p>
              <div className="notice-actions">
                <button type="button" className="ghost-button" disabled={writing} onClick={() => {
                  setDescription(voiceDraft);
                  setEntryErrors((previous) => ({ ...previous, description: '' }));
                  setVoiceDraft('');
                }}>Use voice text</button>
                <button type="button" className="ghost-button" onClick={() => setVoiceDraft('')}>Discard voice text</button>
              </div>
            </section>
          )}
          {checkingReceipt && <p className="listening-text" role="status">Checking receipt image…</p>}
          {pendingReceipt && (
            <section className="notice-box" aria-label="Confirm receipt upload">
              <strong>{pendingReceipt.name}</strong>
              <p>The backend sends the image to its AI provider to extract a draft. Review the draft before saving. Check that the image shows only the information needed for this expense.</p>
              <div className="notice-actions">
                <button type="button" className="ghost-button" disabled={writing} onClick={handleScreenshotUpload}>Extract receipt details</button>
                <button type="button" className="ghost-button" onClick={() => setPendingReceipt(null)}>Cancel receipt</button>
              </div>
            </section>
          )}
          {receiptReview && (
            <form className="notice-box expense-form" aria-label="Review receipt" onSubmit={saveReceipt}>
              <label>
                Receipt description
                <input maxLength={200} value={receiptReview.description} disabled={writing}
                  onChange={(event) => setReceiptReview({ ...receiptReview, description: event.target.value })} />
              </label>
              <label>
                Receipt amount (₹)
                <input inputMode="decimal" maxLength={32} value={receiptReview.amount} disabled={writing}
                  onChange={(event) => setReceiptReview({ ...receiptReview, amount: event.target.value })} />
              </label>
              <label>
                Receipt date
                <input type="date" required min="0001-01-01" max="9999-12-31" value={receiptReview.expenseDate} disabled={writing}
                  onChange={(event) => setReceiptReview({ ...receiptReview, expenseDate: event.target.value })} />
              </label>
              <button type="submit" className="primary-button" disabled={writing}>Save receipt expense</button>
              <button type="button" className="ghost-button" disabled={writing} onClick={() => {
                setReceiptReview(null);
                pendingReceiptCreate.current = null;
              }}>Discard receipt draft</button>
            </form>
          )}
        </section>

        <section className="insight-row">
          <div className="insight-copy">
            <span className="insight-icon">✦</span>
            <div><p className="eyebrow">Smart coaching</p><h2>Find your next saving opportunity</h2></div>
          </div>
          <button className="insight-button" type="button" title="Uses spending totals by category" onClick={handleGetSuggestion} disabled={writing || loadingSuggestion || expenses.length === 0}>
            {loadingSuggestion ? 'Analyzing…' : 'Get an insight →'}
          </button>
          {suggestion && <p className="suggestion-card">{suggestion}</p>}
        </section>

        <section className="content-section">
          <article className="panel list-box">
            <div className="panel-heading">
              <div><p className="eyebrow">Your activity</p><h2>Recent expenses</h2></div>
              <span className="panel-caption">{summary ? summary.count + ' total' : expenses.length + ' shown'}</span>
            </div>
            {recentExpenses.length === 0 ? <p className="empty-text">No expenses yet. Your latest activity will show up here.</p> : (
              <ul className="expense-list">
                {recentExpenses.map((expense) => {
                  const category = displayText(expense.category, 'Other');
                  const categoryName = category.toLowerCase();
                  const categoryStyle = EXPENSE_CATEGORIES.find((name) => name.toLowerCase() === categoryName) || 'Other';
                  return (
                    <li key={expense.id} className="expense-item">
                      <div className="exp-left">
                        <span className="exp-desc">{displayText(expense.description)}</span>
                        <div className="expense-meta">
                          <button type="button" className={`exp-category cat-${categoryStyle.toLowerCase()}`} onClick={() => setEditingCategoryId(expense.id)} disabled={writing} title="Change category">{category} · edit</button>
                          {getDateForExpense(expense) && <time dateTime={expense.expenseDate}>{getDateForExpense(expense).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</time>}
                        </div>
                        {editingCategoryId === expense.id && <select className="category-select" aria-label="Expense category" value={category} onChange={(event) => handleCategoryChange(expense.id, event.target.value)} onBlur={() => setEditingCategoryId(null)} disabled={writing} autoFocus>{EXPENSE_CATEGORIES.map((name) => <option key={name} value={name}>{name}</option>)}</select>}
                      </div>
                      <div className="exp-right"><span className="exp-amount">{formatMoney(expense.amountPaise)}</span><button className="delete-btn" type="button" onClick={() => requestExpenseDeletion(expense)} aria-label="Delete expense" title="Delete expense" disabled={writing}>×</button></div>
                    </li>
                  );
                })}
              </ul>
            )}
            {nextCursor && <button type="button" className="ghost-button" onClick={() => void loadMore()} disabled={writing || loadingMore}>
              {loadingMore ? 'Loading expenses…' : 'Load older expenses'}
            </button>}
          </article>

          <article className="panel archive-box">
            <div className="panel-heading"><div><p className="eyebrow">Saved snapshots</p><h2>Monthly history</h2></div><span className="panel-caption">{archives.length} archived</span></div>
            {archives.length === 0 ? <p className="empty-text">When you archive expenses, the summary will appear here.</p> : (
              <div className="archive-cards">
                {[...archives].reverse().map((archive, index, visibleArchives) => {
                  const previous = visibleArchives[index + 1];
                  const diff = previous?.totalPaise
                    ? ((Number(archive.totalPaise - previous.totalPaise) / Number(previous.totalPaise)) * 100).toFixed(1)
                    : null;
                  return <div key={archive.id} className="archive-card"><button className="archive-delete-btn" type="button" onClick={() => requestArchiveDeletion(archive)} aria-label="Delete archive" title="Delete this record" disabled={writing}>×</button><h3>{displayText(archive.monthLabel, 'Monthly archive')}</h3><p className="archive-total">{formatMoney(archive.totalPaise)}</p>{diff !== null && <p className={`archive-diff ${Number(diff) > 0 ? 'up' : 'down'}`}>{Number(diff) > 0 ? '↑' : '↓'} {Math.abs(diff)}% vs previous</p>}</div>;
                })}
              </div>
            )}
            <button className="clear-btn" type="button" onClick={requestArchiveAll} disabled={writing || expenses.length === 0}>Archive & clear all expenses</button>
          </article>
        </section>

        <div className="footer-actions"><span>Your data is scoped to your account.</span><button className="export-btn" type="button" onClick={handleExport} disabled={exporting || expenses.length === 0}>{exporting ? 'Preparing export…' : '↓ Export Excel'}</button></div>
      </main>
    </div>
  );
}

export default App;
