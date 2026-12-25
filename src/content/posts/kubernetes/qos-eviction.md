---
title: "노드 메모리가 모자라면 kubelet은 어느 파드부터 내보낼까"
description: "Evicted와 OOMKilled 기록을 읽고, 메모리가 부족할 때 kubelet이 파드를 고르는 기준과 커널이 프로세스를 고르는 기준을 비교합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스 기본 설정에서 memory.available이 100Mi 미만이면 kubelet은 내보낼 파드를 고릅니다. QoS 등급순으로 고르지 않습니다. 요청량을 넘겼는지, 우선순위가 낮은지, 사용량에서 요청량을 뺀 값이 큰지 차례로 봅니다."
  - "노드 메모리가 갑자기 바닥나면 커널의 OOM killer가 먼저 프로세스를 종료할 수 있습니다. 사용량이 비슷하면 oom_score_adj가 큰 BestEffort 파드의 프로세스가 먼저 종료되기 쉽습니다."
  - "kubelet이 내보낸 파드에는 종료 사유로 Evicted가 남습니다. 종료 사유가 OOMKilled인 컨테이너는 같은 파드에서 다시 시작할 수 있습니다."
tags: [QoS, 축출, Evicted, OOMKilled, oom_score_adj, kubelet]
needs: [requests-limits, cgroup-memory]
next: [emptydir-memory, priority-preemption, swap-limited]
sources:
  - { t: "쿠버네티스 문서, Node-pressure Eviction", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/" }
  - { t: "쿠버네티스 v1.38.0 소스, 메모리 부족 때 파드 줄 세우기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/eviction/helpers.go#L681-L822" }
  - { t: "쿠버네티스 v1.38.0 소스, 리눅스 기본 축출 기준", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/eviction/defaults_linux.go" }
  - { t: "쿠버네티스 v1.38.0 소스, QoS별 oom_score_adj", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/qos/policy.go#L29-L113" }
  - { t: "쿠버네티스 문서, Pod Quality of Service Classes", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/" }
---

메모리가 16GiB인 노드를 세 팀이 함께 쓴다고 가정합니다. A팀의 배치 파드 `batch`가 `Evicted`로 멈췄습니다. 며칠 뒤 같은 노드에 있는 B팀의 웹 파드 `web`에서는 컨테이너가 `OOMKilled`로 종료됐다가 한 번 재시작했습니다. 둘 다 메모리가 모자라서 생긴 일인데, 끝낸 주체가 다릅니다.

## 종료 사유는 어디서 볼까

내 PC에서 두 파드의 기록을 봅니다. 파드의 종료 사유는 `status.reason`에, 컨테이너의 직전 종료 사유는 `Last State` 아래에 나옵니다. `kubectl` 소스의 출력 형식을 따른 예입니다.

```console
$ kubectl get pod batch -o jsonpath='{.status.reason}{"\n"}'
Evicted
$ kubectl describe pod web | grep -A2 'Last State'
    Last State:     Terminated
      Reason:       OOMKilled
      Exit Code:    137
```

kubelet이 내보낸 `batch`는 `Failed` 상태로 남습니다. Deployment가 관리하는 파드라면 컨트롤러가 새 파드를 만듭니다.

`web`에서는 메모리가 부족해 커널의 OOM killer가 [컨테이너 안의 프로세스를 종료했습니다](/posts/cgroup-memory/). kubelet은 `restartPolicy`에 따라 같은 파드에서 컨테이너를 다시 시작할 수 있습니다.

`SIGKILL`(9번)로 종료되면 종료 코드는 [128 + 9](/posts/exit-256/), 즉 137입니다. 137만으로는 원인을 알 수 없습니다. `Reason`에서 `OOMKilled`를 확인합니다.

## 메모리가 얼마나 남으면 축출을 시작할까

메모리나 디스크 공간, inode, 프로세스 번호(PID)가 부족하면 kubelet이 파드를 내보낼 수 있습니다. 이를 노드 압박 축출이라고 합니다.

큰 페이지(HugePages)를 예약하지 않은 노드에서 `memory.available`은 메모리 용량에서 working set을 뺀 값입니다. working set은 cgroup 메모리 사용량에서 회수하기 쉬운 비활성 파일 캐시(`inactive_file`)를 뺀 양입니다.

리눅스용 kubelet v1.38.0의 기본 하드 축출 기준입니다. `nodefs`는 노드의 기본 파일 시스템이고 `imagefs`는 이미지 저장용입니다.

| 신호 | 기본 기준 |
| --- | --- |
| `memory.available` | 100Mi 미만 |
| `nodefs.available` | 10% 미만 |
| `nodefs.inodesFree` | 5% 미만 |
| `imagefs.available` | 15% 미만 |
| `imagefs.inodesFree` | 5% 미만 |

`evictionHard`에 한 항목만 적으면 기본적으로 나머지는 0이 됩니다. 다섯 항목을 모두 적거나 `mergeDefaultEvictionSettings`를 켭니다.

하드 기준을 밑돌면 바로 축출을 시작합니다. 동시 중단을 제한하는 PDB는 적용하지 않습니다. v1.38.0은 종료 유예 시간으로 `terminationGracePeriodSeconds` 대신 1초를 전달합니다. [공식 문서](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/)는 `0s`라고 적었지만 이 글은 소스 값을 따릅니다.

kubelet은 기본적으로 10초마다 확인합니다. 남은 메모리가 기준 미만이면 `MemoryPressure`를 `True`로 보고합니다.

내 PC에서 노드 상태를 봅니다. kubelet과 `kubectl` 소스를 따른 예입니다. 긴 줄은 `...`로 줄였습니다.

```console
$ kubectl describe node worker-01 | grep -E 'Taints|MemoryPressure'
Taints:             node.kubernetes.io/memory-pressure:NoSchedule
  MemoryPressure    True    ...   KubeletHasInsufficientMemory   ...
```

컨트롤 플레인은 새 파드 배치를 막는 `NoSchedule` taint를 붙입니다. 이 taint를 허용하는 설정(toleration)이 있으면 예외입니다.

쿠버네티스는 CPU와 메모리 설정에 따라 파드의 QoS 등급을 정합니다. Guaranteed와 Burstable에는 이 toleration이 자동으로 붙습니다. 스케줄러는 이 설정이 없는 새 BestEffort 파드를 해당 노드에 배치하지 않습니다.

## 왜 batch가 먼저 나갈까

`batch`가 멈추기 직전의 예입니다. 파드마다 컨테이너가 하나씩 있고 자원 설정은 컨테이너에만 있습니다. 사용량은 파드의 working set입니다.

| 파드 | QoS | 메모리 요청량 | 사용량 | 우선순위 |
| --- | --- | --- | --- | --- |
| `batch` | Burstable | 1Gi | 6Gi | 0 |
| `log-agent` | BestEffort | 없음 | 300Mi | 0 |
| `web` | Guaranteed | 2Gi | 1.8Gi | 1000000 |

v1.38.0의 `rankMemoryPressure`는 다음 순서로 세 파드를 비교합니다.

1. 요청량을 넘긴 파드가 먼저입니다. 요청량이 없으면 0으로 봅니다.
2. 초과 여부가 같으면 [우선순위](/posts/priority-preemption/)가 낮은 파드를 고릅니다.
3. 우선순위도 같으면 사용량에서 요청량을 뺀 값이 큰 파드를 고릅니다.

```bars
title: 메모리 요청량을 넘게 쓴 양
rows:
  - { t: batch, v: 5120, label: 5Gi, tone: red }
  - { t: log-agent, v: 300, label: 300Mi, tone: orange }
  - { t: web, v: 0, label: 넘지 않음, tone: green }
foot: batch와 log-agent는 둘 다 우선순위 0이라 넘은 양으로 순서가 갈립니다.
```

kubelet은 QoS 등급을 직접 비교하지 않습니다. 여기서는 BestEffort인 `log-agent`보다 Burstable인 `batch`를 먼저 내보냅니다. 한 번에 최대 한 파드만 내보내고 남은 메모리를 다시 확인합니다.

`web`은 요청량보다 적게 써서 맨 뒤입니다. 시스템 데몬이 예약량보다 더 써서 메모리가 계속 부족하면 `web`도 축출 대상입니다.

v1.38.0의 `evictPod`는 우선순위가 20억 이상인 파드와 kubelet이 직접 관리하는 정적 파드를 제외합니다.

노드에 96Mi가 남았다고 가정합니다. 내 PC에서 `batch`의 축출 사유를 봅니다. kubelet 소스의 형식을 따른 예로, 한 줄짜리 `Message`를 나눴습니다.

```console
$ kubectl describe pod batch
...
Status:   Failed
Reason:   Evicted
Message:  The node was low on resource: memory.
          Threshold quantity: 100Mi, available: 96Mi.
          Container batch was using 6Gi, request is 1Gi, has larger consumption of memory.
...
```

## 커널은 어떤 프로세스를 종료할까

사용량이 급증하면 kubelet이 확인하기 전에 메모리가 바닥날 수 있습니다. 커널의 OOM killer는 보통 점수가 가장 높은 후보를 종료합니다.

리눅스 v6.12는 물리 메모리와 스왑, 페이지 테이블 사용량을 페이지 수로 합산합니다. 여기에 메모리 규모에 맞춰 환산한 보정값 `oom_score_adj`를 더합니다.

앞의 예에서 kubelet은 컨테이너를 만들 때 다음 보정값을 씁니다. `system-node-critical` 파드는 QoS와 관계없이 -997입니다.

| QoS | `oom_score_adj` |
| --- | --- |
| Guaranteed | -997 |
| Burstable | 1000 − 1000 × 메모리 요청량 ÷ 노드 메모리 용량, 3~999 사이로 자름 |
| BestEffort | 1000 |

`batch`는 16GiB 중 1Gi를 요청했습니다. 1000 × 1 ÷ 16은 62.5입니다. kubelet은 정수 나눗셈을 하므로 1000에서 62를 뺍니다. 노드가 보고한 메모리 용량이 정확히 16GiB라고 가정한 값이며, 실제 용량은 보통 조금 작아 결과가 약간 달라질 수 있습니다.

`batch`가 실행 중일 때 내 PC에서 PID 1의 보정값을 확인합니다. 컨테이너가 별도 PID 네임스페이스를 쓰고 런타임이 계산값을 그대로 적용한 예입니다.

```console
$ kubectl exec batch -- cat /proc/1/oom_score_adj
938
```

보정값이 -997인 `web`은 노드 전체의 메모리가 부족할 때 선택될 가능성이 낮습니다. 다만 2Gi 한도에 이른 뒤 메모리를 충분히 회수하지 못하면 cgroup 안에서 OOM이 발생할 수 있습니다. 노드에 여유가 있어도 마찬가지입니다.

`web`의 종료 원인은 `MemoryPressure`만으로 알기 어렵습니다. 당시 커널 로그에서 노드 전체에 메모리가 부족했는지, 특정 cgroup에서만 부족했는지 확인합니다.

## 요청량을 실제 사용량에 맞춥니다

[LimitRange 기본값](/posts/quota-limitrange/)으로 256Mi를 요청하고 1Gi를 쓰는 파드는 요청량을 초과한 그룹에 속합니다. 실제 사용량을 보고 요청량을 조정합니다.

앞의 예처럼 컨테이너별로 설정할 때는 각 컨테이너의 CPU와 메모리 요청량을 0보다 크게 정합니다. 자원별로 한도를 요청량과 같게 두면 Guaranteed 등급이 되고 `oom_score_adj`는 -997입니다.

메모리 기반 [emptyDir](/posts/emptydir-memory/)에 쓴 파일도 메모리 사용량에 들어갑니다.
