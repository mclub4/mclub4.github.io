// 모든 화면의 읽기 목록 단추: 맨 위 메뉴의 남은 글 수, 글 카드의 작은 단추, 글 화면 위아래 단추, 공부 순서의 "이 순서를 넣기", 첫 화면 "오늘 읽을 글".
// 단추는 처음에 hidden이고 localStorage를 쓸 수 있을 때만 보인다. 스크립트가 꺼져도 글은 그대로 읽힌다.
import { usable, get, left, today, dayName, toggleList, toggleRead, addMany, loadDocs, loadTldr, esc, inline, say, type State, type Doc } from './reading-core';

const $$ = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];

// 다음에 읽을 글: 목록에서 아직 읽지 않은 첫 글(skip은 빼고)
const nextOf = (s: State, skip = '') => s.list.find((x) => x !== skip && !s.read[x]);

function paint() {
  const s = get(), n = left(s);
  for (const el of $$('[data-rl-n]')) { el.hidden = n === 0; el.innerHTML = n ? `${n}<span class="sr">편 남음</span>` : ''; }
  if (!usable) return;
  for (const b of $$('[data-rl-card]')) { const on = s.list.includes(b.dataset.rlCard!); b.setAttribute('aria-pressed', String(on)); b.title = on ? '읽기 목록에서 빼기' : '읽기 목록에 넣기'; }
  for (const b of $$('[data-rl-list]')) { const on = s.list.includes(b.dataset.rlList!); b.querySelector('span')!.textContent = on ? '읽기 목록에서 빼기' : '읽기 목록에 넣기'; b.classList.toggle('on', on); }
  for (const b of $$('[data-rl-read]')) { const on = !!s.read[b.dataset.rlRead!]; b.textContent = on ? '읽음 취소' : '다 읽음'; b.classList.toggle('btn-2', on); }
  for (const el of $$('[data-rl-state]')) { const d = s.read[el.dataset.rlState!]; el.textContent = d ? `${dayName(d)}에 다 읽은 글입니다.` : el.dataset.rlEmpty ?? ''; }
  for (const el of $$('[data-rl-next]')) nextLine(el, s);
  today1(s);
}

// 글 끝: 다 읽은 글이 목록에 있으면 목록의 다음 글을 알려 준다.
async function nextLine(el: HTMLElement, s: State) {
  const slug = el.dataset.rlNext!, nx = nextOf(s, slug);
  if (!s.read[slug] || !s.list.includes(slug)) { el.hidden = true; return; }
  if (!nx) { el.innerHTML = '읽기 목록의 글을 모두 읽었습니다. <a class="more" href="/path/">공부 순서에서 더 넣기</a>'; el.hidden = false; return; }
  const d = (await loadDocs().catch(() => [] as Doc[])).find((x) => x.s === nx);
  if (!d) { el.hidden = true; return; }
  el.innerHTML = `읽기 목록의 다음 글: <a class="more" href="/posts/${d.s}/">${esc(d.t)}</a> <span class="nb">(${d.m}분)</span>`; el.hidden = false;
}

// 첫 화면 "오늘 읽을 글". 목록이 비면 짧은 안내만 보인다.
let drawn = '';
async function today1(s: State) {
  const box = document.querySelector<HTMLElement>('[data-rl-today]'), hint = document.querySelector<HTMLElement>('[data-rl-hint]'), start = document.querySelector<HTMLElement>('.hero .start');
  if (!box || !hint) return;
  if (!s.list.length) { box.hidden = true; hint.hidden = false; if (start) start.hidden = false; drawn = ''; return; }
  const t = today(), done = s.list.find((x) => s.read[x] === t), nx = nextOf(s), key = JSON.stringify([t, done, nx, left(s)]);
  if (key === drawn) return; drawn = key;
  let docs: Doc[], tl: Record<string, string[]> = {};
  try { [docs, tl] = await Promise.all([loadDocs(), nx && !done ? loadTldr() : Promise.resolve({})]); } catch { box.hidden = true; return; }
  if (drawn !== key) return; // 받는 사이에 또 바뀌었으면 나중 것이 그린다
  const by = new Map(docs.map((d) => [d.s, d])), d = nx ? by.get(nx) : undefined, n = left(s);
  const go = d ? `<a class="more" href="/posts/${d.s}/">${esc(d.t)}</a> <span class="nb">(${d.m}분)</span>` : '';
  let h = '<h2 id="today-h">오늘 읽을 글</h2>';
  if (done) h += `<p class="today-done">오늘 한 편을 읽었습니다. ${d ? `다음 글: ${go}` : '읽기 목록의 글을 모두 읽었습니다.'}</p><p class="today-l"><a class="more" href="/reading/">읽기 목록 보기</a></p>`;
  else if (d) h += `<p class="today-m">${esc(d.c)} · ${d.m}분 · 읽기 목록에 남은 글 ${n}편</p><h3><a href="/posts/${d.s}/">${esc(d.t)}</a></h3>${tl[d.s]?.length ? `<div class="today-s"><b>1분 요약</b>${tl[d.s].map((x) => `<p>${inline(x)}</p>`).join('')}</div>` : ''}<div class="acts"><a class="btn" href="/posts/${d.s}/">글 읽기<span class="sr">: ${esc(d.t)}</span></a><a class="btn btn-2" href="/reading/">읽기 목록</a></div>`;
  else h += `<p class="today-done">읽기 목록의 글을 모두 읽었습니다. <a class="more" href="/path/">공부 순서에서 더 넣기</a></p>`;
  box.innerHTML = h; box.hidden = false; hint.hidden = true; if (start) start.hidden = true;
}

if (usable) {
  for (const el of $$('[data-rl-box]')) el.hidden = false;
  for (const b of $$('[data-rl-card]')) b.hidden = false;
} else {
  for (const el of $$('[data-rl-off]')) el.hidden = false;
}

document.addEventListener('click', (e) => {
  if (!usable) return;
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-rl-card], [data-rl-list], [data-rl-read], [data-rl-path]');
  if (!t) return;
  if (t.dataset.rlCard || t.dataset.rlList) {
    const on = toggleList(t.dataset.rlCard ?? t.dataset.rlList!), n = left(get());
    say(on ? `읽기 목록에 넣었습니다. 남은 글 ${n}편.` : `읽기 목록에서 뺐습니다. 남은 글 ${n}편.`);
  } else if (t.dataset.rlRead) {
    say(toggleRead(t.dataset.rlRead) ? '다 읽음으로 표시했습니다.' : '읽음 표시를 지웠습니다.');
  } else if (t.dataset.rlPath) {
    const { added, skipped } = addMany(t.dataset.rlPath.split(' ').filter(Boolean));
    const msg = added ? `글 ${added}편을 읽기 목록 끝에 넣었습니다.${skipped ? ` 이미 있던 ${skipped}편은 건너뛰었습니다.` : ''}` : '이 순서의 글은 모두 읽기 목록에 있습니다.';
    const out = t.parentElement?.querySelector('[data-rl-msg]'); if (out) out.textContent = msg; else say(msg); // 단추 옆 글은 role="status"라 따로 알리지 않는다
  }
});

addEventListener('rl:change', paint);
addEventListener('pageshow', (e) => { if (e.persisted) paint(); }); // 뒤로 가기로 돌아온 쪽도 새 상태로
paint();
