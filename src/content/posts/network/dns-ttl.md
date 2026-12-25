---
title: "DNS를 바꿨는데 아직 옛 서버로 가는 이유"
description: "같은 이름을 조회해도 사람마다 다른 IP를 받는 이유와 서버를 옮기기 전에 TTL을 낮추는 순서를 살펴봅니다."
category: network
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "이전 IP는 보통 답을 받은 시점부터 TTL만큼 쓸 수 있고, 갱신에 실패하면 더 오래 쓰기도 합니다."
  - "각 권한 서버가 낮춘 TTL로 답하는지 확인한 뒤 원래 TTL만큼 기다렸다가 IP를 바꿉니다."
  - "앱이 옛 서버와 맺어 둔 연결은 DNS의 TTL이 끝나도 그대로 남을 수 있습니다."
tags: [DNS, TTL, dig, A 레코드, 재귀 리졸버, NXDOMAIN]
needs: [url-to-page]
next: [dns-cache-layers, coredns-ndots, l4-l7, k8s-2027-stack]
sources:
  - { t: "Domain Name Sanity 4장, dig 연속 조회 예시", u: "https://books.thoughtbot.com/assets/domain-name-sanity.pdf#page=38" }
  - { t: "BIND 9 매뉴얼, dig로 서버 지정하기와 출력 옵션", u: "https://bind9.readthedocs.io/en/v9.20.32/manpages.html" }
  - { t: "RFC 8767, 갱신에 실패했을 때 만료된 답을 쓰는 조건", u: "https://www.rfc-editor.org/rfc/rfc8767.html" }
  - { t: "RFC 2308 5절, 없는 이름을 저장하는 시간", u: "https://www.rfc-editor.org/rfc/rfc2308.html#section-5" }
  - { t: ".NET HttpClient의 DNS 조회와 연결 수명", u: "https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines" }
---

웹사이트를 새 서버로 옮겼습니다. 내 컴퓨터에서 사이트를 열면 새 화면이 뜹니다. 그런데 옆자리 동료가 같은 주소를 열면 옛 화면이 뜹니다. 양쪽 서버의 접속 기록을 보니 아직 옛 서버로도 요청이 옵니다.

## 같은 주소를 두 번 물어봅니다

DNS는 `example.com` 같은 이름으로 서버의 IP 주소를 찾을 때 씁니다. 도메인 이름에 IPv4 주소를 연결하는 항목이 **A 레코드**입니다. 서버를 옮기면서 이 값을 새 서버의 IP로 바꿨습니다.

DNS 조회 도구인 `dig`에 `+noall +answer`를 붙이면 답만 보입니다. 아래 명령의 `example.com`은 옮길 사이트의 도메인으로 바꿉니다. 옛 화면이 뜨는 컴퓨터에서 A 레코드를 두 번 조회합니다. 《Domain Name Sanity》의 출력에서 이름과 IP를 예시용으로 바꿨습니다.

```console
$ dig example.com A +noall +answer
example.com.    127    IN    A    192.0.2.10
$ dig example.com A +noall +answer
example.com.    125    IN    A    192.0.2.10
```

맨 끝의 IP는 같은데 두 번째 칸이 127에서 125로 줄었습니다. 이 숫자가 **TTL**입니다. 받은 답을 저장해 두고 다시 써도 되는 시간을 초로 표시합니다. 두 번째로 물어봤을 때는 옛 IP를 쓸 시간이 125초 남아 있었습니다.

## 누가 옛 IP를 기억할까

한번 받은 답을 다음에 쓰려고 저장해 두는 곳을 캐시라고 합니다. 내 컴퓨터에 답이 없으면 재귀 리졸버에 물어봅니다. 재귀 리졸버는 내 컴퓨터를 대신해 여러 DNS 서버에 물어보고 답을 찾아 줍니다.

다른 리졸버에 조회를 맡기지 않고 직접 찾는 경우를 보겠습니다. 리졸버의 캐시까지 비어 있으면 루트 서버부터 찾아갑니다. 루트 서버는 맨 끝의 `.com`을 맡은 서버를 알려 줍니다. `.com` 같은 최상위 도메인을 줄여서 TLD라고 합니다. `.com` 서버에 물으면 `example.com`의 권한 서버를 알려 줍니다. 권한 서버는 우리가 바꾼 A 레코드를 가지고 있습니다.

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

그림 아래쪽을 보면 두 번째 질문은 권한 서버까지 가지 않습니다. 다른 사람이 먼저 물어본 덕에 리졸버에 답이 남아 있어도 마찬가지입니다.

## TTL은 언제부터 셀까

TTL이 10분이라고 해 보겠습니다. 리졸버 두 곳이 옛 IP를 각각 9시와 9시 5분에 받았습니다. 9시 8분에 권한 서버의 A 레코드를 바꿉니다.

```spans
title: 오전 9시부터 20분 동안 각 서버가 주는 답
axis: { from: 0, to: 20, step: 5, unit: 분 }
rows:
  - t: 권한 서버
    bars:
      - { from: 0, to: 8, t: 옛 IP, tone: orange }
      - { from: 8, to: 20, t: 새 IP, tone: green }
  - t: 리졸버 1
    bars:
      - { from: 0, to: 10, t: 옛 IP, tone: orange }
      - { from: 10, to: 20, t: 새 IP, tone: green }
  - t: 리졸버 2
    bars:
      - { from: 5, to: 15, t: 옛 IP, tone: orange }
      - { from: 15, to: 20, t: 새 IP, tone: green }
foot: 두 리졸버 모두 TTL 10분이 끝나자마자 다시 조회해 새 IP를 받는 경우입니다.
```

