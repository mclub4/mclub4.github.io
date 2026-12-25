---
title: "작은 요청이 정확히 40ms씩 늦는 이유"
description: "헤더와 본문을 두 번에 나눠 쓰면 Nagle 알고리즘과 지연 ACK가 서로를 기다려 요청마다 40ms가 늘어나는 과정을 따라갑니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "보내는 쪽의 Nagle 알고리즘은 앞서 보낸 작은 조각의 ACK가 올 때까지 다음 작은 조각을 붙잡아 둡니다. 받는 쪽의 지연 ACK는 응답에 실어 보내려고 ACK를 미룹니다."
  - "요청을 헤더와 본문 두 번의 write로 나누면 두 쪽이 서로를 기다립니다. 받는 쪽이 리눅스 6.12라면 지연 ACK 타이머가 보통 40ms라서 요청마다 40ms가 늘어납니다. Windows는 200ms일 수 있습니다."
  - "요청을 한 번의 write로 모아 보내는 것이 먼저입니다. 코드를 그렇게 바꿀 수 없으면 보내는 쪽에 TCP_NODELAY를 켭니다."
tags: [Nagle, 지연 ACK, TCP_NODELAY, TCP_QUICKACK, TCP_CORK, 40ms]
needs: [tcp-handshake, tcp-loss, tcpdump-read]
next: [middlebox-idle-timeout, socket-kernel]
sources:
  - { t: "RFC 896, 작은 패킷을 모아 보내는 Nagle 알고리즘", u: "https://www.rfc-editor.org/rfc/rfc896.html" }
  - { t: "RFC 9293 §3.7.4와 §3.8.6.3, Nagle 알고리즘과 지연 ACK", u: "https://www.rfc-editor.org/rfc/rfc9293.html#section-3.8.6.3" }
  - { t: "Linux 매뉴얼: tcp(7)의 TCP_NODELAY, TCP_CORK, TCP_QUICKACK", u: "https://man7.org/linux/man-pages/man7/tcp.7.html" }
  - { t: "리눅스 6.12 소스: include/net/tcp.h, 지연 ACK의 최소·최대 시간", u: "https://github.com/torvalds/linux/blob/v6.12/include/net/tcp.h#L136-L145" }
  - { t: "리눅스 6.12 소스: tcp_send_delayed_ack()", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c#L4177-L4227" }
---

같은 데이터센터에 있는 API 서버로 작은 JSON을 POST하는 클라이언트가 있습니다. 서버 로그의 처리 시간은 거의 0인데, 클라이언트에서 잰 응답 시간은 매번 40ms를 조금 넘습니다. 클라이언트 코드를 보니 HTTP 헤더를 먼저 쓰고 본문을 따로 한 번 더 씁니다.

## 헤더와 본문을 따로 써서 재현합니다

파이썬 3.8 이상이 있는 리눅스 시험 서버 한 대를 준비합니다. 서버와 클라이언트가 같은 서버의 127.0.0.1로 주고받으므로 네트워크 지연은 거의 없습니다.

시험 서버의 Bash에서 빈 작업 폴더를 만들고 서버 코드를 저장합니다. 이 서버는 HTTP 모양만 흉내 냅니다. 빈 줄이 나올 때까지 헤더를 읽고 `Content-Length`만큼 본문을 읽은 뒤 `204 No Content`로 답합니다.

```bash
work=$(mktemp -d /tmp/nagle.XXXXXXXX) && cd "$work" &&
cat > server.py <<'PY'
import socket

srv = socket.create_server(("127.0.0.1", 8080))
while True:
    conn, _ = srv.accept()
    with conn, conn.makefile("rb") as f:
        while line := f.readline():
            size = 0
            while line not in (b"\r\n", b""):
                if line.startswith(b"Content-Length:"):
                    size = int(line.split(b":")[1].strip())
                line = f.readline()
            f.read(size)
            conn.sendall(b"HTTP/1.1 204 No Content\r\n\r\n")
PY
```

같은 작업 폴더에 클라이언트 코드를 저장합니다. 연결 하나로 요청 다섯 개를 보내고 요청마다 걸린 시간을 ms로 찍습니다. 인수가 없으면 헤더와 본문을 `sendall()` 두 번으로 나눠 씁니다.

```bash
cat > client.py <<'PY'
import socket
import sys
import time

mode = sys.argv[1] if len(sys.argv) > 1 else "split"
head = b"POST /items HTTP/1.1\r\nContent-Length: 8\r\n\r\n"
body = b'{"id":1}'

c = socket.create_connection(("127.0.0.1", 8080))
if mode == "nodelay":
    c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
for i in range(1, 6):
    start = time.monotonic()
    if mode == "one":
        c.sendall(head + body)
    else:
        c.sendall(head)
        c.sendall(body)
    resp = b""
    while not resp.endswith(b"\r\n\r\n"):
        resp += c.recv(4096)
    print(f"요청 {i}: {(time.monotonic() - start) * 1000:.0f}ms")
c.close()
PY
```

시험 서버의 같은 셸에서 서버를 백그라운드로 띄우고 클라이언트를 실행합니다. 8080번 포트를 이미 쓰고 있으면 서버가 오류를 내고 멈춥니다.

아래 출력은 직접 실행한 결과가 아닙니다. 다음 절에서 볼 리눅스 6.12 소스의 타이머 값으로 계산한 예시입니다. 커널 타이머는 틱 단위로 돌기 때문에 실제로는 40ms보다 몇 ms 더 나올 수 있습니다.

```console
$ python3 server.py &
[1] ...
$ python3 client.py
요청 1: 0ms
요청 2: 40ms
요청 3: 40ms
요청 4: 40ms
요청 5: 40ms
```

첫 요청만 빠르고 두 번째부터 40ms씩 걸립니다. 서버는 받자마자 답하므로 이 40ms는 TCP 안에서 생깁니다.

## 두 쪽이 서로를 기다립니다

보내는 쪽의 TCP에는 Nagle 알고리즘이 있습니다. [RFC 896](https://www.rfc-editor.org/rfc/rfc896.html)은 1바이트를 보낼 때도 TCP와 IP 헤더 40바이트가 붙는 문제를 다룹니다. 해법은 확인받지 못한 데이터가 있는 동안 새 작은 데이터를 보내지 않고 모아 두는 것입니다. 한 세그먼트에 실을 수 있는 최대 크기(MSS)만큼 모이면 보냅니다.

리눅스는 [Minshall의 변형](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c#L1984-L1997)을 씁니다. 앞서 보낸 **작은** 조각이 아직 확인받지 못했을 때만 다음 작은 조각을 붙잡습니다. 43바이트 헤더가 그 작은 조각이라 8바이트 본문은 헤더의 ACK를 기다립니다.

받는 쪽에는 지연 ACK가 있습니다. 데이터를 받자마자 ACK를 따로 보내지 않고 잠시 기다립니다. 그사이 앱이 응답을 쓰면 ACK를 응답 패킷에 함께 실어 패킷 하나를 아낍니다. [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.8.6.3)은 이 지연이 0.5초보다 짧아야 한다고 정합니다.

그런데 서버 앱은 본문까지 받아야 응답을 씁니다. 본문은 클라이언트의 TCP가 붙잡고 있습니다. 결국 서버의 지연 ACK 타이머가 끝날 때까지 양쪽 모두 멈춥니다.

```seq
title: 요청 하나가 40ms 멈추는 순서
actors: [클라이언트 TCP, 서버 TCP]
msgs:
  - { from: 클라이언트 TCP, to: 서버 TCP, t: 헤더 43바이트, tone: blue }
  - { note: "Nagle: 본문 8바이트를 붙잡음", at: 클라이언트 TCP, tone: orange }
  - { note: 응답이 없어 ACK를 미룸, at: 서버 TCP, tone: orange }
  - { gap: 지연 ACK 타이머 40ms }
  - { from: 서버 TCP, to: 클라이언트 TCP, t: ACK, dash: true }
  - { from: 클라이언트 TCP, to: 서버 TCP, t: 본문 8바이트, tone: blue }
  - { from: 서버 TCP, to: 클라이언트 TCP, t: ACK, dash: true }
  - { from: 서버 TCP, to: 클라이언트 TCP, t: 204 응답, tone: green }
foot: 받는 쪽이 리눅스 6.12이고 요청과 응답을 한 번 이상 주고받은 연결일 때입니다.
```

패킷으로도 확인해 봅니다. 시험 서버에서 터미널을 하나 더 열어 [tcpdump](/posts/tcpdump-read/)를 띄우고, 첫 터미널에서 `client.py`를 다시 실행합니다. `-ttt`는 줄마다 앞 줄과의 시간 간격을 찍습니다.

아래는 요청 2의 다섯 줄입니다. tcpdump 4.99.7 매뉴얼의 형식을 따른 예시입니다. 시간 간격은 루프백 지연을 0으로 놓고 계산했습니다. 번호는 위 코드의 바이트 수(헤더 43, 본문 8, 응답 27)로 계산했고, 클라이언트 포트 50000은 예로 든 값입니다. 줄 끝의 `win`, `options`, `length`는 `...`로 줄였습니다.

```console
$ sudo tcpdump -i lo -n -ttt 'tcp port 8080'
...
 00:00:00.000000 IP 127.0.0.1.50000 > 127.0.0.1.8080: Flags [P.], seq 52:95, ...
 00:00:00.040000 IP 127.0.0.1.8080 > 127.0.0.1.50000: Flags [.], ack 95, ..., length 0
 00:00:00.000000 IP 127.0.0.1.50000 > 127.0.0.1.8080: Flags [P.], seq 95:103, ...
 00:00:00.000000 IP 127.0.0.1.8080 > 127.0.0.1.50000: Flags [.], ack 103, ..., length 0
 00:00:00.000000 IP 127.0.0.1.8080 > 127.0.0.1.50000: Flags [P.], seq 28:55, ...
...
```

`seq 52:95`는 52번부터 94번까지, 곧 43바이트 헤더입니다. 둘째 줄은 데이터 없는 ACK입니다. 헤더를 받고 40ms 뒤에야 나갑니다. 본문은 그 ACK를 받은 뒤에야 나갑니다. 서버는 본문에는 ACK를 기다리지 않고 보내고, 이어서 응답을 보냅니다. 이 차이는 다음 절에서 봅니다.

## 40ms는 리눅스의 지연 ACK 최소 시간입니다

리눅스 6.12의 [`include/net/tcp.h`](https://github.com/torvalds/linux/blob/v6.12/include/net/tcp.h#L136-L145)는 `TCP_DELACK_MIN`과 `TCP_ATO_MIN`을 `HZ/25`로 정합니다. `HZ`는 커널 타이머가 1초에 도는 틱 수입니다. `HZ`가 100 이상이면 값이 얼마든 1/25초, 곧 40ms입니다.

ACK를 미룰 시간(ATO)은 40ms에서 시작합니다. 데이터가 띄엄띄엄 오면 늘어나고, [`tcp_send_delayed_ack()`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c#L4177-L4227)에서 `TCP_DELACK_MAX`(`HZ/5`, 200ms)를 넘지 않게 자릅니다. 재현처럼 요청을 연달아 보내면 40ms에 머뭅니다.

첫 요청이 빨랐던 이유도 소스에 있습니다. 리눅스는 새 연결의 첫 데이터부터 한동안 ACK를 바로 보냅니다. 이를 quickack 모드라고 합니다. 그러다 받은 데이터에 곧바로 답을 보내면 커널은 이 연결을 요청과 응답을 주고받는 연결로 봅니다. 이 상태를 pingpong 모드라고 하며, 이때는 [quickack 모드가 꺼집니다](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_input.c#L325-L332). 이 판단에 필요한 응답 횟수가 [`net.ipv4.tcp_pingpong_thresh`](https://docs.kernel.org/networking/ip-sysctl.html)이고 기본값은 1입니다.

지연 ACK 타이머가 끝나면 커널은 [pingpong 모드를 풉니다](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_timer.c#L331-L341). 그래서 뒤이어 온 본문에는 ACK가 지연 없이 나갑니다. 하지만 서버가 곧바로 응답을 보내면 다시 pingpong 모드가 되므로, 다음 요청의 헤더에서 같은 40ms가 되풀이됩니다.

받는 쪽 운영체제가 다르면 숫자도 다릅니다. FreeBSD 15.2는 [`TCPTV_DELACK`](https://github.com/freebsd/freebsd-src/blob/release/15.2.0/sys/netinet/tcp_timer.h#L119)을 40ms로 둡니다. Microsoft 문제 해결 문서는 Windows의 지연 ACK 타이머 기본값을 [200ms](https://learn.microsoft.com/en-us/troubleshoot/windows-server/networking/slow-performance-copy-data-tcp-server-sockets-api)로 적습니다. 같은 클라이언트라도 서버가 Windows면 요청마다 200ms까지 늦어질 수 있습니다.

## 쓰기를 한 번으로 모아 고칩니다

[tcp(7)](https://man7.org/linux/man-pages/man7/tcp.7.html)에는 이 지연을 피하는 소켓 옵션이 세 가지 있습니다. 그보다 앞서 할 일은 요청을 한 번에 쓰는 것입니다.

| 방법 | 어느 쪽에서 | 동작과 주의할 점 |
| --- | --- | --- |
| 한 번에 쓰기 | 보내는 쪽 | 버퍼에 모아 `send()` 한 번, 또는 `writev()`나 `sendmsg()`로 여러 버퍼를 한 번에 넘깁니다. 작은 요청이면 패킷 하나로 나갑니다 |
| `TCP_NODELAY` | 보내는 쪽 | Nagle 알고리즘을 끕니다. 쓰기마다 바로 나가므로 작게 여러 번 쓰면 패킷이 늘어납니다. Go의 `net` 패키지는 [기본으로 켭니다](https://github.com/golang/go/blob/go1.27.5/src/net/tcpsock.go#L259-L263) |
| `TCP_CORK` | 보내는 쪽 | 켜 둔 동안 MSS보다 작은 조각을 모았다가 끌 때 보냅니다. 리눅스 전용이고 최대 200ms까지만 붙잡습니다 |
| `TCP_QUICKACK` | 받는 쪽 | 리눅스 전용입니다. quickack 모드로 바꾸기만 하고 계속 유지하지 않으므로 받을 때마다 다시 켜야 합니다 |

세 옵션은 모두 연결마다 켜는 소켓 옵션이라 다른 프로그램에는 영향이 없습니다. 이 실습도 시스템 전체 설정(sysctl)은 건드리지 않습니다.

시험 서버의 첫 터미널에서 `one`과 `nodelay`를 차례로 넘겨 다시 실행합니다. 서버는 백그라운드에서 다음 연결을 기다리고 있습니다. 아래 출력도 소스 코드의 동작으로 계산한 예시입니다.

```console
$ python3 client.py one
요청 1: 0ms
요청 2: 0ms
요청 3: 0ms
요청 4: 0ms
요청 5: 0ms
$ python3 client.py nodelay
요청 1: 0ms
요청 2: 0ms
요청 3: 0ms
요청 4: 0ms
요청 5: 0ms
```

`one`에서는 51바이트 요청이 한 패킷으로 나갑니다. 서버는 본문까지 받았으니 기다리지 않고 응답하고, ACK도 응답에 실려 갑니다. `nodelay`에서는 본문이 헤더의 ACK를 기다리지 않습니다. 대신 요청마다 패킷이 둘씩 나갑니다.

> [!WARNING]
> `TCP_NODELAY`를 켠 채로 1바이트씩 쓰면 패킷마다 헤더 40바이트가 붙어 RFC 896이 다룬 문제로 돌아갑니다. 옵션을 켜더라도 앱에서 한 번에 쓸 수 있는 데이터는 모아서 씁니다.

실습이 끝나면 tcpdump를 띄운 터미널에서 `Ctrl+C`로 멈춥니다. 첫 터미널에서는 같은 셸에서 백그라운드 서버를 끝내고 작업 폴더를 지웁니다.

```bash
kill %1
cd / && rm -r "$work"
```
