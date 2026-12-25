---
title: "Redis에서 KEYS 결과가 한 줄인데 왜 다른 요청이 밀릴까"
description: "장바구니 키를 찾는 동안 상품 화면까지 느려지는 이유를 KEYS와 SCAN의 실행 순서로 설명합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "클러스터 없이 Redis 한 대를 쓰면 `KEYS`가 현재 데이터베이스의 키를 다 훑는 동안 다른 요청도 기다립니다."
  - "`SCAN`으로 나눠 찾으면 호출 사이에 다른 명령을 실행할 수 있지만, 전체 작업량은 여전히 키 수에 비례합니다."
  - "`SCAN`의 결과가 비어도 커서가 0이 아니면 계속하고, 0이 돌아오면 그때 받은 키까지 처리하고 끝냅니다."
tags: [Redis, KEYS, SCAN, MATCH, COUNT, 커서]
needs: [redis-loop]
next: [redis-pipeline]
sources:
  - { t: "Redis 명령 문서, KEYS의 검색 범위와 실행 비용", u: "https://redis.io/docs/latest/commands/keys/" }
  - { t: "Redis 명령 문서, SCAN의 커서와 COUNT, MATCH 실행 예", u: "https://redis.io/docs/latest/commands/scan/" }
  - { t: "Redis 운영 문서, 느린 명령이 다른 요청에 미치는 영향", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/" }
  - { t: "Redis 8.12.2 소스, KEYS와 SCAN이 키 이름을 검사하는 순서", u: "https://github.com/redis/redis/blob/8.12.2/src/db.c#L1636-L2057" }
  - { t: "Redis 8.12.2 소스, 해시 테이블을 순회할 때 같은 키가 다시 나오는 이유", u: "https://github.com/redis/redis/blob/8.12.2/src/dict.c#L1500-L1583" }
---

쇼핑몰에서 장바구니를 저장할 때 쓰는 이름을 바꿨습니다. 운영자가 예전 이름으로 남은 장바구니를 검색합니다. 그사이 손님들은 상품 화면이 뜨기를 한참 기다립니다. 정작 검색 결과는 딱 한 줄입니다.

## 한 줄을 돌려주려고 몇 개를 읽을까

Redis에 값을 저장할 때 붙인 이름을 키라고 합니다. 예전 장바구니 키는 `cart:old:`로 시작하고 새 키는 `cart:new:`로 시작합니다. 상품 화면은 같은 Redis에서 `shop:banner`라는 키로 행사 문구를 읽습니다.

내 PC의 터미널 A에서 Bash를 열고 빈 작업 폴더에서 테스트용 Redis 8.12.2 한 대를 띄웁니다. 클러스터는 구성하지 않고 키가 하나도 없는 데이터베이스를 씁니다. 포트 6379를 이미 다른 Redis가 쓰고 있으면 시작에 실패하므로 실습을 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
redis-server --bind localhost --port 6379
```

[`Ready to accept connections`](https://github.com/redis/redis/blob/8.12.2/src/server.c#L8793)가 뜨면 서버를 켜 두고, 아래 명령은 같은 PC의 다른 터미널에서 보냅니다. [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)는 터미널에서 Redis에 명령을 보내는 도구입니다.

> [!WARNING]
> 아래 `KEYS`는 키가 많은 운영 서버에서 실행하면 다른 요청이 오래 밀릴 수 있습니다. 빈 테스트용 데이터베이스에서만 따라 합니다.

`SET`에 `NX`를 붙이면 키가 없을 때만 값을 저장합니다. 내 PC의 터미널에서 키 세 개를 만들고 예전 이름을 찾습니다. 아래는 Redis 공식 문서의 [`SET`](https://redis.io/docs/latest/commands/set/), [`KEYS`](https://redis.io/docs/latest/commands/keys/), [`GET`](https://redis.io/docs/latest/commands/get/) 출력 형식을 따른 예시입니다.

```console
$ redis-cli SET cart:old:mina book NX
OK
$ redis-cli SET cart:new:juno pen NX
OK
$ redis-cli SET shop:banner sale NX
OK
$ redis-cli KEYS 'cart:old:*'
1) "cart:old:mina"
$ redis-cli GET shop:banner
"sale"
```

`KEYS`는 조건에 맞는 키 이름을 돌려줍니다. `cart:old:*`에서 `*`는 뒤에 어떤 글자가 와도 된다는 뜻입니다. 작은따옴표로 감싸면 셸이 `*`를 파일 이름으로 바꾸지 않고 그대로 넘깁니다.

조건에 맞는 키는 `cart:old:mina` 하나입니다. 하지만 Redis는 이름이 비슷한 키끼리 모아 두지 않습니다. `KEYS`는 `cart:new:juno`와 `shop:banner`까지 세 이름을 다 대조합니다. 일치하는 키가 하나도 없어도 현재 데이터베이스를 끝까지 훑습니다.

여기에 새 장바구니만 계속 늘어난다고 해 봅니다. 결과는 한 줄 그대로인데 `KEYS`가 검사할 이름은 늘어납니다. [Redis는 명령을 하나씩 실행합니다](/posts/redis-loop/). 그사이 상품 화면이 `sale` 한 단어를 읽으려고 보낸 `GET`도 `KEYS`가 끝날 때까지 기다립니다.

## SCAN은 다음에 이어 갈 자리를 알려 줍니다

Redis 2.8부터는 `SCAN`으로 키를 나눠서 찾을 수 있습니다. 다음에 어디서부터 이어 갈지 Redis가 알려 주는 값을 **커서**라고 합니다. 처음에는 커서에 `0`을 넣습니다. `MATCH` 뒤에는 찾을 이름의 조건을 적습니다.

같은 PC의 터미널에서 앞서 만든 키를 그대로 두고 다시 찾습니다. 아래는 Redis 공식 문서의 [`SCAN` 출력 형식](https://redis.io/docs/latest/commands/scan/)을 따른 예시입니다.

```console
$ redis-cli SCAN 0 MATCH 'cart:old:*'
1) "0"
2) 1) "cart:old:mina"
```

첫째 줄은 다음 커서이고 둘째 줄은 이번에 찾은 키 목록입니다. **처음에 보낸 0은 시작이고 돌아온 0은 끝입니다.** 여기서는 한 번에 끝났고 `KEYS`와 같은 이름이 나왔습니다.

키가 많아서 여러 번에 걸쳐 찾을 때는 호출 사이에 다른 요청을 처리할 틈이 생깁니다.

```compare
title: 같은 Redis에서 키 검색 도중 상품 화면이 GET을 보내면
panels:
  - t: KEYS 한 번
    tone: orange
    steps:
      - 검색 시작 | 키 이름을 대조합니다
      - GET 도착 | 남은 키를 끝까지 검사합니다
      - 검색 종료 | 이제 GET을 실행합니다
  - t: SCAN 여러 번
    tone: blue
    steps:
      - 첫 호출 | 키 일부를 검사합니다
      - GET 도착 | 이번 호출을 마치고 GET을 실행합니다
      - 다음 호출 | 받은 커서로 검색을 이어 갑니다
