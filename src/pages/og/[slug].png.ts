// 링크를 붙였을 때 보이는 미리보기 그림(1200×630)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { SITE, category, levelName } from '../../config';
import { allPosts } from '../../lib/posts';

const font = (w: string) => readFileSync(join(process.cwd(), `node_modules/wanted-sans/fonts/ttf/WantedSans-${w}.ttf`));
const fonts = [{ name: 'W', data: font('Medium'), weight: 500 as const }, { name: 'W', data: font('ExtraBold'), weight: 800 as const }];
const box = (style: object, children: unknown) => ({ type: 'div', props: { style: { display: 'flex', ...style }, children } });

/** 띄어쓰기에서만 줄을 바꾸고, 가장 긴 줄이 가장 짧아지게 나눈다. '/tmp'가 갈라지지 않는다. */
const wide = (t: string) => [...t].reduce((w, c) => w + (c > '\u2e80' ? 0.85 : c === ' ' ? 0.24 : 0.57), 0);
function lines(title: string, max: number): string[] {
  const words = title.split(' '), split = (from: number, n: number): string[][] => n === 1 ? [[words.slice(from).join(' ')]] : words.slice(from, words.length - n + 1).flatMap((_, i) => split(from + i + 1, n - 1).map((rest) => [words.slice(from, from + i + 1).join(' '), ...rest]));
  const longest = (a: string[]) => Math.max(...a.map(wide));
  for (let n = 1; n < words.length; n++) { const best = split(0, n).sort((a, b) => longest(a) - longest(b))[0]; if (longest(best) <= max) return best; }
  return words;
}

export async function getStaticPaths() {
  const posts = await allPosts();
  return [{ params: { slug: 'index' }, props: { title: SITE.headline, foot: SITE.name } }, ...posts.map((p) => ({ params: { slug: p.id }, props: { title: p.data.title, foot: `${SITE.name} · ${category(p.data.category).name} · ${levelName(p.data.level)}` } }))];
}
export async function GET({ props }: { props: { title: string; foot: string } }) {
  const n = [...props.title].length, size = n <= 14 ? 104 : n <= 24 ? 84 : 72;
  const tree = box({ width: 1200, height: 630, position: 'relative', background: '#ffffff', color: '#17191c', fontFamily: 'W' }, [
    box({ position: 'absolute', left: 88, top: 84, width: 1024, flexDirection: 'column', fontSize: size, fontWeight: 800, lineHeight: 1.3, letterSpacing: '-0.035em', whiteSpace: 'nowrap' }, lines(props.title, 1000 / size).map((t) => box({}, t))),
    box({ position: 'absolute', left: 90, bottom: 80, fontSize: 38, fontWeight: 500, color: '#1857c4' }, props.foot),
  ]);
  const svg = await satori(tree as never, { width: 1200, height: 630, fonts });
  return new Response(new Uint8Array(new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng()), { headers: { 'content-type': 'image/png' } });
}
