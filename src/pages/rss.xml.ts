import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { SITE, category } from '../config';
import { allPosts, recent } from '../lib/posts';
export async function GET(ctx: APIContext) {
  const posts = recent(await allPosts());
  return rss({ title: SITE.name, description: SITE.description, site: ctx.site!, customData: '<language>ko</language>', items: posts.map((p) => ({ title: p.data.title, description: p.data.description, pubDate: p.data.date, link: `/posts/${p.id}/`, categories: [category(p.data.category).name] })) });
}
