---
title: "카드를 하나 더 꽂았더니 느려진 이유"
description: "NVMe SSD를 꽂은 뒤 그래픽카드가 x16에서 x8로 바뀌었다면 메인보드 사양표에서 두 슬롯이 나눠 쓰는 레인을 찾아봅니다."
category: hardware
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "일부 메인보드는 특정 SSD 슬롯을 쓰면 그래픽카드에 연결할 PCIe 레인을 16개에서 8개로 줄입니다."
  - "리눅스에서는 `lspci -vv`의 `LnkCap`에서 카드가 지원하는 최대 폭을, `LnkSta`에서 지금 쓰는 폭을 봅니다."
  - "같은 세대에서 x8로 줄면 초당 옮길 수 있는 데이터는 x16의 절반입니다. GPU가 계산하는 시간까지 두 배가 되지는 않습니다."
tags: [PCIe, 레인, GPU, NVMe, lspci, 랜카드]
needs: [server-anatomy]
next: [gpu-sharing, dpu]
sources:
  - { t: "ASUS ROG STRIX Z790-E GAMING WIFI II 확장 슬롯과 저장장치 사양", u: "https://rog.asus.com/uk/motherboards/rog-strix/rog-strix-z790-e-gaming-wifi-ii/spec/" }
  - { t: "AMD Instinct Hub GPU와 랜카드의 PCIe 속도 확인 예시", u: "https://instinct.docs.amd.com/projects/gpu-cluster-networking/en/latest/how-to/single-node-config.html" }
  - { t: "pciutils 소스 코드에서 LnkSta를 출력하는 부분", u: "https://github.com/pciutils/pciutils/blob/master/ls-caps.c" }
  - { t: "NVIDIA System Management Interface의 PCIe 링크 정보", u: "https://docs.nvidia.com/deploy/nvidia-smi/" }
  - { t: "PCI-SIG PCI Express 6.0 사양과 전송 속도", u: "https://pcisig.com/pci-express-6.0-specification" }
---

저장 공간이 모자라서 빈자리에 NVMe SSD를 하나 더 꽂았습니다. 그 뒤로 큰 영상 파일을 그래픽카드 메모리에 복사하는 데 전보다 오래 걸립니다. 그래픽카드는 손도 안 댔는데 연결 정보에 늘 보이던 x16이 x8로 바뀌었습니다. SSD를 꽂은 자리가 왜 그래픽카드에 영향을 줄까요?

## x16에서 16은 무슨 뜻일까

CPU와 그래픽카드가 데이터를 주고받을 때 쓰는 연결 방식이 PCIe입니다. 보내는 통로 하나와 받는 통로 하나가 한 레인입니다. 양쪽에서 동시에 데이터를 보낼 수 있습니다. x4는 레인 4개를 묶어 쓴다는 뜻입니다. x8은 8개, x16은 16개입니다.

리눅스에서는 `lspci`로 장치 목록을 봅니다. `VGA`나 `3D controller`가 적힌 줄 맨 앞에 그래픽카드 주소가 있습니다. 그 주소를 `-s` 뒤에 넣습니다. 아래는 AMD 문서에서 그래픽카드가 x16으로 연결된 예입니다.

```console
$ sudo lspci -s 01:00.0 -vv | grep -E 'LnkCap:|LnkSta:'
LnkCap: Port #0, Speed 32GT/s, Width x16, ...
LnkSta: Speed 32GT/s (ok), Width x16 (ok)
```

두 줄에서 **Width**를 견줘 봅니다. 위쪽 `LnkCap`은 카드가 지원하는 최대 레인 수입니다. 아래쪽 `LnkSta`는 지금 연결에 쓰는 레인 수입니다. 위가 x16인데 아래가 `Width x8 (downgraded)`라면 카드가 쓸 수 있는 레인의 절반만 쓰고 있습니다.

옆에 있는 `Speed`는 레인 하나의 전송 속도입니다. GT/s는 초당 전송 횟수를 10억 단위로 적은 값입니다. 그래픽카드의 연산을 맡는 GPU가 쉴 때는 전기를 아끼느라 2.5GT/s까지 내려가기도 합니다. 큰 데이터를 GPU로 복사하는 동안 다시 확인해 봅니다.

## SSD는 x4인데 왜 여덟 개가 줄었을까

