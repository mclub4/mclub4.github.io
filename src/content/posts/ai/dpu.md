---
title: "랜카드 안에 서버가 들어간 이유, DPU"
description: "랜카드에서 리눅스를 돌리면 서버 CPU의 일을 덜고 방화벽 규칙도 따로 관리할 수 있습니다."
category: ai
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "BlueField 같은 DPU는 자체 CPU와 메모리로 리눅스와 가상 스위치를 돌려 서버 CPU의 일을 덜 수 있습니다."
  - "카드의 스위치 회로에 전달 규칙을 넣으면 조건에 맞는 패킷은 카드의 CPU도 거치지 않습니다."
  - "Zero Trust 모드로 호스트의 카드 관리 권한을 제한했다면 서버의 root 권한만으로는 카드에 둔 방화벽 규칙을 바꿀 수 없습니다."
tags: [DPU, SmartNIC, BlueField-3, Open vSwitch, VXLAN, 오프로드]
needs: [nic-rx-path]
next: [ebpf, liquid-cooling]
sources:
  - { t: "NVIDIA BlueField-3 사양표, B3240", u: "https://networking-docs.nvidia.com/bf3dpu/specifications" }
  - { t: "NVIDIA DOCA 3.6.1, BlueField의 가상 스위치와 OVS 명령 출력", u: "https://networking-docs.nvidia.com/doca/archive/3-6-1/virtual-switch-on-bluefield" }
  - { t: "NVIDIA DOCA 3.6.1, 패킷 처리 경로와 Zero Trust 모드", u: "https://networking-docs.nvidia.com/doca/archive/3-6-1/bluefield-modes-of-operation" }
  - { t: "Open vSwitch 매뉴얼, 규칙 조회와 오프로드 통계", u: "https://www.openvswitch.org/support/dist-docs/ovs-vswitchd.8.html" }
  - { t: "Open vSwitch 개발자가 공개한 오프로드 통계 출력", u: "https://mail.openvswitch.org/pipermail/ovs-dev/2019-December/365639.html" }
---

고객에게 서버 한 대를 통째로 빌려 줍니다. 고객은 운영체제를 지우고 마음에 드는 걸로 새로 깔아도 됩니다. 그래도 다른 고객의 서버로는 접속할 수 없어야 합니다. 이 규칙을 어디에 적어 둬야 할까요?

한 가지 방법은 랜카드에 적어 두는 겁니다. 리눅스를 따로 깔 수 있는 랜카드가 있습니다. 방화벽 규칙을 카드에 저장하면 서버의 디스크를 지워도 규칙은 남습니다.

## 랜카드에 접속해서 명령을 칩니다

NVIDIA가 만든 DPU(Data Processing Unit)인 BlueField-3가 한 예입니다. B3240 모델은 이더넷으로 최대 400Gb/s를 지원합니다. 그런데 사양표를 보면 **Arm 코어 16개와 DDR5 메모리 32GB**도 적혀 있습니다.

이 코어와 메모리로 카드 안에서 리눅스를 돌립니다. 카드를 꽂은 서버를 호스트라고 합니다. BlueField를 DPU 모드로 쓰면 카드의 리눅스는 호스트의 운영체제와 별개로 부팅합니다.

카드 쪽 리눅스에는 패킷을 어느 포트로 내보낼지 정하는 프로그램을 띄울 수 있습니다. 가상 스위치인 Open vSwitch(OVS)가 그중 하나입니다.

NVIDIA 문서에는 VXLAN 터널로 패킷을 받는 예가 나옵니다. VXLAN은 이더넷에서 주고받는 데이터 단위인 프레임을 IP 패킷에 담아 보냅니다. 여기서는 카드의 OVS가 리눅스 커널을 쓰고, 터널과 호스트 쪽 포트가 같은 가상 스위치에 연결돼 있습니다.

