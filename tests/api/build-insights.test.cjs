// The public pages read one generated file. It is built from content/insights/*.json at every deployment.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { toPublicArticle, build } = require('../../scripts/build-insights.js');
const site = require('../../api/_lib/site.js');

const record = (changes = {}) => ({
  slug: 'first-one', title: '标题', summary: '摘要', metaTitle: '搜索标题', metaDescription: '搜索描述',
  body: '开头一段。\n## 大标题\n### 小标题\n正文一段。\n- 要点一\n- 要点二',
  image: { src: '/images/insights/first-one.webp', small: '/images/insights/first-one-640.webp', width: 1200, height: 800, alt: '说明' },
  published: '2026-11-03', modified: '2026-11-04', ...changes,
});

test('turns the editor marks into the shape the article page draws', () => {
  const article = toPublicArticle(record());

  assert.deepEqual(article.sections, [
    { heading: '', paragraphs: ['开头一段。'] },
    { heading: '大标题', paragraphs: ['### 小标题', '正文一段。', '• 要点一', '• 要点二'] },
  ]);
  assert.deepEqual(article.body, []);
  assert.equal(article.date, '2026.11.03');
  assert.equal(article.excerpt, '摘要');
  assert.equal(article.imageUrl, '/images/insights/first-one.webp');
});

test('an article with no big heading is a plain list of paragraphs', () => {
  const article = toPublicArticle(record({ body: '一段。\n\n两段。' }));

  assert.deepEqual(article.body, ['一段。', '两段。']);
  assert.deepEqual(article.sections, []);
});

test('passes the lead paragraph, questions, table and source through', () => {
  const article = toPublicArticle(record({
    standfirst: '导语', faq: [{ question: '问', answer: '答' }], table: { headers: ['a'], rows: [['b']] },
    source: { url: 'https://example.com/x', name: '媒体' },
  }));

  assert.equal(article.standfirst, '导语');
  assert.deepEqual(article.faqItems, [{ question: '问', answer: '答' }]);
  assert.deepEqual(article.table, { headers: ['a'], rows: [['b']] });
  assert.equal(article.sourceUrl, 'https://example.com/x');
  assert.equal(article.sourceName, '媒体');
});

test('drops a source address that is not an ordinary web address', () => {
  const article = toPublicArticle(record({ source: { url: 'javascript:alert(1)', name: '媒体' } }));

  assert.equal(article.sourceUrl, null);
});

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcn-build-'));
  fs.mkdirSync(path.join(root, 'content', 'insights'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(root, site.published.file)), { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, 'content', 'insights', name), text);
  return root;
}

const published = (root) => {
  const written = fs.readFileSync(path.join(root, site.published.file), 'utf8');
  if (!site.published.global) return JSON.parse(written);
  const sandbox = { window: {} };
  vm.runInNewContext(written, sandbox);
  return JSON.parse(JSON.stringify(sandbox.window[site.published.global]));
};

test('writes every stored article, newest first', () => {
  const root = project({
    'older.json': JSON.stringify(record({ slug: 'older', published: '2026-09-01' })),
    'newer.json': JSON.stringify(record({ slug: 'newer', published: '2026-10-01' })),
  });

  assert.equal(build(root), 2);
  assert.deepEqual(published(root).map((article) => article.slug), ['newer', 'older']);
});

test('writes an empty list when nothing is stored yet', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcn-build-'));
  fs.mkdirSync(path.dirname(path.join(root, site.published.file)), { recursive: true });

  assert.equal(build(root), 0);
  assert.deepEqual(published(root), []);
});

test('stops the deployment on a damaged article file instead of leaving it out', () => {
  const root = project({ 'broken.json': '{ not json' });

  assert.throws(() => build(root), /broken\.json/);
});
