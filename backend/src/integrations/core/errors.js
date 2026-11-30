// The error connectors throw when a provider call fails. The sync engine and
// the job queue read its flags:
//
//   retryable  try again later (network, timeouts, 429, provider 5xx)
//   auth       credentials refused - mark the connection "error" and stop
//              retrying until someone saves new credentials
//   permanent  (= !retryable) the job queue marks the job dead at once
//
// The HTTP status shown to a person pressing a button is 502: the problem is
// on the provider's side of the conversation, not in their request.

const AppError = require('../../utils/AppError');

class IntegrationError extends AppError {
  constructor(message, { code = 'INTEGRATION_ERROR', retryable = false, auth = false, status, retryAfterMs, details } = {}) {
    super(502, message, code, details);
    this.name = 'IntegrationError';
    this.retryable = Boolean(retryable) && !auth;
    this.auth = Boolean(auth);
    this.permanent = !this.retryable;
    this.providerStatus = status;
    this.retryAfterMs = retryAfterMs;
  }
}

module.exports = { IntegrationError };
