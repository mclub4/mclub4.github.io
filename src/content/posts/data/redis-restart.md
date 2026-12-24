---
title: "Redis가 OK라고 했는데 정전 뒤엔 왜 예전 값이 나올까"
description: "생방송 상태를 세 번 저장한 뒤 전원이 꺼졌을 때, RDB와 AOF로 각각 어디까지 복구할 수 있는지 비교합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "RDB만 쓰면 마지막으로 완성한 파일을 읽는데, 그 안에는 백그라운드 저장을 시작할 때의 값이 들어 있습니다."
  - "RDB와 AOF를 함께 켜면 Redis는 재시작할 때 AOF에 남은 기록을 순서대로 적용합니다."
  - "AOF의 기본 정책인 `everysec`에서는 디스크에 기록을 마치기 전에 `SET`이 `OK`를 돌려줄 수 있습니다."
tags: [Redis, RDB, AOF, fsync, WAITAOF, 정전]
needs: [redis-loop, page-cache-fsync]
next: [redis-failover]
sources:
  - { t: "Redis 운영 문서, RDB 저장 시점과 Redis 7.0부터의 AOF 구성", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/" }
  - { t: "Redis 8.12.2 설정 파일, AOF 기본값과 동기화를 건너뛰는 조건", u: "https://github.com/redis/redis/blob/8.12.2/redis.conf#L1527-L1632" }
  - { t: "Redis 8.12.2 소스, 앞선 동기화가 늦어질 때 AOF 쓰기를 미루는 과정", u: "https://github.com/redis/redis/blob/8.12.2/src/aof.c#L1479-L1502" }
  - { t: "Redis 명령 문서, INFO의 저장 상태 항목", u: "https://redis.io/docs/latest/commands/info/" }
  - { t: "Redis 명령 문서, WAITAOF의 대기 조건과 반환값", u: "https://redis.io/docs/latest/commands/waitaof/" }
---

생방송을 마치고 관리 화면에서 ‘방송 종료’를 눌렀습니다. 시청자 화면에도 ‘종료’가 떴습니다. 잠시 뒤 정전으로 서버가 꺼졌습니다. 전기가 돌아오자 끝난 방송에 다시 ‘방송 중’이라고 뜹니다.

## 정전 직전에는 어떤 값이었을까

방송 상태를 Redis에 `demo:show`라는 이름으로 저장합니다. 방송 예정은 `ready`, 방송 중은 `live`, 종료는 `ended`입니다. 관리 화면은 `SET`으로 값을 바꾸고 시청자 화면은 `GET`으로 읽습니다.

Redis 8.12.2 서버와 명령줄 도구 `redis-cli`가 설치된 리눅스 PC를 씁니다. [서버 옵션](https://redis.io/docs/latest/operate/oss_and_stack/management/config/)으로 네트워크 포트를 끄고 소켓 파일 `r.sock`으로만 접속하도록 설정합니다. `--appendonly yes`는 값을 바꾸는 명령을 파일에 기록하라는 뜻입니다.

내 PC의 Bash에서 빈 폴더를 만들고 테스트용 Redis를 띄웁니다.

```bash
work=$(mktemp -d /tmp/redis.XXXXXXXX) || exit 1
cd "$work" || exit 1
redis-server --port 0 --unixsocket "$work/r.sock" --appendonly yes --logfile redis.log &
```

`redis.log`에 [`Ready to accept connections`](https://github.com/redis/redis/blob/8.12.2/src/server.c#L8793)가 뜨면 접속할 수 있습니다. 같은 셸에서 `-s` 옵션으로 소켓 파일을 지정하고 명령을 보냅니다. 아래는 Redis 공식 문서의 [`SET`과 `GET` 출력 형식](https://redis.io/docs/latest/commands/get/)을 따른 예시입니다.

```console
$ redis-cli -s "$work/r.sock" SET demo:show ready
OK
$ redis-cli -s "$work/r.sock" SET demo:show live
OK
$ redis-cli -s "$work/r.sock" SET demo:show ended
OK
$ redis-cli -s "$work/r.sock" GET demo:show
"ended"
```

세 번 모두 `OK`가 나왔습니다. 마지막 줄을 보면 [Redis가 메모리에서 읽은 값](/posts/redis-loop/)도 `ended`입니다. 정전으로 이 메모리가 비면 Redis는 디스크에 남은 파일에서 값을 찾습니다.

## 저장을 마칠 때는 이미 방송 중이었습니다

Redis에는 두 가지 저장 방식이 있습니다. **RDB**는 한 시점의 데이터를 파일에 담습니다. 이런 사본을 스냅샷이라고 합니다. **AOF**는 데이터를 바꾸는 명령을 파일 끝에 차례로 덧붙입니다.

방송 상태가 `ready`일 때 Redis가 백그라운드에서 RDB 저장을 시작했다고 해 봅니다. 파일을 다 쓰기 전에 방송이 시작됩니다. AOF에는 세 번의 `SET` 중 앞의 두 명령만 남았다고 가정합니다.

```timeline
title: RDB를 만드는 동안 방송이 시작된 경우
desc: RDB와 AOF를 함께 쓰고 AOF는 매초 디스크와 동기화하는 경우입니다.
events:
  - at: 방송 예정
    t: SET → ready
    d: Redis가 OK를 보냅니다.
  - at: 저장 시작
    t: RDB 저장 시작
    d: 이때 값은 ready입니다.
    tone: blue
  - at: 방송 시작
    t: SET → live
    d: Redis가 OK를 보냅니다.
  - at: 저장 완료
    t: RDB 파일 교체
    d: 새 파일에는 ready가 들어 있습니다.
    tone: blue
  - at: 동기화 완료
    t: AOF에 live까지
    d: 앞의 두 SET이 디스크에 남습니다.
    tone: green
  - at: 방송 종료
    t: SET → ended
    d: OK를 받고 GET으로 ended를 읽습니다.
  - at: 정전
    t: 마지막 SET 유실
    d: AOF에는 두 번째 SET까지만 남습니다.
    tone: red
foot: 방송을 등록한 뒤 정전이 날 때까지 RDB는 한 번만 만들었습니다.
```

Redis는 백그라운드 저장을 시작할 때 [`fork()`로 자식 프로세스를 만듭니다](/posts/fork-cow/). 자식은 그때 보이던 `ready`를 임시 파일에 씁니다. 파일을 다 쓰면 기존 RDB를 새 파일로 교체합니다.

그래서 RDB만 썼다면 방송이 시작된 뒤에 저장을 마쳤어도 **‘방송 예정’**으로 돌아갑니다. 파일을 교체하기 전에 전원이 꺼졌다면 그보다 앞서 저장해 둔 RDB가 있어야 합니다.

AOF에는 `ready`를 쓴 명령과 `live`로 바꾼 명령이 남았습니다. 둘을 차례로 실행하면 **‘방송 중’**이 됩니다. 두 방식을 함께 켜 두면 Redis는 재시작할 때 AOF를 읽습니다.

## AOF 파일이 여러 개면 어디서부터 읽을까

Redis 7.0부터는 AOF를 여러 파일로 나눠 관리합니다. 어떤 파일을 어떤 순서로 읽을지는 `manifest`라는 목록 파일에 적습니다.

AOF가 커지면 Redis는 현재 값을 복구하는 데 필요한 내용만 추려서 새로 씁니다. 이 작업을 AOF 재작성이라고 합니다. 가령 정전 없이 방송을 마치고 재작성을 시작했다면 `demo:show`에는 `ended` 하나만 남겨도 됩니다.

재작성을 시작할 때의 상태를 담는 파일이 기본 파일(`base`)입니다. 재작성 도중에 다음 방송을 다른 이름으로 등록하면 그 명령은 증분 파일(`incr`)에 들어갑니다. 새 기본 파일이 완성되면 Redis는 목록을 한 번에 교체합니다.

[기본 파일과 증분 파일](https://github.com/redis/redis/blob/8.12.2/redis.conf#L1553-L1576)의 번호가 모두 1이라고 가정합니다. 두 파일을 하나씩 새로 만들면 번호가 [각각 1씩 늘어](https://github.com/redis/redis/blob/8.12.2/src/aof.c#L436-L483) 둘 다 2가 됩니다.

```dirs
title: AOF 재작성을 마친 뒤의 파일 구성 예
items:
  - t: appendonlydir
    children:
      - appendonly.aof.manifest | 복구할 파일과 순서
      - appendonly.aof.2.base.rdb | 끝난 방송의 상태
      - appendonly.aof.2.incr.aof | 다음 방송을 등록한 명령
```

이 예에서 `.rdb`는 AOF의 기본 파일을 RDB 형식으로 썼다는 뜻입니다. Redis는 이 파일을 먼저 읽고 증분 파일의 명령을 차례로 실행합니다. 증분 파일만으로는 끝난 방송의 상태를 알 수 없습니다.

## OK를 보내기 전에 디스크를 기다릴까

파일에 쓴 내용이 디스크에 기록될 때까지 기다리는 일을 [동기화(`fsync`)](/posts/page-cache-fsync/)라고 합니다. Redis 8.12.2에서는 기본적으로 AOF가 꺼져 있습니다. 앞에서처럼 AOF를 켜면 `appendfsync` 설정에 따라 Redis가 동기화를 기다리는 시점이 달라집니다.

| `appendfsync` | Redis가 하는 일 | 정전 뒤의 결과 (`no-appendfsync-on-rewrite no` 기준) |
| --- | --- | --- |
| `always` | 한 번에 모아 쓴 명령을 동기화한 뒤 응답합니다. | 디스크가 동기화를 정상 처리하면 응답을 받은 변경은 남습니다. |
| `everysec`(기본값) | 매초 백그라운드에서 동기화합니다. | 최근 1초 정도의 변경을 잃을 수 있습니다. 동기화가 밀리면 더 잃을 수도 있습니다. |
| `no` | 디스크에 쓸 시점을 운영체제에 맡깁니다. | 아직 디스크에 쓰지 않은 변경이 빠질 수 있습니다. |

`everysec`에서 **1초는 동기화 주기**입니다. 앞선 동기화가 끝나지 않으면 Redis 8.12.2는 다음 명령을 파일에 쓰는 일도 [약 2초까지 미룹니다](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/). 반대로 운영체제가 다음 동기화 전에 마지막 명령까지 디스크에 썼다면 `ended`도 복구됩니다.

> [!WARNING]
> `no-appendfsync-on-rewrite`의 기본값은 `no`입니다. `yes`로 바꾸면 백그라운드에서 RDB를 저장하거나 AOF를 재작성하는 동안 동기화를 건너뜁니다. 그동안은 `always`여도 `OK`를 받은 변경을 잃을 수 있습니다.

## 종료 표시를 띄우기 전에 확인합니다

같은 PC의 Bash에서 테스트 서버의 저장 상태와 정책을 확인합니다. 아래 출력 예시는 Redis의 [`INFO` 소스](https://github.com/redis/redis/blob/8.12.2/src/server.c#L7020-L7031)와 [`CONFIG GET` 문서](https://redis.io/docs/latest/commands/config-get/)에 나온 형식에 맞췄습니다.

```console
$ redis-cli -s "$work/r.sock" INFO persistence | grep -E '^aof_(enabled|last_write)'
aof_enabled:1
aof_last_write_status:ok
$ redis-cli -s "$work/r.sock" --raw CONFIG GET appendfsync
appendfsync
everysec
```

`aof_enabled:1`이면 AOF가 켜져 있습니다. 동기화 정책은 `everysec`입니다. 마지막 쓰기 상태가 `ok`여도 `ended`까지 동기화를 마쳤는지는 알 수 없습니다.

Redis 7.2부터는 `WAITAOF`로 **같은 연결에서 앞서 보낸 쓰기**가 동기화될 때까지 기다릴 수 있습니다. 앞에서처럼 명령마다 `redis-cli`를 새로 띄우면 연결이 달라져서 방금 보낸 `SET`을 확인할 수 없습니다.

같은 PC의 Bash에서 [`redis-cli`를 한 번만 실행하고](https://redis.io/docs/latest/develop/tools/cli/) 두 명령을 줄바꿈(`\n`)으로 구분해 보냅니다. 아래는 Redis 공식 문서의 [`WAITAOF` 출력 형식](https://redis.io/docs/latest/commands/waitaof/)을 따른 예시입니다.

```console
$ printf 'SET demo:show ended\nWAITAOF 1 0 2000\n' | redis-cli -s "$work/r.sock" --no-raw
OK
1) (integer) 1
2) (integer) 0
```

첫 인수 `1`은 이 서버의 동기화를 기다리라는 뜻입니다. 두 번째 `0`은 복사본을 둔 다른 서버를 기다리지 않는다는 뜻입니다. 대기 시간은 2초(2 × 1,000밀리초)로 정했습니다.

`OK` 다음 줄의 `1`은 이 서버에서 `ended`까지 동기화를 마쳤다는 뜻입니다. 마지막 줄은 복사본을 둔 서버가 없어서 `0`입니다. 관리 화면에서는 첫 번째 정수가 `1`인 걸 확인한 뒤 ‘종료’를 표시합니다.

시간이 다 돼서 첫 번째 정수가 `0`이면 동기화를 확인하지 못한 상태입니다. 이미 적용한 `SET`이 취소되지는 않습니다.

확인을 마치면 같은 셸에서 `redis-cli -s "$work/r.sock" SHUTDOWN`으로 테스트 서버를 끕니다. [정상 종료](https://redis.io/docs/latest/commands/shutdown/) 때는 Redis가 남은 기록을 디스크에 쓰므로 정전 때와 결과가 다를 수 있습니다.
