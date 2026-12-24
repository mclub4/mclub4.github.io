// 문제 은행을 모아 화면이 쓰기 좋은 짧은 꼴로 바꾼다.
import { CATEGORIES } from '../config';
import { allPosts } from './posts';
import type { Q } from '../scripts/quiz-core';

type Raw = { id: number; topic: string; level: 1 | 2 | 3; type: 'choice' | 'ox' | 'short'; q: string; code?: string; choices?: string[]; answer: number | boolean | string; accept?: string[]; why: string; post?: string };
const mods = import.meta.glob<{ default: Raw[] }>('../data/quiz/*.json', { eager: true });
const byCategory = Object.fromEntries(Object.entries(mods).map(([p, m]) => [p.replace(/^.*\/|\.json$/g, ''), m.default]));

export const BANK: Q[] = CATEGORIES.flatMap((c) => (byCategory[c.id] ?? []).map((r) => ({
  i: r.id, s: c.id, l: r.level, t: r.topic, y: r.type === 'choice' ? 'c' : r.type === 'ox' ? 'o' : 's',
  q: r.q, ...(r.code ? { c: r.code } : {}), ...(r.choices ? { o: r.choices } : {}), a: r.answer, ...(r.accept ? { x: r.accept } : {}), w: r.why, ...(r.post ? { p: r.post } : {}),
} as Q)));

const ids = new Set<number>();
for (const q of BANK) { if (ids.has(q.i)) throw new Error(`문제 번호가 겹칩니다: ${q.i}`); ids.add(q.i); }

export const TOTAL = BANK.length;
export const countBy = (f: (q: Q) => boolean) => BANK.filter(f).length;
// 이 글과 이어진 문제. 쉬운 것부터 세 개까지
export const forPost = (slug: string, max = 3): Q[] => {
  const all = BANK.filter((q) => q.p === slug).sort((a, b) => a.l - b.l || a.i - b.i);
  if (all.length <= max) return all;
  const pick = [all[0], all[Math.floor(all.length / 2)], all[all.length - 1]];
  return pick.slice(0, max);
};
export async function bankJson() {
  const titles = Object.fromEntries((await allPosts()).map((p) => [p.id, p.data.title]));
  const used = new Set(BANK.map((q) => q.p).filter(Boolean) as string[]);
  return { posts: Object.fromEntries([...used].filter((s) => titles[s]).map((s) => [s, titles[s]])), q: BANK.map((q) => (q.p && !titles[q.p] ? { ...q, p: undefined } : q)) };
}
