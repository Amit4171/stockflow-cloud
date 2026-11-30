// A small log: to the console and to bridge.log next to the config, rolled
// over at 5 MB (one old file kept) so a PC left running for months doesn't
// fill its disk.

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;

function createLogger({ dir, quiet = false } = {}) {
  const file = dir ? path.join(dir, 'bridge.log') : null;
  function write(level, message) {
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`;
    if (!quiet) (level === 'error' ? console.error : console.log)(line);
    if (!file) return;
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, `${line}\n`);
    } catch {
      // Logging must never stop the bridge.
    }
  }
  return {
    file,
    info: (m) => write('info', m),
    warn: (m) => write('warn', m),
    error: (m) => write('error', m),
  };
}

module.exports = { createLogger };
