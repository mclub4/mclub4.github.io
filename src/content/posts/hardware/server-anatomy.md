---
title: "서버 뚜껑을 열면 보이는 것들"
description: "2U 서버 앞에서 뒤까지 부품을 짚어 보고, 전원 코드가 두 가닥인 이유를 살펴봅니다."
category: hardware
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "이 2U 서버는 앞에서부터 디스크, 팬, CPU와 메모리 순으로 부품이 놓여 있습니다."
  - "전원 장치 두 개를 답니다. 장치 하나의 용량이 서버의 최대 소비 전력보다 크면 하나가 고장 나도 다른 하나로 서버가 계속 돕니다."
  - "두 장치를 독립된 전력선에 하나씩 연결하면 한쪽 전기가 끊겨도 서버가 계속 돕니다."
tags: [랙, 2U, 서버, 전원 이중화, ECC, 핫스왑]
needs: []
next: [bmc, psu-redundancy, ups-runtime, ssd-lifespan]
sources:
  - { t: "Lenovo ThinkSystem SR650 V2 부품 배치와 사양", u: "https://lenovopress.lenovo.com/lp1392.pdf#page=8" }
  - { t: "Lenovo SR650 V2 덮개 분리 절차", u: "https://pubs.lenovo.com/sr650-v2/setup_remove_the_top_cover" }
  - { t: "Lenovo XClarity Controller(1·2세대 Xeon SP 서버용) 전원 이중화 설정", u: "https://pubs.lenovo.com/xcc/nn1ik_c_powerredundancy" }
  - { t: "리눅스 매뉴얼 lscpu(1), 가상 머신에서 보이는 CPU 구성", u: "https://man7.org/linux/man-pages/man1/lscpu.1.html" }
  - { t: "Lenovo SR650 V2 핫스왑 디스크 분리 절차", u: "https://pubs.lenovo.com/sr650-v2/remove_a_hot-swap_drive" }
---

데이터센터에서 처음으로 서버 뚜껑을 열어 보려 합니다. 서버 뒤쪽을 보니 전원 코드가 나란히 두 가닥 꽂혀 있습니다. 컴퓨터는 한 대인데 왜 전원 코드가 두 가닥일까요?

## 앞에서 보면 디스크부터 보입니다

