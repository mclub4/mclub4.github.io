// 읽기 목록의 공통 부품: 저장, 날짜, 글 정보 받기, 알림. 서버 없이 이 브라우저(localStorage)에만 저장한다.
// 저장 형식 reading:v1 = { "list": [주소 이름, …](읽을 순서), "read": { 주소 이름: "YYYY-MM-DD"(다 읽음을 누른 날, 브라우저의 지역 날짜) } }
// 학습지는 quiz:v1, quiz:now, 밝기는 theme 키를 쓴다. 이름이 겹치지 않게 reading: 으로 시작한다.
export type State = { list: string[]; read: Record<string, string> };
export type Doc = { s: string; t: string; d: string; c: string; m: number }; // 주소 이름, 제목, 소개, 분야, 읽는 시간(분)
const KEY = 'reading:v1';

// 사생활 보호 모드 등에서 localStorage를 못 쓰면 단추를 모두 숨긴다.
export const usable = (() => { try { const k = 'reading:test'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return true; } catch { return false; } })();

// 합쳐서 없어진 글의 옛 이름 → 남은 글 이름. 저장값을 읽을 때 바꾼다(목록에 둘 다 있으면 하나만, 읽음 날짜는 남은 글에 이미 있으면 그대로).
const RENAMED: Record<string, string> = { 'jq-stream': 'json-logs', 'dns-cache-layers': 'dns-ttl' };
const rename = (s: string) => RENAMED[s] ?? s;
const clean = (x: unknown): State => {
  const o = (x ?? {}) as { list?: unknown; read?: unknown }, read: Record<string, string> = {};
  const list = Array.isArray(o.list) ? [...new Set(o.list.filter((s): s is string => typeof s === 'string' && s.length > 0).map(rename))] : [];
  if (o.read && typeof o.read === 'object') {
    const ok = Object.entries(o.read).filter((e): e is [string, string] => typeof e[1] === 'string' && /^\d{4}-\d\d-\d\d$/.test(e[1]));
    for (const [k, v] of ok) if (!(k in RENAMED)) read[k] = v;
    for (const [k, v] of ok) if (k in RENAMED) read[RENAMED[k]] ??= v;
  }
  return { list, read };
};
export const get = (): State => { try { return clean(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return { list: [], read: {} }; } };
// 저장에 실패하면(저장 공간이 가득 참 등) false를 돌려준다. 부른 쪽은 "저장하지 못했습니다"라고 알린다.
export const set = (s: State) => { let ok = true; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { ok = false; } dispatchEvent(new CustomEvent('rl:change')); return ok; };
export const update = (f: (s: State) => void) => { const s = get(); f(s); return set(s); };
export const FAIL = '저장하지 못했습니다. 브라우저의 저장 공간을 확인해 주세요.';
// 다른 탭에서 바꾼 것도 바로 반영한다.
addEventListener('storage', (e) => { if (e.key === KEY) dispatchEvent(new CustomEvent('rl:change')); });

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const dayName = (d: string) => { const [, m, n] = d.split('-').map(Number); return `${m}월 ${n}일`; };
// 사이트에 있는 글 이름. reading.json을 받은 뒤에 채워진다.
// 저장값에 사이트에 없는 이름이 있어도 지우지 않고(옛 캐시의 JSON이면 방금 넣은 새 글일 수 있다) 화면과 숫자에서만 뺀다.
let known: Set<string> | null = null;
export const isKnown = () => known !== null;
export const shown = (s: State) => (known ? s.list.filter((x) => known!.has(x)) : s.list);
export const left = (s: State) => shown(s).filter((x) => !s.read[x]).length;

export const toggleList = (slug: string) => { let on = false; const ok = update((s) => { const i = s.list.indexOf(slug); if (i >= 0) s.list.splice(i, 1); else { s.list.push(slug); on = true; } }); return { on, ok }; };
export const toggleRead = (slug: string) => { let on = false; const ok = update((s) => { if (s.read[slug]) delete s.read[slug]; else { s.read[slug] = today(); on = true; } }); return { on, ok }; };
// 여러 글을 목록 끝에 넣는다. 이미 있는 글은 건너뛴다.
export const addMany = (slugs: string[]) => { let added = 0, skipped = 0; const ok = update((s) => { for (const x of new Set(slugs)) { if (s.list.includes(x)) skipped++; else { s.list.push(x); added++; } } }); return { added, skipped, ok }; };

// 글 정보는 필요할 때 한 번만 받는다. 실패하면 다음에 다시 받는다.
let docs: Promise<Doc[]> | null = null, tldr: Promise<Record<string, string[]>> | null = null;
// no-cache: 캐시가 있어도 서버에 바뀌었는지 묻는다(바뀌지 않았으면 304로 짧게 끝난다). 새 글이 옛 JSON 때문에 없는 글로 보이지 않게 한다.
const fetchJson = (u: string) => fetch(u, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); });
export const loadDocs = (): Promise<Doc[]> => (docs ??= fetchJson('/reading.json').then((d: Doc[]) => { known = new Set(d.map((x) => x.s)); return d; }).catch((e) => { docs = null; throw e; }));
export const loadTldr = (): Promise<Record<string, string[]>> => (tldr ??= fetchJson('/tldr.json').catch((e) => { tldr = null; throw e; }));

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
// 1분 요약 안의 `코드`와 **굵게**는 글 화면과 같게 그린다.
export const inline = (t: string) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

// 화면 읽기 프로그램에 동작 결과를 알린다(맨 아래의 role="status" 한 곳). 같은 말을 두 번 해도 다시 읽도록 비웠다가 넣는다.
let sayT = 0;
export const say = (msg: string) => { const el = document.querySelector('[data-rl-say]'); if (!el) return; el.textContent = ''; clearTimeout(sayT); sayT = window.setTimeout(() => (el.textContent = msg), 80); };
