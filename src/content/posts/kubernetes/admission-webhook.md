---
title: "웹훅 하나가 멈추면 왜 새 파드를 못 만들까"
description: "파드 생성 오류에서 웹훅 이름을 찾고, 검사 서버가 자기 파드까지 막는 교착을 풉니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "모든 파드를 검사하는 웹훅이 응답하지 않으면 기본 설정에서는 클러스터 전체에서 파드 생성이 막힙니다."
  - "웹훅 서버의 네임스페이스를 검사 대상에서 빼 두면, 서버가 멈춰도 그 자리에 새 파드를 띄울 수 있습니다."
tags: [쿠버네티스, admission webhook, failurePolicy, namespaceSelector, ValidatingAdmissionPolicy]
needs: [reconcile-loop]
next: [etcd-watch]
sources:
  - { t: "Amazon EKS 문제 해결 문서, 웹훅 호출 오류와 이벤트 확인", u: "https://docs.aws.amazon.com/eks/latest/userguide/control-plane-egress-troubleshooting.html" }
  - { t: "쿠버네티스 공식 문서, 웹훅 호출 조건과 실패 처리", u: "https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/" }
  - { t: "쿠버네티스 API 서버 소스, 생성 요청의 검증과 저장 순서", u: "https://github.com/kubernetes/kubernetes/blob/v1.34.0/staging/src/k8s.io/apiserver/pkg/registry/generic/registry/store.go#L501-L526" }
  - { t: "쿠버네티스 공식 문서, 웹훅 검사 범위와 교착 예방", u: "https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/" }
  - { t: "쿠버네티스 공식 문서, ValidatingAdmissionPolicy와 CEL 검사식", u: "https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/" }
---

쇼핑몰에 손님이 몰려 웹 서버를 더 띄우려는데 한 대도 늘지 않습니다. 옆 팀에서는 매일 아침 돌리던 주문 집계 프로그램이 오늘따라 시작도 못 합니다. 어제부터 떠 있던 웹 서버들은 여전히 주문을 잘 받습니다. 멈춘 건 새로 띄울 프로그램에 담당자 이름이 적혀 있는지 검사하는 서버 하나입니다.

## 오류에 찍힌 웹훅 이름부터 봅니다

쿠버네티스에서 프로그램을 띄우는 단위가 파드입니다. 파드를 만들어 달라는 요청은 API 서버가 받습니다. API 서버는 파드 설정을 다른 서버에 보내 검사를 맡길 수 있습니다. 이때 미리 등록해 둔 주소로 검사 요청을 보내는 방식을 웹훅이라고 합니다.

새 파드의 설정을 `my-resource.yaml`에 적어 API 서버에 보냅니다. 아래는 Amazon EKS 공식 문서의 오류 예시에서 웹훅 부분만 남긴 화면입니다.

```console
$ kubectl apply -f my-resource.yaml
...
failed calling webhook "my-webhook.example.com": failed to call webhook:
Post "https://my-webhook.example.com/validate?timeout=10s": context deadline exceeded
```

`failed calling webhook` 바로 뒤가 웹훅 이름입니다. 주소 끝에 `timeout=10s`가 붙었으니 API 서버는 답을 최대 10초까지 기다립니다. 맨 끝의 `context deadline exceeded`는 그 시간이 다 지났다는 뜻입니다.

담당자 이름을 빠뜨렸다는 말은 어디에도 없습니다. **API 서버가 검사 결과를 제때 받지 못했습니다.** 검사 서버가 멈춰도, 두 서버 사이에서 통신이 끊겨도 같은 오류가 날 수 있습니다.

## 검사 서버는 어느 단계에서 부를까

파드에 `owner`라는 항목을 붙여 담당자를 표시한다고 해 봅니다. 이렇게 자원에 붙이는 이름과 값의 쌍을 레이블이라고 합니다. 여기서는 `owner` 레이블이 있어야 파드를 만들 수 있습니다.

API 서버는 누가 요청했는지, 그 요청을 할 권한이 있는지부터 확인합니다. 그다음 파드를 저장하기 전에 설정을 고치거나 정책에 맞는지 검사합니다. 이 과정을 어드미션(admission)이라고 합니다.

