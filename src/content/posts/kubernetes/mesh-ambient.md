---
title: "사이드카 없는 서비스 메시는 어디서 동작할까"
description: "주문 앱이 재고를 조회할 때 노드의 ztunnel이 어떤 인증서를 쓰는지, waypoint를 거치면 왜 접속한 계정이 달라지는지 살펴봅니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Istio Ambient에 속한 두 파드가 TCP로 통신하면 노드의 ztunnel이 앱의 서비스 계정에 맞는 인증서를 골라 mTLS로 연결합니다."
  - "계정과 포트별로 연결을 제한할 때는 ztunnel만으로 충분하지만, 평문 HTTP 요청을 경로별로 허용하거나 막으려면 waypoint가 필요합니다."
  - "주문 앱이 재고 Service의 waypoint를 거치면 주문 앱의 계정은 waypoint가 확인하고, 재고 쪽 ztunnel은 waypoint의 계정을 확인합니다."
tags: [Istio, Ambient, ztunnel, HBONE, waypoint, mTLS]
needs: [mesh-sidecar]
next: [policy-match, hubble-drops, mesh-compare]
sources:
  - { t: "Istio 1.24, Ambient 모드 정식 출시 발표", u: "https://istio.io/latest/blog/2024/ambient-reaches-ga/" }
  - { t: "Istio 1.32, Ambient의 통신 경로와 인증서 관리", u: "https://istio.io/latest/docs/ambient/architecture/data-plane/" }
  - { t: "Istio 1.32, waypoint가 처리할 트래픽과 사용 대상 지정", u: "https://istio.io/latest/docs/ambient/usage/waypoint/" }
  - { t: "ztunnel 1.32.2 소스, Service의 waypoint를 고르는 부분", u: "https://github.com/istio/ztunnel/blob/1.32.2/src/proxy/outbound.rs#L733-L787" }
  - { t: "Istio 1.32.2 소스, waypoint의 HTTP 인가 필터", u: "https://github.com/istio/istio/blob/1.32.2/pilot/pkg/networking/core/listener_waypoint.go#L909-L949" }
---

주문 앱이 재고 앱에 남은 수량을 묻습니다. 어느 쪽에도 인증서를 읽는 코드가 없습니다. 앱이 돌아가는 파드 안을 봐도 통신을 대신할 프로그램이 없습니다. 그런데 재고 쪽 접속 기록에는 인증서로 확인한 주문 앱의 계정이 남아 있습니다.

## 노드의 ztunnel이 접속 기록을 남깁니다

[사이드카 모드](/posts/mesh-sidecar/)에서는 앱과 같은 파드에 Envoy라는 프록시를 둡니다. 파드가 돌아가는 컴퓨터를 노드라고 합니다. Istio의 Ambient 모드에서는 같은 노드의 여러 파드가 **ztunnel**이라는 프록시 하나를 함께 씁니다.

