---
title: "DNS 응답은 몇 군데에 캐시될까"
description: "자바 앱에서 재귀 DNS 서버까지 각 캐시가 DNS 응답을 얼마나 오래 저장하는지 살펴보고, 캐시를 비우는 순서를 알아봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "재귀 DNS 서버, 노드나 서버의 캐시, 앱 런타임은 DNS 응답을 각각 저장합니다. glibc 자체에는 캐시가 없습니다."
  - "JVM은 DNS 응답의 남은 TTL과 관계없이 기본 30초 동안 주소를 저장합니다. 재귀 DNS 서버가 TTL이 60초인 응답을 받자마자 레코드를 바꾸면 앱은 90초 가까이 이전 IP를 쓸 수 있습니다."
  - "캐시는 재귀 DNS 서버에서 시작해 앱 쪽으로 차례로 비웁니다. 앱의 캐시부터 비우면 다른 캐시에 남은 이전 IP를 다시 받아 옵니다."
tags: [DNS 캐시, systemd-resolved, nscd, NodeLocal DNSCache, CoreDNS, JVM]
needs: [dns-ttl, nss-order]
next: [coredns-ndots]
sources:
  - { t: "OpenJDK 25 java.security, networkaddress.cache.ttl 기본 30초", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/conf/security/java.security#L327-L364" }
  - { t: "glibc 2.43 소스, getaddrinfo가 nscd 캐시를 먼저 묻는 부분", u: "https://sourceware.org/git/?p=glibc.git;a=blob;f=nss/getaddrinfo.c;hb=refs/tags/glibc-2.43#l479" }
  - { t: "systemd 263 소스, resolvectl의 Data from 줄", u: "https://github.com/systemd/systemd/blob/v263/src/resolve/resolvectl.c#L218-L256" }
  - { t: "쿠버네티스 v1.38.0, NodeLocal DNSCache의 Corefile", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cluster/addons/dns/nodelocaldns/nodelocaldns.yaml" }
  - { t: "CoreDNS v1.15.0 cache 플러그인, 최대 TTL과 최소 5초", u: "https://github.com/coredns/coredns/blob/v1.15.0/plugin/cache/README.md" }
---

`api.example.com`의 A 레코드를 `192.0.2.10`에서 `192.0.2.20`으로 바꿨습니다. DNS 응답을 저장해도 되는 시간(TTL)은 60초입니다. `dig`로 권한 DNS 서버에 직접 물어보면 새 IP가 나옵니다. 그런데 파드에서 실행 중인 자바 앱은 1분이 지나도 이전 서버에 새 연결을 맺습니다.

## DNS 응답은 어디에 남을까요?

앱이 이름을 찾으면 답은 여러 곳을 거쳐 옵니다. 각 층은 받은 답을 따로 저장해 둡니다. 아래 그림은 서버와 쿠버네티스 파드에서 각각 외부 도메인을 조회하는 과정을 보여 줍니다. 쿠버네티스에서는 kubeadm v1.38.0과 NodeLocal DNSCache의 기본 설정을 기준으로 삼았습니다.

```compare
title: 자바 앱이 외부 이름을 찾을 때 지나는 캐시
panels:
  - t: 서버에서 도는 앱
    tone: blue
    steps:
      - JVM | 기본 30초
      - glibc | 캐시 없음
      - nscd 또는 systemd-resolved | 켜 둔 경우, DNS의 TTL대로
      - 재귀 DNS 서버 | DNS의 TTL대로
  - t: 파드에서 도는 앱
    tone: green
    steps:
      - JVM | 기본 30초
      - glibc | 캐시 없음
      - NodeLocal DNSCache | 최대 30초
      - 재귀 DNS 서버 | DNS의 TTL대로
    note: NodeLocal DNSCache가 없으면 그 자리에 CoreDNS(최대 30초)가 들어갑니다.
```

자바 가상 머신(JVM)에서는 `InetAddress`가 조회한 주소를 저장합니다. [OpenJDK 25 기본값](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/conf/security/java.security#L327-L364)은 30초입니다. 남은 TTL과 관계없이 주소를 받은 시점부터 30초를 셉니다. 주소를 찾지 못한 결과도 10초 동안 저장합니다.

glibc의 `getaddrinfo()`는 [`/etc/nsswitch.conf`에 지정한 순서](/posts/nss-order/)대로 주소를 찾습니다. 조회 결과를 직접 저장하지는 않습니다. 다만 이름 조회 결과를 저장해 두는 서비스인 nscd가 실행 중이면 먼저 nscd의 캐시를 확인합니다.

nscd는 DNS 응답의 TTL만큼 주소를 저장합니다. TTL을 받지 못하면 설정 파일의 `positive-time-to-live` 값을 씁니다. glibc에서 제공하는 예시 설정에서는 이 값이 3600초입니다. systemd-resolved도 TTL에 따라 응답을 저장하되, 최대 2시간까지만 보관합니다.

쿠버네티스에서 NodeLocal DNSCache는 노드마다 하나씩 실행되는 DNS 캐시입니다. 클러스터 외부 도메인에는 `cache 30` 설정을 씁니다. TTL이 30초보다 길어도 응답을 30초까지만 저장합니다.

기본 설정에서 NodeLocal DNSCache는 외부 도메인을 조회할 때 CoreDNS를 거치지 않습니다. 노드에서 물려받은 `/etc/resolv.conf`에 적힌 DNS 서버에 직접 묻습니다.

NodeLocal DNSCache가 없으면 CoreDNS가 같은 `cache 30` 설정으로 외부 도메인의 응답을 저장합니다. kubeadm v1.32부터는 기본 설정에서 CoreDNS가 클러스터 내부 도메인(`cluster.local`)의 응답을 저장하지 않습니다.

## TTL이 60초인데 왜 89초까지 이전 IP를 쓸까요?

재귀 DNS 서버가 이전 IP를 받았을 때를 0초로 잡습니다. 그 직후 A 레코드를 바꿨다고 가정합니다. 50초에 NodeLocal DNSCache가 재귀 DNS 서버에 같은 도메인의 주소를 묻습니다. 이때 받은 응답의 TTL은 10초 남아 있습니다. 59초에는 JVM이 NodeLocal DNSCache에 주소를 묻습니다.

```spans
title: TTL 60초짜리 옛 IP가 남는 시간
axis: { from: 0, to: 90, step: 15, unit: 초 }
rows:
  - t: 재귀 DNS 서버
    bars: [{ from: 0, to: 60, t: 옛 IP, tone: orange }]
  - t: NodeLocal
    bars: [{ from: 50, to: 60, t: 남은 10초, tone: orange }]
  - t: JVM
    bars: [{ from: 59, to: 89, t: 옛 IP 30초, tone: red }]
foot: NodeLocal DNSCache는 50초에, JVM은 59초에 물었다고 가정했습니다.
```

DNS 서버끼리는 응답을 보낼 때 남은 TTL을 함께 알려 줍니다. 그래서 NodeLocal DNSCache는 60초에 이전 IP를 캐시에서 지웁니다. 반면 JVM은 59초에 주소를 받은 시점부터 30초를 새로 셉니다. 따라서 앱은 `59 + 30 = 89`초까지 이전 IP를 씁니다.

남은 TTL이 아주 짧을 때는 캐시의 최소 저장 시간도 영향을 줍니다. NodeLocal DNSCache와 CoreDNS가 쓰는 `cache` 플러그인은 응답을 최소 5초 동안 저장합니다. TTL이 2초밖에 남지 않은 응답도 5초 동안 저장하므로 새 IP를 받는 시점이 늦어질 수 있습니다.

각 캐시는 도메인 이름이 존재하지 않는다는 응답(NXDOMAIN)도 저장합니다. [TTL 글](/posts/dns-ttl/)에서는 SOA 레코드의 값으로 재귀 DNS 서버가 이 응답을 얼마나 오래 저장하는지 계산했습니다.

## 재귀 DNS 서버부터 캐시를 비웁니다

JVM 캐시부터 비우면 NodeLocal DNSCache나 재귀 DNS 서버에 남은 옛 답을 다시 받아 와 그대로 저장합니다. 재귀 DNS 서버의 캐시를 비운 뒤에는 서버나 노드의 캐시를 비웁니다. 마지막으로 JVM의 캐시를 확인합니다.

재귀 DNS 서버에서는 `api.example.com`의 캐시만 지웁니다. BIND를 쓰면 `sudo rndc flushname api.example.com`을 실행합니다. Unbound를 쓰면 `sudo unbound-control flush api.example.com`을 실행합니다.

systemd-resolved를 쓰는 서버에서는 다음 명령으로 캐시를 비우기 전후에 응답이 어디서 왔는지 확인합니다. 아래는 systemd 263 소스에 나온 `resolvectl` 출력 형식에 맞춘 예시입니다. 조회 시간이 나오는 줄은 `...`로 줄였습니다.

```console
$ resolvectl query api.example.com
api.example.com: 192.0.2.10                                 -- link: eth0
...
-- Data from: cache
$ sudo resolvectl flush-caches
$ resolvectl query api.example.com
api.example.com: 192.0.2.20                                 -- link: eth0
...
-- Data from: network
```

첫 조회에서 `Data from: cache`는 systemd-resolved가 저장해 둔 응답을 썼다는 뜻입니다. 캐시를 비우고 다시 조회하면 `Data from: network`가 나옵니다. 이번에는 DNS 서버에서 새 IP를 받아 왔습니다.

nscd를 쓰는 서버에서는 `sudo nscd -i hosts`로 이름 캐시를 비웁니다.

NodeLocal DNSCache와 CoreDNS가 쓰는 `cache` 플러그인 문서에는 캐시를 비우는 명령이 없습니다. 앞서 본 설정에서는 외부 도메인의 응답을 최대 30초 동안 저장하므로 30초를 기다립니다. 캐시를 비우려고 DNS 파드를 재시작하면 그동안 DNS 조회가 실패할 수 있습니다.

JVM에도 캐시를 비우는 명령이 없습니다. 기본 설정에서는 주소를 저장하고 30초가 지나면 다시 조회합니다. 다만 컨테이너 이미지에 따라 설정값이 다를 수 있습니다.

파드 안에서 다음 명령으로 설정 파일을 확인합니다. `JAVA_HOME`이 비어 있으면 명령의 `$JAVA_HOME` 자리에 JDK를 설치한 경로를 넣습니다. 아래는 OpenJDK 25 소스의 `java.security` 파일에서 발췌한 내용입니다.

```console
$ grep 'networkaddress.cache' "$JAVA_HOME/conf/security/java.security"
#networkaddress.cache.ttl=-1
#networkaddress.cache.stale.ttl=0
networkaddress.cache.negative.ttl=10
```

첫 줄처럼 맨 앞에 `#`이 붙으면 주석이므로 기본값인 30초가 그대로 적용됩니다. 다만 JVM 실행 옵션(`-Dsun.net.inetaddr.ttl` 등)이나 앱 코드에서 이 값을 바꿀 수 있습니다.

첫 줄의 주석을 풀어 값을 `-1`로 설정하면 JVM은 종료될 때까지 처음 찾은 주소를 씁니다. 이때는 앱을 다시 시작해야 새 IP를 찾습니다.

> [!WARNING]
> 캐시를 모두 비워도 앱이 이전 서버와 이미 맺은 연결은 끊기지 않습니다. 앱이 새로 연결할 때 새 IP를 쓰는지는 앱의 접속 기록에서 따로 확인합니다.
