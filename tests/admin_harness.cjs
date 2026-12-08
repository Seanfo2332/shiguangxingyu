// A local stand-in for Vercel, for trying /admin by hand and for tests/verify_admin.cjs:
//   node tests/admin_harness.cjs 3200
// It serves a temporary copy of the website and runs the real /api/admin functions, but "GitHub" is that
// copy's own folder and the pages are rebuilt after every change. Nothing is sent to GitHub, Vercel or Anthropic.
// The "I'm not a robot" box needs Google's public test keys in RECAPTCHA_TEST_SITE_KEY / RECAPTCHA_TEST_SECRET_KEY.
// Sign-in details here are for this computer only; the code box accepts DEMO_CODE.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseRecord } = require('../api/_lib/articles.js');
const { decodeSecret, codeAt } = require('../api/_lib/totp.js');
const site = require('../api/_lib/site.js');

const DEMO_USERNAME = 'xingyu';
const DEMO_PASSWORD = 'local-demo-only';
const DEMO_CODE = '123456';
const DEMO_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const MAX_BODY_BYTES = 4.5 * 1024 * 1024;
const root = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2' };
const config = () => JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

// The same header and redirect rules Vercel applies in production, so pages are tried under their real settings.
function headersFor(pathname) {
  const applies = (source) => (source.endsWith('/(.*)') ? pathname.startsWith(source.slice(0, -'(.*)'.length)) : pathname === source);
  return (config().headers || []).filter((rule) => applies(rule.source)).flatMap((rule) => rule.headers);
}

function redirectFor(url) {
  const { cleanUrls, trailingSlash, redirects = [] } = config();
  const { pathname, search } = url;
  if (cleanUrls && pathname.endsWith('.html')) return `${pathname.replace(/(\/index)?\.html$/, '') || '/'}${search}`;
  if (trailingSlash === false && pathname.length > 1 && pathname.endsWith('/')) return `${pathname.slice(0, -1)}${search}`;
  const rule = redirects.find((item) => new RegExp(`^${item.source}$`).test(pathname));
  return rule ? rule.destination : null;
}

const rebuild = (folder) => execFileSync(process.execPath, ['scripts/build-insights.js'], { cwd: folder, stdio: 'pipe' });

function folderBackedGithub(folder) {
  const stored = (file) => path.join(folder, file);
  return {
    async listRecords() {
      const directory = stored('content/insights');
      if (!fs.existsSync(directory)) return [];
      return fs.readdirSync(directory).filter((name) => name.endsWith('.json'))
        .map((name) => parseRecord(fs.readFileSync(path.join(directory, name), 'utf8'))).filter(Boolean);
    },
    async commit({ message, upserts, deletes }) {
      for (const file of upserts) {
        fs.mkdirSync(path.dirname(stored(file.path)), { recursive: true });
        fs.writeFileSync(stored(file.path), file.content);
      }
      for (const file of deletes) fs.rmSync(stored(file), { force: true });
      fs.appendFileSync(stored('commits.log'), `${message}\n`);
      rebuild(folder);
      return 'local';
    },
  };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error('too large')); request.destroy(); } else chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function copyOfProject() {
  const skip = new Set(['.git', 'node_modules', '.vercel']);
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-demo-'));
  fs.cpSync(root, copy, { recursive: true, filter: (file) => !skip.has(path.basename(file)) });
  rebuild(copy);
  return copy;
}

function adminHandlers(folder, env) {
  const makeGithub = () => folderBackedGithub(folder);
  const session = () => require('../api/admin/session.js').createHandler({ env });
  let signIn = session();
  return {
    session: (request, response) => {
      // The demo code stands for whatever an authenticator app would show right now.
      if (request.method === 'POST' && request.body && request.body.code === DEMO_CODE) {
        signIn = session();
        request.body = { ...request.body, code: codeAt(decodeSecret(DEMO_SECRET), Math.floor(Date.now() / 30000)) };
      }
      return signIn(request, response);
    },
    articles: require('../api/admin/articles.js').createHandler({ env, makeGithub }),
    suggest: require('../api/admin/suggest.js').createHandler({ env, makeGithub }),
  };
}

async function runFunction(handler, url, request, response) {
  try {
    const raw = request.method === 'GET' || request.method === 'DELETE' ? '' : await readBody(request);
    request.query = Object.fromEntries(url.searchParams);
    request.body = raw ? JSON.parse(raw) : undefined;
  } catch {
    response.statusCode = 400;
    return response.end();
  }
  response.status = (code) => { response.statusCode = code; return response; };
  response.json = (payload) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(payload)); return response; };
  return handler(request, response);
}

function serveFile(folder, pathname, response) {
  const wanted = path.join(folder, decodeURIComponent(pathname));
  const choices = [wanted, path.join(wanted, 'index.html'), ...(config().cleanUrls ? [`${wanted}.html`] : [])];
  const file = choices.find((name) => name.startsWith(folder) && fs.existsSync(name) && fs.statSync(name).isFile());
  if (!file) { response.statusCode = 404; return response.end('not found'); }
  response.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  response.setHeader('Cache-Control', response.getHeader('Cache-Control') || 'no-store');
  return response.end(fs.readFileSync(file));
}

function start({ port = 0, env: extra = {} } = {}) {
  const folder = copyOfProject();
  const env = {
    ADMIN_USERNAME: DEMO_USERNAME, ADMIN_PASSWORD: DEMO_PASSWORD, ADMIN_TOTP_SECRET: DEMO_SECRET,
    SESSION_SECRET: 'harness-secret-0123456789abcdef', GITHUB_TOKEN: 'harness-token',
    RECAPTCHA_SITE_KEY: process.env.RECAPTCHA_TEST_SITE_KEY, RECAPTCHA_SECRET_KEY: process.env.RECAPTCHA_TEST_SECRET_KEY,
    ...extra,
  };
  const handlers = adminHandlers(folder, env);
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const moved = redirectFor(url);
    if (moved) { response.writeHead(307, { Location: moved }); return response.end(); }
    for (const { key, value } of headersFor(url.pathname)) response.setHeader(key, value);
    if (!url.pathname.startsWith('/api/admin/')) return serveFile(folder, url.pathname, response);
    const handler = handlers[url.pathname.split('/').pop()];
    if (!handler) { response.statusCode = 404; return response.end(); }
    return runFunction(handler, url, request, response);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    folder, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)),
  })));
}

module.exports = { start, DEMO_USERNAME, DEMO_PASSWORD, DEMO_CODE, site };

if (require.main === module) {
  start({ port: Number(process.argv[2]) || 3200 }).then(({ url, folder }) => {
    process.stdout.write(`Admin (local copy): ${url}/admin\nUsername: ${DEMO_USERNAME}\nPassword: ${DEMO_PASSWORD}\nCode: ${DEMO_CODE}\nFiles are written to: ${folder}\n`);
  });
}
