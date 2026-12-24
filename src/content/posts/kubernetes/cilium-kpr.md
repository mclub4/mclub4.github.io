---
title: "Cilium은 kube-proxy 없이 어떻게 Service를 처리할까"
description: "Service 주소로 접속해도 첫 패킷부터 목적지가 파드 주소일 수 있습니다. Cilium은 언제 주소를 바꿀까요?"
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Cilium은 노드마다 eBPF 맵에 Service 주소와 요청을 받을 파드 주소를 적어 둡니다."
  - "소켓 로드밸런싱을 쓰면 앱이 TCP 연결을 열려고 `connect()`를 부를 때 Cilium이 목적지를 파드 주소로 바꿉니다."
  - "첫 패킷부터 파드 주소로 나가므로 패킷마다 Service 주소를 파드 주소로 바꿀 필요가 없습니다."
tags: [Cilium, kube-proxy, eBPF, ClusterIP, 소켓 로드밸런싱, NodePort]
needs: [cluster-ip, ebpf]
next: [cilium-identity]
sources:
  - { t: "Cilium 공식 문서, kube-proxy 없이 Service를 처리하는 방법", u: "https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/" }
  - { t: "쿠버네티스 공식 문서, iptables 규칙과 외부 트래픽 정책", u: "https://kubernetes.io/docs/reference/networking/virtual-ips/" }
  - { t: "Cilium 1.20.6 소스, service list의 주소와 상태", u: "https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/service_list.go" }
  - { t: "Cilium 1.20.6 소스, bpf lb list의 슬롯과 백엔드 주소", u: "https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/bpf_lb_list.go" }
  - { t: "Cilium 1.20.6 소스, 소켓에서 백엔드를 고르고 목적지를 바꾸는 코드", u: "https://github.com/cilium/cilium/blob/v1.20.6/bpf/bpf_sock.c#L397-L461" }
---

웹 서버 두 대를 IP 주소 하나로 묶어 뒀습니다. 앱에서 그 주소로 접속하니 웹 페이지가 잘 열립니다. 그런데 앱이 보낸 데이터를 패킷 하나씩 살펴봐도 접속할 때 쓴 주소가 보이지 않습니다. 첫 패킷부터 목적지가 두 서버 중 한 대의 IP입니다.

## 접속할 때 쓴 주소는 어디에 있을까

쿠버네티스에서 웹 서버를 파드 두 개에 하나씩 띄웠습니다. 두 파드에 접속할 주소 하나를 제공하는 게 Service입니다. 여기서는 파드 사이의 통신을 맡은 Cilium이 kube-proxy 없이 Service도 처리합니다.