서버를 층층이 끼워 넣는 철제 선반을 랙이라고 합니다. 랙에서 서버가 차지하는 높이는 U로 셉니다. [1U는 44.45mm](https://public.dhe.ibm.com/systems/power/docs/hw/p9/p9hai.pdf#page=23)입니다. 2U 서버 한 대는 1U 서버 두 대가 들어갈 자리를 차지합니다.

> [!WARNING]
> 먼저 서버 모델과 레일 종류에 맞는 정비 안내서를 확인합니다. 정비사만 열 수 있다는 표시가 있으면 직접 열지 않습니다. 그림 속 SR650 V2는 전원을 끄고 전원 코드를 모두 뽑아야 합니다. 그다음 레일 안내서에 따라 랙에서 서버를 분리한 뒤 덮개를 엽니다.

덮개를 벗긴 서버를 위에서 봅니다. 앞면 손잡이 안쪽으로 데이터를 저장하는 디스크가 줄지어 있습니다. 그 뒤에는 작은 팬이 한 줄로 늘어서 있습니다.

```map
title: 2U 서버를 위에서 본 모습
desc: 그림 아래쪽이 서버 앞면입니다.
size: [8, 8]
nodes:
  - { id: power, x: 0, y: 0, w: 2.8, h: 1.4, t: 전원 장치 두 개, tone: ink }
  - { id: ports, x: 3, y: 0, w: 5, h: 1.4, t: 뒷면 포트 }
  - { id: m1, x: 0, y: 1.8, w: 1.2, h: 2.4, t: 메모리 }
  - { id: c1, x: 1.4, y: 1.8, w: 1.5, h: 2.4, t: CPU, tone: blue }
  - { id: m2, x: 3.1, y: 1.8, w: 1.8, h: 2.4, t: 메모리 }
  - { id: c2, x: 5.1, y: 1.8, w: 1.5, h: 2.4, t: CPU, tone: blue }
  - { id: m3, x: 6.8, y: 1.8, w: 1.2, h: 2.4, t: 메모리 }
  - { id: fans, x: 0, y: 4.6, w: 8, h: 1.3, t: 냉각 팬, tone: green }
  - { id: disks, x: 0, y: 6.3, w: 8, h: 1.7, t: 앞면 디스크 }
edges: []
foot: ThinkSystem SR650 V2에 CPU 두 개를 꽂은 예입니다.
```

팬은 앞에서 공기를 빨아들여 뒤로 보냅니다. 바람이 지나가는 길에 금속판을 촘촘히 세운 덩어리가 두 개 있습니다. 열을 식히는 방열판입니다. 그 아래에 계산을 맡는 CPU가 하나씩 숨어 있습니다.

방열판 양옆의 길쭉한 부품이 메모리입니다. 프로그램이 쓰는 데이터를 잠시 담아 둡니다. 이 서버는 데이터에 생긴 오류를 일부 고칠 수 있는 ECC 메모리를 씁니다.

## 전원 코드 두 가닥은 어디로 갈까요?

전원 코드 두 가닥은 전원 장치 두 개에 하나씩 꽂혀 있습니다. 전원 장치는 서버 안의 부품에 전기를 공급합니다. 한쪽이 고장 나도 다른 한쪽이 필요한 전력을 모두 공급하도록 짝을 지어 둡니다. 이를 **전원 이중화**라고 합니다. 이 말은 장치 하나의 용량이 서버의 최대 소비 전력보다 클 때만 맞습니다. 그렇지 않으면 [Lenovo XCC 문서](https://pubs.lenovo.com/xcc/nn1ik_c_powerredundancy)의 설명처럼 장치 하나가 고장 났을 때 서버가 성능을 낮춥니다.

두 코드의 반대쪽 끝을 따라가 봅니다.

```compare
title: 전력선 A가 끊긴 순간
desc: 전원 장치 하나의 용량으로도 서버에 필요한 전력을 감당할 수 있는 예입니다.
panels:
  - t: 같은 멀티탭
    tone: red
    list:
      - A → 전원 1 끊김
      - A → 전원 2 끊김
    note: 서버가 꺼집니다.
  - t: 독립된 전력선
    tone: green
    list:
      - A → 전원 1 끊김
      - B → 전원 2 정상
    note: 전원 장치 2로 서버가 계속 돕니다.
```

콘센트가 서로 멀리 떨어져 있어도 같은 차단기에 물려 있을 수 있습니다. 그래서 두 전력선이 어디서 오는지, 중간에 같은 차단기를 거치지는 않는지 확인합니다.

그림을 다시 보면 CPU도 두 개입니다. 두 CPU는 평소에 일을 나눠 합니다. 하나가 고장 났을 때 다른 하나로 계속 돌 수 있다는 뜻은 아닙니다.

## CPU를 몇 개 꽂았을까요?

물리 서버에서는 `lscpu` 출력의 `Socket(s)`부터 봅니다. 소켓은 CPU를 꽂는 자리입니다. 가상 머신에서는 보통 할당받은 CPU 구성이 보입니다. 이때는 소켓 수만 보고 실제 서버에 꽂힌 CPU 개수를 알 수 없습니다.

리눅스 서버에서 다음 명령을 실행합니다. 아래는 [NVIDIA 문서](https://docs.nvidia.com/cudf/26.10/cudf/performance-comparisons/performance-comparisons/)에 나온 다른 서버의 출력입니다.

```console
$ LC_ALL=C lscpu
...
CPU(s):                 224
...
    Thread(s) per core: 2
    Core(s) per socket: 56
    Socket(s):          2
...
```

리눅스가 인식한 소켓은 두 개입니다. CPU 안에서 계산을 하는 단위를 코어라고 합니다. 이 예에서는 소켓마다 코어가 56개입니다. 코어 하나가 처리하는 작업 흐름(`Thread`)은 두 개입니다.

맨 위 `CPU(s)`는 리눅스가 일을 나눠 맡길 수 있는 **논리 CPU**의 수입니다. 이 서버의 논리 CPU는 224개(2 × 56 × 2)입니다.

## 메모리를 더 꽂을 자리가 있을까요?

`dmidecode` 출력에서 `Size`가 `No Module Installed`인 곳이 빈자리입니다. 바로 아래 `Locator`가 그 자리의 이름입니다.

리눅스가 설치된 물리 서버에서 관리자 권한으로 확인합니다. [Dell 문서](https://www.dell.com/support/kbdoc/en-us/000008980/emc14000484-how-to-confirm-the-amount-of-ram-installed-in-a-cluster)에 나온 출력에서 두 자리만 골랐습니다.

```console
$ sudo dmidecode -t memory | grep -E '^\s*(Size|Locator):'
    Size: 2048 MB
    Locator: P1-DIMM1A
    Size: No Module Installed
    Locator: P1-DIMM1B
...
```

`P1-DIMM1A`에는 메모리가 꽂혀 있고 `P1-DIMM1B`는 비어 있습니다. 메모리를 더 꽂기 전에는 해당 서버 안내서에서 [장착 순서](https://pubs.lenovo.com/sr650-v2/dimm_installation_rules)를 확인합니다.

## 뒤에 꽂힌 랜선은 어디로 이어질까요?

랜선을 꽂는 구멍을 네트워크 포트라고 합니다. 일반 통신용 포트 안쪽에는 데이터를 주고받는 랜카드가 있습니다.

리눅스 서버에서 `lspci`로 유선 랜카드를 찾습니다. [Red Hat 문서](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/6/html/virtualization_host_configuration_and_guest_installation_guide/chap-virtualization_host_configuration_and_guest_installation_guide-pci_device_config)에서 첫 줄만 골랐습니다.

```console
$ lspci | grep Ethernet
00:19.0 Ethernet controller: Intel Corporation 82567LM-2 Gigabit Network Connection
...
```

`Ethernet controller`가 유선 랜카드입니다. 그림 속 서버 뒷면에는 관리 전용 포트도 있습니다. 이 포트는 서버 안에서 온도와 전원 상태를 살피는 관리 장치인 [BMC](/posts/bmc/)로 이어집니다. 리눅스가 멈춰도 BMC와 관리용 네트워크가 살아 있으면 원격으로 서버 상태를 볼 수 있습니다.

## 디스크를 바꿀 때도 뚜껑을 열까요?

그림 속 서버의 앞면 디스크는 덮개를 열지 않고 교체할 수 있습니다. 서버를 켜 둔 채로 부품을 바꿀 수 있는 기능을 핫스왑(hot-swap)이라고 합니다.

리눅스 서버에서 `lsblk`로 디스크 이름과 용량을 봅니다. [Oracle 문서](https://docs.oracle.com/en/virtualization/oracle-linux-virtualization-manager/getstart/getstarted-he-gluster-config-host.html)에 나온 출력에서 디스크 두 개만 골랐습니다.

```console
$ lsblk
NAME        MAJ:MIN RM  SIZE RO TYPE MOUNTPOINT
sda           8:0    0  250G  0 disk
...
sdb           8:16   0  500G  0 disk
...
```

`sdb`의 `500G`는 500GiB입니다. 이름 끝의 `b`가 앞면의 두 번째 손잡이를 뜻하지는 않습니다. 리눅스가 디스크를 발견하는 순서에 따라 이름이 달라질 수 있습니다.

> [!WARNING]
> 핫스왑은 데이터를 복사해 주지 않습니다. 중요한 데이터를 먼저 백업합니다. 디스크 여러 개를 묶어 쓰는 RAID 구성이라면 설정도 백업합니다. 디스크 상태를 살피고 나머지 디스크로 서비스를 계속할 수 있는지 확인합니다.
>
> 위치 표시등을 지원하면 관리 화면에서 불을 켜고 앞면에서 자리를 확인합니다. SR650 V2에 NVMe 방식으로 연결한 SSD라면 Lenovo는 운영체제에서 먼저 비활성화하라고 권합니다. 교체할 자리가 확실하고 장비 안내서에 나온 분리 준비를 마쳤을 때만 손잡이를 당깁니다.
