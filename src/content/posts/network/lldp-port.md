---
title: "이 서버의 랜선은 스위치 몇 번 포트에 꽂혔을까"
description: "랜선을 뽑지 않고 리눅스의 eno2가 어느 스위치에 연결됐는지 찾고, 스위치 쪽에서도 같은 선을 확인합니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버와 직접 연결된 스위치가 LLDP로 포트 이름을 알려 주면 `lldpctl`에서 서버의 `Interface`와 스위치의 `PortID`를 짝지어 읽습니다."
  - "Cisco Catalyst 1300의 `show lldp neighbors`에서 `Port`는 스위치의 포트이고 `Port ID`는 상대가 알려 준 포트입니다."
  - "LLDP 정보가 없으면 같은 VLAN에서 서버의 MAC 주소를 배운 포트를 따라가며 그 너머에 다른 스위치가 있는지 확인합니다."
tags: [LLDP, lldpctl, 스위치, 포트, MAC 주소 표]
needs: [switch-fdb]
next: [access-port]
sources:
  - { t: "IEEE 802.1AB-2026, 이웃 장비와의 연결 확인", u: "https://standards.ieee.org/ieee/802.1AB/11787/" }
  - { t: "lldpd 1.0.23 매뉴얼, lldpctl(8)과 포트 식별 방식", u: "https://lldpd.github.io/usage.html" }
  - { t: "lldpd 1.0.23 소스, 이웃 정보 출력", u: "https://github.com/lldpd/lldpd/blob/1.0.23/src/client/display.c" }
  - { t: "Cisco Catalyst 1300 명령 안내서, LLDP Commands", u: "https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1200-and-1300-Switches/cli/C1300-cli/lldp-commands.html" }
  - { t: "Cisco Catalyst 1300 명령 안내서, Address Table Commands", u: "https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1200-and-1300-Switches/cli/C1300-cli/address-table-commands.html" }
---

서버 뒤에 랜선이 네 가닥 꽂혀 있습니다. 리눅스 화면에는 `eno1`, `eno2`, `eno3`, `eno4`라는 이름이 보입니다. 이 중 `eno2`에서 나온 선이 스위치 몇 번 포트에 꽂혔는지 찾아야 합니다. 네 가닥 모두 통신 중이라 하나씩 뽑아 볼 수도 없습니다.

## 서버에서 랜선 반대편을 봅니다

리눅스에서 데이터를 주고받는 통로 하나를 네트워크 인터페이스라고 합니다. 이 서버는 랜선마다 하나씩 있습니다.

스위치는 랜선 반대편에 자기 이름과 포트 이름을 알려 줄 수 있습니다. 이렇게 이웃 장비에 자기 정보를 알리는 통신 규칙이 LLDP입니다. 리눅스에서는 `lldpd`라는 프로그램이 이 정보를 인터페이스별로 모아 둡니다.

