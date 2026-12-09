// Static build: dist/ is plain files, deployed to Cloudflare Pages by .github/workflows/deploy.yml.
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { satteri } from '@astrojs/markdown-satteri';
import { callouts } from './src/plugins/callouts.mjs';

export default defineConfig({
  site: 'https://identityplane.dev',
  output: 'static',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  integrations: [sitemap()],
  markdown: {
    processor: satteri({ hastPlugins: [callouts] }),
    shikiConfig: {
      themes: { light: 'github-light', dark: 'github-dark' },
      defaultColor: false,
      wrap: false,
    },
  },
});
