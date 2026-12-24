---
title: "GPU 한 장을 여럿이 나눠 쓰는 세 가지 방법"
description: "GPU 사용률이 5%인데도 옆 팀이 기다리는 이유를 짚고, 두 팀이 한 장을 나눠 쓸 방법을 고릅니다."
category: ai
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "시간 나누기를 쓰면 여러 프로그램이 GPU를 번갈아 쓰지만 메모리는 한 프로그램이 다 쓸 수 있습니다."
  - "MPS는 여러 프로그램의 계산을 동시에 돌리면서 각자 쓸 메모리에 한도를 둘 수 있습니다."
  - "MIG는 연산 장치와 메모리, 캐시까지 하드웨어로 분리해 다른 작업의 영향을 덜 받습니다."
tags: [GPU, 쿠버네티스, time-slicing, MPS, MIG, nvidia-smi]
needs: [requests-limits]
next: [llm-serving, numa]
sources:
  - { t: "쿠버네티스 장치 플러그인과 확장 자원", u: "https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/device-plugins/" }
  - { t: "NVIDIA nvidia-smi 사용률 항목", u: "https://docs.nvidia.com/deploy/nvidia-smi/index.html" }
  - { t: "NVIDIA 장치 플러그인의 GPU 공유 설정", u: "https://github.com/NVIDIA/k8s-device-plugin#shared-access-to-gpus" }
  - { t: "NVIDIA MPS의 메모리 한도와 오류 전파 범위", u: "https://docs.nvidia.com/deploy/mps/latest/when-to-use-mps.html" }
  - { t: "NVIDIA MIG의 하드웨어 분리 방식", u: "https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/introduction.html" }
---

비싼 GPU를 한 장 사서 두 팀이 같이 쓰기로 했습니다. 한 팀이 주피터 노트북을 하나 열고 코드를 몇 줄씩 실행해 봅니다. GPU 사용률은 5%에 불과한데 옆 팀은 계산을 시작도 못 합니다.

남은 95%는 옆 팀이 쓰면 안 될까요?

## 사용률이 0%인데 메모리는 절반 넘게 찼습니다