Ubuntu 서버에서는 `sudo apt install lldpd`로 설치하면 서비스가 바로 시작됩니다. [lldpd 문서](https://lldpd.github.io/usage.html)에 따르면 이때부터 서버도 모든 물리 인터페이스로 LLDP를 보내 서버 이름과 커널 버전 같은 정보를 알립니다. 받기만 하려면 `sudo lldpcli configure lldp status rx-only`를 실행합니다. 이 설정은 서비스를 다시 시작하면 사라지므로, 계속 쓰려면 `lldpd`를 `-r` 옵션으로 실행합니다. 더 쓰지 않으면 `sudo apt remove lldpd`로 지웁니다.

여기서는 스위치가 LLDP를 보내고 서버의 `lldpd`가 받습니다. 리눅스 서버에서 `lldpctl` 뒤에 확인할 인터페이스 이름을 적습니다. 아래는 [lldpd 1.0.23의 출력 형식](https://github.com/lldpd/lldpd/blob/1.0.23/src/client/display.c)에 맞춰 이름과 주소를 예시용으로 바꾼 화면입니다.

```console
$ sudo lldpctl eno2
...
Interface:    eno2, via: LLDP, ...
  Chassis:
    ChassisID:    mac 00:00:5e:00:53:aa
    SysName:      sw-a
...
  Port:
    PortID:       ifname gi1/0/3
...
    TTL:          120
...
```

맨 위 `Interface`가 서버 쪽이고 `SysName`은 상대 장비 이름입니다. `PortID` 줄의 `ifname` 뒤 값이 포트 이름입니다. 스위치가 포트 ID를 어떤 형식으로 보내느냐에 따라 `ifname` 자리에 [`local`이나 `mac`](https://github.com/lldpd/lldpd/blob/1.0.23/src/lib/atoms/port.c#L41-L50)이 나올 수도 있습니다.

그러니 **`eno2`의 반대편은 `sw-a`의 `gi1/0/3`**입니다. [Cisco Catalyst 1300의 표기법](https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1200-and-1300-Switches/cli/C1300-cli/introduction.html)에서 맨 앞의 1은 장비 번호, 맨 뒤의 3은 포트 번호입니다.

장비 이름이 없거나 겹칠 때는 스위치가 보낸 자기 MAC 주소인 `ChassisID`로 구별합니다. 다른 스위치에도 3번 포트가 있으니 배선표에는 `ChassisID`와 `PortID`를 함께 적습니다.

## 스위치에서는 어느 칸을 볼까

서버도 LLDP를 보내고 스위치가 받는다면 스위치에서도 같은 선을 찾을 수 있습니다. 서버 `web-01`에서 나온 랜선 두 가닥이 `sw-a`에 꽂혀 있다고 해 봅니다. 서버 이름만으로는 두 선을 구별할 수 없습니다.

`lldpd`는 인터페이스에 별칭이 없으면 기본 설정에서 MAC 주소를 포트 ID로 보냅니다. 리눅스 서버에서 `eno2`의 MAC 주소를 먼저 읽습니다. [리눅스 6.12 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-class-net#L39-L46)의 형식에 맞춘 예시입니다.

```console
$ cat /sys/class/net/eno2/address
00:00:5e:00:53:02
```

리눅스 셸이 아니라 스위치 `sw-a`의 관리자 명령 화면에서 `sw-a#` 프롬프트 뒤에 입력해 이웃 목록을 봅니다. [Cisco의 LLDP 명령 예제](https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1200-and-1300-Switches/cli/C1300-cli/lldp-commands.html) 형식에 맞춰 같은 서버의 두 포트를 나란히 적었습니다.

```console
sw-a# show lldp neighbors
...
Port     Device ID          Port ID            System Name  Capabilities  TTL
...
gi1/0/2  00:00:5e:00:53:01  00:00:5e:00:53:01  web-01       H             120
gi1/0/3  00:00:5e:00:53:01  00:00:5e:00:53:02  web-01       H             120
...
```

`Device ID`는 서버 한 대를 가리키니 두 줄이 같습니다. 반면 `Port ID`는 서버의 어느 포트에서 보냈는지 알려 줍니다. **`Port ID`에서 `eno2`의 주소를 찾고 그 줄을 왼쪽으로 읽습니다.** 주소가 `02`로 끝나는 둘째 줄의 첫 칸 `Port`에 `gi1/0/3`이 보입니다.

## 마지막으로 받은 정보는 언제 사라질까

TTL은 받은 정보를 몇 초 동안 보관해도 되는지 나타내며, 보내는 쪽이 정합니다. 서버에는 스위치가 정한 값이, 스위치에는 서버가 정한 값이 보이므로 두 값이 다를 수 있습니다. 이 예에서는 둘 다 120초입니다. [`lldpd`의 기본 설정](https://lldpd.github.io/usage.html)도 30초마다 LLDP를 보내고 그 네 배인 120초를 TTL로 씁니다. 서버가 같은 정보를 다시 받으면 [마지막으로 받은 시각부터](https://github.com/lldpd/lldpd/blob/1.0.23/src/daemon/event.c#L780-L797) 120초를 새로 셉니다.

```spans
title: 서버가 LLDP를 한 번 더 받으면 만료 시각도 바뀝니다
desc: TTL은 120초입니다. 연결은 유지되지만 30초에 받은 뒤로 LLDP가 더 오지 않습니다.
axis: { from: 0, to: 150, step: 30, unit: 초 }
rows:
  - t: 처음 받았을 때
    bars: [{ from: 0, to: 120, t: 120초에 만료 예정, tone: gray }]
  - t: 30초에 다시 수신
    bars: [{ from: 30, to: 150, t: 150초에 만료 예정, tone: blue }]
```

그림처럼 30초에 마지막으로 받았다면 서버는 150초(30 + 120)에 이웃 정보를 지웁니다. 그전까지는 새 정보가 오지 않아도 예전 포트가 보일 수 있습니다.

## LLDP 정보가 없으면 MAC 주소를 따라갑니다

서버가 LLDP를 받기만 해도 서버 쪽에서는 스위치 포트를 찾을 수 있습니다. 양쪽 모두 이웃 정보가 없다면 [스위치의 MAC 주소 표](/posts/switch-fdb/)에서 `eno2`가 통신에 쓰는 주소를 찾습니다.

이번에는 `eno2`가 자기 MAC 주소로 보낸 데이터가 스위치 두 대를 거쳤습니다. 두 스위치가 모두 이 주소를 배웠다면 데이터가 온 길을 거꾸로 따라갈 수 있습니다.

```map
title: VLAN 2에서 같은 MAC 주소를 배운 두 스위치
desc: 화살표는 서버가 보낸 데이터가 지나간 방향입니다.
size: [9, 2]
nodes:
  - { id: host, x: 0, y: 0, w: 2.3, h: 2, t: web-01, d: eno2, tone: ink }
  - { id: a, x: 3.3, y: 0, w: 2.4, h: 2, t: sw-a, d: gi1/0/3으로 받음, tone: green }
  - { id: b, x: 6.6, y: 0, w: 2.4, h: 2, t: sw-b, d: gi1/0/2로 받음, tone: blue }
edges:
  - { from: host, to: a }
  - { from: a, to: b }
```

그림 오른쪽 `sw-b`의 관리자 명령 화면에서 주소 표를 봅니다. 아래는 [Cisco의 주소 표 예제](https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1200-and-1300-Switches/cli/C1300-cli/address-table-commands.html) 형식에 맞춰 VLAN 2에서 찾은 한 줄만 적은 예시입니다.

```console
sw-b# show mac address-table
...
VLAN      MAC Address         Port        Type
...
2         00:00:5e:00:53:02   gi1/0/2     dynamic
...
```

`dynamic`은 스위치가 통신을 보고 배운 항목입니다. 서버가 속한 네트워크인 VLAN 2에서 `eno2`의 주소를 찾으니 `gi1/0/2`가 나옵니다. 배선표를 보니 이 포트에는 다른 스위치 `sw-a`가 연결돼 있습니다.

이번에는 `sw-a`의 관리자 명령 화면에서 같은 명령을 실행합니다. Cisco의 주소 표 예제에서 주소를 예시용으로 바꾸고 VLAN 2의 한 줄만 남겼습니다.

```console
sw-a# show mac address-table
...
VLAN      MAC Address         Port        Type
...
2         00:00:5e:00:53:02   gi1/0/3     dynamic
...
```

같은 VLAN에서 같은 주소를 찾았는데 이번에는 `gi1/0/3`이 나옵니다. 두 스위치 모두 `eno2`에서 보낸 데이터를 받았지만 서버에 직접 연결된 곳은 `sw-a`의 `gi1/0/3`입니다.

> [!WARNING]
> 주소 표만으로는 서버가 그 포트에 바로 꽂혀 있는지 알 수 없습니다. 서버가 한동안 데이터를 보내지 않으면 주소가 표에서 사라질 수도 있습니다. 마지막에는 배선표를 대조하거나 실제 랜선을 따라가서 반대편을 확인합니다.
