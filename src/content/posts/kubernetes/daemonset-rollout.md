---
title: "DaemonSet은 한 번에 몇 대의 노드에서 파드를 교체할까"
description: "maxUnavailable과 maxSurge로 한 번에 파드를 교체할 노드 수를 계산하고, OnDelete로 교체 순서를 정합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "RollingUpdate의 기본값은 maxUnavailable 1, maxSurge 0입니다. 노드 한 대에서 기존 파드를 지우고 새 파드가 준비되면 다음 노드로 넘어갑니다."
  - "DaemonSet은 maxUnavailable을 백분율로 지정하면 계산 결과를 올림합니다. 대상 노드가 10대이고 설정값이 25%면 한 번에 최대 세 대에서 파드를 교체합니다. Deployment는 내림하므로 같은 비율이면 파드 10개 중 두 개가 한도입니다."
  - "maxSurge로 새 파드를 먼저 띄우려면 maxUnavailable을 0으로 지정해야 합니다. 이때 같은 hostPort를 쓰는 DaemonSet에서는 새 파드가 그 노드에 뜨지 못해 업데이트가 멈춥니다."
tags: [DaemonSet, 롤링 업데이트, maxUnavailable, maxSurge, OnDelete, minReadySeconds]
needs: [pod-deployment-service, hostport-rollout]
next: [drain-pdb]
sources:
  - { t: "쿠버네티스 1.38 API, RollingUpdateDaemonSet 필드 설명", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/apps/v1/types.go#L739-L778" }
  - { t: "쿠버네티스 1.38 소스, DaemonSet 롤링 업데이트", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/daemon/update.go#L46-L265" }
  - { t: "쿠버네티스 1.38 소스, maxSurge와 maxUnavailable 검증", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/apis/apps/validation/validation.go#L473-L495" }
  - { t: "쿠버네티스 공식 문서, DaemonSet 롤링 업데이트", u: "https://kubernetes.io/docs/tasks/manage-daemon/update-daemon-set/" }
  - { t: "KEP-1591, DaemonSet의 maxSurge와 hostPort 충돌", u: "https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-apps/1591-daemonset-surge/README.md" }
---

노드 10대에 네트워크 에이전트가 하나씩 떠 있습니다. 업데이트를 빨리 끝내려고 `maxUnavailable: 25%`로 설정했습니다. Deployment처럼 두 대씩 교체할 줄 알았는데 세 대에서 에이전트가 한꺼번에 멈춥니다.

## 업데이트가 얼마나 진행됐는지 노드 수로 확인합니다

DaemonSet은 조건에 맞는 노드마다 파드를 하나씩 띄우는 자원입니다. 예를 들어 컨트롤 플레인 노드에는 파드 배치를 제한하는 `taint`가 있을 수 있습니다. DaemonSet의 파드가 이 `taint`를 허용하지 않으면 해당 노드는 대상에서 빠집니다. 파드 수는 대상 노드 수로 정해지므로 [Deployment](/posts/pod-deployment-service/)와 달리 파드 수를 지정하는 `replicas` 필드가 없습니다.

시험 클러스터에 연결한 내 PC에서 빈 네임스페이스를 만들고 DaemonSet을 배포합니다. 컨테이너에서는 `agnhost` 2.68.0 이미지의 `netexec`를 실행합니다. 준비 상태 검사에서 `/readyz`가 HTTP 200을 반환하면 파드가 준비됐다고 봅니다.

괄호로 묶은 하위 셸은 같은 이름의 네임스페이스가 이미 있어 만들기에 실패하면 배포하지 않고 끝납니다.

```bash
(
set -e
kubectl create namespace ds-demo
kubectl -n ds-demo apply -f - <<'EOF'
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: node-agent
spec:
  selector:
    matchLabels:
      app: node-agent
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 25%
  template:
    metadata:
      labels:
        app: node-agent
    spec:
      containers:
        - name: agent
          image: registry.k8s.io/e2e-test-images/agnhost:2.68.0
          args: ["netexec", "--http-port=8080"]
          readinessProbe:
            httpGet:
              path: /readyz
              port: 8080
EOF
kubectl -n ds-demo rollout status daemonset/node-agent
)
```

대상 노드마다 파드가 뜨면 같은 PC에서 다시 배포합니다. 아래는 kubectl 1.38 소스의 출력 형식에 맞춘 예시입니다. 대상 노드는 10대입니다.

```console
$ kubectl -n ds-demo rollout restart daemonset/node-agent
daemonset.apps/node-agent restarted
$ kubectl -n ds-demo rollout status daemonset/node-agent
Waiting for daemon set "node-agent" rollout to finish: 0 out of 10 new pods have been updated...
Waiting for daemon set "node-agent" rollout to finish: 3 out of 10 new pods have been updated...
...
Waiting for daemon set "node-agent" rollout to finish: 7 of 10 updated pods are available...
daemon set "node-agent" successfully rolled out
```

`10`은 DaemonSet이 파드를 띄워야 할 노드 수(`desiredNumberScheduled`)입니다. `3 out of 10`은 노드 세 대에 새 파드가 떴다는 뜻입니다. `7 of 10`은 노드 일곱 대에서 파드를 사용할 수 있다는 뜻입니다.

`maxUnavailable`은 업데이트 중에 파드를 사용할 수 없는 노드 수의 상한입니다. 이 예시에서는 그 상한이 세 대입니다.

## DaemonSet은 백분율로 계산한 노드 수를 올림합니다

파드 교체를 관리하는 DaemonSet 컨트롤러는 대상 노드 수에 `maxUnavailable`의 백분율을 곱합니다. 결과가 정수가 아니면 [올림](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/daemon/util/daemonset_util.go#L150-L162)합니다. 노드 10대의 25%는 10 × 0.25 = 2.5이므로 세 대입니다. Deployment는 계산 결과를 [내림](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/deployment/util/deployment_util.go#L886-L904)하므로 파드 10개의 25%를 두 개로 계산합니다([Deployment 글](/posts/hostport-rollout/)).

| 파드를 띄울 노드 | 설정 | DaemonSet | 파드 수가 같은 Deployment |
| --- | --- | --- | --- |
| 10대 | 25% | 2.5 올림 = 3 | 2.5 내림 = 2 |
| 5대 | 10% | 0.5 올림 = 1 | 0.5 내림 = 0 |
| 3대 | 50% | 1.5 올림 = 2 | 1.5 내림 = 1 |

새 파드를 먼저 띄울 수 있는 노드 수는 `maxSurge`로 정합니다. 예시에서는 이 값을 생략했으므로 기본값인 0을 씁니다.

이때 컨트롤러는 기존 파드를 먼저 지우고 같은 노드에 새 파드를 만듭니다. 파드를 사용할 수 없는 노드 수가 `maxUnavailable`을 넘지 않도록 삭제할 파드 수를 조절합니다. 업데이트 전부터 파드가 준비되지 않은 노드도 이 한도에 포함합니다. 이런 노드의 옛 파드는 한도와 관계없이 [먼저 교체](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/daemon/update.go#L94-L104)하고, 그만큼 다른 노드에서 교체할 수 있는 수가 줄어듭니다.

```flow
title: maxSurge가 0일 때 한 노드에서 일어나는 일
steps:
  - t: 옛 파드 삭제
    d: maxUnavailable 안에서 고릅니다
    tone: orange
  - t: 새 파드 생성
    d: 이 노드에는 아직 에이전트가 없습니다
    tone: red
  - t: 준비 확인
    d: Ready가 minReadySeconds만큼 이어짐
    tone: blue
  - t: 다음 노드
    d: 쓸 수 있는 파드로 셉니다
    tone: green
```

Helm 차트에 따라 기본값이 다를 수 있습니다. 예를 들어 [Cilium 1.20.6 차트](https://github.com/cilium/cilium/blob/v1.20.6/install/kubernetes/cilium/values.yaml#L436-L444)에서는 `maxUnavailable: 2`로 설정합니다. 설치한 DaemonSet의 설정값을 확인합니다.

## 새 파드를 먼저 띄우려면 maxSurge를 설정합니다

`maxSurge`를 1로 설정하면 한 번에 노드 한 대에서 기존 파드를 그대로 두고 새 파드를 띄웁니다. 새 파드가 준비되면 컨트롤러가 그 노드의 기존 파드를 지웁니다.

`maxSurge`와 `maxUnavailable` 중 하나만 0이어야 합니다. 따라서 아래처럼 `maxSurge`를 1로 설정할 때는 `maxUnavailable`을 0으로 명시해야 합니다. 생략하면 기본값 1이 적용됩니다. 그러면 API 서버가 `may not be set when maxUnavailable is non-zero` 오류를 내고 요청을 거부합니다.

```yaml
spec:
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0
      maxSurge: 1
```

두 파드가 같은 노드에서 함께 실행되는 동안에는 자원 사용량이 두 배까지 늘어날 수 있습니다.

두 파드가 `hostPort`로 같은 노드 포트를 요청하면 [스케줄러가 해당 노드를 배치 대상에서 제외합니다](/posts/hostport-rollout/). 새 파드는 노드에 배치되지 못한 채 `Pending` 상태로 남습니다. 컨트롤러는 새 파드가 준비될 때까지 기존 파드를 지우지 않으므로 업데이트가 멈춥니다. 쿠버네티스 1.38은 설정을 검증할 때 `maxSurge`와 `hostPort`를 함께 써도 오류를 내지 않습니다.

`hostNetwork`로 노드의 네트워크를 공유하면서 `ports`를 생략하면 새 파드가 뜬 뒤 포트를 열지 못해 재시작을 반복할 수 있습니다.

DaemonSet에는 `progressDeadlineSeconds`가 없습니다. 업데이트가 멈추면 `rollout status`는 계속 기다립니다. `--timeout=10m`처럼 대기 시간을 정해 둡니다.

## OnDelete로 파드 교체 순서를 직접 정합니다

`updateStrategy.type`을 `OnDelete`로 설정하면 컨트롤러가 기존 파드를 자동으로 지우지 않습니다. 직접 파드를 지우면 해당 노드에 새 파드가 뜹니다. 예를 들어 노드에서 다른 파드를 내보내는 [drain](/posts/drain-pdb/) 작업을 마친 뒤 에이전트를 교체할 수 있습니다. 이때 `rollout status`를 실행하면 `RollingUpdate`에서만 쓸 수 있다는 오류가 납니다.

`kubectl rollout pause`는 Deployment만 지원합니다. DaemonSet 업데이트 도중 `OnDelete`로 바꾸면 컨트롤러가 다음 노드의 기존 파드를 지우지 않습니다. 이미 교체를 마친 노드에서는 새 파드가 계속 실행됩니다.

## 노드의 기본 기능을 맡은 에이전트는 한 대씩 교체합니다

네트워크 에이전트나 저장소(CSI) 에이전트의 파드가 빠진 노드에서는 그 에이전트가 맡은 일이 멈추거나 재시도하며 늦어집니다. 새 파드의 네트워크 설정이나 볼륨 마운트가 그 예입니다. `maxUnavailable`이 3이면 이런 노드가 한 번에 세 대까지 생깁니다.

새 버전의 에이전트가 준비 상태 검사를 통과해도 제 기능을 못 할 수 있습니다. 이때도 컨트롤러는 다음 세 대에서 파드를 교체합니다. 교체가 계속되면 결국 모든 노드에서 같은 문제가 생깁니다.

그래서 이런 에이전트는 노드 한 대씩 교체하고 `minReadySeconds`를 설정합니다. `minReadySeconds`는 새 파드가 준비 상태(`Ready`)를 유지해야 하는 최소 시간(초)입니다. 이 시간이 지나면 컨트롤러는 새 파드를 사용할 수 있다고 판단합니다. 그 안에 컨테이너가 종료되면 컨트롤러는 다음 노드로 넘어가지 않습니다.

같은 PC에서 `maxUnavailable`을 1로, `minReadySeconds`를 30초로 설정합니다. 두 값만 바꿔서는 파드가 교체되지 않으므로 다시 배포합니다. 아래 출력은 kubectl 1.38 소스의 형식에 맞춘 예시입니다.

```console
$ kubectl -n ds-demo patch daemonset node-agent \
    -p '{"spec":{"minReadySeconds":30,"updateStrategy":{"rollingUpdate":{"maxUnavailable":1}}}}'
daemonset.apps/node-agent patched
$ kubectl -n ds-demo rollout restart daemonset/node-agent
daemonset.apps/node-agent restarted
$ kubectl -n ds-demo rollout status daemonset/node-agent --timeout=15m
Waiting for daemon set "node-agent" rollout to finish: 0 out of 10 new pods have been updated...
Waiting for daemon set "node-agent" rollout to finish: 1 out of 10 new pods have been updated...
...
daemon set "node-agent" successfully rolled out
```

이번에는 새 파드가 뜬 노드 수가 한 대씩 늘어납니다. 노드마다 30초 넘게 기다리므로 10대면 300초 넘게 걸립니다. 같은 PC에서 다음 두 값을 확인합니다.

```console
$ kubectl -n ds-demo get daemonset node-agent \
    -o jsonpath='{.status.updatedNumberScheduled} {.status.numberAvailable}{"\n"}'
10 10
```

첫 번째 값은 새 파드가 뜬 노드 수입니다. 두 번째 값은 파드를 사용할 수 있는 노드 수입니다. 두 값이 모두 대상 노드 수인 10과 같으면 업데이트가 끝난 상태입니다.

새 버전에 문제가 있으면 이전 파드 템플릿으로 되돌립니다. 같은 PC에서 `kubectl -n ds-demo rollout undo daemonset/node-agent`를 실행합니다. 시험을 마치면 `kubectl delete namespace ds-demo`로 시험용 네임스페이스를 삭제합니다.
