---
title: "VLAN이 다른 두 서버는 같은 스위치에서 어떻게 통할까"
description: "웹 서버에서 DB 쪽 게이트웨이와 DB 서버로 각각 요청을 보내고, 스위치가 직접 받는 패킷과 전달하는 패킷을 구별합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "한 L3 스위치가 두 VLAN의 게이트웨이를 맡으면 그 스위치가 목적지 IP를 보고 패킷을 내보낼 VLAN을 고릅니다."
  - "이 구성에서 DB 쪽 게이트웨이로 보낸 ping 요청은 스위치가 직접 받으므로 DB 쪽 랜선을 지나지 않습니다."
  - "두 VLAN 사이에서 주소 변환 없이 IPv4 패킷을 전달하면 두 IP 주소는 그대로이고 두 MAC 주소는 바뀌며 TTL은 적어도 1 줄어듭니다."
tags: [VLAN, L3 스위치, SVI, 라우팅, TTL, 게이트웨이]
needs: [trunk-port, arp-next-hop]
next: [nat-conntrack, route-rules]
sources:
  - { t: "Cisco, Catalyst 스위치의 VLAN 간 라우팅 설정과 show ip route 출력", u: "https://www.cisco.com/c/en/us/support/docs/lan-switching/inter-vlan-routing/41260-189.html" }
  - { t: "Cisco Catalyst 9300 IOS XE 17.18.x, 같은 VLAN 안에서의 전달과 VLAN 간 라우팅", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/rtng/b_1718_rtng_9300_cg/configuring_ip_unicast_routing.html" }
  - { t: "RFC 1812 5.2절과 5.3.1절, IPv4 패킷의 전달 절차와 TTL", u: "https://datatracker.ietf.org/doc/html/rfc1812#section-5.2" }
  - { t: "iputils 20250605 소스, ping의 TTL 설정과 시간 초과 메시지", u: "https://github.com/iputils/iputils/blob/20250605/ping/ping.c" }
  - { t: "iputils 20250605 소스, ping의 송수신 횟수 출력", u: "https://github.com/iputils/iputils/blob/20250605/ping/ping_common.c#L934-L951" }
---

웹 서버와 데이터베이스(DB) 서버를 같은 스위치에 연결했습니다. 두 서버는 서로 다른 가상 네트워크(VLAN)에 있습니다. 웹 서버에서 DB 서버가 쓰는 게이트웨이로 요청을 보내니 답이 옵니다. 그럼 요청이 DB 쪽 랜선까지 갔다 온 걸까요?

## 게이트웨이 두 개가 한 스위치에 있습니다

웹 서버를 꽂은 포트에는 VLAN 10을, DB 서버를 꽂은 포트에는 VLAN 20을 지정했습니다. 두 서버는 자기 대역 밖으로 패킷을 보낼 때 각자 지정한 기본 게이트웨이에 먼저 건넵니다.

| 구분 | 서버의 IPv4 주소 | 기본 게이트웨이 | 스위치의 가상 인터페이스 |
| --- | --- | --- | --- |
| VLAN 10 | 웹 `192.0.2.10/24` | `192.0.2.1` | `Vlan10` |
| VLAN 20 | DB `198.51.100.20/24` | `198.51.100.1` | `Vlan20` |

같은 VLAN 안에서 목적지 MAC 주소를 보고 프레임을 전달하는 일을 스위칭이라고 합니다. 목적지 IP를 보고 패킷을 보낼 경로를 고르는 일은 라우팅입니다. 두 일을 다 할 수 있는 장비가 **L3 스위치**입니다.

스위치에서 VLAN 하나를 대표하는 가상 인터페이스를 SVI라고 합니다. 여기서는 두 SVI에 각각 표의 게이트웨이 주소를 줬습니다. 두 인터페이스 모두 동작 중이고 스위치에서 IP 라우팅을 켰습니다. 시험 스위치에서 같은 구성을 만들 때는 설정 모드(`configure terminal`)에서 아래 줄을 입력합니다.

```text
ip routing
interface Vlan10
 ip address 192.0.2.1 255.255.255.0
 no shutdown
interface Vlan20
 ip address 198.51.100.1 255.255.255.0
 no shutdown
end
```

SVI는 처음 만들면 꺼져 있어서 `no shutdown`으로 켭니다. 시험을 마치고 되돌릴 때는 설정 모드에서 `no interface Vlan10`과 `no interface Vlan20`을 입력합니다. 원래 `ip routing`이 없던 스위치라면 `no ip routing`도 입력합니다.

스위치의 라우팅 표에서 두 주소를 찾아봅니다. 리눅스 셸이 아니라 Cisco Catalyst 9300(IOS XE 17.18.x)의 관리자 콘솔에서 `switch#` 프롬프트 뒤에 다음 명령을 입력합니다. 아래는 [Cisco의 VLAN 간 라우팅 문서](https://www.cisco.com/c/en/us/support/docs/lan-switching/inter-vlan-routing/41260-189.html)에 나온 출력 형식에 주소와 VLAN 번호를 맞춘 예시입니다.

```console
switch# show ip route
...
C        192.0.2.0/24 is directly connected, Vlan10
L        192.0.2.1/32 is directly connected, Vlan10
...
C        198.51.100.0/24 is directly connected, Vlan20
L        198.51.100.1/32 is directly connected, Vlan20
```

마지막 두 줄은 모두 `Vlan20`으로 끝납니다. 차이는 맨 앞 글자에 있습니다. `C`는 스위치에 직접 연결된 대역(connected)이고, `L`은 스위치 자신의 주소(local)입니다.

## 스위치가 직접 받을까, DB로 보낼까

DB 쪽 게이트웨이 주소 `198.51.100.1`은 마지막 두 줄에 모두 들어맞습니다. 이때 스위치는 [범위가 더 좁은 경로](/posts/subnet-cidr/)를 고릅니다. 주소 하나만 가리키는 `L`의 `/32`가 `C`의 `/24`보다 좁습니다. 그래서 스위치가 직접 요청을 받고 웹 서버에 답합니다. **요청도 답도 DB 쪽 랜선을 지나지 않습니다.**

이제 웹 서버가 DB에 접속하려고 `198.51.100.20`으로 패킷을 보냅니다. 이 주소는 `C`가 붙은 `198.51.100.0/24`에만 속합니다. 스위치에 직접 연결된 대역이니 다른 라우터를 거치지 않고 DB에 바로 건넵니다.

```seq
title: 게이트웨이로 보낸 요청과 DB로 보낸 요청
desc: 두 VLAN의 게이트웨이를 같은 L3 스위치에 뒀습니다.
actors: [웹 서버, L3 스위치, DB 서버]
msgs:
  - { from: 웹 서버, to: L3 스위치, t: 198.51.100.1, d: VLAN 10 }
  - { note: L · 스위치가 받음, at: L3 스위치 }
  - { from: L3 스위치, to: 웹 서버, t: 게이트웨이 응답, dash: true }
  - { gap: 목적지를 DB로 변경 }
  - { from: 웹 서버, to: L3 스위치, t: 198.51.100.20, d: VLAN 10 }
  - { note: C · Vlan20 선택, at: L3 스위치, tone: blue }
  - { from: L3 스위치, to: DB 서버, t: 198.51.100.20, d: VLAN 20, tone: green }
foot: 주소 변환 없이 DB까지 요청이 전달되는 예입니다. DB의 응답은 생략했습니다.
```

## 프레임은 두 개지만 라우팅은 한 번입니다

웹 서버에서 보면 두 요청의 [다음 홉](/posts/arp-next-hop/)은 같습니다. 둘 다 `192.0.2.1`에 먼저 건네므로 이더넷 프레임의 목적지에는 `Vlan10`의 MAC 주소를 씁니다.

스위치는 자기 MAC 주소로 온 프레임을 받으면 그 안에 든 패킷의 목적지 IP를 읽습니다. DB의 IP를 보고 `Vlan20`을 고르는 순간이 **스위칭에서 라우팅으로 넘어가는 지점**입니다.

스위치는 VLAN 20에서 쓸 새 프레임에 패킷을 담습니다. 프레임 앞부분을 이더넷 헤더라고 합니다. 스위치는 이 헤더의 출발지에 `Vlan20`의 MAC 주소를, 목적지에 DB 서버의 MAC 주소를 씁니다.

패킷에도 바뀌는 값이 있습니다. IPv4 헤더의 TTL은 패킷이 네트워크를 끝없이 돌지 않도록 수명을 제한하는 값입니다. [RFC 1812 5.3.1절](https://datatracker.ietf.org/doc/html/rfc1812#section-5.3.1)에 따르면 라우터는 패킷을 전달할 때 TTL을 적어도 1 줄입니다. 0이 되면 패킷을 버립니다.

여기서는 웹 서버가 TTL을 2로 정하고 스위치가 1을 뺍니다. [주소 변환(NAT)](/posts/nat-conntrack/) 없이 DB로 가는 패킷 하나를 두 구간에서 비교합니다.

| 주소 변환 없이 한 번 라우팅할 때 | VLAN 10에서 스위치로 | VLAN 20에서 DB로 |
| --- | --- | --- |
| 출발지 MAC | 웹 서버 | `Vlan20` |
| 목적지 MAC | `Vlan10` | DB 서버 |
| 출발지 IP | `192.0.2.10` | `192.0.2.10` |
| 목적지 IP | `198.51.100.20` | `198.51.100.20` |
| TTL | 2 | 2 − 1 = 1 |

`Vlan10`으로 받고 `Vlan20`으로 보낸 장비는 같은 스위치입니다. 라우터를 한 번 거쳤으니 이 예에서 TTL은 1만 줄었습니다. DB에서 보면 프레임을 보낸 쪽은 스위치인데 패킷을 보낸 쪽은 웹 서버입니다.

## TTL을 1로 두고 두 주소에 보내 봅니다

리눅스 웹 서버에서 iputils의 [`ping`](https://man7.org/linux/man-pages/man8/ping.8.html)으로 상대에게 응답을 요청합니다. `-c 1`은 한 번만 보내고 `-t 1`은 요청의 TTL을 1로 정합니다. `-n`은 이름 대신 IP 주소를 표시합니다. `LC_ALL=C`로 출력 언어를 영어로 맞춥니다.

위 구성에서 스위치와 DB가 `ping`에 응답하고 TTL 만료 메시지도 돌아올 수 있다고 가정합니다. 시험망에서 따라 할 때는 두 주소를 각각 DB 쪽 게이트웨이와 DB의 실제 주소로 바꿉니다.

웹 서버의 셸에서 DB 쪽 게이트웨이로 `ping` 요청을 보냅니다. 아래는 [iputils 소스](https://github.com/iputils/iputils/blob/20250605/ping/ping_common.c#L934-L951)의 형식을 따른 출력 예시입니다.

```console
$ LC_ALL=C ping -n -c 1 -t 1 198.51.100.1
...
1 packets transmitted, 1 received, ...
...
```

스위치는 [자기가 받을 패킷](https://datatracker.ietf.org/doc/html/rfc1812#section-4.2.2.9)을 TTL이 1이라는 이유로 버리지 않습니다. 그래서 응답 한 건이 돌아옵니다.

웹 서버의 같은 셸에서 목적지만 DB로 바꿉니다. 아래는 [iputils의 오류 출력 형식](https://github.com/iputils/iputils/blob/20250605/ping/ping.c#L1514-L1517)에 맞춘 예시입니다.

```console
$ LC_ALL=C ping -n -c 1 -t 1 198.51.100.20
...
From 192.0.2.1 icmp_seq=1 Time to live exceeded
...
```

스위치가 전달하려고 TTL을 1 줄이면 `1 - 1 = 0`입니다. `From` 뒤에 보이는 주소는 웹 서버 쪽 게이트웨이입니다. 스위치가 패킷을 버리고 웹 서버에 TTL이 다 됐다고 알렸습니다.

웹 서버의 같은 셸에서 DB로 보내는 요청의 TTL만 2로 올립니다. 출력은 첫 `ping`과 같은 형식입니다.

```console
$ LC_ALL=C ping -n -c 1 -t 2 198.51.100.20
...
1 packets transmitted, 1 received, ...
...
```

이번에는 TTL이 1 남은 요청이 DB 서버에 도착합니다. DB는 답을 새 패킷에 담아 자기 게이트웨이인 `198.51.100.1`로 보냅니다. 이 답이 웹 서버까지 돌아와야 `1 received`가 찍힙니다. 여기서 확인한 범위는 두 서버 사이의 `ping` 왕복까지입니다. DB 프로그램이 접속을 받는지는 따로 확인해야 합니다.
