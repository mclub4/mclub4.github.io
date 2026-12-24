# 인프라 노트

그림과 실제 명령 출력으로 배우는 SRE·데브옵스 공부 블로그입니다. 주소는 <https://mclub4.github.io>입니다.

- **글**: 리눅스, 네트워크, 쿠버네티스, 하드웨어, 보안, 데브옵스 도구, SRE, AI 인프라를 기초·중급·심화로 나눠 씁니다.
- **공부 순서**: 주제별로 글을 읽는 차례입니다.
- **학습지**: 문제 은행에서 무작위로 뽑아 풀고, 채점하고, 틀린 문제를 다시 풉니다. 링크를 보내면 같은 학습지를 함께 풀 수 있습니다.

## 내 컴퓨터에서 보기

Node.js 24가 필요합니다.

```console
$ npm ci
$ npm run dev
```

`http://localhost:4321`을 엽니다.

## 글 쓰기

```console
$ npm run new -- linux my-post "글 제목"
$ npm run check
```

첫 명령은 `src/content/posts/linux/my-post.md`에 틀을 만듭니다. 다 쓰면 `draft: true`를 지웁니다. 두 번째 명령은 그림 문법, 빠진 항목, 피해야 할 표현을 찾아 줍니다.

- 문장과 머리말 규칙: [docs/writing.md](docs/writing.md)
- 그림 그리는 법: [docs/diagrams.md](docs/diagrams.md)

`main`에 올리면 GitHub Actions가 검사하고 배포합니다.

## 문제 추가하기

`src/data/quiz/<분야>.json`에 한 줄을 더합니다. `id`는 한 번 쓰면 바꾸지 않습니다. 공유 링크와 풀이 기록이 이 번호를 씁니다.

| 항목 | 뜻 |
| --- | --- |
| `type` | `choice`(보기 4개), `ox`(맞다/아니다), `short`(직접 쓰기) |
| `answer` | `choice`는 보기 순서(0부터), `ox`는 `true`나 `false`, `short`는 글자 |
| `accept` | `short`에서 함께 정답으로 볼 표기 |
| `why` | 해설 |
| `post` | 이어서 읽을 글의 주소(없어도 됩니다) |

## 자주 고치는 곳

| 바꿀 것 | 파일 |
| --- | --- |
| 블로그 이름, 소개, 분야 | `src/config.ts` |
| 공부 순서, 첫 화면의 글과 문제 | `src/data/paths.ts` |
| 색과 글꼴 | `src/styles/base.css` 맨 위 |
| 소개 화면 | `src/pages/about.astro` |

## 라이선스

글과 문제는 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ko), 코드는 [MIT](LICENSE)입니다. 사진은 글에 적힌 라이선스를 따릅니다. 글꼴은 Wanted Sans와 JetBrains Mono이며 둘 다 SIL Open Font License 1.1입니다.
