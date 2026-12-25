---
title: "Ingress 다음은 Gateway API입니다"
description: "쇼핑몰 요청의 10%만 새 버전으로 보내는 예로 Ingress와 Gateway API의 차이를 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "2026년 3월에 ingress-nginx 지원이 끝났지만 다른 컨트롤러로 Ingress를 계속 쓸 수 있습니다."
  - "Gateway API의 HTTPRoute에서 두 서비스에 가중치 90과 10을 주면 해당 규칙에 맞는 요청의 약 10%가 두 번째 서비스로 갑니다."
  - "DNS를 바꾸기 전에 Gateway와 HTTPRoute 상태를 살피고 새 주소에서 두 버전의 응답과 오류율을 확인합니다."
tags: [Ingress, ingress-nginx, Gateway API, HTTPRoute, ReferenceGrant]
needs: [l4-l7]
next: [k8s-2027-stack]
sources:
  - { t: "쿠버네티스 프로젝트의 Ingress NGINX 지원 종료 공지", u: "https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/" }
  - { t: "ingress-nginx의 canary 설정", u: "https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/#canary" }
  - { t: "쿠버네티스의 Gateway API 설치와 역할 분담", u: "https://kubernetes.io/docs/concepts/services-networking/gateway/" }
  - { t: "Gateway API 1.7 명세", u: "https://gateway-api.sigs.k8s.io/reference/api-spec/1.7/spec/" }
  - { t: "Gateway API 상태 확인과 문제 해결", u: "https://gateway-api.sigs.k8s.io/docs/concepts/troubleshooting/" }
---

쇼핑몰을 새로 단장했습니다. 오늘은 쇼핑몰에 들어오는 요청 가운데 10%만 새 버전으로 보내려고 합니다. 손님이 들어오는 주소는 그대로입니다. 이 10%는 어디에 적으면 될까요?

## Ingress에는 비율을 적을 칸이 없습니다

쿠버네티스에서 Ingress는 주소와 경로에 따라 요청을 어디로 보낼지 적은 규칙입니다. `--dry-run=client`를 붙이면 규칙을 클러스터에 보내지 않고 미리 볼 수 있습니다.

