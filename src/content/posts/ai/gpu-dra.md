---
title: "파드가 GPU를 개수 대신 조건으로 고를 수 있을까"
description: "장치 플러그인의 GPU 개수로는 메모리 크기와 PCIe 위치를 고를 수 없습니다. DRA의 객체 네 가지와 스케줄러가 장치를 고르는 시점을 쿠버네티스 1.38 기준으로 봅니다."
category: ai
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "장치 플러그인은 nvidia.com/gpu 같은 확장 자원을 정수 개수로만 알립니다. DRA에서는 드라이버가 GPU마다 속성과 용량을 ResourceSlice에 올리고, 파드는 ResourceClaim에 CEL 식과 제약으로 조건을 적습니다."
  - "스케줄러는 노드를 거르는 단계에서 조건에 맞는 장치까지 고르고, 바인딩 직전에 ResourceClaim의 status.allocation에 결과를 씁니다."
  - "핵심 API(resource.k8s.io/v1)는 1.34에 정식이 됐습니다. 1.38에서 선점 같은 기능은 아직 알파이고, 한 노드에서 같은 확장 자원은 장치 플러그인과 DRA 중 한쪽만 제공합니다."
tags: [DRA, ResourceClaim, ResourceSlice, GPU, 쿠버네티스, CEL]
needs: [gpu-sharing, scheduler-filter-score, cuda-driver-compat]
next: [llm-serving, tensor-parallel]
sources:
  - { t: "쿠버네티스 문서: DRA API 객체", u: "https://kubernetes.io/docs/concepts/resource-management/dynamic-resource-allocation/dra-api/" }
  - { t: "쿠버네티스 문서: DRA가 장치를 할당하는 순서", u: "https://kubernetes.io/docs/concepts/resource-management/dynamic-resource-allocation/how-dra-works/" }
  - { t: "쿠버네티스 v1.38.0 소스: DRA 기능 게이트 단계", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/features/kube_features.go" }
  - { t: "쿠버네티스 v1.38.0 소스: 스케줄러의 DynamicResources 플러그인", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/dynamicresources/dynamicresources.go" }
  - { t: "NVIDIA GPU용 DRA 드라이버 v25.12.0 소스: GPU 속성", u: "https://github.com/kubernetes-sigs/dra-driver-nvidia-gpu/blob/v25.12.0/cmd/gpu-kubelet-plugin/partitions.go#L33-L66" }
---

한 클러스터에 A100 40GB 노드와 H100 80GB 노드가 섞여 있습니다. 새 추론 파드에는 메모리가 70GiB 이상인 GPU 두 장이 필요합니다. 두 장 사이의 복사가 빠르도록 같은 PCIe 루트 아래에 있어야 합니다. 그런데 파드에 적을 수 있는 것은 `nvidia.com/gpu: 2`뿐이라서 40GB 노드에 배치되기도 합니다.

## 장치 플러그인이 알리는 것은 개수뿐입니다

[GPU 공유 글](/posts/gpu-sharing/)에서 본 것처럼 NVIDIA 장치 플러그인은 노드에 `nvidia.com/gpu: 8` 같은 확장 자원을 등록합니다. 확장 자원은 정수 개수만 가집니다. 스케줄러는 [Filter 단계](/posts/scheduler-filter-score/)에서 남은 개수가 요청한 개수 이상인지만 봅니다.

노드 라벨과 `nodeSelector`로 H100 노드를 고를 수는 있습니다. 하지만 노드 안의 여덟 장 가운데 어느 두 장을 줄지는 kubelet과 장치 플러그인이 정합니다. 파드에는 메모리 크기나 PCIe 위치를 적을 자리가 없습니다.

## DRA는 GPU마다 속성을 API에 올립니다

DRA(Dynamic Resource Allocation)는 장치를 쿠버네티스 API 객체로 다루는 방식입니다. 핵심 API는 1.34에 정식(GA)이 됐고, `resource.k8s.io/v1` 그룹에 네 가지 객체가 있습니다. 장치를 관리하는 프로그램을 DRA 드라이버라고 합니다. GPU라면 노드마다 뜨는 NVIDIA의 kubelet 플러그인이 드라이버입니다.

| 객체 | 만드는 쪽 | 담는 것 |
| --- | --- | --- |
| ResourceSlice | DRA 드라이버 | 장치 이름, 속성, 용량, 장치를 쓸 수 있는 노드 |
| DeviceClass | 드라이버 설치 차트나 관리자 | 장치 종류를 고르는 CEL 식 |
| ResourceClaimTemplate | 사용자 | 파드마다 만들 ResourceClaim의 틀 |
| ResourceClaim | 사용자, 또는 템플릿을 본 컨트롤러 | 요청한 장치 수와 조건, 할당 결과 |

여기서는 시험용 클러스터가 쿠버네티스 1.38이고, [NVIDIA GPU용 DRA 드라이버](https://github.com/kubernetes-sigs/dra-driver-nvidia-gpu/releases/tag/v25.12.0) v25.12.0이 GPU 할당을 켠 채 설치됐다고 가정합니다. 이 판의 릴리스 노트는 GPU 할당을 정식(GA)이라 하지만 README는 아직 공식 지원이 아니고 기본값이 꺼짐이라고 적습니다. 실제 차트는 기본값이 켜짐이고, `gpuResourcesEnabledOverride=true`도 줘야 설치됩니다. 이 드라이버는 노드 이름을 풀(pool) 이름으로 쓰고, GPU마다 `gpu-0`, `gpu-1` 같은 이름을 붙입니다.

H100 노드 `gpu-01`의 ResourceSlice는 내 PC에서 아래 명령으로 봅니다.

```bash
kubectl get resourceslices --field-selector spec.nodeName=gpu-01 -o yaml
```

아래는 출력이 아니라 v25.12.0 소스의 필드 이름만 옮긴 발췌입니다. 노드마다 다른 값은 `...`로 두었습니다.

```yaml
spec:
  driver: gpu.nvidia.com
  nodeName: gpu-01
  pool: { name: gpu-01, ... }
  devices:
  - name: gpu-0
    attributes:
      type: { string: gpu }
      productName: { string: ... }
      architecture: { string: ... }
      cudaComputeCapability: { version: ... }
      driverVersion: { version: ... }
      resource.kubernetes.io/pcieRoot: { string: ... }
    capacity:
      memory: { value: ... }
```

접두사 없는 속성은 드라이버 이름 `gpu.nvidia.com` 아래에 묶입니다. `resource.kubernetes.io/pcieRoot`는 쿠버네티스가 정한 표준 속성입니다. 값은 `pci<도메인>:<버스>` 꼴이고, 값이 같은 장치는 같은 PCIe 루트 컴플렉스에 붙어 있습니다. `memory`는 GPU 메모리 바이트 수입니다.

## 조건은 CEL 식과 제약으로 적습니다

CEL(Common Expression Language)은 쿠버네티스가 정책과 검증에 쓰는 짧은 식 언어입니다. 선택식 안에서 `device.attributes`와 `device.capacity`로 장치의 속성과 용량을 읽습니다. 용량은 Quantity 값이라서 `compareTo(quantity('70Gi'))`로 비교합니다.

내 PC에서 빈 작업 폴더를 만들고, 실습용 네임스페이스를 만듭니다. 같은 이름의 네임스페이스가 이미 있으면 `create`가 `AlreadyExists` 오류를 내고 멈추니 거기서 그만둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl create namespace dra-demo
```

같은 폴더에 아래 내용을 `gpu-pair.yaml`로 저장합니다. 요청 `gpus`는 `gpu.nvidia.com` 장치 두 장을 원합니다. `selectors`는 장치 한 장씩 보고, `constraints`의 `matchAttribute`는 고른 두 장의 `pcieRoot` 값이 같아야 한다는 조건입니다.

```yaml
apiVersion: resource.k8s.io/v1
kind: ResourceClaimTemplate
metadata:
  name: gpu-pair
  namespace: dra-demo
spec:
  spec:
    devices:
      requests:
      - name: gpus
        exactly:
          deviceClassName: gpu.nvidia.com
          allocationMode: ExactCount
          count: 2
          selectors:
          - cel:
              expression: |-
                device.capacity['gpu.nvidia.com'].memory
                  .compareTo(quantity('70Gi')) >= 0
      constraints:
      - requests: [gpus]
        matchAttribute: resource.kubernetes.io/pcieRoot
---
apiVersion: v1
kind: Pod
metadata:
  name: llm-0
  namespace: dra-demo
spec:
  restartPolicy: Never
  resourceClaims:
  - name: gpus
    resourceClaimTemplateName: gpu-pair
  containers:
  - name: check
    image: nvidia/cuda:13.5.1-base-ubuntu24.04
    command: ["sleep", "600"]
    resources:
      claims:
      - name: gpus
```

40GB GPU는 `memory`가 70Gi보다 작아 선택식에서 빠집니다. 드라이버가 `pcieRoot`를 읽지 못한 GPU는 이 속성이 없어서 제약을 통과하지 못합니다.

내 PC의 같은 폴더에서 적용합니다. 이어서 컨트롤러가 템플릿으로 만든 ResourceClaim을 봅니다. 출력은 [쿠버네티스 DRA 튜토리얼](https://kubernetes.io/docs/tutorials/cluster-management/install-use-dra/)의 형식을 따른 예시입니다. 클레임 이름은 `<파드>-<클레임>-` 뒤에 무작위 다섯 글자가 붙습니다.

```console
$ kubectl apply -f gpu-pair.yaml
resourceclaimtemplate.resource.k8s.io/gpu-pair created
pod/llm-0 created
$ kubectl get resourceclaims -n dra-demo
NAME               STATE                AGE
llm-0-gpus-x7k2p   allocated,reserved   ...
```

`allocated`는 장치가 정해졌다는 뜻이고 `reserved`는 이 파드가 그 장치를 쓰기로 예약됐다는 뜻입니다. 같은 PC에서 할당 결과를 봅니다. 튜토리얼의 `status` 형식에 이 글의 이름을 넣은 예시입니다.

```console
$ kubectl get resourceclaim llm-0-gpus-x7k2p -n dra-demo -o yaml
...
status:
  allocation:
    devices:
      results:
      - device: gpu-0
        driver: gpu.nvidia.com
        pool: gpu-01
        request: gpus
      - device: gpu-1
        driver: gpu.nvidia.com
        pool: gpu-01
        request: gpus
    nodeSelector:
      ...
  reservedFor:
  - name: llm-0
    resource: pods
    ...
```

## 스케줄러는 노드를 거를 때 장치까지 고릅니다

파드가 만들어지면 `resourceclaim-controller`가 템플릿으로 ResourceClaim을 만듭니다. 스케줄러의 DynamicResources 플러그인은 Filter 단계에서 노드마다 ResourceSlice를 보고 조건에 맞는 장치 조합을 찾습니다. 풀과 ResourceSlice 이름의 사전 순서로 보면서 처음 맞는 장치를 고릅니다.

```seq
title: 템플릿에서 장치가 컨테이너에 닿기까지
actors: [컨트롤러, 스케줄러, API 서버, 노드]
msgs:
  - { from: 컨트롤러, to: API 서버, t: ResourceClaim 생성, d: 템플릿을 복사합니다 }
  - { note: "Filter: 노드마다 장치 조합 찾기", at: 스케줄러, tone: blue }
  - { note: "Reserve: 노드 하나와 장치를 정함", at: 스케줄러 }
  - { from: 스케줄러, to: API 서버, t: "PreBind: 할당 결과 기록", d: "status.allocation, reservedFor", tone: green }
  - { from: 스케줄러, to: API 서버, t: 파드를 노드에 바인딩 }
  - { from: API 서버, to: 노드, t: 파드 배정을 알림, dash: true }
  - { note: kubelet이 gRPC로 드라이버에 장치 준비 요청, at: 노드, tone: green }
```

할당 결과는 바인딩 직전의 PreBind에서야 API에 기록됩니다. 어느 노드에서도 장치를 고르지 못하면 Filter가 노드마다 `cannot allocate all claims`를 남깁니다. 이 문구는 파드의 FailedScheduling 이벤트에 노드 수와 함께 나옵니다.

GPU가 모자랄 때를 대비해 요청에 `exactly` 대신 `firstAvailable`로 하위 요청을 차례로 적을 수 있습니다. 스케줄러는 할당할 수 있는 첫 하위 요청을 고릅니다. 노드가 여럿 맞으면 앞쪽 하위 요청을 채울 수 있는 노드가 점수를 더 받습니다.

## 1.38에서 어디까지 정식일까

아래 단계는 [v1.38.0 소스의 기능 게이트](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/features/kube_features.go) 기준입니다. 핵심 DRA 게이트는 1.35에 기본값이 잠겼고 1.38 소스에서는 빠졌습니다. kubernetes.io 문서의 "Stable since v1.35"는 이 잠긴 시점을 가리킵니다.

| 기능 | 하는 일 | 1.38 단계 |
| --- | --- | --- |
| 핵심 DRA | ResourceSlice, DeviceClass, ResourceClaim, 템플릿 | 정식(1.34부터) |
| `firstAvailable` | 하위 요청을 순서대로 시도 | 정식(1.36부터) |
| `adminAccess` | 사용 중인 장치를 관리 목적으로 함께 할당 | 정식(1.36부터) |
| `extendedResourceName` | 확장 자원 요청을 DRA 장치로 채움 | 정식(1.37부터) |
| 장치 taint | 장치에 taint를 붙이고 toleration으로 허용 | 정식(1.37부터) |
| 나눠 쓰는 장치 | GPU 파티션 같은 논리 장치를 알림 | 정식(1.38부터) |
| 용량 나눠 쓰기 | 한 장치를 여러 클레임이 용량만큼 씀 | 정식(1.38부터) |
| 바인딩 조건 | 외부에 붙은 장치가 준비될 때까지 바인딩을 미룸 | 정식(1.38부터) |
| 목록형 속성 | 속성 값으로 목록을 씀 | 베타(1.38), 기본 켜짐 |
| 워크로드 클레임 | PodGroup 단위로 클레임 하나를 공유 | 베타(1.37), 기본 꺼짐 |
| DRA 선점 | DRA 장치를 위해 낮은 우선순위 파드를 밀어냄 | 알파(1.38) |
| 확장 자원 용량 | 확장 자원 한 개가 쓸 용량을 DeviceClass에 지정 | 알파(1.38) |

기본 설정에서는 우선순위가 높은 파드도 DRA 장치를 쓰는 파드를 밀어내지 못합니다. 장치가 풀릴 때까지 Pending으로 남습니다.

## 장치 플러그인과 한 클러스터에 둘 때

DeviceClass에 `extendedResourceName: nvidia.com/gpu`를 적으면 기존 방식대로 `nvidia.com/gpu: 2`를 요청한 파드도 DRA 장치를 받을 수 있습니다. 쿠버네티스 문서에 따르면 한 노드에서 같은 확장 자원은 장치 플러그인과 DRA 중 한쪽만 제공합니다. 장치 플러그인이 그 자원을 알리는 노드에서는 스케줄러가 장치 플러그인을 씁니다.

DRA 드라이버 v25.12.0의 Helm 차트는 `resource.k8s.io/v1` 클러스터에서 이 이름을 붙입니다. GPU Operator 26.7이 관리하는 DeviceClass에는 붙지 않습니다. 내 PC에서 직접 확인합니다. 아래는 v25.12.0 차트의 템플릿 값을 따른 예시이고, 이름이 없으면 빈 줄이 나옵니다.

```console
$ kubectl get deviceclass gpu.nvidia.com -o jsonpath='{.spec.extendedResourceName}{"\n"}'
nvidia.com/gpu
```

> [!WARNING]
> 한 노드에서 장치 플러그인과 DRA 드라이버가 같은 GPU를 함께 알리게 두지 않습니다. DRA 드라이버 v25.12.0 차트의 [설치 검사](https://github.com/kubernetes-sigs/dra-driver-nvidia-gpu/blob/v25.12.0/deployments/helm/nvidia-dra-driver-gpu/templates/validation.yaml#L33-L43)는 두 구성 요소가 충돌할 수 있다며 같은 노드에 함께 두지 못하게 합니다. NVIDIA GPU Operator 26.3 문서도 DRA로 GPU를 할당할 때 `devicePlugin.enabled`를 `false`로 두라고 안내합니다.

실습이 끝나면 내 PC에서 네임스페이스와 작업 폴더를 지웁니다. 템플릿으로 만든 ResourceClaim은 파드와 함께 지워지고 GPU 두 장도 풀립니다. 출력은 kubectl의 형식을 따른 예시입니다.

```console
$ kubectl delete namespace dra-demo
namespace "dra-demo" deleted
$ kubectl get resourceclaims -n dra-demo
No resources found in dra-demo namespace.
$ cd && rm -r -- "$work"
```
