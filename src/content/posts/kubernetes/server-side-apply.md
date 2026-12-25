---
title: "kubectl로 늘린 파드 수는 왜 배포하면 줄어들까"
description: "kubectl edit로 늘린 파드 수가 다음 배포 때 원래대로 돌아가는 이유를 managedFields 기록과 Server-Side Apply 충돌 메시지로 확인합니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "클라이언트 쪽 kubectl apply는 누가 값을 바꿨든 파일에 적힌 값으로 덮어씁니다. 그래서 다음 배포 때 kubectl edit로 늘린 파드 수가 오류 없이 원래대로 돌아갑니다."
  - "API 서버는 각 필드의 값을 마지막으로 정한 관리자를 metadata.managedFields에 기록합니다. kubectl apply --server-side로 다른 관리자가 맡은 필드의 값을 바꾸려 하면 API 서버가 충돌로 요청을 거부합니다."
  - "HPA로 파드 수를 자동 조절할 때는 HPA가 replicas를 맡은 뒤에 Deployment 매니페스트에서 replicas를 뺍니다. 그 전에 빼면 파드 수가 기본값인 1로 줄어들 수 있습니다."
tags: [Server-Side Apply, managedFields, kubectl apply, HPA, 쿠버네티스, 충돌]
needs: [reconcile-loop]
next: [helm-crd-lifecycle, argo-cd-gitops, hpa-algorithm]
sources:
  - { t: "쿠버네티스 공식 문서, Server-Side Apply와 필드 관리자", u: "https://kubernetes.io/docs/reference/using-api/server-side-apply/" }
  - { t: "쿠버네티스 공식 문서, 클라이언트 쪽 apply가 변경을 계산하는 규칙", u: "https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/" }
  - { t: "쿠버네티스 공식 문서, HPA를 켠 Deployment에서 replicas 빼기", u: "https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling" }
  - { t: "kubectl v1.38.0 소스, apply의 관리자 이름과 충돌 안내", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/apply/apply.go" }
  - { t: "apimachinery v1.38.0 소스, 충돌 메시지 형식", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apimachinery/pkg/util/managedfields/internal/conflict.go" }
---

배포 파이프라인은 `kubectl apply -f web.yaml`을 실행해 Deployment `web`을 배포합니다. 주문이 몰린 밤에 당직자가 `kubectl edit`으로 파드를 3개에서 5개로 늘렸습니다. 다음 날 아침 배포가 끝나자 파드가 다시 3개로 줄었습니다. 그런데 파이프라인에는 오류 기록이 하나도 없습니다.

## 실습용 Deployment의 파드 수를 늘려 봅니다

내 PC에서 `kubectl`로 실습용 클러스터에 접속합니다. `kubectl`과 클러스터 버전은 모두 v1.38로 가정합니다. 이 글의 출력은 kubectl v1.38.0 소스와 쿠버네티스 공식 문서의 형식을 따른 예시입니다.

먼저 내 PC에서 현재 연결 설정의 이름을 확인합니다. 아래 출력에서 `practice`는 예시입니다. 실습용 클러스터에 연결했을 때만 다음 명령으로 네임스페이스를 만듭니다.

```console
$ kubectl config current-context
practice
$ kubectl create namespace ssa-lab
namespace/ssa-lab created
```

`ssa-lab`이 이미 있다는 오류가 나오면 실습을 멈춥니다.

같은 터미널에서 빈 작업 폴더를 만들고 그 안에 `web.yaml`을 저장합니다. 이처럼 쿠버네티스 객체의 설정을 적은 파일을 매니페스트라고 합니다. HPA는 파드 수를 자동으로 조절하는 컨트롤러입니다. 뒤에서 HPA가 CPU 사용률을 계산할 때 CPU 요청량(`requests`)을 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > web.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: ssa-lab
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
        - name: nginx
          image: registry.k8s.io/nginx-slim:0.21
          resources:
            requests: {cpu: 100m}
YAML
```

작업 폴더에서 파일을 적용한 뒤 `kubectl edit`으로 Deployment를 엽니다. 편집기에서 파드 수를 지정하는 `spec.replicas` 값을 3에서 5로 바꾸고 저장합니다.

```console
$ kubectl apply -f web.yaml
deployment.apps/web created
$ kubectl -n ssa-lab edit deployment web
deployment.apps/web edited
```

## replicas는 누가 관리할까요?

쿠버네티스에서는 객체의 각 필드를 관리하는 도구나 컨트롤러를 필드 관리자(field manager)라고 합니다. API 서버는 필드마다 마지막으로 값을 정한 관리자의 이름을 `metadata.managedFields`에 기록합니다.

`kubectl get`은 기본적으로 이 목록을 숨깁니다. 내 PC에서 `--show-managed-fields`를 붙여 목록을 확인합니다. [Server-Side Apply 공식 문서](https://kubernetes.io/docs/reference/using-api/server-side-apply/#field-management)의 예시 형식에 맞춰 출력의 일부만 실었습니다.

```console
$ kubectl -n ssa-lab get deployment web -o yaml --show-managed-fields
...
  managedFields:
  - apiVersion: apps/v1
    fieldsType: FieldsV1
    fieldsV1:
      f:metadata:
        f:annotations:
          ...
          f:kubectl.kubernetes.io/last-applied-configuration: {}
      f:spec:
        ...
    manager: kubectl-client-side-apply
    operation: Update
    time: ...
  - apiVersion: apps/v1
    fieldsType: FieldsV1
    fieldsV1:
      f:spec:
        f:replicas: {}
    manager: kubectl-edit
    operation: Update
    time: ...
...
```

`manager`는 관리자 이름입니다. `fieldsV1` 아래에서 `f:`로 시작하는 키를 따라가면 그 관리자가 맡은 필드를 알 수 있습니다.

값을 바꾸면 그 필드의 관리자도 바꾼 쪽으로 옮겨 갑니다. 앞에서 `kubectl edit`으로 파드 수를 5로 바꿨으므로 `kubectl-edit` 항목에 `f:replicas`가 있습니다.

`kubectl-client-side-apply`와 `kubectl-edit`은 kubectl 소스에 정해진 기본 관리자 이름입니다. `operation`은 마지막으로 필드 값을 바꾼 요청의 종류를 나타냅니다. 서버에서 변경 내용을 계산하는 Server-Side Apply 요청이면 `Apply`, 그 밖의 쓰기 요청이면 `Update`로 표시합니다.

목록이 길어서 내 PC에서 `jq`로 `spec.replicas`를 맡은 관리자만 확인합니다. `jq`는 JSON에서 원하는 항목을 골라내는 도구입니다. 마지막 칸에는 하위 자원(subresource) 이름이 나옵니다. 하위 자원이 없으면 `-`로 표시합니다.

```console
$ kubectl -n ssa-lab get deployment web -o json --show-managed-fields |
  jq -r '.metadata.managedFields[] | select(.fieldsV1["f:spec"]["f:replicas"])
    | "\(.manager) \(.operation) \(.subresource // "-")"'
kubectl-edit Update -
```

## 클라이언트 쪽 apply는 파일 값으로 덮어씁니다

아침 배포 때처럼 작업 폴더에서 같은 파일을 다시 적용합니다. 파드 수가 어떻게 바뀌는지 확인합니다.

```console
$ kubectl apply -f web.yaml
deployment.apps/web configured
$ kubectl -n ssa-lab get deployment web -o jsonpath='{.spec.replicas}{"\n"}'
3
```

`--server-side` 없이 `kubectl apply`를 실행하면 내 PC에서 kubectl이 변경 내용을 계산합니다. 이 방식을 클라이언트 쪽 apply라고 합니다. kubectl은 이번에 적용할 파일과 클러스터의 현재 설정, 지난번에 적용한 파일을 비교합니다. 지난번 파일의 내용은 `kubectl.kubernetes.io/last-applied-configuration` 주석에 남아 있습니다.

[공식 문서의 규칙](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#merging-changes-to-primitive-fields)에 따르면 숫자나 문자열 필드는 파일에 적힌 값으로 덮어씁니다. 현재 값이 얼마인지, 누가 왜 바꿨는지는 따지지 않습니다. 그래서 파드 수가 5에서 파일에 적힌 3으로 돌아갔습니다.

kubectl은 이 변경 내용을 일반 PATCH 요청으로 보냅니다. Apply 이외의 쓰기 요청은 다른 관리자가 맡은 필드를 바꿔도 충돌로 실패하지 않습니다. 내 PC에서 앞의 `jq` 명령을 다시 실행하면 `kubectl-client-side-apply Update -`가 나옵니다.

## 서버 쪽 apply에서는 언제 충돌이 날까요?

`--server-side`를 붙이면 kubectl은 파일 전체를 Apply 요청으로 보냅니다. API 서버가 변경 내용을 계산합니다. 이 방식을 Server-Side Apply(SSA)라고 합니다. 기본 관리자 이름은 `kubectl`입니다.

```compare
title: kubectl-edit이 replicas를 5로 바꾼 뒤
panels:
  - t: 클라이언트 쪽 apply
    tone: red
    sub: "`kubectl apply -f web.yaml`"
    steps:
      - PC에서 계산 | 파일에 3이 있으니 3으로
      - PATCH 요청 | Update는 충돌을 따지지 않음
      - 결과 | 오류 없이 3, 관리자도 바뀜
  - t: 서버 쪽 apply
    tone: green
    sub: "`kubectl apply --server-side -f web.yaml`"
    steps:
      - Apply 요청 | 파일 전체와 관리자 kubectl
      - 서버가 비교 | 다른 관리자의 다른 값을 찾음
      - 결과 | 409 충돌, 아무것도 안 바꿈
```

내 PC에서 `kubectl edit`으로 파드 수를 다시 5로 늘립니다. 그런 다음 작업 폴더에서 `--server-side`를 붙여 같은 파일을 적용합니다. 아래 출력은 kubectl과 apimachinery v1.38.0 소스의 메시지 형식을 따랐습니다. 첫 줄은 길어서 두 줄로 나눴습니다.

```console
$ kubectl -n ssa-lab edit deployment web
deployment.apps/web edited
$ kubectl apply --server-side -f web.yaml
error: Apply failed with 1 conflict: conflict with "kubectl-edit"
 using apps/v1: .spec.replicas
Please review the fields above--they currently have other managers. Here
are the ways you can resolve this warning:
...
```

API 서버는 다른 관리자가 맡은 필드의 현재 값과 파일에 적힌 값을 비교합니다. 값이 다른 필드가 하나라도 있으면 아무것도 바꾸지 않고 HTTP 409(충돌)를 반환합니다.

공식 문서에 따르면 서버 쪽 apply로 처음 전환할 때는 `kubectl`이 `kubectl-client-side-apply`가 맡던 필드를 충돌 없이 넘겨받습니다. 그래서 이번에는 `kubectl-edit`이 맡은 `replicas`에서만 충돌이 났습니다.

공식 문서는 세 가지 해결책을 제시합니다.

- 파일 값이 맞으면 `--force-conflicts`를 붙여 다시 적용합니다. API 서버가 파일 값으로 덮어쓰고 다른 관리자의 목록에서 해당 필드를 뺍니다.
- 앞으로 이 필드의 값을 직접 정하지 않으려면 파일에서 필드를 뺍니다. 현재 값은 그대로 유지되고 내 관리 목록에서만 필드가 빠집니다.
- 현재 값이 맞으면 파일에도 같은 값인 5를 적습니다. 그러면 두 관리자가 이 필드를 함께 맡습니다.

여기서는 파일에 적힌 3이 맞다고 보고 작업 폴더에서 다음 명령을 실행합니다. 적용 후 앞의 `jq` 명령을 다시 실행하면 `kubectl Apply -`가 나옵니다.

```console
$ kubectl apply --server-side --force-conflicts -f web.yaml
deployment.apps/web serverside-applied
```

## HPA가 replicas를 맡은 뒤에 파일에서 뺍니다

HPA는 CPU 사용률 같은 지표를 보고 파드 수를 조절합니다. 파드 수를 계산하는 방법은 [HPA 글](/posts/hpa-algorithm/)에서 설명합니다.

Deployment에는 파드 수를 조절하는 `scale` 하위 자원이 있습니다. HPA는 여기에 Update 요청을 보내 `spec.replicas`를 바꿉니다. HPA는 관리자 이름을 따로 보내지 않습니다. 그래서 API 서버는 요청의 User-Agent에서 첫 번째 `/` 앞에 있는 문자열을 관리자 이름으로 씁니다. 보통 `kube-controller-manager`입니다.

파일에 `replicas: 3`이 남아 있으면 클라이언트 쪽 apply는 배포할 때마다 파드 수를 3으로 되돌립니다. 그러면 HPA가 파드 수를 다시 늘립니다. [HPA 공식 문서](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling)에서는 이런 일이 반복되지 않도록 매니페스트에서 `spec.replicas`를 빼라고 권합니다.

```seq
title: 파일에 replicas 3이 남은 채 HPA를 켜면
actors: [파이프라인, API 서버, HPA]
msgs:
  - { from: HPA, to: API 서버, t: replicas 6, d: 부하가 늘어남 }
  - { from: 파이프라인, to: API 서버, t: 클라이언트 쪽 apply, d: 파일 값 3, tone: red }
  - { note: 파드 3개로 줄어듦, at: API 서버, tone: red }
  - { from: HPA, to: API 서버, t: replicas 6, d: 다음 계산에서 다시 늘림 }
  - { gap: 배포할 때마다 되풀이 }
```

그렇다고 지금 바로 빼면 안 됩니다. 공식 문서에 따르면 다른 관리자가 없는 필드를 파일에서 빼고 적용하면 API 서버는 그 필드를 지우거나 기본값으로 되돌립니다. Deployment의 `replicas` 기본값은 1입니다. 지금 `replicas`는 `kubectl` 혼자 맡고 있습니다.

SSA 공식 문서에서는 먼저 HPA가 `replicas`를 맡을 때까지 파일에 이 필드를 남겨 두라고 안내합니다. CPU 사용률을 읽으려면 클러스터에 metrics-server가 있어야 합니다. 내 PC에서 다음 명령으로 HPA를 만듭니다.

```console
$ kubectl -n ssa-lab autoscale deployment web --cpu=50% --min=1 --max=5
horizontalpodautoscaler.autoscaling/web autoscaled
```

실습용 파드는 HTTP 요청을 받지 않아 CPU를 거의 쓰지 않습니다. 그래서 HPA가 파드 수를 1로 줄입니다. 기본 설정에서는 파드 수가 줄어들기까지 몇 분이 걸릴 수 있습니다. 파드 수가 줄면 내 PC에서 `jq`로 관리자를 다시 확인합니다.

```console
$ kubectl -n ssa-lab get deployment web -o json --show-managed-fields |
  jq -r '.metadata.managedFields[] | select(.fieldsV1["f:spec"]["f:replicas"])
    | "\(.manager) \(.operation) \(.subresource // "-")"'
kube-controller-manager Update scale
```

이제 `replicas`를 맡은 관리자는 `kube-controller-manager`입니다. 마지막 칸의 `scale`은 HPA가 파드 수를 바꿀 때 쓴 하위 자원입니다. 작업 폴더에서 같은 파일을 서버 쪽 apply로 다시 적용하면 HPA와 충돌합니다. 출력 형식은 앞의 예시와 같습니다. 긴 첫 줄은 두 줄로 나눴습니다.

```console
$ kubectl apply --server-side -f web.yaml
error: Apply failed with 1 conflict: conflict with "kube-controller-manager"
 with subresource "scale" using apps/v1: .spec.replicas
...
```

이 충돌이 `replicas`를 빼도 된다는 신호입니다. `kubectl` 항목에는 이미 `replicas`가 없고 HPA가 맡고 있습니다.

편집기에서 `web.yaml`의 `replicas: 3` 줄을 지우고 작업 폴더에서 파일을 다시 적용합니다. 파드 수는 HPA가 정한 1로 유지됩니다. 앞의 `jq` 명령을 다시 실행해도 결과는 같습니다.

```console
$ kubectl apply --server-side -f web.yaml
deployment.apps/web serverside-applied
$ kubectl -n ssa-lab get deployment web -o jsonpath='{.spec.replicas}{"\n"}'
1
```

[공식 문서](https://kubernetes.io/docs/reference/using-api/server-side-apply/#transferring-ownership)에는 HPA가 파드 수를 바꿀 때까지 기다리지 않고 `replicas`를 넘기는 방법도 나옵니다. 먼저 `replicas`만 담은 파일에 현재 값을 적습니다. 이 파일을 적용할 때 `handover-to-hpa` 같은 임시 관리자 이름을 지정합니다. 그러면 임시 관리자도 `replicas`를 함께 맡으므로 `kubectl`이 관리를 그만둬도 파드 수가 기본값으로 돌아가지 않습니다.

클라이언트 쪽 apply를 계속 쓴다면 `kubectl apply edit-last-applied`로 주석에서 `replicas`를 먼저 지운 뒤 파일에서도 뺍니다. Argo CD로 배포할 때 생기는 같은 문제는 [Argo CD 글](/posts/argo-cd-gitops/)에서 다룹니다.

> [!WARNING]
> 파이프라인에서 매번 `--force-conflicts`를 붙이면 충돌 메시지가 나오지 않습니다. 클라이언트 쪽 apply처럼 HPA나 다른 사람이 정한 값을 알림 없이 덮어씁니다. 충돌 메시지를 보고 어느 값이 맞는지 판단합니다. 덮어쓰기로 했다면 그때만 이 옵션을 붙입니다.

실습을 마치면 내 PC에서 `kubectl delete namespace ssa-lab`으로 Deployment와 HPA를 함께 지웁니다.
