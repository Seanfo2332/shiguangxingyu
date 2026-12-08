// Browser check of the whole flow on the local stand-in: sign in, publish, read it on the news pages,
// edit, delete. Needs Playwright (installed in the user's folder) and Google's public reCAPTCHA test keys
// (see admin_harness.cjs).
//   node tests/verify_admin.cjs [folder-for-screenshots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { start, DEMO_USERNAME, DEMO_PASSWORD, DEMO_CODE } = require('./admin_harness.cjs');
const site = require('../api/_lib/site.js');

const shots = process.argv[2];
const TITLE = '浏览器测试文章：合作伙伴的几个要点';
const EDITED = '（已修改）';
const CONTENT = '这是一段开场文字。\n## 大标题\n标题下的一段文字。\n### 小标题\n- 第一点\n- 第二点';
const WORDS = { zh: { empty: '暂时还没有动态。', missing: '找不到这篇文章。' }, en: { empty: 'No news yet.', missing: 'This article could not be found.' } };

function settings(folder) {
  const window = {};
  const file = path.join(folder, path.dirname(site.published.file), 'news-config.js');
  new Function('window', fs.readFileSync(file, 'utf8'))(window);
  return window.ADMIN_NEWS_CONFIG;
}

function storedRecords(folder) {
  const directory = path.join(folder, 'content', 'insights');
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).map((name) => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')));
}

/** A picture already on the website to upload: any ordinary photo between 40 KB and 3 MB. */
function anyPhoto(folder) {
  const skip = new Set(['.git', 'node_modules', 'admin', 'tests', 'insights']);
  const walk = (directory) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (skip.has(entry.name)) return [];
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
  const found = walk(folder).find((file) => /\.(jpe?g|webp|png)$/i.test(file) && fs.statSync(file).size > 40000 && fs.statSync(file).size < 3e6);
  assert.ok(found, 'a photo to upload');
  return found;
}

