---
title: "GPU 한 장을 여럿이 나눠 쓰는 세 가지 방법"
description: "GPU 사용률이 5%인데도 옆 팀이 기다리는 이유를 짚고, 두 팀이 한 장을 나눠 쓸 방법을 고릅니다."
category: ai
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "시간 나누기로 GPU를 번갈아 쓰면 파드별 메모리 한도가 없고 GPU 장애로 두 작업이 함께 멈출 수 있습니다."
  - "NVIDIA 장치 플러그인의 MPS는 MIG를 끈 GPU에서 메모리와 스레드를 프로세스별로 제한하며 동시 계산을 허용하는 실험 기능입니다."
  - "MIG 지원 기종에서 두 팀에 서로 다른 GPU 인스턴스를 주면 연산 장치와 메모리, L2 캐시까지 분리됩니다."
tags: [GPU, 쿠버네티스, time-slicing, MPS, MIG, nvidia-smi]
needs: [requests-limits]
next: [gpu-dra, llm-serving, numa]
sources:
  - { t: "NVIDIA nvidia-smi 사용률 항목", u: "https://docs.nvidia.com/deploy/nvidia-smi/index.html" }
  - { t: "NVIDIA 장치 플러그인 v0.20.2의 GPU 공유 설정", u: "https://github.com/NVIDIA/k8s-device-plugin/blob/v0.20.2/README.md" }
  - { t: "NVIDIA 시간 나누기 설정과 노드 확인", u: "https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html" }
  - { t: "NVIDIA MPS의 자원 한도와 오류 전파 범위", u: "https://docs.nvidia.com/deploy/mps/latest/when-to-use-mps.html" }
  - { t: "NVIDIA MIG의 인스턴스 구성과 MPS 비교", u: "https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/concepts.html" }
---

비싼 GPU를 한 장 사서 두 팀이 같이 쓰기로 했습니다. 한 팀이 주피터 노트북을 열고 코드를 몇 줄씩 실행해 봅니다. GPU 사용률은 5%에 불과한데 옆 팀은 계산을 시작도 못 합니다.

## 사용률이 0%인데 메모리는 절반 넘게 찼습니다

