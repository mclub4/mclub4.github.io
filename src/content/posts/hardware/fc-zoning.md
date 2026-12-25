---
title: "SAN 스위치에 연결했는데 왜 스토리지가 안 보일까"
description: "Cisco MDS의 로그인 목록과 활성 zone에서 포트 이름을 대조해 새 서버만 스토리지를 찾지 못하는 이유를 짚습니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버와 스토리지가 모두 FC 패브릭에 로그인해도 이름 서버는 zoning이 허용한 타깃만 서버에 알려 줍니다."
  - "Cisco MDS에서 WWPN으로 zone을 구성했다면 해당 VSAN의 활성 zoneset에서 두 포트 이름이 같은 zone에 있는지 봅니다."
  - "서로 독립된 패브릭 A와 B에서는 각 경로에 연결한 포트끼리 따로 확인합니다."
tags: [FC, SAN, zoning, WWPN, Cisco MDS, zoneset]
needs: [san-path]
next: [lun-masking]
sources:
  - { t: "Cisco MDS 9000 NX-OS 9.5(1) 릴리스 노트", u: "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x/release-notes/cisco-mds-9000-nx-os-release-notes-951.html" }
  - { t: "Cisco MDS 9000 Fabric Configuration Guide 9.x, 패브릭 로그인과 이름 서버", u: "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x/configuration/fabric/cisco-mds-9000-nx-os-fabric-configuration-guide-9x/managing_flogi.html" }
  - { t: "Cisco MDS 9000 Fabric Configuration Guide 9.x, zone 구성과 Autozone 예제", u: "https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x/configuration/fabric/cisco-mds-9000-nx-os-fabric-configuration-guide-9x/configuring_and_managing_zones.html" }
  - { t: "NetApp ONTAP, FC와 FCoE에서 zone에 넣을 포트 이름", u: "https://docs.netapp.com/us-en/ontap/san-config/fibre-channel-fcoe-zoning-concept.html" }
  - { t: "NetApp ONTAP, 두 패브릭의 zone 구성 예", u: "https://docs.netapp.com/us-en/ontap/san-config/fc-fcoe-recommended-zoning-configuration.html" }
---

새 서버를 스토리지 전용 스위치에 연결했습니다. 양쪽에 연결 표시등이 켜졌습니다. 같은 스위치에 꽂은 옆 서버에서는 스토리지가 잘 보입니다. 그런데 새 서버에서는 그 스토리지를 찾을 수 없습니다.

## 스위치에 두 포트가 다 보일까

먼저 [FC로 연결한 경로](/posts/san-path/)의 양 끝에서 포트 이름(WWPN)을 하나씩 적어 둡니다. 새 서버에서는 FC 카드(HBA)의 포트 이름을 봅니다. 스토리지 관리 화면에서는 이 서버의 요청을 받을 타깃 포트 이름을 봅니다.

FC 스위치로 이은 망을 패브릭이라고 합니다. 포트가 패브릭에 로그인하면 스위치가 통신에 쓸 주소(FCID)를 줍니다. 이 로그인 절차가 FLOGI입니다.

여기서는 두 포트를 같은 Cisco MDS 스위치에 연결했습니다. 스위치 운영체제는 NX-OS 9.5(1)입니다. 조회 권한이 있는 계정으로 스위치에 접속해 `switch#` 뒤의 명령만 입력합니다. `switch#`은 MDS 스위치의 프롬프트이고 리눅스 셸이 아닙니다.

아래 출력에서는 포트 이름 가운데를 `xx`로 가렸습니다. 스위치에서 로그인 목록을 봅니다. FLOGI 출력 형식은 Cisco 설정 가이드를 따랐습니다. 값은 같은 가이드의 Autozone 예제에서 가져왔습니다.

```console
switch# show flogi database
...
INTERFACE  VSAN  FCID      PORT NAME                NODE NAME
...
...        1     0xee0001  20:00:xx:xx:xx:xx:00:01  ...
...        1     0xee0020  20:01:xx:xx:xx:xx:01:00  ...
...
```

적어 둔 이름과 맞춰 볼 열은 **`PORT NAME`**입니다. 새 서버의 포트 이름은 `00:01`로, 타깃의 포트 이름은 `01:00`으로 끝납니다. 글에서는 끝자리로 줄여 부르지만 실제로는 이름 전체를 비교합니다.

둘 다 로그인했고 `VSAN`도 1로 같습니다. VSAN은 스위치에서 FC 망을 논리적으로 나눈 단위입니다. 한쪽 이름이 없다면 그 포트의 케이블이 어느 스위치로 가는지부터 봅니다. 로그인 기록은 해당 포트를 직접 연결한 스위치에서 찾습니다.

## 이름 서버는 상대를 골라서 알려 줍니다

패브릭에서 포트의 이름과 주소, 역할을 보관하는 서비스가 이름 서버(FCNS)입니다. 로그인한 두 포트가 여기에 어떤 역할로 등록됐는지 봅니다.

