---
title: "캐시를 지웠는데 왜 옛 가격이 다시 나타날까"
description: "머그잔 가격을 내리고 캐시를 지운 뒤에도, 먼저 시작한 조회가 정가를 다시 저장하는 과정을 따라갑니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "캐시를 지운 뒤 DB에서 새 가격을 확정하면 그사이에 들어온 조회가 캐시에 옛 가격을 채울 수 있습니다."
  - "DB를 먼저 바꿔도 이미 옛 가격을 읽어 둔 요청이 캐시 삭제 뒤에 그 값을 다시 쓸 수 있습니다."
  - "논문의 lease 방식에서는 캐시가 삭제 요청을 처리하면 같은 키에 앞서 발급한 토큰으로는 값을 쓸 수 없습니다. Redis에는 이 명령이 없어 토큰 키와 Lua 스크립트로 만듭니다."
tags: [캐시, cache-aside, 캐시 무효화, stale set, lease]
needs: [redis-expiry, tx-rollback]
next: [cache-stampede, replica-visibility, redis-unlock]
sources:
  - { t: "Azure 아키텍처 센터, cache-aside에서 원본 갱신과 캐시 삭제 순서", u: "https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside" }
  - { t: "USENIX 논문 Scaling Memcache at Facebook, 3.2.1절 Leases", u: "https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf#page=4" }
  - { t: "Cache made consistent, 캐시를 채우는 도중에 원본이 바뀌는 예", u: "https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/" }
  - { t: "AWS Builders’ Library, 캐시에 값을 넣을 때 정하는 유효 기간", u: "https://aws.amazon.com/builders-library/caching-challenges-and-strategies/" }
  - { t: "Redis 문서, Lua 스크립트의 원자적 실행", u: "https://redis.io/docs/latest/develop/programmability/eval-intro/" }
---

할인 행사를 시작하면서 머그잔 가격을 내렸습니다. 상품 페이지를 빨리 띄우려고 따로 저장해 둔 가격도 지웠습니다. 그런데 잠시 뒤 상품 페이지를 열면 여전히 정가가 뜹니다. 관리 화면에서 원본을 다시 확인해도 할인가가 맞습니다.

## 캐시를 지워도 앱에는 정가가 남습니다

가격 원본은 데이터베이스(DB)에 있고, 상품 페이지에서 쓰는 사본은 캐시에 있습니다. 상품을 조회할 때 앱은 캐시부터 봅니다. 가격이 없으면 DB에서 읽어 와서 캐시에 넣습니다. 앱이 필요할 때 이렇게 캐시를 채우는 방식을 **cache-aside**라고 합니다.

앱이 DB에서 정가를 읽은 뒤 캐시에 넣기 직전에 잠시 멈췄다고 해 봅니다. 그사이에 관리자가 가격을 내리고 캐시를 지웁니다. 앱이 이미 읽어 둔 가격은 어떻게 될까요?

내 PC의 터미널에서 새 Bash 셸을 열고 변수만으로 두 요청의 순서를 따라가 봅니다. 변수만 쓰므로 어느 Bash에서 실행해도 같은 출력이 나옵니다.

`db`는 원본, `cache`는 사본, `saved`는 앱이 읽어 둔 가격입니다. 첫 번째 `cache=`는 처음부터 캐시가 빈 상태를, 두 번째는 관리자가 캐시를 지우는 동작을 나타냅니다. `${cache:-없음}`은 `cache`가 비었을 때 ‘없음’을 표시합니다.

```console
$ db=정가
$ cache=
$ saved=$db
$ db=할인가
$ cache=
$ printf 'DB=%s 캐시=%s 조회=%s\n' "$db" "${cache:-없음}" "$saved"
DB=할인가 캐시=없음 조회=정가
$ cache=$saved
$ printf 'DB=%s 캐시=%s\n' "$db" "${cache:-없음}"
DB=할인가 캐시=정가
```

첫 번째 출력에서 캐시는 비었지만 `saved`에는 정가가 남았습니다. 앱이 조회를 마저 처리하면서 `cache=$saved`를 실행하자 캐시에 정가가 생겼습니다. 이제 다른 사람이 페이지를 열어도 앱은 캐시에서 정가를 찾아 그대로 보여 줍니다.

## 캐시부터 지우면 새 조회도 정가를 읽습니다

처음에 DB와 캐시 양쪽에 정가가 있다고 해 봅니다. 가격을 수정하는 쪽에서 캐시를 먼저 지우면 DB에 할인가를 저장할 때까지 틈이 생깁니다.

