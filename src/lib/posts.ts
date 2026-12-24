import { getCollection, type CollectionEntry } from 'astro:content';
import { CATEGORIES } from '../config';
import { START } from '../data/paths';

export type Post = CollectionEntry<'posts'>;
const order = Object.fromEntries(CATEGORIES.map((c, i) => [c.id, i]));

// 분야, 난이도, 제목 순
export async function allPosts(): Promise<Post[]> {
  const posts = await getCollection('posts', ({ data }) => import.meta.env.DEV || !data.draft);
  return posts.sort((a, b) => order[a.data.category] - order[b.data.category] || a.data.level - b.data.level || a.data.title.localeCompare(b.data.title, 'ko'));
}

// 새 글이 위로. 날짜가 같으면 START에 적은 순서를 따른다.
export function recent(posts: Post[]): Post[] {
  const at = (p: Post) => { const i = START.indexOf(p.id); return i < 0 ? 999 : i; };
  return [...posts].sort((a, b) => +b.data.date - +a.data.date || at(a) - at(b));
}

// 마크다운에서 글자만 남긴다. 그림 YAML은 뺀다.
export function plainText(md = ''): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^>\s*\[![A-Z]+\]\s*/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 한국어 읽기 속도(분당 550자 정도)로 어림한 시간. 그림과 출력은 하나에 12초로 친다.
export function minutes(md = ''): number {
  const fences = (md.match(/^```/gm)?.length ?? 0) / 2;
  return Math.max(1, Math.round(plainText(md).length / 550 + fences * 0.2));
}

export const day = (d: Date) => `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`;
