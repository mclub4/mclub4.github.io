---
title: "파드에서 주소 하나를 찾는데 왜 DNS에 여덟 번 물을까"
description: "파드의 ndots:5 설정과 CoreDNS 로그를 대조해 외부 API 이름 뒤에 cluster.local이 붙는 이유를 알아봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "파드에서 ndots:5를 쓰면 glibc는 점이 두 개인 api.example.com에 검색 도메인을 먼저 붙입니다."
  - "검색 도메인 세 곳에 이름이 없으면 원래 이름까지 네 개를 조회하고, 각각 A와 AAAA를 물으면 총 여덟 번입니다."
  - "`api.example.com.`처럼 끝에 점을 찍으면 그 이름만 조회합니다."
tags: [CoreDNS, ndots, resolv.conf, DNS, NodeLocal DNSCache]
needs: [dns-ttl, cluster-ip]
next: [cilium-kpr]
sources:
  - { t: "쿠버네티스 공식 문서, 파드의 DNS 검색 목록과 dnsConfig", u: "https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/" }
  - { t: "glibc 소스, 점 개수와 마지막 점에 따른 조회 순서", u: "https://codebrowser.dev/glibc/glibc/resolv/res_query.c.html#378" }
  - { t: "쿠버네티스 공식 문서, 파드의 DNS 설정 확인과 CoreDNS 로그 켜기", u: "https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/" }
  - { t: "쿠버네티스 공식 문서, NodeLocal DNSCache의 동작 방식", u: "https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/" }
---

파드에서 외부 API를 호출하려고 서버 주소를 한 번 찾았습니다. 그런데 DNS 서버에 찍힌 질문은 여덟 개입니다. DNS 서버는 여섯 번이나 ‘그런 이름이 없다’고 답했습니다. 그래도 앱은 API를 잘만 호출합니다.

## 파드 안에서 두 줄을 봅니다

쿠버네티스 공식 예제에 나오는 `dnsutils` 파드에서 DNS 설정을 봅니다. 검색 목록에는 클러스터 안에서 쓰는 항목 세 개만 남겼습니다.

```console
$ kubectl exec dnsutils -- grep -E '^(search|options)' /etc/resolv.conf
search default.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
```

`search` 뒤에 공백으로 나뉜 세 항목이 검색 도메인입니다. 앱이 짧은 이름을 주면 뒤에 하나씩 붙여 볼 목록입니다. 맨 앞의 `default`는 이 파드가 속한 네임스페이스입니다. 쿠버네티스에서 서비스 이름을 구분하는 공간입니다.

같은 네임스페이스에 `web`이라는 서비스가 있다고 해 봅니다. 앱 설정에는 `web`만 적어도 됩니다. 첫 번째 항목을 붙인 `web.default.svc.cluster.local`로 바로 [서비스 주소](/posts/cluster-ip/)를 찾을 수 있으니까요.

그런데 `api.example.com`도 짧은 이름일까요?

## 점이 다섯 개보다 적으면 무엇부터 물을까

여기서는 리눅스의 표준 C 라이브러리인 glibc로 주소를 찾습니다. 앱에서 이름을 받아 DNS에 물어보는 부분을 리졸버라고 합니다.

파드가 기본 DNS 정책인 `ClusterFirst`를 쓰면 쿠버네티스는 보통 `ndots:5`를 넣습니다. 이 설정에서는 **점이 다섯 개 이상**이어야 원래 이름부터 묻습니다. `api.example.com`에는 점이 두 개뿐입니다. 그래서 리졸버는 `web`을 찾을 때처럼 검색 목록부터 씁니다.

```seq
title: api.example.com의 IPv4 주소를 찾는 순서
actors: [파드의 리졸버, CoreDNS]
msgs:
  - { from: 파드의 리졸버, to: CoreDNS, t: api.example.com.default.svc.cluster.local }
  - { from: CoreDNS, to: 파드의 리졸버, t: NXDOMAIN, dash: true, tone: orange }
  - { from: 파드의 리졸버, to: CoreDNS, t: api.example.com.svc.cluster.local }
  - { from: CoreDNS, to: 파드의 리졸버, t: NXDOMAIN, dash: true, tone: orange }
  - { from: 파드의 리졸버, to: CoreDNS, t: api.example.com.cluster.local }
  - { from: CoreDNS, to: 파드의 리졸버, t: NXDOMAIN, dash: true, tone: orange }
  - { from: 파드의 리졸버, to: CoreDNS, t: api.example.com, tone: blue }
  - { from: CoreDNS, to: 파드의 리졸버, t: IPv4 주소, dash: true, tone: green }
```

클러스터의 DNS 서버인 CoreDNS가 처음 세 번 돌려준 `NXDOMAIN`은 그 이름이 없다는 뜻입니다. 질문마다 이름 끝이 달라집니다. 세 이름이 모두 없다는 답을 받고서야 원래 이름을 묻습니다.

