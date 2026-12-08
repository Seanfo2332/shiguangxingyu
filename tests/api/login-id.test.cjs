// node --test "tests/api/*.test.cjs"
const test = require('node:test');
const assert = require('node:assert/strict');
const sessionApi = require('../../api/admin/session.js');
const { createRateLimiter } = require('../../api/_lib/session.js');

const PASSWORD = 'correct horse battery';
const ENV = { ADMIN_USERNAME: 'EditorId', ADMIN_PASSWORD: PASSWORD, SESSION_SECRET: 'a-long-random-test-secret-0123456789' };

const handlerWith = (extra = {}, env = ENV) => sessionApi.createHandler({
  env, now: () => 1_000_000, sleep: async () => {}, log: () => {}, ...extra,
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

test('the sign-in page is told to ask for a login ID, but not what it is', async () => {
  const res = await call(handlerWith(), 'GET');
  assert.deepEqual(res.body, { authenticated: false, usernameRequired: true });
  assert.equal(JSON.stringify(res.body).toLowerCase().includes('editorid'), false);
});

test('the right login ID and password sign in; capitals and stray spaces do not matter', async () => {
  for (const username of ['EditorId', 'editorid', '  EDITORID ']) {
    const res = await call(handlerWith(), 'POST', { username, password: PASSWORD });
    assert.equal(res.statusCode, 200, username);
    assert.match(res.headers['Set-Cookie'], /^admin_session=/);
  }
});

test('a wrong or missing login ID gets the same answer as a wrong password', async () => {
  const answers = [];
  for (const body of [
    { username: 'someone', password: PASSWORD },
    { password: PASSWORD },
    { username: ['editorid'], password: PASSWORD },
    { username: 'editorid', password: 'wrong' },
  ]) {
    const res = await call(handlerWith(), 'POST', body);
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['Set-Cookie'], undefined);
    answers.push(res.body.error);
  }
  assert.deepEqual([...new Set(answers)], ['账号或密码不正确，请再试一次。']);
});

test('guessing login IDs counts against the same lock as guessing passwords', async () => {
  const handler = handlerWith({ limiter: createRateLimiter({ maxFailures: 2, windowMs: 60_000 }) });
  await call(handler, 'POST', { username: 'a', password: PASSWORD });
  await call(handler, 'POST', { username: 'b', password: PASSWORD });
  assert.equal((await call(handler, 'POST', { username: 'editorid', password: PASSWORD })).statusCode, 429);
});

test('with no login ID set, sign-in stays password only', async () => {
  const handler = handlerWith({}, { ...ENV, ADMIN_USERNAME: '' });
  assert.deepEqual((await call(handler, 'GET')).body, { authenticated: false });
  assert.equal((await call(handler, 'POST', { password: PASSWORD })).statusCode, 200);
});

test('with the authenticator code on, one message covers all three', async () => {
  const handler = handlerWith({}, { ...ENV, ADMIN_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' });
  const res = await call(handler, 'POST', { username: 'someone', password: PASSWORD, code: '000000' });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, '账号、密码或验证码不正确，请再试一次。');
});
