---
title: "연결 1만 개를 스레드 하나로 지켜보는 법"
description: "소켓 1만 개 중 하나에만 ABC를 보내고 A만 읽으면 epoll은 남은 BC를 다시 알려 줄까요?"
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "epoll로 읽을 준비가 된 소켓만 골라 받을 수 있어 스레드 하나로 여러 연결을 기다릴 수 있습니다."
  - "읽을 데이터가 남으면 기본값인 LT에서는 다시 알려 주지만 ET에서는 다음 알림이 오지 않을 수 있습니다."
  - "ET에서는 논블로킹 소켓을 돌아가며 읽고, EAGAIN이 나오면 그 소켓의 다음 알림을 기다립니다."
tags: [epoll, 소켓, 이벤트 루프, EPOLLET, EAGAIN]
needs: [everything-is-a-file]
next: [red-black-tree, accept-queue, slowloris]
sources:
  - { t: "Linux 매뉴얼: epoll(7)", u: "https://man7.org/linux/man-pages/man7/epoll.7.html" }
  - { t: "Linux 매뉴얼: epoll_ctl(2)", u: "https://man7.org/linux/man-pages/man2/epoll_ctl.2.html" }
  - { t: "리눅스 6.12 소스: fs/eventpoll.c", u: "https://raw.githubusercontent.com/torvalds/linux/v6.12/fs/eventpoll.c" }
  - { t: "CPython 3.13 소스: epoll 등록과 대기", u: "https://raw.githubusercontent.com/python/cpython/v3.13.18/Modules/selectmodule.c" }
  - { t: "파이썬 문서: 소켓", u: "https://docs.python.org/3.13/library/socket.html" }
---

채팅방에 1만 명이 들어와 있습니다. 다들 대화를 읽고만 있다가 한 사람이 글을 보냅니다. 서버는 1만 명 가운데 누가 글을 보냈는지 어떻게 알까요?

사람마다 스레드를 하나씩 두면 간단합니다. 스레드는 프로그램 안에서 독립적으로 일을 실행하는 단위입니다. 각 스레드는 자기가 맡은 한 사람의 글만 기다리면 됩니다.

그러면 글 한 건을 받으려고 스레드 1만 개를 둬야 합니다. 잠든 스레드도 저마다 스택을 차지합니다. 스택은 함수가 쓰는 변수나 함수가 끝나면 돌아갈 위치를 담아 두는 메모리입니다. 기다리는 일만 스레드 하나에 맡겨 봅니다.

## 소켓 1만 개 중 하나에만 ABC를 보냅니다

소켓은 프로그램이 데이터를 주고받는 통로의 한쪽 끝입니다. 프로그램은 [파일 디스크립터(fd)](/posts/everything-is-a-file/)라는 번호로 소켓을 구별합니다. 파이썬의 `socketpair()`를 부르면 서로 연결된 소켓 두 개가 생깁니다. 한쪽에 쓰면 다른 쪽에서 읽을 수 있습니다.

리눅스에는 여러 소켓을 한꺼번에 지켜보는 `epoll`이 있습니다. 소켓을 1만 쌍 만들고 각 쌍에서 읽을 쪽만 `epoll`에 등록합니다. `EPOLLIN`은 읽을 준비가 되면 알려 달라는 뜻입니다. 알림을 받는 방식은 LT와 ET 두 가지입니다. 둘 다 `ABC`를 한 번에 보내고 일부러 `A`만 먼저 읽어 봅니다.

파이썬 3이 설치된 리눅스 시험 서버에서 Bash를 엽니다. 빈 작업 폴더를 만들고 그 안으로 이동합니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `demo.py`로 저장합니다. 보내는 쪽까지 합쳐 소켓만 2만 개를 엽니다. 흔한 기본 한도인 1,024개로는 부족하므로 먼저 같은 셸에서 `ulimit -n`으로 파일 디스크립터 한도를 봅니다. 20100보다 작으면 `ulimit -Sn 20100`으로 이 셸의 soft 한도만 올립니다. hard 한도(`ulimit -Hn`)보다 커서 실패하면 `10_000`을 `10`으로 줄입니다. 10쌍으로도 같은 차이를 볼 수 있습니다.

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
        sender.sendall(b"ABC")
        events = ep.poll(0)
        fd, _ = events[0]
        print(mode, "첫 조회", len(events), os.read(fd, 1))
        print(mode, "두 번째 조회", len(ep.poll(0)), os.read(fd, 2))
