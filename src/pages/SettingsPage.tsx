import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EyeOff, Loader2, ShieldCheck, UserRound } from 'lucide-react';
import { errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { toast } from '../toast';

export default function SettingsPage() {
  const { streamerMode, setStreamerMode } = useAuth();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleToggle = async () => {
    if (saving) return;
    const next = !streamerMode;
    setSaving(true);
    setError(null);
    try {
      await setStreamerMode(next);
      toast(next ? 'Streamer mode is on' : 'Streamer mode is off', 'success');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page settings-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">PREFERENCES</p>
          <h1>Settings</h1>
        </div>
        <div className="head-actions">
          <Link to="/account" className="btn btn-ghost btn-sm">
            <UserRound size={15} /> Account
          </Link>
        </div>
      </section>

      <p className="page-lead">Control how Market Pulse looks on your screen. These settings are saved to your account.</p>

      <section className="card settings-card" aria-label="Streamer mode">
        <div className="settings-row">
          <span className="settings-icon" aria-hidden="true">
            <EyeOff size={20} />
          </span>
          <div className="settings-copy">
            <h2 id="streamer-mode-title">Streamer mode</h2>
            <p>
              Hides your portfolio, the Your position box, and your email on screen. While it is on, holdings, positions
              and values are also left out of the data the server sends to this page.
            </p>
          </div>
          <div className="settings-control">
            <button
              type="button"
              role="switch"
              aria-checked={streamerMode}
              aria-labelledby="streamer-mode-title"
              className={`switch ${streamerMode ? 'is-on' : ''}`}
              onClick={() => void handleToggle()}
              disabled={saving}
            >
              <span className="switch-thumb" aria-hidden="true" />
            </button>
            <span className="settings-state">
              {saving ? (
                <>
                  <Loader2 size={12} className="spin" /> Saving
                </>
              ) : streamerMode ? (
                'On'
              ) : (
                'Off'
              )}
            </span>
          </div>
        </div>

        {error ? (
          <p className="settings-feedback error" role="alert">
            {error}
          </p>
        ) : (
          <p className="settings-feedback" role="status">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              {streamerMode
                ? 'Streamer mode is on for this account on every device. Open Portfolio to see the placeholder.'
                : 'Streamer mode is off. Turn it on before you share your screen or stream.'}
            </span>
          </p>
        )}
      </section>

      <section className="card account-card account-note settings-note">
        <ShieldCheck size={18} />
        <p>
          Your holdings stay saved while streamer mode is on. Turn it off to see your portfolio and position boxes
          again. The setting stays on after a reload and on your other devices.
        </p>
      </section>
    </div>
  );
}
