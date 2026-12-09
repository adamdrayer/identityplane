# The Identity Plane

*Verified Claims.* Source for [identityplane.dev](https://identityplane.dev): notes on identity security for humans,
machines and AI agents.

- Posts: `src/content/posts/*.md` (how to add one: [POSTING.md](POSTING.md))
- Design: dark-first "control plane" theme (light toggle), Space Grotesk / Inter / JetBrains Mono self-hosted,
  generated cover art per post (`src/components/CoverArt.astro`), callouts (`src/plugins/callouts.mjs`)
- Build: `npm ci && npm run build` (Astro, static output in `dist/`)
- Local preview: `npm run dev`
- Deploy: `.github/workflows/deploy.yml` pushes `main` to Cloudflare Pages; PRs get preview links.
- One-time setup: [SETUP.md](SETUP.md)

Views here are personal and don't represent any employer.
