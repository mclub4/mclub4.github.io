// 읽기 목록 쪽: 순서 바꾸기(위로·아래로·맨 위로), 읽음 표시, 빼기, 요약만 보기, 내보내기·가져오기
import { usable, get, update, left, shown, today, dayName, addMany, loadDocs, loadTldr, esc, inline, say, FAIL, type Doc } from './reading-core';

const app = document.querySelector<HTMLElement>('[data-rl-app]')!;
const listEl = app.querySelector<HTMLOListElement>('[data-rl-items]')!, empty = app.querySelector<HTMLElement>('[data-rl-none]')!, count = app.querySelector<HTMLElement>('[data-rl-count]')!, help = app.querySelector<HTMLElement>('[data-rl-help]')!;
const out = app.querySelector<HTMLTextAreaElement>('#rl-out')!, inp = app.querySelector<HTMLTextAreaElement>('#rl-in')!;
const views = [...app.querySelectorAll<HTMLButtonElement>('[data-view]')];
let by = new Map<string, Doc>(), tl: Record<string, string[]> | null = null, tlFailed = false;
const HELP = help.textContent ?? '';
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
// focus를 주지 않으면(다른 탭에서 바뀌었을 때 등) 지금 초점이 있던 글과 단추를 기억해 두었다가 되돌린다.
function draw(focus?: { s: string; a: string }) {
  const act = document.activeElement as HTMLElement | null, li0 = act && listEl.contains(act) ? act.closest<HTMLElement>('[data-s]') : null;
  focus ??= li0 ? { s: li0.dataset.s!, a: act!.dataset.a ?? '' } : undefined;
  const s = get(), list = shown(s), n = left(s), mins = list.filter((x) => !s.read[x]).reduce((m, x) => m + by.get(x)!.m, 0), hid = s.list.length - list.length;
  empty.hidden = list.length > 0; listEl.hidden = !list.length;
  count.textContent = list.length ? `글 ${list.length}편 · 남은 글 ${n}편${n ? `(약 ${mins}분)` : ''} · 읽은 글 ${list.length - n}편` : '';
  // 사이트에 없는 이름은 저장값에 그대로 두고 화면에서만 숨긴다(옛 주소이거나, 새 글인데 글 정보가 아직 옛것일 수 있다).
  const notes = [view === 'sum' ? '' : HELP, view === 'sum' && tlFailed ? '1분 요약을 불러오지 못했습니다. 잠시 뒤 새로 고침해 주세요.' : '', hid ? `이 사이트에서 찾을 수 없는 글 ${hid}개는 목록에 남겨 두고 화면에서만 숨겼습니다.` : ''].filter(Boolean);
  help.textContent = notes.join(' '); help.hidden = !list.length || !notes.length;
  views.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  listEl.classList.toggle('sum', view === 'sum');
  listEl.innerHTML = list.map((x, i) => item(x, i, list.length, s.read[x])).join('');
  out.value = list.join('\n');
  if (!focus) return;
  const li = listEl.querySelector<HTMLElement>(`[data-s="${focus.s}"]`);
  if (!li) return;
  let b = focus.a ? li.querySelector<HTMLElement>(`[data-a="${focus.a}"]`) : li.querySelector<HTMLElement>('a');
  if (!b || b.getAttribute('aria-disabled')) b = li.querySelector<HTMLElement>(`[data-a="${focus.a === 'down' ? 'up' : 'down'}"]:not([aria-disabled])`) ?? li.querySelector('a');
  b?.focus();
}

listEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-a]'); if (!b || b.getAttribute('aria-disabled')) return;
  const slug = b.closest<HTMLElement>('[data-s]')!.dataset.s!, a = b.dataset.a!, t = `‘${by.get(slug)!.t}’`;
  // 다른 탭에서 이 글을 이미 뺐거나 순서가 바뀌었으면 아무것도 바꾸지 않고 지금 목록을 다시 그린다.
  const vis = shown(get()), i = vis.indexOf(slug), j = a === 'up' ? i - 1 : a === 'down' ? i + 1 : i;
  if (i < 0 || j < 0 || j >= vis.length) { draw(); say('목록이 바뀌어 다시 그렸습니다.'); return; }
  let msg = '', focus: { s: string; a: string } | undefined = { s: slug, a };
  const ok = update((s) => {
    // 화면에 보이는 글끼리만 순서를 바꾸고, 숨긴 이름은 저장값의 제자리에 그대로 둔다.
    const slots = s.list.map((x, k) => (by.has(x) ? k : -1)).filter((k) => k >= 0), l = slots.map((k) => s.list[k]);
    if (a === 'up' || a === 'down') { [l[i], l[j]] = [l[j], l[i]]; msg = `${t} 글을 ${j + 1}번째로 옮겼습니다.`; }
    else if (a === 'top') { l.splice(i, 1); l.unshift(slug); msg = `${t} 글을 맨 위로 옮겼습니다.`; focus = { s: slug, a: 'down' }; }
    else if (a === 'read') { if (s.read[slug]) { delete s.read[slug]; msg = `${t} 글의 읽음 표시를 지웠습니다.`; } else { s.read[slug] = today(); msg = `${t} 글을 다 읽음으로 표시했습니다.`; } }
    if (a === 'del') { const nx = l[i + 1] ?? l[i - 1]; s.list.splice(s.list.indexOf(slug), 1); msg = `${t} 글을 목록에서 뺐습니다. 남은 목록은 ${l.length - 1}편입니다.`; focus = nx ? { s: nx, a: 'del' } : undefined; }
    else slots.forEach((k, n) => (s.list[k] = l[n]));
  });
  if (!ok) { draw(); say(FAIL); return; }
  // rl:change가 이미 다시 그렸으므로 초점만 옮긴다
  draw(focus); if (!focus && a === 'del') empty.focus();
  say(msg);
});

views.forEach((b) => b.addEventListener('click', async () => {
  view = b.dataset.view === 'sum' ? 'sum' : 'full';
  const u = new URL(location.href); if (view === 'sum') u.searchParams.set('view', 'sum'); else u.searchParams.delete('view'); history.replaceState(null, '', u);
  if (view === 'sum' && !tl) await getTldr();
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
  const { added, skipped, ok } = addMany(known);
  if (!ok) { imported.textContent = FAIL; return; }
  imported.textContent = (added ? `글 ${added}편을 목록 끝에 넣었습니다.` : '새로 넣은 글이 없습니다.') + (skipped ? ` 이미 있던 ${skipped}편은 건너뛰었습니다.` : '') +
    (unknown.length ? ` 없는 글 ${unknown.length}개는 무시했습니다: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ' 등' : ''}.` : '');
  if (added) inp.value = '';
});

// 1분 요약을 못 받아도 목록은 그린다(요약 자리에 안내 한 줄). 다음에 요약만 보기를 누르면 다시 받는다.
async function getTldr() {
  listEl.setAttribute('aria-busy', 'true');
  tl = await loadTldr().catch(() => null); tlFailed = !tl;
  listEl.removeAttribute('aria-busy');
}

async function init() {
  if (!usable) return; // 안내 한 줄은 reading.ts가 보인다
  app.hidden = false;
  listEl.innerHTML = '<li class="none">목록을 불러오는 중입니다.</li>';
  try { by = new Map((await loadDocs()).map((d) => [d.s, d])); }
  catch { listEl.innerHTML = '<li class="none">글 정보를 불러오지 못했습니다. 잠시 뒤 새로 고침해 주세요.</li>'; return; }
  if (view === 'sum') await getTldr();
  draw();
  addEventListener('rl:change', () => draw());
  addEventListener('pageshow', (e) => { if (e.persisted) draw(); }); // 뒤로 가기로 돌아오면 다른 쪽에서 바꾼 목록으로 다시 그린다
}
init();
