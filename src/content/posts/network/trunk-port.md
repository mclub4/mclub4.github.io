---
title: "같은 랜선으로 VLAN 10은 통하는데 왜 20만 끊길까"
description: "802.1Q 태그에서 VLAN 번호를 읽고, 두 스위치의 트렁크 포트 중 어디에서 VLAN 20이 막히는지 찾습니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "여러 VLAN의 프레임이 같은 포트로 들어와도 802.1Q 태그가 붙어 있으면 스위치는 태그 속 VLAN 번호로 구별합니다."
  - "양쪽 트렁크 포트가 VLAN 10을 허용해도 한쪽 허용 목록에서 20이 빠지면 VLAN 20의 데이터는 그 연결을 지나지 못합니다."
  - "태그 없는 프레임은 장비 설정에 따라 처리가 달라지므로 양쪽의 native VLAN과 태그 설정도 확인합니다."
tags: [트렁크 포트, VLAN, 802.1Q, native VLAN, allowed VLAN]
needs: [access-port]
next: [inter-vlan, stp-loop]
sources:
  - { t: "IEEE 802.1Q-2022, Bridges and Bridged Networks", u: "https://1.ieee802.org/maintenance/p802-1q-rev/" }
  - { t: "Cisco, 이더넷 프레임에서 802.1Q 태그의 위치와 구조", u: "https://www.cisco.com/c/en/us/support/docs/lan-switching/8021q/17056-741-4.html" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, Configuring VLAN Trunks", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlan_trunks.html" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, show interfaces의 trunk 출력", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/interface_and_hardware_commands.html" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, switchport trunk와 vlan dot1q tag native", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html" }
---

스위치 A와 B를 랜선 하나로 이었습니다. 양쪽에 업무용 서버와 시험용 서버가 한 대씩 있습니다. 업무용 서버끼리는 파일을 잘 주고받습니다. 그런데 A 쪽 시험용 서버에서 B 쪽 시험용 서버로 요청을 보내면 답이 없습니다.

## 랜선 양 끝에서 허용한 VLAN을 봅니다

두 스위치에서 용도별로 가상 망(VLAN)을 나눴습니다. 업무용 서버는 VLAN 10에, 시험용 서버는 VLAN 20에 연결했습니다. 시험용 서버의 주소는 A 쪽이 `192.0.2.1/24`, B 쪽이 `192.0.2.2/24`입니다.

