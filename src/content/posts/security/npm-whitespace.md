---
title: "코드 리뷰 화면에 보이지 않던 npm 악성코드"
description: "npm 패키지를 설치하기 전에 긴 줄을 찾아 빈칸 뒤에 숨은 코드를 확인하는 방법입니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "공격자는 평범한 코드 뒤에 빈칸을 길게 넣고 화면 밖에 악성코드를 덧붙였습니다."
  - "자동 줄바꿈을 켜고, 저장소에 있는 소스와 함께 npm에 올라온 파일도 살펴봅니다."
  - "검토한 버전을 package-lock.json에 고정하고 설치 스크립트가 필요 없으면 npm ci --ignore-scripts로 설치합니다."
tags: [npm, 공급망 공격, postinstall, package-lock.json, Shai-Hulud]
needs: []
next: [xz-backdoor, github-actions]
sources:
  - { t: "Aikido가 분석한 빈칸과 유니코드 사례", u: "https://www.aikido.dev/blog/introducing-safe-chain" }
  - { t: "Aikido의 rand-user-agent 조사 보고서", u: "https://www.aikido.dev/blog/catching-a-rat-remote-access-trojian-rand-user-agent-supply-chain-compromise" }
  - { t: "Aikido의 debug와 chalk 사고 보고서", u: "https://www.aikido.dev/blog/npm-debug-and-chalk-packages-compromised" }
  - { t: "Socket의 Shai-Hulud 분석", u: "https://socket.dev/glossary/shai-hulud" }
  - { t: "npm 12 설정 문서", u: "https://docs.npmjs.com/cli/v12/using-npm/config/" }
---

파일을 열어 보니 짧은 코드가 몇 줄 있습니다. 그런데 창 아래에 가로 스크롤 막대가 보입니다. 오른쪽으로 한참을 밀어도 빈칸만 나옵니다. 더 밀어 보니 아까 끝났다고 생각한 줄에 코드가 또 있습니다.

## 짧아 보이던 줄이 434자입니다

숫자를 찍는 자바스크립트 파일로 같은 모양을 만들어 봤습니다. 첫 줄은 `const n = 3;`이고 둘째 줄은 `console.log(n);`으로 시작합니다. 두 줄 가운데 200자가 넘는 줄만 골라 봅니다.

```console
$ awk 'length > 200 {print FILENAME, FNR, length}' demo.js
demo.js 2 434
```

왼쪽부터 파일 이름, 줄 번호, 글자 수입니다. 둘째 줄에서 눈에 보이던 코드는 세미콜론까지 세어도 15자입니다. 나머지 419자는 뭘까요?

```console
$ sed -n '2p' demo.js | tr -s ' '
console.log(n); console.log(n + 1);
$ node demo.js
3
4
```

`sed`로 둘째 줄만 꺼내고 `tr -s ' '`로 연달아 나온 빈칸을 한 칸으로 줄였습니다. 원본에는 두 문장 사이에 빈칸이 400개 있습니다. 직접 만든 예제를 실행하니 3과 4가 다 찍힙니다. 출처가 의심스러운 파일은 실행하지 말고 내용만 살펴봅니다.

```compare
title: 같은 파일을 열고 자동 줄바꿈만 바꿨습니다
panels:
  - t: 줄바꿈 끄기
    tone: orange
    list:
      - "1　`const n = 3;`"
      - "2　`console.log(n);`"
    note: 나머지는 창 오른쪽 밖에 있습니다.
  - t: 줄바꿈 켜기
    tone: green
    list:
      - "1　`const n = 3;`"
      - "2　`console.log(n);`"
      - "　　⋮"
      - "　　`console.log(n + 1);`"
    note: 아래로 이어져도 줄 번호는 여전히 2입니다.
```

자바스크립트에서 두 문장 사이의 빈칸은 몇 개든 상관없습니다. 사람이 읽을 때만 차이가 납니다. 편집기나 코드 리뷰 화면에서 자동 줄바꿈을 꺼 두면 오른쪽에 문장이 더 있어도 그대로 다음 줄로 넘어가기 쉽습니다.

200자는 이 예제에서 정한 기준입니다. 용량을 줄이려고 줄바꿈을 없애면 정상적인 코드도 한 줄이 길어집니다. 긴 줄을 찾았다면 **유독 그 줄만 긴지**, 중간에 빈칸이 몰려 있는지 봅니다.

## GitHub에서만 보면 왜 놓칠까요?

