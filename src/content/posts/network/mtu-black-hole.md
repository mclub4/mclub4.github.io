---
title: "ping은 되는데 큰 파일만 멈출 때"
description: "VPN을 연결한 뒤 SSH에서 긴 출력만 멈춘다면 ping으로 패킷 크기를 바꿔 가며 어디까지 통하는지 확인합니다."
category: network
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "VPN 터널의 MTU가 1420바이트라면 작은 `ping`은 통해도 쪼갤 수 없는 1500바이트짜리 IPv4 패킷은 막힙니다."
  - "큰 `ping`에 답이 없으면 요청이 상대에게 도착했는지, 상대가 응답을 보냈는지 확인합니다."
  - "서버가 패킷을 줄일 수 있도록 터널 MTU를 확인하고 라우터의 오류(ICMP type 3 code 4)가 서버까지 돌아오게 합니다."
tags: [MTU, MSS, VPN, ping, ICMP, PMTUD]
needs: [tcp-handshake]
next: [tcpdump-read, traceroute-stars]
sources:
  - { t: "RFC 792, ICMP 요청과 응답", u: "https://www.rfc-editor.org/rfc/rfc792.html" }
  - { t: "RFC 1191, IPv4 경로 MTU 찾기", u: "https://www.rfc-editor.org/rfc/rfc1191.html" }
  - { t: "RFC 2923 §2.1과 §2.3, TCP 재전송과 경로 MTU 조정 기록", u: "https://www.rfc-editor.org/rfc/rfc2923.html" }
  - { t: "iputils 20240117, IPv4 ping의 패킷 크기와 오류 출력", u: "https://raw.githubusercontent.com/iputils/iputils/20240117/ping/ping.c" }
  - { t: "WireGuard 소스, 리눅스 wg-quick의 set_mtu_up 함수", u: "https://raw.githubusercontent.com/WireGuard/wireguard-tools/v1.0.20260223/src/wg-quick/linux.bash" }
---

두 사무실을 VPN으로 연결한 뒤부터 큰 파일을 내려받으면 중간에 멈춥니다. 내 컴퓨터에서 서버에 `ping`을 보내면 답이 옵니다. SSH로 서버에 로그인해서 `pwd`를 치면 현재 폴더 이름도 바로 뜹니다. 그런데 서버에서 파일 목록을 보려고 `ls -al /usr/bin`을 치면 화면이 멈춥니다.

서버에 다시 접속해서 이번에는 `ls -al /usr/bin | wc -l`을 쳐 봅니다. 오류 없이 줄 수가 바로 나온다면 서버는 파일 목록을 끝까지 읽은 셈입니다. 달라진 건 **서버가 내 컴퓨터로 보내는 양**입니다. 긴 목록 대신 숫자 한 줄만 보냈습니다.

## ping으로 몇 바이트를 보냈을까

이번에는 서버에서 내 컴퓨터로 `ping`을 보냅니다. 파일을 내려받을 때와 같은 방향입니다. 내 컴퓨터가 VPN 너머에서 오는 IPv4 `ping`에 응답할 수 있어야 합니다. `192.0.2.10`은 내 컴퓨터의 주소로 바꿉니다.

