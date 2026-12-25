---
title: "Redis 조회 세 건을 한꺼번에 보내면 왜 빨라질까"
description: "상품 세 개의 색상을 조회하는 파이썬 코드에서 한 줄의 들여쓰기를 바꾸면 Redis의 답을 기다리는 횟수가 달라집니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "조회할 키 세 개를 미리 알면 파이프라인을 써서 같은 연결로 `GET` 세 개를 연달아 보낼 수 있습니다."
  - "요청과 응답이 짧으면 명령마다 답을 기다릴 때보다 네트워크를 두 번 왕복할 만큼 시간을 아낄 수 있습니다."
  - "Redis는 미처 보내지 못한 답을 메모리에 보관하므로 응답이 크면 묶음을 작게 나눕니다."
tags: [Redis, 파이프라인, pipelining, redis-py, RTT, GET]
needs: [redis-loop, latency-numbers]
next: [redis-exec]
sources:
  - { t: "Redis 공식 문서, 파이프라인의 왕복 시간과 메모리 비용", u: "https://redis.io/docs/latest/develop/using-commands/pipelining/" }
  - { t: "Redis 공식 문서, 명령 처리 순서와 연결별 출력 버퍼", u: "https://redis.io/docs/latest/develop/reference/clients/" }
  - { t: "Redis 공식 문서, 파이썬에서 파이프라인을 만들고 결과 받기", u: "https://redis.io/docs/latest/develop/clients/redis-py/transpipe/" }
  - { t: "redis-py 8.2.1 소스, 명령을 모아 보내고 응답을 읽는 과정", u: "https://github.com/redis/redis-py/blob/v8.2.1/redis/client.py#L2304-L2321" }
  - { t: "redis-py 8.2.1 소스, 키가 없을 때 get의 반환값", u: "https://github.com/redis/redis-py/blob/v8.2.1/redis/commands/core.py#L3445-L3451" }
---

쇼핑몰 첫 화면에 추천 상품으로 모자, 가방, 컵이 나옵니다. 앱 서버는 상품 사진 아래에 표시할 색상을 Redis에서 읽어 옵니다. 세 상품을 이미 골라 뒀는데도 모자 색상을 받아야 가방 색상을 묻고, 가방 색상을 받아야 컵 색상을 묻습니다.

## 답을 기다리는 줄을 반복문 밖으로 옮깁니다

모자가 빨강이든 파랑이든 다음에 보낼 명령은 `GET demo:bag`입니다. 가방 색상을 읽는 이 명령은 지금 보내도 됩니다. 이렇게 같은 연결에서 앞선 답을 기다리지 않고 명령을 연달아 보내는 방식을 **파이프라이닝**이라고 합니다.

내 PC의 터미널 A에서 Bash를 열고 빈 작업 폴더에서 테스트용 Redis 8.12.2를 띄웁니다. `--bind localhost`로 이 PC에서만 접속을 받습니다. 포트 6379를 이미 다른 Redis가 쓰고 있으면 시작에 실패하므로 실습을 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
redis-server --bind localhost --port 6379
```

[`Ready to accept connections`](https://github.com/redis/redis/blob/8.12.2/src/server.c#L8793)가 뜨면 서버를 켜 둡니다. 데이터가 없는 상태에서 시작합니다. 파이썬 [3.11 이상](https://github.com/redis/redis-py/blob/v8.2.1/pyproject.toml#L11)과 가상 환경을 만들 때 쓰는 `venv`가 필요합니다. 같은 PC의 터미널 B에서 Bash를 열고 빈 폴더를 만든 뒤 Redis 접속용 라이브러리인 [redis-py](https://pypi.org/project/redis/8.2.1/)를 설치합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
python3 -m venv .venv &&
.venv/bin/python -m pip install redis==8.2.1
```

