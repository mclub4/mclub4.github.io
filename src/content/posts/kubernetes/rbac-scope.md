---
title: "파드 목록은 보이는데 로그는 왜 Forbidden일까"
description: "쿠버네티스가 파드와 로그를 따로 검사하는 이유를 오류 메시지에서 찾고, 한 파드의 로그만 읽도록 권한을 줍니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "쿠버네티스 RBAC에서 `pods`의 `list`는 파드 목록 조회를 허용합니다. 파드 하나의 로그를 읽으려면 `pods/log`의 `get` 권한이 따로 필요합니다."
  - "로그를 읽을 네임스페이스에 RoleBinding을 두고, 로그 규칙의 `resourceNames`로 파드 이름을 한정합니다."
tags: [쿠버네티스, RBAC, RoleBinding, pods/log, kubectl auth can-i, Forbidden]
needs: [sa-token]
next: [admission-webhook, policy-match, anonymous-auth, psa-multitenant]
sources:
  - { t: "쿠버네티스 v1.38, Using RBAC Authorization", u: "https://kubernetes.io/docs/reference/access-authn-authz/rbac/" }
  - { t: "쿠버네티스 v1.38, Checking API Access", u: "https://kubernetes.io/docs/reference/access-authn-authz/authorization/#checking-api-access" }
  - { t: "쿠버네티스 v1.38.0 소스, kubectl auth can-i의 인자와 출력", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/auth/cani.go" }
  - { t: "쿠버네티스 v1.38.0 소스, RBAC 규칙과 요청을 대조하는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/auth/authorizer/rbac/rbac.go#L191-L206" }
  - { t: "KWOK 공식 문서, kwokctl로 클러스터 만들기", u: "https://kwok.sigs.k8s.io/docs/generated/kwokctl_create_cluster/" }
---

쇼핑몰 점검 화면에 파드 목록이 뜹니다. 목록에서 `web`을 누르면 이 파드가 언제 시작됐는지도 보입니다. 그런데 로그 탭을 누르면 권한이 없다는 오류(`403 Forbidden`)가 뜹니다.

## 오류 메시지에서 /log를 찾습니다

점검 프로그램은 [서비스 계정](/posts/sa-token/) `checker`로 쿠버네티스 API 서버에 요청을 보냅니다. 로그를 요청한 뒤 응답에서 계정과 권한을 확인합니다. [API 서버의 오류 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/endpoints/handlers/responsewriters/errors.go#L60-L80)에 예시 이름을 넣고 줄을 나눴습니다.

```text
...
User "system:serviceaccount:tools:checker"
cannot get resource "pods/log" in API group "" in the namespace "shop"
```

`cannot get` 뒤의 자원 이름은 **`pods/log`**입니다. 파드를 조회하면 시작 시각은 알 수 있지만 로그는 따로 요청해야 합니다. 로그처럼 파드에 딸려 있으면서 별도 주소로 요청하는 대상을 하위 자원(subresource)이라고 합니다.

첫 줄은 목록을 열 때, 둘째 줄은 로그 탭을 누를 때 보낸 요청입니다. [파드 API 문서의 경로](https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/)에 예시 이름을 넣었습니다.

```http
GET /api/v1/namespaces/shop/pods
GET /api/v1/namespaces/shop/pods/web/log
```

인증을 마친 뒤 API 서버가 요청을 허용할지 판단하는 절차를 인가라고 합니다. 두 요청 모두 HTTP 메서드는 `GET`입니다. 하지만 [인가 단계에서 구분하는 동작](https://kubernetes.io/docs/reference/access-authn-authz/authorization/#determine-the-request-verb)은 서로 다릅니다. 파드 목록을 읽을 때는 `list`, 파드 하나의 로그를 읽을 때는 `get`입니다.

| API 서버가 확인하는 항목 | 파드 목록 | web의 로그 |
| --- | --- | --- |
| 요청 주체 | `tools`의 `checker` | `tools`의 `checker` |
| 동작(verb) | `list` | `get` |
| API 그룹(apiGroup) | `""` | `""` |
| 자원(resource) | `pods` | `pods` |
| 파드 이름(name) | 없음 | `web` |
| 하위 자원(subresource) | 없음 | `log` |
| 조회할 네임스페이스(namespace) | `shop` | `shop` |

API 그룹은 관련 있는 자원을 한데 묶은 단위입니다. 파드는 기본 그룹에 속해서 그룹 이름이 빈 문자열(`""`)입니다. 경로에 보이는 `v1`은 API 버전입니다.

로그 주소에서 맨 끝의 `/log`만 떼면 `web` 파드 하나를 조회하는 주소가 됩니다. 이때도 동작은 `get`입니다. 그래서 `get` 옆에 어떤 자원이 적혀 있는지까지 봐야 합니다.

## 파드 하나는 읽어도 로그는 못 읽습니다

역할에 허용할 동작을 적고 그 역할을 계정에 연결하는 방식을 RBAC이라고 합니다. 시험용 클러스터를 만드는 도구인 KWOK으로 앞의 상황을 재현해 봅니다. 실제 파드를 띄우지 않고 API 서버에 권한만 물어봅니다.

Docker가 실행 중인 리눅스 PC에 [kwokctl v0.8.0](https://github.com/kubernetes-sigs/kwok/releases/tag/v0.8.0)과 [kubectl v1.38.0](https://kubernetes.io/releases/1.38/)을 준비합니다. 접속 설정은 빈 작업 폴더에 따로 둡니다. 이 PC에서 새 Bash 창을 열고 [쿠버네티스 버전](https://github.com/kubernetes-sigs/kwok/blob/v0.8.0/pkg/config/vars.go#L150-L153)을 지정하고 [RBAC을 켭니다](https://github.com/kubernetes-sigs/kwok/blob/v0.8.0/pkg/kwokctl/components/kube_apiserver.go#L134-L139).

```bash
work=$(mktemp -d /tmp/rbac-XXXXXXXX) && cd "$work" &&
export KUBECONFIG="$work/config" KWOK_WORKDIR="$work/kwok" &&
export KWOK_KUBE_VERSION=v1.38.0 &&
lab=${work##*/} &&
lab=${lab,,} &&
kwokctl create cluster --name="$lab" --runtime=docker --kubeconfig="$KUBECONFIG" \
  --secure-port --kube-authorization --wait=1m &&
trap 'kwokctl delete cluster --name="$lab" --kubeconfig="$KUBECONFIG"' EXIT
```

클러스터 이름(`lab`)은 작업 폴더 이름을 소문자로 바꾼 값입니다. `--wait=1m`은 클러스터가 준비될 때까지 최대 1분을 기다리라는 뜻입니다. 실습이 끝나고 이 셸을 닫으면 `trap`이 [시험용 클러스터를 지웁니다](https://kwok.sigs.k8s.io/docs/generated/kwokctl_delete_cluster/).

한 네임스페이스 안에서 쓸 권한을 묶은 역할이 `Role`입니다. 이 역할을 누구에게 줄지 정하는 설정이 `RoleBinding`입니다. 내 PC에서 클러스터를 만든 셸에 이어서 입력합니다.

```bash
kubectl create namespace tools
kubectl create namespace shop
kubectl create serviceaccount checker -n tools
kubectl create role pod-reader -n shop --resource=pods --verb=list,get
kubectl create rolebinding check-pods -n shop \
  --role=pod-reader --serviceaccount=tools:checker
sa=system:serviceaccount:tools:checker
```

`pod-reader`에 목록 조회(`list`)와 파드 한 개 조회(`get`)를 넣었습니다. 마지막 줄의 `sa`에는 오류에서 본 계정 이름을 담았습니다. 시험용 클러스터의 관리자는 `--as`로 이 계정을 대신해 요청할 수 있습니다.

내 PC의 같은 셸에서 `kubectl auth can-i`로 세 요청을 하나씩 확인합니다. 아래는 [공식 문서의 출력 형식](https://kubernetes.io/docs/reference/access-authn-authz/authorization/#checking-api-access)을 따른 예시입니다.

```console
$ kubectl auth can-i list pods -n shop --as="$sa"
yes
$ kubectl auth can-i get pods/web -n shop --as="$sa"
yes
$ kubectl auth can-i get pods/web --subresource=log -n shop --as="$sa"
no
```

두 번째 명령에 **`--subresource=log` 하나만 붙였는데** 허용(`yes`)에서 거부(`no`)로 바뀝니다. `pod-reader`에 적은 `get`은 `pods`에만 적용됩니다.

> [!WARNING]
> `can-i get pods/log`라고 쓰면 [kubectl은 슬래시 뒤를 파드 이름으로 읽습니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/auth/cani.go#L175-L183). 이 예에서는 이름이 `log`인 파드를 조회할 권한이 있어 `yes`가 나옵니다.

## 권한은 어느 네임스페이스에서 쓸 수 있을까

내 PC의 실습용 셸에서 `checker`에 `pod-reader`를 연결한 설정을 봅니다. 아래는 [공식 RoleBinding 예제](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#rolebinding-example)의 형식을 따른 출력 예시입니다. 필요한 항목만 남겼습니다.

```console
$ kubectl get rolebinding check-pods -n shop -o yaml
...
metadata:
  ...
  namespace: shop
  ...
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
subjects:
- kind: ServiceAccount
  name: checker
  namespace: tools
```

`namespace`가 두 번 나옵니다. 아래쪽 `subjects`의 `tools`는 계정이 있는 곳입니다. 위쪽 `metadata`의 `shop`은 **이 역할로 파드를 조회할 수 있는 곳**입니다. `roleRef`가 가리키는 `Role`도 같은 `shop`에서 찾습니다.

여러 네임스페이스에서 같은 규칙을 쓰려면 `ClusterRole` 하나를 공유할 수 있습니다. `roleRef.kind`에 `ClusterRole`이 보여도 `RoleBinding`이 주는 권한은 한 네임스페이스에 그칩니다. 클러스터 전체에 이 역할을 주는 설정은 `ClusterRoleBinding`입니다.

```compare
title: 같은 ClusterRole을 checker에 연결하는 두 방법
desc: "파드 목록 조회를 허용하는 ClusterRole이 있고, 다른 곳에서는 이 계정에 파드 권한을 주지 않은 경우입니다."
panels:
  - t: shop에 연결
    sub: "`RoleBinding`"
    tone: blue
    list:
      - shop의 파드 목록 조회 가능
      - tools의 파드 목록 조회 불가
  - t: 클러스터에 연결
    sub: "`ClusterRoleBinding`"
    tone: orange
    list:
      - shop의 파드 목록 조회 가능
      - tools의 파드 목록 조회 가능
    note: 다른 네임스페이스에서도 조회할 수 있습니다.
```

RBAC은 여러 역할이 허용한 권한을 합칩니다. 그림의 두 설정을 함께 쓰면 `checker`는 여전히 `tools`의 파드 목록도 볼 수 있습니다.

## web의 로그만 열어 줍니다

점검 화면에는 `shop`에 있는 `web` 파드의 로그만 필요합니다. 기존 `pod-reader`에 로그 권한을 넣으면 이 역할을 함께 쓰는 계정도 로그를 읽게 됩니다. 그래서 로그를 읽는 역할을 따로 만들어 `checker`에만 연결합니다.

[RBAC 규칙](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-resources)에서는 자원과 하위 자원을 슬래시로 이어 씁니다. 내 PC의 실습용 셸에서 아래 설정을 표준 입력으로 보냅니다.

```bash
kubectl create -f - <<'YAML'
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {name: web-log, namespace: shop}
rules:
  - apiGroups: [""]
    resources: ["pods/log"]
    resourceNames: ["web"]
    verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: {name: check-web-log, namespace: shop}
subjects:
  - {kind: ServiceAccount, name: checker, namespace: tools}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: web-log
YAML
```

`apiGroups`에는 오류에 나온 파드의 그룹 `""`을 적었습니다. 아래쪽 `roleRef.apiGroup`은 역할이 속한 그룹이라서 `rbac.authorization.k8s.io`입니다.

`resourceNames`에 적은 `web`은 파드 이름입니다. 이 항목을 빼면 `shop`에 있는 다른 파드의 로그도 읽을 수 있습니다. 파드를 교체하면서 이름이 바뀌면 이 규칙으로는 새 파드의 로그를 읽을 수 없습니다.

내 PC의 같은 셸에서 앞의 검사를 반복합니다. 마지막에는 파드 이름만 `db`로 바꿉니다. 아래는 [kubectl의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/auth/cani.go#L293-L310)을 따른 예시입니다.

```console
$ kubectl auth can-i list pods -n shop --as="$sa"
yes
$ kubectl auth can-i get pods/web -n shop --as="$sa"
yes
$ kubectl auth can-i get pods/web --subresource=log -n shop --as="$sa"
yes
$ kubectl auth can-i get pods/db --subresource=log -n shop --as="$sa"
no
```

`web`의 로그는 `no`에서 `yes`로 바뀌고 `db`의 로그는 `no`입니다. `can-i`는 이름이 `web`인 파드가 없어도 권한을 확인할 수 있습니다. 실제 로그가 화면에 뜨는지는 `web`이 실행 중인 환경에서 같은 계정으로 로그 탭을 다시 열어 확인합니다.
