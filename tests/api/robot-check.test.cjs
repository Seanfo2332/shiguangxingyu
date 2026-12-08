// node --test "tests/api/*.test.cjs"
const test = require('node:test');
const assert = require('node:assert/strict');
const { robotCheckSettings, passedRobotCheck } = require('../../api/_lib/robot-check.js');
const sessionApi = require('../../api/admin/session.js');
const { createRateLimiter } = require('../../api/_lib/session.js');

const PASSWORD = 'correct horse battery';
const KEYS = { RECAPTCHA_SITE_KEY: 'public-site-key', RECAPTCHA_SECRET_KEY: 'private-secret-key' };
const ENV = { ADMIN_PASSWORD: PASSWORD, SESSION_SECRET: 'a-long-random-test-secret-0123456789', ...KEYS };

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('the check is off with no keys, and refuses to guess with only one', () => {
  assert.equal(robotCheckSettings({}), null);
  assert.deepEqual(robotCheckSettings(KEYS), { siteKey: 'public-site-key', secretKey: 'private-secret-key' });
  assert.equal(robotCheckSettings({ RECAPTCHA_SITE_KEY: 'a' }), 'incomplete');
  assert.equal(robotCheckSettings({ RECAPTCHA_SECRET_KEY: 'b' }), 'incomplete');
});

test('Google is asked about the token, and only a plain yes passes', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, method: options.method, body: Object.fromEntries(options.body) });
    return reply({ success: true });
  };
  assert.equal(await passedRobotCheck({ token: 'tok', secret: 's', address: '203.0.113.9', fetchImpl }), true);
  assert.deepEqual(calls, [{
    url: 'https://www.google.com/recaptcha/api/siteverify',
    method: 'POST',
    body: { secret: 's', response: 'tok', remoteip: '203.0.113.9' },
  }]);
  for (const body of [{ success: false }, { success: 'true' }, {}]) {
    assert.equal(await passedRobotCheck({ token: 'tok', secret: 's', fetchImpl: async () => reply(body) }), false);
  }
});

test('a missing or absurd token is refused without asking anyone', async () => {
  const fetchImpl = async () => { throw new Error('should not be called'); };
  for (const token of [undefined, '', 42, 'x'.repeat(8001)]) {
    assert.equal(await passedRobotCheck({ token, secret: 's', fetchImpl }), false);
  }
});

test('a long pass is sent on, because Google publishes no limit', async () => {
  const fetchImpl = async () => reply({ success: true });
  assert.equal(await passedRobotCheck({ token: 'x'.repeat(4000), secret: 's', fetchImpl }), true);
});

test('trouble reaching Google is an error, not a pass', async () => {
  await assert.rejects(passedRobotCheck({ token: 'tok', secret: 's', fetchImpl: async () => reply({ success: true }, 500) }));
  await assert.rejects(passedRobotCheck({ token: 'tok', secret: 's', fetchImpl: async () => { throw new Error('offline'); } }));
});

// Some refusals may come with an error status.
test('a bad or used pass is a plain no, whatever the status', async () => {
  for (const [codes, status] of [[['invalid-input-response'], 200], [['invalid-input-response'], 400], [['timeout-or-duplicate'], 400]]) {
    const fetchImpl = async () => reply({ success: false, 'error-codes': codes }, status);
    assert.equal(await passedRobotCheck({ token: 'tok', secret: 's', fetchImpl }), false);
  }
});

test('a wrong secret key is reported as a fault, naming it', async () => {
  for (const status of [200, 400]) {
    const fetchImpl = async () => reply({ success: false, 'error-codes': ['invalid-input-secret'] }, status);
    await assert.rejects(passedRobotCheck({ token: 'tok', secret: 's', fetchImpl }), /invalid-input-secret/);
  }
});

const handlerWith = (extra = {}, env = ENV) => sessionApi.createHandler({
  env, now: () => 1_000_000, sleep: async () => {}, log: () => {},
  robotCheck: async ({ token }) => token === 'human',
  ...extra,
});

async function call(handler, method, body) {
  const res = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; },
  };
  await handler({ method, body, headers: { origin: 'https://site.test', host: 'site.test' }, socket: {} }, res);
  return res;
}

test('the sign-in page is given the public key, never the secret one', async () => {
  const res = await call(handlerWith(), 'GET');
  assert.deepEqual(res.body, { authenticated: false, robotCheckSiteKey: 'public-site-key' });
  assert.equal(JSON.stringify(res.body).includes('private-secret-key'), false);
});

test('a person who passes the check and knows the password signs in', async () => {
  const res = await call(handlerWith(), 'POST', { password: PASSWORD, robotToken: 'human' });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Set-Cookie'], /^admin_session=/);
});

test('without passing the check, even the right password gets nowhere', async () => {
  for (const body of [{ password: PASSWORD }, { password: PASSWORD, robotToken: 'bot' }]) {
    const res = await call(handlerWith(), 'POST', body);
    assert.equal(res.statusCode, 400);
    assert.equal(res.headers['Set-Cookie'], undefined);
    assert.match(res.body.error, /人机验证/);
  }
});

test('a program without a pass cannot use up the owner\'s password tries', async () => {
  const handler = handlerWith({ limiter: createRateLimiter({ maxFailures: 2, windowMs: 60_000 }) });
  for (let attempt = 0; attempt < 5; attempt += 1) await call(handler, 'POST', { password: 'guess' });
  assert.equal((await call(handler, 'POST', { password: PASSWORD, robotToken: 'human' })).statusCode, 200);
});

test('a locked-out address is turned away before Google is asked', async () => {
  let asked = 0;
  const handler = handlerWith({
    limiter: createRateLimiter({ maxFailures: 1, windowMs: 60_000 }),
    robotCheck: async () => { asked += 1; return true; },
  });
  await call(handler, 'POST', { password: 'wrong', robotToken: 'human' });
  assert.equal((await call(handler, 'POST', { password: PASSWORD, robotToken: 'human' })).statusCode, 429);
  assert.equal(asked, 1);
});

test('if the check cannot be done, nobody is let in', async () => {
  const handler = handlerWith({ robotCheck: async () => { throw new Error('offline'); } });
  const original = console.error;
  const logged = [];
  console.error = (line) => logged.push(line);
  try {
    const res = await call(handler, 'POST', { password: PASSWORD, robotToken: 'human' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['Set-Cookie'], undefined);
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
});

test('only one of the two keys set refuses everyone rather than skipping the check', async () => {
  const handler = handlerWith({}, { ...ENV, RECAPTCHA_SECRET_KEY: '' });
  const res = await call(handler, 'POST', { password: PASSWORD, robotToken: 'human' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['Set-Cookie'], undefined);
});
