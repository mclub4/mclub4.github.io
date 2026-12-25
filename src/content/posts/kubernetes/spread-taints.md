---
title: "노드가 멈춘 뒤 새 파드는 왜 Pending 상태일까"
description: "노드마다 파드를 하나씩 나누는 분산 규칙이 멈춘 노드를 빈 자리로 세는 이유와, nodeTaintsPolicy로 그 노드를 계산에서 빼는 법을 봅니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "topologySpreadConstraints에서 nodeTaintsPolicy의 기본값은 Ignore입니다. 멈춘 노드에 taint가 붙어도 그 노드는 계산에 남습니다. 기존 파드가 삭제 중이면 파드 수는 0개로 셉니다."
  - "노드 세 대에 파드를 하나씩 두고 노드별 분산 규칙을 maxSkew: 1과 DoNotSchedule로 설정했습니다. 한 대가 멈추거나 drain으로 비면 남은 두 노드 어디에 새 파드를 배치해도 차이가 2입니다. 그래서 새 파드는 Pending 상태로 남습니다."
  - "nodeTaintsPolicy: Honor로 설정하면 새 파드가 허용하지 않는 NoSchedule 또는 NoExecute taint가 붙은 노드를 계산에서 뺍니다. v1.33부터 정식 기능입니다."
