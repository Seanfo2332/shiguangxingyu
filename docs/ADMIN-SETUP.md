# xingyu.global/admin — owner's guide

This website has its own admin. It shares nothing with any other website.

## How it works

1. Sign in at `xingyu.global/admin`: login ID, password, the "I'm not a robot" box and a 6-digit code from an authenticator app.
2. Publishing saves the article (`content/insights/<web-address>.json`) and its two pictures
   (`images/insights/`) as one commit on GitHub `master` (Seanfo2332/shiguangxingyu).
3. Vercel rebuilds (`node scripts/build-insights.js`). The article appears on `/news.html` in about 1 minute.

This website had no news before. The news pages (`/news.html`, `/news-article.html?slug=...`) and the 动态 link in the home page menu are new; they say “暂时还没有动态。” until the first article. The footer year on the home page now updates itself. There is no sitemap.

The repository is **public**: articles and photos saved by the admin can be seen there too (they are public on the website anyway). Never put a password or key in it. The work is on branch `feat/own-admin`; the admin saves to `master`.

**Before the first publish:** merge `feat/own-admin` into `master` and push; then in Vercel, project `shiguangxingyu` → Settings → Git → connect `Seanfo2332/shiguangxingyu` (production branch `master`). The live website was uploaded by hand from a computer, so without this link the admin's articles would never appear.

## Before the first publish

1. Google reCAPTCHA: add `xingyu.global` to the key's list of domains.
2. GitHub: make a fine-grained key for `Seanfo2332/shiguangxingyu` only, with "Contents: Read and write".
3. Double-click `scripts/setup-login-security.cmd` and follow the four steps. The login ID is `xingyu`.
4. Deploy.

## Settings (Vercel project `shiguangxingyu`, Production)

`ADMIN_USERNAME`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY`,
`ADMIN_TOTP_SECRET`, `GITHUB_TOKEN`. Optional: `ANTHROPIC_API_KEY` for better automatic summaries.

## Everyday tasks

- **New phone, new password or new login:** run the setup again, then redeploy.
- **GitHub key expired** (publishing stops working): make a new one, run the setup again, then redeploy.
- **Locked out by the robot box:** delete both `RECAPTCHA_SITE_KEY` and `RECAPTCHA_SECRET_KEY`, then redeploy.
- **Editing on a computer:** `git pull` first, because the admin commits straight to `master`.
- **Undo a bad publish:** Vercel → project `shiguangxingyu` → Deployments → the previous one → Promote.

## Checking it

```bash
node --test "tests/api/*.test.cjs"   # one test is skipped on purpose: it is for websites with older articles
node --test tests/news.test.mjs
python -m pytest tests/test_setup_login_security.py
node tests/admin_harness.cjs 3200     # try /admin locally; needs RECAPTCHA_TEST_SITE_KEY / _SECRET_KEY
node tests/verify_admin.cjs           # the whole flow in a browser (needs Playwright)
```
