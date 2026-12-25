// 학습지 화면: 고르기 → 풀기(한 문제씩 / 시험지) → 결과
import { answerText, card, inline, isRight, orderOf, rng, shuffle, store, LEVEL, type Card, type Given, type Q } from './quiz-core';

type Path = { id: string; name: string; posts: string[] };
const root = document.getElementById('quiz')!, boot = JSON.parse(root.dataset.boot!) as { total: number; names: Record<string, string>; count: Record<string, number>; repo: string; paths: Path[] };
const setup = document.getElementById('setup')!, run = document.getElementById('run')!, form = document.getElementById('pick') as HTMLFormElement, S = boot.names;
// back: 어디서 왔는지. 글에서 왔으면 글로, 공부 순서에서 왔으면 그 순서로 돌아가는 링크를 보인다.
type Back = { t: 'post' | 'path'; id: string };
type Sheet = { ids: number[]; seed: number; mode: 'one' | 'paper'; title: string; day?: string; back?: Back };
type Play = Sheet & { given: Record<number, Given>; ok: Record<number, boolean>; k: number; over: boolean };
const SAVE = 'quiz:now';
let bank: Q[] = [], posts: Record<string, string> = {}, play: Play | null = null, cur: Card | null = null;

let loading: Promise<void> | null = null;
const load = () => (loading ??= fetch('/quiz/bank.json').then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }).then((d) => { bank = d.q; posts = d.posts; }).catch((e) => { loading = null; throw e; }));
const byId = (id: number) => bank.find((q) => q.i === id);
const toast = (t: string) => { document.querySelector('.toast')?.remove(); const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), 2600); };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const pathOf = (id: string) => boot.paths.find((p) => p.id === id);
const backLink = (b?: Back) => (!b ? '' : b.t === 'post' ? (posts[b.id] ? `<a class="more" href="/posts/${b.id}/">글로 돌아가기: ${esc(posts[b.id])}</a>` : '') : pathOf(b.id) ? `<a class="more" href="/path/#${b.id}">공부 순서로 돌아가기: ${esc(pathOf(b.id)!.name)}</a>` : '');

// 분야와 소주제가 한쪽으로 몰리지 않게 뽑는다.
function draw(pool: Q[], n: number, r: () => number): Q[] {
  const groups = new Map<string, Q[]>(); shuffle(pool, r).forEach((q) => groups.set(q.s, [...(groups.get(q.s) ?? []), q]));
  const keys = shuffle([...groups.keys()], r), out: Q[] = [], topics = new Map<string, number>();
  while (out.length < Math.min(n, pool.length)) for (const k of keys) {
    const g = groups.get(k)!; if (!g.length || out.length >= n) continue;
    let at = 0, best = 99; for (let i = 0; i < Math.min(g.length, 14); i++) { const c = topics.get(g[i].t) ?? 0; if (c < best) { best = c; at = i; if (!c) break; } }
    const [q] = g.splice(at, 1); topics.set(q.t, (topics.get(q.t) ?? 0) + 1); out.push(q);
  }
  return shuffle(out, r);
}
// 공부 순서나 글 하나에서 뽑을 때: 글마다 골고루(쉬운 것부터) 뽑고, 글을 읽는 차례대로 내놓는다.
function inOrder(pool: Q[], n: number, order: string[], r: () => number): Q[] {
  const at = (q: Q) => order.indexOf(q.p ?? ''), groups = order.map((s) => shuffle(pool.filter((q) => q.p === s), r).sort((a, b) => a.l - b.l)).filter((g) => g.length), out: Q[] = [];
  while (out.length < Math.min(n, pool.length)) for (const g of groups) if (g.length && out.length < n) out.push(g.shift()!);
  return out.sort((a, b) => at(a) - at(b) || a.l - b.l);
}

