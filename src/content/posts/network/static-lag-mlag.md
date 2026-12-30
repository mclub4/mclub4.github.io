---
title: "LACP 없이 묶은 포트는 왜 잘못 꽂아도 올라올까"
description: "정적으로 묶은 두 링크 중 하나를 다른 포트 채널에 꽂았을 때 일부 목적지만 끊기는 이유와, LACP와 MLAG가 이를 어떻게 다루는지 봅니다."
category: network
level: 2
date: 2026-12-30
checked: 2026-12-30
tldr:
  - "LACP 없이 묶은 링크(정적 LAG)는 링크 신호만 봅니다. 랜선을 다른 VLAN의 포트 채널에 꽂아도 up으로 보이고, 해시로 그 링크에 실린 흐름만 사라집니다."
  - "LACP를 쓰면 리눅스는 상대가 알린 시스템 ID와 키가 다른 링크를 다른 묶음에 넣어 쓰지 않습니다. 리눅스 6.12는 LACPDU가 끊기면 lacp_rate가 slow일 때 90초, fast일 때 3초 뒤에 링크를 뺍니다."
  - "MLAG는 스위치 두 대가 같은 시스템 ID로 LACP에 답하는 방식입니다. 두 스위치 사이 연결이 끊겼을 때의 동작은 벤더 문서와 시험으로 확인합니다."
tags: [LAG, LACP, 본딩, EtherChannel, MLAG, lacp_rate]
needs: [lacp-bond, stp-loop]
next: [bond-hash, vrrp-vip, split-brain-fencing]
sources:
  - { t: "리눅스 6.12, Linux Ethernet Bonding Driver HOWTO의 balance-xor와 lacp_rate", u: "https://docs.kernel.org/6.12/networking/bonding.html" }
  - { t: "리눅스 6.12 소스, LACP 타임아웃과 묶음 고르기", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, EtherChannel의 on 모드와 lacp rate", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_etherchannels.html" }
  - { t: "NVIDIA, MLAG Redundancy Scenarios", u: "https://docs.nvidia.com/networking-ethernet-software/knowledge-base/Configuration-and-Usage/Network-Interfaces/MLAG-Redundancy-Scenarios" }
  - { t: "GitHub 블로그, Downtime last Saturday (2012년 12월)", u: "https://blog.github.com/news-insights/the-library/downtime-last-saturday/" }
---

서버 `web-01`(192.0.2.10)의 `eth0`과 `eth1`을 `bond0`으로 묶었습니다. 리눅스는 `balance-xor` 모드이고, 스위치는 LACP 없이 `channel-group 1 mode on`으로 묶었습니다. 그런데 랙을 정리하다 `eth1`의 랜선이 포트 채널 1의 `Gi1/0/2`가 아니라 VLAN 20을 쓰는 포트 채널 2의 `Gi1/0/4`에 꽂혔습니다. 양쪽 모두 링크는 up입니다. 게이트웨이 192.0.2.1과는 통하는데 같은 VLAN의 `db-01`(192.0.2.20)과는 통하지 않습니다.

왜 일부 목적지만 끊기는지 계산해 보고, LACP로 바꿨을 때 서버가 잘못 꽂힌 링크를 빼는지 확인합니다.

## 정적 LAG는 링크 신호만 봅니다

여러 링크를 하나처럼 쓰는 묶음을 IEEE 802.1AX는 LAG(Link Aggregation Group)라고 부릅니다. Cisco는 EtherChannel이나 포트 채널, 리눅스는 본딩, 어떤 스위치는 trunk group이라고 부릅니다. LACP 없이 양쪽 설정만 맞춰 묶은 것을 정적 LAG라고 합니다.

[Catalyst 9300 설정 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_etherchannels.html)는 on 모드가 협상 없이 포트를 묶고, 양쪽이 모두 on일 때만 쓸 수 있다고 설명합니다.

