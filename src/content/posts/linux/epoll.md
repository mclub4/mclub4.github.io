---
title: "연결 1만 개를 스레드 하나로 지켜보는 법"
description: "소켓 1만 개 중 하나에만 ABC를 보내고 A만 읽으면 epoll은 남은 BC를 다시 알려 줄까요?"
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "epoll로 읽을 준비가 된 소켓만 골라 받을 수 있어 스레드 하나로 여러 연결을 기다릴 수 있습니다."
  - "기본값인 LT에서는 읽을 데이터가 남아 있으면 다시 알려 줍니다."
  - "ET에서는 다음 알림이 오지 않을 수 있으니 논블로킹 소켓에서 EAGAIN이 나올 때까지 읽습니다."
tags: [epoll, 소켓, 이벤트 루프, EPOLLET, EAGAIN]
needs: [everything-is-a-file]
next: [red-black-tree, accept-queue, slowloris]
sources:
  - { t: "Linux 매뉴얼: epoll(7)", u: "https://man7.org/linux/man-pages/man7/epoll.7.html" }
  - { t: "리눅스 커널 소스: fs/eventpoll.c", u: "https://github.com/torvalds/linux/blob/master/fs/eventpoll.c" }
  - { t: "nginx 개발 가이드: 이벤트 처리", u: "https://nginx.org/en/docs/dev/development_guide.html#events" }
  - { t: "Redis 소스: ae_epoll.c", u: "https://github.com/redis/redis/blob/8.0/src/ae_epoll.c" }
  - { t: "libuv 설계 문서: 이벤트 루프", u: "https://docs.libuv.org/en/v1.x/design.html" }
---

채팅방에 1만 명이 들어와 있습니다. 다들 대화를 읽고만 있다가 한 사람이 글을 보냅니다. 서버는 1만 명 가운데 누가 글을 보냈는지 어떻게 알까요?

사람마다 스레드를 하나씩 두면 간단합니다. 스레드는 프로그램 안에서 독립적으로 일을 실행하는 단위입니다. 각 스레드는 자기가 맡은 한 사람의 글만 기다리면 됩니다.

그러면 글 한 건을 받으려고 스레드 1만 개를 둬야 합니다. 잠든 스레드는 CPU를 쓰지 않지만 저마다 스택을 차지합니다. 스택은 함수가 쓰는 변수나 함수가 끝나면 돌아갈 위치를 담아 두는 메모리입니다. 기다리는 일만 스레드 하나에 맡기면 어떨까요?

## 소켓 1만 개 중 하나에만 ABC를 보냅니다

소켓은 프로그램이 데이터를 주고받는 통로의 한쪽 끝입니다. 파이썬의 `socketpair()`를 부르면 서로 연결된 소켓 두 개가 생깁니다. 한쪽에 쓰면 다른 쪽에서 읽을 수 있습니다.

리눅스에는 여러 소켓을 한꺼번에 지켜보는 `epoll`이 있습니다. 소켓을 1만 쌍 만들고 각 쌍에서 읽을 쪽만 `epoll`에 등록합니다. `EPOLLIN`은 읽을 준비가 되면 알려 달라는 뜻입니다. 알림을 받는 방식은 LT와 ET 두 가지입니다. 둘 다 `ABC`를 한 번에 보내고 일부러 `A`만 먼저 읽어 봅니다.

아래 코드를 `demo.py`로 저장합니다. 이 예제는 보내는 쪽까지 합쳐 소켓을 2만 개 엽니다. `Too many open files`가 나오면 `10_000`을 `10`으로 줄여도 차이를 볼 수 있습니다.

```python
import os
import select
import socket

pairs = [socket.socketpair() for _ in range(10_000)]
for mode, flag in [("LT", 0), ("ET", select.EPOLLET)]:
    with select.epoll() as ep:
        for reader, _ in pairs:
            reader.setblocking(False)
            ep.register(reader, select.EPOLLIN | flag)

        sender = pairs[0][1]
        os.write(sender.fileno(), b"ABC")
        events = ep.poll(0)
        fd, _ = events[0]
        print(mode, "첫 조회", len(events), os.read(fd, 1))
        print(mode, "두 번째 조회", len(ep.poll(0)), os.read(fd, 2))
```

