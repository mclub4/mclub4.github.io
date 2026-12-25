// 글 화면: 차례에서 지금 위치 표시, 만져 보는 도구 켜기
const links = [...document.querySelectorAll<HTMLAnchorElement>('.toc a')];
if (links.length) {
  const heads = links.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1)))!).filter(Boolean);
  const set = () => { let k = -1; heads.forEach((h, i) => { if (h.getBoundingClientRect().top < 140) k = i; }); links.forEach((a, i) => (i === k ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current'))); };
  addEventListener('scroll', set, { passive: true }); set();
}
if (document.querySelector('[data-widget]')) import('./widgets').then((m) => m.start());
// 넓은 표: 옆으로 밀어야 하고 첫 칸이 좁으면(표 너비의 40% 미만) 첫 칸을 왼쪽에 남긴다
const tables = [...document.querySelectorAll<HTMLElement>('.prose .tb')];
const pin = () => tables.forEach((t) => { const c = t.querySelector('tr > :first-child'); t.classList.toggle('pin', t.scrollWidth > t.clientWidth + 1 && !!c && c.getBoundingClientRect().width < t.clientWidth * 0.4); });
if (tables.length) { let w = innerWidth; addEventListener('resize', () => { if (innerWidth !== w) { w = innerWidth; pin(); } }, { passive: true }); document.fonts.ready.then(pin); pin(); }
