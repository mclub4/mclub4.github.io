---
title: "컨트롤러 매니저가 셋인데 왜 하나만 일할까"
description: "쿠버네티스에서 누가 리더인지 Lease로 확인하고, 갱신이 끊기면 다른 서버가 언제 일을 이어받는지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "컨트롤러 매니저 셋이 같은 Lease로 리더를 뽑으면 평소에는 리더만 컨트롤러를 실행합니다."
  - "기본 설정에서 각 후보는 마지막 갱신을 본 뒤 15초 동안 기록이 그대로면 리더 자리를 넘겨받으려 합니다."
  - "리더가 바뀌어도 이전 리더가 하던 일이 잠시 겹칠 수 있습니다."
tags: [쿠버네티스, Lease, 리더 선출, kube-controller-manager, client-go]
needs: [reconcile-loop]
next: [scheduler-filter-score, clocks]
sources:
  - { t: "쿠버네티스 공식 문서, 리더 선출과 노드 상태 확인에 쓰는 Lease", u: "https://kubernetes.io/docs/concepts/architecture/leases/" }
  - { t: "kube-controller-manager의 리더 선출 옵션과 기본값", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/" }
  - { t: "쿠버네티스 v1.38.0, 리더 식별자를 만들고 컨트롤러를 시작하는 코드", u: "https://raw.githubusercontent.com/kubernetes/kubernetes/v1.38.0/cmd/kube-controller-manager/app/controllermanager.go" }
  - { t: "client-go v0.38.0, Lease 갱신과 만료 판단", u: "https://raw.githubusercontent.com/kubernetes/client-go/v0.38.0/tools/leaderelection/leaderelection.go" }
  - { t: "쿠버네티스 API가 동시에 들어온 변경 요청을 처리하는 방법", u: "https://kubernetes.io/docs/reference/using-api/api-concepts/#patch-and-apply" }
---

쿠버네티스를 관리하는 서버가 세 대 있습니다. 한 대가 꺼져도 다른 서버가 일을 이어받도록 세 대에 같은 프로그램을 띄웠습니다. 웹 앱을 실행하던 파드 하나가 사라졌습니다. 셋 다 새 파드를 만들려고 나설까요?

## 지금 누가 일하고 있을까

평소에는 한 대만 [빠진 파드를 채우는 컨트롤러](/posts/reconcile-loop/)를 실행합니다.

쿠버네티스를 관리하는 구성 요소를 통틀어 컨트롤 플레인이라고 합니다. 그중 여러 컨트롤러를 모아 실행하는 프로그램이 `kube-controller-manager`입니다. 기본 설정에서는 세 서버의 컨트롤러 매니저가 리더를 하나 뽑습니다. 리더가 일을 맡고 나머지 둘은 기다립니다.

누가 리더인지는 **Lease**에 적혀 있습니다. Lease는 누가 얼마 동안 일을 맡는지 기록하는 쿠버네티스 오브젝트입니다. `coordination.k8s.io`라는 API 그룹에 속합니다.

[kind 기본 설정](https://kind.sigs.k8s.io/docs/user/configuration/#nodes)으로 만든 클러스터에는 컨트롤 플레인 노드가 하나뿐입니다. 여기서는 리더 이름과 갱신을 확인할 수 있습니다. 세 후보가 경쟁하려면 컨트롤 플레인 노드가 세 개 필요합니다. kind 설정 파일의 `nodes`에 `- role: control-plane`을 세 줄 적으면 됩니다.

내 PC의 `kubectl`이 [kind 실습용 클러스터](https://kind.sigs.k8s.io/docs/user/quick-start/)에 연결돼 있어야 합니다. `kube-system`에서 Lease를 조회하고 변경을 지켜볼 권한도 필요합니다. 내 PC에서 실행할 명령과 쿠버네티스 공식 문서의 Lease 출력 형식을 따른 예시입니다.

```console
$ kubectl get lease -n kube-system kube-controller-manager --no-headers | cut -d_ -f1
kube-controller-manager   kind-control-plane
```

왼쪽은 컨트롤러 매니저가 쓰는 Lease의 이름입니다. 오른쪽은 `HOLDER` 열에서 리더의 서버 이름만 남긴 값입니다.

실제로는 서버 이름 뒤에 밑줄과 고유한 식별자가 붙습니다. 같은 서버에서 프로그램을 다시 시작해도 식별자는 달라집니다.

## 이름이 그대로면 계속 일하고 있을까

리더가 갑자기 꺼져도 Lease에는 이름이 남습니다. 그래서 이름과 함께 마지막으로 갱신한 시각을 봅니다. `--watch`는 현재 값을 먼저 보여 주고 Lease가 바뀔 때마다 한 줄씩 더 보여 줍니다. 내 PC에서 다음 명령을 실행하고 확인이 끝나면 Ctrl+C로 멈춥니다.

```bash
cols=HOLDER:.spec.holderIdentity,SEC:.spec.leaseDurationSeconds
kubectl get lease -n kube-system kube-controller-manager --watch \
  -o custom-columns="$cols,TIME:.spec.renewTime"
```

이제 세 서버 A, B, C가 있는 경우를 봅니다. 첫 줄의 시각은 [공식 문서의 Lease 예시](https://kubernetes.io/docs/concepts/architecture/leases/#api-server-identity)에서 가져왔습니다. A가 2초 뒤에 다시 갱신하고 B가 그 즉시 갱신을 봤다고 가정합니다. 그 뒤로 갱신이 없어 15초 뒤에 B가 리더가 된 경우입니다. 식별자는 `...`로 줄였습니다. [kubectl의 열 출력 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/)을 따른 예시입니다.

```text
HOLDER   SEC   TIME
A_...    15    2023-07-04T21:58:48.065888Z
A_...    15    2023-07-04T21:58:50.065888Z
B_...    15    2023-07-04T21:59:05.065888Z
```

| 열 | Lease의 필드 | 읽는 법 |
| --- | --- | --- |
| `HOLDER` | `spec.holderIdentity` | 리더로 기록된 프로세스 |
| `SEC` | `spec.leaseDurationSeconds` | 후보가 마지막 갱신을 본 뒤 기다리는 시간(초) |
| `TIME` | `spec.renewTime` | 리더가 기록한 마지막 갱신 시각 |

처음 두 줄은 `TIME`만 바뀝니다. 같은 리더 A가 갱신한 겁니다. 셋째 줄은 `HOLDER`가 B로 바뀝니다. 서버 이름이 같아도 밑줄 뒤가 바뀌었다면 다른 프로세스가 일을 맡았습니다.

> [!NOTE]
> `kube-node-lease`에는 노드마다 자기 이름으로 된 Lease가 하나씩 있습니다. 각 노드의 `kubelet`은 여기에 `renewTime`을 갱신해 노드가 살아 있다고 알립니다.

## 갱신이 끊기면 얼마나 기다릴까

쿠버네티스 v1.38.0의 기본 설정을 예로 들겠습니다. 리더 A는 Lease 갱신에 성공하면 2초 뒤에 다시 갱신을 시도합니다. 이때부터 10초 동안은 갱신에 실패해도 다시 시도합니다. 그동안 한 번도 성공하지 못하면 리더 자리에서 물러납니다. 기본 설정의 kube-controller-manager는 이때 [프로세스를 끝내고](https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kube-controller-manager/app/controllermanager.go#L440-L451) 다시 시작됩니다.

B와 C는 A가 몇 번 실패했는지 알 수 없습니다. 둘이 볼 수 있는 건 API 서버에 남은 기록뿐입니다. 각자 마지막으로 기록이 바뀐 걸 본 뒤 **15초**를 기다립니다. 이 시간이 앞에서 본 `leaseDurationSeconds`입니다. 기다리는 동안 새 갱신을 보면 그때부터 다시 15초를 셉니다.

```spans
title: 기본 설정에서 A만 API 서버와 통신이 끊긴 경우
desc: A가 마지막 갱신에 성공하고 B가 그 갱신을 본 때를 모두 0초로 잡았습니다.
axis: { from: 0, to: 15, step: 3, unit: 초 }
rows:
  - t: 리더 A
    bars:
      - { from: 0, to: 2, t: 2초, tone: gray }
      - { from: 2, to: 12, t: 갱신 시도와 재시도 10초, tone: orange }
  - t: 후보 B
    bars: [{ from: 0, to: 15, t: 새 갱신 없이 15초 대기, tone: blue }]
foot: A의 갱신 기한은 12초(2초 + 10초)에 끝납니다. B는 15초부터 리더 자리를 넘겨받으려 합니다.
```

B가 기다리는 동안 C도 자기 시계로 15초를 셉니다. 둘이 같은 버전의 Lease를 읽고 동시에 자기 이름을 쓰려 해도 한쪽만 성공합니다.

```seq
title: 기본 설정에서 B와 C가 같은 버전의 Lease를 읽고 경쟁하는 경우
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

그래서 A가 멈춘 지 정확히 15초 만에 B가 일을 시작한다는 보장은 없습니다. 후보는 2초에 무작위 지연을 더한 간격으로 Lease를 확인하므로 15초가 지난 뒤에도 몇 초 늦게 자리를 넘겨받습니다. B와 C도 API 서버와 통신할 수 없다면 아무리 기다려도 일을 이어받을 수 없습니다.

## 리더가 둘이 될 수도 있을까

B는 A가 쓴 `renewTime`에 15초를 더해 마감 시각을 정하지 않습니다. 갱신을 본 순간부터 [자기 시계로 흐른 시간](/posts/clocks/)을 잽니다. 두 서버가 가리키는 시각이 조금 달라도 괜찮습니다. 다만 B의 시계가 훨씬 빨리 가면 A가 재시도를 끝내기도 전에 B가 15초를 다 셀 수 있습니다.

시계가 정확해도 문제가 생길 수 있습니다. 직접 만든 컨트롤러에서 A가 외부 서비스에 디스크 생성을 요청하기 직전에 멈췄다고 해 봅니다. 그사이 B가 리더가 돼서 같은 요청을 보냅니다. 이제 A가 멈췄던 지점부터 실행을 이어갑니다. 리더가 바뀐 걸 확인하기 전에 요청부터 보내면 외부 서비스는 같은 요청을 두 번 받습니다.

> [!WARNING]
> Lease에 이름이 하나만 남아도 이전 리더가 하던 일까지 취소되지는 않습니다. 외부 서비스가 요청 번호로 중복을 걸러 준다면 같은 디스크를 만들 때 A와 B가 같은 번호를 보내도록 합니다.
