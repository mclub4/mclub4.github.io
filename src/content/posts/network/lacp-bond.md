---
title: "랜선 두 가닥을 묶었는데 왜 하나만 빼도 끊길까"
description: "스위치의 포트 채널은 살아 있는데 리눅스가 bond0을 down으로 표시한 이유를 양쪽 출력에서 찾습니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스의 `active-backup`은 쓰던 링크의 장애를 감지하면 대기 중인 정상 링크로 바꿉니다."
  - "`802.3ad`로 두 링크를 함께 쓰려면 서버와 스위치가 LACP로 두 포트를 같은 묶음에 넣어야 합니다."
  - "리눅스의 `802.3ad` 모드에서 `min_links`가 2라면 스위치가 남은 링크 하나를 계속 써도 서버는 묶음 전체를 `down`으로 표시합니다."
tags: [본딩, LACP, 802.3ad, active-backup, 포트 채널, min_links]
needs: [trunk-port, stp-loop]
next: [bond-hash, static-lag-mlag]
sources:
  - { t: "리눅스 6.12, Linux Ethernet Bonding Driver HOWTO", u: "https://docs.kernel.org/6.12/networking/bonding.html" }
  - { t: "IEEE 802.1AX-2020, Link Aggregation", u: "https://1.ieee802.org/tsn/802-1ax-rev/" }
  - { t: "리눅스 6.12 소스, 포트를 묶는 조건과 링크 수 판정", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, EtherChannel과 스위치 스택", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_etherchannels.html" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, show etherchannel과 port-channel min-links", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html" }
---

랜선 하나가 끊겨도 서버에 접속할 수 있게 두 가닥을 꽂았습니다. 서버에서 두 포트를 하나로 묶고 그 묶음에 IP 주소를 줬습니다. 그런데 시험 삼아 한 가닥을 빼자 서버가 응답하지 않습니다. 남은 쪽에는 여전히 불이 들어옵니다.

## 두 포트가 다 켜져도 하나만 쓰는 경우가 있습니다

리눅스에서 여러 네트워크 포트를 하나로 묶는 기능을 본딩(bonding)이라고 합니다. 묶음 이름이 `bond0`이면 `/proc/net/bonding/bond0`에 묶는 방식과 현재 상태가 나옵니다.

