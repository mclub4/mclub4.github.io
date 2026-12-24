import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { CATEGORIES } from './config';

const posts = defineCollection({
  loader: glob({ base: './src/content/posts', pattern: '**/*.md', generateId: ({ entry }) => entry.replace(/^.*\//, '').replace(/\.md$/, '') }),
  schema: z.object({
    title: z.string().max(60),
    description: z.string().max(120),
    category: z.enum(CATEGORIES.map((c) => c.id) as [string, ...string[]]),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    date: z.coerce.date(),
    checked: z.coerce.date(), // 내용을 마지막으로 확인한 날
    tldr: z.array(z.string()).min(1).max(4),
    tags: z.array(z.string()).default([]),
    needs: z.array(z.string()).default([]), // 먼저 읽으면 좋은 글
    next: z.array(z.string()).default([]), // 이어서 읽을 글
    sources: z.array(z.object({ t: z.string(), u: z.url() })).default([]),
    draft: z.boolean().default(false),
  }),
});

export const collections = { posts };