먼저 카드의 리눅스에서 OVS가 패킷을 처리할 때 쓰는 포트 번호를 봅니다. 아래 포트 목록은 NVIDIA의 터널 예시에 맞춰 재구성했습니다. 출력 형식은 [OVS 3.7.2 소스 코드](https://github.com/openvswitch/ovs/blob/v3.7.2/lib/dpctl.c#L639-L728)를 따랐습니다.

```console
$ sudo ovs-dpctl show
system@ovs-system:
...
  port 2: pf0hpf
  port 3: vxlan_sys_4789 ...
```

이 예에서 `pf0hpf`는 호스트 쪽 포트이고 `vxlan_sys_4789`는 VXLAN 포트입니다. 번호는 구성마다 다르니 같은 카드에서 확인한 번호와 아래 규칙을 대조합니다.

CPU가 하던 일을 다른 장치에 맡기는 걸 오프로드라고 합니다. 여기서는 OVS의 하드웨어 오프로드가 켜져 있습니다. 카드의 리눅스에서 `sudo ovs-vsctl get Open_vSwitch . other_config:hw-offload`를 실행하면 `"true"`가 나와야 합니다. 터널로 패킷이 들어올 때 카드의 리눅스에서 스위치 회로에 맡긴 규칙을 봅니다. NVIDIA 문서의 VXLAN 출력에서 받는 쪽 규칙만 남기고 줄였습니다.

```console
$ sudo ovs-appctl dpctl/dump-flows type=offloaded
...
tunnel(tun_id=0x64,...),in_port(3),... packets:75, bytes:7350, used:0.900s, actions:2
```

`tun_id=0x64`는 VXLAN에서 가상 네트워크를 구별하는 번호입니다. 16진수 `0x64`는 10진수로 100입니다. 3번 포트로 들어온 패킷 중 이 번호와 양쪽 주소 등 조건이 맞으면 2번 포트로 보냅니다. `packets:75`는 이 규칙에 맞은 패킷이 지금까지 75개라는 뜻입니다.

## 회로에 넣은 규칙에 맞으면 OVS를 건너뜁니다

터널로 파일을 하나 내려받으면 같은 곳에서 패킷이 줄줄이 들어옵니다. 스위치는 첫 패킷에 맞는 규칙을 찾지 못하면 그 패킷을 Arm 코어에서 실행 중인 OVS로 보냅니다. OVS는 패킷을 보고 내보낼 곳을 정합니다. 이때 쓴 조건과 처리 방법을 회로에 넣어 두면 다음부터는 같은 조건에 맞는 패킷을 회로가 바로 보냅니다.

```seq
title: VXLAN 터널로 파일을 받을 때 패킷이 지나가는 길
actors: [보낸 서버, 카드의 스위치, 카드의 OVS, 호스트]
msgs:
  - { from: 보낸 서버, to: 카드의 스위치, t: 첫 패킷 }
  - { from: 카드의 스위치, to: 카드의 OVS, t: 맞는 규칙이 없음, tone: orange }
  - { from: 카드의 OVS, to: 호스트, t: 첫 패킷 전달 }
  - { from: 카드의 OVS, to: 카드의 스위치, t: 전달 규칙 등록, dash: true }
  - { gap: 규칙을 넣은 뒤 }
  - { from: 보낸 서버, to: 카드의 스위치, t: 다음 패킷, d: 가상 네트워크 100번 }
  - { from: 카드의 스위치, to: 호스트, t: 조건이 맞으면 바로 전달, d: 3번에서 2번으로, tone: green }
```

앞에서 본 `in_port(3)`과 `actions:2`가 그림 맨 아래의 긴 화살표에 해당합니다. `type=offloaded`로는 회로에 맡긴 규칙만 보입니다. OVS가 직접 처리한 첫 패킷까지 세려면 다른 통계를 봐야 합니다.

## 호스트에서 방화벽 규칙을 지우면 어떻게 될까

카드의 가상 스위치는 호스트에서 나가는 패킷도 막을 수 있습니다. 서버를 빌린 고객이 운영체제를 새로 깔면서 호스트의 방화벽 규칙이 사라졌습니다. 이제 다른 고객의 서버로 접속을 시도합니다.

```compare
title: 운영체제를 새로 깐 뒤 다른 고객의 서버로 접속을 시도하면
desc: 접속 요청은 그림의 랜카드를 거칩니다. 카드 설정은 그대로이고 중간에 통신을 막는 다른 장비는 없습니다.
panels:
  - t: 호스트에만 둔 규칙
    steps:
      - 호스트 | 막을 규칙이 없어 통과
      - 랜카드 | 패킷을 밖으로 보냄
      - 상대 서버 | 접속 요청이 도착함
    tone: orange
  - t: DPU에도 둔 규칙
    steps:
      - 호스트 | 막을 규칙이 없어 통과
      - DPU | 목적지 주소를 보고 버림
      - 상대 서버 | 접속 요청이 오지 않음
    tone: green
```

그런데 호스트에서 카드 설정까지 바꿀 수 있다면 카드에 넣어 둔 규칙도 지우면 그만입니다. 그래서 **카드를 관리할 권한도 따로 둡니다.**

BlueField의 Zero Trust 모드에서는 호스트의 카드 관리 권한을 항목별로 제한할 수 있습니다. 가령 호스트에서 카드의 관리 인터페이스를 쓰거나 펌웨어를 바꾸지 못하게 막습니다. 서버를 빌려 주는 쪽은 별도 관리망에서만 규칙을 바꿀 수 있게 해 둡니다. 그러면 호스트의 관리자 권한인 root만으로는 규칙을 지울 수 없습니다.

제한은 카드의 리눅스에서 `mlxprivhost -d /dev/mst/<장치> r`에 막을 항목을 붙여 켭니다. 실제로 켜졌는지는 호스트에서 확인합니다. [DOCA 3.6.1 문서](https://networking-docs.nvidia.com/doca/archive/3-6-1/bluefield-modes-of-operation)에 따르면 `sudo mlxconfig -d /dev/mst/<장치> q INTERNAL_CPU_OFFLOAD_ENGINE`의 결과에 `RO` 표시가 붙어 있으면 Zero Trust 모드입니다. 이 표시가 없으면 호스트의 root도 카드 설정을 바꿀 수 있다고 보고 점검합니다.

## 보통 랜카드도 오프로드를 합니다

보통 랜카드(NIC) 중에도 패킷을 보낼 때 체크섬을 대신 계산해 주는 제품이 있습니다. 체크섬은 받는 쪽에서 데이터가 도중에 깨졌는지 확인할 때 쓰는 값입니다.

어떤 패킷을 어디로 보낼지 프로그램으로 정할 수 있는 랜카드를 흔히 SmartNIC이라고 부릅니다. 호스트에서 OVS를 돌리면서 전달 규칙만 SmartNIC에 넣을 수도 있습니다.

BlueField 같은 DPU는 규칙을 정하는 **OVS까지 카드에서 돌릴 수 있습니다**. 카드에 CPU와 메모리, 운영체제를 따로 둔 이유입니다.

암호화도 카드에 맡길 수 있습니다. 가령 B3240은 암호화 전용 가속기를 쓸 수 있는 제품과 이 기능을 꺼 둔 제품이 따로 있습니다.

NVMe-oF는 네트워크 너머에 있는 저장 장치에 읽기와 쓰기 명령을 보내는 방식입니다. 이 통신을 DPU에 맡기고 호스트에서 원격 디스크가 NVMe 장치로 보이도록 설정합니다. 그러면 원격 디스크를 호스트에 직접 연결한 디스크처럼 쓸 수 있습니다. [NVIDIA 문서](https://networking-docs.nvidia.com/doca/archive/3-6-1/doca-snap-4-service-guide)에서는 이 기능을 SNAP이라고 부릅니다.

## 사진 한 장을 올리면 CPU는 무슨 일을 할까

사진을 올리면 작은 미리보기를 만들어 주는 서비스가 있습니다. 서버 CPU는 사진 크기를 줄입니다. 사진이 들어올 때 패킷을 검사하고 원본을 원격 디스크에 저장하는 데도 CPU를 씁니다. 이 두 가지를 카드에 맡기면 미리보기를 만드는 데 CPU를 더 쓸 수 있습니다.

[NVIDIA의 vSphere 자료](https://www.nvidia.com/en-in/lp/networking/vsphere-bluefield-solution-brief/)는 네트워크와 저장소, 보안 등을 소프트웨어로 처리하는 서버를 예로 듭니다. 이런 일에 전체 CPU 코어의 **최대 30%**를 쓴다고 합니다. DPU를 꽂으면 어느 서버에서나 코어가 30%씩 남는다는 뜻은 아닙니다.

## 우리 서버에도 필요할까

사진 서비스를 직접 운영하고 고객에게 서버 관리 권한을 주지 않는다면 호스트에서 패킷을 처리해도 충분할 수 있습니다. 사진을 많이 올리는 시간대에 호스트가 CPU 시간을 어디에 쓰는지부터 봅니다. 미리보기를 만드는 데 대부분 쓴다면 가상 스위치를 카드로 옮겨도 별로 달라지지 않습니다.

가상 스위치가 코어를 많이 쓴다면 시험 서버 한 대에서 그 일을 카드로 옮겨 봅니다. 옮기기 전후에 같은 사진 묶음을 같은 속도로 올려 호스트 CPU 사용량을 비교합니다.

OVS 2.13부터는 가상 스위치의 규칙별로 전체 패킷 수와 오프로드된 수를 함께 볼 수 있습니다. `br0`은 시험에 쓰는 가상 스위치 이름으로 바꿉니다. 사진을 올리기 전과 후에 카드의 리눅스에서 같은 명령을 실행합니다. OVS 개발자가 공개한 출력에서 한 줄을 골라 줄였습니다.

```console
$ sudo ovs-appctl bridge/dump-flows --offload-stats br0
... n_packets=1152, ... n_offload_packets=1107, ... priority=0,actions=NORMAL
...
```

`n_packets`는 이 규칙에 맞은 전체 패킷 수입니다. 그중 `n_offload_packets`가 오프로드된 수입니다. 이 예에서 오프로드되지 않은 패킷은 지금까지 1152 − 1107 = 45개입니다.

이 규칙에는 다른 통신도 섞일 수 있습니다. 시험할 때는 업로드 요청만 걸리는 규칙을 고릅니다. 그런 규칙이 없다면 이 통계만으로 업로드 요청을 따로 셀 수 없습니다.

같은 규칙의 두 값이 시험 전후에 각각 얼마나 늘었는지 봅니다. **전체 패킷 증가량에서 오프로드된 패킷 증가량을 뺍니다.** 이 차이가 시험 중 그 규칙에서 오프로드되지 않은 패킷 수입니다. 도중에 규칙이 바뀌거나 카운터가 초기화됐다면 다시 잽니다.

가상 스위치를 옮기기 전과 후에 사진을 올리는 속도도 조금씩 높여 봅니다. 응답 시간이 목표를 넘기 전까지 서버 한 대가 초당 사진을 몇 장이나 처리하는지 잽니다. CPU가 남아도 원격 디스크가 이미 바쁘다면 이 수는 그대로일 수 있습니다.

처리량이 늘었다면 가장 바쁜 시간에 서버를 몇 대나 줄일 수 있는지 계산합니다. 아낄 수 있는 서버 비용과 남은 서버에 꽂을 카드 값을 견줘 봅니다. 카드마다 리눅스가 하나씩 더 생기니 보안 업데이트와 장애 대응에 드는 비용도 함께 셉니다.
