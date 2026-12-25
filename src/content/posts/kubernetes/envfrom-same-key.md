---
title: "ConfigMap과 Secret에 같은 키가 있으면 어느 값이 들어갈까"
description: "envFrom에 ConfigMap과 Secret을 함께 적으면 같은 이름의 값은 나중에 적은 쪽이 이깁니다. 값을 화면에 띄우지 않고 확인하고 고치는 법을 봅니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "envFrom에서 같은 키가 여러 번 나오면 마지막에 나온 값을 씁니다. env에 같은 이름의 변수를 지정하면 YAML에서 두 항목의 순서와 관계없이 env가 우선합니다."
  - "kubelet은 값을 덮어써도 이벤트를 남기지 않습니다. 비밀번호는 env에서 secretKeyRef로 지정하거나 prefix로 환경 변수 이름을 구분합니다."
  - "kubelet은 v1.29까지 숫자로 시작하는 키를 건너뛰고 경고 이벤트를 남겼습니다. v1.30부터는 경고 없이 해당 키를 환경 변수 이름으로 씁니다."
tags: [envFrom, ConfigMap, Secret, 환경 변수, secretKeyRef, kubelet]
needs: [secret-mount]
next: [configmap-reload, eso-flow]
sources:
  - { t: "쿠버네티스 API v0.38.0 소스, envFrom 필드 설명", u: "https://github.com/kubernetes/api/blob/v0.38.0/core/v1/types.go#L3298-L3306" }
  - { t: "쿠버네티스 v1.38.0 소스, kubelet이 환경 변수를 만드는 순서", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kubelet_pods.go#L838-L1036" }
  - { t: "쿠버네티스 PR #123385, kubelet의 envFrom 키 이름 검사 제거", u: "https://github.com/kubernetes/kubernetes/pull/123385" }
  - { t: "KEP-4369, 환경 변수 이름에 특수 문자 허용", u: "https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-node/4369-allow-special-characters-environment-variable/kep.yaml" }
  - { t: "쿠버네티스 공식 문서, ConfigMap으로 파드 설정하기", u: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/" }
---

주문 앱을 새로 배포한 뒤부터 앱이 DB에 로그인하지 못합니다. 앱 설정은 ConfigMap에, DB 비밀번호는 Secret에 넣고 둘 다 `envFrom`으로 넘겼습니다. Secret에 저장한 비밀번호는 맞습니다. 그런데 ConfigMap에도 개발할 때 쓰던 `DB_PASSWORD`가 남아 있었습니다.

## 같은 키를 두 곳에 넣어 봅니다

ConfigMap은 설정 값을, Secret은 비밀번호 같은 민감한 값을 키와 값 쌍으로 담는 쿠버네티스 자원입니다. `envFrom`은 ConfigMap이나 Secret의 모든 키와 값을 컨테이너에 환경 변수로 넘깁니다. 키 이름이 곧 환경 변수 이름입니다. Secret과 `secretKeyRef`는 [앞 글](/posts/secret-mount/)에서 다뤘습니다.

내 PC에서 `kubectl config current-context`로 실습용 클러스터(쿠버네티스 v1.38.0)를 선택했는지 확인합니다. 빈 작업 폴더를 만들고 설정 파일을 씁니다. 비밀번호는 모두 예시입니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > orders.yaml <<'YAML'
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config
data:
  DB_HOST: db.example.com
  DB_USER: app
  DB_PASSWORD: changeme
---
apiVersion: v1
kind: Secret
metadata:
  name: db-login
stringData:
  DB_PASSWORD: foobar
---
apiVersion: v1
kind: Pod
metadata:
  name: orders
spec:
  automountServiceAccountToken: false
  containers:
    - name: app
      image: busybox:1.38.0
      command: ["sleep", "3600"]
      envFrom:
        - secretRef:
            name: db-login
        - configMapRef:
            name: app-config
YAML
```

네임스페이스는 클러스터 안에서 리소스를 구분하는 공간입니다. 같은 작업 폴더에서 새 네임스페이스를 만들고 `orders.yaml`을 적용합니다. 괄호로 묶은 하위 셸은 이미 있는 이름이라 만들기에 실패하면 거기서 멈춥니다.

```bash
(
  set -e
  kubectl create namespace envfrom-demo
  kubectl -n envfrom-demo create -f orders.yaml
  kubectl -n envfrom-demo wait --for=condition=Ready pod/orders --timeout=120s
)
```

## 환경 변수 이름과 비밀번호 길이만 확인합니다

`printenv DB_PASSWORD`를 실행하면 비밀번호가 터미널과 기록에 남습니다. 그래서 파드 안에서 값을 잘라 내고 이름만 내보냅니다. 내 PC에서 실행하면 따옴표 안의 명령은 파드 안의 셸이 처리합니다. 아래는 위 설정에서 나와야 하는 출력입니다.

```console
$ kubectl -n envfrom-demo exec orders -- sh -c 'env | cut -d= -f1 | grep ^DB_ | sort'
DB_HOST
DB_PASSWORD
DB_USER
```

`DB_PASSWORD`는 한 번만 나옵니다. 두 비밀번호는 길이가 다릅니다. 셸에서 `${#DB_PASSWORD}`는 비밀번호의 글자 수를 뜻합니다. 내 PC에서 다음 명령으로 길이를 확인합니다. API 문서와 kubelet 소스에 따른 예상 출력입니다.

```console
$ kubectl -n envfrom-demo exec orders -- sh -c 'echo ${#DB_PASSWORD}'
8
```

Secret의 `foobar`는 6자이고 ConfigMap의 `changeme`는 8자입니다. `8`이 나왔으니 ConfigMap의 값입니다.

## envFrom에서는 나중에 지정한 값이 우선합니다

[API 문서](https://github.com/kubernetes/api/blob/v0.38.0/core/v1/types.go#L3298-L3306)에 따르면 `envFrom` 목록에서 같은 키가 여러 번 나올 때는 마지막에 나온 값을 씁니다. `env`에 같은 이름의 환경 변수를 따로 지정하면 그 값이 우선합니다.

kubelet은 노드에서 컨테이너를 실행하는 프로그램입니다. [kubelet v1.38.0 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kubelet_pods.go#L838-L1036)를 보면 먼저 `envFrom` 목록을 위에서부터 읽으며 이름별로 값을 저장합니다. 같은 이름이 다시 나오면 새 값으로 덮어씁니다. 그런 다음 `env`를 읽고 이름이 겹치면 다시 덮어씁니다. YAML에서 `env`를 `envFrom`보다 위에 적어도 처리 순서는 같습니다.

```flow
title: 이 파드에서 DB_PASSWORD가 정해지는 순서
steps:
  - t: "envFrom 첫째"
    d: "Secret db-login의 foobar"
    tone: green
    next: 덮어씀
  - t: "envFrom 둘째"
    d: "ConfigMap app-config의 changeme"
    tone: red
    next: env 확인
  - t: env
    d: DB_PASSWORD가 없습니다
  - t: 컨테이너
    d: changeme로 시작합니다
    tone: red
```

kubelet은 값을 덮어써도 이벤트를 남기지 않습니다. API 서버도 파드 설정을 검사할 때 ConfigMap의 키는 확인하지 않습니다. 그래서 `kubectl get events`를 실행해도 값을 덮어쓴 기록은 나오지 않습니다.

배포 전에는 내 PC에서 두 곳의 키 이름을 비교합니다. `-o go-template`은 kubectl 출력을 Go 템플릿 문법으로 원하는 모양으로 바꾸는 옵션입니다. 여기서는 키 이름만 뽑아 정렬한 뒤 `uniq -d`로 두 번 이상 나온 줄만 출력합니다. 출력은 위 두 객체에서 나와야 하는 값입니다.

```console
$ kubectl -n envfrom-demo get configmap/app-config secret/db-login \
  -o go-template='{{range .items}}{{range $k, $v := .data}}{{$k}}{{"\n"}}{{end}}{{end}}' |
  sort | uniq -d
DB_PASSWORD
```

## 비밀번호는 env에서 Secret의 키로 지정합니다

`env`의 `secretKeyRef`는 순서와 상관없이 `envFrom`을 이깁니다. 그래서 비밀번호처럼 틀리면 안 되는 값은 따로 적습니다.

실행 중인 파드에서는 `env`와 `envFrom`을 바꿀 수 없어 파드를 다시 만들어야 합니다. Deployment로 관리하는 파드는 파드 템플릿을 수정하면 새로 뜹니다.

같은 작업 폴더에 새 파드 설정을 저장합니다.

```bash
cat > orders-fixed.yaml <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: orders
spec:
  automountServiceAccountToken: false
  containers:
    - name: app
      image: busybox:1.38.0
      command: ["sleep", "3600"]
      envFrom:
        - configMapRef:
            name: app-config
      env:
        - name: DB_PASSWORD
          valueFrom:
            secretKeyRef:
              name: db-login
              key: DB_PASSWORD
YAML
```

같은 폴더에서 파드를 다시 만들고 앞서 쓴 명령으로 비밀번호 길이를 확인합니다. 위 규칙에 따른 예상 출력입니다.

```console
$ kubectl -n envfrom-demo delete pod orders
pod "orders" deleted from envfrom-demo namespace
$ kubectl -n envfrom-demo create -f orders-fixed.yaml
pod/orders created
$ kubectl -n envfrom-demo wait --for=condition=Ready pod/orders --timeout=120s
pod/orders condition met
$ kubectl -n envfrom-demo exec orders -- sh -c 'echo ${#DB_PASSWORD}'
6
```

이번에는 6자이므로 Secret의 값입니다. ConfigMap의 `DB_PASSWORD`도 지워 두면 다음 사람이 헷갈리지 않습니다.

두 값을 모두 써야 한다면 `prefix`로 환경 변수 이름을 구분합니다. `configMapRef`와 같은 단계에 `prefix: CFG_`를 적으면 ConfigMap의 각 키 앞에 `CFG_`가 붙습니다. 예를 들어 `DB_PASSWORD`는 `CFG_DB_PASSWORD`가 됩니다. 앱도 새 이름으로 값을 읽도록 고칩니다.

## 숫자로 시작하는 키도 환경 변수 이름으로 쓸 수 있을까

ConfigMap과 Secret의 키에는 영문자, 숫자, `-`, `_`, `.`를 쓸 수 있습니다. `1st-key`처럼 숫자로 시작해도 됩니다.

[kubelet v1.29까지](https://github.com/kubernetes/kubernetes/blob/v1.29.0/pkg/kubelet/kubelet_pods.go#L646-L655)는 숫자로 시작하는 키를 건너뛰고 `InvalidEnvironmentVariableNames` 경고 이벤트를 남겼습니다. [PR #123385](https://github.com/kubernetes/kubernetes/pull/123385)에서 이 검사를 없앴습니다. v1.30부터는 숫자로 시작하는 키도 그대로 환경 변수 이름으로 씁니다. [공식 문서](https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/#restrictions)에는 2026-12-25에도 건너뛴다는 옛 설명이 남아 있습니다.

> [!WARNING]
> `db.host`는 v1.29까지도, `1st-key`는 v1.30부터 환경 변수 이름으로 쓸 수 있습니다. 하지만 셸에서 `$db.host`라고 써도 `db.host`의 값을 읽을 수 없습니다. 이때도 경고 이벤트는 남지 않습니다. 키 이름은 영문자나 `_`로 시작하고 영문자, 숫자, `_`만 씁니다.

실습이 끝나면 내 PC에서 `kubectl delete namespace envfrom-demo`로 실습 자원을 지우고 `rm -r -- "$work"`로 작업 폴더도 지웁니다.
