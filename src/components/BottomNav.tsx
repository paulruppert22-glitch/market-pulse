import { Link, useLocation } from 'react-router-dom';
import { Bell, CandlestickChart, Lightbulb, Mail, Newspaper, PieChart, Sparkles, Star } from 'lucide-react';
import { useAlerts } from '../AlertsContext';

const TABS = [
  { to: '/', label: 'Watchlist', icon: Star },
  { to: '/charts', label: 'Charts', icon: CandlestickChart },
  { to: '/portfolio', label: 'Portfolio', icon: PieChart },
  { to: '/news', label: 'News', icon: Newspaper },
  { to: '/alerts', label: 'Alerts', icon: Bell },
  { to: '/analysis', label: 'Analysis', icon: Sparkles },
  { to: '/ideas', label: 'Ideas', icon: Lightbulb },
  { to: '/newsletter', label: 'Newsletter', icon: Mail },
];

export function BottomNav() {
  const { pathname } = useLocation();
  const { unreadCount } = useAlerts();

  return (
    <nav className="bottom-nav" aria-label="Main navigation">
      <div className="bottom-nav-inner">
        {TABS.map((tab) => {
          const active =
            tab.to === '/' ? pathname === '/' || pathname.startsWith('/stock/') : pathname === tab.to || pathname.startsWith(`${tab.to}/`);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.to}
              to={tab.to}
              className={`nav-tab ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              <span className="nav-icon-wrap">
                <Icon size={21} strokeWidth={active ? 2.3 : 1.8} />
                {tab.to === '/alerts' && unreadCount > 0 && (
                  <span className="nav-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
                )}
              </span>
              <span className="nav-label">{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
