---
title: "macvlan 컨테이너는 왜 자기 호스트와만 통하지 않을까"
description: "같은 랜의 다른 PC에서는 잘 되던 ping이 컨테이너를 띄운 호스트에서만 실패하는 이유와 해결 방법을 알아봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "호스트가 부모 인터페이스로 보낸 ARP 요청은 스위치가 같은 포트로 돌려보내지 않는 한 컨테이너에 닿지 않습니다."
  - "같은 부모에 연결된 두 macvlan 인터페이스가 모두 bridge 모드라면 서로 직접 통신할 수 있습니다."
  - "호스트에도 같은 부모를 쓰는 macvlan 인터페이스를 bridge 모드로 만들고 컨테이너로 가는 트래픽을 그쪽으로 보냅니다."
tags: [macvlan, ipvlan, macvtap, Docker, 포트 보안, 브리지]
needs: [switch-fdb]
next: [virtio-vhost, macvtap-modes]
sources:
  - { t: "Docker 문서, macvlan 네트워크 드라이버와 호스트 통신 제약", u: "https://docs.docker.com/engine/network/drivers/macvlan/" }
  - { t: "리눅스 6.12 소스, macvlan 드라이버의 송신과 수신", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/macvlan.c#L444-L558" }
  - { t: "iproute2 7.4.0 매뉴얼, ip-link(8)의 macvlan 모드", u: "https://github.com/iproute2/iproute2/blob/v7.4.0/man/man8/ip-link.8.in#L1650-L1700" }
  - { t: "리눅스 6.12 문서, macvlan과 ipvlan 중 고르는 기준", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ipvlan.rst" }
  - { t: "Cisco Catalyst 9300 IOS XE 17.18.x, 포트 보안 기본값", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/sec/b_1718_sec_9300_cg/port_security.html" }
---

사무실 리눅스 서버의 주소는 `192.168.1.100/24`입니다. Docker로 컨테이너를 띄우고 `192.168.1.34`를 할당했습니다. 옆자리 PC에서 이 주소로 `ping`을 보내면 응답이 옵니다. 서버에서 보내면 응답이 없습니다.

## 서버가 컨테이너의 MAC 주소를 찾지 못합니다

Docker의 macvlan 네트워크에서는 컨테이너마다 MAC 주소가 다릅니다. 랜에서는 각 컨테이너가 별도 장치로 보입니다. 서버의 랜카드 `eth0`이 부모 인터페이스입니다. 여기에 연결한 컨테이너의 macvlan 인터페이스가 자식입니다.

[Docker 문서의 예](https://docs.docker.com/engine/network/drivers/macvlan/)를 사무실 랜에 맞게 바꿨습니다. 랜의 주소 범위(`--subnet`)는 `192.168.1.0/24`입니다. Docker의 자동 할당 범위(`--ip-range`)는 `.32`부터 `.47`까지 16개입니다. 서버가 쓸 `.47`은 `--aux-address`로 예약합니다.

> [!WARNING]
> 먼저 이 16개를 공유기의 자동 주소 할당(DHCP) 범위에서 뺍니다. 서버를 연결한 스위치 포트가 여러 MAC 주소를 허용하는지 확인합니다. 포트 보안 설정에 따라 서버 연결까지 끊길 수 있습니다.

서버에서 네트워크를 만들고 컨테이너를 띄웁니다.

```bash
docker network create -d macvlan \
  --subnet=192.168.1.0/24 \
  --gateway=192.168.1.1 \
  --ip-range=192.168.1.32/28 \
  --aux-address="host-shim=192.168.1.47" \
  -o parent=eth0 pub_net
docker run --rm -dit --network pub_net --ip 192.168.1.34 \
  --name web-01 alpine:latest ash
```

ARP는 같은 랜에서 IPv4 주소로 MAC 주소를 알아내는 프로토콜입니다. 커널은 이웃 표에 두 주소와 조회 상태를 기록합니다.

서버에서 `ping`을 한 번 보내고 이웃 표를 봅니다. `ping`이 실패하면 `echo`가 `응답 없음`을 출력합니다. 이웃 표는 iproute2 7.4.0 소스의 출력 형식을 따른 예시입니다.

```console
$ ping -c 1 -W 5 192.168.1.34 > /dev/null || echo '응답 없음'
응답 없음
$ ip neigh show 192.168.1.34
192.168.1.34 dev eth0 FAILED
```

`FAILED`는 여러 번 시도해도 MAC 주소를 찾지 못했다는 뜻입니다. 조회 중에는 `INCOMPLETE`로 보일 수 있습니다. 이웃 표만으로는 컨테이너가 꺼졌는지 모릅니다.

## 서버가 보낸 ARP 요청은 어디로 갈까

Docker 문서에 따르면 커널의 제약 때문에 macvlan 컨테이너와 호스트는 직접 통신할 수 없습니다. 리눅스 6.12에서 두 요청의 경로를 비교해 봅니다.

처음 MAC 주소를 찾을 때는 같은 랜 전체에 ARP 요청을 보냅니다. 이런 전송 방식을 브로드캐스트라고 합니다. 옆자리 PC에서 보낸 요청은 서버의 `eth0`에도 도착합니다. 커널은 `eth0`이 **받은** 프레임을 `macvlan_handle_frame()`에 넘겨 컨테이너에도 전달합니다.

서버가 `eth0`으로 직접 **보낸** 프레임은 이 함수를 거치지 않고 랜으로 나갑니다. 스위치는 보통 [프레임이 들어온 포트로는 돌려보내지 않습니다](/posts/switch-fdb/). 같은 포트로도 돌려보내는 기능(hairpin)이 꺼져 있으면 컨테이너는 요청을 받지 못합니다.

```compare
title: 같은 ARP 요청이 컨테이너에 닿는 길과 닿지 않는 길
panels:
  - t: 옆자리 PC에서
    tone: green
    steps:
      - 스위치 | 서버 포트를 포함해 퍼뜨립니다
      - 서버의 eth0이 받음 | macvlan_handle_frame()을 거칩니다
      - 컨테이너 | ARP 요청을 받고 답합니다
  - t: 컨테이너를 띄운 서버에서
    tone: red
    steps:
      - 서버의 eth0이 보냄 | 받은 프레임이 아니라서 그대로 나갑니다
      - 스위치 | 들어온 포트로는 돌려보내지 않습니다
      - 컨테이너 | 요청을 받지 못합니다
foot: macvlan 자식은 bridge 모드이고, 스위치 포트에 hairpin 설정이 없는 경우입니다.
```

## 서버도 자식 인터페이스로 ARP 요청을 보냅니다

Docker에서 macvlan의 기본 모드는 bridge입니다. 같은 부모를 쓰는 bridge 모드 자식끼리는 스위치를 거치지 않고 통신합니다.

자식이 ARP 요청을 보내면 `macvlan_queue_xmit()`은 다른 bridge 모드 자식들에게 복사본을 보냅니다. 원본은 `eth0`으로 내보냅니다. 호스트의 IP 처리 경로(IP 스택)에는 넘기지 않습니다.

ARP 응답처럼 한 곳에만 보내는 유니캐스트라면 목적지 MAC 주소를 확인합니다. 목적지도 같은 부모의 bridge 모드 자식이면 `eth0`의 수신 경로를 거쳐 바로 전달합니다. 그 외에는 `eth0`으로 내보냅니다.

서버에도 `eth0`을 부모로 하는 `mac-shim`을 만듭니다. `ip link`로 macvlan을 만들 때 기본 모드는 vepa입니다. 자식 간 통신도 외부를 거치므로 `mode bridge`를 지정합니다.

> [!WARNING]
> 원격 접속 중이라면 내 PC의 주소가 `192.168.1.32/28`에 속하는지 먼저 확인합니다. 이 범위에 속하면 경로를 추가한 뒤 서버가 `mac-shim`으로 응답을 보내므로 연결이 끊길 수 있습니다.

서버에서 `mac-shim`에 `.47`을 할당합니다. `.34`로 보낼 때는 기존 `/24` 경로보다 범위가 좁은 새 `/28` 경로가 우선합니다. 같은 이름의 인터페이스가 이미 있으면 첫 줄에서 멈춥니다.

```bash
sudo ip link add mac-shim link eth0 type macvlan mode bridge &&
sudo ip addr add 192.168.1.47/32 dev mac-shim &&
sudo ip link set mac-shim up &&
sudo ip route add 192.168.1.32/28 dev mac-shim
```

서버에서 경로를 확인하고 다시 `ping`을 보냅니다. 성공하면 `응답 있음`이 나옵니다. 경로는 iproute2 7.4.0 소스의 출력 형식을 따른 예시입니다.

```console
$ ip route get 192.168.1.34
192.168.1.34 dev mac-shim src 192.168.1.47 ...
    cache
$ ping -c 1 -W 5 192.168.1.34 > /dev/null && echo '응답 있음'
응답 있음
```

출발지 주소는 `.47`이고 패킷은 `mac-shim`으로 나갑니다.

이제 `mac-shim`이 보낸 ARP 요청에 컨테이너가 답합니다. 컨테이너에서 서버로 접속할 때도 `.47`을 씁니다.

되돌릴 때는 서버에서 `sudo ip link del mac-shim`을 실행합니다. 인터페이스를 지우면 그 위의 주소와 `/28` 경로도 함께 사라집니다.

`ip`로 만든 인터페이스와 경로는 재부팅하면 사라집니다. 서버가 systemd-networkd를 쓴다면 [`.netdev`](https://www.freedesktop.org/software/systemd/man/latest/systemd.netdev.html)와 [`.network`](https://www.freedesktop.org/software/systemd/man/latest/systemd.network.html) 파일로 남깁니다. `/etc/systemd/network/`에 아래 두 파일을 만들고, `eth0`의 기존 `.network` 파일 `[Network]` 절에 `MACVLAN=mac-shim`을 더합니다.

```ini
# mac-shim.netdev
[NetDev]
Name=mac-shim
Kind=macvlan

[MACVLAN]
Mode=bridge

# mac-shim.network
[Match]
Name=mac-shim

[Network]
Address=192.168.1.47/32

[Route]
Destination=192.168.1.32/28
```

`eth0`의 `.network` 파일은 고치기 전에 복사해 둡니다. `ip`로 만든 `mac-shim`을 지운 뒤 `sudo networkctl reload`로 적용하고 `ip route get`으로 확인합니다. [`reload`](https://www.freedesktop.org/software/systemd/man/latest/networkctl.html)는 `eth0`도 다시 설정하니 원격 접속 중이면 콘솔에서 합니다. 되돌릴 때는 두 파일을 지우고 `eth0` 파일을 복사본으로 되돌린 뒤 `mac-shim`을 지우고 다시 `reload`합니다.

## 브리지, ipvlan, macvtap은 무엇이 다를까

리눅스 브리지는 소프트웨어 스위치입니다. macvlan은 별도 브리지 없이 목적지 MAC 주소로 자식을 찾습니다.

| 방식 | 랜에 보이는 MAC 주소 | 호스트와 직접 통신할 수 있나 |
| --- | --- | --- |
| 리눅스 브리지(`eth0` 연결) | 컨테이너나 가상 머신(VM)마다 따로 | 서버 주소를 브리지에 두면 됩니다 |
| macvlan (bridge 모드) | 자식마다 따로 | 부모와는 안 됩니다. 자식끼리는 됩니다 |
| ipvlan (L2 모드) | 부모와 자식이 하나를 공유 | 부모와는 안 됩니다 |
| macvtap (bridge 모드) | 자식마다 따로 | macvlan과 같습니다 |

ipvlan L2 모드에서는 부모와 자식이 MAC 주소를 공유하고 IP 주소로 자식을 구별합니다. [Docker 문서](https://docs.docker.com/engine/network/drivers/ipvlan/)에 따르면 컨테이너에서 부모 인터페이스로 `ping`을 보내도 응답이 없습니다.

macvtap은 macvlan에 `/dev/tapX`라는 문자 장치를 추가합니다. VM을 실행하는 QEMU는 이 장치로 프레임을 읽고 씁니다.

## 스위치가 포트당 MAC 주소 수를 제한한다면

macvlan 컨테이너 열 개와 서버의 `eth0`이 모두 랜으로 프레임을 보낸다고 해 봅니다. 스위치 포트 하나에 MAC 주소가 열한 개 보입니다. `mac-shim`도 프레임을 내보내면 하나 더 늘어납니다.

포트 보안(port security)은 포트마다 허용할 출발지 MAC 주소 수를 제한하는 기능입니다. Cisco Catalyst 9300의 IOS XE 17.18.x에서는 기본으로 꺼져 있습니다. 포트 보안만 켜면 포트당 MAC 주소를 하나만 허용합니다. 다른 MAC 주소의 프레임이 들어오면 포트를 `err-disabled`로 차단해 서버 연결도 끊깁니다.

이런 포트라면 스위치 관리자에게 허용 개수를 늘려 달라고 하거나 ipvlan L2 모드를 씁니다. 리눅스 커널 문서도 포트당 MAC 주소를 하나만 허용하는 스위치에서는 ipvlan을 고르라고 권합니다.

랜카드가 저장할 수 있는 MAC 주소 수를 넘으면 무차별 모드(promiscuous mode)로 바뀔 수 있습니다. 이때는 목적지 MAC 주소와 관계없이 프레임을 받으므로 성능이 떨어질 수 있습니다.
