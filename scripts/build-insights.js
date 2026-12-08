'use strict';
// Runs at every deployment: turns content/insights/*.json (saved by /admin) into the one file the public
// article pages read (site.published.file). A damaged article file stops the deployment, so the
// previous version of the website stays online instead of an article quietly disappearing.
const fs = require('node:fs');
const path = require('node:path');
const { parseRecord, newestFirst } = require('../api/_lib/articles.js');
const site = require('../api/_lib/site.js');

const BIG_HEADING = /^#{1,2}\s+/;
const SMALL_HEADING = /^###\s+/;
const BULLET = /^[-*•]\s+/;

// The article page draws "### " as a small heading and "• " as a bullet.
function pageLine(line) {
  if (SMALL_HEADING.test(line)) return line.replace(SMALL_HEADING, '### ');
  return BULLET.test(line) ? line.replace(BULLET, '• ') : line;
}

function layOut(content) {
  const lines = String(content).split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.some((line) => BIG_HEADING.test(line))) return { body: lines.map(pageLine), sections: [] };
  const sections = [];
  for (const line of lines) {
    if (BIG_HEADING.test(line)) sections.push({ heading: line.replace(BIG_HEADING, ''), paragraphs: [] });
    else {
      if (sections.length === 0) sections.push({ heading: '', paragraphs: [] });
      sections[sections.length - 1].paragraphs.push(pageLine(line));
    }
  }
  return { body: [], sections: sections.filter((section) => section.paragraphs.length > 0) };
}

const webAddress = (value) => (typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null);

function toPublicArticle(record) {
  const source = record.source || {};
  return {
    slug: record.slug,
    category: record.category || '',
    title: record.title,
    excerpt: record.summary || '',
    metaTitle: record.metaTitle || record.title,
    metaDescription: record.metaDescription || record.summary || '',
    date: String(record.published || '').replace(/-/g, '.'),
    standfirst: record.standfirst || '',
    ...layOut(record.body),
    faqItems: Array.isArray(record.faq) ? record.faq : [],
    table: record.table || null,
    imageUrl: record.image.src,
    imageSmall: record.image.small,
    imageAlt: record.image.alt || record.title,
    sourceUrl: webAddress(source.url),
    sourceName: source.name || null,
  };
}

function readRecords(root) {
  const directory = path.join(root, 'content', 'insights');
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter((name) => name.endsWith('.json')).map((name) => {
    const record = parseRecord(fs.readFileSync(path.join(directory, name), 'utf8'));
    if (!record || !record.title || !record.body) throw new Error(`Damaged article file: ${name}`);
    return record;
  });
}

function build(root = path.resolve(__dirname, '..')) {
  const articles = readRecords(root)
    .sort(newestFirst)
    .map(toPublicArticle);
  const { file, global: variable } = site.published;
  const data = JSON.stringify(articles);
  const note = '// Made by scripts/build-insights.js. Do not edit: change articles in /admin.';
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), variable ? `${note}\nwindow.${variable} = ${data};\n` : `${data}\n`);
  return articles.length;
}

module.exports = { build, toPublicArticle };

if (require.main === module) console.log(`Built ${build()} published article(s).`);
