---
title: "파드 IP가 바뀌어도 왜 접속이 허용될까"
description: "Cilium이 파드의 라벨을 번호로 바꾸고, 그 번호로 접속을 허용할지 정하는 과정을 따라갑니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Cilium은 기본적으로 제외 규칙에 걸리지 않는 라벨을 묶어 번호(identity)를 붙입니다."
  - "같은 클러스터에서 이 묶음이 같으면 IP가 다른 파드도 같은 번호를 씁니다."
  - "번호가 달라져도 새 파드가 수신 정책의 라벨 조건에 맞으면 Cilium이 그 번호를 해당 포트의 허용 목록에 추가합니다."
tags: [Cilium, identity, 라벨, CiliumNetworkPolicy, ipcache, 기본 거부]
needs: [policy-match]
next: [hubble-drops, cilium-host-firewall]
sources:
  - { t: "Cilium 공식 실습, 파드 목록과 착륙 요청을 받는 정책", u: "https://docs.cilium.io/en/v1.20/gettingstarted/demo/" }
  - { t: "Cilium 공식 문서, identity를 정할 때 제외하는 라벨", u: "https://docs.cilium.io/en/v1.20/operations/performance/scalability/identity-relevant-labels/" }
  - { t: "Cilium 1.20.6 소스, bpf policy get의 출력 형식", u: "https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/bpf_policy_get.go" }
  - { t: "Cilium 공식 문서, 터널로 출발지 identity를 전달하는 방법", u: "https://docs.cilium.io/en/v1.20/network/concepts/routing/" }
  - { t: "Cilium 공식 문서, 정책 적용 모드와 방향별 기본 거부", u: "https://docs.cilium.io/en/v1.20/security/policy/intro/" }
---

웹 서버에 접속할 수 있는 앱을 정해 뒀습니다. 앱을 새로 배포했더니 어제와 다른 IP에서 요청이 옵니다. 새 IP를 허용해 준 적이 없는데도 접속이 됩니다. 서버 쪽에서는 어떻게 같은 앱인 줄 알았을까요?

## IP는 다른데 같은 번호가 보입니다

쿠버네티스에서 앱을 띄우는 단위를 파드라고 합니다. 파드를 새로 만들면 IP가 달라질 수 있습니다. 파드 사이의 통신을 맡은 Cilium에서 파드 목록을 꺼내 봅니다.

