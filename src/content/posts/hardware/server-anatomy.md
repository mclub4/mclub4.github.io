---
title: "서버 뚜껑을 열면 보이는 것들"
description: "2U 서버 앞에서 뒤까지 부품을 짚어 보고, 전원 장치 하나가 고장 나도 서버가 계속 도는 이유를 살펴봅니다."
category: hardware
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "이 2U 서버는 앞에서부터 디스크, 팬, CPU와 메모리 순으로 부품이 놓여 있습니다."
  - "전원 장치 하나로도 서버를 돌릴 수 있게 두 개를 달고, 전력선도 따로 연결합니다."
tags: [랙, 2U, 서버, 전원 이중화, ECC, 핫스왑]
needs: []
next: [ssd-lifespan, bmc, numa]
sources:
  - { t: "IBM 하드웨어 설치 안내서, 랙 높이 단위", u: "https://public.dhe.ibm.com/systems/power/docs/hw/p9/p9hai.pdf#page=23" }
  - { t: "Lenovo ThinkSystem SR650 V2 부품 배치와 사양", u: "https://lenovopress.lenovo.com/lp1392.pdf#page=8" }
  - { t: "AMD ECC 안내서, 단일 비트 교정과 이중 비트 검출", u: "https://docs.amd.com/r/en-US/pg092-ecc/Core-Overview" }
  - { t: "Dell 메모리 용량과 장착 위치 확인 예시", u: "https://www.dell.com/support/kbdoc/en-us/000008980/emc14000484-how-to-confirm-the-amount-of-ram-installed-in-a-cluster" }
  - { t: "Red Hat PCI 장치 목록 읽기", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/6/html/virtualization_host_configuration_and_guest_installation_guide/chap-virtualization_host_configuration_and_guest_installation_guide-pci_device_config" }
---

데이터센터에서 처음으로 서버 뚜껑을 열어 보려 합니다. 전원을 끄고 뒤쪽 전원 코드를 뽑으려는데, 바로 옆에 코드가 하나 더 꽂혀 있습니다. 컴퓨터는 한 대인데 왜 전원 코드가 두 가닥일까요?

## 앞에서 보면 디스크부터 보입니다

서버를 층층이 끼워 넣는 철제 선반을 랙이라고 합니다. 랙에서 서버가 차지하는 높이는 U로 셉니다. 1U는 44.45mm입니다. 2U 서버 한 대가 차지하는 높이는 1U 서버 두 대를 포갠 높이와 같습니다.

전원 코드를 모두 뽑고 서버를 앞으로 당겨 덮개를 엽니다. 앞에서 보이던 작은 손잡이 안쪽으로 디스크가 줄지어 있습니다. 그 뒤에 작은 팬이 한 줄로 늘어서 있습니다.

```map
title: 2U 서버를 위에서 본 모습
desc: 그림 아래쪽이 서버 앞면입니다.
size: [8, 8]
nodes:
  - { id: ports, x: 0, y: 0, w: 5, h: 1.4, t: 뒷면 포트 }
  - { id: p1, x: 5.2, y: 0, w: 1.3, h: 1.4, t: 전원 1, tone: ink }
  - { id: p2, x: 6.7, y: 0, w: 1.3, h: 1.4, t: 전원 2, tone: ink }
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

## 전원 코드 두 가닥은 어디로 갈까요?

보통 데스크톱에는 부품에 전기를 공급하는 전원 장치가 하나 있습니다. 그림 속 서버에는 두 개가 있습니다. 하나가 고장 나도 나머지 하나로 서버를 돌릴 수 있게 짝을 지어 둡니다. 이렇게 같은 일을 맡을 장치를 두 개씩 갖추는 방식을 이중화라고 합니다.

그런데 두 코드를 같은 멀티탭에 꽂으면 어떻게 될까요?

```compare
title: 전력선 A가 끊긴 순간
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
    note: 전원 2로 계속 돕니다.
```

콘센트가 서로 멀리 떨어져 있어도 같은 차단기에 물려 있을 수 있습니다. 그래서 전원 코드를 꽂을 때는 랙에 전기를 공급하는 선이 어디서 오는지까지 확인합니다.

그림을 다시 보면 CPU도 두 개입니다. 두 CPU는 평소에 일을 나눠 합니다. 하나가 고장 났을 때 다른 하나로 계속 돌 수 있다는 뜻은 아닙니다.

## CPU를 몇 개 꽂았을까요?

리눅스에서는 뚜껑을 열지 않고도 부품을 살펴볼 수 있습니다. 아래는 그림과 구성이 다른 예입니다. `lscpu`로 CPU 정보를 봅니다.

```console
$ LC_ALL=C lscpu | grep -E '^(CPU\(s\):|Thread|Core|Socket)'
CPU(s):                               20
Thread(s) per core:                   2
Core(s) per socket:                   10
Socket(s):                            1
```

첫 줄에 20이 보입니다. CPU를 20개 꽂았다는 뜻일까요?

CPU를 꽂는 자리를 소켓이라고 합니다. 맨 아래 `Socket(s)`를 보면 리눅스가 인식한 소켓은 하나입니다. CPU 안에서 계산을 하는 단위를 코어라고 합니다. 여기서는 코어가 10개이고 코어마다 작업 흐름을 두 개씩 처리합니다. 그래서 리눅스가 일을 나눠 맡길 수 있는 **논리 CPU**는 20개입니다.

## 메모리를 더 꽂을 자리가 있을까요?

방열판 양옆의 길쭉한 부품이 메모리입니다. 프로그램이 쓰는 데이터를 잠시 담아 둡니다. 메모리를 더 꽂을 자리가 있는지 궁금하면 `dmidecode`로 각 자리의 이름과 용량을 봅니다. Dell 문서에 나온 예입니다.

```console
$ sudo dmidecode -t memory | grep -E '^\s*(Size|Locator):'
    Size: 2048 MB
    Locator: P1-DIMM1A
    Size: No Module Installed
    Locator: P1-DIMM1B
...
```

`Locator`가 자리 이름입니다. 용량은 그 **바로 윗줄**에 있습니다. `P1-DIMM1A`에는 2048MB가 꽂혀 있고 `P1-DIMM1B`는 비어 있습니다.

서버에는 ECC 메모리를 많이 씁니다. 저장해 둔 값이 잘못 바뀌면 오류를 찾아 고칠 수 있는 메모리입니다. 0이나 1을 담는 한 자리가 1비트입니다. ECC 방식 중 하나인 SECDED는 한 번에 검사하는 데이터 안에서 1비트가 바뀌면 고칩니다. 2비트가 바뀌면 오류를 알아채지만 고치지는 못합니다.

## 뒤에 꽂힌 랜선은 어디로 이어질까요?

랜선을 꽂는 구멍을 네트워크 포트라고 합니다. 포트 안쪽에는 데이터를 주고받는 랜카드가 있습니다. 리눅스에서 `lspci`를 쓰면 랜카드처럼 컴퓨터에 연결된 장치가 보입니다. Red Hat 문서에서 한 줄을 골랐습니다.

```console
$ lspci
...
00:19.0 Ethernet controller: Intel Corporation 82567LM-2 Gigabit Network Connection
...
```

`Ethernet controller`가 유선 랜카드입니다. 그런데 뒷면에는 서버 관리 전용 포트도 있습니다. 이 포트는 BMC로 이어집니다. BMC는 서버 안에서 온도와 전원 상태를 살피는 작은 관리 장치입니다. 리눅스가 멈춰도 BMC와 관리용 네트워크가 살아 있으면 원격으로 서버 상태를 볼 수 있습니다.

## 디스크를 바꿀 때도 뚜껑을 열까요?

앞면에 손잡이가 달린 덕분에 디스크만 쏙 빼낼 수 있습니다. 서버를 켜 둔 채로 부품을 바꿀 수 있는 기능을 핫스왑(hot-swap)이라고 합니다.

```console
$ lsblk -d -o NAME,SIZE,TYPE
NAME   SIZE TYPE
sda  388.4M disk
sdb    186M disk
sdc      8G disk
sdd      1T disk
```

`lsblk`에서 `sdd`의 용량은 1T입니다. 그런데 앞에서 네 번째 손잡이를 당기면 이 디스크가 나올까요? 리눅스가 붙인 이름만으로는 어느 자리에 꽂혀 있는지 알 수 없습니다.

> [!WARNING]
> 핫스왑은 디스크 안의 데이터까지 복사해 주지는 않습니다. 다른 디스크로 계속 서비스할 수 있는지 먼저 확인합니다. 서버 관리 화면에서 교체할 디스크의 위치 표시등을 켜고 앞면에서 자리를 확인합니다.
