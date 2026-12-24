---
title: "서버는 떠 있는데 접속이 1초씩 늦을 때"
description: "서버가 잠깐 새 연결을 받지 못하면 왜 접속이 1초나 늦어지는지 ss와 nstat로 짚어 봅니다."
category: network
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "서버 프로그램이 `accept()`를 늦게 호출하면 커널에 연결이 쌓입니다."
  - "더 쌓을 자리가 없어 커널이 새 접속 요청을 버리면 클라이언트는 보통 1초 뒤에 다시 보냅니다."
  - "`ss -ltn`의 `Recv-Q`는 지금 기다리는 연결 수이고, `nstat`의 `TcpExtListenOverflows`는 대기열이 넘친 횟수입니다."
tags: [TCP, accept queue, backlog, ss, nstat, SYN cookie]
needs: [tcp-handshake, everything-is-a-file]
next: [slowloris, epoll]
sources:
  - { t: "Cloudflare의 TCP 대기열 분석과 ss 출력", u: "https://blog.cloudflare.com/syn-packet-handling-in-the-wild/" }
  - { t: "리눅스 커널 문서의 ListenOverflows와 ListenDrops 실험", u: "https://docs.kernel.org/networking/snmp_counter.html" }
  - { t: "리눅스 커널 문서의 somaxconn과 SYN 재전송 간격", u: "https://docs.kernel.org/networking/ip-sysctl.html" }
  - { t: "nginx HTTP 모듈의 listen 설정", u: "https://nginx.org/en/docs/http/ngx_http_core_module.html#listen" }
  - { t: "Redis 8.0의 redis.conf", u: "https://github.com/redis/redis/blob/8.0.6/redis.conf#L141-L148" }
---

평소에는 누르자마자 열리는 페이지가 가끔 늦게 뜹니다. 기다린 시간을 재 보니 묘하게도 1초 아니면 3초에 가깝습니다. 서버는 잘 떠 있고 CPU도 메모리도 여유가 있습니다. 서버에 남은 기록을 보면 페이지를 만드는 시간도 평소와 똑같습니다.

## 어디서 1초가 걸렸을까

브라우저 개발자 도구의 네트워크 탭에서 느렸던 요청 하나를 펼쳐 봅니다. 서버와 **연결을 맺는 데** 벌써 1초가 걸렸습니다. 그 뒤에 요청을 보내고 답을 받는 데는 얼마 안 걸렸습니다. 서버 프로그램이 요청을 받은 뒤부터 시간을 잰다면 앞의 1초는 기록에 남지 않습니다.

서버에서 새 연결을 기다리는 소켓을 봅니다. 소켓은 프로그램이 통신할 때 쓰는 파일입니다. 다음은 Cloudflare가 공개한 조사 기록에서 6443번 포트를 살펴본 대목입니다.

```console
$ ss -plnt sport = :6443 | cat
State   Recv-Q Send-Q  Local Address:Port  Peer Address:Port
LISTEN  0      1024                *:6443             *:*
```

두 숫자를 보려면 `ss -ltn`만 실행해도 됩니다. `LISTEN` 줄에서 **`Recv-Q`는 프로그램이 아직 가져가지 않은 연결 수**입니다. `Send-Q`는 그 연결을 몇 개까지 쌓아 둘지 정한 값입니다.

한도는 1024개인데 지금 기다리는 연결은 0개입니다. 그런데 커널이 새 접속 요청을 버리는 순간에 조사팀이 잰 값은 달랐습니다. 같은 포트에 1025개가 쌓여 있었습니다. 어떻게 한도보다 하나 더 쌓였을까요?

## 연결은 누가 먼저 맺을까

서버 프로그램이 `listen()`을 호출하면 그때부터 커널이 새 접속 요청에 답합니다. 프로그램이 다른 일을 하는 동안에도 커널은 클라이언트와 TCP 연결을 맺을 수 있습니다.

리눅스 커널에는 이때 쓰는 대기열이 두 개 있습니다. 클라이언트가 접속 요청(SYN)을 보내면 커널이 SYN-ACK으로 답합니다. 마지막 확인(ACK)을 기다리는 동안 요청 정보를 두는 곳이 **SYN queue**입니다. ACK가 오면 커널은 연결을 맺은 소켓을 **accept queue**에 넣습니다.