npm은 자바스크립트 코드를 패키지로 묶어 올리고 내려받는 도구입니다. 보안 업체 Aikido는 `rand-user-agent`와 `react-html2pdf.js` 두 패키지에서 빈칸 뒤에 숨은 악성코드를 찾았습니다. 다른 패키지에서는 눈에 보이지 않는 유니코드 문자에 코드를 숨긴 사례도 있습니다. 이때는 줄바꿈을 켜도 숨은 글자가 보이지 않습니다.

`rand-user-agent`에는 한 가지 문제가 더 있었습니다. 당시 GitHub 저장소에서 확인할 수 있던 마지막 버전은 2.0.82였습니다. npm에는 이미 2.0.83과 2.0.84가 올라와 있었습니다. 이 두 버전과 1.0.110에는 외부에서 명령을 받아 실행하는 코드가 들어 있었습니다.

그래서 버전을 올릴 때는 **npm에서 실제로 받을 파일**을 비교합니다. 예를 들어 `pkg`라는 패키지를 1.0.0에서 1.0.1로 올린다면 이렇게 씁니다.

```bash
npm diff --diff=pkg@1.0.0 --diff=pkg@1.0.1
```

먼저 `package.json`을 봅니다. 패키지 이름과 버전, 실행할 명령 등을 적어 둔 파일입니다. 여기에 `preinstall`이나 `postinstall`이 새로 생겼다면 그 명령이 읽는 파일까지 따라가 봅니다.

## 프로그램을 켜기도 전에 실행될 수 있습니다

npm이 패키지를 설치하기 직전에 실행하는 명령은 `preinstall`입니다. 설치한 직후에 실행하는 명령은 `postinstall`입니다. 설치할 때 필요한 프로그램을 컴파일하는 데도 씁니다. 이런 명령을 허용하면 내 프로그램에서 그 패키지를 한 번도 불러오지 않아도 코드가 실행됩니다.

2025년 9월 8일에 발견된 `chalk`와 `debug`의 악성코드는 브라우저에서 암호화폐 송금 주소를 바꿨습니다. 같은 달에 나타난 Shai-Hulud는 설치할 때부터 움직였습니다. `postinstall`로 실행돼 npm 토큰을 훔쳤습니다. 토큰은 비밀번호 대신 쓰는 인증 정보입니다. Shai-Hulud는 이 토큰으로 다른 패키지에 자기 코드를 넣어 퍼뜨렸습니다. 이렇게 스스로 복제해 퍼지는 프로그램을 웜이라고 합니다. 그해 11월에 나온 변종은 `preinstall`로 더 일찍 실행됐습니다.

```cycle
title: Shai-Hulud가 다음 패키지로 퍼진 경로
center: 다른 개발자가 설치하면 반복
tone: red
steps:
  - 패키지 A 설치 | 개발자 컴퓨터에서 postinstall 실행
  - npm 토큰 탈취 | 토큰으로 올릴 수 있는 패키지 B 발견
  - 패키지 B 배포 | 웜이 든 새 버전을 npm에 올림
```

여럿이 작업한 코드를 자주 합치고 자동으로 빌드와 테스트를 하는 방식을 지속적 통합(CI)이라고 합니다. CI에서 테스트만 하는 작업에는 패키지를 올릴 토큰을 주지 않습니다. 비공개 패키지를 받아야 한다면 읽기 권한만 줍니다.

## 매번 새 버전을 받을 필요는 없습니다

`package-lock.json`은 함께 설치할 패키지의 버전까지 기록해 둔 파일입니다. 이 파일을 코드와 함께 검토해서 저장소에 올립니다. CI에서는 `npm ci`로 이 파일에 적힌 버전을 그대로 설치합니다. 버전이 `package.json`의 조건과 맞지 않으면 기록을 고치지 않고 설치를 멈춥니다.

이미 악성 버전을 기록했다면 `npm ci`도 그 버전을 설치합니다.

설치 스크립트가 필요 없다면 `npm ci --ignore-scripts`를 씁니다. npm 12부터는 기본 설정에서도 따로 허용하지 않은 의존 패키지의 설치 스크립트를 건너뜁니다. 다만 `--ignore-scripts`를 써도 나중에 프로그램이 패키지를 불러오면 그 안의 코드는 실행됩니다.

새 버전이 나오고 며칠 뒤부터 받도록 설정할 수도 있습니다. npm 11.10.0부터는 프로젝트의 npm 설정 파일인 `.npmrc`에 `min-release-age=3`을 적으면 됩니다. 기본 설정에서는 기다리지 않습니다. 값을 3으로 정하면 나온 지 사흘이 지난 버전만 고릅니다.

> [!WARNING]
> 보안 문제를 고친 버전도 사흘 동안 기다리게 됩니다. 급한 업데이트라면 수정한 파일을 확인하고 대기 기간을 조정합니다.
