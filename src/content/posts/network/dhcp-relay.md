---
title: "DHCP 서버가 다른 VLAN에 있는데 어떻게 IP를 받을까"
description: "릴레이가 DHCP 요청에 적어 보낸 주소를 따라가며, 다른 대역에 빈 IP가 남아도 새 서버가 주소를 받지 못하는 이유를 짚습니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "새 장비와 같은 VLAN에 있는 DHCP 릴레이가 브로드캐스트를 받아 다른 VLAN의 DHCP 서버로 요청을 보냅니다."
  - "이 예에서 DHCP 서버는 릴레이 주소(`giaddr`)가 속한 서브넷의 주소 풀에서 새 IP를 고르고 릴레이로 답을 보냅니다."
  - "해당 풀이 다 차면 기존 장비는 임대 기간이 남은 주소로 통신할 수 있지만 새 장비는 주소를 받지 못합니다."
tags: [DHCP, DHCP 릴레이, VLAN, giaddr, 주소 풀, IPv4]
needs: [vlan-boundary]
next: [inter-vlan]
sources:
  - { t: "RFC 2131, DHCP의 주소 할당 절차와 서버의 주소 선택 기준", u: "https://www.rfc-editor.org/rfc/rfc2131.html" }
  - { t: "RFC 1542 4.1절, 릴레이가 요청과 응답을 전달하는 방법", u: "https://www.rfc-editor.org/rfc/rfc1542.html#section-4.1" }
  - { t: "Cisco Catalyst 9000, DHCP 릴레이 설정과 giaddr 확인", u: "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-switch/221717-troubleshoot-dhcp-on-catalyst-9000-switc.html" }
  - { t: "Cisco Catalyst 9300, VLAN 인터페이스 설정 조회 예시", u: "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-series-switches/217429-troubleshoot-slow-or-intermittent-dhcp-o.html" }
  - { t: "파이썬 3.15 ipaddress 안내서, 주소가 서브넷에 속하는지 확인하기", u: "https://docs.python.org/3.15/howto/ipaddress.html#networks-as-lists-of-addresses" }
---

서버 두 대가 파일을 잘 주고받고 있습니다. 같은 네트워크에 서버를 한 대 더 연결했습니다. 세 대 모두 IP 주소를 자동으로 받도록 설정했는데 새 서버만 주소를 받지 못합니다.

## 새 서버의 첫 요청은 어디까지 갈까

장비가 IP 주소와 네트워크 설정을 자동으로 받는 데 쓰는 통신 규약이 DHCP입니다. 여기서는 IPv4 주소를 빌려주는 쪽을 DHCP 서버, 빌리려는 새 서버를 클라이언트라고 부릅니다.

클라이언트는 자기 IP도, DHCP 서버의 IP도 모릅니다. 그래서 첫 메시지의 출발지에는 아직 주소가 없다는 뜻으로 `0.0.0.0`을 씁니다. 목적지에는 같은 망 전체를 뜻하는 `255.255.255.255`를 적습니다. 이렇게 DHCP 서버를 찾는 메시지가 **Discover**입니다.

클라이언트는 VLAN 10에 있고 DHCP 서버는 VLAN 20에 있습니다. [브로드캐스트는 VLAN 경계를 넘지 못하므로](/posts/vlan-boundary/) DHCP 서버는 이 요청을 직접 받을 수 없습니다.

여기서는 스위치가 VLAN 10에서 요청을 받아 DHCP 서버에 대신 보내 줍니다. 이 기능을 DHCP 릴레이라고 합니다. 스위치에서 VLAN 10과 IP 패킷을 주고받는 가상 인터페이스를 `Vlan10`이라고 합니다.

리눅스 셸이 아니라 Cisco Catalyst 9300의 관리 콘솔에서 `switch#` 프롬프트 뒤에 다음 명령을 입력합니다. [Cisco의 조회 화면](https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-series-switches/217429-troubleshoot-slow-or-intermittent-dhcp-o.html) 형식에 맞춰 [릴레이 설정 예시](https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-switch/221717-troubleshoot-dhcp-on-catalyst-9000-switc.html)의 주소를 바꿨습니다.

