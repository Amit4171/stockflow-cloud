// Application logger. JSON lines in production (easy to search in Render /
// any log service), readable text locally. Never pass secrets, tokens or
// full request bodies to it.

const env = require('../config/env');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[env.logLevel] ?? LEVELS.info;

function write(level, message, fields = {}) {
  if (env.isTest && level !== 'error') return;
  if (LEVELS[level] < threshold) return;
  if (env.isProduction) {
    const line = { time: new Date().toISOString(), level, message, ...fields };
    if (fields.err instanceof Error) line.err = { message: fields.err.message, stack: fields.err.stack };
    (level === 'error' ? process.stderr : process.stdout).write(`${JSON.stringify(line)}\n`);
  } else {
    const extra = Object.keys(fields).length ? fields : '';
    (level === 'error' ? console.error : console.log)(`[${level}] ${message}`, extra);
  }
}

module.exports = {
  debug: (m, f) => write('debug', m, f),
  info: (m, f) => write('info', m, f),
  warn: (m, f) => write('warn', m, f),
  error: (m, f) => write('error', m, f),
};
