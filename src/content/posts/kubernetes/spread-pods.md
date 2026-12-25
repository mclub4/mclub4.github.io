---
title: "분산 규칙을 뒀는데 왜 파드 세 개가 한 노드에 몰릴까"
description: "영역이 세 곳인데도 스케줄러가 한 곳만 세는 이유를 찾고, 세 번째 파드를 놓을 수 있는 노드를 계산합니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "복제 수를 3으로 정해도 노드 세 대에 나뉜다는 보장은 없습니다."
  - "영역 분산을 `DoNotSchedule`, `maxSkew: 1`로 정해도 `minDomains`를 생략하고 집계할 영역이 하나뿐이면 세 파드가 한 노드에 들어갈 수 있습니다."
  - "빈 네임스페이스에 이 규칙과 `labelSelector`에 맞는 파드 세 개를 만들면, 집계 대상인 세 영역에 모두 자리가 있을 때 한 개씩 나뉩니다."
tags: [쿠버네티스, topologySpreadConstraints, maxSkew, nodeSelector, 가용 영역, KWOK]
needs: [scheduler-filter-score]
next: [drain-pdb, capacity-loss, spread-taints]
sources:
  - { t: "쿠버네티스 v1.38, 파드 토폴로지 분산 제약 조건", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/" }
  - { t: "쿠버네티스 v1.38.0 소스, 영역별 집계와 후보 판정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/podtopologyspread/filtering.go" }
  - { t: "쿠버네티스 v1.38.0 소스, 집계할 노드와 파드 선택", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/podtopologyspread/common.go" }
  - { t: "KWOK 공식 예제, 가상 노드 네 대에 파드 분산하기", u: "https://kwok.sigs.k8s.io/docs/examples/scheduling/pod-topology-spread-constraint/" }
  - { t: "kubectl get, 라벨과 원하는 열만 출력하기", u: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/" }
---

서버 한 대가 꺼져도 주문을 받을 수 있게 주문 앱을 세 개 띄웠습니다. 한곳에 몰리지 않도록 분산 규칙도 넣었습니다. 그런데 점검하려고 서버 한 대를 끄자 주문 화면이 멈췄습니다.

## 세 줄에 같은 이름이 찍힙니다

앱을 실행하는 단위가 파드이고, 파드가 올라가는 서버가 노드입니다. 파드마다 `app=web`이라는 라벨을 붙여 뒀습니다. 라벨은 이렇게 이름과 값을 한 쌍으로 적은 표시입니다.

내 PC에서 시험용 클러스터에 연결한 `kubectl`로 파드마다 노드 이름만 뽑아 봅니다. 아래는 뒤에서 만들 배치를 `kubectl get` 공식 문서의 출력 형식에 맞춰 적은 예시입니다.

```console
$ kubectl get pods -l app=web -o custom-columns=NODE:.spec.nodeName
NODE
node-000000
node-000000
node-000000
```

세 줄 모두 `node-000000`입니다. 쿠버네티스에서 원하는 수만큼 파드를 유지하려면 디플로이먼트(Deployment)를 씁니다. 여기에 적은 `replicas: 3`은 파드를 세 개 유지하라는 뜻입니다. 노드를 몇 대 쓸지는 이 숫자로 정할 수 없습니다.

## 노드 네 대 중 한 대에만 웹 파드를 허용합니다

같은 전원 설비를 쓰는 서버들은 정전이 나면 함께 멈출 수 있습니다. 이런 장애가 다른 곳까지 번지지 않도록 나눠 둔 구역을 가용 영역(zone)이라고 합니다. 여기서는 노드 네 대가 a, b, c 세 영역에 있습니다.

실습에는 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/)과 [KWOK](https://kwok.sigs.k8s.io/docs/design/architecture/)을 씁니다. KWOK은 가상 노드와 파드의 상태를 흉내 냅니다. 파드를 놓을 곳은 실제 쿠버네티스 스케줄러가 고릅니다. 앱을 실행하지 않으므로 배치까지만 확인할 수 있습니다.

Docker가 실행 중인 내 리눅스 PC에 [kwokctl v0.8.0](https://github.com/kubernetes-sigs/kwok/releases/tag/v0.8.0)과 `kubectl` v1.38.0을 준비합니다. 새 Bash에서 빈 폴더를 만들고 [접속 설정 파일](https://kwok.sigs.k8s.io/docs/generated/kwokctl_create_cluster/)도 여기에 따로 둡니다. 클러스터 이름에 폴더 이름 뒷부분을 붙여 다른 실습과 구분합니다. 이후 명령은 같은 셸에서 실행합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
export KUBECONFIG="$work/config" &&
lab="spread-${work##*.}" &&
lab=${lab,,} &&
KWOK_KUBE_VERSION=v1.38.0 kwokctl create cluster --runtime=docker \
  --name "$lab" --kubeconfig "$KUBECONFIG" &&
kwokctl scale node --name "$lab" --replicas 4 &&
kubectl wait --for=condition=Ready nodes --all
```

`${work##*.}`는 폴더 경로에서 마지막 점 뒤의 글자만 남기고, `${lab,,}`는 Bash에서 그 값을 모두 소문자로 바꿉니다. `mktemp`가 붙이는 무작위 글자에는 대문자도 섞이기 때문입니다.

노드 이름은 끝자리로 줄여 부르겠습니다. 내 PC에서 0번과 1번은 a 영역에, 2번은 b 영역에, 3번은 c 영역에 둡니다. 주문 앱의 웹 파드를 받을 수 있다는 표시로 0번에만 `pool=web`을 붙입니다.

```bash
kubectl label nodes node-000000 node-000001 topology.kubernetes.io/zone=a
kubectl label node node-000002 topology.kubernetes.io/zone=b
kubectl label node node-000003 topology.kubernetes.io/zone=c
kubectl label node node-000000 pool=web
```

## 노드를 고르는 조건과 파드를 세는 조건이 다릅니다

내 PC의 작업 폴더에 다음 내용을 `web.yaml`로 저장합니다. [KWOK 공식 예제](https://kwok.sigs.k8s.io/docs/examples/scheduling/pod-topology-spread-constraint/)처럼 가상 파드의 이미지 이름은 `fake`로 씁니다.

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
      nodeSelector: {pool: web}
      topologySpreadConstraints:
        - topologyKey: topology.kubernetes.io/zone
          maxSkew: 1
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels: {app: web}
      containers:
        - name: web
          image: fake
```

`template`은 새로 만들 파드마다 똑같이 쓸 설정입니다. `template.metadata.labels`를 보면 세 파드 모두 `app=web`이 붙습니다.

`nodeSelector`는 파드를 놓을 노드를 고릅니다. 여기서는 `pool=web`이 붙은 노드만 쓸 수 있습니다. 분산 규칙(`topologySpreadConstraints`)의 `topologyKey`는 노드를 묶을 기준입니다. `topology.kubernetes.io/zone`을 썼으니 영역 이름이 같으면 한 묶음입니다.

`labelSelector`는 묶음마다 어떤 파드를 셀지 정합니다. 클러스터 안에서 자원을 구분하는 단위를 네임스페이스라고 합니다. 여기서는 새 파드와 같은 네임스페이스에서 `app=web`이 붙은 파드를 셉니다. 다른 디플로이먼트가 만든 파드도 조건이 맞으면 셉니다. 삭제 중인 파드는 뺍니다.

## 한 영역에 세 개를 놓아도 차이는 1입니다

내 PC에서 `pool=web`인 노드만 골라 봅니다. `-L`로 영역을 마지막 열에 붙이고 `awk`로 첫 열과 끝 열을 남깁니다. 아래는 `kubectl get`의 라벨 출력 형식을 따른 예시입니다.

```console
$ kubectl get nodes -l pool=web -L topology.kubernetes.io/zone | awk '{print $1,$NF}'
NAME ZONE
node-000000 a
```

노드 선택 조건을 분산 계산에도 적용할지 정하는 항목이 `nodeAffinityPolicy`입니다. v1.33부터 정식 기능이며 생략하면 `Honor`로 동작합니다. 이 경우 `pool=web`이 없는 노드는 계산에서 뺍니다. 지금은 a만 남습니다. **b와 c는 파드가 0개인 영역으로도 세지 않습니다.**

`whenUnsatisfiable: DoNotSchedule`이면 영역 라벨이 없는 노드도 집계와 배치 후보에서 빠집니다. 스케줄러는 남은 노드마다 다음 차이를 계산합니다. 이 값이 `maxSkew`를 넘으면 그 노드를 제외합니다.

> 차이 = 후보 영역에 새 파드를 놓았을 때의 파드 수 − 배치 전 기준값

새 파드도 `labelSelector`에 맞으면 기존 개수에 1을 더합니다. 라벨이 다르면 더하지 않습니다.

`minDomains`는 기준값을 구할 때 쓰는 최소 영역 수입니다. 생략하면 1로 봅니다. 이때는 영역별 파드 수 중 가장 작은 값을 뺍니다. 집계할 영역이 a뿐이면 a의 파드 수가 곧 기준값입니다.

| a만 집계, `minDomains` 생략 | a에 놓으면 | 배치 전 기준값 | `DoNotSchedule`, `maxSkew: 1` |
| --- | --- | --- | --- |
| 첫 번째 | 0 + 1 | 0 | 1 − 0 = 1, 허용 |
| 두 번째 | 1 + 1 | 1 | 2 − 1 = 1, 허용 |
| 세 번째 | 2 + 1 | 2 | 3 − 2 = 1, 허용 |

내 PC의 작업 폴더에서 첫 배포를 만들고 세 파드가 준비될 때까지 기다립니다. 마지막 줄로 맨 처음 본 예시처럼 `node-000000`이 세 줄 나오는지 확인합니다.

```bash
ns=default
kubectl -n "$ns" create -f web.yaml
kubectl -n "$ns" rollout status deployment/web
kubectl -n "$ns" get pods -l app=web -o custom-columns=NODE:.spec.nodeName
```

## 빈 노드인데도 왜 후보에서 빠질까

같은 영역에 있는 다른 노드에 파드가 이미 하나 있으면 빈 노드도 후보에서 빠질 수 있습니다. 내 PC에서 나머지 실습용 노드 세 대에도 웹 파드를 허용합니다.

```bash
kubectl label nodes node-000001 node-000002 node-000003 pool=web
```

내 PC에서 같은 명령으로 영역을 다시 확인합니다. 아래는 `kubectl get`의 라벨 출력 형식을 따른 예시입니다.

```console
$ kubectl get nodes -l pool=web -L topology.kubernetes.io/zone | awk '{print $1,$NF}'
NAME ZONE
node-000000 a
node-000001 a
node-000002 b
node-000003 c
```

라벨을 붙여도 이미 배치한 파드는 옮겨 가지 않습니다. 빈 네임스페이스에 같은 설정으로 세 개를 새로 띄울 때를 계산해 봅니다. 네 대 모두 다른 배치 조건을 만족합니다.

첫 파드는 어디든 들어갑니다. 0번에 들어갔다면 두 번째는 a에 놓을 수 없습니다. b와 c에 파드가 없으니 기준값은 0입니다. a에 하나를 더 놓으면 `1 + 1 − 0 = 2`가 됩니다. 두 번째 파드는 b의 2번에 들어갔다고 해 봅니다.

```map
title: 세 번째 파드를 놓기 직전
desc: 같은 네임스페이스의 app=web 파드 두 개가 0번과 2번에 있습니다.
size: [11, 5.6]
groups:
  - { t: a 영역, x: 0, y: 0, w: 3.4, h: 5.6, tone: blue }
  - { t: b 영역, x: 3.8, y: 0, w: 3.4, h: 5.6, tone: blue }
  - { t: c 영역, x: 7.6, y: 0, w: 3.4, h: 5.6, tone: green }
nodes:
  - { id: n0, x: 0.3, y: 1, w: 2.8, h: 1.8, t: 0번 노드, d: 첫 번째 파드 }
  - { id: n1, x: 0.3, y: 3.3, w: 2.8, h: 1.8, t: 1번 노드, d: 비어 있음, tone: orange }
  - { id: n2, x: 4.1, y: 1, w: 2.8, h: 1.8, t: 2번 노드, d: 두 번째 파드 }
  - { id: n3, x: 7.9, y: 1, w: 2.8, h: 1.8, t: 3번 노드, d: 비어 있음, tone: green }
edges: []
foot: 네 대 모두 pool=web입니다. 영역별로 세면 a에 1개, b에 1개, c에 0개입니다.
```

1번은 비어 있어도 0번과 같은 a에 있습니다. 이번에는 파드가 없는 c도 계산에 들어가므로 기준값은 0입니다.

| 세 번째 파드를 놓을 후보 | 영역별 계산 | `DoNotSchedule`, `maxSkew: 1` |
| --- | --- | --- |
| a의 0번과 1번 | 1 + 1 − 0 = 2 | 둘 다 제외 |
| b의 2번 | 1 + 1 − 0 = 2 | 제외 |
| c의 3번 | 0 + 1 − 0 = 1 | 허용 |

이번에는 `topologyKey`만 `kubernetes.io/hostname`으로 바꿔 계산해 봅니다. 이 라벨 값이 네 대에서 서로 다르면 노드별로 파드를 셉니다. 1번과 3번 모두 `0 + 1 − 0 = 1`이라 후보로 남습니다. 1번을 고르면 세 파드가 서로 다른 노드에 올라갑니다. 그래도 a 영역이 멈추면 두 개가 함께 멈춥니다.

## 후보가 없을 때는 기다릴지 정합니다

영역별 계산에서 유일하게 남은 3번에도 실제로는 자리가 없을 수 있습니다. 예를 들어 3번에 [CPU 요청량](/posts/requests-limits/)만큼 여유가 없다면 새 파드는 대기합니다. 이때 a나 b에라도 놓고 싶다면 `whenUnsatisfiable`을 `ScheduleAnyway`로 정합니다. 그러면 스케줄러는 분산 규칙을 [점수에 반영](/posts/scheduler-filter-score/)하되 차이가 1을 넘는다는 이유로 후보를 빼지는 않습니다.

처음처럼 a만 있을 때도 두 번째 파드부터 기다리게 할 수 있습니다. `DoNotSchedule`과 `maxSkew: 1`을 유지하고 `minDomains: 3`을 추가합니다. 이 항목은 [v1.30부터 정식 기능](https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates-removed/)입니다. 집계할 영역이 세 곳보다 적으면 기준값을 0으로 고정합니다. a에 하나가 있어도 기준값은 0이니 두 번째부터 `1 + 1 − 0 = 2`로 막힙니다.

## 세 영역에 하나씩 들어갔는지 확인합니다

실습에서는 세 영역에 자리가 있으니 `web.yaml`을 그대로 씁니다. 내 PC의 같은 작업 폴더에서 새 네임스페이스를 만들고 배포합니다.

```bash
ns=spread
kubectl create namespace "$ns"
kubectl -n "$ns" create -f web.yaml
kubectl -n "$ns" rollout status deployment/web
```

내 PC에서 첫 배포 때와 같은 명령으로 확인합니다. 아래는 `kubectl get` 공식 문서의 형식에 맞춘 배치 예시입니다.

```console
$ kubectl -n "$ns" get pods -l app=web -o custom-columns=NODE:.spec.nodeName
NODE
node-000000
node-000002
node-000003
```

출력 순서는 달라질 수 있고 a에서는 0번 대신 1번이 나올 수 있습니다. 위의 노드 목록과 대조하면 **a, b, c에 하나씩** 있습니다.

실습을 끝내면 내 PC의 같은 셸에서 이번에 만든 클러스터만 지웁니다.

```bash
kwokctl delete cluster --name "${lab:?}" --kubeconfig "${KUBECONFIG:?}"
```
