---
title: "출발지 포트가 다 떨어지기 전에 connect()는 왜 먼저 느려질까"
description: "같은 목적지로 연결을 많이 여는 리눅스 서버에서 포트 범위의 절반을 넘기면 connect()가 느려지는 이유와, bind() 순서와 소켓 옵션으로 막는 법을 봅니다."
category: network
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "리눅스 6.12는 출발지 포트를 정하지 않은 connect()에서 범위의 짝수 포트를 먼저 훑고 홀수로 넘어갑니다. 기본 범위에서 한 출발지 IP가 같은 목적지로 14,116개를 넘게 쓰면 connect()마다 짝수 포트를 모두 확인합니다."
  - "bind(주소, 0)을 먼저 부르면 목적지와 관계없이 포트 하나를 통째로 잡습니다. IP_BIND_ADDRESS_NO_PORT(리눅스 4.2부터)를 켜면 포트 고르기가 connect()로 미뤄집니다."
  - "리눅스 6.8부터는 IP_LOCAL_PORT_RANGE를 준 소켓에서 홀짝을 나누지 않고 훑습니다. NAT 게이트웨이 뒤라면 그 장비의 포트 한도도 따로 봅니다."
tags: [임시 포트, connect, bind, IP_BIND_ADDRESS_NO_PORT, IP_LOCAL_PORT_RANGE, NAT 게이트웨이]
needs: [time-wait, nat-conntrack]
next: [fd-limit-layers, syn-port-reuse]
sources:
  - { t: "Cloudflare, connect() - why are you so slow?", u: "https://blog.cloudflare.com/linux-transport-protocol-port-selection-performance/" }
  - { t: "Cloudflare, 임시 포트 고갈과 bind-before-connect", u: "https://blog.cloudflare.com/how-to-stop-running-out-of-ephemeral-ports-and-start-to-love-long-lived-connections/" }
  - { t: "리눅스 6.12 소스: __inet_hash_connect()의 포트 고르기", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inet_hashtables.c#L994-L1089" }
  - { t: "Linux 매뉴얼: IP_LOCAL_PORT_RANGE(2const)", u: "https://man7.org/linux/man-pages/man2/IP_LOCAL_PORT_RANGE.2const.html" }
  - { t: "AWS VPC 문서: NAT 게이트웨이의 목적지별 동시 연결 수", u: "https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html" }
---

캐시 서버가 갑자기 인기를 끈 파일을 원본 서버 한 곳에서 한꺼번에 받아 옵니다. 같은 목적지로 새 TCP 연결이 쏟아지는데 `Cannot assign requested address` 오류는 아직 없습니다. 그런데 커널이 쓰는 CPU가 늘고 `connect()` 한 번이 눈에 띄게 오래 걸립니다.

어느 회사의 운영기([Cloudflare](https://blog.cloudflare.com/linux-transport-protocol-port-selection-performance/), 2024년 2월)가 이 현상을 잰 결과가 있습니다. 이 회사는 한 목적지로 연결을 5만 개 넘게 여는 일이 있어 출발지 IP를 하나로 줄이는 시험을 했습니다. 시험 장비에서 연결 7만 개를 돌리자 절반이 넘는 `connect()`가 느린 쪽에 들었습니다.

## 리눅스는 짝수 포트를 먼저 다 훑습니다

프로그램이 출발지 포트를 정하지 않고 `connect()`를 부르면 커널이 [임시 포트](/posts/time-wait/) 범위에서 하나를 고릅니다. 기본 범위 32768~60999에는 28,232개가 있습니다. 리눅스 6.12에서 이 일은 [`__inet_hash_connect()`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inet_hashtables.c#L1022-L1089)가 맡습니다.

이 함수는 목적지마다 달라지는 위치에서 출발해 **범위 첫 번호와 홀짝이 같은 포트만** 두 칸씩 건너뛰며 봅니다. 기본 범위는 32768에서 시작하니 짝수 포트입니다. 아무도 안 쓰는 포트를 만나면 바로 가져갑니다. 이미 쓰는 포트라면 `__inet_check_established()`로 같은 목적지와의 연결이 그 포트에 있는지 확인합니다. 출발지 IP와 포트, 목적지 IP와 포트 네 값(4-튜플)이 겹치면 다음 포트로 갑니다.

짝수를 한 바퀴 다 돌아도 없을 때만 홀수 포트로 넘어갑니다. 짝수와 홀수는 14,116개씩입니다.

```ring
title: 같은 목적지로 짝수 칸을 다 쓰고 있을 때
size: 8
cells: [{ t: 1 사용, tone: red }, { t: 5 빈칸, tone: green }, { t: 2 사용, tone: red }, 빈칸, { t: 3 사용, tone: red }, 빈칸, { t: 4 사용, tone: red }, 빈칸]
marks:
  - { at: 0, t: 여기서 출발, tone: red }
  - { at: 1, t: 다섯 번째에 찾음, tone: green }
center: "포트 32768부터 8칸\n숫자는 확인 순서"
```

빈 홀수 칸이 바로 옆에 있어도 짝수 네 칸을 다 확인한 뒤에야 다섯 번째로 홀수 칸에 닿습니다. 실제 범위에서는 이 네 칸이 14,116칸입니다. 그래서 같은 목적지로 범위의 절반을 넘게 쓰는 순간부터 `connect()`마다 이만큼 확인합니다.

소스 주석에 따르면 `bind()`의 포트 고르기는 반대로 홀수부터 봅니다. Cloudflare 글은 `connect()`를 많이 쓰는 프로그램과 `bind()`를 많이 쓰는 프로그램이 같은 포트를 두고 부딪히지 않게 나눴다고 설명합니다. 쓰는 포트가 범위의 절반을 넘지 않으면 이 나누기는 잘 동작합니다.

## 목적지 하나로 몇 개를 쓰는지 셉니다

연결을 여는 서버에서 한 목적지로 가는 TCP 소켓을 상태와 관계없이 셉니다. 목적지별로 세는 자세한 방법은 [TIME_WAIT 글](/posts/time-wait/)에 있습니다. 아래 출력은 이 서버가 원본 서버 `198.51.100.20:443`에 초당 300개씩 새로 접속하고 매번 먼저 닫는다고 놓은 예시입니다.

```console
$ ss -Htan state all '( dst 198.51.100.20 and dport = :443 )' | wc -l
18000
```

먼저 닫은 쪽 소켓은 리눅스에서 60초 동안 `TIME_WAIT`로 남습니다. 300 × 60 = 18,000개가 늘 포트를 잡고 있습니다. 14,116보다 많으니 느린 구간에 들어섰습니다. 28,232보다는 적어서 아직 오류는 나지 않습니다.

같은 서버에서 `sudo perf top`을 실행해 커널 함수 목록 위쪽을 봅니다. `__inet_hash_connect`와 `__inet_check_established`가 올라와 있으면 이 경우입니다. Cloudflare가 운영 서버에서 뜬 flame graph에서도 샘플 대부분이 `__inet_hash_connect`에 있었고 `__inet_check_established`도 많았습니다.

## bind()를 먼저 부르면 포트를 통째로 잡습니다

출발지 IP를 직접 고르려고 `connect()` 전에 `bind(출발지 IP, 0)`을 부르는 프로그램이 있습니다. 포트 0은 커널에게 포트를 골라 달라는 뜻입니다. 이 순서를 bind-before-connect라고 부릅니다.

`bind()`를 부를 때 커널은 이 소켓을 어디에 연결할지 모릅니다. `listen()`으로 접속을 받을 수도 있으니 [Cloudflare의 다른 글](https://blog.cloudflare.com/how-to-stop-running-out-of-ephemeral-ports-and-start-to-love-long-lived-connections/)대로 그 주소에서 아무도 안 쓰는 포트를 줍니다. 그래서 목적지가 서로 달라도 연결 하나가 포트 하나를 차지합니다. 범위가 다 차면 `bind()`가 `EADDRINUSE`로 실패합니다.

```compare
title: 출발지 IP를 직접 고를 때
panels:
  - t: "bind(IP, 0) 다음 connect()"
    tone: red
    steps:
      - bind() | 아무도 안 쓰는 포트를 고릅니다
      - connect() | 그 포트로 연결합니다
      - 결과 | 목적지가 달라도 포트를 나눠 쓰지 못합니다
  - t: IP_BIND_ADDRESS_NO_PORT를 켠 뒤
    tone: green
    steps:
      - bind() | 주소만 정하고 포트는 비워 둡니다
      - connect() | 목적지를 보고 포트를 고릅니다
      - 결과 | 4-튜플이 다르면 같은 포트를 나눠 씁니다
```

리눅스 4.2에 들어온 [`IP_BIND_ADDRESS_NO_PORT`](https://man7.org/linux/man-pages/man2/IP_BIND_ADDRESS_NO_PORT.2const.html)를 켜면 오른쪽처럼 됩니다. 포트가 모자라면 이때는 `connect()`가 `EADDRNOTAVAIL`로 실패합니다.

같은 서버에서 두 방식이 섞이면 효과가 줄어듭니다. 6.12의 `__inet_hash_connect()`는 `bind()`로 잡힌 포트를 4-튜플 확인 없이 건너뜁니다. 그래서 옵션 없이 `bind()`한 소켓이 많을수록 나머지 연결이 쓸 포트도 줄어듭니다.

## 범위를 소켓에 주면 홀짝을 나누지 않습니다

[`IP_LOCAL_PORT_RANGE`](https://man7.org/linux/man-pages/man2/IP_LOCAL_PORT_RANGE.2const.html)는 리눅스 6.3에 들어온 소켓 옵션입니다. 그 소켓이 쓸 포트 범위를 시스템 범위 안에서 좁힙니다. 리눅스 6.8부터는 이 옵션이 있는 소켓에서 홀짝을 나누지 않습니다. 홀짝을 가리지 않는 위치에서 출발해 한 칸씩 훑습니다. 6.3부터 6.7까지는 범위만 좁아지고 첫 번호와 같은 홀짝부터 훑는 순서는 그대로입니다.

시스템 범위를 그대로 넘겨도 이 동작이 켜집니다. Cloudflare는 이렇게 바꾼 뒤 사용자 공간에서 범위를 직접 옮겨 가던 방법과 비슷하거나 조금 나은 속도를 쟀습니다. 앱 코드에서 두 옵션을 함께 쓰는 파이썬 예입니다. 상수는 리눅스 [`linux/in.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/in.h#L129-L167)의 값입니다.

```python
import socket
import struct

IP_BIND_ADDRESS_NO_PORT = 24  # linux/in.h, 리눅스 4.2부터
IP_LOCAL_PORT_RANGE = 51      # linux/in.h, 리눅스 6.3부터

with open("/proc/sys/net/ipv4/ip_local_port_range") as f:
    lo, hi = map(int, f.read().split())

s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.IPPROTO_IP, IP_BIND_ADDRESS_NO_PORT, 1)
# 아래 16비트는 첫 번호, 위 16비트는 끝 번호
s.setsockopt(socket.IPPROTO_IP, IP_LOCAL_PORT_RANGE,
             struct.pack("=I", lo | (hi << 16)))
s.bind(("192.0.2.10", 0))
s.connect(("198.51.100.20", 443))
```

출발지 IP를 늘리는 방법도 있습니다. 4-튜플의 출발지 IP가 달라지면 같은 목적지로도 포트 범위를 한 벌 더 씁니다. 이때도 연결마다 출발지를 고르는 `bind()` 앞에 `IP_BIND_ADDRESS_NO_PORT`를 켭니다.

## 범위를 넓힐 때는 원래 값을 적어 둡니다

코드를 바로 고칠 수 없으면 범위를 넓혀 절반 지점을 뒤로 미룹니다. 넓힐 범위에서 서버가 이미 듣고 있는 포트부터 찾습니다. 여러 대라면 한 대에서 먼저 바꿉니다. 연결을 여는 서버에서 빈 작업 폴더를 만들고 지금 값을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
sysctl -n net.ipv4.ip_local_port_range | tee range.orig &&
ss -Hlntu |
  awk '{n = split($5, a, ":"); p = a[n]} p >= 10240 && p < 32768 {print p}' | sort -un
```

마지막 명령은 새로 넣을 10240~32767 구간에서 TCP나 UDP로 듣는 포트를 보여 줍니다. 아무것도 나오지 않을 때만 바꿉니다. 나온다면 그 포트를 피해 범위를 다시 정합니다. 넓힌 범위가 이 서버로 들어오는 연결을 받는 포트(예: 쿠버네티스 노드의 [NodePort 기본 범위](https://kubernetes.io/docs/concepts/services-networking/service/#type-nodeport) 30000~32767)와 겹치면 `net.ipv4.ip_local_reserved_ports`로 뺍니다. [커널 문서](https://docs.kernel.org/6.12/networking/ip-sysctl.html)대로 여기 적힌 포트는 범위 안이어도 자동 할당에서 건너뛰고, 문서는 양 끝의 홀짝을 다르게 두라고도 권합니다.

```console
$ sudo sysctl -q -w net.ipv4.ip_local_port_range="10240 60999"
$ sysctl net.ipv4.ip_local_port_range
net.ipv4.ip_local_port_range = 10240	60999
```

이제 범위는 60,999 − 10,240 + 1 = 50,760개, 절반은 25,380개입니다. 앞의 18,000개는 짝수 포트 안에 들어갑니다. 같은 `ss` 명령으로 이 목적지의 소켓 수가 25,380보다 적은지 보고, `perf top`에서 두 함수가 내려갔는지 확인합니다.

`sysctl -w`로 바꾼 값은 재부팅하면 사라집니다. 되돌릴 때는 같은 셸에서 저장한 값을 다시 넣고 작업 폴더를 지웁니다.

```console
$ sudo sysctl -q -w net.ipv4.ip_local_port_range="$(cat range.orig)"
$ sysctl net.ipv4.ip_local_port_range
net.ipv4.ip_local_port_range = 32768	60999
$ cd / && rm -r -- "$work"
```

## NAT 게이트웨이 뒤라면 그쪽 포트를 먼저 봅니다

서버가 NAT 게이트웨이를 거쳐 나간다면 게이트웨이가 출발지 포트를 다시 골라 연결 추적 표에 적습니다. 이 표의 뜻은 [NAT와 conntrack 글](/posts/nat-conntrack/)에 있습니다. 서버의 포트가 넉넉해도 게이트웨이의 포트가 먼저 떨어질 수 있습니다.

[AWS NAT 게이트웨이](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html)는 IPv4 주소 하나로 목적지(IP, 포트, 프로토콜)마다 동시 연결 55,000개까지 받습니다. 주소는 8개까지 붙일 수 있어 같은 목적지로 최대 440,000개입니다. 공인 NAT 게이트웨이에 붙일 수 있는 탄력적 IP는 기본 2개이고 한도를 늘려 달라고 요청해야 더 붙습니다. 포트를 못 고르면 CloudWatch의 [`ErrorPortAllocation`](https://docs.aws.amazon.com/vpc/latest/userguide/metrics-dimensions-nat-gateway.html)이 0보다 커집니다.