```

시험 서버의 작업 폴더에서 실행합니다. 아래는 [`epoll(7)`](https://man7.org/linux/man-pages/man7/epoll.7.html)의 LT·ET 설명과 [파이썬 `os.read()` 문서](https://docs.python.org/3.13/library/os.html#os.read)를 바탕으로 작성한 출력 예시입니다.

```console
$ python3 demo.py
LT 첫 조회 1 b'A'
LT 두 번째 조회 1 b'BC'
ET 첫 조회 1 b'A'
ET 두 번째 조회 0 b'BC'
```

`ep.poll(0)`에서 0은 기다리지 말고 바로 결과를 달라는 뜻입니다. 출력에서 숫자는 알림 개수이고 그 옆은 소켓에서 읽은 내용입니다. 한 곳에만 보냈으니 첫 조회 때는 두 방식 모두 알림이 하나입니다.

눈에 띄는 곳은 **마지막 줄의 0**입니다. 알림이 하나도 없는데 `BC`가 읽혔습니다.

## 기다릴 때마다 목록을 넘겨야 할까

`epoll`은 지켜볼 소켓 목록을 리눅스 커널에 보관합니다. 위 코드에서 `ep.register()`는 `epoll_ctl()`을 불러 소켓을 등록합니다. CPython 3.13에서 `ep.poll()`이 부르는 함수는 `epoll_wait()`입니다. 이때는 소켓 목록을 다시 넘기지 않습니다.

리눅스의 `poll()`은 이름이 비슷하지만 별개의 함수입니다. `poll()`과 `select()`도 스레드 하나로 여러 소켓을 기다릴 수 있습니다. 두 함수 모두 부를 때마다 지켜볼 소켓 목록을 커널에 넘겨야 합니다. `select()`를 쓸 때는 소켓 번호에 해당하는 비트를 1로 표시합니다. `poll()`을 쓸 때는 배열에 번호를 하나씩 적습니다. 커널은 그 목록을 훑어 읽을 수 있는 소켓을 찾습니다.

가령 `poll()`에 소켓 1만 개를 넘기면 커널은 글이 한 건만 와도 1만 개를 살핍니다. 그 글을 읽고 다음 글을 기다릴 때도 똑같은 목록을 넘깁니다.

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

## 커널은 목록을 두 개 둡니다

커널은 등록한 소켓을 모두 **관심 목록**에 보관합니다. 리눅스 6.12 커널 소스에서는 이 목록을 `rbr`이라고 부릅니다. 소켓을 추가하거나 뺄 때는 먼저 그 소켓이 목록에 있는지 확인합니다. 이때 빨리 찾을 수 있도록 [red-black tree](/posts/red-black-tree/)를 씁니다. 가지가 한쪽으로 쏠리지 않게 스스로 균형을 잡는 이진 탐색 트리입니다.

**준비 목록**은 소스에서 `rdllist`로 나옵니다. 소켓에 글이 도착하면 커널은 관심 목록에 있는 그 항목을 준비 목록에도 넣습니다. 이 목록은 앞뒤 항목을 서로 잇는 연결 리스트입니다. 새로 준비된 항목을 맨 뒤에 붙이기 쉽습니다.

`epoll_wait()`는 준비 목록에 오른 소켓에서 여전히 읽을 수 있는지 확인합니다. 위 예제에서 첫 조회 때 준비된 소켓은 하나뿐입니다. 나머지 9,999개는 살펴볼 일이 없습니다. 파이썬의 `ep.poll()`은 소켓 번호와 알림 종류를 짝지어 목록으로 돌려줍니다. 글은 프로그램이 `os.read()`로 직접 읽습니다.

## A만 읽고 다시 기다리면 어떻게 될까

기본값인 LT(level-triggered)는 **지금 읽을 수 있는지**를 봅니다. 커널은 알림을 건넨 뒤에도 그 항목을 준비 목록 끝에 다시 붙입니다. 다음에 확인할 때 `BC`가 남아 있으니 한 번 더 알려 줍니다.

`EPOLLET`을 켜면 ET(edge-triggered)로 바뀝니다. 이때는 새 데이터가 도착하는 등 상태에 변화가 생기면 알려 줍니다. 먼저 온 글을 덜 읽었다는 이유만으로 다시 알려 주지는 않습니다.

예제의 마지막 줄에서는 알림이 0개여도 첫 조회 때 받은 `fd`로 한 번 더 읽습니다. 그래서 `BC`가 나왔습니다. 다음 알림이 와야만 읽도록 짜면 양쪽이 서로를 기다릴 수 있습니다. 보낸 사람은 답을 기다리고 서버는 새 글을 기다립니다.

## 어디까지 읽어야 할까

`EPOLLIN`만 보고는 몇 바이트가 남았는지 알 수 없습니다. 그래서 `reader.setblocking(False)`로 소켓을 논블로킹 모드로 바꿉니다. 읽을 데이터가 없을 때 기다리지 않고 바로 돌아오는 모드입니다.

앞의 예제에서는 `ABC`를 다 읽은 뒤에도 보내는 쪽이 소켓을 열어 둡니다. 여기서 **한 번 더 읽으면** `EAGAIN`이 나옵니다. 지금은 더 읽을 게 없다는 뜻입니다. 파이썬에서는 이때 [`BlockingIOError`](https://docs.python.org/3.13/library/exceptions.html#BlockingIOError)가 납니다. 이제 이 소켓은 다음 알림을 기다려도 됩니다.

> [!WARNING]
> 이 소켓에서 한 바이트를 요청했는데 빈 값 `b''`가 오면 뜻이 다릅니다. 상대가 보내기를 끝냈고 남은 데이터도 다 읽었습니다. 여기서 `EAGAIN`을 기다리며 계속 읽으면 빈 값만 거듭 받습니다.

## 두 사람이 함께 글을 보내면 어떻게 읽을까

한 사람이 쉬지 않고 글을 보내면 그 소켓에서 `EAGAIN`이 좀처럼 나오지 않습니다. 한 소켓만 계속 읽다 보면 다른 사람의 글이 밀립니다.

그래서 한 차례에 연결마다 읽을 양을 정합니다. 여기서는 순서가 보이도록 한 바이트씩 읽습니다. ET에서는 덜 읽은 소켓에 알림이 다시 오지 않을 수 있습니다. 프로그램도 커널과 별도로 **준비 목록**을 두고 다음 차례에 읽을 소켓을 기억합니다.

앞에서는 한 곳에만 글을 보내서 첫 알림인 `events[0]`만 꺼냈습니다. 이번에는 두 사람이 각각 `ABC`와 `XY`를 보내고 소켓을 닫습니다. 앞에서 만든 소켓을 그대로 쓰고, 한 번에 받은 알림을 모두 처리합니다.

시험 서버의 작업 폴더에서 `demo.py` 맨 아래에 다음 코드를 덧붙입니다. 첫 줄은 들여쓰지 않습니다.

```python
readers = {reader.fileno(): reader for reader, _ in pairs}
ready = set()
messages = [b"ABC", b"XY"]
closed = 0
with select.epoll() as ep:
    for fd in readers:
        ep.register(fd, select.EPOLLIN | select.EPOLLET)

    for (_, sender), message in zip(pairs, messages):
        sender.sendall(message)
        sender.close()

    while closed < len(messages):
        events = ep.poll(0) if ready else ep.poll()
        for fd, event in events:
            ready.add(fd)

        for fd in ready.copy():
            try:
                data = os.read(fd, 1)
            except BlockingIOError:
                ready.remove(fd)
                continue
            if data:
                print(data)
            else:
                ready.remove(fd)
                ep.unregister(fd)
                readers.pop(fd).close()
                closed += 1

