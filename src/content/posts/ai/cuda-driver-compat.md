---
title: "CUDA 13.5 이미지는 왜 드라이버 575 노드에서 안 돌까"
description: "컨테이너의 CUDA 런타임과 노드의 드라이버가 판이 달라도 되는 세 가지 경우를 구별하고, 드라이버를 올릴 때 노드를 비우는 순서를 봅니다."
category: ai
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "CUDA 런타임은 이미지에 들어 있지만 libcuda.so와 커널 모듈은 노드의 드라이버 패키지에서 옵니다. NVIDIA Container Toolkit이 노드의 라이브러리를 컨테이너에 넣어 줍니다."
  - "드라이버가 더 새로우면 그대로 돕니다. 같은 주 버전의 최소 드라이버(13.x는 580) 이상이면 PTX JIT와 일부 새 기능을 빼고 돕니다. 데이터센터 GPU는 cuda-compat 패키지로 표에 있는 드라이버 줄기에서도 더 높은 CUDA를 씁니다."
  - "드라이버는 노드를 한 대씩 cordon과 drain으로 비운 뒤 올리고, nvidia-smi로 판을 확인한 다음 uncordon합니다."
tags: [CUDA, NVIDIA 드라이버, Container Toolkit, cuda-compat, GPU 노드]
needs: [kernel-module, nvidia-smi-read]
next: [gpu-dra, gpu-sharing]
sources:
  - { t: "NVIDIA CUDA 호환성 안내: 구성 요소와 세 가지 호환 방식", u: "https://docs.nvidia.com/deploy/cuda-compatibility/why-cuda-compatibility.html" }
  - { t: "NVIDIA CUDA 호환성 안내: 소수 버전 호환", u: "https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html" }
  - { t: "NVIDIA CUDA 호환성 안내: 상위 호환과 cuda-compat 표", u: "https://docs.nvidia.com/deploy/cuda-compatibility/forward-compatibility.html" }
  - { t: "NVIDIA Container Toolkit: 드라이버 능력과 NVIDIA_REQUIRE_CUDA", u: "https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/docker-specialized.html" }
  - { t: "libnvidia-container v1.20.3 소스: 요구 조건 평가와 오류 문구", u: "https://github.com/NVIDIA/libnvidia-container/blob/v1.20.3/src/cli/dsl.c#L129-L172" }
---

A100 GPU를 꽂은 쿠버네티스 노드에서 모델 서버를 돌리고 있습니다. 개발팀이 기반 이미지를 `nvidia/cuda:12.9.1-base-ubuntu24.04`에서 `nvidia/cuda:13.5.1-base-ubuntu24.04`로 올렸습니다. 드라이버를 새로 깐 시험 노드에서는 잘 돌았습니다. 그런데 운영 노드 `gpu-01`에서는 파드가 CUDA를 초기화하다 실패하고 재시작을 되풀이합니다.

## 노드의 드라이버와 이미지의 조건을 견줍니다

먼저 `gpu-01`에 SSH로 들어가 `nvidia-smi`를 실행합니다. 아래는 [CUDA 호환성 안내](https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html)에 나온 화면 형식에, 릴리스 노트가 CUDA 12.9 Update 1의 드라이버로 적은 575.57.08을 넣은 예시입니다.

```console
$ nvidia-smi
+-----------------------------------------------------------------------------+
| NVIDIA-SMI 575.57.08    Driver Version: 575.57.08    CUDA Version: 12.9     |
...
```

`CUDA Version`은 이 드라이버가 지원하는 가장 높은 CUDA 판입니다. 다른 칸은 [nvidia-smi 읽는 법](/posts/nvidia-smi-read/)을 봅니다.

