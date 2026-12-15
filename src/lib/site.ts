import { getCollection } from 'astro:content';

export const SITE = {
  title: 'The Identity Plane',
  tagline: '"Verified Claims"',
  description: 'Notes on identity security - human, machine and AI-agent identity, written from the protocol up.',
  author: 'Adam Drayer',
  disclosure: 'I am a Principal Solutions Engineer at Okta. This is my personal blog: the views here are my own and are not reviewed or endorsed by Okta.',
  // Hyvor Talk website ID (Console > the website's settings). Not a secret: it ships in every page.
  // Leave 0 to build without comments.
  hyvorTalkWebsiteId: 16994,
};

// PR preview builds set PREVIEW_DRAFTS=1 so draft posts can be reviewed before they're published.
// Production builds (main) never include drafts.
const showDrafts = process.env.PREVIEW_DRAFTS === '1';

export async function publishedPosts() {
  const posts = await getCollection('posts', ({ data }) => showDrafts || !data.draft);
  return posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export function formatDate(d: Date) {
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

export function readingMinutes(body: string | undefined) {
  const words = (body ?? '').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}