```flow
title: 파드 하나를 만들어 달라는 요청이 가는 길
steps:
  - 인증 | 누가 요청했나?
  - 인가 | 파드를 만들 권한이 있나?
  - t: 변경 단계
    d: 빠진 레이블을 채워 넣을 수 있습니다
    tone: blue
  - 스키마 검증 | 컨테이너 이름이 겹치지는 않나?
  - t: 검증 단계
    d: 웹훅에 owner 레이블 검사를 요청합니다
    tone: orange
    next: 검사 통과
  - t: etcd에 저장
    d: 이제 파드 목록에 보입니다
    tone: green
```

변경 단계(mutating admission)에서는 요청 내용을 바꿀 수 있습니다. 가령 팀 이름을 보고 담당자 레이블을 붙이는 웹훅을 여기에 둘 수 있습니다.

그 뒤에 API 서버가 바뀐 설정을 파드의 스키마와 대조합니다. 스키마는 각 항목에 어떤 값을 적을 수 있는지 정한 규칙입니다. 한 파드 안에 이름이 같은 컨테이너가 둘이면 여기서 걸립니다.

검증 단계(validating admission)에 이르면 웹훅은 설정을 고칠 수 없습니다. 최종 내용을 보고 허용할지 결정합니다. 처음 보낸 파일에 담당자가 빠졌어도 변경 단계에서 채웠다면 이 검사를 통과합니다.

그런데 검사 서버가 답하지 않으면 담당자를 처음부터 적어 보낸 파드는 어떻게 될까요?

## 10초가 지나면 누가 결정할까

