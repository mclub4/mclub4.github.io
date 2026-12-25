---
title: "0/3 nodes are available, 어느 노드를 고쳐야 할까"
description: "FailedScheduling에 taint와 CPU 부족이 함께 뜰 때, 어느 노드에 자리를 만들어야 파드가 뜨는지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "0/3은 노드 세 대 중 이 파드를 배치할 수 있는 노드가 한 대도 없다는 뜻입니다."
  - "2 Insufficient cpu의 2는 새 파드의 CPU 요청량을 감당하지 못한 노드 수입니다."
  - "관리 노드를 따로 둔다면 다른 필수 조건을 만족하는 워커 한 대에 요청량만큼 자리를 만듭니다."
tags: [스케줄러, FailedScheduling, Pending, taint, requests, preemption]
needs: [requests-limits, pod-status]
next: [hpa-algorithm, priority-preemption, hostport-rollout, spread-pods]
sources:
  - { t: "쿠버네티스 v1.38.0 소스, 배치 실패 사유별로 노드 수 세기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/types.go#L1434-L1510" }
  - { t: "쿠버네티스 스케줄러의 Filter와 Score 단계", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/" }
  - { t: "kubectl v1.38.0 시험 코드, 노드별 CPU 요청량 출력", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe_test.go#L6551-L6704" }
  - { t: "쿠버네티스 v1.38.0 소스, LeastAllocated 점수 계산", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/noderesources/least_allocated.go" }
  - { t: "쿠버네티스 파드 우선순위와 선점", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/" }
---

웹 서버를 하나 더 띄우려고 했는데 새 파드만 대기 상태(`Pending`)에서 멈췄습니다. 파드를 실행할 컴퓨터를 노드라고 합니다. 노드 세 대는 모두 `Ready`로 나오는데, 왜 파드를 올릴 곳이 없을까요?

## 0/3 뒤에 이유가 두 가지 나옵니다

현재 네임스페이스에 있는 파드 이름을 `web`이라고 해 봅니다. 내 PC에서 클러스터에 연결한 `kubectl`로 [파드 상태](/posts/pod-status/)를 봅니다. 쿠버네티스 v1.38.0 소스의 출력 형식을 따른 예시로, 메시지 중간에서 줄을 바꿨습니다.

```console
$ kubectl describe pod web
...
Node:  <none>
...
Events:
...
  Warning  FailedScheduling  ...  default-scheduler  0/3 nodes are available:
  1 node(s) had untolerated taint(s), 2 Insufficient cpu. ...
```

`Ready`는 노드가 정상이라는 뜻입니다. 이 파드의 조건까지 맞는지 살펴서 노드를 고르는 프로그램이 스케줄러입니다. `Node`에 이름이 없으면 맨 아래 `Events`에서 스케줄러가 남긴 `FailedScheduling`을 찾습니다.

| 메시지 | 읽는 법 |
| --- | --- |
| `0/3 nodes are available` | 이번에는 세 대 중 어디에도 이 파드를 배치할 수 없습니다. |
| `1 node(s) had untolerated taint(s)` | 한 대에는 이 파드의 배치를 막는 표시가 있습니다. |
| `2 Insufficient cpu` | 두 대는 각각 새 파드가 요청한 만큼 CPU를 내줄 수 없습니다. |

`2 Insufficient cpu`의 `2`는 **노드 수**입니다. 몇 코어가 부족한지는 나오지 않습니다.

필수 조건에 맞지 않는 노드를 거르는 단계가 Filter입니다. 스케줄러는 조건별로 검사하는 플러그인을 차례로 실행합니다. 자원 검사 플러그인 `NodeResourcesFit`은 CPU와 메모리가 모두 부족하면 두 사유를 함께 돌려줍니다. 이때는 한 노드가 양쪽에 한 번씩 잡힙니다.

Filter 플러그인 하나가 노드를 제외하면 스케줄러는 그 노드에 대해 나머지 Filter 플러그인을 실행하지 않습니다. 위 예에서는 배치를 막는 표시 때문에 노드 한 대가 제외됐습니다. 이 메시지만으로는 그 노드에 CPU가 충분한지 알 수 없습니다.

## 세 대 중 어디에 자리를 만들까

노드에서 파드 배치를 제한하는 표시가 taint입니다. 어떤 taint를 허용할지 파드에 적는 설정이 toleration입니다.

쿠버네티스 1.35부터는 위 메시지에 taint의 키와 값이 빠집니다. 내 PC에서 노드와 파드 설정을 함께 확인합니다.

```bash
kubectl describe nodes
kubectl get pod web -o yaml
```

첫 명령의 출력에서 노드별 `Name`과 `Taints`를 봅니다. 두 번째 명령으로 파드의 `spec.tolerations`를 확인합니다. `NoSchedule`이나 `NoExecute` taint와 맞는 항목이 없으면 그 노드에는 배치할 수 없습니다. 여기서는 관리 전용 노드에만 이런 taint가 있습니다. 나머지 두 대는 웹 서버를 돌릴 워커입니다.

```compare
title: 웹 파드 한 개를 더 놓으려면
panels:
  - t: 관리 노드
    tone: orange
    sub: NoSchedule에 맞는 toleration 없음
    steps:
      - CPU 확보 | 다른 파드가 끝나도
      - 배치 불가 | taint가 그대로 남습니다
  - t: 워커 두 대
    tone: green
    sub: 다른 필수 조건은 모두 충족
    steps:
      - CPU 확보 | 한 대에서 요청량만큼 비우면
      - 배치 가능 | 그 워커에 웹 파드를 놓을 수 있습니다
```

웹 서버를 워커에서만 돌릴 계획이라면 관리 노드의 taint는 그대로 둡니다. toleration만으로는 실행할 노드를 지정할 수 없습니다.

## 워커 두 대의 CPU를 합치면 충분한데요?

파드 하나는 통째로 한 노드에 올라갑니다. `web`의 [CPU 요청량](/posts/requests-limits/)은 4코어라고 해 봅니다. 여기서는 컨테이너 하나가 요청한 양이 전부입니다. 앞서 조회한 파드 설정에서 `spec.containers` 아래의 `resources.requests.cpu`를 봅니다.

이제 `kubectl describe nodes` 출력에서 워커별 CPU를 찾습니다. `kubectl` 시험 두 건에서 CPU 값만 가져와 워커 두 대에 대입한 예시입니다.

```text
Name:  worker-01
...
Allocatable:
  cpu:  4
...
Allocated resources:
...
  Resource           Requests     Limits
  --------           --------     ------
  cpu                1 (25%)      2 (50%)
...
Name:  worker-02
...
Allocatable:
  cpu:  4
...
Allocated resources:
...
  Resource           Requests     Limits
  --------           --------     ------
  cpu                2 (50%)      2 (50%)
...
```

파드에 줄 수 있는 CPU(`Allocatable`의 `cpu`)에서 기존 파드의 요청량을 뺍니다. 요청량은 `Allocated resources`의 CPU `Requests`에 나옵니다. 표의 단위는 코어입니다.

| 워커 | 남은 CPU | 새 파드 요청량 | 부족한 CPU |
| --- | --- | --- | --- |
| `worker-01` | 4 − 1 = 3 | 4 | 4 − 3 = 1 |
| `worker-02` | 4 − 2 = 2 | 4 | 4 − 2 = 2 |

두 워커에 3 + 2 = 5코어가 남아도 한 대에 4코어가 필요합니다. **`worker-01`에서 1코어**만 더 확보하면 됩니다.

같은 화면의 `Non-terminated Pods` 표에서 파드별 요청량을 봅니다. `worker-01`에서 1코어를 요청한 작업이 곧 끝난다면 기다려도 됩니다. 다른 파드가 먼저 자리를 차지하지 않으면 3 + 1 = 4코어가 남습니다.

작업이 끝난 뒤 내 PC에서 같은 명령으로 배치를 확인합니다. `kubectl` 소스의 출력 형식을 따른 예시입니다.

```console
$ kubectl describe pod web
...
Node:  worker-01/192.0.2.1
...
```

`<none>`이던 `Node` 칸에 `worker-01`이 보입니다. 배치는 끝났고 웹 서버의 실행 여부는 따로 확인해야 합니다.

요청량이 `Allocatable`보다 크면 빈 워커에도 들어가지 않습니다. 이때는 요청량의 단위와 워커 크기를 확인합니다.

## 점수는 언제 매길까요?

앞에서는 후보가 `worker-01` 하나라 점수를 비교할 필요가 없었습니다. Filter를 통과한 후보가 여럿이면 점수를 매기는 단계인 Score로 넘어갑니다. CPU가 충분하고 taint가 없어도 아래 조건에 걸리면 점수 비교에서 빠집니다.

| 파드가 요구하는 조건 | 확인할 곳 |
| --- | --- |
| 특정 라벨 필요 | 노드의 `Labels`와 파드의 `nodeSelector`, `nodeAffinity` 필수 조건을 대조합니다. |
| 노드의 포트를 직접 사용 | 기존 파드와 `hostPort`가 겹치면 주소와 프로토콜도 확인합니다. |
| 특정 영역의 볼륨 사용 | 워커가 볼륨을 연결할 수 있는 영역에 있는지 봅니다. |

웹 파드를 노드별로 고르게 나누는 규칙(topology spread)을 예로 들어 봅니다. `whenUnsatisfiable: ScheduleAnyway`라면 웹 파드가 적은 노드를 선호하되 다른 노드도 허용합니다.

웹 파드가 적은 노드가 꼭 뽑히지는 않습니다. `NodeResourcesFit`도 점수를 매깁니다. 기본 방식인 `LeastAllocated`는 새 파드의 요청량까지 더한 뒤 **할당 가능량 중 몇 퍼센트가 남는지** 봅니다. CPU와 메모리의 점수를 같은 비중으로 반영합니다.

크기가 다른 두 워커에 새 파드를 배치할 때 남는 메모리 비율은 같다고 해 봅니다. CPU는 한쪽에 8코어 중 4코어(50%), 다른 쪽에 16코어 중 6코어(37.5%)가 남습니다. `LeastAllocated` 점수는 4코어가 남은 쪽이 더 높습니다.

> [!NOTE]
> CPU와 메모리의 할당 비율이 얼마나 비슷한지 따지는 균형 점수도 있습니다. 1.35에서는 배치 후의 균형만 봤습니다. [1.36부터는](https://github.com/kubernetes/kubernetes/blob/v1.36.0/pkg/scheduler/framework/plugins/noderesources/balanced_allocation.go) 배치 전보다 균형이 얼마나 나아지는지 봅니다.

스케줄러는 항목마다 가중치를 곱해 더한 뒤 총점이 가장 높은 노드를 고릅니다.

## 후보가 없으면 다른 파드를 내보낼까요?

선점은 우선순위가 높은 파드를 배치하려고 우선순위가 낮은 파드를 내보내는 일입니다. 처음에 생략한 `FailedScheduling` 메시지 뒷부분을 봅니다. 쿠버네티스 v1.38.0의 [선점 처리 코드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/defaultpreemption/default_preemption.go#L354)에 맞춰 줄을 나눈 예시입니다.

```text
... preemption: 0/3 nodes are available:
1 Preemption is not helpful for scheduling,
2 No preemption victims found for incoming pod.
```

관리 노드에서는 다른 파드를 모두 내보내도 taint가 남습니다. 워커 두 대에서는 선점할 수 있는 파드를 찾지 못했습니다. 이 경우에는 선점으로 `worker-01`에 필요한 1코어를 확보할 수 없습니다.