Istio는 [1.24에서 Ambient 모드를 정식 출시했습니다](https://istio.io/latest/blog/2024/ambient-reaches-ga/). 여기서는 [1.32.2](https://istio.io/latest/news/releases/1.32.x/)를 씁니다. 주문 파드와 재고 파드는 서로 다른 노드에 있고 둘 다 Ambient에 속합니다. 처음에는 요청이 두 노드의 ztunnel만 거칩니다.

주문 앱이 재고 조회를 마치고 연결을 닫았습니다. `istio-system` 네임스페이스에 있는 ztunnel 파드들의 최근 로그에서 받는 쪽 기록(`inbound`)을 찾습니다.

시험 클러스터의 파드와 로그를 조회할 수 있는 PC에서 `kubectl`을 실행합니다. `-l`로 고르면 파드마다 마지막 10줄만 보여 주므로 `--tail=-1`로 풀고 `--since=5m`으로 최근 5분만 봅니다. 이름과 주소는 바꾸고 로그 한 줄을 여러 줄로 나눴습니다. 아래는 [Istio 공식 문서](https://istio.io/latest/docs/ambient/usage/troubleshoot-ztunnel/)와 [1.32.2의 수신 로그 형식](https://github.com/istio/ztunnel/blob/1.32.2/src/proxy/inbound.rs#L496-L512)을 따른 예시입니다.

```console
$ kubectl -n istio-system logs -l app=ztunnel --tail=-1 --since=5m \
    | grep 'direction="inbound"'
... connection complete ...
src.identity="spiffe://example.com/ns/shop/sa/orders" ...
dst.addr=192.0.2.10:15008 dst.hbone_addr=192.0.2.10:9080 ...
dst.identity="spiffe://example.com/ns/shop/sa/inventory" ...
direction="inbound" ...
```

`src.identity`는 접속한 쪽, `dst.identity`는 받은 쪽의 신원입니다. `ns` 뒤에는 쿠버네티스 네임스페이스가, `sa` 뒤에는 파드가 쓰는 서비스 계정이 나옵니다. 둘 다 `shop`에 속하고 계정은 각각 `orders`와 `inventory`입니다.

주문 파드와 같은 노드에 장바구니 파드도 있습니다. 이 파드의 계정은 `cart`입니다. 장바구니 앱이 재고를 조회하면 같은 ztunnel을 써도 `src.identity`가 `/sa/cart`로 끝납니다.

## 프록시는 하나인데 인증서는 어떻게 고를까

ztunnel은 같은 노드의 Ambient 파드들이 쓰는 서비스 계정마다 인증서를 따로 받아 둡니다. 예를 들어 주문 쪽 ztunnel이 자기 신원을 밝히고 `shop/orders` 인증서를 요청합니다. Istio의 인증서 발급 기관은 그 노드에 `shop/orders`를 쓰는 파드가 있는지 확인합니다. 그런 파드가 없으면 발급을 거절합니다.

연결이 어느 파드에서 왔는지 구분하려고 ztunnel은 파드마다 소켓을 따로 엽니다. 소켓은 프로그램이 데이터를 주고받는 통로입니다. 리눅스에서 IP와 포트, 소켓을 나눠 관리하는 공간을 네트워크 네임스페이스라고 합니다.

주문 파드가 Ambient에 들어오면 노드에서 네트워크 설정을 맡은 `istio-cni`가 동작합니다. 주문 파드의 네트워크 네임스페이스 안에 [연결을 ztunnel로 돌리는 규칙](https://istio.io/latest/docs/ambient/architecture/traffic-redirection/)을 만듭니다. 노드의 ztunnel은 그 안에 연결을 받을 소켓을 엽니다.

장바구니 파드에도 같은 규칙을 둡니다. 주문 파드 쪽 소켓으로 연결이 들어오면 `orders` 인증서를, 장바구니 쪽이면 `cart` 인증서를 씁니다.

## 같은 IP에 포트가 두 개 찍힙니다

재고 앱에 접속할 때 쓰는 쿠버네티스 Service의 이름은 `inventory`입니다. 주문 앱은 `http://inventory:9080/stock`으로 수량을 묻습니다. 주문 쪽 ztunnel이 이 Service에 속한 재고 파드 중 하나를 고릅니다. 앞의 기록에서는 IP가 `192.0.2.10`인 파드가 뽑혔습니다.

두 ztunnel은 양쪽 앱의 인증서를 서로 확인하고 통신을 암호화합니다. 이 방식이 상호 TLS(mTLS)입니다. Istio는 이렇게 암호화한 연결 안에 앱의 TCP 데이터를 실어 보냅니다. 이때 쓰는 터널 규약이 [HBONE](https://istio.io/latest/docs/ambient/architecture/hbone/)입니다.

```flow
title: Ambient에서 두 노드의 ztunnel만 거치는 재고 조회
steps:
  - t: 주문 앱
    d: GET /stock
    next: HTTP
  - t: 주문 쪽 ztunnel
    d: orders 인증서
    tone: blue
    next: HBONE
  - t: 재고 쪽 ztunnel
    d: "inventory 인증서 · 15008번"
    tone: blue
    next: HTTP
  - t: 재고 앱
    d: 9080번
    tone: green
foot: 암호화는 주문 파드의 네트워크 안에서 시작하고 재고 파드의 네트워크 안에서 끝납니다.
```

로그의 `dst.addr`에 나온 15008번은 재고 쪽 ztunnel이 터널 연결을 받는 포트입니다. 그 옆 `dst.hbone_addr`의 9080번은 터널을 거쳐 접속할 재고 앱의 포트입니다.

여기서 HTTP가 두 번 쓰입니다. 주문 쪽 ztunnel은 HTTP/2의 [`CONNECT` 요청](https://github.com/istio/ztunnel/blob/1.32.2/src/proxy/outbound.rs#L538-L568)으로 [터널을 엽니다](https://www.rfc-editor.org/rfc/rfc9113.html#section-8.5). 주문 앱이 보낸 `GET /stock` 요청은 이 터널을 지납니다. ztunnel은 바깥의 `CONNECT`만 처리하고 안쪽의 데이터는 그대로 전달합니다.

## 재고 수량은 보여 주고 원가는 감추려면

재고 앱이 같은 9080번 포트에서 수량과 원가를 알려 준다고 해 봅니다. 주문 앱은 한 TCP 연결로 수량을 묻는 `GET /stock`과 원가를 묻는 `GET /cost`를 보냅니다.

재고 쪽 ztunnel은 `shop/orders` 계정이 9080번 포트에 연결해도 되는지 판단할 수 있습니다. 이렇게 연결 단위로 적용하는 규칙이 전송 계층(L4) 정책입니다. 두 요청은 계정도 포트도 같습니다. ztunnel은 터널 안의 HTTP 경로를 읽지 않으므로 원가 조회만 골라 막을 수 없습니다.

HTTP 요청마다 경로를 읽고 허용 여부를 정하는 규칙은 응용 계층(L7) 정책입니다. Ambient에서 이 일을 맡는 프록시가 **waypoint**입니다. 여기서는 `shop`에 Envoy를 별도 파드로 띄워 waypoint로 씁니다. 이름과 서비스 계정은 둘 다 `stock-waypoint`입니다.

waypoint를 띄운 뒤에는 어느 Service가 쓸지 라벨로 정합니다. 같은 PC에서 [공식 문서](https://istio.io/latest/docs/ambient/usage/waypoint/)의 명령으로 waypoint를 만들고 재고 Service에 붙입니다. 이제 주문 쪽 ztunnel은 재고 파드를 직접 고르지 않고 이 waypoint로 연결합니다.

```bash
istioctl waypoint apply -n shop --name stock-waypoint &&
  kubectl -n shop label service inventory istio.io/use-waypoint=stock-waypoint
```

Istio에서 접근 권한을 정하는 설정은 [`AuthorizationPolicy`](https://istio.io/latest/docs/reference/config/security/authorization-policy/)입니다. waypoint가 검사할 Service는 정책의 `targetRefs`에 적습니다. 여기서는 `inventory`에 허용 규칙이 하나뿐입니다. `shop/orders`가 보낸 `GET /stock`만 받습니다. `principals`에는 신원에서 `spiffe://`를 뺀 값을 씁니다.

```yaml
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: inventory-l7
  namespace: shop
spec:
  targetRefs:
    - { kind: Service, group: "", name: inventory }
  action: ALLOW
  rules:
    - from:
        - source: { principals: ["example.com/ns/shop/sa/orders"] }
      to:
        - operation: { methods: ["GET"], paths: ["/stock"] }
```

```seq
title: 주문 앱이 재고 Service의 waypoint를 거칠 때
desc: 두 앱은 Ambient에 속하고 평문 HTTP를 씁니다. waypoint는 orders 계정의 GET /stock만 허용합니다.
actors: [주문 쪽 ztunnel, waypoint, 재고 쪽 ztunnel, 재고 앱]
msgs:
  - { from: 주문 쪽 ztunnel, to: waypoint, t: GET /stock, d: HBONE · orders }
  - { note: 허용 후 재고 파드 선택, at: waypoint, tone: green }
  - from: waypoint
    to: 재고 쪽 ztunnel
    t: GET /stock
    d: HBONE · stock-waypoint
    tone: blue
  - { from: 재고 쪽 ztunnel, to: 재고 앱, t: GET /stock, d: HTTP, tone: green }
  - { gap: 같은 연결로 원가 조회 }
  - { from: 주문 쪽 ztunnel, to: waypoint, t: GET /cost, d: HBONE · orders }
  - { from: waypoint, to: 주문 쪽 ztunnel, t: 거절, tone: red, dash: true }
```

첫 번째 터널은 waypoint에서 끝납니다. waypoint가 터널의 암호를 풀면 주문 앱이 평문으로 보낸 HTTP 요청이 보입니다. waypoint는 수량 조회를 받을 재고 파드를 고르고 다른 HBONE 터널로 요청을 넘깁니다. 원가 조회는 재고 쪽 ztunnel까지 가지 않습니다.

## 재고 쪽에서 확인한 계정이 바뀝니다

이번에도 같은 재고 파드가 수량 조회를 받았습니다. 재고 쪽 연결이 닫힌 뒤 같은 PC에서 수신 기록을 다시 찾습니다. [ztunnel의 로그 형식](https://github.com/istio/ztunnel/blob/1.32.2/src/proxy/metrics.rs#L784-L822)과 [Istio가 설명한 구간별 신원](https://istio.io/latest/docs/ambient/usage/l4-policy/#considerations)을 따른 예시입니다.

```console
$ kubectl -n istio-system logs -l app=ztunnel --tail=-1 --since=5m \
    | grep 'direction="inbound"'
... connection complete ...
src.identity="spiffe://example.com/ns/shop/sa/stock-waypoint" ...
dst.addr=192.0.2.10:15008 dst.hbone_addr=192.0.2.10:9080 ...
dst.identity="spiffe://example.com/ns/shop/sa/inventory" ...
direction="inbound" ...
```

목적지 IP와 포트는 그대로인데 `src.identity` 끝이 `orders`에서 `stock-waypoint`로 바뀌었습니다. 두 번째 터널을 열 때 waypoint가 자기 인증서를 썼기 때문입니다.

그래서 재고 쪽 ztunnel에 `orders`만 허용하는 규칙이 남아 있으면 수량 조회도 막힙니다. 반대로 waypoint에만 정책을 두면, waypoint를 거치지 않고 들어온 원가 조회는 막지 못합니다.

> [!WARNING]
> waypoint를 고르는 기준은 **처음 접속한 주소**입니다. 기본 설정의 waypoint는 Service로 보낸 트래픽만 처리하므로, 파드 IP로 직접 접속하면 이 검사를 거치지 않습니다. Istio ingress gateway에서 온 트래픽도 기본으로는 Service의 waypoint를 [거치지 않습니다](https://istio.io/latest/docs/ambient/usage/waypoint/#ingress-and-waypoints). 외부에서 들어온 원가 조회까지 막으려면 Service에 `istio.io/ingress-use-waypoint=true` 라벨도 붙입니다.

이 예에서 재고 파드가 waypoint를 거친 연결만 받으려면 [파드에도 별도 정책](https://istio.io/latest/docs/ambient/usage/waypoint/#require-waypoint)이 필요합니다. 이 정책은 `selector`로 재고 파드를 고르므로 ztunnel이 L4에서 검사합니다. 재고 파드의 라벨을 `app: inventory`라고 가정한 예입니다.

```yaml
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: inventory-require-waypoint
  namespace: shop
spec:
  selector:
    matchLabels: { app: inventory }
  action: ALLOW
  rules:
    - from:
        - source: { principals: ["example.com/ns/shop/sa/stock-waypoint"] }
```

두 정책을 정리하면 다음과 같습니다.

| 정책을 적용하는 곳 | 정책 대상 | 허용 조건 |
| --- | --- | --- |
| waypoint | `targetRefs`로 지정한 재고 Service | `shop/orders`가 보낸 `GET /stock` |
| 재고 쪽 ztunnel | `selector`로 고른 재고 파드 | `shop/stock-waypoint`가 연 연결 |

앞의 두 기록에서 `src.identity`를 다시 봅니다. 이 규칙이라면 첫 기록처럼 `orders`가 직접 연결할 때 재고 쪽 ztunnel이 거절합니다. 두 번째 기록처럼 `stock-waypoint`가 연결해야 수량 조회가 재고 앱에 도착합니다.

시험을 마치면 같은 PC에서 두 정책을 `kubectl -n shop delete authorizationpolicy inventory-l7 inventory-require-waypoint`로 지웁니다. `kubectl -n shop label service inventory istio.io/use-waypoint-`로 라벨을 떼고 `istioctl waypoint delete -n shop stock-waypoint`로 waypoint를 지웁니다.
