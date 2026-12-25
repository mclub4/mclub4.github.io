---
title: "베어메탈 쿠버네티스에서 LoadBalancer IP는 누가 알릴까"
description: "베어메탈에서 LoadBalancer Service에 외부 IP가 생기지 않는 이유를 짚고, MetalLB와 Cilium이 IP를 할당하고 알리는 방식을 비교합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "LoadBalancer 요청을 처리할 컨트롤러가 없으면 EXTERNAL-IP가 pending으로 남습니다. MetalLB나 Cilium이 외부 IP를 할당하고 네트워크에 알릴 수 있습니다."
  - "L2에서는 외부 IPv4 주소마다 노드 한 대가 ARP에 답하고 트래픽을 받습니다. MetalLB에서는 장애 후 주변 장비가 새 MAC 주소를 바로 반영하면 몇 초 안에 통신이 복구됩니다. Cilium이 새 노드를 뽑는 데 걸리는 시간은 기본 설정에서 이론상 10~20초입니다."
  - "여러 노드가 BGP로 같은 IP를 광고하면 ECMP를 설정한 라우터가 연결을 여러 노드로 나눌 수 있습니다. 노드가 빠지면 해시 방식에 따라 기존 연결 대부분이 끊길 수 있습니다."
tags: [MetalLB, Cilium, LoadBalancer, L2, BGP, ARP]
needs: [external-traffic-policy, vrrp-vip]
next: [ecmp-hash, lease-election]
sources:
  - { t: "MetalLB 문서, 베어메탈에서 LoadBalancer가 pending인 이유", u: "https://metallb.io/" }
  - { t: "MetalLB 문서, L2 모드의 동작과 한계", u: "https://metallb.io/concepts/layer2/" }
  - { t: "MetalLB 문서, BGP 모드의 동작과 한계", u: "https://metallb.io/concepts/bgp/" }
  - { t: "Cilium 1.20 문서, L2 Announcements와 리스 시간", u: "https://docs.cilium.io/en/v1.20/network/l2-announcements/" }
  - { t: "Cilium 1.20 문서, BGP Control Plane의 Service 광고", u: "https://docs.cilium.io/en/v1.20/network/bgp-control-plane/bgp-control-plane-configuration/" }
---

사무실 서버에 쿠버네티스를 설치하고 웹 앱의 Service에 `type: LoadBalancer`를 지정했습니다. 클라우드에서는 같은 설정으로 외부 주소를 받았는데 이번에는 몇 분을 기다려도 주소가 나오지 않습니다.

## EXTERNAL-IP가 왜 계속 pending일까

내 PC에서 Service의 `EXTERNAL-IP`를 확인합니다. `kubectl` 출력 형식에 쿠버네티스 공식 문서의 클러스터 IP와 노드 포트를 넣은 예시입니다.

```console
$ kubectl get svc source-ip
NAME        TYPE           CLUSTER-IP    EXTERNAL-IP   PORT(S)        AGE
source-ip   LoadBalancer   10.0.65.118   <pending>     80:30593/TCP   10m
```

