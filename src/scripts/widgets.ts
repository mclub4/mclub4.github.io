// 글 속에서 만져 보는 도구. 마크다운의 ```widget 블록이 <div class="wg" data-widget="이름" data-props="…">가 된다.
type Props = Record<string, unknown>;
const num = (n: number, d = 0) => n.toLocaleString('ko-KR', { maximumFractionDigits: d });
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...kids); return e; };
const row = (...kids: (Node | string)[]) => h('div', { class: 'wg-row' }, ...kids);
const out = () => h('output', { class: 'wg-out', 'aria-live': 'polite' });
const dl = (pairs: [string, string][]) => { const d = h('dl', { class: 'wg-dl' }); for (const [k, v] of pairs) d.append(h('div', {}, h('dt', {}, k), h('dd', {}, v))); return d; };

// 종료 코드: 부모에게는 아래쪽 8비트만 전해진다
function exitcode(el: HTMLElement, p: Props) {
  const i = h('input', { type: 'number', value: String(p.value ?? 256), step: '1', inputmode: 'numeric' }), o = out(), t = h('p', { class: 'wg-hint' });
  const draw = () => {
    const n = Math.trunc(Number(i.value)); if (i.value === '' || !Number.isSafeInteger(n)) { o.textContent = '?'; t.textContent = '정수를 넣어 주세요.'; return; }
    const r = ((n % 256) + 256) % 256, k = (n - r) / 256; o.textContent = String(r);
    t.textContent = `${num(n)} = ${num(k)} × 256 + ${r}. 나머지 ${r}만 전해집니다. 부모는 ${r ? '실패' : '성공'}로 봅니다.`;
  };
  i.addEventListener('input', draw); el.append(row(h('label', {}, 'exit ', i), h('span', { class: 'wg-to' }, '→'), h('span', {}, '$? = ', o)), t); draw();
}

// chmod: 권한 아홉 칸과 숫자
function chmod(el: HTMLElement, p: Props) {
  let v = parseInt(String(p.value ?? 755), 8) & 0o777; const o = out(), t = h('p', { class: 'wg-hint' }), who = ['소유자', '그룹', '나머지'], what = ['읽기 r', '쓰기 w', '실행 x'], btn: HTMLButtonElement[] = [];
  const box = h('div', { class: 'wg-three' });
  who.forEach((w, g) => { const s = h('div', { role: 'group', 'aria-label': w }, h('b', {}, w)); what.forEach((x, k) => { const b = h('button', { type: 'button', class: 'chip' }, x); b.addEventListener('click', () => { v ^= 1 << (8 - (g * 3 + k)); draw(); }); btn.push(b); s.append(b); }); box.append(s); });
  const draw = () => { btn.forEach((b, i) => b.setAttribute('aria-pressed', String(!!(v & (1 << (8 - i)))))); const s = [...'rwxrwxrwx'].map((c, i) => (v & (1 << (8 - i)) ? c : '-')).join(''), d = [6, 3, 0].map((k) => (v >> k) & 7); o.textContent = d.join(''); t.textContent = `${s.match(/.../g)!.join(' ')}  =  ${d.map((n) => ([4, 2, 1].filter((x) => n & x).join('+') || '0')).join(', ')}`; };
  el.append(box, row(h('span', {}, 'chmod ', o)), t); draw();
}

