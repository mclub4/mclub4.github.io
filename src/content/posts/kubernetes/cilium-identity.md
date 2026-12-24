---
title: "파드 IP가 바뀌어도 왜 접속이 허용될까"
description: "Cilium이 파드의 라벨을 번호로 바꾸고, 그 번호로 접속을 허용할지 정하는 과정을 따라갑니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Cilium은 보안 정책에 쓰는 라벨 묶음마다 identity라는 번호를 붙입니다. 이 라벨들이 같으면 IP가 달라도 같은 번호를 씁니다."
  - "라벨로 접속을 허용하면 Cilium이 조건에 맞는 번호를 미리 찾습니다. 새 연결을 받을 때는 보낸 쪽의 identity를 이 번호들과 대조합니다."
tags: [Cilium, identity, NetworkPolicy, CiliumNetworkPolicy, ipcache, 기본 거부]
needs: [cilium-kpr]
next: [hubble-drops]
sources:
  - { t: "Cilium 공식 문서, 엔드포인트와 identity를 정하는 라벨", u: "https://docs.cilium.io/en/stable/gettingstarted/terminology/#identity" }
  - { t: "Cilium 공식 실습, 파드 목록과 착륙 요청을 받는 정책", u: "https://docs.cilium.io/en/stable/gettingstarted/demo/" }
  - { t: "Cilium 공식 문서, 터널로 출발지 identity를 전달하는 방법", u: "https://docs.cilium.io/en/stable/network/concepts/routing/" }
  - { t: "Cilium 공식 문서, 연결을 허용하는 방향과 응답 패킷", u: "https://docs.cilium.io/en/stable/security/network/policyenforcement/" }
  - { t: "Cilium 공식 문서, 정책 적용 모드와 방향별 기본 거부", u: "https://docs.cilium.io/en/stable/security/policy/intro/" }
---

웹 서버에 접속할 수 있는 앱을 정해 뒀습니다. 앱을 새로 배포했더니 어제와 다른 IP에서 요청이 옵니다. 새 IP를 허용해 준 적이 없는데도 접속이 됩니다. 서버 쪽에서는 어떻게 같은 앱인 줄 알았을까요?

## IP는 다른데 같은 번호가 보입니다

쿠버네티스에서 앱을 띄우는 단위를 파드라고 합니다. 파드를 새로 만들면 IP가 달라질 수 있습니다. 파드 사이의 통신을 맡은 Cilium에서 파드 목록을 꺼내 봅니다.

Cilium 공식 실습에는 우주선의 착륙 신청을 받는 웹 서버가 나옵니다. 서버 파드가 둘이고 신청을 보내는 파드도 둘입니다. 네 파드가 모두 한 컴퓨터에서 돌아갑니다. 이 컴퓨터를 노드라고 합니다.

[이 노드의 Cilium 파드를 찾아](/posts/cilium-kpr/) 이름을 `"$POD"` 자리에 넣습니다. 공식 실습에서 네트워크 정책을 적용한 뒤의 출력입니다. 필요한 부분만 남기고 IP는 문서용 주소로 바꿨습니다.

```console
$ kubectl -n kube-system exec "$POD" -- cilium-dbg endpoint list
ENDPOINT   POLICY (ingress)   POLICY (egress)   IDENTITY   ...   IPv4           ...
           ENFORCEMENT        ENFORCEMENT
232        Enabled            Disabled          16530      ...   192.0.2.147    ...
...
1673       Disabled           Disabled          31028      ...   192.0.2.112    ...
...
2843       Enabled            Disabled          16530      ...   192.0.2.89     ...
...
3184       Disabled           Disabled          22654      ...   192.0.2.30     ...
...
```

Cilium은 파드마다 통신을 관리할 항목을 하나씩 만듭니다. 이 항목을 엔드포인트라고 합니다. `endpoint list`에는 이 노드에서 관리하는 엔드포인트만 나옵니다.

맨 왼쪽 `ENDPOINT`는 이 노드 안에서 엔드포인트를 구분하는 번호입니다. 232와 2843이 웹 서버입니다. 두 줄을 오른쪽으로 따라가면 **`IDENTITY`는 둘 다 16530입니다.** 이 번호로 무엇을 구분할까요?

## 16530을 찾아보면 라벨이 다섯 줄입니다

파드에는 `org=empire`처럼 이름과 값을 짝지어 붙일 수 있습니다. 이 한 쌍을 라벨이라고 합니다. 여기서 `org`는 소속입니다.