tags: [쿠버네티스, topologySpreadConstraints, nodeTaintsPolicy, taint, Pending, drain]
needs: [spread-pods, scheduler-filter-score]
next: [drain-pdb, node-loss-capacity]
sources:
  - { t: "쿠버네티스 문서, 파드 토폴로지 분산 제약 조건의 nodeTaintsPolicy", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/" }
  - { t: "쿠버네티스 v1.38.0 소스, 기본값과 지워지는 파드 제외", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/podtopologyspread/common.go" }
  - { t: "쿠버네티스 v1.38.0 소스, 노드별 집계와 차이 계산", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/podtopologyspread/filtering.go" }
  - { t: "쿠버네티스 문서, taint 기반 퇴거와 기본 toleration 300초", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/" }
  - { t: "KEP-3094, 분산 계산에서 taint를 고려하기", u: "https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-scheduling/3094-pod-topology-spread-considering-taints/README.md" }
---

웹 파드 세 개를 노드 세 대에 하나씩 띄웠습니다. `worker-03`의 전원이 나가고 6분쯤 지나자 쿠버네티스가 새 파드를 만들었습니다. 남은 두 노드에는 CPU와 메모리가 넉넉합니다. 그런데 새 파드는 어느 노드에도 배치되지 않고 계속 `Pending` 상태로 남아 있습니다.

## 새 파드의 이벤트에서 배치에 실패한 이유를 확인합니다

세 노드의 이름은 `worker-01`, `worker-02`, `worker-03`입니다. 웹 앱을 띄울 때 쓴 디플로이먼트 설정은 다음과 같습니다.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      topologySpreadConstraints:
        - topologyKey: kubernetes.io/hostname
          maxSkew: 1
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels: {app: web}
      containers:
        - name: web
          image: nginx:1.30.9
```

`topologySpreadConstraints`는 파드를 어떻게 나눠 배치할지 정하는 분산 규칙입니다. 여기서는 `kubernetes.io/hostname` 값이 같은 노드를 한 그룹(도메인)으로 묶습니다. 이 값은 노드마다 다르므로 노드 한 대가 곧 하나의 도메인입니다.

스케줄러는 [앞 글](/posts/spread-pods/)에서 설명한 대로 후보 노드마다 파드 수 차이를 계산합니다. 먼저 후보 노드의 웹 파드(`app=web`) 수에 새 파드 한 개를 더합니다. 여기서 **현재 노드별 웹 파드 수의 최솟값**을 뺍니다. 이 값이 `maxSkew`를 넘으면 후보에서 뺍니다.

내 PC에서 클러스터에 연결한 `kubectl`로 `Pending` 상태인 파드를 찾아 이벤트를 확인합니다. 아래는 쿠버네티스 v1.38.0 소스의 메시지 문구를 따른 예시입니다. 읽기 쉽게 메시지 중간에 줄을 바꿨습니다.

```console
$ pending=$(kubectl get pods -l app=web --field-selector=status.phase=Pending -o name)
$ kubectl describe "$pending"
...
Node:             <none>
...
Events:
...
  Warning  FailedScheduling  ...  default-scheduler  0/3 nodes are available:
  1 node(s) had untolerated taint(s), 2 node(s) didn't match pod topology spread
  constraints. preemption: ...
```

`0/3 nodes are available`은 배치할 수 있는 노드가 한 대도 없다는 뜻입니다. 한 대는 파드 배치를 제한하려고 노드에 붙이는 표시인 taint 때문에, 나머지 두 대는 분산 규칙 때문에 빠졌습니다. [Filter 글](/posts/scheduler-filter-score/)에서는 이 메시지에서 사유별로 노드 수를 읽는 법을 설명합니다.

자리가 넉넉한 두 노드가 분산 규칙에서 떨어진 이유를 찾아야 합니다.

## 멈춘 노드에는 taint가 두 개 붙습니다

내 PC에서 `worker-03`의 `Taints` 항목을 확인합니다. `kubectl describe`는 taint를 효과(effect) 순으로 정렬하고, 효과가 같으면 키 순으로 보여 줍니다. 아래는 v1.38.0 소스의 출력 형식을 따른 예시입니다.

```console
$ kubectl describe node worker-03
...
Taints:             node.kubernetes.io/unreachable:NoExecute
                    node.kubernetes.io/unreachable:NoSchedule
Unschedulable:      false
...
```

두 taint 모두 키는 `node.kubernetes.io/unreachable`이지만 효과가 다릅니다. `NoSchedule`은 새 파드를 배치하지 못하게 막습니다. `NoExecute`는 이미 실행 중인 파드도 내보냅니다. 파드 설정의 toleration에는 어떤 taint를 허용할지 적습니다.

각 노드의 kubelet은 노드 상태 보고와 리스(lease) 갱신으로 작동 중임을 알립니다. `kube-controller-manager`의 노드 컨트롤러는 두 신호가 모두 50초 동안 끊기면 노드의 `Ready` 조건을 `Unknown`으로 바꾸고 두 taint를 붙입니다. 50초는 v1.38에서 `--node-monitor-grace-period`의 기본값입니다.

API 서버의 `DefaultTolerationSeconds` 승인 플러그인은 파드마다 기본 toleration을 추가합니다. 이 설정 덕분에 웹 파드는 `unreachable:NoExecute`가 붙어도 300초 동안 노드에 남을 수 있습니다. 300초가 지나면 쿠버네티스가 웹 파드 삭제를 요청합니다.

```spans
title: worker-03이 멈춘 뒤 대신할 파드가 생기기까지
desc: v1.38 기본값인 50초와 300초를 더한 시각입니다.
axis: { from: 0, to: 400, step: 50, unit: 초 }
rows:
  - t: Ready 조건
    bars: [{ from: 0, to: 50, t: True로 남음, tone: orange }, { from: 50, to: 400, t: Unknown, tone: red }]
  - t: taint
    bars: [{ from: 50, to: 400, t: NoSchedule과 NoExecute, tone: red }]
  - t: 기존 웹 파드
    bars: [{ from: 50, to: 350, t: toleration 300초 }, { from: 350, to: 400, t: Terminating, tone: orange }]
  - t: 대신할 파드
    bars: [{ from: 350, to: 400, t: Pending, tone: red }]
foot: 50초는 마지막 lease 갱신부터 세고 노드 점검은 5초마다 하므로 실제 시각은 몇 초 앞뒤로 달라질 수 있습니다.
```

전원이 꺼진 노드의 kubelet은 삭제 요청에 응답할 수 없습니다. 그래서 기존 파드는 `Terminating` 상태로 남습니다. 웹 파드를 세 개로 유지하는 레플리카셋은 삭제 중인 파드를 세지 않습니다. 기존 파드가 사라질 때까지 기다리지 않고 곧바로 새 파드를 만듭니다.

## 스케줄러는 worker-03의 웹 파드 수를 0개로 계산합니다

스케줄러도 파드가 고르게 분산됐는지 계산할 때 삭제 중인 파드를 세지 않습니다. v1.38.0 소스를 보면 `DeletionTimestamp`가 있는 파드는 건너뜁니다. 이때 `worker-03`의 웹 파드 수는 0개입니다.

앞의 설정에서 생략한 `nodeTaintsPolicy`의 기본값은 `Ignore`입니다. 스케줄러는 분산 계산을 할 때 노드에 붙은 taint를 무시합니다. 세 노드의 웹 파드 수는 각각 1개, 1개, 0개이고 최솟값은 0개입니다.

| 후보 노드 | 새 파드 배치 후 웹 파드 수 | 배치 전 최솟값 | 차이 | 결과 |
| --- | --- | --- | --- | --- |
| `worker-01` | 1 + 1 | 0 | 2 | 분산 규칙에서 제외 |
| `worker-02` | 1 + 1 | 0 | 2 | 분산 규칙에서 제외 |
| `worker-03` | 0 + 1 | 0 | 1 | taint 검사에서 제외 |

`worker-01`과 `worker-02` 중 어디에 새 파드를 배치해도 차이가 2라서 허용치인 1을 넘습니다. `worker-03`은 차이가 1이지만 taint 검사에서 후보에서 빠집니다. 스케줄러는 분산 규칙보다 taint를 먼저 검사합니다. 새 파드의 기본 toleration은 두 taint 중 `NoExecute`만 허용합니다. **파드를 놓을 수는 없는데 개수를 셀 때는 남아 있습니다.**

`worker-03`이 복구되면 kubelet이 기존 파드를 지웁니다. taint가 사라지면 스케줄러는 새 파드를 `worker-03`에 배치합니다. 노드 객체를 삭제해도 해당 도메인이 계산에서 빠집니다. 다만 그 노드의 파드 객체도 [정리되므로](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-garbage-collection) 노드가 정말 돌아오지 않을 때만 지웁니다.

## drain으로 노드를 비워도 새 파드가 대기합니다

점검하려고 `kubectl drain worker-03`을 실행해도 같은 일이 생깁니다. `drain`은 먼저 노드의 `spec.unschedulable`을 `true`로 바꿉니다. 노드 컨트롤러는 이 노드에 `node.kubernetes.io/unschedulable:NoSchedule` taint를 붙입니다. `drain`이 웹 파드를 내보내면 스케줄러는 이번에도 `worker-03`의 웹 파드 수를 0개로 계산합니다.

```compare
title: 전원이 나갈 때와 drain할 때
panels:
  - t: 전원이 나감
    tone: red
    sub: "`unreachable` taint 두 개"
    steps:
      - 기존 파드 | 300초 뒤 Terminating으로 남음
      - 이벤트 | had untolerated taint(s)
      - 풀리는 때 | 노드가 돌아오거나 노드 객체를 지울 때
  - t: drain
    tone: orange
    sub: "`unschedulable` taint 하나"
    steps:
      - 기존 파드 | 퇴거한 뒤 실제로 지워짐
      - 이벤트 | were unschedulable
      - 풀리는 때 | uncordon할 때
foot: 두 경우 모두 Ignore에서는 worker-03을 0개인 자리로 셉니다.
```

두 경우에 이벤트 문구가 다른 이유는 플러그인 실행 순서에 있습니다. 스케줄러는 taint를 검사하기 전에 `NodeUnschedulable` 플러그인으로 `spec.unschedulable` 값을 확인합니다. `drain`으로 이 값이 `true`가 되면 이 단계에서 `node(s) were unschedulable`이라는 메시지를 남깁니다.

새 파드가 기다리는 동안 준비 상태인 웹 파드는 두 개뿐입니다. 파드 중단 예산(PDB)으로는 준비 상태로 유지할 파드의 최소 개수를 정할 수 있습니다. 이 값을 두 개로 정했다면 다음 노드의 [drain도 멈춥니다](/posts/drain-pdb/).

## Honor로 바꾸면 멈춘 노드를 계산에서 뺍니다

디플로이먼트의 분산 규칙에 `nodeTaintsPolicy: Honor` 한 줄을 추가합니다.

```yaml
      topologySpreadConstraints:
        - topologyKey: kubernetes.io/hostname
          maxSkew: 1
          whenUnsatisfiable: DoNotSchedule
          nodeTaintsPolicy: Honor
          labelSelector:
            matchLabels: {app: web}
```

`Honor`로 설정하면 스케줄러는 분산 계산에 앞서 각 노드의 `NoSchedule`과 `NoExecute` taint를 확인합니다. 이 두 종류의 taint가 없거나 새 파드가 해당 taint를 모두 허용하는 노드만 계산에 넣습니다.

새 파드는 `unreachable:NoSchedule`을 허용하지 않으므로 `worker-03`은 계산에서 빠집니다. 남은 두 노드에는 웹 파드가 하나씩 있으므로 최솟값은 1입니다. 이제 `worker-01`에 새 파드를 배치해도 차이가 `1 + 1 − 1 = 1`이므로 분산 규칙을 충족합니다.

`Ignore`를 그대로 쓰면 멈춘 노드 외에 taint가 붙은 다른 노드도 최솟값에 영향을 줍니다. 예를 들어 일반 파드를 받지 않는 컨트롤 플레인 노드도 웹 파드가 0개인 노드로 계산에 들어갑니다.

노드 선택 조건을 분산 계산에 반영할지 정하는 `nodeAffinityPolicy`의 기본값은 `Honor`입니다. [KEP-3094](https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-scheduling/3094-pod-topology-spread-considering-taints/README.md)에 따르면 예전 스케줄러는 노드 선택 조건만 반영하고 taint는 무시했고, 그 동작을 유지하려고 기본값을 다르게 정했습니다. 두 설정은 v1.25 알파, v1.26 베타(기본으로 켜짐)를 거쳐 v1.33에서 정식 기능이 됐습니다.

## 시험 클러스터에서 drain으로 확인합니다

`Honor`를 추가하면 파드 템플릿이 바뀌어 디플로이먼트가 기존 웹 파드를 새 파드로 교체합니다. 운영 클러스터에서는 배포 시간에 맞춰 적용합니다.

내 PC의 Bash에서 `kubectl config current-context`로 시험 클러스터인지 확인합니다. 빈 작업 폴더(`work=$(mktemp -d) && cd "$work"`)에 앞의 디플로이먼트 설정을 `web.yaml`로 저장하고, 분산 규칙에 `nodeTaintsPolicy: Honor`를 넣습니다. 적용해 교체가 끝나면 웹 파드가 노드마다 하나씩 있는지 `NODE` 칸을 봅니다.

```bash
kubectl apply -f web.yaml
kubectl rollout status deployment/web
kubectl get pods -l app=web -o wide
```

같은 PC에서 시험 클러스터의 `worker-03`을 비웁니다. 아래는 kubectl v1.38.0 소스의 출력 형식을 따른 예시입니다. 파드 이름은 줄여서 표시했습니다.

```console
$ kubectl drain worker-03 --ignore-daemonsets
node/worker-03 cordoned
Warning: ignoring DaemonSet-managed Pods: ...
evicting pod default/web-...
pod/web-... evicted
node/worker-03 drained
```

같은 PC에서 `Pending` 상태로 남은 웹 파드가 있는지 확인합니다. 아래는 kubectl 소스의 메시지 문구를 따른 예시입니다.

```console
$ kubectl get pods -l app=web --field-selector=status.phase=Pending
No resources found in default namespace.
```

기본 네임스페이스에 `Pending`인 웹 파드가 없다는 뜻입니다. 노드 컨트롤러가 taint를 붙이기 전에 배치를 시도하면 새 파드가 잠시 대기할 수 있지만, taint가 붙으면 스케줄러가 다시 시도합니다.

확인을 마치면 내 PC에서 `kubectl uncordon worker-03`으로 노드가 다시 새 파드를 받게 합니다. `Honor`를 되돌리려면 그 줄을 지운 `web.yaml`을 다시 적용합니다.

> [!WARNING]
> `worker-03`이 돌아와도 이미 실행 중인 파드는 자동으로 옮겨 가지 않습니다. 웹 파드는 한 노드에 2개, 다른 노드에 1개가 그대로 남습니다.
>
> `minDomains: 3`을 함께 쓰면 `Honor`로 `worker-03`을 제외한 뒤 도메인이 두 개만 남습니다. 도메인 수가 `minDomains`보다 적으면 스케줄러는 최솟값을 0으로 간주합니다. 따라서 파드 수 차이가 다시 2가 됩니다.
>
> 키 없이 `operator: Exists`만 적은 toleration은 모든 taint를 허용합니다. 이 경우에는 `Honor`로 설정해도 `worker-03`이 계산에 남습니다.
