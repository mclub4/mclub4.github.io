---
title: "10%만 공개한 결제 화면, 새로고침하면 왜 바뀔까"
description: "같은 계정으로 결제 화면을 두 번 열어도 앱이 Unleash에 넘기는 ID가 달라지면 다른 화면이 나올 수 있습니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "요청의 10%를 새 버전으로 보내도 같은 계정이 계속 새 화면을 본다는 보장은 없습니다."
  - "Unleash의 점진적 공개에서 `stickiness`가 `default`이면 사용자 ID가 빠진 요청은 세션 ID로, 둘 다 빠진 요청은 무작위 값으로 판정합니다."
  - "같은 사용자 ID와 `groupId`를 쓰고 공개 비율만 높이면 먼저 뽑힌 계정은 계속 새 화면을 봅니다."
tags: [기능 플래그, Unleash, stickiness, 사용자 ID, 세션 ID]
needs: [deploy-strategies]
next: [canary-empty]
sources:
  - { t: "Unleash, 점진적 공개에서 ID를 고르는 방법", u: "https://docs.getunleash.io/guides/gradual-rollout" }
  - { t: "Unleash, 공개 비율과 groupId를 바꿀 때의 동작", u: "https://docs.getunleash.io/concepts/stickiness" }
  - { t: "Unleash 클라이언트 공통 시험, 10% 공개일 때의 ID별 결과", u: "https://github.com/Unleash/client-specification/blob/v6.1.0/specifications/10-flexible-rollout-strategy.json" }
  - { t: "Unleash Node.js SDK 6.12.2 소스, ID 선택과 공개 여부 판정", u: "https://github.com/Unleash/unleash-node-sdk/blob/v6.12.2/src/strategy/flexible-rollout-strategy.ts" }
  - { t: "Unleash Node.js SDK 6.12.2 소스, 1부터 100 사이의 번호 계산", u: "https://github.com/Unleash/unleash-node-sdk/blob/v6.12.2/src/strategy/util.ts" }
---

쇼핑몰에서 결제 화면을 열었더니 카드 목록 위에 쿠폰을 고르는 칸이 생겼습니다. 새로고침하니 그 칸이 사라졌습니다. 쿠폰을 쓰려면 예전처럼 다음 화면으로 넘어가야 합니다. 같은 계정으로 로그인해 있고 장바구니도 그대로입니다.

새 결제 화면을 10%만 공개하기로 했습니다. [카나리 배포](/posts/deploy-strategies/)에서 [요청의 10%를 새 버전으로 보내면](/posts/gateway-api/) 두 요청이 서로 다른 버전으로 갈 수 있습니다. 그런데 이 쇼핑몰에서는 **같은 서버가 두 요청을 받았습니다.**

## 두 번째 요청에서 빠진 값

이 서버에는 두 화면을 그리는 코드가 모두 들어 있습니다. 앱은 결제 화면을 열 때마다 **기능 플래그**를 확인합니다. 기능 플래그는 새 기능을 켤지 끌지 알려 주는 값입니다. 값이 `true`면 새 화면을, `false`면 예전 화면을 보여 줍니다.