```seq
title: 서버 프로그램이 새 연결을 가져가기까지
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

프로그램은 `accept()`로 두 번째 대기열 맨 앞에서 연결을 하나 꺼냅니다. 이때 돌려받는 번호를 파일 디스크립터라고 합니다. 프로그램은 그 번호로 데이터를 읽고 씁니다. 아직 답을 한 바이트도 보내지 않았지만 `Recv-Q`는 벌써 하나 줄었습니다.

새로 맺는 연결이 프로그램이 꺼내는 연결보다 많으면 그만큼 대기열에 쌓입니다. 프로그램이 잠깐만 멈춰도 접속이 몰리는 때라면 금방 꽉 찹니다.

## 1개만 쌓아 두라고 해 봅니다

파이썬으로 서버를 하나 띄우고 같은 컴퓨터에서 세 번 접속해 봅니다. `listen(1)`에서 1은 accept queue의 한도입니다. 이 값을 `backlog`라고 합니다. 서버는 `accept()`를 한 번도 부르지 않습니다.

```python
import socket
import subprocess
import time
from threading import Timer

server = socket.socket()
server.bind(("localhost", 0))
server.listen(1)
addr = server.getsockname()

first = socket.create_connection(addr, timeout=5)
second = socket.create_connection(addr, timeout=5)
subprocess.run(["ss", "-ltn", "sport", "=", f":{addr[1]}"], check=True)

# Timer(0.2, server.accept).start()
start = time.monotonic()
try:
    third = socket.create_connection(addr, timeout=5)
    print(f"세 번째 접속에 걸린 시간은 {time.monotonic() - start:.2f}초")
except socket.timeout:
    print("5초가 지나도 연결을 맺지 못했습니다")
```

이 코드를 `backlog.py`로 저장하고 `python3 backlog.py`로 실행합니다. 프로그램이 처음 두 연결을 열어 둔 채로 `ss`를 실행합니다. 리눅스에서는 `Recv-Q`가 2, `Send-Q`가 1로 나옵니다.

커널은 `Recv-Q`가 `Send-Q`보다 **클 때** 대기열이 꽉 찼다고 봅니다. 연결 하나가 기다릴 때는 두 값이 같으니 하나를 더 받습니다. 앞에서 본 1025와 1024도 같은 이유입니다. 이대로 두면 세 번째 접속은 코드에 정한 5초를 기다리다 끝납니다.

## 한 자리가 금방 비어도 왜 1초나 걸릴까

이번에는 `Timer` 줄 맨 앞의 `#`과 공백을 지우고 다시 실행합니다. 세 번째 접속을 시도하고 약 0.2초 뒤에 서버가 연결 하나를 꺼냅니다. 그럼 세 번째 접속에도 0.2초가 걸릴까요?

리눅스 4.10부터는 accept queue가 꽉 찼을 때 새로 온 SYN을 커널이 버립니다. 잠시 뒤에 자리가 나도 커널에는 그 SYN이 남아 있지 않습니다. 클라이언트가 다시 보내야 합니다.

```spans
title: 첫 SYN을 버린 뒤 다시 받기까지
axis: { from: 0, to: 1000, step: 200, unit: ms }
rows:
  - t: accept queue
    bars:
      - { from: 0, to: 200, t: 가득 참, tone: red }
      - { from: 200, to: 1000, t: 한 자리 비어 있음, tone: green }
  - t: 세 번째 접속
    bars:
      - { from: 0, to: 1000, t: SYN-ACK을 기다림, tone: orange }
foot: 0ms에 보낸 SYN에는 답이 없고, 1000ms 무렵에 SYN을 다시 보냅니다.
```

리눅스 클라이언트는 보통 첫 SYN을 보내고 1초를 기다립니다. 자리가 빈 뒤에도 0.8초를 더 기다리는 셈입니다.

리눅스 6.5부터는 기본 설정을 쓰는 클라이언트가 처음 몇 번은 1초 간격으로 SYN을 다시 보냅니다. 이전 버전에서는 기다리는 시간이 1초, 2초, 4초로 두 배씩 늘었습니다. 그래서 첫 SYN을 보낸 뒤 1초와 3초 무렵에 SYN을 다시 보냈습니다.

