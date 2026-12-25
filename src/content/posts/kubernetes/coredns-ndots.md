---
title: "파드에서 주소 하나를 찾는데 왜 DNS에 여덟 번 물을까"
description: "파드의 ndots:5 설정과 CoreDNS 로그를 대조해 외부 API 이름 뒤에 cluster.local이 붙는 이유를 알아봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "파드에서 ndots:5를 쓰면 glibc는 점이 두 개인 api.example.com에 검색 도메인을 먼저 붙입니다."
  - "검색 도메인 세 곳에 이름이 없으면 원래 이름까지 네 개를 조회하고, 각각 A와 AAAA를 한 번씩 물으면 총 여덟 번입니다."
  - "glibc는 `api.example.com.`처럼 끝에 점을 찍으면 검색 목록을 건너뜁니다."
tags: [CoreDNS, ndots, resolv.conf, DNS]
needs: [dns-ttl, cluster-ip]
next: [dns-cache-layers]
sources:
  - { t: "쿠버네티스 공식 문서, 파드의 DNS 검색 목록과 dnsConfig", u: "https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/" }
  - { t: "glibc 2.43 소스, 점 개수와 마지막 점에 따른 조회 순서", u: "https://sourceware.org/git/?p=glibc.git;a=blob;f=resolv/res_query.c;hb=refs/tags/glibc-2.43#l378" }
  - { t: "쿠버네티스 공식 문서, 파드의 DNS 설정 확인과 CoreDNS 로그 켜기", u: "https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/" }
  - { t: "glibc 2.43 소스, getent의 -A 옵션과 ahosts", u: "https://sourceware.org/git/?p=glibc.git;a=blob;f=nss/getent.c;hb=refs/tags/glibc-2.43#l61" }
  - { t: "CoreDNS log 플러그인, 질의 유형과 이름, 응답 코드", u: "https://coredns.io/plugins/log/" }
---

파드 안의 앱이 외부 API를 호출하려고 서버 주소를 한 번 찾습니다. 그런데 이름을 주소로 바꿔 주는 DNS 서버에 찍힌 질문은 여덟 개입니다. DNS 서버는 여섯 번이나 ‘그런 이름이 없다’고 답합니다. 그래도 앱은 API를 잘만 호출합니다.

## 파드 안에서 두 줄을 봅니다

내 PC에 kind로 만든 실습용 쿠버네티스 클러스터를 씁니다. 클러스터 도메인은 `cluster.local`입니다. 파드는 클러스터의 DNS 서버인 CoreDNS에 직접 묻습니다. 내 PC에서 `kubectl`이 가리키는 클러스터와 기존 파드 이름을 확인합니다.

```bash
kubectl config current-context
kubectl -n default get pods
```

실습용 클러스터에 `web-01`과 `web-02`라는 파드가 둘 다 없을 때만 진행합니다. 내 PC에서 데비안 파드를 띄우고 준비될 때까지 기다립니다.

```bash
kubectl -n default run web-01 --image=debian:bookworm-slim -- sleep infinity
kubectl -n default wait --for=condition=Ready pod/web-01
```

내 PC에서 `kubectl exec`로 파드 안의 DNS 설정을 읽습니다. 쿠버네티스 공식 문서의 형식을 따른 예시입니다.

```console
$ kubectl -n default exec web-01 -- grep -E '^(search|options)' /etc/resolv.conf
search default.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
```

`search` 뒤에 공백으로 나뉜 세 항목이 검색 도메인입니다. 앱이 짧은 이름을 주면 뒤에 하나씩 붙여 볼 목록입니다. 맨 앞의 `default`는 이 파드가 속한 네임스페이스입니다. 쿠버네티스에서 서비스 이름을 구분하는 공간입니다.

같은 네임스페이스에 `web`이라는 서비스가 있다고 해 봅니다. 앱 설정에는 `web`만 적어도 됩니다. 첫 번째 항목을 붙인 `web.default.svc.cluster.local`로 바로 [서비스 주소](/posts/cluster-ip/)를 찾을 수 있으니까요.

## 점이 다섯 개보다 적으면 무엇부터 물을까

