---
title: "gRPC 파드를 늘렸는데 왜 새 파드는 놀고 있을까"
description: "ClusterIP 뒤에 gRPC 서버 파드를 추가해도 호출이 기존 파드에만 몰리는 이유를 짚고 세 가지 해결 방법을 비교합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "kube-proxy의 iptables 모드에서는 새 TCP 연결을 맺을 때 파드를 고릅니다. gRPC 클라이언트가 기존 연결만 쓰면 새 파드로는 호출이 가지 않습니다."
  - "헤드리스 Service와 round_robin을 쓰면 클라이언트가 파드마다 연결을 엽니다. 서버가 MAX_CONNECTION_AGE로 연결 수명을 제한하면 gRPC Go 클라이언트는 GOAWAY를 받고 DNS 재조회를 요청합니다."
  - "앱 코드를 바꾸기 어렵다면 Envoy 같은 L7 프록시에 파드 선택을 맡길 수 있습니다. Istio 앰비언트에서 호출마다 파드를 고르려면 waypoint가 필요합니다."
tags: [gRPC, 로드밸런싱, ClusterIP, 헤드리스 Service, round_robin, MAX_CONNECTION_AGE]
needs: [grpc-http2, cluster-ip]
next: [headless-service, mesh-compare]
sources:
  - { t: "gRPC 제안 A9, 서버의 연결 수명 관리(MAX_CONNECTION_AGE)", u: "https://github.com/grpc/proposal/blob/c4878b17998926131ab7693007e6739708f99575/A9-server-side-conn-mgt.md" }
  - { t: "gRPC Go v1.86.0, pick_first와 round_robin 예제", u: "https://github.com/grpc/grpc-go/blob/v1.86.0/examples/features/load_balancing/README.md" }
  - { t: "gRPC Go v1.86.0 소스, 연결이 끊기면 DNS 다시 조회", u: "https://github.com/grpc/grpc-go/blob/v1.86.0/clientconn.go#L1546-L1547" }
  - { t: "Istio 1.32(2026-12-25 확인), 앰비언트 모드에서 ztunnel과 waypoint가 맡는 일", u: "https://istio.io/latest/docs/ambient/overview/" }
  - { t: "Cilium v1.20, Service의 L7 로드밸런싱(베타)", u: "https://docs.cilium.io/en/v1.20/network/servicemesh/envoy-load-balancing/" }
---

주문 앱이 gRPC로 재고 서버를 호출한다고 가정합니다. 주문이 몰려 Deployment 설정을 바꿔 재고 서버 파드를 두 개에서 네 개로 늘렸습니다. 30분이 지나도 새 파드 두 개의 CPU 사용량은 0에 가깝습니다. 기존 파드 두 개는 여전히 바쁩니다.

## 주문 앱이 맺은 연결은 하나뿐입니다

