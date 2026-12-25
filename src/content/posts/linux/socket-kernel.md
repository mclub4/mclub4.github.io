---
title: "리눅스 커널은 소켓을 어떻게 관리할까"
description: "소켓 번호가 가리키는 커널 구조체를 따라가며 서버가 close()를 호출해도 클라이언트가 연결 종료를 기다리는 이유를 살펴봅니다."
category: linux
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스 6.12에서 소켓 번호는 파일 디스크립터 표의 한 칸을 가리킵니다. 그 칸에서 시작해 struct file, struct socket, struct sock 순으로 따라갈 수 있습니다."
  - "받은 데이터는 struct sock의 sk_buff 큐에 쌓입니다. ss -tm 출력의 skmem에서 큐의 메모리 사용량(r)과 한도(rb)를 확인할 수 있습니다."
  - "close()는 번호 하나만 반납하므로 fork()로 같은 소켓을 가진 프로세스가 남으면 FIN이 나가지 않습니다. 이때도 shutdown(SHUT_WR)을 호출하면 FIN이 나갑니다."
tags: [소켓, struct sock, sk_buff, skmem, close, shutdown]
needs: [everything-is-a-file, accept-queue]
next: [epoll, rss-rps-xps]
sources:
  - { t: "리눅스 6.12 소스: net/socket.c, 소켓을 파일 디스크립터에 연결하는 부분", u: "https://github.com/torvalds/linux/blob/v6.12/net/socket.c#L461-L500" }
  - { t: "리눅스 6.12 소스: include/net/sock.h, struct sock", u: "https://github.com/torvalds/linux/blob/v6.12/include/net/sock.h#L342" }
  - { t: "리눅스 6.12 소스: net/ipv4/tcp.c, tcp_shutdown()과 __tcp_close()", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp.c#L2978-L3130" }
  - { t: "Linux 매뉴얼: ss(8)의 skmem 설명", u: "https://man7.org/linux/man-pages/man8/ss.8.html" }
  - { t: "Linux 매뉴얼: socket(7)의 SO_RCVBUF, SO_SNDBUF", u: "https://man7.org/linux/man-pages/man7/socket.7.html" }
---

웹 서버가 응답을 보낸 뒤 백그라운드에서 정리 스크립트를 실행하고 `close()`를 호출합니다. 클라이언트는 응답을 다 받고도 연결이 끊기기를 기다립니다. 정리 스크립트가 끝나고 나서야 연결이 닫힙니다.

## 클라이언트 소켓의 번호를 확인합니다

소켓은 프로그램이 네트워크로 데이터를 주고받는 통로의 한쪽 끝입니다. 프로그램은 [파일 디스크립터(fd)](/posts/everything-is-a-file/)라는 번호로 소켓을 가리킵니다. 이 번호 뒤에 커널이 무엇을 두는지 한 연결에서 확인해 봅니다.

파이썬 3.10 이상과 iproute2의 `ss`가 설치된 리눅스 시험 서버를 준비합니다. 시험 서버에서 Bash를 열고 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

작업 폴더에 아래 코드를 `sock.py`로 저장합니다. 이 코드는 한 프로세스 안에 서버와 클라이언트를 만들고 127.0.0.1로 둘을 연결합니다. 클라이언트는 연결 전에 `SO_RCVBUF`로 받기 버퍼 한도를 65,536바이트로 요청합니다. 서버가 1,000바이트를 보내면 클라이언트는 그 데이터를 읽지 않고 그대로 둡니다.

```python
import os
import socket
import subprocess
import time

server = socket.create_server(("127.0.0.1", 0))
client = socket.socket()
client.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
client.connect(server.getsockname())
conn, _ = server.accept()
conn.sendall(b"x" * 1000)
time.sleep(0.1)

fd = client.fileno()
print("fd", fd, "->", os.readlink(f"/proc/self/fd/{fd}"))
print("SO_RCVBUF", client.getsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF))
ip, port = client.getsockname()
cmd = ["ss", "-tmpnH", "src", f"{ip}:{port}"]
print(subprocess.check_output(cmd, text=True), end="")
```

시험 서버의 작업 폴더에서 `sock.py`를 실행합니다. 아래는 [ss(8)](https://man7.org/linux/man-pages/man8/ss.8.html)과 [iproute2 v7.4.0 소스](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/ss.c#L2778-L2817)의 출력 형식에 위 코드의 값을 넣은 예시입니다. 실행할 때마다 달라지는 부분은 `...`로 표시했습니다.

```console
$ python3 sock.py
fd 4 -> socket:[...]
SO_RCVBUF 131072
ESTAB 1000 0 127.0.0.1:... 127.0.0.1:... users:(("python3",pid=...,fd=4))
	 skmem:(r...,rb131072,t...,tb...,f...,w0,o0,bl0,d0)
```

연결 요청을 기다리는 리스닝 소켓이 3번을 먼저 받아 클라이언트 소켓은 4번입니다. 첫 줄의 `fd 4`와 `users:`에 나온 `fd=4`가 같은 소켓을 가리킵니다.

`socket:[...]`의 대괄호 안에는 커널이 소켓마다 부여한 inode 번호가 나옵니다. inode는 커널이 파일 하나를 관리할 때 쓰는 구조체입니다. `ss -p`는 각 프로세스의 `/proc/PID/fd`에서 이 번호를 찾습니다. 번호가 일치하면 해당 프로세스와 fd를 `users:`에 표시합니다.

## 소켓 번호는 어떤 구조체를 가리킬까

리눅스 6.12에서는 `socket()`이 소켓을 만들면 [`sock_map_fd()`](https://github.com/torvalds/linux/blob/v6.12/net/socket.c#L484-L500)가 소켓에 번호를 붙입니다. 이 함수는 프로세스의 [fd 표](https://github.com/torvalds/linux/blob/v6.12/include/linux/fdtable.h#L26-L57)에서 빈칸 중 번호가 가장 작은 칸을 찾습니다. 그런 다음 `struct file`을 만들어 그 칸에 구조체의 주소를 저장합니다.

```flow
title: 소켓 번호 4번이 가리키는 것
steps:
  - t: fd 표의 4번 칸
    d: 프로세스마다 하나인 배열
    next: struct file 포인터
  - t: struct file
    d: f_op는 socket_file_ops
    next: private_data
  - t: struct socket
    d: ops는 inet_stream_ops
    tone: blue
    next: sk
  - t: struct sock
    d: 큐, 버퍼 한도, 상태
    tone: ink
```

커널은 파일이나 파이프, 소켓을 열면 `struct file`에 그 정보를 기록합니다. 소켓의 경우 커널은 읽기, 쓰기, `poll` 등의 요청을 [`socket_file_ops`](https://github.com/torvalds/linux/blob/v6.12/net/socket.c#L154-L171)에 등록된 함수로 넘깁니다. `struct file`의 `private_data`는 `struct socket`을 가리킵니다.

[`struct socket`](https://github.com/torvalds/linux/blob/v6.12/include/linux/net.h#L117-L129)은 파일 연산과 네트워크 프로토콜을 연결합니다. `type`에는 소켓 종류를 기록하고, `ops`에는 요청을 처리할 함수 목록을 연결합니다. IPv4 TCP 소켓의 `ops`는 `inet_stream_ops`를 가리킵니다. 이 목록에 있는 IPv4 함수가 `connect`, `shutdown` 같은 요청을 처리합니다.

`struct socket`의 `sk`가 가리키는 [`struct sock`](https://github.com/torvalds/linux/blob/v6.12/include/net/sock.h#L342)은 연결 상태를 관리합니다. 받기 큐와 보내기 큐, 각 버퍼의 한도도 여기에 있습니다. TCP에서는 [`struct tcp_sock`](https://github.com/torvalds/linux/blob/v6.12/include/linux/tcp.h#L192-L199)의 맨 앞에 `struct sock`이 있습니다. 그 뒤에는 순서 번호와 재전송 타이머 등 TCP에 필요한 정보가 이어집니다.

프로세스가 소켓에 요청을 보내면 커널은 fd 표부터 찾습니다. 패킷이 도착하면 fd 표를 거치지 않고 주소와 포트로 `struct sock`을 찾습니다.

## 받은 데이터는 sk_buff 큐에 쌓입니다

`sk_buff`는 커널이 패킷 하나의 데이터와 관련 정보를 담는 구조체입니다. 패킷이 도착하면 TCP는 `struct sock`의 받기 큐(`sk_receive_queue`)에 `sk_buff`를 추가합니다. 프로그램이 `recv()`를 호출하면 커널은 큐에서 데이터를 복사해 프로그램에 전달합니다. 다 읽은 `sk_buff`는 해제합니다.

`ss` 출력에서 `ESTAB` 뒤의 `1000`은 `Recv-Q` 값입니다. TCP 연결에서 이 값은 커널이 받았지만 프로그램이 아직 읽지 않은 데이터의 크기(바이트)입니다.

`skmem` 칸은 데이터 바이트 수가 아니라 메모리를 셉니다. `d`만 패킷 수입니다.

| 칸 | `struct sock`의 값 | 뜻 |
| --- | --- | --- |
| `r` | `sk_rmem_alloc` | 받기 큐의 `sk_buff`가 차지한 메모리 |
| `rb` | `sk_rcvbuf` | 받기 버퍼 한도 |
| `t` | `sk_wmem_alloc` | IP 계층에 넘긴 패킷이 아직 사용 중인 메모리 |
| `tb` | `sk_sndbuf` | 보내기 버퍼 한도 |
| `f` | `sk_forward_alloc` | 미리 확보했지만 아직 쓰지 않은 메모리 |
| `w` | `sk_wmem_queued` | 보내기 큐의 메모리 사용량. TCP에서는 수신 확인(ACK)을 기다리는 데이터도 포함 |
| `o` | `sk_omem_alloc` | 소켓 옵션 등 데이터 밖에 쓴 메모리 |
| `bl` | `sk_backlog.len` | 프로그램이 소켓을 점유한 동안 따로 쌓아 둔 패킷이 차지하는 메모리 |
| `d` | `sk_drops` | 버린 패킷 수 |

항목별 값은 [`sk_get_meminfo()`](https://github.com/torvalds/linux/blob/v6.12/net/core/sock.c#L3851-L3864)에 있습니다.

앞의 예시에서 클라이언트가 받은 데이터는 1,000바이트인데 `r`은 1,000보다 큽니다. 커널은 `sk_buff` 구조체와 데이터를 담기 위해 할당한 버퍼 전체의 크기를 더합니다. 이렇게 계산한 크기를 `truesize`라고 합니다.

받기 버퍼 한도(`rb`)도 요청한 65,536바이트의 두 배인 `131072`로 나옵니다. [socket(7)](https://man7.org/linux/man-pages/man7/socket.7.html)에 따르면 커널은 관리에 필요한 공간을 고려해 `SO_RCVBUF`로 요청한 값의 두 배를 저장합니다. 요청한 값이 `net.core.rmem_max`보다 크면 그 값으로 줄입니다. `getsockopt()`는 커널이 저장한 값을 그대로 돌려줍니다.

TCP는 받기 큐에 남은 공간을 상대에게 윈도로 알립니다. 프로그램이 읽지 않아 `r`이 `rb`에 가까워지면 윈도가 줄고, 상대는 그만큼 덜 보냅니다.

이런 연결은 받는 쪽 서버에서 `Recv-Q` 값이 크게 나옵니다. 이때는 네트워크를 점검하기 전에 프로그램이 데이터를 제때 읽는지 먼저 확인합니다.

## close()는 번호 하나만 반납합니다

처음에 본 웹 서버로 돌아가 봅니다. 서버가 `fork()`로 자식 프로세스를 만들면 커널은 부모의 fd 표도 복사합니다. 예를 들어 부모의 5번과 자식의 5번은 같은 `struct file`을 가리킵니다. 따라서 이 구조체의 참조 수는 2입니다.

부모가 `close()`를 호출하면 커널은 부모의 fd 표에서 5번 칸을 비우고 참조 수를 하나 줄입니다. 참조 수가 0이 되어야 커널이 [`sock_close()`](https://github.com/torvalds/linux/blob/v6.12/net/socket.c#L1424-L1428)를 호출합니다. 여기서 [`__tcp_close()`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp.c#L3046-L3130)까지 호출이 이어져야 상대에게 FIN을 보냅니다. FIN은 더 보낼 데이터가 없다고 알리는 TCP 신호입니다.

같은 작업 폴더에 아래 코드를 `fork.py`로 저장합니다. 자식 프로세스는 소켓을 물려받고 5초 동안 대기한 뒤 종료합니다. 그사이 부모는 `done`을 보내고 `close()`를 호출합니다. 실행할 때 `shutdown`을 인수로 넘기면 부모는 `close()` 전에 `shutdown(SHUT_WR)`을 호출합니다.

```python
import os
import socket
import sys
import time

server = socket.create_server(("127.0.0.1", 0))
client = socket.create_connection(server.getsockname())
conn, _ = server.accept()
client.settimeout(2)

if os.fork() == 0:
    time.sleep(5)
    os._exit(0)

conn.sendall(b"done")
if "shutdown" in sys.argv:
    conn.shutdown(socket.SHUT_WR)
conn.close()
print(client.recv(100))
try:
    print(client.recv(100))
except TimeoutError:
    print("2초 동안 FIN이 오지 않았습니다")
```

시험 서버의 같은 작업 폴더에서 `fork.py`를 인수 없이 실행합니다. 두 번째 `recv()`가 빈 바이트열 `b''`를 돌려주면 상대가 FIN을 보냈다는 뜻입니다. 아래는 [close(2)](https://man7.org/linux/man-pages/man2/close.2.html)의 설명과 코드에 지정한 시간 제한을 바탕으로 작성한 출력 예시입니다.

```console
$ python3 fork.py
b'done'
2초 동안 FIN이 오지 않았습니다
```

부모가 `close()`를 호출해도 자식의 fd가 같은 `struct file`을 가리켜 참조 수는 1로 남습니다. 클라이언트는 2초만 기다리지만 커널은 자식이 종료하는 5초 무렵에야 FIN을 보냅니다.

## shutdown(SHUT_WR)은 바로 FIN을 보냅니다

[shutdown(2)](https://man7.org/linux/man-pages/man2/shutdown.2.html)을 호출하면 커널은 fd로 `struct socket`을 찾아 해당 연결에 요청을 전달합니다. 이때는 참조 수를 확인하지 않습니다. `SHUT_WR`은 데이터 전송을 끝내라는 뜻입니다. 리눅스 6.12에서 이 요청을 받으면 [`tcp_shutdown()`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp.c#L2978-L2995)이 FIN을 보냅니다.

```compare
title: 자식이 같은 소켓을 가진 채 부모가 연결을 끝낼 때
panels:
  - t: close()만 부름
    tone: red
    steps:
      - 부모의 fd 표 | 번호를 지움
      - struct file | 참조 수 2에서 1로
      - FIN 없음 | 자식이 끝날 때 나감
  - t: shutdown(SHUT_WR) 뒤 close()
    tone: green
    steps:
      - struct socket | 번호로 찾아 요청
      - tcp_shutdown() | FIN을 바로 보냄
      - 클라이언트 | recv()가 b''를 받음
```

이번에는 시험 서버의 같은 작업 폴더에서 `shutdown`을 인수로 넘겨 실행합니다. 아래는 shutdown(2)의 설명을 바탕으로 작성한 출력 예시입니다.

```console
$ python3 fork.py shutdown
b'done'
b''
```

두 번째 `recv()`가 곧바로 `b''`를 돌려줬습니다. 자식이 여전히 소켓을 열어 둔 상태에서 클라이언트가 FIN을 받았습니다. 실습을 마치면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 소켓을 열어 둔 프로세스를 찾습니다

연결이 끝나지 않는 서버에서 `ss -tpn`을 실행하고 해당 연결의 `users:`를 확인합니다. 프로세스가 둘 이상 나오면 이들이 같은 소켓을 공유하고 있습니다. 서버 프로그램이 이미 `close()`를 호출했다면 정리 스크립트처럼 소켓을 계속 열어 둔 프로세스만 보입니다. 다른 계정의 프로세스까지 보려면 명령 앞에 `sudo`를 붙입니다.

`fork()` 뒤에 `exec`로 다른 프로그램을 실행한다면 소켓을 만들 때 close-on-exec 옵션을 켭니다. 이 옵션을 켜면 `exec`를 실행할 때 커널이 해당 fd를 닫습니다.

C에서는 `socket()`의 `type`에 `SOCK_CLOEXEC`를 추가합니다. 연결을 받을 때는 `accept4()`에 같은 값을 넘깁니다. 파이썬 3.4부터는 [새로 만든 fd에 이 옵션이 기본으로 켜집니다](https://docs.python.org/3.15/library/os.html#fd-inheritance).

다만 `exec` 없이 `fork()`만 호출하면 이 옵션을 켜도 자식이 fd를 물려받습니다. 이때는 앞의 예시처럼 부모가 `close()` 전에 `shutdown()`을 호출합니다. 또는 자식 프로세스에서 쓰지 않는 소켓을 곧바로 닫습니다.

> [!WARNING]
> 마지막 `close()` 때 받기 큐에 읽지 않은 데이터가 남아 있으면 리눅스 TCP는 FIN 대신 RST를 보냅니다. RST는 연결을 즉시 끊는 신호입니다. 이때 상대는 아직 받지 못한 응답을 잃을 수 있습니다. 이런 일이 생길 때마다 `TcpExtTCPAbortOnClose` 값이 올라갑니다. 서버에서 `nstat -az TcpExtTCPAbortOnClose`로 확인합니다. 응답을 보내고 바로 연결을 닫는 서버라면 요청 본문을 끝까지 읽었는지 확인합니다.
