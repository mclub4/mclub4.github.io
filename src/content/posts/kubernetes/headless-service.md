---
title: "Service에 clusterIP: None을 주면 무엇이 달라질까"
description: "같은 파드 세 개를 가리키는 일반 Service와 헤드리스 Service의 DNS 응답을 비교하고, 클라이언트가 파드 주소를 다시 조회해야 하는 이유를 살펴봅니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "IPv4 환경에서 일반 Service를 조회하면 DNS는 ClusterIP 하나를 알려 줍니다. `clusterIP: None`인 헤드리스 Service를 조회하면 기본적으로 준비된 파드의 IP가 모두 나옵니다."
  - "kube-proxy는 헤드리스 Service에 트래픽을 분산할 규칙을 만들지 않습니다. 어느 파드에 연결할지는 클라이언트가 정합니다."
  - "StatefulSet의 `serviceName`에 헤드리스 Service 이름을 지정하면 파드마다 고유한 DNS 이름이 생깁니다."
tags: [헤드리스 Service, clusterIP None, DNS, StatefulSet, CoreDNS, publishNotReadyAddresses]
needs: [cluster-ip]
next: [grpc-lb, stateful-claim, coredns-ndots]
sources:
  - { t: "쿠버네티스 공식 문서, 헤드리스 Service", u: "https://kubernetes.io/docs/concepts/services-networking/service/#headless-services" }
  - { t: "쿠버네티스 DNS 명세 1.26.8, 헤드리스 Service의 레코드", u: "https://github.com/kubernetes/dns/blob/1.26.8/docs/specification.md#24---records-for-a-headless-service" }
  - { t: "쿠버네티스 공식 문서, StatefulSet 파드의 이름과 DNS 캐시", u: "https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#stable-network-id" }
  - { t: "쿠버네티스 API v0.38.0, clusterIP와 publishNotReadyAddresses", u: "https://github.com/kubernetes/api/blob/v0.38.0/core/v1/types.go#L6651-L6665" }
  - { t: "CoreDNS v1.15.0, kubernetes 플러그인의 ttl", u: "https://github.com/coredns/coredns/blob/v1.15.0/plugin/kubernetes/README.md" }
---

웹 파드 세 개 앞에 Service를 두었습니다. 새 클라이언트는 파드마다 연결을 맺고 요청을 보낼 파드를 직접 고릅니다. 그런데 Service 이름을 조회하니 주소가 하나만 나옵니다.

## 두 Service가 같은 파드를 고릅니다

쿠버네티스의 Service를 쓰면 이름 하나로 여러 파드에 접속할 수 있습니다. 일반 Service `web`과 헤드리스 Service `web-headless`를 만들어 비교합니다.

실습에는 kubeadm v1.38.0으로 만든 IPv4 클러스터를 씁니다. 웹 서버와 클라이언트에 쓸 테스트 이미지 `agnhost` 2.68.0에는 DNS 조회 도구 `dig`가 들어 있습니다.

내 PC에서 실습용 클러스터와 네임스페이스를 선택했는지 확인합니다. `kubectl get deploy,svc,pod`로 `web`, `web-headless`, `client`가 없는지 봅니다. 두 Service는 `app=web` 라벨로 파드를 고릅니다. 이 라벨을 쓰는 파드도 없으면 내 PC에서 다음 스크립트를 실행합니다.

```bash
(
  set -e
  image=registry.k8s.io/e2e-test-images/agnhost:2.68.0
  kubectl create deployment web --image="$image" --replicas=3 \
    -- /agnhost serve-hostname
  kubectl expose deployment web --port=80 --target-port=9376
  kubectl expose deployment web --name=web-headless --cluster-ip=None \
    --port=80 --target-port=9376
  kubectl run client --image="$image"
  kubectl rollout status deployment/web
  kubectl wait --for=condition=Ready pod/client --timeout=120s
)
```

`--cluster-ip=None`을 붙이면 헤드리스 Service가 생깁니다. 내 PC에서 두 Service의 `clusterIP`를 확인합니다. 아래는 `kubectl`의 표 형식에 문서용 주소를 넣은 예시입니다.

```console
$ kubectl get svc web web-headless \
    -o custom-columns=NAME:.metadata.name,CLUSTER-IP:.spec.clusterIP
NAME           CLUSTER-IP
web            192.0.2.20
web-headless   None
```

`web`의 가상 IP 주소인 ClusterIP는 `192.0.2.20`입니다. `web-headless`의 `None`은 가상 IP가 없다는 뜻입니다.

## DNS 응답을 비교합니다

DNS는 이름으로 IP 주소를 찾는 시스템입니다. 여기서는 CoreDNS가 DNS 서버입니다. 이름과 IPv4 주소 하나를 짝지은 항목을 A 레코드라고 합니다.

내 PC에서 `kubectl exec`로 `client` 파드 안의 `dig`를 실행합니다. `+search`를 쓰면 `dig`가 파드의 [DNS 검색 목록](/posts/coredns-ndots/)에 따라 짧은 이름 뒤에 도메인을 붙입니다.

`default` 네임스페이스와 기본 도메인 `cluster.local`을 가정했습니다. 쿠버네티스 DNS 명세의 응답 형식에 문서용 주소를 넣은 예시입니다.

```console
$ kubectl exec client -- dig +search +noall +answer web
web.default.svc.cluster.local. 30 IN A 192.0.2.20
$ kubectl exec client -- dig +search +noall +answer web-headless
web-headless.default.svc.cluster.local. 30 IN A 198.51.100.11
web-headless.default.svc.cluster.local. 30 IN A 198.51.100.12
web-headless.default.svc.cluster.local. 30 IN A 198.51.100.13
```

