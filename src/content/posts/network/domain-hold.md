---
title: "레코드는 그대로인데 왜 도메인이 가끔 안 풀릴까"
description: "DNS 레코드를 바꾸지 않았는데 도메인 조회가 가끔 실패할 때, 상위 영역의 위임과 등록 상태의 hold를 확인합니다."
category: network
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "레코드는 권한 서버가 답하지만, 그 서버를 알려 주는 위임은 레지스트리가 .com 같은 TLD 서버에 싣습니다. 등록 상태에 clientHold나 serverHold가 붙으면 레지스트리가 위임을 빼서 레코드가 그대로여도 조회가 실패합니다."
  - "위임 정보(NS)를 캐시에 둔 리졸버는 그 TTL이 끝날 때까지 답을 받으므로, 처음에는 일부 조회만 실패합니다."
  - "TLD 서버가 NXDOMAIN으로 답하고 RDAP 응답의 status에 hold가 있으면 등록 대행사에 풀어 달라고 합니다."
tags: [DNS, 도메인, clientHold, RDAP, NXDOMAIN, dig]
needs: [dns-ttl, nss-order]
next: [blackbox-probe, cert-lifetime]
sources:
  - { t: "당근 기술 블로그, DNS 응답부터 도메인 만료까지", u: "https://medium.com/daangn/dns-%EC%9D%91%EB%8B%B5%EB%B6%80%ED%84%B0-%EB%8F%84%EB%A9%94%EC%9D%B8-%EB%A7%8C%EB%A3%8C%EA%B9%8C%EC%A7%80-%EB%8B%B9%EA%B7%BC%EC%9D%98-%EB%8F%84%EB%A9%94%EC%9D%B8-%EB%AA%A8%EB%8B%88%ED%84%B0%EB%A7%81-%EA%B5%AC%EC%B6%95%EA%B8%B0-cb4d2d5d89dd" }
  - { t: "ICANN, EPP 상태 코드의 뜻과 할 일", u: "https://www.icann.org/resources/pages/epp-status-codes-2014-06-16-en" }
  - { t: "RFC 5731 2.3절, clientHold와 serverHold", u: "https://www.rfc-editor.org/rfc/rfc5731.html#section-2.3" }
  - { t: "RFC 9083, RDAP 응답의 status와 events", u: "https://www.rfc-editor.org/rfc/rfc9083.html#section-4.6" }
  - { t: "RFC 9224, IANA 목록에서 RDAP 주소 찾기", u: "https://www.rfc-editor.org/rfc/rfc9224.html#section-4" }
---

같은 사무실에서도 어떤 사람에게만 서비스가 열리지 않는다는 신고가 들어옵니다. DNS 관리 화면의 레코드는 몇 달째 그대로입니다.

