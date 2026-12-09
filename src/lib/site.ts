import { getCollection } from 'astro:content';

export const SITE = {
  title: 'The Identity Plane',
  tagline: 'Verified Claims',
  description: 'Notes on identity security: human, machine and AI-agent identity, written from the protocol up.',
  author: 'Adam Drayer',
  disclaimer: 'Personal views only. Nothing here is written on behalf of, or endorsed by, any employer.',
};

export async function publishedPosts() {
  const posts = await getCollection('posts', ({ data }) => !data.draft);
  return posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export function formatDate(d: Date) {
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

export function readingMinutes(body: string | undefined) {
  const words = (body ?? '').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}
