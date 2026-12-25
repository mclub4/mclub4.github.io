---
title: "Redis Cluster에서 같은 서버의 두 키를 왜 함께 못 읽을까"
description: "따로 읽히던 두 키를 MGET으로 읽으면 CROSSSLOT이 뜨는 이유를 슬롯 번호로 확인합니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis Open Source 클러스터에서 두 키의 슬롯 번호가 다르면 같은 서버에 있어도 한 번의 `MGET`으로 읽을 수 없습니다."
  - "바둑 중계에서 두 선수의 돌 색을 함께 읽으려면 두 키에 대국 번호를 해시 태그로 넣어 같은 슬롯에 둡니다."
  - "여러 대국에 같은 태그를 쓰면 그 대국들의 조회가 한 슬롯에 몰립니다."
tags: [Redis Cluster, MGET, CROSSSLOT, 해시 태그, MOVED, ASK]
needs: [redis-loop, redis-failover]
next: [write-sharding]
sources:
  - { t: "Redis 공식 문서, CROSSSLOT이 나는 두 키와 해시 태그 예시", u: "https://redis.io/docs/latest/develop/reference/errors/common/crossslot/" }
  - { t: "Redis Cluster 명세, 슬롯 계산과 배치, MOVED와 ASK", u: "https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/" }
  - { t: "Redis 명령 문서, CLUSTER KEYSLOT으로 슬롯 번호 확인하기", u: "https://redis.io/docs/latest/commands/cluster-keyslot/" }
  - { t: "Redis 8.12.2 소스, 여러 키의 슬롯을 검사하고 오류를 고르는 과정", u: "https://github.com/redis/redis/blob/8.12.2/src/cluster.c#L1220-L1567" }
  - { t: "Redis 8.4부터 지원하는 슬롯 이동 방식", u: "https://redis.io/blog/atomic-slot-migration/" }
---

바둑 중계 화면에 누가 흑돌을 잡았고 누가 백돌을 잡았는지 표시합니다. Redis에서 한 명씩 조회하면 흑과 백이 잘 나옵니다. 그런데 두 선수의 기록이 같은 서버에 있는데도 한꺼번에 조회하면 오류가 납니다.

## 따로 읽으면 흑과 백이 나옵니다

Redis에 값을 저장할 때 붙이는 이름이 [키](/posts/redis-loop/)입니다. Redis Cluster에서는 여러 서버가 키를 나눠 맡습니다. 여기서는 1번 선수의 돌 색을 `user:1`에, 2번 선수의 돌 색을 `user:2`에 저장합니다.