```flow
title: 캐시를 지운 뒤 DB를 바꾸기 전에 조회가 끝난 경우
steps:
  - 수정 요청 | 캐시에서 머그잔 가격을 지웁니다
  - t: 조회 요청
    d: 캐시가 비어 DB에서 정가를 읽습니다
    tone: blue
  - t: 조회 요청
    d: 캐시에 정가를 넣습니다
    tone: red
  - 수정 요청 | DB에 할인가를 확정합니다
foot: 수정 요청은 캐시를 한 번만 지웁니다. DB에는 할인가, 캐시에는 정가가 남습니다.
```

그래서 DB에서 가격 변경을 확정하는 [커밋](/posts/tx-rollback/)을 마친 뒤 캐시를 지웁니다. 여기서는 복제본 없이, 가격을 바꾼 바로 그 DB에서 읽는다고 가정합니다. [복제본](/posts/replica-visibility/)에서 읽으면 커밋 뒤에도 옛 가격을 읽을 수 있습니다. 이제 캐시를 지운 직후 새로 조회하면 DB에서 이미 확정한 할인가를 가져옵니다.

## 먼저 시작한 조회는 언제 캐시를 채울까

처음 셸 예시로 돌아가 봅니다. 캐시에 있던 머그잔 가격이 마침 [만료돼서](/posts/redis-expiry/) 캐시가 비었습니다. 조회 요청이 DB에서 정가를 읽은 뒤에 수정 요청이 들어옵니다.

```seq
title: DB를 먼저 바꿔도 정가가 다시 들어가는 순서
desc: 두 요청은 같은 머그잔 가격을 다룹니다. 캐시는 쓰기 요청이 오면 그대로 저장합니다.
actors: [조회 요청, 캐시, DB, 수정 요청]
msgs:
  - { from: 조회 요청, to: 캐시, t: 가격 조회 }
  - { from: 캐시, to: 조회 요청, t: 없음, dash: true }
  - { from: 조회 요청, to: DB, t: 가격 조회 }
  - { from: DB, to: 조회 요청, t: 정가, dash: true }
  - { note: 정가를 읽고 잠시 멈춤, at: 조회 요청, tone: orange }
  - { from: 수정 요청, to: DB, t: 할인가 저장 }
  - { from: DB, to: 수정 요청, t: 커밋 완료, dash: true }
  - { from: 수정 요청, to: 캐시, t: 가격 삭제 }
  - { note: 삭제 처리 완료, at: 캐시 }
  - { from: 조회 요청, to: 캐시, t: 정가 저장, tone: red }
foot: 조회가 DB에서 읽은 시점은 커밋 전이고, 캐시에 쓴 시점은 삭제 뒤입니다.
```

그림에서 ‘정가 저장’ 화살표를 ‘가격 삭제’ 앞으로 옮겨 봅니다. 그러면 수정 요청이 방금 저장한 정가를 지웁니다. 그림처럼 삭제가 먼저 끝나면 뒤늦게 들어온 정가를 지울 요청이 남아 있지 않습니다. 이렇게 두 요청의 처리 순서에 따라 결과가 달라지는 상황을 **경쟁 상태**라고 합니다.

캐시에서 값을 찾을 때 쓰는 이름을 키라고 합니다. 앱 로그에서 머그잔 가격 키가 찍힌 줄을 모아 봅니다. 같은 조회 요청 번호로 DB에서 정가를 읽은 기록과 캐시에 정가를 쓴 기록을 찾습니다. 그사이에 가격 변경과 캐시 삭제가 끝났는지 확인합니다. 수정 요청의 기록만 보면 뒤늦게 정가를 쓴 쪽을 놓칩니다.

캐시에 값을 넣을 때마다 유효 기간을 새로 정한다면 정가를 다시 넣은 순간부터 기한을 셉니다. 기한을 줄이면 정가가 남는 시간은 줄어도 정가를 쓰는 일은 막지 못합니다.

## 캐시가 비어 있어도 쓰기를 거절합니다

‘캐시가 비어 있을 때만 저장한다’는 조건을 붙여도 그림의 마지막 쓰기는 성공합니다. 처음 조회할 때도 삭제 직후에도 캐시는 비어 있습니다. 값이 없다는 사실만으로는 그사이에 삭제 요청이 왔는지 알 수 없습니다.