파드가 돌아가는 컴퓨터를 노드라고 합니다. 노드마다 Cilium 에이전트라는 프로그램이 하나씩 뜹니다. 에이전트에 Service 목록을 물어볼 때는 `cilium-dbg`를 씁니다. [Cilium 1.15에서](https://github.com/cilium/cilium/blob/v1.15.0/CHANGELOG.md#L161) 이 명령의 이름이 `cilium`에서 `cilium-dbg`로 바뀌었습니다.

`kubectl -n kube-system get pods -l k8s-app=cilium -o wide`로 Cilium 파드 목록을 봅니다. `NODE` 열에서 **요청을 보낸 파드가 있는 노드**를 찾습니다. 아래 명령의 `"$POD"` 자리에 그 줄의 Cilium 파드 이름을 넣습니다.

출력은 Cilium 공식 문서의 예제를 1.20.6 소스에 맞춰 적었습니다. IP는 문서용 주소로 바꿨습니다.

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

`ID`가 4인 줄부터 봅니다. 왼쪽 `Frontend`가 앱에서 접속할 때 쓴 주소입니다. 클러스터 안에서 쓰는 Service 주소라서 옆에 `ClusterIP`라고 적혀 있습니다.

오른쪽 `Backend`는 실제로 요청을 받을 곳입니다. 여기서는 두 파드 모두 `active`라서 새 연결을 받을 후보입니다. 첫 패킷의 목적지가 `198.51.100.149`였다면 두 번째 파드가 뽑힌 겁니다. 그런데 누가 언제 이 주소를 골랐을까요?

## 규칙을 몇 줄이나 읽어야 할까

[iptables 모드의 kube-proxy](/posts/cluster-ip/)는 노드마다 Service를 찾는 규칙을 적어 둡니다. 새 연결의 첫 패킷이 오면 커널은 위에서부터 목적지 IP와 포트가 맞는지 확인합니다. 찾는 규칙이 맨 끝에 있다면 Service가 늘수록 읽어야 할 줄도 늘어납니다.

Service를 찾아도 고를 게 하나 더 있습니다. 요청을 받을 파드의 IP와 포트 한 쌍을 엔드포인트라고 합니다. 웹 파드를 늘리면 엔드포인트 중 하나를 고르는 규칙도 길어집니다.

Cilium 에이전트도 Service와 엔드포인트 목록인 EndpointSlice가 바뀌는지 지켜봅니다. 바뀐 내용은 커널 안의 [eBPF 맵](/posts/ebpf/)에 적습니다. Service와 백엔드를 저장하는 맵은 해시 표입니다. 해시 표에서는 값을 찾을 때 쓰는 정보를 키라고 합니다.

가령 Service를 찾을 때는 목적지 IP와 포트, TCP 같은 통신 규약을 키로 씁니다. 다른 Service의 주소를 하나씩 대조할 필요가 없습니다.

같은 노드에서 이번에는 커널에 적힌 내용을 봅니다.

```console
$ kubectl -n kube-system exec "$POD" -- cilium-dbg bpf lb list
SERVICE ADDRESS             BACKEND ADDRESS (REVNAT_ID) (SLOT)
...
192.0.2.135:80/TCP (0)      0.0.0.0:0 (4) (0) [ClusterIP, non-routable]
192.0.2.135:80/TCP (1)      198.51.100.107:80/TCP (4) (1)
192.0.2.135:80/TCP (2)      198.51.100.149:80/TCP (4) (2)
...
```

파드는 두 개인데 줄은 세 개입니다. 왼쪽 주소 뒤에 붙은 `(0)`, `(1)`, `(2)`를 봅니다. 같은 주소로 여러 항목을 저장하려고 키에 슬롯(`SLOT`)이라는 자리 번호를 더했습니다.

**0번은 Service 자체를 적어 둔 자리입니다.** 오른쪽에 보이는 `0.0.0.0:0`으로 패킷을 보내지는 않습니다. `non-routable`은 클러스터 밖에서 이 ClusterIP로 직접 접속할 수 없다는 뜻입니다.

2번 슬롯의 오른쪽 끝을 보면 `(4) (2)`가 붙어 있습니다. 앞의 4는 원래 Service 주소를 다시 찾을 때 쓰는 번호(`REVNAT_ID`)입니다. `service list`에서 본 ID와 같습니다. 뒤의 2는 왼쪽의 슬롯 번호를 한 번 더 적은 겁니다.

커널이 2번 슬롯을 읽으면 파드 주소가 바로 나올까요?

```flow
title: 2번 슬롯에서 파드 주소를 찾기까지
steps:
  - t: Service 맵
    d: 0번에서 후보 수 2를 읽음
    next: 2번 선택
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

## 첫 패킷이 생기기 전에 고릅니다

앱은 네트워크로 데이터를 주고받으려고 소켓을 만듭니다. TCP 연결을 열 때 앱은 `connect()`를 호출하면서 어느 소켓을 어느 주소에 연결할지 커널에 알려 줍니다.

이때 커널이 Cilium의 eBPF 프로그램을 실행합니다. 프로그램은 방금 본 맵에서 백엔드를 골라 소켓의 목적지를 바꿉니다. 이렇게 연결을 열 때 어느 파드로 보낼지 정하는 방식을 소켓 로드밸런싱이라고 합니다.

```compare
title: 요청을 보낸 파드에서 첫 패킷을 잡으면
panels:
  - t: kube-proxy의 iptables 모드
    tone: gray
    steps:
      - connect() | 192.0.2.135:80
      - 첫 패킷의 목적지 | 192.0.2.135:80
      - 노드에서 주소 변환 | 198.51.100.149:80
  - t: Cilium의 소켓 로드밸런싱
    tone: blue
    steps:
      - connect() | 192.0.2.135:80
      - 소켓의 목적지 변경 | 198.51.100.149:80
      - 첫 패킷의 목적지 | 198.51.100.149:80
```

다음 패킷도 소켓에 적힌 파드 주소로 나갑니다. 패킷마다 목적지를 Service 주소에서 파드 주소로 바꿀 필요가 없습니다.

그래서 요청을 보낸 파드에서 `tcpdump`로 패킷을 볼 때 ClusterIP만 찾으면 요청을 놓칩니다. 이 예라면 목적지가 `198.51.100.107`이나 `198.51.100.149`인 패킷을 찾습니다.

## 소켓에서 주소를 바꾸는지 어떻게 알까

Helm은 쿠버네티스에 프로그램을 설치하는 도구입니다. Cilium의 Helm 설정에서 `kubeProxyReplacement`는 Cilium이 kube-proxy를 대신할지 정합니다. Cilium 1.20.6에서 기본값은 `false`입니다.

기본 설정에서도 Cilium은 클러스터 안에서 ClusterIP로 가는 패킷을 처리합니다. 그래서 Service 목록만 봐서는 Cilium이 kube-proxy를 대신하는지 알 수 없습니다.

`kubeProxyReplacement=true`로 설치한 노드에서 [상세 상태](https://github.com/cilium/cilium/blob/v1.20.6/pkg/client/client.go#L692-L796)를 봅니다.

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
  - ClusterIP:          Enabled
  - NodePort:           Enabled (Range: 30000-32767)
  ...
  - HostPort:           Enabled
...
```

`Status`가 `True`이고 `Socket LB`가 `Enabled`입니다. 한 줄 더 봅니다. `Socket LB Coverage`가 `Full`이면 일반 파드에서도 소켓 로드밸런싱을 씁니다.

`socketLB.hostNamespaceOnly=true`로 설정하면 이 칸에 `Hostns-only`가 나옵니다. 노드의 네트워크를 직접 쓰는 프로세스에만 적용한다는 뜻입니다. 이때 일반 파드에서는 첫 패킷에 ClusterIP가 그대로 보입니다. 파드와 노드를 잇는 가상 랜카드에서 Cilium이 패킷을 보고 백엔드를 고릅니다.

## 클러스터 밖에서 접속하면 누가 고를까

처음 표에서 ID가 6인 줄을 다시 봅니다. 노드 주소 `203.0.113.29`의 31940번 포트로 접속해도 같은 두 파드가 후보입니다. 이렇게 노드의 포트로 Service에 접속할 수 있게 하는 기능이 NodePort입니다.

클러스터 밖에서 접속하면 `connect()`는 외부 컴퓨터에서 실행됩니다. 노드의 Cilium은 이 호출을 볼 수 없습니다. 이번에는 노드에 도착한 패킷을 보고 백엔드를 고릅니다.

안에서는 되는데 밖에서만 안 된다면 그 노드의 `Devices`에 요청이 들어오는 랜카드가 있는지 봅니다. `service list`에도 접속한 노드 주소와 포트가 있는지 확인합니다. 파드 안에서 노드 주소로 접속하면 소켓에서 먼저 주소가 바뀔 수 있습니다. 외부 경로를 시험할 때는 클러스터 밖에서 같은 주소로 접속합니다.

특정 노드로 접속할 때만 실패하면 Service의 `externalTrafficPolicy`도 살펴봅니다. 값이 `Local`이면 외부 요청은 패킷을 받은 노드의 백엔드로만 갑니다. 그 노드에 웹 파드가 하나도 없다면 다른 노드에 둘 다 살아 있어도 요청을 보낼 곳이 없습니다.

> [!WARNING]
> 파드 설정의 `hostPort`는 그 파드가 뜬 노드의 포트를 해당 파드에 연결합니다. `kubeProxyReplacement=true`이면 Cilium이 이 기능도 켭니다. `hostPort`를 정할 때는 위의 `NodePort` 줄에 나온 포트 범위를 피합니다.