먼저 NVIDIA 드라이버가 설치된 GPU 서버에서 `nvidia-smi`로 상태를 봅니다. 아래는 [NVIDIA 공식 문서의 출력](https://docs.nvidia.com/cudf/latest/cudf/performance-comparisons/performance-comparisons/#gpu-configuration)에서 두 줄만 남긴 화면입니다.

```console
$ nvidia-smi
...
| Fan  Temp  Perf  Pwr:Usage/Cap|         Memory-Usage | GPU-Util  Compute M. |
...
| N/A   32C    P0   119W / 700W |  44191MiB / 81559MiB |      0%      Default |
...
```

오른쪽 `GPU-Util`은 0%입니다. 그런데 바로 왼쪽 `Memory-Usage`를 보면 81,559MiB 가운데 44,191MiB를 쓰고 있습니다. 노트북에서 AI 모델을 GPU 메모리에 올려 두면 계산이 끝난 뒤에도 이렇게 자리를 차지할 수 있습니다. 이 화면은 문서에 나온 80GB, 700W GPU의 것입니다. 뒤에서 실습할 노드의 GPU는 A100 40GB라서 메모리 합계가 이보다 작게 나옵니다.

GPU에서 실행하는 함수를 커널이라고 합니다. `GPU-Util`은 측정 시간 가운데 **커널이 하나라도 돌았던 시간의 비율**입니다. 측정 시간은 기종에 따라 다릅니다. 가령 1초 중 50밀리초만 커널이 돌면 50 ÷ 1,000 = 5%입니다.

```spans
title: 1초 동안 커널이 50밀리초만 돌면 사용률은 5%입니다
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

쿠버네티스는 컨테이너를 파드라는 단위로 묶어 서버(노드)에 배치합니다. 노드에서 할당할 수 있는 GPU 개수는 NVIDIA 장치 플러그인이 알려 줍니다. 노트북을 띄울 파드의 `spec.containers` 아래에 있는 컨테이너 설정을 봅니다.

```yaml
resources:
  limits:
    nvidia.com/gpu: 1
```

`nvidia.com/gpu`처럼 플러그인이 등록한 자원을 [확장 자원](https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/device-plugins/)이라고 합니다. 개수는 정수로만 적습니다. 반 장씩 쓰겠다고 `0.5`를 적을 수는 없습니다.

쿠버네티스는 파드를 배치할 때 **아직 할당하지 않은 자원이 몇 개인지** 봅니다. 기본 설정에서 `1`은 GPU 한 장입니다. 노트북 파드가 한 장을 통째로 받으면 옆 팀에 줄 GPU는 0장입니다. 노트북에서 계산을 멈춰도 이 개수는 그대로입니다.

## 두 파드가 번갈아 계산하면 어떨까

시간 나누기(time-slicing)를 켜면 여러 프로그램이 GPU를 번갈아 씁니다. 파드가 요청하는 개수는 그대로 두고 플러그인 설정을 바꿉니다.

시험용 클러스터의 유일한 GPU 노드인 `gpu-01`에 A100-SXM4 40GB 한 장이 있습니다. MIG(하드웨어 분할)는 꺼져 있고 NVIDIA 컨테이너 런타임이 기본입니다. 아래와 같이 Helm 차트를 설정해 장치 플러그인 v0.20.2를 설치했다고 가정합니다.

```yaml
config:
  default: single
  map:
    single: |-
      version: v1
      flags:
        migStrategy: none
    shared: |-
      version: v1
      sharing:
        timeSlicing:
          renameByDefault: false
          resources:
            - name: nvidia.com/gpu
              replicas: 2
```

`single`이 기본 설정입니다. `shared`에서는 `replicas: 2`로 한 장을 두 파드에 할당할 수 있습니다. `renameByDefault: false`라서 자원 이름은 그대로입니다.

내 PC에서 `kubectl`이 시험용 클러스터를 가리키는지 확인하고 노드를 봅니다. 아래는 [NVIDIA 문서](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html)와 kubectl 소스 코드의 출력 형식을 따른 예시입니다.

```console
$ kubectl describe node gpu-01
...
Allocatable:
  ...
  nvidia.com/gpu: 1
...
Allocated resources:
  ...
  Resource         Requests  Limits
  ...
  nvidia.com/gpu   0         0
...
```

GPU 요청량은 0입니다. 같은 화면의 `Labels`에 `nvidia.com/device-plugin.config`가 없는지도 봅니다. 두 조건을 모두 충족하면 내 PC에서 노드에 라벨을 붙입니다. 아래는 [kubectl 소스 코드](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/cmd/label/label.go#L49-L54)의 출력 형식을 따른 예시입니다.

```console
$ kubectl label node gpu-01 nvidia.com/device-plugin.config=shared
node/gpu-01 labeled
```

플러그인이 설정을 바꾸면 내 PC에서 같은 노드를 다시 봅니다. NVIDIA 문서의 형식에 맞춰 GPU 한 장에 `replicas` 값 2를 곱한 예시입니다.

```console
$ kubectl describe node gpu-01
...
Allocatable:
  ...
  nvidia.com/gpu: 2
...
```

`Allocatable`은 파드에 할당할 수 있는 총량입니다. 1에서 2로 바뀌면 다음 단계로 넘어갑니다. 두 파드가 하나씩 받아도 이 값은 2입니다.

## 두 파드가 같은 GPU를 받았는지 봅니다

내 PC에서 Bash로 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `gpu-a.yaml`로 저장합니다. `metadata.name`만 `gpu-b`로 바꿔 `gpu-b.yaml`도 만듭니다. 두 파드는 GPU를 받은 채 10분(600초) 동안 기다립니다. 파드가 종료돼도 노드의 공유 설정은 남습니다.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: gpu-a
spec:
  restartPolicy: Never
  containers:
    - name: check
      image: nvidia/cuda:12.5.1-base-ubuntu22.04
      command: ["sleep", "600"]
      resources:
        limits:
          nvidia.com/gpu: 1
```

내 PC에서 두 YAML 파일을 저장한 폴더로 이동합니다. 여기서 파드 두 개를 만듭니다. 아래는 [kubectl 소스 코드](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/cmd/create/create.go#L85)의 출력 형식을 따른 예시입니다.

```console
$ kubectl create -f gpu-a.yaml -f gpu-b.yaml
pod/gpu-a created
pod/gpu-b created
```

두 파드가 실행 중일 때 내 PC에서 `kubectl exec`로 각 파드 안의 GPU를 확인합니다. 아래는 [NVIDIA 문서의 출력 형식](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/getting-started-with-mig.html)에 맞춰 장치 식별자(UUID)를 예시용으로 바꾼 화면입니다.

```console
$ kubectl exec gpu-a -- nvidia-smi -L
GPU 0: A100-SXM4-40GB (UUID: GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)
$ kubectl exec gpu-b -- nvidia-smi -L
GPU 0: A100-SXM4-40GB (UUID: GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)
```

두 파드에서 **UUID가 같으니 같은 GPU**입니다. `GPU 0`은 각 컨테이너에서 보이는 번호라서 이것만으로는 구분할 수 없습니다.

두 파드가 계산 시간을 절반씩 보장받지는 않습니다. GPU를 쓰는 프로세스마다 차례가 돌아오기 때문입니다. 한 파드에서 GPU를 쓰는 프로세스를 여러 개 띄우면 그만큼 차례도 자주 돌아옵니다.

> [!WARNING]
> 차례가 바뀌어도 노트북이 쓰던 GPU 메모리는 그대로 남습니다. 메모리가 모자라면 옆 팀이 모델을 올릴 때 새 할당 요청이 실패할 수 있습니다. 시간 나누기는 장애도 격리하지 않습니다. 한쪽에서 치명적인 GPU 오류가 나면 같은 GPU를 쓰는 옆 팀의 계산까지 멈출 수 있습니다.

실습이 끝나면 내 PC의 같은 작업 폴더에서 파드를 지우고 노드 라벨을 뗍니다. 라벨이 없으면 플러그인은 기본 설정 `single`을 씁니다. `kubectl describe node gpu-01`의 `Allocatable`이 다시 1로 돌아오는지 봅니다.

```bash
kubectl delete pod gpu-a gpu-b
kubectl label node gpu-01 nvidia.com/device-plugin.config-
cd ~ && rm -r "$work"
```

## 작은 계산 두 개를 동시에 돌릴 수는 없을까

NVIDIA의 MPS(Multi-Process Service)를 쓰면 서로 다른 프로세스의 커널이 동시에 돌 수 있습니다. 노트북이 연산 장치를 몇 개만 쓸 때 옆 팀이 나머지를 쓸 수 있습니다.

NVIDIA 장치 플러그인은 [v0.15.0](https://github.com/NVIDIA/k8s-device-plugin/releases/tag/v0.15.0)부터 MPS 공유를 실험 기능으로 제공합니다. 앞서 사용한 v0.20.2에서는 MIG를 끈 GPU에서만 MPS 공유를 쓸 수 있습니다. 노드마다 시간 나누기와 MPS 중 하나만 선택할 수 있습니다.

두 팀이 프로세스를 하나씩 띄워 MPS에 연결합니다. 플러그인의 `sharing.mps.resources`에서 `replicas`를 2로 정했다고 해 봅니다. 각 프로세스는 GPU 메모리의 절반까지만 쓸 수 있습니다. 동시에 사용할 수 있는 GPU 스레드 비율도 프로세스마다 [100% ÷ 2 = 50%로 제한됩니다](https://github.com/NVIDIA/k8s-device-plugin/blob/v0.20.2/cmd/mps-control-daemon/mps/daemon.go#L252-L280).

GPU에서 스레드를 묶어 실행하는 연산 장치를 SM이라고 합니다. 스레드 비율을 제한해도 각 프로세스에 전용 SM이 생기지는 않습니다. 두 커널이 같은 SM에서 돌 수도 있습니다. 한쪽에서 치명적인 GPU 오류가 나면 같은 GPU를 쓰던 다른 프로세스까지 종료해야 할 수 있습니다.

## 메모리와 연산 장치를 아예 따로 주려면

MIG(Multi-Instance GPU)는 GPU 한 장을 하드웨어로 나눕니다. 이렇게 나눈 한 조각을 GPU 인스턴스라고 합니다. 인스턴스마다 연산 장치와 메모리가 따로 있습니다. 자주 쓰는 데이터를 잠깐 담아 두는 L2 캐시까지 나눕니다.

몇 개로 나눌 수 있는지는 [지원 기종 표](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/supported-gpus.html)에서 확인합니다. A100은 최대 7개, A30은 최대 4개입니다.

가령 A100-SXM4 40GB는 MIG에서 쓸 수 있는 SM을 일곱 묶음으로 나눕니다. [20GB짜리 두 프로필](https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/supported-mig-profiles.html#a100-mig-profiles) 중 `3g.20gb`는 세 묶음, `4g.20gb`는 네 묶음을 받습니다. 드라이버 R510부터 두 프로필을 한 장에 함께 쓸 수 있습니다.

노트북이 먼저 24GB를 요청하고 옆 팀이 뒤이어 18GB를 요청합니다. 차이를 보기 위해 제품에 적힌 용량으로만 계산합니다. 실제로는 드라이버 등이 쓰는 메모리만큼 여유가 줄어듭니다.

```compare
title: A100 40GB 한 장에 24GB와 18GB를 차례로 요청하면
panels:
  - t: 시간 나누기
    tone: orange
    sub: 둘이 40GB를 같이 씁니다
    steps:
      - { t: 노트북 24GB, d: 남은 메모리는 16GB, tone: green }
      - { t: 옆 팀 18GB, d: 2GB가 모자랍니다, tone: red }
  - t: 플러그인 MPS (실험)
    tone: blue
    sub: "MIG 끔, replicas: 2, 한도 20GB"
    steps:
      - { t: 노트북 24GB, d: 한도를 4GB 넘습니다, tone: red }
      - { t: 옆 팀 18GB, d: 한도 안에 들어옵니다, tone: green }
  - t: MIG
    tone: green
    sub: R510 이상, 20GB 인스턴스 두 개
    steps:
      - { t: 노트북 24GB, d: "3g.20gb (SM 3/7)에 안 들어갑니다", tone: red }
      - { t: 옆 팀 18GB, d: "4g.20gb (SM 4/7)에 들어갑니다", tone: green }
foot: 팀마다 프로세스 하나가 한 번에 요청합니다. 내부 사용량은 0으로 가정하고 표기 용량으로 계산했습니다.
```

여기까지는 MPS와 MIG의 결과가 같습니다. 두 팀이 각각 18GB씩 쓰면서 계산을 시작하면 캐시에서 차이가 납니다.

MPS에서는 두 팀이 L2 캐시를 같이 씁니다. 노트북이 새 데이터를 잔뜩 읽어 오면 옆 팀이 자주 쓰던 데이터가 캐시에서 밀려날 수 있습니다. 그러면 옆 팀은 그 데이터를 더 느린 GPU 메모리에서 다시 읽어 와야 합니다. MIG로 GPU 인스턴스를 따로 주면 노트북이 자기 캐시를 다 채워도 옆 팀의 데이터가 밀려나지 않습니다.

## 어느 쪽이 알맞을까

| 방법 | 격리 | 성능 예측 | 알맞은 곳 |
| --- | --- | --- | --- |
| 시간 나누기 | 파드별 메모리 한도 없음, GPU 오류 전파 가능 | 프로세스 수에 따라 달라짐 | 함께 멈춰도 되는 실습용 노트북 |
| 플러그인 MPS (실험 기능, MIG 끔) | 프로세스별 메모리와 스레드 제한, 오류 전파 가능 | SM과 캐시를 공유해 서로 영향을 줌 | 작은 계산을 동시에 돌리는 시험 |
| MIG (지원 기종) | GPU 인스턴스별로 SM과 메모리, L2 캐시 분리 | 다른 인스턴스의 영향이 작음 | 응답 시간이 일정해야 하는 서비스 |

처음의 두 팀이라면 먼저 한 팀씩 따로 계산을 돌려 봅니다. 모델을 올릴 때부터 계산이 끝날 때까지 `Memory-Usage`가 어디까지 올라가는지 봅니다. 모델을 올릴 때는 넉넉해도 계산 도중에 중간 결과를 담을 메모리가 모자랄 수 있습니다.

두 팀의 최대 사용량을 더해도 여유가 있고, GPU 장애로 두 작업이 함께 멈춰도 괜찮다면 시간 나누기부터 시험해 봅니다. 이번에는 **두 팀이 동시에 실행 버튼을 누릅니다.** 같은 계산이 혼자 돌릴 때보다 얼마나 더 걸리는지 재 봅니다.
