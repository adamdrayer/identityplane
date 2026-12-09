import rss from '@astrojs/rss';
import { SITE, publishedPosts } from '../lib/site';

export async function GET(context) {
  const posts = await publishedPosts();
  return rss({
    title: SITE.title,
    description: SITE.description,
    site: context.site,
    items: posts.map((p) => ({
      title: p.data.title,
      description: p.data.description,
      pubDate: p.data.date,
      categories: p.data.tags,
      link: `/posts/${p.id}/`,
    })),
    customData: '<language>en-us</language>',
  });
}
