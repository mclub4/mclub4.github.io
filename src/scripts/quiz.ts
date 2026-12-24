// 학습지 화면: 고르기 → 풀기(한 문제씩 / 시험지) → 결과
import { answerText, card, inline, isRight, orderOf, rng, shuffle, store, LEVEL, type Card, type Given, type Q } from './quiz-core';

const root = document.getElementById('quiz')!, boot = JSON.parse(root.dataset.boot!) as { total: number; names: Record<string, string>; count: Record<string, number>; repo: string };
const setup = document.getElementById('setup')!, run = document.getElementById('run')!, form = document.getElementById('pick') as HTMLFormElement, S = boot.names;
type Sheet = { ids: number[]; seed: number; mode: 'one' | 'paper'; title: string; day?: string };
type Play = Sheet & { given: Record<number, Given>; ok: Record<number, boolean>; k: number; over: boolean };
const SAVE = 'quiz:now';
let bank: Q[] = [], posts: Record<string, string> = {}, play: Play | null = null, cur: Card | null = null;

let loading: Promise<void> | null = null;
const load = () => (loading ??= fetch('/quiz/bank.json').then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }).then((d) => { bank = d.q; posts = d.posts; }).catch((e) => { loading = null; throw e; }));
const byId = (id: number) => bank.find((q) => q.i === id);
const toast = (t: string) => { document.querySelector('.toast')?.remove(); const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), 2600); };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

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

const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const read = () => { const d = new FormData(form); const s = d.getAll('s') as string[], l = d.getAll('l').map(Number); return { s: s.length ? s : Object.keys(S), l: l.length ? l : [1, 2, 3], n: Number(d.get('n')), o: d.get('o') as string, m: d.get('m') as 'one' | 'paper' }; };

// 고르기 화면
function refresh() {
  const rec = store.get().q, f = read(), wrong = Object.values(rec).filter((r) => !r[2]).length;
  const badIn = form.querySelector<HTMLInputElement>('input[value="bad"]')!; badIn.disabled = !wrong; badIn.nextElementSibling!.textContent = wrong ? `틀린 문제만 (${wrong})` : '틀린 문제만'; if (!wrong && badIn.checked) form.querySelector<HTMLInputElement>('input[value="mix"]')!.checked = true;
  let c = 0; for (const s of f.s) for (const l of f.l) c += boot.count[`${s}${l}`] ?? 0;
  const out = form.querySelector('output')!, btn = form.querySelector<HTMLButtonElement>('.go .btn')!; btn.disabled = !c;
  out.textContent = f.o === 'bad' ? '틀린 문제 중에서 뽑습니다' : c === boot.total ? `문제 ${c.toLocaleString('ko-KR')}개에서 뽑습니다` : `조건에 맞는 문제 ${c.toLocaleString('ko-KR')}개에서 뽑습니다`;
  if (bank.length) for (const li of document.querySelectorAll<HTMLElement>('#rec li')) { const all = bank.filter((q) => q.s === li.dataset.s), good = all.filter((q) => rec[q.i]?.[2]).length; li.querySelector('u')!.style.width = `${(good / all.length) * 100}%`; li.querySelector('em')!.textContent = `${good} / ${all.length}`; }
  document.getElementById('clear')!.hidden = !Object.keys(rec).length;
  const day = store.get().days[kst()], t = document.getElementById('today')!; t.textContent = day ? `오늘 ${day[1]}문제 중 ${day[0]}개 맞힘. 다시 풀기` : '오늘 문제 풀기';
  const sv = saved(), box = document.getElementById('resume')!; box.hidden = !sv; if (sv) box.querySelector('p')!.textContent = `${sv.title}, ${sv.ids.length}문제 중 ${Object.keys(sv.given).length}문제를 풀었습니다.`;
}
const saved = (): Play | null => { try { const p = JSON.parse(localStorage.getItem(SAVE) ?? ''); return p?.ids?.length && !p.over && Object.keys(p.given).length ? p : null; } catch { return null; } };
const keep = () => { try { if (play && !play.over) localStorage.setItem(SAVE, JSON.stringify(play)); else localStorage.removeItem(SAVE); } catch {} };