한쪽을 예비로 두는 방식이 `active-backup`입니다. 먼저 이 방식을 쓰는 리눅스 서버에서 두 가닥을 다 꽂아 둔 상태로 확인합니다. 아래는 [커널 문서](https://docs.kernel.org/6.12/networking/bonding.html)의 출력 일부입니다.

```console
$ cat /proc/net/bonding/bond0
...
Bonding Mode: fault-tolerance (active-backup)
...
Currently Active Slave: eth0
MII Status: up
...
Slave Interface: eth0
MII Status: up
...
Slave Interface: eth1
MII Status: up
...
```

`Slave Interface`는 묶음에 속한 포트입니다. 두 포트 모두 `MII Status: up`입니다. 리눅스는 스위치까지 이어진 [물리적인 연결(링크)](/posts/lan-cable/)이 둘 다 살아 있다고 봅니다.

지금 데이터를 주고받는 포트는 **`Currently Active Slave`에 나온 `eth0` 하나**입니다. 리눅스가 링크를 감시하다가 `eth0`이 끊긴 걸 감지하면 대기하던 `eth1`을 씁니다. 스위치에서는 두 포트를 따로 두고 어느 쪽으로도 같은 망에 닿게 합니다.

## 두 가닥을 함께 쓸 때는 스위치 쪽 포트도 묶습니다

처음에 통신이 끊긴 서버에서는 `802.3ad` 방식으로 두 링크를 함께 씁니다. 서버와 스위치는 링크마다 장비 정보와 포트 상태를 주고받습니다. 이렇게 어느 링크를 함께 쓸지 정하는 규약이 LACP입니다. 스위치 쪽 묶음을 포트 채널이라고 합니다.

시험 서버는 리눅스 6.12, 스위치는 Cisco Catalyst 9300(IOS XE 17.18.x)입니다. 서버의 `eth0`과 `eth1`은 속도가 같고 양방향으로 동시에 통신할 수 있습니다. 양쪽 모두 상대를 기다리지 않고 LACP 메시지를 보내는 `active` 모드입니다.

스위치에서는 같은 VLAN에 속한 두 포트를 포트 채널 1에 넣었습니다. `eth0`은 `Gi1/0/1`에, `eth1`은 `Gi1/0/2`에 연결했습니다.

`eth1` 쪽 랜선이 빠진 상태에서 리눅스 셸이 아니라 스위치 관리자 콘솔의 `switch#` 프롬프트 뒤에 다음 명령을 입력합니다. 아래는 [Cisco 명령 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html)의 형식에 맞춘 예시입니다.

```console
switch# show etherchannel 1 summary
...
Group  Port-channel  Protocol    Ports
------+-------------+-----------+----------------------------------------
 1     Po1(SU)       LACP        Gi1/0/1(P) Gi1/0/2(D)
```

`Po1(SU)`에서 `S`는 이더넷 프레임을 전달하는 2계층 포트 채널이라는 뜻입니다. `U`는 사용 중이라는 표시입니다. 랜선이 빠진 `Gi1/0/2`는 `D`(down)입니다. **`Gi1/0/1`에는 묶음에 참여한다는 `P`가 남아 있습니다.**

## 서버는 왜 묶음 전체를 down으로 볼까

이 서버의 본딩 설정에는 최소 링크 수(`min_links`)가 2로 들어 있습니다. 이 값이 원인입니다. 시험 서버에서 관리자 권한으로 `bond0`의 상태를 확인하면 포트별 LACP 정보도 보입니다. 아래는 [리눅스 6.12 소스](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_procfs.c#L58-L263)의 출력 형식을 따른 예시입니다.

```console
$ sudo cat /proc/net/bonding/bond0
...
Bonding Mode: IEEE 802.3ad Dynamic link aggregation
...
MII Status: down
...
Min links: 2
...
Active Aggregator Info:
        Aggregator ID: 1
        Number of ports: 1
...
Slave Interface: eth0
MII Status: up
...
Aggregator ID: 1
...
details actor lacp pdu:
...
    port state: 61
details partner lacp pdu:
...
    port state: 61
...
Slave Interface: eth1
MII Status: down
...
```

리눅스는 `bond0` 안에서 함께 쓸 수 있는 포트끼리 한 그룹으로 묶습니다. 이 그룹을 aggregator라고 합니다. `Active Aggregator Info`는 그중 지금 선택한 그룹의 정보입니다. 그룹을 고르는 기준은 [커널 Bonding HOWTO의 `ad_select`](https://docs.kernel.org/6.12/networking/bonding.html)에 있습니다. 그룹 번호(`Aggregator ID`)가 1이고 `eth0` 아래에도 1이 찍혔습니다. 두 번호는 서버 안에서 비교합니다. 스위치의 `Po1`과 번호를 맞출 필요는 없습니다.

첫 번째 `MII Status`는 `bond0` 전체의 상태입니다. 커널은 [선택한 그룹에서 살아 있는 포트 수](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c#L2742-L2772)를 최소 링크 수인 `Min links`와 비교합니다. 랜선 두 가닥 중 하나가 빠져 `Number of ports`는 1입니다. **최소 두 개에 못 미치니 `eth0`은 `up`이어도 `bond0`은 `down`입니다.**

```map
title: 랜선 하나가 빠진 뒤 양쪽이 본 상태
desc: 서버는 링크가 두 개 있어야 하고 스위치는 하나로도 포트 채널을 유지합니다.
size: [10, 4.6]
nodes:
  - { id: bond, x: 0, y: 1.4, w: 2.1, h: 1.8, t: bond0, d: down, tone: red }
  - { id: a, x: 2.8, y: 0, w: 1.9, h: 1.7, t: eth0, d: up, tone: green }
  - { id: b, x: 2.8, y: 2.9, w: 1.9, h: 1.7, t: eth1, d: down, tone: red }
  - { id: c, x: 5.3, y: 0, w: 1.9, h: 1.7, t: Gi1/0/1, d: P, tone: green }
  - { id: d, x: 5.3, y: 2.9, w: 1.9, h: 1.7, t: Gi1/0/2, d: D, tone: red }
  - { id: po, x: 7.9, y: 1.4, w: 2.1, h: 1.8, t: Po1, d: 사용 중, tone: green }
edges:
  - { from: bond, to: a, plain: true }
  - { from: bond, to: b, plain: true }
  - { from: a, to: c, plain: true, tone: green }
  - { from: b, to: d, plain: true, dash: true, tone: red }
  - { from: c, to: po, plain: true }
  - { from: d, to: po, plain: true }
```

## 남은 포트는 LACP 협상을 마쳤을까

`eth0` 아래에 `port state: 61`이 두 번 나옵니다. 첫 번째는 서버 자신(`actor`)의 상태이고 두 번째는 상대 스위치(`partner`)가 알려 온 상태입니다.

리눅스는 [포트 상태를 나타내는 값](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/if_bonding.h#L99-L107)을 모두 더해 숫자 하나로 표시합니다. 여기서는 `32 + 16 + 8 + 4 + 1 = 61`입니다. 숫자가 달라도 2진수로 펼쳐서 동기화, 수신, 송신 세 자리를 봅니다.

```bits
title: 두 장비가 알린 포트 상태 61
desc: 오른쪽부터 1, 2, 4, 8, 16, 32, 64, 128을 뜻합니다.
rows:
  - cells: [0, 0, 1, 1, 1, 1, 0, 1]
    groups:
      - { n: 2, t: 기타 }
      - { n: 1, t: 송신, tone: green }
      - { n: 1, t: 수신, tone: green }
      - { n: 1, t: 동기화, tone: blue }
      - { n: 3, t: 기타 }
```

동기화(`8`)를 알린 장비는 해당 링크를 알맞은 묶음에 넣은 상태입니다. 수신(`16`, Collecting)이 켜지면 이 포트로 들어온 데이터를 묶음에 넘길 수 있습니다. 송신(`32`, Distributing)이 켜지면 묶음에서 이 포트로 데이터를 내보낼 수 있습니다.

나머지 [4와 1](https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-series-switches/220367-troubleshoot-etherchannels-on-catalyst-9.html)은 각각 묶을 수 있는 포트라는 표시와 LACP의 `active` 표시입니다. 양쪽 모두 동기화, 수신, 송신이 1이니 남은 링크의 LACP 협상은 끝났습니다.

## 스위치 두 대에 한 가닥씩 꽂으면 어떨까

두 스위치가 LACP로 서로 다른 장비 ID를 알리면 리눅스는 두 링크를 다른 그룹에 넣습니다. 포트 채널 이름을 `Po1`로 맞춰도 선택한 그룹에는 링크가 하나만 남습니다. 두 스위치를 따로 운영한다면 앞서 본 `active-backup`을 씁니다. 두 포트가 같은 망에 닿고 서버가 링크 장애를 감지할 수 있어야 합니다.

Catalyst 9300 두 대를 [스택](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_etherchannels.html)으로 묶으면 한 장비처럼 동작합니다. 두 장비에 걸쳐 포트 채널 하나를 만들면 서버는 두 링크에서 같은 장비 ID를 받습니다. 리눅스는 장비 ID와 함께 [키(key)](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c#L1581-L1590)도 비교합니다. 함께 묶을 포트에 각 장비가 붙이는 번호로, 서버 쪽 키끼리, 스위치 쪽 키끼리 같아야 합니다.

## 한 가닥만 남아도 통신하게 하려면

처음 예에서 스위치는 `port-channel min-links`의 기본값인 1을 씁니다. 리눅스의 `802.3ad` 모드에서 `min_links`의 기본값은 0이고 1과 똑같이 동작합니다. 이 서버는 앞에서 본 대로 2로 설정돼 있습니다.

> [!WARNING]
> 두 링크의 대역폭이 모두 필요해서 정한 기준이라면 낮추지 않습니다. 아래 명령은 별도 콘솔로 접속한 시험 서버에서만 실행합니다.

시험 서버에서 `eth0`만 남은 채로 지금 값을 확인한 뒤 [최소 링크 수](https://github.com/iproute2/iproute2/blob/v7.4.0/ip/iplink_bond.c#L347-L352)를 1로 낮춥니다. 이 값은 본딩 장치를 내리지 않고 바꿀 수 있습니다.

```console
$ cat /sys/class/net/bond0/bonding/min_links
2
$ sudo ip link set dev bond0 type bond min_links 1
```

이 명령은 재부팅하면 사라집니다. 되돌릴 때는 같은 명령에서 1을 2로 바꿉니다. 계속 쓰려면 netplan의 `bond0` 아래 `parameters`에 `min-links: 1`을 적고 `sudo netplan try`로 적용합니다.

같은 시험 서버에서 `bond0`의 상태를 다시 읽습니다. 아래는 [커널의 링크 상태 판정](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_options.c#L1553-L1562) 결과를 앞과 같은 형식으로 나타낸 예입니다.

```console
$ sudo cat /proc/net/bonding/bond0
...
MII Status: up
...
Min links: 1
...
Active Aggregator Info:
        Aggregator ID: 1
        Number of ports: 1
...
```

`Number of ports`는 1 그대로인데 맨 위 `MII Status`가 `up`으로 바뀌었습니다. 이제 서버가 실제로 응답하는지 확인합니다.

시험망에서 `bond0`의 주소는 `192.0.2.1/24`이고 서버는 `ping`에 응답하도록 설정했습니다. 같은 VLAN에 있는 리눅스 PC(`192.0.2.2/24`)에서 서버로 `ping`을 한 번 보냅니다. 아래는 [iputils 소스](https://github.com/iputils/iputils/blob/20250605/ping/ping_common.c#L934-L936)의 출력 형식을 따른 예시입니다.

```console
$ LC_ALL=C ping -c 1 192.0.2.1
...
1 packets transmitted, 1 received, ...
...
```

`1 received`는 랜선 한 가닥만 연결된 서버에서 답이 돌아왔다는 뜻입니다.
