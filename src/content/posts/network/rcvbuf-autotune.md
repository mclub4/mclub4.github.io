---
title: "1Gbps 회선인데 해외 서버 다운로드는 왜 느릴까"
description: "TCP 연결 하나의 속도는 받기 창을 왕복 시간으로 나눈 값을 넘지 못합니다. 앱이 받기 버퍼를 고정했는지 ss로 확인하고 푸는 법을 다룹니다."
category: network
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "TCP 연결 하나는 받는 쪽이 알린 받기 창만큼 보낸 뒤 ACK를 기다립니다. 그래서 속도는 창 ÷ 왕복 시간(RTT)을 넘지 못하고, 회선을 채우려면 창이 대역폭 × RTT(BDP)보다 커야 합니다."
  - "리눅스는 tcp_rmem 범위 안에서 받기 버퍼를 자동으로 키웁니다. 앱이 connect() 전에 SO_RCVBUF를 지정하면 그 소켓은 자동 조정을 하지 않고, 창은 버퍼 한도(지정값의 두 배)의 일부에 묶입니다."
  - "받는 서버에서 ss -tmi의 rb가 긴 전송 내내 그대로면 앱의 버퍼 고정을 뺍니다. rb가 tcp_rmem 최댓값에 붙어 있으면 최댓값을 BDP의 두 배 이상(창 비율 50% 기준)으로 올립니다."