`web-01`에서 본딩 상태를 봅니다. 아래는 [리눅스 6.12 소스](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_procfs.c#L58-L110)의 출력 형식을 따른 예시입니다.

```console
$ cat /proc/net/bonding/bond0
...
Bonding Mode: load balancing (xor)
Transmit Hash Policy: layer2 (0)
MII Status: up
...
Slave Interface: eth0
MII Status: up
...
Slave Interface: eth1
MII Status: up
...
```

두 포트 모두 `up`입니다. `balance-xor`에는 상대 장비 정보를 담는 줄이 없습니다. 리눅스는 랜선 너머에 어떤 포트가 있는지 모릅니다.

## 어느 목적지가 사라질지 계산할 수 있습니다

`balance-xor`의 기본 송신 정책은 `layer2`입니다. 리눅스 6.12는 [두 MAC 주소의 마지막 바이트와 프레임 종류 번호를 XOR](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_main.c#L4169-L4179)합니다. 그 값을 [링크 수로 나눈 나머지](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_main.c#L5267-L5282)로 링크를 고릅니다. XOR은 같은 자리 비트가 다르면 1을 남기는 연산이고, 자세한 계산은 [해시 글](/posts/bond-hash/)에 있습니다.

IPv4의 종류 번호 `0x0800`은 짝수라서 링크 두 개일 때 나머지를 바꾸지 않습니다. `eth0`, `eth1` 순서로 묶였다면 두 MAC 주소 마지막 바이트의 XOR이 짝수면 `eth0`, 홀수면 `eth1`입니다.

`bond0`의 MAC 주소는 `00:00:5e:00:53:11`입니다. 게이트웨이(`…:01`)로 가는 프레임은 `0x11 ^ 0x01 = 0x10`(16)이라 `eth0`으로 나갑니다. `db-01`(`…:20`)로 가는 프레임은 `0x11 ^ 0x20 = 0x31`(49)이라 `eth1`로 나갑니다. `eth1`로 나간 프레임은 VLAN 20에 들어가 `db-01`에 닿지 않습니다.

`web-01`에서 두 주소로 `ping`을 한 번씩 보냅니다. 아래는 iputils의 출력 형식을 따른 예시입니다.

```console
$ LC_ALL=C ping -c 1 -W 2 192.0.2.1 | grep transmitted
1 packets transmitted, 1 received, 0% packet loss, ...
$ LC_ALL=C ping -c 1 -W 2 192.0.2.20 | grep transmitted
1 packets transmitted, 0 received, 100% packet loss, ...
```

## LACP는 맞은편이 누구인지 확인합니다

LACP를 쓰면 두 장비가 링크마다 LACPDU라는 제어 프레임을 주고받습니다. 여기에는 장비를 구별하는 시스템 ID(우선순위와 MAC 주소)와, 함께 묶을 포트에 붙이는 키가 들어 있습니다. 리눅스는 [상대의 시스템 ID와 키가 같은 포트끼리만](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c#L1581-L1586) 한 묶음(aggregator)에 넣습니다. 묶음을 정하는 과정은 [LACP 글](/posts/lacp-bond/)에 있습니다.

```compare
title: eth1을 다른 포트 채널에 꽂았을 때
panels:
  - t: 정적 LAG
    tone: red
    steps:
      - 링크 신호 | 양쪽 모두 up입니다
      - 묶음에 넣음 | 맞은편을 확인하지 않습니다
      - 해시로 고른 흐름 | eth1에 실린 것만 사라집니다
  - t: LACP
    tone: green
    steps:
      - LACPDU | 맞은편의 시스템 ID와 키를 받습니다
      - 비교 | eth0의 상대와 다르면 다른 묶음입니다
      - 송신 | 고른 묶음의 eth0만 씁니다
```

아래에서는 포트 채널 1만 LACP로 바꿉니다. 포트 채널 2는 on 모드 그대로라 `eth1`은 LACPDU를 받지 못합니다. 리눅스는 [상대가 응답한 묶음을 먼저 고르므로](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c#L1672-L1697) 이때도 `eth1`을 쓰지 않습니다.

## lacp_rate가 고장을 알아채는 시간을 정합니다

LACP는 링크 불이 켜져 있어도 LACPDU가 끊기면 링크를 묶음에서 뺍니다. 중간에 미디어 컨버터 같은 장비가 있으면 건너편 구간이 끊겨도 서버 포트는 up으로 남을 수 있습니다.

[커널 Bonding HOWTO](https://docs.kernel.org/6.12/networking/bonding.html)에 따르면 `lacp_rate`는 상대에게 LACPDU를 보내 달라고 요청하는 간격입니다. 기본값 `slow`는 30초마다, `fast`는 1초마다입니다. 리눅스 6.12 소스는 [그 세 배인 90초와 3초](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_3ad.c#L27-L30)를 받기 제한 시간으로 씁니다.

```bars
title: LACPDU가 끊긴 뒤 링크를 뺄 때까지
rows:
  - { t: lacp_rate slow, v: 90, label: 90초, tone: red }
  - { t: lacp_rate fast, v: 3, label: 3초, tone: green }
foot: 리눅스 6.12의 받기 제한 시간입니다. 링크가 down이 되면 이 시간을 기다리지 않습니다.
```

각 장비의 설정은 자기 쪽이 얼마나 빨리 알아챌지를 정하므로 서버와 스위치를 모두 `fast`로 맞춥니다.

## 정적 LAG를 LACP로 바꿉니다

> [!WARNING]
> 리눅스 6.12는 [`mode`와 `lacp_rate`를 본딩 장치를 내린 상태에서만](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_options.c#L244-L354) 바꿉니다. 작업 중에는 통신이 끊기므로 별도 콘솔로 접속한 시험 장비에서 합니다.

먼저 스위치의 `switch#` 프롬프트에서 `show running-config interface GigabitEthernet1/0/1`과 `…1/0/2`의 출력을 적어 둡니다. 그다음 아래 줄을 차례로 입력합니다.

```text
configure terminal
interface range GigabitEthernet1/0/1 - 2
shutdown
no channel-group
channel-group 1 mode active
lacp rate fast
no shutdown
end
```

Cisco 안내서에는 on에서 active로 바꾸는 순서가 따로 없습니다. `channel-group 1 mode active`가 거부되면 `channel-group 1 mode on`과 `no shutdown`으로 되돌립니다.

서버 콘솔에서는 netplan 설정을 홈 폴더의 새 폴더에 복사해 둡니다. 재부팅 뒤에도 남아야 하므로 `/tmp`를 쓰지 않고, 폴더 이름을 적어 둡니다.

```console
$ work=$(mktemp -d "$HOME/netplan-bak.XXXXXX") && sudo cp -a /etc/netplan "$work/" &&
  echo "$work"
```

`/etc/netplan/`의 파일에서 `bond0` 아래 `parameters`의 `mode`를 바꾸고 `lacp-rate`를 더합니다. [netplan 문서](https://netplan.readthedocs.io/en/stable/netplan-yaml/)의 키 이름입니다.

```yaml
      parameters:
        mode: 802.3ad
        lacp-rate: fast
        mii-monitor-interval: 100
```

`sudo netplan generate`로 문법 오류가 없는지 본 뒤 `sudo reboot`으로 다시 켭니다. 다시 켜진 `web-01`에서 관리자 권한으로 상태를 봅니다. 아래는 리눅스 6.12 소스의 출력 형식을 따른 예시입니다.

```console
$ sudo cat /proc/net/bonding/bond0
...
LACP rate: fast
...
Active Aggregator Info:
        Aggregator ID: 1
        Number of ports: 1
...
Slave Interface: eth1
MII Status: up
...
Aggregator ID: 2
...
```

`eth1`은 up이지만 쓰는 묶음(`Aggregator ID: 1`)에 들어 있지 않습니다. 앞의 `ping` 두 줄을 다시 실행하면 이번에는 `192.0.2.20`도 `1 received`가 나옵니다. 랜선을 `Gi1/0/2`로 옮기면 `Number of ports`가 2가 됩니다.

되돌릴 때는 적어 둔 폴더를 `work`에 넣고 `sudo cp -a "$work/netplan/." /etc/netplan/`로 파일을 되돌린 뒤 다시 켭니다. 끝나면 `sudo rm -r -- "$work"`로 복사본을 지웁니다. 스위치에서는 같은 방법으로 `no lacp rate`, `no channel-group`, 적어 둔 `channel-group 1 mode on`을 차례로 넣습니다. `lacp rate`는 LACP 포트에서만 받는 명령입니다.

## MLAG는 스위치 두 대가 한 장비처럼 답합니다

스위치 두 대에 한 가닥씩 꽂으면 시스템 ID가 달라 [한 묶음이 되지 않습니다](/posts/lacp-bond/). MLAG(MC-LAG)에서는 두 스위치가 스택처럼 제어부를 합치지 않고, 같은 시스템 ID로 LACP에 답합니다. 두 스위치는 peer link로 상태를 주고받습니다. [NVIDIA Cumulus Linux 문서](https://docs.nvidia.com/networking-ethernet-software/knowledge-base/Configuration-and-Usage/Network-Interfaces/MLAG-Redundancy-Scenarios)는 peer link가 끊겼을 때를 대비해 별도 경로로 상대를 확인하는 backup IP를 권합니다.

```tree
title: Cumulus에서 peer link가 끊겼을 때 secondary의 동작
root:
  t: peer link 끊김
  d: backup IP로 primary를 확인합니다
  tone: orange
  children:
    - { t: primary가 응답함, d: 양쪽에 걸친 묶음의 포트를 내림, tone: green }
    - { t: 확인하지 못함, d: bond 인터페이스의 MAC을 시스템 ID로 씀, tone: red }
foot: primary가 살아 있으면 두 경우 모두 서버는 primary 쪽 링크로 통신합니다. primary가 꺼졌으면 secondary 쪽 링크가 올라옵니다.
```

두 번째 경우에 서버는 시스템 ID가 달라진 secondary 쪽 링크를 다른 묶음에 넣고, primary 쪽 링크만 씁니다.

전환이 기대와 다르게 될 수도 있습니다. GitHub가 2012년 12월에 공개한 장애 보고서를 보면, MLAG 스위치를 업그레이드한 뒤 문제를 조사하다 한 스위치의 에이전트 프로세스를 종료했습니다. 상대 스위치는 링크가 살아 있는데 신호가 없자 5초를 기다린 뒤, 상대가 비정상 상태로 살아 있다고 보고 혼자 동작했습니다. 묶음을 다시 맺고 STP가 다시 수렴하는 동안 액세스 스위치 사이 통신이 약 1분 30초 막혔습니다.

오래된 사례이고 구현은 장비마다 다릅니다. MLAG를 쓴다면 peer link, backup IP, 스위치 한 대 재부팅을 하나씩 끊어 보는 시험을 운영 전에 해 둡니다.
