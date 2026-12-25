---
title: "Redis가 OK라고 했는데 주 서버가 바뀌자 값이 사라졌다"
description: "종료한 방송이 다시 ‘방송 중’으로 보이는 이유를 주 서버의 응답과 복제본의 처리 순서로 설명합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis가 `SET`에 `OK`를 보내도 그 명령을 받지 못한 복제본이 주 서버가 되면 값을 잃을 수 있습니다."
  - "쓰기 직후 같은 연결로 `WAIT`를 보내면 그 쓰기까지 처리했다고 답한 복제본 수를 알 수 있습니다."
  - "같은 연결로 `WAITAOF`를 보내면 그 쓰기까지 AOF를 디스크에 동기화한 주 서버와 복제본 수를 따로 확인할 수 있습니다."
  - "`WAIT`가 1을 돌려줘도 장애 조치에서 그 복제본이 새 주 서버로 뽑힌다는 보장은 없습니다."
tags: [Redis, 비동기 복제, 장애 조치, WAIT, WAITAOF, Sentinel]
needs: [redis-restart]
next: [sentinel-votes, redis-unlock]
sources:
  - { t: "Redis 운영 문서, 비동기 복제와 복제 위치", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/replication/" }
  - { t: "Redis 명령 문서, WAIT의 대기 조건과 반환값", u: "https://redis.io/docs/latest/commands/wait/" }
  - { t: "Redis 명령 문서, WAITAOF로 확인하는 두 가지 수", u: "https://redis.io/docs/latest/commands/waitaof/" }
  - { t: "Redis 8.12.2 소스, 복제본이 보고한 두 위치를 비교하는 과정", u: "https://github.com/redis/redis/blob/8.12.2/src/replication.c#L4928-L5036" }
  - { t: "Redis Sentinel 운영 문서, 새 주 서버를 고르는 기준", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/#replica-selection-and-priority" }
---

생방송을 마치고 ‘방송 종료’를 눌렀습니다. Redis가 저장에 성공했다고 답한 직후 서버와 연결이 끊겼습니다. 잠시 뒤 방송 상태를 복사해 두던 다른 서버가 일을 넘겨받았습니다. 그런데 시청자 화면에는 다시 ‘방송 중’이라고 뜹니다.

## 두 서버의 값이 언제 갈렸을까

앱이 쓰기 명령을 보내는 곳을 주 서버라고 합니다. 주 서버가 보낸 명령을 같은 순서로 실행해 사본을 유지하는 서버가 복제본입니다. 주 서버에 장애가 생겨 복제본이 그 역할을 넘겨받는 일을 장애 조치(failover)라고 합니다.

앱은 방송 상태를 `demo:show`라는 이름으로 저장합니다. 방송 중이면 `live`, 끝나면 `ended`입니다. `SET`으로 값을 바꾸고 `GET`으로 읽습니다.

```timeline
title: 종료 명령이 복제본에 도착하지 않은 경우
events:
  - at: 방송 중
    t: 양쪽 모두 live
  - at: 종료 요청
    t: SET demo:show ended
    d: 주 서버가 값을 ended로 바꿉니다.
  - at: 성공 응답
    t: 앱이 OK를 받음
    d: 복제본에는 아직 live가 있습니다.
    tone: orange
  - at: 연결 끊김
    t: 주 서버와 통신 중단
    d: 복제본은 끝내 SET을 받지 못합니다.
    tone: red
  - at: 장애 조치
    t: 복제본이 새 주 서버가 됨
    d: 앱이 GET demo:show로 live를 읽습니다.
    tone: blue
```

Redis는 기본적으로 **비동기 복제**를 씁니다. 주 서버는 복제본이 명령을 처리했다는 답을 기다리지 않고 앱에 `OK`를 보낼 수 있습니다. 복제본이 먼저 처리를 마칠 때도 있습니다.

그림에서는 앱이 `OK`를 받은 뒤에도 복제본에 보낸 `SET`이 아직 도착하지 않았습니다. 이 사이에 주 서버와 통신이 끊기면 **성공한 쓰기를 잃을 수 있습니다**. [이전 주 서버의 디스크](/posts/redis-restart/)에 `ended`가 남아 있어도 앱은 새 주 서버에서 값을 읽습니다.

## 복제본이 없어도 OK가 나옵니다

이번에는 장애를 일으키지 않고 쓰기와 복제 결과를 따로 확인해 봅니다. [Redis Open Source 8.12.2](https://github.com/redis/redis/releases/tag/8.12.2)와 명령줄 도구 `redis-cli`가 설치된 실습용 리눅스 PC를 씁니다. 이 PC에서 다른 프로그램이 포트 6379와 6380을 쓰고 있지 않아야 합니다.

먼저 주 서버만 띄웁니다. `--bind localhost`로 이 PC에서만 접속을 받습니다. 뒤에서 디스크 기록도 확인하려고 `--appendonly yes`로 쓰기 명령을 파일에 남깁니다. 내 PC의 터미널 A에서 Bash를 열고 실행합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
redis-server --bind localhost --port 6379 --appendonly yes
```

터미널 A에 [`Ready to accept connections`](https://github.com/redis/redis/blob/8.12.2/src/server.c#L8793)가 뜨면 서버를 켜 둡니다. 시작에 실패하면 다음 명령을 실행하지 않습니다.

Redis 3.0부터는 `SET` 뒤에 `WAIT`를 보내 복제 결과를 확인할 수 있습니다. `WAIT 1 1000`은 복제본 한 대의 답을 1,000밀리초(1초)까지 기다립니다.

같은 PC의 터미널 B에서 Bash를 열고 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)를 한 번만 실행합니다. 줄바꿈(`\n`)으로 세 명령을 구분해 같은 연결로 보냅니다. 아래는 [`SET`과 `GET`](https://redis.io/docs/latest/commands/get/), [`WAIT`](https://redis.io/docs/latest/commands/wait/)의 응답을 [JSON 형식](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L2229-L2298)으로 표시한 예시입니다.

```console
$ printf 'SET demo:show live\nWAIT 1 1000\nGET demo:show\n' | redis-cli --json
"OK"
0
"live"
```

첫 줄의 `"OK"`는 주 서버가 쓰기에 성공했다는 뜻입니다. [`min-replicas-to-write`의 기본값이 0](https://github.com/redis/redis/blob/8.12.2/redis.conf#L897-L917)이라서 복제본이 없어도 쓰기를 받습니다. 1 이상으로 올려도 주 서버는 복제본이 보통 1초마다 보내는 확인 응답을 마지막으로 받은 지 `min-replicas-max-lag`(기본 10초)가 넘지 않았는지만 봅니다. 그래서 이 설정은 쓰기가 복제본에 도달했다고 보장하지는 못하고, 쓰기를 잃을 수 있는 시간 범위만 줄입니다.

둘째 줄의 `0`은 1초 동안 답을 보낸 복제본 수입니다. 주 서버 자신은 세지 않습니다. 마지막 줄에는 `"live"`가 그대로 나옵니다. `WAIT`의 제한 시간이 지나도 앞선 쓰기는 취소되지 않습니다.

## 복제본은 어디까지 처리했는지 알립니다

주 서버는 복제본에 보낼 명령을 순서대로 이어 붙입니다. 이때 앞에서부터 바이트 단위로 센 위치를 복제 오프셋이라고 합니다. 복제본은 어디까지 처리했는지 이 숫자로 주 서버에 알립니다.

주 서버는 연결마다 마지막 쓰기가 끝나는 위치를 기억합니다. `WAIT`를 받으면 복제본이 알려 온 위치가 이 값과 같거나 더 큰지 봅니다. 이 조건을 만족하는 복제본이 이미 요청한 수만큼 있으면 곧바로 그 수를 돌려줍니다.

```seq
title: 복제본 한 대가 SET을 처리했지만 아직 위치를 알리지 않은 경우
actors: [앱, 주 서버, 복제본]
msgs:
  - { from: 앱, to: 주 서버, t: SET demo:show ended }
  - { from: 주 서버, to: 앱, t: OK }
  - { from: 주 서버, to: 복제본, t: 같은 SET }
  - { note: ended로 변경, at: 복제본 }
  - { from: 앱, to: 주 서버, t: WAIT 1 1000 }
  - { from: 주 서버, to: 복제본, t: 처리 위치 요청, tone: blue }
  - { from: 복제본, to: 주 서버, t: SET 끝까지 처리, d: 제한 시간 안에 응답, dash: true }
  - { from: 주 서버, to: 앱, t: "1", tone: green }
foot: 앱은 SET과 WAIT를 같은 연결로 보냈습니다.
```

그림에서 복제본은 주 서버가 처리 위치를 묻기 전에 이미 값을 바꿨습니다. 만약 답을 받기 전에 제한 시간이 끝나면 복제본에 `ended`가 있어도 `WAIT`의 결과는 `0`입니다.

> [!WARNING]
> 앱이 여러 연결을 돌려 쓴다면 `SET`과 `WAIT`가 끝날 때까지 같은 연결을 유지합니다. 새로 연결해서 `WAIT`를 보내면 끊어진 연결의 마지막 쓰기를 확인할 수 없습니다.

## 복제본을 붙이고 같은 명령으로 확인합니다

같은 PC의 터미널 C에서 Bash를 열고 복제본을 띄웁니다. [`getent ahostsv4`](https://man7.org/linux/man-pages/man1/getent.1.html)로 `localhost`의 IPv4 주소를 찾아 `ip`에 담습니다. `--bind localhost`처럼 주소에 콜론이 없으면 주 서버는 [IPv4 주소에서만 접속을 받습니다](https://github.com/redis/redis/blob/8.12.2/src/server.c#L2936-L2953). 복제본이 `localhost`로 접속하면 [IPv6 주소 `::1`을 먼저 고를 수 있어서](https://github.com/redis/redis/blob/8.12.2/src/anet.c#L382-L440) IPv4 주소를 직접 적습니다. `--replicaof` 뒤에는 주 서버의 주소와 포트를 적습니다.

```bash
work=$(mktemp -d) && cd "$work" &&
read -r ip _ < <(getent ahostsv4 localhost) &&
redis-server --bind localhost --port 6380 --replicaof "$ip" 6379 --appendonly yes
```

터미널 C에 [`MASTER <-> REPLICA sync: Finished with success`](https://github.com/redis/redis/blob/8.12.2/src/replication.c#L2790)가 뜰 때까지 기다립니다. 복제본에도 `live`가 생겼습니다.

터미널 B에서 방송을 종료하고 앞과 같은 조건으로 기다립니다. 마지막에는 `-p 6380`으로 복제본을 지정해 값을 읽습니다. 아래는 복제본 한 대가 제한 시간 안에 답한 예시입니다. [Redis 시험 코드](https://github.com/redis/redis/blob/8.12.2/tests/unit/wait.tcl#L35-L42)의 동작과 [공식 문서의 출력 형식](https://redis.io/docs/latest/develop/tools/cli/)을 따랐습니다.

```console
$ printf 'SET demo:show ended\nWAIT 1 1000\nGET demo:show\n' | redis-cli --json
"OK"
1
"ended"
$ redis-cli -p 6380 --json GET demo:show
"ended"
```

이번에는 둘째 줄이 `1`입니다. 주 서버와 복제본 양쪽에서 `ended`가 나옵니다. 앱에서 복제본 한 대의 확인이 필요하다면 `SET`이 성공하고 `WAIT`의 결과가 1 이상일 때 ‘종료’를 표시합니다.

## 디스크에 쓴 곳도 따로 셉니다

`WAIT`의 `1`만으로는 복제본이 디스크에 어디까지 썼는지 알 수 없습니다. [쓰기 명령을 파일에 남기는 기능(AOF)](/posts/redis-restart/)을 켠 복제본은 두 위치를 따로 알립니다. 하나는 명령을 처리한 위치이고 다른 하나는 파일을 디스크에 동기화한 위치입니다. Redis 7.2부터 쓸 수 있는 `WAITAOF`는 두 번째 위치를 확인합니다.

앞에서 두 서버 모두 AOF를 켜 뒀습니다. 이번에는 주 서버와 복제본 한 대가 모두 동기화를 마칠 때까지 기다립니다. 터미널 B에서 같은 값을 다시 쓰고 같은 연결로 `WAITAOF`를 보냅니다. 제한 시간은 2초(2 × 1,000밀리초)입니다. 아래는 [공식 문서의 반환 순서](https://redis.io/docs/latest/commands/waitaof/)와 [Redis 시험 코드의 결과](https://github.com/redis/redis/blob/8.12.2/tests/unit/wait.tcl#L361-L366)를 따른 JSON 출력 예시입니다.

```console
$ printf 'SET demo:show ended\nWAITAOF 1 1 2000\n' | redis-cli --json
"OK"
[1,1]
```

첫 번째 `1`은 주 서버가 동기화를 마쳤다는 뜻입니다. 두 번째 `1`은 같은 쓰기까지 동기화를 마쳤다고 답한 복제본 수입니다. 시간이 다 돼서 `[1,0]`이 돌아오면 주 서버만 확인한 셈입니다.

확인이 끝나면 터미널 C에서 복제본을, 이어서 터미널 A에서 주 서버를 [`Ctrl+C`로 종료합니다](https://redis.io/docs/latest/operate/oss_and_stack/reference/signals/).

## 답을 보낸 복제본이 주 서버가 될까

`WAIT`는 답한 복제본의 수만 알려 줍니다. 어느 복제본이 답했는지, 어느 서버가 다음 주 서버가 될지는 알 수 없습니다.

방송 서비스에 복제본이 두 대 있다고 해 봅니다. 복제본 A만 종료 명령을 처리했고 앱은 `WAIT 1 1000`에서 `1`을 받았습니다. 복제본 B에는 아직 `live`가 남아 있습니다. 이때 주 서버와 A가 함께 있는 전산실의 전원이 꺼집니다.

Redis에서 장애를 감지하고 새 주 서버를 고르는 프로그램이 Sentinel입니다. Sentinel이 장애 조치를 진행할 때 후보가 B뿐이라면 B가 주 서버가 됩니다. 둘 다 살아 있으면 Sentinel은 `replica-priority`가 같을 때 복제 오프셋이 더 큰 쪽을 고릅니다. [WAIT 문서](https://redis.io/docs/latest/commands/wait/)는 이것도 최선의 시도일 뿐이라고 적었습니다.

정전 전에 주 서버와 A가 디스크에 쓰기까지 마쳐서 `WAITAOF`가 `[1,1]`을 돌려줬어도 결과는 같습니다. B가 받은 마지막 값은 `live`입니다. 전기가 돌아와 이전 주 서버와 A가 [B의 복제본이 되면](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/#consistency-under-partitions) 두 서버의 값도 다시 `live`로 바뀝니다.
