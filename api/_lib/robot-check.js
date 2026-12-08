'use strict';
// "I'm not a robot": Google reCAPTCHA (the tick box). The sign-in page gets a one-time pass from Google,
// and this asks Google whether that pass is genuine before the password is even looked at.
const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';
const TIMEOUT_MS = 5000;
// Google publishes no limit on a pass's length, so this is only a generous guard.
const MAX_TOKEN_LENGTH = 8000;
// Refusals that are about the visitor's pass. Anything else (such as a wrong secret key) is our fault.
const PASS_ERRORS = ['invalid-input-response', 'timeout-or-duplicate', 'missing-input-response'];

// null: not switched on. 'incomplete': only one of the two keys is set, which must refuse everyone
// rather than quietly skip the check.
function robotCheckSettings(env) {
  const siteKey = env.RECAPTCHA_SITE_KEY;
  const secretKey = env.RECAPTCHA_SECRET_KEY;
  if (!siteKey && !secretKey) return null;
  return siteKey && secretKey ? { siteKey, secretKey } : 'incomplete';
}

// True only if Google says yes. Throws when it cannot be asked, so a failure is never a pass.
async function passedRobotCheck({ token, secret, address, fetchImpl = fetch }) {
  if (typeof token !== 'string' || token === '' || token.length > MAX_TOKEN_LENGTH) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (address && address !== 'unknown') body.set('remoteip', address);
  const response = await fetchImpl(VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  // Some refusals may come with an error status, so the reply is read either way.
  const result = await response.json().catch(() => ({}));
  const errors = Array.isArray(result['error-codes']) ? result['error-codes'] : [];
  const refusedPass = errors.length > 0 && errors.every((code) => PASS_ERRORS.includes(code));
  if (refusedPass && response.status < 500) return false;
  if (response.ok && errors.length === 0) return result.success === true;
  throw new Error(`the robot check answered ${response.status} ${errors.join(', ')}`.trim());
}

module.exports = { robotCheckSettings, passedRobotCheck };
