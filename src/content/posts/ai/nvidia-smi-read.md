---
title: "nvidia-smi의 GPU 사용률 100%는 무엇을 뜻할까"
description: "GPU-Util은 커널이 하나라도 돈 시간의 비율이라 SM 일부만 써도 100%가 됩니다. nvidia-smi 첫 화면의 칸을 하나씩 읽습니다."
category: ai
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "GPU-Util은 측정 구간(제품에 따라 1/6초에서 1초) 동안 커널이 하나라도 실행된 시간의 비율입니다. SM을 몇 개 썼는지는 담지 않습니다."
  - "오른쪽 위 CUDA Version은 설치된 CUDA Toolkit의 판이 아니라 드라이버가 지원하는 가장 높은 CUDA 버전입니다."
  - "SM이 실제로 얼마나 바빴는지는 DCGM의 SM 활동률(필드 1002)로 봅니다. 프로파일링 필드를 지원하는 GPU에서만 나옵니다."
tags: [nvidia-smi, GPU 사용률, GPU-Util, DCGM, SM, CUDA]
needs: [gpu-vs-cpu]
next: [cuda-driver-compat, gpu-sharing, gpu-xid-health]
sources:
  - { t: "NVIDIA nvidia-smi 문서, 사용률·CUDA 버전·프로세스 항목", u: "https://docs.nvidia.com/deploy/nvidia-smi/index.html" }
  - { t: "NVIDIA cuDF 문서, H100 서버의 nvidia-smi 출력", u: "https://docs.nvidia.com/cudf/latest/cudf/performance-comparisons/performance-comparisons/" }
  - { t: "NVIDIA DCGM 문서, 프로파일링 지표와 SM 활동률", u: "https://docs.nvidia.com/datacenter/dcgm/latest/learn/modules/profiling.html" }
  - { t: "NVIDIA CloudAI 문서, nvidia-smi가 쓴 CSV 예", u: "https://docs.nvidia.com/networking/cloudai/dev/guides/telemetry" }
  - { t: "DCGM v4.7.0 소스, 필드 1002의 이름과 열 이름", u: "https://github.com/NVIDIA/DCGM/blob/v4.7.0/dcgmlib/src/dcgm_fields.cpp" }
---

학습 작업을 돌리는 GPU의 사용률 그래프가 100%에 붙어 있습니다. 그런데 한 번에 넣는 데이터 양을 늘렸더니 같은 시간에 처리하는 양이 더 늘었습니다. 100%라면 남는 자리가 없어야 할 것 같습니다.

## 첫 화면에서 읽을 칸

NVIDIA 드라이버가 설치된 GPU 서버에서 `nvidia-smi`를 실행합니다. 아래는 NVIDIA cuDF 문서에 실린 H100 서버의 출력에서 GPU 0과 그 프로세스만 남긴 화면입니다.

```console
$ nvidia-smi
Wed Mar  6 12:35:15 2024
+-----------------------------------------------------------------------------+
| NVIDIA-SMI 525.147.05   Driver Version: 525.147.05   CUDA Version: 12.0     |
|-------------------------------+----------------------+----------------------+
| GPU  Name        Persistence-M| Bus-Id        Disp.A | Volatile Uncorr. ECC |
| Fan  Temp  Perf  Pwr:Usage/Cap|         Memory-Usage | GPU-Util  Compute M. |
|                               |                      |               MIG M. |
|===============================+======================+======================|
|   0  NVIDIA H100 80G...  On   | 00000000:1B:00.0 Off |                    0 |
| N/A   32C    P0   119W / 700W |  44191MiB / 81559MiB |      0%      Default |
|                               |                      |             Disabled |
+-------------------------------+----------------------+----------------------+
...
| Processes:                                                                  |
|  GPU   GI   CI        PID   Type   Process name                  GPU Memory |
|        ID   ID                                                   Usage      |
|=============================================================================|
|    0   N/A  N/A   2218749      C   ...onserver/bin/tritonserver    22062MiB |
|    0   N/A  N/A   2343426      C   ...onserver/bin/tritonserver    22122MiB |
...
```

칸의 뜻은 nvidia-smi 문서를 따랐습니다.

| 칸 | 이 화면의 값 | 뜻 |
| --- | --- | --- |
| `Driver Version` | 525.147.05 | 설치된 NVIDIA 드라이버의 판 |
| `CUDA Version` | 12.0 | 이 드라이버가 지원하는 가장 높은 CUDA 버전 |
| `Fan` | N/A | 서버 본체의 팬으로 식히는 GPU는 값이 없습니다 |
| `Temp` | 32C | GPU 온도(섭씨) |
| `Perf` | P0 | 성능 상태. P0이 최고 성능, P12가 최저입니다 |
| `Pwr:Usage/Cap` | 119W / 700W | 보드 전체가 쓰는 전력과 지금의 전력 한도 |
| `Memory-Usage` | 44191MiB / 81559MiB | 쓰는 GPU 메모리와 전체 크기(1MiB는 2²⁰바이트) |
| `GPU-Util` | 0% | 커널이 하나라도 실행된 시간의 비율 |

출력 아래쪽 `Processes`는 GPU를 쓰는 프로세스 목록입니다. `Type`의 `C`는 계산(compute) 프로세스라는 뜻입니다. 두 프로세스가 쓰는 메모리를 더하면 44,184MiB로 위의 `Memory-Usage`와 거의 같습니다.

## GPU-Util 100%는 시간의 비율입니다

