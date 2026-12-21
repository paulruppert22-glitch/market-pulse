import { useState } from 'react';
import {
  Bell,
  BellOff,
  BellPlus,
  BellRing,
  CheckCircle2,
  Download,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  WifiOff,
} from 'lucide-react';
import { errorMessage } from '../api';
import { useAlerts } from '../AlertsContext';
import { AlertModal } from '../components/AlertModal';
import { AccountButton, AlertsBell, Brand } from '../components/Brand';
import { alertTypeOption, describeAlertRule, fmtPercent, fmtPrice, fmtTimeAgo } from '../format';
import { toast } from '../toast';
import type { AlertRule, AppNotification } from '../types';

function notificationIcon(item: AppNotification) {
  if (item.type === 'signal_change') return Sparkles;
  if (item.type === 'price_above' || item.type === 'percent_up') return TrendingUp;
  return TrendingDown;
}

function notificationTone(item: AppNotification): string {
  if (item.type === 'signal_change') return 'signal';
  if (item.type === 'price_above' || item.type === 'percent_up') return 'up';
  return 'down';
}

function ruleIcon(rule: AlertRule) {
  if (rule.type === 'signal_change') return Sparkles;
  if (rule.type === 'price_above' || rule.type === 'percent_up') return TrendingUp;
  return TrendingDown;
}

function ruleTone(rule: AlertRule): string {
  if (rule.type === 'signal_change') return 'signal';
  if (rule.type === 'price_above' || rule.type === 'percent_up') return 'up';
  return 'down';
}

