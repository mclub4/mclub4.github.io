---
title: "Cilium은 kube-proxy 없이 어떻게 Service를 처리할까"
description: "Service 주소로 접속했는데 첫 패킷부터 목적지가 파드 주소인 이유를 따라갑니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Cilium은 노드마다 eBPF 맵에 Service 주소와 요청을 받을 파드 주소를 적어 둡니다."
  - "파드에 소켓 로드밸런싱이 적용되면 TCP 연결을 여는 `connect()` 호출 때 Cilium이 목적지를 ClusterIP에서 파드 주소로 바꿉니다."
  - "이때는 첫 패킷부터 파드 주소로 나가므로 패킷마다 목적지를 바꿀 필요가 없습니다."
tags: [Cilium, kube-proxy, eBPF, ClusterIP, 소켓 로드밸런싱, NodePort]
needs: [cluster-ip, ebpf]
next: [cilium-identity, pod-encryption]
sources:
  - { t: "Cilium 공식 문서, kube-proxy 없이 Service를 처리하는 방법", u: "https://docs.cilium.io/en/v1.20/network/kubernetes/kubeproxy-free/" }
  - { t: "쿠버네티스 공식 문서, iptables 규칙과 외부 트래픽 정책", u: "https://kubernetes.io/docs/reference/networking/virtual-ips/" }
  - { t: "Cilium 공식 문서, 노드에서 tcpdump로 잡은 SYN 예시", u: "https://docs.cilium.io/en/v1.20/network/kubernetes/local-redirect-policy/" }
  - { t: "Cilium 1.20.6 소스, bpf lb list의 슬롯과 백엔드 주소", u: "https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/bpf_lb_list.go" }
  - { t: "Cilium 1.20.6 소스, TCP 슬롯 선택과 세션 고정", u: "https://github.com/cilium/cilium/blob/v1.20.6/bpf/bpf_sock.c" }
---

웹 서버 두 대를 IP 주소 하나로 묶어 뒀습니다. 앱에서 그 주소로 접속하니 웹 페이지가 잘 열립니다. 그런데 앱이 보낸 데이터를 한 조각씩 살펴보면 접속할 때 쓴 주소가 보이지 않습니다. 첫 패킷부터 목적지가 두 서버 중 한 대의 IP입니다.

## 접속할 때 쓴 주소는 어디에 있을까

쿠버네티스에서 웹 서버를 파드 두 개에 하나씩 띄웁니다. 두 파드에 접속할 주소 하나를 제공하는 게 Service입니다. 여기서는 파드 사이의 통신을 맡은 Cilium이 kube-proxy 없이 Service도 처리합니다.

실습에는 Cilium 1.20.6을 `kubeProxyReplacement=true`로 설치한 리눅스 클러스터를 씁니다. 일반 파드에도 소켓 로드밸런싱을 적용하고 별도 프록시는 두지 않습니다. 요청을 보낼 `client` 파드에는 패킷을 잡을 권한(`CAP_NET_RAW`)이 필요합니다. 내 PC에서는 `kubectl`로 실습용 파드와 Cilium 파드 안에서 명령을 실행할 수 있어야 합니다.

> [!WARNING]
> 파드가 돌아가는 컴퓨터를 노드라고 합니다. 아래 명령은 노드의 포트도 엽니다. 외부에서 접근할 수 없는 실습용 클러스터를 씁니다.

내 PC에서 `kubectl config get-contexts`로 별표가 붙은 클러스터와 네임스페이스를 확인합니다. 같은 PC에서 `kubectl get deploy,svc,pod`로 빈 실습용 네임스페이스인지 봅니다. 비어 있으면 내 PC에서 다음 명령을 실행합니다.

```bash
(
  set -e
  kubectl create deployment my-nginx --image=nginx:1.30.9 --replicas=2
  kubectl expose deployment my-nginx --type=NodePort --port=80
  kubectl run client --image=nicolaka/netshoot:v0.17 --restart=Never \
    --command -- sleep 1h
  kubectl rollout status deployment/my-nginx
  kubectl wait --for=condition=Ready pod/client --timeout=120s
)
```

내 PC에서 `kubectl get svc my-nginx`로 `CLUSTER-IP`를 확인합니다. 글의 IP는 문서용 주소이므로 실습할 때는 조회한 값을 씁니다.