print("닫은 연결", closed)
for reader, sender in pairs[len(messages):]:
    reader.close()
    sender.close()
```

준비된 소켓을 처리하고 다시 알림을 확인하는 반복문을 이벤트 루프라고 합니다. `ready`가 비었을 때만 `ep.poll()`로 알림을 기다립니다. 읽을 차례가 남아 있으면 `ep.poll(0)`으로 새 알림만 확인합니다. `ready`는 집합이라 같은 번호를 여러 번 넣어도 하나만 남습니다.

`ready.copy()`로 이번 차례에 읽을 번호를 복사해 둡니다. 한 바이트를 읽으면 다음 차례에도 읽도록 번호를 `ready`에 남깁니다. `BlockingIOError`가 나면 `ready`에서만 뺍니다. 커널에는 여전히 등록돼 있어 새 글이 오면 알림을 받습니다.

이번에는 두 사람 모두 보내는 쪽을 닫았으니 글을 다 읽고 나면 `b''`가 옵니다. 답장할 일도 없으니 `ep.unregister()`로 감시를 해제하고 소켓을 닫습니다. 두 연결을 모두 닫으면 반복문을 끝냅니다.

시험 서버의 같은 작업 폴더에서 다시 실행합니다. [`epoll(7)`](https://man7.org/linux/man-pages/man7/epoll.7.html)과 [`epoll_ctl(2)`](https://man7.org/linux/man-pages/man2/epoll_ctl.2.html)의 동작을 따른 출력 예시에서 앞의 네 줄을 생략했습니다.

```console
$ python3 demo.py
...
b'A'
b'X'
b'B'
b'Y'
b'C'
닫은 연결 2
```

어느 쪽을 먼저 읽을지는 달라질 수 있습니다. 여기서는 `A`를 읽고 `B`로 넘어가기 전에 다른 사람의 `X`를 읽었습니다. 새 글이 오지 않아도 다음 차례에 `B`와 `Y`를 읽고 마지막에 `C`까지 읽었습니다.

실습이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