내 PC에서 기존 버전으로 요청을 보내는 규칙을 확인합니다. [kubectl 시험 코드](https://github.com/kubernetes/kubectl/blob/v0.38.0/pkg/cmd/create/create_ingress_test.go#L441-L457)에 나온 예상 결과를 쇼핑몰에 맞게 바꿨습니다. 아래는 그 결과를 YAML로 적은 예시입니다.

```console
$ kubectl create ingress shop --rule='shop.example.com/*=shop-v1:80' \
  --dry-run=client -o yaml
...
spec:
  rules:
  - host: shop.example.com
    http:
      paths:
      - backend:
          service:
            name: shop-v1
            port:
              number: 80
        path: /
        pathType: Prefix
...
```

`backend` 아래에 서비스 이름 `shop-v1`과 포트 번호 `80`이 보입니다. 경로마다 다른 서비스를 고를 수는 있습니다. 그런데 **같은 경로**의 요청을 두 서비스에 나눠 보낼 비율은 Ingress 표준에 없습니다.

Ingress 규칙을 읽고 적용하는 프로그램이 Ingress 컨트롤러입니다. 가령 `ingress-nginx`에서는 지금까지 새 버전용 Ingress를 하나 더 만들고 아래 두 줄을 붙여 썼습니다.

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-weight: "10"
```

`canary`는 일부 요청만 받는다는 표시입니다. 전체 가중치가 기본값인 100이면 `canary-weight`의 10은 10%입니다. 다른 컨트롤러는 이 설정을 지원하지 않을 수 있습니다.

## 왜 지금 컨트롤러를 바꿀까

2026년 3월에 쿠버네티스 프로젝트가 **ingress-nginx 지원**을 끝냈습니다. 설치한 프로그램은 계속 돌아가지만 보안 업데이트는 더 나오지 않습니다.

[쿠버네티스는 Gateway API를 권장합니다](https://kubernetes.io/docs/concepts/services-networking/ingress/). 다른 컨트롤러로 Ingress를 계속 써도 됩니다. Gateway API로 옮기면 요청을 나누는 비율도 표준 필드에 적을 수 있습니다.

## 90과 10을 한곳에 적습니다

쇼핑몰 팀은 Gateway API 설정을 이렇게 나눠 맡습니다.

| 누가 | 어디에 | 무엇을 정하나 |
| --- | --- | --- |
| 인프라 제공자 | `GatewayClass` | 어떤 컨트롤러가 Gateway를 관리할지 |
| 클러스터 운영자 | `Gateway` | 어느 포트에서 어떤 프로토콜로 접속을 받을지 |
| 앱 개발자 | `HTTPRoute` | 어떤 HTTP 요청을 어느 서비스로 보낼지 |

예시는 Gateway API 1.7 기준입니다. 시험 클러스터에는 Gateway API 자원 정의(CRD)와 컨트롤러가 설치돼 있어야 합니다.

먼저 HTTPS용 Gateway `public`과 두 서비스가 모두 `shop` 네임스페이스에 있다고 해 봅니다.

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
  namespace: shop
spec:
  parentRefs:
    - name: public
  hostnames:
    - shop.example.com
  rules:
    - backendRefs:
        - name: shop-v1
          port: 80
          weight: 90
        - name: shop-v2
          port: 80
          weight: 10
```

`parentRefs`는 규칙을 붙일 Gateway를 가리킵니다. `backendRefs`에는 요청을 받을 서비스를 적습니다. 경로 조건이 없어 쇼핑몰의 어느 경로든 이 규칙에 맞습니다.

`weight`는 가중치입니다. 새 버전의 몫은 `10 ÷ (90 + 10)`이라서 10%입니다. 9와 1을 적어도 같습니다. 두 값 모두 생략하면 기본값이 각각 1이라서 절반씩 받습니다.

> [!WARNING]
> 요청의 10%와 손님의 10%는 다릅니다. 같은 손님이 페이지를 새로 열 때마다 다른 버전을 볼 수도 있습니다.

## 다른 팀의 서비스를 가리키려면 누가 허락할까

이제 운영팀이 `infra`에 만든 Gateway `public`을 여러 팀이 함께 씁니다. 개발팀은 새 버전을 `preview`에 따로 띄웠습니다. 쇼핑몰 규칙은 그대로 `shop`에 둡니다.

```map
title: shop의 HTTPRoute가 가리키는 세 곳
desc: 실선은 HTTPRoute가 가리키는 대상이고, 점선은 ReferenceGrant가 허용하는 대상입니다.
size: [14, 7]
groups:
  - { t: infra, x: 0, y: 0, w: 4, h: 7, tone: blue }
  - { t: shop, x: 4.4, y: 0, w: 5.2, h: 7 }
  - { t: preview, x: 10, y: 0, w: 4, h: 7, tone: green }
nodes:
  - { id: gw, x: 0.4, y: 1.3, w: 3.2, h: 1.8, t: Gateway, d: "public · shop 허용", tone: blue }
  - { id: route, x: 5.4, y: 1.3, w: 3.2, h: 1.8, t: HTTPRoute, d: shop, tone: ink }
  - { id: old, x: 5.4, y: 4.5, w: 3.2, h: 1.8, t: Service, d: shop-v1 }
  - { id: new, x: 10.4, y: 1.3, w: 3.2, h: 1.8, t: Service, d: shop-v2, tone: green }
  - { id: grant, x: 10.3, y: 4.5, w: 3.4, h: 1.8, t: ReferenceGrant, d: shop의 HTTPRoute 허용, tone: green }
edges:
  - { from: route, to: gw, tone: blue }
  - { from: route, to: old }
  - { from: route, to: new, tone: green }
  - { from: grant, to: new, dash: true, tone: green }
```

왼쪽 Gateway를 쓰려면 `parentRefs`의 `name: public` 아래에 `namespace: infra`를 적습니다. Gateway는 기본적으로 같은 네임스페이스의 규칙만 받습니다.

운영자는 HTTPS 접속을 받는 리스너의 `allowedRoutes`에서 `shop`만 허용합니다. 아래는 쇼핑몰용 리스너 설정입니다. 인증서는 `infra`의 TLS Secret `shop-tls`에 준비합니다.

```yaml
spec:
  listeners:
    - name: shop-https
      hostname: shop.example.com
      port: 443
      protocol: HTTPS
      tls:
        mode: Terminate
        certificateRefs:
          - name: shop-tls
      allowedRoutes:
        namespaces:
          from: Selector
          selector:
            matchLabels:
              kubernetes.io/metadata.name: shop
```

오른쪽 서비스를 쓰려면 `backendRefs`의 `name: shop-v2` 아래에 `namespace: preview`를 적습니다. 이번에는 **서비스가 있는 쪽**에서 허락합니다.

내 PC에서 변경한 HTTPRoute를 조회합니다. 아래는 `shop-v2` 참조를 허용하기 전의 출력 예시입니다. Gateway API 명세의 형식을 따랐습니다.

```console
$ kubectl -n shop get httproute shop -o yaml
...
      reason: RefNotPermitted
      status: "False"
      type: ResolvedRefs
...
```

`RefNotPermitted`는 참조할 권한이 없다는 뜻입니다. 개발팀이 `preview`에 아래 `ReferenceGrant`를 만듭니다.

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: ReferenceGrant
metadata:
  name: allow-shop-v2
  namespace: preview
spec:
  from:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      namespace: shop
  to:
    - group: ""
      kind: Service
      name: shop-v2
```

`from`은 `shop`에 있는 HTTPRoute 전체를 뜻합니다. `to`에서 서비스 이름을 빼면 `preview`의 다른 서비스까지 가리킬 수 있습니다.

## 주소를 바꾸기 전에 시험합니다

기존 컨트롤러는 그대로 두고 새 Gateway에 별도 주소를 줍니다. 도메인 이름을 IP 주소로 바꿔 주는 DNS는 아직 손대지 않습니다. 기존 Ingress의 annotation과 새 설정을 대조해 로그인 검사 같은 규칙이 빠졌는지 봅니다.

상품 화면이 한 번 열렸다고 시험을 끝내면 안 됩니다. 그 응답은 `shop-v1`이 보냈을 수 있습니다. `shop-v2` 참조만 막히면 Gateway는 그쪽으로 갈 요청에 HTTP 500을 반환합니다. 이 규칙에 맞는 요청의 약 10%입니다.

내 PC에서 Gateway를 조회합니다. Gateway API 명세의 형식을 따른 출력 예시입니다.

```console
$ kubectl -n infra get gateway public -o yaml
...
status:
  ...
  conditions:
  ...
    status: "True"
    type: Programmed
  ...
```

이 예에서 `Programmed`가 `True`면 요청을 처리할 프록시에 설정을 보냈다는 뜻입니다. 구현에 따라 프록시가 설정을 적용하기까지 시간이 조금 더 걸릴 수 있습니다.

내 PC에서 HTTPRoute를 다시 조회합니다. 아래는 참조를 허용한 뒤의 상태를 명세에 맞춰 쓴 예시입니다.

```console
$ kubectl -n shop get httproute shop -o yaml
...
status:
  parents:
  - conditions:
    ...
      status: "True"
      type: Accepted
    ...
      status: "True"
      type: ResolvedRefs
    ...
    parentRef:
      ...
      name: public
      namespace: infra
```

`parents`에서 `infra`의 `public`을 찾습니다. `Accepted`는 규칙을 받아들였는지 알려 줍니다. 참조가 유효해져 `ResolvedRefs`도 `True`로 바뀌었습니다.

Gateway의 `Programmed`, HTTPRoute의 `Accepted`와 `ResolvedRefs`, 이 세 조건이 모두 `True`인지 봅니다. 각 조건의 `observedGeneration`이 해당 자원의 `metadata.generation`과 같아야 최신 상태입니다.

```seq
title: DNS를 바꾼 뒤에도 이전 주소로 요청이 올 수 있습니다
actors: [손님, 기존 주소, 새 주소, 운영자]
msgs:
  - { from: 손님, to: 기존 주소, t: 상품 조회 }
  - { from: 운영자, to: 새 주소, t: 상품 반복 조회, d: 두 버전의 응답과 오류율 확인, tone: blue }
  - { note: 시험을 통과하면 DNS를 새 주소로 변경 }
  - { from: 손님, to: 기존 주소, t: 저장해 둔 주소로 접속, tone: orange }
  - { from: 손님, to: 새 주소, t: 새 주소로 접속, tone: green }
```

두 버전이 응답 헤더 `X-Shop-Version`에 각각 `v1`과 `v2`를 보낸다고 가정합니다. 이 헤더가 없으면 서비스별 접속 기록을 봅니다.

도메인과 새 IP는 시험 환경에 맞게 바꿉니다. `--resolve`로 IP를 지정해도 인증서는 쇼핑몰 이름으로 확인합니다. 내 PC의 Bash에서 curl 7.84.0 이상으로 상품을 반복 조회합니다. [curl 매뉴얼](https://curl.se/docs/manpage.html#-w)의 형식을 따른 출력 예시입니다.

```console
$ for i in {1..100}; do
    curl -sS -o /dev/null --resolve shop.example.com:443:192.0.2.10 \
      -w '%{response_code} %header{x-shop-version}\n' https://shop.example.com/
  done
200 v1
...
200 v2
...
```

두 버전 모두 200을 보내는지 봅니다. 100번 중 새 버전이 정확히 10번 응답하리라는 보장은 없습니다. 200을 받지 못한 횟수를 100으로 나누면 이번 시험의 오류율입니다.

내 PC에서 `--resolve`를 빼고 같은 시험을 해 기존 주소와 오류율을 비교합니다. 양쪽에서 상품 화면이 열리는지, 로그인 없이 주문 내역이 보이지는 않는지 확인합니다. 문제가 없으면 쇼핑몰 도메인부터 옮깁니다. 기존 컨트롤러의 접속 기록에서 쇼핑몰 요청이 끊긴 걸 확인한 뒤 해당 Ingress를 지웁니다.