주문 파드에서 재고 서버로 가는 TCP 연결을 세어 봅니다. 앱에 `netstat`이 없다면 [임시 컨테이너](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/#ephemeral-container)를 붙입니다. 파드 안에서는 네트워크를 공유하므로 앱의 연결도 보입니다.

보안 정책에 따라 임시 컨테이너를 추가하지 못할 수도 있습니다. 일단 추가하면 파드가 사라질 때까지 지울 수 없습니다.

내 PC에서 주문 파드 하나에 BusyBox 1.38.0을 붙입니다. `netcheck`가 시작되면 마지막 명령을 실행합니다. 시작됐는지는 `kubectl -n shop get pod "$pod" -o jsonpath='{.status.ephemeralContainerStatuses[0].state}'`의 출력에 `running`이 있는지로 확인합니다. 출력은 BusyBox `netstat` 형식에 맞춘 예시입니다.

```console
$ pod=$(kubectl -n shop get pod -l app=orders -o jsonpath='{.items[0].metadata.name}')
$ kubectl -n shop debug "$pod" --image=busybox:1.38.0 --container=netcheck -- sleep 3600
$ kubectl -n shop exec "$pod" -c netcheck -- netstat -tn | awk '$6 == "ESTABLISHED" {print $5}'
192.0.2.10:50051
```

`awk`는 6열이 `ESTABLISHED`인 줄에서 상대 주소(5열)를 출력합니다. 다른 연결도 보일 수 있으니 재고 Service의 가상 IP(ClusterIP)를 찾습니다. `192.0.2.10:50051`로 맺은 연결은 하나뿐입니다. [Cilium이 kube-proxy를 대체하는 클러스터](/posts/cilium-kpr/)에서는 `connect()` 때 목적지가 바뀌므로 ClusterIP 대신 재고 파드의 IP가 보입니다.

주문 앱은 ClusterIP로 접속합니다. kube-proxy의 iptables 모드에서는 [노드의 커널이 첫 패킷을 처리할 때](/posts/cluster-ip/) 파드를 고릅니다. 같은 연결의 패킷은 계속 그 파드로 갑니다.

주문 파드마다 TCP 연결을 관리하는 gRPC 채널을 하나씩 씁니다. 기본 정책인 `pick_first`는 처음 연결에 성공한 주소로 호출을 보냅니다. 호출마다 [HTTP/2 스트림](/posts/grpc-http2/)을 새로 열어도 TCP 연결은 그대로입니다.

주문 파드가 여럿이어도 기존 연결만 쓰면 새 재고 파드로는 호출이 가지 않습니다.

## 세 가지 방법은 고르는 곳이 다릅니다

```compare
title: 호출을 새 파드로 보내는 세 가지 방법
panels:
  - t: 클라이언트가 고름
    tone: blue
    sub: "헤드리스 Service + `round_robin`"
    steps:
      - DNS 조회 | 파드 IP 목록을 받습니다
      - 파드마다 연결 | 준비된 연결을 번갈아 씁니다
    note: 앱마다 클라이언트 설정을 바꿉니다.
  - t: 서버가 연결을 끊음
    tone: orange
    sub: "`MAX_CONNECTION_AGE`"
    steps:
      - 수명이 다함 | 서버가 GOAWAY를 보냅니다
      - 다시 연결 | 커널이 파드를 새로 고릅니다
    note: 연결을 맺을 때만 다시 고릅니다.
  - t: 프록시가 고름
    tone: green
    sub: Envoy, 서비스 메시
    steps:
      - 호출 도착 | 프록시가 HTTP/2를 읽습니다
      - 호출마다 선택 | 파드별 연결로 보냅니다
    note: 앱 코드는 그대로 둡니다.
```

## 클라이언트가 파드마다 연결을 엽니다

`clusterIP: None`으로 만든 [헤드리스 Service](/posts/headless-service/)를 DNS로 조회하면 준비된 파드의 IP 목록을 받습니다.

기존 Service와 같은 파드를 가리키는 Service를 하나 더 만듭니다. 내 PC에서 `kubectl -n shop apply -f -`로 아래 설정을 적용합니다.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: inventory-headless
spec:
  clusterIP: None
  selector:
    app: inventory
  ports:
    - name: grpc
      port: 50051
```

주문 앱의 gRPC Go 코드에서 주소와 기본 정책을 바꿉니다. `dns:///`를 붙이면 DNS로 파드 IP를 찾습니다. `round_robin`은 IP마다 연결을 열고 준비된 연결을 번갈아 씁니다.

예시의 클러스터 도메인은 `cluster.local`입니다. `insecure.NewCredentials()`는 TLS 암호화를 끕니다.

```go
conn, err := grpc.NewClient(
	"dns:///inventory-headless.shop.svc.cluster.local:50051",
	grpc.WithTransportCredentials(insecure.NewCredentials()),
	grpc.WithDefaultServiceConfig(`{"loadBalancingConfig": [{"round_robin":{}}]}`),
)
```

`grpc.NewClient`는 채널만 만듭니다. 이 예에서는 첫 호출 때 연결을 엽니다.

주문 파드를 모두 새 버전으로 교체하고 재고 서버를 호출합니다. 내 PC에서 앞의 세 명령으로 임시 컨테이너를 다시 붙이고 연결을 확인합니다. 아래는 `round_robin`으로 네 파드에 모두 연결했을 때의 출력 예시입니다.

```console
$ kubectl -n shop exec "$pod" -c netcheck -- netstat -tn | awk '$6 == "ESTABLISHED" {print $5}'
198.51.100.11:50051
198.51.100.12:50051
198.51.100.13:50051
198.51.100.14:50051
```

재고 파드 네 개의 IP가 한 줄씩 보입니다. 여기서 파드를 더 늘리면 어떻게 될까요?

gRPC Go v1.86.0에서 DNS 조회를 맡는 리졸버는 조회에 성공하면 재조회 요청을 기다립니다. 연결이 끊기거나 서버가 연결 종료를 알리는 `GOAWAY`를 보내면 클라이언트가 재조회를 요청합니다.

기본 설정에서는 직전 조회에 성공한 뒤 최소 30초가 지나야 다시 조회합니다. 그 뒤에도 요청이 없으면 새 IP를 계속 모를 수 있습니다.

## 서버가 연결 수명을 정합니다

gRPC 제안 A9의 `MAX_CONNECTION_AGE`는 연결 수명을 제한합니다. 기본값은 무한대라서 서버는 연결을 오래 썼다는 이유만으로 끊지 않습니다.

수명이 다하면 서버는 `GOAWAY`로 [새 호출은 다른 연결로 보내라고](/posts/h2-goaway/) 알립니다. 진행 중인 호출은 마칠 수 있습니다.

재고 서버에서 연결 수명을 5분으로 정합니다. 수명이 다하면 서버는 남은 호출이 끝나도록 최대 30초를 기다립니다. 이 유예 시간(`MaxConnectionAgeGrace`)이 지나면 연결을 강제로 닫습니다.

```go
srv := grpc.NewServer(grpc.KeepaliveParams(keepalive.ServerParameters{
	MaxConnectionAge:      5 * time.Minute,
	MaxConnectionAgeGrace: 30 * time.Second,
}))
```

gRPC Go는 재연결이 한꺼번에 몰리지 않도록 연결마다 수명을 ±10% 범위에서 무작위로 조정합니다. 위 설정에서는 연결을 맺은 지 4분 30초에서 5분 30초 사이에 서버가 `GOAWAY`를 보냅니다.

A9에 따르면 C, Java, Go 모두 이 기능을 지원합니다. 설정 이름과 사용법은 구현마다 다릅니다.

ClusterIP로 다시 연결하면 커널은 기본적으로 파드를 무작위로 고릅니다. 같은 파드를 다시 고를 수도 있어 연결이 적으면 호출이 한쪽에 몰리기 쉽습니다.

헤드리스 Service와 `round_robin`을 쓰면 `GOAWAY`를 받은 클라이언트가 DNS 재조회를 요청합니다. 조회에 실패하거나 캐시에 이전 목록이 남아 있으면 새 IP를 발견하기까지 더 오래 걸릴 수 있습니다.

ClusterIP로 맺은 새 연결은 [노드의 연결 추적 기록(conntrack)](/posts/cluster-ip/)에서 찾습니다. 출발지 포트와 응답한 파드의 IP를 확인합니다. 이 기록만으로는 재연결의 원인까지 알 수 없습니다.

> [!WARNING]
> 유예 시간이 끝나면 스트리밍 호출이 중간에 끊길 수 있습니다. 재고 변화를 계속 받으려면 클라이언트가 `UNAVAILABLE` 같은 오류를 처리하고 호출을 다시 시작해야 합니다.

## 프록시는 호출마다 파드를 고릅니다

[L7 프록시](/posts/l4-l7/)는 HTTP/2 요청을 읽습니다. 각 파드의 주소를 알면 연결 하나로 들어온 호출도 여러 파드에 나눠 보낼 수 있습니다. 이미 시작한 스트리밍 호출은 옮길 수 없습니다.

앱 코드는 그대로 둬도 됩니다. 다만 프록시를 운영해야 하고 통신 경로가 길어져 지연이 늘 수 있습니다.

서비스 메시에서는 프록시가 gRPC를 구별하는지 확인합니다. Istio 사이드카는 HTTP/2를 자동으로 감지할 수 있습니다. Service 포트에 `appProtocol: grpc`를 적거나 이름을 `grpc`나 `grpc-inventory`로 지정해도 됩니다.

앱이 직접 TLS로 통신을 암호화하면 사이드카는 호출을 구별할 수 없습니다. 이때는 TCP 연결 단위로 트래픽을 나눕니다.

Istio 앰비언트의 ztunnel은 HTTP를 해석하지 않아 TCP 연결마다 파드를 고릅니다. 호출마다 고르려면 재고 Service에 L7 프록시인 [waypoint](/posts/mesh-ambient/)를 연결합니다.

Cilium v1.20에서는 Helm 값 `loadBalancer.l7.backend=envoy`를 설정합니다. Service에는 `service.cilium.io/lb-l7: enabled` 애너테이션을 붙입니다. 이 기능은 아직 베타입니다. [두 서비스 메시의 차이](/posts/mesh-compare/)는 따로 정리했습니다.

| 방법 | 바꿀 곳 | 새 파드가 첫 호출을 받는 시점 |
| --- | --- | --- |
| ClusterIP + `MAX_CONNECTION_AGE` | 서버 | 다시 연결할 때 커널이 새 파드를 고르고 그 연결로 호출이 들어올 때 |
| 헤드리스 + `round_robin` + `MAX_CONNECTION_AGE` | 클라이언트, 서버 | DNS로 새 IP를 찾아 연결을 맺고 그 연결의 차례가 왔을 때 |
| L7 프록시 | 프록시 설정 | 프록시가 새 파드를 발견하고 호출 대상으로 고를 때 |
