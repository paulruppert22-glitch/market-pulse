import crypto from 'node:crypto';
import { getState, listUsers, mutateState } from './state.js';
import { getQuote, normalizeSymbol } from './yahoo.js';
import { analyzeSymbol } from './analysis.js';
import { sendAlertPushes } from './push.js';

export const ALERT_TYPES = ['price_above', 'price_below', 'percent_up', 'percent_down', 'signal_change'];
export const ALERT_CHECK_INTERVAL_MS = 12000;
const MAX_ACTIVE_ALERTS = 60;

let running = false;
let lastCheckedAt = null;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function fmtPrice(value) {
  if (!Number.isFinite(value)) return 'N/A';
  if (Math.abs(value) >= 1) {
    return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `$${Number(value.toPrecision(4))}`;
}

function fmtPercent(value) {
  if (!Number.isFinite(value)) return '0.00%';
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

function validateInput(input) {
  const symbol = normalizeSymbol(input?.symbol);
  if (!symbol) throw httpError(400, 'Enter a valid ticker symbol.');
  const type = String(input?.type || '');
  if (!ALERT_TYPES.includes(type)) throw httpError(400, 'Choose a valid alert type.');

  let value = null;
  if (type !== 'signal_change') {
    value = Number(input?.value);
    if (!Number.isFinite(value) || value <= 0) {
      throw httpError(400, 'Enter a value above zero.');
    }
    if ((type === 'percent_up' || type === 'percent_down') && value > 100) {
      throw httpError(400, 'A daily percent move must be between 0 and 100.');
    }
    if (value > 1e9) throw httpError(400, 'That value is too large.');
    value = Math.round(value * 1e6) / 1e6;
  }
  return { symbol, type, value };
}

function emptyCheckResult() {
  return {
    checked: 0,
    triggered: [],
    failed: [],
    push: { alerts: 0, sent: 0, failed: 0, removed: 0, skipped: true, errors: [] },
    at: Date.now(),
  };
}

export function getAlertCheckMeta() {
  return { lastCheckedAt, intervalMs: ALERT_CHECK_INTERVAL_MS, running };
}

export async function createAlert(userId, input) {
  const { symbol, type, value } = validateInput(input);
  const state = getState(userId);
  if (!state.watchlist.includes(symbol)) {
    throw httpError(400, `${symbol} is not in your watchlist. Add it to the watchlist first, then create an alert.`);
  }
  const activeCount = state.alerts.filter((alert) => alert.active).length;
  if (activeCount >= MAX_ACTIVE_ALERTS) {
    throw httpError(400, `You already have ${MAX_ACTIVE_ALERTS} active alerts. Remove one first.`);
  }

  let lastSignal = null;
  let lastScore = null;
  if (type === 'signal_change') {
    try {
      const analysis = await analyzeSymbol(symbol);
      lastSignal = analysis.signal;
      lastScore = analysis.score;
    } catch (err) {
      throw httpError(502, `Could not load the analysis for ${symbol} right now. Try again in a moment.`);
    }
  }

  const alert = {
    id: crypto.randomUUID(),
    symbol,
    type,
    value,
    active: true,
    createdAt: Date.now(),
    triggeredAt: null,
    triggerCount: 0,
    lastSignal,
    lastScore,
    lastPrice: null,
    lastChangePercent: null,
  };

  mutateState(userId, (state) => {
    state.alerts.unshift(alert);
  });
  return alert;
}

function buildNotification(alert, quote, now, extra = {}) {
  const priceText = quote ? fmtPrice(quote.price) : '';
  const changeText = quote ? fmtPercent(quote.changePercent) : '';

  if (alert.type === 'price_above') {
    return {
      title: `${alert.symbol} rose above ${fmtPrice(alert.value)}`,
      body: `${alert.symbol} is ${priceText} (${changeText} today). Your alert was set for ${fmtPrice(alert.value)}.`,
      meta: { price: quote.price, changePercent: quote.changePercent, target: alert.value },
    };
  }
  if (alert.type === 'price_below') {
    return {
      title: `${alert.symbol} fell below ${fmtPrice(alert.value)}`,
      body: `${alert.symbol} is ${priceText} (${changeText} today). Your alert was set for ${fmtPrice(alert.value)}.`,
      meta: { price: quote.price, changePercent: quote.changePercent, target: alert.value },
    };
  }
  if (alert.type === 'percent_up') {
    return {
      title: `${alert.symbol} is up ${alert.value}% today`,
      body: `${alert.symbol} is ${priceText}, up ${changeText} today. Your alert was set for a ${alert.value}% daily gain.`,
      meta: { price: quote.price, changePercent: quote.changePercent, target: alert.value },
    };
  }
  if (alert.type === 'percent_down') {
    return {
      title: `${alert.symbol} is down ${alert.value}% today`,
      body: `${alert.symbol} is ${priceText}, ${changeText} today. Your alert was set for a ${alert.value}% daily drop.`,
      meta: { price: quote.price, changePercent: quote.changePercent, target: alert.value },
    };
  }
  if (alert.type === 'signal_change') {
    const from = extra.fromSignal || alert.lastSignal || 'previous signal';
    const to = extra.toSignal || 'new signal';
    return {
      title: `${alert.symbol} signal changed: ${from} to ${to}`,
      body: `The analysis moved from ${from} to ${to}. New score: ${extra.score}/100. Price: ${priceText}${quote ? ` (${changeText} today)` : ''}.`,
      meta: { fromSignal: from, toSignal: to, score: extra.score, price: extra.price },
    };
  }
  return { title: `${alert.symbol} alert`, body: '', meta: {} };
}

function shouldTrigger(alert, quote, analysis) {
  if (alert.type === 'signal_change') {
    if (!analysis) return { baseline: false, triggered: false };
    if (!alert.lastSignal) return { baseline: true, triggered: false };
    if (analysis.signal !== alert.lastSignal) {
      return {
        baseline: false,
        triggered: true,
        extra: { fromSignal: alert.lastSignal, toSignal: analysis.signal, score: analysis.score, price: analysis.price },
      };
    }
    return { baseline: false, triggered: false };
  }
  if (!quote || !Number.isFinite(quote.price)) return { baseline: false, triggered: false };
  if (alert.type === 'price_above') return { baseline: false, triggered: quote.price >= alert.value };
  if (alert.type === 'price_below') return { baseline: false, triggered: quote.price <= alert.value };
  if (alert.type === 'percent_up') return { baseline: false, triggered: quote.changePercent >= alert.value };
  if (alert.type === 'percent_down') return { baseline: false, triggered: quote.changePercent <= -Math.abs(alert.value) };
  return { baseline: false, triggered: false };
}

/**
 * Checks active alerts once. With no userId, checks every user with active alerts (timer and CLI).
 * With userId, checks only that user's alerts (API route and immediate check after a change).
 * Price and percent alerts fire once and become inactive.
 * Signal-change alerts stay active and fire again on each later signal change.
 */
export async function runAlertCheck(options = {}) {
  const scopedUserId = typeof options === 'string' ? options : options?.userId || null;
  if (running) {
    return {
      ...emptyCheckResult(),
      skipped: true,
      push: { alerts: 0, sent: 0, failed: 0, removed: 0, skipped: true, errors: [] },
    };
  }
  running = true;
  const startedAt = Date.now();
  try {
    const userIds = scopedUserId ? [scopedUserId] : listUsers().map((user) => user.id);
    const activeAlerts = [];
    for (const userId of userIds) {
      let state;
      try {
        state = getState(userId);
      } catch (err) {
        if (scopedUserId) throw err;
        continue;
      }
      for (const alert of state.alerts) {
        if (alert.active) activeAlerts.push({ userId, alert });
      }
    }

    if (!activeAlerts.length) {
      lastCheckedAt = Date.now();
      return { ...emptyCheckResult(), at: lastCheckedAt };
    }

    const symbols = Array.from(new Set(activeAlerts.map((item) => item.alert.symbol)));
    const needAnalysis = new Set(
      activeAlerts.filter((item) => item.alert.type === 'signal_change').map((item) => item.alert.symbol)
    );
    const quoteMap = new Map();
    const analysisMap = new Map();
    const failed = [];

    await Promise.all(
      symbols.map(async (symbol) => {
        const tasks = [
          getQuote(symbol)
            .then((quote) => quoteMap.set(symbol, quote))
            .catch((err) => failed.push({ symbol, error: err.message })),
        ];
        if (needAnalysis.has(symbol)) {
          tasks.push(
            analyzeSymbol(symbol)
              .then((analysis) => analysisMap.set(symbol, analysis))
              .catch((err) => failed.push({ symbol, error: err.message }))
          );
        }
        await Promise.all(tasks);
      })
    );

    // Work out changes without touching state while network calls can be in flight.
    const plansByUser = new Map();
    for (const { userId, alert } of activeAlerts) {
      const quote = quoteMap.get(alert.symbol) || null;
      const analysis = analysisMap.get(alert.symbol) || null;
      const outcome = shouldTrigger(alert, quote, analysis);
      let plan = null;
      if (outcome.baseline && analysis) {
        plan = {
          kind: 'baseline',
          fields: { lastSignal: analysis.signal, lastScore: analysis.score },
        };
      } else if (outcome.triggered) {
        const now = Date.now();
        let fields;
        let notificationInput;
        if (alert.type === 'signal_change') {
          fields = {
            lastSignal: outcome.extra.toSignal,
            lastScore: outcome.extra.score,
            lastPrice: outcome.extra.price,
            triggeredAt: now,
            triggerCount: (alert.triggerCount || 0) + 1,
          };
          notificationInput = buildNotification(alert, quote, now, outcome.extra);
        } else {
          fields = {
            active: false,
            triggeredAt: now,
            triggerCount: (alert.triggerCount || 0) + 1,
            lastPrice: quote.price,
            lastChangePercent: quote.changePercent,
          };
          notificationInput = buildNotification(alert, quote, now);
        }
        plan = { kind: 'trigger', fields, notificationInput };
      }
      if (!plan) continue;
      if (!plansByUser.has(userId)) plansByUser.set(userId, new Map());
      plansByUser.get(userId).set(alert.id, plan);
    }

    const triggered = [];
    const triggeredByUser = new Map();
    for (const [userId, plans] of plansByUser) {
      const userTriggered = [];
      mutateState(userId, (state) => {
        for (const stateAlert of state.alerts) {
          const plan = plans.get(stateAlert.id);
          if (!plan) continue;
          if (!stateAlert.active && plan.kind === 'trigger') continue;
          if (plan.kind === 'baseline') {
            if (!stateAlert.lastSignal) Object.assign(stateAlert, plan.fields);
            continue;
          }
          Object.assign(stateAlert, plan.fields);
          const notification = {
            id: crypto.randomUUID(),
            alertId: stateAlert.id,
            symbol: stateAlert.symbol,
            type: stateAlert.type,
            title: plan.notificationInput.title,
            body: plan.notificationInput.body,
            createdAt: Date.now(),
            read: false,
            meta: plan.notificationInput.meta,
          };
          state.notifications.unshift(notification);
          const item = {
            id: notification.id,
            alertId: notification.alertId,
            symbol: notification.symbol,
            type: notification.type,
            title: notification.title,
            body: notification.body,
            createdAt: notification.createdAt,
          };
          userTriggered.push(item);
          triggered.push(item);
        }
      });
      if (userTriggered.length) triggeredByUser.set(userId, userTriggered);
    }

    // Web push runs after the trigger is saved, so a slow or failed push service never loses the alert.
    // Each user's notifications go only to that user's registered devices.
    let push = {
      alerts: triggered.length,
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: triggered.length === 0,
      errors: [],
    };
    if (triggered.length) {
      const results = [];
      for (const [userId, items] of triggeredByUser) {
        try {
          results.push(await sendAlertPushes(userId, items));
        } catch (err) {
          console.warn(`[push] Could not send alert push messages: ${err.message}`);
          results.push({
            alerts: items.length,
            sent: 0,
            failed: items.length,
            removed: 0,
            skipped: false,
            errors: [err.message],
          });
        }
      }
      push = {
        alerts: triggered.length,
        sent: results.reduce((sum, result) => sum + result.sent, 0),
        failed: results.reduce((sum, result) => sum + result.failed, 0),
        removed: results.reduce((sum, result) => sum + result.removed, 0),
        skipped: results.every((result) => result.skipped),
        errors: results.flatMap((result) => result.errors || []),
      };
      if (push.errors.length) {
        console.warn(`[push] Alert push delivery had errors: ${push.errors[0]}`);
      }
    }

    lastCheckedAt = Date.now();
    return {
      checked: activeAlerts.length,
      triggered,
      failed,
      push,
      durationMs: lastCheckedAt - startedAt,
      at: lastCheckedAt,
    };
  } finally {
    running = false;
  }
}

export async function resetAlert(userId, id) {
  const existing = getState(userId).alerts.find((alert) => alert.id === id);
  if (!existing) throw httpError(404, 'Alert not found.');

  let baseline = {};
  if (existing.type === 'signal_change') {
    try {
      const analysis = await analyzeSymbol(existing.symbol);
      baseline = { lastSignal: analysis.signal, lastScore: analysis.score };
    } catch {
      baseline = {};
    }
  }

  return mutateState(userId, (state) => {
    const alert = state.alerts.find((item) => item.id === id);
    if (!alert) throw httpError(404, 'Alert not found.');
    alert.active = true;
    alert.triggeredAt = null;
    Object.assign(alert, baseline);
    return alert;
  });
}

export function deleteAlert(userId, id) {
  return mutateState(userId, (state) => {
    const index = state.alerts.findIndex((alert) => alert.id === id);
    if (index === -1) throw httpError(404, 'Alert not found.');
    state.alerts.splice(index, 1);
    return { deleted: true, id };
  });
}

export function markNotificationsRead(userId, id = null) {
  return mutateState(userId, (state) => {
    if (id) {
      const item = state.notifications.find((notification) => notification.id === id);
      if (item) item.read = true;
    } else {
      for (const item of state.notifications) item.read = true;
    }
    return {
      unreadCount: state.notifications.filter((item) => !item.read).length,
    };
  });
}
