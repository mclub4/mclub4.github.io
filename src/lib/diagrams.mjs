// 글 속 그림을 그린다. 마크다운의 ```flow 같은 코드 블록에 적은 YAML을 받아 HTML을 돌려준다.
// 쓰는 법과 예시는 docs/diagrams.md 에 있다.
import { load } from 'js-yaml';

export const TONES = ['gray', 'red', 'orange', 'green', 'blue', 'brown', 'ink'];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const inl = (s) =>
  esc(s).trim()
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, '<br>')
    // 점이나 빗금으로 이어진 긴 이름(도메인, 경로)은 좁은 화면에서 그 자리에서 줄을 바꿀 수 있게 한다
    .replace(/[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+){3,}/g, (w) => (w.length < 24 ? w : w.replace(/([./])(?=[A-Za-z0-9_-])/g, '$1<wbr>')));
const plain = (s) => String(s ?? '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
const tone = (t, fallback = 'gray') => {
  const v = t ?? fallback;
  if (!TONES.includes(v)) throw new Error(`tone은 ${TONES.join(', ')} 중 하나여야 합니다: ${v}`);
  return `t-${v}`;
};
const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const num = (v, name) => { need(typeof v === 'number' && Number.isFinite(v), `${name}은(는) 숫자여야 합니다: ${v}`); return v; };
// "제목 | 설명" 한 줄 표기도 받는다.
const item = (x) => {
  if (x && typeof x === 'object') return x;
  const [t, ...d] = String(x ?? '').split(' | ');
  return { t, d: d.join(' | ') || undefined };
};
const list = (v, name, min = 1) => { need(Array.isArray(v) && v.length >= min, `${name} 목록이 필요합니다(최소 ${min}개)`); return v; };
const pct = (n) => `${Math.round(n * 1000) / 1000}%`;
let uid = 0;

const box = (s, extra = '') =>
  `<div class="bx ${tone(s.tone)}${extra}"><b>${inl(s.t)}</b>${s.d ? `<span>${inl(s.d)}</span>` : ''}</div>`;
const arrow = (label) => `<div class="ar" aria-hidden="${label ? 'false' : 'true'}"><i></i>${label ? `<em>${inl(label)}</em>` : ''}</div>`;

const steps = (arr, dir) => {
  const s = arr.map(item);
  return `<div class="fl fl-${dir}">${s.map((x, i) => box(x) + (i < s.length - 1 ? arrow(x.next) : '')).join('')}</div>`;
};

const kinds = {
  // 차례대로 일어나는 일
  flow(o) {
    const s = list(o.steps, 'steps', 2);
    const dir = o.dir ?? (s.length <= 4 ? 'right' : 'down');
    need(['right', 'down'].includes(dir), 'dir은 right 또는 down입니다');
    return steps(s, dir);
  },

  // 두세 가지를 나란히 견주기
  compare(o) {
    const p = list(o.panels, 'panels', 2);
    need(p.length <= 3, 'panels는 3개까지입니다');
    return `<div class="cp cp-${p.length}">${p.map((x) =>
      `<section class="pn ${tone(x.tone)}"><p class="pn-t">${inl(x.t)}</p>${x.sub ? `<p class="sub">${inl(x.sub)}</p>` : ''}` +
      (x.code ? `<pre>${esc(String(x.code).replace(/\n$/, ''))}</pre>` : '') +
      (x.steps ? steps(x.steps, 'down') : '') +
      (x.list ? `<ul>${x.list.map((l) => `<li>${inl(l)}</li>`).join('')}</ul>` : '') +
      (x.note ? `<p class="nt">${inl(x.note)}</p>` : '') + '</section>').join('')}</div>`;
  },

  // 되풀이되는 고리
  cycle(o) {
    const s = list(o.steps, 'steps', 3).map(item);
    need(s.length <= 6, 'cycle의 steps는 6개까지입니다');
    const n = s.length, W = 1000, H = n > 4 ? 620 : 520, rx = 330, ry = H / 2 - 74;
    const at = (a) => [W / 2 + rx * Math.cos(a), H / 2 + ry * Math.sin(a)];
    const a0 = -Math.PI / 2, st = (Math.PI * 2) / n;
    const heads = s.map((_, i) => {
      const a = a0 + st * (i + 0.5), [x, y] = at(a), [x2, y2] = at(a + 0.02);
      const r = (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI;
      return `<path d="M-13-13 13 0-13 13z" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${r.toFixed(1)})"/>`;
    }).join('');
    const boxes = s.map((x, i) => {
      const [px, py] = at(a0 + st * i);
      return `<div class="cy-n" style="left:${pct((px / W) * 100)};top:${pct((py / H) * 100)}">${box(x)}</div>`;
    }).join('');
    return `<div class="cy cy-${n} ${tone(o.tone, 'blue')}"><div class="cy-ring" style="aspect-ratio:${W}/${H}">` +
      `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><ellipse cx="${W / 2}" cy="${H / 2}" rx="${rx}" ry="${ry}"/>${heads}</svg>${boxes}` +
      (o.center ? `<p class="cy-c">${inl(o.center)}</p>` : '') + `</div><div class="cy-list">${steps(s, 'down')}<p class="cy-back">${inl(o.center || '처음으로 돌아가 되풀이합니다')}</p></div></div>`;
  },

  // 위에서 아래로 쌓인 층
  layers(o) {
    const l = list(o.layers, 'layers', 2).map(item);
    return `<div class="ly">${l.map((x, i) =>
      `<div class="ly-r ${tone(x.tone)}"><b>${inl(x.t)}</b><div>${x.d ? `<span>${inl(x.d)}</span>` : ''}` +
      (x.items ? `<ul>${x.items.map((t) => `<li>${inl(t)}</li>`).join('')}</ul>` : '') + `</div></div>` +
      (x.next && i < l.length - 1 ? arrow(x.next) : '')).join('')}</div>`;
  },

  // 서로 주고받는 순서
  seq(o) {
    const actors = list(o.actors, 'actors', 2).map(item);
    const names = actors.map((a) => plain(a.t)), n = names.length;
    need(n <= 5, 'actors는 5명까지입니다');
    const at = (v) => { const i = typeof v === 'number' ? v : names.indexOf(plain(v)); need(i >= 0 && i < n, `actors에 없는 이름입니다: ${v}`); return i; };
    const c = (i) => ((i + 0.5) / n) * 100;
    const rows = list(o.msgs, 'msgs').map((m) => {
      if (m.gap) return `<div class="sq-gap"><span>${inl(m.gap)}</span></div>`;
      if (m.note !== undefined) {
        const v = m.at === undefined ? [0, n - 1] : Array.isArray(m.at) ? m.at.map(at) : [at(m.at), at(m.at)];
        const a = Math.min(...v), b = Math.max(...v), w = 100 / n;
        // 한 명에게 붙는 메모는 글이 길면 옆 사람의 세로줄에 닿기 전까지 넓어진다
        const place = a !== b ? `margin-left:${pct(a * w + 0.6)};width:${pct((b - a + 1) * w - 1.2)}`
          : `width:max-content;min-width:${pct(w - 1.2)};` + (a === 0 ? `margin-left:0.6%;max-width:${pct(w * 1.45)}` : a === n - 1 ? `margin:0 0.6% 0 auto;max-width:${pct(w * 1.45)}` : `margin-left:${pct(c(a))};translate:-50%;max-width:${pct(w * 1.9)}`);
        return `<div class="sq-note ${tone(m.tone)}" style="${place}">${inl(m.note)}</div>`;
      }
      const a = at(m.from), b = at(m.to);
      need(a !== b, 'from과 to가 같습니다. 혼자 하는 일은 note로 적으세요');
      const cls = [tone(m.tone, 'blue'), a < b ? 'to-r' : 'to-l', m.dash ? 'dash' : '', m.lost ? 'lost' : ''].join(' ');
      // 이름표는 화살표보다 넓어도 된다. 그림의 가장자리까지만 넓힌다.
      const mid = (a + b + 1) / 2, wide = (2 * Math.min(mid, n - mid)) / Math.abs(a - b);
      return `<div class="sq-m ${cls}" style="margin-left:${pct(c(Math.min(a, b)))};width:${pct(Math.abs(c(a) - c(b)))}"><div style="max-width:${pct(wide * 100)}"><b>${inl(m.t)}</b>${m.d ? `<span>${inl(m.d)}</span>` : ''}</div><i></i></div>`;
    }).join('');
    return `<div class="sq" style="--n:${n}"><div class="sq-h">${actors.map((a) => `<div class="${tone(a.tone, 'ink')}"><b>${inl(a.t)}</b>${a.d ? `<span>${inl(a.d)}</span>` : ''}</div>`).join('')}</div>` +
      `<div class="sq-b">${names.map((_, i) => `<u style="left:${pct(c(i))}"></u>`).join('')}${rows}</div></div>`;
  },

  // 날짜나 시각 순서
  timeline(o) {
    return `<ol class="tl">${list(o.events, 'events', 2).map((e) =>
      `<li class="${tone(e.tone)}"><time>${inl(e.at)}</time><div><b>${inl(e.t)}</b>${e.d ? `<span>${inl(e.d)}</span>` : ''}</div></li>`).join('')}</ol>`;
  },

  // 시간 축 위의 구간
  spans(o) {
    const ax = o.axis || {}, from = num(ax.from ?? 0, 'axis.from'), to = num(ax.to, 'axis.to'), step = num(ax.step, 'axis.step');
    need(to > from && step > 0, 'axis의 범위가 이상합니다');
    const p = (v) => ((v - from) / (to - from)) * 100, ticks = [];
    for (let v = from; v <= to + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000);
    need(ticks.length <= 13, '눈금이 너무 많습니다. step을 키우세요');
    // 짧은 막대의 이름은 막대 옆에 쓴다. 옆에도 다른 막대가 있으면 좁은 화면에서는 줄 아래에 따로 적는다.
    const row = (r) => {
      const bars = list(r.bars, 'bars').map((b) => { const l = p(num(b.from, 'bars.from')), w = p(num(b.to, 'bars.to')) - l; need(w > 0, 'bars의 to가 from보다 커야 합니다'); return { b, l, w, tw: [...plain(b.t ?? '')].reduce((k, ch) => k + (ch.charCodeAt(0) > 0x2e80 ? 13 : 8), 18) }; });
      const free = (me, a, z) => a >= -4 && z <= 104 && !bars.some((x) => x !== me && x.l < z && x.l + x.w > a), notes = [];
      const spans = bars.map((x) => {
        const { b, l, w, tw } = x, need3 = tw / 2.9, slim = tw > w * 5; let c = '';
        if (b.t && tw > w * 2.9) {
          const right = free(x, l + w, l + w + need3), left = free(x, l - need3, l);
          if (right || left) c = ` tight${slim ? ' slim' : ''}${!right || (left && l + w > 62) ? ' lead' : ''}`; else { c = ` crowd${slim ? ' slim' : ''}`; notes.push(`<span class="${tone(b.tone, 'blue')}">${inl(b.t)}</span>`); }
        }
        return `<span class="${tone(b.tone, 'blue')}${c}" style="left:${pct(l)};width:${pct(w)}">${b.t ? `<em>${inl(b.t)}</em>` : ''}</span>`;
      });
      return `<div class="sp-r"><b>${inl(r.t)}</b><div class="sp-t">${ticks.map((v) => `<u style="left:${pct(p(v))}"></u>`).join('')}${spans.join('')}</div>${notes.length ? `<p class="sp-n">${notes.join('')}</p>` : ''}</div>`;
    };
    return `<div class="sp">${list(o.rows, 'rows').map(row).join('')}<div class="sp-r sp-ax"><b></b><div class="sp-t">${ticks.map((v, i) => `<i style="left:${pct(p(v))}">${v.toLocaleString('en-US')}${i === ticks.length - 1 ? esc(ax.unit ?? '') : ''}</i>`).join('')}</div></div></div>`;
  },

  // 비트나 바이트 칸
  bits(o) {
    return `<div class="bt">${list(o.rows, 'rows').map((r) => {
      const cells = list(r.cells, 'cells').map((c) => (c && typeof c === 'object' ? c : { v: c }));
      const g = r.groups;
      if (g) need(g.reduce((a, x) => a + num(x.n, 'groups.n'), 0) === cells.length, `groups의 n을 더하면 칸 수(${cells.length})와 같아야 합니다`);
      let k = 0; const gt = []; if (g) g.forEach((x) => { for (let i = 0; i < x.n; i++) gt[k++] = x.tone; });
      return `<div class="bt-r">${r.label ? `<p>${inl(r.label)}</p>` : ''}<div class="bt-c${cells.length > 16 ? ' many' : ''}" style="--n:${cells.length}">${cells.map((c, i) => `<span class="${tone(c.tone ?? gt[i])}">${inl(c.v)}</span>`).join('')}</div>` +
        (g ? `<div class="bt-g${cells.length > 16 ? ' many' : ''}" style="grid-template-columns:${g.map((x) => `minmax(0,${x.n}fr)`).join(' ')}">${g.map((x) => `<span class="${tone(x.tone)}">${inl(x.t)}</span>`).join('')}</div>` : '') +
        (r.note ? `<p class="nt">${inl(r.note)}</p>` : '') + '</div>';
    }).join('')}</div>`;
  },

  // 둥글게 이어진 칸(ring buffer)
  ring(o) {
    const n = num(o.size, 'size'); need(n >= 4 && n <= 16, 'size는 4~16입니다');
    const cells = o.cells || [], R = 190, r = 112, C = 300, f = (v) => v.toFixed(1);
    const P = (rad, a) => [C + rad * Math.cos(a), C + rad * Math.sin(a)];
    const seg = (Math.PI * 2) / n, a0 = -Math.PI / 2 - seg / 2, gap = 0.02;
    const parts = Array.from({ length: n }, (_, i) => {
      const c = cells[i] && typeof cells[i] === 'object' ? cells[i] : { t: cells[i] };
      const a = a0 + seg * i + gap, b = a0 + seg * (i + 1) - gap;
      const [x1, y1] = P(R, a), [x2, y2] = P(R, b), [x3, y3] = P(r, b), [x4, y4] = P(r, a), [tx, ty] = P((R + r) / 2, (a + b) / 2);
      return `<g class="${tone(c.tone)}${c.t == null || c.t === '' ? ' empty' : ''}"><path d="M${f(x1)} ${f(y1)}A${R} ${R} 0 0 1 ${f(x2)} ${f(y2)}L${f(x3)} ${f(y3)}A${r} ${r} 0 0 0 ${f(x4)} ${f(y4)}z"/>${c.t != null ? `<text x="${f(tx)}" y="${f(ty)}">${esc(plain(c.t))}</text>` : ''}</g>`;
    }).join('');
    const marks = (o.marks || []).map((m) => {
      const a = a0 + seg * (num(m.at, 'marks.at') + 0.5), [x1, y1] = P(R + 44, a), [x2, y2] = P(R + 8, a), [tx, ty] = P(R + 56, a);
      const cos = Math.cos(a), anc = Math.abs(cos) < 0.3 ? 'middle' : cos > 0 ? 'start' : 'end';
      const rot = ((a * 180) / Math.PI + 180).toFixed(1);
      return `<g class="mk ${tone(m.tone, 'red')}"><path class="ln" d="M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}"/><path d="M0 0-13-8-13 8z" transform="translate(${f(x2 - 2 * Math.cos(a))} ${f(y2 - 2 * Math.sin(a))}) rotate(${rot})"/><text x="${f(tx)}" y="${f(ty + (Math.sin(a) > 0.6 ? 8 : Math.sin(a) < -0.6 ? -4 : 0))}" style="text-anchor:${anc}">${esc(plain(m.t))}</text></g>`;
    }).join('');
    // 바깥 표식이 있는 쪽만 자리를 넓힌다.
    const pad = { l: 12, r: 12, t: 12, b: 12 };
    (o.marks || []).forEach((m) => {
      const a = a0 + seg * (m.at + 0.5), cx = Math.cos(a), cy = Math.sin(a), tw = [...plain(m.t)].reduce((k, ch) => k + (ch.charCodeAt(0) > 0x2e80 ? 20 : 12), 0);
      if (Math.abs(cx) < 0.3) { pad.l = Math.max(pad.l, tw / 2 - R + 8); pad.r = Math.max(pad.r, tw / 2 - R + 8); }
      else { const k = cx > 0 ? 'r' : 'l'; pad[k] = Math.max(pad[k], (R + 60) * Math.abs(cx) + tw - R + 8); }
      if (cy < -0.5) pad.t = Math.max(pad.t, 78); if (cy > 0.5) pad.b = Math.max(pad.b, 84);
    });
    const vb = [C - R - pad.l, C - R - pad.t, 2 * R + pad.l + pad.r, 2 * R + pad.t + pad.b].map((v) => Math.round(v));
    return `<div class="rg"><svg viewBox="${vb.join(' ')}" style="max-width:${Math.min(660, Math.round(vb[2] * 0.95))}px" role="img" aria-label="${esc(plain(o.title || '링 버퍼'))}">${parts}${marks}${o.center ? String(o.center).split('\n').map((t, i, a) => `<text class="ct" x="${C}" y="${C + (i - (a.length - 1) / 2) * 27}">${esc(plain(t))}</text>`).join('') : ''}</svg></div>`;
  },

  // 가지를 치는 나무
  tree(o) {
    need(o.root, 'root가 필요합니다');
    const circle = o.shape === 'circle', LH = circle ? 92 : 104; let leaf = 0, depth = 0; const nodes = [], edges = [];
    const width = (t) => [...plain(t)].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 16 : 9), 0);
    const walk = (nd, d) => {
      const x = nd && typeof nd === 'object' ? nd : item(nd); depth = Math.max(depth, d);
      const w = circle ? 56 : Math.max(84, Math.min(240, Math.max(width(x.t), width(x.d ?? '') * 0.86) + 30));
      const kids = (x.children || []).map((k) => walk(k, d + 1));
      let cx; if (kids.length) cx = (kids[0].x + kids[kids.length - 1].x) / 2; else { cx = leaf + w / 2; leaf += w + 22; }
      if (kids.length && kids.length === 1) cx = kids[0].x;
      const me = { x: cx, y: d * LH + (circle ? 32 : 34), w, h: circle ? 56 : x.d ? 62 : 44, n: x }; nodes.push(me);
      kids.forEach((k) => edges.push([me, k])); return me;
    };
    walk(o.root, 0);
    const minX = Math.min(...nodes.map((q) => q.x - q.w / 2)), maxX = Math.max(...nodes.map((q) => q.x + q.w / 2));
    const W = maxX - minX + 4, H = depth * LH + 72;
    // 휴대폰에서 글자가 작아질 만큼 넓은 그림은 들여쓴 목록으로 바꿔 보여 준다
    const wide = !circle && W > 345;
    return `<div class="tr${wide ? ' wide' : ''}"><svg viewBox="${(minX - 2).toFixed(1)} 0 ${W.toFixed(1)} ${H}" style="max-width:${Math.round(Math.min(W * 1.05, 860))}px" role="img" aria-label="${esc(plain(o.title || '나무 그림'))}">` +
      edges.map(([a, b]) => `<path class="ed" d="M${a.x.toFixed(1)} ${(a.y + a.h / 2).toFixed(1)}C${a.x.toFixed(1)} ${((a.y + b.y) / 2 + 8).toFixed(1)} ${b.x.toFixed(1)} ${((a.y + b.y) / 2 - 8).toFixed(1)} ${b.x.toFixed(1)} ${(b.y - b.h / 2).toFixed(1)}"/>`).join('') +
      nodes.map((q) => `<g class="${tone(q.n.tone)}">${circle ? `<circle cx="${q.x.toFixed(1)}" cy="${q.y}" r="28"/>` : `<rect x="${(q.x - q.w / 2).toFixed(1)}" y="${q.y - q.h / 2}" width="${q.w}" height="${q.h}" rx="8"/>`}<text x="${q.x.toFixed(1)}" y="${q.y + (q.n.d ? -9 : 0)}">${esc(plain(q.n.t))}</text>${q.n.d ? `<text class="sm" x="${q.x.toFixed(1)}" y="${q.y + 13}">${esc(plain(q.n.d))}</text>` : ''}</g>`).join('') + '</svg>' + (wide ? kinds.dirs({ items: [o.root] }) : '') + '</div>';
  },

  // 폴더나 프로세스처럼 들여 쓰는 목록
  dirs(o) {
    const row = (x) => { const v = typeof x === 'object' ? x : item(x); return `<li class="${tone(v.tone)}"><p><b>${inl(v.t)}</b>${v.d ? `<span>${inl(v.d)}</span>` : ''}</p>${v.children ? `<ul>${v.children.map(row).join('')}</ul>` : ''}</li>`; };
    return `<ul class="dr">${list(o.items, 'items').map(row).join('')}</ul>`;
  },

  // 크기 견주기
  bars(o) {
    const rows = list(o.rows, 'rows', 2), vs = rows.map((r) => num(r.v, 'rows.v')), max = o.max ?? Math.max(...vs), log = o.scale === 'log';
    const lo = log ? Math.log10(Math.min(...vs.filter((v) => v > 0))) - 0.4 : 0;
    const w = (v) => (log ? ((Math.log10(v) - lo) / (Math.log10(max) - lo)) * 100 : (v / max) * 100);
    return `<div class="br">${rows.map((r) => `<div class="br-r ${tone(r.tone, 'blue')}"><b>${inl(r.t)}</b><div><i style="width:${pct(Math.max(0.8, w(r.v)))}"></i><span>${inl(r.label ?? r.v)}</span></div></div>`).join('')}${log && !/로그/.test(`${o.desc ?? ''}${o.foot ?? ''}`) ? '<p class="nt">막대 길이는 로그 눈금입니다. 한 칸 차이가 열 배 차이일 수 있습니다.</p>' : ''}</div>`;
  },

  // 자유 배치 구성도. 좌표는 칸 단위
  map(o) {
    const [cols, rows] = list(o.size, 'size', 2).map((v) => num(v, 'size'));
    const U = 60, V = 44, W = cols * U, H = rows * V, id = `m${++uid}`;
    const nodes = list(o.nodes, 'nodes').map((q) => ({ w: 3, h: 2, ...q }));
    const by = Object.fromEntries(nodes.map((q) => [q.id, q]));
    nodes.forEach((q) => need(q.x >= 0 && q.y >= 0 && q.x + q.w <= cols + 0.01 && q.y + q.h <= rows + 0.01, `${q.id}가 그림 밖으로 나갑니다`));
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      need(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `${a.id}와 ${b.id}가 겹칩니다`);
    }
    const st = (x, y, w, h) => `left:${pct((x / cols) * 100)};top:${pct((y / rows) * 100)};width:${pct((w / cols) * 100)};height:${pct((h / rows) * 100)}`;
    const labels = [];
    // 한 상자의 같은 옆면에서 화살표가 여러 개 나가면 출발점을 벌려 선이 겹치지 않게 한다.
    const sideOf = (e) => { const a = by[e.from], b = by[e.to]; if (!a || !b) return ''; const gx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)), gy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h)); const h = e.side ? e.side === 'h' : gx * U >= gy * V; return `${e.from}${h ? (b.x > a.x ? 'r' : 'l') : b.y > a.y ? 'd' : 'u'}`; };
    const fan = {}; (o.edges || []).forEach((e) => { const k = sideOf(e); (fan[k] ??= []).push(e); });
    for (const k in fan) { const h = /[rl]$/.test(k); fan[k].sort((x, y) => (h ? by[x.to].y + by[x.to].h / 2 - by[y.to].y - by[y.to].h / 2 : by[x.to].x + by[x.to].w / 2 - by[y.to].x - by[y.to].w / 2)); }
    const path = (o.edges || []).map((e) => {
      const a = by[e.from], b = by[e.to]; need(a && b, `edges의 from/to가 nodes에 없습니다: ${e.from} → ${e.to}`);
      const ac = [a.x + a.w / 2, a.y + a.h / 2], bc = [b.x + b.w / 2, b.y + b.h / 2];
      const gx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)), gy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
      const horiz = e.side ? e.side === 'h' : gx * U >= gy * V; let p, q, mid;
      if (horiz) {
        const r = bc[0] > ac[0]; p = [r ? a.x + a.w : a.x, ac[1]]; q = [r ? b.x : b.x + b.w, bc[1]];
        const lo = Math.max(a.y, b.y), hi = Math.min(a.y + a.h, b.y + b.h); if (hi - lo > 0.4) p[1] = q[1] = (lo + hi) / 2;
      } else {
        const d = bc[1] > ac[1]; p = [ac[0], d ? a.y + a.h : a.y]; q = [bc[0], d ? b.y : b.y + b.h];
        const lo = Math.max(a.x, b.x), hi = Math.min(a.x + a.w, b.x + b.w); if (hi - lo > 0.4) p[0] = q[0] = (lo + hi) / 2;
      }
      const mates = fan[sideOf(e)] || [], straightLine = horiz ? Math.abs(p[1] - q[1]) < 0.01 : Math.abs(p[0] - q[0]) < 0.01;
      if (mates.length > 1 && !e.shift && !straightLine) { const off = (mates.indexOf(e) - (mates.length - 1) / 2) * Math.min(0.42, ((horiz ? a.h : a.w) * 0.6) / mates.length); if (horiz) p[1] += off; else p[0] += off; }
      if (e.shift) { if (horiz) { p[1] += e.shift; q[1] += e.shift; } else { p[0] += e.shift; q[0] += e.shift; } }
      const X = (v) => (v[0] * U).toFixed(1), Y = (v) => (v[1] * V).toFixed(1); let d;
      if (Math.abs(p[0] - q[0]) < 0.01 || Math.abs(p[1] - q[1]) < 0.01) { d = `M${X(p)} ${Y(p)}L${X(q)} ${Y(q)}`; mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; }
      else if (horiz) { const m = (p[0] + q[0]) / 2; d = `M${X(p)} ${Y(p)}L${X([m, 0])} ${Y(p)}L${X([m, 0])} ${Y(q)}L${X(q)} ${Y(q)}`; mid = [m, (p[1] + q[1]) / 2]; }
      else { const m = (p[1] + q[1]) / 2; d = `M${X(p)} ${Y(p)}L${X(p)} ${Y([0, m])}L${X(q)} ${Y([0, m])}L${X(q)} ${Y(q)}`; mid = [(p[0] + q[0]) / 2, m]; }
      if (e.t) {
        const tw = Math.max(...String(e.t).split('\n').map((x) => [...plain(x)].reduce((k, ch) => k + (ch.charCodeAt(0) > 0x2e80 ? 13 : 8), 14)));
        const straight = Math.abs(p[1] - q[1]) < 0.01, gap = Math.abs(p[0] - q[0]) * U * 0.82;
        need(!(straight && gap < tw + 26), `${e.from} → ${e.to} 화살표가 짧아 글자 "${plain(e.t)}"에 가려집니다. 상자 사이를 ${((tw + 30) / (U * 0.82)).toFixed(1)}칸 넘게 벌리세요`);
      }
      if (e.t) labels.push(`<em class="${tone(e.tone)}" style="left:${pct((mid[0] / cols) * 100)};top:${pct((mid[1] / rows) * 100)}">${inl(e.t)}</em>`);
      const tn = e.tone ?? 'gray';
      return `<path class="ed ${tone(e.tone)}${e.dash ? ' dash' : ''}" d="${d}"${e.plain ? '' : ` marker-end="url(#${id}-${tn})"`}${e.both ? ` marker-start="url(#${id}-${tn})"` : ''}/>`;
    }).join('');
    const used = [...new Set((o.edges || []).map((e) => e.tone ?? 'gray'))];
    return `<div class="mp" tabindex="0" role="group" aria-label="${esc(plain(o.title || '구성도'))}"><div class="mp-i" style="aspect-ratio:${W}/${H};min-width:${Math.min(W, 620)}px">` +
      (o.groups || []).map((g) => `<div class="mp-g ${tone(g.tone)}" style="${st(g.x, g.y, g.w, g.h)}"><b>${inl(g.t)}</b></div>`).join('') +
      `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs>${used.map((t) => `<marker id="${id}-${t}" class="${tone(t)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"/></marker>`).join('')}</defs>${path}</svg>` +
      nodes.map((q) => `<div class="mp-n" style="${st(q.x, q.y, q.w, q.h)}">${box(q)}</div>`).join('') + labels.join('') + '</div></div>' + (W > 330 ? '<p class="mp-h">그림이 화면보다 넓습니다. 옆으로 밀어서 보세요.</p>' : '');
  },

  // 손으로 만져 보는 도구. 화면 쪽 코드는 src/scripts/widgets.ts
  widget(o) {
    need(typeof o.name === 'string', 'name이 필요합니다');
    const { title, desc, foot, name, ...rest } = o;
    return `<div class="wg" data-widget="${esc(name)}" data-props="${esc(JSON.stringify(rest))}"><noscript>이 도구는 자바스크립트를 켜야 움직입니다.</noscript></div>`;
  },
};

export const KINDS = Object.keys(kinds);

export function renderDiagram(kind, source) {
  const o = load(source);
  need(o && typeof o === 'object' && !Array.isArray(o), 'YAML 객체가 필요합니다');
  const body = kinds[kind](o);
  const cap = o.title || o.desc ? `<figcaption>${o.title ? `<strong>${inl(o.title)}</strong>` : ''}${o.desc ? `<span>${inl(o.desc)}</span>` : ''}</figcaption>` : '';
  return `<figure class="dg dg-${kind}">${cap}<div class="dg-b">${body}</div>${o.foot ? `<p class="dg-f">${inl(o.foot)}</p>` : ''}</figure>`;
}
