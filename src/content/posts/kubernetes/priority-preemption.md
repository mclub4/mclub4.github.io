---
title: "PriorityClass가 높은 파드는 누구를 밀어낼까"
description: "새 파드를 배치할 자리가 없을 때 스케줄러가 어느 노드에서 어떤 파드를 내보내는지 쿠버네티스 소스 코드로 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "스케줄러는 새 파드를 배치할 자리가 없으면 우선순위가 더 낮은 파드를 내보내 자리를 확보할 수 있습니다. 이를 선점이라고 합니다."
  - "v1.38 기본 스케줄러는 PDB 위반이 가장 적은 노드를 우선합니다. PDB를 지킬 수 있는 후보가 없어도 선점할 수 있습니다."
  - "preemptionPolicy가 Never인 파드는 대기열에서만 앞섭니다. 관리자는 ResourceQuota로 우선순위가 높은 클래스를 쓸 네임스페이스를 제한할 수 있습니다."
tags: [PriorityClass, 선점, preemption, nominatedNodeName, PDB, 스케줄러]
needs: [scheduler-filter-score, quota-limitrange]
next: [qos-eviction, drain-pdb]
sources:
  - { t: "쿠버네티스 문서, Pod Priority and Preemption", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/" }
  - { t: "쿠버네티스 v1.38.0 소스, 노드마다 희생 파드 고르기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/defaultpreemption/default_preemption.go#L287-L436" }
  - { t: "쿠버네티스 v1.38.0 소스, 선점할 노드 하나 고르기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/preemption/preemption.go#L370-L466" }
  - { t: "쿠버네티스 문서, 우선순위 클래스 사용을 쿼터로 제한하기", u: "https://kubernetes.io/docs/concepts/policy/resource-quotas/#limit-priority-class-consumption-by-default" }
---

결제 API 파드를 하나 더 띄워야 합니다. 두 노드 모두 CPU 요청량으로 꽉 차서 이대로라면 새 파드는 `Pending` 상태로 기다려야 합니다. 우선순위가 높은 클래스로 결제 파드를 만들자 다른 팀의 리포트 파드 하나만 사라집니다. 그 자리에 결제 파드가 뜹니다.

## 우선순위는 숫자로 정합니다

PriorityClass는 우선순위에 이름을 붙인 클러스터 공통 설정입니다. 따로 제한하지 않으면 어느 네임스페이스에서든 쓸 수 있습니다.

클러스터 관리자 권한이 있는 내 PC에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
```

공식 예시에서 이름과 설명을 바꿨습니다. 작업 폴더에 `web-high.yaml`로 저장합니다.

```yaml
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: web-high
value: 1000000
globalDefault: false
description: "결제와 로그인 API에만 씁니다."
```

정수인 `value`가 클수록 우선순위가 높습니다. 사용자는 10억(1,000,000,000)까지 지정할 수 있습니다. 기본 제공 클래스인 `system-cluster-critical`은 20억, `system-node-critical`은 20억 1,000입니다.

`web-high` 클래스를 만든 뒤 새 파드의 `spec`에 `priorityClassName: web-high`를 적습니다. API 서버의 Priority 승인 플러그인이 `spec.priority`에 1000000을 넣습니다. 클래스가 없으면 파드 생성을 거절합니다.

클래스 이름을 생략하면 `globalDefault: true`인 클래스의 값을 씁니다. 그런 클래스도 없으면 우선순위는 0입니다.

## 어떤 파드를 내보낼까요?

[Filter](/posts/scheduler-filter-score/) 단계에서 배치할 노드를 찾지 못하면 스케줄러는 **선점**을 검토합니다. 우선순위가 더 낮은 파드를 내보내 자리를 만드는 방식입니다.

파드를 내보내도 소용없는 노드는 건너뜁니다. 새 파드가 허용하지 않는 배치 제한(taint)이 있거나 필수 노드 조건(node affinity)이 맞지 않는 경우입니다.

각 노드에서 우선순위가 더 낮은 파드를 모두 뺐다고 가정합니다. 그래도 자리가 없으면 그 노드는 제외합니다. 자리가 나면 뺀 파드를 하나씩 다시 넣어 봅니다. 다시 넣었을 때 새 파드를 배치할 수 없으면 그 파드를 **희생 파드**로 정합니다.

PDB(PodDisruptionBudget)는 정비 등으로 동시에 중단해도 되는 파드 수를 제한합니다. 스케줄러는 내보내면 PDB를 어길 파드부터 다시 넣어 봅니다. 나머지는 그다음입니다. 양쪽 모두 우선순위가 높은 파드부터 시도합니다.

결제 파드는 우선순위가 1000000이고 CPU 2코어를 요청합니다. 두 노드 모두 기존 파드가 할당 가능한 4코어를 전부 요청한 상태입니다.

```compare
title: 우선순위 0인 파드만 희생 후보입니다
panels:
  - t: worker-01
    sub: "batch-1, batch-2 각 1코어, api 2코어"
    steps:
      - 우선순위 0 | batch-1과 batch-2를 지우면 2코어
      - 희생 파드 2개 | 가장 높은 우선순위 0
  - t: worker-02
    tone: green
    sub: "report 2코어, api-2 2코어"
    steps:
      - 우선순위 0 | report를 지우면 2코어
      - 희생 파드 1개 | 가장 높은 우선순위 0
foot: api와 api-2는 결제 파드와 같은 1000000이라 지울 수 없습니다. PDB는 없다고 봅니다.
```

v1.38.0 기본 스케줄러는 동점일 때만 다음 단계로 넘어갑니다.

| 순서 | 노드별 비교 항목 | 선택 기준 | 예시 |
| --- | --- | --- | --- |
| 1 | PDB를 어기는 희생 파드 수 | 최소 | 둘 다 0개 |
| 2 | 희생 파드의 최고 우선순위 | 최소 | 둘 다 0 |
| 3 | 보정한 우선순위의 합 | 최소 | worker-02 |
| 4 | 희생 파드 수 | 최소 | |
| 5 | 최고 우선순위의 희생 파드 중 가장 이른 시작 시각 | 가장 늦은 시각 | |
| 6 | 남은 후보 목록의 순서 | 첫 번째 | |

3번에서는 희생 파드마다 우선순위에 2³¹을 더한 뒤 합산합니다. 같은 음수를 그대로 더하면 많이 내보낼수록 합이 작아지기 때문입니다.

희생 파드의 우선순위는 모두 0입니다. `worker-01`은 2 × 2³¹, `worker-02`는 1 × 2³¹이라 3번에서 `worker-02`가 뽑힙니다.

## 지명한 노드에 꼭 배치할까요?

스케줄러는 결제 파드의 `status.nominatedNodeName`에 `worker-02`를 적습니다. 기본 설정에서는 리포트 파드 삭제를 비동기로 처리합니다. 삭제 요청 전에 `DisruptionTarget` 조건을 추가하고 사유를 `PreemptionByScheduler`로 기록합니다.

리포트 파드가 종료되면 자리가 납니다. 기본 종료 유예 시간은 30초입니다.

내 PC에서 현재 네임스페이스의 결제 파드 `pay`를 조회합니다. `kubectl` 소스의 출력 형식을 따른 예시입니다.

```console
$ kubectl get pod pay -o custom-columns=NODE:.spec.nodeName,NOM:.status.nominatedNodeName
NODE     NOM
<none>   worker-02
```

`NOM`은 지명한 노드입니다. 실제 배치 노드를 표시하는 `NODE`는 비어 있습니다. 그사이 다른 노드에 자리가 나면 결제 파드가 그쪽에 뜰 수도 있습니다. 더 높은 우선순위의 파드에 `worker-02`를 내주면 스케줄러는 지명을 취소합니다.

같은 PC에서 `team-a`의 `Preempted` 이벤트를 조회합니다. v1.38.0 소스의 형식을 따랐습니다. 경과 시간과 결제 파드의 고유 식별자(UID)는 `...`로 줄였습니다.

```console
$ kubectl get events -n team-a --field-selector reason=Preempted
LAST SEEN   TYPE     REASON      OBJECT       MESSAGE
...         Normal   Preempted   pod/report   Preempted by pod ... on node worker-02
```

`OBJECT`에 밀려난 리포트 파드가 보입니다. Deployment가 관리하는 파드라면 대체 파드가 생깁니다. 자리가 없으면 `Pending` 상태로 기다립니다.

## 선점할 때는 PDB를 어길 수 있습니다

[`kubectl drain`](/posts/drain-pdb/)은 기본적으로 PDB 때문에 파드를 내보낼 수 없으면 잠시 후 다시 시도합니다. 스케줄러는 PDB를 지킬 수 있는 노드를 우선합니다. 그런 후보가 없어도 선점할 수 있습니다.

희생 파드를 고를 때는 서비스 품질(QoS) 등급을 따지지 않습니다. `Guaranteed` 파드도 우선순위가 낮으면 밀려날 수 있습니다.

## 대기 순서만 앞당기려면 어떻게 할까요?

클래스에 `preemptionPolicy: Never`를 지정합니다.

```yaml
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: batch-first
value: 500000
preemptionPolicy: Never
description: "대기열에서만 앞섭니다."
```

`batch-first` 파드는 대기열에서만 앞서고 다른 파드를 밀어내지 않습니다. 자리가 없어 재시도를 기다리는 동안 우선순위가 낮은 파드가 먼저 배치될 수도 있습니다.

우선순위가 더 높은 파드는 이 파드도 선점할 수 있습니다. 기본값 `PreemptLowerPriority`를 쓰면 자신보다 우선순위가 낮은 파드를 선점할 수 있습니다.

## 클래스 사용을 팀별로 제한합니다

v1.38의 Priority 승인 플러그인은 네임스페이스별로 클래스 사용을 제한하지 않습니다. 어느 팀이든 `web-high`나 `system-cluster-critical`을 적으면 다른 팀 파드를 밀어낼 수 있습니다. 다른 팀 파드가 밀려나지 않도록 [ResourceQuota](/posts/quota-limitrange/)로 제한할 수 있습니다.

`web-high`에 맞는 쿼터가 있는 네임스페이스에서만 이 클래스를 허용합니다. 컨트롤 플레인 노드에서 `kube-apiserver`의 `--admission-control-config-file` 옵션에 다음 설정 파일의 경로를 지정합니다.

```yaml
apiVersion: apiserver.config.k8s.io/v1
kind: AdmissionConfiguration
plugins:
  - name: "ResourceQuota"
    configuration:
      apiVersion: apiserver.config.k8s.io/v1
      kind: ResourceQuotaConfiguration
      limitedResources:
        - resource: pods
          matchScopes:
            - scopeName: PriorityClass
              operator: In
              values: ["web-high"]
```

`team-b`에만 쿼터를 만듭니다. 내 PC의 작업 폴더에 `web-high-quota.yaml`을 저장하고 `kubectl apply -f web-high-quota.yaml`을 실행합니다.

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: web-high-pods
  namespace: team-b
spec:
  hard:
    pods: "10"
  scopeSelector:
    matchExpressions:
      - scopeName: PriorityClass
        operator: In
        values: ["web-high"]
```

`team-b`의 `web-high` 파드는 `Pending` 상태까지 포함해 최대 10개입니다. 승인 설정을 적용하면 해당 쿼터가 없는 네임스페이스에서는 `web-high` 파드를 만들 수 없습니다.

> [!WARNING]
> 시험 클러스터에서 먼저 확인합니다. 승인 설정을 적용하려면 API 서버를 다시 시작해야 합니다.
>
> `values`에 `system-cluster-critical`이나 `system-node-critical`을 넣기 전에 그 클래스를 쓰는 네임스페이스에 쿼터를 만듭니다. kubeadm으로 설치한 CoreDNS는 `kube-system`에서 `system-cluster-critical`을 씁니다. 쿼터 없이 이 클래스를 제한하면 CoreDNS 파드를 새로 만들 수 없습니다.