const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const ALL_Y = ['c', 'o', 's'];
const read = () => {
  const d = new FormData(form); const s = d.getAll('s') as string[], l = d.getAll('l').map(Number), y = d.getAll('y') as string[];
  return { s: s.length ? s : Object.keys(S), l: l.length ? l : [1, 2, 3], y: y.length ? y : ALL_Y, n: Number(d.get('n')), o: d.get('o') as string, m: d.get('m') as 'one' | 'paper', path: (d.get('path') as string) || '', post: (d.get('post') as string) || '' };
};
// 좁은 화면의 시작 줄에 보일 조건 요약. 예: "리눅스, 네트워크 · 기초 · 20문제 · 시험지로"
const summary = (sel: HTMLSelectElement) => {
  const names = (n: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name=${n}]:checked`)].map((i) => (i.nextElementSibling!.firstChild?.textContent ?? '').replace(/ \(\d+\)$/, '').trim());
  const s = names('s'), path = sel.value ? sel.selectedOptions[0].textContent!.replace(/ \(\d+문제\)$/, '') : '', o = names('o')[0];
  const from = form.querySelector<HTMLInputElement>('input[name=post]')!.value ? '이 글의 문제' : path;
  return [from, s.length > 2 ? `분야 ${s.length}개` : s.length ? s.join(', ') : from ? '' : '모든 분야', names('l').join(', '), names('y').join(', '), names('n')[0], o === '골고루' ? '' : o, names('m')[0]].filter(Boolean).join(' · ');
};
const filterOf = (f: ReturnType<typeof read>) => { const ps = f.path ? new Set(pathOf(f.path)?.posts ?? []) : null; return (q: Q) => f.s.includes(q.s) && f.l.includes(q.l) && f.y.includes(q.y) && (!ps || ps.has(q.p ?? '')) && (!f.post || q.p === f.post); };

// 고른 조건을 주소에 담는다. 주소를 그대로 보내면 받은 사람의 화면에도 같은 조건이 골라져 있다.
const query = () => {
  const d = new FormData(form), u = new URLSearchParams(), put = (k: string, v: string) => v && u.set(k, v);
  put('c', (d.getAll('s') as string[]).join(',')); put('l', (d.getAll('l') as string[]).join(',')); put('y', (d.getAll('y') as string[]).join(','));
  if (d.get('n') !== '10') put('n', String(d.get('n'))); if (d.get('o') !== 'mix') put('o', String(d.get('o'))); if (d.get('m') !== 'one') put('m', String(d.get('m')));
  put('path', String(d.get('path') ?? '')); put('post', String(d.get('post') ?? ''));
  const q = u.toString(); return q ? `?${q}` : '';
};
function applyQuery(u: URLSearchParams) {
  const set = (name: string, vals: string[]) => form.querySelectorAll<HTMLInputElement>(`input[name=${name}]`).forEach((i) => (i.checked = vals.includes(i.value)));
  const list = (k: string) => (u.get(k) ?? '').split(',').filter(Boolean);
  if (u.has('c')) set('s', list('c')); if (u.has('l')) set('l', list('l')); if (u.has('y')) set('y', list('y'));
  for (const [k, def] of [['n', '10'], ['o', 'mix'], ['m', 'one']]) { const v = u.get(k) ?? def, i = form.querySelector<HTMLInputElement>(`input[name=${k}][value="${CSS.escape(v)}"]`); if (i && !i.disabled) i.checked = true; }
  const sel = form.querySelector<HTMLSelectElement>('select[name=path]')!, p = u.get('path') ?? ''; sel.value = pathOf(p) ? p : '';
  form.querySelector<HTMLInputElement>('input[name=post]')!.value = /^[a-z0-9-]+$/.test(u.get('post') ?? '') ? u.get('post')! : '';
}

// 복습: 마지막으로 풀었을 때 틀린 문제와, 그런 문제가 많은 글
const wrongIds = () => Object.entries(store.get().q).filter(([, r]) => !r[2]).map(([id]) => Number(id));
function review() {
  const box = document.getElementById('review')!, rec = store.get().q, wrong = wrongIds();
  box.hidden = !wrong.length || !bank.length; if (box.hidden) return;
  box.querySelector('[data-n]')!.textContent = `마지막으로 풀었을 때 틀린 문제가 ${wrong.length}개 있습니다. 다시 풀어 맞히면 이 목록에서 빠집니다.`;
  const by = new Map<string, { done: number; bad: number }>();
  for (const q of bank) { const r = rec[q.i]; if (!q.p || !r || !posts[q.p]) continue; const x = by.get(q.p) ?? { done: 0, bad: 0 }; x.done++; if (!r[2]) x.bad++; by.set(q.p, x); }
  const top = [...by].filter(([, x]) => x.bad).sort((a, b) => b[1].bad - a[1].bad || b[1].bad / b[1].done - a[1].bad / a[1].done).slice(0, 5);
  box.querySelector('.reread')!.innerHTML = top.map(([s, x]) => `<li><a href="/posts/${s}/">${esc(posts[s])}</a><small>푼 문제 ${x.done}개 중 ${x.bad}개를 틀렸습니다. <a class="more" href="/quiz/?post=${s}&amp;go=1">이 글 문제 다시 풀기</a></small></li>`).join('');
  box.querySelector('h3')!.hidden = !top.length;
}

// 고르기 화면
function refresh() {
  const rec = store.get().q, f = read(), wrong = wrongIds().length;
  const badIn = form.querySelector<HTMLInputElement>('input[value="bad"]')!; badIn.disabled = !wrong; badIn.nextElementSibling!.textContent = wrong ? `틀린 문제만 (${wrong})` : '틀린 문제만'; if (!wrong && badIn.checked) form.querySelector<HTMLInputElement>('input[value="mix"]')!.checked = true;
  // 문제 은행을 받기 전에는 분야·난이도·형식만으로 센다. 공부 순서와 글은 은행을 받은 뒤에 센다.
  let c = 0; if (bank.length) c = bank.filter(filterOf(f)).length; else for (const s of f.s) for (const l of f.l) for (const y of f.y) c += boot.count[`${s}${l}${y}`] ?? 0;
  const waiting = !bank.length && (f.path || f.post);
  const out = form.querySelector('output')!, btn = form.querySelector<HTMLButtonElement>('.go .btn')!; btn.disabled = !waiting && !c;
  out.textContent = waiting ? '문제를 불러오는 중입니다' : !c ? '이 조건에 맞는 문제가 없습니다. 조건을 줄여 보세요' : f.o === 'bad' ? `조건에 맞는 문제 ${c.toLocaleString('ko-KR')}개 가운데 틀린 문제에서 뽑습니다` : c === boot.total ? `문제 ${c.toLocaleString('ko-KR')}개에서 뽑습니다` : `조건에 맞는 문제 ${c.toLocaleString('ko-KR')}개에서 뽑습니다`;
  const sel = form.querySelector<HTMLSelectElement>('select[name=path]')!; document.getElementById('path-note')!.hidden = !sel.value;
  form.querySelector('.go-sum')!.textContent = summary(sel);
  const pb = document.getElementById('post-only')!; pb.hidden = !f.post; if (f.post) pb.querySelector('b')!.textContent = posts[f.post] ?? f.post;
  if (bank.length) for (const li of document.querySelectorAll<HTMLElement>('#rec li')) { const all = bank.filter((q) => q.s === li.dataset.s), good = all.filter((q) => rec[q.i]?.[2]).length; li.querySelector('u')!.style.width = `${(good / all.length) * 100}%`; li.querySelector('em')!.textContent = `${good} / ${all.length}`; }
  document.getElementById('clear')!.hidden = !Object.keys(rec).length;
  const day = store.get().days[kst()], t = document.getElementById('today')!; t.textContent = day ? `오늘 ${day[1]}문제 중 ${day[0]}개 맞힘. 다시 풀기` : '오늘 문제 풀기';
  const sv = saved(), box = document.getElementById('resume')!; box.hidden = !sv; if (sv) box.querySelector('p')!.textContent = `${sv.title}, ${sv.ids.length}문제 중 ${Object.keys(sv.given).length}문제를 풀었습니다.`;
  review();
  if (!play) { const q = query(); if (location.search !== q && !new URLSearchParams(location.search).has('s')) history.replaceState(history.state, '', `/quiz/${q}`); }
}
const saved = (): Play | null => { try { const p = JSON.parse(localStorage.getItem(SAVE) ?? ''); return p?.ids?.length && !p.over && Object.keys(p.given).length ? p : null; } catch { return null; } };
const keep = () => { try { if (play && !play.over) localStorage.setItem(SAVE, JSON.stringify(play)); else localStorage.removeItem(SAVE); } catch {} };

// 주소에 문제 번호와 씨앗을 담는다. 이 주소를 받은 사람은 같은 학습지를 푼다.
const encode = (s: Sheet) => `${s.mode === 'paper' ? 'p' : 'o'}${s.seed.toString(36)}.${s.ids.map((i) => i.toString(36)).join('-')}`;
function decode(v: string): Sheet | null { const m = v.match(/^([op])([0-9a-z]{1,8})\.([0-9a-z-]+)$/); if (!m) return null; const ids = [...new Set(m[3].split('-').map((x) => parseInt(x, 36)))].filter((i) => byId(i)).slice(0, 100); return ids.length ? { mode: m[1] === 'p' ? 'paper' : 'one', seed: parseInt(m[2], 36), ids, title: '받은 학습지' } : null; }
const sheetUrl = (s: Sheet) => `/quiz/?s=${encode(s)}${s.back ? `&${s.back.t}=${s.back.id}` : ''}`;
const link = (s: Sheet) => location.origin + sheetUrl(s);

function start(s: Sheet, push = true, from?: Play) {
  play = from ?? { ...s, given: {}, ok: {}, k: 0, over: false };
  if (push) history.pushState({ quiz: 1 }, '', sheetUrl(play));
  setup.hidden = true; run.hidden = false; keep(); if (play.mode === 'paper') paper(); else one();
}
function home(push = true) { play = null; cur = null; run.hidden = true; run.replaceChildren(); setup.hidden = false; if (push) history.pushState({}, '', `/quiz/${query()}`); refresh(); scrollTo({ top: 0 }); }

const head = (right: string) => { const h = document.createElement('div'); h.innerHTML = `<div class="run-h"><h1>${esc(play!.title)}</h1><p>${right}</p></div><div class="track" aria-hidden="true">${play!.ids.map((id, i) => `<i class="${play!.mode === 'one' && id in play!.ok ? (play!.ok[id] ? 'ok' : 'no') : play!.mode === 'paper' && id in play!.given ? 'on' : i === play!.k && play!.mode === 'one' ? 'now' : ''}"></i>`).join('')}</div>`; return h; };
const opts = (q: Q, grade: boolean) => ({ seed: play!.seed, posts, repo: boot.repo, grade, given: play!.given[q.i] });
const goodCount = (p: Play) => p.ids.filter((id) => p.ok[id]).length;

// 한 문제씩
function one() {
  const p = play!; if (p.k >= p.ids.length) return finish();
  const q = byId(p.ids[p.k])!, last = p.k === p.ids.length - 1, back = backLink(p.back);
  const foot = document.createElement('div'); foot.className = 'run-f'; foot.innerHTML = `<button class="btn" type="button" data-next hidden>${last ? '결과 보기' : '다음 문제'}</button><button class="more sp" type="button" data-stop>그만 풀기</button>${back}<p class="run-k">${q.y === 's' ? '답을 적고 Enter를 누르면 채점합니다.' : `숫자 키 1~${q.y === 'c' ? 4 : 2}로 답을 고릅니다.`} 채점한 뒤 Enter를 누르면 다음 문제로 갑니다.</p>`;
  const stat = () => `${p.k + 1} / ${p.ids.length}, ${S[q.s]} ${LEVEL[q.l]}${Object.keys(p.ok).length ? ` · 맞힌 문제 ${goodCount(p)}개` : ''}`;
  const was = q.i in p.ok; cur = card(q, { ...opts(q, true), sr: `${p.ids.length}문제 중 ${p.k + 1}번째 문제.`, onAnswer: (g, ok) => { p.given[q.i] = g; p.ok[q.i] = ok; store.mark(q.i, ok); keep(); foot.querySelector<HTMLElement>('[data-next]')!.hidden = false; (run.querySelectorAll('.track i')[p.k] as HTMLElement).className = ok ? 'ok' : 'no'; run.querySelector('.run-h p')!.textContent = stat(); foot.querySelector<HTMLElement>('[data-next]')!.focus({ preventScroll: true }); }, onFix: () => { p.ok[q.i] = true; store.mark(q.i, true, true); keep(); (run.querySelectorAll('.track i')[p.k] as HTMLElement).className = 'ok'; run.querySelector('.run-h p')!.textContent = stat(); } });
  if (was) { cur.reveal(true); foot.querySelector<HTMLElement>('[data-next]')!.hidden = false; } // 새로고침한 뒤에도 푼 문제는 푼 채로 보인다
  foot.querySelector('[data-next]')!.addEventListener('click', () => { p.k++; keep(); one(); });
  foot.querySelector('[data-stop]')!.addEventListener('click', () => home());
  run.replaceChildren(head(stat()), cur.el, foot); scrollTo({ top: 0 });
  // 새 문제가 나오면 문제 문장으로 초점을 옮긴다. 키보드와 화면 읽기 프로그램이 맨 위 메뉴부터 다시 지나가지 않아도 된다.
  if (was) foot.querySelector<HTMLElement>('[data-next]')!.focus({ preventScroll: true }); else cur.focus();
}

// 시험지
function paper() {
  const p = play!, list = document.createElement('div'); list.className = 'paper'; const cards: [Q, Card][] = [];
  const top = head(`${p.ids.length}문제`), marks = () => { p.ids.forEach((id, i) => ((top.querySelectorAll('.track i')[i] as HTMLElement).className = p.given[id] !== undefined && p.given[id] !== null ? 'on' : '')); const n = p.ids.filter((id) => p.given[id] !== undefined && p.given[id] !== null).length; foot.querySelector('output')!.textContent = `${p.ids.length}문제 중 ${n}문제를 풀었습니다`; };
  p.ids.forEach((id, n) => { const q = byId(id)!, c = card(q, { ...opts(q, false), sr: `${n + 1}번.`, onAnswer: (g) => { p.given[id] = g; keep(); marks(); } }); cards.push([q, c]); list.append(c.el); });
  const foot = document.createElement('div'); foot.className = 'run-f'; foot.innerHTML = `<button class="btn" type="button" data-grade>채점하기</button><output></output><button class="more sp" type="button" data-print>인쇄하기</button><button class="more" type="button" data-link>링크 복사</button><button class="more" type="button" data-stop>그만 풀기</button>${backLink(p.back)}`;
  const key = document.createElement('section'); key.className = 'key'; key.innerHTML = `<h2>정답과 해설</h2><ol>${p.ids.map((id, n) => { const q = byId(id)!; const no = q.y === 'c' ? `${orderOf(q, p.seed).indexOf(q.a as number) + 1}) ` : ''; return `<li><b>${n + 1}. ${no}${inline(answerText(q))}</b> ${inline(q.w)}</li>`; }).join('')}</ol>`;
  const sign = document.createElement('div'); sign.className = 'sign'; sign.innerHTML = '<span>이름</span><span>점수</span>'; // 인쇄할 때만 보인다
  run.replaceChildren(top, sign, list, foot, key); marks(); scrollTo({ top: 0 }); cards[0]?.[1].focus();
  foot.querySelector('[data-print]')!.addEventListener('click', () => print()); foot.querySelector('[data-link]')!.addEventListener('click', copy); foot.querySelector('[data-stop]')!.addEventListener('click', () => home());
  foot.querySelector('[data-grade]')!.addEventListener('click', () => { const left = p.ids.filter((id) => p.given[id] === undefined || p.given[id] === null).length; if (left && !confirm(`아직 안 푼 문제가 ${left}개 있습니다. 채점할까요?`)) return; for (const [q] of cards) { const g = p.given[q.i] ?? null; p.given[q.i] = g; p.ok[q.i] = isRight(q, g); store.mark(q.i, p.ok[q.i]); } finish(); });
}

async function copy() { try { await navigator.clipboard.writeText(link(play!)); toast('같은 학습지로 가는 링크를 복사했습니다'); } catch { prompt('아래 주소를 복사하세요', link(play!)); } }

// 결과
function finish() {
  const p = play!; p.over = true; keep(); const n = p.ids.length, good = goodCount(p); if (p.day) store.day(p.day, good, n);
  // 분야별 막대는 한 분야에 두 문제 이상 모였을 때만 보인다. 분야마다 한 문제씩이면 점수와 같은 말이다.
  const per = Object.keys(S).map((s) => ({ s, all: p.ids.filter((id) => byId(id)!.s === s) })).filter((x) => x.all.length);
  const bad = p.ids.filter((id) => !p.ok[id]).map((id) => byId(id)!);
  const say = good === n ? '모두 맞혔습니다' : good / n >= 0.8 ? '거의 다 알고 있습니다. 틀린 것만 다시 보세요' : good / n >= 0.5 ? '절반 넘게 맞혔습니다. 해설을 읽고 다시 풀어 보세요' : '아직 낯선 내용이 많습니다. 아래 해설부터 읽어 보세요';
  // 틀린 문제의 근거 글을 모아, 어느 글부터 다시 읽으면 좋은지 보여 준다.
  const reread = new Map<string, number>(); for (const q of bad) if (q.p && posts[q.p]) reread.set(q.p, (reread.get(q.p) ?? 0) + 1);
  const back = backLink(p.back), el = document.createElement('div');
  el.innerHTML = `<div class="score"><div><p class="score-n">${good} / ${n}</p><h1>${say}</h1></div>${per.length > 1 && per.length < n ? `<ul class="rec">${per.map(({ s, all }) => { const g = all.filter((id) => p.ok[id]).length; return `<li><b>${S[s]}</b><i><u style="width:${(g / all.length) * 100}%"></u></i><em>${g} / ${all.length}</em></li>`; }).join('')}</ul>` : ''}<div class="acts">${bad.length ? `<button class="btn" type="button" data-again>틀린 ${bad.length}문제 다시 풀기</button>` : ''}<button class="btn ${bad.length ? 'btn-2' : ''}" type="button" data-new>새 학습지</button><button class="btn btn-2" type="button" data-link>같은 학습지 링크 복사</button></div>${back ? `<p class="score-b">${back}</p>` : ''}</div>` +
    (reread.size ? `<section class="reread-r"><h2>다시 읽을 글</h2><p>틀린 문제의 해설은 아래 글에서 자세히 다룹니다.</p><ul class="reread">${[...reread].sort((a, b) => b[1] - a[1]).map(([s, k]) => `<li><a href="/posts/${s}/">${esc(posts[s])}</a><small>이 학습지에서 ${k}문제를 틀렸습니다</small></li>`).join('')}</ul></section>` : '') +
    (bad.length ? '<section class="wrongs"><h2>틀린 문제</h2><div class="paper"></div></section>' : '');
  run.replaceChildren(el); scrollTo({ top: 0 }); const list = el.querySelector('.paper');
  for (const q of bad) { const c = card(q, { ...opts(q, false), head: 'h3', quiet: true, onFix: () => { p.ok[q.i] = true; store.mark(q.i, true, true); } }); c.reveal(); list!.append(c.el); }
  el.querySelector('[data-again]')?.addEventListener('click', () => start({ ids: bad.map((q) => q.i), seed: Math.floor(Math.random() * 1e9), mode: p.mode, title: '틀린 문제 다시 풀기', back: p.back }));
  el.querySelector('[data-new]')!.addEventListener('click', () => home()); el.querySelector('[data-link]')!.addEventListener('click', copy); cur = null;
  el.querySelector<HTMLElement>('.score h1')!.setAttribute('tabindex', '-1'); el.querySelector<HTMLElement>('.score h1')!.focus();
}

// 고른 조건으로 학습지를 만든다
async function make() {
  const f = read(), btn = form.querySelector<HTMLButtonElement>('.go .btn')!; btn.disabled = true;
  try { await load(); } catch { btn.disabled = false; toast('문제를 불러오지 못했습니다. 연결을 확인하고 다시 눌러 주세요'); return; } btn.disabled = false;
  const rec = store.get().q, seed = Math.floor(Math.random() * 1e9), r = rng(seed); let pool = bank.filter(filterOf(f));
  if (!pool.length) { toast('이 조건에 맞는 문제가 없습니다'); refresh(); return; }
  if (f.o === 'bad') { pool = pool.filter((q) => rec[q.i] && !rec[q.i][2]); if (!pool.length) { toast('이 조건에는 틀린 문제가 없습니다'); return; } }
  const order = f.post ? [f.post] : f.path ? pathOf(f.path)!.posts : null, pick = (from: Q[], n: number) => (order ? inOrder(from, n, order, r) : draw(from, n, r));
  let qs: Q[]; if (f.o === 'new') { const fresh = pool.filter((q) => !rec[q.i]); qs = pick(fresh, f.n); if (qs.length < f.n) qs = [...qs, ...pick(pool.filter((q) => rec[q.i]), f.n - qs.length)]; if (order) qs = inOrder(qs, qs.length, order, r); } else qs = pick(pool, f.n);
  const names = f.s.length === Object.keys(S).length ? '모든 분야' : f.s.length <= 2 ? f.s.map((s) => S[s]).join(', ') : `${S[f.s[0]]} 외 ${f.s.length - 1}개 분야`;
  const title = f.post ? `이 글의 문제: ${posts[f.post] ?? f.post}` : f.path ? `공부 순서: ${pathOf(f.path)!.name}` : names;
  start({ ids: qs.map((q) => q.i), seed, mode: f.m, title, back: f.post ? { t: 'post', id: f.post } : f.path ? { t: 'path', id: f.path } : undefined });
}

form.addEventListener('change', refresh);
form.addEventListener('submit', (e) => { e.preventDefault(); make(); });
document.getElementById('post-only')!.querySelector('button')!.addEventListener('click', () => { form.querySelector<HTMLInputElement>('input[name=post]')!.value = ''; refresh(); form.querySelector<HTMLInputElement>('input[name=s]')!.focus(); });
document.getElementById('today')!.addEventListener('click', async () => {
  try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; } const d = kst(), seed = Number(d.replaceAll('-', '')), r = rng(seed);
  const pick = [...draw(bank.filter((q) => q.l === 1), 4, r), ...draw(bank.filter((q) => q.l === 2), 4, r), ...draw(bank.filter((q) => q.l === 3), 2, r)];
  start({ ids: pick.map((q) => q.i), seed, mode: 'one', title: `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 오늘의 문제`, day: d });
});
document.getElementById('redo')!.addEventListener('click', async () => {
  try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; } const f = read(), seed = Math.floor(Math.random() * 1e9), ids = new Set(wrongIds());
  const qs = draw(bank.filter((q) => ids.has(q.i)), f.n, rng(seed)); if (!qs.length) return;
  start({ ids: qs.map((q) => q.i), seed, mode: f.m, title: '틀린 문제 다시 풀기' });
});
document.querySelector('#resume button')!.addEventListener('click', async () => { const p = saved(); if (!p) return; try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; } start(p, true, p); });
document.getElementById('clear')!.addEventListener('click', () => { if (confirm('이 브라우저에 남은 학습지 기록을 모두 지울까요?')) { store.clear(); refresh(); toast('기록을 지웠습니다'); } });
addEventListener('keydown', (e) => {
  if (!play || play.mode !== 'one' || play.over || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, dialog')) return;
  if (cur?.press(e.key)) e.preventDefault(); else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON' && (e.target as HTMLElement).tagName !== 'A') { const b = run.querySelector<HTMLElement>('[data-next]:not([hidden])'); if (b) { e.preventDefault(); b.click(); } }
});
const route = async () => {
  const u = new URLSearchParams(location.search), v = u.get('s');
  if (!v) {
    if (!run.hidden) home(false); applyQuery(u); refresh();
    // 글 끝의 "이 글 문제 모두 풀기"처럼 go=1이 붙어 오면 바로 시작한다. 뒤로 가기를 누르면 조건이 골라진 고르기 화면이 나온다.
    if (u.get('go') === '1') { u.delete('go'); history.replaceState({}, '', `/quiz/${u.size ? `?${u}` : ''}`); if (u.has('post')) form.querySelector<HTMLInputElement>('input[name=n][value="50"]')!.checked = true; await make(); }
    return;
  }
  if (play && encode(play) === v) return; try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; }
  const s = decode(v), p = saved(), b = u.get('post') ? { t: 'post' as const, id: u.get('post')! } : u.get('path') ? { t: 'path' as const, id: u.get('path')! } : undefined;
  if (s) start({ ...s, back: b }, false, p && encode(p) === v ? p : undefined); else { history.replaceState({}, '', '/quiz/'); toast('학습지 주소가 올바르지 않습니다'); }
};
addEventListener('popstate', () => { play = null; route(); });
{ const h = location.hash.slice(1), box = h && form.querySelector<HTMLInputElement>(`input[name=s][value="${CSS.escape(h)}"]`); if (box) { box.checked = true; history.replaceState({}, '', `/quiz/?c=${h}`); } } // 예전 주소 /quiz/#linux 도 그 분야를 골라 둔다
route(); load().then(refresh).catch(() => {});
