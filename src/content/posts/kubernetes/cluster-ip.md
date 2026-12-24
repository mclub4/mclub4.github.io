---
title: "ClusterIP 주소에는 서버가 없습니다"
description: "ping에 답이 없는 주소로 보낸 웹 요청이 어느 파드에 도착하고, 답은 어떤 주소로 돌아오는지 따라갑니다."
category: kubernetes
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "kube-proxy의 iptables 모드에서 ClusterIP는 커널이 새 연결의 목적지를 파드 주소로 바꿀 때 쓰는 가상 주소입니다."
  - "ping은 TCP 포트를 검사하지 않으므로 웹 서비스는 curl로 해당 포트에 요청을 보내 확인합니다."
  - "ClusterIP로 맺은 TCP 연결을 그대로 쓰면 파드를 늘려도 같은 파드가 gRPC 호출을 처리합니다."
tags: [ClusterIP, kube-proxy, iptables, EndpointSlice, conntrack, gRPC]
needs: [pod-deployment-service, nat-conntrack]
next: [cilium-kpr, ebpf, graceful-shutdown-502]
sources:
  - { t: "쿠버네티스 공식 문서, Service 점검 예제와 iptables 출력", u: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/" }
  - { t: "쿠버네티스 공식 문서, 가상 IP와 kube-proxy 모드", u: "https://kubernetes.io/docs/reference/networking/virtual-ips/" }
  - { t: "쿠버네티스 공식 문서, EndpointSlice의 준비 상태", u: "https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/" }
  - { t: "Netfilter 매뉴얼, conntrack으로 연결 조회하기", u: "https://conntrack-tools.netfilter.org/manual.html" }
  - { t: "gRPC Go 소스, DNS를 다시 조회하는 조건", u: "https://github.com/grpc/grpc-go/blob/v1.86.0/internal/resolver/dns/dns_resolver.go#L206-L241" }
---

쿠버네티스 안에서 웹 서버가 살아 있는지 확인하려고 `ping`을 보냅니다. 몇 번을 보내도 답이 없습니다. 그런데 `curl`로 같은 주소에 웹 페이지를 요청하니 서버가 자기 이름까지 알려 줍니다.

## 같은 주소로 무엇을 보냈을까

쿠버네티스 공식 예제처럼 자기 파드 이름을 알려 주는 웹 서버를 세 개 띄웁니다. 서버와 클라이언트에는 `curl`이 들어 있는 쿠버네티스 테스트 이미지 `agnhost`를 씁니다. 판은 [쿠버네티스 v1.38.0의 시험이 쓰는 2.68.0](https://github.com/kubernetes/kubernetes/blob/v1.38.0/test/utils/image/manifest.go#L212)입니다. [`kubectl wait`는 기본으로 30초만 기다리므로](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_wait/) 이미지를 처음 받는 시간까지 생각해 `--timeout=120s`를 붙였습니다.

실습에는 kube-proxy가 iptables 모드로 동작하는 리눅스 클러스터를 씁니다. 내 PC에서 `kubectl config get-contexts`를 실행합니다. 별표가 붙은 줄에서 실습용 클러스터와 네임스페이스가 맞는지 봅니다. 같은 PC에서 `kubectl get deploy,svc,pod`로 `hostnames`와 `client`가 없는지 확인합니다. 이름이 겹치지 않으면 내 PC에서 다음 스크립트를 실행합니다.

```bash
(
  set -e
  image=registry.k8s.io/e2e-test-images/agnhost:2.68.0
  kubectl create deployment hostnames --image="$image" --replicas=3 \
    -- /agnhost serve-hostname
  kubectl expose deployment hostnames --port=80 --target-port=9376
  kubectl run client --image="$image"
  kubectl rollout status deployment/hostnames
  kubectl wait --for=condition=Ready pod/client --timeout=120s
)
```

글에 나오는 IP는 문서용 주소이므로 실습할 때는 조회한 값을 씁니다. 내 PC에서 아래 명령으로 Service 주소를 확인합니다. 출력 예시는 쿠버네티스 공식 문서에서 가져와 IP 주소만 바꿨습니다.

```console
$ kubectl get svc hostnames
NAME        TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)   AGE
hostnames   ClusterIP   192.0.2.10   <none>        80/TCP    5s
```

`hostnames`라는 Service는 여러 파드에 접속할 주소 하나를 제공합니다. `CLUSTER-IP` 칸의 `192.0.2.10`이 그 주소입니다. 오른쪽 `PORT(S)` 칸에는 `80/TCP`가 보입니다.

내 PC에서 `kubectl exec`를 실행하면 `--` 뒤의 `curl`은 클러스터 안의 `client` 파드에서 돌아갑니다. 응답은 공식 문서에 나온 파드 이름을 쓴 예시입니다.

```console
$ kubectl exec client -- curl -sS http://192.0.2.10:80
hostnames-632524106-bbpiw
```

여기서 `curl`은 TCP 80번 포트에 연결합니다. `ping`은 ICMP라는 통신 규약을 씁니다. `ping`이 보내는 ICMP 요청에는 포트 번호를 적는 자리가 없습니다. 웹 서버가 80번 포트에서 요청을 잘 받더라도 `ping`에는 답이 없을 수 있습니다.

## 이 주소는 어느 랜카드에 붙어 있을까

쿠버네티스에서 파드를 돌리는 컴퓨터를 노드라고 합니다. 노드마다 kube-proxy가 Service로 가는 패킷을 어느 파드로 보낼지 규칙을 적어 둡니다.

리눅스에서 이 규칙을 관리하는 도구가 iptables입니다. iptables 모드의 kube-proxy는 노드의 랜카드에 `192.0.2.10`을 붙이지 않습니다. 웹 서버가 돌아가는 파드에도 이 주소는 없습니다. **ClusterIP는 노드의 커널이 읽는 규칙에 적혀 있습니다.**

## 웹 서버가 어디에 있는지 어떻게 알까

내 PC에서 앞서 만든 Service의 설정을 봅니다. 공식 예제의 설정을 `kubectl`의 YAML 출력 형식으로 줄여 썼습니다.

```console
$ kubectl get svc hostnames -o yaml
...
  ports:
  - port: 80
    protocol: TCP
    targetPort: 9376
  selector:
    app: hostnames
...
```

`selector`는 파드를 고르는 조건입니다. 여기서는 `app=hostnames`라는 라벨이 붙은 파드를 찾습니다. 그 파드에서 웹 서버가 기다리는 포트는 `targetPort`에 적힌 9376번입니다.

쿠버네티스는 조건에 맞는 파드의 주소와 포트, 준비 상태를 EndpointSlice에 적습니다. 한 Service에 이런 목록이 여러 개일 수도 있습니다.

내 PC에서 `hostnames`의 목록을 찾습니다. 쿠버네티스 공식 문서의 출력에서 주소를 바꾸고 필요한 칸만 남겼습니다.

```console
$ kubectl get endpointslices -l kubernetes.io/service-name=hostnames
NAME              ADDRESSTYPE   PORTS   ENDPOINTS                                  ...
hostnames-ytpni   IPv4          9376    198.51.100.11,198.51.100.12,198.51.100.13   ...
```

주소가 세 개 보입니다. 이 칸에는 아직 준비되지 않은 파드의 주소도 나옵니다. 내 PC에서 각 주소 옆에 `conditions.ready` 값을 함께 출력합니다. 쿠버네티스의 JSONPath 문법과 EndpointSlice 문서에 맞춘 예시입니다.

```console
$ kubectl get endpointslices -l kubernetes.io/service-name=hostnames -o \
  jsonpath='{range .items[*].endpoints[*]}{.addresses[0]} {.conditions.ready}{"\n"}{end}'
198.51.100.11 true
198.51.100.12 true
198.51.100.13 true
```

세 파드 모두 `ready`가 `true`이므로 요청을 받을 준비가 됐습니다. kube-proxy는 Service와 EndpointSlice가 바뀌면 노드의 규칙을 고칩니다. 이 예에서는 기본 설정에 따라 커널이 준비된 세 파드 중 하나를 무작위로 고릅니다.

`curl`로도 답이 안 오면 이 목록부터 봅니다. 주소가 없으면 Service의 `selector`와 파드의 라벨을 대조합니다. 주소가 있으면 내 PC에서 `kubectl exec`를 실행합니다. 이번에는 `client` 파드가 웹 서버 파드의 9376번 포트에 직접 접속합니다. 응답은 공식 예제의 두 번째 파드 이름입니다.

```console
$ kubectl exec client -- curl -sS http://198.51.100.12:9376
hostnames-632524106-ly40y
```

## 파드가 세 개인데 왜 확률이 0.5일까

iptables에서는 순서대로 검사할 규칙을 한데 묶어 체인이라고 부릅니다. `-A` 뒤에는 체인 이름이 나옵니다. `-j` 뒤에는 조건이 맞으면 할 일이 나옵니다.

내 PC에서 `kubectl get pod client -o wide`를 실행합니다. `IP`가 클라이언트 주소이고 `NODE`가 출발 노드입니다. 이 노드에서 규칙을 조회합니다. 체인 이름과 확률의 소수점 아래 숫자는 환경마다 다를 수 있습니다. 쿠버네티스 공식 문서의 출력에서 주소를 바꾸고 주석 등을 덜어 냈습니다.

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

`--probability` 뒤의 숫자는 **그 줄까지 온 연결** 중에서 파드를 고를 확률입니다. 첫 줄에서 약 3분의 1 확률로 파드 A를 고릅니다. 두 번째 줄까지 오는 연결은 전체의 약 3분의 2입니다. 그중 절반이 파드 B로 가니 전체의 약 3분의 1입니다.

```tree
title: 준비된 세 파드 중 하나를 무작위로 고를 때
root:
  t: 첫 번째 규칙
  d: 새 TCP 연결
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
foot: 확률은 근삿값입니다. 마지막 규칙까지 온 연결은 모두 C로 갑니다.
```

세 파드가 뽑힐 확률은 거의 같습니다. 그렇다고 세 번 접속하면 한 번씩 돌아가며 답한다는 뜻은 아닙니다. 세 번 다 같은 파드가 뽑힐 수도 있습니다.

## 답을 보낸 파드의 주소는 왜 안 보일까

두 번째 규칙에서 파드 B가 뽑혔다고 해 보겠습니다. `-j` 뒤의 체인 이름이 `KUBE-SEP-X3P2`로 시작합니다. 출력 맨 위에 같은 이름이 있습니다.

여기서 `DNAT`가 나옵니다. 패킷의 목적지 주소를 바꾸는 일입니다. 이 예에서는 포트도 80번에서 9376번으로 바꿉니다. 그러면 파드 B가 답을 보낼 때 출발지에는 자기 주소와 9376번 포트가 적힙니다.

```seq
title: iptables 모드에서 파드 B와 연결을 맺을 때
actors: [클라이언트 파드, 출발 노드, 파드 B]
msgs:
  - { from: 클라이언트 파드, to: 출발 노드, t: 목적지, d: "192.0.2.10:80", tone: blue }
  - { from: 출발 노드, to: 파드 B, t: 목적지, d: "198.51.100.12:9376", tone: green }
  - { from: 파드 B, to: 출발 노드, t: 출발지, d: "198.51.100.12:9376", tone: green, dash: true }
  - { from: 출발 노드, to: 클라이언트 파드, t: 출발지, d: "192.0.2.10:80", tone: blue, dash: true }
```

클라이언트는 `192.0.2.10:80`에 연결을 요청했습니다. 엉뚱한 주소에서 답이 오면 그 연결의 응답으로 받아들이지 않습니다.

리눅스 커널은 conntrack이라는 기능으로 패킷이 어느 연결에 속하는지 추적합니다. 첫 패킷의 목적지를 바꿀 때 양방향 주소와 포트를 한 항목에 기록합니다.

출발 노드에는 `conntrack-tools`가 필요합니다. 클라이언트 파드에서 `curl`로 Service에 다시 접속한 직후 출발 노드에서 기록을 봅니다. Netfilter 매뉴얼의 출력 형식에 맞춰 한 항목을 두 줄로 나눈 예시입니다.

```console
$ sudo conntrack -L -p tcp -d 192.0.2.10 --dport 80
... src=198.51.100.20 dst=192.0.2.10 sport=33379 dport=80 ...
    src=198.51.100.12 dst=198.51.100.20 sport=9376 dport=33379 ...
```

첫 줄은 요청 방향입니다. 클라이언트 주소는 `198.51.100.20`입니다. 목적지(`dst`, `dport`)는 Service의 `192.0.2.10:80`입니다. 둘째 줄은 응답 방향입니다. 출발지(`src`, `sport`)가 파드 B의 `198.51.100.12:9376`입니다. 답이 돌아오면 커널은 둘째 줄로 연결을 찾고 **출발지**를 첫 줄의 목적지로 되돌립니다.

## 파드를 늘렸는데 왜 한 파드만 바쁠까

클라이언트가 같은 연결로 다음 패킷을 보낼 때도 이 기록을 씁니다. 목적지는 여전히 파드 B입니다. 앞에서 본 확률 규칙은 **새 연결의 첫 패킷**에만 적용합니다.

새 파드가 하나 더 준비되고 노드의 규칙도 바뀌었다고 해 보겠습니다. 기존 연결로만 요청을 보내면 새 파드는 한 건도 받지 못합니다.

이때 클라이언트 파드에서 Service로 `curl`을 따로 몇 번 실행하면 새 파드가 답하기도 합니다. 실행할 때마다 새 연결을 열기 때문입니다.

HTTP/2에서는 TCP 연결 하나로 여러 요청을 동시에 보낼 수 있습니다. gRPC도 HTTP/2를 씁니다. 호출이 한 파드에 몰리면 출발 노드에서 앞의 `conntrack` 명령에 해당 Service 주소와 포트를 넣습니다. 요청 방향에서 클라이언트를 찾고 응답 방향에서 어느 파드가 답하는지 봅니다.

`hostnames`를 DNS로 조회하면 IPv4 주소는 `192.0.2.10` 하나만 나옵니다. DNS를 다시 조회하지 않아도 이 주소로 새 연결을 열면 커널이 파드를 다시 고릅니다.

클라이언트가 파드를 직접 고르는 경우도 있습니다. 같은 `selector`를 쓰는 헤드리스 Service(`clusterIP: None`)가 있다고 해 보겠습니다. 이 이름을 조회하면 DNS는 기본적으로 준비된 파드들의 주소를 돌려줍니다. gRPC의 `round_robin`은 각 주소로 연결을 열고 호출마다 준비된 연결을 번갈아 씁니다.

이때 서버에서 `MAX_CONNECTION_AGE`로 연결 수명을 제한해도 DNS를 바로 다시 조회한다는 보장은 없습니다. 예를 들어 gRPC Go의 DNS 리졸버는 조회에 성공하면 다음 조회 요청(`ResolveNow`)을 기다립니다. 요청이 일찍 와도 최소 조회 간격이 지나야 다시 조회합니다. 그때 받은 목록에 새 파드 주소가 있어야 그 파드에도 연결을 열 수 있습니다.
