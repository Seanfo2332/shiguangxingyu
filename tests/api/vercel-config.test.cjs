// node --test "tests/api/*.test.cjs"
// The settings in vercel.json decide what visitors can reach. The admin page is "/admin" and its files
// are under "/admin/".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const config = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'vercel.json'), 'utf8'));

// Only the two pattern forms used here: an exact address, or a literal prefix followed by "/(.*)".
function matches(source, address) {
  if (source.endsWith('/(.*)')) return address.startsWith(source.slice(0, -'(.*)'.length));
  assert.match(source, /^\/[a-z/-]+$/, `unsupported pattern: ${source}`);
  return address === source;
}
const headersFor = (address) => (config.headers || []).filter((rule) => matches(rule.source, address)).flatMap((rule) => rule.headers);
const header = (address, name) => (headersFor(address).find((item) => item.key === name) || {}).value;

test('the admin page and every file under it get the strict headers', () => {
  for (const address of ['/admin', '/admin/admin.js', '/admin/admin.css', '/admin/paste.js', '/admin/robot.js']) {
    for (const name of ['Content-Security-Policy', 'Cache-Control', 'X-Robots-Tag', 'Referrer-Policy', 'X-Content-Type-Options']) {
      assert.ok(header(address, name), `${address}: ${name}`);
    }
  }
});

test('every admin function address gets the no-store headers', () => {
  for (const address of ['/api/admin/session', '/api/admin/articles', '/api/admin/suggest']) {
    assert.equal(header(address, 'Cache-Control'), 'no-store', address);
  }
});

test('the policy forbids inline scripts and styles and framing', () => {
  const policy = header('/admin', 'Content-Security-Policy');
  const directive = (name) => policy.split(';').map((part) => part.trim().split(' ')).find(([key]) => key === name).slice(1);
  assert.deepEqual(directive('default-src'), ["'none'"]);
  assert.deepEqual(directive('script-src'), ["'self'", 'https://www.google.com/recaptcha/', 'https://www.gstatic.com/recaptcha/']);
  assert.deepEqual(directive('frame-src'), ['https://www.google.com/recaptcha/', 'https://recaptcha.google.com/recaptcha/']);
  assert.deepEqual(directive('connect-src'), ["'self'", 'https://www.google.com/recaptcha/']);
  assert.deepEqual(directive('style-src'), ["'self'"]);
  assert.deepEqual(directive('frame-ancestors'), ["'none'"]);
  assert.equal(policy.includes('*'), false);
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
});

test('the build settings the deployment depends on are present, and addresses keep their shape', () => {
  assert.equal(config.framework, null);
  assert.equal(config.buildCommand, 'node scripts/build-insights.js');
  assert.equal(config.outputDirectory, '.');
  // The website's own links end in .html, so addresses are served exactly as written.
  assert.equal(config.cleanUrls, undefined);
  assert.equal(config.trailingSlash, undefined);
});

test('/admin is this website’s own page, not a forward to another website', () => {
  for (const rule of config.redirects || []) {
    assert.ok(rule.destination.startsWith('/'), `redirect leaves the website: ${rule.destination}`);
    assert.notEqual(rule.source, '/admin');
  }
});

// Everything in the project folder is published as it is, including the server code. Redirects run before
// files, so they are what keeps it private. The patterns here are plain regular expressions.
const redirected = (address) => config.redirects.some((item) => new RegExp(`^${item.source}$`).test(address));

test('the server code and the build script cannot be downloaded', () => {
  for (const address of ['/api/_lib/session.js', '/api/_lib/site.js', '/api/admin/session.js', '/api/admin/articles.js', '/scripts/build-insights.js']) {
    assert.equal(redirected(address), true, address);
  }
});

test('the admin functions, admin files and public pages are not caught by that', () => {
  for (const address of ['/api/admin/session', '/api/admin/articles', '/api/admin/suggest', '/admin', '/admin/api.js', '/admin/admin.js',
    '/admin-news.js', '/news-published.js', '/news.html', '/news-article.html', '/images/insights/a.webp']) {
    assert.equal(redirected(address), false, address);
  }
});

test('tests, notes and the sign-in setup tool are not published', () => {
  const ignored = fs.readFileSync(path.resolve(__dirname, '..', '..', '.vercelignore'), 'utf8').split(/\r?\n/);
  for (const entry of ['tests/', 'docs/', 'scripts/setup_login_security.py', 'scripts/setup-login-security.cmd']) {
    assert.ok(ignored.includes(entry), entry);
  }
});
