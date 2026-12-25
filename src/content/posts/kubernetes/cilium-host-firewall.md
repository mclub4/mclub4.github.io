---
title: "Cilium 호스트 정책으로 SSH만 허용하면 노드에 무슨 일이 생길까"
description: "Cilium이 노드에 호스트 정책을 적용하는 방식과 감사 모드에서 Hubble로 어떤 연결이 막힐지 미리 확인하는 방법을 설명합니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Cilium은 노드를 identity가 1번인 host 엔드포인트(`reserved:host`)로 다룹니다. CiliumClusterwideNetworkPolicy에서 `nodeSelector`로 노드를 고르면 해당 엔드포인트에 정책이 적용됩니다."
  - "호스트 정책에 ingress 규칙이 하나라도 있으면 노드는 규칙에서 허용한 연결만 받아들입니다. API 서버와 kubelet에 접속할 때도, 파드가 `kubernetes` Service를 거쳐 API 서버에 접속할 때도, 관리 PC에서 SSH로 접속할 때도 마찬가지입니다."
  - "노드마다 host 엔드포인트에서 감사 모드를 켜고 정책을 적용합니다. Hubble이 `AUDITED`로 표시한 연결 중 필요한 연결을 모두 허용한 뒤 감사 모드를 끕니다. Cilium 에이전트가 다시 시작되면 감사 모드가 꺼집니다."
tags: [Cilium, 호스트 방화벽, CiliumClusterwideNetworkPolicy, Hubble, 감사 모드, 쿠버네티스]
needs: [cilium-identity, policy-match]
next: [psa-multitenant, hubble-drops]
sources:
  - { t: "Cilium 1.20, Host Firewall", u: "https://docs.cilium.io/en/v1.20/security/host-firewall/" }
  - { t: "Cilium 1.20, Host Policies와 알려진 문제", u: "https://docs.cilium.io/en/v1.20/security/policy/host/" }
  - { t: "Cilium 1.20, 엔티티(host, remote-node, kube-apiserver, world)", u: "https://docs.cilium.io/en/v1.20/security/policy/layer3/#entities-based" }
  - { t: "Cilium v1.20.6 소스, Hubble 출력 형식 시험", u: "https://github.com/cilium/cilium/blob/v1.20.6/hubble/pkg/printer/printer_test.go#L236-L301" }
  - { t: "쿠버네티스 v1.38, 포트와 프로토콜", u: "https://kubernetes.io/docs/reference/networking/ports-and-protocols/" }
---

노드에 직접 들어오는 연결을 줄이려고 Cilium 호스트 정책을 만들었습니다. 관리 PC에서 오는 SSH 연결만 허용하도록 규칙을 한 줄 적었습니다. 이 정책을 모든 노드에 적용하자 `kubectl logs`가 응답 없이 멈춥니다. 잠시 뒤 노드 상태가 `NotReady`로 바뀝니다.

## 파드 정책이 노드에 적용되지 않는 이유

[NetworkPolicy](/posts/policy-match/)는 파드를 대상으로 합니다. 노드의 kubelet과 API 서버, 노드의 네트워크를 함께 쓰는 `hostNetwork` 파드는 파드 IP를 쓰지 않습니다. 그래서 Cilium은 여기에 NetworkPolicy를 적용하지 않습니다.

Cilium은 노드 자체를 host 엔드포인트로 다룹니다. 이 엔드포인트의 식별 번호인 [identity](/posts/cilium-identity/)는 1번이고 라벨은 `reserved:host`입니다.

호스트 방화벽을 켜면 이 엔드포인트에도 정책을 적용할 수 있습니다. Helm 설정 `hostFirewall.enabled`의 기본값은 `false`입니다. `devices`를 비워 두면 Cilium이 네트워크 장치를 자동으로 찾습니다. 검사할 장치를 정하려면 여기에 적습니다.

