---
title: "Redis 트랜잭션에서 왜 가운데 명령만 실패할까"
description: "강좌 신청자가 한 명인데도 명단이 비어 있는 이유를 Redis의 EXEC 응답에서 찾습니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis가 `EXEC`로 명령을 실행하는 동안 다른 연결의 명령은 끼어들 수 없습니다."
  - "실행 중에 자료형 오류가 나면 Redis는 앞서 성공한 변경을 그대로 두고 뒤의 명령도 실행합니다."
  - "Redis 2.6.5부터는 명령을 모으다가 인자 개수 오류를 발견하면 `EXEC`에서 한 명령도 실행하지 않습니다."
tags: [Redis, 트랜잭션, MULTI, EXEC, WATCH, 롤백]
needs: [redis-pipeline, tx-rollback]
next: [redis-unlock]
sources:
  - { t: "Redis 공식 문서, 트랜잭션의 실행 순서와 오류 처리", u: "https://redis.io/docs/latest/develop/using-commands/transactions/" }
  - { t: "Redis 공식 문서, WATCH로 키의 변경 감지하기", u: "https://redis.io/docs/latest/commands/watch/" }
  - { t: "Redis 공식 문서, EXEC가 돌려주는 결과", u: "https://redis.io/docs/latest/commands/exec/" }
  - { t: "Redis 8.12.2 소스, EXEC가 실행 전에 확인하는 조건", u: "https://github.com/redis/redis/blob/8.12.2/src/multi.c#L127-L159" }
  - { t: "Redis 8.12.2 소스, redis-cli가 터미널에 응답을 표시하는 형식", u: "https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L1906-L2021" }
---

강좌에 첫 신청이 들어왔습니다. 관리 화면에는 신청 인원이 한 명으로 나오고 마지막 신청자 자리에도 `mina`가 보입니다. 그런데 신청자 명단을 열면 아무도 없습니다.

## 세 명령의 답이 한꺼번에 옵니다

신청을 받으면 앱은 Redis에 명령 세 개를 보냅니다. `MULTI`로 명령을 모으기 시작하고 `EXEC`로 한꺼번에 실행합니다. 이렇게 묶은 명령이 Redis 트랜잭션 하나입니다.

Redis에서 값을 찾을 때 쓰는 이름을 키라고 합니다. 세 명령에 쓸 키를 하나씩 정합니다.

