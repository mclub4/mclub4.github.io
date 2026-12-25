// 글마다 1분 요약(앞머리의 tldr). { 주소 이름: [문장, …] }
import { allPosts } from '../lib/posts';
export async function GET() {
  const docs = Object.fromEntries((await allPosts()).map((p) => [p.id, p.data.tldr]));
  return new Response(JSON.stringify(docs), { headers: { 'content-type': 'application/json; charset=utf-8' } });
}
