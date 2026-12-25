// 읽기 목록의 공통 부품: 저장, 날짜, 글 정보 받기, 알림. 서버 없이 이 브라우저(localStorage)에만 저장한다.
// 저장 형식 reading:v1 = { "list": [주소 이름, …](읽을 순서), "read": { 주소 이름: "YYYY-MM-DD"(다 읽음을 누른 날, 브라우저의 지역 날짜) } }
// 학습지는 quiz:v1, quiz:now, 밝기는 theme 키를 쓴다. 이름이 겹치지 않게 reading: 으로 시작한다.
export type State = { list: string[]; read: Record<string, string> };
export type Doc = { s: string; t: string; d: string; c: string; m: number }; // 주소 이름, 제목, 소개, 분야, 읽는 시간(분)
const KEY = 'reading:v1';

// 사생활 보호 모드 등에서 localStorage를 못 쓰면 단추를 모두 숨긴다.
export const usable = (() => { try { const k = 'reading:test'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return true; } catch { return false; } })();

const clean = (x: unknown): State => {
  const o = (x ?? {}) as { list?: unknown; read?: unknown }, read: Record<string, string> = {};
  const list = Array.isArray(o.list) ? [...new Set(o.list.filter((s): s is string => typeof s === 'string' && s.length > 0))] : [];
  if (o.read && typeof o.read === 'object') for (const [k, v] of Object.entries(o.read)) if (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)) read[k] = v;
  return { list, read };
};
export const get = (): State => { try { return clean(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return { list: [], read: {} }; } };
export const set = (s: State) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} dispatchEvent(new CustomEvent('rl:change')); };
export const update = (f: (s: State) => void) => { const s = get(); f(s); set(s); return s; };
// 다른 탭에서 바꾼 것도 바로 반영한다.
addEventListener('storage', (e) => { if (e.key === KEY) dispatchEvent(new CustomEvent('rl:change')); });

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const dayName = (d: string) => { const [, m, n] = d.split('-').map(Number); return `${m}월 ${n}일`; };
export const left = (s: State) => s.list.filter((x) => !s.read[x]).length;

export const toggleList = (slug: string) => { let on = false; update((s) => { const i = s.list.indexOf(slug); if (i >= 0) s.list.splice(i, 1); else { s.list.push(slug); on = true; } }); return on; };
export const toggleRead = (slug: string) => { let on = false; update((s) => { if (s.read[slug]) delete s.read[slug]; else { s.read[slug] = today(); on = true; } }); return on; };
// 여러 글을 목록 끝에 넣는다. 이미 있는 글은 건너뛴다.
export const addMany = (slugs: string[]) => { let added = 0, skipped = 0; update((s) => { for (const x of new Set(slugs)) { if (s.list.includes(x)) skipped++; else { s.list.push(x); added++; } } }); return { added, skipped }; };

// 글 정보는 필요할 때 한 번만 받는다. 실패하면 다음에 다시 받는다.
let docs: Promise<Doc[]> | null = null, tldr: Promise<Record<string, string[]>> | null = null;
const fetchJson = (u: string) => fetch(u).then((r) => { if (!r.ok) throw new Error(`${u} ${r.status}`); return r.json(); });
export const loadDocs = (): Promise<Doc[]> => (docs ??= fetchJson('/reading.json').catch((e) => { docs = null; throw e; }));
export const loadTldr = (): Promise<Record<string, string[]>> => (tldr ??= fetchJson('/tldr.json').catch((e) => { tldr = null; throw e; }));

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
// 1분 요약 안의 `코드`와 **굵게**는 글 화면과 같게 그린다.
export const inline = (t: string) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

// 화면 읽기 프로그램에 동작 결과를 알린다(맨 아래의 role="status" 한 곳). 같은 말을 두 번 해도 다시 읽도록 비웠다가 넣는다.
let sayT = 0;
export const say = (msg: string) => { const el = document.querySelector('[data-rl-say]'); if (!el) return; el.textContent = ''; clearTimeout(sayT); sayT = window.setTimeout(() => (el.textContent = msg), 80); };