// 서브넷: 주소/길이 → 네트워크, 쓸 수 있는 범위, 브로드캐스트
function cidr(el: HTMLElement, p: Props) {
  const [ip0, len0] = String(p.value ?? '192.0.2.0/24').split('/'), ip = h('input', { type: 'text', value: ip0, inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false' }), len = h('input', { type: 'range', min: '8', max: '32', value: len0 ?? '24' }), o = out(), res = h('div');
  const str = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
  const draw = () => {
    const L = Number(len.value), m = ip.value.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/), a = m?.slice(1).map(Number); o.textContent = `/${L}`;
    if (!a || a.some((x) => x > 255)) { res.replaceChildren(h('p', { class: 'wg-hint' }, '주소를 192.0.2.10처럼 적어 주세요.')); return; }
    const n = ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0, size = 2 ** (32 - L), net = Math.floor(n / size) * size, end = net + size - 1;
    res.replaceChildren(dl([['전체 주소', `${num(size)}개`], ['서버에 줄 수 있는 주소', L === 32 ? '1개' : L === 31 ? '2개(장비 두 대를 잇는 회선)' : `${num(size - 2)}개`], ['범위', L >= 31 ? (L === 32 ? str(net) : `${str(net)}, ${str(end)}`) : `${str(net + 1)} ~ ${str(end - 1)}`], ...(L < 31 ? ([['네트워크 주소', str(net)], ['브로드캐스트 주소', str(end)]] as [string, string][]) : [])]));
  };
  ip.addEventListener('input', draw); len.addEventListener('input', draw); len.setAttribute('aria-label', '네트워크 길이');
  el.append(row(h('label', {}, '주소 ', ip), o), len, res); draw();
}

// nice: 커널의 sched_prio_to_weight 표로 두 작업의 CPU 몫을 계산한다
const WEIGHT = [88761, 71755, 56483, 46273, 36291, 29154, 23254, 18705, 14949, 11916, 9548, 7620, 6100, 4904, 3906, 3121, 2501, 1991, 1586, 1277, 1024, 820, 655, 526, 423, 335, 272, 215, 172, 137, 110, 87, 70, 56, 45, 36, 29, 23, 18, 15];
function nice(el: HTMLElement, p: Props) {
  const init = Array.isArray(p.values) ? p.values.map(Number) : [0, 10], ins: HTMLInputElement[] = [], bars: [HTMLElement, HTMLElement, HTMLElement][] = [];
  const box = h('div', { class: 'wg-list' });
  ['A', 'B'].forEach((n, k) => { const i = h('input', { type: 'range', min: '-20', max: '19', value: String(init[k] ?? 0), 'aria-label': `작업 ${n}의 nice 값` }), v = h('b'), u = h('u'), t = h('em'); ins.push(i); bars.push([v, u, t]); i.addEventListener('input', draw); box.append(h('div', {}, h('p', { class: 'wg-line' }, h('span', {}, `작업 ${n}, nice `, v), t), i, h('div', { class: 'wg-bar' }, u))); });
  function draw() { const w = ins.map((i) => WEIGHT[Number(i.value) + 20]), s = w[0] + w[1]; bars.forEach(([v, u, t], k) => { v.textContent = ins[k].value; u.style.width = `${(w[k] / s) * 100}%`; t.textContent = `CPU ${((w[k] / s) * 100).toFixed(1)}%`; }); }
  el.append(box, h('p', { class: 'wg-hint' }, '코어 하나에서 두 작업이 쉬지 않고 CPU를 쓸 때의 계산값입니다.')); draw();
}

// 32비트 밀리초 카운터
function counter32(el: HTMLElement, p: Props) {
  const i = h('input', { type: 'range', min: '0', max: '60', step: '0.01', value: String(p.value ?? 49), 'aria-label': '켜 둔 날수' }), d = out(), res = h('div'), M = 2 ** 32;
  const draw = () => { const day = Number(i.value), ms = Math.round(day * 864e5), hh = Math.floor((ms % 864e5) / 36e5), mm = Math.floor((ms % 36e5) / 6e4); d.textContent = `${Math.floor(ms / 864e5)}일 ${hh}시간 ${mm}분`;
    res.replaceChildren(dl([['실제로 지난 시간', `${num(ms)}ms`], ['32비트에 남는 값', num(ms % M)], ['0으로 돌아간 횟수', `${Math.floor(ms / M)}번`]])); };
  i.addEventListener('input', draw); const b = [['넘치기 직전', 49.71], ['넘친 직후', 49.72]].map(([t, v]) => { const x = h('button', { type: 'button', class: 'chip' }, String(t)); x.addEventListener('click', () => { i.value = String(v); draw(); }); return x; });
  el.append(row(h('span', {}, '켜 둔 시간 ', d)), i, row(...b), res); draw();
}

// SLO: 30일 동안 실패해도 되는 양
function slo(el: HTMLElement, p: Props) {
  const list = ['99', '99.5', '99.9', '99.95', '99.99', '99.999'], res = h('div'), o = out(), n = h('input', { type: 'number', value: String(p.requests ?? 10000000), min: '1', step: '1000000' }); let v = String(p.value ?? '99.9'); if (!list.includes(v)) list.push(v);
  const bs = list.map((x) => { const b = h('button', { type: 'button', class: 'chip' }, `${x}%`); b.addEventListener('click', () => { v = x; draw(); }); return b; });
  const draw = () => { bs.forEach((b, i) => b.setAttribute('aria-pressed', String(list[i] === v))); const bad = Number((1 - Number(v) / 100).toFixed(8)), s = Math.round(30 * 86400 * bad * 10) / 10, H = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.round((s % 60) * 10) / 10; o.textContent = [H && `${H}시간`, m && `${m}분`, (ss || !(H + m)) && `${ss}초`].filter(Boolean).join(' '); const q = Math.max(0, Number(n.value) || 0); res.replaceChildren(dl([['30일 요청 수', `${num(q)}건`], ['실패해도 되는 요청', `${num(Math.floor(q * bad + 1e-6))}건`]])); };
  n.addEventListener('input', draw); el.append(row(...bs), row(h('span', {}, '30일 동안 멈춰도 되는 시간 ', o)), row(h('label', {}, '30일 요청 수 ', n)), res); draw();
}

// 링 버퍼: 여덟 칸
function ringbuffer(el: HTMLElement) {
  const N = 8, slot: string[] = Array(N).fill(''); let head = 0, tail = 0, n = 0, next = 0, over = true, say = '비어 있습니다. 값을 넣어 보세요.', hot = -1;
  const cells = h('ol', { class: 'wg-ring' }), t = h('p', { class: 'wg-say', 'aria-live': 'polite' }), name = (k: number) => String.fromCharCode(65 + (k % 26));
  const put = h('button', { type: 'button', class: 'btn' }, '하나 넣기'), fill = h('button', { type: 'button', class: 'btn btn-2' }, '가득 채우기'), get = h('button', { type: 'button', class: 'btn btn-2' }, '하나 꺼내기');
  const modes = [['오래된 값을 덮어쓴다', true], ['새 값을 버린다', false]].map(([s, v]) => { const b = h('button', { type: 'button', class: 'chip' }, String(s)); b.addEventListener('click', () => { over = v as boolean; draw(); }); return [b, v] as const; });
  const push = () => { const x = name(next++); if (n === N) { if (!over) { say = `가득 차서 새 값 ${x}를 버렸습니다.`; hot = -1; return; } const old = slot[tail]; tail = (tail + 1) % N; n--; say = `가장 오래된 ${old} 자리에 ${x}를 썼습니다.`; } else say = `${x}를 ${head}번 칸에 넣었습니다.`; hot = head; slot[head] = x; head = (head + 1) % N; n++; };
  const draw = () => { cells.replaceChildren(...slot.map((s, i) => { const li = h('li', { class: i === hot ? 'hot' : s ? 'full' : '' }, h('b', {}, s || '·'), h('small', {}, [i === head && 'head', i === tail && 'tail'].filter(Boolean).join(' ') || String(i))); return li; })); modes.forEach(([b, v]) => b.setAttribute('aria-pressed', String(v === over))); t.textContent = `${say} 지금 ${n}칸을 씁니다.`; get.disabled = !n; };
  put.addEventListener('click', () => { push(); draw(); }); fill.addEventListener('click', () => { while (n < N) push(); say = '여덟 칸이 가득 찼습니다. 하나 더 넣어 보세요.'; hot = -1; draw(); });
  get.addEventListener('click', () => { if (!n) return; say = `가장 먼저 들어온 ${slot[tail]}를 꺼냈습니다.`; slot[tail] = ''; tail = (tail + 1) % N; n--; hot = -1; draw(); });
  el.append(h('p', { class: 'wg-hint' }, '가득 찼을 때'), row(...modes.map(([b]) => b)), cells, t, row(put, fill, get)); draw();
}

// TOTP: 지금 시각으로 6자리를 직접 계산한다. 비밀 값은 RFC 6238의 시험용 값이다
function totp(el: HTMLElement, p: Props) {
  const secret = String(p.secret ?? '12345678901234567890'), o = out(), u = h('u'), t = h('div'); let last = -1;
  const code = async (step: number) => { const m = new ArrayBuffer(8), dv = new DataView(m); dv.setUint32(0, Math.floor(step / 2 ** 32)); dv.setUint32(4, step >>> 0); const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), s = new DataView(await crypto.subtle.sign('HMAC', k, m)), at = s.getUint8(19) & 15; return String((s.getUint32(at) & 0x7fffffff) % 1e6).padStart(6, '0'); };
  const tick = async () => { const now = Date.now() / 1000, step = Math.floor(now / 30), left = 30 - (now % 30); u.style.width = `${(left / 30) * 100}%`; if (step !== last) { last = step; o.textContent = (await code(step)).replace(/(...)(...)/, '$1 $2'); } t.replaceChildren(dl([['지금 시각(초)', num(Math.floor(now))], ['30으로 나눈 몫', num(step)], ['바뀌기까지', `${Math.ceil(left)}초`]])); };
  if (!globalThis.crypto?.subtle) { el.append(h('p', {}, '이 브라우저에서는 계산할 수 없습니다.')); return; }
  o.classList.add('wg-code'); o.removeAttribute('aria-live'); el.append(row(o), h('div', { class: 'wg-bar' }, u), t, h('p', { class: 'wg-hint' }, '인터넷을 끊어도 계속 바뀝니다. 비밀 값은 RFC 6238 문서에 실린 시험용 값입니다.')); tick(); setInterval(tick, 500);
}

const ALL: Record<string, (el: HTMLElement, p: Props) => void> = { exitcode, chmod, cidr, nice, counter32, slo, ringbuffer, totp };
export function start() {
  document.querySelectorAll<HTMLElement>('[data-widget]').forEach((el) => { el.replaceChildren(); ALL[el.dataset.widget!]?.(el, JSON.parse(el.dataset.props || '{}')); });
}