CPU에서 바로 나오는 레인 수는 모델마다 정해져 있습니다. 데스크톱용 코어 i9-14900K는 20개입니다. 라이젠 9 9950X는 총 28개 가운데 24개를 장치에 쓸 수 있습니다. 서버용 EPYC 9654는 128개를 지원합니다.

레인을 어느 슬롯에 몇 개씩 연결할지는 메인보드 설계에 달렸습니다. i9-14900K는 20개 가운데 4개를 따로 씁니다. 나머지 16개는 한 장치에 다 주거나 8개씩 두 묶음으로 나눌 수 있습니다.

ASUS ROG STRIX Z790-E GAMING WIFI II의 사양표를 보면 이 차이가 드러납니다. 이 보드에는 작은 SSD를 꽂는 M.2 슬롯이 다섯 개 있습니다. 그중 `M.2_1`에 SSD를 꽂으면 그래픽카드 슬롯이 x8로 바뀝니다.

```tree
title: M.2_1에 SSD를 꽂았을 때
root:
  t: CPU
  tone: ink
  children:
    - { t: 그래픽카드, d: x8, tone: orange }
    - { t: M.2_1, d: PCIe 5.0 x4, tone: blue }
    - { t: M.2_2, d: PCIe 4.0 x4, tone: green }
    - t: 칩셋
      children:
        - { t: M.2_3, d: x4 }
        - { t: M.2_4, d: x4 }
        - { t: M.2_5, d: PCIe 사용 시 x4 }
```

SSD가 두 번째 묶음에서 레인 4개만 써도 첫 번째 묶음은 그대로 8개입니다. 남은 4개를 그래픽카드에 보태서 x12로 쓸 수는 없습니다. SSD가 놀고 있어도 마찬가지입니다.

처음에 꽂은 SSD가 PCIe 4.0 제품이라면 **M.2_2**가 비었는지 봅니다. CPU가 따로 내놓은 4개를 쓰는 자리입니다. SSD를 이쪽으로 옮겨 `M.2_1`을 비운 뒤 그래픽카드의 `LnkSta`가 x16으로 돌아왔는지 확인합니다.

그림 오른쪽의 칩셋은 여러 장치를 모아 CPU에 연결하는 칩입니다. 여기에 붙은 SSD 세 개는 저마다 레인 4개로 칩셋에 연결됩니다. 세 곳에서 동시에 데이터를 읽으면 칩셋에서 CPU까지는 같은 통로를 나눠 씁니다.

## 100Gbps 랜카드는 어디에 꽂을까

랜카드를 꽂을 때는 슬롯 길이만 보고 고르기 쉽습니다. 앞서 본 보드에는 x16 길이의 슬롯이 두 개 더 있습니다. 사양표에는 두 곳 모두 `x16 slots (support x4 mode)`라고 적혀 있습니다. 긴 카드가 들어가도 실제로 연결한 레인은 4개뿐입니다.

이 자리에 100Gbps 랜카드를 꽂으면 제 속도가 나올까요? 1바이트는 8비트입니다. 초당 100기가비트를 바이트로 바꾸면 `100 ÷ 8 = 12.5GB/s`입니다.

레인 하나로 초당 얼마나 보낼 수 있는지는 PCIe 세대에 따라 다릅니다. 한 방향으로 1초에 보낼 수 있는 양은 3.0에서 약 1GB, 4.0에서 약 2GB입니다. 5.0에서는 약 4GB, 6.0에서는 약 7.5GB입니다. 예를 들어 4.0 x4라면 초당 약 2GB씩 4개 레인으로 8GB를 보낼 수 있습니다.

```bars
title: 100Gbps를 한 방향으로 보낼 때
rows:
  - { t: PCIe 4.0 x4, v: 8, label: 약 8GB/s, tone: orange }
  - { t: 랜카드 한 포트, v: 12.5, label: 12.5GB/s, tone: ink }
  - { t: PCIe 4.0 x8, v: 16, label: 약 16GB/s, tone: green }
  - { t: PCIe 3.0 x16, v: 16, label: 약 16GB/s, tone: green }
foot: 전송에 필요한 제어 정보도 함께 보내므로 실제 데이터 전송량은 이보다 적습니다.
```

이 보드의 두 슬롯은 PCIe 4.0 x4라서 어느 쪽에 꽂아도 12.5GB/s에 못 미칩니다. 4.0으로 연결할 때는 x8 이상, 3.0으로 연결할 때는 x16이 필요합니다. 카드가 3.0까지만 지원하면 4.0 슬롯에 꽂아도 3.0으로 계산합니다.
