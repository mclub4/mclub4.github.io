// 글 화면: 차례에서 지금 위치 표시, 만져 보는 도구 켜기
const links = [...document.querySelectorAll<HTMLAnchorElement>('.toc a')];
if (links.length) {
  const heads = links.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1)))!).filter(Boolean);
  const set = () => { let k = -1; heads.forEach((h, i) => { if (h.getBoundingClientRect().top < 140) k = i; }); links.forEach((a, i) => (i === k ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current'))); };
  addEventListener('scroll', set, { passive: true }); set();
}
if (document.querySelector('[data-widget]')) import('./widgets').then((m) => m.start());
