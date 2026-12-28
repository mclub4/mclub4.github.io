---
title: "노드 한 대가 꺼지면 남은 노드에 파드를 다시 띄울 수 있을까"
description: "스케줄러는 실제 사용량이 아니라 요청량으로 자리를 셉니다. kubectl describe node의 숫자로 노드 한 대를 잃었을 때 남는 자리를 계산합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "스케줄러는 파드를 배치할 때 노드의 할당 가능량(Allocatable)과 파드의 요청량(requests) 합계를 비교합니다. 실제 사용량은 이 계산에 쓰지 않습니다."
  - "꺼진 노드의 요청량에서 DaemonSet 파드의 요청량을 뺍니다. 남은 노드에 그만큼 여유가 있는지 CPU와 메모리를 따로 계산합니다. 전체 여유가 충분해도 각 파드가 요청한 자원은 한 노드에서 모두 확보해야 합니다."
  - "자리가 부족한 파드는 Pending 상태로 남습니다. 스케줄러는 우선순위가 높은 파드부터 처리합니다. 필요하면 우선순위가 더 낮은 파드를 선점해 자리를 확보할 수 있습니다."
tags: [쿠버네티스, requests, Allocatable, 용량 계획, Pending, DaemonSet]
needs: [requests-limits, capacity-loss]
next: [priority-preemption, spread-taints, vpa-requests]
sources:
  - { t: "쿠버네티스 문서, 요청량으로 파드를 배치하는 방식", u: "https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/" }
  - { t: "쿠버네티스 문서, 노드 자원 예약과 Allocatable", u: "https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/" }
  - { t: "kubectl v1.38.0 소스, describe node의 Allocated resources", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L4072-L4130" }
  - { t: "쿠버네티스 v1.38.0 소스, 요청량과 할당 가능량 비교", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/helper/resource_fit.go#L136-L180" }
  - { t: "쿠버네티스 문서, taint 기반 퇴거와 DaemonSet toleration", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/" }
---

노드 세 대 모두 CPU 사용률이 30% 안팎입니다. `worker-03`이 꺼지고 6분쯤 지나자 새 파드가 생깁니다. 남은 두 노드의 실제 사용량은 여전히 낮습니다. 그런데 일부 파드는 노드를 배정받지 못한 채 `Pending` 상태로 남습니다.

## 스케줄러는 요청량을 기준으로 파드를 배치합니다

[앞 글](/posts/capacity-loss/)에서는 실제 CPU 이용률로 남은 서버가 목표 응답 시간을 지킬 수 있는지 계산했습니다.

여기서는 남은 노드에 새 파드를 배치할 수 있는지 계산합니다. 배치할 노드를 정하는 스케줄러는 실제 사용량 대신 파드의 CPU와 메모리 [요청량](/posts/requests-limits/)을 봅니다.

먼저 내 PC에서 클러스터에 연결한 `kubectl`로 꺼질 수 있는 노드 하나를 봅니다. 다음은 kubectl v1.38.0 소스의 출력 형식에 맞춘 예시입니다. 메모리 한도는 요청량과 같게 설정했고 CPU 한도는 두지 않았습니다.

```console
$ kubectl describe node worker-03
...
Allocatable:
  cpu:                4
  ephemeral-storage:  ...
  memory:             16Gi
  pods:               110
...
Allocated resources:
  (Total limits may be over 100 percent, i.e., overcommitted.)
  Resource           Requests   Limits
  --------           --------   ------
  cpu                3 (75%)    0 (0%)
  memory             9Gi (56%)  9Gi (56%)
...
```

`Allocatable`은 파드에 할당할 수 있는 최대 자원량입니다. 노드 전체 자원(`Capacity`)에서 시스템과 kubelet의 예약분을 뺍니다. 메모리는 파드 퇴거 기준에 따라 남겨 둘 양도 뺍니다.

`kubectl`은 메모리 용량이 나누어떨어지는 가장 큰 단위로 값을 표시합니다. 이 예에서는 계산하기 쉽게 16GiB로 잡았으므로 `16Gi`로 표시됩니다. 실제 노드에서는 보통 `Ki`(KiB) 단위로 표시됩니다. 이 값을 1,024로 두 번 나누면 GiB가 됩니다.

`Allocated resources`의 `Requests`는 이 노드에서 아직 종료되지 않은 파드의 요청량 합계입니다. 괄호 안은 요청량이 `Allocatable`에서 차지하는 비율입니다. 9 ÷ 16은 56.25%이지만 소수점 아래를 버려 56%로 표시합니다. 계산에는 괄호 앞의 값을 씁니다.

## 다른 노드에 다시 띄울 파드의 요청량을 구합니다

같은 PC에서 `worker-03`에 있는 각 파드의 소유자 종류(`OWNER`)와 요청량을 확인합니다. 파드마다 컨테이너가 하나라 컨테이너와 파드의 요청량이 같습니다.

```bash
cols='NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].kind'
cols+=',CPU:.spec.containers[*].resources.requests.cpu'
cols+=',MEM:.spec.containers[*].resources.requests.memory'
kubectl get pods -A --field-selector spec.nodeName=worker-03 -o custom-columns="$cols"
```

아래는 `kubectl get`의 `custom-columns` 형식을 따른 예시입니다.

```text
NAME                     OWNER        CPU    MEM
api-6d9f7c5b8-k2xpq      ReplicaSet   1      4Gi
report-5b7c9d6f4-m8wzr   ReplicaSet   1      3Gi
web-7c4d8b9f6-p4qtn      ReplicaSet   500m   1Gi
cache-58f6d7c9b4-x7vjm   ReplicaSet   250m   512Mi
node-exporter-q9w4z      DaemonSet    150m   256Mi
log-agent-h6t2c          DaemonSet    100m   256Mi
```

여섯 파드의 요청량을 더하면 CPU 3,000m, 메모리 9GiB입니다. 앞서 `Allocated resources`에서 확인한 값과 같습니다.

`OWNER`가 DaemonSet인 파드는 다른 노드에 다시 띄우지 않습니다. DaemonSet은 노드마다 파드를 하나씩 띄웁니다. 남은 노드에는 이미 해당 파드가 떠 있고, 그 요청량도 각 노드의 합계에 들어 있습니다.

전체 요청량에서 DaemonSet 파드 두 개의 요청량을 빼면 CPU 2,750m, 메모리 8,704MiB(8.5GiB)가 필요합니다.

## 남은 두 노드에 여유가 얼마나 있을까

내 PC에서 `kubectl describe node`로 `worker-01`과 `worker-02`도 확인합니다. 두 노드의 `Allocatable`은 `worker-03`과 같습니다. 노드별로 `Allocatable`에서 `Requests`를 빼면 새 파드에 할당할 수 있는 양이 나옵니다.

| 노드 | CPU Requests | 남은 CPU | 메모리 Requests | 남은 메모리 |
| --- | --- | --- | --- | --- |
| `worker-01` | 2500m (62%) | 1,500m | 12Gi (75%) | 4GiB |
| `worker-02` | 2 (50%) | 2,000m | 13Gi (81%) | 3GiB |

두 노드에 남은 CPU는 1,500 + 2,000 = 3,500m입니다. 요청량이 2,750m이므로 CPU는 충분합니다. 반면 메모리는 4 + 3 = 7GiB만 남습니다. 필요한 8.5GiB보다 1.5GiB 부족합니다.

```bars
title: worker-03의 파드를 옮길 때 메모리
desc: DaemonSet 파드 몫을 뺀 요청량과 남은 두 노드의 빈자리입니다.
rows:
  - { t: 옮겨 갈 요청량, v: 8704, label: 8.5GiB, tone: red }
  - { t: 남은 빈자리, v: 7168, label: 7GiB, tone: green }
foot: 사용률이 낮아도 요청량이 차 있으면 자리가 없습니다.
```

노드마다 할당 가능량과 DaemonSet 파드의 요청량이 같으면 합계로 계산한 부족분은 어느 한 대가 꺼져도 같습니다. 다시 띄울 파드의 요청량이 클수록 남은 노드의 여유도 그만큼 크기 때문입니다.

남은 노드의 할당 가능량을 모두 더한 뒤 전체 요청량을 뺍니다. 다시 띄울 필요가 없는 DaemonSet 파드의 몫은 더해 줍니다.

`(노드 수 − 1) × Allocatable − 전체 요청량 + DaemonSet 몫`

여기서 DaemonSet 몫은 꺼진 노드 한 대에서 돌던 DaemonSet 파드의 요청량입니다.

내 PC의 Bash에서 메모리를 MiB 단위로 계산합니다. 셸 산술 계산이라 결과가 정해져 있습니다.

```console
$ echo $(( 2 * 16384 - (12288 + 13312 + 9216) + 512 ))
-1536
```

−1,536MiB는 1.5GiB가 부족하다는 뜻입니다.

전체 여유가 충분해도 파드 하나가 요청한 자원은 [한 노드에서 모두 확보해야 합니다](/posts/scheduler-filter-score/). 메모리 4GiB를 요청한 `api`는 4GiB가 남은 `worker-01`에만 배치할 수 있습니다.

## 스케줄러는 우선순위가 높은 파드부터 처리합니다

노드가 꺼져도 새 파드가 바로 생기지는 않습니다. v1.38 기본 설정에서는 50초 뒤에 노드 상태가 `Unknown`으로 바뀝니다. 여기서 300초가 더 지나면 쿠버네티스가 기존 파드를 삭제합니다. 그때 레플리카셋이 새 파드를 만듭니다.

이 과정에서 쿠버네티스는 파드를 퇴거시키기 위해 노드에 표시(taint)를 붙입니다. DaemonSet 파드는 이 taint를 시간 제한 없이 허용하므로 퇴거 대상에서 빠집니다. 자세한 과정은 [분산 규칙 글](/posts/spread-taints/)에서 설명합니다.

새 파드 네 개가 한꺼번에 대기열에 들어옵니다. 스케줄러는 우선순위가 높은 파드부터 꺼냅니다. 우선순위가 같으면 들어온 순서를 따릅니다.

파드의 우선순위는 `PriorityClass`로 지정합니다. `api`만 우선순위가 높고 나머지 셋은 0이라고 가정합니다.

```compare
title: worker-02의 빈 메모리 3GiB를 누가 차지할까
panels:
  - t: report가 먼저
    steps:
      - api | worker-01의 4GiB를 모두 씁니다
      - report | worker-02의 3GiB를 모두 씁니다
      - web, cache | Pending, 1.5GiB 부족
  - t: web과 cache가 먼저
    steps:
      - api | worker-01의 4GiB를 모두 씁니다
      - web, cache | worker-02에 1.5GiB가 남습니다
      - report | Pending, 3GiB 필요
foot: api는 우선순위가 높아 먼저 처리됩니다. 나머지 셋은 우선순위가 같아 들어온 순서를 따릅니다.
```

`report`가 먼저 자리를 잡은 경우를 보겠습니다. 내 PC에서 `kubectl describe pod`로 `web`이 기다리는 이유를 확인합니다. 다음은 v1.38.0 소스의 문구에 줄바꿈을 넣은 예시입니다.

```text
0/3 nodes are available: 1 node(s) had untolerated taint(s), 2 Insufficient memory.
preemption: 0/3 nodes are available: 1 Preemption is not helpful for scheduling,
2 No preemption victims found for incoming pod.
```

`2 Insufficient memory`는 노드 두 대 모두 메모리가 부족하다는 뜻입니다. 우선순위가 0인 파드끼리는 서로 밀어낼 수 없어 `web`과 `cache`는 계속 기다립니다.

`api`가 뒤늦게 들어와 자리가 없다면 스케줄러는 우선순위가 더 낮은 파드를 밀어낼 수 있습니다. 이렇게 자리를 확보하는 방식을 [선점](/posts/priority-preemption/)이라고 합니다.

## 노드 한 대를 추가하고 다시 계산합니다

기존 노드와 크기가 같은 `worker-04`를 추가합니다. 새 노드에는 DaemonSet 파드만 떠 있으므로 요청량은 CPU 250m, 메모리 512MiB입니다.

내 PC에서 `kubectl describe node worker-04`로 `Allocatable`이 기존 노드와 같은지 확인합니다. `Allocated resources`에는 이 요청량만 있어야 합니다.

노드가 네 대이므로 `노드 수 − 1`은 3입니다. 전체 메모리 요청량에 512MiB를 더해 내 PC의 Bash에서 다시 계산합니다.

```console
$ echo $(( 3 * 16384 - (12288 + 13312 + 9216 + 512) + 512 ))
14336
```

합계로 보면 어느 한 대가 꺼져도 메모리가 14,336MiB(14GiB) 남습니다. CPU도 같은 식으로 계산하면 `3 × 4000 − 7750 + 250 = 4500`m가 남습니다. `worker-04`에는 메모리가 15.5GiB 남아 있어 4GiB를 요청한 `api`도 배치할 수 있습니다.

> [!WARNING]
> 이 계산은 디플로이먼트처럼 기존 파드가 삭제되면 컨트롤러가 곧바로 새 파드를 만드는 경우에 적용합니다. 소유자가 없는 파드(`OWNER`가 `<none>`)는 다시 생기지 않습니다.
>
> StatefulSet은 꺼진 노드의 파드가 `Terminating` 상태인 동안 새 파드를 만들지 않습니다. 노드가 돌아오거나 노드 객체를 삭제해야 새 파드가 생깁니다. 기존 파드를 강제로 삭제할 수도 있지만, 노드가 실제로 꺼지지 않았다면 같은 파드가 두 개 실행될 수 있습니다.
