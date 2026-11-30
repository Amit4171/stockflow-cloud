// Background timer for payment/trial reminder emails.
// It ticks often and checks the wall clock instead of using one long
// setInterval, so a check missed while the machine slept still runs on wake.

const env = require('../config/env');
const { runReminders } = require('../billing/reminderService');

// Runs the reminder check on a timer inside the API process. Good enough for a
// single server; because every reminder is claimed through a unique key in
// EmailLog, running two servers side by side still sends each email once.

const state = { enabled: false, everyMinutes: env.reminderEveryMinutes, running: false, lastRunAt: null, lastResult: null, lastError: null, nextRunAt: null };
let timer = null;

async function runOnce() {
  if (state.running) return state.lastResult;
  state.running = true;
  try {
    const result = await runReminders();
    state.lastResult = { checked: result.checked, sent: result.sent, saved: result.saved, failed: result.failed };
    state.lastError = null;
    const total = result.emails.length;
    if (total && !env.isTest) console.log(`[reminders] ${total} email${total > 1 ? 's' : ''}: ${result.emails.map((e) => `${e.company} (${e.kind}, ${e.status})`).join(', ')}`);
    return result;
  } catch (err) {
    state.lastError = err.message;
    console.error('[reminders] run failed:', err.message);
    throw err;
  } finally {
    state.running = false;
    state.lastRunAt = new Date();
    if (state.enabled) state.nextRunAt = new Date(Date.now() + state.everyMinutes * 60000);
  }
}

// Looks at the wall clock once a minute instead of trusting one long timer.
// A long setInterval drifts or simply waits out the hour again after the
// machine sleeps (a laptop lid, a paused VM); this way a missed check runs
// as soon as the server is awake.
const CHECK_EVERY_MS = 60000;

function start({ firstRunAfterMs = 15000 } = {}) {
  if (timer) return;
  state.enabled = true;
  // A short delay on boot so a fresh start isn't slowed down by email.
  state.nextRunAt = new Date(Date.now() + firstRunAfterMs);
  const tick = () => {
    if (state.running || Date.now() < state.nextRunAt.getTime()) return;
    runOnce().catch(() => {});
  };
  setTimeout(tick, firstRunAfterMs + 50).unref();
  timer = setInterval(tick, Math.min(CHECK_EVERY_MS, state.everyMinutes * 60000));
  timer.unref();
}

function stop() {
  clearInterval(timer);
  timer = null;
  state.enabled = false;
  state.nextRunAt = null;
}

const status = () => ({ ...state });

module.exports = { start, stop, runOnce, status };
