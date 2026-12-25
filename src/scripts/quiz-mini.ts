// 글 끝의 확인 문제와 첫 화면의 한 문제. 문제는 페이지 안에 JSON으로 들어 있다.
import { card, store, type Q } from './quiz-core';
document.querySelectorAll<HTMLElement>('[data-mini]').forEach((box) => {
  const d = JSON.parse(box.querySelector('script')!.textContent!) as { q: Q[]; all?: number[]; posts?: Record<string, string>; one?: boolean; seed?: number };
  const seed = d.seed ?? Math.floor(Math.random() * 1e9), out = box.querySelector<HTMLElement>('.mini-out')!;
  // 글 끝: 이 글의 문제를 이 브라우저에서 몇 개 맞혔는지 알려 준다. 기록이 없으면 보이지 않는다.
  const rec = box.querySelector<HTMLElement>('.pq-rec'), tally = () => {
    if (!rec || !d.all) return; const r = store.get().q, done = d.all.filter((i) => r[i]), good = done.filter((i) => r[i][2]).length;
    rec.hidden = !done.length; rec.textContent = `이 글의 문제 ${d.all.length}개 가운데 ${done.length}개를 풀었고, 마지막으로 풀었을 때 ${good}개를 맞혔습니다.`;
  };
  const draw = (q: Q, s: number) => card(q, { seed: s, posts: d.posts, head: 'h3', grade: true, onAnswer: (_, ok) => { store.mark(q.i, ok); tally(); box.dispatchEvent(new CustomEvent('answered')); }, onFix: () => { store.mark(q.i, true, true); tally(); } }).el;
  if (!d.one) { out.replaceChildren(...d.q.map((q) => draw(q, seed))); tally(); return; }
  // 첫 화면: 볼 때마다 다른 한 문제
  let k = Math.floor(Math.random() * d.q.length);
  const show = () => out.replaceChildren(draw(d.q[k], seed + k));
  box.querySelector('[data-next]')?.addEventListener('click', () => { k = (k + 1) % d.q.length; show(); });
  show();
});
