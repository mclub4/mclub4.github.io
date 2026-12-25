// 읽기 목록과 첫 화면 "오늘 읽을 글"이 쓰는 글 정보: 주소 이름, 제목, 소개, 분야, 읽는 시간.
// 1분 요약은 크기가 이것의 두 배쯤 되어 tldr.json으로 따로 두고, 요약이 필요할 때만 받는다.
import { category } from '../config';
import { allPosts, minutes } from '../lib/posts';
export async function GET() {
  const docs = (await allPosts()).map((p) => ({ s: p.id, t: p.data.title, d: p.data.description, c: category(p.data.category).name, m: minutes(p.body) }));
  return new Response(JSON.stringify(docs), { headers: { 'content-type': 'application/json; charset=utf-8' } });
}
