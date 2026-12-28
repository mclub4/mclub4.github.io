---
title: "파드가 Pending인데 새 노드는 왜 몇 분 뒤에야 Ready가 될까"
description: "대기 파드가 생긴 뒤 새 노드가 Ready가 되기까지를 단계로 나눠 재고, 이미지와 자리 맡기 파드로 기다림을 줄입니다."
category: kubernetes
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "노드 자동 확장기는 파드가 Pending이 된 뒤에야 움직입니다. Cluster Autoscaler FAQ는 확장 요청까지 작은 클러스터에서 30초 안쪽, GCE에서 새 노드에 파드를 놓기까지 보통 3~4분이 더 걸린다고 적습니다."
  - "파드 생성 시각, TriggeredScaleUp 이벤트나 NodeClaim 조건, 노드의 등록 시각과 Ready 전환 시각을 나란히 놓으면 어느 단계가 느린지 보입니다."
  - "우선순위가 낮은 자리 맡기 파드를 미리 띄워 두면 진짜 파드가 그 자리를 바로 차지합니다. Cluster Autoscaler에서는 우선순위를 -10 이상으로 두고, 맡아 둔 자리만큼 비용이 계속 듭니다."
tags: [Cluster Autoscaler, Karpenter, Pending, 노드 확장, over-provisioning, NodeClaim]
needs: [scheduler-filter-score, hpa-algorithm, node-loss-capacity]
next: [vpa-requests, priority-preemption]
sources:
  - { t: "Cluster Autoscaler 1.37.0 FAQ, 확장 방식과 속도, over-provisioning", u: "https://github.com/kubernetes/autoscaler/blob/cluster-autoscaler-1.37.0/cluster-autoscaler/FAQ.md" }
  - { t: "Cluster Autoscaler 코어 v1.37.1 소스, TriggeredScaleUp 이벤트", u: "https://github.com/kubernetes-sigs/cluster-autoscaler/blob/v0.0.0-k8s.v1.37.1/pkg/processors/status/eventing_scale_up_processor.go" }
  - { t: "Karpenter v1.16.0 문서, NodeClaims", u: "https://github.com/aws/karpenter-provider-aws/blob/v1.16.0/website/content/en/docs/concepts/nodeclaims.md" }
  - { t: "AWS 블로그(2023-01-13), 파드 우선순위와 over-provisioning으로 노드 확장 지연 없애기", u: "https://aws.amazon.com/blogs/containers/eliminate-kubernetes-node-scaling-lag-with-pod-priority-and-over-provisioning/" }
  - { t: "쿠버네티스 v1.38.0 소스, kubelet 설정 serializeImagePulls", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubelet/config/v1beta1/types.go#L620-L631" }
---

점심시간에 요청이 몰리자 [HPA](/posts/hpa-algorithm/)가 `web` 파드를 6개에서 10개로 늘립니다. 새 파드 4개는 몇 분 동안 `Pending`으로 남습니다. 그사이 기존 6개가 요청을 모두 받느라 응답이 느려집니다. 노드 자동 확장은 켜 두었는데도 그렇습니다.

이 글을 읽으면 대기 파드가 생긴 뒤 새 노드가 `Ready`가 되기까지 어느 단계에서 몇 초가 걸렸는지 잴 수 있습니다. 그 결과로 줄일 곳을 고르는 법도 다룹니다.

## 자동 확장기는 Pending 파드를 보고서야 움직입니다

스케줄러가 [자리를 찾지 못하면](/posts/scheduler-filter-score/) 파드의 `PodScheduled` 조건을 `False`, 사유를 `Unschedulable`로 적습니다. 노드 자동 확장기는 이 표시를 보고 노드를 늘립니다.

Cluster Autoscaler(CA)는 기본 10초(`--scan-interval`)마다 이런 파드를 찾습니다. [CA FAQ](https://github.com/kubernetes/autoscaler/blob/cluster-autoscaler-1.37.0/cluster-autoscaler/FAQ.md)는 노드 100대 미만 클러스터에서 클라우드에 확장을 요청하기까지 30초 안쪽, 평균 5초를 기대하라고 적습니다. Karpenter는 새 대기 파드가 1초 동안 더 오지 않을 때까지, 길어도 10초까지 파드를 모아 한 번에 계산합니다.

나머지 시간은 클라우드와 노드가 씁니다. CA FAQ에 따르면 GCE에서는 확장 요청부터 새 노드에 파드를 놓을 수 있을 때까지 보통 3~4분이 걸립니다. [AWS 블로그 글](https://aws.amazon.com/blogs/containers/eliminate-kubernetes-node-scaling-lag-with-pod-priority-and-over-provisioning/)(2023년 1월)은 노드를 추가하는 지연을 약 1~2분으로 적었습니다.

```flow
title: 대기 파드가 뜨기까지와 시각을 읽는 곳
steps:
  - 파드 생성 | 파드의 creationTimestamp
  - t: 확장 결정
    d: CA의 TriggeredScaleUp, Karpenter의 NodeClaim
    tone: blue
  - 인스턴스 시작 | NodeClaim의 Launched 조건
  - 노드 등록 | Node의 creationTimestamp
  - t: 노드 Ready
    d: CNI가 준비돼야 Ready가 됩니다
    tone: orange
  - t: 파드 실행
    d: 이미지를 받고 컨테이너를 시작합니다
    tone: green
```

kubelet은 컨테이너 런타임의 네트워크가 준비되지 않으면 노드의 `Ready` 조건을 `False`로 두고 메시지에 `container runtime network not ready`를 적습니다. 그래서 CNI DaemonSet 파드가 떠야 노드가 `Ready`가 됩니다.

## 두 확장기는 노드를 고르는 방식이 다릅니다

```compare
title: 대기 파드 4개를 받을 노드를 만드는 방식
panels:
  - t: Cluster Autoscaler
    sub: 같은 기계로 묶인 노드 그룹
    steps:
      - 견본 노드 | 그룹마다 새 노드를 가정합니다
      - 그룹 고르기 | 파드가 들어갈 그룹을 찾습니다
      - 원하는 수 변경 | 예를 들어 ASG를 3에서 4로
  - t: Karpenter
    tone: blue
    sub: NodePool의 조건 안에서
    steps:
      - 요청량 합산 | 모은 파드의 CPU, 메모리
      - NodeClaim 생성 | 들어갈 인스턴스 유형 목록
      - 인스턴스 요청 | 클라우드 API를 직접 부릅니다
```

CA는 한 노드 그룹 안의 기계가 모두 같다고 봅니다. 그래서 그룹의 원하는 수만 바꾸고 인스턴스는 클라우드의 그룹 기능이 만듭니다. Karpenter AWS 판의 FAQ에 따르면 Karpenter는 파드를 담을 가장 작은 유형과 그보다 큰 유형 59개를 EC2 Fleet에 넘깁니다.

## 단계마다 몇 초가 걸렸는지 잽니다

쿠버네티스 v1.38 API 서버는 이벤트를 기본 1시간(`--event-ttl`) 보관합니다. 확장이 끝나면 바로 확인합니다. 내 PC에서 `kubectl`로 대기했던 파드와 그 파드가 놓인 노드의 시각을 읽습니다. 파드 이름은 자기 것으로 바꿉니다.

```bash
ns=shop pod=web-6d9f7c5b8-k2xpq
node=$(kubectl get pod "$pod" -n "$ns" -o jsonpath='{.spec.nodeName}')
kubectl get pod "$pod" -n "$ns" -o jsonpath='{.metadata.creationTimestamp}{"\n"}'
kubectl get node "$node" -o jsonpath='{.metadata.creationTimestamp}{"\n"}'
kubectl get node "$node" \
  -o jsonpath='{.status.conditions[?(@.type=="Ready")].lastTransitionTime}{"\n"}'
```

차례로 파드 생성, 노드 등록, 노드 `Ready` 시각입니다. 노드는 처음 등록될 때 `Ready`가 `False`였다가 `True`로 바뀝니다. 그 뒤로 `Ready`가 다시 바뀌지 않았다면 마지막 값이 `Ready`가 된 시각입니다.

CA를 쓴다면 같은 PC에서 확장 결정 이벤트를 봅니다. CA 코어 v1.37.1 소스의 메시지 형식을 따른 예시이고, `web-nodes`는 노드 그룹 이름입니다.

```console
$ kubectl get events -n shop --field-selector reason=TriggeredScaleUp \
    -o custom-columns=TIME:.firstTimestamp,MESSAGE:.message
TIME   MESSAGE
...    pod triggered scale-up: [{web-nodes 3->4 (max: 10)}]
```

`3->4`는 그룹의 원하는 수를 3대에서 4대로 바꿨다는 뜻이고 `max`는 그룹의 최대 크기입니다. 확장 중인 노드의 상태는 `kube-system`의 `cluster-autoscaler-status` ConfigMap에 있습니다. 같은 PC에서 `kubectl get configmap cluster-autoscaler-status -n kube-system -o jsonpath='{.data.status}'`로 읽습니다. 아래는 CA 소스의 상태 구조체를 따라 줄인 예시입니다.

```yaml
nodeGroups:
- name: web-nodes
  health:
    nodeCounts:
      registered: { total: 3, ready: 3, notStarted: 0 }
      unregistered: 1
    cloudProviderTarget: 4
  scaleUp:
    status: InProgress
```

클라우드에는 4대를 요청했는데 등록된 노드는 3대입니다. `unregistered: 1`은 인스턴스가 아직 노드로 등록되지 않았다는 뜻입니다. 등록은 됐지만 기본 15분이 지나지 않은 채 `Ready`가 아니면 `notStarted`로 셉니다.

Karpenter에서는 같은 PC에서 `kubectl describe nodeclaim <이름>`의 이벤트를 봅니다. Karpenter v1.16.0 문서에 나온 출력에서 메시지 끝을 줄였습니다.

```text
Events:
  Type    Reason       Age   From       Message
  Normal  Launched     70s   karpenter  Status condition transitioned, Type: Launched, ...
  Normal  Registered   48s   karpenter  Status condition transitioned, Type: Registered, ...
  Normal  Initialized  36s   karpenter  Status condition transitioned, Type: Initialized, ...
```

`Launched`는 인스턴스가 만들어진 때, `Registered`는 노드로 등록된 때입니다. `Initialized`는 노드가 `Ready`이고 시작용 taint가 모두 빠진 때입니다. 이 예에서는 인스턴스 시작부터 등록까지 70 − 48 = 22초, 등록부터 준비까지 48 − 36 = 12초가 걸렸습니다.

파드가 노드에 놓인 뒤 이미지를 받은 시간은 `Pulled` 이벤트에 `Successfully pulled image "..." in ... (... including waiting). Image size: ... bytes.` 형식으로 남습니다.

## 노드 안쪽을 줄이고, 그래도 길면 자리를 미리 맡깁니다

kubelet은 기본 설정(`serializeImagePulls: true`)에서 이미지를 한 번에 하나씩 받습니다. 새 노드는 DaemonSet 이미지와 앱 이미지를 차례로 받습니다. 이미지를 작게 만들고, 자주 쓰는 이미지는 노드 이미지에 미리 넣어 둡니다. 부팅할 때마다 패키지를 설치하는 스크립트도 노드 이미지로 옮깁니다.

그래도 몇 분이 걸리면 over-provisioning을 씁니다. 우선순위가 낮은 `pause` 파드로 빈자리를 맡아 두는 방법입니다. 진짜 파드가 오면 [선점](/posts/priority-preemption/)으로 `pause` 파드를 밀어내고 그 자리에 바로 뜹니다.

```seq
title: 자리 맡기 파드가 밀려나면 확장이 뒤에서 일어납니다
actors: [web 파드, 스케줄러, pause 파드, 확장기]
msgs:
  - { from: web 파드, to: 스케줄러, t: 자리 요청 }
  - { from: 스케줄러, to: pause 파드, t: 선점, tone: red }
  - { note: web 파드는 기존 노드에 바로 뜸, at: web 파드, tone: green }
  - { from: pause 파드, to: 확장기, t: Pending, tone: orange }
  - { gap: 새 노드가 Ready가 되기까지 }
  - { note: 새 노드에 다시 자리를 맡음, at: pause 파드, tone: blue }
```

CA는 우선순위가 -10보다 낮은 파드 때문에는 노드를 늘리지 않습니다(`--expendable-pods-priority-cutoff` 기본값 -10). 그래서 CA FAQ는 이런 파드에 -10을 씁니다. Karpenter에는 이런 기준이 없습니다. [v1.16.0 소스](https://github.com/kubernetes-sigs/karpenter/blob/v1.16.0/pkg/utils/pod/scheduling.go#L103-L109)는 노드를 띄울 대기 파드를 고를 때 우선순위를 보지 않으므로 음수 우선순위 파드에도 노드를 띄웁니다. 앞의 AWS 글은 Karpenter와 함께 -1을 썼습니다. 진짜 파드는 이 파드보다 우선순위가 높아야 밀어낼 수 있습니다. `globalDefault` PriorityClass가 없으면 PriorityClass를 적지 않은 파드는 우선순위 0이라 그대로 밀어냅니다.

클러스터 관리자 권한이 있는 내 PC에서 빈 작업 폴더를 만들고 들어갑니다.

```bash
work=$(mktemp -d) && cd "$work"
```

작업 폴더에 `reserve.yaml`로 저장합니다. CA FAQ의 예에서 네임스페이스와 요청량을 바꿨습니다. `web` 파드 하나가 CPU `500m`, 메모리 `1Gi`를 요청한다고 보고 두 개 몫을 맡습니다.

```yaml
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: overprovisioning
value: -10
globalDefault: false
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: overprovisioning
  namespace: capacity-reserve
spec:
  replicas: 2
  selector:
    matchLabels: { run: overprovisioning }
  template:
    metadata:
      labels: { run: overprovisioning }
    spec:
      priorityClassName: overprovisioning
      terminationGracePeriodSeconds: 0
      containers:
      - name: reserve-resources
        image: registry.k8s.io/pause:3.10.2
        resources:
          requests: { cpu: 500m, memory: 1Gi }
```

같은 폴더에서 만듭니다. PriorityClass는 클러스터 전체에 한 이름만 있으므로 같은 이름이 없는지 먼저 확인합니다. 이미 있으면 거기서 멈춥니다. `create`도 같은 이름이 이미 있으면 실패합니다. 아래는 `kubectl` 형식을 따른 출력입니다.

```console
$ ! kubectl get priorityclass overprovisioning >/dev/null 2>&1 &&
    kubectl create namespace capacity-reserve && kubectl create -f reserve.yaml
namespace/capacity-reserve created
priorityclass.scheduling.k8s.io/overprovisioning created
deployment.apps/overprovisioning created
```

다음에 HPA가 `web` 파드를 늘리면 같은 PC에서 밀려난 `pause` 파드를 확인합니다. 메시지는 쿠버네티스 v1.38.0 소스 형식이고 UID는 줄였습니다.

```console
$ kubectl get events -n capacity-reserve --field-selector reason=Preempted \
    -o custom-columns=MESSAGE:.message
MESSAGE
Preempted by pod ... on node worker-02
```

CA라면 `web` 파드에는 `TriggeredScaleUp`이 남지 않고, `pause` 파드 쪽에 남습니다. 노드를 기다리는 쪽이 `pause` 파드로 바뀌었다는 뜻입니다.

> [!WARNING]
> 맡아 둔 CPU `1`, 메모리 `2Gi`는 쓰지 않아도 계속 비용이 듭니다. 노드가 뜨는 몇 분 동안 늘어날 파드 수만큼만 맡습니다. 그만두려면 같은 PC에서 `kubectl scale deployment overprovisioning -n capacity-reserve --replicas=0`으로 바로 자리를 비웁니다. 실습 자원은 `kubectl delete namespace capacity-reserve && kubectl delete priorityclass overprovisioning`으로 지웁니다.