노드마다 Cilium 에이전트가 하나씩 뜹니다. 내 PC에서 아래 두 명령을 실행해 `NODE` 열을 맞춰 봅니다. 뒤에 나오는 `"$POD"` 자리에는 **`client`와 같은 노드**에 있는 Cilium 파드 이름을 넣습니다.

```bash
kubectl get pod client -o wide
kubectl -n kube-system get pods -l k8s-app=cilium -o wide
```

내 PC에서 `kubectl exec`를 실행하면 `--` 뒤의 명령은 해당 파드 안에서 돌아갑니다. Cilium 공식 예제의 IP를 바꾸고 [1.20.6의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/service_list.go)에 맞췄습니다.

```console
$ kubectl -n kube-system exec "$POD" -- cilium-dbg service list
ID   Frontend                 Service Type   Backend
...
4    192.0.2.135:80/TCP       ClusterIP      1 => 198.51.100.107:80/TCP (active)
                                             2 => 198.51.100.149:80/TCP (active)
...
6    203.0.113.29:31940/TCP   NodePort       1 => 198.51.100.107:80/TCP (active)
                                             2 => 198.51.100.149:80/TCP (active)
...
```

`Frontend`에서 앞서 조회한 ClusterIP를 찾습니다. 클러스터 안에서 쓰는 Service 주소입니다. 이 예에서는 `ID`가 4인 줄입니다.

오른쪽 `Backend`는 실제로 요청을 받을 곳입니다. 여기서는 두 파드 모두 `active`라서 새 연결을 받을 후보입니다.

## 첫 패킷이 생기기 전에 고릅니다

앱은 네트워크로 데이터를 주고받으려고 소켓을 만듭니다. TCP 연결을 열 때는 `connect()`로 소켓과 목적지 주소를 커널에 알려 줍니다.

이때 커널이 Cilium의 eBPF 프로그램을 실행합니다. 프로그램은 백엔드를 골라 소켓의 목적지를 바꿉니다. 이렇게 연결을 열 때 어느 파드로 보낼지 정하는 방식을 소켓 로드밸런싱이라고 합니다.

```compare
title: 요청을 보낸 파드에서 첫 TCP 패킷을 잡으면
desc: 두 경우 모두 두 번째 웹 파드가 뽑힌 예입니다.
panels:
  - t: kube-proxy의 iptables 모드
    tone: gray
    steps:
      - connect() | 192.0.2.135:80
      - 첫 패킷의 목적지 | 192.0.2.135:80
      - 노드에서 주소 변환 | 198.51.100.149:80
  - t: 파드에서 소켓 로드밸런싱
    tone: blue
    steps:
      - connect() | 192.0.2.135:80
      - 소켓의 목적지 변경 | 198.51.100.149:80
      - 첫 패킷의 목적지 | 198.51.100.149:80
```

TCP 연결을 열려고 처음 보내는 패킷을 SYN이라고 합니다. 내 PC의 첫 번째 터미널에서 `client` 파드의 `eth0`으로 나가는 SYN을 하나 잡습니다. ClusterIP로만 걸러 내면 파드로 가는 패킷을 놓치므로 목적지 포트만 지정합니다.

```bash
kubectl exec client -- tcpdump -i eth0 -p -nn -t -c 1 \
  'tcp dst port 80 and tcp[tcpflags] & (tcp-syn|tcp-ack) == tcp-syn'
```

`listening on eth0`가 뜨면 내 PC의 두 번째 터미널에서 다음 명령을 실행합니다. `client` 파드 안에서 `curl`이 접속할 주소는 앞서 확인한 ClusterIP로 바꿉니다.

```bash
kubectl exec client -- curl --noproxy '*' -sS http://192.0.2.135:80/
```