GPU에서 실행하는 함수를 커널이라고 합니다. nvidia-smi 문서는 GPU 사용률을 "지난 측정 구간 가운데 커널이 하나 이상 실행된 시간의 비율"로 정의합니다. 측정 구간은 제품에 따라 1초에서 1/6초 사이입니다. 시간으로 계산하는 예는 [GPU 나눠 쓰기 글](/posts/gpu-sharing/)에 있습니다.

이 정의에는 SM을 몇 개 썼는지가 없습니다. SM은 GPU에서 계산을 맡는 단위이고, H100 SXM5에는 [132개](/posts/gpu-vs-cpu/) 있습니다. 커널은 스레드를 블록 단위로 묶어 SM에 맡기고, 한 블록은 SM 하나에서 실행됩니다. 블록 하나짜리 커널이 1초 내내 돌면 SM 131개가 놀아도 GPU-Util은 100%입니다.

처음의 학습 작업도 SM 일부가 비어 있었고, 데이터를 늘리자 블록이 늘어 빈 SM을 채웠을 수 있습니다.

## 메모리와 사용률은 따로 움직입니다

앞 화면의 GPU 0은 메모리를 44,191MiB 쓰는데 사용률은 0%입니다. 메모리 칸은 프로세스가 잡아 둔 자리이고, 사용률 칸은 측정 구간에 커널이 돌았는지입니다. 서버가 모델을 올려 두고 요청을 기다릴 때 이렇게 보일 수 있습니다.

## CUDA Version은 설치된 판이 아닙니다

nvidia-smi 문서는 이 값을 "드라이버가 지원하는 최신 CUDA 버전"이라고 설명합니다. 설치된 CUDA Toolkit과 같을 때가 많지만 늘 같지는 않습니다. 설치된 Toolkit의 판은 `nvcc --version`으로 따로 봅니다. 컨테이너 안의 CUDA와 노드 드라이버의 관계는 [CUDA와 드라이버 호환 글](/posts/cuda-driver-compat/)에서 다룹니다.

nvidia-smi 문서는 595판부터 두 이름 대신 `KMD Version`과 `CUDA UMD Version`을 쓰라고 합니다.

## 필요한 칸만 1초마다 기록하기

같은 GPU 서버에서 `--query-gpu`에 칸 이름을 쉼표로 이어 적고, `--format=csv`를 꼭 붙입니다. `-l 1`은 1초마다 다시 조회하고 Ctrl+C로 멈춥니다. 아래는 NVIDIA CloudAI 문서에 실린 CSV에서 `uuid` 칸을 뺀 예입니다.

```console
$ nvidia-smi --query-gpu=timestamp,index,power.draw,utilization.gpu,memory.used \
  --format=csv -l 1
timestamp, index, power.draw [W], utilization.gpu [%], memory.used [MiB]
2026/12/08 19:46:17.426, 0, 226.43 W, 0 %, 0 MiB
2026/12/08 19:46:17.427, 1, 194.82 W, 97 %, 1024 MiB
...
```

GPU 1은 메모리를 1,024MiB만 쓰는데도 사용률이 97%입니다. 스크립트에서 숫자만 쓰려면 `--format=csv,noheader,nounits`로 머리줄과 단위를 뺍니다.

## SM이 얼마나 바빴는지는 DCGM으로 봅니다

DCGM(Data Center GPU Manager)은 NVIDIA의 GPU 관리 도구입니다. 필드 1002번인 SM 활동률은 SM마다 워프가 하나라도 올라가 있던 시간의 비율을 모든 SM에 걸쳐 평균한 값입니다. 워프는 함께 실행되는 스레드 32개입니다.

```compare
title: SM이 N개인 GPU에서 1초 동안 일어난 일
desc: DCGM 문서의 단순화한 설명을 따랐고, nvidia-smi의 측정 구간도 1초라고 가정했습니다.
panels:
  - t: 블록 N개, 1초 내내
    tone: green
    list: ["GPU-Util 100%", SM 활동률 1.0]
  - t: 블록 N/5개, 1초 내내
    tone: orange
    list: ["GPU-Util 100%", SM 활동률 0.2]
  - t: 블록 N개, 0.2초만
    tone: blue
    list: ["GPU-Util 20%", SM 활동률 0.2]
```

가운데 경우는 nvidia-smi로는 왼쪽과 구별되지 않습니다. DCGM 문서에 따르면 GPU를 잘 쓰려면 이 값이 0.8 이상이어야 하지만 그것만으로 충분하지는 않습니다. 0.5보다 낮으면 잘 못 쓰고 있을 가능성이 높습니다.

DCGM 호스트 엔진이 실행 중인 GPU 서버에서 먼저 `dcgmi profile --list --entity-id gpu:0`로 1002번을 지원하는지 봅니다. 지원하면 1001번(그래픽·계산 엔진이 바빴던 시간의 비율)과 함께 5번 읽습니다. 아래 머리줄은 DCGM v4.7.0 소스의 열 이름과 문서의 출력 모양을 따랐습니다. 값은 소수 셋째 자리까지의 비율로 찍힙니다.

```console
$ dcgmi dmon --entity-id gpu:0 --field-id 1001,1002 --count 5
# Entity  GRACT  SMACT
      Id
...
```

`GRACT`는 높은데 `SMACT`가 낮으면 엔진은 바쁜데 비어 있는 SM이 많다는 뜻입니다.

> [!WARNING]
> Prometheus로 보내는 dcgm-exporter 4.10.0의 기본 목록에는 1002번 줄(`DCGM_FI_PROF_SM_UTIL_RATIO`)이 주석으로 막혀 있습니다. DCGM 4.6.0 전에는 `DCGM_FI_PROF_SM_ACTIVE`라고 불렀습니다. SM 활동률을 그래프로 보려면 수집 목록에 직접 넣습니다.
