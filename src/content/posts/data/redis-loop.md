---
title: "Redis는 명령을 하나씩 실행하는데 왜 빠를까"
description: "응모자 수를 확인하려고 명단 전체를 읽으면 다른 화면에서 ‘응모 중’이라는 짧은 문구까지 늦게 뜰 수 있습니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Redis는 요청이 들어온 연결을 골라 처리합니다. 메모리의 해시 테이블에서 키를 바로 찾으므로 짧은 문자열 값은 금방 돌려줍니다."
  - "Redis의 메인 스레드는 `SMEMBERS`로 큰 집합을 조회할 때 원소를 하나씩 응답에 담습니다. 그동안 같은 서버의 다른 연결에서 보낸 `GET`도 기다려야 합니다."
  - "집합에 원소가 몇 개 있는지만 궁금하면 `SCARD`를 씁니다."
tags: [Redis, 이벤트 루프, I/O 스레드, GET, SMEMBERS, SCARD]
needs: [latency-numbers]
next: [redis-encoding, redis-scan, redis-pipeline, redis-exec]
sources:
  - { t: "Redis 운영 문서, 느린 명령과 다른 요청의 대기 시간", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/" }
  - { t: "Redis 8.12.2 소스, 키를 찾는 과정", u: "https://github.com/redis/redis/blob/8.12.2/src/dict.c#L766-L802" }
  - { t: "Redis 8 출시 안내, Redis 6부터 지원한 I/O 스레드와 새 구현", u: "https://redis.io/blog/redis-8-ga/" }
  - { t: "Redis 8.12.2 소스, I/O 스레드와 메인 스레드가 연결을 주고받는 과정", u: "https://github.com/redis/redis/blob/8.12.2/src/iothread.c" }
  - { t: "Redis 8.12.2 소스, 집합의 크기를 읽는 SCARD와 원소를 꺼내는 SMEMBERS", u: "https://github.com/redis/redis/blob/8.12.2/src/t_set.c" }
---

이벤트 페이지를 열면 바로 ‘응모 중’이라는 문구가 뜹니다. 그런데 운영자가 관리 화면에서 응모자 수를 확인할 때마다 이 문구가 한참 뒤에 뜹니다. 두 화면은 같은 Redis 서버에 따로 연결해 서로 다른 값을 읽습니다.

## 인원수를 보려고 명단을 가져옵니다

Redis는 값에 이름을 붙여 저장합니다. 그 이름을 키라고 합니다. 여기서는 `demo:state`에 응모 상태를, `demo:entries`에 응모자 명단을 저장합니다.

같은 계정으로 두 번 응모해도 한 명으로 세려고 명단은 집합으로 만듭니다. 집합에는 같은 값이 한 번만 들어갑니다. 이 집합의 원소 하나가 응모자 한 명의 아이디입니다.

내 PC에서 기본 설정으로 실행 중인 테스트용 Redis 8.12.2를 씁니다. 이 서버에는 아직 데이터가 없습니다. 같은 PC의 터미널에서 [`redis-cli`](https://redis.io/docs/latest/develop/tools/cli/)로 Redis에 명령을 보냅니다. 아래는 Redis 공식 문서의 [문자열](https://redis.io/docs/latest/commands/get/)과 [집합](https://redis.io/docs/latest/develop/data-types/sets/) 출력 형식을 따른 예시입니다.

```console
$ redis-cli SET demo:state open NX
OK
$ redis-cli SADD demo:entries mina juno
(integer) 2
$ redis-cli GET demo:state
"open"
$ redis-cli SMEMBERS demo:entries
1) "mina"
2) "juno"
```

[`SET`](https://redis.io/docs/latest/commands/set/)에 `NX`를 붙이면 키가 없을 때만 값을 저장합니다. `SADD`는 집합에 새로 넣은 원소 수를 정수(`integer`)로 답합니다. `mina`와 `juno`를 넣었으니 2가 나옵니다.

마지막 두 명령의 답을 비교해 봅니다. 이벤트 페이지는 `GET`으로 `open`을 읽어 ‘응모 중’이라고 표시합니다. 관리 화면은 [`SMEMBERS`](https://redis.io/docs/latest/commands/smembers/)로 아이디를 전부 받아서 직접 셉니다. 아이디가 나오는 순서는 달라질 수 있습니다.

## 키가 많아도 처음부터 훑지 않습니다

Redis는 데이터를 [메모리에 두므로](/posts/latency-numbers/) 응모 상태를 디스크에서 읽어 올 필요가 없습니다. 메모리에서 `demo:state`를 찾을 때도 다른 키를 일일이 읽지 않습니다.

Redis는 키와 값을 해시 테이블이라는 표에 보관합니다. 키를 숫자로 바꿔서 표에서 찾아볼 칸을 정합니다. 이 숫자가 해시값입니다. 서로 다른 키가 같은 칸에 들어갈 수 있어 그 안에서 실제 키가 일치하는지 확인합니다.

## 요청이 온 연결부터 처리합니다

관리 화면과 이벤트 페이지가 둘 다 Redis에 연결돼 있습니다. 지금 요청을 보낸 쪽은 이벤트 페이지뿐입니다. 리눅스에서는 [`epoll`](/posts/epoll/)이 어느 연결에서 지금 데이터를 읽을 수 있는지 알려 줍니다. Redis는 준비된 연결을 처리하고 다시 알림을 기다립니다. 이 반복문이 이벤트 루프입니다.

프로그램 안에서 일을 실행하는 단위를 스레드라고 합니다. Redis에서는 메인 스레드가 `GET` 같은 명령을 실행합니다. 시간이 오래 걸리는 일부 작업은 [백그라운드 스레드](https://github.com/redis/redis/blob/8.12.2/redis.conf#L1423-L1425)가 맡습니다. 예를 들어 `UNLINK`로 지운 큰 값이 차지하던 메모리를 회수하거나, [파일 닫기와 AOF의 `fsync`](https://github.com/redis/redis/blob/8.12.2/src/bio.c#L1-L12) 같은 느린 디스크 작업을 처리합니다.

```cycle
title: Redis 8.12.2 기본 설정에서 이벤트 페이지만 요청을 보낸 경우
center: 메인 스레드의 이벤트 루프
steps:
  - 연결 선택 | 이벤트 페이지에서만 요청이 왔습니다
  - 요청 읽기 | GET demo:state
  - 키 찾기 | 해시값으로 고른 칸에서 demo:state를 확인합니다
  - 응답 준비 | 찾은 값 open을 응답에 담습니다
  - 응답 쓰기 | 이벤트 페이지 쪽 연결로 보냅니다
```

메인 스레드는 관리 화면이 다음 명령을 보낼 때까지 기다릴 필요가 없습니다. `open`처럼 짧은 값을 찾고 응답을 만드는 일도 금방 끝납니다. 그래서 명령을 하나씩 실행해도 짧은 시간에 여러 요청을 처리할 수 있습니다.

## 명단을 읽는 동안 응모 상태 조회도 밀립니다

이번에는 응모자가 많아진 뒤에 관리 화면을 열었습니다. `SMEMBERS`도 키를 찾는 데까지는 `GET`과 같습니다. 차이는 **키를 찾은 다음**에 납니다. 메인 스레드가 집합에서 아이디를 하나씩 꺼내 응답에 담습니다.

```seq
title: 같은 Redis에서 큰 집합을 읽는 도중에 GET이 도착하면
actors: [관리 화면, Redis, 이벤트 페이지]
msgs:
  - { from: 관리 화면, to: Redis, t: SMEMBERS demo:entries }
  - { note: 명단을 읽기 시작, at: Redis, tone: blue }
  - { from: 이벤트 페이지, to: Redis, t: GET demo:state }
  - { gap: GET은 대기 중, tone: orange }
  - { note: 명단 전체를 응답에 담음, at: Redis }
  - { note: GET 실행, at: Redis, tone: green }
  - { from: Redis, to: 이벤트 페이지, t: open, dash: true, tone: green }
foot: 명령 실행 순서를 보려고 관리 화면으로 명단을 보내는 과정은 생략했습니다.
```

이벤트 페이지에서 잰 응답 시간에는 **`GET`이 실행되기 전까지 기다린 시간**도 들어갑니다. 그사이에 이벤트 페이지를 여러 사람이 열면 각자 보낸 `GET`이 함께 밀립니다.

Redis는 명단을 응답에 다 담으면 `GET`을 실행할 수 있습니다. 관리 화면이 명단을 다 받을 때까지 기다릴 필요는 없습니다. Redis는 응답을 한 번에 다 보내기 어려우면 [남은 부분을 나중에 보냅니다](https://github.com/redis/redis/blob/8.12.2/src/networking.c#L3118-L3125).

내 서버에서도 이런 명령이 있었는지 확인할 수 있습니다. 실행에 [10,000마이크로초(10밀리초)](https://github.com/redis/redis/blob/8.12.2/redis.conf#L2160-L2163)보다 오래 걸린 명령은 기본 설정에서 [느린 명령 기록](https://redis.io/docs/latest/commands/slowlog-get/)에 남습니다. 관리자 권한이 있는 계정으로 최근 기록 다섯 개를 읽습니다.

```bash
redis-cli SLOWLOG GET 5
```

항목마다 번호, 실행 시각, 실행 시간(마이크로초), 명령과 인자, 클라이언트 주소, 클라이언트 이름 순서로 나옵니다. 인자 칸에 `SMEMBERS`와 `demo:entries`가 보이면 그 명령이 실행되는 동안 다른 요청이 기다렸다는 뜻입니다. 이 시간에는 응답을 보내는 시간이 빠져 있습니다.

## I/O 스레드를 늘리면 달라질까

소켓은 두 프로그램이 데이터를 주고받는 연결의 한쪽 끝입니다. Redis 6.0부터는 소켓에서 요청을 읽고 응답을 쓰는 입출력(I/O)을 별도 스레드에 맡길 수 있습니다.

Redis 8.0부터는 I/O 스레드마다 이벤트 루프가 있습니다. 각 스레드는 맡은 연결에서 요청을 읽으면 명령(`GET`)과 키(`demo:state`)를 구분해 메인 스레드에 넘깁니다. 메인 스레드가 응답을 만들면 I/O 스레드가 소켓에 씁니다.

Redis 8.12.2의 [기본 설정](https://github.com/redis/redis/blob/8.12.2/redis.conf#L1434-L1449)은 `io-threads 1`입니다. 이때는 메인 스레드가 입출력도 맡습니다. 이 값을 늘리면 메인 스레드가 명단을 읽는 동안 I/O 스레드가 `GET` 요청을 미리 읽어 둘 수 있습니다. 그래도 두 명령을 실행하는 메인 스레드는 하나입니다.

## 인원수만 필요하면 숫자만 받습니다

관리 화면에서 `SMEMBERS`를 쓰던 자리에 `SCARD`를 넣습니다. `SCARD`는 집합의 크기를 읽으므로 아이디를 하나씩 꺼낼 필요가 없습니다.

같은 PC의 터미널에서 앞서 저장한 값으로 두 화면의 조회 결과를 다시 확인합니다. 아래는 Redis 공식 문서의 [`GET`](https://redis.io/docs/latest/commands/get/)과 [`SCARD`](https://redis.io/docs/latest/commands/scard/) 출력 형식을 따른 예시입니다.

```console
$ redis-cli GET demo:state
"open"
$ redis-cli SCARD demo:entries
(integer) 2
```

응모 상태는 그대로 `open`입니다. 관리 화면에 표시할 인원수도 두 명으로 같습니다. 이제 응모자가 늘어도 Redis가 관리 화면에 보낼 답은 정수 하나입니다.