// 주소에 문제 번호와 씨앗을 담는다. 이 주소를 받은 사람은 같은 학습지를 푼다.
const encode = (s: Sheet) => `${s.mode === 'paper' ? 'p' : 'o'}${s.seed.toString(36)}.${s.ids.map((i) => i.toString(36)).join('-')}`;
function decode(v: string): Sheet | null { const m = v.match(/^([op])([0-9a-z]{1,8})\.([0-9a-z-]+)$/); if (!m) return null; const ids = [...new Set(m[3].split('-').map((x) => parseInt(x, 36)))].filter((i) => byId(i)).slice(0, 100); return ids.length ? { mode: m[1] === 'p' ? 'paper' : 'one', seed: parseInt(m[2], 36), ids, title: '받은 학습지' } : null; }
const link = (s: Sheet) => `${location.origin}/quiz/?s=${encode(s)}`;

function start(s: Sheet, push = true, from?: Play) {
  play = from ?? { ...s, given: {}, ok: {}, k: 0, over: false };
  if (push) history.pushState({ quiz: 1 }, '', `/quiz/?s=${encode(play)}`);
  setup.hidden = true; run.hidden = false; keep(); if (play.mode === 'paper') paper(); else one();
}
function home(push = true) { play = null; cur = null; run.hidden = true; run.replaceChildren(); setup.hidden = false; if (push) history.pushState({}, '', '/quiz/'); refresh(); scrollTo({ top: 0 }); }

const head = (right: string) => { const h = document.createElement('div'); h.innerHTML = `<div class="run-h"><h1>${esc(play!.title)}</h1><p>${right}</p></div><div class="track" aria-hidden="true">${play!.ids.map((id, i) => `<i class="${play!.mode === 'one' && id in play!.ok ? (play!.ok[id] ? 'ok' : 'no') : play!.mode === 'paper' && id in play!.given ? 'on' : i === play!.k && play!.mode === 'one' ? 'now' : ''}"></i>`).join('')}</div>`; return h; };
const opts = (q: Q, grade: boolean) => ({ seed: play!.seed, posts, repo: boot.repo, grade, given: play!.given[q.i] });

// 한 문제씩
function one() {
  const p = play!; if (p.k >= p.ids.length) return finish();
  const q = byId(p.ids[p.k])!, last = p.k === p.ids.length - 1;
  const foot = document.createElement('div'); foot.className = 'run-f'; foot.innerHTML = `<button class="btn" type="button" data-next hidden>${last ? '결과 보기' : '다음 문제'}</button><button class="more sp" type="button" data-stop>그만 풀기</button>`;
  const was = q.i in p.ok; cur = card(q, { ...opts(q, true), onAnswer: (g, ok) => { p.given[q.i] = g; p.ok[q.i] = ok; store.mark(q.i, ok); keep(); foot.querySelector<HTMLElement>('[data-next]')!.hidden = false; (run.querySelectorAll('.track i')[p.k] as HTMLElement).className = ok ? 'ok' : 'no'; foot.querySelector<HTMLElement>('[data-next]')!.focus({ preventScroll: true }); }, onFix: () => { p.ok[q.i] = true; store.mark(q.i, true, true); keep(); (run.querySelectorAll('.track i')[p.k] as HTMLElement).className = 'ok'; } });
  if (was) { cur.reveal(); foot.querySelector<HTMLElement>('[data-next]')!.hidden = false; } // 새로고침한 뒤에도 푼 문제는 푼 채로 보인다
  foot.querySelector('[data-next]')!.addEventListener('click', () => { p.k++; keep(); one(); });
  foot.querySelector('[data-stop]')!.addEventListener('click', () => home());
  run.replaceChildren(head(`${p.k + 1} / ${p.ids.length}, ${S[q.s]} ${LEVEL[q.l]}`), cur.el, foot); scrollTo({ top: 0 });
}

