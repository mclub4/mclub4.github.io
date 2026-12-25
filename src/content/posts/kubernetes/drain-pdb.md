---
title: "노드 한 대를 비우는데 왜 drain이 멈출까"
description: "웹 파드 세 개 중 하나가 아직 준비 중일 때, 다른 노드의 파드를 내보낼 수 있는지 PDB에서 확인합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "웹 파드 세 개 중 두 개만 준비됐고 PDB가 요구하는 최소 수도 두 개라면, `drain`은 그 둘 중 하나를 내보낼 수 없습니다."
  - "같은 PDB가 고른 파드는 다른 노드에 있어도 함께 셉니다. 준비된 파드를 지금 몇 개 더 내보낼 수 있는지는 `disruptionsAllowed`에서 확인합니다."
tags: [kubectl drain, PodDisruptionBudget, PDB, 퇴거, minAvailable, maxUnavailable]
needs: [probes, pod-deployment-service]
next: [graceful-shutdown-502, spread-pods, kubeadm-upgrade]
sources:
  - { t: "Kubernetes 문서, Disruptions", u: "https://kubernetes.io/docs/concepts/workloads/pods/disruptions/" }
  - { t: "Kubernetes 실습, Specifying a Disruption Budget for your Application", u: "https://kubernetes.io/docs/tasks/run-application/configure-pdb/" }
  - { t: "Kubernetes API 이전 안내, policy/v1을 지원하는 버전", u: "https://kubernetes.io/docs/reference/using-api/deprecation-guide/#poddisruptionbudget" }
  - { t: "Kubernetes v1.38.0 소스, 준비된 파드 수와 퇴거 허용 수 계산", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/disruption/disruption.go#L773-L1075" }
  - { t: "Kubernetes v1.38.0 소스, API 서버가 퇴거를 허용하는 조건", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/registry/core/pod/storage/eviction.go#L130-L512" }
---

웹 앱을 서버 세 대에 하나씩 띄웠습니다. 오늘 점검할 곳은 첫 번째 서버입니다. 이 서버에서 앱을 내리려는데 쿠버네티스가 자꾸 거절합니다. 정작 요청을 받지 못하는 건 세 번째 서버의 앱입니다.

## 점검 전에 숫자 세 개를 봅니다

노드를 비울 때는 `kubectl drain`을 실행합니다. 이 명령은 쿠버네티스 API 서버에 파드를 내보내 달라고 요청합니다. 노드 점검 등 미리 계획한 작업 때문에 파드를 내보내는 일을 자발적 중단(voluntary disruption)이라고 합니다.

파드를 내보낸 뒤에도 남은 파드 중 최소 몇 개가 요청을 받을 수 있어야 할까요? 이 기준을 정하는 설정이 PodDisruptionBudget(PDB)입니다. 쿠버네티스 v1.21부터 PDB에 `policy/v1`을 쓸 수 있습니다.

먼저 파드 세 개가 모두 준비됐을 때를 보겠습니다. 클러스터에 연결한 관리 PC에서 앱과 같은 네임스페이스의 PDB를 조회합니다. 아래는 쿠버네티스 공식 문서에 나온 `zk-pdb`의 출력 중 일부입니다.

```console
$ kubectl get poddisruptionbudgets zk-pdb -o yaml
...
status:
  currentHealthy: 3
  desiredHealthy: 2
  disruptionsAllowed: 1
...
```

`currentHealthy`는 지금 준비된 파드 수이고 `desiredHealthy`는 퇴거 뒤에도 필요한 최소 개수입니다. 세 개 중 두 개를 남겨야 하니 하나를 내보낼 수 있습니다. 맨 아래 `disruptionsAllowed`가 1인 이유입니다.

## 다른 노드의 파드도 함께 셉니다

처음의 웹 앱으로 돌아가 봅니다. 첫 번째 노드부터 차례로 웹 파드 A, B, C가 하나씩 있습니다. [Deployment](/posts/pod-deployment-service/) 하나가 관리하는 세 파드에만 `app=web`이라는 레이블이 붙어 있습니다. 이 앱의 PDB는 다음과 같습니다.

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web-pdb
spec:
  minAvailable: 2
  selector:
    matchLabels:
      app: web
```

`selector`는 파드를 고르는 조건입니다. 같은 네임스페이스에서 이 조건에 맞으면 어느 노드에 있든 함께 셉니다. `minAvailable: 2`는 그중 적어도 두 개가 준비된 상태로 남아야 한다는 뜻입니다.

A와 B는 요청을 받고 있습니다. C도 실행 중이지만 아직 [준비 상태 검사](/posts/probes/)를 통과하지 못했습니다. 파드의 `Ready` 조건이 `True`인 A와 B만 `currentHealthy`에 들어갑니다. 두 개 중 두 개를 남겨야 하니 **`disruptionsAllowed`는 0**입니다.

```compare
title: 준비된 파드 두 개를 남겨야 할 때
desc: A와 B는 준비됐고 C는 실행 중이지만 아직 준비되지 않았습니다.
panels:
  - t: 첫 번째 노드 점검
    tone: red
    steps:
      - A 퇴거 요청 | 준비된 파드를 하나 내보내면
      - B만 준비 | 요청을 받을 파드가 1개
    note: 최소 2개에 못 미쳐 거절합니다.
  - t: 세 번째 노드 점검
    tone: green
    steps:
      - C 퇴거 요청 | 준비 중인 파드를 내보내도
      - A와 B 준비 | 요청을 받을 파드가 2개
    note: 기본 정책에서 허용합니다.
foot: 세 파드에 같은 PDB가 적용될 때 점검할 노드만 바꿔 본 예입니다.
```

실행 중이지만 아직 준비되지 않은 C에는 별도 규칙이 있습니다. 기본 정책인 `IfHealthyBudget`에서는 A와 B가 최소 개수를 채우므로 C를 내보낼 수 있습니다. B도 요청을 받지 못해 `Ready`가 `False`로 바뀌면 C의 퇴거까지 막힙니다. 쿠버네티스는 v1.31부터 이런 파드의 퇴거 정책을 고르는 기능을 정식으로 지원합니다.

첫 번째 노드에서 내보낼 파드는 A입니다. PDB 때문에 API 서버가 퇴거 요청을 거절하면 `drain`은 5초 뒤 다시 요청합니다. 이 과정이 반복되면서 명령이 멈춘 것처럼 보입니다.

관리 PC에서 첫 번째 노드 `node-01`을 비울 때의 화면입니다. [kubectl v0.38.0의 출력 형식](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/drain/drain.go#L314-L334)과 [API 서버의 거절 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/registry/core/pod/storage/eviction.go#L463-L466)를 따른 예시입니다. A의 이름은 `web-a`로 줄이고 긴 줄은 나눴습니다.

```console
$ kubectl drain node-01 --ignore-daemonsets --timeout=5m
node/node-01 cordoned
...
evicting pod default/web-a
error when evicting pods/"web-a" -n "default" (will retry after 5s):
  Cannot evict pod as it would violate the pod's disruption budget.
evicting pod default/web-a
...
```

`drain`은 시작하자마자 노드를 cordon합니다. 새 파드를 이 노드에 배치하지 않게 막는다는 뜻입니다. `--timeout`을 주면 그 시간이 지난 뒤 실패로 끝나고, 주지 않으면 계속 다시 요청합니다. 중간에 Ctrl+C로 끊거나 점검을 마치면 `kubectl uncordon node-01`로 배치 금지를 풉니다.

## 파드를 네 개로 늘리면 차이가 납니다

한 Deployment의 파드를 보호할 때는 PDB에 `maxUnavailable: 1`을 쓸 수도 있습니다. 이때는 목표 파드 수에서 1을 빼서 필요한 최소 개수를 정합니다. 목표가 세 개라면 두 개가 필요하니 `minAvailable: 2`와 결과가 같습니다. **C가 아직 준비 중이라 이미 하나가 빠져 있습니다.**

한 PDB에는 둘 중 하나만 씁니다. 두 설정을 비교하려고 퇴거 허용 수만 계산해 봅니다. 아래 함수는 PDB 컨트롤러의 계산을 흉내 낸 것일 뿐 클러스터를 조회하지 않습니다. 아직 퇴거 중인 파드는 없다고 가정합니다. 내 PC의 Bash에 아래 두 함수를 붙여 넣습니다.

```bash
pdb_case() {
  local rule=$1 ready=$2 need=$3
  local allowed=$((ready - need))
  if (( allowed < 0 )); then
    allowed=0
  fi
  echo "$rule  준비 $ready개  최소 $need개  퇴거 허용 $allowed개"
}

pdb_demo() {
  local replicas=$1 ready=$2
  pdb_case 'minAvailable=2' "$ready" 2
  pdb_case 'maxUnavailable=1' "$ready" "$((replicas - 1))"
}
```

준비된 수에서 필요한 수를 뺍니다. 이미 부족하면 퇴거 허용 수는 0입니다. 같은 PC의 Bash에서 `pdb_demo` 뒤에 목표 파드 수와 준비된 수를 차례로 적습니다.

```console
$ pdb_demo 3 2
minAvailable=2  준비 2개  최소 2개  퇴거 허용 0개
maxUnavailable=1  준비 2개  최소 2개  퇴거 허용 0개
$ pdb_demo 4 3
minAvailable=2  준비 3개  최소 2개  퇴거 허용 1개
maxUnavailable=1  준비 3개  최소 3개  퇴거 허용 0개
```

두 번째 계산에서는 목표를 네 개로 늘렸습니다. 새 파드는 준비를 마쳤고 C는 아직 준비 중입니다. `minAvailable: 2`라면 A를 내보내도 B와 새 파드가 남습니다. `maxUnavailable: 1`이라면 네 개에서 하나를 뺀 세 개가 필요합니다. A까지 있어야 세 개입니다.

## 점검을 언제 시작할까

PDB는 `drain`처럼 퇴거 API를 쓰는 요청에 적용됩니다. 노드가 고장 나서 파드가 멈추는 일은 막을 수 없습니다. [롤링 배포](/posts/deploy-strategies/) 때 Deployment가 파드를 교체하는 일도 PDB가 제한하지 않습니다. 다만 고장이나 배포로 준비된 파드가 줄면 `currentHealthy`도 줄어듭니다.

그래서 점검 전에 다른 노드에서 교체 중인 파드도 살핍니다. 처음처럼 목표가 세 개이고 C가 시작 중이라면 C가 준비될 때까지 기다립니다. 같은 PC의 Bash에서 첫 계산의 준비된 수만 3으로 바꿔 봅니다.

```console
$ pdb_demo 3 3
minAvailable=2  준비 3개  최소 2개  퇴거 허용 1개
maxUnavailable=1  준비 3개  최소 2개  퇴거 허용 1개
```

실제 점검 전에는 관리 PC에서 앞의 조회 명령에 앱의 PDB 이름인 `web-pdb`를 넣어 확인합니다. `currentHealthy`가 3이고 `disruptionsAllowed`가 1이면 이 PDB는 A의 퇴거를 허용합니다.

이미 `drain`이 재시도 중이라면 1을 못 보고 지나칠 수도 있습니다. API 서버가 A의 퇴거를 허용하면서 곧바로 1을 빼기 때문입니다. [노드 점검](https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/)은 `drain`이 성공으로 끝난 뒤에 시작합니다.
