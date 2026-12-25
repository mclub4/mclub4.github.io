---
title: "hostPort를 쓰면 왜 첫 파드부터 업데이트가 멈출까"
description: "노드마다 하나씩만 뜨는 파드 세 개를 기본 설정으로 업데이트하면 새 파드 하나가 Pending에 머무는 이유를 반올림 규칙으로 계산합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "같은 노드에서 두 파드가 같은 IP와 포트, 프로토콜로 hostPort를 쓸 수는 없습니다. 파드를 놓을 수 있는 노드 수가 파드 수와 같으면 새 파드는 놓을 곳이 없어 Pending에 머뭅니다."
  - "Deployment의 기본값은 maxSurge와 maxUnavailable 모두 25%입니다. 파드 수로 환산할 때 maxSurge는 올림하고 maxUnavailable은 내림합니다. 목표가 1~3개면 maxUnavailable이 0이라 기존 파드를 먼저 줄일 수 없습니다."
  - "배포가 기본 기한인 600초 동안 멈춰 있으면 컨트롤러는 ProgressDeadlineExceeded를 기록합니다. 자동으로 이전 버전으로 돌아가지는 않습니다. maxSurge를 0으로, maxUnavailable을 1로 바꾸면 파드가 하나 줄어든 상태에서 노드 한 대씩 업데이트합니다."
