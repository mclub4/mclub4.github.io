---
title: "카드를 하나 더 꽂았더니 느려진 이유"
description: "NVMe SSD를 꽂은 뒤 그래픽카드가 x16에서 x8로 바뀌었다면 메인보드 사양표에서 두 슬롯이 나눠 쓰는 레인을 찾아봅니다."
category: hardware
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "일부 메인보드는 특정 SSD 슬롯을 쓰면 그래픽카드에 연결할 PCIe 레인을 16개에서 8개로 줄입니다."
  - "레인당 속도가 같으면 x8의 이론 대역폭은 x16의 절반입니다."
  - "SSD를 옮기기 전후에 같은 양을 GPU로 복사하면서 `lspci -vv`의 연결 상태와 실제 복사 속도를 함께 비교합니다."
tags: [PCIe, 레인, GPU, NVMe, lspci, 랜카드]
needs: [server-anatomy]
next: [gpu-sharing, dpu, disk-interfaces]
sources:
  - { t: "ASUS ROG STRIX Z790-E GAMING WIFI II 확장 슬롯과 저장장치 사양", u: "https://rog.asus.com/uk/motherboards/rog-strix/rog-strix-z790-e-gaming-wifi-ii/spec/" }
  - { t: "Intel 코어 i9-14900K의 PCIe 레인 구성", u: "https://www.intel.com/content/www/us/en/products/sku/236773/intel-core-i9-processor-14900k-36m-cache-up-to-6-00-ghz/specifications.html" }
  - { t: "pciutils 3.7.0의 LnkCap과 LnkSta 출력 코드", u: "https://github.com/pciutils/pciutils/blob/v3.7.0/ls-caps.c" }
  - { t: "NVIDIA nvbandwidth의 단방향 복사 시험과 출력", u: "https://github.com/NVIDIA/nvbandwidth" }
  - { t: "PCI-SIG 세대별 전송 속도와 인코딩, 4쪽", u: "https://pcisig.com/sites/default/files/files/PCIe_Specification_Webinar_Rev%206_FINAL_0.pdf#page=4" }
---

저장 공간이 모자라서 PC에 NVMe SSD를 하나 더 꽂았습니다. 그 뒤로 큰 영상 파일을 그래픽카드 메모리에 복사하는 데 전보다 오래 걸립니다. 그래픽카드는 손도 안 댔는데 연결 정보에 늘 보이던 x16이 x8로 바뀌었습니다. SSD를 꽂은 자리가 왜 그래픽카드에 영향을 줄까요?

## x16에서 16은 무슨 뜻일까

CPU와 그래픽카드가 데이터를 주고받을 때 쓰는 연결 방식이 PCIe입니다. 보내는 통로 하나와 받는 통로 하나가 한 레인입니다. 양쪽에서 동시에 데이터를 보낼 수 있습니다. x4는 레인 4개를 묶어 쓴다는 뜻입니다. x8은 8개, x16은 16개입니다.

pciutils가 설치된 리눅스 PC에서 `lspci`로 장치 목록을 봅니다. `VGA`나 `3D controller`가 적힌 줄에서 꽂아 둔 그래픽카드를 찾습니다. 줄 맨 앞의 주소를 아래 예시의 `01:00.0` 자리에 넣습니다.