```console
switch# show running-config interface vlan 10
...
interface Vlan10
 ip address 192.0.2.1 255.255.255.0
 ip helper-address 198.51.100.10
...
```

`ip address` 뒤의 `192.0.2.1`은 스위치가 VLAN 10에서 쓰는 주소입니다. 그 옆의 `255.255.255.0`은 [주소 대역](/posts/subnet-cidr/)이 `/24`임을 나타내는 서브넷 마스크입니다.

`ip helper-address` 뒤의 `198.51.100.10`은 요청을 보낼 DHCP 서버의 주소입니다. 릴레이는 받은 DHCP 메시지를 이 주소로 가는 새 UDP 패킷(포트 67)으로 다시 보냅니다. 이렇게 목적지 한 곳을 지정해서 보내는 방식을 유니캐스트라고 합니다.

## DHCP 서버는 어느 대역에서 주소를 고를까

DHCP 메시지에는 릴레이 주소를 적는 `giaddr`라는 칸이 있습니다. 클라이언트가 보낸 Discover에서 이 값은 0입니다. [RFC 1542 4.1.1절](https://www.rfc-editor.org/rfc/rfc1542.html#section-4.1.1)에 따르면 이때 릴레이는 **요청을 받은 인터페이스의 IP**를 넣습니다. 여기서는 `Vlan10`의 `192.0.2.1`입니다.

DHCP 서버가 장비에 빌려주려고 모아 둔 주소 묶음을 주소 풀이라고 합니다. 여기서는 클라이언트가 있는 VLAN마다 IP 대역(서브넷)을 하나씩 씁니다. 서브넷마다 주소 풀도 하나씩 뒀습니다.

이 클라이언트는 전에 주소를 빌린 적이 없고 특정 주소를 요청하지도 않았습니다. 이때 DHCP 서버는 [릴레이가 적은 주소를 기준으로](https://www.rfc-editor.org/rfc/rfc2131.html#section-4.3.1) 새 주소를 고릅니다. `192.0.2.1`은 `192.0.2.0/24`에 속하므로 이 대역의 풀에서 빈 주소를 찾습니다. DHCP 서버는 VLAN 번호 10을 몰라도 됩니다.

DHCP 서버는 [답을 보낼 때도 `giaddr`를 씁니다](https://www.rfc-editor.org/rfc/rfc2131.html#section-4.1). DHCP 서버가 `192.0.2.1`로 답하면 릴레이가 VLAN 10에 전달합니다.

## 주소를 제안받고도 다시 요청합니다

먼저 풀에 `192.0.2.75`가 남아 있을 때 [주소를 받는 순서](https://www.rfc-editor.org/rfc/rfc2131.html#section-3.1)를 봅니다. 이 예의 클라이언트는 IP를 설정하기 전에는 유니캐스트를 받지 못합니다. 그래서 요청의 `BROADCAST` 값을 1로 설정해 답을 브로드캐스트로 보내 달라고 알립니다.

```seq
title: 릴레이를 거쳐 처음 IPv4 주소를 받는 예
desc: VLAN 10의 클라이언트가 BROADCAST를 1로 설정했고, VLAN 20의 DHCP 서버가 주소를 빌려줄 수 있습니다.
foot: 이 구성에서 릴레이와 DHCP 서버는 양방향 모두 유니캐스트로 주고받습니다.
actors: [클라이언트, 릴레이, DHCP 서버]
msgs:
  - { from: 클라이언트, to: 릴레이, t: Discover, d: 브로드캐스트 }
  - { from: 릴레이, to: DHCP 서버, t: Discover, d: "giaddr = 192.0.2.1", tone: blue }
  - { from: DHCP 서버, to: 릴레이, t: Offer, d: 192.0.2.75 제안, dash: true }
  - { from: 릴레이, to: 클라이언트, t: Offer, d: 브로드캐스트, dash: true }
  - { from: 클라이언트, to: 릴레이, t: Request, d: 브로드캐스트 }
  - { from: 릴레이, to: DHCP 서버, t: Request, d: 192.0.2.75 요청, tone: blue }
  - { from: DHCP 서버, to: 릴레이, t: ACK, d: 192.0.2.75 확정, dash: true, tone: green }
  - { from: 릴레이, to: 클라이언트, t: ACK, d: 브로드캐스트, dash: true, tone: green }
```

**Offer는 제안입니다.** DHCP 서버가 여럿이면 서로 다른 주소를 제안할 수 있습니다. 클라이언트는 하나를 골라 Request에 그 서버와 주소를 적어 브로드캐스트로 보냅니다. 그래야 다른 DHCP 서버도 선택받지 못했다는 것을 압니다.

선택받은 DHCP 서버는 빌려준 기록을 남기고 ACK에 확정한 주소와 쓸 수 있는 시간(임대 기간)을 적어 보냅니다. 클라이언트는 다른 장비가 그 주소를 쓰는지 확인한 뒤 설정합니다.

DHCP 서버는 다른 망으로 나갈 때 쓸 게이트웨이 주소도 알려 줍니다. 이 예에서는 릴레이가 게이트웨이도 맡습니다. 같은 `192.0.2.1`이라도 게이트웨이 주소는 `giaddr`와 별개인 [Router 옵션](https://www.rfc-editor.org/rfc/rfc2132.html#section-3.5)에 담깁니다.

## 다른 풀에 남은 주소를 빌릴 수 있을까

처음에 파일을 주고받던 두 서버는 임대 기간이 남아 있어 기존 주소로 계속 통신할 수 있습니다. 두 서버가 쓰는 `192.0.2.73`과 `192.0.2.74`가 VLAN 10 풀의 전부라고 해 봅니다. 다른 서브넷의 풀에는 `203.0.113.75`가 비어 있습니다.

DHCP 서버가 받은 Discover부터 파이썬으로 재현해 봅니다. `pool10`은 VLAN 10의 주소 풀이고 `leased`는 이미 빌려준 주소입니다. 실제 패킷은 보내지 않습니다. 파이썬 3이 있는 내 리눅스 PC에서 Bash를 새로 열고 아래 코드를 붙여 넣으면 `dhcp_demo` 함수가 생깁니다.

```bash
pool10=(192.0.2.73 192.0.2.74)
dhcp_demo() {
    python3 - "${pool10[@]}" <<'PY'
import sys
from ipaddress import ip_address, ip_network

pools = {
    ip_network("203.0.113.0/24"): ["203.0.113.75"],
    ip_network("192.0.2.0/24"): sys.argv[1:],
}
leased = {"192.0.2.73", "192.0.2.74"}
server = "198.51.100.10"
giaddr = ip_address("192.0.2.1")
print("서버가 받은 Discover giaddr =", giaddr)

for subnet, pool in pools.items():
    if giaddr in subnet:
        print("선택한 서브넷 =", subnet)
        free = [addr for addr in pool if addr not in leased]
        if not free:
            print("빈 주소 없음")
            break
        yiaddr = free[0]
        print("서버 → Offer yiaddr =", yiaddr)
        print("클라이언트 → Request server ID =", server, "requested IP =", yiaddr)
        print("서버 → ACK yiaddr =", yiaddr)
        break
PY
}
```

파이썬은 `giaddr in subnet`이 참인 풀에서 이미 빌려준 주소를 빼고 첫 주소를 고릅니다. `yiaddr`는 DHCP 서버가 클라이언트에게 줄 주소를 적는 칸입니다. Request는 클라이언트가 보내는 메시지라 출력에 `클라이언트 →`를 붙였습니다.

같은 PC의 Bash에서 함수를 실행합니다. [파이썬의 서브넷 판별법](https://docs.python.org/3.15/howto/ipaddress.html#networks-as-lists-of-addresses)과 [`print` 형식](https://docs.python.org/3.15/builtins/functions.html#print)에 따라 계산한 모형의 출력 예시입니다.

```console
$ dhcp_demo
서버가 받은 Discover giaddr = 192.0.2.1
선택한 서브넷 = 192.0.2.0/24
빈 주소 없음
```

`203.0.113.75`는 첫 번째 풀에 있지만 `192.0.2.1`은 그 서브넷에 속하지 않습니다. 두 번째 풀에서 두 주소를 빼면 하나도 남지 않아 Offer를 보낼 수 없습니다.

## VLAN 10의 풀에 주소를 하나 더 넣습니다

실제 망에서는 DHCP 서버의 로그에서 새 장비의 Discover를 먼저 찾습니다. 요청이 도착하지 않았다면 앞서 본 `Vlan10`의 릴레이 설정과 DHCP 서버까지의 경로를 확인합니다.

Discover를 받고도 Offer를 보내지 않았다면 `giaddr`가 예상한 주소인지 봅니다. 그 주소에 맞는 풀에서 임대 기록을 확인합니다. 이미 Offer를 보냈다면 릴레이가 그 답을 받아 VLAN 10에 전달했는지 봅니다.

풀을 늘리기 전에는 주소 관리 대장에서 후보 주소를 이미 쓰거나 예약한 장비가 없는지 확인합니다. 여기서는 `192.0.2.75`를 추가할 수 있다고 가정합니다.

DHCP 서버가 [Kea 3.2](https://kea.readthedocs.io/en/kea-3.2.1/arm/dhcp4-srv.html)라면 설정 파일의 `subnet4`에 서브넷마다 풀이 있습니다. 배포판 패키지로 설치했다면 설정 파일은 보통 `/etc/kea/kea-dhcp4.conf`입니다. DHCP 서버에서 먼저 지금 파일을 빈 작업 폴더에 저장합니다.

```bash
work=$(mktemp -d) && sudo cat /etc/kea/kea-dhcp4.conf > "$work/kea-dhcp4.conf"
```

같은 서버에서 `192.0.2.0/24` 서브넷의 `pool` 범위 끝을 `192.0.2.74`에서 `192.0.2.75`로 고칩니다.

```json
{ "id": 10, "subnet": "192.0.2.0/24",
  "pools": [ { "pool": "192.0.2.73 - 192.0.2.75" } ] }
```

`-t`로 파일을 검사합니다. 문서에 따르면 문제가 없을 때 종료 코드가 0입니다. 0일 때만 `SIGHUP`을 보내 설정을 다시 읽게 합니다. 새 설정이 틀리면 Kea는 대개 기존 설정을 유지하지만, 경우에 따라 서비스를 멈추고 오류를 남깁니다. 그래서 검사를 먼저 합니다.

```bash
sudo kea-dhcp4 -t /etc/kea/kea-dhcp4.conf && sudo pkill -HUP -x kea-dhcp4
```

되돌릴 때는 `sudo cp "$work/kea-dhcp4.conf" /etc/kea/`로 저장한 파일을 되돌리고 같은 명령을 실행합니다. 확인이 끝나면 `rm -r -- "$work"`로 작업 폴더를 지웁니다.

내 PC의 Bash에서도 모형의 풀에 이 주소를 넣고 `dhcp_demo`를 다시 실행합니다. 앞과 같은 방법으로 계산한 출력입니다.

```console
$ pool10+=(192.0.2.75)
$ dhcp_demo
서버가 받은 Discover giaddr = 192.0.2.1
선택한 서브넷 = 192.0.2.0/24
서버 → Offer yiaddr = 192.0.2.75
클라이언트 → Request server ID = 198.51.100.10 requested IP = 192.0.2.75
서버 → ACK yiaddr = 192.0.2.75
```

Request의 `server ID`는 클라이언트가 고른 DHCP 서버의 주소입니다. 실제 망에서는 새 서버에서 `ip -4 addr show`를 실행해 `192.0.2.75/24`가 붙었는지 확인합니다.
