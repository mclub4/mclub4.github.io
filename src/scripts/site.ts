// 모든 화면에서 쓰는 것: 밝기 바꾸기, 검색, 코드 복사
const root = document.documentElement;
document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
  const t = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch {}
});

type Doc = { u: string; t: string; d: string; s: string; k: string; b: string }; // 주소, 제목, 소개, 분야, 검색어, 본문
const dlg = document.querySelector<HTMLDialogElement>('dialog.find')!;
const input = dlg.querySelector('input')!, out = dlg.querySelector('ul')!;
let docs: Doc[] | null = null, on = -1;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function open() {
  if (dlg.open) return;
  dlg.showModal(); input.focus(); input.select();
  if (!docs) {
    out.innerHTML = '<li class="none">글 목록을 불러오는 중입니다.</li>';
    try { docs = await (await fetch('/search.json')).json(); } catch { out.innerHTML = '<li class="none">글 목록을 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.</li>'; return; }
  }
  draw();
}

const mark = (s: string, words: string[]) => {
  let h = esc(s);
  for (const w of words) if (w) h = h.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`);
  return h;
};
// 본문에서 찾은 곳 앞뒤를 잘라 보여 준다. 낱말 가운데서 자르지 않는다.
const cut = (b: string, at: number, n: number) => {
  let i = Math.max(0, at - 30), j = Math.min(b.length, at + n + 70);
  if (i > 0) { const k = b.indexOf(' ', i); i = k >= 0 && k < at ? k + 1 : i; }
  if (j < b.length) { const k = b.lastIndexOf(' ', j); j = k > at + n ? k : j; }
  return (i > 0 ? '… ' : '') + b.slice(i, j) + (j < b.length ? ' …' : '');
};
function draw() {
  if (!docs) return;
  const q = input.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean);
  on = -1;
  const hits = docs.map((d) => {
    if (!words.length) return { d, n: 1, ex: d.d };
    let n = 0, ex = d.d;
    for (const w of words) {
      const t = d.t.toLowerCase().includes(w), k = d.k.toLowerCase().includes(w), s = d.d.toLowerCase().includes(w), at = d.b.toLowerCase().indexOf(w);
      if (!t && !k && !s && at < 0) return { d, n: 0, ex };
      n += (t ? 12 : 0) + (k ? 6 : 0) + (s ? 4 : 0) + (at >= 0 ? 1 : 0);
      if (!s && at >= 0) ex = cut(d.b, at, w.length);
    }
    return { d, n, ex };
  }).filter((h) => h.n > 0).sort((a, b) => b.n - a.n).slice(0, words.length ? 20 : 8);
  out.innerHTML = hits.length
    ? hits.map(({ d, ex }) => `<li role="option"><a href="${d.u}"><b>${mark(d.t, words)}</b><span>${esc(d.s)} · ${mark(ex, words)}</span></a></li>`).join('')
    : `<li class="none">‘${esc(input.value.trim())}’이(가) 들어간 글이 없습니다. 낱말을 줄여 다시 찾아 보세요.</li>`;
}
input.addEventListener('input', draw);
dlg.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); dlg.close(); return; } // 글자가 있어도 한 번에 닫는다
  const links = [...out.querySelectorAll('a')];
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && links.length) {
    e.preventDefault(); links[on]?.classList.remove('on');
    on = (on + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
    links[on].classList.add('on'); links[on].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); (links[on] ?? links[0])?.click(); }
});
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
document.querySelectorAll('[data-find]').forEach((b) => b.addEventListener('click', open));
addEventListener('keydown', (e) => {
  const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
  if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) { e.preventDefault(); open(); }
});

// 코드 복사. 터미널 예시는 $ 와 # 뒤의 명령만 복사한다.
document.querySelectorAll<HTMLPreElement>('.prose pre.astro-code').forEach((pre) => {
  const box = document.createElement('div'); box.className = 'code'; pre.replaceWith(box); box.append(pre);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'copy'; b.textContent = '복사';
  b.addEventListener('click', async () => {
    const all = pre.innerText, lines = all.split('\n'), cmds = lines.filter((l) => /^\s*[$#] /.test(l));
    const isTerm = ['console', 'shellsession'].includes(pre.dataset.language ?? '');
    try { await navigator.clipboard.writeText(isTerm && cmds.length ? cmds.map((l) => l.replace(/^\s*[$#] /, '')).join('\n') : all); b.textContent = '복사됨'; } catch { b.textContent = '복사 실패'; }
    setTimeout(() => (b.textContent = '복사'), 1500);
  });
  box.append(b);
});