어느 회사의 [사고 보고서](https://medium.com/daangn/dns-%EC%9D%91%EB%8B%B5%EB%B6%80%ED%84%B0-%EB%8F%84%EB%A9%94%EC%9D%B8-%EB%A7%8C%EB%A3%8C%EA%B9%8C%EC%A7%80-%EB%8B%B9%EA%B7%BC%EC%9D%98-%EB%8F%84%EB%A9%94%EC%9D%B8-%EB%AA%A8%EB%8B%88%ED%84%B0%EB%A7%81-%EA%B5%AC%EC%B6%95%EA%B8%B0-cb4d2d5d89dd)에서는 원인이 등록 대행사가 도메인에 건 정지 상태(clientHold)였고, 찾는 데 신고 뒤 약 두 시간이 걸렸습니다. 이 글의 명령으로 `.com` 서버가 내 도메인을 안내하는지, 등록 상태에 정지가 걸렸는지 확인합니다.

## 공개 리졸버 두 곳의 답이 다릅니다

재귀 리졸버는 내 컴퓨터 대신 여러 DNS 서버에 물어 답을 찾아 주는 서버입니다. 내 PC의 터미널에서 Google(8.8.8.8)과 Cloudflare(1.1.1.1)의 공개 리졸버에 A 레코드(이름에 연결한 IPv4 주소)를 묻습니다. `example.com` 자리에는 문제의 도메인을 넣습니다.

`+noall +comments +answer`는 머리 줄과 답만, `+nottlid`는 TTL 숫자를 빼고 보여 줍니다. 출력은 [dig 매뉴얼](https://bind9.readthedocs.io/en/v9.20.32/manpages.html#dig-dns-lookup-utility)과 [소스](https://gitlab.isc.org/isc-projects/bind9/-/blob/v9.20.32/bin/dig/dig.c#L883)의 형식을 따른 예시이고, 줄인 곳은 `...`로 적었습니다.

```console
$ dig @8.8.8.8 example.com A +noall +comments +answer +nottlid
...
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: ...
...
example.com.		IN	A	192.0.2.10
$ dig @1.1.1.1 example.com A +noall +comments +answer +nottlid
...
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: ...
...
```

응답 코드인 `status`의 NOERROR는 정상 응답, NXDOMAIN은 그런 이름이 없다는 뜻입니다. 레코드를 지우지 않았는데 한쪽은 이름이 없다고 합니다.

## 레코드와 위임은 다른 곳에 있습니다

A 레코드는 권한 서버에 있습니다. 권한 서버는 도메인의 레코드를 직접 들고 답하는 DNS 서버이고, DNS 관리 화면은 이 서버의 내용을 고칩니다.

리졸버는 권한 서버를 찾으려고 먼저 `.com` 같은 최상위 도메인(TLD) 서버에 묻습니다. TLD 서버는 `example.com`을 어느 서버에 물을지 NS 레코드로 알려 줍니다. 이 안내가 위임입니다. 위임은 TLD를 관리하는 레지스트리(`.com`은 Verisign)가 싣습니다. 도메인을 판 등록 대행사(registrar)가 레지스트리에 등록을 요청합니다.

[RFC 5731](https://www.rfc-editor.org/rfc/rfc5731.html#section-2.3)은 도메인 상태에 `clientHold`나 `serverHold`가 있으면 위임을 게시하지 않는다고 정합니다. `client`로 시작하는 상태는 등록 대행사가, `server`로 시작하는 상태는 레지스트리가 붙입니다.

```compare
title: hold가 붙으면 권한 서버까지 가지 못합니다
panels:
  - t: 평소
    tone: green
    steps:
      - .com 서버 | example.com의 NS를 알려 줌
      - 권한 서버 | A 레코드로 답함
      - 리졸버 | IP를 돌려줌
  - t: hold가 붙음
    tone: red
    steps:
      - .com 서버 | 이 이름은 없다고 답함
      - 권한 서버 | 레코드는 그대로, 질문이 오지 않음
      - 리졸버 | NXDOMAIN을 돌려줌
```

## NS를 캐시에 둔 리졸버는 아직 답을 받습니다

리졸버는 받은 답을 TTL(저장해 두어도 되는 시간, 초) 동안 캐시(저장해 둔 답)에 둡니다. TLD 서버에게 받은 NS 레코드도 마찬가지입니다. [RFC 1034 5.3.3절](https://www.rfc-editor.org/rfc/rfc1034.html#section-5.3.3)의 리졸버는 캐시에 든 NS부터 찾으므로, NS가 남아 있으면 TLD 서버를 건너뛰고 권한 서버에 바로 묻습니다.

```seq
title: 같은 시각에 두 리졸버가 받는 답
actors: [리졸버 A, 리졸버 B, .com 서버, 권한 서버]
msgs:
  - { note: NS가 캐시에 남음, at: 리졸버 A, tone: green }
  - { from: 리졸버 A, to: 권한 서버, t: example.com의 A 레코드는? }
  - { from: 권한 서버, to: 리졸버 A, t: 192.0.2.10, tone: green, dash: true }
  - { note: NS의 TTL이 끝남, at: 리졸버 B, tone: orange }
  - { from: 리졸버 B, to: .com 서버, t: example.com은 어디에 묻나요? }
  - { from: .com 서버, to: 리졸버 B, t: NXDOMAIN, tone: red, dash: true }
```

리졸버마다 NS를 받은 시각이 달라서 실패가 시작되는 시각도 다릅니다. 그래서 장애가 '가끔'으로 보이고 시간이 갈수록 실패가 늘어납니다. TTL을 세는 방식은 [DNS TTL 글](/posts/dns-ttl/)에 있습니다.

## TLD 서버에 직접 물어봅니다

캐시를 거치지 않으려고 TLD 서버에 직접 묻습니다. `a.gtld-servers.net`은 `.com` 서버 13개 중 하나이고, 목록은 `dig com NS +short`로 봅니다. `+norecurse`는 대신 물어 달라는 요청을 끄고, `+authority`는 위임이 실리는 칸을 보여 줍니다. 내 PC에서 실행하면 hold가 붙은 도메인은 이렇게 나옵니다.

```console
$ dig @a.gtld-servers.net. example.com NS +norecurse +noall +comments +authority +nottlid
...
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: ...
...
;; AUTHORITY SECTION:
com.			IN	SOA	a.gtld-servers.net. nstld.verisign-grs.com. ...
```

`.com` 서버가 맡은 이름 목록(영역)에 `example.com`이 없다는 답입니다. SOA 레코드는 그 영역의 기본 정보입니다. 위임이 살아 있으면 NOERROR와 NS 레코드가 나옵니다.

## RDAP으로 등록 상태를 읽습니다

RDAP은 도메인 등록 정보를 HTTPS로 묻고 JSON(이름과 값을 짝지은 텍스트)으로 받는 프로토콜입니다. TLD마다 물을 주소는 IANA [목록](https://data.iana.org/rdap/dns.json)에 있습니다. 내 PC에서 curl과, JSON에서 칸을 골라 주는 jq로 `com`의 주소를 찾습니다. 출력은 2026년 12월 2일 판 목록의 값입니다.

```console
$ curl -fsS https://data.iana.org/rdap/dns.json |
  jq -r '.services[] | select(.[0] | any(. == "com")) | .[1][0]'
https://rdap.verisign.com/com/v1/
```

주소 뒤에 `domain/`과 도메인 이름을 붙여 같은 PC에서 묻습니다. RFC 9083의 응답 형식을 따른 예시입니다.

```console
$ curl -fsS https://rdap.verisign.com/com/v1/domain/example.com | jq '.status'
[
  "client hold"
]
```

RDAP은 clientHold를 `client hold`, serverHold를 `server hold`로 적습니다([RFC 8056](https://www.rfc-editor.org/rfc/rfc8056.html#section-2)). 등록되지 않은 도메인이면 레지스트리가 [404](https://www.rfc-editor.org/rfc/rfc7480.html#section-5.3)로 답합니다. 목록에 없는 TLD(12월 판에는 `.io`)는 레지스트리 웹사이트에서 찾습니다.

## 등록 대행사에 hold를 풀어 달라고 합니다

[ICANN 안내](https://www.icann.org/resources/pages/epp-status-codes-2014-06-16-en)에 따르면 clientHold는 주로 법적 분쟁, 요금 미납, 삭제 예정일 때 붙습니다. 사고 보고서는 이메일 인증을 마치지 않은 경우도 듭니다. 문제를 해결하고 대행사에 hold를 지워 달라고 합니다. `server hold`는 등록 대행사를 통해 레지스트리에 이유를 묻습니다.

풀린 뒤 내 PC에서 앞의 두 명령을 다시 실행합니다. 같은 형식의 예시입니다. 다른 상태가 없으면 RDAP에는 `active`만 남고, `ns1.example.net.` 자리에는 내 권한 서버가 나옵니다.

```console
$ curl -fsS https://rdap.verisign.com/com/v1/domain/example.com | jq '.status'
[
  "active"
]
$ dig @a.gtld-servers.net. example.com NS +norecurse +noall +comments +authority +nottlid
...
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: ...
...
;; AUTHORITY SECTION:
example.com.		IN	NS	ns1.example.net.
example.com.		IN	NS	ns2.example.net.
```

그사이 NXDOMAIN을 받은 리졸버는 SOA 레코드가 정한 시간만큼 그 답을 캐시에 둡니다([RFC 2308 5절](https://www.rfc-editor.org/rfc/rfc2308.html#section-5)). 그동안 일부 조회는 계속 실패할 수 있습니다.

## 등록 상태와 만료일을 매일 봅니다

hold는 레코드만 봐서는 보이지 않으니 등록 상태와 만료일을 정기적으로 읽습니다. 아래 스크립트는 hold가 있거나 만료까지 7일이 안 남았으면 1, 확인하지 못하면 2로 끝납니다.

점검 서버(리눅스)의 Bash에서 빈 작업 폴더에 저장합니다. curl, jq, GNU `date`가 필요하고, 인자는 `api.example.com`이 아닌 등록한 도메인입니다.

```bash
work=$(mktemp -d /tmp/domain-check.XXXXXXXX) && cd "$work" &&
cat > check-domain.sh <<'EOF'
domain=$1
base=$(curl -fsS https://data.iana.org/rdap/dns.json |
  jq -r --arg t "${domain##*.}" '.services[] | select(.[0] | any(. == $t)) | .[1][0]')
[ -n "$base" ] || { echo "$domain: RDAP 주소를 찾지 못함"; exit 2; }
rdap=$(curl -fsS "${base}domain/$domain") || { echo "$domain: RDAP 조회 실패"; exit 2; }

hold=$(jq -r '[.status[]? | select(test("hold"; "i"))] | join(", ")' <<<"$rdap")
if [ -n "$hold" ]; then echo "$domain: $hold"; exit 1; fi

expires=$(jq -r '.events[]? | select(.eventAction == "expiration") | .eventDate' <<<"$rdap")
[ -n "$expires" ] || { echo "$domain: 만료일 없음"; exit 2; }
left=$(( ($(date -d "$expires" +%s) - $(date +%s)) / 86400 ))
if [ "$left" -lt 7 ]; then echo "$domain: 만료까지 ${left}일"; exit 1; fi
echo "$domain: 정상"
EOF
```

`${domain##*.}`는 마지막 점 뒤의 TLD라서 `example.co.kr`이면 `kr`의 주소를 씁니다. 남은 초를 86,400으로 나눠 날수로 바꿉니다. 같은 폴더에서 실행하면 hold가 붙은 동안과 풀린 뒤에 아래처럼 찍습니다.

```console
$ bash check-domain.sh example.com; echo $?
example.com: client hold
1
$ bash check-domain.sh example.com; echo $?
example.com: 정상
0
```

레지스트리가 조회 횟수를 제한하기도 하니 스크립트를 점검용 폴더에 복사해 하루 한 번 돌리고, 종료 코드가 0이 아니면 알립니다. 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
