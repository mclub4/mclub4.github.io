---
title: "파드 안에서 API를 호출하면 어떤 계정이 찍힐까"
description: "파드 목록을 요청했을 때 받은 403 오류에서 서비스 계정 이름을 찾고, 그 계정의 토큰이 컨테이너에 들어온 경로를 따라갑니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`runAsUser`는 프로그램을 실행할 리눅스 사용자를 정합니다. 파드의 서비스 계정 토큰으로 인증에 성공하면 API 서버는 그 서비스 계정의 권한을 확인합니다."
  - "파드에 `automountServiceAccountToken: false`를 적어도 토큰 볼륨을 직접 지정하면 프로그램이 토큰을 받을 수 있습니다."
tags: [쿠버네티스, ServiceAccount, 서비스 계정, 토큰, kubectl, "403"]
needs: [pod-unit]
next: [rbac-scope, eso-flow, audit-policy]
sources:
  - { t: "쿠버네티스 공식 문서, 서비스 계정 토큰과 버전별 변경 사항", u: "https://kubernetes.io/docs/concepts/security/service-accounts/" }
  - { t: "쿠버네티스 v1.38.0 소스, 파드의 서비스 계정 선택과 자동 마운트", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/admission/serviceaccount/admission.go#L160-L192" }
  - { t: "쿠버네티스 v1.38.0 소스, kubelet이 토큰을 요청해 파일에 담는 과정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/projected/projected.go#L322-L357" }
  - { t: "쿠버네티스 공식 문서, projected 볼륨의 토큰 설정 예제", u: "https://kubernetes.io/docs/concepts/storage/projected-volumes/#serviceaccounttoken" }
  - { t: "쿠버네티스 공식 문서, 서비스 계정의 파드 목록 조회 권한 확인", u: "https://kubernetes.io/docs/reference/access-authn-authz/authorization/#checking-api-access" }
---

쇼핑몰 서버를 점검하는 프로그램이 파드 안에서 돌아갑니다. 리눅스에서는 일반 사용자 `app`으로 실행했습니다. 프로그램이 쿠버네티스에 파드 목록을 요청하자 권한이 없다는 답이 왔습니다. 그런데 오류 메시지에는 `app` 대신 `checker`가 찍혀 있습니다.

## tools의 계정으로 shop의 파드 목록을 요청했습니다

쿠버네티스에서 파드 목록 조회 요청을 받는 곳이 API 서버입니다. 서버가 보낸 HTTP 403 응답에서 `User`로 시작하는 부분을 여러 줄로 나눠 봅니다. [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/)의 [오류 메시지 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/endpoints/handlers/responsewriters/errors.go#L55-L80)을 따른 예시입니다.

```text
...
User "system:serviceaccount:tools:checker"
cannot list resource "pods" in API group "" in the namespace "shop"
```

여기서 `tools`와 `shop`은 네임스페이스 이름입니다. 네임스페이스는 쿠버네티스 안에서 팀이나 서비스별로 자원을 나누는 단위입니다.

`User` 끝의 `tools:checker`는 **`tools`에 있는 서비스 계정 `checker`**를 가리킵니다. 서비스 계정(ServiceAccount)은 프로그램이 쿠버네티스에 자기 신원을 밝힐 때 쓰는 계정입니다. [계정 이름 앞에 네임스페이스가 붙으므로](https://kubernetes.io/docs/reference/access-authn-authz/authentication/#service-account-tokens) `shop`에 같은 이름의 계정이 있어도 둘은 별개입니다.

마지막에 나온 `shop`은 프로그램이 목록을 보려고 한 곳입니다. `cannot list resource "pods"`는 그곳의 파드 목록을 볼 권한이 없다는 뜻입니다.

API 서버가 요청자의 신원을 확인하는 절차를 인증이라고 합니다. 이 요청은 `checker`로 인증하는 데 성공했습니다. API 서버는 그다음에 `checker`의 권한을 검사하고 요청을 거절했습니다.

## 리눅스 사용자와 서비스 계정은 따로 정합니다

점검 프로그램이 도는 곳은 `tools`의 `pod-check` 파드입니다. [파드의 설정](/posts/pod-unit/)에서 `app`과 `checker`가 각각 어디에 나오는지 봅니다.

실행 중인 파드를 조회할 권한이 있는 계정으로 `kubectl`을 설정해 둡니다. 내 PC에서 `tools`와 `pod-check`를 확인할 파드의 네임스페이스와 이름으로 바꿔 실행합니다. 아래는 [공식 문서의 출력 형식](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)을 따른 예시입니다.

```console
$ kubectl get pod pod-check -n tools -o yaml
...
spec:
  automountServiceAccountToken: false
  ...
  securityContext:
    runAsUser: 1000
  ...
  serviceAccountName: checker
  ...
```

리눅스 사용자는 이름 대신 번호로 나옵니다. 이 컨테이너에서 `app`의 사용자 번호는 1000입니다. 컨테이너에 따로 사용자를 지정하지 않아 파드의 [`runAsUser`](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/) 값이 적용됩니다. 리눅스는 프로그램이 파일을 읽을 수 있는지 검사할 때 이 번호를 씁니다.

그 아래 `serviceAccountName`에는 오류에서 본 `checker`가 있습니다. API 서버는 파드를 만들 때 같은 네임스페이스에서 이 이름의 서비스 계정을 찾습니다. 지정한 계정이 없으면 파드 생성 요청을 거절합니다. 계정 이름을 아예 적지 않으면 같은 네임스페이스의 `default` 계정을 고릅니다.

## 자동으로 넣지 않았는데 토큰은 어디서 왔을까

토큰은 프로그램이 서비스 계정으로 인증받을 때 보내는 문자열입니다. 쿠버네티스는 기본 설정에 따라 컨테이너 안에 토큰 파일을 넣어 줍니다. 리눅스 컨테이너에서 [기본 경로](https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/admission/serviceaccount/admission.go#L57-L59)는 `/var/run/secrets/kubernetes.io/serviceaccount/token`입니다.

위 파드에서는 `automountServiceAccountToken`이 `false`라서 토큰 파일을 자동으로 넣지 않습니다. 서비스 계정에도 이 값을 적을 수 있지만 [파드 설정이 우선입니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/admission/serviceaccount/admission.go#L299-L310). 파드에서 생략하면 서비스 계정의 값을 쓰고, 양쪽 다 생략하면 `true`입니다.

그런데 같은 파드의 `volumes`에는 토큰을 파일로 넣으라는 설정이 따로 있습니다. 앞서 조회한 결과에서 볼륨 설정만 살펴봅니다. [쿠버네티스 공식 예제](https://kubernetes.io/docs/concepts/storage/projected-volumes/#serviceaccounttoken)를 바탕으로 구성한 출력입니다.

```yaml
...
spec:
  ...
  containers:
  - image: ...
    ...
    volumeMounts:
    - mountPath: /service-account
      name: token-vol
      readOnly: true
  ...
  volumes:
  - name: token-vol
    projected:
      ...
      sources:
      - serviceAccountToken:
          audience: api
          expirationSeconds: 3600
          path: token
...
```

`projected` 볼륨은 쿠버네티스가 제공하는 값을 파일로 만들어 한 폴더에 모아 줍니다. 아래쪽 `volumes`에서 토큰이 든 볼륨의 이름을 보니 `token-vol`입니다.

위쪽 `volumeMounts`에서 같은 이름을 찾습니다. `mountPath`는 이 볼륨을 컨테이너 안에 연결한 폴더입니다. 여기에 `path`에 적힌 파일 이름을 붙이면 **`/service-account/token`**이 됩니다.

`audience`는 토큰을 받을 서버를 가리킵니다. 예제에서는 `audience`를 `api`로 지정했습니다. API 서버가 이 토큰을 받아들이려면 [허용하는 이름 목록](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/#options)(`--api-audiences`)에 `api`가 있어야 합니다. `audience`를 생략하면 해당 클러스터의 API 서버용 토큰을 발급합니다.

`expirationSeconds: 3600`은 토큰을 3,600초, 곧 한 시간 동안 쓰겠다는 요청입니다. 실제 유효 기간은 API 서버가 정합니다.

## 토큰을 받는 쪽과 쓰는 쪽이 다릅니다

kubelet은 파드가 배정된 서버에서 컨테이너를 관리하는 프로그램입니다. kubelet은 [토큰 발급을 요청할 때](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/projected/projected.go#L322-L357) 파드의 네임스페이스와 `serviceAccountName`을 씁니다.

점검 프로그램은 `/service-account/token`을 읽습니다. 파일에 든 토큰을 [HTTP 요청의 `Authorization` 헤더](https://kubernetes.io/docs/tasks/run-application/access-api-from-pod/#without-using-a-proxy)에 담아 보냅니다. 파일이 있다고 해서 요청마다 토큰이 저절로 붙지는 않습니다.

```seq
title: 점검 프로그램이 파드 목록을 요청하기까지
desc: "API 서버가 `audience: api`인 토큰을 받아들이고, `tools`의 `checker`는 `shop`의 파드 목록을 볼 수 없는 경우입니다."
actors: [kubelet, API 서버, 점검 프로그램]
msgs:
  - { from: kubelet, to: API 서버, t: checker 토큰 요청, d: 파드 이름과 고유 식별자도 보냅니다 }
  - { from: API 서버, to: kubelet, t: 이 파드에 묶인 토큰, dash: true }
  - { note: 볼륨에 토큰 파일 저장, at: kubelet }
  - { note: 파일에서 토큰 읽기, at: 점검 프로그램 }
  - { from: 점검 프로그램, to: API 서버, t: shop의 파드 목록 요청, d: 토큰을 함께 보냅니다, tone: blue }
  - { note: tools의 checker로 인증, at: API 서버 }
  - { from: API 서버, to: 점검 프로그램, t: 403 Forbidden, tone: red, dash: true }
```

쿠버네티스 v1.22부터는 파드에 기본으로 넣어 주는 토큰에도 유효 기간이 있고, kubelet이 만료 전에 새 토큰을 받아 파일을 교체합니다. 다만 API 서버의 [`--service-account-extend-token-expiration`](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/) 옵션이 기본으로 켜져 있습니다. 그래서 이 기본 토큰(`kube-api-access` 볼륨, 3,607초 요청)은 최대 1년까지 유효합니다. 유출되면 그 파드가 남아 있는 동안 한 시간이 지나도 쓸 수 있습니다. [연장 조건](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/registry/core/serviceaccount/storage/token.go#L278-L285)이 3,607초 요청과 API 서버용 audience이므로, 이 글처럼 직접 지정한 토큰은 요청한 기간을 따릅니다. 파일이 바뀌어도 프로그램이 처음 읽어 둔 문자열은 그대로입니다. 오래 도는 프로그램이라면 [토큰 파일을 주기적으로 다시 읽는지](https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/#launch-a-pod-using-service-account-token-projection) 확인합니다.

예전에는 계정마다 기한 없는 토큰을 Secret(비밀 값을 보관하는 자원)에 두었지만, [v1.24부터는 기본 설정에서 자동으로 만들지 않습니다](https://kubernetes.io/docs/concepts/security/service-accounts/#get-a-token). 계정에 연결된 Secret이 없어도 파드에 토큰 파일이 있을 수 있습니다.

## 어느 쪽의 권한을 확인할까

`tools`의 `checker`가 `shop`에서 무엇을 할 수 있는지 확인합니다. 프로그램을 리눅스 관리자 계정인 root로 다시 띄워도 마찬가지입니다. 같은 토큰을 보내면 API 서버에는 여전히 `checker`로 보입니다.

`kubectl auth can-i`로 API 서버에 특정 작업을 해도 되는지 물을 수 있습니다. 그냥 실행하면 내 PC에서 `kubectl`이 쓰는 계정의 권한을 확인합니다. `--as`로 다른 계정을 지정하려면 그 계정을 대신해 요청할 권한이 필요합니다.

그 권한이 있는 관리자의 PC에서 오류에 나온 계정과 조회 대상을 그대로 넣습니다. 아래는 [공식 문서의 출력 형식](https://kubernetes.io/docs/reference/access-authn-authz/authorization/#checking-api-access)을 따른 예시입니다.

```console
$ kubectl auth can-i list pods -n shop --as=system:serviceaccount:tools:checker
no
```

`no`는 `tools`의 `checker`가 `shop`에서 파드 목록을 볼 수 없다는 뜻입니다. `-n` 뒤에는 **목록을 조회할 곳**을 적습니다. 여기에 `tools`를 넣어 `yes`가 나와도 `shop`의 파드 목록을 볼 수 있다는 뜻은 아닙니다.
