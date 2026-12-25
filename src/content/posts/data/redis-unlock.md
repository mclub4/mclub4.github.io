---
title: "Redis 락을 풀었더니 세 번째 작업이 시작됐다"
description: "뒤늦게 끝난 집계 작업이 다음 작업의 락을 지우고 전광판을 예전 결과로 되돌리는 과정을 따라갑니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "만료된 락과 같은 키를 다른 작업이 쓰고 있으면 뒤늦게 보낸 `DEL`이 그 작업의 락을 풉니다."
  - "락을 요청할 때마다 다른 값을 넣고, Redis 8.4부터는 `DELEX`의 `IFEQ`로 내 값과 일치할 때만 키를 지웁니다."
  - "옛 결과가 새 결과를 덮어쓰지 못하게 하려면 저장소에서 락을 얻은 순번을 비교해 이미 기록한 순번보다 작은 요청을 거절합니다."
tags: [Redis, 분산 락, SET NX, DELEX, Lua, 펜싱 토큰]
needs: [redis-expiry, redis-failover, redis-exec]
next: [skip-locked, pg-deadlock]
sources:
  - { t: "Redis 공식 문서, 한 대에서 락을 얻고 풀 때 쓰는 값", u: "https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/" }
  - { t: "Redis SET, 키가 없을 때만 저장하는 조건과 만료 시간", u: "https://redis.io/docs/latest/commands/set/" }
  - { t: "Redis DELEX, 값이 같을 때만 지우는 IFEQ와 반환값", u: "https://redis.io/docs/latest/commands/delex/" }
  - { t: "Redis 공식 문서, Lua 스크립트의 원자적 실행", u: "https://redis.io/docs/latest/develop/programmability/eval-intro/" }
  - { t: "Martin Kleppmann, 저장소가 순번으로 뒤늦은 쓰기를 거절하는 방법", u: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html" }
---

청팀과 백팀의 응원 투표를 집계해 앞서는 팀을 전광판에 띄웁니다. 여러 서버가 동시에 표를 세지 않도록 Redis에 잠금을 겁니다. 두 번째 서버가 한창 표를 세고 있는데 첫 번째 서버가 뒤늦게 일을 마치고 잠금을 풉니다. 그러자 세 번째 서버까지 표를 세기 시작합니다.

## A가 지운 건 누구의 락일까

세 서버의 집계 작업을 차례로 A, B, C라고 부르겠습니다. 잠금(락)을 얻는 방법은 셋 다 같습니다. Redis에 `demo:lock`이라는 키를 만드는 데 성공한 작업만 표를 셉니다. 누가 락을 얻었는지 구별하려고 A는 `a`를, B는 `b`를, C는 `c`를 넣습니다.

내 PC에서 기본 설정으로 실행 중인 빈 실습용 [Redis Open Source 8.12.2](https://github.com/redis/redis/releases/tag/8.12.2) 한 대를 씁니다. 같은 버전의 명령줄 도구 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)도 준비합니다. `redis-cli`는 주소를 적지 않으면 [`127.0.0.1`의 6379번 포트](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L11444-L11445)에 접속합니다. 개발에 쓰는 Redis가 이 주소에 있으면 그 서버에 `demo:lock`을 쓰게 되니 실습 전용 서버인지 먼저 확인합니다. 한 터미널에서 세 작업이 Redis에 보낼 명령만 순서대로 입력합니다.

내 PC의 Bash에서 A의 명령을 보냅니다. 출력은 [`SET` 공식 문서](https://redis.io/docs/latest/commands/set/)의 성공 응답입니다.

```console
$ redis-cli SET demo:lock a NX PX 30000
OK
```

`NX`는 키가 없을 때만 값을 넣으라는 조건입니다. `PX 30000`은 키의 수명을 30,000밀리초, 곧 30초로 정합니다. Redis 2.6.12부터 두 옵션을 한 명령에 쓸 수 있습니다. A가 `OK`를 받은 직후 집계 서버가 꺼져도 30초가 지나면 다른 작업이 락을 얻을 수 있습니다.

이번에는 A가 표를 다 세고 잠시 멈췄다고 해 봅니다. A가 락을 얻은 지 30초가 넘으면 B가 같은 키로 락을 요청합니다. B가 `OK`를 받아야 다음 단계로 넘어갑니다.

A의 명령을 보낸 뒤 30초 넘게 기다립니다. 같은 PC의 Bash에서 남은 수명을 밀리초로 확인합니다. [`PTTL` 문서](https://redis.io/docs/latest/commands/pttl/)대로 키가 없으면 `-2`가 나옵니다.

```console
$ redis-cli PTTL demo:lock
(integer) -2
```

`-2`가 나오면 A의 락이 만료된 것입니다. 양수가 나오면 조금 더 기다렸다가 다시 확인합니다. 그다음 아래 명령을 30초 안에 모두 실행합니다. 아래는 [`SET`](https://redis.io/docs/latest/commands/set/), [`GET`](https://redis.io/docs/latest/commands/get/), [`DEL`](https://redis.io/docs/latest/commands/del/)의 응답을 [터미널 표시 형식](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L1906-L1937)에 맞춰 적은 예시입니다.

```console
$ redis-cli SET demo:lock b NX PX 30000
OK
$ redis-cli GET demo:lock
"b"
$ redis-cli DEL demo:lock
(integer) 1
$ redis-cli GET demo:lock
(nil)
$ redis-cli SET demo:lock c NX PX 30000
OK
```

가운데 `DEL`은 뒤늦게 일을 마친 A가 락을 풀려고 보낸 명령입니다. 그 앞뒤로 `GET`을 넣어 키의 값을 읽었습니다. **A가 지우기 직전의 값은 이미 `"b"`입니다.**

```seq
title: A가 멈춘 사이 같은 키로 B가 락을 얻습니다
actors: [작업 A, Redis, 작업 B, 작업 C]
msgs:
  - { from: 작업 A, to: Redis, t: a로 락 요청, d: NX PX 30000 }
  - { from: Redis, to: 작업 A, t: OK, tone: blue }
  - { note: 집계 후 멈춤, at: 작업 A }
  - { gap: A가 락을 얻은 지 30초가 지나 키 만료 }
  - { from: 작업 B, to: Redis, t: b로 락 요청, d: NX PX 30000 }
  - { from: Redis, to: 작업 B, t: OK, tone: green }
  - { note: 집계 시작, at: 작업 B }
  - { from: 작업 A, to: Redis, t: DEL, d: b 삭제, tone: red }
  - { from: 작업 C, to: Redis, t: c로 락 요청, d: NX PX 30000 }
  - { from: Redis, to: 작업 C, t: OK, tone: red }
foot: 세 작업 모두 demo:lock을 씁니다. B가 락을 얻은 지 30초가 되기 전에 C도 집계를 시작합니다.
```

`DEL`의 응답인 정수 1은 키를 하나 지웠다는 뜻입니다. `DEL`은 키 이름만 보고 지우므로 그 안에 `a`가 있든 `b`가 있든 결과가 같습니다. 다음 `GET`에서 키가 없다는 뜻의 `(nil)`이 나옵니다. B는 아직 표를 세고 있는데 C가 보낸 `SET`도 `NX` 조건을 만족합니다.

## 값을 먼저 읽어 보면 될까

A가 `GET`으로 `"a"`를 읽었을 때만 `DEL`을 보내도록 바꿔 봅니다. 이번에는 A가 값을 읽은 직후에 멈춥니다. 그사이 [키가 만료되고](/posts/redis-expiry/) B가 락을 얻으면 A가 다음에 보낼 명령은 여전히 `DEL`입니다.

그래서 값을 비교하는 일과 지우는 일을 Redis에 한꺼번에 맡깁니다. 두 동작 사이에 다른 작업의 명령이 끼어들 수 없도록 [원자적으로 실행합니다](/posts/redis-exec/).

비교할 값도 잘 골라야 합니다. 가령 키에 서버 이름을 넣으면 같은 서버에서 집계를 다시 시작할 때 옛 작업과 새 작업의 값이 같습니다. 옛 작업이 보낸 삭제 요청이 늦게 도착해도 비교를 통과합니다.

실제 앱에서는 **락을 요청할 때마다 무작위로 새 문자열을 만듭니다.** 락을 얻으면 그 문자열을 보관했다가 락을 풀 때 씁니다. 여기서는 그 값을 짧게 `a`, `b`, `c`로 적었습니다.

## B의 락이 남으면 C는 시작하지 못합니다

Redis 8.4부터 [`DELEX demo:lock IFEQ a`](https://redis.io/docs/latest/commands/delex/)로 지금 값이 `a`일 때만 키를 지울 수 있습니다. A는 처음에 보관해 둔 `a`를 보냅니다.

앞에서 C가 락을 얻은 뒤 `redis-cli PTTL demo:lock`이 `-2`를 돌려줄 때까지 기다립니다. B가 락을 얻는 장면부터 다시 시작합니다. 같은 PC의 Bash에서 아래 명령을 30초 안에 실행합니다. 출력 예시는 [Redis 8.12.2의 조건부 삭제 시험](https://github.com/redis/redis/blob/8.12.2/tests/unit/type/string.tcl#L1111-L1120)과 [`SET` 조건이 맞지 않을 때의 응답](https://redis.io/docs/latest/commands/set/)을 바탕으로 만들었습니다.

```console
$ redis-cli SET demo:lock b NX PX 30000
OK
$ redis-cli GET demo:lock
"b"
$ redis-cli DELEX demo:lock IFEQ a
(integer) 0
$ redis-cli GET demo:lock
"b"
$ redis-cli SET demo:lock c NX PX 30000
(nil)
$ redis-cli DELEX demo:lock IFEQ b
(integer) 1
$ redis-cli GET demo:lock
(nil)
```

A가 받은 0은 지운 키가 없다는 뜻입니다. 키가 이미 없어도 0이 나옵니다. 여기서는 바로 다음 조회에 `"b"`가 남아 있으니 값이 달라서 지우지 않았음을 알 수 있습니다.

C가 보낸 `SET`의 답은 `OK`에서 `(nil)`로 바뀌었습니다. 아직 키가 있어서 C는 집계를 건너뜁니다. B가 자기 값 `b`로 락을 풀고 나서야 `GET`에 `(nil)`이 나옵니다.

## 8.4 전에는 Lua로 비교하고 지웁니다

Redis 2.6부터는 [`EVAL`](https://redis.io/docs/latest/commands/eval/)로 Redis 안에서 Lua 스크립트를 실행할 수 있습니다. Redis가 [스크립트 전체를 한 번에 실행](https://redis.io/docs/latest/develop/programmability/eval-intro/)하므로 이번에는 `GET`과 `DEL` 사이에 B가 락을 얻을 수 없습니다.

[`~=`](https://www.lua.org/manual/5.1/manual.html#2.5.2)는 두 값이 다르다는 뜻입니다. 같은 PC의 Bash에서 [Redis 공식 문서의 락 해제 예시](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)를 조금 바꿔 변수에 담습니다.

```bash
unlock='
if redis.call("GET", KEYS[1]) ~= ARGV[1] then
    return 0
end
return redis.call("DEL", KEYS[1])'
```

`"$unlock"` 뒤의 1은 스크립트에 넘길 키가 하나라는 뜻입니다. `KEYS[1]`에 키 이름이, `ARGV[1]`에 작업이 보관해 둔 값이 들어갑니다.

앞서 변수를 만든 Bash에서 같은 Redis 8.12.2 서버로 아래 명령을 30초 안에 보냅니다. 출력 예시는 [공식 문서의 Lua 예시](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)와 [`redis-cli` 표시 형식](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L1906-L1937)을 바탕으로 만들었습니다.

```console
$ redis-cli SET demo:lock b NX PX 30000
OK
$ redis-cli EVAL "$unlock" 1 demo:lock a
(integer) 0
$ redis-cli GET demo:lock
"b"
$ redis-cli EVAL "$unlock" 1 demo:lock b
(integer) 1
$ redis-cli GET demo:lock
(nil)
```

이번에도 A가 풀려고 하면 `"b"`가 남고 B가 풀면 키가 사라집니다.

## 전광판이 예전 결과로 돌아간 이유

A가 표를 다 셌을 때는 청팀이 앞섰습니다. A는 전광판이 읽어 가는 데이터베이스에 ‘청팀’을 쓰기 직전에 멈췄습니다. 그사이 백팀이 역전하고 A의 락도 만료됩니다. B가 락을 얻고 새로 표를 세어 ‘백팀’을 저장합니다.

이제 A가 깨어나 ‘청팀’을 저장하고 나서 락을 풀려고 합니다. `DELEX`가 B의 락을 그대로 남겨도 전광판은 이미 청팀으로 바뀌었습니다. 쓰기 직전에 Redis에서 락을 확인해도 확인과 쓰기 사이에 A가 멈출 수 있습니다.

문자열 `a`와 `b`만으로는 **어느 작업이 나중에 락을 얻었는지** 알 수 없습니다. 그래서 락을 줄 때마다 이전보다 큰 순번을 함께 발급합니다. 이 순번을 [펜싱 토큰(fencing token)](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)이라고 합니다.

앞의 `SET`은 순번을 발급하지 않습니다. 락을 얻은 다음 별도로 번호를 받으면 그사이에 멈췄던 A가 B보다 큰 번호를 받을 수도 있습니다. 그래서 락을 관리하는 서비스가 [락을 줄 때 순번도 함께 정합니다](https://research.google.com/archive/chubby-osdi06.pdf#page=4). [주 서버가 바뀌어도](/posts/redis-failover/) 순번은 계속 커져야 합니다.

작업은 결과를 쓸 때 그 순번을 함께 보냅니다. 저장소는 같은 투표에 이미 기록한 순번보다 작은 번호가 오면 쓰기를 거절합니다. 순번을 비교하고 결과와 순번을 바꾸는 일은 한 번에 처리합니다. 저장소가 PostgreSQL이라면 비교와 쓰기를 한 문장에 담습니다.

```sql
UPDATE board SET team = $1, token = $2
WHERE vote_id = $3 AND token < $2;
```

바뀐 행이 0개면 더 큰 순번이 이미 기록된 것이므로 작업은 결과를 버립니다. 행이 없을 때도 0개가 나오니 투표를 시작할 때 순번 0으로 행을 만들어 둡니다. 순번을 발급하는 쪽으로는 ZooKeeper의 `zxid`나 노드 버전을 쓸 수 있다고 [Kleppmann의 글](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)이 적었습니다.

```compare
title: B가 백팀을 저장한 뒤 A의 요청이 도착하면
desc: A가 먼저 33번을 받았고 B가 그다음 순번인 34번을 받았습니다.
panels:
  - t: 순번 검사 없음
    tone: red
    steps:
      - B의 쓰기 | 백팀 저장
      - A의 쓰기 | 청팀으로 덮어씀
      - 전광판 | 청팀
  - t: 저장소가 검사
    tone: green
    steps:
      - B의 쓰기 | 백팀과 34를 함께 저장
      - A의 쓰기 | 33은 34보다 작아 거절
      - 전광판 | 백팀
foot: 같은 투표의 집계 결과를 한 곳에 저장하는 경우입니다.
```

> [!WARNING]
> 저장소는 순번만 보고 A의 락이 만료됐는지 알 수 없습니다. B가 34번을 받았어도 저장소에 아직 쓰지 않았다면 A의 33번을 받아들일 수 있습니다. 34번을 저장한 뒤부터는 33번으로 백팀의 결과를 덮어쓸 수 없습니다.
