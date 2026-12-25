---
title: "GPU는 CPU보다 무엇을 잘하고 무엇을 못할까"
description: "같은 계산을 많은 데이터에 할 때는 GPU가 빠르지만, 작은 작업은 데이터를 PCIe로 옮기는 시간 때문에 CPU가 더 빠를 수 있습니다."
category: ai
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "CPU는 스레드 하나를 빨리 끝내는 코어 수십 개를 갖습니다. GPU는 작은 계산 장치를 수천 개 갖고(H100 SXM5는 16,896개), 스레드 32개씩 같은 명령을 함께 실행합니다."
  - "데이터가 CPU 메모리에 있으면 GPU는 PCIe로 먼저 받아 와야 합니다. 사양서의 최대 대역폭으로 계산하면 숫자 100만 개짜리 배열 두 개의 덧셈은 CPU가 10배쯤 빠릅니다."
  - "큰 행렬 곱처럼 옮긴 1바이트마다 계산이 많은 일에서는 계산 시간이 옮기는 시간보다 길어져 GPU의 처리량이 살아납니다."
tags: [GPU, CPU, SM, 워프, HBM, PCIe]
needs: [server-anatomy, latency-numbers]
next: [nvidia-smi-read, pcie-lanes]
sources:
  - { t: "CUDA 13.5 프로그래밍 가이드, GPU와 CPU의 설계 차이", u: "https://docs.nvidia.com/cuda/archive/13.5.0/cuda-programming-guide/01-introduction/introduction.html" }
  - { t: "CUDA 13.5 프로그래밍 가이드, SM과 워프와 SIMT", u: "https://docs.nvidia.com/cuda/archive/13.5.0/cuda-programming-guide/01-introduction/programming-model.html" }
  - { t: "NVIDIA H100 사양, FP32 성능과 메모리·PCIe 대역폭", u: "https://www.nvidia.com/en-us/data-center/h100/" }
  - { t: "AMD EPYC 9555 사양, 코어 수와 메모리 대역폭", u: "https://www.amd.com/en/products/processors/server/epyc/9005-series/amd-epyc-9555.html" }
  - { t: "CUDA Samples v13.5, deviceQuery 소스", u: "https://github.com/NVIDIA/cuda-samples/blob/v13.5/cpp/1_Utilities/deviceQuery/deviceQuery.cpp" }
---

밤마다 도는 숫자 계산 작업을 GPU 서버로 옮겼습니다. 큰 행렬을 곱하는 단계는 몇 배 빨라졌습니다. 그런데 작은 배열 두 개를 더하는 단계는 CPU에서 돌릴 때보다 느려졌습니다.

## GPU 한 장에 SM이 132개 있습니다

GPU에서 계산을 맡는 단위를 SM(Streaming Multiprocessor)이라고 합니다. SM마다 계산 장치 여러 개와 레지스터, 캐시가 들어 있습니다. GPU에 일을 시킬 때는 같은 코드를 수많은 스레드로 나눠 실행합니다. 스레드는 차례대로 실행되는 명령의 흐름 하나입니다.

NVIDIA의 예제 프로그램 deviceQuery로 SM 수를 볼 수 있습니다.

NVIDIA 드라이버, CUDA Toolkit, CMake 3.20 이상, git이 설치된 GPU 서버의 Bash에서 실행합니다. `90`은 H100의 compute capability 9.0에서 점을 뺀 값입니다. 다른 GPU라면 같은 서버에서 `nvidia-smi --query-gpu=name,compute_cap --format=csv`로 값을 확인해 바꿉니다.

```bash
work=$(mktemp -d) && cd "$work" &&
git clone --depth 1 --branch v13.5 https://github.com/NVIDIA/cuda-samples.git &&
cd cuda-samples/cpp/1_Utilities/deviceQuery &&
mkdir build && cd build &&
cmake -DCMAKE_CUDA_ARCHITECTURES=90 .. && make
```

같은 폴더에서 만든 프로그램을 실행합니다. 아래는 deviceQuery 소스의 출력 형식에 NVIDIA가 공개한 H100 SXM5의 값을 넣은 예시입니다. 값은 NVIDIA의 Hopper 설명과 CUDA 가이드의 compute capability 표에서 가져왔습니다.

```console
$ ./deviceQuery
...
Device 0: "NVIDIA H100 80GB HBM3"
...
  CUDA Capability Major/Minor version number:    9.0
...
  (132) Multiprocessors, (128) CUDA Cores/MP:    16896 CUDA Cores
...
  Warp size:                                     32
  Maximum number of threads per multiprocessor:  2048
...
Result = PASS
```

CUDA 코어는 SM 안에서 32비트 실수(FP32)를 계산하는 장치입니다. SM 132개에 128개씩, 모두 16,896개입니다. SM 하나에 스레드를 2,048개까지 올려 둘 수 있으니 GPU 전체로는 270,336개입니다.

서버용 CPU인 AMD EPYC 9555는 코어 64개, 스레드 128개입니다. 서버에서 `lscpu`로 코어 수를 보는 법은 [서버 뚜껑을 여는 글](/posts/server-anatomy/)에 있습니다.

