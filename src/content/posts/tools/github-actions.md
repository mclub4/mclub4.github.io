---
title: "git push 뒤에 저절로 벌어지는 일"
description: "GitHub Actions로 장바구니 코드를 시험하고, 배포 작업이 받은 파일이 시험한 파일과 같은지 확인합니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "이 예에서는 `git push`로 브랜치에 코드를 올리면 GitHub Actions가 그 브랜치의 마지막 커밋을 시험합니다."
  - "배포 작업은 `main`에 올린 코드가 시험을 통과하고 배포 환경의 보호 규칙을 만족해야 시작합니다."
  - "`needs: test`로 작업 순서를 정하고, 시험한 파일은 artifact로 건넵니다."
tags: [GitHub Actions, workflow, runner, npm, 배포, GITHUB_TOKEN]
needs: [git-is-snapshots]
next: [npm-whitespace, deploy-strategies]
sources:
  - { t: "GitHub Actions 워크플로 문법", u: "https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax" }
  - { t: "GitHub Actions 작업 사이에 파일 건네기", u: "https://docs.github.com/en/actions/tutorials/store-and-share-data" }
  - { t: "GitHub 배포 환경과 보호 규칙 설정", u: "https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments" }
  - { t: "npm 11의 npm test 실행 예시", u: "https://docs.npmjs.com/cli/v11/commands/npm-test/" }
  - { t: "GitHub의 pull_request_target 사용 지침", u: "https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target" }
---

장바구니에 3천 원짜리 상품을 두 개 담았는데 합계가 3천 원입니다. 계산을 고치고 6천 원이 나오는지 시험했습니다.

그런데 서버에 복사하기 직전에 한 줄을 더 고쳤습니다. 방금 시험한 코드와 서버에 올라간 코드가 달라졌습니다.

## 어느 코드를 시험했을까

내 PC에 Git과 Node.js 24, 그리고 Node.js 24에 함께 들어 있는 npm 11을 준비합니다. Node.js는 자바스크립트를 실행하고 npm은 패키지를 관리합니다. 내 PC의 Bash에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
git init -b main &&
mkdir -p .github/workflows
```

이 폴더에 `cart.js`를 만들고 가격과 수량을 곱하는 함수를 적습니다.

```js
module.exports = (price, quantity) => price * quantity
```

`test.js`에서 이 함수를 시험합니다. 3천 원에 2를 곱한 값이 6천 원과 다르면 시험이 실패합니다.

```js
const assert = require('node:assert/strict')
const total = require('./cart.js')
const sum = total(3000, 2)
assert.equal(sum, 6000)
console.log(`상품 두 개의 합계가 ${sum}원입니다.`)
```

`package.json`에 `npm test`로 실행할 명령을 적습니다.

```json
{
  "name": "cart",
  "version": "1.0.0",
  "scripts": { "test": "node test.js" }
}
```

내 PC의 작업 폴더에서 `npm install --package-lock-only`를 실행합니다. 패키지 버전을 기록하는 잠금 파일 `package-lock.json`이 생깁니다. 같은 폴더에서 시험합니다. npm 공식 문서의 출력 형식에 위 계산 결과를 넣은 예시입니다.

```console
$ npm test

> cart@1.0.0 test
> node test.js

상품 두 개의 합계가 6000원입니다.
```

계산은 맞습니다. 그런데 이 출력만 봐서는 한 줄을 더 고치기 전인지 후인지 모릅니다. 그래서 **GitHub에 올린 커밋**을 하나 정해 시험합니다.

```flow
title: 한 줄을 더 고치면 어느 쪽에 들어갈까
steps:
  - t: 내 컴퓨터
    d: 계산을 고쳐 커밋 A를 만듭니다
    next: main에 push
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

GitHub Actions에 시험을 맡겨 봅니다. 언제 무슨 일을 할지 적어 둔 파일을 워크플로라고 합니다. `jobs` 아래에 시험 작업(`test`)과 배포 작업(`deploy`)을 둡니다. 여기서는 배포 작업이 받은 파일만 확인합니다. 서버에 복사하지는 않습니다.

내 PC의 작업 폴더에 `.github/workflows/test.yml`을 만듭니다. 들여쓰기를 그대로 맞춥니다. `run` 명령은 작업을 맡은 컴퓨터인 러너에서 실행합니다.

```yaml
on: push
permissions:
  contents: read

jobs:
  test:
    if: github.event.deleted == false
    runs-on: ubuntu-latest
    outputs:
      check: ${{ steps.sum.outputs.check }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: '24'
      - run: npm ci
      - run: npm test
      - id: sum
        run: echo "check=$(sha256sum cart.js)" >> "$GITHUB_OUTPUT"
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: cart
          path: cart.js
          if-no-files-found: error

  deploy:
    needs: test
    if: github.ref == 'refs/heads/main'
    environment: production
    runs-on: ubuntu-latest
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: cart
      - env:
          CHECK: ${{ needs.test.outputs.check }}
        run: printf '%s\n' "$CHECK" | LC_ALL=C sha256sum -c -
```

`on: push`는 브랜치나 태그를 올리거나 지울 때 적용됩니다. 지울 때는 `test`의 `if`로 시험을 건너뜁니다. 작업마다 받는 임시 인증 정보(`GITHUB_TOKEN`)에는 `contents: read`로 코드 읽기만 허용합니다.

러너는 `steps`를 위에서부터 실행합니다. `uses`는 미리 만든 프로그램인 액션을 부릅니다.