같은 스위치에서 이름 서버의 등록 목록을 조회합니다. Cisco의 Autozone 예제에서 새 서버가 들어온 뒤의 출력 일부를 옮겼습니다.

```console
switch# show fcns database
VSAN 1:
...
FCID        TYPE  PWWN                     (VENDOR)  FC4-TYPE:FEATURE
...
0xee0000    N     20:00:xx:xx:xx:xx:00:00            scsi-fcp:init
0xee0001    N     20:00:xx:xx:xx:xx:00:01            scsi-fcp:init
0xee0020    N     20:01:xx:xx:xx:xx:01:00            scsi-fcp:target
...
```

이번에는 `PWWN`이 포트 이름입니다. 맨 오른쪽의 `init`은 요청을 보내는 쪽이고 `target`은 받는 쪽입니다. 새 서버 `00:01`과 타깃 `01:00`이 둘 다 등록돼 있습니다. 첫 줄의 `00:00`은 옆 서버의 포트 이름입니다. 새 서버와 마지막 한 자리만 다릅니다.

서버도 타깃을 찾으려고 이름 서버에 목록을 요청합니다. 이때 이름 서버는 **요청을 보낸 포트가 통신할 수 있는 상대만** 골라서 알려 줍니다. 그래서 관리자가 본 목록에 타깃이 있어도 새 서버가 받은 목록에는 빠질 수 있습니다.

## 활성 zone에서 두 이름을 함께 찾습니다

패브릭에서 어느 포트끼리 통신할 수 있는지 정하는 일을 zoning이라고 합니다. 서로 통신할 포트를 묶은 그룹이 zone입니다. 여기서는 장치의 WWPN으로 구성원을 지정합니다.

zone을 하나 이상 모은 묶음이 zoneset입니다. Cisco MDS에서 한 VSAN에 동시에 활성화할 수 있는 zoneset은 하나입니다. 스위치는 활성화할 때 만든 복사본을 씁니다. 원본을 편집해도 다시 활성화하기 전까지는 이전 내용이 적용됩니다.

같은 스위치에서 `active`를 붙여 현재 적용 중인 묶음을 봅니다. `1`은 로그인 목록에서 확인한 VSAN 번호로 바꿉니다. Cisco 예제에서 새 포트를 반영하기 전의 출력입니다. zoneset과 zone 이름은 예시용으로 바꿨습니다.

```console
switch# show zoneset active vsan 1
zoneset name fabric_a vsan 1
  zone name old_server vsan 1
  * fcid 0xee0000 [pwwn 20:00:xx:xx:xx:xx:00:00]
  * fcid 0xee0020 [pwwn 20:01:xx:xx:xx:xx:01:00]
```

타깃 `01:00` 바로 위에 있는 이름은 옆 서버의 `00:00`입니다. 이 묶음에는 `old_server` 하나뿐입니다. 새 서버 `00:01`과 타깃이 함께 속한 zone이 없으니 이름 서버가 새 서버에 이 타깃을 알려 주지 않습니다.

zone이 여러 개라면 타깃이 나온 곳마다 같은 `zone name` 아래에 새 서버도 있는지 봅니다. 두 이름이 같은 `zoneset` 안에 있어도 서로 다른 zone에만 속하면 통신할 수 없습니다.

활성 zone에 속하지 않은 포트는 기본 zone에 들어갑니다. 앞의 출력에 나온 포트 중에서는 새 서버의 포트만 기본 zone에 속합니다. 타깃도 기본 zone에 속한다면 해당 VSAN의 기본 zone 정책을 확인합니다.

같은 스위치에서 zone 상태를 조회합니다. Cisco 문서의 출력에서 VSAN 1의 정책이 나온 줄을 골랐습니다.

```console
switch# show zone status
VSAN: 1 default-zone: deny distribute: active only Interop: default
...
```

`default-zone: deny`면 기본 zone에 있는 포트끼리도 통신할 수 없습니다. `permit`이면 기본 zone 안에서 서로 통신할 수 있습니다.

## 케이블을 옮겨도 같은 zone에 남을까

같은 패브릭의 같은 VSAN 안에서 서버 케이블을 다른 스위치 포트로 옮긴다고 해 봅니다. HBA 포트는 그대로입니다.

| zone 구성원을 정한 기준 | 같은 VSAN 안에서 스위치 쪽만 옮긴 뒤 |
| --- | --- |
| 장치의 WWPN | HBA 포트 이름이 같으니 같은 zone에 남습니다. |
| 스위치 포트의 WWPN | 새로 꽂은 스위치 포트의 zone을 따릅니다. |

반대로 스위치 쪽은 그대로 두고 HBA를 교체하면 장치의 WWPN이 달라질 수 있습니다. 장치의 WWPN으로 구성했다면 활성 zone에 예전 카드의 이름만 남아 있지 않은지 봅니다.

NetApp ONTAP에서는 장치의 WWPN으로 zone을 구성합니다. 타깃 쪽은 스토리지가 서버에 제공하는 논리 인터페이스(LIF)의 WWPN을 씁니다. 케이블을 꽂은 물리 포트에는 별도의 WWPN이 있습니다.