모자와 컵에만 색상을 등록합니다. [`MSETNX`](https://redis.io/docs/latest/commands/msetnx/)는 지정한 키가 하나라도 이미 있으면 아무 값도 쓰지 않습니다. [`decode_responses=True`](https://redis.io/docs/latest/develop/clients/redis-py/)로 색상을 문자열로 받습니다. 주소를 적지 않은 `redis.Redis()`는 [`localhost`의 6379번 포트, 0번 데이터베이스](https://github.com/redis/redis-py/blob/v8.2.1/redis/client.py#L329-L333)에 접속합니다.

`pipe.get(key)`는 값을 읽어 올 `GET` 명령을 파이프라인에 담습니다. `pipe.execute()`를 호출해야 그동안 담은 명령을 보내고 답을 받습니다. 같은 PC의 작업 폴더에서 다음 내용을 `page.py`로 저장합니다.

```bash
cat > page.py <<'PY'
import redis

r = redis.Redis(decode_responses=True)
r.msetnx({"demo:hat": "빨강", "demo:cup": "파랑"})
keys = ["demo:hat", "demo:bag", "demo:cup"]

print("한 건씩")
pipe = r.pipeline(transaction=False)
for key in keys:
    pipe.get(key)
    print(pipe.execute())

print("한꺼번에")
pipe = r.pipeline(transaction=False)
for key in keys:
    pipe.get(key)
print(pipe.execute())
PY
```

위쪽 코드에서는 `print(pipe.execute())`가 반복문 안에 있습니다. 조회 한 건을 담을 때마다 바로 보냅니다. 아래쪽에서는 이 줄을 반복문 밖으로 꺼내 세 건을 다 담은 뒤에 보냅니다.

같은 PC의 작업 폴더에서 두 방식의 결과를 한 번에 확인합니다. 아래 출력 예시는 [공식 문서의 출력 형식](https://redis.io/docs/latest/develop/clients/redis-py/transpipe/)을 따릅니다. [키가 없을 때의 동작](https://github.com/redis/redis-py/blob/v8.2.1/redis/commands/core.py#L3445-L3451)도 확인할 수 있습니다.

```console
$ .venv/bin/python page.py
한 건씩
['빨강']
[None]
['파랑']
한꺼번에
['빨강', None, '파랑']
```

대괄호 한 쌍이 `execute()` 한 번의 결과입니다. 위에는 한 건짜리 결과가 세 줄, 아래에는 세 건짜리 결과가 한 줄입니다.

가방 색상은 등록하지 않았습니다. 한꺼번에 받아도 두 번째 자리에는 키가 없다는 뜻의 `None`이 남습니다. 덕분에 세 번째 답인 ‘파랑’을 컵에 붙일 수 있습니다.

실습이 끝나면 터미널 B에서 `redis-cli DEL demo:hat demo:cup`으로 두 키를 지우고, 터미널 A에서 `Ctrl+C`로 Redis를 끕니다. 두 터미널에서 `rm -r -- "$work"`로 작업 폴더도 지웁니다.

## 가방 색상을 묻는 시점이 달라집니다

위 출력으로는 시간이 얼마나 줄었는지 알 수 없습니다. 두 방식에서 앱 서버가 언제 두 번째 명령을 보내는지 비교해 봅니다.

```seq
title: 키 세 개를 미리 알 때 같은 연결로 색상 조회하기
actors: [앱 서버, Redis]
msgs:
  - { gap: 반복문 안에서 매번 실행 }
  - { from: 앱 서버, to: Redis, t: 모자 색상 조회 }
  - { from: Redis, to: 앱 서버, t: 빨강, dash: true }
  - { from: 앱 서버, to: Redis, t: 가방 색상 조회, tone: orange }
  - { from: Redis, to: 앱 서버, t: 키 없음, dash: true }
  - { from: 앱 서버, to: Redis, t: 컵 색상 조회 }
  - { from: Redis, to: 앱 서버, t: 파랑, dash: true }
  - { gap: 반복문 밖에서 한 번 실행 }
  - { from: 앱 서버, to: Redis, t: 모자 색상 조회 }
  - { from: 앱 서버, to: Redis, t: 가방 색상 조회, tone: green }
  - { from: 앱 서버, to: Redis, t: 컵 색상 조회 }
  - { from: Redis, to: 앱 서버, t: 빨강, dash: true }
  - { from: Redis, to: 앱 서버, t: 키 없음, dash: true }
  - { from: Redis, to: 앱 서버, t: 파랑, dash: true }
foot: 요청과 응답이 짧은 경우입니다. 화살표 하나는 명령 하나 또는 그 답입니다.
```

요청이 Redis까지 갔다가 답이 돌아오는 데 걸리는 네트워크 시간을 [왕복 시간(RTT)](/posts/latency-numbers/)이라고 합니다. 이미 연결을 맺고 색상도 저장한 상태에서 조회에 드는 시간만 따져 봅니다.

그림 위쪽에서는 한 건씩 답을 기다립니다. 모자 색상이 돌아와야 가방을, 가방 색상이 없다는 답을 받아야 컵을 조회합니다. 네트워크를 오가는 데만 `3 × RTT`가 걸립니다.

아래쪽에서는 모자 색상이 돌아오기 전에 가방과 컵 조회가 이미 출발했습니다. 요청과 응답이 짧으면 세 건을 주고받는 데 드는 네트워크 지연은 약 1 RTT입니다. **두 번의 왕복 시간**을 아낀 셈입니다.

두 경우 모두 [Redis는 `GET`을 하나씩 실행합니다](/posts/redis-loop/). 세 키를 찾고 답을 만드는 시간은 여전히 듭니다. 그래서 상품 목록이 뜨는 시간이 꼭 3분의 1로 줄지는 않습니다.

예시의 `transaction=False`는 `redis-py`가 기본으로 쓰는 트랜잭션을 끕니다. 트랜잭션을 쓰면 묶음 안의 명령 사이에 다른 연결의 명령이 끼어들지 못합니다. 예시에서는 답을 순서대로 받아도 세 상품의 색상을 같은 시점에 읽었다고 보장할 수는 없습니다.

## 추천 상품 목록도 Redis에서 읽는다면

이번에는 앱 서버가 Redis에 오늘의 추천 상품 목록부터 요청합니다. 목록을 받기 전에는 컵이 들어 있을지조차 모릅니다. 아직 `GET demo:cup`을 보낼지 정할 수 없습니다.

이렇게 **앞선 답을 받아야 다음 명령을 만들 수 있는 곳**에서 묶음을 나눕니다. 목록에 모자, 가방, 컵이 있으면 그때 색상 조회 세 개를 한꺼번에 보냅니다.

하나씩 답을 기다리면 목록 한 번에 색상 세 번을 더해 네 번 왕복합니다. 색상 조회를 묶으면 목록을 받을 때 한 번, 색상을 받을 때 한 번으로 줄어듭니다.

## 한 번에 몇 개까지 담을까

Redis는 연결마다 아직 보내지 못한 답을 메모리에 담아 둡니다. 이 공간을 출력 버퍼라고 합니다. Redis가 답을 만들어 내는 속도보다 앱 서버로 보내는 속도가 느리면 출력 버퍼가 커집니다. 일반 연결의 출력 버퍼에는 [기본 크기 제한이 없습니다](https://github.com/redis/redis/blob/8.12.2/redis.conf#L2550-L2566)(`client-output-buffer-limit normal 0 0 0`).

[파이프라인 문서](https://redis.io/docs/latest/develop/using-commands/pipelining/)는 예로 명령 1만 개를 보내고 답을 다 읽은 뒤 다음 1만 개를 보내라고 합니다. 속도는 거의 같고, 추가로 쓰는 메모리는 1만 개의 답을 담을 만큼으로 줄어듭니다.

> [!WARNING]
> 상품 수가 같아도 색상 한 단어 대신 상세 설명까지 가져오면 답이 훨씬 커질 수 있습니다. 한 번에 담을 명령 수를 정할 때는 답의 크기도 함께 봅니다.

상품 목록 여러 페이지를 미리 만든다면 한 페이지씩 나눠 봅니다. 첫 페이지의 색상을 다 받은 뒤에 다음 페이지에 쓸 색상을 요청합니다. 한 번에 전부 보낼 때보다 왕복은 늘지만, 두 페이지의 답이 Redis에 한꺼번에 쌓일 일은 없습니다.
