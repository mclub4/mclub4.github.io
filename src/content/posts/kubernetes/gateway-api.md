---
title: "Ingress 다음은 Gateway API입니다"
description: "쇼핑몰 요청의 10%만 새 버전으로 보내는 예로 Ingress와 Gateway API의 차이를 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "2026년 3월에 ingress-nginx 지원이 끝났습니다. 쿠버네티스의 Ingress API는 그대로 쓸 수 있습니다."
  - "Gateway API에서는 운영자가 Gateway로 접속을 받고, 앱 개발자가 HTTPRoute에 요청을 보낼 곳과 비율을 적습니다."
  - "기존 주소는 그대로 두고 새 Gateway를 먼저 시험한 뒤 도메인을 하나씩 옮깁니다."
tags: [Ingress, ingress-nginx, Gateway API, HTTPRoute, ReferenceGrant]
needs: [l4-l7]
next: [k8s-2027-stack]
sources:
  - { t: "쿠버네티스의 Ingress NGINX 지원 종료 공지", u: "https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/" }
  - { t: "ingress-nginx의 canary 설정", u: "https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/#canary" }
  - { t: "Gateway API 1.7 명세", u: "https://gateway-api.sigs.k8s.io/reference/api-spec/1.7/spec/" }
  - { t: "Gateway API로 HTTP 요청 나누기", u: "https://gateway-api.sigs.k8s.io/guides/user-guides/traffic-splitting/" }
  - { t: "쿠버네티스의 Ingress 변환 도구 ingress2gateway", u: "https://github.com/kubernetes-sigs/ingress2gateway" }
---

쇼핑몰을 새로 단장했습니다. 오늘은 쇼핑몰에 들어오는 요청 가운데 10%만 새 버전으로 보내려고 합니다. 손님이 들어오는 주소는 그대로입니다. 이 10은 어디에 적으면 될까요?

## Ingress에는 비율을 적을 칸이 없습니다

쿠버네티스에서 Ingress는 주소와 경로에 따라 요청을 어디로 보낼지 적은 규칙입니다. 먼저 지금 쓰는 버전으로 요청을 전부 보내는 규칙을 만들어 봅니다. `--dry-run=client`를 붙이면 클러스터에 저장하지 않고 결과만 볼 수 있습니다.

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

`backend` 아래에 서비스 이름 `shop-v1`과 포트 번호 `80`이 보입니다. 경로를 하나 더 적으면 상품과 장바구니 요청을 서로 다른 서비스로 보낼 수 있습니다. 그런데 **같은 경로**로 온 요청을 두 서비스에 나눠 보낼 비율은 어디에도 적을 수 없습니다.

Ingress를 읽고 규칙대로 요청이 흐르도록 설정하는 프로그램이 Ingress 컨트롤러입니다. 요청을 나누는 방법은 컨트롤러마다 다릅니다. 가령 `ingress-nginx`에서는 새 버전용 Ingress를 하나 더 만들고 아래 두 줄을 붙였습니다.

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/canary: "true"
    nginx.ingress.kubernetes.io/canary-weight: "10"
```

이렇게 덧붙이는 정보를 annotation이라고 합니다. `canary`는 일부 요청만 받을 Ingress라는 표시입니다. `canary-weight`의 10은 전체 가중치가 기본값인 100일 때 10%를 뜻합니다. 다른 컨트롤러로 바꾸면 이 두 줄을 그대로 알아듣는다는 보장이 없습니다.

## 왜 지금 컨트롤러를 바꿀까

2026년 3월에 쿠버네티스 프로젝트가 **ingress-nginx 지원**을 끝냈습니다. 설치해 둔 프로그램은 계속 돌아갑니다. 다만 새로 발견한 보안 문제를 고치는 업데이트는 더 나오지 않습니다.

Ingress 규칙은 여전히 유효합니다. 다른 Ingress 컨트롤러를 골라도 됩니다. 컨트롤러를 바꾸려면 기존 annotation을 하나씩 살펴야 합니다. 이때 요청을 나누는 방법까지 표준으로 정한 Gateway API로 옮길 수 있습니다.

## 90과 10을 한곳에 적습니다

Gateway API에서는 누가 무엇을 바꿀지에 따라 설정을 나눕니다.

| 누가 | 어디에 | 무엇을 정하나 |
| --- | --- | --- |
| 인프라 제공자 | `GatewayClass` | 어떤 컨트롤러가 Gateway를 관리할지 |
| 클러스터 운영자 | `Gateway` | 어느 포트에서 어떤 프로토콜로 접속을 받을지 |
| 앱 개발자 | `HTTPRoute` | 어떤 HTTP 요청을 어느 서비스로 보낼지 |

운영자가 HTTPS 접속을 받는 Gateway를 만들고 이름을 `public`으로 지었습니다. 앱 개발자는 여기에 쇼핑몰 규칙을 연결합니다. 아래 예에서는 Gateway와 두 서비스가 모두 `shop` 네임스페이스에 있습니다. 네임스페이스는 클러스터 안에서 자원을 이름으로 구분해 두는 공간입니다.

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

`parentRefs`는 규칙을 붙일 Gateway를 가리킵니다. `backendRefs`에는 요청을 받을 서비스를 나란히 적습니다. 경로 조건을 따로 두지 않았으니 쇼핑몰의 모든 경로에 이 비율이 적용됩니다.

`weight`는 가중치입니다. 새 버전의 몫은 `10 ÷ (90 + 10)`이라서 10%입니다. 9와 1을 적어도 같습니다. 두 값 모두 생략하면 기본값이 각각 1이라서 절반씩 받습니다.

> [!WARNING]
> 요청의 10%와 손님의 10%는 다릅니다. 같은 손님이 페이지를 새로 열 때마다 다른 버전을 볼 수도 있습니다.

## 다른 팀의 서비스를 가리키려면 누가 허락할까

이제 운영팀이 `infra`에 만든 Gateway를 여러 팀이 함께 쓴다고 해 봅니다. 새 버전은 개발팀이 `preview`에 따로 띄웠습니다. 쇼핑몰 규칙은 그대로 `shop`에 둡니다.

```map
title: shop의 HTTPRoute가 가리키는 세 곳
desc: 실선은 규칙이 가리키는 대상이고, 점선은 참조를 허용한 서비스입니다.
size: [14, 7]
groups:
  - { t: infra, x: 0, y: 0, w: 4, h: 7, tone: blue }
  - { t: shop, x: 4.4, y: 0, w: 5.2, h: 7 }
  - { t: preview, x: 10, y: 0, w: 4, h: 7, tone: green }