// 시험지
function paper() {
  const p = play!, list = document.createElement('div'); list.className = 'paper'; const cards: [Q, Card][] = [];
  const top = head(`${p.ids.length}문제`), marks = () => { p.ids.forEach((id, i) => ((top.querySelectorAll('.track i')[i] as HTMLElement).className = p.given[id] !== undefined && p.given[id] !== null ? 'on' : '')); const n = p.ids.filter((id) => p.given[id] !== undefined && p.given[id] !== null).length; foot.querySelector('output')!.textContent = `${p.ids.length}문제 중 ${n}문제를 풀었습니다`; };
  for (const id of p.ids) { const q = byId(id)!, c = card(q, { ...opts(q, false), onAnswer: (g) => { p.given[id] = g; keep(); marks(); } }); cards.push([q, c]); list.append(c.el); }
  const foot = document.createElement('div'); foot.className = 'run-f'; foot.innerHTML = '<button class="btn" type="button" data-grade>채점하기</button><output></output><button class="more sp" type="button" data-print>인쇄하기</button><button class="more" type="button" data-link>링크 복사</button><button class="more" type="button" data-stop>그만 풀기</button>';
  const key = document.createElement('section'); key.className = 'key'; key.innerHTML = `<h2>정답과 해설</h2><ol>${p.ids.map((id, n) => { const q = byId(id)!; const no = q.y === 'c' ? `${orderOf(q, p.seed).indexOf(q.a as number) + 1}) ` : ''; return `<li><b>${n + 1}. ${no}${inline(answerText(q))}</b> ${inline(q.w)}</li>`; }).join('')}</ol>`;
  const sign = document.createElement('div'); sign.className = 'sign'; sign.innerHTML = '<span>이름</span><span>점수</span>'; // 인쇄할 때만 보인다
  run.replaceChildren(top, sign, list, foot, key); marks(); scrollTo({ top: 0 });
  foot.querySelector('[data-print]')!.addEventListener('click', () => print()); foot.querySelector('[data-link]')!.addEventListener('click', copy); foot.querySelector('[data-stop]')!.addEventListener('click', () => home());
  foot.querySelector('[data-grade]')!.addEventListener('click', () => { const left = p.ids.filter((id) => p.given[id] === undefined || p.given[id] === null).length; if (left && !confirm(`아직 안 푼 문제가 ${left}개 있습니다. 채점할까요?`)) return; for (const [q] of cards) { const g = p.given[q.i] ?? null; p.given[q.i] = g; p.ok[q.i] = isRight(q, g); store.mark(q.i, p.ok[q.i]); } finish(); });
}

async function copy() { try { await navigator.clipboard.writeText(link(play!)); toast('같은 학습지로 가는 링크를 복사했습니다'); } catch { prompt('아래 주소를 복사하세요', link(play!)); } }

// 결과
function finish() {
  const p = play!; p.over = true; keep(); const n = p.ids.length, good = p.ids.filter((id) => p.ok[id]).length; if (p.day) store.day(p.day, good, n);
  const per = Object.keys(S).map((s) => ({ s, all: p.ids.filter((id) => byId(id)!.s === s) })).filter((x) => x.all.length);
  const bad = p.ids.filter((id) => !p.ok[id]).map((id) => byId(id)!);
  const say = good === n ? '모두 맞혔습니다' : good / n >= 0.8 ? '거의 다 알고 있습니다. 틀린 것만 다시 보세요' : good / n >= 0.5 ? '절반 넘게 맞혔습니다. 해설을 읽고 다시 풀어 보세요' : '아직 낯선 내용이 많습니다. 아래 해설부터 읽어 보세요';
  const el = document.createElement('div');
  el.innerHTML = `<div class="score"><div><p class="score-n">${good} / ${n}</p><h1>${say}</h1></div><ul class="rec">${per.map(({ s, all }) => { const g = all.filter((id) => p.ok[id]).length; return `<li><b>${S[s]}</b><i><u style="width:${(g / all.length) * 100}%"></u></i><em>${g} / ${all.length}</em></li>`; }).join('')}</ul><div class="acts">${bad.length ? `<button class="btn" type="button" data-again>틀린 ${bad.length}문제 다시 풀기</button>` : ''}<button class="btn ${bad.length ? 'btn-2' : ''}" type="button" data-new>새 학습지</button><button class="btn btn-2" type="button" data-link>같은 학습지 링크 복사</button></div></div>${bad.length ? '<section class="wrongs"><h2>틀린 문제</h2><div class="paper"></div></section>' : ''}`;
  run.replaceChildren(el); scrollTo({ top: 0 }); const list = el.querySelector('.paper');
  for (const q of bad) { const c = card(q, { ...opts(q, false), head: 'h3', onFix: () => { p.ok[q.i] = true; store.mark(q.i, true, true); } }); c.reveal(); list!.append(c.el); }
  el.querySelector('[data-again]')?.addEventListener('click', () => start({ ids: bad.map((q) => q.i), seed: Math.floor(Math.random() * 1e9), mode: p.mode, title: '틀린 문제 다시 풀기' }));
  el.querySelector('[data-new]')!.addEventListener('click', () => home()); el.querySelector('[data-link]')!.addEventListener('click', copy); cur = null;
}

