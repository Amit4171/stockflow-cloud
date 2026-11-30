// Keeps the bridge token out of plain text where the OS allows it.
//
// Windows: Data Protection API (DPAPI) through PowerShell, bound to this
// machine (LocalMachine scope), so a copied config file is useless on
// another PC. No extra software needed - PowerShell ships with Windows.
// Elsewhere (Linux/macOS, used for development and tests): stored in the
// config file, which is written readable by the owner only.

const { spawnSync } = require('child_process');

const isWindows = process.platform === 'win32';

function powershell(script, input) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  if (r.status !== 0) throw new Error(`Windows could not protect the token: ${(r.stderr || r.error?.message || '').trim()}`);
  return r.stdout.trim();
}

const PROTECT = "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); $b=[Text.Encoding]::UTF8.GetBytes($t); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'LocalMachine'))";
const UNPROTECT = "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); $b=[Convert]::FromBase64String($t.Trim()); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'LocalMachine'))";

function protect(secret) {
  if (isWindows) return { scheme: 'dpapi', value: powershell(PROTECT, secret) };
  return { scheme: 'plain', value: secret };
}

function unprotect(stored) {
  if (!stored) return null;
  if (stored.scheme === 'dpapi') return powershell(UNPROTECT, stored.value);
  return stored.value;
}

module.exports = { protect, unprotect, isWindows };