- `SET`으로 마지막 신청자의 이름을 `demo:last`에 문자열로 저장합니다.
- [`RPUSH`](https://redis.io/docs/latest/commands/rpush/)로 신청자 명단인 `demo:names` 끝에 이름을 붙입니다. 이렇게 여러 값을 순서대로 담는 자료형을 리스트라고 합니다.
- [`INCR`](https://redis.io/docs/latest/commands/incr/)로 `demo:count`에 적힌 신청 인원을 1만큼 늘립니다.

실습에는 내 PC에서 기본 설정으로 실행 중인 Redis 8.12.2 한 대를 씁니다. 이 Redis에는 키가 하나도 없습니다. 터미널 A에서 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)를 실행합니다. 이 도구로 Redis에 명령을 보냅니다. 입력할 줄은 `redis-cli`의 실제 프롬프트 `127.0.0.1:6379>`로 표시했습니다. `MULTI` 뒤에는 프롬프트에 [`(TX)`가 붙습니다](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L321-L345). 프롬프트 뒤의 명령만 한 줄씩 입력하고 연결을 유지합니다.

터미널 A의 `redis-cli`에서 `SET`과 `RPUSH`에 같은 키를 넣어 봅니다. 출력은 [Redis 트랜잭션 문서](https://redis.io/docs/latest/develop/using-commands/transactions/)와 [redis-cli의 표시 형식](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L1906-L2021)을 따른 예시입니다.

```console
127.0.0.1:6379> MULTI
OK
127.0.0.1:6379(TX)> SET demo:last mina
QUEUED
127.0.0.1:6379(TX)> RPUSH demo:last mina
QUEUED
127.0.0.1:6379(TX)> INCR demo:count
QUEUED
127.0.0.1:6379(TX)> EXEC
1) OK
2) (error) WRONGTYPE Operation against a key holding the wrong kind of value
3) (integer) 1
```

`MULTI` 다음에 세 번 나온 `QUEUED`는 명령이 실행을 기다린다는 뜻입니다. `RPUSH`를 보낼 때는 첫 번째 `SET`도 아직 실행되지 않았습니다. 그래서 `demo:last`라는 키도 없습니다.

**실행 결과는 `EXEC` 아래에 명령을 보낸 순서대로 나옵니다.** 첫 번째 `SET`이 `demo:last`에 문자열 `mina`를 저장했습니다. 두 번째 `RPUSH`는 이제 그 문자열에 이름을 붙이려고 합니다. `RPUSH`는 리스트에만 쓸 수 있어서 `WRONGTYPE`이라는 자료형 오류가 납니다.

오류 바로 아래에 세 번째 `INCR`의 답이 있습니다. `demo:count`가 없으면 `INCR`는 0에서 시작합니다. `0 + 1 = 1`이므로 정수 1을 돌려줬습니다.

`EXEC` 응답 자체는 오류가 아니므로, 앱은 결과 배열의 항목마다 오류인지 확인해야 합니다. 그래야 명단이 빠진 신청을 그 자리에서 찾을 수 있습니다.

## 다른 연결에서는 언제 보일까

관리 화면에서 `GET demo:last`로 마지막 신청자를 읽으면 세 명령이 끝난 뒤에야 `mina`가 보입니다.

Redis는 `MULTI` 뒤에 명령을 모으는 동안에는 다른 연결의 조회도 처리합니다. `EXEC`로 실행을 시작하면 마지막 명령이 끝날 때까지 조회를 미룹니다.

```seq
title: 첫 신청을 처리하는 동안 관리 화면에서 마지막 신청자를 조회하면
actors: [신청 화면, Redis, 관리 화면]
msgs:
  - { from: 신청 화면, to: Redis, t: MULTI 뒤에 세 명령 전송 }
  - { from: 관리 화면, to: Redis, t: "GET demo:last" }
  - { from: Redis, to: 관리 화면, t: 키 없음, dash: true }
  - { from: 신청 화면, to: Redis, t: EXEC, tone: blue }
  - { note: SET 성공, at: Redis, tone: green }
  - { from: 관리 화면, to: Redis, t: "GET demo:last", d: 실행 대기, tone: orange }
  - { note: RPUSH 자료형 오류, at: Redis, tone: red }
  - { note: INCR 성공, at: Redis, tone: green }
  - { from: Redis, to: 신청 화면, t: 세 명령의 결과, dash: true }
  - { from: Redis, to: 관리 화면, t: mina, dash: true }
foot: "빈 Redis에서 SET과 RPUSH에 같은 키를 쓴 경우입니다."
```

관리 화면에서는 마지막 신청자만 바뀌고 아직 인원은 늘지 않은 순간을 볼 수 없습니다. 이렇게 다른 연결의 명령이 끼어들지 못하게 한 묶음을 처리하는 게 Redis의 **원자적 실행**입니다. [파이프라인](/posts/redis-pipeline/)으로 명령을 연달아 보내기만 해서는 이런 보장이 없습니다.

그런데 세 명령이 끝난 뒤에는 명단만 빠진 결과가 그대로 남습니다. Redis에는 [SQLite에서 앞선 변경까지 취소할 때 쓴 `ROLLBACK`](/posts/tx-rollback/)이 없습니다. Redis 공식 문서는 롤백을 지원하면 구현이 복잡해지고 성능에 부담이 커진다고 설명합니다.

## 명단에만 이름을 넣습니다

`GET`으로 문자열을 읽고 [`LRANGE`](https://redis.io/docs/latest/commands/lrange/)로 리스트에서 원하는 구간을 읽습니다. `0`은 첫 항목, `-1`은 마지막 항목입니다. 터미널 A의 `redis-cli`에서 세 키를 차례로 조회합니다. 아래 출력 예시는 [키가 없을 때의 LRANGE 처리](https://github.com/redis/redis/blob/8.12.2/src/t_list.c#L924-L935)와 `redis-cli`의 표시 형식을 따랐습니다.

```console
127.0.0.1:6379> GET demo:last
"mina"
127.0.0.1:6379> LRANGE demo:names 0 -1
(empty array)
127.0.0.1:6379> GET demo:count
"1"
```

`(empty array)`는 조회한 명단에 이름이 하나도 없다는 뜻입니다. 마지막 신청자와 인원은 이미 저장됐습니다.

> [!WARNING]
> 여기서 키 이름을 고쳐 세 명령을 전부 다시 보내면 `INCR`도 한 번 더 실행됩니다. 신청은 한 건인데 인원은 `1 + 1 = 2`명이 됩니다.

이 실습에서는 신청이 한 건뿐이라 명단에 추가할 이름은 `mina` 하나입니다. 터미널 A의 `redis-cli`에서 이 이름만 넣고 같은 세 키를 다시 읽습니다. 출력은 [RPUSH의 반환값](https://redis.io/docs/latest/commands/rpush/)과 redis-cli 형식을 따른 예시입니다.

```console
127.0.0.1:6379> RPUSH demo:names mina
(integer) 1
127.0.0.1:6379> GET demo:last
"mina"
127.0.0.1:6379> LRANGE demo:names 0 -1
1) "mina"
127.0.0.1:6379> GET demo:count
"1"
```

`RPUSH`가 돌려준 1은 이름을 넣은 뒤의 명단 길이입니다. 명단에 `mina`가 보이고 신청자 수도 한 명 그대로입니다.

## 이름을 빼먹으면 실행 전에 멈춥니다

`RPUSH` 뒤에 적는 키와 이름처럼 명령에 넘기는 값을 인자라고 합니다. 두 번째 신청자 `joon`을 등록할 때는 `RPUSH`에 키만 쓰고 이름을 빼 봅니다. 이 문법 오류는 Redis가 키에 든 값을 읽지 않고도 찾을 수 있습니다.

터미널 A의 `redis-cli`에서 어느 줄에 오류가 처음 뜨는지 확인합니다. 출력은 Redis 소스의 [인자 개수 오류](https://github.com/redis/redis/blob/8.12.2/src/server.c#L4669-L4678)와 [EXECABORT 메시지](https://github.com/redis/redis/blob/8.12.2/src/server.c#L2312-L2313)를 따른 예시입니다.

```console
127.0.0.1:6379> MULTI
OK
127.0.0.1:6379(TX)> SET demo:last joon
QUEUED
127.0.0.1:6379(TX)> RPUSH demo:names
(error) ERR wrong number of arguments for 'rpush' command
127.0.0.1:6379(TX)> INCR demo:count
QUEUED
127.0.0.1:6379(TX)> EXEC
(error) EXECABORT Transaction discarded because of previous errors.
127.0.0.1:6379> GET demo:last
"mina"
127.0.0.1:6379> GET demo:count
"1"
```

이번에는 `RPUSH`를 입력하자마자 인자 개수가 틀렸다는 답이 왔습니다. Redis 2.6.5부터는 이렇게 명령을 모으는 단계에서 오류가 나면 `EXEC`가 실행을 거부합니다. 앞뒤 명령에 `QUEUED`가 찍혀도 둘 다 실행하지 않습니다. 마지막 신청자가 여전히 `mina`인 이유입니다.

## 신청 도중에 접수가 마감된다면

`joon`이 다시 신청합니다. 앱이 접수 상태를 읽었을 때는 아직 신청을 받는 중입니다. 그런데 앱이 세 명령을 모으는 사이 관리자가 접수를 마감합니다.

Redis 2.2.0부터 쓸 수 있는 [`WATCH`](https://redis.io/docs/latest/commands/watch/)는 지정한 키가 바뀌는지 감시합니다. 접수 상태를 읽기 **전에** 감시를 시작합니다. 먼저 읽고 나서 감시하면 그사이에 일어난 변경을 놓칩니다.

터미널 A의 `redis-cli`에서 접수 상태를 `open`으로 정하고 `joon`의 신청을 준비합니다. 아직 `EXEC`는 입력하지 않습니다. 출력은 [Redis 공식 문서의 WATCH 예시](https://redis.io/docs/latest/develop/using-commands/transactions/#optimistic-locking-using-check-and-set)와 redis-cli 형식을 따랐습니다.

```console
127.0.0.1:6379> SET demo:signup open
OK
127.0.0.1:6379> WATCH demo:signup
OK
127.0.0.1:6379> GET demo:signup
"open"
127.0.0.1:6379> MULTI
OK
127.0.0.1:6379(TX)> SET demo:last joon
QUEUED
127.0.0.1:6379(TX)> RPUSH demo:names joon
QUEUED
127.0.0.1:6379(TX)> INCR demo:count
QUEUED
```

같은 PC에서 터미널 B를 새로 열고 셸에서 접수를 마감합니다. 출력은 [SET 공식 문서](https://redis.io/docs/latest/commands/set/)의 성공 응답입니다.

```console
$ redis-cli SET demo:signup closed
OK
```

터미널 A에서 열어 둔 `redis-cli`로 돌아와 실행을 요청합니다. 출력은 [EXEC 공식 문서](https://redis.io/docs/latest/commands/exec/)와 redis-cli 형식을 따른 예시입니다.

```console
127.0.0.1:6379(TX)> EXEC
(nil)
127.0.0.1:6379> GET demo:signup
"closed"
127.0.0.1:6379> GET demo:last
"mina"
127.0.0.1:6379> LRANGE demo:names 0 -1
1) "mina"
127.0.0.1:6379> GET demo:count
"1"
```

이번에는 `EXEC`의 답 전체가 **`(nil)`**입니다. `WATCH`와 `EXEC` 사이에 B가 접수 상태를 바꿔서 A의 세 명령은 하나도 실행되지 않았습니다. 접수 상태를 다시 읽으니 이미 `closed`입니다. 앱은 신청을 재시도하지 않고 `joon`에게 접수가 끝났다고 안내합니다.
