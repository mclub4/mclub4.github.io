---
title: "LoadBalancer 뒤의 파드에 왜 클라이언트 IP가 노드 IP로 찍힐까"
description: "externalTrafficPolicy가 Cluster일 때 노드 IP가 찍히는 이유와 Local로 바꾼 뒤 노드 상태를 확인하는 방법, 파드에 연결이 몰리는 조건을 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "externalTrafficPolicy의 기본값은 Cluster입니다. 이때 iptables 모드의 kube-proxy는 다른 노드의 파드로 넘길 수 있어서 외부 패킷의 출발지 IP를 노드 IP로 바꿉니다. 파드가 같은 노드에 있어도 바꿉니다."
  - "Local에서는 그 노드의 파드에만 보내므로 로드밸런서가 보낸 패킷의 출발지 IP가 그대로 남습니다. 파드가 없는 노드로 온 트래픽은 버리고, 로드밸런서는 healthCheckNodePort의 응답을 보고 그런 노드를 뺄 수 있습니다."
  - "노드마다 연결을 똑같이 나누면 파드가 적은 노드일수록 파드당 연결 수가 많아집니다. 프록시형 로드밸런서는 노드에 새로 연결하므로 정책과 관계없이 X-Forwarded-For나 PROXY protocol로 클라이언트 IP를 따로 전달합니다."