A 쪽 시험용 리눅스 서버에서 B 쪽 서버로 `ping` 요청을 한 번 보냅니다. 아래는 [iputils 소스](https://github.com/iputils/iputils/blob/20250605/ping/ping_common.c#L934-L951)의 형식에 맞춰 보낸 횟수와 받은 횟수만 남긴 예시입니다.

```console
$ LC_ALL=C ping -c 1 192.0.2.2
...
1 packets transmitted, 0 received, ...
```

`0 received`만 보면 어디서 막혔는지 모릅니다. 그런데 같은 랜선을 쓰는 VLAN 10은 통합니다. 두 스위치를 잇는 포트에서 VLAN별로 설정이 다른지 봅니다.

랜선 하나로 여러 VLAN의 데이터를 주고받는 연결을 **트렁크(trunk)**라고 합니다. 트렁크 양 끝에서 어떤 VLAN을 허용할지는 포트마다 따로 정합니다.

여기서는 두 스위치 모두 Cisco Catalyst 9300(IOS XE 17.18.x)입니다. 두 장비에 VLAN 10과 20이 이미 있고, 서로 연결한 포트는 양쪽 모두 `Gi1/0/1`입니다.

스위치 A의 관리자 콘솔에서 명령을 입력합니다. 블록 맨 앞의 `A#`, `B#`은 리눅스 셸이 아니라 각 스위치 콘솔의 프롬프트입니다. 아래는 [Cisco 명령 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/interface_and_hardware_commands.html)의 출력 형식을 따른 예시입니다.

```console
A# show interfaces gigabitethernet1/0/1 trunk
Port        Mode    Encapsulation  Status        Native vlan
Gi1/0/1     on      802.1q         trunking      1

Port        Vlans allowed on trunk
Gi1/0/1     1,10,20
...
```

스위치 B의 관리자 콘솔에서도 같은 명령을 입력합니다. 같은 안내서의 형식에 맞춘 B 쪽 출력 예시입니다.

```console
B# show interfaces gigabitethernet1/0/1 trunk
Port        Mode    Encapsulation  Status        Native vlan
Gi1/0/1     on      802.1q         trunking      1

Port        Vlans allowed on trunk
Gi1/0/1     1,10
...
```

양쪽의 `Status`가 모두 `trunking`이니 두 포트 다 트렁크로 동작합니다. 차이는 `Vlans allowed on trunk`에 있습니다. 10은 양쪽에 있지만 **20은 A에만 있습니다.** A가 VLAN 20의 데이터를 보내도 B가 이 포트에서 걸러 냅니다.

## 같은 포트로 들어온 두 VLAN을 어떻게 구별할까

이더넷에서 데이터를 주고받는 단위를 프레임이라고 합니다. 서버가 보낸 프레임에 VLAN 번호가 없어도 A는 [서버가 연결된 access 포트](/posts/access-port/)를 보고 VLAN을 구별합니다.

그런데 B에서 보면 두 서버가 보낸 프레임이 모두 `Gi1/0/1`로 들어옵니다. 포트만 봐서는 구별할 수 없습니다. 그래서 A는 이 두 VLAN의 프레임을 트렁크로 보낼 때 10이나 20을 적은 **802.1Q 태그**를 붙입니다.

```seq
title: VLAN 10과 20의 프레임이 B에 도착하면
desc: 서버 쪽은 일반 데이터용 access 포트입니다. 트렁크에서 A는 1, 10, 20을 허용하고 B는 1, 10을 허용합니다.
actors: [A 쪽 서버, 스위치 A, 스위치 B, B 쪽 서버]
msgs:
  - { gap: 업무용 서버끼리 }
  - { from: A 쪽 서버, to: 스위치 A, t: 태그 없음 }
  - { from: 스위치 A, to: 스위치 B, t: VLAN 10 태그, tone: blue }
  - { from: 스위치 B, to: B 쪽 서버, t: 태그 없음, tone: green }
  - { gap: 시험용 서버끼리 }
  - { from: A 쪽 서버, to: 스위치 A, t: 태그 없음 }
  - { from: 스위치 A, to: 스위치 B, t: VLAN 20 태그, tone: blue }
  - { note: 허용 목록에 20이 없어 폐기, at: 스위치 B, tone: red }
```

## 태그는 두 주소 바로 뒤에 들어갑니다

프레임 맨 앞에는 받는 쪽과 보내는 쪽의 랜카드 주소(MAC 주소)가 차례로 나옵니다. 주소 하나가 6바이트입니다. 첫 바이트를 0번으로 세면 두 주소 다음은 `6 + 6 = 12`번입니다.

파이썬으로 프레임을 만들어 태그를 넣기 전과 후를 비교해 봅니다. 네트워크로 보내지는 않습니다. 두 주소는 [문서용 MAC 주소](https://www.rfc-editor.org/rfc/rfc9542.html#section-2.1.4)입니다. 주소 다음에 오는 값은 데이터의 종류를 나타내는 EtherType입니다. 여기서는 [실험용 번호 `0x88b5`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/if_ether.h#L94)를 씁니다.

프레임 끝에 붙는 오류 검사 값을 제외하면 길이는 [60바이트](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/if_ether.h#L27-L35)입니다. 주소와 EtherType을 제외한 `60 - 12 - 2 = 46`바이트는 0으로 채웁니다.

`struct.pack`은 숫자를 바이트로 바꾸고 `unpack_from`은 지정한 위치에서 숫자를 읽습니다. `!H`는 2바이트 정수 하나를 큰 자릿수부터 쓰는 형식입니다. `!HH`는 그런 정수 두 개를 나란히 놓습니다.

파이썬 3.8 이상이 설치된 내 PC의 Bash에서 아래 블록을 한 번에 실행합니다.

```bash
python3 - <<'PY'
import struct

dst = bytes.fromhex("00 00 5e 00 53 02")
src = bytes.fromhex("00 00 5e 00 53 01")
plain = dst + src + struct.pack("!H", 0x88b5) + bytes(46)
print("태그 없음", plain[12:14].hex(" "))

for vid in (10, 20):
    tag = struct.pack("!HH", 0x8100, vid)
    frame = plain[:12] + tag + plain[12:]
    tci, = struct.unpack_from("!H", frame, 14)
    print("VLAN", tci & 0x0fff, frame[12:18].hex(" "))
PY
```

주소 다음부터 원래 EtherType까지만 16진수로 표시합니다. 아래는 파이썬 [`struct`](https://docs.python.org/3.15/library/struct.html)와 [`bytes.hex`](https://docs.python.org/3.15/builtins/stdtypes.html#bytes.hex) 문서의 규칙으로 계산한 출력입니다.

```text
태그 없음 88 b5
VLAN 10 81 00 00 0a 88 b5
VLAN 20 81 00 00 14 88 b5
```

```bits
title: VLAN 20 태그 하나를 넣기 전과 후
desc: 두 줄 모두 10번 바이트에서 시작합니다. 한 칸이 1바이트입니다.
rows:
  - label: 태그 없음
    cells: ["53", "01", "88", "b5", "00", "00", "00", "00"]
    groups:
      - { n: 2, t: 출발지 끝 }
      - { n: 2, t: 종류, tone: green }
      - { n: 4, t: 데이터 시작 }
  - label: 802.1Q 태그 추가
    cells: ["53", "01", "81", "00", "00", "14", "88", "b5"]
    groups:
      - { n: 2, t: 출발지 끝 }
      - { n: 4, t: 태그 4바이트, tone: blue }
      - { n: 2, t: 종류, tone: green }
```

`88 b5`가 12번에서 16번으로 밀렸습니다. 그 자리에 들어간 [`81 00`](https://www.cisco.com/c/en/us/support/docs/lan-switching/8021q/17056-741-4.html)은 이 형식의 VLAN 태그가 시작된다는 표시입니다. 뒤따르는 14번과 15번 바이트를 합친 값이 태그 제어 정보(TCI)입니다.

TCI의 16비트 중 [하위 12비트가 VLAN 번호](https://github.com/torvalds/linux/blob/v6.12/include/linux/if_vlan.h#L73-L77)입니다. 16진수 한 자리는 4비트이므로 오른쪽 세 자리만 읽습니다. 코드의 `& 0x0fff`가 그 세 자리를 남깁니다.

출력 둘째 줄의 `00 0a`에서 `a`는 10입니다. 셋째 줄의 `00 14`는 10진수로 `1 × 16 + 4 = 20`입니다. B가 허용 목록과 대조하는 번호가 바로 이 10과 20입니다.

## 태그가 없으면 어느 VLAN에 들어갈까

Catalyst 9300은 기본 설정에서 태그 없이 들어온 데이터를 트렁크 포트에 지정한 VLAN으로 분류합니다. 이 VLAN을 native VLAN이라고 합니다. 앞의 출력에서 `Native vlan`은 양쪽 다 1입니다. A는 VLAN 1의 데이터를 태그 없이 보내고 B도 VLAN 1로 받아들입니다.

이때 B가 읽은 번호는 자기 포트에 설정된 1입니다. B의 native VLAN이 10이라면 똑같은 프레임을 VLAN 10으로 분류할 수 있습니다. 그래서 양쪽의 native VLAN을 맞춥니다.

태그를 붙일지는 장비 설정에 따라 달라집니다. Catalyst 9300의 IOS XE 17.18.x 명령 안내서에는 [`vlan dot1q tag native`](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html)가 있습니다. 이 명령은 스위치 전체에 적용됩니다. 설정을 켜면 모든 802.1Q 트렁크 포트가 native VLAN 프레임에도 태그를 붙여 내보냅니다.

## B의 허용 목록에 20을 추가합니다

> [!WARNING]
> 시험용 트렁크가 맞는지 배선 기록과 양쪽 포트를 대조합니다. B에서 `switchport trunk allowed vlan 20`처럼 `add`를 빼면 기존 목록을 20 하나로 바꿉니다. 잘 통하던 VLAN 10도 끊깁니다.

바꾸기 전의 허용 목록은 앞의 B 출력(`1,10`)에 있습니다. 스위치 B의 관리자 콘솔에서 [Cisco의 트렁크 설정 절차](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlan_trunks.html)에 따라 다음 줄을 차례로 입력합니다.

```console
B# configure terminal
B(config)# interface gigabitethernet1/0/1
B(config-if)# switchport trunk allowed vlan add 20
B(config-if)# end
```

B의 관리자 콘솔에서 처음 명령을 다시 실행합니다. 아래는 Cisco 명령 안내서의 형식을 따른 변경 후 출력 예시입니다.

```console
B# show interfaces gigabitethernet1/0/1 trunk
Port        Mode    Encapsulation  Status        Native vlan
Gi1/0/1     on      802.1q         trunking      1

Port        Vlans allowed on trunk
Gi1/0/1     1,10,20

Port        Vlans allowed and active in management domain
Gi1/0/1     1,10,20

Port        Vlans in spanning tree forwarding state and not pruned
Gi1/0/1     1,10,20
```

허용 목록에 1과 10이 그대로 있고 20이 추가됐습니다. 그 아래 `allowed and active` 목록에도 20이 있으니 B에서 VLAN 20이 활성 상태입니다. 마지막 목록에 20이 보이면 이 포트가 VLAN 20의 데이터를 전달할 수 있는 상태입니다.

이제 A 쪽 시험용 리눅스 서버에서 같은 주소로 다시 요청합니다. 아래는 앞과 같은 iputils 소스의 형식을 따른 응답 예시입니다.

```console
$ LC_ALL=C ping -c 1 192.0.2.2
...
1 packets transmitted, 1 received, ...
...
```

`0 received`가 `1 received`로 바뀌었습니다. VLAN 20에서 B 쪽 시험용 서버의 답이 돌아왔습니다.

지금까지 바꾼 것은 실행 중인 설정(running-config)뿐입니다. B의 콘솔에서 `copy running-config startup-config`로 저장해야 스위치를 다시 켜도 VLAN 20이 허용 목록에 남습니다. 되돌릴 때는 같은 인터페이스에서 `switchport trunk allowed vlan remove 20`을 입력합니다.