[Cilium 공식 실습](https://docs.cilium.io/en/v1.20/gettingstarted/demo/)에는 우주선의 착륙 신청을 받는 웹 서버가 나옵니다. 서버 파드가 둘이고 신청을 보내는 파드도 둘입니다. 네 파드가 모두 한 컴퓨터에서 돌아갑니다. 이 컴퓨터를 노드라고 합니다.

따라 할 때는 노드가 하나인 빈 실습 클러스터에 [Cilium 1.20.6을 기본 설정으로 설치](https://docs.cilium.io/en/v1.20/gettingstarted/k8s-install-default/)합니다. 내 PC에서 [`kubectl`](https://kubernetes.io/docs/tasks/tools/)이 실습 클러스터를 가리키는지 확인하고 파드와 정책을 봅니다.

```bash
kubectl config current-context
kubectl -n kube-system get pods -l k8s-app=cilium
kubectl -n default get pods,networkpolicy,ciliumnetworkpolicy
```

Cilium 파드가 준비됐고 `default`에 파드와 정책이 없을 때만 진행합니다. `default`는 파드 같은 자원을 나눠 관리하는 네임스페이스 이름입니다. 내 PC에서 공식 실습의 [앱](https://raw.githubusercontent.com/cilium/cilium/v1.20.6/examples/minikube/http-sw-app.yaml)과 [수신 정책](https://raw.githubusercontent.com/cilium/cilium/v1.20.6/examples/minikube/sw_l3_l4_policy.yaml)을 만듭니다.

```bash
base=https://raw.githubusercontent.com/cilium/cilium/v1.20.6/examples/minikube
kubectl -n default create -f "$base/http-sw-app.yaml"
kubectl -n default create -f "$base/sw_l3_l4_policy.yaml"
kubectl -n default get pods -o wide
```

`READY` 열에서 네 파드가 모두 준비됐는지 봅니다. 내 PC에서 `kubectl exec`로 Cilium 파드 안의 `cilium-dbg`를 실행합니다. 공식 실습에서 정책을 적용한 뒤의 출력을 줄이고 IP는 문서용 주소로 바꿨습니다.

```console
$ kubectl -n kube-system exec ds/cilium -- cilium-dbg endpoint list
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

Cilium은 파드마다 통신을 관리할 항목을 만듭니다. 이 항목을 엔드포인트라고 합니다. `endpoint list`에는 이 노드의 엔드포인트만 나옵니다. 맨 왼쪽 `ENDPOINT`는 노드 안에서 각 항목을 구분하는 번호입니다.

실습마다 IP와 번호가 달라질 수 있습니다. 앞서 본 `get pods -o wide`와 IP를 대조하면 각 줄의 파드 이름을 알 수 있습니다.

| 파드 이름(서버는 뒷부분 생략) | IP | ENDPOINT | IDENTITY |
| --- | --- | --- | --- |
| `deathstar-…` | 192.0.2.147 | 232 | 16530 |
| `deathstar-…` | 192.0.2.89 | 2843 | 16530 |
| `tiefighter` | 192.0.2.112 | 1673 | 31028 |
| `xwing` | 192.0.2.30 | 3184 | 22654 |

웹 서버 두 줄을 오른쪽으로 따라가면 **`IDENTITY`는 둘 다 16530입니다.**

## 16530은 어떤 라벨 묶음일까

파드에는 `org=empire`처럼 이름과 값을 짝지어 붙일 수 있습니다. 이 한 쌍을 라벨이라고 합니다. 여기서 `org`는 소속입니다.

내 PC에서 같은 Cilium 파드에 명령을 내려 번호별로 라벨을 확인합니다. 공식 실습에 나온 번호와 라벨에 1.20.6 앱 파일의 `app.kubernetes.io/name` 라벨을 더해 [Cilium 1.20.6의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/identity_get.go#L24-L47)에 맞춰 적었습니다.

```console
$ kubectl -n kube-system exec ds/cilium -- cilium-dbg identity list
ID      LABELS
...
16530   k8s:app.kubernetes.io/name=deathstar
        k8s:class=deathstar
        k8s:io.cilium.k8s.policy.cluster=default
        k8s:io.cilium.k8s.policy.serviceaccount=default
        k8s:io.kubernetes.pod.namespace=default
        k8s:org=empire
...
22654   k8s:app.kubernetes.io/name=xwing
        k8s:class=xwing
        ...
        k8s:org=alliance
...
31028   k8s:app.kubernetes.io/name=tiefighter
        k8s:class=tiefighter
        ...
        k8s:org=empire
...
```

`ID` 칸이 비어 있으면 위에서 마지막으로 본 번호에 딸린 라벨입니다. `k8s:`는 쿠버네티스에서 가져왔다는 표시입니다. 16530 옆의 첫 줄부터 여섯 줄이 한 묶음입니다. Cilium은 [라벨을 이름순으로 정렬해](https://github.com/cilium/cilium/blob/v1.20.6/pkg/labels/labels.go#L293-L311) 보여 주므로 `app.kubernetes.io/name`이 맨 위에 옵니다.

Cilium은 기본적으로 `pod-template-hash`처럼 제외 규칙에 걸리는 라벨을 뺍니다. 나머지는 지금 정책에 쓰지 않는 라벨까지 넣어 묶습니다. 이 묶음마다 붙이는 번호가 [identity](https://docs.cilium.io/en/v1.20/gettingstarted/terminology/#identity)입니다. **같은 클러스터에서 라벨 묶음 전체가 같으면 노드가 달라도 번호가 같습니다.**

웹 서버와 우주선 `tiefighter`는 둘 다 `org=empire`인데 번호가 다릅니다. `class` 값이 한쪽은 `deathstar`, 다른 쪽은 `tiefighter`입니다.

## 라벨 하나로 여러 번호를 허용합니다

정책에 identity를 직접 적을 필요는 없습니다. 앞에서 `default`에 만든 정책입니다. 설명만 뺐습니다.

```yaml
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata:
  name: rule1
spec:
  endpointSelector:
    matchLabels:
      org: empire
      class: deathstar
  ingress:
  - fromEndpoints:
    - matchLabels:
        org: empire
    toPorts:
    - ports:
      - port: "80"
        protocol: TCP
```

`endpointSelector`는 소속과 기종을 함께 보고 웹 서버를 고릅니다. `fromEndpoints`는 접속할 상대를 고릅니다. 여기서는 [같은 네임스페이스](https://docs.cilium.io/en/v1.20/security/policy/kubernetes/) 안에서 `org=empire`만 봅니다.

앞의 네 파드 중 이 조건에 맞는 번호는 16530과 31028입니다. 각 노드의 Cilium 에이전트는 이 두 번호를 미리 찾아 서버의 [정책 표](https://github.com/cilium/cilium/blob/v1.20.6/pkg/policy/l4.go#L728-L853)에 TCP 80번 포트와 함께 기록합니다.

내 PC에서 같은 Cilium 파드에 서버의 정책 표를 요청합니다. 232 대신 앞서 확인한 웹 서버 중 하나의 `ENDPOINT` 값을 넣습니다. 아래는 공식 실습의 번호와 정책을 [1.20.6 소스의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/bpf_policy_get.go#L175-L210)에 맞춘 예시입니다.

```console
$ kubectl -n kube-system exec ds/cilium -- cilium-dbg bpf policy get 232 --numeric
POLICY   DIRECTION   IDENTITY   PORT/PROTO   ...
...
Allow    Ingress     16530      80/TCP       ...
Allow    Ingress     31028      80/TCP       ...
...
```

`--numeric`을 붙이면 라벨 대신 번호가 나옵니다. 조회할 때 쓴 232는 받는 서버의 엔드포인트 번호입니다. **`Ingress` 줄의 `IDENTITY`는 보낸 쪽의 번호입니다.**

새 연결의 첫 패킷이 오면 커널에서 돌아가는 eBPF 프로그램이 이 표를 봅니다. 보낸 쪽의 identity와 통신 규약, 목적지 포트가 모두 맞으면 연결을 허용합니다.

```seq
title: 소속만 보고 서버 232의 TCP 80번 포트를 열면
desc: 모두 default에 있는 파드입니다. 화살표의 숫자는 보낸 쪽의 identity입니다.
actors: [tiefighter, xwing, 서버 2843, 서버 232]
msgs:
  - { from: tiefighter, to: 서버 232, t: "31028", d: empire, tone: green }
  - { from: xwing, to: 서버 232, t: "22654", d: alliance, lost: true, tone: red }
  - { from: 서버 2843, to: 서버 232, t: "16530", d: empire, tone: green }
```

마지막 줄을 봅니다. **웹 서버끼리도 접속할 수 있습니다.** 보낸 쪽을 고를 때는 소속만 봤으니 웹 서버도 조건에 맞습니다.

## 기종까지 고르면 어느 줄이 사라질까

`tiefighter`만 허용하려면 `fromEndpoints` 아래의 `matchLabels`에 기종을 더합니다. 내 PC에서 실습 정책을 먼저 확인합니다.

```bash
kubectl -n default get ciliumnetworkpolicy rule1 -o yaml
```

`endpointSelector`의 `class: deathstar`는 그대로 둡니다. 위 정책과 조건이 같을 때만 내 PC에서 수신 규칙을 바꿉니다.

```bash
kubectl -n default patch ciliumnetworkpolicy rule1 --type=json -p='[
  {"op":"test","path":"/spec/ingress/0/fromEndpoints/0/matchLabels",
   "value":{"org":"empire"}},
  {"op":"add","path":"/spec/ingress/0/fromEndpoints/0/matchLabels/class",
   "value":"tiefighter"}
]'
```

내 PC에서 앞서 쓴 엔드포인트 번호로 같은 서버의 정책 표를 다시 봅니다. 기종을 조건에 추가한 뒤의 출력 예시입니다. [Cilium 1.20.6 소스의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/cilium-dbg/cmd/bpf_policy_get.go#L175-L210)을 따랐습니다.

```console
$ kubectl -n kube-system exec ds/cilium -- cilium-dbg bpf policy get 232 --numeric
POLICY   DIRECTION   IDENTITY   PORT/PROTO   ...
...
Allow    Ingress     31028      80/TCP       ...
...
```

정책이 반영되면 `80/TCP`를 허용한 두 줄 중 서버의 16530은 사라집니다. 우주선의 31028만 남습니다.

이제 같은 기종의 파드를 하나 더 띄운다고 해 봅니다. 두 파드의 IP는 달라도 라벨 묶음이 같으면 둘 다 31028입니다. 서버의 정책 표에는 이미 31028이 있습니다.

새 파드에만 `env=prod`가 더 붙으면 기본 설정에서는 번호가 달라집니다. 정책에 없는 라벨도 identity를 정할 때 쓰기 때문입니다. 새 파드도 `default`에 있고 소속과 기종은 그대로입니다. 그래서 에이전트가 새 번호도 정책 표에 추가합니다. 두 경우 모두 정책을 다시 쓸 필요가 없습니다.

## 패킷을 받은 쪽은 31028을 어떻게 알까

패킷 앞부분에 주소 같은 정보를 적어 둔 곳이 헤더입니다. 파드가 보낸 IP 헤더에는 출발지 주소가 있지만 identity를 적는 칸은 없습니다. 두 파드가 같은 노드에 있으면 Cilium은 패킷이 어느 엔드포인트에서 나왔는지 압니다. 이때는 커널 안에서 패킷과 함께 [출발지 번호를 넘겨줍니다](https://github.com/cilium/cilium/blob/v1.20.6/bpf/lib/local_delivery.h#L115-L135).

웹 서버가 다른 노드에 있으면 커널도 다릅니다. 두 노드 사이에 VXLAN 같은 터널을 쓰면 원래 패킷 바깥에 헤더를 덧붙입니다. Cilium은 이 [터널 헤더에 출발지 번호를 싣습니다](https://github.com/cilium/cilium/blob/v1.20.6/bpf/lib/overloadable_skb.h#L176-L211).

터널 없이 파드 IP를 출발지 주소로 그대로 쓰는 경우도 있습니다. 이때 패킷을 받은 노드는 `ipcache`라는 표에서 [출발지 IP로 번호를 찾습니다](https://github.com/cilium/cilium/blob/v1.20.6/bpf/bpf_lxc.c#L2435-L2456). 여기에는 파드 IP와 identity가 짝지어 들어 있습니다.

```compare
title: 192.0.2.112에서 다른 노드의 서버로 보낸 패킷
desc: 출발지 IP가 그대로일 때 보낸 쪽의 identity를 찾는 과정입니다.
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

여러 노드 사이에서 터널 없이 직접 보낼 때 새 파드만 접속에 실패한다면 두 표를 맞춰 봅니다. 내 PC에서 `kubectl get pod <파드> -o wide`로 두 파드의 노드를 보고, `kubectl -n kube-system get pods -l k8s-app=cilium -o wide`로 그 노드의 Cilium 파드 이름을 찾습니다. `"$SRC"` 자리에는 보내는 노드의 Cilium 파드 이름을 넣습니다. `"$DST"` 자리에는 받는 노드의 Cilium 파드 이름을 넣습니다. 내 PC에서 두 파드에 차례로 목록을 요청합니다.

```bash
kubectl -n kube-system exec "$SRC" -- cilium-dbg endpoint list
kubectl -n kube-system exec "$DST" -- cilium-dbg bpf ipcache list
```

첫 목록에서 새 파드의 IP와 identity를 찾습니다. 둘째 목록에서도 같은 IP 옆에 같은 번호가 있는지 봅니다.

## 허용 규칙을 하나 넣었는데 왜 다른 접속이 막힐까

처음 정책을 적용한 직후의 `endpoint list`로 돌아갑니다. 서버 두 줄만 `POLICY (ingress)`가 `Enabled`입니다. `ingress`는 파드로 들어오는 방향이고 `egress`는 파드에서 나가는 방향입니다.

Cilium의 기본 설정에서는 정책이 없는 파드끼리 자유롭게 접속할 수 있습니다. 이 실습처럼 서버에 처음 수신 규칙을 적용하면 그때부터는 규칙에 맞는 연결만 받습니다. 이를 **기본 거부**라고 합니다. `xwing`은 소속이 `alliance`여서 따로 지목해 막지 않아도 접속할 수 없습니다.

서버의 `egress`는 여전히 `Disabled`입니다. 기본 거부는 방향마다 따로 적용합니다. 이 서버가 새로 여는 연결에는 아직 나가는 쪽 제한이 없습니다. 이미 허용한 TCP 연결로 보내는 [응답은 별도 규칙 없이 통과합니다](https://docs.cilium.io/en/v1.20/security/network/policyenforcement/).

실습이 끝나면 내 PC에서 만든 순서의 반대로 정책과 앱을 지웁니다.

```bash
kubectl -n default delete -f "$base/sw_l3_l4_policy.yaml"
kubectl -n default delete -f "$base/http-sw-app.yaml"
```