| 단계 | 러너가 하는 일 |
| --- | --- |
| `checkout` | 방금 올린 마지막 커밋의 파일을 꺼냅니다. |
| `setup-node` | Node.js 24를 준비합니다. |
| `npm ci` | 잠금 파일에 적힌 버전대로 설치합니다. 이 예에서도 잠금 파일이 없으면 멈춥니다. |
| `npm test` | 장바구니 합계를 시험합니다. |

## 시험이 끝났는데 파일은 어디 갔을까

`deploy`를 아래에 적기만 하면 두 작업이 동시에 시작할 수 있습니다. **`needs: test`**를 적으면 `test`가 성공해야 `deploy`를 시작합니다. 그래도 `deploy`의 작업 폴더에는 `cart.js`가 없습니다. `ubuntu-latest`를 고르면 GitHub가 작업마다 새 우분투 러너를 준비하기 때문입니다.

작업이 끝나도 쓸 수 있게 GitHub에 올려 둔 결과물을 artifact라고 합니다.

```seq
title: main에 올린 장바구니 파일을 확인하는 순서
actors: [test 러너, GitHub, deploy 러너]
msgs:
  - { note: npm test 통과, at: test 러너, tone: green }
  - { from: test 러너, to: GitHub, t: upload-artifact, d: cart.js를 cart로 보관 }
  - { gap: test 성공 후 환경 보호 규칙을 통과하면 deploy 시작 }
  - { from: deploy 러너, to: GitHub, t: download-artifact, d: 같은 실행의 cart 요청 }
  - { from: GitHub, to: deploy 러너, t: cart.js, tone: blue }
  - { note: 파일 내용 확인, at: deploy 러너, tone: green }
```

`test` 러너는 `sha256sum`으로 파일 내용에서 해시라는 값을 계산합니다. 해시와 파일 이름을 `GITHUB_OUTPUT`에 적어 작업의 출력(`outputs`)으로 건넵니다. `deploy` 러너는 이 출력을 `CHECK`에 담습니다. 파일을 받은 뒤 `sha256sum -c`로 해시가 같은지 확인합니다. 이 비교는 `deploy`가 받은 파일이 같은 실행의 `test`가 올린 파일과 같다는 것만 보여 줍니다. 내 PC에서 나중에 고친 줄이 섞이지 않는 까닭은 러너가 커밋에 든 파일을 꺼내 시험하기 때문입니다.

```compare
title: 장바구니에 외부 패키지를 추가한다면
panels:
  - t: artifact
    tone: blue
    sub: 시험한 `cart.js`
    note: 같은 실행의 배포 작업에 바로 이 파일을 건넵니다.
  - t: 캐시(cache)
    sub: npm이 내려받은 패키지
    note: 다음 시험 때 시간을 아낍니다. 없으면 다시 받습니다.
```

## main에 올린 파일을 확인합니다

GitHub에 연습용으로 빈 공개 저장소를 만듭니다. Settings의 Environments에서 `production` 환경을 만듭니다. Selected branches and tags를 고르고 Branch 규칙에 `main`만 추가합니다. `deploy`의 `if`에서도 브랜치 이름을 확인합니다.

운영 환경에서는 Required reviewers에 검토자를 지정합니다. 본인 승인과 관리자 우회도 막습니다. 서버 접속 키는 이 환경의 Secrets에 보관해 배포 단계에만 넘깁니다.

내 PC에서 GitHub 인증을 마치고 작업 폴더에서 실행합니다. `REMOTE-URL`은 새 저장소 주소로 바꿉니다.

```bash
git add cart.js test.js package.json package-lock.json .github/workflows/test.yml
git commit -m '장바구니 합계 시험'
git remote add origin REMOTE-URL
git push -u origin main
```

Actions 탭에서 방금 실행한 워크플로를 엽니다. `test`의 `npm test` 단계에서 6천 원을 확인합니다. 해시가 같으면 `deploy`의 마지막 단계에서 다음 줄이 나옵니다. [GNU Coreutils 소스](https://github.com/coreutils/coreutils/blob/v9.13/src/cksum.c#L1496-L1505)의 출력 형식을 따른 예시입니다.

```text
cart.js: OK
```

## 액션 이름 뒤에 왜 긴 문자열이 붙을까

`@` 뒤에 커밋 해시를 전부 적어 액션 코드를 고정했습니다. `v7` 같은 태그는 가리키는 커밋이 바뀔 수 있습니다. 2025년 3월에는 [공격자가 `tj-actions/changed-files`의 태그를 바꿔 실행 기록에 비밀값을 노출했습니다](https://github.com/advisories/GHSA-mrrh-fwg8-r2c3).

## 외부 코드는 어떤 권한으로 시험할까

고친 코드를 합쳐 달라는 요청을 풀 리퀘스트(PR)라고 합니다. 공개 저장소의 사본(fork)에서 온 PR을 `pull_request`로 시험한다고 해 봅니다. 기본적으로 `GITHUB_TOKEN`은 읽기 전용이고 다른 비밀값은 넘어오지 않습니다.

`pull_request_target`은 원본 저장소의 권한으로 실행합니다. 공개 저장소의 기본 정책은 이를 차단합니다. 이 권한으로 러너에서 외부 코드를 받아 `npm test`를 실행하면 PR 작성자가 정한 명령이 실행됩니다.

> [!WARNING]
> `pull_request_target`에서 외부 PR의 코드를 가져와 실행하지 마세요.
