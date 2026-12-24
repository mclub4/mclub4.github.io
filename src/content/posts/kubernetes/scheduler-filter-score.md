---
title: "0/3 nodes are available, 어느 노드를 고쳐야 할까"
description: "FailedScheduling에 taint와 CPU 부족이 함께 뜰 때, 어느 노드에 자리를 만들어야 파드가 뜨는지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "0/3은 노드 세 대 중 이 파드의 필수 조건을 모두 만족한 노드가 한 대도 없다는 뜻입니다."
  - "각 사유 앞의 숫자는 그 사유로 제외된 노드 수입니다. 파드를 올려도 되는 노드 한 대에 요청량만큼 자리가 있는지 봅니다."
  - "스케줄러는 필수 조건을 통과한 노드끼리만 점수를 비교합니다."
tags: [스케줄러, FailedScheduling, Pending, taint, requests, preemption]
needs: [requests-limits, pod-status]
next: [hpa-algorithm]
sources:
  - { t: "쿠버네티스 스케줄러가 노드를 거르고 점수를 매기는 순서", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/" }
  - { t: "쿠버네티스 스케줄러의 기본 플러그인과 실행 단계", u: "https://kubernetes.io/docs/reference/scheduling/config/" }
  - { t: "쿠버네티스 1.35 소스, 배치 실패 사유별로 노드 수 세기", u: "https://github.com/kubernetes/kubernetes/blob/v1.35.0/pkg/scheduler/framework/types.go#L807-L858" }
  - { t: "쿠버네티스 1.35 소스, taint 검사와 실패 문구", u: "https://github.com/kubernetes/kubernetes/blob/v1.35.0/pkg/scheduler/framework/plugins/tainttoleration/taint_toleration.go#L119-L132" }
  - { t: "쿠버네티스 파드 우선순위와 선점", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/" }
---

웹 서버를 하나 더 띄우려고 했는데 새 파드만 대기 상태(`Pending`)에서 멈췄습니다. 파드를 실행할 컴퓨터를 노드라고 합니다. 노드 세 대는 모두 `Ready`로 나오는데, 왜 파드를 올릴 곳이 없을까요?

## 0/3 뒤에 이유가 두 가지 나옵니다

[파드 상태](/posts/pod-status/)를 볼 때 `Node` 칸에 이름이 없으면 맨 아래 `Events`를 봅니다. 파드 이름이 `web`이라면 다음처럼 확인합니다. 읽기 쉽도록 `FailedScheduling` 메시지 중간에서 줄을 바꿨습니다.

```console
$ kubectl describe pod web
...
Events:
...
  Warning  FailedScheduling  ...  default-scheduler  0/3 nodes are available:
  1 node(s) had untolerated taint(s), 2 Insufficient cpu. ...
```

파드를 어느 노드에 올릴지 고르는 프로그램이 스케줄러입니다. `Ready`는 노드의 상태를 알려 줍니다. 반면 스케줄러가 쓴 `0/3`은 **이번 파드의 조건**을 기준으로 센 결과입니다.

| 메시지 | 읽는 법 |
| --- | --- |
| `0/3 nodes are available` | 세 대를 살펴봤는데 한 대도 조건을 다 맞추지 못했습니다. |
| `1 node(s) had untolerated taint(s)` | 한 대에는 이 파드의 배치를 막는 표시가 있습니다. |
| `2 Insufficient cpu` | 두 대는 각각 새 파드가 요청한 만큼 CPU를 내줄 수 없습니다. |

`2 Insufficient cpu`의 `2`는 **노드 수**입니다. 몇 코어가 부족한지는 이 줄만 봐서는 알 수 없습니다. 한 노드에서 CPU와 메모리가 둘 다 부족하면 두 항목에 한 번씩 들어갑니다. 그래서 사유 앞의 수를 더하면 전체 노드 수보다 클 때도 있습니다.

## 세 대 중 어디에 자리를 만들까

노드에 붙여서 파드 배치를 제한하는 표시를 taint라고 합니다. 파드 쪽에는 어떤 taint를 허용할지 적습니다. 이 설정이 toleration입니다.

쿠버네티스 1.34에서는 `had untolerated taint` 뒤에 중괄호로 키와 값을 보여 줬습니다. 1.35부터는 `taint(s)`까지만 나옵니다. 어느 노드에 무슨 표시가 있는지 직접 찾아봅니다.

```bash
kubectl describe nodes
kubectl get pod web -o yaml
```

첫 명령의 결과에서 노드마다 `Name`과 `Taints`를 짝지어 봅니다. 두 번째 명령으로 파드의 `spec.tolerations`를 확인합니다. 노드에 `NoSchedule`이 붙어 있고 파드에 그 taint와 맞는 항목이 없으면 배치가 막힙니다.

kind로 노드 세 대짜리 실습 클러스터를 만들었다고 해 봅니다. 한 대는 클러스터 관리 전용입니다. 이 노드에만 `NoSchedule` taint가 있습니다. 웹 서버를 돌릴 나머지 두 대를 워커라고 부르겠습니다.

```compare
title: 웹 파드 한 개를 더 놓으려면
panels:
  - t: 관리 노드
    tone: orange
    sub: 전용 노드로 유지
    steps:
      - CPU 확보 | 다른 파드가 끝나도
      - 배치 불가 | NoSchedule이 그대로 남습니다
  - t: 워커 두 대
    tone: green
    sub: 다른 필수 조건은 모두 충족
    steps:
      - CPU 확보 | 한 대에서 요청량만큼 비우면
      - 배치 가능 | 그 워커에 웹 파드를 놓을 수 있습니다
```

웹 서버를 워커에서만 돌릴 계획이라면 관리 노드의 taint는 그대로 둡니다. 반대로 관리 노드에서 돌아야 할 파드라면 해당 taint에 맞는 toleration을 추가합니다. 이때도 다른 노드가 후보에 남을 수 있습니다. toleration만으로 실행할 노드까지 지정할 수는 없습니다.

## 워커 두 대의 CPU를 합치면 충분한데요?

파드 하나는 통째로 한 노드에 올라갑니다. 두 워커에 요청량의 절반씩 자리가 남아도 이 파드는 계속 기다립니다.

`kubectl describe nodes` 출력에서 워커마다 두 군데를 찾습니다. `Allocatable`의 `cpu`에서 `Allocated resources` 표의 CPU `Requests`를 뺍니다. 이 값과 새 파드의 [CPU 요청량](/posts/requests-limits/)을 비교합니다.

빈 워커 한 대가 내줄 수 있는 양보다 요청량이 크다면 같은 크기의 워커를 더 붙여도 소용없습니다. 먼저 요청량의 단위를 잘못 적었는지 봅니다. 그만큼 꼭 필요하다면 더 큰 워커를 씁니다.

빈 워커에는 들어간다면 이야기가 달라집니다. 같은 화면의 `Non-terminated Pods` 표에는 파드별 요청량이 나옵니다. 곧 끝날 작업이 있다면 그 작업의 CPU 요청량을 남은 양에 더해 봅니다. 합이 새 파드의 요청량 이상이면 작업이 끝날 때까지 기다려도 됩니다. 기다리기 어렵다면 같은 크기의 워커를 추가해도 됩니다.

## 점수는 언제 매길까요?

스케줄러가 필수 조건에 맞지 않는 노드를 거르는 단계를 Filter라고 합니다. CPU가 충분하고 taint가 없어도 아래 조건에 걸릴 수 있습니다.

| 파드가 요구하는 조건 | 확인할 곳 |
| --- | --- |
| 특정 라벨이 붙은 노드에서만 실행 | `kubectl get nodes --show-labels`로 노드 라벨을 봅니다. 파드의 `nodeSelector`와 `nodeAffinity`에서 필수로 지정한 조건에 맞는지 확인합니다. |
| 노드의 포트를 직접 사용 | 기존 파드와 `hostPort`가 겹치면 주소와 프로토콜도 확인합니다. 충돌하면 포트를 바꾸거나 다른 노드에 놓습니다. |
| 특정 영역에서만 연결할 수 있는 볼륨 사용 | 워커를 늘릴 때 볼륨을 연결할 수 있는 영역에 추가합니다. |

후보가 여럿 남으면 점수를 매기는 단계인 Score로 넘어갑니다. 가령 두 워커 모두 웹 파드를 받을 수 있는데 한쪽에만 웹 파드가 몰려 있습니다. 파드를 노드나 영역에 고르게 나누는 규칙을 topology spread라고 합니다.

웹 파드를 노드별로 나누는 규칙에서 `whenUnsatisfiable`을 `ScheduleAnyway`로 정해 봅니다. 그러면 한쪽에 더 몰려도 배치는 허용하되 웹 파드가 적은 쪽에 점수를 더 줍니다.

그렇다고 그쪽이 꼭 뽑히지는 않습니다. CPU와 메모리도 따집니다. 기본 설정에서는 스케줄러가 요청량을 빼고 남는 자원이 많은 노드에 더 높은 점수를 줍니다. 자원 균형도 따로 평가합니다. 1.36부터는 CPU와 메모리의 할당 비율이 얼마나 차이 나는지 파드 배치 전후로 비교합니다. 새 파드를 배치했을 때 두 비율의 차이가 많이 줄어들수록 [균형 점수](https://github.com/kubernetes/kubernetes/blob/v1.36.0/pkg/scheduler/framework/plugins/noderesources/balanced_allocation.go)가 높습니다. 1.35까지는 파드를 배치한 뒤 두 비율이 얼마나 비슷한지만 봤습니다. 스케줄러는 항목마다 가중치를 곱해 더한 뒤 총점이 가장 높은 노드를 고릅니다.

## 후보가 없으면 다른 파드를 내보낼까요?

이벤트의 `preemption` 뒤에는 스케줄러가 선점을 검토한 결과가 나옵니다. 선점은 우선순위가 높은 파드를 배치하려고 우선순위가 낮은 파드를 내보내는 일입니다. 앞의 워커에서는 이렇게 CPU를 확보할 수도 있습니다. 하지만 관리 노드에서는 다른 파드를 모두 내보내도 taint가 남습니다. 이럴 때 나오는 말이 `Preemption is not helpful for scheduling`입니다.