공식 CUDA 이미지는 드라이버에 바라는 조건을 환경 변수 `NVIDIA_REQUIRE_CUDA`에 적어 둡니다. 내 PC에 받아 둔 새 이미지에서 값을 봅니다. 출력은 [CUDA 이미지 저장소의 13.5.1 Dockerfile](https://gitlab.com/nvidia/container-images/cuda/-/blob/686dc4a4086831f59f2b044ef86813fe2952d36d/dist/13.5.1/ubuntu2404/base/Dockerfile)에 적힌 값을 줄인 것입니다.

```console
$ docker image inspect nvidia/cuda:13.5.1-base-ubuntu24.04 \
    --format '{{range .Config.Env}}{{println .}}{{end}}' | grep NVIDIA_REQUIRE_CUDA
NVIDIA_REQUIRE_CUDA=cuda>=13.5 brand=unknown,driver>=535,driver<536 ... driver<616
```

빈칸으로 나뉜 조건은 하나만 맞으면 되고, 쉼표로 이은 조건은 모두 맞아야 합니다. 첫 조건 `cuda>=13.5`는 드라이버가 CUDA 13.5 이상을 지원해야 한다는 뜻입니다. 나머지는 GPU 브랜드와 드라이버 줄기(535, 580, 595, 610, 615)를 함께 보는 조건입니다. `gpu-01`의 575는 어느 쪽에도 들지 않습니다.

## 이미지에는 드라이버의 절반이 없습니다

CUDA 툴킷으로 앱을 빌드하면 CUDA 런타임(`libcudart`)과 cuBLAS 같은 라이브러리가 앱과 함께 이미지에 들어갑니다. 런타임은 GPU를 직접 다루지 않고 사용자 공간 드라이버인 `libcuda.so`를 부릅니다. `libcuda.so`는 커널 모듈과 함께 드라이버 패키지에 들어 있습니다.

```layers
title: CUDA 앱이 GPU에 닿기까지
layers:
  - t: 앱
    d: 모델 서버 코드
    items: [이미지]
  - t: CUDA 런타임
    d: libcudart, cuBLAS 같은 라이브러리
    items: [이미지]
    tone: blue
  - t: CUDA 드라이버
    d: "libcuda.so. Toolkit이 노드에서 가져옵니다"
    items: [노드]
    tone: orange
  - t: 커널 모듈
    d: nvidia.ko. 노드에 하나만 올라갑니다
    items: [노드]
    tone: ink
  - t: GPU
```

[커널 모듈](/posts/kernel-module/)은 노드에 한 판만 올라가므로 한 노드의 컨테이너는 모두 같은 드라이버를 씁니다. NVIDIA Container Toolkit은 컨테이너를 만들 때 노드에서 드라이버 판 번호가 붙은 라이브러리와 `/dev/nvidia*` 장치 파일을 넣어 줍니다.

`NVIDIA_REQUIRE_CUDA`는 legacy 모드의 `nvidia-container-cli`가 검사합니다. Docker에서 `--gpus`로 띄우면 이 모드라서, 조건이 맞지 않으면 컨테이너가 시작되지 않습니다. 오류는 `unsatisfied condition: cuda>=13.5, please update your driver to a newer version, or use an earlier cuda container`입니다.

Toolkit 1.18.0부터 `nvidia` 런타임의 기본 모드는 Jetson이 아니면 jit-cdi입니다. v1.20.3 소스에서 CDI와 jit-cdi 모드는 이 검사를 하지 않습니다. 그래서 쿠버네티스 노드에서는 컨테이너가 뜬 뒤 앱이 CUDA를 처음 부를 때 실패할 수 있습니다. 앱이 내는 오류의 뜻은 [CUDA 런타임 API 문서](https://docs.nvidia.com/cuda/cuda-runtime-api/group__CUDART__TYPES.html)에 있습니다.

| 오류 | 뜻 |
| --- | --- |
| `cudaErrorInitializationError` (3) | 드라이버와 런타임을 초기화하지 못함 |
| `cudaErrorInsufficientDriver` (35) | CUDA 드라이버가 CUDA 런타임보다 오래됨 |
| `cudaErrorCallRequiresNewerDriver` (36) | 이 API 호출에는 더 새 드라이버가 필요함 |
| `cudaErrorUnsupportedPtxVersion` (222) | 드라이버의 PTX JIT보다 새 컴파일러로 PTX를 만듦 |
| `cudaErrorSystemDriverMismatch` (803) | 커널 쪽 드라이버와 CUDA 드라이버의 판이 맞지 않음 |
| `cudaErrorCompatNotSupportedOnDevice` (804) | 이 GPU는 상위 호환 구성을 지원하지 않음 |

호환성 안내의 최소 드라이버 미달 예는 3입니다. 35는 노드의 `libcuda.so`를 그대로 쓸 때, 803은 맞지 않는 커널 드라이버 위에 호환 라이브러리를 올렸을 때 나옵니다.

## 판이 달라도 되는 경우는 세 가지입니다

줄기가 다른 데이터센터 GPU 노드 세 곳에 13.5 이미지를 놓습니다. 판정은 [CUDA 호환성 안내](https://docs.nvidia.com/deploy/cuda-compatibility/why-cuda-compatibility.html)와 [상위 호환 표](https://docs.nvidia.com/deploy/cuda-compatibility/forward-compatibility.html)를 따릅니다.

```compare
title: CUDA 13.5 이미지를 데이터센터 GPU 노드에 놓으면
panels:
  - t: 드라이버 575
    tone: red
    sub: 지원하는 CUDA 12.9
    steps:
      - { t: 소수 버전 호환, d: 13.x의 최소 580보다 낮습니다, tone: red }
      - { t: 상위 호환, d: cuda-compat-13-5 표에 575가 없습니다, tone: red }
  - t: 드라이버 580
    tone: orange
    sub: 지원하는 CUDA 13.0
    steps:
      - { t: 소수 버전 호환, d: SASS가 있으면 돕니다. PTX JIT는 안 됩니다, tone: orange }
      - { t: 상위 호환, d: cuda-compat-13-5를 쓰면 13.5 기능까지, tone: green }
  - t: 드라이버 620
    tone: green
    sub: 지원하는 CUDA 13.5
    steps:
      - { t: 하위 호환, d: 드라이버가 같거나 새로우면 조건 없음, tone: green }
foot: "상위 호환은 데이터센터 GPU, 일부 RTX, Jetson에서만 됩니다."
```

첫째는 하위 호환입니다. 드라이버가 런타임보다 새로우면 조건 없이 돕니다.

둘째는 CUDA 11부터 기본인 소수 버전 호환(minor version compatibility)입니다. 드라이버가 같은 주 버전의 최소 판 이상이면 됩니다. 최소 판은 13.x가 580, 12.x가 525, 11.x가 450입니다. 제약은 세 가지입니다. 앱을 빌드할 때 `nvcc -arch=sm_xx`처럼 GPU 아키텍처를 지정해 그 GPU가 바로 실행하는 기계어(SASS)를 넣어야 합니다. GPU 중간 코드인 PTX를 실행할 때 컴파일(JIT)하는 앱은 낮은 드라이버에서 돌지 않습니다. 드라이버까지 바뀌어야 하는 새 기능은 오류 36을 냅니다.

셋째는 상위 호환(forward compatibility)입니다. `cuda-compat-13-5` 패키지에는 드라이버 620으로 만든 `libcuda.so` 같은 사용자 공간 라이브러리가 들어 있습니다. 이것을 낮은 판의 커널 모듈 위에서 씁니다. 대상은 데이터센터 GPU, 일부 NGC Server Ready RTX, Jetson뿐입니다. 커널 드라이버도 표에 있는 줄기여야 하는데, `cuda-compat-13-5`는 앞에서 본 535, 580, 595, 610, 615입니다.

공식 CUDA 13.5.1 base 이미지는 저장소에 이 패키지가 있으면 설치합니다. Toolkit v1.20.3의 CDI 모드는 `enable-cuda-compat` 훅으로 `/usr/local/cuda/compat`의 `libcuda.so`를 봅니다. 노드 드라이버보다 새 판이고 라이브러리에 적힌 지원 줄기에 노드 드라이버가 들면 그 폴더를 동적 링커 설정에 더합니다.

> [!WARNING]
> 상위 호환을 지원하지 않는 GPU에서 호환 라이브러리를 쓰면 오류 804가 납니다. 노드의 드라이버 줄기가 표에 없을 때도 이 경로로 해결할 수 없습니다. 이때는 드라이버를 올립니다.

## 드라이버는 노드를 비우고 한 대씩 올립니다

`gpu-01`은 575 줄기라서 드라이버를 580 이상으로 올려야 합니다. 커널 모듈을 바꾸려면 GPU를 쓰는 프로세스가 모두 끝나야 하니 파드부터 내보냅니다.

내 PC에서 `kubectl`이 운영 클러스터를 가리키는지 확인하고 `gpu-01`부터 비웁니다. 출력은 [kubectl v0.38.0 drain 소스](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/cmd/drain/drain.go#L496-L508)의 형식을 따른 예시입니다.

```console
$ kubectl config current-context
prod
$ kubectl cordon gpu-01
node/gpu-01 cordoned
$ kubectl drain gpu-01 --ignore-daemonsets
node/gpu-01 already cordoned
...
node/gpu-01 drained
```

`emptyDir`을 쓰는 파드가 있으면 drain이 멈춥니다. `--delete-emptydir-data`는 그 임시 데이터를 지우니 먼저 확인합니다.

드라이버는 그 노드에 설치한 방식(배포판 패키지, GPU Operator)대로 올립니다. 필요하면 노드를 재부팅하고 `gpu-01`에서 다시 확인합니다. 아래는 CUDA 호환성 안내에 나온 출력입니다.

```console
$ nvidia-smi
+-----------------------------------------------------------------------------+
| NVIDIA-SMI 580.65.06    Driver Version: 580.65.06    CUDA Version: 13.0     |
...
```

`Driver Version`이 580으로 바뀌었습니다. 이제 데이터센터 GPU에서는 `NVIDIA_REQUIRE_CUDA`의 580 줄기 조건이 맞고, 이미지의 `cuda-compat-13-5`도 쓸 수 있습니다. 내 PC에서 노드를 다시 엽니다.

```console
$ kubectl uncordon gpu-01
node/gpu-01 uncordoned
```

기존 12.9 이미지도 하위 호환으로 돕니다. 이 노드에 다시 뜬 파드의 `RESTARTS`가 늘지 않으면 다음 노드로 넘어갑니다. 문제가 생기면 그 노드를 cordon한 채로 두고 이전 드라이버로 되돌립니다.
