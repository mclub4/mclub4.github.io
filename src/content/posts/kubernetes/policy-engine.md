---
title: "파드 규칙을 적용하려면 Kyverno가 꼭 필요할까"
description: "ValidatingAdmissionPolicy로 API 서버에서 이미지 저장소와 태그, 파드 라벨을 검사하는 방법과 웹훅 엔진이 필요한 경우를 살펴봅니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Kyverno 1.20에서는 ClusterPolicy가 클러스터에 남아 있어도 규칙을 검사하지 않습니다."
  - "쿠버네티스 v1.30부터 정식 기능인 ValidatingAdmissionPolicy를 쓰면 API 서버가 이미지 저장소와 태그, 필수 라벨을 직접 검사합니다. 별도 검사 서버가 필요 없어 그 서버의 장애를 걱정할 일도 없습니다."
  - "기존 자원을 다시 검사하거나 다른 데이터를 조회하거나 이미지 서명을 검증해야 한다면 Kyverno나 Gatekeeper 같은 웹훅 엔진을 함께 씁니다."
tags: [ValidatingAdmissionPolicy, CEL, Kyverno, Gatekeeper, admission, 쿠버네티스]
needs: [psa-multitenant, admission-webhook]
next: [quota-limitrange, crd-operator]
sources:
  - { t: "쿠버네티스 v1.38, Validating Admission Policy", u: "https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/" }
  - { t: "쿠버네티스 v1.38.0 소스, 정책 거절과 경고 문구", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/admission/plugin/policy/validating/dispatcher.go#L250-L316" }
  - { t: "Kyverno 1.20, 업그레이드 안내(legacy 정책 실행 중단)", u: "https://kyverno.io/docs/installation/upgrading/" }
  - { t: "Kyverno 1.20, ValidatingPolicy와 ValidatingAdmissionPolicy 비교", u: "https://kyverno.io/docs/policy-types/validating-policy/" }
  - { t: "Gatekeeper v3.24.0, Helm 차트 기본값", u: "https://github.com/open-policy-agent/gatekeeper/blob/v3.24.0/charts/gatekeeper/values.yaml" }
---

플랫폼 팀은 Kyverno의 `ClusterPolicy` 세 개로 파드를 검사해 왔습니다. 이미지는 사내 레지스트리에서만 가져와야 합니다. 이미지에는 태그를, 파드에는 `team` 라벨을 붙여야 합니다. 그런데 Kyverno를 1.20으로 올리려니 Helm이 이전 형식의 정책은 더 이상 실행되지 않는다며 업그레이드를 중단합니다. 새 형식으로 옮겨야 하는데, 옮길 곳이 Kyverno여야 하는지부터 정해야 합니다.

## 1.20부터 ClusterPolicy가 멈춥니다

[Kyverno 업그레이드 안내](https://kyverno.io/docs/installation/upgrading/)에 따르면 Kyverno는 1.20부터 다음 정책을 실행하지 않습니다. `ClusterPolicy`, `Policy`, `CleanupPolicy`, `ClusterCleanupPolicy`, 이전 형식의 `PolicyException`이 여기에 해당합니다. 이 리소스들을 조회하거나 삭제할 수는 있지만 Kyverno가 규칙을 검사하지는 않습니다. 이 형식을 모두 지원하는 마지막 버전은 1.19입니다.

이런 리소스가 남아 있으면 Helm 차트가 업그레이드를 막습니다. `upgrade.acknowledgeLegacyPoliciesNotEnforced=true`로 설정하면 업그레이드를 진행할 수 있습니다. YAML로 설치하면 업그레이드를 막지 않고 정책 상태를 `NotReady`로 표시합니다. 어느 쪽이든 기존 정책은 남지만 새 형식으로 옮기기 전까지는 해당 규칙이 적용되지 않습니다.

그래서 할 일은 CEL로 다시 쓰기입니다. CEL(Common Expression Language)은 쿠버네티스가 정책과 검증 규칙에 쓰는 식 언어입니다. 다시 쓸 곳은 세 군데입니다.

| 규칙을 작성할 리소스 | 검사하는 곳 | 기본 규칙 언어 |
| --- | --- | --- |
| ValidatingAdmissionPolicy | API 서버 프로세스 안 | CEL |
| Kyverno ValidatingPolicy | Kyverno 파드(웹훅) | CEL과 Kyverno 확장 함수 |
| Gatekeeper ConstraintTemplate | Gatekeeper 파드(웹훅) | Rego 또는 CEL |

[Pod Security Admission](/posts/psa-multitenant/)은 미리 정해진 항목만 검사하므로 이 세 규칙을 추가할 수 없습니다. 반면 ValidatingAdmissionPolicy(이하 VAP)를 쓰면 API 서버가 직접 세 규칙을 검사합니다. VAP는 쿠버네티스 v1.30에서 정식 기능이 됐으며 기본으로 켜져 있습니다.

## 파드를 만들 때 API 서버가 세 규칙을 검사하도록 설정합니다

VAP를 쓰려면 정책과 바인딩을 모두 만들어야 합니다. 정책(`ValidatingAdmissionPolicy`)에는 검사할 규칙을 씁니다. 바인딩(`ValidatingAdmissionPolicyBinding`)에서는 정책을 어디에 적용할지 정합니다.

먼저 내 PC에서 클러스터 관리자 권한으로 정책을 만듭니다. 예제에서는 kubectl v1.38을 씁니다.

```bash
kubectl apply -f - <<'YAML'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: pod-rules
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: ["CREATE"]
        resources: ["pods"]
  variables:
    - name: images
      expression: |-
        object.spec.containers.map(c, c.image) +
        object.spec.?initContainers.orValue([]).map(c, c.image)
  validations:
    - expression: "variables.images.all(i, i.startsWith('registry.example.com/'))"
      message: "images must come from registry.example.com"
      reason: Forbidden
    - expression: "variables.images.all(i, i.contains('@') || i.matches('^[^@]*:[^/]*$'))"
      message: "images must have a tag or digest"
      reason: Forbidden
    - expression: "'team' in object.metadata.?labels.orValue({})"
      message: "label team is required"
      reason: Forbidden
YAML
```

`variables.images`는 일반 컨테이너와 init 컨테이너의 이미지를 한 목록으로 모읍니다. `.?`와 `orValue`는 필드가 없을 때 기본값을 쓰는 [CEL 문법](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#optional-parameters)입니다.

두 번째 식은 이미지 이름에서 마지막 `:` 뒤에 `/`가 없을 때만 태그가 있다고 판단합니다. 예를 들어 `registry.example.com:5000/web`에서 `5000`은 포트 번호입니다. `:5000` 뒤에 `/`가 있으므로 태그가 없는 이미지로 봅니다.

이름에 `@`가 있으면 이미지 내용의 해시값인 digest로 고정했다고 봅니다. `:latest`도 태그이므로 이 검사를 통과합니다. `:latest`를 막으려면 검증 식을 하나 더 추가합니다.

`reason: Forbidden`을 생략하면 API 서버는 [`Invalid`를 씁니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/admission/plugin/policy/validating/dispatcher.go#L309-L316). 이때 kubectl은 오류를 필드 검증 실패 형식으로 표시해 메시지를 읽기 어렵습니다.

이 정책은 파드 생성 요청만 검사합니다. 그래서 규칙을 어겨도 API 서버는 Deployment를 저장합니다. 이후 ReplicaSet 컨트롤러가 파드 생성을 요청하면 그때 API 서버가 거절합니다. Deployment를 저장하기 전에 막으려면 검사 대상으로 `deployments`를 지정합니다. 그런 다음 `object.spec.template.spec`을 검사하는 식을 따로 작성합니다.

`team` 라벨이 빠졌을 때 요청을 거절하는 대신 라벨을 자동으로 붙이려면 [MutatingAdmissionPolicy](https://kubernetes.io/docs/reference/access-authn-authz/mutating-admission-policy/)를 씁니다. 쿠버네티스 v1.36에서 정식 기능이 된 이 정책을 쓰면 API 서버가 CEL 식에 따라 요청 내용을 직접 바꿉니다. API 서버는 검증 전에 라벨을 붙이므로 요청은 VAP의 세 번째 규칙을 통과합니다.

## 먼저 경고와 감사 로그로 위반 사례를 확인합니다

바인딩의 적용 범위는 팀 네임스페이스로 한정합니다. 처음에는 규칙을 어긴 요청도 허용합니다. `Warn`은 요청한 사람에게 경고를 보내고 `Audit`은 위반 내용을 감사 로그에 기록합니다. 감사 로그를 남기려면 API 서버에서 감사 정책을 켜야 합니다.

시험할 `search` 네임스페이스를 만들고 바인딩이 고를 라벨을 붙입니다. 같은 이름이 이미 있으면 첫 줄에서 멈춥니다. 그때는 누가 쓰는지 확인하고 그곳에서는 실습하지 않습니다.

```bash
kubectl create namespace search &&
kubectl label namespace search example.com/tenant=true
```

내 PC에서 앞서 사용한 셸로 바인딩을 만듭니다.

```bash
kubectl apply -f - <<'YAML'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: pod-rules-teams
spec:
  policyName: pod-rules
  validationActions: [Warn, Audit]
  matchResources:
    namespaceSelector:
      matchLabels: {example.com/tenant: "true"}
YAML
```

내 PC에서 태그가 없는 이미지로 이 네임스페이스에 파드 생성을 요청해 봅니다. `--dry-run=server`를 지정하면 API 서버가 요청을 검사하되 파드를 저장하지 않습니다. 아래 출력은 [경고 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/admission/plugin/policy/validating/dispatcher.go#L250-L256)를 바탕으로 작성한 예시입니다. 긴 줄은 나눴습니다.

```console
$ kubectl run web -n search --dry-run=server --labels=team=search \
    --image=registry.example.com/web
Warning: Validation failed for ValidatingAdmissionPolicy 'pod-rules'
with binding 'pod-rules-teams': images must have a tag or digest
pod/web created (server dry run)
```

경고가 나와도 요청은 통과합니다. 감사 로그에는 [`validation.policy.admission.k8s.io/validation_failure`](https://kubernetes.io/docs/reference/labels-annotations-taints/audit-annotations/#validation-policy-admission-k8s-io-validation-failure) 주석이 붙고, 값의 `policy`, `binding`, `expressionIndex`로 규칙별 위반 건수를 셉니다.

VAP는 실행 중인 파드를 다시 검사하지 않고, 파드를 새로 만들 때만 검사합니다. 각 팀이 한 번씩 배포할 때까지 감사 로그를 봅니다.

```flow
title: 규칙을 켜는 순서
steps:
  - t: Warn, Audit
    d: 위반을 알리기만 합니다
    tone: orange
  - t: 감사 로그 집계
    d: 규칙과 네임스페이스별로 셉니다
  - t: 이미지와 라벨 수정
    d: 각 팀이 매니페스트를 고칩니다
  - t: Deny, Audit
    d: 위반한 요청을 거절합니다
    tone: green
```

위반 사례가 더 이상 보이지 않으면 내 PC에서 바인딩을 수정합니다. `Deny`와 `Warn`은 함께 쓸 수 없으므로 `Warn`을 `Deny`로 바꾸고 `Audit`은 그대로 둡니다. 같은 요청을 다시 보낸 뒤 이미지에 태그를 붙여 한 번 더 요청합니다. 아래 출력은 [거절 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/admission/plugin/policy/validating/dispatcher.go#L299-L309)를 바탕으로 작성한 예시입니다. 긴 줄은 나눴습니다.

```console
$ kubectl patch validatingadmissionpolicybinding pod-rules-teams \
    --type=merge -p '{"spec":{"validationActions":["Deny","Audit"]}}'
validatingadmissionpolicybinding.admissionregistration.k8s.io/pod-rules-teams patched
$ kubectl run web -n search --dry-run=server --labels=team=search \
    --image=registry.example.com/web
Error from server (Forbidden): pods "web" is forbidden: ValidatingAdmissionPolicy
'pod-rules' with binding 'pod-rules-teams' denied request:
images must have a tag or digest
$ kubectl run web -n search --dry-run=server --labels=team=search \
    --image=registry.example.com/web:1.4.2
pod/web created (server dry run)
```

태그를 붙인 마지막 요청만 통과합니다. 마지막 명령에서 `--labels`를 빼고 다시 실행하면 세 번째 규칙도 확인할 수 있습니다.

## 검사 서버가 응답하지 않으면 요청은 어떻게 될까요?

VAP는 API 서버 안에서 CEL 식을 계산하므로 별도 검사 서버를 호출하지 않습니다. 오류가 난 요청의 처리를 정하는 `failurePolicy`도 VAP에서는 식 계산 오류나 잘못된 정책 설정에만 쓰입니다.

API 서버는 Kyverno와 Gatekeeper를 [웹훅](/posts/admission-webhook/)으로 호출합니다. 정책 엔진 파드가 응답하지 않을 때도 `failurePolicy`에 따라 요청을 허용하거나 거절합니다.

```compare
title: 정책 엔진 파드가 모두 멈췄을 때
panels:
  - t: VAP
    tone: green
    sub: API 서버 안에서 계산
    list:
      - 엔진 파드가 없어 영향 없음
      - 식 오류일 때만 failurePolicy
  - t: Kyverno
    tone: red
    sub: "정책 기본값 `Fail`"
    list:
      - 고른 자원의 생성이 거절됨
      - Ignore로 바꾸면 검사 없이 통과
  - t: Gatekeeper
    tone: orange
    sub: "차트 기본값 `Ignore`, 3초"
    list:
      - 검사 없이 통과
      - 위반은 다음 audit에서 찾음
foot: 엔진이 VAP를 만들어 둔 규칙은 엔진 파드가 멈춰도 API 서버가 검사합니다.
```

[Kyverno 설정 문서](https://kyverno.io/docs/installation/customization/)에 따르면 정책의 `spec.failurePolicy` 기본값은 `Fail`입니다. [Gatekeeper v3.24.0 차트](https://github.com/open-policy-agent/gatekeeper/blob/v3.24.0/charts/gatekeeper/values.yaml#L12-L13)는 검증 웹훅의 `failurePolicy`를 `Ignore`로, 응답 제한 시간을 3초로 설정합니다.

이 기본값을 쓰면 정책 엔진 파드가 모두 멈췄을 때 Kyverno에서는 배포가 막힙니다. Gatekeeper에서는 검사 없이 요청이 통과합니다. 다만 Gatekeeper는 기본적으로 60초마다 기존 자원을 다시 검사합니다. 이 검사를 `audit`이라고 합니다.

## 웹훅 엔진은 언제 필요할까요?

기존 자원을 주기적으로 다시 검사하려면 웹훅 엔진이 필요합니다. 결과는 Kyverno가 `PolicyReport`에, Gatekeeper가 [Constraint의 `status`](https://github.com/open-policy-agent/gatekeeper/blob/v3.24.0/website/docs/audit.md#constraint-status)에 남깁니다. [Kyverno 문서의 비교표](https://kyverno.io/docs/policy-types/validating-policy/#comparison-with-validatingadmissionpolicy)를 보면 VAP가 지원하지 않는 기능이 더 있습니다.

- 다른 자원이나 외부 API 조회
- Kyverno의 `ImageValidatingPolicy`를 이용한 이미지 서명 검증
- 세부 조건에 따른 정책 예외 설정
- 명령줄 도구(CLI)로 규칙 단위 테스트 실행
- 파드 규칙을 바탕으로 Deployment 같은 상위 자원의 규칙을 자동으로 생성하는 기능(`autogen`)

이 기능이 필요 없다면 엔진은 관리할 CRD와 컨트롤러 파드, 웹훅 설정만 늘립니다. 엔진을 올릴 때 이번처럼 정책을 새 형식으로 옮겨야 할 수도 있습니다. VAP도 요청마다 범위에 드는 정책을 모두 평가하고, CEL 식마다 [계산 비용 한도](https://kubernetes.io/docs/reference/using-api/cel/#resource-constraints)가 있습니다.

웹훅 엔진과 VAP를 함께 쓸 수도 있습니다. Kyverno의 `ValidatingPolicy`에서 `autogen.validatingAdmissionPolicy.enabled: true`를 설정하면 Kyverno가 같은 규칙으로 VAP를 만듭니다. 그러면 API 서버가 생성 요청을 검사하고 Kyverno가 보고서 작성과 테스트를 맡습니다.

다만 같은 정책에서 `autogen.podControllers`도 설정하면 Kyverno는 VAP를 만들지 않습니다. Gatekeeper v3.24.0도 CEL로 작성한 `ConstraintTemplate`에서 VAP를 [기본으로 만듭니다](https://github.com/open-policy-agent/gatekeeper/blob/v3.24.0/website/docs/validating-admission-policy.md).

> [!WARNING]
> 바인딩의 적용 범위에 `kube-system`이나 정책 엔진의 네임스페이스가 포함돼 있으면 `Deny`로 바꿀 때 시스템 파드 생성도 막힐 수 있습니다. 처음부터 바인딩의 `namespaceSelector`로 적용 범위를 좁혀 두고, 문제가 생기면 아래 명령으로 바로 되돌립니다.

```bash
kubectl patch validatingadmissionpolicybinding pod-rules-teams \
  --type=merge -p '{"spec":{"validationActions":["Warn","Audit"]}}'
```

시험을 마치면 `kubectl delete validatingadmissionpolicybinding pod-rules-teams`, `kubectl delete validatingadmissionpolicy pod-rules`, `kubectl delete namespace search` 순서로 지웁니다.
