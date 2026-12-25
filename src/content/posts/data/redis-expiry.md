---
title: "Redis 키는 만료 시각이 되면 바로 지워질까"
description: "기한이 지난 쿠폰을 Redis에서 읽을 수 없는데도 만료 알림은 늦게 오는 이유를 살펴봅니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis에서 만료 시각이 지난 키는 메모리에 남아 있어도 `GET`으로 값을 읽을 수 없습니다."
  - "Redis 한 대를 쓸 때는 조회나 주기 검사에서 기한이 지난 키를 발견하면 그때 지웁니다."
  - "만료 알림을 켜 두면 Redis가 만료된 키를 지울 때 `expired` 이벤트를 보내므로 알림도 늦어질 수 있습니다."
tags: [Redis, TTL, 키 만료, GET, expired]
needs: [redis-loop]
next: [redis-eviction, cache-stampede, cache-stale-fill]
sources:
  - { t: "Redis 공식 문서, 키의 유효 기간과 만료 전후의 조회 예시", u: "https://redis.io/docs/latest/develop/using-commands/keyspace/" }
  - { t: "Redis EXPIRE, 만료 시각을 저장하고 검사하는 방법", u: "https://redis.io/docs/latest/commands/expire/" }
  - { t: "Redis TTL, 남은 시간과 음수 응답의 뜻", u: "https://redis.io/docs/latest/commands/ttl/" }
  - { t: "Redis 키 알림 설정과 expired 이벤트가 생기는 시점", u: "https://redis.io/docs/latest/develop/pubsub/keyspace-notifications/" }
  - { t: "Redis 메모리 관리, 키를 지운 뒤 메모리를 다시 쓰는 방식", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/" }
---

할인 쿠폰에 적힌 기한이 지나자 결제 화면에서 할인 버튼이 사라졌습니다. 결제 화면은 쿠폰에 적힌 기한을 현재 시각과 직접 비교합니다. 그런데 쿠폰 목록에는 아직 ‘사용 가능’이라고 나옵니다. 목록은 Redis에서 만료 알림이 오면 갱신하는데, 그 알림이 한참 뒤에야 도착합니다.

## 기한이 지나면 GET의 답이 바뀝니다

쿠폰 한 장을 Redis에 저장해 봅니다. 쿠폰을 찾을 때 쓸 [키](/posts/redis-loop/)는 `demo:coupon`입니다. 값으로는 사용 가능하다는 뜻의 `valid`를 넣습니다. 키가 만료되기까지 남은 시간을 TTL이라고 합니다. `TTL` 명령은 이 시간을 초 단위로 알려 줍니다.

내 PC에서 테스트용 Redis 8.12.2 한 대를 기본 설정으로 실행합니다. 데이터가 없는 상태에서 시작합니다. 같은 PC의 터미널에서 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)로 다음 세 명령을 10초 안에 보냅니다. 출력은 Redis 공식 문서의 [키 만료 예시](https://redis.io/docs/latest/develop/using-commands/keyspace/)와 [`GET` 출력 형식](https://redis.io/docs/latest/commands/get/)을 따랐습니다.

```console
$ redis-cli SET demo:coupon valid NX EX 10
OK
$ redis-cli GET demo:coupon
"valid"
$ redis-cli TTL demo:coupon
(integer) 9
```

[`SET`](https://redis.io/docs/latest/commands/set/)에 `NX`를 붙이면 키가 없을 때만 저장합니다. `EX 10`은 저장한 뒤 10초 동안 쓸 수 있다는 뜻입니다. `OK`가 나오면 저장에 성공한 겁니다.

`GET`으로 읽으니 `valid`가 나옵니다. 마지막 줄의 `(integer)`는 답이 정수라는 표시입니다. 여기서는 저장하고 약 1초 뒤에 조회해서 9초가 남았습니다. 명령을 입력하는 속도에 따라 숫자는 달라집니다.

저장한 지 10초가 넘으면 같은 PC의 터미널에서 두 명령을 다시 실행합니다. 아래는 Redis 공식 문서의 [`GET`](https://redis.io/docs/latest/commands/get/)과 [`TTL`](https://redis.io/docs/latest/commands/ttl/) 응답을 `redis-cli` 형식으로 적은 예시입니다.

```console
$ redis-cli GET demo:coupon
(nil)
$ redis-cli TTL demo:coupon
(integer) -2
```

`GET`의 답이 `"valid"`에서 `(nil)`로 바뀌었습니다. 이제 이 키로는 값을 찾을 수 없습니다.

Redis 2.8부터 `TTL`은 **키가 없으면 `-2`, 키는 있지만 만료 시각이 없으면 `-1`**을 돌려줍니다. 처음부터 없던 키를 조회해도 `-2`가 나옵니다. 쿠폰 기한이 지났는데 `-1`이 나오면 키를 저장할 때 만료 시각을 설정했는지부터 확인합니다.

## Redis는 기한이 지난 키를 어떻게 찾을까

Redis는 쿠폰을 저장할 때 [서버 시계](/posts/clocks/)가 가리키는 시각에 10초를 더합니다. 그렇게 구한 만료 시각을 키와 함께 기록합니다.

기한이 지난 뒤에도 쿠폰이 메모리에 남아 있을 수 있습니다. 그래도 `GET`으로 `valid`를 읽을 수는 없습니다. Redis는 [키를 찾으면](https://github.com/redis/redis/blob/8.12.2/src/db.c#L302-L330) 값을 돌려주기 전에 현재 시각과 만료 시각을 비교합니다. 만료 시각이 지났으면 즉시 키를 지웁니다.

아무도 다시 읽지 않는 쿠폰도 있습니다. 그래서 Redis는 주기적으로 만료 시각이 있는 키 중 일부를 골라 검사합니다.

```compare
title: Redis 한 대에서 쿠폰 기한이 지난 뒤 일어나는 일
panels:
  - t: GET이 먼저라면
    tone: blue
    steps:
      - 쿠폰 조회 | Redis가 GET 요청을 받습니다
      - 만료 확인 | 요청받은 쿠폰 키를 지웁니다
      - GET 응답 | (nil)
  - t: 검사가 먼저라면
    tone: green
    steps:
      - 주기 검사 | Redis가 쿠폰 키를 고릅니다
      - 만료 확인 | 조회 요청 없이 키를 지웁니다
      - 이후 GET의 응답 | (nil)
foot: 두 경우 모두 쿠폰 키를 다시 만들지 않았다고 가정합니다.
```

앞에서 본 `(nil)`만으로는 어느 쪽인지 알 수 없습니다. 키가 이미 지워졌는지 확인하려고 보낸 **`GET` 때문에 키가 지워질 수도 있습니다.**

키를 지운 뒤에도 운영체제가 보여 주는 Redis 메모리 사용량은 그대로일 수 있습니다. Redis는 비워 둔 메모리를 운영체제에 바로 돌려주지 않고 다른 키를 저장할 때 다시 쓰기도 합니다.

## 만료 알림은 언제 올까

Redis의 키 알림은 기본 설정에서 꺼져 있습니다. 만료 알림을 켜 두면 Redis는 **만료된 키를 실제로 지울 때** 알림을 보냅니다. 이때 보내는 메시지가 `expired` 이벤트입니다.

테스트용 Redis의 터미널에서 `redis-cli CONFIG GET notify-keyspace-events`로 지금 값을 적어 둔 뒤 `redis-cli CONFIG SET notify-keyspace-events Ex`로 만료 알림만 켭니다. `E`는 이벤트 이름 채널을, `x`는 만료 알림을 뜻합니다. 0번 데이터베이스의 알림은 `__keyevent@0__:expired` 채널로 갑니다. 시험이 끝나면 적어 둔 값으로 다시 `CONFIG SET`을 합니다.

처음에 본 결제 화면은 쿠폰의 기한을 이미 알고 있었습니다. 할인 버튼을 감출 때 Redis에 다시 물어볼 필요가 없었습니다. 마침 이 쿠폰이 Redis의 검사 대상에서도 빠졌다고 해 봅니다. Redis가 다음 검사나 조회에서 만료를 발견할 때까지 알림이 오지 않습니다. 그동안 목록에는 ‘사용 가능’이 그대로 남습니다.

목록도 알림만 기다리지 말고, 쿠폰을 저장할 때 함께 적은 만료 시각으로 ‘사용 가능’을 판단합니다. 알림은 지워진 쿠폰을 목록에서 정리하는 용도로만 씁니다. 알림이 얼마나 늦을지는 주기 검사 설정에 달렸습니다. 기본값은 백그라운드 작업을 1초에 10번 확인하는 [`hz 10`](https://github.com/redis/redis/blob/8.12.2/redis.conf#L2675-L2693)과 검사 강도 [`active-expire-effort 1`](https://github.com/redis/redis/blob/8.12.2/redis.conf#L1340-L1356)입니다.

> [!WARNING]
> Redis와 연결이 끊긴 동안 놓친 알림은 다시 연결해도 받을 수 없습니다. 결제할 때는 목록에 ‘사용 가능’이라고 표시돼 있어도 쿠폰의 기한을 따로 확인합니다.
