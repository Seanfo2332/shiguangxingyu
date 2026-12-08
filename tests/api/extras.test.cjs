// Articles brought over from before carry a lead paragraph, a question list, sometimes a table and a source
// link. The editor does not show them, so saving an edit must keep them.
const test = require('node:test');
const assert = require('node:assert/strict');
const articles = require('../../api/_lib/articles.js');
const site = require('../../api/_lib/site.js');

const EXTRAS = {
  category: '产业观察',
  standfirst: '一段导语。',
  faq: [{ question: '问题？', answer: '回答。' }],
  table: { headers: ['项目', '数值'], rows: [['甲', '1']] },
  source: { url: 'https://example.com/report', name: '示例媒体' },
};

const existing = {
  slug: 'older-article', title: '旧标题', summary: '旧摘要', metaTitle: '旧', metaDescription: '旧', body: '正文。',
  image: { src: '/images/insights/older-article.webp', small: '/images/insights/older-article-640.webp', width: 1200, height: 800, alt: '旧标题' },
  published: '2026-11-03', modified: '2026-11-03', ...EXTRAS,
};

const input = { title: '新标题', content: '新的正文。', summary: '', metaTitle: '', metaDescription: '', slug: 'older-article', photo: null };

test('editing keeps the extras the editor does not show, the address and the first date', () => {
  const { record } = articles.planUpdate({ input, existing, now: new Date('2026-12-08T04:00:00Z') });

  for (const [key, value] of Object.entries(EXTRAS)) assert.deepEqual(record[key], value, key);
  assert.equal(record.title, '新标题');
  assert.equal(record.body, '新的正文。');
  assert.equal(record.slug, 'older-article');
  assert.equal(record.published, '2026-11-03');
  assert.equal(record.modified, '2026-12-08');
});

test('an article without extras gets none added when edited', () => {
  const plain = Object.fromEntries(Object.entries(existing).filter(([key]) => !(key in EXTRAS)));

  const { record } = articles.planUpdate({ input, existing: plain });

  for (const key of Object.keys(EXTRAS)) assert.equal(key in record, false, key);
});

test('a new article is filed under the website category', () => {
  const photo = { ext: 'webp', full: Buffer.alloc(20), small: Buffer.alloc(20), width: 800, height: 600 };

  const { record } = articles.planCreate({ input: { ...input, slug: 'brand-new', photo }, existingSlugs: new Set() });

  assert.equal(record.category, site.category);
});
