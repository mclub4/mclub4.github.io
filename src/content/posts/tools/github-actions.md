---
title: "git push 뒤에 저절로 벌어지는 일"
description: "GitHub Actions로 코드를 올릴 때마다 시험하고, 시험을 통과한 파일만 서버에 보내는 순서를 짭니다."
category: tools
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "GitHub Actions에 `on: push`라고 적어 두면 코드를 올릴 때마다 GitHub가 정해 둔 일을 실행합니다."
  - "배포 작업에 `needs: test`를 적으면 시험에 통과해야 배포를 시작합니다. 시험한 파일은 배포 작업에 따로 건넵니다."
tags: [GitHub Actions, workflow, runner, npm, 배포, GITHUB_TOKEN]
needs: [git-is-snapshots]
next: [npm-whitespace, deploy-strategies]
sources:
  - { t: "GitHub Actions 워크플로 문법", u: "https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax" }
  - { t: "GitHub Actions의 artifact와 cache", u: "https://docs.github.com/en/actions/concepts/workflows-and-actions/workflow-artifacts" }
  - { t: "GitHub Actions 보안 지침", u: "https://docs.github.com/en/actions/reference/security/secure-use" }
  - { t: "GitHub의 pull_request_target 사용 지침", u: "https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target" }
  - { t: "GitHub 보안 권고문 CVE-2025-30066", u: "https://github.com/advisories/GHSA-mrrh-fwg8-r2c3" }
---

장바구니에 3천 원짜리 상품을 두 개 담았는데 합계가 3천 원입니다. 계산을 고치고, 6천 원이 나오는지 시험하고, 고친 파일을 서버에 복사합니다.

그런데 복사하기 직전에 한 줄을 더 고쳤습니다. 방금 시험한 코드와 서버에 올라간 코드가 달라졌습니다.

## 어느 코드를 시험했을까

자바스크립트로 만든 장바구니를 시험해 봅니다. 상품 가격에 수량을 곱한 값이 6천 원과 같아야 마지막 줄이 나옵니다.

```console
$ npm test

> cart@1.0.0 test
> node test.js

상품 두 개의 합계가 6000원입니다.
```

`npm`은 자바스크립트 코드 묶음(패키지)을 설치하거나 명령을 실행하는 도구입니다. `npm test`를 치면 프로젝트 설정 파일인 `package.json`에서 `scripts`의 `test` 항목을 찾아 실행합니다. 여기서는 `node test.js`입니다.

어떤 파일로 시험했는지 이 출력만 보고는 알 수 없습니다. **GitHub에 올린 커밋**을 하나 정해 그 안의 파일로 시험하면 어떨까요?

```flow
title: 한 줄을 더 고치면 어느 쪽에 들어갈까
steps:
  - t: 내 컴퓨터
    d: 계산을 고쳐 커밋 A를 만듭니다
    next: git push
  - t: GitHub
    d: 커밋 A를 받습니다
    tone: blue
    next: A를 지정
  - t: 시험용 컴퓨터
    d: A의 파일로 npm test를 실행합니다
    tone: green
foot: push 뒤에 고친 한 줄은 아직 내 컴퓨터에만 있습니다.
```

## GitHub에 시험 순서를 적어 둡니다

GitHub Actions는 코드를 올릴 때마다 이 시험을 대신 실행해 줍니다. 언제 무슨 일을 할지 적은 파일을 워크플로(workflow)라고 합니다.

저장소에 `.github/workflows/test.yml`을 만들어 아래 내용을 넣습니다. YAML은 들여쓰기로 항목 사이의 관계를 나타내는 형식입니다.

```yaml
on: push
permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: '24'
      - run: npm ci
      - run: npm test
```

`on: push`는 `git push`로 코드를 올릴 때 실행하라는 뜻입니다. GitHub는 작업마다 저장소 접근용 임시 인증 정보(`GITHUB_TOKEN`)를 발급합니다. `permissions` 아래에 `contents: read`를 적어 코드 읽기만 허용했습니다.

`jobs` 아래에 작업(job)을 하나 두고 이름을 `test`로 지었습니다. 이 작업을 맡는 컴퓨터가 러너(runner)입니다. `runs-on: ubuntu-latest`로 GitHub가 준비한 우분투 러너를 골랐습니다.

`steps` 아래에서 `-`로 시작하는 줄이 각각 한 단계(step)입니다. 러너는 위에서부터 차례로 실행합니다. `uses`는 미리 만들어 둔 프로그램인 액션(action)을 불러옵니다. `run`에는 직접 칠 명령을 적습니다.