foot: 오른쪽은 두 SCAN 사이에 GET을 실행한 예입니다. 요청 처리 순서는 달라질 수 있습니다.
```

키를 처음부터 끝까지 한 바퀴 훑는 일을 전체 순회라고 합니다. `SCAN` 한 번이 짧게 끝나도 전체 순회에 드는 작업량은 키 수에 비례합니다. 요청과 응답이 여러 번 오가니 목록을 다 얻기까지는 오히려 더 오래 걸릴 수 있습니다.

## COUNT가 10인데 빈 목록이 올 수 있습니다

`COUNT`는 Redis가 한 번에 키를 얼마나 살펴볼지 정할 때 참고하는 값입니다. 기본값은 10입니다. Redis는 키를 보관하는 표인 해시 테이블을 한 칸씩 훑습니다. 열 번째 키를 읽고도 같은 칸에 키가 남아 있으면 마저 읽습니다. [공식 문서의 첫 예시](https://redis.io/docs/latest/commands/scan/)에서는 기본값으로 한 번에 11개를 받습니다.

그렇게 읽은 키 중 `MATCH` 조건에 맞는 이름만 답에 담습니다. 이번에 읽은 키가 전부 새 장바구니라면 예전 장바구니 목록은 비어 있습니다.

아래는 [Redis 공식 문서의 다른 예시](https://redis.io/docs/latest/commands/scan/)입니다. 이름에 `11`이 들어가는 키를 `MATCH *11*`로 찾은 결과를 표로 옮겼습니다. 마지막 호출에서만 `COUNT`를 1000으로 올렸습니다.

| 보낸 커서 | COUNT | 돌아온 커서 | 돌아온 키 |
| --- | --- | --- | --- |
| 0 | 기본값 10 | 288 | `key:911` |
| 288 | 기본값 10 | 224 | 빈 목록 |
| 224 | 기본값 10 | 80 | 빈 목록 |
| 80 | 기본값 10 | 176 | 빈 목록 |
| 176 | 1000 | 0 | `key:611`, `key:711` 등 |

첫 응답에서 받은 288을 다음 요청에 넣자 빈 목록과 커서 224가 돌아왔습니다. 커서는 읽은 개수를 뜻하지 않으니 값이 작아져도 그대로 이어 갑니다. 여기서 멈추면 마지막 줄의 키를 전부 놓칩니다.

마지막 줄에서는 커서 0과 함께 `key:611`과 `key:711`이 왔습니다. 그래서 응답을 받을 때마다 **키 목록부터 처리한 뒤** 커서가 0이면 멈춥니다.

한 번의 `SCAN`이 길어져 다른 요청이 밀린다면 다음 호출부터 `COUNT`를 낮춰 봅니다. 한 번에 검사하는 키가 줄어들면 그만큼 요청 횟수는 늘어납니다.

## 출력 줄 수가 장바구니 수와 같을까

`--scan`을 쓰면 `redis-cli`가 커서를 넘겨 가며 끝까지 찾습니다. `--pattern` 뒤에는 `MATCH`에 썼던 조건을 넣습니다. 여기에 `--raw`를 붙이면 따옴표 없이 키 이름만 한 줄씩 나옵니다. 운영 서버에서는 `redis-cli -i 0.01 --raw --scan --pattern 'cart:old:*'`처럼 [`-i`로 `SCAN` 호출 사이에 쉬게](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L3320-L3323) 할 수 있습니다.

같은 PC의 터미널에서 예전 장바구니 목록과 행사 문구를 다시 확인합니다. 아래는 Redis 공식 문서의 [`--scan`](https://redis.io/docs/latest/develop/tools/cli/)과 [`GET`](https://redis.io/docs/latest/commands/get/) 출력 형식을 따른 예시입니다.

```console
$ redis-cli --raw --scan --pattern 'cart:old:*'
cart:old:mina
$ redis-cli GET shop:banner
"sale"
```

키 이름도 행사 문구도 처음과 같습니다. 여기서는 두 명령을 차례로 보냈으니 검색 도중에 들어온 `GET`이 얼마나 기다리는지는 알 수 없습니다. 실습이 끝나면 터미널 A에서 `Ctrl+C`로 Redis를 끄고 `rm -r -- "$work"`로 작업 폴더를 지웁니다.

이번에는 운영자가 검색하는 도중에 손님이 주문을 마쳐 `cart:old:mina`가 사라졌다고 해 봅니다. 운영자가 이미 그 이름을 받았다면 목록에 남습니다. Redis가 그 키를 읽기 전에 사라졌다면 목록에서 빠집니다. 도중에 새로 생긴 키도 언제 읽느냐에 따라 결과가 달라집니다.

> [!WARNING]
> `cart:old:*`로 끝까지 순회하면 그동안 계속 남아 있던 예전 장바구니는 적어도 한 번 나옵니다. 같은 이름이 여러 번 나올 수 있으니 찾은 장바구니를 셀 때는 중복을 뺍니다. 그래도 도중에 키가 생기거나 사라졌다면 검색을 시작한 순간의 개수와 다를 수 있습니다.