이 쇼핑몰은 Unleash로 플래그를 관리합니다. 새 화면을 볼 사람을 조금씩 늘릴 수 있도록 [점진적 공개 규칙](https://docs.getunleash.io/concepts/activation-strategies) 하나만 둡니다. 공개 비율은 10%이고 다른 제한은 없습니다.

앱은 로그인한 계정을 구분하는 사용자 ID(`userId`)와 [세션 ID](/posts/session-rollout/)(`sessionId`)를 알고 있습니다. 그런데 처음 열 때는 Unleash에 두 값을 다 넘기고, 새로고침할 때는 세션 ID만 넘긴다고 해 봅니다.

Unleash가 앱 개발용으로 제공하는 라이브러리(SDK)에는 이 규칙을 판정하는 코드가 들어 있습니다. 여기서는 SDK 내부의 `isEnabled` 함수를 직접 호출해 봅니다. Unleash 서버에 연결할 필요는 없습니다.

내 PC에 [Node.js 24 LTS](https://nodejs.org/en/about/previous-releases)와 패키지 설치 도구인 npm을 준비합니다. 같은 PC의 새 Bash 셸에서 빈 작업 폴더를 만듭니다. 그 안에 [SDK 6.12.2](https://github.com/Unleash/unleash-node-sdk/releases/tag/v6.12.2)를 설치하고 확인용 파일을 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
npm install --prefix . --no-save --ignore-scripts unleash-client@6.12.2 &&
cat > check.cjs <<'EOF'
const Rollout = require('unleash-client/lib/strategy/flexible-rollout-strategy').default
const [stickiness, rollout, input] = process.argv.slice(2)
const groupId = 'Feature.flexibleRollout.10'
const rule = new Rollout()
console.log(rule.isEnabled({ stickiness, rollout, groupId }, JSON.parse(input)))
EOF
```

`check.cjs` 뒤에 ID를 고르는 방식(`stickiness`), 공개 비율, 앱이 넘기는 정보를 차례로 적습니다. `groupId`는 ID와 함께 계산에 쓰는 이름입니다. 예시의 이름과 ID는 Unleash 공통 시험에서 가져왔습니다. SDK 6.12.2는 Node.js 20 이상을 요구합니다.

`unleash-client/lib/strategy/...`는 패키지가 공개한 API가 아니라 내부 파일 경로입니다. 6.12.2에서는 불러올 수 있지만 SDK 버전을 바꾸면 경로가 없어질 수 있으니, 시험할 때는 버전을 고정합니다.

내 PC의 같은 작업 폴더에서 두 요청의 결과를 차례로 확인합니다. 아래는 [공통 시험의 기댓값](https://github.com/Unleash/client-specification/blob/v6.1.0/specifications/10-flexible-rollout-strategy.json#L95-L125)과 [SDK의 ID 선택 순서](https://github.com/Unleash/unleash-node-sdk/blob/v6.12.2/src/strategy/flexible-rollout-strategy.ts#L21-L46)를 바탕으로 만든 출력 예시입니다.

```console
$ node check.cjs default 10 '{"userId":"174","sessionId":"499"}'
true
$ node check.cjs default 10 '{"sessionId":"499"}'
false
```

세션 ID는 두 번 다 `499`입니다. 두 번째 요청에서 `"userId":"174"`만 빠졌는데 결과가 `false`로 바뀌었습니다.

## 같은 세션인데 왜 결과가 다를까

`default`에서는 사용자 ID를 먼저 고릅니다. 세션 ID는 사용자 ID가 없을 때만 씁니다.

SDK는 `groupId`와 선택한 ID를 콜론으로 이어 붙입니다. 이 문자열을 숫자로 바꾸는 함수가 해시 함수입니다. 여기서는 같은 문자열을 넣으면 같은 숫자가 나오는 MurmurHash3를 씁니다. 그 숫자를 100으로 나눈 나머지에 1을 더하면 **1부터 100 사이의 번호**가 나옵니다.

```compare
title: 같은 결제 화면을 두 번 열 때
desc: "공개 비율은 10%, stickiness는 default, groupId는 Feature.flexibleRollout.10입니다."
panels:
  - t: 처음 열 때
    tone: blue
    steps:
      - 앱이 넘긴 값 | userId 174, sessionId 499
      - 사용자 ID 선택 | groupId 뒤에 :174를 붙여 계산
      - 10 이하 | 새 화면
  - t: 새로고침할 때
    tone: orange
    steps:
      - 앱이 넘긴 값 | sessionId 499
      - 세션 ID 선택 | groupId 뒤에 :499를 붙여 계산
      - 10 초과 | 예전 화면
foot: 다른 조건 없이 이 규칙 하나로만 화면을 고르는 예입니다.
```

처음에 누가 새 화면을 봤는지 따로 기록할 필요가 없습니다. 같은 `groupId`와 같은 ID로 다시 계산하면 같은 번호가 나오기 때문입니다.

10%로 설정하면 1번부터 10번까지 새 화면을 보여 줍니다. 서로 다른 계정에 같은 번호가 나올 수도 있어서 계정 열 개 중 꼭 하나만 뽑히지는 않습니다.

## 계정마다 같은 화면을 보여 주려면

로그인 전 손님에게 한 세션 동안만 같은 화면을 보여 주려면 세션 ID로 충분합니다. 다만 휴대폰에서 쓰던 계정으로 PC에 로그인하면 두 기기의 세션 ID가 다를 수 있습니다. 기기를 바꿔도 같은 화면을 보여 주려면 양쪽에서 같은 사용자 ID를 넘깁니다.

`default`에서 두 ID가 모두 빠지면 SDK는 판정할 때마다 무작위 값을 뽑습니다. 새로고침을 몇 번 해서 같은 화면이 나와도 다음번에 같은 화면이 나온다는 보장은 없습니다.

계정으로만 고르려면 `stickiness`를 `userId`로 지정합니다. 이때 사용자 ID를 빠뜨리면 세션 ID가 있어도 이 규칙은 `false`를 돌려줍니다. `sessionId`로 지정한 경우도 세션 ID가 없으면 `false`입니다.

앞의 쇼핑몰에서 설정만 `userId`로 바꾸면 두 번째 결과는 여전히 `false`입니다. 앞에서는 세션 ID로 구한 번호가 10을 넘었습니다. 이번에는 사용자 ID가 없어서 번호를 계산하기 전에 `false`가 나옵니다.

**새로고침을 처리하는 코드에서도 로그인한 계정의 ID를 넘깁니다.** 내 PC의 같은 작업 폴더에서 고치기 전과 후를 비교합니다. 마지막에는 세션 ID를 빼고 확인합니다. 아래는 [SDK의 판정 코드](https://github.com/Unleash/unleash-node-sdk/blob/v6.12.2/src/strategy/flexible-rollout-strategy.ts#L21-L46)와 공통 시험을 바탕으로 만든 출력 예시입니다.

```console
$ node check.cjs userId 10 '{"sessionId":"499"}'
false
$ node check.cjs userId 10 '{"userId":"174","sessionId":"499"}'
true
$ node check.cjs userId 10 '{"userId":"174"}'
true
```

## 25%로 늘려도 먼저 뽑힌 계정은 남습니다

SDK는 번호를 구한 다음에 그 번호를 공개 비율과 비교합니다. 같은 사용자 ID와 `groupId`를 쓰고 공개 비율만 25%로 올려 봅니다. 1번부터 10번까지는 그대로 남고 11번부터 25번까지가 새로 들어옵니다.

`groupId`의 기본값은 플래그 이름입니다. 예시의 `Feature.flexibleRollout.10`에서 끝의 `10`도 이름의 일부입니다. 이걸 `25`로 고치면 해시 함수에 넣는 문자열이 달라져 먼저 뽑힌 계정도 빠질 수 있습니다.

내 PC의 같은 작업 폴더에서 `check.cjs`는 그대로 두고 공개 비율만 바꿉니다. 출력은 [Unleash의 공개 비율 변경 규칙](https://docs.getunleash.io/concepts/stickiness#changing-the-rollout-percentage)을 앞의 시험 계정에 적용한 예시입니다.

```console
$ node check.cjs userId 10 '{"userId":"174"}'
true
$ node check.cjs userId 25 '{"userId":"174"}'
true
```
