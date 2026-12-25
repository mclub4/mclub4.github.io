---
title: "Istio 앰비언트와 Cilium 서비스 메시는 어디가 다를까"
description: "Istio 1.32 앰비언트와 Cilium v1.20 서비스 메시의 구성 요소와 요청 경로, L7 기능을 비교하고 선택 기준을 정리합니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Istio 앰비언트에서는 노드별 ztunnel이 메시 안의 TCP 연결을 mTLS로 보호하고, 별도 프록시인 waypoint가 L7 기능을 맡습니다."
  - "Cilium은 eBPF로 L3/L4 트래픽을 처리하고, HTTP 정책이나 라우팅이 필요한 요청은 노드별 Envoy로 보냅니다."
  - "서비스 계정별 mTLS와 JWT 검증, 서비스별 프록시 확장이 중요하면 Istio가 잘 맞습니다. 구성 요소를 줄이고 Hubble로 통신 흐름을 보려면 Cilium이 편합니다. 둘을 함께 쓸 수도 있습니다."
tags: [서비스 메시, Istio, Ambient, Cilium, ztunnel, Hubble]
needs: [mesh-ambient, mesh-sidecar]
next: [grpc-lb, pod-encryption, gateway-api]
sources:
  - { t: "Istio 1.32, 앰비언트 모드의 ztunnel과 waypoint", u: "https://istio.io/latest/docs/ambient/overview/" }
  - { t: "Istio 1.32, waypoint에서 쓰는 L7 기능", u: "https://istio.io/latest/docs/ambient/usage/l7-features/" }
  - { t: "Cilium v1.20, GAMMA와 노드별 Envoy", u: "https://docs.cilium.io/en/v1.20/network/servicemesh/gateway-api/gamma/" }
  - { t: "Cilium v1.20, L7 프로토콜 관측과 Hubble", u: "https://docs.cilium.io/en/v1.20/observability/visibility/" }
  - { t: "Cilium v1.20, Istio와 함께 쓰는 설정", u: "https://docs.cilium.io/en/v1.20/network/servicemesh/istio/" }
---

파드 사이의 통신을 모두 암호화해야 합니다. 재고 서비스는 HTTP 경로별로 접근을 제한하고 새 버전에는 요청의 10%만 보내려고 합니다. 파드마다 프록시를 띄우기가 부담스러워 사이드카가 필요 없는 두 구성을 골랐습니다. Istio 1.32.2 앰비언트 모드와 Cilium v1.20.6 서비스 메시입니다.

## 설치하면 무엇이 뜰까

Istio 앰비언트는 [노드마다 ztunnel이라는 L4 프록시](/posts/mesh-ambient/)를 둡니다. Helm 차트는 `base`, `istiod`, `cni`, `ztunnel` 순으로 설치합니다. 클러스터에 연결한 PC에서 파드 목록을 확인합니다. 다음은 Istio 공식 설치 문서의 출력입니다.

```console
$ kubectl get pods -n istio-system
NAME                             READY   STATUS    RESTARTS   AGE
istio-cni-node-g97z5             1/1     Running   0          10m
istiod-5f4c75464f-gskxf          1/1     Running   0          10m
ztunnel-c2z4s                    1/1     Running   0          10m
```

`istiod`는 설정과 인증서를 배포하는 컨트롤 플레인입니다. `istio-cni-node`는 각 노드에서 파드의 TCP 연결을 ztunnel로 보내는 규칙을 만듭니다.

파드 네트워크는 Calico나 Cilium 같은 기존 CNI 플러그인이 구성합니다. CNI는 Istio와 따로 업그레이드합니다. HTTP 요청을 읽는 L7 기능이 필요하면 `Gateway` 자원을 만듭니다. 그러면 `istiod`가 Envoy 기반 프록시인 waypoint를 Deployment로 배포합니다.

Cilium은 그 자체가 CNI 플러그인입니다. Helm 기본값으로 새로 설치하면 `cilium` 에이전트와 `cilium-envoy`가 노드마다 하나씩 뜹니다. 둘 다 DaemonSet입니다. `cilium-operator`는 Deployment이며 기본 복제본 수는 2개입니다.

에이전트가 커널에 eBPF 프로그램을 올려 파드 사이의 L3/L4 처리를 맡습니다. eBPF는 커널이 프로그램을 검증한 뒤 직접 실행하는 기능입니다. 통신 흐름을 보여 주는 Hubble은 기본으로 켜져 있습니다. 여러 노드의 흐름을 모아 보려면 `hubble-relay`를 켭니다.

## 요청은 어떤 경로로 전달될까

주문 앱이 재고 Service에 `GET /stock`을 보냅니다. 두 파드는 서로 다른 노드에 있고 재고 Service에는 HTTP 라우팅 규칙이 있습니다.

