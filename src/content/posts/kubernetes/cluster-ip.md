---
title: "ClusterIP 주소에는 서버가 없습니다"
description: "ping에 답이 없는 주소로 보낸 웹 요청이 어느 파드에 도착하고, 답은 어떤 주소로 돌아오는지 따라갑니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "iptables 모드에서 ClusterIP는 리눅스 커널이 새 연결의 목적지를 파드 주소로 바꿀 때 쓰는 가상 주소입니다."
  - "ping에는 포트 번호가 없으니 웹 서비스는 curl로 해당 포트에 요청을 보내 확인합니다."
  - "파드를 늘려도 같은 TCP 연결로 보낸 gRPC 호출은 계속 같은 파드가 처리합니다."
tags: [ClusterIP, kube-proxy, iptables, EndpointSlice, conntrack, gRPC]
needs: [pod-deployment-service, nat-conntrack]
next: [cilium-kpr, ebpf, graceful-shutdown-502]
sources:
  - { t: "쿠버네티스 공식 문서, Service 점검 예제와 iptables 출력", u: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/" }
  - { t: "쿠버네티스 공식 문서, 가상 IP와 kube-proxy 모드", u: "https://kubernetes.io/docs/reference/networking/virtual-ips/" }
  - { t: "쿠버네티스 장애 분석, conntrack과 응답 패킷의 주소", u: "https://kubernetes.io/blog/2019/03/29/kube-proxy-subtleties-debugging-an-intermittent-connection-reset/" }
  - { t: "Cilium 공식 문서, eBPF로 kube-proxy 대체하기", u: "https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/" }
  - { t: "gRPC 공식 문서, 클라이언트가 연결을 고르는 방법", u: "https://grpc.io/docs/guides/custom-load-balancing/" }
---

웹 서버가 살아 있는지 확인하려고 `ping`을 보냅니다. 몇 번을 보내도 답이 없습니다. 그런데 `curl`로 같은 주소에 접속하니 웹 서버가 자기 이름까지 알려 줍니다.

## 같은 주소로 무엇을 보냈을까

쿠버네티스 공식 예제에는 요청을 받으면 파드 이름을 알려 주는 웹 서버가 나옵니다. 클러스터 안에서 이 서버에 접속해 봅니다. 아래 출력의 IP는 문서용 주소로 바꿨습니다.

```console
$ kubectl get svc hostnames
NAME        TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)   AGE
hostnames   ClusterIP   192.0.2.10   <none>        80/TCP    5s
$ curl 192.0.2.10:80
hostnames-632524106-bbpiw
```

`hostnames`라는 Service는 여러 파드에 접속할 주소 하나를 제공합니다. `CLUSTER-IP` 칸의 `192.0.2.10`이 그 주소입니다. 오른쪽 `PORT(S)` 칸도 봅니다. `80/TCP`라고 적혀 있습니다.

여기서 `curl`은 TCP 80번 포트에 연결해 웹 페이지를 요청합니다. `ping`은 ICMP라는 통신 규약을 씁니다. 상대에게 답을 요청하는 ICMP 패킷에는 포트 번호를 적는 자리조차 없습니다. 웹 서버가 80번 포트에서 요청을 잘 받더라도 `ping`에는 답이 없을 수 있습니다.

## 이 주소는 어느 랜카드에 붙어 있을까

쿠버네티스에서 파드를 돌리는 컴퓨터를 노드라고 합니다. 여기서는 각 노드에 kube-proxy라는 프로그램이 돌아갑니다. Service로 가는 패킷을 어느 파드로 보낼지 규칙을 적어 두는 프로그램입니다.

리눅스에서 이 규칙을 관리하는 도구가 iptables입니다. kube-proxy가 iptables 모드로 동작한다고 해 보겠습니다. 노드마다 `ip addr`로 랜카드 주소를 찾아봐도 `192.0.2.10`은 나오지 않습니다. 웹 서버가 돌아가는 파드에도 이 주소는 없습니다. **ClusterIP는 노드의 커널이 읽는 규칙에 적혀 있습니다.**

> [!NOTE]
> IPVS 모드에서는 `kube-ipvs0`라는 가상 랜카드에 ClusterIP가 붙습니다. 쿠버네티스는 v1.35부터 IPVS 모드를 폐기 예정으로 표시했습니다.
>
> kube-proxy의 nftables 모드는 v1.33에서 정식 기능이 됐습니다. 이 모드에서는 `sudo nft list ruleset`으로 규칙을 봅니다. Cilium은 커널 안에서 프로그램을 실행하는 기술인 eBPF로 kube-proxy를 대신할 수도 있습니다.

## 웹 서버가 어디에 있는지 어떻게 알까

앞의 Service와 같은 포트 설정을 `kubectl`로 만들어 봅니다. `--dry-run=client`를 붙이면 클러스터에 Service를 만들지 않고 설정만 볼 수 있습니다.

```console
$ kubectl create svc clusterip hostnames --tcp=80:9376 --dry-run=client -o yaml
...
    port: 80
    protocol: TCP
    targetPort: 9376
  selector:
    app: hostnames
...
```

`selector`는 파드를 고르는 조건입니다. 여기서는 `app=hostnames`라는 라벨이 붙은 파드를 찾습니다. 그 파드에서 웹 서버가 기다리는 포트는 `targetPort`에 적힌 9376번입니다.

쿠버네티스는 조건에 맞는 파드의 주소와 포트를 목록에 적습니다. 요청을 받을 준비가 됐는지도 함께 적습니다. 이 목록이 EndpointSlice입니다. 한 Service에 목록이 여러 개일 수도 있습니다.

```console
$ kubectl get endpointslices -l kubernetes.io/service-name=hostnames
NAME              ADDRESSTYPE   PORTS   ENDPOINTS
hostnames-ytpni   IPv4          9376    198.51.100.11,198.51.100.12,198.51.100.13
```

파드가 세 개입니다. kube-proxy는 Service와 EndpointSlice를 지켜봅니다. 둘 중 하나가 바뀌면 자기 노드의 규칙을 고칩니다. 실제로 패킷이 왔을 때 세 주소 중 하나를 고르는 일은 그 노드의 커널이 맡습니다.

`curl`로도 답이 안 오면 이 목록부터 봅니다. 주소가 하나도 없으면 Service의 `selector`와 파드의 라벨을 대조합니다. 주소가 있으면 클러스터 안에서 `curl 198.51.100.12:9376`처럼 파드에 직접 요청해 봅니다. 이때는 Service의 80번 포트를 거치지 않습니다.

## 파드가 세 개인데 왜 확률이 0.5일까

노드에서 규칙을 꺼내 봅니다. 아래는 공식 문서의 `iptables-save` 출력에서 주석 등을 덜어 낸 부분입니다. iptables에서는 순서대로 검사할 규칙을 한데 묶어 체인이라고 부릅니다. `-A` 뒤에는 체인 이름이 나옵니다. `-j` 뒤에는 조건이 맞으면 할 일이 나옵니다.

```console
$ sudo iptables-save | grep hostnames
...
-A KUBE-SEP-X3P2623AGDH6CDF3 -p tcp ... -j DNAT --to-destination 198.51.100.12:9376
-A KUBE-SERVICES -d 192.0.2.10/32 -p tcp ... --dport 80 -j KUBE-SVC-NWV5X2332I4OT4T3
-A KUBE-SVC-NWV5X2332I4OT4T3 ... --probability 0.33332999982 -j KUBE-SEP-WNBA2IHDGP2BOBGZ
-A KUBE-SVC-NWV5X2332I4OT4T3 ... --probability 0.50000000000 -j KUBE-SEP-X3P2623AGDH6CDF3
-A KUBE-SVC-NWV5X2332I4OT4T3 ... -j KUBE-SEP-57KPRZ3JQVENLNBR
```

`KUBE-SERVICES`부터 읽습니다. `-d`는 목적지 주소, `-p`는 통신 규약, `--dport`는 목적지 포트입니다. 주소가 같아도 `ping`은 여기서 `-p tcp` 조건에 맞지 않습니다.

`curl`이 연결을 열려고 보낸 첫 패킷은 세 조건에 모두 맞습니다. 이제 `KUBE-SVC`로 시작하는 체인으로 갑니다. 출력의 마지막 세 줄입니다. 각 줄 끝에 보이는 `KUBE-SEP` 체인 세 개가 각각 파드 하나를 가리킵니다.

`--probability` 뒤의 숫자가 그 줄에서 파드를 고를 확률입니다. 첫 줄에서 약 3분의 1 확률로 파드 A를 고릅니다. 두 번째 줄까지 오는 연결은 전체의 약 3분의 2입니다. 여기서 절반을 고르면 전체의 얼마일까요.

```tree
title: 새 연결 하나가 각 파드로 갈 확률
root:
  t: 첫 번째 규칙
  d: 전체 연결
  tone: ink
  children:
    - t: 파드 A
      d: 1/3
      tone: green
    - t: 두 번째 규칙
      d: 남은 2/3
      tone: blue
      children:
        - { t: 파드 B, d: "2/3 × 1/2 = 1/3", tone: green }
        - { t: 파드 C, d: "2/3 × 1/2 = 1/3", tone: green }
foot: 마지막 규칙에는 확률이 없습니다. 여기까지 온 연결은 모두 C로 갑니다.
```

세 파드가 뽑힐 확률은 거의 같습니다. 그렇다고 세 번 접속하면 한 번씩 돌아가며 답한다는 뜻은 아닙니다. 세 번 다 같은 파드가 뽑힐 수도 있습니다.

## 답을 보낸 파드의 주소는 왜 안 보일까

두 번째 규칙에서 파드 B가 뽑혔다고 해 보겠습니다. `-j` 뒤의 체인 이름이 `KUBE-SEP-X3P2`로 시작합니다. 출력 맨 위에 같은 이름이 있습니다.

여기서 `DNAT`가 나옵니다. 패킷의 목적지 주소를 바꾸는 일입니다. 이 예에서는 포트도 80번에서 9376번으로 바꿉니다. 그러면 파드 B가 답을 보낼 때 출발지에는 자기 주소와 9376번 포트가 적힙니다.

```seq
title: 파드 B와 연결을 맺을 때 패킷에 적힌 주소
actors: [클라이언트 파드, 출발 노드의 커널, 파드 B]
msgs:
  - { from: 클라이언트 파드, to: 출발 노드의 커널, t: 목적지, d: "192.0.2.10:80", tone: blue }
  - { from: 출발 노드의 커널, to: 파드 B, t: 목적지, d: "198.51.100.12:9376", tone: green }
  - { from: 파드 B, to: 출발 노드의 커널, t: 출발지, d: "198.51.100.12:9376", tone: green, dash: true }
  - { from: 출발 노드의 커널, to: 클라이언트 파드, t: 출발지, d: "192.0.2.10:80", tone: blue, dash: true }
```

클라이언트는 `192.0.2.10:80`에 연결을 요청했습니다. 엉뚱한 주소에서 답이 오면 그 연결의 응답으로 받아들이지 않습니다.

리눅스 커널은 conntrack이라는 기능으로 패킷이 어느 연결에 속하는지 추적합니다. 첫 패킷의 목적지를 바꿀 때 원래 주소와 바꾼 주소를 함께 기록해 둡니다. 답이 돌아오면 이 기록을 보고 이번에는 **출발지**를 서비스 주소와 포트로 되돌립니다.

## 파드를 늘렸는데 왜 한 파드만 바쁠까

클라이언트가 같은 연결로 다음 패킷을 보낼 때도 이 기록을 씁니다. 목적지는 여전히 파드 B입니다. 앞에서 본 확률 규칙은 **새 연결의 첫 패킷**에만 적용합니다.

이제 파드를 하나 더 띄워 봅니다. EndpointSlice에도 새 주소가 보이고 노드의 규칙도 바뀌었습니다. 그런데 클라이언트가 기존 연결로 요청을 천 번 더 보내도 새 파드는 그중 한 건도 받지 못합니다.

이때 `curl`을 따로 몇 번 실행해 보면 새 파드가 답하기도 합니다. 실행할 때마다 새 연결을 열기 때문입니다. 그래서 `curl`로는 골고루 답이 오는데 정작 앱이 보낸 요청은 한 파드에만 갈 수 있습니다.

HTTP/2에서는 TCP 연결 하나로 여러 요청을 동시에 보낼 수 있습니다. 다른 서버의 함수를 호출할 때 쓰는 gRPC도 HTTP/2를 씁니다. gRPC 호출이 한 파드에 몰리면 클라이언트 파드에서 `ss -nt state established`를 실행해 봅니다. 상대 주소가 해당 ClusterIP와 포트인 연결이 몇 개인지 셉니다.

클라이언트가 호출마다 파드를 직접 고르려면 각 파드의 주소를 알아야 합니다. 그런데 앞의 `hostnames`를 DNS로 조회하면 어떻게 될까요. 파드가 몇 개든 `192.0.2.10` 하나만 나옵니다.

이럴 때는 `clusterIP: None`으로 헤드리스 Service를 따로 만들 수 있습니다. 이 이름을 조회하면 DNS가 준비된 파드들의 주소를 돌려줍니다. gRPC 클라이언트에서 `round_robin`을 쓰면 각 주소에 연결을 엽니다. 함수를 호출할 때마다 이 연결들을 번갈아 씁니다.

파드를 더 띄우면 클라이언트가 DNS를 다시 조회해야 새 파드의 주소를 알 수 있습니다. 서버에서 `MAX_CONNECTION_AGE`로 연결을 유지할 최대 시간을 정할 수 있습니다. 그 시간이 지나 서버가 연결을 닫으면 클라이언트가 DNS를 다시 조회합니다.

이때 클라이언트에 적어 둔 포트도 확인합니다. 앞의 웹 서버에 같은 방식으로 직접 접속한다면 어느 포트를 써야 할까요. 이제 중간에서 80을 9376으로 바꿔 줄 규칙이 없습니다. 처음부터 파드가 기다리는 9376번으로 접속해야 합니다.
