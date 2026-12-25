---
title: "서버는 떠 있는데 접속이 1초씩 늦을 때"
description: "서버가 잠깐 새 연결을 받지 못하면 왜 접속이 1초나 늦어지는지 ss와 nstat로 짚어 봅니다."
category: network
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "리눅스 서버에서 프로그램이 새 연결을 `accept()`로 제때 꺼내지 못하면 `ss -ltn`의 `Recv-Q`가 늘어납니다."
  - "대기열이 꽉 차서 서버가 첫 접속 요청(SYN)을 버리면 리눅스 클라이언트는 기본 설정에서 약 1초 뒤에 다시 보냅니다."
  - "같은 접속이라도 대기열이 꽉 차서 SYN을 버릴 때마다 `nstat`의 `TcpExtListenOverflows`가 올라갑니다."
tags: [TCP, accept queue, backlog, ss, nstat, SYN cookie]
needs: [tcp-handshake, everything-is-a-file]
next: [slowloris, epoll, socket-kernel]
sources:
  - { t: "Cloudflare의 TCP 대기열 분석과 ss 출력", u: "https://blog.cloudflare.com/syn-packet-handling-in-the-wild/" }
  - { t: "리눅스 커널 문서의 ListenOverflows와 ListenDrops 실험", u: "https://docs.kernel.org/6.12/networking/snmp_counter.html" }
  - { t: "리눅스 커널 문서의 somaxconn과 SYN 재전송 간격", u: "https://docs.kernel.org/6.12/networking/ip-sysctl.html" }
  - { t: "리눅스 커널 소스, accept queue가 꽉 찼는지 검사하는 조건", u: "https://github.com/torvalds/linux/blob/v6.12/include/net/sock.h#L1027-L1030" }
  - { t: "리눅스 커널 소스, SYN-ACK을 다시 보내는 조건", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inet_connection_sock.c#L884-L903" }
---

평소에는 누르자마자 열리는 페이지가 가끔 늦게 뜹니다. 기다린 시간을 재 보니 묘하게도 1초 아니면 3초에 가깝습니다. 서버는 잘 떠 있고 CPU도 메모리도 여유가 있습니다. 서버에 남은 기록을 보면 페이지를 만드는 시간도 평소와 똑같습니다.

## 어디서 1초가 걸렸을까

내 PC에서 크롬 개발자 도구의 네트워크 탭을 엽니다. 느렸던 요청 하나를 골라 Timing 탭을 봅니다. 처음 연결을 맺는 **`Initial connection`** 항목에서 벌써 1초가 걸렸습니다. 그 뒤에 요청을 보내고 답을 받는 데는 얼마 안 걸렸습니다. 서버 프로그램이 요청을 받은 뒤부터 시간을 잰다면 앞의 1초는 기록에 남지 않습니다.

HTTPS라면 [Timing 탭의 `Initial connection` 항목](https://developer.chrome.com/docs/devtools/network/reference)에 암호화 준비 시간도 들어갑니다. 여기서는 새 TCP 연결을 맺는 동안 무슨 일이 있었는지 살펴봅니다.

리눅스 서버에서 새 연결을 기다리는 소켓을 봅니다. 아래는 Cloudflare가 공개한 조사 기록에서 6443번 포트를 살펴본 대목입니다.

```console
$ ss -plnt sport = :6443 | cat
State   Recv-Q Send-Q  Local Address:Port  Peer Address:Port
LISTEN  0      1024                *:6443             *:*
```

서버에서 `ss -ltn`으로 다른 포트도 함께 볼 수 있습니다. `LISTEN` 줄에서 **`Recv-Q`는 프로그램이 아직 가져가지 않은 연결 수**입니다. `Send-Q`는 그 연결을 몇 개까지 쌓아 둘지 정한 값입니다.

한도는 1024개인데 지금 기다리는 연결은 0개입니다. 그런데 커널이 새 접속 요청을 버리는 순간에 조사팀이 잰 값은 달랐습니다. 같은 포트에 1025개가 쌓여 있었습니다. 어떻게 한도보다 하나 더 쌓였을까요?

## 연결은 누가 먼저 맺을까

서버 프로그램이 `listen()`을 호출하면 그때부터 커널이 새 접속 요청에 답합니다. 프로그램이 다른 일을 하는 동안에도 커널은 클라이언트와 TCP 연결을 맺을 수 있습니다.

리눅스 커널에는 이때 쓰는 대기열이 두 개 있습니다. 클라이언트가 접속 요청(SYN)을 보내면 커널이 SYN-ACK으로 답합니다. 마지막 확인(ACK)을 기다리는 동안 요청 정보를 두는 곳이 **SYN queue**입니다. 연결을 맺은 뒤 프로그램이 소켓을 가져갈 때까지 기다리는 곳은 **accept queue**입니다.

```seq
title: 두 대기열에 여유가 있을 때
actors: [클라이언트, 서버 커널, 서버 프로그램]
msgs:
  - { from: 클라이언트, to: 서버 커널, t: SYN }
  - { from: 서버 커널, to: 클라이언트, t: SYN-ACK }
  - { note: SYN queue에서 대기, at: 서버 커널, tone: orange }
  - { from: 클라이언트, to: 서버 커널, t: ACK }
  - { note: accept queue에 추가, at: 서버 커널, tone: blue }
  - { gap: 프로그램이 앞선 요청을 처리하는 동안 }
  - { from: 서버 프로그램, to: 서버 커널, t: "accept()" }
  - { from: 서버 커널, to: 서버 프로그램, t: 새 파일 디스크립터, tone: green }
```

프로그램은 `accept()`로 두 번째 대기열 맨 앞에서 연결을 하나 꺼냅니다. 아직 답을 한 바이트도 보내지 않았지만 `Recv-Q`는 벌써 하나 줄었습니다.

새로 맺는 연결이 프로그램이 꺼내는 연결보다 많으면 그만큼 대기열에 쌓입니다. 프로그램이 잠깐만 멈춰도 접속이 몰리는 때라면 금방 꽉 찹니다.

## 1개만 쌓아 두라고 해 봅니다

파이썬으로 서버를 하나 띄우고 같은 컴퓨터에서 세 번 접속해 봅니다. `listen(1)`에서 1은 프로그램이 커널에 요청한 대기열의 한도입니다. 이 값을 `backlog`라고 합니다.

파이썬 3.6 이상과 iproute2의 `ss`가 있는 리눅스 시험 서버를 씁니다. 커널은 4.10 이상이고 TCP 설정은 기본값이라고 가정합니다. 시험 서버의 Bash에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `backlog.py`로 저장합니다. 첫 번째 인수는 `backlog`입니다. 두 번째 인수는 연결을 하나 꺼내기까지 기다릴 시간(초)입니다. 생략하면 `accept()`를 부르지 않습니다.

```python
import socket
import subprocess
import sys
import time
from threading import Timer

server = socket.socket()
server.bind(("localhost", 0))
server.listen(int(sys.argv[1]))
addr = server.getsockname()

def show_queue(label):
    cmd = ["ss", "-4Hltn", "src", f"{addr[0]}:{addr[1]}"]
    row = subprocess.check_output(cmd).decode().split()
    print(label, "Recv-Q", row[1], "Send-Q", row[2])

def accept_one():
    conn, _ = server.accept()
    conn.close()
    show_queue("하나 꺼낸 뒤")

first = socket.create_connection(addr, timeout=5)
second = socket.create_connection(addr, timeout=5)
show_queue("두 번 접속한 뒤")

if len(sys.argv) > 2:
    Timer(float(sys.argv[2]), accept_one).start()
start = time.monotonic()
try:
    third = socket.create_connection(addr, timeout=5)
    elapsed = time.monotonic() - start
    print(f"세 번째 접속 성공, 걸린 시간은 {elapsed:.0f}초")
    show_queue("세 번 접속한 뒤")
except socket.timeout:
    print("5초가 지나도 연결을 맺지 못했습니다")
```

프로그램은 처음 두 연결을 열어 둔 채로 [`ss`](https://man7.org/linux/man-pages/man8/ss.8.html)를 실행합니다. 이때 기다리는 연결 수와 한도만 골라 찍습니다. 세 번째 접속은 최대 5초까지 기다립니다. 걸린 시간은 초 단위로 반올림합니다.

시험 서버의 작업 폴더에서 한도를 1로 주고 실행합니다. 아래는 커널의 대기열 검사 조건과 위 코드의 시간 제한을 따른 출력 예시입니다.

```console
$ python3 backlog.py 1
두 번 접속한 뒤 Recv-Q 2 Send-Q 1
5초가 지나도 연결을 맺지 못했습니다
```

커널은 `Recv-Q`가 `Send-Q`보다 **클 때** 대기열이 꽉 찼다고 봅니다. 연결 하나가 기다릴 때는 두 값이 같으니 하나를 더 받습니다. 그래서 한도가 1인데도 2개가 쌓입니다. 앞에서 본 1025와 1024도 같은 이유입니다.

## 한 자리가 금방 비어도 왜 1초나 걸릴까

리눅스 4.10부터는 accept queue가 꽉 찼을 때 새로 온 SYN을 커널이 버립니다. 잠시 뒤에 자리가 나도 커널에는 그 SYN이 남아 있지 않습니다. 클라이언트가 다시 보내야 합니다.

이번에는 세 번째 접속을 시도하고 약 0.2초 뒤에 서버가 연결 하나를 꺼냅니다. 시험 서버의 같은 폴더에서 타이머를 켜고 실행합니다. 아래는 커널 문서의 첫 SYN 재전송 간격을 적용한 출력 예시입니다.

```console
$ python3 backlog.py 1 0.2
두 번 접속한 뒤 Recv-Q 2 Send-Q 1
하나 꺼낸 뒤 Recv-Q 1 Send-Q 1
세 번째 접속 성공, 걸린 시간은 1초
세 번 접속한 뒤 Recv-Q 2 Send-Q 1
```

```spans
title: 첫 SYN을 버리고 200ms 뒤에 자리가 난 경우
axis: { from: 0, to: 1000, step: 200, unit: ms }
rows:
  - t: accept queue
    bars:
      - { from: 0, to: 200, t: 가득 참, tone: red }
      - { from: 200, to: 1000, t: 한 자리 비어 있음, tone: green }
  - t: 세 번째 접속
    bars:
      - { from: 0, to: 1000, t: SYN-ACK을 기다림, tone: orange }
foot: 기본 설정의 리눅스 클라이언트가 1000ms 무렵에 SYN을 다시 보냅니다.
```

리눅스 클라이언트는 보통 첫 SYN을 보내고 1초를 기다립니다. 자리가 빈 뒤에도 0.8초를 더 기다리는 셈입니다. 세 번째 연결이 들어오면 `Recv-Q`는 다시 2가 됩니다.

시험 서버의 같은 폴더에서 `python3 backlog.py 1 1.2`로 다시 실행합니다. 이번에는 1초 무렵에 다시 보낸 SYN도 서버가 버립니다. 다음 SYN을 언제 보낼지는 클라이언트의 리눅스 버전에 따라 다릅니다.

| 리눅스 클라이언트 버전 | 기본 재전송 간격 | 1.2초 뒤에 자리가 날 때 세 번째 접속 시간 |
| --- | --- | --- |
| [3.1~6.4](https://github.com/torvalds/linux/blob/v6.4/net/ipv4/tcp_timer.c) | 1초, 2초, 4초, … | 약 3초(1초 + 2초) |
| [6.5부터](https://docs.kernel.org/6.5/networking/ip-sysctl.html) | 처음 다섯 번은 1초씩 | 약 2초(1초 + 1초) |

## 마지막 ACK가 올 때 대기열이 찬다면

서버가 SYN에 답하고 마지막 ACK를 기다리는 사이에 accept queue가 찰 수도 있습니다. 리눅스 서버는 기본 설정에서 [이 ACK를 무시하고](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_minisocks.c#L874-L881) SYN queue에 요청 정보를 남겨 둡니다. 클라이언트는 이미 연결을 맺었다고 봅니다. 이때 요청을 보내면 첫 응답이 늦는 것처럼 보입니다.

```seq
title: 서버가 마지막 ACK를 무시한 뒤
desc: 서버에 요청 정보가 남아 있고 클라이언트는 아직 데이터를 보내지 않은 경우입니다.
actors: [클라이언트, 서버 커널]
msgs:
  - { from: 클라이언트, to: 서버 커널, t: 마지막 ACK }
  - { note: accept queue가 꽉 차서 ACK 무시, at: 서버 커널, tone: red }
  - { gap: 서버 프로그램이 연결 하나를 꺼냅니다 }
  - { from: 서버 커널, to: 클라이언트, t: SYN-ACK 재전송, tone: blue }
  - { from: 클라이언트, to: 서버 커널, t: 다시 ACK }
  - { note: accept queue에 추가, at: 서버 커널, tone: green }
```

서버는 자리가 나도 재전송 시간이 돼야 SYN-ACK을 다시 보냅니다. 그때 클라이언트가 [다시 ACK로 답하면](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.10.7.4) 서버도 연결을 맺을 수 있습니다.

## 이미 비어 버린 대기열은 어떻게 확인할까

네트워크에서 SYN을 잃어버려도 클라이언트는 똑같이 기다립니다. 접속 시간만으로는 어디서 SYN이 사라졌는지 모릅니다. 게다가 서버에서 `ss`를 실행할 때쯤이면 프로그램이 밀린 연결을 다 가져갔을 수 있습니다.

이럴 때는 커널이 세어 둔 횟수를 봅니다. 리눅스 커널 문서의 실험에서는 먼저 대기열을 채웠습니다. 그런 다음 서버에서 `nstat -n`으로 그때까지의 값을 기록했습니다. 아래는 클라이언트가 접속을 한 번 더 시도했을 때 서버에서 나온 출력의 일부입니다.

```console
$ nstat
#kernel
...
TcpExtListenOverflows           4                  0.0
TcpExtListenDrops               4                  0.0
...
```

`TcpExtListenOverflows`는 accept queue가 꽉 차서 새 연결을 받지 못할 때 올라갑니다. 이때 SYN을 버리면 `TcpExtListenDrops`도 올라갑니다. 메모리를 할당하지 못해 패킷을 버릴 때처럼 뒤의 값만 오를 때도 있습니다.

두 값이 모두 4입니다. 위 출력을 볼 때까지 클라이언트는 **접속 한 번에 SYN을 네 번** 보냈습니다. 대기열이 계속 꽉 차 있어서 커널이 네 번 다 버렸습니다.

[`nstat`](https://man7.org/linux/man-pages/man8/nstat.8.html)는 기본으로 지난번에 기록한 값과의 차이를 보여 줍니다. 누적값은 서버에서 `nstat -asz TcpExtListenOverflows TcpExtListenDrops`로 봅니다. 주기적으로 읽어 두면 접속이 느렸던 시간에 두 값도 함께 늘었는지 알 수 있습니다.

여기에는 다른 포트에서 버린 횟수도 섞입니다. 같은 시간대에 서버에서 찍은 `ss -ltn` 출력을 함께 봅니다. 어느 포트의 `Recv-Q`가 한도에 가까웠는지 찾아봅니다.

## 한도를 늘리면 될까

접속이 잠깐 몰리고 곧 대기열이 빈다면 한도를 늘려 볼 만합니다. 커널은 프로그램이 [`listen()`](https://man7.org/linux/man-pages/man2/listen.2.html)에 넘긴 `backlog`와 `net.core.somaxconn` 중 작은 값을 씁니다. `somaxconn`의 기본값은 리눅스 5.4부터 4096입니다.

시험 서버의 같은 폴더에서 타이머 없이 한도만 1에서 2로 올려 봅니다. 아래는 `somaxconn`이 2 이상일 때 커널의 대기열 검사 조건을 따른 출력 예시입니다.

```console
$ python3 backlog.py 2
두 번 접속한 뒤 Recv-Q 2 Send-Q 2
세 번째 접속 성공, 걸린 시간은 0초
세 번 접속한 뒤 Recv-Q 3 Send-Q 2
```

`Send-Q`가 2로 바뀌었습니다. 두 연결이 기다릴 때도 하나를 더 받을 수 있습니다. 이번에는 SYN을 다시 보낼 때까지 기다릴 필요가 없습니다.

반대로 `Recv-Q`가 좀처럼 줄지 않는다면 프로그램이 언제 다음 `accept()`를 부르는지 봅니다. 가령 한 번에 요청 하나를 처리하는 서버가 데이터베이스의 답을 기다리는 동안에는 새 연결을 꺼내지 못합니다. 이때는 한도를 늘려도 기다리는 연결만 많아집니다.

실습을 마치면 시험 서버의 같은 셸에서 작업 폴더를 지웁니다.

```bash
cd / && rm -r -- "$work"
```

> [!WARNING]
> SYN flood는 접속 요청만 잔뜩 보내고 마지막 ACK를 보내지 않아 SYN queue를 채우는 공격입니다. SYN cookie를 쓰면 서버는 요청마다 정보를 저장하는 대신 SYN-ACK에 확인할 값을 담아 보냅니다. 돌아온 ACK로 그 값을 확인합니다. 이렇게 아낄 수 있는 자리는 SYN queue 쪽입니다. `accept()`를 기다리는 연결은 그대로 남습니다.