export default function AlertsPage() {
  const {
    data,
    loading,
    error,
    alerts,
    notifications,
    unreadCount,
    refreshAlerts,
    deleteAlert,
    resetAlert,
    markAllRead,
    markRead,
    permission,
    enablePush,
    disablePush,
    sendTestPush,
    pushSupported,
    pushConfigured,
    pushSubscribed,
    pushBusy,
    pushError,
    pushOptedOut,
    isStandalone,
    isIOS,
    installAvailable,
    promptInstall,
  } = useAlerts();

  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [testingPush, setTestingPush] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [showAllNotifications, setShowAllNotifications] = useState(false);

  const intervalSeconds = Math.round((data?.meta.intervalMs || 12000) / 1000);
  const lastChecked = data?.meta.lastCheckedAt;
  const activeCount = alerts.filter((rule) => rule.active).length;
  const isIosNeedsInstall = isIOS && !isStandalone;
  const pushDeviceCount = data?.push?.deviceCount || 0;
  const pushReady = permission === 'granted' && pushSubscribed;
  const cardTone = isIosNeedsInstall
    ? 'default'
    : permission === 'denied' || permission === 'unsupported'
      ? permission
      : pushReady
        ? 'granted'
        : 'default';

  const handleEnable = async () => {
    if (enabling || pushBusy) return;
    setEnabling(true);
    try {
      const result = await enablePush();
      if (result.permission === 'denied') {
        toast('Notifications were not allowed. In-app alerts still work.', 'info');
      } else if (result.permission === 'unsupported') {
        toast(result.error || 'This browser does not support notifications.', 'info');
      } else if (result.pushSubscribed) {
        toast('Web push is on. Alerts will reach this device when the app is closed.', 'success');
      } else if (result.error) {
        toast(result.error, 'error');
      } else {
        toast('Notifications were not enabled. In-app alerts still work.', 'info');
      }
    } finally {
      setEnabling(false);
    }
  };

  const handleTestPush = async () => {
    if (testingPush) return;
    setTestingPush(true);
    try {
      const result = await sendTestPush();
      if (result.sent > 0) {
        const failedText =
          result.failed > 0 ? ` ${result.failed} ${result.failed === 1 ? 'device' : 'devices'} failed.` : '';
        toast(
          `Test push sent to ${result.sent} ${result.sent === 1 ? 'device' : 'devices'}.${failedText}`,
          result.failed > 0 ? 'info' : 'success'
        );
      } else {
        toast('No test push was delivered. Turn web push off and on, then try again.', 'error');
      }
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setTestingPush(false);
    }
  };

  const handleDisablePush = async () => {
    if (disabling || pushBusy) return;
    setDisabling(true);
    try {
      await disablePush();
      toast('Web push is off for this device. Browser alerts still work while the app is open.', 'info');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setDisabling(false);
    }
  };

  const handleInstall = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const accepted = await promptInstall();
      if (accepted) toast('Market Pulse is installed.', 'success');
    } finally {
      setInstalling(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await deleteAlert(id);
      toast('Alert deleted.', 'info');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleReset = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await resetAlert(id);
      toast('Alert re-armed. It can fire again if the condition is still true.', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAll = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await markAllRead();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setMarkingAll(false);
    }
  };

  const visibleNotifications = showAllNotifications ? notifications : notifications.slice(0, 8);

  return (
    <div className="page alerts-page">
      <header className="brand-bar">
        <Brand />
        <div className="brand-bar-right">
          <AccountButton />
          <AlertsBell />
        </div>
      </header>

      <section className="page-head">
        <div>
          <p className="eyebrow">SMART ALERTS</p>
          <h1>Alerts</h1>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setModalOpen(true)}>
            <BellPlus size={16} /> New alert
          </button>
        </div>
      </section>

      <p className="page-lead">
        Set price, daily move, or signal-change alerts on your watchlist. The server checks them every {intervalSeconds}{' '}
        seconds and saves every trigger here. With web push on, each alert also reaches your phone when the app is closed.
      </p>

      {error && data && (
        <div className="status-banner warning" role="status">
          <WifiOff size={15} />
          <span>Could not update alerts. {error}</span>
          <button type="button" className="text-btn" onClick={() => void refreshAlerts()}>
            Retry
          </button>
        </div>
      )}

      {loading && !data ? (
        <>
          <div className="card permission-card skeleton-card">
            <div className="skeleton skeleton-line w-30" />
            <div className="skeleton skeleton-line w-80 tall" />
            <div className="skeleton skeleton-line w-60" />
          </div>
          <div className="card list-card skeleton-card">
            <div className="skeleton skeleton-line w-40 tall" />
            <div className="skeleton skeleton-line w-90" />
            <div className="skeleton skeleton-line w-70" />
          </div>
        </>
      ) : error && !data ? (
        <div className="state-card error-card">
          <div className="state-icon">
            <WifiOff size={24} />
          </div>
          <h2>Alerts are not loading</h2>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => void refreshAlerts()}>
            <RefreshCw size={16} /> Try again
          </button>
        </div>
      ) : data ? (
        <>
          {/* ---------- Web push notification setup ---------- */}
          <section className={`card permission-card permission-${cardTone}`} aria-label="Notification settings">
            <div className="permission-main">
              <div className={`permission-icon permission-icon-${cardTone}`}>
                {cardTone === 'granted' ? (
                  <CheckCircle2 size={22} />
                ) : cardTone === 'default' ? (
                  <BellRing size={22} />
                ) : (
                  <BellOff size={22} />
                )}
              </div>
              <div className="permission-copy">
                {isIosNeedsInstall ? (
                  <>
                    <h2>Add Market Pulse to your Home Screen first</h2>
                    <p>
                      On iPhone, alerts can reach you while the app is closed only from the Home Screen app. This needs
                      iOS 16.4 or later.
                    </p>
                    <ol className="install-steps">
                      <li>
                        <span>1</span> Tap the Share button in Safari.
                      </li>
                      <li>
                        <span>2</span> Choose <strong>Add to Home Screen</strong>.
                      </li>
                      <li>
                        <span>3</span> Open Market Pulse from the new Home Screen icon.
                      </li>
                      <li>
                        <span>4</span> Open Alerts, tap <strong>Enable notifications</strong>, and allow notifications.
                      </li>
                      <li>
                        <span>5</span> Tap <strong>Send test push</strong>, then close the app to check that it arrives.
                      </li>
                    </ol>
                  </>
                ) : permission === 'denied' ? (
                  <>
                    <h2>Notifications are blocked</h2>
                    <p>
                      Allow notifications for Market Pulse in your browser settings
                      {isIOS && isStandalone ? ' (on iPhone: Settings → Notifications → Market Pulse)' : ''}. In-app
                      alerts still work without them.
                    </p>
                  </>
                ) : permission === 'unsupported' ? (
                  <>
                    <h2>Notifications are not supported here</h2>
                    <p>
                      In-app alerts still work on this device. On iPhone, add Market Pulse to your Home Screen and open it
                      from the icon to use notifications.
                    </p>
                  </>
                ) : permission === 'default' ? (
                  <>
                    <h2>Turn on alert notifications</h2>
                    <p>
                      {pushConfigured
                        ? `Allow notifications to get alerts on this ${isIOS ? 'iPhone' : 'device'} even when Market Pulse is closed.`
                        : 'Allow notifications to get browser alerts when a rule fires while Market Pulse is open.'}{' '}
                      You can change this later in settings.
                    </p>
                    <div className="permission-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleEnable()}
                        disabled={enabling || pushBusy}
                      >
                        {enabling || pushBusy ? <Loader2 size={15} className="spin" /> : <BellRing size={15} />}
                        {enabling || pushBusy ? 'Setting up…' : 'Enable notifications'}
                      </button>
                      {installAvailable && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleInstall()}
                          disabled={installing}
                        >
                          {installing ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
                          {installing ? 'Installing…' : 'Install app'}
                        </button>
                      )}
                    </div>
                  </>
                ) : pushReady ? (
                  <>
                    <h2>Push notifications are on</h2>
                    <p>
                      Alerts will reach this {isIOS ? 'iPhone' : 'device'} even when Market Pulse is closed. On iPhone,
                      keep notifications allowed in Settings → Notifications → Market Pulse.
                    </p>
                    <div className="permission-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleTestPush()}
                        disabled={testingPush}
                      >
                        {testingPush ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
                        {testingPush ? 'Sending…' : 'Send test push'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void handleDisablePush()}
                        disabled={disabling || pushBusy}
                      >
                        {disabling || pushBusy ? <Loader2 size={15} className="spin" /> : <BellOff size={15} />}
                        {disabling ? 'Turning off…' : 'Turn off push'}
                      </button>
                      {installAvailable && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleInstall()}
                          disabled={installing}
                        >
                          {installing ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
                          {installing ? 'Installing…' : 'Install app'}
                        </button>
                      )}
                    </div>
                  </>
                ) : !pushSupported ? (
                  <>
                    <h2>Browser notifications are on</h2>
                    <p>
                      This browser cannot use closed-app web push. Alerts still show in this list and as browser
                      notifications while Market Pulse is open.
                    </p>
                  </>
                ) : !pushConfigured ? (
                  <>
                    <h2>Browser notifications are on</h2>
                    <p>
                      Closed-app web push is not set up on the server. Alerts still show in this list and as browser
                      notifications while Market Pulse is open.
                    </p>
                  </>
                ) : pushOptedOut ? (
                  <>
                    <h2>Web push is off on this device</h2>
                    <p>
                      Browser notifications still show while Market Pulse is open. Turn web push on to get alerts when
                      the app is closed.
                    </p>
                    <div className="permission-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleEnable()}
                        disabled={enabling || pushBusy}
                      >
                        {enabling || pushBusy ? <Loader2 size={15} className="spin" /> : <BellRing size={15} />}
                        {enabling || pushBusy ? 'Setting up…' : 'Turn on web push'}
                      </button>
                    </div>
                  </>
                ) : pushBusy ? (
                  <>
                    <h2>Setting up web push…</h2>
                    <p>Registering this device for alerts when Market Pulse is closed.</p>
                  </>
                ) : pushError ? (
                  <>
                    <h2>Web push needs attention</h2>
                    <p>
                      Browser notifications still work while Market Pulse is open. This device is not registered for
                      closed-app push.
                    </p>
                    <p className="permission-error" role="alert">
                      {pushError}
                    </p>
                    <div className="permission-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleEnable()}
                        disabled={enabling || pushBusy}
                      >
                        {enabling || pushBusy ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
                        {enabling || pushBusy ? 'Retrying…' : 'Retry web push'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h2>Web push is not active on this device</h2>
                    <p>
                      Browser notifications work while Market Pulse is open. Register this device to get alerts when the
                      app is closed.
                    </p>
                    <div className="permission-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleEnable()}
                        disabled={enabling || pushBusy}
                      >
                        {enabling || pushBusy ? <Loader2 size={15} className="spin" /> : <BellRing size={15} />}
                        {enabling || pushBusy ? 'Setting up…' : 'Turn on web push'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="permission-meta">
              <span>
                <RefreshCw size={12} /> Server check every {intervalSeconds}s
              </span>
              <span>
                <Bell size={12} /> Last checked {lastChecked ? fmtTimeAgo(lastChecked) : 'on the next cycle'}
              </span>
              <span>
                <Smartphone size={12} />{' '}
                {pushSubscribed
                  ? `Web push on · ${pushDeviceCount} ${pushDeviceCount === 1 ? 'device' : 'devices'}`
                  : isStandalone
                    ? 'Home Screen app'
                    : 'Browser tab'}
              </span>
            </div>
          </section>

          {/* ---------- Triggered notifications ---------- */}
          <section className="card list-card" aria-label="Triggered notifications">
            <div className="section-head">
              <div className="section-title-with-count">
                <h2>Notifications</h2>
                {unreadCount > 0 && <span className="count-pill accent">{unreadCount} unread</span>}
              </div>
              {unreadCount > 0 && (
                <button type="button" className="text-btn" onClick={() => void handleMarkAll()} disabled={markingAll}>
                  {markingAll ? 'Marking…' : 'Mark all read'}
                </button>
              )}
            </div>

            {notifications.length === 0 ? (
              <div className="inner-empty">
                <div className="state-icon subtle">
                  <Bell size={22} />
                </div>
                <h3>No triggered alerts yet</h3>
                <p>When a price, percent-move, or signal-change alert fires, it appears here with an unread badge.</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModalOpen(true)}>
                  <BellPlus size={15} /> Create your first alert
                </button>
              </div>
            ) : (
              <>
                <div className="notification-list">
                  {visibleNotifications.map((item) => {
                    const Icon = notificationIcon(item);
                    const tone = notificationTone(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`notification-item ${item.read ? 'is-read' : 'is-unread'}`}
                        onClick={() => {
                          if (!item.read) void markRead(item.id);
                        }}
                        disabled={item.read}
                        title={item.read ? undefined : 'Tap to mark as read'}
                      >
                        <span className={`notification-icon tone-${tone}`}>
                          <Icon size={17} />
                        </span>
                        <span className="notification-copy">
                          <span className="notification-title">{item.title}</span>
                          <span className="notification-body">{item.body}</span>
                          <span className="notification-time">
                            {fmtTimeAgo(item.createdAt)}
                            {!item.read && <em>Tap to mark read</em>}
                          </span>
                        </span>
                        {!item.read && <span className="unread-dot" aria-label="Unread" />}
                      </button>
                    );
                  })}
                </div>
                {notifications.length > 8 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm btn-full show-more-btn"
                    onClick={() => setShowAllNotifications((value) => !value)}
                  >
                    {showAllNotifications ? 'Show fewer' : `Show all ${notifications.length} notifications`}
                  </button>
                )}
              </>
            )}
          </section>

          {/* ---------- Alert rules ---------- */}
          <section className="card list-card" aria-label="Alert rules">
            <div className="section-head">
              <div className="section-title-with-count">
                <h2>Your alert rules</h2>
                <span className="count-pill">{alerts.length}</span>
              </div>
              {alerts.length > 0 && (
                <span className="updated-text">
                  {activeCount} active · {alerts.length - activeCount} triggered
                </span>
              )}
            </div>

            {alerts.length === 0 ? (
              <div className="inner-empty">
                <div className="state-icon accent subtle">
                  <ShieldAlert size={22} />
                </div>
                <h3>No alert rules yet</h3>
                <p>
                  Watchlist tickers can alert you on price above or below, a daily percent move, or a change in the AI
                  analysis signal.
                </p>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setModalOpen(true)}>
                  <BellPlus size={15} /> New alert
                </button>
              </div>
            ) : (
              <div className="alert-rule-list">
                {alerts.map((rule) => {
                  const Icon = ruleIcon(rule);
                  const tone = ruleTone(rule);
                  const busy = busyId === rule.id;
                  const option = alertTypeOption(rule.type);
                  const subText = rule.active
                    ? rule.type === 'signal_change' && rule.triggeredAt
                      ? `Last fired ${fmtTimeAgo(rule.triggeredAt)}${rule.lastScore != null ? ` · score ${rule.lastScore}/100` : ''}`
                      : `Created ${fmtTimeAgo(rule.createdAt)} · ${option.helper.replace(/\.$/, '').toLowerCase()}`
                    : `Fired ${fmtTimeAgo(rule.triggeredAt || rule.createdAt)}${
                        rule.lastPrice != null ? ` at ${fmtPrice(rule.lastPrice)}` : ''
                      }${rule.lastChangePercent != null ? ` (${fmtPercent(rule.lastChangePercent)})` : ''}`;
                  return (
                    <div className={`alert-rule ${rule.active ? 'is-active' : 'is-triggered'}`} key={rule.id}>
                      <span className={`alert-rule-icon tone-${tone}`}>
                        <Icon size={17} />
                      </span>
                      <div className="alert-rule-main">
                        <div className="alert-rule-title">
                          <strong>{rule.symbol}</strong>
                          <span className={`state-chip ${rule.active ? 'is-active' : 'is-triggered'}`}>
                            {rule.active ? 'Active' : 'Triggered'}
                          </span>
                        </div>
                        <div className="alert-rule-condition">{describeAlertRule(rule)}</div>
                        <div className="alert-rule-sub">{subText}.</div>
                      </div>
                      <div className="alert-rule-actions">
                        {!rule.active && (
                          <button
                            type="button"
                            className="mini-action"
                            onClick={() => void handleReset(rule.id)}
                            disabled={busy}
                          >
                            {busy ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />}
                            Re-arm
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn danger subtle"
                          onClick={() => void handleDelete(rule.id)}
                          disabled={busy}
                          aria-label={`Delete ${rule.symbol} alert: ${describeAlertRule(rule)}`}
                        >
                          {busy && rule.active ? <Loader2 size={15} className="spin" /> : <Trash2 size={16} />}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="disclaimer-card">
            <Info size={17} aria-hidden="true" />
            <p>
              <strong>How checks work.</strong> The server checks active rules every {intervalSeconds} seconds while it is
              running, even with no browser open. When a rule fires, it is saved here and sent to every push device on
              your account. Price and percent alerts fire once and can be re-armed. Signal-change alerts stay active and
              fire again each time the signal changes. A one-shot command-line check is also available with{' '}
              <code>npm run check-alerts</code>.
            </p>
          </div>

          <p className="page-footnote">
            Your watchlist, alerts, and push subscriptions are saved to your account on this Market Pulse server. Market data comes from
            Yahoo Finance, with CNBC as a backup. Web push delivers notifications through your browser's push service
            (Apple on iPhone). Alerts are for information only and are not financial advice.
          </p>
        </>
      ) : null}

      <AlertModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </div>
  );
}