앞에서 본 `IDENTITY`가 이번에는 맨 왼쪽 `ID`에 나옵니다. 실습의 번호와 라벨을 [Cilium 1.20.6의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/identity_get.go#L22-L43)에 맞춰 적었습니다.

```console
$ kubectl -n kube-system exec "$POD" -- cilium-dbg identity list
ID      LABELS
...
16530   k8s:class=deathstar
        k8s:io.cilium.k8s.policy.cluster=default
        k8s:io.cilium.k8s.policy.serviceaccount=default
        k8s:io.kubernetes.pod.namespace=default
        k8s:org=empire
...
22654   k8s:class=xwing
        ...
        k8s:org=alliance
...
31028   k8s:class=tiefighter
        ...
        k8s:org=empire
...
```

`ID` 칸이 비어 있으면 위에서 마지막으로 본 번호에 딸린 라벨입니다. `k8s:`는 쿠버네티스에서 가져왔다는 표시입니다. 16530 옆의 첫 줄부터 `org=empire`까지 다섯 줄이 한 묶음입니다.

Cilium은 파드에 붙은 라벨 중에서 보안 정책에 쓸 라벨을 추립니다. 그 묶음마다 붙이는 번호가 identity입니다. **라벨 묶음 전체가 같으면 번호도 같습니다.** 다른 노드에 웹 서버를 하나 더 띄워도 이 다섯 줄이 같으면 16530을 씁니다.

웹 서버와 우주선 `tiefighter`는 둘 다 `org=empire`인데 번호가 다릅니다. 첫 줄의 `class` 값이 한쪽은 `deathstar`, 다른 쪽은 `tiefighter`입니다. 그럼 소속이 같은 파드를 모두 허용하려면 번호를 몇 개나 적어야 할까요?

## 라벨 하나로 여러 번호를 허용합니다

정책에 identity를 직접 적을 필요는 없습니다. 실습에서는 라벨로 웹 서버를 고르고, 그 서버의 TCP 80번 포트에 접속할 상대도 라벨로 고릅니다. 여기서는 네 파드가 모두 같은 네임스페이스에 있습니다. 네임스페이스는 쿠버네티스에서 파드 같은 자원을 나눠 관리하는 단위입니다.

| 정책에서 고르는 대상 | 라벨 조건 |
| --- | --- |
| 접속을 받을 서버(`endpointSelector`) | `org=empire`이면서 `class=deathstar` |
| 접속을 허용할 상대(`fromEndpoints`) | `org=empire` |

앞의 `identity list`에서 `org=empire`를 찾아보면 16530과 31028이 나옵니다. 노드마다 돌아가는 Cilium 에이전트가 이렇게 조건에 맞는 번호를 미리 찾습니다. 그리고 서버의 [정책 표](https://github.com/cilium/cilium/blob/v1.20.6/pkg/policy/l4.go#L748-L817)에 두 번호와 함께 TCP 80번 포트를 적어 둡니다.

새 연결의 첫 패킷이 오면 커널에서 돌아가는 eBPF 프로그램이 이 표를 봅니다. 보낸 쪽의 identity와 통신 규약, 목적지 포트가 모두 맞으면 연결을 허용합니다.

```seq
title: 웹 서버 232의 TCP 80번 포트에 접속하면
desc: 화살표에 적힌 숫자는 접속을 시도한 쪽의 identity입니다.
actors: [tiefighter, xwing, 서버 2843, 서버 232]
msgs:
  - { from: tiefighter, to: 서버 232, t: "31028", d: empire, tone: green }
  - { from: xwing, to: 서버 232, t: "22654", d: alliance, lost: true, tone: red }
  - { from: 서버 2843, to: 서버 232, t: "16530", d: empire, tone: green }
```

마지막 줄을 봅니다. **웹 서버끼리도 접속할 수 있습니다.** 보낸 쪽을 고를 때는 소속만 봤으니 웹 서버도 조건에 맞습니다. `tiefighter`만 허용하려면 `fromEndpoints`에서 소속과 기종을 함께 고릅니다. `org: empire` 바로 아래에 같은 들여쓰기로 `class: tiefighter`를 적습니다.

이제 새 `tiefighter` 파드를 먼저 띄우고 기존 파드를 내립니다. 두 파드의 IP는 달라도 라벨 묶음이 같으니 둘 다 31028입니다. 서버의 정책 표에는 이미 31028이 있습니다.

새 파드에 라벨이 하나 더 붙어 identity까지 바뀌면 어떨까요? 소속과 기종이 여전히 조건에 맞으면 에이전트가 새 번호를 정책 표에 추가합니다. 운영자가 적어 둔 라벨 조건은 두 경우 모두 그대로입니다.

## 패킷을 받은 쪽은 31028을 어떻게 알까

패킷 앞부분에 주소 같은 정보를 적어 둔 곳이 헤더입니다. 파드가 보낸 IP 헤더에는 출발지 주소가 있지만 identity를 적는 칸은 없습니다. 두 파드가 같은 노드에 있으면 Cilium은 패킷이 어느 엔드포인트에서 나왔는지 압니다. 이때는 커널 안에서 패킷과 함께 [출발지 번호를 넘겨줍니다](https://github.com/cilium/cilium/blob/v1.20.6/bpf/lib/local_delivery.h#L115-L135).

웹 서버가 다른 노드에 있으면 커널도 다릅니다. 두 노드 사이에 VXLAN 같은 터널을 쓰면 원래 패킷 바깥에 헤더를 덧붙입니다. Cilium은 이 [터널 헤더에 출발지 번호를 싣습니다](https://github.com/cilium/cilium/blob/v1.20.6/bpf/bpf_overlay.c#L537-L555).

터널 없이 직접 보내면 받는 노드가 출발지 IP로 번호를 찾습니다. 이때 쓰는 표가 `ipcache`입니다. 여기에는 파드 IP와 identity가 짝지어 들어 있습니다.

```compare
title: 처음 표의 192.0.2.112에서 다른 노드로 보낸 패킷
panels:
  - t: 터널로 보낼 때
    tone: blue
    steps:
      - 보내는 노드 | 바깥쪽 터널 헤더에 31028 기록
      - 받는 노드 | 터널 헤더에서 31028을 읽음
      - 서버의 정책 표 | 31028로 조회
  - t: 직접 보낼 때
    tone: green
    steps:
      - 보내는 노드 | 출발지 IP는 192.0.2.112
      - 받는 노드 | ipcache에서 192.0.2.112 조회
      - 서버의 정책 표 | 31028로 조회
```

터널을 쓰지 않는 환경에서 새 파드만 접속에 실패한다면 두 노드의 표를 맞춰 봅니다. 보낸 노드의 `endpoint list`에서 새 파드의 IP와 identity를 찾습니다. 받는 노드의 Cilium 파드에서는 [`cilium-dbg bpf ipcache list`](https://docs.cilium.io/en/stable/cmdref/cilium-dbg_bpf_ipcache_list/)를 실행합니다. 같은 IP 옆에 같은 번호가 있는지 봅니다.

## 허용 규칙을 하나 넣었는데 왜 다른 접속이 막힐까

처음 표에서 서버 두 줄만 `POLICY (ingress)`가 `Enabled`입니다. `ingress`는 파드로 들어오는 방향이고 `egress`는 파드에서 나가는 방향입니다.

Cilium의 기본 설정에서는 정책이 없는 파드끼리 자유롭게 접속할 수 있습니다. 서버로 들어오는 연결에 처음 정책을 걸면 그때부터는 규칙에 맞는 연결만 받습니다. 이를 **기본 거부**라고 합니다. 실습에서는 소속이 `empire`인 파드만 서버의 TCP 80번 포트에 접속할 수 있습니다. 그래서 `xwing`을 따로 지목하지 않아도 접속이 막힙니다.

서버의 `egress`는 여전히 `Disabled`입니다. 기본 거부는 방향마다 따로 적용합니다. 이 서버가 새로 여는 연결에는 아직 나가는 쪽 제한이 없습니다. 나중에 나가는 쪽에도 정책을 걸면 착륙 신청에 답을 보낼 수 있을까요? 이미 허용한 연결의 응답은 따로 규칙을 적지 않아도 통과합니다.

## 같은 포트에서 착륙 신청만 받으려면

쿠버네티스 표준인 [`NetworkPolicy`](https://kubernetes.io/docs/concepts/services-networking/network-policies/)로도 라벨과 포트를 골라 접속을 제한할 수 있습니다. 실습에서 쓴 `CiliumNetworkPolicy`에는 HTTP 요청 내용까지 조건으로 적을 수 있습니다. 이를 응용 계층(L7) 정책이라고 합니다. 가령 80번 포트에서 착륙 신청인 `POST /v1/request-landing`만 허용할 수 있습니다. 요청을 중간에서 전달하는 Envoy라는 프로그램이 메서드(`POST`)와 경로를 확인합니다.

> [!WARNING]
> 같은 상대에게 80번 포트를 통째로 열어 둔 채로 [HTTP 규칙](https://docs.cilium.io/en/stable/security/policy/layer7/)을 하나 더 넣어도 다른 경로가 막히지 않습니다. 허용 규칙이 여러 개면 어느 하나에만 맞아도 통과합니다. 착륙 신청만 받으려면 기존 80번 포트 규칙에 HTTP 조건을 넣습니다.