쿠버네티스 1.16부터 쓸 수 있는 [웹훅 설정 API v1](https://kubernetes.io/docs/reference/using-api/deprecation-guide/#webhook-resources-v122)에서 `timeoutSeconds`의 기본값은 10초입니다. 웹훅 한 곳의 응답을 기다리는 시간입니다. 연결을 거절당하면 10초를 다 쓰기 전에 호출이 끝날 수도 있습니다.

호출이 실패했을 때 API 서버가 어떻게 할지는 `failurePolicy`로 정합니다. 기본값은 `Fail`입니다.

| 웹훅 호출 결과 | `Fail` | `Ignore` |
| --- | --- | --- |
| 시간 초과 | 생성 거절 | 다음 검사로 진행 |
| 담당자가 빠졌다고 답함 | 생성 거절 | 생성 거절 |
| 담당자가 있다고 답함 | 다음 검사로 진행 | 다음 검사로 진행 |

**표에서 결과가 갈리는 곳은 첫 줄뿐입니다.** 웹훅이 정책 위반이라고 답하면 `Ignore`여도 요청을 거절합니다.

앞의 예에서는 시간이 다 돼서 API 서버가 생성을 거절했습니다. 저장소인 etcd에 파드가 기록되기 전입니다. 그래서 `kubectl get pods`로 찾아봐도 실패한 파드조차 보이지 않습니다.

> [!WARNING]
> `Ignore`로 바꾸면 검사 서버가 멈춘 동안 담당자가 빠진 파드도 만들어질 수 있습니다. 그래도 API 서버는 웹훅을 호출하고 답을 기다립니다.

## 두 팀이 같은 웹훅을 쓰고 있을까

평소에는 파드를 하나씩 직접 만들 일이 드뭅니다. [파드 수를 맞추는 컨트롤러](/posts/reconcile-loop/)가 대신 생성을 요청합니다. 이때는 쿠버네티스가 남긴 작업 기록인 이벤트에서 생성 실패(`FailedCreate`)를 찾습니다.

```bash
kubectl get events --all-namespaces --field-selector reason=FailedCreate
kubectl get validatingwebhookconfigurations,mutatingwebhookconfigurations -o yaml
```

첫 명령으로 두 팀의 오류에 같은 웹훅 이름이 나오는지 봅니다. 두 번째 명령은 검증 단계와 변경 단계에 등록한 웹훅 설정을 보여 줍니다. 설정 하나에 웹훅이 여럿 들어갈 수 있습니다. 오류에 나온 이름은 `webhooks` 목록에서 각 항목의 `name`과 대조합니다.

해당 웹훅의 `rules`에서 파드(`pods`) 생성(`CREATE`)을 검사하는지 봅니다. 이어서 어느 네임스페이스에 적용하는지 살핍니다. 네임스페이스는 한 클러스터 안에서 팀이나 용도별로 자원을 나눠 두는 공간입니다.

모든 네임스페이스에서 파드를 만들 때마다 이 웹훅을 부른다면 어떻게 될까요? 검사 서버가 멈춘 동안은 어느 팀도 새 파드를 만들 수 없습니다. 반면 파드 목록을 읽을 때는 어드미션을 거치지 않습니다. 그래서 같은 API 서버에 보낸 조회 요청은 잘 됩니다.

## 검사 서버가 자기 파드까지 막습니다

검사 서버도 같은 클러스터에서 파드 하나로 돌린다고 해 봅니다. 점검을 하느라 이 파드가 올라간 컴퓨터를 껐습니다. 이제 검사 요청을 받을 파드가 하나도 없습니다.

```cycle
title: 검사 서버의 파드도 검사 대상이라면
center: 응답할 파드가 없음
tone: red
steps:
  - 컨트롤러 | 검사 서버용 파드를 새로 요청합니다
  - API 서버 | 그 파드를 만들어도 되는지 웹훅에 묻습니다
  - 호출 실패 | Fail 설정에 따라 생성을 거절합니다
  - 파드 수 부족 | 컨트롤러가 다시 시도합니다
```

검사 서버가 떠야 파드를 만들 수 있는데, 파드를 만들어야 검사 서버가 뜹니다. 이런 상태를 교착이라고 합니다. 이때는 `timeoutSeconds`를 줄여도 교착이 풀리지 않습니다.

## 검사 서버가 있는 곳은 빼 둡니다

웹훅 설정의 `namespaceSelector`로 검사할 네임스페이스를 고릅니다. 검사 서버 전용 네임스페이스가 `example-namespace`라고 해 봅니다. 해당 웹훅의 `rules`와 같은 깊이에 다음 항목을 둡니다.

```yaml
namespaceSelector:
  matchExpressions:
    - key: kubernetes.io/metadata.name
      operator: NotIn
      values: [kube-system, example-namespace]
```

여기서는 **네임스페이스에 붙은 레이블**을 봅니다. 쿠버네티스가 `kubernetes.io/metadata.name`에 네임스페이스 이름을 넣어 줍니다. 이 [자동 레이블 기능](https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/#automatic-labelling)은 쿠버네티스 1.22에서 정식 기능이 됐습니다.

`NotIn`은 목록에 없는 곳만 고릅니다. 이제 검사 서버의 파드를 만들 때는 이 웹훅을 부르지 않습니다. 쿠버네티스 구성 요소가 쓰는 `kube-system`도 같은 이유로 뺐습니다. 두 곳에 일반 앱까지 함께 두면 그 앱도 검사를 건너뜁니다.

검사 서버가 다시 뜨면 두 팀의 네임스페이스에서 파드 생성을 시험합니다. `--dry-run=server`를 붙이면 API 서버가 검사를 마쳐도 파드를 저장하지 않습니다.

```bash
kubectl create --dry-run=server -f my-resource.yaml
```

먼저 담당자를 적은 파드가 검사를 통과하는지 봅니다. 담당자를 자동으로 채우는 규칙이 없다면 `owner`를 빼고 한 번 더 보냅니다. 이번에는 시간 초과 대신 담당자가 빠졌다는 거절 사유가 와야 합니다.

## 담당자 레이블 하나를 보려고 서버를 띄워야 할까

파드 설정만 읽어도 답을 낼 수 있다면 API 서버 안에서 바로 검사할 수 있습니다. 쿠버네티스 1.30에서 정식 기능이 된 `ValidatingAdmissionPolicy`를 씁니다. 정책에 검사 조건을 적을 때 쓰는 언어가 CEL입니다.

가령 정책의 `spec` 아래에 이렇게 적습니다.

```yaml
validations:
  - expression: "has(object.metadata.labels) && 'owner' in object.metadata.labels"
    message: "파드에 owner 레이블을 붙여 주세요."
```

`&&` 왼쪽은 레이블 항목이 있는지, 오른쪽은 그 안에 `owner`라는 키가 있는지 봅니다. 값이 비어 있어도 키만 있으면 이 식은 통과합니다.

정책을 만들고 나면 어디에 적용할지 정하는 `ValidatingAdmissionPolicyBinding`도 필요합니다. 두 팀의 파드를 대상으로 고르고 `validationActions`에 `Deny`를 넣습니다. 그러면 API 서버가 `owner`가 빠진 요청을 거절합니다. 기존 웹훅을 이 정책으로 교체하면 검사 서버를 따로 띄울 필요가 없습니다.

그런데 담당자가 오늘 당직을 서는 사람인지도 확인하고 싶다면 어떨까요? 파드 설정에는 오늘 당직 명단이 없습니다. 요청이 올 때마다 외부 당직 시스템에 물어봐야 한다면 그때는 웹훅을 씁니다.
