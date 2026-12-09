# Publishing a post

1. Branch from `main`.
2. Add `src/content/posts/<slug>.md`. The slug becomes the URL: `https://identityplane.dev/posts/<slug>/`.

   ```markdown
   ---
   title: "Post title"
   description: "One or two sentences for the post list, RSS and link previews (≤220 characters)."
   date: 2026-12-09
   tags: [spiffe, oauth]
   # draft: true        # builds nothing for this post until removed
   ---

   Body in Markdown. Use ## for sections (the title is the page's only h1).
   ```

3. Code blocks: always give a language after the opening fence (`http`, `json`, `bash`, `python`, `yaml`, `text`).
   Each block gets a title bar with the language and a Copy button. Tables scroll sideways on phones.
4. Callouts: start a blockquote with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`:

   ```markdown
   > [!WARNING]
   > Whoever holds the signing key is the trust domain.
   ```

5. Images: put them in `public/images/<slug>/` and link as `/images/<slug>/name.png`.
6. `npm ci && npm run build` locally, then open a PR. The PR's **deploy** check publishes a preview; the link is in
   the run's summary (Actions tab > the run > Summary).
7. Merging the PR to `main` publishes it to identityplane.dev and the RSS feed.
