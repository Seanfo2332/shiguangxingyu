// node --test "tests/api/*.test.cjs"
// Where this website keeps its article files, and what the admin does when it cannot see them.
const test = require('node:test');
const assert = require('node:assert/strict');
const site = require('../../api/_lib/site.js');
const articles = require('../../api/_lib/articles.js');
const { createGithubClient, GithubError } = require('../../api/_lib/github.js');
const { githubFromEnv } = require('../../api/_lib/config.js');

const respond = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function recorder(answer) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const call = { method: options.method || 'GET', url: String(url), body: options.body ? JSON.parse(options.body) : undefined };
    calls.push(call);
    return answer(call);
  };
  return { calls, fetchImpl };
}

const commitAnswers = ({ method, url }) => {
  if (url.endsWith('/git/blobs')) return respond(201, { sha: 'blob' });
  if (url.includes('/git/ref/heads/')) return respond(200, { object: { sha: 'head' } });
  if (url.endsWith('/git/commits/head')) return respond(200, { tree: { sha: 'tree' } });
  if (url.endsWith('/git/trees') || url.endsWith('/git/commits')) return respond(201, { sha: 'new' });
  return method === 'PATCH' ? respond(200) : respond(404);
};

const client = (fetchImpl, extra = {}) => createGithubClient({ token: 't', repo: 'o/r', branch: 'main', fetchImpl, ...extra });

test('a website inside a sub-folder is read and written there', async () => {
  const { calls, fetchImpl } = recorder((call) => (call.url.includes('/contents/') ? respond(200, []) : commitAnswers(call)));
  const github = client(fetchImpl, { directory: 'web/', images: 'public/images/insights' });

  await github.listRecords();
  await github.commit({ message: 'm', upserts: [{ path: 'content/insights/a.json', content: '{}' }, { path: 'public/images/insights/a.webp', content: 'x' }], deletes: [] });

  assert.match(calls[0].url, /\/contents\/web\/content\/insights\?ref=main$/);
  const tree = calls.find((call) => call.url.endsWith('/git/trees')).body.tree;
  assert.deepEqual(tree.map((entry) => entry.path), ['web/content/insights/a.json', 'web/public/images/insights/a.webp']);
});

test('only the article and photo folders can be written, wherever the website lives', async () => {
  const github = client(recorder(commitAnswers).fetchImpl, { directory: 'web/', images: 'public/images/insights' });
  for (const path of ['web/content/insights/a.json', 'images/insights/a.webp', 'vercel.json', 'api/_lib/site.js', 'content/insights/../../vercel.json']) {
    await assert.rejects(github.commit({ message: 'm', upserts: [{ path, content: 'x' }], deletes: [] }), /Refusing to write/, path);
  }
});

test('an empty list is not shown when the key cannot even see the repository', async () => {
  const { fetchImpl } = recorder(() => respond(404, { message: 'Not Found' }));
  await assert.rejects(client(fetchImpl).listRecords(), (error) => error instanceof GithubError && error.status === 404);
});

test('this website is saved to its own repository and branch', async () => {
  const seen = [];
  const original = global.fetch;
  global.fetch = async (url) => { seen.push(String(url)); return respond(200, []); };
  try {
    await githubFromEnv({ GITHUB_TOKEN: 't' }).listRecords();
  } finally {
    global.fetch = original;
  }
  assert.equal(seen[0], `https://api.github.com/repos/${site.repository}/contents/${site.projectDirectory}content/insights?ref=${site.branch}`);
});

test('a new photo is stored in this website’s photo folder and shown from /images/insights', () => {
  const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
  const input = { title: 'T', content: 'Body.', summary: '', metaTitle: '', metaDescription: '', slug: 'a-b', photo: { ext: 'webp', full: WEBP, small: WEBP, width: 10, height: 10 } };

  const plan = articles.planCreate({ input, existingSlugs: new Set() });

  assert.equal(plan.record.image.src, '/images/insights/a-b.webp');
  assert.deepEqual(plan.upserts.map((file) => file.path), ['content/insights/a-b.json', `${site.imageDirectory}/a-b.webp`, `${site.imageDirectory}/a-b-640.webp`]);
});

test('the summary preview of a long paragraph', () => {
  const { characters, wholeWords } = site.summaryPreview;
  const preview = articles.deriveSummary('word '.repeat(characters));
  assert.ok(preview.endsWith('…'));
  assert.ok(preview.length <= characters + 1);
  if (wholeWords) assert.match(preview, /(^| )word…$/);
});

test('two articles published the same day show the later one first, and editing does not move them', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { build } = require('../../scripts/build-insights.js');
  const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
  const input = (slug) => ({ title: slug, content: 'Body.', summary: '', metaTitle: '', metaDescription: '', slug, photo: { ext: 'webp', full: WEBP, small: WEBP, width: 10, height: 10 } });
  const publish = (slug, time) => articles.planCreate({ input: input(slug), existingSlugs: new Set(), now: new Date(time) }).record;
  const first = publish('a-first', '2026-05-01T01:00:00Z');
  const later = publish('z-later', '2026-05-01T03:00:00Z');
  const edited = articles.planUpdate({ input: input('a-first'), existing: first, now: new Date('2026-05-01T05:00:00Z') }).record;

  assert.deepEqual([edited, later].sort(articles.newestFirst).map((record) => record.slug), ['z-later', 'a-first']);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'order-'));
  fs.mkdirSync(path.join(root, 'content', 'insights'), { recursive: true });
  for (const record of [edited, later]) fs.writeFileSync(path.join(root, 'content', 'insights', `${record.slug}.json`), JSON.stringify(record));
  build(root);
  const written = fs.readFileSync(path.join(root, site.published.file), 'utf8');
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(written.indexOf('"slug":"z-later"') < written.indexOf('"slug":"a-first"'));
});

test('every article already stored on this website can be saved again unchanged', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const folder = path.resolve(__dirname, '..', '..', 'content', 'insights');
  const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.json')) : [];
  for (const name of files) {
    const record = articles.parseRecord(fs.readFileSync(path.join(folder, name), 'utf8'));
    assert.ok(record, name);
    assert.equal(`${record.slug}.json`, name);
    const { title, summary, metaTitle, metaDescription, body, slug } = record;
    const result = articles.validateInput({ title, summary, metaTitle, metaDescription, content: body, slug }, { requirePhoto: false });
    assert.equal(result.ok, true, `${name}: ${result.error}`);
    for (const webPath of [record.image.src, record.image.small]) {
      const stored = path.resolve(__dirname, '..', '..', site.imageDirectory, webPath.split('/').pop());
      assert.ok(fs.existsSync(stored), `${name}: missing ${stored}`);
    }
  }
});