form.addEventListener('change', refresh);
form.addEventListener('submit', async (e) => {
  e.preventDefault(); const f = read(), btn = form.querySelector<HTMLButtonElement>('.go .btn')!; btn.disabled = true;
  try { await load(); } catch { btn.disabled = false; toast('문제를 불러오지 못했습니다. 연결을 확인하고 다시 눌러 주세요'); return; } btn.disabled = false;
  const rec = store.get().q, seed = Math.floor(Math.random() * 1e9), r = rng(seed); let pool = bank.filter((q) => f.s.includes(q.s) && f.l.includes(q.l));
  if (f.o === 'bad') { pool = pool.filter((q) => rec[q.i] && !rec[q.i][2]); if (!pool.length) { toast('이 조건에는 틀린 문제가 없습니다'); return; } }
  let qs: Q[]; if (f.o === 'new') { const fresh = pool.filter((q) => !rec[q.i]); qs = draw(fresh, f.n, r); if (qs.length < f.n) qs = [...qs, ...draw(pool.filter((q) => rec[q.i]), f.n - qs.length, r)]; } else qs = draw(pool, f.n, r);
  const names = f.s.length === Object.keys(S).length ? '모든 분야' : f.s.length <= 2 ? f.s.map((s) => S[s]).join(', ') : `${S[f.s[0]]} 외 ${f.s.length - 1}개 분야`;
  start({ ids: qs.map((q) => q.i), seed, mode: f.m, title: names });
});
document.getElementById('today')!.addEventListener('click', async () => {
  try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; } const d = kst(), seed = Number(d.replaceAll('-', '')), r = rng(seed);
  const pick = [...draw(bank.filter((q) => q.l === 1), 4, r), ...draw(bank.filter((q) => q.l === 2), 4, r), ...draw(bank.filter((q) => q.l === 3), 2, r)];
  start({ ids: pick.map((q) => q.i), seed, mode: 'one', title: `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 오늘의 문제`, day: d });
});
document.querySelector('#resume button')!.addEventListener('click', async () => { const p = saved(); if (!p) return; try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; } start(p, true, p); });
document.getElementById('clear')!.addEventListener('click', () => { if (confirm('이 브라우저에 남은 학습지 기록을 모두 지울까요?')) { store.clear(); refresh(); toast('기록을 지웠습니다'); } });
addEventListener('keydown', (e) => {
  if (!play || play.mode !== 'one' || play.over || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, dialog')) return;
  if (cur?.press(e.key)) e.preventDefault(); else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON' && (e.target as HTMLElement).tagName !== 'A') { const b = run.querySelector<HTMLElement>('[data-next]:not([hidden])'); if (b) { e.preventDefault(); b.click(); } }
});
const route = async () => { const v = new URLSearchParams(location.search).get('s'); if (!v) { if (!run.hidden) home(false); return; } if (play && encode(play) === v) return; try { await load(); } catch { toast('문제를 불러오지 못했습니다'); return; } const s = decode(v), p = saved(); if (s) start(s, false, p && encode(p) === v ? p : undefined); else { history.replaceState({}, '', '/quiz/'); toast('학습지 주소가 올바르지 않습니다'); } };
addEventListener('popstate', () => { play = null; route(); });
{ const h = location.hash.slice(1), box = h && form.querySelector<HTMLInputElement>(`input[name=s][value="${CSS.escape(h)}"]`); if (box) box.checked = true; } // /quiz/#linux 로 오면 그 분야를 골라 둔다
refresh(); route(); load().then(refresh).catch(() => {});