```compare
title: L7 기능을 켰을 때 요청이 거치는 곳
panels:
  - t: Istio 앰비언트
    tone: blue
    sub: 재고 Service에 waypoint 지정
    steps:
      - 출발 노드 ztunnel | HBONE 터널을 엽니다
      - waypoint 파드 | HTTP를 읽고 정책과 라우팅
      - 도착 노드 ztunnel | 터널을 풀어 앱에 넘깁니다
    note: waypoint는 다른 노드에 있을 수 있습니다.
  - t: Cilium
    tone: green
    sub: 재고 Service에 GAMMA HTTPRoute 지정
    steps:
      - 출발 노드 eBPF | L7 대상이면 Envoy로 돌립니다
      - 출발 노드 Envoy | HTTP를 읽고 파드를 고릅니다
      - 도착 노드 eBPF | 파드에 넘깁니다
    note: 받는 쪽에 L7 정책을 걸면 도착 노드 Envoy도 거칩니다.
```

ztunnel은 HTTP를 해석하지 않고 HBONE 터널(TCP 연결을 mTLS로 감싸는 터널)로 요청을 waypoint에 보냅니다. waypoint가 HTTP 정책을 적용하고 두 번째 터널로 재고 파드에 넘기는 과정은 [Ambient 글](/posts/mesh-ambient/)에서 다룹니다.

waypoint는 네임스페이스에서 공유하거나 Service별로 둘 수 있습니다. 다른 노드에 두면 요청이 그 노드를 한 번 더 거칩니다. 재고 서비스에 요청이 몰리면 전용 waypoint만 늘릴 수 있습니다.

Cilium에서는 같은 노드의 파드들이 Envoy를 공유합니다. GAMMA는 Gateway API로 서비스 간 통신을 설정하는 방식입니다. 재고 Service에 HTTP 라우팅 규칙인 `HTTPRoute`를 연결하면 출발 노드의 Envoy가 요청을 처리합니다. 재고 파드에 수신용 L7 정책만 적용하면 도착 노드의 Envoy가 HTTP 요청을 검사합니다. 나머지 트래픽은 eBPF만 거칩니다.

## 어디까지 암호화하고 누구의 신원을 확인할까

Istio 앰비언트에 참여한 파드끼리는 같은 노드에서도 TCP 연결에 mTLS를 씁니다. mTLS는 양쪽이 서로의 인증서를 확인하는 TLS입니다. 기본 설정에서는 메시 밖에서 들어오는 평문 연결도 허용합니다. mTLS만 허용하려면 `PeerAuthentication`을 `STRICT`로 설정합니다.

ztunnel은 서비스 계정별로 인증서를 관리합니다. waypoint를 거치면 도착 쪽에는 주문 앱(`shop/orders`)이 아니라 waypoint의 신원이 보입니다. 그래서 주문 앱의 신원을 확인하는 정책은 waypoint에 둡니다.

Cilium은 파드 라벨로 보안 신원(identity)을 정하고 eBPF로 네트워크 정책을 적용합니다. 노드 간 통신은 WireGuard나 IPsec을 켜서 암호화합니다. WireGuard는 워크로드 인증서 대신 노드별 키 한 쌍으로 터널을 맺습니다. 같은 노드의 파드 간 통신은 암호화하지 않습니다.

Cilium은 인증서를 발급하는 SPIRE와 연동해 상호 인증을 지원합니다. 앱 연결과 별도로 신원을 확인하므로 데이터 암호화는 따로 켜야 합니다. 이 베타 기능은 v1.21에서 사라질 예정입니다.

v1.20에는 ztunnel을 쓰는 베타 기능도 있습니다. 등록한 네임스페이스의 파드 간 TCP 연결을 mTLS로 보호합니다. 기본으로 쓰는 내장 인증 기관(CA)은 시험용이므로 운영 환경에서는 쓰지 않습니다.

## 어떤 L7 기능을 쓸 수 있을까

알파와 베타는 각 프로젝트의 지원 단계입니다. 재시도는 각 설치 문서에 나온 Gateway API 버전을 기준으로 비교합니다.

| 기능 | Istio 1.32 앰비언트 (waypoint) | Cilium v1.20 |
| --- | --- | --- |
| 비율에 따라 요청 나누기 | HTTPRoute (베타) | GAMMA HTTPRoute, `kubeProxyReplacement=true` 필요 |
| 재시도와 타임아웃 | HTTPRoute, v1.7.0 표준 채널에 `retry` 포함 | HTTPRoute, v1.6.3에서 `retry`를 쓰려면 실험 채널의 자원 정의(CRD) 필요 |
| 경로와 메서드로 접근 제한 | `AuthorizationPolicy` (베타) | L7 `CiliumNetworkPolicy` |
| JWT(인증 토큰) 검증 | `RequestAuthentication` (베타) | 전용 자원 없음 |
| Envoy 직접 설정 | `EnvoyFilter` 미지원 | `CiliumEnvoyConfig` |
| `VirtualService` | 알파 | 해당 없음 |