9시 12분에 두 곳에 물어보면 첫 번째 리졸버는 새 IP를 줍니다. 두 번째 리졸버는 옛 IP를 3분 더 쓸 수 있습니다. **각자 답을 받은 시각**부터 10분을 세기 때문입니다. 권한 서버에서 값을 바꿔도 두 곳에 저장된 답은 그대로입니다.

다만 권한 서버가 응답하지 않아 새 답을 받지 못할 때도 있습니다. 이때 일부 리졸버는 TTL이 끝난 뒤에도 저장해 둔 옛 IP를 줄 수 있습니다.

## IP를 바꾸기 전에 TTL부터 낮춥니다

이번에는 TTL을 1시간에서 60초로 낮추려고 합니다. IP와 TTL을 한꺼번에 바꿔도 1초 전에 옛 IP를 받은 리졸버에는 59분 59초가 남습니다.

1. 옛 IP를 그대로 두고 TTL만 60초로 낮춥니다.
2. 모든 권한 서버가 60초로 답하는지 확인합니다. 이때부터 **원래 TTL인 1시간**을 기다립니다.
3. A 레코드를 새 IP로 바꿉니다. TTL은 60초로 둡니다.
4. 양쪽 서버의 접속 기록을 봅니다. 요청이 새 서버로 옮겨 가고 오류가 없으면 TTL을 원래대로 돌립니다.

2단계에서는 먼저 도메인의 권한 서버 이름을 담은 NS 레코드를 찾습니다. 여기서는 `example.com` 자체의 A 레코드를 바꿉니다. 내 PC에서 다음과 같이 조회합니다. 아래 출력은 BIND 9 매뉴얼과 `dig` 소스 코드의 형식을 따른 예시입니다.

```console
$ dig example.com NS +short
ns1.example.com.
ns2.example.com.
```

`@` 뒤에 서버 이름을 쓰면 `dig`가 그 주소를 찾아 직접 물어봅니다. `+norecurse`로 재귀 조회를 끄고 `+comments`로 응답의 `flags` 줄도 봅니다. 내 PC에서 `@` 뒤에 목록의 이름을 하나씩 넣어 조회합니다. 첫 번째 서버의 답을 `dig` 소스 코드의 출력 형식에 맞춰 줄인 예시입니다.

```console
$ dig @ns1.example.com. example.com A +norecurse +noall +comments +answer
...
;; flags: qr aa; ...
...
example.com.    60    IN    A    192.0.2.10
```

`aa`는 이 이름의 권한 서버로서 답했다는 표시입니다. 두 서버의 답에 모두 `aa`와 옛 IP, TTL 60초가 보이면 그때부터 1시간을 기다립니다.

3단계에서 IP를 바꾼 뒤 내 PC에서 각 서버에 다시 묻습니다. 아래는 새 IP인 `192.0.2.20`이 보이는 예시로, 앞과 같은 `dig` 출력 형식을 따랐습니다.

```console
$ dig @ns1.example.com. example.com A +norecurse +noall +comments +answer
...
;; flags: qr aa; ...
...
example.com.    60    IN    A    192.0.2.20
```

권한 서버는 모두 새 IP를 주는데 처음처럼 `@` 없이 물었을 때만 옛 IP가 나오면 리졸버의 캐시를 확인합니다.

> [!WARNING]
> 새 이름을 등록하기 전에 ‘그런 이름이 없다’는 답(`NXDOMAIN`)을 받으면 리졸버는 이 답도 저장할 수 있습니다. 이때 응답에 담긴 관리 정보인 SOA 레코드를 봅니다. SOA 자체의 TTL과 그 안의 `MINIMUM` 값 중 작은 쪽이 이 답의 TTL입니다. 뒤늦게 추가한 A 레코드의 TTL을 낮춰도 앞서 받은 답의 TTL은 줄지 않습니다.

## dig에는 새 IP가 나오는데 앱은 왜 그대로일까

먼저 앱이 옛 서버에 **새로 연결하는지** 봅니다. 여기서는 앱이 HTTP/1.1로 서버에 직접 요청을 보냅니다. 같은 시간대에 앱이 옛 IP로 연 TCP 연결 수와 옛 서버가 이 앱에서 새로 받은 연결 수를 비교합니다.

앱이 옛 IP로 연결을 열었고 옛 서버에도 새 연결이 잡혔다면 앱이 주소를 따로 저장하는지 확인합니다. 예를 들어 자바의 `InetAddress`는 이름으로 찾은 IP를 저장합니다. 이 캐시를 언제 어떤 순서로 비우는지는 [DNS 캐시가 겹친 글](/posts/dns-cache-layers/)에 있습니다.

반대로 옛 서버로 가는 새 연결은 양쪽 기록에 없는데 이 앱의 요청은 계속 찍힐 수 있습니다. 이때는 이전부터 열려 있던 연결로 요청이 들어오는지 봅니다. 앱은 한 번 맺은 연결을 커넥션 풀에 모아 뒀다가 다시 쓰기도 합니다. 그 연결을 쓰면 주소를 다시 찾을 필요가 없습니다. 커넥션 풀에서 연결의 최대 수명을 확인합니다.
