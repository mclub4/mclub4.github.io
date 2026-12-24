import { KINDS, renderDiagram } from './diagrams.mjs';

const walk = (node, fn, parent = null, i = 0) => {
  fn(node, parent, i);
  if (node.children) for (let k = 0; k < node.children.length; k++) walk(node.children[k], fn, node, k);
};

// 한국어 글에서 어긋나는 마크다운 규칙 두 가지를 바로잡는다.
// 1) "**2%**를"처럼 굵은 글씨 바로 뒤에 조사가 붙으면 별표가 글자로 남는다. 남은 별표를 짝지어 굵게 바꾼다.
// 2) "0~3번, 4~7번"처럼 물결표가 두 번 나오면 그 사이가 취소선이 된다. ~~두 개~~로 쓴 것만 취소선으로 둔다.
const fixMarks = (node) => {
  if (!node.children) return;
  const kids = node.children.flatMap((c) => c.type === 'delete' && c.children[0]?.position.start.offset - c.position.start.offset === 1
    ? [{ type: 'text', value: '~' }, ...c.children, { type: 'text', value: '~' }] : [c]);
  const out = []; let open = -1;
  for (const c of kids) {
    if (c.type !== 'text') { fixMarks(c); out.push(c); continue; }
    c.value.split('**').forEach((v, i) => {
      if (i && open < 0) open = out.length;
      else if (i) { const inside = out.splice(open); out.push({ type: 'strong', children: inside }); open = -1; }
      if (v) out.push({ type: 'text', value: v });
    });
  }
  if (open >= 0) out.splice(open, 0, { type: 'text', value: '**' }); // 짝이 없으면 글자로 둔다
  node.children = out;
};
export function remarkKorean() { return (tree) => fixMarks(tree); }

// ```flow 같은 코드 블록을 그림으로 바꾼다.
export function remarkDiagrams() {
  return (tree, file) => walk(tree, (node, parent, i) => {
    if (node.type !== 'code' || !KINDS.includes(node.lang)) return;
    try {
      parent.children[i] = { type: 'html', value: renderDiagram(node.lang, node.value) };
    } catch (e) {
      throw new Error(`그림 오류 (${file.path ?? ''} ${node.position?.start.line ?? '?'}번째 줄, ${node.lang}): ${e.message}`);
    }
  });
}

const CALLOUTS = { NOTE: '참고', TIP: '알아 두기', WARNING: '주의', TRY: '직접 해 보기', KEY: '핵심' };

// > [!NOTE] 로 시작하는 인용문을 상자로 바꾼다. 깃허브에서도 비슷하게 보인다.
export function remarkCallouts() {
  return (tree) => walk(tree, (node) => {
    if (node.type !== 'blockquote') return;
    const p = node.children[0], t = p?.children?.[0];
    const m = p?.type === 'paragraph' && t?.type === 'text' && t.value.match(/^\[!(NOTE|TIP|WARNING|TRY|KEY)\][ \t]*([^\n]*)\n?/);
    if (!m) return;
    t.value = t.value.slice(m[0].length);
    if (!t.value && p.children.length === 1) node.children.shift();
    node.data = { hName: 'aside', hProperties: { className: ['co', `co-${m[1].toLowerCase()}`] } };
    node.children.unshift({ type: 'paragraph', data: { hProperties: { className: ['co-t'] } }, children: [{ type: 'text', value: m[2].trim() || CALLOUTS[m[1]] }] });
  });
}

// 표는 좁은 화면에서 옆으로 밀 수 있게 감싼다. 바깥 링크는 새 창으로 연다.
export function rehypeExtras() {
  return (tree) => walk(tree, (node, parent, i) => {
    if (node.type !== 'element') return;
    if (node.tagName === 'table' && !parent.properties?.className?.includes?.('tb'))
      parent.children[i] = { type: 'element', tagName: 'div', properties: { className: ['tb'], tabIndex: 0, role: 'group', ariaLabel: '표' }, children: [node] };
    if (node.tagName === 'code' && parent?.tagName !== 'pre' && (node.children[0]?.value ?? '').length <= 20) node.properties = { ...node.properties, className: ['nb'] }; // 짧은 코드는 줄 끝에서 쪼개지 않는다
    if (node.tagName === 'a' && /^https?:/.test(node.properties?.href ?? '')) Object.assign(node.properties, { target: '_blank', rel: 'noopener' });
    // 코드 바로 뒤의 조사("`a.conf`에서")는 좁은 화면에서도 가운데가 끊기지 않게 감싼다. 줄이 넘치면 코드와 조사 사이에서 바뀐다.
    const next = parent?.children?.[i + 1], k = next?.type === 'text' && next.value.match(/^[가-힣]+/);
    if (k && parent.tagName !== 'pre' && (node.tagName === 'code' || (['a', 'strong'].includes(node.tagName) && node.children.at(-1)?.tagName === 'code')))
      parent.children.splice(i + 1, 1, { type: 'element', tagName: 'span', properties: { className: ['pt'] }, children: [{ type: 'text', value: k[0] }] }, ...(next.value.length > k[0].length ? [{ type: 'text', value: next.value.slice(k[0].length) }] : []));
  });
}
