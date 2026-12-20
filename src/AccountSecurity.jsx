import { useEffect, useRef, useState } from 'react';
import api from './api/axiosConfig';
import { getErrorMessage } from './api/apiErrors';

const SAFE_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const genericRequest = 'If an account matches that email, we’ll send a password reset link.';

function PasswordInput({ id, label, name, autoComplete, disabled }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const conceal = () => { if (document.hidden) setVisible(false); };
    document.addEventListener('visibilitychange', conceal);
    return () => document.removeEventListener('visibilitychange', conceal);
  }, []);

  return <>
    <div className="label-row">
      <label htmlFor={id}>{label}</label>
      <button className="password-visibility" type="button" aria-controls={id} disabled={disabled}
        onClick={() => setVisible(value => !value)}>
        {visible ? 'Hide' : 'Show'} {label.toLowerCase()}
      </button>
    </div>
    <input id={id} name={name} type={visible && !disabled ? 'text' : 'password'} autoComplete={autoComplete}
      maxLength={72} minLength={autoComplete === 'new-password' ? 8 : undefined} required />
  </>;
}

export function AccountSecurity({ mode, token, email, verified, onClose, onPasswordChanged }) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const forgot = mode === 'forgot';
  const change = mode === 'change';
  const verify = mode === 'verify';
  const reset = mode === 'reset';
  const title = forgot ? 'Reset your password' : verify ? 'Verify your email' : change ? 'Account security' : 'Choose a new password';
  const malformed = (reset || verify) && !SAFE_TOKEN.test(token ?? '');
  const passwordAction = reset || change;

  const request = async (event) => {
    event.preventDefault();
    if (inFlight.current || malformed) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const password = values.get('newPassword');
    if (passwordAction && (password !== values.get('confirmPassword')
      || new TextEncoder().encode(password).length > 72)) {
      setError('The new passwords must match and use at most 72 UTF-8 bytes.');
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (forgot) {
        await api.post('/auth/forgot-password', { email: values.get('email').trim() });
        setNotice(genericRequest);
      } else if (verify) {
        await api.post('/auth/verify-email', { token });
        onClose('Your email was verified. Sign in to continue.');
      } else if (reset) {
        await api.post('/auth/reset-password', { token, newPassword: password });
        form.reset();
        onPasswordChanged();
      } else {
        await api.post('/auth/change-password', { currentPassword: values.get('currentPassword'), newPassword: password });
        form.reset();
        onPasswordChanged();
      }
    } catch (failure) {
      if (failure.status === 400 && change) setError('Check your current password and try again.');
      else if (failure.status === 400 && (verify || reset)) setError('This link is invalid or has expired. Request a new email.');
      else setError(getErrorMessage(failure, 'Unable to complete this request. Try again.'));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const sendVerification = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    setNotice('');
    try {
      await api.post('/auth/request-email-verification');
      setNotice('If verification is still needed, we’ll send a link to your email.');
    } catch (failure) {
      setError(getErrorMessage(failure, 'Unable to request verification. Try again.'));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return <main className="session-check-page">
    <section className="auth-card" aria-labelledby="account-security-title">
      <div className="auth-card-header">
        <h2 id="account-security-title">{title}</h2>
        {change && <p>{email} · {verified ? 'Verified email' : 'Email not yet verified'}</p>}
        {forgot && <p>Enter the email address associated with your account.</p>}
        {verify && !malformed && <p>Confirm that you own this email address.</p>}
      </div>
      {notice && <p className="notice-box" role="status">{notice}</p>}
      {(error || malformed) && <p className="form-error" role="alert">{error || 'This link is invalid. Request a new email.'}</p>}
      {change && !verified && <button className="ghost-button" type="button" disabled={pending} onClick={sendVerification}>Send verification email</button>}
      {!malformed && <form className="auth-form" method="post" onSubmit={request}>
        {forgot && <>
          <label htmlFor="recovery-email">Email address</label>
          <input id="recovery-email" name="email" type="email" autoComplete="username" defaultValue={email} maxLength={254} required />
        </>}
        {change && <>
          <input name="username" type="email" autoComplete="username" defaultValue={email} hidden readOnly />
          <PasswordInput id="current-password" name="currentPassword" label="Current password" autoComplete="current-password" disabled={pending} />
        </>}
        {passwordAction && <>
          <PasswordInput id="new-password" name="newPassword" label="New password" autoComplete="new-password" disabled={pending} />
          <PasswordInput id="confirm-password" name="confirmPassword" label="Confirm password" autoComplete="new-password" disabled={pending} />
        </>}
        <button className="primary-button auth-submit" type="submit" disabled={pending}>
          {pending ? 'Working…' : forgot ? 'Send reset link' : verify ? 'Verify email' : change ? 'Change password' : 'Reset password'}
        </button>
      </form>}
      <p className="auth-switch"><button type="button" disabled={pending} onClick={() => onClose()}>
        {change ? 'Back to dashboard' : 'Back to sign in'}
      </button></p>
    </section>
  </main>;
}
