#!/usr/bin/env node
// 글 검사기. 쓰는 법: node scripts/check-content.mjs [글 파일...]   (파일을 안 적으면 전부)
// 바깥에 비밀 낱말 목록을 두고 싶으면 BLOG_DENYLIST=/경로/목록.txt 로 알려 준다(한 줄에 정규식 하나).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { KINDS, renderDiagram } from '../src/lib/diagrams.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), DIR = join(ROOT, 'src/content/posts');
const CATS = ['linux', 'network', 'kubernetes', 'hardware', 'security', 'observability', 'sre', 'tools', 'data', 'cs', 'ai'];
const LANGS = 'console bash sh yaml json toml ini c go python js ts html css diff text nginx dockerfile hcl promql sql rust make xml http properties csv asm powershell java'.split(' ');
const LEN = { 1: [1000, 2900], 2: [1500, 3700], 3: [2000, 4800] };
const files = readdirSync(DIR, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).map((f) => join(DIR, f));
const slugOf = (f) => basename(f, '.md');
const planned = process.env.BLOG_PLAN && existsSync(process.env.BLOG_PLAN) ? readFileSync(process.env.BLOG_PLAN, 'utf8').split(/\s+/).filter(Boolean) : [];
const slugs = new Set([...files.map(slugOf), ...planned]);
const deny = process.env.BLOG_DENYLIST && existsSync(process.env.BLOG_DENYLIST) ? readFileSync(process.env.BLOG_DENYLIST, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => new RegExp(l, 'i')) : [];

