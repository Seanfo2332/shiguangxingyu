// node --test tests/api/*.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeSecret, codeAt, matchingStep } = require('../../api/_lib/totp.js');
const sessionApi = require('../../api/admin/session.js');
const { createRateLimiter } = require('../../api/_lib/session.js');

// RFC 6238's test key, "12345678901234567890", written the way authenticator apps show it.
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const key = decodeSecret(SECRET);
const stepAt = (seconds) => Math.floor(seconds / 30);

test('codes match the published standard values', () => {
  assert.equal(key.toString('ascii'), '12345678901234567890');
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']]) {
    assert.equal(codeAt(key, stepAt(seconds)), code);
  }
});

test('the secret may be typed with spaces or small letters, but not anything else', () => {
  assert.deepEqual(decodeSecret('gezd gnbv gy3t qojq gezd gnbv gy3t qojq'), key);
  for (const bad of ['', 'short', 'GEZDGNBV', `${SECRET}!`, '0189'.repeat(8), undefined, null]) {
    assert.equal(decodeSecret(bad), null);
  }
});

test('a code is accepted a little early or late, but not later than that', () => {
  const now = 1111111109 * 1000;
  assert.equal(matchingStep('081804', key, now), stepAt(1111111109));
  assert.equal(matchingStep('081804', key, now + 30_000), stepAt(1111111109));
  assert.equal(matchingStep('081804', key, now - 30_000), stepAt(1111111109));
  assert.equal(matchingStep('081804', key, now + 90_000), null);
  for (const bad of ['000000', '81804', '0818040', 'abcdef', '', undefined, 81804]) {
    assert.equal(matchingStep(bad, key, now), null);
  }
});

const NOW = 1111111109 * 1000;
const PASSWORD = 'correct horse battery';
const ENV = { ADMIN_PASSWORD: PASSWORD, SESSION_SECRET: 'a-long-random-test-secret-0123456789', ADMIN_TOTP_SECRET: SECRET };

const handlerWith = (env = ENV, extra = {}) =>
  sessionApi.createHandler({ env, now: () => NOW, sleep: async () => {}, ...extra });

async function call(handler, method, body, headers = {}) {
  const res = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; },
  };
  await handler({ method, body, headers: { origin: 'https://site.test', host: 'site.test', ...headers }, socket: {} }, res);
  return res;
}

test('the sign-in page is told a code is needed', async () => {
  assert.deepEqual((await call(handlerWith(), 'GET')).body, { authenticated: false, codeRequired: true });
});

test('password and the right code sign in', async () => {
  const res = await call(handlerWith(), 'POST', { password: PASSWORD, code: '081804' });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Set-Cookie'], /^admin_session=.+HttpOnly/);
});

test('the password alone, a wrong code or a wrong password give no session', async () => {
  const handler = handlerWith();
  for (const body of [{ password: PASSWORD }, { password: PASSWORD, code: '000000' }, { password: 'nope', code: '081804' }, { code: '081804' }]) {
    const res = await call(handler, 'POST', body);
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['Set-Cookie'], undefined);
    assert.match(res.body.error, /密码或验证码不正确/);
  }
});

test('a code works only once', async () => {
  const handler = handlerWith();
  assert.equal((await call(handler, 'POST', { password: PASSWORD, code: '081804' })).statusCode, 200);
  assert.equal((await call(handler, 'POST', { password: PASSWORD, code: '081804' })).statusCode, 401);
});

test('guessing codes locks the address out', async () => {
  const handler = handlerWith(ENV, { limiter: createRateLimiter({ maxFailures: 2, windowMs: 60_000 }) });
  await call(handler, 'POST', { password: PASSWORD, code: '000000' });
  await call(handler, 'POST', { password: PASSWORD, code: '111111' });
  assert.equal((await call(handler, 'POST', { password: PASSWORD, code: '081804' })).statusCode, 429);
});

test('a secret that is set but unreadable refuses everyone rather than skipping the code', async () => {
  const res = await call(handlerWith({ ...ENV, ADMIN_TOTP_SECRET: 'not a secret!' }), 'POST', { password: PASSWORD });
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['Set-Cookie'], undefined);
});

test('switching the code on ends the sessions made without it', async () => {
  const before = await call(handlerWith({ ...ENV, ADMIN_TOTP_SECRET: undefined }), 'POST', { password: PASSWORD });
  const cookie = before.headers['Set-Cookie'].split(';')[0];
  assert.equal((await call(handlerWith(), 'GET', undefined, { cookie })).body.authenticated, false);
});

test('a session made with the code is recognised', async () => {
  const handler = handlerWith();
  const cookie = (await call(handler, 'POST', { password: PASSWORD, code: '081804' })).headers['Set-Cookie'].split(';')[0];
  assert.equal((await call(handler, 'GET', undefined, { cookie })).body.authenticated, true);
});

test('with the right password, codes can be guessed only a few times, from however many addresses', async () => {
  const warnings = [];
  const handler = handlerWith(ENV, { log: (line) => warnings.push(line) });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await call(handler, 'POST', { password: PASSWORD, code: '000000' }, { 'x-forwarded-for': `10.0.0.${attempt}` });
  }
  const res = await call(handler, 'POST', { password: PASSWORD, code: '081804' }, { 'x-forwarded-for': '10.9.9.9' });
  assert.equal(res.statusCode, 401);
  // The same answer as any failure: it must not tell a guesser that the password was right.
  assert.match(res.body.error, /密码或验证码不正确/);
  assert.equal(warnings.length >= 10, true);
  assert.equal(warnings.some((line) => line.includes(PASSWORD)), false);
});

test('strangers who do not know the password cannot lock the owner out', async () => {
  const handler = handlerWith(ENV, { log: () => {} });
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await call(handler, 'POST', { password: 'nope', code: '000000' }, { 'x-forwarded-for': `10.1.0.${attempt}` });
  }
  assert.equal((await call(handler, 'POST', { password: PASSWORD, code: '081804' })).statusCode, 200);
});
