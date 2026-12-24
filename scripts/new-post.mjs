#!/usr/bin/env node
// 새 글 틀을 만든다: npm run new -- linux my-post "글 제목"
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const CATS = ['linux', 'network', 'kubernetes', 'hardware', 'security', 'observability', 'sre', 'tools', 'cs', 'ai'];
const [cat, slug, title = '제목을 적으세요'] = process.argv.slice(2);
if (!CATS.includes(cat) || !/^[a-z0-9-]+$/.test(slug ?? '')) { console.error(`쓰는 법: npm run new -- <분야> <영어-소문자-주소> "제목"\n분야: ${CATS.join(' ')}`); process.exit(1); }
const file = join(dirname(fileURLToPath(import.meta.url)), '../src/content/posts', cat, `${slug}.md`);
if (existsSync(file)) { console.error(`이미 있는 글입니다: ${file}`); process.exit(1); }
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `---
title: ${JSON.stringify(title)}
description: "목록과 검색에 나오는 한 문장입니다."
category: ${cat}
level: 1
date: ${today}
checked: ${today}
tldr:
  - "먼저 결론을 한 문장으로 적습니다."
tags: [낱말1, 낱말2, 낱말3]
needs: []
next: []
sources:
  - { t: "자료 이름", u: "https://example.com/" }
draft: true
---

읽는 사람이 겪을 만한 장면으로 시작합니다.

\`\`\`console
$ echo hello
hello
\`\`\`

## 첫 번째 소제목

설명을 적습니다.

\`\`\`compare
title: 그림 제목
panels:
  - t: 피할 방법
    tone: red
    list: [이유를 짧게 적습니다]
  - t: 쓸 방법
    tone: green
    list: [이유를 짧게 적습니다]
\`\`\`
`);
console.log(`만들었습니다: ${file}\n다 쓰면 draft: true 줄을 지우고 npm run check 를 실행하세요.`);
