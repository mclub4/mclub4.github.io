// 글에 들어 있는 첫 그림을 꺼낸다. 첫 화면에서 쓴다.
import { KINDS, renderDiagram } from './diagrams.mjs';
export function firstFigure(md = ''): string {
  for (const m of md.matchAll(/^```(\w+)\n([\s\S]*?)^```/gm)) if (KINDS.includes(m[1]) && m[1] !== 'widget') return renderDiagram(m[1], m[2]);
  return '';
}
