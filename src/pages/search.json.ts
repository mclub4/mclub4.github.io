import { category } from '../config';
import { allPosts, plainText } from '../lib/posts';
export async function GET() {
  const docs = (await allPosts()).map((p) => ({ u: `/posts/${p.id}/`, t: p.data.title, d: p.data.description, s: category(p.data.category).name, k: [...p.data.tags, p.id].join(' '), b: plainText(p.body).slice(0, 2600) }));
  return new Response(JSON.stringify(docs), { headers: { 'content-type': 'application/json; charset=utf-8' } });
}
