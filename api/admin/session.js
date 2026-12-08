'use strict';
// GET  /api/admin/session  -> { authenticated, usernameRequired?, codeRequired?, robotCheckSiteKey? }
// POST /api/admin/session  { username?, password, code?, robotToken? } -> signs in (sets the session cookie)
// Layers, each switched on by its environment variables: a login ID (ADMIN_USERNAME), the "I'm not a robot" check
// (RECAPTCHA_SITE_KEY + RECAPTCHA_SECRET_KEY) and the authenticator-app code (ADMIN_TOTP_SECRET).
// DELETE /api/admin/session -> signs out
const {
  SESSION_TTL_MS, isUsableSecret, createSessionToken, passwordMatches, buildCookie, clearCookie, isAuthenticated, signingSecret, isSameOrigin, createRateLimiter,
} = require('../_lib/session.js');
const { NOT_SET_UP, WRONG_ORIGIN, sendJson, clientAddress, logFailure, wait } = require('../_lib/http.js');
const { robotCheckSettings, passedRobotCheck } = require('../_lib/robot-check.js');
const { decodeSecret, matchingStep } = require('../_lib/totp.js');

const MAX_FAILED_LOGINS = 8;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const FAILED_LOGIN_DELAY_MS = 800;
// Counted only when the password was right, and for all addresses together.
const MAX_WRONG_CODES = 10;

// A login ID is not case sensitive, and a stray space from a phone keyboard does not matter.
const asLoginId = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

function wrongLogin(hasId, hasCode) {
  if (hasId) return hasCode ? '账号、密码或验证码不正确，请再试一次。' : '账号或密码不正确，请再试一次。';
  return hasCode ? '密码或验证码不正确，请再试一次。' : '密码不正确，请再试一次。';
}

function createHandler({
  env = process.env, now = Date.now, sleep = wait,
  limiter = createRateLimiter({ maxFailures: MAX_FAILED_LOGINS, windowMs: LOCKOUT_WINDOW_MS }),
  codeLimiter = createRateLimiter({ maxFailures: MAX_WRONG_CODES, windowMs: LOCKOUT_WINDOW_MS }),
  log = console.warn,
  robotCheck = passedRobotCheck,
} = {}) {
  // A code works once. Best effort, like the limiter: each serverless instance remembers its own.
  let lastUsedStep = -1;
  return async function handler(req, res) {
    if (req.method === 'GET') {
      const usernameRequired = env.ADMIN_USERNAME ? { usernameRequired: true } : {};
      const codeRequired = env.ADMIN_TOTP_SECRET ? { codeRequired: true } : {};
      const robot = robotCheckSettings(env);
      const robotCheckKey = robot && robot !== 'incomplete' ? { robotCheckSiteKey: robot.siteKey } : {};
      const asked = { ...usernameRequired, ...codeRequired, ...robotCheckKey };
      return sendJson(res, 200, { authenticated: isAuthenticated(req, env, now()), ...asked });
    }
    if (req.method !== 'POST' && req.method !== 'DELETE') {
      res.setHeader('Allow', 'GET, POST, DELETE');
      return sendJson(res, 405, { error: '不支持这种请求。' });
    }
    if (!isSameOrigin(req)) return sendJson(res, 403, { error: WRONG_ORIGIN });
    if (req.method === 'DELETE') {
      res.setHeader('Set-Cookie', clearCookie());
      return sendJson(res, 200, { ok: true });
    }
    if (!env.ADMIN_PASSWORD || !isUsableSecret(env.SESSION_SECRET)) return sendJson(res, 503, { error: NOT_SET_UP });
    // A secret that is set but unreadable must not quietly switch the code off.
    const totpSecret = env.ADMIN_TOTP_SECRET ? decodeSecret(env.ADMIN_TOTP_SECRET) : null;
    if (env.ADMIN_TOTP_SECRET && !totpSecret) return sendJson(res, 503, { error: NOT_SET_UP });
    const robot = robotCheckSettings(env);
    if (robot === 'incomplete') return sendJson(res, 503, { error: NOT_SET_UP });

    const address = clientAddress(req);
    if (limiter.isBlocked(address, now())) return sendJson(res, 429, { error: '尝试次数太多，请 15 分钟后再试。' });
    // Before the password: a program that cannot pass learns nothing and uses up nobody's tries.
    if (robot) {
      let passed;
      try {
        passed = await robotCheck({ token: req.body && req.body.robotToken, secret: robot.secretKey, address });
      } catch (error) {
        logFailure('robot check', error, env);
        return sendJson(res, 503, { error: '暂时无法完成人机验证，请稍后再试。' });
      }
      if (!passed) return sendJson(res, 400, { error: '人机验证没有通过，请再试一次；如果看不到验证框，请刷新页面。' });
    }
    // Both are always compared, so the time taken does not say which one was wrong.
    const idMatches = passwordMatches(asLoginId(req.body && req.body.username), asLoginId(env.ADMIN_USERNAME));
    const secretMatches = passwordMatches(req.body && req.body.password, env.ADMIN_PASSWORD);
    const passwordOk = secretMatches && (!env.ADMIN_USERNAME || idMatches);
    // While codes are locked the answer stays the ordinary failure, so it does not confirm the password.
    const codesLocked = codeLimiter.isBlocked('code', now());
    const step = passwordOk && totpSecret && !codesLocked ? matchingStep(req.body.code, totpSecret, now(), lastUsedStep) : null;
    if (!passwordOk || (totpSecret && step === null)) {
      if (passwordOk && req.body.code) {
        codeLimiter.recordFailure('code', now());
        log('[admin] Right password, wrong authenticator code. If this was not you, change ADMIN_PASSWORD.');
      }
      limiter.recordFailure(address, now());
      await sleep(FAILED_LOGIN_DELAY_MS);
      // One message for everything, so a guesser cannot learn which part was right.
      return sendJson(res, 401, { error: wrongLogin(Boolean(env.ADMIN_USERNAME), Boolean(totpSecret)) });
    }
    if (step !== null) lastUsedStep = step;
    limiter.reset(address);
    res.setHeader('Set-Cookie', buildCookie(createSessionToken(signingSecret(env), now()), SESSION_TTL_MS / 1000));
    return sendJson(res, 200, { ok: true });
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;
