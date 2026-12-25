---
title: "서비스 메시는 두 앱 사이에서 무슨 일을 할까"
description: "주문 앱이 보낸 재고 조회 요청을 따라가며 두 파드의 Envoy가 어디서 통신을 암호화하고 접근 권한을 확인하는지 봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Istio 사이드카 모드로 두 앱을 연결하면 주문 쪽 Envoy가 재고 파드를 고르고 재고 쪽 Envoy가 요청을 허용할지 정합니다."
  - "두 Envoy가 mTLS로 연결하면 서로의 인증서를 확인하고 그 사이의 통신을 암호화합니다."
  - "재고 조회 요청은 설정을 배포하고 인증서를 발급하는 Istiod를 거치지 않습니다."
tags: [서비스 메시, Istio, Envoy, 사이드카, mTLS, 인가]
needs: [pod-deployment-service, l4-l7, pod-pair]
next: [mesh-ambient, native-sidecar, trace-context, mesh-compare]
sources:
  - { t: "Istio 1.32, 사이드카 모드의 구성과 역할", u: "https://istio.io/latest/docs/ops/deployment/architecture/" }
  - { t: "Istio 1.32, 인증서 발급과 상호 인증, 인가", u: "https://istio.io/latest/docs/concepts/security/" }
  - { t: "Istio 1.32, 버전별 트래픽 분배와 게이트웨이", u: "https://istio.io/latest/docs/concepts/traffic-management/" }
  - { t: "Istio 1.32.2 소스, 여러 목적지의 가중치를 Envoy 설정에 넣는 부분", u: "https://github.com/istio/istio/blob/1.32.2/pilot/pkg/networking/core/route/route.go#L720-L747" }
  - { t: "Istio 표준 지표, 요청 수와 연결 보안 정책", u: "https://istio.io/latest/docs/reference/config/metrics/" }
---

주문 앱은 주문을 받을 때마다 재고 앱에 남은 수량을 묻습니다. 두 앱이 서로 인증서를 확인하도록 코드를 넣었습니다. 재고 조회에 걸린 시간과 실패 횟수도 기록합니다. 이제 장바구니 앱에서도 재고를 보여 주려니 같은 코드를 또 넣어야 합니다.

## 앱은 HTTP로 보내는데 어디서 암호화할까

