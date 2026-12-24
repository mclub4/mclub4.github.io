// 글 끝의 확인 문제와 첫 화면의 한 문제. 문제는 페이지 안에 JSON으로 들어 있다.
import { card, store, type Q } from './quiz-core';
document.querySelectorAll<HTMLElement>('[data-mini]').forEach((box) => {
  const d = JSON.parse(box.querySelector('script')!.textContent!) as { q: Q[]; posts?: Record<string, string>; one?: boolean; seed?: number };
  const seed = d.seed ?? Math.floor(Math.random() * 1e9), out = box.querySelector<HTMLElement>('.mini-out')!;
  const draw = (q: Q, s: number) => card(q, { seed: s, posts: d.posts, head: 'h3', grade: true, onAnswer: (_, ok) => { store.mark(q.i, ok); box.dispatchEvent(new CustomEvent('answered')); }, onFix: () => store.mark(q.i, true, true) }).el;
  if (!d.one) { out.replaceChildren(...d.q.map((q) => draw(q, seed))); return; }
  // 첫 화면: 볼 때마다 다른 한 문제
  let k = Math.floor(Math.random() * d.q.length);
  const show = () => out.replaceChildren(draw(d.q[k], seed + k));
  box.querySelector('[data-next]')?.addEventListener('click', () => { k = (k + 1) % d.q.length; show(); });
  show();
});
