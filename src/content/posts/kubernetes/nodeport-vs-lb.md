---
title: "NodePort와 LoadBalancer는 무엇이 다를까"
description: "NodePort는 노드마다 같은 포트를 열고, LoadBalancer는 그 앞에 외부 IP를 더합니다. 요청이 파드까지 가는 길과 고르는 기준을 봅니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "NodePort Service는 ClusterIP에 더해 노드마다 같은 번호의 포트를 엽니다. 노드 포트의 기본 범위는 30000~32767입니다."
  - "LoadBalancer Service는 보통 노드 포트도 열고 외부 IP로 요청을 받습니다. 클라우드 컨트롤러나 MetalLB, Cilium 등이 외부 IP를 할당합니다."
  - "NodePort로 접속하려면 노드 IP 목록을 직접 관리해야 합니다. 노드가 바뀌는 운영 환경에서는 외부 IP 하나로 접속할 수 있는 LoadBalancer가 편리합니다."
tags: [NodePort, LoadBalancer, Service, kube-proxy, loadBalancerClass]
needs: [cluster-ip]
next: [external-traffic-policy, metallb-vs-cilium, kube-proxy-modes]
sources:
  - { t: "쿠버네티스 공식 문서, Service 유형과 NodePort·LoadBalancer", u: "https://kubernetes.io/docs/concepts/services-networking/service/#publishing-services-service-types" }
  - { t: "쿠버네티스 공식 문서, Using Source IP 튜토리얼의 NodePort 접속", u: "https://kubernetes.io/docs/tutorials/services/source-ip/" }
  - { t: "쿠버네티스 공식 문서, 외부 로드밸런서 만들기", u: "https://kubernetes.io/docs/tasks/access-application-cluster/create-external-load-balancer/" }
  - { t: "쿠버네티스 v1.38.0 소스, kubectl get svc의 PORT(S) 칸", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/printers/internalversion/printers.go#L1404-L1446" }
  - { t: "쿠버네티스 v1.38.0 소스, kube-proxy가 외부 IP와 노드 포트를 받는 규칙", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/iptables/proxier.go#L975-L1035" }
---

사내 시험용 클러스터에 웹 앱을 띄웠습니다. Service의 기본 유형인 ClusterIP로는 클러스터 밖의 노트북에서 접속할 수 없습니다. 동료 한 명은 NodePort를, 다른 한 명은 LoadBalancer를 권합니다.

## NodePort는 노드마다 같은 포트를 엽니다

[ClusterIP 글](/posts/cluster-ip/)처럼 파드 이름을 응답으로 보내는 웹 서버를 씁니다. kube-proxy는 노드마다 떠서 Service 주소로 온 패킷을 파드로 보내는 규칙을 만듭니다. 실습 클러스터에서는 [iptables 모드](/posts/kube-proxy-modes/)입니다.

내 PC에서 `kubectl get svc`로 `hostnames-np`라는 Service가 없는지 확인합니다. 아래 스크립트로 파드를 관리할 Deployment와 Service를 만듭니다. ClusterIP 글에서 `hostnames` Deployment를 이미 만들었다면 `kubectl create deployment` 두 줄은 뺍니다.

```bash
(
  set -e
  image=registry.k8s.io/e2e-test-images/agnhost:2.68.0
  kubectl create deployment hostnames --image="$image" --replicas=3 \
    -- /agnhost serve-hostname
  kubectl expose deployment hostnames --name=hostnames-np --type=NodePort \
    --port=80 --target-port=9376
  kubectl rollout status deployment/hostnames
)
```

내 PC에서 포트 번호를 확인합니다. 공식 튜토리얼의 ClusterIP와 노드 포트 값을 `kubectl` 출력 형식에 맞춘 예입니다.

```console
$ kubectl get svc hostnames-np
NAME           TYPE       CLUSTER-IP     EXTERNAL-IP   PORT(S)        AGE
hostnames-np   NodePort   10.0.162.149   <none>        80:31704/TCP   5s
```

`PORT(S)`에서 콜론 앞의 `80`은 ClusterIP로 접속할 때 씁니다. 콜론 뒤의 `31704`가 노드 포트이고, 클러스터 밖에서 노드 IP로 접속할 때 씁니다. 쿠버네티스는 기본 범위인 30000~32767에서 하나를 골라 **모든 노드에 같은 번호의 포트**를 엽니다.

노드 IP에 닿는 내 PC에서 노드마다 요청을 보냅니다. IP 조회 명령은 공식 튜토리얼 Using Source IP에서, 파드 이름은 공식 문서 Debug Services에서 가져왔습니다. 서버 응답 끝에 줄바꿈이 없어 `echo`를 넣었습니다.

```console
$ port=$(kubectl get svc hostnames-np -o jsonpath='{.spec.ports[0].nodePort}')
$ nodes=$(kubectl get nodes \
  -o jsonpath='{.items[*].status.addresses[?(@.type=="InternalIP")].address}')
$ for node in $nodes; do curl -sS --connect-timeout 2 "http://$node:$port"; echo; done
hostnames-632524106-ly40y
hostnames-632524106-bbpiw
hostnames-632524106-tlaok
```

어느 노드로 보내도 파드 이름이 돌아옵니다. 노드는 다른 노드에 있는 파드라도 준비된 파드 하나를 골라 전달합니다. 파드에서 보이는 출발지 IP는 [외부 트래픽 정책 글](/posts/external-traffic-policy/)에서 다룹니다.

기본 설정의 iptables 모드는 노드의 모든 IP로 노드 포트 접속을 받습니다. nftables 모드는 주 IP(Node 객체의 첫 `InternalIP`)로만 받습니다.

## LoadBalancer에도 노드 포트가 있는 이유

[공식 문서](https://kubernetes.io/docs/concepts/services-networking/service/#publishing-services-service-types)에서 설명하듯 NodePort는 ClusterIP에 노드 포트를 더합니다. LoadBalancer는 보통 여기에 연결을 여러 서버에 나눠 주는 외부 로드밸런서를 더합니다.

```layers
title: LoadBalancer Service 하나가 가진 주소
layers:
  - t: 외부 IP
    d: "LoadBalancer가 더함. 192.0.2.127:80"
    tone: ink
  - t: 노드 포트
    d: "NodePort가 더함. 모든 노드의 30593"
    tone: blue
  - t: ClusterIP
    d: "클러스터 안에서만. 10.0.171.239:80"
  - t: 파드
    d: "targetPort 9376"
    tone: green
foot: 노드 포트 할당을 끄면 노드 포트 층이 빠집니다.
```

내 PC에서 같은 파드를 가리키는 LoadBalancer Service를 만듭니다. 공식 문서의 Service 예제와 외부 로드밸런서 예제 값을 `kubectl` 출력 형식에 맞춘 예입니다.

```console
$ kubectl expose deployment hostnames --name=hostnames-lb --type=LoadBalancer \
  --port=80 --target-port=9376
service/hostnames-lb exposed
$ kubectl get svc hostnames-lb
NAME           TYPE           CLUSTER-IP     EXTERNAL-IP   PORT(S)        AGE
hostnames-lb   LoadBalancer   10.0.171.239   192.0.2.127   80:30593/TCP   90s
```

`EXTERNAL-IP`에 외부 IP가, `PORT(S)`에 노드 포트가 보입니다. IP를 할당할 구성 요소가 없으면 `<pending>`으로 남습니다.

## 외부 IP는 누가 할당할까

쿠버네티스는 로드밸런서를 직접 만들지 않습니다. 클라우드에서는 `cloud-controller-manager`가 로드밸런서를 만들고 IP나 DNS 이름을 Service에 기록합니다.

자체 서버를 쓰는 온프레미스 환경에서는 MetalLB나 Cilium이 미리 정한 주소 풀에서 IP를 할당합니다. 이 IP를 네트워크에 알리는 방법은 [MetalLB와 Cilium 글](/posts/metallb-vs-cilium/)에서 다룹니다.

```compare
title: 외부 IP로 온 요청이 파드까지 가는 길
panels:
  - t: 클라우드 로드밸런서
    tone: blue
    steps:
      - 로드밸런서 | 외부 IP로 요청을 받습니다
      - 노드 포트 | 보통 노드의 30593으로 넘깁니다
      - kube-proxy | 준비된 파드로 보냅니다
    note: 실제 전달 방식은 클라우드마다 다릅니다.
  - t: MetalLB L2 모드
    tone: green
    steps:
      - 노드 한 대 | 외부 IP로 온 패킷을 받습니다
      - kube-proxy | 외부 IP와 80번을 보고 파드로 보냅니다
    note: 노드 포트를 거치지 않습니다.
```

kube-proxy v1.38.0은 외부 IP와 노드 포트에 다른 규칙을 씁니다. 그래서 두 번째 경우에는 `spec.allocateLoadBalancerNodePorts: false`로 노드 포트 할당을 끌 수 있습니다. 공식 문서도 노드 포트를 거치지 않는 구현에서만 이 설정을 권합니다.

구현이 여럿이면 `spec.loadBalancerClass`로 하나를 고릅니다. 클래스를 지정한 Service는 클라우드의 기본 컨트롤러가 처리하지 않습니다. 이 필드는 LoadBalancer Service에만 쓸 수 있고 한 번 지정하면 바꿀 수 없습니다.

Cilium 1.20은 `io.cilium/l2-announcer`와 `io.cilium/bgp-control-plane` 클래스와, 기본 설정에서는 클래스가 없는 Service도 처리합니다. MetalLB는 설치할 때 `--lb-class`로 정한 클래스를, 생략하면 클래스가 없는 Service를 처리합니다.

## 노드가 바뀌면 어떤 유형이 편할까

NodePort를 쓰면 노드를 넣고 뺄 때마다 클라이언트의 노드 IP 목록을 갱신해야 하고, 꺼진 노드가 남으면 그쪽 요청은 실패합니다. `kubectl get nodes`로 현재 노드 IP와 목록을 비교합니다.

Service를 다시 만들면 노드 포트 번호가 바뀔 수 있으니, 고정하려면 `spec.ports[].nodePort`에 적습니다. 자동 할당은 30086~32767을 먼저 쓰므로 30000~30085에서 고르면 겹칠 일이 적습니다.

잠깐 접속하는 개발과 테스트에는 NodePort로 충분합니다. 외부 사용자가 접속하는 운영 환경에서는 노드가 바뀌어도 같은 외부 IP를 쓰는 LoadBalancer가 편합니다.

> [!WARNING]
> LoadBalancer Service도 기본적으로 모든 노드에 노드 포트를 엽니다. `loadBalancerSourceRanges`로 접속을 허용할 출발지 IP 범위를 정할 수 있습니다. kube-proxy v1.38.0 주석에 따르면 이 설정은 노드 포트에 적용되지 않습니다.
>
> 노드 앞 방화벽은 로드밸런서가 출발지를 어떻게 넘기는지에 맞춥니다. 출발지를 자기 IP로 바꾼다면 노드 포트 범위에 로드밸런서 IP만 허용합니다. 클라이언트 IP를 그대로 넘긴다면 허용할 클라이언트 대역을 적습니다. 노드 포트를 쓰지 않는 구현이라면 할당을 끕니다.

실습을 마치면 내 PC에서 `kubectl delete service hostnames-np hostnames-lb`로 두 Service를 지웁니다. 클라우드의 로드밸런서도 함께 지워집니다. ClusterIP 글에서 만든 Deployment가 아니라면 `kubectl delete deployment hostnames`도 실행합니다.