async function main() {
  const server = await start();
  const config = settings(server.folder);
  const words = WORDS[config.language];
  const listUrl = new URL(site.articleUrl('x'), `${server.url}/`);
  const listPage = `${server.url}${new URL(config.listPath, listUrl).pathname}`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  const watch = (target) => {
    target.on('pageerror', (error) => errors.push(error.message));
    target.on('console', (message) => {
      if (/Content Security Policy|Could not load/i.test(message.text())) errors.push(message.text());
    });
  };
  watch(page);
  const shot = async (target, name, options = {}) => {
    if (shots) await target.screenshot({ path: path.join(shots, `${name}.png`), ...options });
  };
  const step = (text) => process.stdout.write(`ok  ${text}\n`);
  const rows = () => page.locator('.article-row');
  const waitForRows = (count) => page.waitForFunction((n) => document.querySelectorAll('.article-row').length === n, count, { timeout: 30000 });
  try {
    if (site.published.file.startsWith('news/')) {
      const bare = await page.request.get(`${server.url}/`, { maxRedirects: 0 });
      assert.equal(bare.headers().location, '/news/');
      step('the bare address opens the news list');
    }
    const reader = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    watch(reader);
    assert.equal((await reader.goto(listPage)).status(), 200);
    await reader.locator('[data-news-list] .an-message').waitFor();
    assert.equal(await reader.locator('[data-news-list] .an-message').textContent(), words.empty);
    await shot(reader, '0-empty-list');
    step('with no articles the news page says so honestly');

    const first = await page.goto(`${server.url}/admin`);
    assert.match(first.headers()['content-security-policy'], /default-src 'none'/);
    await page.locator('#login-username').waitFor();
    const robot = page.frameLocator('iframe[title="reCAPTCHA"]').locator('#recaptcha-anchor');
    await robot.waitFor({ timeout: 30000 });
    await shot(page, '1-sign-in');
    const tick = async () => {
      await robot.click();
      await page.frameLocator('iframe[title="reCAPTCHA"]').locator('#recaptcha-anchor[aria-checked="true"]').waitFor({ timeout: 30000 });
    };
    await page.fill('#login-username', DEMO_USERNAME);
    await page.fill('#login-password', 'wrong-password');
    await page.fill('#login-code', DEMO_CODE);
    await tick();
    await page.click('#login-button');
    await page.locator('#login-error:not([hidden])').waitFor();
    step('a wrong password is refused');

    await page.fill('#login-password', DEMO_PASSWORD);
    await page.fill('#login-code', DEMO_CODE);
    await tick();
    await page.click('#login-button');
    await page.locator('#empty-state:not([hidden])').waitFor();
    await shot(page, '2-article-list');
    step('signed in; no articles yet');

    await page.click('#new-article-button');
    await page.fill('#field-title', TITLE);
    await page.fill('#field-content', CONTENT);
    await page.setInputFiles('#photo-input', anyPhoto(server.folder));
    await page.locator('#photo-preview img').waitFor();
    await page.click('#editor-submit');
    await page.locator('#banner:not([hidden])').waitFor({ timeout: 30000 });
    await waitForRows(1);
    step('published a new article with a photo');

    const view = await rows().filter({ hasText: TITLE }).locator('.view-link').getAttribute('href');
    assert.equal(view, site.articleUrl(view.split('slug=')[1]));
    assert.match(view.split('slug=')[1], /^[a-z0-9-]+$/);
    assert.equal((await reader.goto(`${server.url}${view}`)).status(), 200);
    await reader.locator('.an-title').waitFor();
    assert.equal(await reader.locator('.an-title').textContent(), TITLE);
    assert.equal(await reader.locator('.an-body h2', { hasText: '大标题' }).count(), 1);
    assert.equal(await reader.locator('.an-body h3', { hasText: '小标题' }).count(), 1);
    assert.equal(await reader.locator('.an-body li').count(), 2);
    assert.ok((await reader.locator('.an-body').innerText()).includes('这是一段开场文字。'));
    assert.ok(await reader.locator('.an-photo').evaluate((image) => image.decode().then(() => image.naturalWidth > 0)), 'photo loads');
    await shot(reader, '4-new-article-page', { fullPage: true });
    assert.equal((await reader.goto(listPage)).status(), 200);
    const card = reader.locator('.an-card', { hasText: TITLE });
    await card.waitFor();
    assert.equal(new URL(await card.evaluate((link) => link.href)).href, new URL(view, `${server.url}/`).href);
    assert.ok(await card.locator('img').evaluate((image) => image.decode().then(() => image.naturalWidth > 0)), 'card photo loads');
    await shot(reader, '5-list-page');
    await card.click();
    await reader.locator('.an-title').waitFor();
    step('it has its own page with headings, list and photo, and shows on the news list');

    const before = storedRecords(server.folder)[0];
    await rows().filter({ hasText: TITLE }).locator('.edit-button').click();
    await page.waitForFunction(() => document.getElementById('field-content').value.length > 0);
    await page.fill('#field-title', `${TITLE}${EDITED}`);
    await page.click('#editor-submit');
    await page.locator('#editor-dialog').waitFor({ state: 'hidden', timeout: 30000 });
    const after = storedRecords(server.folder)[0];
    for (const key of ['slug', 'createdAt', 'published', 'body']) assert.deepEqual(after[key], before[key], key);
    await reader.goto(`${server.url}${view}`);
    await reader.locator('.an-title').waitFor();
    assert.equal(await reader.locator('.an-title').textContent(), `${TITLE}${EDITED}`);
    step('editing keeps the address, date and text');

    await rows().filter({ hasText: TITLE }).locator('.delete-button').click();
    await page.click('#delete-confirm');
    await page.locator('#empty-state:not([hidden])').waitFor({ timeout: 30000 });
    await reader.goto(`${server.url}${view}`);
    await reader.locator('.an-message').waitFor();
    assert.equal(await reader.locator('.an-message').textContent(), words.missing);
    assert.equal(await reader.locator('.an-title').count(), 0);
    assert.equal(await reader.locator('meta[name="robots"][content="noindex"]').count(), 1);
    await reader.goto(listPage);
    await reader.locator('[data-news-list] .an-message').waitFor();
    assert.equal(await reader.locator('.an-card').count(), 0);
    step('deleting removes it from the website');

    await page.click('#logout-button');
    await page.locator('#login-form').waitFor();
    assert.equal((await page.request.get(`${server.url}/api/admin/articles`)).status(), 401);
    step('signed out; the article list is closed again');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.reload();
    await page.locator('iframe[title="reCAPTCHA"]').waitFor({ timeout: 30000 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'fits a phone screen');
    await shot(page, '7-phone-sign-in');
    assert.deepEqual(errors, []);
    step('fits a phone screen; no page or security-policy errors');
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
