import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import sitemap from '@astrojs/sitemap';
import { remarkKorean, remarkDiagrams, remarkCallouts, rehypeExtras } from './src/lib/remark-plugins.mjs';

export default defineConfig({
  site: 'https://mclub4.github.io',
  trailingSlash: 'always',
  // 합친 글의 옛 주소(2026-12-25). 정적 빌드에서는 meta refresh 페이지가 만들어진다.
  redirects: { '/posts/jq-stream/': '/posts/json-logs/', '/posts/dns-cache-layers/': '/posts/dns-ttl/' },
  compressHTML: true,
  devToolbar: { enabled: false },
  integrations: [sitemap({ filter: (page) => !page.includes('/dev/') && !page.endsWith('/reading/') })],
  markdown: {
    processor: unified({
      remarkPlugins: [remarkKorean, remarkDiagrams, remarkCallouts],
      rehypePlugins: [rehypeExtras],
      smartypants: false,
    }),
    shikiConfig: {
      themes: { light: 'github-light-high-contrast', dark: 'github-dark' },
      defaultColor: false,
      wrap: false,
    },
  },
  vite: { build: { assetsInlineLimit: 0 } },
});