Cilium v1.20 서비스 메시 문서에는 JWT를 검증하는 자원이 없습니다. Envoy 설정을 직접 넣는 `CiliumEnvoyConfig`는 [문서](https://docs.cilium.io/en/v1.20/network/servicemesh/l7-traffic-management/)가 경고하듯 최소한의 검증만 거치고, 설정이 맞는지 알려 주는 정보도 거의 없습니다. waypoint의 `VirtualService`는 Gateway API와 섞어 쓰면 동작을 보장하지 않습니다.

waypoint에 연결한 정책은 그 waypoint를 거친 요청에만 적용됩니다.

Cilium의 GAMMA에서는 `HTTPRoute`와 대상 Service가 같은 네임스페이스에 있어야 합니다. 예시에서는 재고 Service 쪽에 규칙을 둡니다.

## Hubble에서 HTTP 요청까지 보려면

Hubble은 기본 설정만으로도 해당 노드의 L3/L4 흐름과 정책에 막힌 패킷을 보여 줍니다. HTTP 요청까지 보려면 요청이 Envoy를 거쳐야 합니다. Cilium 문서에서는 L7 규칙을 담은 `CiliumNetworkPolicy`를 씁니다.

Hubble에 연결한 PC에서 `hubble observe -f -t l7 -o compact`로 L7 흐름을 확인합니다. 다음은 공식 문서의 HTTP 요청과 응답입니다. 양쪽 파드 이름이 나오는 앞부분은 생략했습니다.

```text
... http-request FORWARDED (HTTP/1.1 GET http://web/)
... http-response FORWARDED (HTTP/1.1 200 4ms (GET http://web/))
```

[Cilium 문서의 예시 정책](https://docs.cilium.io/en/v1.20/observability/visibility/)은 DNS(53번)와 80·8080번 HTTP만 나가도록 허용하고 나머지 나가는 트래픽은 버립니다. 그대로 적용하면 그 네임스페이스 파드의 다른 연결이 끊기므로, 적용 전에 파드가 쓰는 DNS 서버와 외부 목적지를 확인하고 허용 규칙에 넣습니다.

Hubble은 기본적으로 L7 기록의 민감한 정보를 가리지 않습니다. `--hubble-redact-enabled`로 가리기 기능을 켭니다. URL 쿼리에는 `--hubble-redact-http-urlquery`도 필요합니다. 헤더는 허용 목록이나 차단 목록 중 하나를 지정합니다.

Istio에서는 ztunnel이 L4 지표와 [연결 기록](/posts/mesh-ambient/)을 남깁니다. waypoint는 별도 정책 없이도 HTTP 지표를 내보냅니다. HTTP 접속 기록과 요청 추적(트레이싱)도 waypoint에서 켤 수 있습니다.

## 어떤 구성이 맞을까

서비스 계정별로 mTLS를 쓰거나 메시에서 JWT를 검증하려면 Istio 앰비언트가 잘 맞습니다. 기존 CNI를 유지하면서 서비스별로 L7 프록시를 늘릴 수 있습니다. 다만 CNI와 Istio를 따로 업그레이드하고 waypoint 배치도 관리해야 합니다.

이미 Cilium을 쓰고 L4 정책과 노드 간 암호화로 충분하다면 Cilium만 써도 됩니다. 일부 Service에만 L7 기능이 필요하거나 Hubble로 통신과 차단 내역을 함께 볼 때도 편합니다. 다만 Gateway API로 라우팅하려면 Cilium이 kube-proxy를 대체해야 합니다. Cilium의 ztunnel 기반 mTLS는 아직 베타입니다.

Cilium을 CNI로 두고 Istio 앰비언트를 함께 쓸 수도 있습니다. 이때 [Cilium 문서](https://docs.cilium.io/en/v1.20/network/servicemesh/istio/)는 kube-proxy를 남겨 두는 구성(`kubeProxyReplacement: false`)을 권합니다. Cilium의 Envoy는 Istio가 암호화한 HTTP 요청을 읽을 수 없습니다. 메시 안의 HTTP 정책은 Istio에서 관리합니다. Cilium의 HTTP 정책을 적용할 워크로드는 앰비언트에서 제외합니다.

> [!WARNING]
> 함께 쓸 때는 Cilium에서 `cni.exclusive=false`로 설정합니다. 기본값인 `true`를 쓰면 Cilium이 다른 CNI 설정 파일의 이름을 바꿔 비활성화합니다. kube-proxy를 대체한다면 `socketLB.hostNamespaceOnly=true`도 설정합니다.
>
> Istio 문서에 따르면 `bpf.masquerade=true`에서는 파드 상태 검사가 작동하지 않습니다. 기본 거부 정책을 쓴다면 `169.254.7.127/32`에서 오는 kubelet의 상태 검사 요청을 허용해야 합니다.