서비스 메시를 쓰면 여러 앱에 필요한 통신 기능을 앱 밖에서 관리할 수 있습니다. [Istio 1.32.2](https://istio.io/latest/news/releases/1.32.x/)의 사이드카 모드에서는 앱 옆에 Envoy라는 프록시를 둡니다. 앱과 [같은 파드](/posts/pod-pair/)에서 요청을 대신 주고받는 이 프록시가 사이드카입니다.

세 앱은 모두 `shop` 네임스페이스에 있습니다. 재고 앱의 [Service 이름](/posts/pod-deployment-service/)은 `inventory`입니다. 주문 앱은 `http://inventory:9080/stock`으로 접속합니다. 주문 파드의 네트워크 규칙이 이 연결을 같은 파드의 Envoy로 돌립니다.

여기서는 두 Envoy 사이에 상호 TLS(mTLS)를 씁니다. 연결을 맺을 때 양쪽이 서로의 인증서를 확인하고 이후 주고받는 내용을 암호화하는 방식입니다.

```flow
title: 두 Envoy가 mTLS를 쓰고 재고 조회를 허용한 경우
steps:
  - t: 주문 앱
    d: GET /stock
    next: HTTP
  - t: 주문 쪽 Envoy
    d: 재고 파드 선택
    tone: blue
    next: mTLS
  - t: 재고 쪽 Envoy
    d: 요청 허용 여부 확인
    tone: blue
    next: HTTP
  - t: 재고 앱
    d: 남은 수량 조회
    tone: green
foot: 응답은 같은 길을 거꾸로 돌아갑니다.
```

주문 앱이 접속한 주소는 `http://`로 시작합니다. 실제로 각 파드 안에서 앱과 Envoy는 평문 HTTP를 씁니다. 하지만 요청이 주문 파드를 떠날 때는 이미 주문 쪽 Envoy가 암호화한 뒤입니다. 재고 쪽 Envoy가 암호를 풀어야 다시 `GET /stock`이 보입니다.

손님이 보낸 주문은 [외부 진입용 Gateway](/posts/gateway-api/)를 거쳐 주문 앱에 도착했다고 해 봅니다. 그림의 첫 화살표는 **주문 앱이 새로 보낸 요청**입니다. 주문 앱은 재고 Service를 직접 호출하므로 이 요청은 Gateway를 거치지 않습니다.

## 조회는 허용하고 변경은 막으려면

쿠버네티스에서 파드에 부여하는 계정을 서비스 계정이라고 합니다. 주문 파드에는 `orders`, 장바구니 파드에는 `cart`라는 계정을 따로 줬습니다. 재고 쪽 Envoy는 상대 인증서에서 네임스페이스와 서비스 계정을 확인합니다. 이렇게 호출한 쪽이 누구인지 확인하는 일이 인증입니다.

그 상대에게 어떤 요청을 허용할지 정하는 일이 인가입니다. 재고 앱에 적용하는 [인가 정책](https://istio.io/latest/docs/reference/config/security/authorization-policy/)이 하나뿐이라고 해 봅니다. `shop` 네임스페이스의 `orders` 계정에 `GET /stock`을 허용하는 규칙입니다. 이때는 계정과 요청이 둘 다 맞아야 통과합니다. 재고 파드에 `app: inventory` 라벨이 있다고 가정한 `AuthorizationPolicy`의 핵심 줄입니다.

```yaml
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: { name: inventory-read, namespace: shop }
spec:
  selector:
    matchLabels: { app: inventory }
  action: ALLOW
  rules:
    - from:
        - source: { principals: ["cluster.local/ns/shop/sa/orders"] }
      to:
        - operation: { methods: ["GET"], paths: ["/stock"] }
```

주문 앱이 `GET /stock`을 보내면 재고 앱까지 요청이 갑니다. 같은 연결로 수량을 바꾸려고 `POST /stock`을 보내면 재고 쪽 Envoy가 거절합니다. 장바구니 앱이 보낸 `GET /stock`도 거절합니다. 이번에는 계정이 `cart`라서 조건에 맞지 않습니다.

> [!NOTE]
> 서비스 계정은 파드가 쓰는 계정입니다. 쇼핑몰에 로그인한 손님이 누구인지는 이 인증서로 알 수 없습니다.

## 설정과 인증서는 어디서 올까

요청을 직접 주고받는 Envoy들을 데이터 플레인이라고 합니다. 이들이 쓸 설정을 만들어 보내는 쪽은 컨트롤 플레인입니다. Istio에서는 Istiod가 이 일을 맡습니다.

사이드카 컨테이너에는 Envoy와 함께 Istio 에이전트라는 프로그램이 뜹니다. 여기서는 Istiod가 인증서를 발급합니다. 에이전트는 개인 키를 직접 만들고 Istiod에 인증서 서명을 요청합니다.

```seq
title: 한 파드의 Envoy가 인증서와 설정을 받는 두 경로
actors: [Istiod, 에이전트, Envoy]
msgs:
  - { gap: 인증서를 발급받을 때 }
  - { note: 개인 키 생성, at: 에이전트 }
  - { from: 에이전트, to: Istiod, t: 인증서 서명 요청 }
  - { note: 신원 확인 후 서명, at: Istiod }
  - { from: Istiod, to: 에이전트, t: 서명한 인증서, tone: green }
  - { from: 에이전트, to: Envoy, t: 인증서와 개인 키, tone: green }
  - { gap: 통신 규칙이 바뀔 때 }
  - { from: Istiod, to: 에이전트, t: 새 설정 }
  - { from: 에이전트, to: Envoy, t: 설정 전달 }
foot: 주문 파드와 재고 파드가 각자 이 과정을 거칩니다.
```

개인 키는 파드 밖으로 보내지 않습니다. 에이전트는 인증서가 만료되기 전에 새로 발급받습니다. 장바구니 앱에도 같은 방식으로 사이드카를 두면 앱에 인증서 처리 코드를 넣지 않아도 됩니다.

앞서 본 조회 허용 규칙에 장바구니 계정 `shop/cart`도 추가했다고 해 봅니다. Istiod가 [에이전트를 거쳐](https://github.com/istio/istio/blob/1.32.2/pkg/istio-agent/xds_proxy.go#L71-L74) 재고 쪽 Envoy에 새 설정을 보냅니다. Envoy가 새 설정을 적용하면 장바구니 앱이 보낸 `GET /stock` 요청도 재고 앱에 도착합니다. `POST /stock`은 여전히 막힙니다. 재고 쪽 Envoy가 받아 둔 규칙으로 판단하므로 요청마다 Istiod에 물어볼 필요가 없습니다.

## 새 버전으로 보낼지 주문 쪽에서 정합니다

이번에는 재고 앱의 새 버전을 띄우고 일부 요청만 보내려고 합니다. 주문 앱은 계속 `inventory`를 호출합니다. 운영자가 `DestinationRule`의 `subsets`로 재고 파드를 `version` 라벨별로 묶고, `VirtualService`에 각 묶음에 보낼 비율을 적습니다. Istiod는 이 규칙을 주문 쪽 Envoy가 읽을 설정으로 바꿉니다.

```yaml
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata: { name: inventory, namespace: shop }
spec:
  host: inventory
  subsets:
    - { name: v1, labels: { version: v1 } }
    - { name: v2, labels: { version: v2 } }
---
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata: { name: inventory, namespace: shop }
spec:
  hosts: [inventory]
  http:
    - route:
        - { destination: { host: inventory, subset: v1 }, weight: 75 }
        - { destination: { host: inventory, subset: v2 }, weight: 25 }
```

Envoy에서는 요청을 보낼 대상의 묶음을 클러스터라고 합니다. 아래 예시는 주문 쪽 Envoy의 HTTP 경로 설정에서 가중치 부분만 보여 줍니다. 클러스터에 접속한 PC에서 `istioctl proxy-config route <주문 파드 이름> -n shop -o json`으로 전체를 볼 수 있습니다. [Istio 문서의 가중치](https://istio.io/latest/docs/concepts/traffic-management/)와 [소스의 설정 형식](https://github.com/istio/istio/blob/1.32.2/pilot/pkg/networking/core/route/route.go#L828-L838)을 따랐습니다.

```json
{
  "weightedClusters": {
    "clusters": [
      { "name": "outbound|9080|v1|inventory.shop.svc.cluster.local", "weight": 75 },
      { "name": "outbound|9080|v2|inventory.shop.svc.cluster.local", "weight": 25 }
    ]
  }
}
```

두 [클러스터 이름](https://github.com/istio/istio/blob/1.32.2/pilot/pkg/model/service.go#L1877-L1881)은 포트 `9080`과 서비스 이름 사이의 버전만 다릅니다. `v1`은 기존 버전, `v2`는 새 버전입니다. 주문 쪽 Envoy는 이 규칙에 맞는 요청마다 가중치(`weight`)에 따라 버전을 고릅니다. 새 버전을 고를 확률은 `25 ÷ (75 + 25) = 25%`입니다.

가령 `v2`가 뽑히면 **`v2` 파드 중에서만** 요청을 받을 파드를 찾습니다. 그래서 `v2` 파드를 더 띄워도 가중치를 바꾸지 않으면 `v2`를 고를 확률은 그대로입니다.

## 한 번 조회했는데 양쪽에서 한 건씩 셉니다

앱에서 측정 코드를 빼도 두 Envoy가 HTTP 요청 수와 응답 시간을 기록할 수 있습니다. 대신 요청과 응답이 프록시 두 곳을 거치면서 [시간이 더 걸립니다](https://istio.io/latest/docs/ops/deployment/performance-and-scalability/). 예를 들어 Envoy가 응답을 보낸 뒤 통계를 기록하는 동안 다음 요청이 기다릴 수 있습니다.

두 프록시에서 Istio 표준 지표를 수집한다고 해 봅니다. 재시도 없이 재고 앱까지 한 번 다녀오면 요청 수 지표 `istio_requests_total`이 양쪽에서 한 번씩 늘어납니다. 둘을 더하면 한 건을 두 건으로 셉니다.

지표에 붙은 `reporter`는 어느 쪽이 기록했는지 알려 줍니다. 아래는 두 Envoy가 mTLS로 통신했을 때 [공식 문서](https://istio.io/latest/docs/reference/config/metrics/)에 따라 표시한 값입니다.

| mTLS로 재고를 조회할 때 기록한 곳 | `reporter` | `connection_security_policy` |
| --- | --- | --- |
| 주문 쪽 Envoy | `source` | `unknown` |
| 재고 쪽 Envoy | `destination` | `mutual_tls` |

보내는 쪽은 연결의 보안 방식을 이 항목에 기록하지 않습니다. 그래서 주문 쪽의 `unknown`만 보고 평문으로 보냈다고 판단할 수 없습니다. 재고 조회에 mTLS를 썼는지 확인하려면 **받는 쪽인 `destination`** 행을 봅니다. 마지막 칸에 `mutual_tls`가 보입니다.
