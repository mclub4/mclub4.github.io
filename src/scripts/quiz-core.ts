// 학습지의 공통 부품: 문제 한 장 그리기, 채점, 섞기, 기록. 학습지 화면과 첫 화면, 글 끝의 확인 문제가 함께 쓴다.
export type Q = { i: number; s: string; l: 1 | 2 | 3; t: string; y: 'c' | 'o' | 's'; q: string; c?: string; o?: string[]; a: number | boolean | string; x?: string[]; w: string; p?: string };
export type Given = number | boolean | string | null; // null은 모르겠다고 넘긴 것

export const LEVEL = ['', '기초', '중급', '심화'];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
// 짧은 코드는 줄 끝에서 쪼개지 않는다. 코드 바로 뒤의 조사는 끊기지 않게 감싸고, 조사까지 합쳐 길면 코드 안의 빈칸에서 줄을 바꾼다.
export const inline = (s: string) => esc(s).replace(/`([^`]+)`(\*\*)?([가-힣]*)/g, (_, c, b = '', k) => `<code${c.length + 2 * k.length <= (k ? 18 : 20) ? ' class="nb"' : ''}>${c}</code>${b}${k ? `<span class="pt">${k}</span>` : ''}`).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');

// 같은 씨앗이면 언제나 같은 차례가 나온다.
export const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
export const shuffle = <T,>(arr: T[], r: () => number) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const orderOf = (q: Q, seed: number) => shuffle([0, 1, 2, 3], rng(seed ^ (q.i * 7919)));

// 짧게 적기 채점: 전각 문자, 대소문자, 감싼 따옴표·백틱, 맨 앞 프롬프트($), 겹친 빈칸, 기호 옆 빈칸, 끝의 마침표는 따지지 않는다.
const Q_MARK = /^[`'"‘’“”]+|[`'"‘’“”]+$/g;
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/[.。]$/, '').replace(Q_MARK, '').replace(/^\$\s+/, '').replace(/\s+/g, ' ').replace(/ ?([=:,;|/()[\]{}<>]) ?/g, '$1').replace(/[.。]$/, '').replace(Q_MARK, '');
const accepted = (q: Q) => [String(q.a), ...(q.x ?? [])].filter((v, i, a) => a.findIndex((w) => norm(w) === norm(v)) === i);
export const isRight = (q: Q, g: Given) => g !== null && (q.y === 's' ? accepted(q).some((v) => norm(v) === norm(String(g))) : g === q.a);
// 두 문자열이 한 글자만 다른지(바꾸기·더하기·빼기·이웃한 두 글자 바꿔 쓰기 하나). 오타를 알려 주는 데만 쓰고, 채점은 바꾸지 않는다.
const oneOff = (a: string, b: string) => {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
};
export const nearMiss = (q: Q, g: Given) => q.y === 's' && typeof g === 'string' && !isRight(q, g) && accepted(q).some((v) => norm(v).length >= 4 && /[a-z가-힣]/.test(norm(v)) && oneOff(norm(v), norm(g))); // 숫자 답은 한 자리만 달라도 다른 값이므로 알리지 않는다
export const answerText = (q: Q) => (q.y === 'c' ? q.o![q.a as number] : q.y === 'o' ? (q.a ? '맞다' : '아니다') : `\`${q.a}\``);
// 채점 문장에 넣을 정답. 객관식은 화면에 보이는 번호로 말한다.
const answerSay = (q: Q, ord: number[]) => (q.y === 'c' ? `${ord.indexOf(q.a as number) + 1}번` : q.y === 'o' ? `‘${q.a ? '맞다' : '아니다'}’` : `\`${q.a}\``);

// 기록은 이 브라우저에만 남는다. [맞힌 횟수, 틀린 횟수, 마지막에 맞혔는지, 시각]
type Rec = [number, number, 0 | 1, number];
type Store = { q: Record<string, Rec>; days: Record<string, [number, number]> };
const KEY = 'quiz:v1';
export const store = {
  get(): Store { try { const s = JSON.parse(localStorage.getItem(KEY) ?? ''); if (s && s.q) return { days: {}, ...s }; } catch {} return { q: {}, days: {} }; },
  set(s: Store) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} },
  mark(id: number, right: boolean, undo = false) { const s = this.get(), r: Rec = s.q[id] ?? [0, 0, 0, 0]; if (undo) r[1] = Math.max(0, r[1] - 1); if (right) r[0]++; else r[1]++; r[2] = right ? 1 : 0; r[3] = Date.now(); s.q[id] = r; this.set(s); },
  day(d: string, score: number, total: number) { const s = this.get(); if (!s.days[d]) { s.days[d] = [score, total]; this.set(s); } },
  clear() { try { localStorage.removeItem(KEY); } catch {} },
};

