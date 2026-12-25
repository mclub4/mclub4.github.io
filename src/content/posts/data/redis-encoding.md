---
title: "Redis 해시에 쉼표 하나를 더 넣었더니 저장 방식이 바뀌었다"
description: "Redis 8.12를 기본 설정으로 쓸 때 배송 메모가 64바이트에서 65바이트로 늘면 상품명과 색상을 저장하는 방식까지 달라집니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis 8.12의 기본 설정에서 `listpack` 해시는 필드를 512개까지 담습니다. 필드 이름과 값은 각각 64바이트를 넘을 수 없습니다."
  - "`HSET`으로 한도를 하나라도 넘기면 Redis는 기존 필드까지 해시 테이블로 옮깁니다. 이때 표의 각 칸인 버킷과 개별 필드를 저장할 공간이 더 필요합니다."
  - "`OBJECT ENCODING`으로 저장 방식을, `MEMORY USAGE`로 키와 값이 차지하는 메모리를 확인합니다."
tags: [Redis, 해시, listpack, hashtable, OBJECT ENCODING, MEMORY USAGE]
needs: [redis-loop]
next: [redis-eviction]
sources:
  - { t: "Redis 메모리 최적화 문서, 버전별 해시 설정과 기본값", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/" }
  - { t: "Redis 명령 문서, OBJECT ENCODING이 돌려주는 저장 방식", u: "https://redis.io/docs/latest/commands/object-encoding/" }
  - { t: "Redis 명령 문서, MEMORY USAGE의 계산 범위와 출력 예시", u: "https://redis.io/docs/latest/commands/memory-usage/" }
  - { t: "Redis 8.12.2 소스, 해시의 저장 방식 전환", u: "https://github.com/redis/redis/blob/8.12.2/src/t_hash.c#L1965-L2006" }
  - { t: "Redis 8.12.2 소스, 표본 없이 계산하는 MEMORY USAGE", u: "https://github.com/redis/redis/blob/8.12.2/src/object.c#L1356-L1374" }
---

파란 머그잔을 주문한 두 사람이 배송 메모를 남겼습니다. 한 사람은 “현관문 앞에 놓고, 초인종은 누르지 말아 주세요.”라고 썼습니다. 다른 사람은 여기서 쉼표만 뺐습니다. 두 주문을 Redis에 저장하면 메모리 사용량은 1바이트보다 훨씬 더 벌어질 수 있습니다.

## 메모를 넣기 전과 후를 비교합니다

Redis에서는 주문 한 건을 해시 하나에 담을 수 있습니다. 해시는 한 키 아래에 여러 항목을 이름과 값으로 짝지어 저장합니다. 상품명(`item`)과 색상(`color`)처럼 해시에 담는 항목을 필드라고 합니다.

`HSET`은 필드에 값을 저장하고 새로 추가한 필드 수를 돌려줍니다. Redis가 메모리에 데이터를 배치하는 방식을 인코딩이라고 합니다. `OBJECT ENCODING`으로 첫 주문의 인코딩을 확인합니다.

내 PC에서 테스트용 Redis 8.12를 기본 설정으로 실행합니다. 데이터가 없는 상태에서 시작합니다. 같은 PC의 UTF-8 터미널에서 Bash를 열고 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)로 명령을 보냅니다. 아래는 Redis 공식 문서의 [`HSET`](https://redis.io/docs/latest/commands/hset/)과 [`OBJECT ENCODING`](https://redis.io/docs/latest/commands/object-encoding/) 응답 형식을 따른 예시입니다.

```console
$ redis-cli HSET demo:a item mug color blue
(integer) 2
$ redis-cli OBJECT ENCODING demo:a
"listpack"
$ redis-cli HSET demo:a note '현관문 앞에 놓고, 초인종은 누르지 말아 주세요.'
(integer) 1
$ redis-cli OBJECT ENCODING demo:a
"hashtable"
```

처음에는 상품명과 색상 두 개를 넣었고, 다음에는 배송 메모(`note`) 하나를 넣었습니다. 두 번의 `OBJECT ENCODING` 결과를 비교해 봅니다. 메모를 넣자 **첫 주문(`demo:a`) 전체의 인코딩**이 `listpack`에서 `hashtable`로 바뀌었습니다.

## 쉼표를 빼면 딱 64바이트입니다

두 번째 주문에는 쉼표를 뺀 메모를 넣습니다. `HSTRLEN`은 지정한 필드에 든 값의 길이를 바이트로 알려 줍니다.

같은 PC의 Bash에서 두 주문의 메모 길이와 두 번째 주문의 인코딩을 확인합니다. 아래는 Redis 공식 문서의 `HSET`, [`HSTRLEN`](https://redis.io/docs/latest/commands/hstrlen/), `OBJECT ENCODING` 응답 형식을 따른 예시입니다.

```console
$ redis-cli HSET demo:b item mug color blue
(integer) 2
$ redis-cli HSET demo:b note '현관문 앞에 놓고 초인종은 누르지 말아 주세요.'
(integer) 1
$ redis-cli HSTRLEN demo:a note
(integer) 65
$ redis-cli HSTRLEN demo:b note
(integer) 64
$ redis-cli OBJECT ENCODING demo:b
"listpack"
```

[UTF-8](https://www.rfc-editor.org/rfc/rfc3629#section-3)에서 이 문장의 한글은 한 글자에 3바이트입니다. 쉼표를 뺀 문장에는 한글 19자와 공백 6개, 마침표 하나가 있습니다. `19 × 3 + 6 + 1 = 64`바이트입니다. 쉼표를 넣으면 1바이트가 늘어 65바이트입니다.

Redis는 7.0부터 작은 해시에 `ziplist` 대신 `listpack`을 씁니다. 다만 Redis 7.4부터는 작은 해시라도 필드에 만료 시간을 설정하면 `listpackex`로 표시됩니다. `HSET`으로 필드를 하나씩 추가할 때 Redis는 [두 가지 한도](https://github.com/redis/redis/blob/8.12.2/redis.conf#L2291-L2292)를 확인합니다.

| Redis 8.12 기본 설정 | `listpack`이 해시 테이블로 바뀌는 시점 |
| --- | --- |
| `hash-max-listpack-entries` | 필드 수가 512개를 넘을 때 |
| `hash-max-listpack-value` | 필드 이름이나 값 중 하나라도 64바이트를 넘을 때 |

둘 중 하나만 넘어도 바뀝니다. 길이를 잴 때는 필드 이름과 값을 따로 봅니다. 두 번째 주문에서 `note`는 4바이트이고 메모는 64바이트입니다. 둘을 더하면 68바이트지만 각각은 한도 안에 있습니다.

이 표는 8.12.2 설정 파일의 `hash-min-template-entries`가 [기본값 0](https://github.com/redis/redis/blob/8.12.2/redis.conf#L2294-L2311)일 때의 이야기입니다. 이 값을 켠 서버에서는 `OBJECT ENCODING`이 다른 값을 돌려줄 수 있습니다.

## 상품명과 색상도 해시 테이블로 옮깁니다

`listpack`은 메모리의 연속된 공간에 필드 이름과 값을 번갈아 담습니다. 아래는 첫 주문에 메모를 넣기 전의 모습입니다.

```bits
title: Redis 8.12에서 메모를 넣기 전의 listpack
rows:
  - cells: [item, mug, color, blue]
    groups:
      - { n: 2, t: 상품명, tone: blue }
      - { n: 2, t: 색상, tone: green }
foot: 이름과 값의 순서만 그렸습니다. 칸 너비는 실제 바이트 수와 다릅니다.
```

색상을 읽으려면 앞에서부터 필드 이름을 확인합니다. `item`은 찾는 이름이 아니니 그 값인 `mug`를 건너뜁니다. 다음 이름이 `color`라서 바로 뒤의 `blue`를 읽습니다. 필드마다 값이 어디 있는지 따로 적어 둘 필요가 없습니다.

65바이트짜리 메모를 넣으면 Redis는 기존 두 쌍도 해시 테이블로 옮깁니다. [Redis가 키를 찾을 때](/posts/redis-loop/)처럼 이번에는 필드 이름으로 표에서 찾아볼 칸을 정합니다. 이 칸을 버킷이라고 합니다.

```map
title: Redis 8.12 기본 설정에서 65바이트 메모를 넣은 뒤의 해시 테이블
desc: 세 필드가 서로 다른 버킷에 들어간 예입니다. 화살표는 메모리의 위치를 가리킵니다.
size: [8, 7.6]
groups:
  - { t: 버킷, x: 0, y: 0, w: 2, h: 7.6 }
  - { t: 이름과 값, x: 3.4, y: 0, w: 4.6, h: 7.6 }
nodes:
  - { id: a, x: 0.2, y: 1.35, w: 1.6, h: 1.2, t: 주소, tone: blue }
  - { id: b, x: 0.2, y: 3.55, w: 1.6, h: 1.2, t: 주소, tone: green }
  - { id: c, x: 0.2, y: 5.75, w: 1.6, h: 1.2, t: 주소, tone: orange }
  - { id: e1, x: 3.6, y: 1.15, w: 4.2, h: 1.6, t: item, d: mug, tone: blue }
  - { id: e2, x: 3.6, y: 3.35, w: 4.2, h: 1.6, t: color, d: blue, tone: green }
  - { id: e3, x: 3.6, y: 5.55, w: 4.2, h: 1.6, t: note, d: 메모 65바이트, tone: orange }
edges:
  - { from: a, to: e1, tone: blue }
  - { from: b, to: e2, tone: green }
  - { from: c, to: e3, tone: orange }
foot: 빈 버킷은 생략했습니다. 한 버킷에 여러 필드를 연결할 때 쓰는 주소도 뺐습니다.
```

이제 색상을 읽을 때는 `color`로 고른 버킷부터 봅니다. 그림에서는 `item`을 확인할 필요가 없습니다. 대신 표를 저장할 공간과 [필드마다 따로 잡는 공간](https://github.com/redis/redis/blob/8.12.2/src/hash_entry.h#L15-L66)이 필요합니다.

Redis 8.6부터는 필드 이름과 값에 필요한 메모리가 합쳐서 128바이트 이하면 [둘을 한 번에 할당합니다](https://github.com/redis/redis/blob/8.12.2/src/hash_entry.c#L165-L177). 그림의 세 필드 모두 이 조건에 맞습니다. 이 세 필드를 담는 해시 테이블에는 빈 칸까지 합쳐 버킷이 네 개 있습니다. 주소 하나가 8바이트라면 버킷에만 `4 × 8 = 32`바이트가 듭니다. **원래 있던 상품명과 색상**도 각각 버킷 한 칸을 씁니다. 각 필드의 이름과 값을 저장할 공간도 따로 필요합니다.

## 키 하나가 쓰는 메모리는 어떻게 잴까

`MEMORY USAGE`는 키와 값이 차지하는 메모리를 바이트로 알려 줍니다. Redis가 둘을 관리하는 데 쓰는 공간도 포함합니다.

같은 PC의 Bash에서 이름도 값도 빈 문자열인 키를 만듭니다. 아래는 [공식 문서](https://redis.io/docs/latest/commands/memory-usage/)에 실린 출력입니다. 기존 키를 덮어쓰지 않도록 공식 예시의 `SET`에 [`NX`](https://redis.io/docs/latest/commands/set/)만 붙였습니다. 메모리 할당에 jemalloc을 쓰는 64비트 Redis 7.2.0에서 측정한 값입니다. Redis 8.12에서는 측정값이 다를 수 있습니다.

```console
$ redis-cli SET "" "" NX
OK
$ redis-cli MEMORY USAGE ""
(integer) 56
```

두 문자열의 길이를 더하면 0바이트입니다. 여기서 56바이트는 Redis가 이 키와 값을 관리하고 메모리를 할당하면서 쓴 공간입니다. 해시 한 건에도 똑같이 56바이트를 더하면 된다는 뜻은 아닙니다.

두 주문으로 돌아가 봅니다. 공식 문서에 따르면 `MEMORY USAGE`는 필드를 5개까지 골라 평균 크기를 구합니다. 그런데 Redis 8.4부터는 해시 같은 기본 자료형의 메모리 사용량을 계산할 때 표본을 쓰지 않습니다. [키마다 기록해 둔 할당 크기](https://github.com/redis/redis/blob/8.12.2/src/object.c#L1356-L1374)를 더하기 때문에 `SAMPLES`로 표본 수를 지정해도 결과는 같습니다.

두 키의 이름은 길이가 같고 메모만 1바이트 차이 납니다. 같은 PC의 Bash에서 `--raw`로 바이트 수만 받아 `a`와 `b`에 담습니다. `test`는 `a`가 `b + 1`보다 큰지 비교합니다. 아래 예시는 [Redis 8.12의 계산 방식](https://github.com/redis/redis/blob/8.12.2/src/t_hash.c#L2803-L2824)을 따릅니다. 마지막 문장은 Bash가 출력합니다.

```console
$ a=$(redis-cli --raw MEMORY USAGE demo:a)
$ b=$(redis-cli --raw MEMORY USAGE demo:b)
$ test "$a" -gt "$((b + 1))" && echo '차이가 1바이트보다 큽니다.'
차이가 1바이트보다 큽니다.
```

이 글은 실제 바이트 수를 싣지 않았습니다. 할당 크기는 Redis 버전과 메모리 할당기에 따라 다릅니다. 운영에서 문제가 되는 크기인지는 같은 서버에서 `echo "$a $b"`로 두 값을 보고, 같은 모양의 키 수를 곱해 판단합니다.

## 쉼표를 다시 빼면 어떻게 될까

첫 주문의 메모를 두 번째 주문과 똑같이 고칩니다. 같은 PC의 Bash에서 길이와 인코딩을 다시 읽습니다. 아래는 [Redis 8.12의 필드 갱신 코드](https://github.com/redis/redis/blob/8.12.2/src/t_hash.c#L2378-L2433)와 공식 문서의 응답 형식을 따른 예시입니다.

```console
$ redis-cli HSET demo:a note '현관문 앞에 놓고 초인종은 누르지 말아 주세요.'
(integer) 0
$ redis-cli HSTRLEN demo:a note
(integer) 64
$ redis-cli OBJECT ENCODING demo:a
"hashtable"
$ redis-cli OBJECT ENCODING demo:b
"listpack"
```

`HSET`이 0을 돌려준 이유는 새로 추가한 필드가 없기 때문입니다. 메모는 64바이트로 줄었습니다. Redis 8.12가 실행 중일 때 해시 테이블의 기존 값을 줄여도 저장 방식은 `listpack`으로 돌아가지 않습니다. Redis는 재시작 후 해시를 [RDB 파일에서 다시 읽을 때](https://github.com/redis/redis/blob/8.12.2/src/rdb.c#L3334-L3388) 한도를 확인합니다. 이때는 저장 방식이 `listpack`으로 돌아갈 수 있습니다.

주문 한 건에 필요한 메모리를 가늠할 때 새 주문만 골라 재면 이 차이를 놓칩니다. 긴 메모를 짧게 고친 주문도 함께 골라 인코딩별로 `MEMORY USAGE`를 비교합니다.
