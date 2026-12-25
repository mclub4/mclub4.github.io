---
title: "웹훅 하나가 멈추면 왜 새 파드를 못 만들까"
description: "파드 생성 오류에서 웹훅 이름을 찾고, 검사 서버가 자기 파드까지 막는 교착을 풉니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "웹훅 호출이 실패하면 API 서버는 기본 설정(failurePolicy: Fail)에 따라 해당 파드의 생성 요청을 거절합니다."
  - "failurePolicy가 Fail이고 검사 서버의 파드도 검사 대상이면, 응답할 검사 서버가 하나도 없을 때 대체 파드도 만들 수 없습니다."
  - "namespaceSelector로 검사 서버 전용 네임스페이스를 검사 대상에서 빼면 그 안에 파드를 만들 때는 이 웹훅을 호출하지 않습니다."
tags: [쿠버네티스, admission webhook, failurePolicy, namespaceSelector, EndpointSlice]
needs: [reconcile-loop]
next: [alb-ready, policy-engine]
sources:
  - { t: "Amazon EKS 문제 해결 문서, 웹훅 호출 오류와 이벤트 확인", u: "https://docs.aws.amazon.com/eks/latest/userguide/control-plane-egress-troubleshooting.html" }
  - { t: "쿠버네티스 공식 문서, 웹훅 호출 조건과 실패 처리", u: "https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/" }
  - { t: "쿠버네티스 공식 문서, 웹훅 검사 범위와 교착 예방", u: "https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/" }
  - { t: "쿠버네티스 공식 문서, Service와 EndpointSlice의 연결 및 준비 상태", u: "https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/" }
  - { t: "kubectl create 명령 참조, 네임스페이스 지정과 서버에서의 모의 실행", u: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/" }
---

쇼핑몰에 손님이 몰려 웹 서버를 더 띄우려는데 한 대도 늘지 않습니다. 옆 팀에서는 매일 아침 돌리던 주문 집계 프로그램이 오늘따라 시작도 못 합니다. 어제부터 떠 있던 웹 서버들은 여전히 주문을 잘 받습니다. 새 프로그램을 띄울 때 담당자 표시를 확인하는 서버 하나가 멈췄습니다.

## 오류에 찍힌 웹훅 이름부터 봅니다

쿠버네티스에서 프로그램을 띄우는 단위가 파드입니다. 파드를 만들어 달라는 요청은 API 서버가 받습니다. API 서버는 파드 설정을 다른 서버에 보내 검사를 맡길 수 있습니다. 이때 미리 등록해 둔 주소로 검사 요청을 보내는 방식을 웹훅이라고 합니다.

Amazon EKS 공식 문서에 나온 생성 오류에서 웹훅 부분만 추렸습니다.

```text
...
failed calling webhook "my-webhook.example.com": failed to call webhook:
Post "https://my-webhook.example.com/validate?timeout=10s": context deadline exceeded
```

`failed calling webhook` 바로 뒤가 웹훅 이름입니다. 주소 끝의 `timeout=10s`는 이번 호출의 제한 시간이 10초라는 뜻입니다. 맨 끝의 `context deadline exceeded`는 시간 초과를 가리킵니다.

담당자 표시를 빠뜨렸다는 말은 어디에도 없습니다. **API 서버가 검사 결과를 제때 받지 못했습니다.** 검사 서버가 멈춰도, 두 서버 사이에서 통신이 끊겨도 같은 오류가 날 수 있습니다.

## 검사 서버는 어느 단계에서 부를까

쇼핑몰에서는 파드에 `owner=app`처럼 담당자를 표시합니다. 이렇게 자원에 붙이는 이름과 값의 쌍을 레이블이라고 합니다. 검사 서버는 `owner`라는 키가 있는지 봅니다.

API 서버는 누가 요청했는지, 그 요청을 할 권한이 있는지부터 확인합니다. 그다음 파드를 저장하기 전에 설정을 고치거나 정책에 맞는지 검사합니다. 이 과정을 어드미션(admission)이라고 합니다.

```flow
title: owner 검사 대상인 파드의 실제 생성 순서
steps:
  - 인증 | 누가 요청했나?
  - 인가 | 파드를 만들 권한이 있나?
  - t: 변경 단계
    d: 빠진 레이블을 채워 넣을 수 있습니다
    tone: blue
  - 파드 규칙 검사 | 컨테이너 이름이 겹치지는 않나?
  - t: 검증 단계
    d: 웹훅에 owner 레이블 검사를 요청합니다
    tone: orange
    next: 검사 모두 통과
  - t: etcd에 저장
    d: 이제 파드 목록에 보입니다
    tone: green
```

변경 단계(mutating admission)에서는 요청 내용을 바꿀 수 있습니다. 가령 팀 이름을 보고 담당자 레이블을 붙이는 웹훅을 여기에 둘 수 있습니다.

그 뒤에 API 서버는 [바뀐 설정을 검사합니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/registry/generic/registry/store.go#L619-L628). 한 파드 안에 이름이 같은 컨테이너가 둘이면 여기서 걸립니다.

검증 단계(validating admission)에 이르면 웹훅은 설정을 고칠 수 없습니다. 최종 내용을 보고 허용할지 결정합니다. 처음 보낸 파일에 담당자가 빠졌어도 변경 단계에서 채웠다면 이 검사를 통과합니다.

## 10초가 지나면 누가 결정할까

호출이 실패하면 API 서버가 웹훅의 `failurePolicy` 설정을 따릅니다. 기본값은 요청을 거절하는 `Fail`입니다. 담당자를 적어 보냈어도 마찬가지입니다.

쿠버네티스 1.16부터 쓸 수 있는 [웹훅 설정 API v1](https://kubernetes.io/docs/reference/using-api/deprecation-guide/#webhook-resources-v122)에서 `timeoutSeconds`의 기본값은 10초입니다. 웹훅 한 곳의 응답을 기다리는 시간입니다. 연결을 거절당하면 더 일찍 끝날 수 있습니다.

| 파드 생성 시 웹훅 호출 결과 | `Fail` | `Ignore` |
| --- | --- | --- |
| 시간 초과나 연결 오류 | 생성 거절 | 계속 진행 |
| 담당자가 빠져서 거절한다고 답함 | 생성 거절 | 생성 거절 |
| 허용한다고 답함 | 계속 진행 | 계속 진행 |

**표에서 결과가 갈리는 곳은 첫 줄뿐입니다.** 웹훅이 정책 위반이라고 답하면 `Ignore`여도 요청을 거절합니다.

API 서버는 파드를 저장소인 etcd에 기록하기 전에 요청을 거절합니다. 그래서 파드 목록에 실패한 파드조차 보이지 않습니다. 목록 조회는 어드미션을 거치지 않으므로 이 웹훅이 멈춰도 목록은 볼 수 있습니다.

> [!WARNING]
> `Ignore`로 바꾸면 검사 서버가 멈춘 동안 담당자가 빠진 파드도 만들어질 수 있습니다. 그래도 API 서버는 웹훅을 호출하고 답을 기다립니다.

## 두 팀이 같은 웹훅을 쓰고 있을까

평소에는 [파드 수를 맞추는 컨트롤러](/posts/reconcile-loop/)가 대신 생성을 요청합니다. 이때는 쿠버네티스가 남긴 작업 기록인 이벤트에서 생성 실패(`FailedCreate`)를 찾습니다.

두 팀은 같은 클러스터에서 일합니다. 클러스터 안에서 팀이나 용도별로 자원을 나누는 공간이 네임스페이스입니다. 웹 팀은 `shop`, 집계 팀은 `batch`를 씁니다.

두 네임스페이스와 담당자 검사 웹훅이 이미 있는 실습용 클러스터를 예로 듭니다. 내 PC에서 `kubectl`로 접속 대상을 확인하고 이벤트와 웹훅 설정을 조회합니다. 클러스터 전체에서 조회할 권한이 필요합니다.

```bash
kubectl config current-context
kubectl get events --all-namespaces --field-selector reason=FailedCreate
kubectl get validatingwebhookconfigurations,mutatingwebhookconfigurations -o yaml
```

두 팀의 파드 생성 오류에서 웹훅 이름을 찾습니다. 마지막 명령으로 읽은 설정의 `webhooks` 목록에서 `name`이 일치하는 항목을 봅니다. 설정 하나에 웹훅이 여럿 들어갈 수 있습니다.

먼저 `rules`가 파드(`pods`) 생성(`CREATE`)을 포함하는지 확인합니다. `namespaceSelector`는 네임스페이스에 붙은 레이블을 봅니다. `objectSelector`는 생성할 파드에 붙은 레이블을 봅니다.

쿠버네티스 1.30에서 정식 기능이 된 `matchConditions`도 확인합니다. 여기에 적은 조건식이 전부 참이어야 웹훅을 부릅니다. 요청자를 따진다면 컨트롤러의 요청만 검사하고 내 요청은 건너뛸 수도 있습니다.

## 검사 요청을 받을 파드가 있을까

맨 위 예처럼 외부 주소를 직접 등록할 때는 `clientConfig.url`을 씁니다. 쇼핑몰처럼 검사 서버를 클러스터 안에 띄울 때는 `clientConfig.service`를 씁니다. 서비스(Service)는 파드가 바뀌어도 같은 이름으로 요청을 받습니다.

두 팀의 이벤트에 찍힌 웹훅이 `owner.example.com`이라고 해 봅니다. 이 웹훅의 설정을 보니 호출할 서비스 이름은 `owner-check`입니다.

```yaml
name: owner.example.com
failurePolicy: Fail
clientConfig:
  service:
    namespace: example-namespace
    name: owner-check
    path: /validate
```

EndpointSlice에는 서비스에 연결된 파드의 주소와 상태가 담깁니다. 내 PC에서 위의 `namespace`와 `name`으로 서비스와 EndpointSlice를 조회합니다.

```bash
kubectl -n example-namespace get service owner-check -o yaml
kubectl -n example-namespace get endpointslices \
  -l kubernetes.io/service-name=owner-check -o yaml
```

각 EndpointSlice의 `endpoints` 목록이 모두 비었다면 연결된 파드가 없습니다. 이때는 서비스의 `spec.selector`와 검사 서버 파드에 붙일 레이블도 대조합니다.

주소가 있어도 `conditions.ready`가 전부 `false`라면 준비된 파드가 없습니다. 이 예의 서비스는 `publishNotReadyAddresses`가 꺼져 있다고 봅니다. 이 옵션이 켜져 있으면 준비 전에도 `ready`가 `true`로 표시되므로 이 확인 방법을 쓸 수 없습니다.

## 검사 서버가 자기 파드까지 막습니다

검사 서버는 파드 하나로 돌아갑니다. 점검을 하느라 이 파드가 올라간 컴퓨터를 껐습니다. 그런데 `example-namespace`의 파드 생성 이벤트에도 두 팀과 같은 웹훅 호출 오류가 남았습니다.

```cycle
title: 검사 서버의 파드도 검사 대상이고 failurePolicy가 Fail이라면
center: 응답할 파드가 없음
tone: red
steps:
  - 컨트롤러 | 검사 서버용 파드를 새로 요청합니다
  - API 서버 | 그 파드를 만들어도 되는지 웹훅에 묻습니다
  - 호출 실패 | Fail 설정에 따라 생성을 거절합니다
  - 파드 수 부족 | 컨트롤러가 다시 시도합니다
```

검사 서버가 떠야 파드를 만들 수 있는데, 파드를 만들어야 검사 서버가 뜹니다. 이런 상태를 교착이라고 합니다. 이때는 `timeoutSeconds`를 줄여도 교착이 풀리지 않습니다.

## 두 팀의 요청을 같은 파일로 시험합니다

`--dry-run=server`를 붙이면 API 서버가 검사를 하되 파드를 저장하지 않습니다. 두 곳 모두 파드 생성 권한이 필요합니다. 웹훅의 `sideEffects`는 `None`이나 `NoneOnDryRun`이어야 합니다.

내 PC에서 두 곳 모두 `owner-test`라는 파드가 없는지 확인합니다. 빈 작업 폴더를 만들어 다음 파일을 저장합니다.

```bash
kubectl -n shop get pods
kubectl -n batch get pods
work=$(mktemp -d) && cd "$work" &&
cat > my-resource.yaml <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: owner-test
  labels: {owner: app}
spec:
  containers:
    - name: web
      image: nginx:1.30.9
EOF
```

내 PC의 같은 폴더에서 두 팀의 네임스페이스를 각각 지정합니다.

```bash
kubectl -n shop create --dry-run=server -f my-resource.yaml
kubectl -n batch create --dry-run=server -f my-resource.yaml
```

두 요청 모두 `failed calling webhook` 뒤에 `owner.example.com`이 나오는지 확인합니다.

## 검사 서버가 있는 곳은 빼 둡니다

실습용 클러스터에서 `example-namespace`가 검사 서버 전용인지 확인합니다. 앞에서 찾은 검증 웹훅 설정의 `metadata.name`이 `owner-policy`라고 해 봅니다. 수정 권한이 있다면 내 PC의 같은 작업 폴더에서 지금 설정을 저장한 뒤 엽니다. 되돌릴 때는 다시 `kubectl edit`로 열어 `namespaceSelector`를 저장한 파일의 값으로 고칩니다.

```bash
kubectl get validatingwebhookconfiguration owner-policy -o yaml \
  > owner-policy-before.yaml
kubectl edit validatingwebhookconfiguration owner-policy
```

웹훅을 Helm이나 Argo CD로 설치했다면 차트 값의 `namespaceSelector`를 고쳐야 합니다. 클러스터에서만 고치면 다음 동기화 때 되돌아갑니다.

`owner.example.com` 항목에서 `namespaceSelector`를 찾습니다. 기본값인 `{}`는 모든 네임스페이스를 선택합니다. 값이 `{}`라면 아래 내용으로 바꾸고 저장합니다. 이미 조건이 있다면 그대로 두고 `matchExpressions` 목록에 아래 조건만 추가해 저장합니다.

```yaml
namespaceSelector:
  matchExpressions:
    - key: kubernetes.io/metadata.name
      operator: NotIn
      values: [kube-system, example-namespace]
```

쿠버네티스가 `kubernetes.io/metadata.name`에 네임스페이스 이름을 넣어 줍니다. 이 [자동 레이블 기능](https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/#automatic-labelling)은 쿠버네티스 1.22에서 정식 기능이 됐습니다.

`NotIn`은 목록에 없는 곳만 고릅니다. 이제 검사 서버의 파드를 만들 때는 이 웹훅을 부르지 않습니다. 쿠버네티스 구성 요소가 쓰는 `kube-system`도 같은 이유로 뺐습니다. 두 곳에 일반 앱까지 함께 두면 그 앱도 검사를 건너뜁니다.

내 PC에서 앞의 EndpointSlice 조회를 반복합니다. 새 검사 서버 파드의 주소에 `ready: true`가 보이면 같은 폴더에서 두 요청을 다시 보냅니다. 아래는 두 요청이 모두 성공한 예시입니다. [kubectl 소스의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/util/helpers.go#L734-L742)을 따랐습니다.

```console
$ kubectl -n shop create --dry-run=server -f my-resource.yaml
pod/owner-test created (server dry run)
$ kubectl -n batch create --dry-run=server -f my-resource.yaml
pod/owner-test created (server dry run)
```

성공 출력만으로는 웹훅이 호출됐는지 알 수 없습니다. `shop`과 `batch`가 실수로 검사 대상에서 빠졌어도 똑같이 나옵니다. 그래서 내 PC에서 레이블 줄을 뺀 파일을 한 번 더 보내 웹훅이 거절하는지 봅니다. [API 서버 소스의 거절 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/admission/plugin/webhook/errors/statuserror.go#L28-L57)에서 웹훅 이름이 나오는 부분만 예로 들었습니다.

```console
$ sed '/^  labels:/d' my-resource.yaml | kubectl -n shop create --dry-run=server -f -
... admission webhook "owner.example.com" denied the request: ...
$ sed '/^  labels:/d' my-resource.yaml | kubectl -n batch create --dry-run=server -f -
... admission webhook "owner.example.com" denied the request: ...
```

이번에는 `failed calling webhook` 대신 **`denied the request`**가 나옵니다. 두 곳 모두 같은 웹훅이 `owner`가 빠졌다는 이유로 거절했는지 확인합니다.

검사 서버 파드가 하나뿐이면 그 파드가 있는 노드가 멈출 때 다시 `failed calling webhook`이 납니다. [쿠버네티스 안내](https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/)는 클러스터 안의 검사 서버 여러 대를 ClusterIP 서비스 뒤에 두라고 권합니다.