## 패브릭 A와 B는 따로 확인합니다

새 서버가 서로 독립된 패브릭 A와 B에 연결돼 있다고 해 봅니다. 앞에서 확인한 스위치는 A에 있습니다.

```map
title: 같은 서버에서 같은 스토리지로 이어지는 두 경로
desc: 선은 케이블입니다. 각 패브릭에서 확인할 포트 한 쌍만 그렸습니다.
size: [9, 5.4]
groups:
  - { t: 새 서버, x: 0, y: 0, w: 2.6, h: 5.4, tone: blue }
  - { t: 스토리지, x: 6.4, y: 0, w: 2.6, h: 5.4, tone: green }
nodes:
  - { id: ha, x: 0.2, y: 1, w: 2.2, h: 1.6, t: HBA 포트 A, d: "끝 00:01" }
  - { id: hb, x: 0.2, y: 3.4, w: 2.2, h: 1.6, t: HBA 포트 B }
  - { id: a, x: 3.4, y: 1, w: 2.2, h: 1.6, t: 패브릭 A, d: FC 스위치, tone: ink }
  - { id: b, x: 3.4, y: 3.4, w: 2.2, h: 1.6, t: 패브릭 B, d: FC 스위치, tone: ink }
  - { id: ta, x: 6.6, y: 1, w: 2.2, h: 1.6, t: 타깃 A, d: "끝 01:00" }
  - { id: tb, x: 6.6, y: 3.4, w: 2.2, h: 1.6, t: 타깃 B }
edges:
  - { from: ha, to: a, plain: true, tone: blue }
  - { from: a, to: ta, plain: true, tone: blue }
  - { from: hb, to: b, plain: true }
  - { from: b, to: tb, plain: true }
```

아래쪽 경로를 확인할 때는 B의 스위치에서 HBA 포트 B와 타깃 B의 이름을 찾습니다. 두 이름이 같은 zone에 있어도 위쪽 경로의 통신까지 허용되지는 않습니다.

위쪽 경로에서는 옆 서버의 zone을 그대로 두고, HBA 포트 A와 타깃 A를 묶은 zone을 더합니다.

> [!WARNING]
> [Cisco 가이드](https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x/configuration/fabric/cisco-mds-9000-nx-os-fabric-configuration-guide-9x/configuring_and_managing_zones.html)에 따르면 zoneset을 활성화하면 편집본(full zoneset)을 복사한 내용이 그 VSAN의 zoning이 됩니다. 편집본에 `old_server`가 빠져 있으면 옆 서버도 스토리지를 잃습니다. 활성화하기 전에 `show zoneset vsan 1`(편집본)과 `show zoneset active vsan 1`(지금 적용 중)을 견줘 기존 zone이 모두 있는지 확인하고, 두 출력을 저장해 둡니다. 점검 시간에 패브릭 A부터 바꾸고, B는 A의 확인이 끝난 뒤에 바꿉니다.

변경 권한이 있는 계정으로 패브릭 A의 스위치에 접속해 설정 모드에서 입력합니다. 명령 형식은 같은 Cisco 가이드를 따랐습니다. `xx` 자리는 앞에서 적어 둔 이름 전체로 채웁니다.

```console
switch# configure terminal
switch(config)# zone name new_server vsan 1
switch(config-zone)# member pwwn 20:00:xx:xx:xx:xx:00:01
switch(config-zone)# member pwwn 20:01:xx:xx:xx:xx:01:00
switch(config-zone)# exit
switch(config)# zoneset name fabric_a vsan 1
switch(config-zoneset)# member new_server
switch(config-zoneset)# exit
switch(config)# zoneset activate name fabric_a vsan 1
```

`show zone status`에 `mode: enhanced`가 보이는 스위치에서는 활성화가 보류됩니다. 이때는 `zone commit vsan 1`까지 실행해야 적용됩니다. 되돌릴 때는 `zoneset name fabric_a vsan 1` 아래에서 `no member new_server`로 새 zone을 빼고 다시 활성화합니다.

같은 스위치에서 활성 zoneset을 다시 확인합니다. Cisco 예제의 변경 후 구성원을 활성 zoneset 출력 형식에 맞춰 적었습니다.

```console
switch# show zoneset active vsan 1
zoneset name fabric_a vsan 1
  ...
  zone name new_server vsan 1
  * fcid 0xee0001 [pwwn 20:00:xx:xx:xx:xx:00:01]
  * fcid 0xee0020 [pwwn 20:01:xx:xx:xx:xx:01:00]
  ...
```

이제 `new_server` 아래에 `00:01`과 `01:00`이 나란히 있습니다. `...` 자리의 `old_server`도 그대로 있는지 봅니다. 패브릭 A가 이 두 포트의 FC 통신을 허용합니다. 이 출력만으로는 스토리지가 새 서버에 어느 디스크를 내줬는지 알 수 없습니다.