그래픽카드에서 계산을 맡는 칩을 GPU라고 합니다. [GPU가 쉴 때는 연결 속도나 폭이 줄기도 합니다](https://docs.nvidia.com/deploy/nvidia-smi/). 그래서 GPU로 데이터를 복사하는 동안 같은 PC의 다른 터미널에서 확인합니다. 아래는 [pciutils 3.15.0 소스 코드](https://github.com/pciutils/pciutils/blob/v3.15.0/ls-caps.c#L778-L788)의 출력 형식에 맞춘 예입니다.

```console
$ sudo lspci -s 01:00.0 -vv | grep -E 'LnkCap:|LnkSta:'
LnkCap: Port #0, Speed 32GT/s, Width x16, ...
LnkSta: Speed 32GT/s, Width x8 (downgraded)
```

두 줄에서 **Width**를 견줘 봅니다. 위쪽 `LnkCap`을 보면 카드가 지원하는 최대 폭은 x16입니다. 아래쪽 `LnkSta`의 `Width x8`은 지금 레인을 8개만 쓴다는 뜻입니다. 최댓값보다 낮으면 `(downgraded)`가 붙고, 같으면 아무 표시가 없습니다. pciutils 3.7.0 이하에서는 같을 때 `(ok)`가 붙습니다.

옆에 있는 `Speed`는 레인 하나의 전송 속도입니다. GT/s는 초당 전송 횟수를 10억 단위로 적은 값입니다. 두 줄 모두 PCIe 5.0의 최고 속도인 `32GT/s`입니다. 한 방향으로 초당 320억 번, 한 번에 1비트씩 보냅니다.

이때 128비트마다 경계를 표시하는 2비트를 덧붙입니다. 1바이트는 8비트입니다. 한 레인의 이론 대역폭은 `32 × 128/130 ÷ 8 ≈ 3.94GB/s`입니다. 레인당 속도가 같으면 x8의 대역폭은 x16의 절반입니다. 영상 복사에 걸리는 시간도 두 배가 될지는 따로 재 봐야 합니다.

## SSD는 x4인데 왜 여덟 개가 줄었을까

데스크톱용 코어 i9-14900K는 PCIe 레인을 최대 20개까지 지원합니다. 그중 4개는 따로 씁니다. 나머지 16개는 한 장치에 다 주거나 8개씩 두 묶음으로 나눌 수 있습니다.

레인을 어느 슬롯에 몇 개씩 연결할지는 메인보드 설계에 달렸습니다. ASUS ROG STRIX Z790-E GAMING WIFI II에는 작은 SSD를 꽂는 M.2 슬롯이 다섯 개 있습니다. [보드 설명서의 표](https://dlcdnets.asus.com/pub/ASUS/mb/LGA1700/ROG_STRIX_Z790-E_GAMING_WIFI_II/E22929_ROG_STRIX_Z790-E_GAMING_WIFI_II_EM_V3_WEB.pdf#page=14)를 보면 `M.2_1`에 SSD를 꽂을 때 그래픽카드 슬롯 `PCIEX16(G5)`가 x8로 바뀝니다.

```tree
title: 이 보드에서 M.2_1에 SSD를 꽂았을 때
desc: 슬롯마다 지원하는 최대 속도와 폭입니다.
root:
  t: i9-14900K
  tone: ink
  children:
    - { t: 그래픽카드 슬롯, d: PCIe 5.0 x8, tone: orange }
    - { t: M.2_1, d: PCIe 5.0 x4, tone: blue }
    - { t: M.2_2, d: PCIe 4.0 x4, tone: green }
    - t: 칩셋
      children:
        - { t: M.2_3, d: PCIe 4.0 x4 }
        - { t: M.2_4, d: PCIe 4.0 x4 }
        - { t: M.2_5, d: PCIe 4.0 x4 또는 SATA }
```

SSD가 두 번째 묶음에서 레인 4개만 써도 첫 번째 묶음은 그대로 8개입니다. 남은 4개를 그래픽카드에 보태서 x12로 쓸 수는 없습니다. SSD가 놀고 있어도 마찬가지입니다.

칩셋은 여러 장치를 모아 CPU에 연결하는 칩입니다. 칩셋에 붙은 슬롯 세 곳에 NVMe SSD를 꽂으면 각각 최대 4개 레인을 씁니다. 세 곳에서 동시에 데이터를 읽으면 칩셋에서 CPU까지는 같은 통로를 나눠 씁니다. [Intel Z790 사양](https://www.intel.com/content/www/us/en/products/sku/229721/intel-z790-chipset/specifications.html)에서 이 통로(DMI 4.0)는 8레인이라, PCIe 4.0 x4 SSD 세 개가 쓰는 12레인보다 좁습니다.

## SSD를 옮기면 복사도 빨라질까

먼저 영상 파일을 GPU 메모리로 복사하는 데 걸린 시간을 적어 둡니다. 여기에는 SSD에서 영상을 읽는 시간도 섞일 수 있습니다. 그래서 메인 메모리에서 GPU 메모리로 복사하는 속도만 따로 잽니다.

CUDA를 지원하는 NVIDIA 그래픽카드 한 장을 쓰는 리눅스 PC를 예로 듭니다. 이 PC에 호환되는 드라이버와 CUDA Toolkit을 설치합니다. `nvcc`가 있는 폴더를 `PATH`에 넣습니다. [nvbandwidth 빌드 안내](https://github.com/NVIDIA/nvbandwidth#build)에 맞춰 C++ 컴파일러와 CMake, Make도 준비합니다.

이 PC에서 빈 작업 폴더를 만들고 [nvbandwidth 저장소](https://github.com/NVIDIA/nvbandwidth)의 v1.0.0 태그를 받아 빌드합니다. 단계가 실패하면 거기서 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
git clone --branch v1.0.0 --depth 1 https://github.com/NVIDIA/nvbandwidth.git &&
cd nvbandwidth &&
cmake . && make
```

이 PC에서 다른 GPU 작업이 끝나면 같은 폴더에서 512MiB씩 복사합니다. 아래는 NVIDIA 공식 문서에 나온 다른 장비의 출력에서 첫 번째 GPU 열만 남긴 예입니다.

```console
$ ./nvbandwidth -b 512 -t host_to_device_memcpy_ce
...
memcpy CE CPU(row) -> GPU(column) bandwidth (GB/s)
          0       ...
0     26.03       ...
...
```

이 예에서 GPU 0의 복사 속도는 26.03GB/s입니다. 내 PC에서 복사가 진행되는 동안 다른 터미널에서 앞의 `lspci` 명령을 실행합니다. `LnkSta`의 `Speed`와 `Width`, 복사 속도(GB/s)를 함께 적어 둡니다.

앞서 본 보드에서 `M.2_1`에 꽂은 SSD가 PCIe 4.0 제품이라면 **M.2_2**가 비었는지 봅니다. CPU가 따로 내놓은 레인 4개를 쓰는 자리입니다.

> [!WARNING]
> 먼저 SSD의 모델별 규격을 보드 사양표와 대조합니다. `M.2_2`에는 2242, 2260, 2280 규격만 들어갑니다. `M.2_1`에 들어가는 22110은 길이가 110mm라서 최대 80mm인 `M.2_2`에 맞지 않습니다.
>
> `M.2_2`가 비어 있고 규격이 맞으면 중요한 데이터를 백업하고 PC를 종료합니다. 전원 코드를 뽑은 뒤 [보드 설명서의 장착 순서](https://dlcdnets.asus.com/pub/ASUS/mb/LGA1700/ROG_STRIX_Z790-E_GAMING_WIFI_II/E22929_ROG_STRIX_Z790-E_GAMING_WIFI_II_EM_V3_WEB.pdf#page=40)에 따라 SSD를 `M.2_2`로 옮겨 `M.2_1`을 비웁니다.

PC를 켠 뒤 `lspci`로 그래픽카드 주소를 다시 확인합니다. 이 PC에서 nvbandwidth를 만든 폴더로 돌아가 같은 복사 명령을 실행합니다. 복사 중에 다른 터미널에서 그래픽카드의 연결 상태를 봅니다. 아래는 [AMD 공식 문서](https://instinct.docs.amd.com/projects/cluster-documentation/latest/how-to/single-node-config.html)에 나온 다른 장비의 x16 출력을 앞과 같은 pciutils 3.15.0 형식으로 적은 것입니다.

```console
$ sudo lspci -s 01:00.0 -vv | grep -E 'LnkCap:|LnkSta:'
LnkCap: Port #0, Speed 32GT/s, Width x16, ...
LnkSta: Speed 32GT/s, Width x16
```

`Speed`가 같고 `Width`가 x8에서 x16으로 돌아왔다면 두 번의 복사 속도를 비교합니다. GB/s가 그대로라면 레인 부족이 원인이라고 단정하기 어렵습니다. 복사 속도가 올랐다면 같은 영상도 다시 복사해 시간을 잽니다. 메모리 간 복사만 빨라졌다면 SSD에서 영상을 읽는 시간도 따로 재 봅니다. 측정을 마치면 `cd / && rm -rf "$work"`로 빌드한 작업 폴더를 지웁니다.

## 100Gbps 랜카드는 어디에 꽂을까

랜카드를 꽂을 때는 슬롯 길이만 보고 고르기 쉽습니다. 앞서 본 보드에는 x16 길이의 슬롯이 두 개 더 있습니다. 사양표에는 두 곳 모두 `x16 slots (support x4 mode)`라고 적혀 있습니다. 긴 카드가 들어가도 실제로 연결한 레인은 4개뿐입니다.

100Gbps 랜카드 한 포트로 보낼 데이터를 메인 메모리에서 가져온다고 해 봅니다. 초당 100기가비트를 바이트로 바꾸면 `100 ÷ 8 = 12.5GB/s`입니다.

PCIe 3.0은 레인당 8GT/s, 4.0은 16GT/s입니다. 앞에서처럼 계산하면 4.0 x4의 한 방향 대역폭은 `16 × 128/130 ÷ 8 × 4 ≈ 7.88GB/s`입니다.

```bars
title: 100Gbps 한 포트와 PCIe의 한 방향 이론 대역폭
rows:
  - { t: PCIe 4.0 x4, v: 7.88, label: 약 7.88GB/s, tone: orange }
  - { t: 랜카드 한 포트, v: 12.5, label: 12.5GB/s, tone: ink }
  - { t: PCIe 4.0 x8, v: 15.75, label: 약 15.75GB/s, tone: green }
  - { t: PCIe 3.0 x16, v: 15.75, label: 약 15.75GB/s, tone: green }
foot: 전송에 필요한 제어 정보도 함께 보내므로 실제 데이터 전송량은 이보다 적습니다.
```

이 보드의 두 슬롯은 최대 PCIe 4.0 x4라서 어느 쪽도 12.5GB/s에 못 미칩니다. 한 포트로 100Gbps를 내려면 4.0에서는 x8 이상, 3.0에서는 x16으로 연결할 수 있는 자리를 찾습니다. 카드가 3.0까지만 지원하면 4.0 슬롯에 꽂아도 3.0으로 계산합니다.