```console
$ python3 demo.py
LT 첫 조회 1 b'A'
LT 두 번째 조회 1 b'BC'
ET 첫 조회 1 b'A'
ET 두 번째 조회 0 b'BC'
```

`ep.poll(0)`에서 0은 기다리지 말고 바로 결과를 달라는 뜻입니다. 출력에서 숫자는 알림 개수이고 그 옆은 소켓에서 읽은 내용입니다. 첫 조회 때는 두 방식 모두 알림을 하나씩 받았습니다.

눈에 띄는 곳은 **마지막 줄의 0**입니다. 알림이 하나도 없는데 `BC`가 읽혔습니다. 어떻게 된 걸까요?

## 기다릴 때마다 목록을 넘겨야 할까

리눅스에서 메모리나 파일 같은 자원을 관리하는 부분을 커널이라고 합니다. 프로그램이 파일이나 소켓을 열면 커널이 번호를 붙입니다. 이 번호를 파일 디스크립터(fd)라고 합니다. 위 코드에서 `fileno()`가 돌려주는 값입니다.

`select`와 `poll`도 스레드 하나로 여러 소켓을 기다릴 수 있습니다. 두 함수 모두 부를 때마다 지켜볼 소켓 목록을 커널에 넘겨야 합니다. `select`를 쓸 때는 소켓 번호에 해당하는 비트를 1로 표시합니다. `poll`을 쓸 때는 배열에 번호를 하나씩 적습니다. 커널은 그 목록을 훑어 읽을 수 있는 소켓을 찾습니다.

가령 `poll`에 소켓 1만 개를 넘기면 커널은 글이 한 건만 와도 1만 개를 살핍니다. 그 글을 읽고 다음 글을 기다릴 때도 똑같은 목록을 넘깁니다.

```compare
title: 5번 소켓의 글을 다 읽고 8번 소켓에 글이 오면
panels:
  - t: poll
    steps:
      - 처음에 | 3, 5, 8번을 배열에 적습니다
      - 첫 번째 대기 | 배열을 넘기면 5번에 표시가 붙습니다
      - 두 번째 대기 | 배열을 다시 넘기면 8번에 표시가 붙습니다
  - t: epoll
    tone: blue
    steps:
      - 처음에 | 3, 5, 8번을 커널에 등록합니다
      - 첫 번째 대기 | 5번 알림을 받습니다
      - 두 번째 대기 | 8번 알림을 받습니다
```

`epoll`은 등록과 대기를 나눕니다. 파이썬의 `ep.register()`는 `epoll_ctl`을 불러 소켓을 커널에 등록합니다. `ep.poll()`이 부르는 함수는 `epoll_wait`입니다. 이때는 소켓 목록을 다시 넘기지 않습니다. 준비된 소켓이 없으면 알림이 오거나 정한 시간이 다 지날 때까지 기다립니다.

## 커널은 목록을 두 개 둡니다

**관심 목록**에는 등록한 소켓을 모두 보관합니다. 커널 소스에서 `rbr`이 이 목록입니다. 소켓을 추가하거나 빼려면 먼저 같은 항목이 있는지 찾아야 합니다. 이때 빨리 찾을 수 있도록 red-black tree를 씁니다. 가지가 한쪽으로 쏠리지 않게 스스로 균형을 잡는 이진 탐색 트리입니다.

**준비 목록**은 소스에서 `rdllist`로 나옵니다. 소켓에 글이 도착하면 커널은 관심 목록에 있는 그 항목을 준비 목록에도 넣습니다. 이 목록은 앞뒤 항목을 서로 잇는 연결 리스트입니다. 새로 준비된 항목을 맨 뒤에 붙이기 쉽습니다.

`epoll_wait`는 준비 목록에 오른 소켓에서 여전히 읽을 수 있는지 확인합니다. 위 예제의 첫 조회 때는 나머지 9,999개를 살펴볼 일이 없습니다. 이때 파이썬이 돌려주는 값은 소켓 번호와 알림의 종류입니다. 글은 프로그램이 `os.read()`로 직접 읽습니다.

## A만 읽고 다시 기다리면 어떻게 될까

