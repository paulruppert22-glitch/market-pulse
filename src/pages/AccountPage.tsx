import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, EyeOff, Loader2, LogOut, Mail, Settings, Smartphone, UserRound } from 'lucide-react';
import { errorMessage } from '../api';
import { useAlerts } from '../AlertsContext';
import { useAuth } from '../AuthContext';
import { AlertsBell, Brand } from '../components/Brand';
import { toast } from '../toast';

export default function AccountPage() {
  const { user, signOut, streamerMode } = useAuth();
  const { data } = useAlerts();
  const [signingOut, setSigningOut] = useState(false);

  if (!user) return null;

  const memberSince = new Date(user.createdAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const deviceCount = data?.push?.deviceCount ?? 0;
  const initial = streamerMode ? '' : user.email.slice(0, 1).toUpperCase() || '?';

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
    } catch (err) {
      toast(errorMessage(err), 'error');
      setSigningOut(false);
    }
  };

  return (
    <div className="page account-page">
      <header className="brand-bar">
        <Brand />
        <AlertsBell />
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">YOUR ACCOUNT</p>
          <h1>Account</h1>
        </div>
        <div className="head-actions">
          <Link to="/settings" className="btn btn-ghost btn-sm">
            <Settings size={15} /> Settings
          </Link>
          <Link to="/" className="btn btn-ghost btn-sm">
            <ArrowLeft size={15} /> Watchlist
          </Link>
        </div>
      </section>

      <p className="page-lead">
        Your watchlist, alerts, notifications and push devices belong to this account only.
      </p>

      <section className="card account-card" aria-label="Account details">
        <div className="account-avatar" aria-hidden="true">
          {streamerMode ? <EyeOff size={20} /> : initial}
        </div>
        <div className="account-identity">
          <span className="section-kicker">SIGNED IN AS</span>
          <h2>{streamerMode ? 'Hidden by streamer mode' : user.email}</h2>
          <p>Member since {memberSince}</p>
        </div>
      </section>

      <div className="account-facts">
        <div className="account-fact">
          <span className="account-fact-icon">
            <Mail size={16} />
          </span>
          <div>
            <span>Email</span>
            <strong>{streamerMode ? 'Hidden while streamer mode is on' : user.email}</strong>
          </div>
        </div>
        <div className="account-fact">
          <span className="account-fact-icon">
            <Smartphone size={16} />
          </span>
          <div>
            <span>Push devices</span>
            <strong>
              {deviceCount} {deviceCount === 1 ? 'device' : 'devices'}
            </strong>
          </div>
        </div>
        <div className="account-fact">
          <span className="account-fact-icon">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <span>Data</span>
            <strong>Saved on this server</strong>
          </div>
        </div>
      </div>

      <section className="card account-card account-note">
        <UserRound size={18} />
        <p>
          Sign out when you leave a shared phone or computer. To use push notifications again later, sign in and open
          Alerts.
        </p>
      </section>

      <button
        type="button"
        className="btn btn-secondary btn-full account-signout"
        onClick={() => void handleSignOut()}
        disabled={signingOut}
      >
        {signingOut ? <Loader2 size={16} className="spin" /> : <LogOut size={16} />}
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
  );
}