tags: [TCP, 받기 창, BDP, tcp_rmem, SO_RCVBUF, ss]
needs: [tcp-loss, slow-start, socket-kernel]
next: [mtu-black-hole, syn-port-reuse]
sources:
  - { t: "Netflix 기술 블로그, Investigation of a Cross-regional Network Performance Issue", u: "https://netflixtechblog.com/investigation-of-a-cross-regional-network-performance-issue-422d6218fdf1" }
  - { t: "리눅스 커밋 697a6c8cec03, tcp: increase the default TCP scaling ratio", u: "https://github.com/torvalds/linux/commit/697a6c8cec03" }
  - { t: "리눅스 6.12 문서: ip-sysctl의 tcp_rmem", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst?plain=1#L719-L736" }
  - { t: "리눅스 6.12 소스: tcp_measure_rcv_mss()와 tcp_rcv_space_adjust()", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_input.c#L222-L789" }
  - { t: "Linux 매뉴얼: tcp(7)", u: "https://man7.org/linux/man-pages/man7/tcp.7.html" }
---

사무실 회선은 1Gbps입니다. 같은 지역 서버에서는 큰 파일이 금방 내려오는데, 바다 건너 서버에서 받으면 속도가 기대의 몇 분의 일에 그칩니다. 회선 사용률은 낮고 재전송도 거의 없습니다.

어느 회사의 사고 보고서([Netflix](https://netflixtechblog.com/investigation-of-a-cross-regional-network-performance-issue-422d6218fdf1))에도 비슷한 장면이 나옵니다. 유럽 서버에서 데이터를 받는 미국 동부의 앱이 커널을 6.5.13에서 6.6.10으로 올린 뒤 30초 시간 제한에 걸렸습니다. 10MB를 받는 재현에서는 22초가 39초로 늘었습니다.

이 글을 읽으면 연결 하나의 최대 속도를 계산하고, 받는 서버에서 받기 창이 작게 묶였는지 확인할 수 있습니다.

## 연결 하나는 창만큼 보내고 기다립니다

TCP에서 받는 쪽은 버퍼에 남은 자리를 받기 창(receive window)으로 알립니다. 보내는 쪽은 ACK를 받지 못한 데이터가 창 크기에 이르면 더 보내지 않습니다. ACK는 데이터를 보낸 뒤 왕복 시간(RTT)이 지나야 돌아옵니다.

그래서 연결 하나의 속도는 창 ÷ RTT를 넘지 못합니다. 회선을 다 쓰려면 창이 대역폭 × RTT보다 커야 합니다. 이 곱을 대역폭 지연 곱(BDP)이라고 합니다. [RFC 7323](https://www.rfc-editor.org/rfc/rfc7323.html#section-1.1)은 TCP 헤더의 창 칸이 16비트라서 BDP가 64KiB를 넘으면 창이 처리량을 막는다고 설명합니다. 그래서 창에 곱하는 배율(window scale) 옵션을 둡니다.

1Gbps와 RTT 80ms로 계산합니다. 1Gbps는 초당 125,000,000바이트이므로 BDP는 125,000,000 × 0.08 = 10,000,000바이트입니다. 창이 65,536바이트(64KiB)라면 65,536 ÷ 0.08 = 초당 819,200바이트, 약 6.6Mbit/s가 상한입니다. RTT가 1ms인 가까운 서버라면 같은 창으로도 약 524Mbit/s가 나옵니다.

```bars
title: RTT 80ms에서 연결 하나의 최대 속도
desc: "창 ÷ RTT로 계산한 상한입니다. 3MiB는 6MiB 버퍼의 절반입니다."
scale: log
rows:
  - { t: 창 64KiB, v: 6.6, label: 6.6Mbit/s, tone: red }
  - { t: 창 3MiB, v: 315, label: 315Mbit/s, tone: orange }
  - { t: 창 10MB, v: 1000, label: 1Gbit/s, tone: green }
```

## 앱이 버퍼를 정하면 커널은 키우지 않습니다

리눅스 6.12는 받기 버퍼를 `net.ipv4.tcp_rmem`의 가운데 값(기본 131,072바이트)에서 시작합니다. 그리고 왕복 한 번마다 앱이 읽은 양을 보고 키웁니다. 이 자동 조정의 상한이 `tcp_rmem`의 마지막 값입니다. 기본값은 메모리 크기에 따라 131,072바이트에서 6MiB 사이입니다.

[ip-sysctl 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst?plain=1#L731-L736)는 `setsockopt()`로 `SO_RCVBUF`를 지정한 소켓은 자동 조정을 하지 않는다고 적습니다. [tcp(7)](https://man7.org/linux/man-pages/man7/tcp.7.html)에 따르면 이 옵션은 `connect()`나 `listen()` 전에 지정해야 효과가 있습니다. 커널이 요청값의 두 배를 한도로 저장한다는 점은 [소켓 글](/posts/socket-kernel/)에서 다뤘습니다. 앱이 65,536을 지정하면 한도는 131,072바이트로 고정됩니다.

버퍼가 모두 창이 되지는 않습니다. 버퍼에는 데이터와 함께 `sk_buff` 구조체가 차지한 메모리도 쌓이기 때문입니다. 그래서 커널은 버퍼 크기에 비율을 곱해 창을 정합니다. 6.5까지는 `tcp_adv_win_scale`(기본 1)이 이 비율을 2분의 1로 정했습니다. 131,072바이트 버퍼라면 창은 65,536바이트입니다.

## 6.6에서 같은 설정의 창이 줄었습니다

6.6은 [`tcp_adv_win_scale`을 쓰지 않고](https://github.com/torvalds/linux/commit/dfa2f0483360) `scaling_ratio`를 씁니다. 받은 패킷의 데이터 길이를 그 패킷이 차지한 메모리로 나눠 비율로 삼습니다. 처음에는 잴 패킷이 없어서 4KiB 페이지에 데이터 1,200바이트가 든다고 가정했고, 이 비율은 약 25%입니다.

자동 조정하는 소켓은 나중에 잰 비율로 창 상한을 다시 계산합니다. 하지만 `SO_RCVBUF`로 고정한 소켓은 처음 비율에 묶였습니다. [패치 설명](https://github.com/torvalds/linux/commit/697a6c8cec03)에는 처음 창이 약 28k였다고 적혀 있습니다. Netflix의 앱은 Kafka Connect였고, 받기 버퍼 64KiB는 그 기본 설정이었습니다.

```timeline
title: SO_RCVBUF를 고정한 소켓의 창
events:
  - at: 6.5까지
    t: 버퍼의 2분의 1
    d: "`tcp_adv_win_scale` 기본값 1"
  - at: "6.6"
    t: 버퍼의 약 4분의 1
    d: 처음 비율 25%에 창 상한이 묶임
    tone: red
  - at: 6.10, 6.6.33
    t: 버퍼의 2분의 1
    d: 처음 비율을 50%로 올림
    tone: green
  - at: 6.11, 6.6.48
    t: 잰 비율을 따름
    d: 그래도 버퍼 한도를 넘지 못함
```

커밋 697a6c8cec03이 처음 비율을 50%로 올려 6.5 때의 창을 되찾았습니다. 메인라인은 6.10부터, 6.6 계열은 6.6.33부터 들어 있습니다. 6.11부터(6.6 계열은 6.6.48부터)는 고정한 소켓도 잰 비율로 창 상한을 다시 계산합니다([05f76b2d634e](https://github.com/torvalds/linux/commit/05f76b2d634e), [a2cbb1603943](https://github.com/torvalds/linux/commit/a2cbb1603943)). 그래도 창은 버퍼 한도 131,072바이트보다 작아서 80ms 경로의 상한은 약 13Mbit/s 아래입니다.

## 받는 서버에서 rb와 창을 봅니다

RTT가 긴 경로의 HTTPS 서버에 1,000,000,000바이트짜리 파일을 둡니다. 여기서는 `files.example.com`(203.0.113.20)의 `/1GB.bin`입니다.

아래 스크립트는 그 파일을 받은 뒤 버퍼 한도를 찍고, 두 번째 인자를 주면 `connect()` 전에 `SO_RCVBUF`를 그 값으로 지정합니다. 내려받을 리눅스 서버의 Bash에서 빈 작업 폴더를 만들고 저장합니다.

```bash
work=$(mktemp -d /tmp/rcvbuf.XXXXXXXX) && cd "$work" &&
cat > dl.py <<'PY'
import socket, ssl, sys
from urllib.parse import urlsplit

url = urlsplit(sys.argv[1])
sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
if len(sys.argv) > 2:
    # connect() 전에 지정해야 자동 조정이 꺼집니다
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, int(sys.argv[2]))
sock.connect((url.hostname, 443))
tls = ssl.create_default_context().wrap_socket(sock, server_hostname=url.hostname)
req = f"GET {url.path} HTTP/1.1\r\nHost: {url.hostname}\r\nConnection: close\r\n\r\n"
tls.sendall(req.encode())
while tls.recv(1 << 20):
    pass
print(f"rb={tls.getsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF)}")
PY
```

같은 서버의 작업 폴더에서 버퍼를 64KiB로 고정해 받습니다. 끝나면 커널이 저장한 한도가 찍힙니다.

```console
$ python3 dl.py https://files.example.com/1GB.bin 65536
rb=131072
```

받는 동안 같은 서버의 다른 터미널에서 이 연결을 봅니다. `-m`은 소켓 메모리(`skmem`)를, `-i`는 TCP 내부 값을 보여 줍니다. 필요한 칸만 `grep`으로 고릅니다. 아래는 [ss(8)](https://man7.org/linux/man-pages/man8/ss.8.html)과 [ss.c](https://git.kernel.org/pub/scm/network/iproute2/iproute2.git/tree/misc/ss.c?h=v7.4.0#n2728)의 출력 형식에 본문의 계산값을 넣은 예시입니다. 잰 비율이 처음 값 50%와 같다고 놓았습니다.

```console
$ ss -tmi dst 203.0.113.20 \
    | grep -oE '\brb[0-9]+|\brtt:[0-9.]+|rcv_space:[0-9]+|rcv_wnd:[0-9]+'
rb131072
rtt:80
rcv_space:65536
rcv_wnd:65536
```

`rb`는 받기 버퍼 한도(바이트), `rtt`는 왕복 시간(ms)입니다. `rcv_wnd`는 지금 알리는 창이고 커널 6.2, iproute2 6.6부터 보입니다. `rcv_space`는 한 RTT 동안 앱이 읽은 양으로, 자동 조정이 버퍼를 키울 때 쓰는 값입니다.

자동 조정하는 소켓도 131,072에서 시작하므로 전송이 몇 초 이어진 뒤에도 `rb`가 그대로인지 봅니다. 그렇다면 앱이 버퍼를 고정한 것입니다. 보내는 서버의 `ss -ti`라면 `rwnd_limited:` 칸에 받기 창 때문에 멈춘 시간과 비율이 나옵니다.

남이 만든 앱이라면 설정에서 받기 버퍼 항목을 찾습니다. Kafka 4.4 consumer의 `receive.buffer.bytes`는 [기본값이 65,536](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/ConsumerConfig.java#L522-L525)이고 `-1`이면 OS 기본값을 씁니다. 기본값을 `-1`로 바꾸자는 [KAFKA-16496](https://issues.apache.org/jira/browse/KAFKA-16496)은 아직 열려 있습니다.

## 버퍼 고정을 빼고 최댓값을 봅니다

작업 폴더에서 두 번째 인자 없이 다시 받습니다. 아래 출력은 손실 없는 경로를 놓고 계산한 예상입니다.

```console
$ sysctl net.ipv4.tcp_rmem
net.ipv4.tcp_rmem = 4096	131072	6291456
$ python3 dl.py https://files.example.com/1GB.bin
rb=6291456
```

`rb`가 `tcp_rmem` 최댓값 6,291,456(6MiB)에 붙었습니다. 비율 50%로 보면 창은 약 3MiB이고 상한은 3,145,728 ÷ 0.08초, 약 315Mbit/s입니다. `rb`가 최댓값에 붙어 있으면 자동 조정이 이 상한에 막혔다는 뜻입니다.

창이 BDP 10,000,000바이트에 닿으려면 비율 50% 기준으로 버퍼가 20,000,000바이트 필요합니다. 여유를 두어 33,554,432바이트(32MiB)로 올립니다. 보내는 서버의 `tcp_wmem` 최댓값(기본 4MiB 이하)도 BDP보다 작으면 거기서 다시 막힙니다. 같은 터미널에서 원래 값을 작업 폴더에 저장한 뒤 바꿉니다.

```console
$ sysctl -n net.ipv4.tcp_rmem > "$work/tcp_rmem.orig"
$ sudo sysctl -w net.ipv4.tcp_rmem="4096 131072 33554432"
net.ipv4.tcp_rmem = 4096 131072 33554432
```

window scale 값은 [연결을 맺을 때](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c#L207-L250) `tcp_rmem` 최댓값을 보고 정합니다. 그래서 이미 맺은 연결이 아니라 새 연결로 확인합니다. 같은 작업 폴더에서 다시 받고 `awk`로 예전 최댓값과 견줍니다. 결과는 계산한 예상입니다.

```console
$ python3 dl.py https://files.example.com/1GB.bin |
  awk -F= '{print ($2 > 6291456) ? "예전 최댓값보다 큼" : "예전 최댓값 이하"}'
예전 최댓값보다 큼
```

> [!WARNING]
> `tcp_rmem` 최댓값은 이 서버에서 자동 조정하는 모든 TCP 소켓의 한도입니다. 멀리 있는 곳에서 동시에 많이 받는 서버라면 연결마다 버퍼가 그만큼 커질 수 있습니다. 한 대에 먼저 적용하고 메모리 사용량을 지켜봅니다.

시험이 끝나면 같은 터미널에서 원래 값으로 되돌리고 작업 폴더를 지웁니다. `sysctl -w`로 바꾼 값은 재부팅하면 사라지므로, 계속 쓸 값은 `/etc/sysctl.d/` 아래 파일에 적습니다.

```console
$ sudo sysctl -w net.ipv4.tcp_rmem="$(cat "$work/tcp_rmem.orig")"
net.ipv4.tcp_rmem = 4096	131072	6291456
$ cd / && rm -r -- "$work"
```
