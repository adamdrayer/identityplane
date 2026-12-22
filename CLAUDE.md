# The Identity Plane (identityplane.dev)

Public blog on identity security: human, machine and AI-agent identity. Astro static site on Cloudflare Pages.

## Rules for every change
- Every page discloses that Adam is a Principal Solutions Engineer at Okta and that views are his own, not Okta's
  (`SITE.disclosure` in src/lib/site.ts: shown in the footer, on About, and in each post's byline). Never remove it,
  and never write a post as if it were official Okta content.
- Publish only by pull request. Adam merges to publish, unless he explicitly delegates it; never push to `main`.
- Posts and passages written by Adam are converted faithfully: no rewording unless he authorizes editing. Fix only what
  breaks the build, and say so in the PR. AI-generated drafts he asks to have refined are open to revision.

## Editorial process
Claude and ChatGPT write articles together. The shared guide is imported here, and `AGENTS.md` points ChatGPT to it:

@EDITORIAL.md

## Writing a post
See POSTING.md. In short: one file `src/content/posts/<slug>.md`, front matter `title`, `description` (≤220 chars),
`date` (YYYY-MM-DD), `tags`, optional `draft: true`. Code fences take a language (`http`, `json`, `bash`, `text`...).
Run `npm ci && npm run build` before opening the PR; the PR gets a preview link in its `deploy` run summary.