위 코드에서 `0.2`를 `2.2`로 바꿔 보세요. 1초와 2초 무렵에는 여전히 자리가 없습니다. 3초쯤 지나서 다시 보낸 SYN에야 서버가 답할 수 있습니다.

SYN에 답한 뒤 마지막 ACK가 오기 전에 대기열이 찰 수도 있습니다. 기본 설정에서 리눅스 서버는 이 ACK를 무시할 수 있습니다. 클라이언트 쪽에서는 이미 접속에 성공한 터라 첫 요청의 답이 늦는 것처럼 보입니다.

## 이미 비어 버린 대기열은 어떻게 확인할까

네트워크에서 SYN을 잃어버려도 클라이언트는 똑같이 기다립니다. 접속 시간만으로는 어디서 SYN이 사라졌는지 모릅니다. 게다가 `ss`를 실행할 때쯤이면 프로그램이 밀린 연결을 다 가져갔을 수 있습니다.

이럴 때는 커널이 세어 둔 횟수를 봅니다. 다음은 리눅스 커널 문서에 실린 실험 결과입니다. 대기열을 채우고 `nstat -n`으로 그때까지의 값을 기록한 뒤 접속을 한 번 더 시도했습니다.

```console
$ nstat
#kernel
...
TcpExtListenOverflows           4                  0.0
TcpExtListenDrops               4                  0.0
...
```

`TcpExtListenOverflows`는 accept queue가 꽉 차서 새 연결을 받지 못할 때 올라갑니다. 이때 SYN을 버리면 `TcpExtListenDrops`도 올라갑니다. 메모리를 할당하지 못해 패킷을 버릴 때처럼 뒤의 값만 오를 때도 있습니다.

이 실험에서는 **접속 한 번에 SYN을 네 번** 보냈습니다. 대기열이 계속 꽉 차 있어서 커널이 네 번 다 버렸습니다.

`nstat`는 기본으로 지난번에 기록한 값과의 차이를 보여 줍니다. 누적값을 보려면 `nstat -asz TcpExtListenOverflows TcpExtListenDrops`를 씁니다. 주기적으로 읽어 두면 접속이 느렸던 시간에 두 값도 함께 늘었는지 알 수 있습니다.

여기에는 다른 포트에서 버린 횟수도 섞입니다. 같은 시간대에 찍은 `ss -ltn`에서 어느 포트의 `Recv-Q`가 한도에 가까웠는지 찾아봅니다.

## 한도를 늘리면 될까

접속이 잠깐 몰리고 곧 대기열이 빈다면 한도를 늘려 볼 만합니다. 커널은 프로그램이 `listen()`에 넘긴 `backlog`와 `net.core.somaxconn` 중 작은 값을 씁니다. `somaxconn`의 기본값은 리눅스 5.4부터 4096입니다.

리눅스에서 nginx의 HTTP `listen` 설정은 기본으로 `backlog`를 511로 잡습니다. Redis 8.0의 설정 파일에도 `tcp-backlog 511`이라고 적혀 있습니다. 프로그램이 511을 요청했다면 `somaxconn`을 4096에서 더 올려도 `Send-Q`는 511 그대로입니다.

반대로 `Recv-Q`가 좀처럼 줄지 않는다면 프로그램이 언제 다음 `accept()`를 부르는지 봅니다. 가령 한 번에 요청 하나를 처리하는 서버가 데이터베이스의 답을 기다리는 동안에는 새 연결을 꺼내지 못합니다. 이때는 한도를 늘려도 기다리는 연결만 많아집니다.

> [!WARNING]
> SYN flood는 접속 요청만 잔뜩 보내고 마지막 ACK를 보내지 않아 SYN queue를 채우는 공격입니다. SYN cookie를 쓰면 서버는 요청마다 정보를 저장하는 대신 SYN-ACK에 확인할 값을 담아 보냅니다. 돌아온 ACK로 그 값을 확인합니다. 이렇게 아낄 수 있는 자리는 SYN queue 쪽입니다. `accept()`를 기다리는 연결은 그대로 남습니다.