`web`은 한 줄, `web-headless`는 파드마다 한 줄씩 나옵니다. kubeadm 설정에 든 CoreDNS의 `loadbalance` 플러그인이 A 레코드를 섞으므로 순서는 달라질 수 있습니다.

이름 뒤의 `30`은 TTL입니다. 조회 결과를 30초 동안 저장해 둬도 된다는 뜻입니다. CoreDNS의 `kubernetes` 플러그인은 기본 TTL이 5초입니다. kubeadm은 이를 30초로 설정합니다.

```compare
title: 같은 파드 세 개를 고르는 두 Service
panels:
  - t: 일반 Service
    sub: "`web`"
    steps:
      - DNS 응답 | ClusterIP 하나
      - 연결 | 노드의 규칙이 파드를 고릅니다
  - t: 헤드리스 Service
    tone: blue
    sub: "`web-headless`"
    steps:
      - DNS 응답 | 준비된 파드의 IP 전부
      - 연결 | 클라이언트가 IP를 골라 직접 연결합니다
```

`web`의 80번 포트로 새 연결이 들어오면 노드가 파드를 고릅니다. [kube-proxy가 설정한 규칙](/posts/cluster-ip/)에 따라 요청을 그 파드의 9376번 포트로 보냅니다.

`web-headless`에는 이런 규칙이 없습니다. 클라이언트가 파드의 9376번 포트에 직접 연결합니다. 세 파드에 각각 연결할 수도 있습니다. `web-headless`의 80번 포트로 접속하면 파드가 그 포트를 열지 않았으므로 연결이 거부됩니다.

## 준비된 파드만 조회할 수 있을까요

기본 설정에서는 그렇습니다. 쿠버네티스는 [`readinessProbe`](/posts/probes/) 같은 검사로 파드가 요청을 받을 준비가 됐는지 확인합니다.

DNS 명세에 따르면 준비된 파드의 IPv4 주소마다 A 레코드가 하나씩 생깁니다. 준비된 파드가 없을 때는 ‘이름이 없다’는 뜻의 `NXDOMAIN` 응답을 권장합니다.

일부 데이터베이스는 서버끼리 서로를 찾아야 준비를 마칩니다. 이때 Service에 `publishNotReadyAddresses: true`를 설정하면 준비 전에도 파드 IP를 조회할 수 있습니다. 주로 StatefulSet의 파드들이 서로를 찾을 때 씁니다.

## StatefulSet 파드는 이름으로 찾습니다

StatefulSet은 파드마다 고정된 이름과 저장 공간을 주는 컨트롤러입니다. 기본적으로 파드에 0, 1, 2처럼 번호를 붙입니다. `serviceName`에 이 파드들을 고르는 헤드리스 Service의 이름을 적습니다. 기본 도메인에서 파드의 DNS 이름은 `파드이름.Service이름.네임스페이스.svc.cluster.local`입니다.

[파드별 저장 공간을 다룬 글](/posts/stateful-claim/)의 StatefulSet `db`와 Service `db-net`을 예로 들겠습니다. `default` 네임스페이스에서 두 파드가 모두 준비됐다고 가정합니다.

```tree
title: 헤드리스 Service db-net 아래의 이름
root:
  t: db-net
  d: 준비된 파드의 IP 전부
  tone: ink
  children:
    - { t: db-0.db-net, d: db-0의 IP, tone: blue }
    - { t: db-1.db-net, d: db-1의 IP, tone: blue }
foot: 세 이름 모두 뒤에 .default.svc.cluster.local이 붙습니다.
```

`db-0`을 다른 노드에 다시 만들면 IP가 바뀔 수 있습니다. 그래도 `db-0.db-net`이라는 이름은 그대로입니다.

kubeadm 기본 설정의 CoreDNS는 `cache` 플러그인에서 `cluster.local`의 성공 응답과 `NXDOMAIN` 응답을 저장하지 않습니다. 그래서 남는 것은 클라이언트 쪽 캐시입니다. 클라이언트가 파드 생성 전에 받은 `NXDOMAIN`을 저장했다면, 이 설정에서는 [`ttl` 값을 따르는](https://github.com/coredns/coredns/blob/v1.15.0/plugin/kubernetes/kubernetes.go#L718-L719) 최대 30초 동안 조회에 실패할 수 있습니다.

## 처음 받은 IP만 쓰면 어떻게 될까요

클라이언트가 시작할 때만 `web-headless`를 조회하면 파드 IP가 바뀌어도 예전 주소로 연결을 시도합니다. 파드를 더 띄워도 새 주소를 모릅니다.

`web`은 파드가 바뀌어도 ClusterIP가 그대로입니다. kube-proxy가 파드 목록에 맞춰 노드의 규칙을 갱신합니다.

헤드리스 Service를 쓴다면 TTL이 지나거나 연결이 끊겼을 때 클라이언트가 DNS를 다시 조회하는지 확인합니다. [gRPC 부하 분산 글](/posts/grpc-lb/)에서 예를 볼 수 있습니다.

> [!WARNING]
> 일반 Service의 `clusterIP`만 `None`으로 바꿀 수는 없습니다. 이 필드는 Service 유형을 `ExternalName`으로 바꾸거나 그 반대로 바꿀 때만 수정할 수 있습니다. 헤드리스 Service가 필요하면 다른 이름으로 만듭니다.

실습을 마치면 처음에 고른 클러스터와 네임스페이스가 맞는지 다시 확인하고 내 PC에서 만든 자원을 지웁니다.

```bash
kubectl delete deployment/web service/web service/web-headless pod/client
```
