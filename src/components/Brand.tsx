import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Bell, UserRound } from 'lucide-react';
import { useAlerts } from '../AlertsContext';
import { useAuth } from '../AuthContext';

export function BrandMark({ size = 34 }: { size?: number }) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="brand-mark">
      <defs>
        <linearGradient id={`bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#142a44" />
          <stop offset="1" stopColor="#070c14" />
        </linearGradient>
        <linearGradient id={`pulse-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#5bd8ff" />
          <stop offset="1" stopColor="#22e39b" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="17" fill={`url(#bg-${uid})`} />
      <rect x="1.25" y="1.25" width="61.5" height="61.5" rx="16" fill="none" stroke="#7fe3ff" strokeOpacity="0.24" strokeWidth="2.5" />
      <path
        d="M10 38h9l5-11 7 19 6-26 6 15 5-6h6"
        fill="none"
        stroke={`url(#pulse-${uid})`}
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Brand() {
  return (
    <Link to="/" className="brand" aria-label="Market Pulse home">
      <BrandMark size={32} />
      <span className="brand-text">
        Market<span>Pulse</span>
      </span>
    </Link>
  );
}

export function AccountButton() {
  const { user, streamerMode } = useAuth();
  const showEmail = Boolean(user && !streamerMode);
  const label = showEmail && user ? `Account: ${user.email}` : 'Account';
  return (
    <Link to="/account" className="icon-btn account-btn" aria-label={label} title={showEmail && user ? user.email : 'Account'}>
      <UserRound size={19} strokeWidth={1.9} />
    </Link>
  );
}

export function AlertsBell() {
  const { unreadCount } = useAlerts();
  const label = unreadCount > 0 ? `Alerts, ${unreadCount} unread` : 'Alerts';
  return (
    <Link to="/alerts" className="icon-btn bell-btn" aria-label={label}>
      <Bell size={20} strokeWidth={1.9} />
      {unreadCount > 0 && <span className="nav-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>}
    </Link>
  );
}