리눅스 서버에서 크기를 바꿔 두 번 보냅니다. 아래는 iputils의 `ping` 소스와 [통계 출력 형식](https://raw.githubusercontent.com/iputils/iputils/20240117/ping/ping_common.c)을 따른 예시입니다.

```console
$ LC_ALL=C ping -4 -n -c 1 192.0.2.10
PING 192.0.2.10 (192.0.2.10) 56(84) bytes of data.
...
1 packets transmitted, 1 received, 0% packet loss, ...
...
$ LC_ALL=C ping -4 -n -c 1 -M do -s 1472 192.0.2.10
PING 192.0.2.10 (192.0.2.10) 1472(1500) bytes of data.
...
1 packets transmitted, 0 received, 100% packet loss, ...
```

작은 요청은 `1 received`, 큰 요청은 `0 received`입니다. 작은 요청에만 답이 왔습니다. 첫 줄은 보낼 크기만 알려 줍니다.

네트워크로 데이터를 보낼 때는 패킷이라는 단위로 나눕니다. `56(84)`에서 괄호 앞은 데이터 크기이고 괄호 안은 IP 패킷 전체 크기입니다. 데이터는 56바이트인데 패킷은 84바이트입니다.

나머지 28바이트는 헤더입니다. 헤더는 데이터를 보내는 데 필요한 정보를 앞에 붙인 부분입니다. 옵션이 없는 IPv4 헤더가 20바이트입니다. `ping`은 네트워크 상태나 오류를 알릴 때 쓰는 ICMP로 응답을 요청합니다. 이 요청에 헤더가 8바이트 더 붙습니다.

두 번째는 `-s`로 데이터 크기를 1472바이트로 늘렸습니다. 헤더까지 더하면 1500바이트입니다. [`-M do`](https://man7.org/linux/man-pages/man8/ping.8.html)는 요청 패킷을 쪼개지 못하게 합니다.

## 왜 하필 1500일까

네트워크 한 구간에서 쪼개지 않고 보낼 수 있는 IP 패킷의 최대 크기를 MTU라고 합니다. 일반 이더넷의 MTU는 1500바이트입니다.

SSH는 TCP로 데이터를 주고받습니다. TCP 연결을 맺을 때 양쪽은 패킷 하나에 담아 받을 수 있는 데이터의 최대 크기를 서로 알려 줍니다. 이 값이 MSS입니다.

IPv4와 TCP의 기본 헤더는 각각 20바이트입니다. 내 컴퓨터가 MTU 1500바이트를 기준으로 알리는 MSS는 `1500 - 20 - 20 = 1460`바이트입니다. [TCP 헤더에 옵션이 붙으면](https://www.rfc-editor.org/rfc/rfc6691.html) 보낼 때 그만큼 데이터를 덜 담습니다.

폴더 이름 한 줄을 보내는 데는 1460바이트까지 쓸 일이 드뭅니다. 반면 파일 목록이 길면 TCP가 패킷을 가득 채워 보낼 수 있습니다.

여기서 두 사무실을 잇는 VPN 터널이 문제가 됩니다. 터널 입구의 라우터는 원래 패킷을 새 패킷 안에 넣어 반대편 라우터로 보냅니다. 바깥 회선의 MTU도 1500바이트라면 꽉 찬 패킷에 새 헤더를 붙이는 순간 한도를 넘습니다.

```bars
title: 바깥 회선의 MTU가 1500바이트일 때
desc: 각 설정에서 쪼개지 않고 보낼 수 있는 원래 IP 패킷의 크기입니다.
rows:
  - { t: 터널 없음, v: 1500, label: 1500바이트, tone: gray }
  - { t: VXLAN, v: 1450, label: 1450바이트, tone: blue }
  - { t: WireGuard, v: 1420, label: 1420바이트, tone: green }
foot: VXLAN은 바깥 IPv4에 옵션이 없고 안쪽에 VLAN 태그가 없는 경우입니다. WireGuard는 리눅스 wg-quick의 자동 설정입니다.
```

가상 네트워크를 잇는 [VXLAN](https://www.rfc-editor.org/rfc/rfc7348.html)은 이 예에서 헤더에 50바이트를 더 씁니다. 바깥 IPv4 20바이트에 UDP 8바이트, VXLAN 8바이트, 안쪽 이더넷 14바이트를 더한 값입니다.

리눅스의 `wg-quick`은 [WireGuard](https://www.wireguard.com/protocol/) 터널 MTU를 자동으로 정할 때 80바이트를 빼 둡니다. 바깥에 IPv6를 쓸 수 있어 IP 헤더에 40바이트를 잡습니다. 여기에 UDP 헤더 8바이트, WireGuard 헤더 16바이트, 인증 태그 16바이트를 더합니다.

## 서버는 왜 더 작게 보내지 않을까

서버는 처음에 터널이 있는지조차 모를 수 있습니다. 목적지까지 거치는 구간 중 가장 작은 MTU를 **경로 MTU**라고 합니다. 위의 WireGuard 터널보다 MTU가 작은 구간이 없다면 경로 MTU는 1420바이트입니다.

서버가 1500바이트짜리 IPv4 패킷에 DF(Don’t Fragment) 비트를 켜서 보냅니다. 앞에서 `ping -M do`로 켠 표시입니다. 라우터는 패킷을 쪼갤 수 없으니 버립니다. 대신 보낸 쪽에 ICMP 오류 메시지인 `Fragmentation Needed`를 돌려줍니다. 여기에 다음 구간의 MTU가 적혀 있습니다.

```seq
title: 터널 MTU가 1420바이트이고 ICMP 오류가 막힌 경우
actors: [서버, VPN 라우터, 내 컴퓨터]
msgs:
  - { from: 서버, to: 내 컴퓨터, t: "pwd 결과 한 줄", tone: green }
  - { from: 내 컴퓨터, to: 서버, t: "ls -al /usr/bin", tone: blue }
  - { from: 서버, to: VPN 라우터, t: "1500바이트 · DF" }
  - { note: "1420바이트 초과로 폐기", at: VPN 라우터, tone: red }
  - { from: VPN 라우터, to: 서버, t: "ICMP · MTU 1420", d: 방화벽에서 차단, lost: true, tone: red }
  - { gap: 서버가 수신 확인을 기다림 }
  - { from: 서버, to: VPN 라우터, t: "1500바이트 · DF 재전송", tone: orange }
  - { note: 다시 폐기, at: VPN 라우터, tone: red }
```

오류 메시지를 받으면 서버는 패킷을 1420바이트로 줄일 수 있습니다. 이렇게 경로 MTU를 알아내는 과정을 PMTUD라고 합니다.

그런데 방화벽이 이 메시지를 막으면 서버에는 수신 확인도 오류도 오지 않습니다. 서버가 같은 크기로 다시 보내면 같은 자리에서 또 사라집니다. 이렇게 큰 패킷만 계속 사라지는 현상을 **MTU 블랙홀**이라고 합니다.

같은 데이터를 다시 보냈는지는 TCP 순서 번호로 구별합니다. RFC 2923에 실린 서로 다른 두 연결에서 순서 번호와 수신 확인(ACK)을 추렸습니다.

| 조건 | 보낸 쪽의 기록 | 받은 쪽의 답 |
| --- | --- | --- |
| 큰 패킷이 사라짐(§2.1) | `1:1461(1460)` → `1:1461(1460)` → … | 해당 데이터의 ACK가 없음 |
| ICMP로 MTU 1024바이트를 알게 됨(§2.3) | `1:1025(1024)` → ICMP 수신 → `1:969(968)` → `969:985(16)` | `ack 985` |

`1:1461(1460)`은 1번부터 1460번까지 데이터 1460바이트를 보냈다는 뜻입니다. 첫 번째 연결에서는 같은 범위가 반복됩니다. 두 번째 연결에서는 1번부터 더 작게 나눠 다시 보냈습니다. 상대는 984바이트(`968 + 16`)를 받고 다음에 받을 번호로 985를 알려 왔습니다.

## 1바이트 차이로 답이 끊길까

앞의 VPN에서 작은 요청에만 답이 왔다면 터널 MTU에 맞춰 봅니다. 1420바이트에서 IPv4와 ICMP 헤더 28바이트를 빼면 1392바이트입니다.

서버에서 큰 요청을 보낸 명령의 `-s 1472`를 `-s 1392`와 `-s 1393`으로 번갈아 바꿔 봅니다. 1392에서는 답이 오고 1393에서는 매번 오류도 답도 없다면 **왕복 시험에서 보인 경계**는 1420바이트입니다.

내 컴퓨터는 보통 요청에 담긴 데이터를 그대로 돌려줍니다. 큰 응답이 돌아오는 길에 막힐 수도 있습니다. 이 결과만으로 서버에서 내 컴퓨터로 가는 경로의 MTU를 확정할 수는 없습니다.

내 리눅스 컴퓨터에서 `sudo tcpdump -ni any 'icmp and host 198.51.100.20'`을 실행합니다. `198.51.100.20`은 서버 주소로 바꿉니다. 서버에서 작은 요청과 큰 요청을 다시 보냅니다.

내 컴퓨터의 [tcpdump 출력](https://raw.githubusercontent.com/the-tcpdump-group/tcpdump/tcpdump-4.99.7/print-icmp.c)에 작은 `echo request`만 보이면 서버에서 내 컴퓨터로 오는 경로를 살핍니다. 큰 요청도 보이면 내 컴퓨터가 `echo reply`를 보냈는지 확인합니다. 응답까지 나갔다면 돌아가는 경로를 확인합니다. 기록은 `Ctrl+C`로 멈춥니다.

## 어디를 고칠까

큰 요청이 도착하지 않았다면 양쪽 VPN 라우터에서 터널 MTU를 확인합니다. 리눅스 라우터에서 WireGuard 인터페이스가 `wg0`이면 `ip link show dev wg0`의 `mtu` 값을 봅니다. 바깥 회선과 똑같이 1500바이트라면 앞의 예에 맞춰 1420바이트로 낮춥니다. 이미 1420바이트라면 또 뺄 필요는 없습니다.

방화벽에서는 `Fragmentation Needed`가 서버까지 돌아오도록 허용합니다. IPv4에서는 이 메시지가 `ICMP type 3 code 4`입니다. `ping` 응답과는 종류가 달라서 방화벽 규칙도 따로 확인합니다. IPv6에서는 라우터가 패킷을 쪼개지 않고 [ICMPv6 Packet Too Big(type 2)](https://www.rfc-editor.org/rfc/rfc4443.html#section-3.2)을 보내므로 IPv6 방화벽에서도 이 메시지를 허용합니다.

처음에 응답이 없었던 큰 요청을 서버에서 다시 보냅니다. 아래 예시는 iputils 20240117 소스 코드에 나온 출력 형식에 맞췄습니다.

```console
$ LC_ALL=C ping -4 -n -c 1 -M do -s 1472 192.0.2.10
...
From 198.51.100.1 icmp_seq=1 Frag needed and DF set (mtu = 1420)
...
$ LC_ALL=C ping -4 -n -c 1 -M do -s 1472 192.0.2.10
...
ping: local error: message too long, mtu=1420
...
```

첫 번째 요청에는 `198.51.100.1` 라우터가 보낸 `Frag needed and DF set`이 돌아왔습니다. 이 오류는 다음 구간의 MTU만 알려 줍니다. 이후 경로에 MTU가 더 작은 구간이 있으면 1420바이트로 줄여도 다시 막힐 수 있습니다.

두 번째 요청은 서버 밖으로 나가지 못했습니다. [iputils 20240905](https://github.com/iputils/iputils/blob/20240905/ping/ping_common.c#L402-L405)부터는 `local error` 대신 `ping: sendmsg: Message too long`이 표시됩니다. 서버 커널이 1420바이트 제한을 이미 알고 있다면 첫 요청부터 이 오류가 날 수 있습니다.

방화벽을 당장 바꾸기 어렵다면 라우터에서 MSS를 낮출 수 있습니다. 이를 [MSS clamping](https://man7.org/linux/man-pages/man8/iptables-extensions.8.html)이라고 합니다. 내 컴퓨터가 새 TCP 연결에서 MSS를 1460바이트로 알립니다. 경로 MTU가 1420바이트라면 라우터가 이 값을 `1420 - 40 = 1380`바이트로 낮춰 서버에 전달합니다. 이 방법은 TCP에만 효과가 있습니다. nftables를 쓰는 라우터라면 [nft 매뉴얼](https://git.netfilter.org/nftables/tree/doc/statements.txt?h=v1.1.7)의 `tcp flags syn tcp option maxseg size set rt mtu` 구문으로 경로 MTU에 맞춥니다.

어느 쪽이든 1500바이트짜리 `ping`은 여전히 실패할 수 있습니다. 내 컴퓨터에서 SSH로 새로 접속해 서버에서 같은 목록을 다시 출력합니다. 아래는 [Bash 매뉴얼](https://man7.org/linux/man-pages/man1/bash.1.html)에 따라 `ls`가 성공하면 마지막에 한 줄을 더 찍는 예시입니다.

```console
$ ls -al /usr/bin && echo '목록 끝'
...
목록 끝
```

내 컴퓨터에 `목록 끝`까지 보이면 긴 출력도 다 도착했습니다. 처음에 멈췄던 파일도 다시 내려받아 끝까지 전송되는지 확인합니다.
