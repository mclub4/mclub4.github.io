---
title: "서버는 VLAN 번호를 모르는데 어떻게 VLAN 10에 들어갈까"
description: "랜선을 옮긴 뒤 게이트웨이가 응답하지 않는 이유를 스위치의 access 포트 설정에서 찾습니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "일반 데이터용 access 포트가 VLAN 10에 속하면 스위치는 그 포트로 들어온 태그 없는 프레임을 VLAN 10으로 분류합니다."
  - "스위치는 그 포트로 프레임을 내보낼 때도 태그를 붙이지 않으므로 서버에 VLAN 번호를 설정할 필요가 없습니다."
  - "랜선을 옮긴 뒤 게이트웨이에 닿지 않으면 새 포트가 실제로 access 모드로 동작하는지, 지정한 VLAN이 맞는지 확인합니다."
tags: [access 포트, VLAN, 스위치, PVID, untagged, Linux bridge]
needs: [vlan-boundary]
next: [trunk-port]
sources:
  - { t: "Cisco Catalyst 9300 IOS XE 17.18.x, Configuring VLANs", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlans.html" }
  - { t: "Cisco Catalyst 9300 IOS XE 17.18.x, Access Ports의 송수신 형식", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/int_hw/b_1718_int_and_hw_9300_cg/configuring_interface_characteristics.html" }
  - { t: "Cisco Catalyst 9300 IOS XE 17.18.x 명령 안내서, show interfaces switchport 출력", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html" }
  - { t: "Linux 매뉴얼 bridge(8), bridge vlan의 pvid와 untagged", u: "https://man7.org/linux/man-pages/man8/bridge.8.html" }
  - { t: "리눅스 6.12 소스, 브리지에서 VLAN을 정하고 태그를 처리하는 부분", u: "https://github.com/torvalds/linux/blob/v6.12/net/bridge/br_vlan.c#L473-L639" }
---

새 서버의 랜선을 같은 스위치의 다른 포트에 옮겨 꽂았습니다. 연결 표시등은 다시 켜졌고 서버의 IP 주소도 그대로입니다. 그런데 다른 망으로 데이터를 보내 주는 게이트웨이에서 답이 오지 않습니다.

## 새 포트의 VLAN을 확인합니다

서버 주소는 `192.0.2.73/24`, 게이트웨이 주소는 `192.0.2.1`입니다. 랜선을 옮기기 전에는 게이트웨이에 `ping`을 보내면 답이 왔습니다.

리눅스 서버에서 `ping -c 1`로 게이트웨이에 한 번만 응답을 요청합니다. 아래 예시는 [iputils 소스](https://github.com/iputils/iputils/blob/20250605/ping/ping_common.c#L934-L950)의 출력 형식을 따릅니다. 요청을 보낸 횟수와 응답을 받은 횟수만 남겼습니다.

```console
$ ping -c 1 192.0.2.1
...
1 packets transmitted, 0 received, ...
```

`0 received`만으로는 어디서 막혔는지 알 수 없습니다. 달라진 곳은 랜선을 꽂은 스위치 포트입니다. 배선 기록에는 이 서버가 쓸 가상 망(VLAN) 번호가 10으로 적혀 있습니다. 게이트웨이도 VLAN 10에 있습니다.

여기서는 Cisco Catalyst 9300(IOS XE 17.18.x)을 씁니다. 새로 꽂은 포트는 `GigabitEthernet1/0/2`, 줄여서 `Gi1/0/2`입니다. 리눅스 셸이 아니라 스위치의 관리자 콘솔에서 `switch#` 프롬프트 뒤에 다음 명령을 입력합니다. 아래는 [Cisco 명령 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html)의 출력에서 포트와 VLAN을 예시에 맞게 바꾼 화면입니다.

```console
switch# show interfaces gigabitethernet1/0/2 switchport
Name: Gi1/0/2
...
Operational Mode: static access
...
Access Mode VLAN: 20 (green)
...
```

`Operational Mode`를 보니 새 포트는 `static access`로 동작합니다. 여기서 쓰는 일반 데이터용 access 포트는 관리자가 지정한 VLAN 하나에 속합니다. 그 번호가 `Access Mode VLAN`에 나옵니다. 새 포트에 지정한 번호는 **20**입니다.

## 서버가 보낸 프레임에는 VLAN 번호가 없습니다

이더넷에서 데이터를 한 번에 주고받는 단위를 프레임이라고 합니다. 프레임에 VLAN 번호를 적어 넣을 때 쓰는 부분이 VLAN 태그입니다. 이 서버는 옮기기 전에도 지금도 태그를 붙이지 않습니다.

이 서버가 게이트웨이에 `ping`을 보내려면 게이트웨이의 랜카드 주소(MAC 주소)가 필요합니다. 서버가 이 주소를 아직 모르면 [ARP 요청](/posts/arp-next-hop/)으로 물어봅니다.

```seq
title: 같은 ARP 요청을 서로 다른 포트로 보내면
desc: 서버와 게이트웨이는 각각 일반 데이터용 access 포트에 연결돼 있습니다. 게이트웨이 쪽은 계속 VLAN 10입니다.
actors: [서버, 스위치, 게이트웨이]
msgs:
  - { gap: 옮기기 전 }
  - { from: 서버, to: 스위치, t: ARP 요청, d: 태그 없음 }
  - { note: 기존 포트에서 VLAN 10으로 분류, at: 스위치, tone: blue }
  - { from: 스위치, to: 게이트웨이, t: ARP 요청, d: 태그 없음 }
  - { from: 게이트웨이, to: 스위치, t: ARP 응답, d: 태그 없음, dash: true, tone: green }
  - { from: 스위치, to: 서버, t: ARP 응답, d: 태그 없음, dash: true, tone: green }
  - { gap: 옮긴 뒤 }
  - { from: 서버, to: 스위치, t: ARP 요청, d: 태그 없음 }
  - { note: 새 포트에서 VLAN 20으로 분류, at: 스위치, tone: red }
  - { note: VLAN 10으로는 전달하지 않음, at: [스위치, 게이트웨이], tone: red }
```

그림에서 서버와 스위치 사이의 화살표만 봅니다. 옮기기 전에는 요청에도 응답에도 태그가 없습니다. 스위치는 [요청이 들어온 access 포트의 설정](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/int_hw/b_1718_int_and_hw_9300_cg/configuring_interface_characteristics.html)을 보고 요청을 VLAN 10으로 분류합니다. 응답을 같은 포트로 내보낼 때도 태그를 붙이지 않습니다.

옮긴 뒤에도 서버가 내보낸 요청만 보면 달라진 게 없습니다. 그런데 스위치는 새 포트에서 같은 요청을 받아 VLAN 20으로 분류합니다. [ARP 요청은 VLAN 경계를 넘지 않으므로](/posts/vlan-boundary/) VLAN 10에 있는 게이트웨이에는 닿지 않습니다.

## 리눅스 브리지는 두 방향을 따로 정합니다

리눅스에서 스위치 역할을 하는 소프트웨어가 브리지입니다. VLAN별로 프레임을 구분하는 VLAN 필터링을 켠 브리지에서 서버 쪽 포트에 쓸 [`bridge(8)`의 두 옵션](https://man7.org/linux/man-pages/man8/bridge.8.html)을 비교해 봅니다.

| VLAN 필터링을 켠 브리지의 VLAN 10 옵션 | 방향 | 동작 |
| --- | --- | --- |
| `pvid` | 서버에서 들어올 때 | 태그 없는 프레임을 VLAN 10으로 분류합니다. |
| `untagged` | 서버로 나갈 때 | VLAN 10의 프레임을 태그 없이 보냅니다. |

PVID는 태그 없는 프레임이 들어왔을 때 쓸 VLAN 번호입니다. `pvid`만 지정하면 요청은 VLAN 10에 들어가지만 [응답에는 VLAN 10 태그가 붙습니다](https://github.com/torvalds/linux/blob/v6.12/net/bridge/br_vlan.c#L486-L522). access 포트처럼 양쪽 다 태그 없이 주고받으려면 `untagged`도 지정합니다.

## 새 포트를 VLAN 10으로 바꿉니다

> [!WARNING]
> 포트의 VLAN을 바꾸면 기존 연결이 끊길 수 있습니다. 배선 기록과 실제 랜선을 대조해 시험 서버 전용 포트인지 확인합니다.

바꾸기 전에 스위치 콘솔에서 이 포트의 지금 설정을 출력해 기록해 둡니다. 되돌릴 때 이 기록을 봅니다.

```console
switch# show running-config interface gigabitethernet1/0/2
```

시험용 스위치에는 VLAN 10(`blue`)과 VLAN 20(`green`)이 이미 있습니다. 스위치의 관리자 콘솔에서 [Cisco의 access 포트 설정 예제](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlans.html)에 맞춰 다음 줄을 차례로 입력합니다.

```text
configure terminal
interface gigabitethernet1/0/2
switchport mode access
switchport access vlan 10
end
```

`switchport mode access`는 앞에서 확인한 access 모드를 그대로 유지합니다. 실제로 VLAN을 바꾸는 줄은 **`switchport access vlan 10`**입니다. `end`로 설정을 마칩니다. 이 변경은 실행 중인 설정에만 들어가므로, 재부팅 뒤에도 남기려면 `copy running-config startup-config`로 저장합니다.

같은 스위치의 관리자 콘솔에서 새 포트를 다시 확인합니다. 출력은 앞과 같은 형식의 예시입니다.

```console
switch# show interfaces gigabitethernet1/0/2 switchport
Name: Gi1/0/2
...
Operational Mode: static access
...
Access Mode VLAN: 10 (blue)
...
```

`static access`는 그대로이고 `Access Mode VLAN`이 10으로 바뀌었습니다. 이제 같은 리눅스 서버에서 게이트웨이에 다시 요청을 보냅니다. 출력은 처음과 같은 iputils 형식의 예시입니다.

```console
$ ping -c 1 192.0.2.1
...
1 packets transmitted, 1 received, ...
...
```

`0 received`가 `1 received`로 바뀌었습니다. 서버에 VLAN 번호를 설정하지 않아도 게이트웨이의 답이 돌아왔습니다.

되돌려야 하면 같은 방법으로 `configure terminal`, `interface gigabitethernet1/0/2`, `switchport access vlan 20`, `end`를 입력합니다. 기록해 둔 설정과 같아졌는지 `show running-config interface gigabitethernet1/0/2`로 비교합니다. 앞에서 설정을 저장했다면 되돌린 뒤에도 `copy running-config startup-config`로 다시 저장합니다.
