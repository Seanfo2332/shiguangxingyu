// node --test tests/news.test.mjs
// The news pages show the articles saved by this website's own /admin (the published file named in
// api/_lib/site.js, made at every deployment). Nothing is read from the old shared database.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const site = require("../api/_lib/site.js");
// The reader, its settings and the published file sit together in one folder.
const folder = path.dirname(path.join(root, site.published.file));
const read = (file) => readFileSync(file, "utf8");

/** Loads the browser script the way a page does: it only sets window.AdminNews. */
function load() {
  const window = {};
  new Function("window", read(path.join(folder, "admin-news.js")))(window);
  return window.AdminNews;
}
const news = load();

/** One published article exactly as scripts/build-insights.js writes it. */
const { toPublicArticle } = require("../scripts/build-insights.js");
const record = (overrides = {}) => ({
  slug: "first-news",
  title: "第一篇",
  category: site.category,
  summary: "摘要",
  metaTitle: "页面标题",
  metaDescription: "页面描述",
  published: "2026-12-08",
  body: "开头一段\n## 大标题\n正文\n### 小标题\n- 一\n- 二\n结尾",
  image: { src: "/images/insights/first-news.webp", small: "/images/insights/first-news-640.webp" },
  ...overrides,
});
const row = (overrides) => toPublicArticle(record(overrides));

/** This website's settings file, run with the published list in place. */
function settings(published) {
  const text = read(path.join(folder, "news-config.js"));
  const variable = /articles:\s*window\.([A-Z_]+)/.exec(text)?.[1];
  const window = variable ? { [variable]: published } : {};
  new Function("window", text)(window);
  return { variable, config: window.ADMIN_NEWS_CONFIG };
}

test("a published article keeps its text, headings and bullets", () => {
  const article = news.toArticle(row(), "zh");
  assert.deepEqual(article.blocks, [
    { type: "paragraph", text: "开头一段" },
    { type: "title", text: "大标题" },
    { type: "paragraph", text: "正文" },
    { type: "heading", text: "小标题" },
    { type: "list", items: ["一", "二"] },
    { type: "paragraph", text: "结尾" },
  ]);
});

test("an article with no big headings is kept whole, after any standfirst", () => {
  const article = news.toArticle(row({ body: "一段\n两段", standfirst: "导语" }), "zh");
  assert.deepEqual(article.blocks.map((block) => block.text), ["导语", "一段", "两段"]);
});

test("title, summary, date and search texts come through", () => {
  const article = news.toArticle(row(), "zh");
  assert.equal(article.slug, "first-news");
  assert.equal(article.title, "第一篇");
  assert.equal(article.excerpt, "摘要");
  assert.equal(article.metaTitle, "页面标题");
  assert.equal(article.metaDescription, "页面描述");
  assert.equal(article.category, site.category);
  assert.equal(article.date, "2026-12-08");
  assert.equal(article.dateLabel, "2026年12月8日");
  assert.equal(news.toArticle(row(), "en").dateLabel, "8 December 2026");
});

test("uploaded photos are shown from this website, a small one on the cards", () => {
  const article = news.toArticle(row(), "zh");
  assert.equal(article.image, "/images/insights/first-news.webp");
  assert.equal(article.thumbnail, "/images/insights/first-news-640.webp");
});

test("only this website's paths or ordinary web addresses are accepted for a photo", () => {
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example/a.webp", "/\\evil.example/a.webp", "photo.webp"]) {
    const article = news.toArticle({ ...row(), imageUrl: bad, imageSmall: bad }, "zh");
    assert.equal(article.image, null, bad);
    assert.equal(article.thumbnail, null, bad);
  }
  assert.equal(news.toArticle({ ...row(), imageUrl: "https://example.com/a.webp" }, "zh").image, "https://example.com/a.webp");
});

test("the list keeps the published order and drops rows without an address or title", () => {
  const reader = news.createReader([row({ slug: "newer" }), { slug: "", title: "no address" }, row({ slug: "older" }), null], "zh");
  assert.deepEqual(reader.list().map((article) => article.slug), ["newer", "older"]);
});

test("one article is found by its address; anything else finds nothing", () => {
  const reader = news.createReader([row()], "zh");
  assert.equal(reader.find("first-news").title, "第一篇");
  assert.equal(reader.find("missing"), null);
  assert.equal(reader.find(""), null);
});

test("the settings hand the pages this website's own published list", () => {
  const published = [row()];
  const { variable, config } = settings(published);
  assert.equal(variable, site.published.global);
  assert.equal(config.articles, published);
});

test("the article address the admin shows is the one the list links to", () => {
  const { config } = settings([]);
  const base = "https://example.com/";
  const fromAdmin = new URL(site.articleUrl("x"), base);
  // The list and article pages sit in one folder, and a card's link is read from the list page there.
  const directory = path.posix.dirname(fromAdmin.pathname);
  const listFolder = new URL(directory.endsWith("/") ? directory : `${directory}/`, base);
  assert.equal(new URL(config.articlePath + "x", listFolder).href, fromAdmin.href);
});

function pages(directory = root) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || ["node_modules", "tests", "admin", "docs"].includes(entry.name)) return [];
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return pages(full);
    return entry.name.endsWith(".html") ? [full] : [];
  });
}

test("every page that shows news loads the published file before the settings and the reader", () => {
  const showing = pages().filter((file) => /data-news-(list|article)/.test(read(file)));
  assert.ok(showing.length >= 2, "list and article pages");
  for (const file of showing) {
    const html = read(file);
    const at = ["news-published.js", "news-config.js", "admin-news.js?"].map((name) => html.indexOf(name));
    assert.ok(at.every((position) => position > -1), `${path.relative(root, file)}: all three scripts`);
    assert.ok(at[0] < at[1] && at[1] < at[2], `${path.relative(root, file)}: in order`);
    for (const source of html.match(/src="[^"]*news-(?:published|config)\.js[^"]*"|src="[^"]*admin-news\.js[^"]*"/g)) {
      const local = source.slice(5, -1).split("?")[0];
      const target = local.startsWith("/") ? path.join(root, local) : path.resolve(path.dirname(file), local);
      assert.ok(local.endsWith("news-published.js") || existsSync(target), `${path.relative(root, file)}: ${local} exists`);
      assert.equal(path.dirname(target), folder, `${path.relative(root, file)}: ${local}`);
    }
  }
});

test("nothing on the public pages reads the old shared database", () => {
  const scripts = ["admin-news.js", "news-config.js"].map((name) => read(path.join(folder, name))).join("\n");
  assert.doesNotMatch(scripts, /supabase|public_articles|apikey|mcnsingapore/i);
});