내 PC에서 `node-01`에 있는 Cilium 파드를 찾아 호스트 방화벽 상태를 확인합니다. 아래 명령과 출력은 [공식 문서](https://docs.cilium.io/en/v1.20/security/host-firewall/)에서 가져왔습니다.

```console
$ NODE_NAME=node-01
$ CILIUM_POD_NAME=$(kubectl -n kube-system get pods -l k8s-app=cilium \
    -o jsonpath="{.items[?(@.spec.nodeName=='$NODE_NAME')].metadata.name}")
$ alias kexec="kubectl -n kube-system exec $CILIUM_POD_NAME --"
$ kexec cilium-dbg status | grep 'Host firewall'
Host firewall:           Enabled   [eth0]
```

대괄호 안에는 호스트 방화벽이 외부 연결을 검사하는 네트워크 장치가 나옵니다. 목록에 없는 네트워크 카드로 들어오는 연결은 검사하지 않습니다.

## ingress 규칙이 하나라도 있으면 허용한 연결만 받습니다

호스트 정책을 만들 때는 [CiliumClusterwideNetworkPolicy](https://docs.cilium.io/en/v1.20/security/policy/host/)에서 `endpointSelector` 대신 `nodeSelector`로 노드를 고릅니다. 정책은 해당 노드의 host 네트워크 namespace에 적용됩니다. 그 노드의 `hostNetwork` 파드도 함께 묶입니다. 일반 파드끼리의 통신에는 영향을 주지 않습니다.

파드 정책처럼 호스트 정책도 방향별로 기본 거부 여부를 정합니다. 들어오는 연결에 적용할 ingress 규칙이 하나라도 있으면 노드는 규칙에서 허용한 연결만 받습니다. 나가는 연결에 적용할 egress 규칙이 없으면 노드에서 나가는 연결은 그대로 허용합니다.

처음처럼 모든 노드에서 SSH만 허용하면 다음 연결이 모두 막힙니다.

| 도착 포트 | 연결을 요청하는 쪽 | 연결이 막히면 할 수 없는 일 |
| --- | --- | --- |
| TCP 6443 | kubelet, 관리 PC의 kubectl | 노드 상태 보고와 모든 API 요청 |
| TCP 10250 | API 서버, metrics-server | `kubectl logs`, `exec`, `top` |
| TCP 2379-2380 | API 서버, 다른 etcd | etcd 읽기와 쓰기, 멤버 사이 복제 |
| UDP 8472 | 다른 노드 | VXLAN 터널로 오가는 파드 통신 |
| TCP 4240 | 다른 노드의 Cilium | 노드 사이 연결 점검 |
| TCP 6443 | 파드(`kubernetes` Service 경유) | CoreDNS, 컨트롤러, 오퍼레이터의 API 요청 |
| TCP 4244 | Hubble Relay 파드 | Hubble로 흐름 기록 조회 |

표의 포트 번호는 [쿠버네티스 문서](https://kubernetes.io/docs/reference/networking/ports-and-protocols/)와 [Cilium 요구 사항](https://docs.cilium.io/en/v1.20/operations/system_requirements/)의 기본값입니다. 6443은 컨트롤 플레인 노드만 받고, kubeadm처럼 etcd를 함께 두면 2379-2380도 그 노드만 받습니다. Geneve 터널이면 8472 대신 UDP 6081입니다.

`kubectl logs` 요청은 API 서버를 거쳐 kubelet에 전달됩니다. 아래 그림은 아직 컨트롤 플레인 노드에 정책을 적용하지 않은 경우입니다.

```seq
title: 호스트 정책이 SSH만 허용할 때 kubectl logs
actors: [관리 PC, API 서버, node-01 kubelet]
msgs:
  - { from: 관리 PC, to: API 서버, t: "GET .../log", d: TCP 6443 }
  - { from: API 서버, to: node-01 kubelet, t: TCP SYN, d: 포트 10250, lost: true, tone: red }
  - { note: host 엔드포인트가 버림, at: node-01 kubelet, tone: red }
  - { gap: SYN 재전송 }
  - { from: API 서버, to: 관리 PC, t: 오류, d: 시간 초과, dash: true }
```

컨트롤 플레인 노드에도 정책을 적용하면 관리 PC가 보낸 첫 요청부터 막힙니다. kubelet도 API 서버의 6443 포트로 노드 상태를 보고합니다. 이 보고까지 막히면 노드 상태가 `NotReady`로 바뀝니다.

## 엔티티로 연결을 허용할 대상을 정합니다

Cilium에서는 연결을 요청하는 쪽을 IP 주소 대신 [엔티티](https://docs.cilium.io/en/v1.20/security/policy/layer3/#entities-based)로 지정할 수 있습니다.

- `remote-node`는 다른 노드와 그 노드의 `hostNetwork` 파드를 가리킵니다.
- `kube-apiserver`는 클러스터 안팎의 API 서버를 가리킵니다.
- `health`는 Cilium이 연결을 점검할 때 쓰는 엔드포인트입니다.
- `world`는 클러스터 밖의 모든 대상을 가리킵니다.

공식 문서에 따르면 AKS와 GKE에서는 API 서버에서 들어오는 연결이 `kube-apiserver` 규칙과 일치하지 않을 수 있습니다.

공식 예제는 `cluster` 엔티티로 클러스터 안의 연결을 모두 허용합니다. 여기에는 일반 파드도 들어가므로 아무 파드나 노드의 10250 포트로 kubelet에 접속할 수 있습니다.

아래 정책은 `cluster` 대신 `remote-node`를 씁니다. 파드에서 오는 연결은 `remote-node`에 맞지 않으므로 세 가지를 따로 허용합니다. 6443은 `kubernetes` Service를 거치는 파드, 4244는 Hubble Relay, 10250은 metrics-server입니다. 두 파드는 `kube-system`에 있다고 가정합니다. metrics-server를 Helm 차트로 설치했다면 라벨이 `app.kubernetes.io/name: metrics-server`입니다.

관리 PC는 SSH로만 접속할 수 있고, ping은 어디서 보내든 받습니다. 내 PC에서 정책을 만듭니다. 같은 이름의 정책이 있으면 `create`가 오류를 내고 멈춥니다.

```bash
kubectl create --save-config -f - <<'YAML'
apiVersion: cilium.io/v2
kind: CiliumClusterwideNetworkPolicy
metadata:
  name: host-ingress
spec:
  nodeSelector:
    matchLabels: {example.com/host-fw: "on"}
  ingress:
    - fromEntities: [remote-node, kube-apiserver, health]
    - fromEntities: [cluster]
      toPorts:
        - ports:
            - {port: "6443", protocol: TCP}
    - fromEndpoints:
        - matchLabels:
            k8s:io.kubernetes.pod.namespace: kube-system
            k8s-app: hubble-relay
      toPorts:
        - ports:
            - {port: "4244", protocol: TCP}
    - fromEndpoints:
        - matchLabels:
            k8s:io.kubernetes.pod.namespace: kube-system
            k8s-app: metrics-server
      toPorts:
        - ports:
            - {port: "10250", protocol: TCP}
    - fromCIDR: ["192.0.2.10/32"]
      toPorts:
        - ports:
            - {port: "22", protocol: TCP}
    - icmps:
        - fields:
            - {type: EchoRequest, family: IPv4}
YAML
```

`192.0.2.10`은 관리 PC의 IP 주소입니다. 관리 PC에서 API 서버로 접속할 때 감사 모드에 어떤 기록이 남는지 보려고 관리 PC 규칙에서 6443 포트는 일부러 뺐습니다. 아직 `example.com/host-fw=on` 라벨이 붙은 노드가 없으므로 이 정책을 적용할 노드도 없습니다.

이 정책은 다음 연결도 막습니다. 쓰고 있다면 감사 모드를 끄기 전에 규칙을 더합니다.

- 클러스터 밖 로드밸런서에서 6443으로 오는 연결. API 서버 주소가 이 로드밸런서라면 kubelet도 막혀 클러스터가 멈춥니다. 그 주소를 `fromCIDR`로 6443에 허용합니다.
- Prometheus 같은 파드가 kubelet(10250), node-exporter(9100), Cilium 에이전트(9962)에서 지표를 가져가는 연결
- NodeLocal DNSCache처럼 `hostNetwork`로 실행하는 DNS 서버로 가는 파드의 질의(53)
- kube-proxy가 NodePort를 처리할 때 클러스터 밖에서 [NodePort로 오는 연결](https://docs.cilium.io/en/v1.20/security/policy/host/#host-policies-known-issues)

## 노드 한 대씩 감사 모드를 켜고 정책을 적용합니다

감사 모드에서 Cilium은 정책상 차단할 연결도 허용하고 기록을 남깁니다. 내 PC에서 앞서 쓰던 셸로 `node-01`의 host 엔드포인트에 감사 모드를 켭니다. 그런 다음 노드에 라벨을 붙입니다. 라벨부터 붙이면 즉시 차단이 시작됩니다. 이 노드를 고르는 다른 호스트 정책이 이미 있다면 그 정책도 감사 모드 동안은 차단하지 않습니다.

아래 명령과 출력은 공식 문서에서 가져왔습니다. 라벨과 엔드포인트 번호는 바꾸고 주소 열은 뺐습니다.

```console
$ HOST_EP_ID=$(kexec cilium-dbg endpoint list \
    -o jsonpath='{[?(@.status.identity.id==1)].id}')
$ kexec cilium-dbg endpoint config $HOST_EP_ID PolicyAuditMode=Enabled
Endpoint 1687 configuration updated successfully
$ kubectl label node $NODE_NAME example.com/host-fw=on
node/node-01 labeled
$ kexec cilium-dbg endpoint list
ENDPOINT   POLICY (ingress)   POLICY (egress)   IDENTITY   LABELS (source:key[=value])
           ENFORCEMENT        ENFORCEMENT
...
1687       Disabled (Audit)   Disabled          1          k8s:example.com/host-fw=on
                                                           reserved:host
...
```

`IDENTITY`가 1인 행을 보면 ingress 열에 `Disabled (Audit)`가 표시됩니다. Cilium이 정책에 따라 연결을 검사하되 아직 차단하지는 않는다는 뜻입니다.

이제 막힐 연결을 Hubble로 봅니다. 여기서 `node-01`(`192.0.2.15`)은 API 서버를 실행하는 컨트롤 플레인 노드입니다.

내 PC에서 Hubble CLI로 여러 노드의 흐름 기록을 모아 주는 Hubble Relay에 접속합니다. `node-01`로 들어오는 연결 중 판정이 `AUDIT`인 연결만 조회합니다.

아래 출력은 [Hubble 출력 형식 시험](https://github.com/cilium/cilium/blob/v1.20.6/hubble/pkg/printer/printer_test.go#L286-L301)과 [Hubble 파서](https://github.com/cilium/cilium/blob/v1.20.6/pkg/hubble/parser/threefour/parser.go#L646-L666)를 바탕으로 만든 예시입니다. IP 주소는 문서용 대역으로 바꿨습니다. 시각은 `...`로 줄이고 긴 줄은 나눴습니다.

```console
$ hubble observe -P --type policy-verdict --verdict AUDIT --to-ip 192.0.2.15
...: 192.0.2.10:47500 (ID:16777217) -> 192.0.2.15:6443 (host)
     policy-verdict:none INGRESS AUDITED (TCP Flags: SYN)
```

관리 PC에서 API 서버의 6443 포트로 보낸 연결 요청에 `AUDITED`가 표시됩니다. 감사 모드를 끄면 이 연결이 막힌다는 뜻입니다.

출발지 옆에 `(world)` 대신 보이는 번호는 Cilium이 `fromCIDR` 주소에 매긴 [CIDR identity](https://docs.cilium.io/en/v1.20/internals/security-identities/#cidr-based-identity)입니다. 16777217부터 매기며 노드마다 다를 수 있습니다.

노드 사이 터널이나 kubelet 연결에 `AUDITED`가 표시되면 그 연결을 허용할 엔티티 규칙이 빠진 것입니다. 다른 파드의 접속도 `AUDITED`로 보입니다. 필요한 파드면 `fromEndpoints` 규칙을 더합니다.

```flow
title: 노드 한 대에 호스트 정책을 켜는 순서
steps:
  - t: 감사 모드
    d: host 엔드포인트만 바꿉니다
    tone: orange
  - t: 노드 라벨
    d: 정책이 이 노드를 고릅니다
  - t: AUDITED 흐름 정리
    d: 필요한 연결을 규칙에 더합니다
  - t: 감사 모드 끄기
    d: 다음 노드로 넘어갑니다
    tone: green
```

관리 PC에서 API 서버의 6443 포트로 접속할 수 있게 규칙을 수정합니다. `fromCIDR` 규칙의 `ports`에 `{port: "6443", protocol: TCP}`를 추가합니다. 고친 YAML은 `kubectl apply -f -`로 다시 적용합니다.

앞서 쓴 Hubble 명령에서 `--verdict AUDIT`를 빼고 실행합니다. 관리 PC에서 오는 연결의 판정이 `policy-verdict:L3-L4 INGRESS ALLOWED`로 바뀌었는지 확인합니다. 규칙에서 출발지 IP 주소와 목적지 포트를 함께 확인하므로 `L3-L4`로 표시됩니다. 파드에서 6443, 4244, 10250 포트로 오는 연결도 `ALLOWED`인지 봅니다.

필요한 연결이 모두 `ALLOWED`로 나오면 내 PC의 같은 셸에서 감사 모드를 끕니다. 출력은 앞서처럼 공식 문서의 예시를 수정했습니다.

```console
$ kexec cilium-dbg endpoint config $HOST_EP_ID PolicyAuditMode=Disabled
Endpoint 1687 configuration updated successfully
$ kexec cilium-dbg endpoint list
...
1687       Enabled            Disabled          1          k8s:example.com/host-fw=on
                                                           reserved:host
...
```

ingress 열의 값이 `Enabled`로 바뀌었습니다. 관리 PC에서 이 노드에 SSH로 새로 접속해 봅니다. `kubectl logs`로 이 노드에서 실행 중인 파드의 로그도 읽어 봅니다. 끊긴 연결이 있으면 같은 셸에서 `PolicyAuditMode=Enabled`로 감사 모드를 다시 켭니다. 그러면 바로 차단이 멈춥니다.

공식 문서에 따르면 정책을 처음 적용할 때는 [허용된 연결의 응답이 몇 초 동안 버려질 수 있습니다](https://docs.cilium.io/en/v1.20/security/policy/host/#host-policies-known-issues). 이 노드의 연결이 안정되면 다음 노드에서도 같은 순서로 진행합니다.

실습을 되돌릴 때는 내 PC에서 [공식 문서의 정리 절차](https://docs.cilium.io/en/v1.20/security/host-firewall/)대로 정책을 지웁니다. 그다음 라벨을 붙인 모든 노드에서 라벨을 뗍니다.

```bash
kubectl delete ccnp host-ingress
kubectl label nodes -l example.com/host-fw example.com/host-fw-
```

감사 모드를 켠 채 끝낸 노드가 있으면 그 노드의 Cilium 파드에서 `PolicyAuditMode=Disabled`를 실행해 처음 값으로 돌립니다.

> [!WARNING]
> 여기서 켠 감사 모드는 host 엔드포인트 하나에만 적용됩니다. [Cilium 에이전트가 다시 시작되면 감사 모드가 꺼집니다](https://docs.cilium.io/en/v1.20/security/host-firewall/#enable-policy-audit-mode-for-the-host-endpoint). 감사 중에 노드를 재부팅하거나 Cilium을 업그레이드하면 그때부터 정책에서 허용하지 않은 연결이 막힙니다.
>
> 호스트 정책을 켜면 정책이 하나도 없어도 노드가 모르는 L2 프로토콜 트래픽을 버립니다. [알려진 문제](https://docs.cilium.io/en/v1.20/security/policy/host/#host-policies-known-issues)에 VRRP가 예로 나옵니다. keepalived를 쓰는 노드라면 에이전트 설정 `enable-extended-ip-protocols`를 켜고(Helm에서는 `extraConfig`) `protocol: VRRP`를 허용하는 규칙을 더합니다.
>
> 클러스터 전체에 `policyAuditMode`를 켜면 파드 정책에 따른 차단까지 모두 멈춥니다. 호스트 정책만 점검할 때는 이 설정을 쓰지 않습니다. 정책 때문에 노드에 전혀 접속할 수 없다면 콘솔로 접속해 [비상 복구 절차](https://docs.cilium.io/en/v1.20/security/host-firewall/#emergency-recovery)를 따릅니다.
