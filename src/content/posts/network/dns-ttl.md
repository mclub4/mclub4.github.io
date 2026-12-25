---
title: "DNS를 바꿨는데 왜 아직 옛 서버로 갈까, TTL과 겹겹의 캐시"
description: "TTL을 세는 방식과 서버를 옮기기 전에 TTL을 낮추는 순서, 앱까지 이어진 DNS 캐시가 옛 IP를 얼마나 오래 쓰고 어떤 순서로 비우는지 다룹니다."
category: network
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "옛 IP는 보통 리졸버마다 답을 받은 시점부터 TTL만큼 남으므로, 권한 서버마다 낮춘 TTL로 답하는지 확인하고 원래 TTL만큼 기다린 뒤 IP를 바꿉니다."
  - "기본 설정의 JVM은 남은 TTL과 관계없이 주소를 30초 저장하므로, TTL이 60초여도 앱은 90초 가까이 옛 IP를 쓸 수 있습니다."
  - "캐시는 재귀 DNS 서버에서 앱 쪽으로 차례로 비우고, 앱이 옛 서버와 이미 맺은 연결은 DNS와 따로 확인합니다."
tags: [DNS, TTL, dig, DNS 캐시, NodeLocal DNSCache, JVM]
needs: [url-to-page]
next: [nss-order, coredns-ndots, l4-l7, k8s-2027-stack, domain-hold]
sources:
  - { t: "Domain Name Sanity 4장, dig 연속 조회 예시", u: "https://books.thoughtbot.com/assets/domain-name-sanity.pdf#page=38" }
  - { t: "BIND 9 매뉴얼, dig로 서버 지정하기와 출력 옵션", u: "https://bind9.readthedocs.io/en/v9.20.32/manpages.html" }
  - { t: "OpenJDK 25 java.security, networkaddress.cache.ttl 기본 30초", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/java.base/share/conf/security/java.security#L327-L364" }
  - { t: "쿠버네티스 v1.38.0, NodeLocal DNSCache의 Corefile", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cluster/addons/dns/nodelocaldns/nodelocaldns.yaml" }
  - { t: "systemd 263 소스, resolvectl의 Data from 줄", u: "https://github.com/systemd/systemd/blob/v263/src/resolve/resolvectl.c#L218-L256" }
---

웹사이트를 새 서버로 옮겼습니다. 내 컴퓨터에서는 새 화면이 뜨는데 옆자리 동료가 열면 옛 화면이 뜹니다. 권한 DNS 서버에 직접 물어보면 새 IP가 나옵니다. 그런데 파드에서 도는 자바 앱은 1분이 지나도 옛 서버에 새 연결을 맺습니다.

## 같은 주소를 두 번 물어봅니다

서버를 옮기면서 A 레코드(이름에 연결한 IPv4 주소)를 새 서버의 IP로 바꿨습니다.

`dig`에 `+noall +answer`를 붙이면 답만 보입니다. 옛 화면이 뜨는 컴퓨터에서 A 레코드를 두 번 조회합니다. `example.com` 자리에는 옮긴 도메인을 넣습니다. 《Domain Name Sanity》의 출력에서 이름과 IP를 예시용으로 바꿨습니다.

```console
$ dig example.com A +noall +answer
example.com.    127    IN    A    192.0.2.10
$ dig example.com A +noall +answer
example.com.    125    IN    A    192.0.2.10
```

IP는 같은데 두 번째 칸이 127에서 125로 줄었습니다. 이 숫자가 **TTL**, 곧 받은 답을 저장해 두고 다시 써도 되는 시간(초)입니다. 두 번째 125는 옛 IP를 125초 더 써도 된다는 뜻입니다.

## 누가 옛 IP를 기억할까

받은 답을 다음에 쓰려고 저장해 두는 곳이 캐시입니다. 내 컴퓨터는 보통 재귀 리졸버에 묻습니다. 재귀 리졸버는 내 컴퓨터를 대신해 여러 DNS 서버에 물어 답을 찾아 줍니다. 다른 리졸버에 맡기지 않는 리졸버는 캐시가 비면 루트 서버부터 묻습니다. 그다음 `.com` 같은 최상위 도메인(TLD) 서버를 거쳐 A 레코드를 가진 권한 서버까지 갑니다.

```seq
title: 리졸버가 처음부터 주소를 찾을 때
actors: [내 컴퓨터, 재귀 리졸버, 루트, .com TLD, 권한 서버]
msgs:
  - { from: 내 컴퓨터, to: 재귀 리졸버, t: example.com의 IP는? }
  - { from: 재귀 리졸버, to: 루트, t: .com은 어디에 묻나요? }
  - { from: 루트, to: 재귀 리졸버, t: .com 서버 목록, dash: true }
  - { from: 재귀 리졸버, to: .com TLD, t: example.com은 어디에 묻나요? }
  - { from: .com TLD, to: 재귀 리졸버, t: 권한 서버 목록, dash: true }
  - { from: 재귀 리졸버, to: 권한 서버, t: example.com의 A 레코드는? }
  - { from: 권한 서버, to: 재귀 리졸버, t: IP와 TTL, tone: blue, dash: true }
  - { from: 재귀 리졸버, to: 내 컴퓨터, t: IP와 TTL, tone: blue, dash: true }
  - { gap: TTL이 끝나기 전에 같은 리졸버에 다시 조회 }
  - { from: 내 컴퓨터, to: 재귀 리졸버, t: example.com의 IP는? }
  - { from: 재귀 리졸버, to: 내 컴퓨터, t: IP와 남은 TTL, tone: orange, dash: true }
```

두 번째 질문은 권한 서버까지 가지 않습니다. 다른 사람이 먼저 물어 리졸버에 답이 남아 있어도 같습니다.

## TTL은 언제부터 셀까

TTL이 10분이고, 리졸버 두 곳이 옛 IP를 각각 9시와 9시 5분에 받았다고 해 보겠습니다. 9시 8분에 권한 서버의 A 레코드를 바꿉니다. 9시 12분에 물으면 첫 번째 리졸버는 9시 10분에 TTL이 끝나 다시 받은 새 IP를 줍니다. 두 번째 리졸버는 옛 IP를 3분 더 씁니다. **각자 답을 받은 시각**부터 10분을 세기 때문입니다.

권한 서버가 응답하지 않으면 일부 리졸버는 [RFC 8767](https://www.rfc-editor.org/rfc/rfc8767.html)에 따라 TTL이 끝난 옛 답을 계속 주기도 합니다.

## IP를 바꾸기 전에 TTL부터 낮춥니다

TTL을 1시간에서 60초로 낮추려고 합니다. IP와 TTL을 한꺼번에 바꾸면 1초 전에 옛 IP를 받은 리졸버에는 59분 59초가 남습니다.

1. 옛 IP를 그대로 두고 TTL만 60초로 낮춥니다.
2. 모든 권한 서버가 60초로 답하는지 확인합니다. 이때부터 **원래 TTL인 1시간**을 기다립니다.
3. A 레코드를 새 IP로 바꿉니다. TTL은 60초로 둡니다.
4. 양쪽 서버의 접속 기록을 봅니다. 요청이 새 서버로 옮겨 가고 오류가 없으면 TTL을 원래대로 돌립니다.

2단계에서는 먼저 내 PC에서 권한 서버 이름을 담은 NS 레코드를 찾습니다. 여기서는 `example.com` 자체의 A 레코드를 바꿉니다. 아래 출력은 BIND 9 매뉴얼과 `dig` 소스 코드의 형식을 따른 예시입니다.

```console
$ dig example.com NS +short
ns1.example.com.
ns2.example.com.
```

`@` 뒤에 서버 이름을 쓰면 `dig`가 그 서버에 직접 묻습니다. `+norecurse`로 재귀 조회를 끄고 `+comments`로 `flags` 줄도 봅니다. 내 PC에서 목록의 이름을 하나씩 넣어 조회합니다. 첫 서버의 답을 줄인 예시입니다.

```console
$ dig @ns1.example.com. example.com A +norecurse +noall +comments +answer
...
;; flags: qr aa; ...
...
example.com.    60    IN    A    192.0.2.10
```

`aa`는 이 이름의 권한 서버로서 답했다는 표시입니다. 두 서버의 답에 모두 `aa`와 옛 IP, TTL 60초가 보이면 그때부터 1시간을 기다립니다. 3단계에서 IP를 바꾼 뒤에도 내 PC에서 같은 명령으로 묻습니다. 새 IP가 보이는 예시입니다.

```console
$ dig @ns1.example.com. example.com A +norecurse +noall +comments +answer
...
;; flags: qr aa; ...
...
example.com.    60    IN    A    192.0.2.20
```

> [!WARNING]
> 새 이름을 등록하기 전에 ‘그런 이름이 없다’는 답(NXDOMAIN)을 받으면 리졸버와 그 앞의 캐시도 이 답을 저장할 수 있습니다. 응답에 담긴 SOA 레코드의 TTL과 그 안의 `MINIMUM` 값 중 작은 쪽이 이 답의 TTL입니다([RFC 2308 5절](https://www.rfc-editor.org/rfc/rfc2308.html#section-5)). 뒤늦게 추가한 A 레코드의 TTL을 낮춰도 앞서 받은 답의 TTL은 줄지 않습니다.

## 권한 서버는 새 IP를 주는데 앱만 옛 서버로 갈 때

먼저 앱이 옛 서버에 **새로 연결하는지** 봅니다. 앱이 HTTP/1.1로 서버에 직접 요청을 보내는 경우입니다. 같은 시간대에 앱이 옛 IP로 연 TCP 연결 수와 옛 서버가 이 앱에서 새로 받은 연결 수를 비교합니다. 새 연결 없이 요청만 계속 찍히면 커넥션 풀에 남은 예전 연결을 다시 쓰고 있습니다. 이때는 커넥션 풀의 연결 최대 수명을 확인합니다([.NET HttpClient의 예](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)).

새 연결이 옛 IP로 간다면 앱과 재귀 리졸버 사이의 캐시를 봅니다. 쿠버네티스는 kubeadm v1.38.0과 NodeLocal DNSCache의 기본 설정을 기준으로 삼았습니다.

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

자바 가상 머신(JVM)에서는 `InetAddress`가 조회한 주소를 저장합니다. OpenJDK 25의 기본값은 30초이고, 남은 TTL과 관계없이 주소를 받은 시점부터 셉니다. 주소를 찾지 못한 결과도 10초 동안 저장합니다.

glibc의 `getaddrinfo()`는 [`/etc/nsswitch.conf`에 적은 순서](/posts/nss-order/)대로 주소를 찾고, 결과를 직접 저장하지는 않습니다. 다만 이름 조회 결과를 저장하는 서비스인 nscd가 실행 중이면 [nscd의 캐시를 먼저 확인합니다](https://sourceware.org/git/?p=glibc.git;a=blob;f=nss/getaddrinfo.c;hb=refs/tags/glibc-2.43#l479). nscd는 DNS 응답의 TTL만큼 저장하고, TTL을 받지 못하면 `positive-time-to-live` 값(glibc 예시 설정은 3600초)을 씁니다. systemd-resolved도 TTL대로 저장하되 최대 2시간까지만 둡니다.

NodeLocal DNSCache는 노드마다 하나씩 도는 DNS 캐시입니다. 클러스터 밖 도메인에는 `cache 30` 설정을 써서 TTL이 더 길어도 30초까지만 저장합니다. 기본 설정에서는 이런 도메인을 CoreDNS를 거치지 않고, 노드에서 물려받은 `/etc/resolv.conf`의 DNS 서버에 직접 묻습니다. NodeLocal DNSCache가 없으면 CoreDNS가 같은 `cache 30`으로 저장합니다. kubeadm v1.32부터 기본 설정의 CoreDNS는 `cluster.local` 응답을 저장하지 않습니다.

## TTL이 60초인데 왜 89초까지 옛 IP를 쓸까

앞의 순서대로 TTL을 60초로 낮췄고, 재귀 DNS 서버가 옛 IP를 받은 직후(0초) A 레코드를 바꿨다고 해 봅니다. 50초에 NodeLocal DNSCache가 재귀 DNS 서버에 물어 TTL이 10초 남은 답을 받습니다. 59초에는 JVM이 NodeLocal DNSCache에 묻습니다.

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

DNS 서버끼리는 남은 TTL을 함께 넘기므로 NodeLocal DNSCache는 60초에 옛 IP를 지웁니다. JVM은 59초부터 30초를 새로 세므로 앱은 `59 + 30 = 89`초까지 옛 IP를 씁니다.

남은 TTL이 아주 짧으면 최소 저장 시간도 끼어듭니다. NodeLocal DNSCache와 CoreDNS가 쓰는 [`cache` 플러그인](https://github.com/coredns/coredns/blob/v1.15.0/plugin/cache/README.md)은 응답을 최소 5초 저장합니다. TTL이 2초 남은 응답도 5초 동안 둡니다.

## 재귀 DNS 서버부터 캐시를 비웁니다

JVM 캐시부터 비우면 NodeLocal DNSCache나 재귀 DNS 서버에 남은 옛 답을 다시 받아 저장합니다. 그래서 재귀 DNS 서버, 서버나 노드의 캐시, JVM 순서로 비웁니다.

재귀 DNS 서버에서는 `example.com`의 캐시만 지웁니다. BIND는 `sudo rndc flushname example.com`, Unbound는 `sudo unbound-control flush example.com`을 실행합니다.

systemd-resolved를 쓰는 서버에서는 비우기 전후에 응답의 출처를 봅니다. systemd 263 소스의 `resolvectl` 출력 형식에 맞춘 예시이고, 조회 시간 줄은 `...`로 줄였습니다.

```console
$ resolvectl query example.com
example.com: 192.0.2.10                                     -- link: eth0
...
-- Data from: cache
$ sudo resolvectl flush-caches
$ resolvectl query example.com
example.com: 192.0.2.20                                     -- link: eth0
...
-- Data from: network
```

`Data from: cache`는 저장해 둔 응답을 썼다는 뜻입니다. 비운 뒤에는 `Data from: network`와 함께 새 IP가 나옵니다. nscd를 쓰는 서버에서는 `sudo nscd -i hosts`로 이름 캐시를 비웁니다.

`cache` 플러그인 문서에는 캐시를 비우는 명령이 없습니다. 클러스터 밖 도메인은 최대 30초만 저장하므로 30초를 기다립니다. 캐시를 비우려고 DNS 파드를 재시작하면 그동안 DNS 조회가 실패할 수 있습니다.

JVM에도 캐시를 비우는 명령이 없고, 기본 설정이면 30초 뒤에 다시 조회합니다. 컨테이너 이미지마다 설정이 다를 수 있으니 파드 안에서 설정 파일을 확인합니다. `JAVA_HOME`이 비어 있으면 그 자리에 JDK 설치 경로를 넣습니다. 아래는 OpenJDK 25 소스의 `java.security`에서 발췌한 내용입니다.

```console
$ grep 'networkaddress.cache' "$JAVA_HOME/conf/security/java.security"
#networkaddress.cache.ttl=-1
#networkaddress.cache.stale.ttl=0
networkaddress.cache.negative.ttl=10
```

첫 줄은 `#`으로 시작하는 주석이므로 기본값 30초가 적용됩니다. JVM 실행 옵션(`-Dsun.net.inetaddr.ttl` 등)이나 앱 코드에서도 이 값을 바꿀 수 있습니다. 주석을 풀어 `-1`로 두면 JVM은 종료될 때까지 처음 찾은 주소를 쓰므로, 앱을 다시 시작해야 새 IP를 찾습니다.

> [!WARNING]
> 캐시를 모두 비워도 앱이 옛 서버와 이미 맺은 연결은 끊기지 않습니다. 새 연결에 새 IP를 쓰는지는 앱의 접속 기록에 남은 새 연결의 목적지 IP로 따로 확인합니다.
