---
title: "컨트롤러 매니저가 셋인데 왜 하나만 일할까"
description: "쿠버네티스에서 누가 리더인지 Lease로 확인하고, 갱신이 끊기면 다른 서버가 언제 일을 이어받는지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "컨트롤러 매니저 셋이 하나의 Lease에 리더를 기록합니다. 평소에는 리더만 컨트롤러를 실행하고 나머지 둘은 기다립니다."
  - "기본 설정에서 후보는 마지막 갱신을 본 뒤 15초 동안 기록이 그대로면 리더 자리를 넘겨받으려 합니다."
tags: [쿠버네티스, Lease, 리더 선출, kube-controller-manager, client-go]
needs: [reconcile-loop]
next: [scheduler-filter-score]
sources:
  - { t: "쿠버네티스 공식 문서, 리더 선출과 노드 상태 확인에 쓰는 Lease", u: "https://kubernetes.io/docs/concepts/architecture/leases/" }
  - { t: "kube-controller-manager의 리더 선출 옵션과 기본값", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/" }
  - { t: "쿠버네티스 v1.36.0, 리더 식별자를 만들고 컨트롤러를 시작하는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.36.0/cmd/kube-controller-manager/app/controllermanager.go" }
  - { t: "client-go v0.36.0, Lease 갱신과 만료 판단", u: "https://github.com/kubernetes/client-go/blob/v0.36.0/tools/leaderelection/leaderelection.go" }
  - { t: "쿠버네티스 API가 동시에 들어온 변경 요청을 처리하는 방법", u: "https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-versions" }
---

쿠버네티스를 관리하는 서버가 세 대 있습니다. 한 대가 꺼져도 다른 서버가 일을 이어받을 수 있게 세 대 모두에 같은 프로그램을 띄웠습니다. 웹 파드가 하나 모자라면 셋 다 새 파드를 만들려고 나설까요?

## 지금 누가 일하고 있을까

쿠버네티스를 관리하는 구성 요소를 통틀어 컨트롤 플레인이라고 합니다. 컨트롤 플레인에서 여러 컨트롤러를 모아 실행하는 프로그램이 `kube-controller-manager`입니다. [빠진 파드를 채우는 컨트롤러](/posts/reconcile-loop/)도 그중 하나입니다. 세 서버에 컨트롤러 매니저가 하나씩 떠 있어도 평소에는 하나만 컨트롤러를 실행합니다. 이 역할을 맡은 쪽을 리더라고 합니다.

누가 리더인지는 **Lease**에 적혀 있습니다. Lease는 누가 얼마 동안 일을 맡는지 기록하는 쿠버네티스 오브젝트입니다. `coordination.k8s.io`라는 API 그룹에 속합니다.

실습용 클러스터를 만드는 도구인 [kind](https://kind.sigs.k8s.io/docs/user/quick-start/)를 예로 들어 봅니다. `kube-system` 네임스페이스에서 컨트롤러 매니저의 Lease만 골라 봅니다.

```console
$ kubectl get lease -n kube-system kube-controller-manager --no-headers | cut -d_ -f1
kube-controller-manager   kind-control-plane
```

왼쪽은 세 프로그램이 함께 보는 Lease의 이름입니다. 오른쪽은 원래 출력의 `HOLDER` 열입니다. 위 예시에서는 `kind-control-plane`이 일을 맡았습니다.

실제로는 서버 이름 뒤에 밑줄과 고유한 식별자가 붙습니다. 위 명령은 서버 이름까지만 보려고 밑줄 뒤를 잘랐습니다. 같은 서버에서 프로그램을 다시 시작해도 식별자는 달라집니다.

## 이름이 그대로면 계속 일하고 있을까

리더가 갑자기 꺼져도 Lease에는 이름이 남습니다. 그래서 이름과 함께 마지막으로 갱신한 시각을 봅니다. 다음 명령은 Lease가 바뀔 때마다 세 항목을 한 줄에 보여 줍니다.

```bash
cols=HOLDER:.spec.holderIdentity,SEC:.spec.leaseDurationSeconds
kubectl get lease -n kube-system kube-controller-manager --watch \
  -o custom-columns="$cols,TIME:.spec.renewTime"
```

| 열 | Lease의 필드 | 읽는 법 |
| --- | --- | --- |
| `HOLDER` | `spec.holderIdentity` | 어느 프로그램이 리더인가 |
| `SEC` | `spec.leaseDurationSeconds` | 다른 후보가 몇 초 동안 기다리는가 |
| `TIME` | `spec.renewTime` | 리더가 마지막으로 갱신한 시각은 언제인가 |

`HOLDER`가 그대로인데 `TIME`만 바뀌면 같은 리더가 계속 갱신하고 있습니다. 서버 이름이 같아도 밑줄 뒤가 바뀌었다면 다른 프로세스가 일을 맡았습니다.

## 노드마다 Lease가 하나씩 있는 이유

```bash
kubectl get lease -n kube-node-lease
```

이번에는 노드 이름이 한 줄에 하나씩 나옵니다. 각 노드에서 파드를 관리하는 `kubelet`이 자기 노드와 이름이 같은 Lease의 `renewTime`을 갱신합니다. 이렇게 각자 살아 있다고 알리려면 노드마다 기록이 따로 있어야 합니다.

## 갱신이 끊기면 얼마나 기다릴까

다시 컨트롤러 매니저의 Lease를 봅니다. 세 서버를 A, B, C라고 부르겠습니다. 리더 A는 기본 설정에서 갱신에 성공하면 2초 뒤에 다시 갱신을 시도합니다. API 서버에 요청이 닿지 않으면 10초 동안 재시도합니다. 그동안 한 번도 성공하지 못하면 리더 자리에서 물러납니다.

B와 C는 A가 몇 번 실패했는지 알 수 없습니다. 둘이 볼 수 있는 건 API 서버에 남은 기록뿐입니다. 각자 마지막으로 기록이 바뀐 걸 본 뒤 **15초**를 기다립니다. 이 시간이 앞에서 본 `leaseDurationSeconds`입니다. 기다리는 동안 새 갱신을 보면 그때부터 다시 15초를 셉니다.

```seq
title: B와 C가 같은 Lease를 읽고 동시에 리더가 되려 한다면
actors: [후보 B, API 서버, 후보 C]
msgs:
  - { from: API 서버, to: 후보 B, t: A의 마지막 갱신 }
  - { from: API 서버, to: 후보 C, t: A의 마지막 갱신 }
  - { gap: 양쪽 모두 15초 동안 새 갱신을 보지 못함 }
  - { from: 후보 B, to: API 서버, t: A를 B로 변경 }
  - { from: 후보 C, to: API 서버, t: A를 C로 변경 }
  - { from: API 서버, to: 후보 B, t: 저장 성공, tone: green }
  - { from: API 서버, to: 후보 C, t: 409 Conflict, tone: red }
```

두 후보는 변경을 요청할 때 읽어 둔 Lease의 버전(`resourceVersion`)도 함께 보냅니다. API 서버가 B의 요청을 먼저 저장하면 Lease의 버전이 바뀝니다. 이제 B가 새 리더로 일을 시작합니다. C의 요청에는 예전 버전이 적혀 있어 API 서버가 변경을 거절합니다. 이때 돌아오는 응답이 `409 Conflict`입니다.

그래서 A가 멈춘 지 정확히 15초 만에 B가 일을 시작한다는 보장은 없습니다. B와 C도 API 서버와 통신할 수 없다면 아무리 기다려도 일을 이어받을 수 없습니다.

## 리더가 둘이 될 수도 있을까

B는 A가 쓴 `renewTime`에 15초를 더해 마감 시각을 정하지 않습니다. 갱신을 본 순간부터 [자기 시계로 흐른 시간](/posts/clocks/)을 잽니다. 두 서버가 가리키는 시각이 조금 달라도 괜찮습니다. 다만 B의 시계가 훨씬 빨리 가면 A가 재시도를 끝내기도 전에 B가 15초를 다 셀 수 있습니다.

시계가 정확해도 문제가 생길 수 있습니다. 직접 만든 컨트롤러에서 A가 외부 서비스에 디스크 생성을 요청하기 직전에 멈췄다고 해 봅니다. 그사이 B가 리더가 돼서 같은 요청을 보냅니다. 이제 A가 멈췄던 지점부터 실행을 이어갑니다. 리더가 바뀐 걸 확인하기 전에 요청부터 보내면 외부 서비스는 같은 요청을 두 번 받습니다.

> [!WARNING]
> Lease에 이름이 하나만 남아도 이전 리더가 하던 일까지 취소되지는 않습니다. 직접 컨트롤러를 만들 때는 리더 선출에 `client-go`의 `leaderelection` 패키지를 씁니다. 이 패키지도 [리더 하나만 일한다고 보장하지는 않습니다](https://github.com/kubernetes/client-go/blob/v0.36.0/tools/leaderelection/leaderelection.go#L19-L20). 외부 서비스가 요청 번호로 중복을 걸러 준다면 A와 B가 같은 디스크를 만들 때 같은 번호를 보내도록 합니다.