```compare
title: CUDA 가이드가 말하는 CPU와 GPU의 차이
panels:
  - t: CPU
    sub: EPYC 9555, 코어 64개
    list:
      - 스레드 하나를 최대한 빨리 실행합니다
      - 캐시와 흐름 제어에 트랜지스터를 더 씁니다
      - 코어마다 다른 명령을 실행합니다
  - t: GPU
    tone: blue
    sub: H100 SXM5, CUDA 코어 16,896개
    list:
      - 스레드 수천 개를 동시에 실행합니다
      - 계산 장치에 트랜지스터를 더 씁니다
      - 스레드 32개가 같은 명령을 실행합니다
foot: 흐름 제어는 분기에 따라 다음에 실행할 명령을 고르는 일입니다.
```

## 스레드 32개가 한 명령을 함께 실행합니다

SM은 스레드를 32개씩 묶어 실행합니다. 이 묶음을 워프(warp)라고 합니다. 워프 안의 스레드는 같은 순간에 같은 명령을 실행하고, 다루는 데이터만 다릅니다. 배열의 칸마다 같은 덧셈을 하는 일이 여기에 잘 맞습니다.

코드에 `if`가 있고 워프의 절반만 조건이 참이라고 해 봅니다. 참인 16개가 명령을 실행하는 동안 나머지 16개는 꺼진 채 기다립니다. `else` 쪽을 실행할 때는 반대가 됩니다. 스레드마다 다른 길로 가는 분기가 많을수록 노는 계산 장치가 늘어납니다. CPU 코어는 저마다 다른 명령을 실행하므로 코어 사이에는 이런 손해가 없습니다.

## 작은 일은 옮기는 시간이 더 걸립니다

GPU는 자기 메모리에 있는 데이터만 빠르게 읽습니다. H100의 GPU 메모리는 HBM3입니다. HBM은 메모리 칩을 여러 층 쌓아 GPU 바로 옆에 붙인 메모리입니다. CPU 메모리에 있는 데이터는 PCIe로 먼저 옮겨야 합니다.

H100 사양서에는 PCIe 5.0 대역폭이 128GB/s로 적혀 있습니다. 한 방향은 `32GT/s × 16레인 ÷ 8 = 64GB/s`이니 128GB/s는 두 방향을 더한 값입니다. 인코딩 비트를 빼면 한 방향은 약 63GB/s입니다([PCIe 레인 글](/posts/pcie-lanes/)).

```bars
title: 세 곳의 최대 대역폭
rows:
  - { t: PCIe 5.0 x16 한 방향, v: 63, label: 약 63GB/s, tone: red }
  - { t: EPYC 9555 메모리, v: 614, label: 614GB/s, tone: green }
  - { t: H100 SXM의 HBM3, v: 3350, label: "3,350GB/s", tone: blue }
foot: 제품 사양서의 최대값입니다. 실제 속도는 이보다 낮습니다.
```

FP32 숫자 하나는 4바이트입니다. 숫자 100만 개짜리 배열 두 개를 더하면 GPU에 8MB를 보내고 결과 4MB를 받습니다. 복사를 한 방향씩 차례로 하면 `12MB ÷ 63GB/s ≈ 190µs`가 걸립니다. 덧셈 자체는 HBM에서 12MB를 읽고 쓰는 시간이라 `12MB ÷ 3,350GB/s ≈ 3.6µs`입니다.

CPU는 옮길 필요 없이 자기 메모리에서 12MB를 읽고 씁니다. 코어를 모두 써서 최대 대역폭을 낸다면 `12MB ÷ 614GB/s ≈ 20µs`입니다. 이 덧셈은 CPU가 10배쯤 빠릅니다.

## 옮긴 바이트마다 계산이 많으면 GPU가 이깁니다

8,192 × 8,192 크기의 FP32 행렬 두 개를 곱해 봅니다. 행렬 하나가 `8,192 × 8,192 × 4바이트 ≈ 268MB`입니다. 두 개를 보내고 결과 하나를 받으면 약 805MB이고, PCIe로 `805MB ÷ 63GB/s ≈ 12.8ms`가 걸립니다.

결과의 칸 하나를 채우려면 곱셈과 덧셈을 8,192번씩 합니다. 모두 `2 × 8,192³ ≈ 1.1조` 번입니다. H100 SXM의 FP32 최대 성능은 초당 67조 번이라 계산에 `1.1조 ÷ 67조 ≈ 16.4ms`가 걸립니다. 옮긴 1바이트마다 계산이 약 1,365번 있어서 계산 시간이 옮기는 시간보다 깁니다. 앞의 덧셈은 12바이트마다 1번이었습니다.

CPU는 같은 1.1조 번을 코어 64개로 나눠야 합니다. CUDA 가이드는 비슷한 가격과 전력에서 GPU의 명령 처리량이 CPU보다 훨씬 높다고 설명합니다. 행렬의 한 변이 두 배가 되면 옮길 데이터는 4배, 계산은 8배로 늘어 GPU 쪽이 더 유리해집니다.

## GPU에 맡길 일 고르기

옮긴 바이트마다 계산이 많은 일을 GPU에 맡깁니다. 데이터를 한 번 GPU 메모리에 올렸다면 다음 단계도 GPU에서 이어 하고 결과만 받아 옵니다. 앞의 덧셈도 배열이 이미 HBM에 있었다면 계산상 3.6µs입니다.

작은 배열 하나를 한 번 계산하고 돌려받는 일, 스레드마다 다른 길로 가는 분기가 많은 일은 CPU에 둡니다. 어느 쪽인지 애매하면 복사 시간까지 넣어서 양쪽 시간을 잽니다.

deviceQuery를 만든 셸에서 작업 폴더를 지웁니다.

```bash
cd ~ && rm -rf "$work"
```