nodes:
  - { id: gw, x: 0.4, y: 1.3, w: 3.2, h: 1.8, t: Gateway, d: public, tone: blue }
  - { id: route, x: 5.4, y: 1.3, w: 3.2, h: 1.8, t: HTTPRoute, d: shop, tone: ink }
  - { id: old, x: 5.4, y: 4.5, w: 3.2, h: 1.8, t: Service, d: shop-v1 }
  - { id: new, x: 10.4, y: 1.3, w: 3.2, h: 1.8, t: Service, d: shop-v2, tone: green }
  - { id: grant, x: 10.3, y: 4.5, w: 3.4, h: 1.8, t: ReferenceGrant, d: shop에서 참조 허용, tone: green }
edges:
  - { from: route, to: gw, tone: blue }
  - { from: route, to: old }
  - { from: route, to: new, tone: green }
  - { from: grant, to: new, dash: true, tone: green }
```

왼쪽 Gateway를 쓰려면 `parentRefs`의 `name: public` 아래에 `namespace: infra`를 적습니다. Gateway는 기본적으로 같은 네임스페이스의 규칙만 받습니다. 운영자가 Gateway의 `allowedRoutes`에서 `shop`도 허용해야 합니다.

오른쪽 서비스를 쓰려면 `backendRefs`의 `name: shop-v2` 아래에 `namespace: preview`를 적습니다. 이번에는 **서비스가 있는 쪽**에서 허락합니다. `preview`에 `ReferenceGrant`를 만들어 `shop`의 HTTPRoute가 `shop-v2`를 가리켜도 된다고 적습니다. `shop`에 만들어 봐야 소용이 없습니다.

## 주소를 바꾸기 전에 시험합니다

Gateway API 규칙을 읽고 적용할 컨트롤러부터 고릅니다. Envoy Gateway, Istio, Cilium, NGINX Gateway Fabric, Traefik 등이 있습니다. 아래 명령으로 현재 네임스페이스의 Ingress를 변환합니다.

```bash
ingress2gateway print --providers=ingress-nginx
```

`ingress2gateway`는 변환한 설정을 화면에 출력합니다. 모든 annotation을 옮겨 주지는 않습니다. 원본과 나란히 놓고 빠진 항목을 찾습니다. 예를 들어 로그인 검사를 맡기던 설정이 빠졌다면 로그인하지 않은 요청도 통과할 수 있습니다.

기존 컨트롤러는 그대로 두고 새 Gateway에 별도 주소를 줍니다. 도메인 이름을 IP 주소로 바꿔 주는 DNS는 아직 손대지 않습니다.

```seq
title: 주소를 옮기는 동안 두 곳 모두 요청을 받습니다
actors: [손님, 기존 주소, 새 주소, 운영자]
msgs:
  - { from: 손님, to: 기존 주소, t: 상품 조회 }
  - { from: 운영자, to: 새 주소, t: 같은 상품 조회, tone: blue }
  - { note: DNS에 새 주소 등록 }
  - { from: 손님, to: 기존 주소, t: 저장해 둔 주소로 접속, tone: orange }
  - { from: 손님, to: 새 주소, t: 새 주소로 접속, tone: green }
```

새 주소가 `192.0.2.10`이라면 아래처럼 시험합니다. `--resolve`는 이번 명령에서만 접속할 IP를 지정합니다. 인증서를 확인할 때도 쇼핑몰 이름을 그대로 씁니다.

```bash
curl --resolve shop.example.com:443:192.0.2.10 https://shop.example.com/
```

상품 화면이 열리는지, 로그인하지 않고 주문 내역을 볼 수는 없는지 양쪽에서 확인합니다. 결과가 같으면 쇼핑몰 도메인부터 새 주소로 바꿉니다. 한동안은 브라우저에 저장된 이전 주소로도 요청이 들어옵니다. 기존 컨트롤러의 접속 기록에서 쇼핑몰 요청이 끊긴 걸 확인한 뒤에 해당 Ingress를 지웁니다.
