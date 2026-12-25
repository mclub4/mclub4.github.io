// 읽기 목록 쪽: 순서 바꾸기(위로·아래로·맨 위로), 읽음 표시, 빼기, 요약만 보기, 내보내기·가져오기
import { usable, get, update, left, today, dayName, addMany, loadDocs, loadTldr, esc, inline, say, type Doc } from './reading-core';

const app = document.querySelector<HTMLElement>('[data-rl-app]')!;
const listEl = app.querySelector<HTMLOListElement>('[data-rl-items]')!, empty = app.querySelector<HTMLElement>('[data-rl-none]')!, count = app.querySelector<HTMLElement>('[data-rl-count]')!, help = app.querySelector<HTMLElement>('[data-rl-help]')!;
const out = app.querySelector<HTMLTextAreaElement>('#rl-out')!, inp = app.querySelector<HTMLTextAreaElement>('#rl-in')!;
const views = [...app.querySelectorAll<HTMLButtonElement>('[data-view]')];
let by = new Map<string, Doc>(), tl: Record<string, string[]> | null = null;
// 보기 방식은 주소에 남긴다(?view=sum). 새로 고침이나 링크로도 같은 보기가 열린다.
let view: 'full' | 'sum' = new URLSearchParams(location.search).get('view') === 'sum' ? 'sum' : 'full';

const ACT: Record<string, string> = { up: '위로', down: '아래로', top: '맨 위로', del: '빼기' };
function item(slug: string, i: number, n: number, read?: string) {
  const d = by.get(slug)!, t = esc(d.t), k = `<span class="rl-k">${i + 1}</span>`;
  if (view === 'sum') return `<li class="rl-it sum" data-s="${slug}">${k}<div class="rl-b"><a href="/posts/${slug}/"><b>${t}</b></a><div class="rl-s">${(tl?.[slug] ?? []).map((x) => `<p>${inline(x)}</p>`).join('')}</div></div></li>`;
  const btn = (a: string, txt: string, off = false) => `<button class="chip" type="button" data-a="${a}" aria-label="${txt}: ${t}"${off ? ' aria-disabled="true"' : ''}>${txt}</button>`;
  return `<li class="rl-it${read ? ' done' : ''}" data-s="${slug}">${k}<div class="rl-b"><small>${esc(d.c)} · ${d.m}분${read ? ` · <em>${dayName(read)}에 다 읽음</em>` : ''}</small><a href="/posts/${slug}/"><b>${t}</b></a><p>${esc(d.d)}</p>` +
    `<div class="rl-act"><span>${btn('up', ACT.up, i === 0)}${btn('down', ACT.down, i === n - 1)}${btn('top', ACT.top, i === 0)}</span><span>${btn('read', read ? '읽음 취소' : '읽음 표시')}${btn('del', ACT.del)}</span></div></div></li>`;
}

// focus: 동작 뒤에 같은 글의 같은 단추로 초점을 돌려 키보드로 이어서 옮길 수 있게 한다.
function draw(focus?: { s: string; a: string }) {
  const s = get(), list = s.list.filter((x) => by.has(x)), n = left(s), mins = list.filter((x) => !s.read[x]).reduce((m, x) => m + by.get(x)!.m, 0);
  empty.hidden = list.length > 0; listEl.hidden = help.hidden = !list.length;
  help.hidden ||= view === 'sum';
  count.textContent = list.length ? `글 ${list.length}편 · 남은 글 ${n}편${n ? `(약 ${mins}분)` : ''} · 읽은 글 ${list.length - n}편` : '';
  if (count.dataset.gone) help.textContent = `${help.textContent!.split(' 이제 없는')[0]} ${count.dataset.gone}`;
  views.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  listEl.classList.toggle('sum', view === 'sum');
  listEl.innerHTML = list.map((x, i) => item(x, i, list.length, s.read[x])).join('');
  out.value = list.join('\n');
  if (!focus) return;
  const li = listEl.querySelector<HTMLElement>(`[data-s="${focus.s}"]`);
  let b = li?.querySelector<HTMLElement>(`[data-a="${focus.a}"]`);
  if (b?.getAttribute('aria-disabled')) b = li!.querySelector<HTMLElement>(`[data-a="${focus.a === 'down' ? 'up' : 'down'}"]:not([aria-disabled])`) ?? li!.querySelector('a');
  b?.focus();
}

listEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-a]'); if (!b || b.getAttribute('aria-disabled')) return;
  const slug = b.closest<HTMLElement>('[data-s]')!.dataset.s!, a = b.dataset.a!, t = `‘${by.get(slug)!.t}’`;
  let msg = '', focus: { s: string; a: string } | undefined = { s: slug, a };
  update((s) => {
    const l = s.list.filter((x) => by.has(x)), i = l.indexOf(slug);
    if (a === 'up' || a === 'down') { const j = a === 'up' ? i - 1 : i + 1; [l[i], l[j]] = [l[j], l[i]]; msg = `${t} 글을 ${j + 1}번째로 옮겼습니다.`; }
    else if (a === 'top') { l.splice(i, 1); l.unshift(slug); msg = `${t} 글을 맨 위로 옮겼습니다.`; focus = { s: slug, a: 'down' }; }
    else if (a === 'read') { if (s.read[slug]) { delete s.read[slug]; msg = `${t} 글의 읽음 표시를 지웠습니다.`; } else { s.read[slug] = today(); msg = `${t} 글을 다 읽음으로 표시했습니다.`; } }
    else if (a === 'del') { l.splice(i, 1); msg = `${t} 글을 목록에서 뺐습니다. 남은 목록은 ${l.length}편입니다.`; const nx = l[i] ?? l[i - 1]; focus = nx ? { s: nx, a: 'del' } : undefined; }
    s.list = l;
  });
  // rl:change가 이미 다시 그렸으므로 초점만 옮긴다
  draw(focus); if (!focus && a === 'del') empty.focus();
  say(msg);
});

views.forEach((b) => b.addEventListener('click', async () => {
  view = b.dataset.view === 'sum' ? 'sum' : 'full';
  const u = new URL(location.href); if (view === 'sum') u.searchParams.set('view', 'sum'); else u.searchParams.delete('view'); history.replaceState(null, '', u);
  if (view === 'sum' && !tl) { listEl.setAttribute('aria-busy', 'true'); tl = await loadTldr().catch(() => ({})); listEl.removeAttribute('aria-busy'); }
  draw(); say(view === 'sum' ? '요약만 보기로 바꿨습니다. 글마다 제목과 1분 요약이 보입니다.' : '전체 보기로 바꿨습니다.');
}));

const copied = app.querySelector<HTMLElement>('[data-rl-copied]')!, imported = app.querySelector<HTMLElement>('[data-rl-imported]')!;
app.querySelector('[data-rl-copy]')!.addEventListener('click', async () => {
  if (!out.value) { copied.textContent = '목록이 비어 있어 복사할 것이 없습니다.'; return; }
  try { await navigator.clipboard.writeText(out.value); copied.textContent = `글 ${out.value.split('\n').length}편의 목록을 복사했습니다.`; }
  catch { out.focus(); out.select(); copied.textContent = '자동 복사가 막혀 있어 목록을 선택해 두었습니다. Ctrl+C(맥은 ⌘+C)로 복사하세요.'; }
});
// 한 줄에 하나. 글 주소(https://…/posts/이름/)를 그대로 붙여 넣어도 이름만 읽는다.
app.querySelector('[data-rl-import]')!.addEventListener('click', () => {
  const names = inp.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.match(/\/posts\/([^/?#\s]+)/)?.[1] ?? l.replace(/^\/+|\/+$/g, ''));
  if (!names.length) { imported.textContent = '붙여 넣은 목록이 없습니다.'; inp.focus(); return; }
  const known = names.filter((x) => by.has(x)), unknown = [...new Set(names.filter((x) => !by.has(x)))];
  const { added, skipped } = addMany(known);
  imported.textContent = (added ? `글 ${added}편을 목록 끝에 넣었습니다.` : '새로 넣은 글이 없습니다.') + (skipped ? ` 이미 있던 ${skipped}편은 건너뛰었습니다.` : '') +
    (unknown.length ? ` 없는 글 ${unknown.length}개는 무시했습니다: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ' 등' : ''}.` : '');
  if (added) inp.value = '';
});

async function init() {
  if (!usable) return; // 안내 한 줄은 reading.ts가 보인다
  app.hidden = false;
  listEl.innerHTML = '<li class="none">목록을 불러오는 중입니다.</li>';
  try { by = new Map((await loadDocs()).map((d) => [d.s, d])); if (view === 'sum') tl = await loadTldr(); }
  catch { listEl.innerHTML = '<li class="none">글 정보를 불러오지 못했습니다. 잠시 뒤 새로 고침해 주세요.</li>'; return; }
  // 글이 없어졌거나 이름이 바뀌어 더는 없는 글은 목록에서 뺀다.
  const gone = get().list.filter((x) => !by.has(x));
  if (gone.length) { update((s) => { s.list = s.list.filter((x) => by.has(x)); }); say(`이제 없는 글 ${gone.length}개를 목록에서 뺐습니다.`); count.dataset.gone = `이제 없는 글 ${gone.length}개(${gone.slice(0, 3).join(', ')})는 목록에서 뺐습니다.`; }
  draw();
  addEventListener('rl:change', () => draw());
}
init();