const BAN = [ // 틀 냄새가 나는 말
  /(살펴|알아)보(겠습니다|도록|려고 합니다)/, /(알아|살펴)봅시다/, /이번 (글|포스팅|시간)에서는/, /본 (글|문서)/, /마치며|마무리하며|결론적으로|요약하자면|정리하자면/, /라고 (할|볼) 수 있습니다/, /기억하(세요|시기)/, /명심/, /혁신적/, /극대화/,
  /마법/, /단순히 .{1,30}(이|가) 아니라/, /뿐만 아니라/, /비유하자면|비유하면/, /되어지/, /매우 중요/, /핵심은 바로/, /여러분/, /포스팅/, /게임 체인저/, /필수적/, /에 있어서/, /함으로써/, /하는 것이 (중요|좋)습니다/,
];
const SOFT = [[/(을|를) 통해/g, 2, '~를 통해'], [/에 대(한|해)/g, 3, '~에 대한'], [/것입니다/g, 3, '것입니다'], [/다양한/g, 1, '다양한'], [/따라서/g, 2, '따라서'], [/하지만/g, 5, '하지만'], [/즉[, ]/g, 2, '즉'], [/이처럼|이렇듯/g, 1, '이처럼'], [/쉽게 말(해|하면)/g, 1, '쉽게 말해'], [/사실(은|상)? /g, 3, '사실'], [/바로 /g, 5, '바로']];
const okIP = (ip) => { const p = ip.split('.').map(Number); if (p.some((n) => n > 255)) return true;
  const [a, b, c] = p; return (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a === 127 || a === 0 || a === 255 || a === 224 || (a === 169 && b === 254) || (a === 10 && (b === 96 || b === 244 || b === 0)) || (a === 172 && b === 16 && c === 0) || (a === 172 && b === 17) || (a === 192 && b === 168 && c <= 1) || (a === 100 && b === 64) || ['8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9'].includes(ip) || (a < 10 && b < 60 && c < 100 && a !== 8); };

export function checkPost(file, raw = readFileSync(file, 'utf8')) {
  const E = [], W = [], slug = slugOf(file), folder = basename(dirname(file));
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return { E: ['front matter가 없습니다'], W, stat: {} };
  let d; try { d = load(m[1]) || {}; } catch (e) { return { E: [`front matter 오류: ${e.message.split('\n')[0]}`], W, stat: {} }; }
  const body = m[2], off = m[1].split('\n').length + 2, at = (i) => off + body.slice(0, i).split('\n').length;
  const str = (k, max) => { if (typeof d[k] !== 'string' || !d[k].trim()) E.push(`${k}가 비었거나 글자가 아닙니다`); else if ([...d[k]].length > max) E.push(`${k}가 ${max}자를 넘습니다(${[...d[k]].length}자)`); };
  str('title', 44); str('description', 110); if (/[`*]/.test(d.description ?? '')) E.push('description에는 `나 **를 쓰지 않습니다. 글 목록에 글자 그대로 보입니다');
  if (!/^[a-z0-9-]+$/.test(slug)) E.push(`파일 이름은 영어 소문자, 숫자, 하이픈만 씁니다: ${slug}`);
  if (!CATS.includes(d.category)) E.push(`category가 이상합니다: ${d.category}`); else if (d.category !== folder && CATS.includes(folder)) E.push(`폴더(${folder})와 category(${d.category})가 다릅니다`);
  if (![1, 2, 3].includes(d.level)) E.push('level은 1, 2, 3 중 하나입니다');
  for (const k of ['date', 'checked']) if (!(d[k] instanceof Date) && !/^\d{4}-\d\d-\d\d$/.test(String(d[k]))) E.push(`${k}는 2026-12-24처럼 적습니다`);
  if (!Array.isArray(d.tldr) || d.tldr.length < 1 || d.tldr.length > 4 || d.tldr.some((t) => typeof t !== 'string')) E.push('tldr은 글자 1~4개짜리 목록입니다'); else d.tldr.forEach((t) => { if (t.length > 170) W.push(`tldr이 깁니다(${t.length}자): ${t.slice(0, 30)}…`); });
  if (!Array.isArray(d.tags) || d.tags.length < 3) W.push('tags를 3개 이상 적습니다'); else if (d.tags.some((t) => typeof t !== 'string')) E.push('tags에 글자가 아닌 값이 있습니다(숫자는 따옴표로 감쌉니다)');
  for (const k of ['needs', 'next']) for (const s of d[k] || []) { if (s === slug) E.push(`${k}에 자기 자신이 있습니다`); else if (!slugs.has(s)) E.push(`${k}에 없는 글입니다: ${s}`); }
  if (!Array.isArray(d.sources) || d.sources.length < 2) W.push('sources가 2개보다 적습니다'); for (const s of d.sources || []) if (!s?.t || !/^https?:\/\/[^\s]+$/.test(s?.u ?? '')) E.push(`sources 형식 오류: ${JSON.stringify(s)}`);
  // 코드 블록과 그림
  let pics = 0; const seen = [];
  for (const f of body.matchAll(/^(\s*(?:> ?)*)(`{3,})([^\n]*)\n([\s\S]*?)^\1\2\s*$/gm)) {
    const lang = f[3].trim().split(/\s/)[0], code = f[4], line = at(f.index);
    if (KINDS.includes(lang)) { pics++; seen.push(lang); try { renderDiagram(lang, code); if (!/^title:/m.test(code)) W.push(`${line}째 줄 그림에 title이 없습니다`); } catch (e) { E.push(`${line}째 줄 ${lang} 그림 오류: ${e.message}`); } }
    else if (!lang) E.push(`${line}째 줄 코드 블록에 언어가 없습니다`);
    else if (!LANGS.includes(lang)) E.push(`${line}째 줄 코드 블록 언어를 모릅니다: ${lang}`);
    else code.split('\n').forEach((l, i) => { const w = [...l].reduce((k, ch) => k + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0); if (w > 96) W.push(`${line + i + 1}째 줄 코드가 넓습니다(${w}칸)`); });
  }
  if ((body.match(/^\s*(?:> ?)*```/gm) || []).length % 2) E.push('코드 블록이 닫히지 않았습니다');
  if (!pics) E.push('그림이 하나도 없습니다'); if (pics > 5) W.push(`그림이 많습니다(${pics}개)`);
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const prose = body.replace(/^(\s*(?:> ?)*)(`{3,})[^\n]*\n[\s\S]*?^\1\2\s*$/gm, blank).replace(/<!--[\s\S]*?-->/g, blank);
  const noCode = prose.replace(/`[^`\n]*`/g, (s) => '코'.padEnd(Math.min(s.length, 6), ' ')).replace(/\]\([^)]*\)/g, ']');
  // 글 전체(그림과 머리말 포함)에서 찾을 것
  const all = raw.replace(/^\s*(?:u|- \{ t).*https?:.*$/gm, blank);
  for (const x of all.matchAll(/[—–]/g)) { const ln = raw.slice(0, x.index).split('\n').length; E.push(`${ln}째 줄에 긴 줄표(${x[0]})가 있습니다`); }
  for (const x of all.matchAll(/\p{Extended_Pictographic}/gu)) if (!'©®™↔→←↑↓✓✕'.includes(x[0])) E.push(`이모지가 있습니다: ${x[0]}`);
  for (const r of deny) { const x = raw.match(r); if (x) E.push(`쓰면 안 되는 낱말: ${x[0]}`); }
  for (const x of raw.matchAll(/(?<![\d.v])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/g)) if (!okIP(x[1])) W.push(`예시용 주소가 아닙니다: ${x[1]}`);
  for (const r of BAN) { const x = (noCode + '\n' + (d.tldr || []).join('\n') + '\n' + (d.description || '')).match(r); if (x) E.push(`피해야 할 표현: "${x[0]}"`); }
  for (const [r, n, name] of SOFT) { const c = (noCode.match(r) || []).length; if (c > n) W.push(`"${name}"가 ${c}번 나옵니다`); }
  if (/(^|\s)(저는|제가|저희|우리 (팀|회사|서비스))/m.test(noCode)) W.push('1인칭 표현이 있습니다. 지어낸 경험인지 확인하세요');
  if (/[가-힣][!！]/.test(noCode)) W.push('느낌표가 있습니다');
  for (const x of noCode.matchAll(/([가-힣]*)(다)\.(?=\s|$|\*)/g)) if (!/니$/.test(x[1])) E.push(`합니다체가 아닙니다: "${x[0]}" (${at(x.index)}째 줄)`);
  const heads = [...prose.matchAll(/^(#{1,6}) (.+)$/gm)];
  for (const h of heads) { if (h[1].length === 1) E.push('본문에 # 제목을 쓰지 않습니다'); if (h[1].length > 3) W.push(`소제목이 너무 깊습니다: ${h[2]}`); if (/^(개요|서론|결론|특징|요약|정리|마치며|마무리|참고|배경|소개|주의사항|장점|단점|장단점)$/.test(h[2].trim())) E.push(`소제목이 내용을 말하지 않습니다: ${h[2]}`); if ([...h[2]].length > 34) W.push(`소제목이 깁니다(${[...h[2]].length}자): ${h[2]}`); }
  // 소제목의 질문을 바로 아래 첫 문장에서 다시 묻는지, 묻기만 하는 문장이 많은지
  for (const h of heads) { if (!/[?까]$/.test(h[2].trim())) continue; const rest = prose.slice(h.index + h[0].length).split(/\n\s*\n/).map((s) => s.trim()).find((s) => s && !/^(#|\||>|```|<)/.test(s)); const first = (rest || '').split(/(?<=[.?])\s+/)[0] || ''; if (/\?$/.test(first.trim())) W.push(`소제목의 질문을 첫 문장에서 다시 묻습니다: ${h[2]}`); }
  const asks = noCode.split('\n').filter((l) => l.trim() && !/^\s*(\||#)/.test(l)).join('\n').split(/(?<=[.?])\s+|\n/).filter((s) => /\?\s*\**$/.test(s.trim())).length; if (asks > 3) W.push(`묻는 문장이 ${asks}개입니다. 소제목 밖에서는 두세 개까지만 씁니다`);
  if ((d.tldr || []).some((x) => /항상|모든|반드시|절대/.test(x))) W.push('tldr에 "항상", "모든", "반드시", "절대" 같은 말이 있습니다. 본문의 조건이 빠지지 않았는지 확인하세요');
  // 작업 폴더 없이 > 로 읽는 사람의 파일을 덮어쓸 수 있는 명령
  const clobber = []; if (!/mktemp -d/.test(body)) for (const f of body.matchAll(/^(\s*(?:> ?)*)(`{3,})(console|bash|sh|shell)[^\n]*\n([\s\S]*?)^\1\2\s*$/gm)) for (const l of f[4].split('\n')) { if (f[3] === 'console' && !/^\s*(\$|#) /.test(l)) continue; if ([...l.replace(/'[^']*'|"[^"]*"/g, '').matchAll(/(?<![>&\d-])\d?>(?![>&])\s*([^\s|;&<>()]+)/g)].some((x) => !/^(\/|~|\$|&)/.test(x[1]))) clobber.push(l.trim()); }
  if (clobber.length) W.push(`작업 폴더(mktemp -d) 없이 > 로 파일을 쓰는 명령이 ${clobber.length}줄 있습니다. 기존 파일이 비워질 수 있습니다. 첫 줄: ${clobber[0].slice(0, 50)}`);
  const h2 = heads.filter((h) => h[1].length === 2).length; if (h2 < 3) W.push(`## 소제목이 ${h2}개입니다. 3개 이상이 읽기 좋습니다`); if (h2 > 8) W.push(`## 소제목이 ${h2}개로 많습니다`);
  for (const l of body.matchAll(/\]\((\/[^)\s]*)\)/g)) { const s = l[1].match(/^\/posts\/([a-z0-9-]+)\/(#.*)?$/); if (l[1].startsWith('/posts/') && (!s || !slugs.has(s[1]))) E.push(`없는 글로 가는 링크: ${l[1]}`); }
  // 문장 길이
  const sent = noCode.split('\n').filter((l) => l.trim() && !/^\s*(\||#|>?\s*\[!)/.test(l)).join('\n').split(/(?<=[.?])\s+|\n/).map((s) => s.replace(/[*_>#]/g, '').trim()).filter((s) => s.length > 3);
  const long = sent.filter((s) => s.length > 88); long.slice(0, 5).forEach((s) => W.push(`문장이 깁니다(${s.length}자): ${s.slice(0, 40)}…`)); if (long.some((s) => s.length > 130)) E.push('130자가 넘는 문장이 있습니다. 나누세요');
  const chars = prose.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_>#|]/g, '').replace(/\s+/g, ' ').trim().length, r = LEN[d.level];
  if (r && chars < r[0]) W.push(`본문이 짧습니다(${chars}자, 권장 ${r[0]} 이상)`); if (r && chars > r[1]) W.push(`본문이 깁니다(${chars}자, 권장 ${r[1]} 이하)`);
  return { E, W, stat: { chars, pics, kinds: seen.join('+'), avg: Math.round(sent.reduce((a, s) => a + s.length, 0) / (sent.length || 1)), h2, level: d.level } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('-')), quiet = process.argv.includes('--quiet');
  const target = args.length ? args : files; let e = 0, w = 0;
  if (new Set(files.map(slugOf)).size !== files.length) { console.log('이름이 같은 글이 있습니다'); e++; }
  for (const f of target.sort()) {
    const r = checkPost(f); e += r.E.length; w += r.W.length;
    if (!quiet || r.E.length || r.W.length) console.log(`${r.E.length ? '✕' : r.W.length ? '△' : '✓'} ${relative(process.cwd(), f)}  ${r.stat.chars ?? 0}자, 그림 ${r.stat.pics ?? 0}개(${r.stat.kinds ?? ''}), 문장 평균 ${r.stat.avg ?? 0}자`);
    r.E.forEach((x) => console.log(`    오류  ${x}`)); r.W.forEach((x) => console.log(`    살펴볼 것  ${x}`));
  }
  console.log(`글 ${target.length}편, 오류 ${e}개, 살펴볼 것 ${w}개`); process.exit(e ? 1 : 0);
}