기본값인 LT(level-triggered)는 **지금 읽을 수 있는지**를 봅니다. 커널은 알림을 건넨 뒤에도 그 항목을 준비 목록 끝에 다시 붙입니다. 다음에 확인할 때 `BC`가 남아 있으니 한 번 더 알려 줍니다.

`EPOLLET`을 켜면 ET(edge-triggered)로 바뀝니다. 이때는 새 데이터가 도착하는 등 상태에 변화가 생기면 알려 줍니다. 먼저 온 글을 덜 읽었다는 이유만으로 다시 알려 주지는 않습니다.

예제의 마지막 줄을 다시 보세요. 알림이 0개여도 첫 조회 때 받은 `fd`로 한 번 더 읽습니다. 그래서 `BC`가 나왔습니다. 만약 다음 알림이 와야만 읽도록 짰다면 어떨까요? 보낸 사람은 답을 기다리고 서버는 새 글을 기다리느라 둘 다 멈춰 버릴 수 있습니다.

## 어디까지 읽어야 할까

`reader.setblocking(False)`는 소켓을 논블로킹 모드로 바꿉니다. 읽을 데이터가 없을 때 기다리지 않고 바로 돌아오는 모드입니다. ET에서는 알림을 받으면 이 소켓에서 계속 읽습니다.

예제에서 `A`를 읽은 뒤 `B`, `C`까지 읽었다고 해 보겠습니다. 여기서 **한 번 더 읽으면** `EAGAIN`이 나옵니다. 지금은 더 읽을 게 없다는 뜻입니다. 파이썬에서는 이때 `BlockingIOError`가 납니다. 이제 다음 알림을 기다려도 됩니다.

`EPOLLIN`만 보고는 몇 바이트가 남았는지 알 수 없습니다. 앞의 코드에서 마지막 `print` 한 줄을 다음 반복문으로 바꿔 보세요. `while True:`가 원래 `print`와 같은 위치에서 시작하도록 들여씁니다. 한 바이트씩 읽다가 `B`와 `C` 다음에 `BlockingIOError`가 나면 반복문을 빠져나옵니다.

```python
while True:
    try:
        data = os.read(fd, 1)
    except BlockingIOError:
        break
    if not data:
        break
    print(data)
```

> [!WARNING]
> 위 예제에서 한 바이트를 요청했는데 빈 값 `b''`가 오면 뜻이 다릅니다. 상대가 보내기를 끝냈고 남은 데이터도 다 읽었습니다. 여기서 `EAGAIN`을 기다리며 계속 읽으면 빈 값만 거듭 받습니다.

## nginx와 Redis는 어느 쪽을 쓸까

준비된 소켓을 받아 처리하고 다시 기다리는 반복문을 이벤트 루프라고 합니다.

리눅스에서 nginx는 보통 `epoll_wait`로 알림을 기다립니다. 요청을 처리하는 워커 프로세스는 클라이언트와 연결된 소켓을 ET로 다룹니다. 반면 Redis의 소켓 등록 코드(`ae_epoll.c`)에는 `EPOLLET`이 없습니다. 기본값인 LT를 씁니다.

Node.js는 소켓 입출력을 libuv라는 라이브러리에 맡깁니다. libuv도 리눅스에서는 `epoll`로 소켓을 지켜봅니다.

여기서 스레드 하나로 1만 개를 지켜본다는 말과 1만 건을 동시에 처리한다는 말은 다릅니다. 이벤트 루프가 글 한 건을 처리하느라 바쁘면 다른 사람의 글도 밀립니다. 그래서 오래 걸리는 계산은 잘게 나누거나 다른 스레드에 맡깁니다.

## 로그 파일도 등록할 수 있을까

디스크에 저장한 일반 파일을 `epoll`에 등록하면 [`EPERM`](https://man7.org/linux/man-pages/man2/epoll_ctl.2.html)이 납니다. 파일을 읽을 권한이 있어도 마찬가지입니다.

파일을 읽는 작업 자체를 커널에 맡기고 싶다면 [`io_uring`](https://man7.org/linux/man-pages/man7/io_uring.7.html)을 쓸 수 있습니다. 프로그램은 읽을 위치와 크기를 적어 요청 목록에 넣습니다. 커널이 읽기를 마치면 프로그램은 완료 목록에서 실제로 몇 바이트를 읽었는지 확인합니다.