tags: [externalTrafficPolicy, LoadBalancer, 클라이언트 IP, healthCheckNodePort, kube-proxy, SNAT]
needs: [masquerade-snat, nodeport-vs-lb]
next: [metallb-vs-cilium, cilium-kpr]
sources:
  - { t: "쿠버네티스 공식 문서, Using Source IP 튜토리얼", u: "https://kubernetes.io/docs/tutorials/services/source-ip/" }
  - { t: "쿠버네티스 공식 문서, 외부 로드밸런서와 클라이언트 IP 보존", u: "https://kubernetes.io/docs/tasks/access-application-cluster/create-external-load-balancer/#preserving-the-client-source-ip" }
  - { t: "쿠버네티스 공식 문서, External traffic policy", u: "https://kubernetes.io/docs/reference/networking/virtual-ips/#external-traffic-policy" }
  - { t: "쿠버네티스 v1.38.0 소스, kube-proxy iptables의 외부 트래픽 규칙", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/iptables/proxier.go#L1100-L1150" }
  - { t: "쿠버네티스 v1.38.0 소스, healthCheckNodePort의 응답", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/healthcheck/service_health.go#L241-L275" }
---

`type: LoadBalancer`인 Service로 웹 앱을 공개했습니다. 접속 로그에는 출발지 IP가 `192.0.2.11`과 `192.0.2.12` 두 개만 찍힙니다. 둘 다 노드 IP입니다. 이 주소로는 국가별로 접속을 차단하거나 클라이언트별로 접속 횟수를 제한하기 어렵습니다.

## 파드에서 보이는 출발지 IP를 확인합니다

실습용 IPv4 클러스터는 kube-proxy의 iptables 모드를 씁니다. 로드밸런서는 출발지 IP를 그대로 노드에 전달합니다.

쿠버네티스 v1.38.0의 테스트 이미지 `agnhost` 2.68.0에는 `netexec`가 들어 있습니다. `/clientip`에 요청을 보내면 접속한 쪽의 IP와 포트를 돌려줍니다.

> [!WARNING]
> `netexec`에는 [`/shell?cmd=`로 파드 안에서 명령을 실행하는 기능](https://github.com/kubernetes/kubernetes/blob/v1.38.0/test/images/agnhost/netexec/netexec.go#L108-L110)도 있습니다. 그래서 Service를 만들 때부터 `spec.loadBalancerSourceRanges`로 내 PC의 공인 IP만 허용합니다. [이 필드를 지원하지 않는 로드밸런서는 값을 무시합니다](https://kubernetes.io/docs/reference/kubernetes-api/service-resources/service-v1/#ServiceSpec). 그런 환경에서는 실습하지 않습니다. [NodePort로 노드에 직접 오는 연결도 이 필드로 막지 못하니](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/iptables/proxier.go#L1013-L1018) 노드 포트가 인터넷에 열리지 않은 클러스터에서만 따라 합니다.

`kubectl`의 대상은 실습 클러스터의 `default` 네임스페이스입니다. `source-ip`라는 Deployment와 Service가 없는지 확인한 뒤 내 PC에서 파드를 띄웁니다.

```bash
(
  set -e
  image=registry.k8s.io/e2e-test-images/agnhost:2.68.0
  kubectl create deployment source-ip --image="$image" --replicas=2 \
    -- /agnhost netexec --http-port=8080
  kubectl rollout status deployment/source-ip
)
```

이어서 내 PC에서 Service를 만듭니다. `198.51.100.79`는 문서용 주소이니 실행하기 전에 내 PC의 공인 IP로 바꿉니다. 같은 이름의 Service가 있으면 `create`가 오류를 내고 멈춥니다.

```bash
kubectl create -f - <<'YAML'
apiVersion: v1
kind: Service
metadata:
  name: source-ip
spec:
  type: LoadBalancer
  selector:
    app: source-ip
  ports:
    - port: 80
      targetPort: 8080
  loadBalancerSourceRanges: ["198.51.100.79/32"]
YAML
```

내 PC에서 `EXTERNAL-IP`를 확인합니다. `<pending>`이면 IP가 나올 때까지 기다립니다. 쿠버네티스의 Using Source IP 튜토리얼을 v1.38.0 출력 형식에 맞췄습니다. 각 노드가 연결을 받는 포트(NodePort) 번호는 `...`로 생략했습니다.

```console
$ kubectl get svc source-ip
NAME        TYPE           CLUSTER-IP    EXTERNAL-IP     PORT(S)      AGE
source-ip   LoadBalancer   10.0.65.118   203.0.113.140   80:.../TCP   5m
```

클러스터 밖의 내 PC에서 실제 외부 IP로 요청을 보냅니다. `cut`은 콜론 앞의 IPv4 주소만 남깁니다. 튜토리얼의 노드 IP는 문서용 주소로 바꿨습니다.

```console
$ curl -s http://203.0.113.140/clientip | cut -d: -f1
192.0.2.12
```

`192.0.2.12`는 노드 IP입니다. 내 PC에서 외부 트래픽 정책을 확인하면 기본값인 `Cluster`가 나옵니다.

```console
$ kubectl get svc source-ip -o jsonpath='{.spec.externalTrafficPolicy}{"\n"}'
Cluster
```

## Cluster에서는 다른 노드의 파드도 요청을 받습니다

로드밸런서는 노드 아무 곳에나 패킷을 보냅니다. 그 노드는 이 Service의 파드 중 요청을 받을 준비가 된 파드 하나를 고릅니다. [정책이 `Cluster`이면](https://kubernetes.io/docs/reference/networking/virtual-ips/#external-traffic-policy) 다른 노드의 파드도 고를 수 있습니다.

```seq
title: Cluster에서 다른 노드의 파드가 뽑힌 경우
actors: [클라이언트, 노드 A, 노드 B의 파드]
msgs:
  - { from: 클라이언트, to: 노드 A, t: 출발지 198.51.100.79, tone: blue }
  - { note: 출발지를 노드 A로 바꿈, at: 노드 A, tone: orange }
  - { from: 노드 A, to: 노드 B의 파드, t: 출발지 192.0.2.12 }
  - { from: 노드 B의 파드, to: 노드 A, t: 응답, dash: true }
  - { from: 노드 A, to: 클라이언트, t: 원래 주소로 되돌린 응답, tone: green, dash: true }
```

노드 A는 패킷의 목적지를 노드 B의 파드 IP로 바꿉니다. 출발지를 그대로 두면 응답이 노드 A를 거치지 않을 수 있습니다. 그러면 노드 A가 응답의 출발지를 로드밸런서 IP로 되돌릴 수 없습니다.

그래서 노드 A는 응답이 돌아오도록 요청의 출발지도 자기 IP로 바꿉니다. 이를 SNAT라고 합니다. [MASQUERADE 글](/posts/masquerade-snat/)에서 본 방식입니다.

[kube-proxy v1.38.0의 iptables 모드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/iptables/proxier.go#L1107-L1115)에서는 `Cluster`일 때 같은 노드의 파드로 보내는 외부 패킷에도 SNAT를 적용합니다. kube-proxy 대신 Cilium의 [기본 SNAT 모드](https://docs.cilium.io/en/v1.20/network/kubernetes/kubeproxy-free/#direct-server-return-dsr)를 쓰면 파드가 다른 노드에 있을 때만 출발지 IP를 바꿉니다.

## Local로 바꾸면 클라이언트 IP가 보입니다

`Local`에서는 패킷을 받은 노드에 있는 파드만 요청을 처리합니다. 응답도 이 노드를 거치므로 출발지 IP를 바꿀 필요가 없습니다.

내 PC에서 정책을 바꾸고 새로 할당된 상태 검사 포트(`healthCheckNodePort`)를 확인합니다. 아래는 튜토리얼에서 Service 이름을 바꾸고 JSONPath로 포트 번호만 뽑은 예시입니다.

```console
$ kubectl patch svc source-ip -p '{"spec":{"externalTrafficPolicy":"Local"}}'
service/source-ip patched
$ kubectl get svc source-ip -o jsonpath='{.spec.healthCheckNodePort}{"\n"}'
32122
```

튜토리얼의 GKE/GCE 예시에서는 파드가 없는 노드를 제외하기까지 10초쯤 걸립니다. 실제 시간은 로드밸런서의 상태 검사 설정에 따라 다릅니다.

내 PC에서 같은 요청을 다시 보냅니다. 아래는 튜토리얼에 나온 클라이언트 IP입니다.

```console
$ curl -s http://203.0.113.140/clientip | cut -d: -f1
198.51.100.79
```

## 로드밸런서는 노드 상태를 어떻게 확인할까

`Local`에서는 kube-proxy가 요청을 다른 노드로 넘기지 않습니다. 이 Service의 파드가 없는 노드로 요청이 오면 실패합니다. 그래서 이 예시의 로드밸런서는 각 노드의 `healthCheckNodePort`로 `/healthz`를 요청합니다. 검사에 실패한 노드에는 새 연결을 보내지 않습니다.

kube-proxy가 정상이고 그 노드에 준비된 파드가 하나 이상이면 HTTP 200을 반환합니다. 그 외에는 HTTP 503을 반환합니다.

이 Service의 파드가 없는 노드의 IP와 앞서 확인한 포트 번호로 접속합니다. 노드 IP에 닿는 곳에서 실행하고, 그 노드가 `192.0.2.11`이라고 가정합니다. 응답은 [kube-proxy v1.38.0 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/healthcheck/service_health.go#L241-L275)를 따른 예시입니다.

```console
$ curl -s -w '%{http_code}\n' http://192.0.2.11:32122/healthz
{
	"service": {
		"namespace": "default",
		"name": "source-ip"
	},
	"localEndpoints": 0,
	"serviceProxyHealthy": true
}503
```

kube-proxy는 정상이지만 준비된 파드 수(`localEndpoints`)가 0이라서 503이 나옵니다. 본문 끝에 줄바꿈이 없어 `curl`이 출력한 상태 코드가 `}` 바로 뒤에 붙습니다.

튜토리얼에서는 로드밸런서를 만드는 컨트롤러가 상태 검사도 설정합니다. 클라우드가 없는 환경에서는 LoadBalancer IP를 외부에 알리는 도구가 파드가 있는 노드를 고르기도 합니다. [다음 글](/posts/metallb-vs-cilium/)에서 두 도구를 비교합니다.

## 노드마다 연결을 똑같이 나누면 왜 한 파드에 몰릴까

로드밸런서가 [노드별 파드 수를 고려하지 않고](https://kubernetes.io/docs/tasks/access-application-cluster/create-external-load-balancer/#caveats-and-limitations-when-preserving-source-ips) 새 연결을 두 노드에 절반씩 보낸다고 가정합니다. 노드 A의 파드 1개는 전체 연결의 50%를 받습니다. 노드 B의 파드 3개가 나머지를 고르게 나눠 받으면 하나당 50% ÷ 3, 약 16.7%입니다.

```bars
title: Local에서 노드마다 50%씩 받을 때 파드 하나가 받는 몫
rows:
  - { t: 노드 A의 파드, v: 50, label: 50%, tone: red }
  - { t: 노드 B의 파드 1, v: 16.7, label: 약 16.7% }
  - { t: 노드 B의 파드 2, v: 16.7, label: 약 16.7% }
  - { t: 노드 B의 파드 3, v: 16.7, label: 약 16.7% }
foot: 로드밸런서가 노드에 가중치를 주지 않는다고 가정했습니다.
```

쿠버네티스 문서에 따르면 파드 수가 노드 수보다 훨씬 적거나 많으면 가중치 없이도 연결이 비교적 고르게 나뉩니다. 실제로는 파드 배치에 따라 달라집니다.

쏠림을 줄이려면 Deployment의 파드 템플릿 `spec` 아래에 `topologySpreadConstraints`를 넣습니다.

```yaml
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: DoNotSchedule
    labelSelector:
      matchLabels:
        app: source-ip
```

`labelSelector`로 고른 파드를 노드별로 세고, 노드 간 파드 수 차이가 `maxSkew`를 넘는 배치를 막습니다.

## Local로 바꿔도 클라이언트 IP가 안 보인다면

[Using Source IP 튜토리얼](https://kubernetes.io/docs/tutorials/services/source-ip/)은 로드밸런서를 두 종류로 구분합니다. 앞서 본 패킷 전달형은 클라이언트 IP를 그대로 보냅니다.

프록시형은 클라이언트와 연결을 맺고 노드에 새로 연결합니다. `Local`로 바꿔도 노드에 도착한 패킷의 출발지 IP는 로드밸런서 IP입니다.

HTTP 요청마다 `X-Forwarded-For` 헤더에 클라이언트 IP를 담아 보낼 수 있습니다. 연결을 맺을 때 주소를 한 번만 보내는 PROXY protocol도 있습니다. 여러 클라이언트가 한 연결을 공유할 때는 PROXY protocol을 쓸 수 없습니다. 앱이나 Ingress 컨트롤러도 해당 헤더를 읽도록 설정합니다.

> [!WARNING]
> 접속 제한에는 신뢰하는 프록시가 `X-Forwarded-For`에 추가한 주소만 씁니다.
>
> [PROXY protocol 명세](https://www.haproxy.org/download/3.2/doc/proxy-protocol.txt)는 헤더 유무를 추측하지 말고 헤더가 있는 연결만 받도록 규정합니다. 로드밸런서와 수신 측을 함께 설정합니다. 주소 위조를 막으려면 신뢰하는 로드밸런서의 연결만 허용합니다.

## 실습 자원을 지웁니다

클라우드 로드밸런서는 비용이 듭니다. 내 PC에서 `kubectl delete service,deployment source-ip`로 지웁니다. 이어서 `kubectl get svc source-ip`를 실행해 `NotFound` 오류가 나오는지 확인합니다.