type CardOpts = { seed: number; posts?: Record<string, string>; head?: string; grade?: boolean; given?: Given | undefined; onAnswer?: (g: Given, right: boolean) => void; onFix?: () => void; repo?: string; skip?: boolean; quiet?: boolean; sr?: string };
export type Card = { el: HTMLElement; reveal: (quiet?: boolean) => void; press: (key: string) => boolean; answered: () => boolean; focus: () => void };

// 긴 로그는 터미널처럼 다음 줄로 넘긴다. 열을 맞춘 표는 줄을 넘기면 읽을 수 없으므로 옆으로 민다.
const wraps = (c: string) => { const l = c.split('\n'); return l.some((x) => x.length > 60) && l.filter((x) => /\S {2,}\S/.test(x)).length < 2; };

// 문제 한 장. grade가 true면 고르는 순간 채점하고, false면 고르기만 한다(시험지처럼 풀 때).
export function card(q: Q, o: CardOpts): Card {
  const el = document.createElement('article'), H = o.head ?? 'h2';
  el.className = 'q'; el.dataset.id = String(q.i);
  const ord = q.y === 'c' ? orderOf(q, o.seed) : [];
  const opts = q.y === 'c' ? ord.map((k, i) => `<button type="button" class="opt" data-v="${k}"><kbd>${i + 1}</kbd><span>${inline(q.o![k])}</span></button>`).join('')
    : q.y === 'o' ? '<button type="button" class="opt" data-v="true"><kbd>1</kbd><span>맞다</span></button><button type="button" class="opt" data-v="false"><kbd>2</kbd><span>아니다</span></button>' : '';
  const tid = `q${q.i}-${Math.floor(o.seed % 1e6)}-t`;
  el.innerHTML = `<${H} class="q-t" id="${tid}" tabindex="-1">${o.sr ? `<span class="q-sr">${esc(o.sr)} </span>` : ''}${inline(q.q)}</${H}>${q.c ? `<pre class="q-code${wraps(q.c) ? ' wrap' : ''}"${wraps(q.c) ? '' : ' tabindex="0"'}><code>${esc(q.c)}</code></pre>` : ''}` +
    (q.y === 's' ? `<form class="q-short"><input type="text" aria-label="답" aria-describedby="${tid}" placeholder="답을 적으세요" autocomplete="off" autocapitalize="off" spellcheck="false">${o.grade ? '<button class="btn">확인</button>' : ''}</form>` : `<div class="opts opts-${q.y}" role="group" aria-label="보기">${opts}</div>`) +
    `${o.grade && o.skip !== false ? '<button type="button" class="q-skip more">모르겠어요. 답 보기</button>' : ''}<p class="q-sr" role="status"></p><div class="q-why" hidden></div>`;
  let given: Given | undefined = o.given, done = false;
  const why = el.querySelector<HTMLElement>('.q-why')!, btns = [...el.querySelectorAll<HTMLButtonElement>('.opt')], input = el.querySelector('input');
  const val = (b: HTMLElement): Given => (q.y === 'c' ? Number(b.dataset.v) : b.dataset.v === 'true');
  const paint = () => btns.forEach((b) => b.setAttribute('aria-pressed', String(given !== undefined && val(b) === given)));
  const reveal = (quiet = o.quiet) => {
    if (done) return; done = true; const g = given === undefined ? null : given, ok = isRight(q, g); el.classList.add('done', ok ? 'ok' : 'no');
    // 정답과 고른 답을 색만으로 구분하지 않도록 글자로도 적는다.
    btns.forEach((b) => { b.disabled = true; const v = val(b), m = v === q.a ? '정답' : v === g ? '고른 답' : ''; if (v === q.a) b.classList.add('good'); else if (v === g) b.classList.add('bad'); if (m) b.insertAdjacentHTML('beforeend', `<em class="opt-m">${m}</em>`); });
    if (input) { input.value = String(g ?? ''); input.disabled = true; const b = el.querySelector<HTMLButtonElement>('.q-short button'); if (b) b.hidden = true; } el.querySelector('.q-skip')?.remove();
    // 짧게 적기: 적은 답과 정답을 나란히 보이고, 함께 인정하는 다른 표기와 한 글자 차이(오타일 수 있음)를 알려 준다.
    // "맞은 것으로 처리" 단추는 한 글자 차이일 때만 보인다. 전혀 다른 답을 스스로 맞은 것으로 바꾸지 않게 하려는 것이다.
    const alts = q.y === 's' ? accepted(q).slice(1) : [], near = nearMiss(q, g), fix = near && o.onFix, title = q.p && o.posts?.[q.p];
    const cmp = q.y === 's' ? `<p class="q-cmp">${!ok && typeof g === 'string' ? `적은 답은 <code>${esc(g)}</code>입니다.${near ? ' 정답과 한 글자만 다릅니다. 오타였다면 아래 단추로 맞은 것으로 처리하세요.' : ''}` : ''}${!ok && typeof g === 'string' && alts.length ? '<br>' : ''}${alts.length ? `이렇게 적어도 맞습니다: ${alts.map((v) => `<code>${esc(v)}</code>`).join(', ')}` : ''}</p>` : '';
    why.innerHTML = `<p class="q-r">${ok ? '맞았습니다' : `${g === null ? '' : '아쉽습니다. '}정답은 ${inline(answerSay(q, ord))}입니다`}</p>${cmp}<p>${inline(q.w)}</p><p class="q-l">${title ? `<a class="more" href="/posts/${q.p}/">근거 글 읽기: ${esc(title)}</a>` : ''}${fix ? '<button type="button" class="more fix">표기만 다릅니다. 맞은 것으로 처리</button>' : ''}${o.repo ? `<a class="more dim" href="${o.repo}/issues/new?title=${encodeURIComponent(`학습지 문제 ${q.i}번`)}" target="_blank" rel="noopener">문제가 이상한가요?</a>` : ''}</p>`;
    why.hidden = false;
    // 화면 읽기 프로그램에는 채점 결과만 짧게 알린다. 해설은 바로 뒤에 이어서 읽을 수 있다.
    if (!quiet) el.querySelector('.q-sr[role=status]')!.textContent = ok ? '맞았습니다.' : `${g === null ? '' : '틀렸습니다. '}정답은 ${answerSay(q, ord).replace(/[`‘’]/g, '')}입니다. 해설이 이어집니다.`;
    why.querySelector('.fix')?.addEventListener('click', (e) => { el.classList.replace('no', 'ok'); why.querySelector('.q-r')!.textContent = '맞은 것으로 처리했습니다'; why.querySelector('.q-cmp')?.remove(); (e.target as HTMLElement).remove(); o.onFix!(); });
  };
  const answer = (g: Given) => { if (done) return; given = g; paint(); if (o.grade) { reveal(); } o.onAnswer?.(g, isRight(q, g)); };
  btns.forEach((b) => b.addEventListener('click', () => answer(val(b))));
  el.querySelector('form')?.addEventListener('submit', (e) => { e.preventDefault(); const v = input!.value.trim(); if (v) answer(v); else input!.focus(); });
  if (!o.grade) input?.addEventListener('input', () => { given = input.value.trim() || undefined; o.onAnswer?.(given ?? null, isRight(q, given ?? null)); });
  if (input && typeof given === 'string') input.value = given;
  el.querySelector('.q-skip')?.addEventListener('click', () => answer(null));
  paint();
  // focus: 짧게 적기는 바로 적을 수 있게 입력 칸으로 옮긴다. 화면 읽기 프로그램은 입력 칸의 설명으로 문제 문장을 함께 읽는다.
  return { el, reveal, answered: () => given !== undefined, focus: () => (input && !done ? input : el.querySelector<HTMLElement>('.q-t')!).focus(), press: (key) => { if (done) return false; const b = btns[Number(key) - 1] ?? (q.y === 'o' ? btns[{ o: 0, x: 1 }[key.toLowerCase()] ?? -1] : undefined); if (!b) return false; b.click(); return true; } };
}