이 파드에서는 `api.example.com`에도 검색 도메인을 먼저 붙입니다. 앱에서 이름을 받아 DNS에 묻는 부분을 리졸버라고 합니다. 여기서는 데비안의 C 라이브러리인 glibc의 리졸버를 씁니다.

파드가 기본 DNS 정책인 `ClusterFirst`를 쓰면 쿠버네티스는 보통 `ndots:5`를 넣습니다. 끝에 점이 없는 이름을 살펴봅니다. `ndots:5`에서는 **점이 다섯 개 이상**이면 원래 이름부터 묻습니다. `api.example.com`에는 점이 두 개뿐입니다. 그래서 리졸버는 `web`을 찾을 때처럼 검색 목록부터 씁니다.

```seq
title: "glibc가 ndots:5로 api.example.com의 IPv4 주소를 찾는 순서"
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

CoreDNS가 처음 세 번 돌려준 `NXDOMAIN`은 그 이름이 없다는 뜻입니다. 질문마다 이름 끝이 달라집니다. 세 이름이 모두 없다는 답을 받고서야 원래 이름을 묻습니다.

IPv4 주소를 묻는 A 질의만 세면 네 번입니다. IPv6 주소를 묻는 AAAA 질의도 이름마다 하나씩 보내면 여덟 번입니다. A와 AAAA를 동시에 물을 수도 있으니 횟수만으로 조회 시간을 짐작하기는 어렵습니다.

노드에서 검색 도메인을 더 물려받을 수도 있습니다. 파드의 `search`에 네 항목이 있고 네 곳 모두 이름이 없다면 원래 이름까지 다섯 개입니다. 이때도 A와 AAAA를 한 번씩 물으면 5 × 2 = 10번입니다.

## CoreDNS 로그에서 이름 끝을 봅니다

내 PC에서 새 작업 폴더에 실습용 클러스터의 지금 CoreDNS 설정을 저장한 뒤 엽니다. 편집이 잘못되면 이 파일과 견주어 되돌립니다.

```bash
work=$(mktemp -d) && cd "$work" &&
  kubectl -n kube-system get configmap coredns -o yaml > coredns-before.yaml
kubectl -n kube-system edit configmap coredns
```

`Corefile`에 `reload`가 있고 `log`가 없는지 확인합니다. 이 조건에 맞으면 `.:53 {` 바로 아래에 다음 한 줄을 넣고 저장합니다.

```text
log . "{type} {name} {rcode}"
```

쿠버네티스 공식 문서에 따르면 설정이 전파되기까지 1~2분이 걸릴 수 있습니다. 2분 뒤 내 PC에서 클러스터 안의 서비스 이름으로 로그를 확인합니다. CoreDNS의 `log` 문서 형식에 맞춰 마지막 세 칸만 뽑은 예시입니다.

```console
$ kubectl -n default exec web-01 -- getent ahostsv4 kubernetes.default.svc.cluster.local.
...
$ kubectl -n kube-system logs -l k8s-app=kube-dns --tail=-1 |
  awk 'NF < 3 {next} $(NF-1) == "kubernetes.default.svc.cluster.local." {
    print $(NF-2), $(NF-1), $NF
  }'