첫 번째 터미널의 출력 예시입니다. [Cilium 공식 문서의 다른 예제](https://docs.cilium.io/en/v1.20/network/kubernetes/local-redirect-policy/)에서 노드가 캡처한 SYN 패킷의 앞부분만 가져왔습니다. IP 주소는 그림에 맞췄습니다.

```text
IP 198.51.100.55.60876 > 198.51.100.149.80: Flags [S], ...
```

`198.51.100.55`는 `client` 파드의 IP입니다. `Flags [S]`가 SYN 표시입니다. `>` 오른쪽의 마지막 `.80`은 포트입니다. 그 앞의 **`198.51.100.149`는 첫 표의 두 번째 백엔드**입니다. 첫 번째가 뽑히면 `198.51.100.107`이 보입니다.

같은 연결의 다음 패킷도 소켓에 적힌 파드 주소로 나갑니다. 패킷마다 목적지를 Service 주소에서 파드 주소로 바꿀 필요가 없습니다.

## 규칙을 몇 줄이나 읽어야 할까

[kube-proxy의 iptables 모드](/posts/cluster-ip/)에서는 커널이 첫 패킷의 목적지를 규칙과 차례로 대조합니다. 찾는 규칙이 맨 끝에 있다면 Service가 늘수록 읽을 줄도 늘어납니다.

Cilium 에이전트는 Service와 백엔드 목록인 EndpointSlice가 바뀌는지 지켜봅니다. 바뀐 내용은 커널 안의 [eBPF 맵](/posts/ebpf/)에 적습니다. Service 맵과 백엔드 맵은 해시 표입니다. Service를 찾을 때는 목적지 IP와 포트, TCP 같은 통신 규약을 키로 씁니다. 다른 Service를 하나씩 대조할 필요가 없습니다.

내 PC에서 앞과 같은 Cilium 파드를 지정해 커널에 적힌 내용을 봅니다. 첫 표의 ClusterIP와 ID를 [1.20.6의 맵 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/bpf_lb_list.go)에 맞춘 예시입니다.

```console
$ kubectl -n kube-system exec "$POD" -- cilium-dbg bpf lb list
SERVICE ADDRESS              BACKEND ADDRESS (REVNAT_ID) (SLOT)
...
192.0.2.135:80/TCP (0)       0.0.0.0:0 (4) (0) [ClusterIP, non-routable]
192.0.2.135:80/TCP (1)       198.51.100.107:80/TCP (4) (1)
192.0.2.135:80/TCP (2)       198.51.100.149:80/TCP (4) (2)
...
```

[출력 코드](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/helpers.go#L71-L87)는 Go 맵을 정렬하지 않고 읽습니다. 그래서 실제 출력에서는 이 세 줄이 떨어져 있거나 순서가 바뀔 수 있습니다.

파드는 두 개인데 줄은 세 개입니다. 왼쪽 주소 뒤에 붙은 `(0)`, `(1)`, `(2)`를 봅니다. 같은 주소로 여러 항목을 저장하려고 키에 슬롯(`SLOT`)이라는 자리 번호를 더했습니다.

**0번은 Service 자체를 적어 둔 자리입니다.** 오른쪽에 보이는 `0.0.0.0:0`으로 패킷을 보내지는 않습니다. `non-routable`은 클러스터 밖에서 이 ClusterIP로 직접 접속할 수 없다는 뜻입니다.

2번 슬롯 오른쪽 끝의 `(4) (2)`를 봅니다. 4는 원래 Service 주소를 찾을 때 쓰는 번호(`REVNAT_ID`)입니다. 첫 표의 ID와 같습니다. 2는 왼쪽의 슬롯 번호입니다.

## 두 후보 중 왜 2번이 뽑혔을까

이 예처럼 세션 고정이 없으면 Cilium은 TCP 연결을 여는 `connect()` 호출마다 난수를 하나 뽑습니다. 그 수를 0번 슬롯에 적힌 후보 수로 나눈 나머지에 1을 더합니다. 후보가 둘이면 난수가 짝수일 때는 1번, 홀수일 때는 2번입니다.

```flow
title: 새 TCP 연결에서 난수가 홀수일 때
desc: 세션 고정 없이 두 백엔드 중 하나를 고르는 예입니다.
steps:
  - t: Service 맵
    d: 0번에서 후보 수 2를 읽음
    next: 1 + 1 = 2
    tone: blue
  - t: Service 맵
    d: 2번에서 백엔드 ID를 읽음
    next: ID로 조회
  - t: 백엔드 맵
    d: "198.51.100.149:80"
    tone: green
```

표에는 파드 주소가 바로 보이지만 실제로 2번 슬롯에 든 값은 백엔드 ID입니다. `bpf lb list`가 두 맵을 읽어 한 줄에 보여 준 겁니다.

한편 `service list`에서 화살표 앞에 붙은 숫자는 출력 순서입니다. 두 표를 대조할 때는 **파드 IP와 포트**를 맞춰 봅니다.

Service에 `sessionAffinity: ClientIP`를 설정하면 같은 클라이언트의 새 연결도 같은 백엔드로 보냅니다. 이를 세션 고정이라고 합니다.

소켓에서 고를 때는 아직 패킷이 없어 출발지 IP를 쓸 수 없습니다. 대신 파드의 네트워크 공간을 구분하는 번호(네트워크 네임스페이스 쿠키)로 이전 선택을 찾습니다. 같은 Service와 포트에 남은 기록이 유효하고 백엔드가 남아 있으면 그 백엔드를 다시 씁니다. 그렇지 않으면 위 계산으로 새로 고릅니다.

## 소켓에서 주소를 바꾸는지 어떻게 알까

Service 목록만 봐서는 알 수 없습니다. Cilium 1.20.6의 Helm 설치 설정에서 `kubeProxyReplacement`의 기본값은 `false`입니다. 이때도 Cilium은 클러스터 안에서 ClusterIP로 가는 패킷을 처리합니다.

내 PC에서 같은 Cilium 파드의 상태를 자세히 봅니다. 공식 문서의 `kubeProxyReplacement=true` 예제를 [1.20.6의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/pkg/client/client.go#L692-L795)에 맞췄습니다.

```console
$ kubectl -n kube-system exec "$POD" -- cilium-dbg status --verbose
...
KubeProxyReplacement Details:
  Status:               True
  Socket LB:            Enabled
  ...
  Socket LB Coverage:   Full
  Devices:              eth0 203.0.113.29 (Direct Routing), ...
  ...
  Services:
  - ClusterIP:      Enabled
  - NodePort:       Enabled (Range: 30000-32767)
  ...
```

`Status`가 `True`이고 `Socket LB`가 `Enabled`입니다. 한 줄 더 봅니다. `Socket LB Coverage`가 `Full`이면 일반 파드에서도 소켓 로드밸런싱을 씁니다.

`socketLB.hostNamespaceOnly=true`로 설정하면 이 칸에 `Hostns-only`가 나옵니다. 노드의 네트워크를 직접 쓰는 프로세스에만 적용한다는 뜻입니다. 이때 일반 파드에서는 첫 패킷에 ClusterIP가 그대로 보입니다. 파드와 노드를 잇는 가상 랜카드에서 Cilium이 패킷을 보고 백엔드를 고릅니다.

## 클러스터 밖에서 접속하면 누가 고를까

처음 표에서 ID가 6인 줄을 다시 봅니다. 노드 주소 `203.0.113.29`의 31940번 포트로 접속해도 이 예에서는 같은 두 파드가 후보입니다. 이렇게 노드의 포트로 Service에 접속할 수 있게 하는 기능이 NodePort입니다.

클러스터 밖에서 접속하면 `connect()`는 외부 컴퓨터에서 실행됩니다. 노드의 Cilium은 이 호출을 볼 수 없습니다. 이번에는 노드에 도착한 패킷을 보고 백엔드를 고릅니다.

밖에서만 안 된다면 내 PC에서 `"$POD"`에 **요청을 받은 노드의 Cilium 파드** 이름을 넣고 다시 조회합니다. `status --verbose`의 `Devices`에 요청이 들어오는 랜카드가 있는지 봅니다. `service list`에는 접속한 노드 주소와 포트가 있어야 합니다.

특정 노드로 접속할 때만 실패하면 내 PC에서 `kubectl get svc my-nginx -o yaml`을 실행합니다. `externalTrafficPolicy`가 `Local`이면 외부 요청은 패킷을 받은 노드의 백엔드로만 갑니다. 그 노드에 웹 파드가 하나도 없다면 다른 노드에 둘 다 살아 있어도 요청을 보낼 곳이 없습니다. 자세한 동작은 [externalTrafficPolicy 글](/posts/external-traffic-policy/)에 있습니다.

실습이 끝나면 내 PC에서 만든 자원을 지웁니다. Service가 지워지면 노드에 열린 NodePort도 닫힙니다.

```bash
kubectl delete deployment/my-nginx service/my-nginx pod/client
```
