// Reminder timer: runs on schedule and catches up after sleep.

jest.mock('../../backend/src/billing/reminderService', () => ({
  runReminders: jest.fn().mockResolvedValue({ checked: 0, sent: 0, saved: 0, failed: 0, emails: [] }),
}));

const { runReminders } = require('../../backend/src/billing/reminderService');
const job = require('../../backend/src/jobs/reminderJob');

const MIN = 60000;
const flush = () => Promise.resolve().then(() => Promise.resolve());

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-11-12T06:30:00Z') });
  runReminders.mockClear();
});
afterEach(() => {
  job.stop();
  jest.useRealTimers();
});

test('runs shortly after start, then once per interval', async () => {
  job.start({ firstRunAfterMs: 15000 });
  await jest.advanceTimersByTimeAsync(16000);
  expect(runReminders).toHaveBeenCalledTimes(1);

  await jest.advanceTimersByTimeAsync(30 * MIN);
  expect(runReminders).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(31 * MIN);
  expect(runReminders).toHaveBeenCalledTimes(2);
});

test('a check missed while the machine was asleep runs as soon as it wakes up', async () => {
  job.start({ firstRunAfterMs: 15000 });
  await jest.advanceTimersByTimeAsync(16000);
  expect(runReminders).toHaveBeenCalledTimes(1);

  // Asleep for 3 hours: the wall clock jumps, but no timers fired meanwhile.
  jest.setSystemTime(Date.now() + 3 * 60 * MIN);
  await jest.advanceTimersByTimeAsync(MIN);
  await flush();
  expect(runReminders).toHaveBeenCalledTimes(2); // one catch-up run, not three
  expect(job.status().nextRunAt.getTime()).toBeGreaterThan(Date.now() + 58 * MIN);
});
