---
title: "Service는 요청 보낼 파드를 어떻게 고를까"
description: "파드 템플릿의 레이블 값 하나를 바꿨더니 배포는 성공했는데 Service가 비는 이유를 셀렉터 두 개로 따라갑니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Service는 셀렉터에 적힌 레이블을 모두 가진 파드만 EndpointSlice에 적습니다. 값이 하나라도 다르면 그 파드로는 요청이 가지 않습니다."
  - "Deployment 셀렉터에 없는 레이블은 바꿔도 배포가 성공합니다. 그 레이블을 Service 셀렉터가 쓰고 있으면 Service가 파드를 하나도 고르지 못할 수 있습니다."
  - "apps/v1 Deployment의 셀렉터는 만든 뒤 바꿀 수 없으므로 앱 이름처럼 바뀌지 않을 레이블만 넣습니다."
tags: [레이블, 셀렉터, Service, EndpointSlice, matchExpressions, Deployment]
needs: [pod-deployment-service]
next: [nodeport-vs-lb, headless-service, policy-match]
sources:
  - { t: "쿠버네티스 문서, 레이블과 셀렉터", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/labels/" }
  - { t: "쿠버네티스 문서, Deployment 셀렉터를 바꿀 때", u: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#label-selector-updates" }
  - { t: "쿠버네티스 v1.38.0 소스, Deployment 셀렉터 변경 검사", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/apis/apps/validation/validation.go#L889-L899" }
  - { t: "쿠버네티스 v1.38.0 소스, EndpointSlice 출력의 <unset>", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/printers/internalversion/printers.go#L883-L910" }
  - { t: "쿠버네티스 문서, 권장 레이블", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/common-labels/" }
---

팀 규칙에 맞추려고 웹 서버 Deployment의 파드 템플릿에서 `tier: frontend`를 `tier: front-end`로 고쳤습니다. 배포는 성공했고 새 파드 두 개도 `Running`입니다. 그런데 이 웹 서버의 Service로 보낸 요청이 모두 실패합니다.

## 셀렉터 두 개가 따로 파드를 고릅니다

레이블은 파드 같은 객체에 붙이는 키와 값의 쌍입니다. `tier: frontend`라면 키가 `tier`이고 값이 `frontend`입니다. 셀렉터는 레이블로 객체를 고르는 조건입니다.

Deployment의 셀렉터는 자기가 관리할 파드를 고르고, Service의 셀렉터는 요청을 보낼 파드를 고릅니다. 두 조건은 서로 달라도 됩니다.

## 실습용 웹 서버를 띄웁니다

내 PC에서 `kubectl config get-contexts`를 실행합니다. 별표가 붙은 줄이 실습용 클러스터인지 확인합니다. 네임스페이스는 클러스터 안에서 자원 이름을 나누는 공간입니다. 실습은 새 네임스페이스 `label-demo`에서 합니다. 이 이름이 이미 있으면 첫 명령이 실패하고 스크립트가 멈춥니다.

이미지는 쿠버네티스 시험용 이미지 `agnhost` 2.68.0입니다. `serve-hostname`은 9376번 포트로 받은 요청에 자기 파드 이름을 돌려줍니다. 내 PC에서 다음 스크립트를 실행합니다.

```bash
(
  set -e
  kubectl create namespace label-demo
  kubectl -n label-demo apply -f - <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web           # Deployment는 이 레이블만 봅니다
  template:
    metadata:
      labels:
        app: web
        tier: frontend
    spec:
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.68.0
          args: ["serve-hostname"]
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:              # Service는 두 레이블을 모두 봅니다
    app: web
    tier: frontend
  ports:
    - port: 80
      targetPort: 9376
YAML
  kubectl -n label-demo rollout status deployment/web
)
```

지금은 두 셀렉터가 같은 파드를 고릅니다.

## tier 값을 바꾸면 Service가 빕니다

내 PC에서 파드 템플릿의 `tier` 값만 바꿉니다. `--type=merge`는 적은 키만 고치고 `app` 레이블은 그대로 둡니다.

```bash
kubectl -n label-demo patch deployment web --type=merge \
  -p '{"spec":{"template":{"metadata":{"labels":{"tier":"front-end"}}}}}'
```

옛 파드는 종료 신호를 받은 뒤 약 30초 동안 `Terminating`으로 남고, 그동안은 EndpointSlice에도 주소가 남습니다. 30초쯤 기다린 뒤 내 PC에서 배포 상태와 파드의 `tier` 레이블을 봅니다. `-L tier`는 이 레이블의 값을 열로 보여 줍니다. 배포 상태는 공식 문서, 파드 목록은 kubectl 소스의 형식을 따른 예시입니다.

```console
$ kubectl -n label-demo rollout status deployment/web
...
deployment "web" successfully rolled out
$ kubectl -n label-demo get pods -L tier
NAME                   READY   STATUS    RESTARTS   AGE   TIER
web-5f8c9d7b46-2xk9p   1/1     Running   0          40s   front-end
web-5f8c9d7b46-q7m4d   1/1     Running   0          38s   front-end
```

Service가 고른 파드의 주소와 포트는 EndpointSlice라는 목록에 적힙니다. 내 PC에서 `web` Service의 목록만 골라 봅니다. 쿠버네티스 v1.38.0 소스의 출력 형식을 따른 예시입니다.

```console
$ kubectl -n label-demo get endpointslices -l kubernetes.io/service-name=web
NAME        ADDRESSTYPE   PORTS     ENDPOINTS   AGE
web-8xk2p   IPv4          <unset>   <unset>     5s
```

`ENDPOINTS`의 `<unset>`은 주소가 하나도 없다는 뜻입니다. 받을 파드가 없으니 Service로 보낸 요청은 실패합니다.

```compare
title: tier 값을 바꾼 뒤 두 셀렉터가 고른 파드
desc: "새 파드의 레이블은 app=web, tier=front-end입니다."
panels:
  - t: Deployment 셀렉터
    tone: green
    sub: "`app=web`"
    list:
      - 새 파드 두 개를 고름
      - 배포 성공
  - t: Service 셀렉터
    tone: red
    sub: "`app=web,tier=frontend`"
    list:
      - tier 값이 달라 하나도 못 고름
      - "EndpointSlice가 `<unset>`"
```

API 서버는 파드 템플릿의 레이블이 Deployment 셀렉터에 맞는지만 검사합니다. 새 파드에도 `app: web`이 있으니 변경을 받아들였습니다. Service 셀렉터는 적힌 레이블을 **모두** 가진 파드만 고릅니다. 옛 파드가 종료되자 조건에 맞는 파드가 사라졌습니다.

## 값을 되돌리고 목록을 다시 봅니다

내 PC에서 `tier` 값을 원래대로 돌리고 배포가 끝날 때까지 기다립니다.

```bash
kubectl -n label-demo patch deployment web --type=merge \
  -p '{"spec":{"template":{"metadata":{"labels":{"tier":"frontend"}}}}}' &&
  kubectl -n label-demo rollout status deployment/web
```

내 PC에서 목록을 다시 봅니다. 소스의 출력 형식에 문서용 주소를 넣은 예시입니다.

```console
$ kubectl -n label-demo get endpointslices -l kubernetes.io/service-name=web
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                     AGE
web-p4n7d   IPv4          9376    198.51.100.21,198.51.100.22   6s
```

새 파드 두 개의 주소가 다시 보입니다. 레이블을 바꾸기 전에는 그 레이블을 쓰는 Service를 찾습니다. 내 PC에서 `-o wide`를 붙이면 `SELECTOR` 칸이 나옵니다. 소스의 출력 형식에 문서용 주소를 넣은 예시입니다.

```console
$ kubectl -n label-demo get svc -o wide
NAME   TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)   AGE   SELECTOR
web    ClusterIP   192.0.2.10   <none>        80/TCP    5m    app=web,tier=frontend
```

## 객체마다 셀렉터 문법이 다릅니다

Service의 셀렉터에는 키와 값의 짝만 적습니다. 모든 짝이 같아야 고르는 등호 조건입니다. Deployment, ReplicaSet, NetworkPolicy의 셀렉터는 `matchLabels`와 `matchExpressions`로 적습니다.

`matchExpressions`는 집합 조건입니다. 연산자 `In`, `NotIn`, `Exists`, `DoesNotExist`로 값의 목록이나 키가 있는지를 따집니다.

```yaml
selector:
  matchLabels:
    app: web
  matchExpressions:
    - { key: tier, operator: In, values: [frontend, front-end] }
```

`matchLabels`의 `app: web`은 `In` 연산자에 값 하나를 준 것과 같습니다. 두 칸의 조건은 모두 AND로 묶여서, 위 셀렉터는 `app=web`이면서 `tier`가 둘 중 하나인 파드를 고릅니다.

| 객체 | 셀렉터 | 집합 조건 | 셀렉터를 적지 않으면 |
| --- | --- | --- | --- |
| Service | `spec.selector` | 못 씀 | EndpointSlice를 자동으로 만들지 않음 |
| Deployment | `spec.selector` | 씀 | API 서버가 거부 |
| NetworkPolicy | `spec.podSelector` | 씀 | 네임스페이스의 모든 파드 |

## Deployment 셀렉터는 만든 뒤 바꿀 수 없습니다

`apps/v1` Deployment의 `spec.selector`를 고치면 API 서버가 `field is immutable` 오류로 거부합니다. 꼭 바꿔야 하면 Deployment를 지우고 다시 만듭니다. 지울 때 `--cascade=orphan`을 붙이지 않으면 파드도 함께 지워집니다.

`--cascade=orphan`으로 지운 뒤 새 셀렉터가 더 좁거나 값이 다르면 옛 파드를 고르지 못합니다. 옛 ReplicaSet은 주인 없이 남고, 새 ReplicaSet이 파드를 새로 만듭니다.

그래서 셀렉터에는 바뀌지 않을 레이블만 넣습니다. 공식 문서가 권하는 레이블 중 `app.kubernetes.io/name`은 앱 이름이고, `app.kubernetes.io/instance`는 설치 하나를 가리키는 이름입니다. `app.kubernetes.io/version`을 셀렉터에 넣으면 템플릿의 버전 값도 바꿀 수 없습니다.

실습이 끝나면 내 PC에서 네임스페이스와 그 안의 자원을 지웁니다.

```bash
kubectl delete namespace label-demo
```