A kubernetes.default.svc.cluster.local. NOERROR
```

이 줄이 보이면 외부 이름인 `example.com`을 찾습니다. `getent ahosts`는 IPv4와 IPv6 주소를 함께 찾을 수 있습니다. `-A`를 붙이면 파드에 IPv6 주소가 없어도 glibc가 AAAA 질의를 보냅니다.

`-A`는 glibc 2.37에서 처음 도입됐습니다. 데비안 bookworm의 glibc 2.36 패키지에는 이 옵션이 미리 들어가 있어서 `-A`를 쓸 수 있습니다([데비안 소스](https://sources.debian.org/data/main/g/glibc/2.36-8/nss/getent.c)).

내 PC의 Bash에서 다음 함수를 정의합니다. 앞선 실험과 초 단위 시각이 겹치지 않도록 잠시 기다렸다가 시작 시각을 기록합니다. 파드 안에서 주소를 찾은 뒤 그 시각부터 쌓인 로그만 읽습니다.

```bash
dns_lookup() {
  local start
  sleep 1
  start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  kubectl -n default exec "$1" -- getent -A ahosts "$2"
  kubectl -n kube-system logs -l k8s-app=kube-dns --tail=-1 --since-time="$start" |
    awk 'NF < 3 {next}
    $(NF-2) ~ /^(A|AAAA)$/ && $(NF-1) ~ /^example[.]com[.]/ {
      print $(NF-2), $(NF-1), $NF
    }'
}
```

내 PC의 같은 셸에서 실행합니다. 검색 도메인 세 곳에 이름이 없고 다른 파드가 같은 이름을 묻지 않는다고 가정합니다. `getent`의 주소 목록을 생략하고 CoreDNS 로그 형식을 따른 예시입니다.

```console
$ dns_lookup web-01 example.com
...
A example.com.default.svc.cluster.local. NXDOMAIN
AAAA example.com.default.svc.cluster.local. NXDOMAIN
A example.com.svc.cluster.local. NXDOMAIN
AAAA example.com.svc.cluster.local. NXDOMAIN
A example.com.cluster.local. NXDOMAIN
AAAA example.com.cluster.local. NXDOMAIN
A example.com. NOERROR
AAAA example.com. NOERROR
```

앞의 세 이름에서 여섯 줄, 마지막 이름에서 두 줄입니다. CoreDNS 파드가 여럿이면 로그가 파드별로 모여 줄 순서가 섞일 수 있습니다. `NOERROR`는 DNS가 오류 없이 답했다는 뜻입니다. 실제로 주소를 받았는지는 `getent` 출력에서 확인합니다.

## 끝에 점을 하나 찍으면 어떻게 될까

맨 끝의 점은 이름이 여기서 끝난다는 표시입니다. glibc는 이때 검색 목록을 건너뜁니다. 내 PC의 같은 셸에서 끝에 점을 찍고 다시 조회합니다. 앞과 같은 CoreDNS 로그 형식을 따른 예시입니다.

```console
$ dns_lookup web-01 example.com.
...
A example.com. NOERROR
AAAA example.com. NOERROR
```

앞의 로그에도 이미 끝에 점이 있습니다. CoreDNS는 질문을 받을 때마다 완성된 이름을 기록합니다. 차이는 **그 앞에 붙던 여섯 줄**이 사라진 데 있습니다.

## 파드 전체의 조회 순서를 바꿀 수도 있습니다

외부 API가 많다면 새 파드를 만들 때 `dnsConfig`로 점 개수의 기준을 낮출 수 있습니다. 내 PC에서 두 번째 파드에만 `ndots:1`을 지정합니다.

```bash
kubectl -n default run web-02 --image=debian:bookworm-slim --overrides='{
  "apiVersion": "v1",
  "spec": {"dnsConfig": {"options": [{"name": "ndots", "value": "1"}]}}
}' -- sleep infinity
kubectl -n default wait --for=condition=Ready pod/web-02
```

내 PC의 같은 셸에서 끝에 점을 찍지 않고 조회합니다. 원래 이름으로 주소를 찾은 경우입니다. 앞과 같은 CoreDNS 로그 형식을 따른 예시입니다.

```console
$ dns_lookup web-02 example.com
...
A example.com. NOERROR
AAAA example.com. NOERROR
```

이제 점이 하나라도 있으면 원래 이름부터 묻습니다. 끝에 점을 찍었을 때와 달리 원래 이름이 없으면 검색 목록도 시도합니다.

> [!WARNING]
> 다른 네임스페이스의 서비스를 `web.default`로 부르는 앱도 살펴봅니다. `ndots:1`이면 내부 도메인을 붙이기 전에 `web.default`를 먼저 묻습니다. 이 질문이 외부 DNS 서버로 나갈 수 있습니다. 거기서 주소까지 받으면 내부 서비스 이름은 시도하지 않습니다.

실습을 마치면 내 PC에서 설정을 다시 열어 추가한 `log` 한 줄만 지우고 저장합니다. 이어서 실습용으로 만든 두 파드를 지웁니다.

```bash
kubectl -n kube-system edit configmap coredns
kubectl -n default delete pod web-01 web-02
```
