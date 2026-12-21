import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Loader2, LogIn, UserPlus } from 'lucide-react';
import { errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { BrandMark } from '../components/Brand';

type Mode = 'signin' | 'signup';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AuthSplash() {
  return (
    <div className="auth-screen">
      <div className="ambient" aria-hidden="true" />
      <div className="auth-splash" role="status" aria-label="Loading Market Pulse">
        <BrandMark size={56} />
        <Loader2 size={20} className="spin" />
      </div>
    </div>
  );
}

export default function AuthScreen() {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isSignup = mode === 'signup';

  const switchMode = (next: Mode) => {
    if (pending || next === mode) return;
    setMode(next);
    setError(null);
    setPassword('');
    setShowPassword(false);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setError(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setError('Enter your email and password.');
      return;
    }
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (isSignup && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setPending(true);
    try {
      if (isSignup) await signUp(cleanEmail, password);
      else await signIn(cleanEmail, password);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="ambient" aria-hidden="true" />
      <main className="auth-panel">
        <div className="auth-brand">
          <div className="auth-logo">
            <BrandMark size={58} />
          </div>
          <p className="eyebrow">LIVE STOCK TRACKER</p>
          <h1 className="auth-title">
            Market<span>Pulse</span>
          </h1>
          <p className="auth-tagline">Your own watchlist, alerts and market news.</p>
        </div>

        <section className="auth-card" aria-labelledby="auth-heading">
          <div className="auth-tabs" role="tablist" aria-label="Account action">
            <button
              type="button"
              role="tab"
              aria-selected={!isSignup}
              className={`auth-tab ${!isSignup ? 'active' : ''}`}
              onClick={() => switchMode('signin')}
              disabled={pending}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isSignup}
              className={`auth-tab ${isSignup ? 'active' : ''}`}
              onClick={() => switchMode('signup')}
              disabled={pending}
            >
              Create account
            </button>
          </div>

          <div className="auth-card-head">
            <h2 id="auth-heading">{isSignup ? 'Create your account' : 'Welcome back'}</h2>
            <p>
              {isSignup
                ? 'Start with the default watchlist. You can change it at any time.'
                : 'Sign in to open your watchlist, alerts and analysis.'}
            </p>
          </div>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <div className="form-field auth-field">
              <label htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="you@example.com"
                maxLength={254}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
                disabled={pending}
                required
              />
            </div>

            <div className="form-field auth-field">
              <label htmlFor="auth-password">Password</label>
              <div className="auth-password-wrap">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isSignup ? 'new-password' : 'current-password'}
                  placeholder={isSignup ? 'At least 8 characters' : 'Your password'}
                  maxLength={200}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (error) setError(null);
                  }}
                  minLength={isSignup ? 8 : undefined}
                  disabled={pending}
                  required
                />
                <button
                  type="button"
                  className="auth-password-toggle"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  disabled={pending}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              {isSignup && <p className="field-hint">Use 8 characters or more.</p>}
            </div>

            {error && (
              <div className="inline-error auth-error" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-full auth-submit" disabled={pending}>
              {pending ? <Loader2 size={17} className="spin" /> : isSignup ? <UserPlus size={17} /> : <LogIn size={17} />}
              {pending ? (isSignup ? 'Creating account…' : 'Signing in…') : isSignup ? 'Create account' : 'Sign in'}
            </button>
          </form>

          <p className="auth-switch">
            {isSignup ? 'Already have an account?' : 'New to Market Pulse?'}{' '}
            <button
              type="button"
              className="text-btn"
              onClick={() => switchMode(isSignup ? 'signin' : 'signup')}
              disabled={pending}
            >
              {isSignup ? 'Sign in' : 'Create account'}
            </button>
          </p>
        </section>

        <p className="auth-footnote">Each account has its own watchlist, alerts, notifications and push devices.</p>
      </main>
    </div>
  );
}