`type: LoadBalancer`는 로드밸런서를 만들어 달라는 요청입니다. 클라우드에서는 클라우드 컨트롤러가 로드밸런서를 만들고 외부 주소를 기록합니다. [MetalLB 문서](https://metallb.io/)에 따르면 쿠버네티스에는 물리 서버(베어메탈)용 로드밸런서가 없습니다. 처리할 컨트롤러가 없으면 `<pending>`으로 남습니다.

외부 IP를 할당한 뒤에는 그 IP로 보낸 패킷을 어느 노드가 받을지 네트워크에 알려야 하며, 이를 IP 광고라고 합니다. MetalLB는 `IPAddressPool`에서 IP를 할당하고 L2나 BGP로 광고합니다. Cilium에서는 LB IPAM이 IP를 할당하고 L2 Announcements나 BGP Control Plane이 광고합니다.

## L2에서는 노드 한 대가 ARP에 답합니다

PC와 노드가 같은 LAN의 한 IPv4 서브넷에 있습니다. PC가 `192.0.2.240`으로 패킷을 보내려면 상대 네트워크 인터페이스의 MAC 주소가 필요해서 ARP로 묻습니다. 데이터 링크 계층(L2)에서 이 IP를 광고하는 노드 한 대가 자기 MAC 주소로 답합니다.

[MetalLB의 L2 모드](https://metallb.io/concepts/layer2/)에서는 이 노드가 그 IP의 트래픽을 모두 받아 kube-proxy 규칙대로 파드에 보냅니다. 파드가 많아도 수신 대역폭은 노드 한 대를 넘지 못합니다.

아래 BGP 예시의 라우터는 비용이 같은 여러 경로를 함께 쓰는 ECMP를 켰습니다. `/32`는 IPv4 주소 하나입니다.

```compare
title: 같은 Service IP를 바깥에 알리는 두 방식
panels:
  - t: L2 (ARP)
    tone: blue
    steps:
      - 질문 | 같은 LAN의 장비가 IP의 MAC 주소를 묻습니다
      - 답 | 노드 한 대만 자기 MAC으로 답합니다
      - 전달 | 그 IP로 오는 연결이 모두 그 노드로 갑니다
    note: 라우터 설정이 필요 없습니다.
  - t: BGP
    tone: green
    steps:
      - 광고 | 노드마다 라우터에 /32 경로를 보냅니다
      - 고르기 | 라우터가 ECMP로 연결마다 노드를 고릅니다
      - 전달 | 연결이 여러 노드로 나뉩니다
    note: BGP를 지원하는 라우터와 그 설정이 필요합니다.
```

## L2에서 노드가 멈추면 누가 IP를 넘겨받을까

MetalLB는 노드 상태를 공유하는 라이브러리인 memberlist로 장애를 감지합니다. IP를 넘겨받은 노드는 ARP 요청과 응답을 먼저 보내 새 MAC 주소를 알립니다(gratuitous ARP). 클라이언트가 바로 반영하면 몇 초 안에 복구됩니다. MetalLB 문서도 이 동작을 Keepalived가 [VRRP로 VIP를 옮기는 방식](/posts/vrrp-vip/)과 비교합니다.

[Cilium 1.20의 L2 Announcements](https://docs.cilium.io/en/v1.20/network/l2-announcements/)는 베타 기능으로, kube-proxy 대체 모드가 필요합니다. Cilium은 광고 정책에 맞는 Service마다 Lease를 하나 만듭니다. 그 Lease를 가진 노드가 ARP에 답합니다.

Lease가 만료되면 다른 노드가 광고를 맡습니다. 기본 유효 기간(`leaseDuration`)은 15초, 갱신 기한(`leaseRenewDeadline`)은 5초입니다. 문서에 따르면 새 노드를 뽑는 데 이론상 10초(15 − 5)에서 20초(15 + 5)가 걸립니다. Lease의 두 값이 하는 일은 [리더 선출 글](/posts/lease-election/)에서 다룹니다.

```spans
title: Cilium L2 Announcements 기본값에서 노드가 죽은 뒤
axis: { from: 0, to: 20, step: 5, unit: 초 }
rows:
  - t: 가장 빠른 경우
    bars:
      - { from: 0, to: 10, t: 새 노드 선출 대기, tone: red }
  - t: 가장 늦은 경우
    bars:
      - { from: 0, to: 20, t: 새 노드 선출 대기, tone: red }
foot: 문서는 leaseDuration − leaseRenewDeadline과 leaseDuration + leaseRenewDeadline을 범위로 듭니다.
```

Cilium도 gratuitous ARP로 새 MAC 주소를 알리며, 클라이언트가 이를 무시하면 복구가 더 늦어집니다.

Cilium을 `kube-system`에 설치했다면 내 PC에서 `kubectl -n kube-system get lease`를 실행합니다. `cilium-l2announce-`로 시작하는 줄의 `HOLDER`가 현재 광고를 맡은 노드입니다.

## BGP에서는 라우터가 노드를 고릅니다

[BGP](/posts/bgp/)는 라우터끼리 경로를 주고받는 프로토콜입니다. [MetalLB의 BGP 모드](https://metallb.io/concepts/bgp/)에서는 각 노드가 라우터와 BGP 세션을 맺고 외부 IP로 가는 경로를 광고합니다.

Cilium BGP Control Plane에서는 `CiliumBGPAdvertisement`로 광고할 Service를 고릅니다. `service.addresses`에 `LoadBalancerIP`를 지정하고 BGP 연결 설정에서 이 광고를 선택합니다. 외부 IPv4 주소는 기본적으로 `/32` 경로로 광고합니다.

ECMP를 쓰는 라우터는 보통 출발지와 목적지 주소 등으로 해시값을 계산해 연결마다 노드를 고릅니다. 노드가 빠지면 같은 해시값이 다른 노드를 가리킬 수 있습니다. 새 노드에 연결 정보가 없으면 [ECMP 해시 방식](/posts/ecmp-hash/)에 따라 기존 연결 대부분이 끊길 수 있습니다.

`externalTrafficPolicy: Local`이면 노드는 외부 요청을 같은 노드의 파드에만 보냅니다. MetalLB와 Cilium은 해당 Service의 요청을 처리할 파드가 있는 노드에서만 BGP 경로를 광고합니다.

MetalLB의 L2 모드에서는 이 중 한 대만 IP를 광고하므로 다른 노드의 파드는 외부 요청을 받지 않습니다. Cilium 1.20의 L2 Announcements는 `Local`과 호환되지 않아, 파드가 없는 노드가 IP를 맡으면 패킷을 버릴 수 있습니다.

## MetalLB L2로 주소를 받아 봅니다

`metallb-system`에 MetalLB v0.16.2를 [설치 문서](https://metallb.io/installation/)대로 설치한 실습용 클러스터를 씁니다. `source-ip`의 요청을 처리할 파드도 필요합니다.

노드가 속한 `192.0.2.0/24`에서 `192.0.2.240`부터 `192.0.2.250`까지 비어 있다고 가정합니다. 실습할 때는 노드와 같은 서브넷에서 DHCP가 나눠 주지 않는 빈 주소로 바꿉니다.

Cilium의 [LB IPAM](https://docs.cilium.io/en/v1.20/network/lb-ipam/)은 첫 IP 풀(`CiliumLoadBalancerIPPool`)이 생기면 클래스가 없는 Service에 IP를 줍니다. 내 PC에서 `kubectl get ciliumloadbalancerippools`로 풀이 있는지 봅니다. 풀이 있으면 두 컨트롤러가 같은 Service에 IP를 주려 하므로 `spec.loadBalancerClass`로 나눕니다. MetalLB의 speaker와 controller에 같은 `--lb-class` 값을 주고 Service를 만들 때 그 값을 적습니다. Cilium은 모르는 클래스를 무시합니다. 이 필드는 나중에 바꿀 수 없습니다.

내 PC에서 [MetalLB 설정 문서](https://metallb.io/configuration/)를 따라 `pool.yaml`을 만들고 적용합니다. `L2Advertisement`에 광고할 풀을 지정합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > pool.yaml <<'EOF'
apiVersion: metallb.io/v1beta1
kind: IPAddressPool
metadata:
  name: office-pool
  namespace: metallb-system
spec:
  addresses:
  - 192.0.2.240-192.0.2.250
---
apiVersion: metallb.io/v1beta1
kind: L2Advertisement
metadata:
  name: office-l2
  namespace: metallb-system
spec:
  ipAddressPools:
  - office-pool
EOF
kubectl apply -f pool.yaml
```

같은 PC에서 Service와 이벤트를 확인합니다. `kubectl` 출력 형식과 MetalLB v0.16.2 소스의 이벤트 문구를 따른 예시입니다.

```console
$ kubectl get svc source-ip
NAME        TYPE           CLUSTER-IP    EXTERNAL-IP   PORT(S)        AGE
source-ip   LoadBalancer   10.0.65.118   192.0.2.240   80:30593/TCP   12m
$ kubectl get events --field-selector involvedObject.name=source-ip \
  -o custom-columns=REASON:.reason,MESSAGE:.message
REASON         MESSAGE
IPAllocated    Assigned IP ["192.0.2.240"]
nodeAssigned   announcing from node "node-a" with protocol "layer2"
```

`IPAllocated`는 IP 할당 기록이고, `nodeAssigned`는 당시 `node-a`가 L2 광고를 시작했다는 뜻입니다.

실습 클러스터에서 `node-a`를 끄면 광고 조건을 갖춘 다른 노드가 IP를 넘겨받습니다. 끄기 전에 내 PC에서 `kubectl drain node-a --ignore-daemonsets`로 파드를 옮깁니다. 그러지 않으면 그 노드의 파드가 멈춥니다. 전환 뒤 같은 `kubectl get events` 명령을 다시 실행하면 `nodeAssigned` 줄의 노드 이름이 바뀐 것을 볼 수 있습니다. 시험을 마치면 `node-a`를 켜고 `kubectl uncordon node-a`를 실행합니다.

노드 한 대의 대역폭이나 전환 시간이 모자라면 BGP를 검토합니다.

> [!WARNING]
> IP가 겹치면 두 장비가 같은 ARP 요청에 답할 수 있습니다. 적용 전에 풀의 주소가 DHCP 할당 범위나 고정 IP 목록과 겹치지 않는지 확인합니다.

실습을 되돌릴 때는 `kubectl get svc -A | grep '192\.0\.2\.2[45]'`로 이 풀의 IP를 쓰는 Service가 없는지 먼저 확인하고, 작업 폴더에서 `kubectl delete -f pool.yaml`로 풀과 광고 설정을 지웁니다.
