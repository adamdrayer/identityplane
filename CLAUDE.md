# The Identity Plane (identityplane.dev)

Public blog on identity security: human, machine and AI-agent identity. Astro static site on Cloudflare Pages.

## Rules for every change
- Never state or imply the author's employer, or that a post is official for any company. Naming a vendor's product
  in technical content is fine. The site footer carries the personal-views note; don't remove it.
- Publish only by pull request. Adam merges to publish; never push to `main`.
- Posts written by Adam are converted faithfully: no rewording. Fix only what breaks the build, and say so in the PR.

## Writing a post
See POSTING.md. In short: one file `src/content/posts/<slug>.md`, front matter `title`, `description` (≤220 chars),
`date` (YYYY-MM-DD), `tags`, optional `draft: true`. Code fences take a language (`http`, `json`, `bash`, `text`...).
Run `npm ci && npm run build` before opening the PR; the PR gets a preview link in its `deploy` run summary.