| 단계 | 러너가 하는 일 |
| --- | --- |
| `actions/checkout` | 방금 올린 커밋의 파일을 작업 폴더에 꺼냅니다. |
| `actions/setup-node` | 자바스크립트를 실행할 Node.js를 준비합니다. `with` 아래의 `node-version`으로 버전 24를 골랐습니다. |
| `npm ci` | `package-lock.json`에 기록한 버전대로 필요한 패키지를 설치합니다. |
| `npm test` | 앞에서 본 장바구니 시험을 실행합니다. |

`package-lock.json`도 함께 커밋해야 합니다. 이 파일을 빠뜨리면 여기서는 `npm ci`에서 멈춥니다. GitHub 저장소의 Actions 탭에서 해당 실행을 열고 `test`를 누르면 어느 단계에서 멈췄는지 보입니다.

## 시험이 끝났는데 파일은 어디 갔을까

위 파일로는 시험까지만 합니다. 서버에 파일을 복사하려면 `jobs` 아래에 배포 작업 `deploy`를 추가합니다. `test` 아래쪽에 적어도 두 작업은 동시에 시작할 수 있습니다. `deploy` 안에 `runs-on`과 같은 깊이로 **`needs: test`**를 적습니다. 이제 `test`가 성공해야 배포를 시작합니다. 실제 배포는 검토를 마친 코드만 올리는 브랜치로 제한합니다.

그런데 `deploy`의 작업 폴더에는 장바구니 파일이 없습니다. 한 job의 단계들은 같은 폴더를 쓰지만 GitHub는 job마다 새 우분투 러너를 준비합니다.

`needs`로 순서를 정했으니 이제 파일을 건넬 차례입니다. 작업이 끝나도 쓸 수 있게 GitHub에 올려 둔 결과물을 artifact라고 합니다.

```seq
title: 시험을 통과한 파일을 배포할 때까지
actors: [test 러너, GitHub, deploy 러너]
msgs:
  - { note: npm test 통과, at: test 러너, tone: green }
  - { from: test 러너, to: GitHub, t: 장바구니 파일 업로드, d: artifact로 보관 }
  - { gap: test 성공 후 deploy 시작 }
  - { from: deploy 러너, to: GitHub, t: 보관한 파일 요청 }
  - { from: GitHub, to: deploy 러너, t: 장바구니 파일, tone: blue }
  - { note: 서버로 복사, at: deploy 러너, tone: green }
```

`test` 마지막에 `upload-artifact`로 시험한 파일을 올립니다. `deploy` 첫 단계에서 `download-artifact`로 그 파일을 받아 서버에 복사합니다.

npm이 내려받은 패키지는 다음 시험 때 시간을 아끼려고 캐시(cache)에 저장해 둘 수 있습니다. 캐시가 비어 있어도 패키지를 다시 받으면 시험을 계속할 수 있습니다.

## 액션 이름 뒤에 왜 긴 문자열이 붙을까

`@` 뒤에 `v7` 같은 태그를 적으면 읽기는 쉽습니다. 그런데 태그가 가리키는 커밋은 바뀔 수 있습니다. 2025년 3월에는 공격자가 `tj-actions/changed-files`의 여러 태그를 바꿔 악성 코드를 실행하게 했습니다. 이 코드는 실행 기록에 비밀값을 남겼습니다(CVE-2025-30066).

그래서 위 예시에는 액션의 특정 커밋을 가리키는 해시를 줄이지 않고 적었습니다. 태그가 바뀌어도 같은 코드를 실행합니다. `#` 뒤에 적은 버전은 사람이 읽는 메모입니다.

> [!WARNING]
> 서버 접속 키는 GitHub의 비밀값 저장소인 Secrets에 넣고 배포 단계에만 넘깁니다.
>
> GitHub에서 저장소를 자기 계정으로 복제한 사본을 fork라고 합니다. 거기서 고친 코드를 원본에 합쳐 달라는 요청이 풀 리퀘스트(PR)입니다. 공개 저장소에서 이런 PR을 `pull_request`로 시험하면 기본적으로 `GITHUB_TOKEN`은 읽기 전용이고 저장소의 비밀값은 넘어오지 않습니다.
>
> `pull_request_target`은 원본 저장소의 권한으로 실행합니다. 그래서 [2026년 12월 2일부터 공개 저장소의 기본 설정은 `pull_request_target` 실행을 차단합니다](https://github.blog/changelog/2026-12-02-github-actions-will-block-pull-request-target-by-default-in-affected-public-repo/). 정책을 바꿔 허용하더라도 외부 PR의 코드를 가져와 시험하지 마세요. `npm test`만 쳐도 PR을 보낸 사람이 `package.json`에 적은 명령이 그 권한으로 실행됩니다.