tags: [hostPort, Deployment, 롤링 업데이트, maxSurge, maxUnavailable, ProgressDeadlineExceeded]
needs: [scheduler-filter-score]
next: [daemonset-rollout, drain-pdb]
sources:
  - { t: "쿠버네티스 1.38 소스, maxSurge와 maxUnavailable의 반올림", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/deployment/util/deployment_util.go#L877-L905" }
  - { t: "쿠버네티스 1.38 소스, 옛 ReplicaSet을 줄일 수 있는 수", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/deployment/rolling.go#L80-L126" }
  - { t: "쿠버네티스 1.38 소스, 스케줄러의 NodePorts 필터", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/nodeports/node_ports.go" }
  - { t: "쿠버네티스 공식 문서, Deployment의 진행 기한과 롤링 업데이트 설정", u: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/" }
---

노드 세 대에 프록시 파드를 하나씩 띄웠습니다. 각 파드는 노드의 8080번 포트를 직접 열어 요청을 받습니다. 이미지를 바꿔 배포하자 10분 뒤에 배포 실패 메시지가 떴습니다. 기존 파드 세 개는 그대로 실행 중인데 새 파드 하나만 `Pending` 상태로 대기 중입니다.

## 시험 클러스터에서 배포가 멈추는 상황을 재현합니다

`hostPort`는 노드의 포트를 컨테이너의 포트에 연결하는 설정입니다. 한 노드에서 IP와 포트 번호, 프로토콜이 모두 같으면 파드 하나만 그 포트를 쓸 수 있습니다.

파드를 배치할 수 있는 노드가 정확히 세 대인 시험 클러스터를 준비합니다. 어느 노드에도 8080번을 `hostPort`로 쓰는 다른 파드가 없어야 합니다. 내 PC에서 `kubectl config current-context`로 시험 클러스터를 선택했는지 확인합니다.

[Pod Security](https://kubernetes.io/docs/concepts/security/pod-security-standards/)의 `baseline` 이상을 `enforce`로 적용한 클러스터에서는 hostPort 파드를 만들 수 없습니다. 첫 `rollout status`가 끝나지 않으면 `kubectl -n hostport-demo get events`에서 `FailedCreate`를 확인합니다.

같은 PC에서 빈 네임스페이스를 만들고 Deployment를 배포합니다. 쿠버네티스 시험용 이미지 `agnhost` 2.68.0의 `netexec`가 8080번 포트로 HTTP 요청을 받습니다. `strategy`를 적지 않았으니 기본값을 씁니다.

```bash
(
set -e
kubectl create namespace hostport-demo
kubectl -n hostport-demo apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: edge
spec:
  replicas: 3
  selector:
    matchLabels:
      app: edge
  template:
    metadata:
      labels:
        app: edge
    spec:
      containers:
        - name: edge
          image: registry.k8s.io/e2e-test-images/agnhost:2.68.0
          args: ["netexec", "--http-port=8080"]
          ports:
            - containerPort: 8080
              hostPort: 8080
EOF
kubectl -n hostport-demo rollout status deployment/edge
)
```

같은 이름의 네임스페이스가 이미 있으면 첫 명령에서 멈춥니다. 마지막 명령의 출력이 `deployment "edge" successfully rolled out`이면 노드마다 파드가 하나씩 뜬 상태입니다.

이제 같은 PC에서 이미지를 바꾸지 않고 다시 배포합니다. `rollout restart`는 파드 템플릿에 재시작 시각을 기록해 새 버전을 만듭니다. 아래는 kubectl 1.38 소스의 출력 형식에 맞춘 예시입니다.

```console
$ kubectl -n hostport-demo rollout restart deployment/edge
deployment.apps/edge restarted
$ kubectl -n hostport-demo rollout status deployment/edge
Waiting for deployment "edge" rollout to finish: 1 out of 3 new replicas have been updated...
error: deployment "edge" exceeded its progress deadline
```

`rollout status`가 `1 out of 3`을 출력한 뒤 10분 동안 아무 변화가 없습니다. 그러다 진행 기한을 넘겼다는 오류와 함께 종료 코드 1을 반환합니다.

## 스케줄러는 포트가 비어 있는 노드를 찾지 못합니다

같은 PC에서 배치 실패 이벤트의 메시지만 확인합니다. 아래는 노드 세 대를 기준으로 스케줄러 1.38 소스의 문구를 쓴 예시입니다. 긴 줄은 나눴습니다.

```console
$ kubectl -n hostport-demo get events --field-selector reason=FailedScheduling \
    -o jsonpath='{range .items[*]}{.message}{"\n"}{end}'
0/3 nodes are available: 3 node(s) didn't have free ports for the requested pod ports.
preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.
```

첫 줄을 보면 새 파드를 배치할 노드가 없습니다. 노드마다 기존 파드가 8080/TCP를 쓰고 있어 스케줄러의 `NodePorts` 플러그인이 [Filter 단계](/posts/scheduler-filter-score/)에서 세 노드를 모두 제외했습니다.

둘째 줄은 내보낼 수 있는(우선순위가 낮은) 파드가 없어 선점할 수 없다는 뜻입니다. 여기서는 새 파드와 기존 파드의 우선순위가 같기 때문입니다.

노드의 네트워크를 공유하는 파드(`hostNetwork: true`)도 같은 검사를 받습니다. API 서버가 `ports`에 적힌 `containerPort` 값을 `hostPort`에 넣기 때문입니다. `ports`를 생략하면 스케줄러는 포트 충돌을 감지하지 못하고 새 파드를 배치합니다. 이때 새 파드의 프로그램이 노드에서 포트를 열지 못해 실행에 실패할 수 있습니다.

파드 반친화(`podAntiAffinity`) 규칙으로 노드마다 파드를 하나만 허용해도 같은 단계에서 배치가 막힙니다. 이때는 `didn't match pod anti-affinity rules`라는 메시지가 나옵니다.

## 기존 파드를 먼저 줄이지 않는 이유

`maxSurge`는 목표 파드 수(`replicas`)를 얼마나 초과할 수 있는지 정합니다. `maxUnavailable`은 업데이트 중에 사용할 수 없는 파드 수의 상한입니다. 둘 다 기본값은 25%입니다. 쿠버네티스는 백분율을 [파드 수로 바꿀 때](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apimachinery/pkg/util/intstr/intstr.go#L184-L200) `maxSurge`는 올림하고 `maxUnavailable`은 내림합니다.

목표 파드 수가 세 개라면 3 × 0.25 = 0.75입니다. 올림하면 `maxSurge`는 1이고, 내림하면 `maxUnavailable`은 0입니다. 그래서 Deployment 컨트롤러는 기존 파드 세 개를 그대로 두고 새 파드 하나를 먼저 만듭니다.

ReplicaSet은 같은 템플릿으로 만든 파드 수를 일정하게 유지합니다. 기존 ReplicaSet을 줄일 수 있는 수는 소스에서 아래처럼 셉니다. 최소 가용 파드 수는 목표 파드 수에서 `maxUnavailable`을 뺀 값입니다.

| 항목 | 값 |
| --- | --- |
| 지금 있는 파드 | 기존 파드 3 + 새 파드 1 = 4 |
| 최소 가용 파드 수 | 3 − 0 = 3 |
| 아직 쓸 수 없는 새 파드 | 1 |
| 줄일 수 있는 기존 파드 | 4 − 3 − 1 = 0 |

새 파드를 배치하려면 기존 파드가 포트를 비워야 합니다. 그런데 기존 파드를 줄이려면 먼저 새 파드를 사용할 수 있어야 합니다. 이 때문에 업데이트가 멈춥니다.

목표 파드 수가 한 개나 두 개이고 노드 수도 그와 같다면 결과는 같습니다. 0.25와 0.5를 내림하면 둘 다 0입니다. 목표 파드 수가 네 개 이상이면 `maxUnavailable`이 1 이상이므로 기존 파드를 먼저 종료할 수 있습니다. 그동안 새 파드 하나는 `Pending`으로 기다리다가 포트가 비면 그 노드에 들어갑니다.

## 600초가 지나도 이전 버전으로 자동 복구되지 않습니다

`progressDeadlineSeconds`는 배포가 더 진행되지 않을 때 컨트롤러가 기다리는 최대 시간입니다. 기본값은 600초입니다. [공식 문서](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment)에 따르면 이 시간이 지나도 컨트롤러는 Deployment 상태에 실패 사유만 기록합니다.

같은 PC에서 `Progressing` 조건에 기록된 사유를 확인합니다. 아래 출력은 컨트롤러 소스에 정의된 사유 이름입니다.

```console
$ kubectl -n hostport-demo get deployment edge \
    -o jsonpath='{.status.conditions[?(@.type=="Progressing")].reason}{"\n"}'
ProgressDeadlineExceeded
```

기존 파드 세 개가 최소 가용 파드 수를 충족하므로 `Available` 조건은 `True`로 유지됩니다. 서비스도 기존 버전으로 계속 요청을 처리합니다. 새 버전 배포를 취소하려면 `kubectl rollout undo`로 이전 템플릿을 복원합니다.

## 업데이트가 멈추지 않게 하는 세 가지 방법

| 방법 | 업데이트 중 쓸 수 있는 파드 | 적용 조건과 특징 |
| --- | --- | --- |
| `maxSurge: 0`, `maxUnavailable: 1` | 2개 | 설정만 바꿉니다 |
| [DaemonSet](/posts/daemonset-rollout/)으로 바꾸기 | 기본 설정에서는 노드 수 − 1개 | 조건에 맞는 노드마다 하나씩 뜹니다 |
| 노드 한 대 더 두기 | 3개 | 다른 배치 조건도 충족하는 빈 노드가 있어야 합니다 |

노드를 한 대 더 두면 새 파드가 빈 노드에 먼저 뜹니다. 기존 파드가 하나 빠질 때마다 그 노드가 다음 새 파드의 자리가 됩니다. 대신 노드 한 대를 늘 비워 둬야 합니다. DaemonSet은 노드 수만큼 파드가 생기므로 노드마다 하나씩 띄우려던 경우에 맞습니다.

```compare
title: 파드 세 개, 노드 세 대에서 업데이트할 때
panels:
  - t: 기본값
    tone: red
    sub: maxSurge 1, maxUnavailable 0
    steps:
      - 새 파드 생성 | 8080이 빈 노드가 없어 Pending
      - 옛 파드 유지 | 줄일 수 있는 수가 0
      - 600초 뒤 | ProgressDeadlineExceeded만 기록
  - t: 먼저 줄이기
    tone: green
    sub: maxSurge 0, maxUnavailable 1
    steps:
      - 옛 파드 종료 | 한 노드의 8080이 빕니다
      - 새 파드 배치 | 빈 노드에 들어가 준비됩니다
      - 다음 노드 | 세 노드를 차례로 바꿉니다
```

같은 PC에서 배포가 멈춘 Deployment의 설정을 바꿉니다. 아래는 kubectl 1.38 소스의 출력 형식에 맞춘 예시입니다.

```console
$ kubectl -n hostport-demo patch deployment edge \
    -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":0,"maxUnavailable":1}}}}'
deployment.apps/edge patched
```

컨트롤러가 기존 파드 하나를 종료하면 스케줄러가 그 노드에 `Pending` 상태이던 새 파드를 배치합니다. 잠시 기다렸다가 같은 PC에서 `Progressing` 조건을 다시 확인합니다.

```console
$ kubectl -n hostport-demo get deployment edge \
    -o jsonpath='{.status.conditions[?(@.type=="Progressing")].reason}{"\n"}'
NewReplicaSetAvailable
```

`NewReplicaSetAvailable`이 나오면 새 ReplicaSet의 파드를 모두 사용할 수 있습니다. `ReplicaSetUpdated`가 나오면 아직 업데이트 중이므로 조금 더 기다립니다. 시험이 끝나면 같은 PC에서 `kubectl delete namespace hostport-demo`로 시험용 네임스페이스를 삭제합니다.

> [!WARNING]
> 파드를 교체하는 동안 해당 노드의 8080번 포트가 잠시 닫힙니다. 노드 주소로 요청을 보내는 로드밸런서가 있다면 상태 검사로 해당 노드를 먼저 제외하는지 확인합니다.
