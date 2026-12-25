import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import sitemap from '@astrojs/sitemap';
import { remarkKorean, remarkDiagrams, remarkCallouts, rehypeExtras } from './src/lib/remark-plugins.mjs';

export default defineConfig({
  site: 'https://mclub4.github.io',
  trailingSlash: 'always',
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
