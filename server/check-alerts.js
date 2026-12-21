#!/usr/bin/env node
/**
 * One-shot alert check for cron or another scheduler.
 * Runs without the web server or a browser: `npm run check-alerts`
 */
import { runAlertCheck, getAlertCheckMeta } from './alerts.js';
import { getState, listUsers } from './state.js';

const users = listUsers();
const active = users.reduce(
  (sum, user) => sum + getState(user.id).alerts.filter((alert) => alert.active).length,
  0
);
console.log(`[check-alerts] ${new Date().toISOString()} - checking ${active} active alert(s) across ${users.length} user(s)...`);

try {
  const result = await runAlertCheck();
  if (result.skipped) {
    console.log('[check-alerts] Another check was already running. Skipped.');
  } else {
    console.log(`[check-alerts] Checked ${result.checked} alert(s). Triggered ${result.triggered.length}.`);
    for (const item of result.triggered) {
      console.log(`  - ${item.title}: ${item.body}`);
    }
    if (result.push && result.push.alerts > 0) {
      if (result.push.skipped) {
        console.log('[check-alerts] Web push skipped: no registered devices for the alert owners.');
      } else {
        console.log(
          `[check-alerts] Web push: sent ${result.push.sent}, failed ${result.push.failed}, removed ${result.push.removed}.`
        );
      }
    }
    for (const failure of result.failed) {
      console.warn(`  ! ${failure.symbol}: ${failure.error}`);
    }
  }
  const meta = getAlertCheckMeta();
  console.log(`[check-alerts] Last checked: ${meta.lastCheckedAt ? new Date(meta.lastCheckedAt).toISOString() : 'never'}`);
  process.exit(result.failed.length && !result.checked ? 1 : 0);
} catch (err) {
  console.error(`[check-alerts] Failed: ${err.message}`);
  process.exit(1);
}