IPv4 주소를 묻는 A 질의만 세면 네 번입니다. IPv6 주소를 묻는 AAAA 질의도 이름마다 하나씩 보내면 어떨까요? 앞의 세 이름에서 여섯 번, 마지막 이름에서 두 번입니다. A와 AAAA를 동시에 물을 수도 있으니 횟수만으로 조회 시간을 짐작하기는 어렵습니다.

## CoreDNS 로그에서 이름 끝을 봅니다

로컬에 쿠버네티스 클러스터를 만드는 도구가 kind입니다. 실습용 kind 클러스터에서 다음 명령으로 CoreDNS 설정을 엽니다.

```bash
kubectl -n kube-system edit configmap coredns
```

`Corefile`에서 `.:53 {` 바로 아래에 `log` 한 줄을 넣고 저장합니다. 설정이 반영되면 CoreDNS가 받은 질문과 응답 코드를 한 줄씩 기록합니다.

이번에는 실제로 조회할 수 있는 `example.com`을 씁니다. 현재 네임스페이스가 `default`인 상태에서 데비안 파드를 띄웁니다. 파드가 준비되면 `getent ahostsv4`로 IPv4 주소만 찾습니다.

```bash
kubectl run web-01 --image=debian:bookworm-slim -- sleep infinity
kubectl wait --for=condition=Ready pod/web-01
kubectl exec web-01 -- getent ahostsv4 example.com
```

CoreDNS 기본 로그의 일곱 번째 칸에는 조회한 이름이, 열두 번째 칸에는 응답 코드가 나옵니다. 아래 결과를 재현할 때는 컨테이너의 `search`와 `options`를 앞의 예와 똑같이 설정했습니다. 이 컨테이너에서 CoreDNS 1.15.0에 질의한 뒤 로그에서 두 칸만 뽑았습니다.

```console
$ kubectl -n kube-system logs -l k8s-app=kube-dns --tail=-1 |
  awk '/"A IN example[.]com[.]/{print $7, $12}'
example.com.default.svc.cluster.local. NXDOMAIN
example.com.svc.cluster.local. NXDOMAIN
example.com.cluster.local. NXDOMAIN
example.com. NOERROR
```

`NOERROR`는 DNS가 오류 없이 답했다는 뜻입니다. 실제로 주소를 받았는지는 `getent` 출력에서 확인합니다. 예상보다 줄이 많다면 실습 파드의 `search` 줄도 봅니다. 노드에서 물려받은 도메인이 뒤에 더 있을 수 있습니다. CoreDNS 파드가 여럿이면 로그가 파드별로 모여 나와 줄 순서가 섞일 수 있습니다.

## 끝에 점을 하나 찍으면 어떻게 될까

이번에는 `kubectl exec web-01 -- getent ahostsv4 example.com.`을 실행합니다. 맨 끝의 점은 이름이 여기서 끝난다는 표시입니다. 이렇게 전체 이름(FQDN)을 명시하면 검색 목록을 건너뜁니다. 앞의 로그 명령을 다시 실행하면 `example.com.` 한 줄만 새로 보입니다.

앞의 로그에도 이미 끝에 점이 있습니다. CoreDNS는 질문을 받을 때마다 완성된 이름을 기록합니다. 그래서 마지막 줄만 보면 두 실험을 구분할 수 없습니다. 차이는 **그 앞에 붙던 세 줄**이 사라진 데 있습니다.

실습을 마치면 `Corefile`에 추가한 `log` 줄을 지웁니다. 실습 파드는 `kubectl delete pod web-01`로 지웁니다.

## 파드 전체의 조회 순서를 바꿀 수도 있습니다

외부 API가 많다면 새 파드를 만들 때 `dnsConfig`로 점 개수의 기준을 낮출 수 있습니다.

```yaml
spec:
  dnsConfig:
    options:
      - name: ndots
        value: "1"
```

이제 점이 하나라도 있으면 원래 이름부터 묻습니다. 끝에 점을 찍었을 때와 달리 원래 이름이 없으면 검색 목록도 시도합니다.

> [!WARNING]
> 다른 네임스페이스의 서비스를 `web.default`로 부르는 앱도 살펴봅니다. `ndots:1`이면 내부 도메인을 붙이기 전에 `web.default`를 먼저 묻습니다. 이 질문이 외부 DNS 서버로 나갈 수 있습니다. 거기서 주소까지 받으면 내부 서비스 이름은 시도하지 않습니다.

## 같은 노드에서 또 묻는다면

조회 순서를 그대로 두고 CoreDNS 부하만 줄이고 싶다면 NodeLocal DNSCache를 쓸 수 있습니다. 파드가 실행되는 노드마다 DNS 응답을 저장합니다. [이름이 없다는 답도 저장](/posts/dns-ttl/)해 두면 같은 노드의 다른 파드가 물을 때 그 자리에서 답할 수 있습니다. 파드가 여덟 번 물어도 그중 몇 번은 클러스터의 CoreDNS까지 가지 않습니다.
