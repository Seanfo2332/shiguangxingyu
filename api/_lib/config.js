'use strict';
const { createGithubClient } = require('./github.js');
const site = require('./site.js');

// Null when the access token has not been added to Vercel yet.
function githubFromEnv(env) {
  if (!env.GITHUB_TOKEN) return null;
  return createGithubClient({
    token: env.GITHUB_TOKEN, repo: env.GITHUB_REPO || site.repository, branch: env.GITHUB_BRANCH || site.branch, directory: site.projectDirectory,
  });
}

module.exports = { githubFromEnv };