먼저 `nvidia-smi`로 GPU 상태를 봅니다. 아래는 [NVIDIA 공식 문서에 나온 예시](https://docs.nvidia.com/cudf/latest/cudf/performance-comparisons/performance-comparisons/#gpu-configuration)에서 두 줄만 남긴 화면입니다.

```console
$ nvidia-smi
...
| Fan  Temp  Perf  Pwr:Usage/Cap|         Memory-Usage | GPU-Util  Compute M. |
...
| N/A   32C    P0   119W / 700W |  44191MiB / 81559MiB |      0%      Default |
...
```

오른쪽 `GPU-Util`은 0%입니다. 그런데 바로 왼쪽 `Memory-Usage`를 보면 81,559MiB 가운데 44,191MiB를 쓰고 있습니다. 노트북에서 AI 모델을 GPU 메모리에 올려 두면 계산이 끝난 뒤에도 이렇게 자리를 차지할 수 있습니다.

GPU에서 실행하는 함수를 커널이라고 합니다. `GPU-Util`은 측정 시간 가운데 **커널이 하나라도 돌았던 시간의 비율**입니다. 가령 1초 중 50밀리초만 커널이 돌면 처음에 본 5%가 나옵니다.

```spans
title: 계산은 50밀리초 만에 끝났습니다
axis: { from: 0, to: 1000, step: 200, unit: ms }
rows:
  - t: 커널 실행
    bars: [{ from: 200, to: 250, t: 50ms, tone: blue }]
  - t: GPU 메모리
    bars: [{ from: 0, to: 1000, t: 모델이 메모리에 남아 있습니다, tone: orange }]
  - t: GPU 할당
    bars: [{ from: 0, to: 1000, t: 노트북에 한 장 할당, tone: gray }]
foot: 200ms부터 250ms까지 파란 구간만 GPU-Util에 잡힙니다.
```

반대로 작은 커널 하나가 1초 내내 돌면 100%입니다. 그 커널이 GPU 안의 연산 장치를 몇 개나 썼는지는 이 숫자에 안 나옵니다. 100%가 찍혀도 다른 계산을 맡길 여유가 있을 수 있습니다.

## 옆 팀은 왜 기다릴까

쿠버네티스는 컨테이너를 파드라는 단위로 묶어 서버에 배치합니다. 서버에 GPU가 몇 장 있는지는 NVIDIA 장치 플러그인이 쿠버네티스에 알려 줍니다. 노트북을 띄울 컨테이너가 GPU 한 장을 요청할 때는 이렇게 적습니다.

```yaml
resources:
  limits:
    nvidia.com/gpu: 1
```

`nvidia.com/gpu`처럼 플러그인이 등록한 자원을 확장 자원이라고 합니다. 개수는 정수로만 적습니다. 반 장씩 쓰겠다고 `0.5`를 적을 수는 없습니다.

쿠버네티스는 파드를 배치할 때 **아직 할당하지 않은 GPU가 몇 장인지** 봅니다. 기본 설정에서 `1`은 GPU 한 장입니다. 노트북 파드가 한 장을 통째로 받으면 옆 팀에 줄 GPU는 0장입니다. 노트북에서 계산을 멈춰도 이 개수는 그대로입니다.

> [!NOTE]
> 동적 자원 할당(DRA)을 쓰면 장치를 요청할 때 필요한 조건도 적을 수 있습니다. DRA의 핵심 기능은 [쿠버네티스 1.34](https://kubernetes.io/blog/2025/09/01/kubernetes-v1-34-dra-updates/)부터 정식으로 지원합니다. 위의 `nvidia.com/gpu`에는 여전히 정수를 적습니다.

## 두 파드가 번갈아 계산하면 어떨까

시간 나누기(time-slicing)를 켜면 여러 프로그램이 GPU를 번갈아 씁니다. 파드 설정은 그대로 두고 NVIDIA 장치 플러그인 설정을 바꿉니다.

```yaml
version: v1
sharing:
  timeSlicing:
    resources:
      - name: nvidia.com/gpu
        replicas: 2
```

핵심은 `replicas: 2`입니다. 이제 플러그인은 GPU가 한 장인 서버에 `nvidia.com/gpu`가 2개 있다고 알립니다. 두 파드가 1개씩 요청하면 둘 다 같은 GPU를 받습니다.

그렇다고 두 파드가 계산 시간을 절반씩 보장받지는 않습니다. GPU를 쓰는 프로세스마다 차례가 돌아오기 때문입니다. 한 파드에서 GPU를 쓰는 프로세스를 여러 개 띄우면 그만큼 차례도 자주 돌아옵니다.

> [!WARNING]
> 차례가 바뀌어도 노트북이 쓰던 GPU 메모리는 그대로 남습니다. 노트북이 메모리를 다 차지하면 옆 팀은 자기 차례가 와도 모델을 올리지 못합니다. 이때 실패하는 건 새로 메모리를 달라는 요청입니다. 돌고 있던 계산이 모두 멈추는 건 아닙니다.

## 작은 계산 두 개를 동시에 돌릴 수는 없을까

노트북이 연산 장치를 몇 개만 쓴다면 나머지는 옆 팀에 맡길 수 있습니다. NVIDIA의 MPS(Multi-Process Service)를 쓰면 서로 다른 프로세스의 커널이 동시에 돌 수 있습니다.

MPS에서는 프로세스마다 GPU 메모리 한도를 정할 수 있습니다. 가령 NVIDIA 장치 플러그인에서 MPS를 쓰고 `replicas`를 2로 정하면 각 프로세스는 메모리의 절반까지만 씁니다. 옆 팀이 아직 일을 시작하지 않았어도 노트북이 그 한도를 넘길 수는 없습니다.

다만 두 프로세스는 여전히 연산 장치를 같이 씁니다. 한쪽에서 치명적인 GPU 오류가 나면 같은 GPU를 쓰던 다른 프로세스까지 종료해야 할 수 있습니다.

## 메모리와 연산 장치를 아예 따로 주려면

MIG(Multi-Instance GPU)는 GPU 한 장을 하드웨어로 나눕니다. 이렇게 나눈 한 조각을 GPU 인스턴스라고 합니다. 인스턴스마다 연산 장치와 메모리가 따로 있습니다. 자주 쓰는 데이터를 잠깐 담아 두는 L2 캐시까지 나눕니다.

몇 개로 나눌 수 있는지는 [지원 기종 표](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/supported-gpus.html)에서 확인합니다. A100은 최대 7개, A30은 최대 4개입니다. 같은 기종이라도 인스턴스가 클수록 만들 수 있는 개수는 줄어듭니다.

가령 A100 40GB 한 장에 [20GB짜리 인스턴스 두 개](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/supported-mig-profiles.html#a100-mig-profiles)를 만들 수 있습니다. 노트북이 먼저 24GB를 요청하고 옆 팀이 뒤이어 18GB를 요청하면 어떻게 될까요?

```compare
title: 40GB 한 장에 24GB와 18GB를 차례로 요청하면
panels:
  - t: 시간 나누기
    tone: orange
    sub: 둘이 40GB를 같이 씁니다
    steps:
      - { t: 노트북 24GB, d: 남은 메모리는 16GB, tone: green }
      - { t: 옆 팀 18GB, d: 2GB가 모자랍니다, tone: red }
  - t: MPS
    tone: blue
    sub: 프로세스마다 한도 20GB
    steps:
      - { t: 노트북 24GB, d: 한도를 4GB 넘습니다, tone: red }
      - { t: 옆 팀 18GB, d: 한도 안에 들어옵니다, tone: green }
  - t: MIG
    tone: green
    sub: 20GB 인스턴스 두 개
    steps:
      - { t: 노트북 24GB, d: 첫 인스턴스에 안 들어갑니다, tone: red }
      - { t: 옆 팀 18GB, d: 두 번째 인스턴스에 들어갑니다, tone: green }
foot: 각자 한 번에 요청하고, 장치가 내부적으로 쓰는 메모리는 계산에서 뺐습니다.
```

여기까지는 MPS와 MIG의 결과가 같습니다. 그럼 두 팀이 각각 18GB씩 쓰면서 계산을 시작하면 어떨까요?

MPS에서는 두 팀이 L2 캐시를 같이 씁니다. 노트북이 새 데이터를 잔뜩 읽어 오면 옆 팀이 자주 쓰던 데이터가 캐시에서 밀려날 수 있습니다. 그러면 옆 팀은 그 데이터를 더 느린 GPU 메모리에서 다시 읽어 와야 합니다. MIG에서는 노트북이 자기 캐시를 다 채워도 옆 팀의 데이터가 밀려나지 않습니다.

## 어느 쪽이 알맞을까

| 방법 | 격리 | 성능 예측 | 알맞은 곳 |
| --- | --- | --- | --- |
| 시간 나누기 | 메모리 한도 없음 | 다른 프로세스 수에 따라 달라짐 | 가끔 코드를 돌리는 실습용 노트북 |
| MPS | 메모리 한도 설정 가능, 오류는 번질 수 있음 | 동시에 돌리는 계산에 따라 달라짐 | 한 팀이 작은 계산을 여러 개 돌릴 때 |
| MIG | 연산 장치와 메모리, L2 캐시 분리 | 다른 작업의 영향이 작아 예측하기 쉬움 | 응답 시간이 일정해야 하는 서비스 |

처음의 두 팀이라면 먼저 한 팀씩 따로 계산을 돌려 봅니다. 모델을 올릴 때부터 계산이 끝날 때까지 `Memory-Usage`가 어디까지 올라가는지 봅니다. 모델을 올릴 때는 넉넉해도 계산 도중에 중간 결과를 담을 메모리가 모자랄 수 있습니다.

두 팀의 최대 사용량을 더해도 여유가 있다면 시간 나누기부터 시험해 봅니다. 이번에는 **두 팀이 동시에 실행 버튼을 누릅니다.** 같은 계산이 혼자 돌릴 때보다 얼마나 더 걸리는지 재 봅니다.