[논문 3.2.1절](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf#page=4)에 나온 캐시 서버는 요청한 값이 없을 때 앱에 그 키를 채울 권한을 줄 수 있습니다. 이 권한을 lease라고 합니다. 앱은 권한을 받았다는 표시인 토큰을 보관했다가 DB에서 읽은 가격과 함께 보냅니다.

캐시 서버는 **같은 키의 삭제 요청을 처리할 때 앞서 준 토큰을 무효로 만듭니다.** 앱이 가격을 보내면 캐시 서버가 토큰 검사와 저장을 한 번에 처리합니다. 앱이 미리 검사하고 나중에 따로 쓰면 그사이에 다시 삭제가 끼어들 수 있습니다.

삭제 전에 받은 토큰을 `A`라고 하겠습니다. 논문의 서버는 같은 키에 토큰을 너무 자주 발급하지 않도록 간격을 둡니다. 여기서는 그 간격이 지난 뒤 다른 조회가 새 토큰 `B`를 받았다고 해 봅니다.

`valid`는 캐시가 인정하는 토큰이고 `token`은 앱이 받아 둔 토큰입니다. `if`는 `valid`가 비어 있지 않고(`-n`) 두 토큰이 같을 때만(`==`) 가격을 저장합니다.

같은 PC의 Bash에서 앞과 같은 순서로 다시 확인합니다. 논문의 토큰 검사 과정을 Bash 조건식으로 옮겼고, 이번에도 변수만 쓰므로 출력은 어디서나 같습니다.

```console
$ db=정가
$ cache=
$ valid=A
$ token=$valid
$ saved=$db
$ db=할인가
$ cache=
$ valid=
$ if [[ -n $valid && $token == "$valid" ]]; then cache=$saved; fi
$ printf 'DB=%s 캐시=%s\n' "$db" "${cache:-없음}"
DB=할인가 캐시=없음
$ valid=B
$ token=$valid
$ saved=$db
$ if [[ -n $valid && $token == "$valid" ]]; then cache=$saved; fi
$ printf 'DB=%s 캐시=%s\n' "$db" "${cache:-없음}"
DB=할인가 캐시=할인가
```

첫 번째 출력은 앞서 본 `캐시=정가`에서 `캐시=없음`으로 바뀌었습니다. 삭제할 때 `valid`를 비웠으니 토큰 `A`로는 정가를 저장할 수 없습니다. 먼저 시작한 조회가 사용자에게 정가를 돌려줄 수는 있어도 그 가격이 캐시에 남지는 않습니다.

다음 조회는 빈 캐시에서 토큰 `B`를 받고 DB에서 할인가를 읽습니다. 이번에는 저장할 때까지 `B`가 유효합니다. 두 번째 출력에서 DB와 캐시 양쪽에 할인가가 보입니다.

## Redis에서는 토큰을 키로 둡니다

Redis 8.12.2의 명령 목록에는 lease 명령이 없습니다. 그래서 앱이 토큰을 별도 키에 두고 같은 규칙을 만듭니다. 조회 요청은 캐시에서 값을 못 찾으면 `SET {mug}:lease <토큰> NX PX 10000`으로 토큰을 남깁니다. 토큰은 요청마다 새로 만든 임의의 값입니다. `NX`는 키가 없을 때만 쓰라는 뜻이고, `PX`는 유효 기간(밀리초)입니다. 수정 요청은 커밋 뒤 `DEL {mug}:price {mug}:lease`로 가격과 토큰을 함께 지웁니다. 위 예의 `valid=`가 이 삭제입니다.

조회 요청이 가격을 저장할 때는 토큰 비교와 저장을 아래 Lua 스크립트 하나로 보냅니다. [Redis 문서](https://redis.io/docs/latest/develop/programmability/eval-intro/)는 스크립트가 원자적으로 실행된다고 적었습니다. 실행 중에 다른 요청의 `DEL`이 끼어들지 않습니다.

```text
-- Lua 스크립트입니다. 앱이 EVAL로 보냅니다. KEYS[1]={mug}:price, KEYS[2]={mug}:lease
-- ARGV[1]=받아 둔 토큰, ARGV[2]=DB에서 읽은 가격, ARGV[3]=유효 기간(초)
if redis.call('GET', KEYS[2]) == ARGV[1] then
  redis.call('DEL', KEYS[2])
  return redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
end
return false
```

토큰이 지워졌거나 다른 토큰으로 바뀌었으면 스크립트는 아무것도 쓰지 않고 nil을 돌려줍니다. 키 이름의 `{mug}`는 클러스터에서 두 키를 [같은 슬롯](/posts/redis-slots/)에 두려고 붙인 해시 태그입니다.