내 PC에 [Redis Open Source 8.12.2](https://github.com/redis/redis/releases/tag/8.12.2)로 만든 빈 테스트 클러스터가 떠 있다고 가정합니다. [공식 문서의 구성 예시](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/#create-and-use-a-redis-cluster)처럼 명령줄 도구 `redis-cli`로 7000번 포트에 접속합니다. 이 PC에서 별도 인증 없이 접속할 수 있고 서버 간에 키를 옮기지 않는 상태입니다. 시작하기 전에 `redis-cli -p 7000 CLUSTER INFO`의 첫 줄이 [`cluster_state:ok`](https://redis.io/docs/latest/commands/cluster-info/)인지 확인합니다. `fail`이면 담당 노드가 없거나 장애 상태인 슬롯이 있다는 뜻이니 클러스터를 먼저 고칩니다.

`-p`로 처음 접속할 포트를 지정합니다. [`-c`](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L3332)를 붙이면 `redis-cli`가 Redis의 안내에 따라 다른 서버로 명령을 다시 보냅니다. `SET`에 `NX`를 붙이면 키가 없을 때만 저장합니다.

내 PC의 터미널에서 두 값을 저장하고 `GET`으로 하나씩 읽습니다. 마지막에는 `MGET`으로 둘을 함께 읽습니다. 아래는 공식 문서의 [저장과 조회 출력 형식](https://redis.io/docs/latest/commands/set/)을 따른 예시입니다. 마지막 줄은 [공식 문서에 나온 오류](https://redis.io/docs/latest/develop/reference/errors/common/crossslot/#example)입니다.

```console
$ redis-cli -c -p 7000 SET user:1 black NX
OK
$ redis-cli -c -p 7000 SET user:2 white NX
OK
$ redis-cli -c -p 7000 GET user:1
"black"
$ redis-cli -c -p 7000 GET user:2
"white"
$ redis-cli -c -p 7000 MGET user:1 user:2
(error) CROSSSLOT Keys in request don't hash to the same slot
```

마지막 줄의 `CROSSSLOT`은 한 명령에 적은 두 키가 서로 다른 슬롯에 속한다는 뜻입니다.

## 한 서버가 여러 슬롯을 맡습니다

Redis Cluster는 키를 슬롯이라는 단위로 묶어 서버에 배정합니다. 클러스터 전체에 0번부터 16,383번까지 **16,384개**의 슬롯이 있습니다. 클러스터에 참여하는 서버를 노드라고 합니다. 배치가 안정된 상태에서는 슬롯마다 [주 서버](/posts/redis-failover/)가 한 대씩 정해져 있습니다.

Redis는 기본적으로 키 이름 전체를 `CRC16`이라는 계산법으로 숫자로 바꿉니다. 그 숫자를 16,384로 나눈 나머지가 슬롯 번호입니다. `user:`까지 같아도 맨 끝의 `1`과 `2`가 계산에 들어갑니다.

내 PC의 같은 터미널에서 [`CLUSTER KEYSLOT`](https://redis.io/docs/latest/commands/cluster-keyslot/)으로 두 번호를 확인합니다. 아래는 [Redis 공식 문서에 나온 두 키와 출력](https://redis.io/docs/latest/develop/reference/errors/common/crossslot/#example)입니다.

```console
$ redis-cli -p 7000 CLUSTER KEYSLOT user:1
(integer) 10778
$ redis-cli -p 7000 CLUSTER KEYSLOT user:2
(integer) 6777
```

이 번호만으로는 키가 어느 노드에 있는지 알 수 없습니다. [Redis Cluster 명세에 나온 배치](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/#client-connections-and-redirection-handling)에 두 번호를 대입해 봅니다.

```tree
title: 주 서버 세 대가 슬롯을 나눠 맡은 예
root:
  t: 슬롯 16,384개
  tone: ink
  children:
    - { t: 노드 A, d: "0~5460" }
    - t: 노드 B
      d: "5461~10922"
      tone: blue
      children:
        - { t: 슬롯 6777, d: "user:2", tone: orange }
        - { t: 슬롯 10778, d: "user:1", tone: orange }
    - { t: 노드 C, d: "10923~16383" }
foot: 복제본은 생략했습니다. 노드별로 맡는 범위는 클러스터마다 다를 수 있습니다.
```

그림에서 두 키는 모두 B에 있습니다. B가 바빠져서 6777번 슬롯을 C로 옮긴다고 해 봅니다. 두 키 중 `user:2`만 C로 가고 `user:1`은 B에 남습니다.

이처럼 슬롯별로 담당 노드를 바꿀 수 있습니다. 그래서 Redis는 `MGET`을 받으면 [두 키의 슬롯 번호부터 비교합니다](https://github.com/redis/redis/blob/8.12.2/src/cluster.c#L1220-L1241). 두 키가 아직 모두 B에 있어도 슬롯 번호가 다르면 요청을 거절합니다. 처음부터 B에 접속해도 결과는 같습니다.

## 두 번 읽는 사이에 흑백이 바뀐다면

두 값을 서로 다른 시점에 읽어도 괜찮다면 처음처럼 `GET`을 두 번 보내면 됩니다. 그런데 운영자가 두 선수의 돌 색을 거꾸로 입력해서 바로잡는 중이라고 해 봅니다.

첫 번째 조회에서 1번 선수의 색은 흑입니다. 그 뒤 운영자가 1번을 백으로, 2번을 흑으로 고칩니다. 두 번째 조회에서 2번 선수의 색도 흑입니다. 중계 화면에는 두 선수 모두 흑으로 나옵니다.

[`MGET` 한 번으로 읽으면](https://github.com/redis/redis/blob/8.12.2/src/commands/mget.json#L3) 두 값을 읽는 사이에 다른 명령이 끼어들지 못합니다. 다만 운영자가 색을 하나씩 고치면 중간 상태를 그대로 읽을 수 있습니다. 두 키가 같은 슬롯에 있으면 쓰는 쪽에서도 [`MSET`](https://redis.io/docs/latest/commands/mset/) 한 번으로 둘을 함께 바꿀 수 있습니다.

## 대국 번호로 두 키를 묶습니다

선수 번호는 달라도 대국 번호는 같습니다. 42번 대국이라면 키를 `game:{42}:user:1`과 `game:{42}:user:2`로 정합니다. 중괄호 안의 `42`가 해시 태그입니다. Redis는 슬롯을 계산할 때 이 부분만 씁니다. 값을 찾을 때는 키 이름 전체를 쓰므로 두 선수의 색을 구별할 수 있습니다.

Redis는 왼쪽에서 처음 만난 `{`와 그 뒤 첫 `}` 사이를 봅니다. 그 사이가 비었거나 닫는 괄호가 없으면 키 전체로 계산합니다. 그래서 `game:{}:{42}:user:1`처럼 앞에 빈 괄호가 있으면 뒤의 `42`는 태그로 쓰지 않습니다.

아직 저장하지 않은 키도 이름만 있으면 슬롯을 알아낼 수 있습니다. 내 PC의 같은 터미널에서 새 키의 슬롯 번호를 확인합니다. 아래는 [공식 문서의 태그 `{42}` 예시](https://redis.io/docs/latest/develop/reference/errors/common/crossslot/#how-to-fix-it)에서 괄호 밖의 이름만 바꾼 출력입니다.

```console
$ redis-cli -p 7000 CLUSTER KEYSLOT 'game:{42}:user:1'
(integer) 8000
$ redis-cli -p 7000 CLUSTER KEYSLOT 'game:{42}:user:2'
(integer) 8000
```

두 키 모두 8000번입니다. 읽을 때만 이름에 괄호를 붙이면 원래 키에 저장한 값을 찾을 수 없습니다. 새 이름으로 두 값을 저장하고 중계 화면에서도 새 키를 읽어야 합니다.

처음 저장할 때는 `MSETNX`를 씁니다. 두 키가 다 없을 때만 둘을 함께 만들고 `1`을 돌려줍니다. 하나라도 이미 있으면 아무것도 쓰지 않고 `0`을 돌려줍니다.

내 PC의 같은 터미널에서 두 값을 저장한 뒤 다시 `MGET`으로 읽습니다. 아래는 공식 문서의 [`MSETNX`](https://redis.io/docs/latest/commands/msetnx/)와 [`MGET`](https://redis.io/docs/latest/commands/mget/) 출력 형식을 따른 예시입니다.

```console
$ redis-cli -c -p 7000 MSETNX 'game:{42}:user:1' black 'game:{42}:user:2' white
(integer) 1
$ redis-cli -c -p 7000 MGET 'game:{42}:user:1' 'game:{42}:user:2'
1) "black"
2) "white"
```

이번에는 키를 적은 순서대로 1번 선수의 흑과 2번 선수의 백이 나옵니다. 실습이 끝나면 `DEL user:1`, `DEL user:2`, `DEL 'game:{42}:user:1' 'game:{42}:user:2'`를 각각 `redis-cli -c -p 7000` 뒤에 붙여 만든 키를 지웁니다. 슬롯이 다른 `user:1`과 `user:2`는 한 번에 지울 수 없습니다.

대국마다 태그를 다르게 줘도 인기 있는 대국 하나에 시청자가 몰릴 수 있습니다. `CLUSTER KEYSLOT`으로는 슬롯 번호만 알 수 있습니다. 실제로 조회가 몰리는지 보려면 같은 시간 동안 앱이 보낸 `MGET` 횟수를 대국별로 셉니다. 서로 다른 대국도 슬롯 번호가 같을 수 있으니 같은 슬롯끼리 더해 비교합니다.

> [!WARNING]
> `{game}:42:user:1`처럼 공통 단어를 태그로 쓰면 대국 번호가 달라도 같은 슬롯에 들어갑니다. 주 서버에서만 읽는다면 다른 대국의 조회까지 한 대에 몰립니다. 슬롯을 옮겨도 요청이 몰리는 서버만 바뀝니다.

## 슬롯을 옮기는 중에는 어디로 보낼까

클러스터에 접속하는 프로그램을 클라이언트라고 합니다. 여기서는 클라이언트가 슬롯별로 어느 노드에 요청을 보낼지 표에 적어 둡니다. 앞의 배치에서 8000번을 맡은 노드는 B입니다.

[Redis 8.4부터](https://redis.io/docs/latest/develop/whats-new/8-4/)는 `CLUSTER MIGRATION` 명령으로 슬롯의 데이터를 복사한 뒤 담당 노드를 한 번에 바꾸는 방식도 지원합니다. 여기서는 기존 방식으로 8000번 슬롯의 키를 B에서 C로 나눠 옮깁니다. 1번 선수의 키만 C로 넘어간 시점에 두 선수를 따로 조회해 봅니다.

```seq
title: 8000번 슬롯을 옮기는 중에 1번 선수의 키만 C에 있는 경우
actors: [클라이언트, 노드 B, 노드 C]
msgs:
  - { from: 클라이언트, to: 노드 B, t: 1번 선수 조회 }
  - { from: 노드 B, to: 클라이언트, t: ASK, d: 이번 요청은 C로, tone: orange }
  - { from: 클라이언트, to: 노드 C, t: ASKING }
  - { from: 노드 C, to: 클라이언트, t: OK, dash: true }
  - { from: 클라이언트, to: 노드 C, t: 1번 선수 조회, d: 같은 연결 }
  - { from: 노드 C, to: 클라이언트, t: black, tone: green }
  - { from: 클라이언트, to: 노드 B, t: 2번 선수 조회 }
  - { from: 노드 B, to: 클라이언트, t: white, tone: green }
```

1번 선수의 키가 더는 B에 없으므로 B는 `ASK`로 C의 주소를 알려 줍니다. 클라이언트는 C에 [`ASKING`](https://redis.io/docs/latest/commands/asking/)을 보내고 같은 연결로 **이번 명령만** 다시 보냅니다. 표에는 B를 그대로 둡니다. 2번 선수의 키는 B에 남아 있기 때문입니다.

이때 B에 두 키를 한꺼번에 요청하면 `MGET`은 `TRYAGAIN`을 돌려줍니다. 슬롯 번호는 같아도 키가 양쪽에 나뉘어 있으니 잠시 뒤 다시 시도하라는 뜻입니다.

이동이 끝나면 8000번 슬롯을 C가 맡습니다. 예전 표를 보고 B에 다시 `MGET`을 보내면 B는 `MOVED`로 현재 담당 노드인 C를 알려 줍니다. 이제 클라이언트는 표에서 8000번을 C로 고치고 `MGET`을 다시 보냅니다. [명세](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/#moved-redirection)는 `MOVED`를 받으면 `CLUSTER SHARDS`로 표 전체를 다시 받는 방법도 적었습니다. 이럴 때는 슬롯 하나보다 여러 슬롯이 함께 바뀌었을 가능성이 크기 때문입니다. 다음에 2번 선수만 조회할 때도 처음부터 C로 보냅니다.
