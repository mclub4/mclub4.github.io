---
title: "응답은 돌아오는데 왜 밖에서는 NAT 뒤 서버에 접속할 수 없을까"
description: "NAT 뒤의 서버가 외부 API의 응답은 받으면서 집 PC의 연결 요청은 받지 못하는 이유를 연결 추적 표로 설명합니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "전이중(full duplex)은 이미 맺은 한 연결 안에서 두 방향으로 데이터가 함께 흐를 수 있다는 뜻입니다. 밖에서 새 연결을 시작할 수 있다는 뜻이 아닙니다."
  - "게이트웨이는 연결 기록을 보고 응답을 사내 서버로 돌려보냅니다. 집 PC의 새 연결 요청은 이 기록과 일치하지 않습니다. 그래서 게이트웨이는 안쪽의 어느 서버로 보낼지 모릅니다."
  - "밖에서 받으려면 받을 서버를 미리 정해야 합니다. 직접 관리하는 게이트웨이에서는 포트 포워딩(DNAT), 클라우드에서는 인터넷용 로드밸런서를 씁니다."
tags: [NAT 게이트웨이, 전이중, conntrack, 포트 포워딩, DNAT, 로드밸런서]
needs: [nat-conntrack, tcp-handshake]
next: [masquerade-snat]
sources:
  - { t: "RFC 793 §2.7, 연결은 양방향으로 데이터를 나른다(full duplex)", u: "https://www.rfc-editor.org/rfc/rfc793.html#section-2.7" }
  - { t: "RFC 5382 §4.3, REQ-3과 REQ-4, 밖에서 시작한 연결과 요청하지 않은 SYN", u: "https://www.rfc-editor.org/rfc/rfc5382.html#section-4.3" }
  - { t: "AWS VPC, NAT 게이트웨이는 밖에서 시작한 연결을 받지 않음", u: "https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html" }
  - { t: "Google Cloud NAT 개요, 응답 패킷만 들여보냄", u: "https://docs.cloud.google.com/nat/docs/overview" }
  - { t: "AWS Elastic Load Balancing, 인터넷용 로드밸런서와 사설 주소의 대상", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html#load-balancer-scheme" }
---

사내 서버 `192.168.1.20`에서 외부 API를 호출하면 응답이 잘 돌아옵니다. 동료가 묻습니다. "TCP는 전이중이니까 집에서도 이 서버에 접속할 수 있겠네요?" 그런데 집 PC에서 사무실 공인 주소 `203.0.113.7`로 접속해 보니 응답이 없습니다.

## 응답은 어떻게 사내 서버로 돌아올까요?

패킷의 IP 주소를 바꾸는 일을 네트워크 주소 변환(NAT)이라고 합니다. 사내 서버가 인터넷으로 패킷을 보내면 리눅스 게이트웨이가 출발지 주소를 자신의 공인 주소로 바꿉니다. 여기서 공인 주소는 모두 문서용 예시입니다.

리눅스 커널은 conntrack으로 연결마다 오가는 패킷을 추적합니다. 게이트웨이는 주소를 어떻게 바꿨는지 conntrack 표에 기록합니다.

게이트웨이에서 API 서버(`198.51.100.8`)의 443번 포트로 가는 연결을 찾습니다. conntrack-tools 매뉴얼 형식에 맞춘 예입니다. 한 줄짜리 기록을 두 줄로 나눴습니다.

```console
$ sudo conntrack -L -p tcp --dport 443
... ESTABLISHED src=192.168.1.20 dst=198.51.100.8 sport=51000 dport=443 ...
    src=198.51.100.8 dst=203.0.113.7 sport=443 dport=51000 ...
```

포트는 한 IP 주소에서 여러 서비스를 구분하는 번호입니다. TCP 연결은 양쪽의 IP 주소와 포트 번호를 함께 보고 구분합니다.

첫째 줄은 사내 서버가 보낸 패킷의 출발지와 목적지를, 둘째 줄은 응답의 출발지와 목적지를 보여 줍니다.

API 서버가 `203.0.113.7`의 51000번 포트로 답하면 게이트웨이는 응답의 주소와 포트를 둘째 줄과 대조합니다. 모두 일치하면 목적지 주소를 `192.168.1.20`으로 되돌립니다. [conntrack 표 읽는 법](/posts/nat-conntrack/)에서 더 자세히 설명합니다.

## 전이중은 한 연결에서 양방향으로 통신하는 방식입니다

사내 서버와 API 서버는 TCP 연결 하나로 동시에 데이터를 주고받을 수 있습니다. [RFC 793 §2.7](https://www.rfc-editor.org/rfc/rfc793.html#section-2.7)은 이를 전이중(full duplex)이라고 부릅니다.

집 PC는 이 연결에 참여하지 않습니다. 사내 서버에 접속하려면 새 연결을 요청하는 [SYN 패킷](/posts/tcp-handshake/)을 보내야 합니다.

그림에서 API 서버는 SYN-ACK으로 답합니다. 사내 서버가 마지막 확인 응답(ACK)을 보내는 단계는 생략했습니다.

```seq
title: 안에서 연 연결과 밖에서 연 연결
actors: [사내 서버, 게이트웨이, API 서버, 집 PC]
msgs:
  - { from: 사내 서버, to: 게이트웨이, t: SYN, d: 표에 기록이 생김 }
  - { from: 게이트웨이, to: API 서버, t: SYN, d: 출발지 203.0.113.7, tone: blue }
  - { from: API 서버, to: 게이트웨이, t: SYN-ACK, tone: blue, dash: true }
  - { from: 게이트웨이, to: 사내 서버, t: SYN-ACK, d: 기록대로 되돌림, tone: green, dash: true }
  - { gap: 같은 연결로 양쪽이 데이터를 주고받음 }
  - { from: 집 PC, to: 게이트웨이, t: SYN, d: 목적지 203.0.113.7, tone: red }
  - { note: 맞는 기록이 없음, at: 게이트웨이, tone: red }
```

집 PC가 보낸 SYN은 8080번 포트로 향합니다. 표에 적힌 응답의 목적지 포트는 51000번입니다. 이 SYN을 사내 서버로 넘길 규칙도 없으므로 게이트웨이는 자신에게 온 요청으로 처리합니다.

방화벽이 SYN을 버리면 응답이 없습니다. 방화벽을 통과하더라도 해당 포트에서 연결을 기다리는 프로그램이 없으면 게이트웨이가 연결을 거절합니다.

외부에서 시작한 연결에 기존 변환 기록을 쓸 수 있는지는 NAT 정책에 달려 있습니다([RFC 5382 §4.3](https://www.rfc-editor.org/rfc/rfc5382.html#section-4.3)).

## 클라우드 NAT는 어떤 연결을 허용할까요?

VPC는 클라우드에 만든 가상 사설 네트워크입니다. 서브넷은 VPC의 IP 주소 범위를 나눈 구역입니다.

AWS의 사설 서브넷에 있는 서버는 [NAT 게이트웨이](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html)를 거쳐 외부에 접속할 수 있습니다. 이 경로로 통신하려면 NAT 게이트웨이가 속한 VPC 안에서 연결을 시작해야 합니다.

[Google Cloud NAT](https://docs.cloud.google.com/nat/docs/overview)도 외부에서 들어오는 패킷 중 기존 연결의 응답만 전달합니다.

## 외부 요청을 받을 서버를 정합니다

집 PC에서 사무실 공인 주소의 8080번 포트로 접속해 봅니다. `--connect-timeout 5`는 연결을 맺을 때 최대 5초만 기다리라는 뜻입니다.

방화벽이 SYN을 버릴 때 볼 수 있는 오류입니다. 문구는 curl 8.24.0 소스를 따랐습니다. 대기 시간은 환경마다 달라 `...`로 줄였습니다.

```console
$ curl -sS --connect-timeout 5 http://203.0.113.7:8080/
curl: (28) Connection timeout after ... ms
```

리눅스 게이트웨이에서는 포트 포워딩으로 외부 요청을 사내 서버에 보낼 수 있습니다. 여기서는 목적지 주소 변환(DNAT)으로 `203.0.113.7:8080`을 `192.168.1.20:80`으로 바꿉니다.

게이트웨이의 외부 인터페이스는 `eth0`이고 IPv4 패킷 전달은 켜져 있습니다. 사내 서버의 응답도 이 게이트웨이를 거칩니다.

게이트웨이에서 nftables로 패킷 처리 규칙을 추가합니다. `ip nat` 표는 이미 있다고 가정합니다. `add chain`은 규칙을 담을 체인을 만듭니다. 같은 설정의 체인이 있으면 그대로 둡니다. 명령은 [nft 매뉴얼](https://www.netfilter.org/projects/nftables/manpage.html)의 NAT 예시를 따랐습니다.

```bash
sudo nft add chain ip nat prerouting '{ type nat hook prerouting priority dstnat; }'
sudo nft add rule ip nat prerouting iifname eth0 ip daddr 203.0.113.7 \
    tcp dport 8080 dnat to 192.168.1.20:80
```

게이트웨이 방화벽이 사내 서버로 가는 패킷을 막는다면 이 연결을 허용하는 규칙도 추가합니다.

집 PC에서 다시 요청합니다. `-o /dev/null`로 본문을 버리고 `-w '%{http_code}\n'`으로 HTTP 상태 코드만 출력합니다. 사내 웹 서버가 `200`으로 응답한 예를 curl 매뉴얼 형식에 맞춰 썼습니다.

```console
$ curl -sS -o /dev/null -w '%{http_code}\n' http://203.0.113.7:8080/
200
```

게이트웨이에서 목적지 포트가 8080인 연결을 찾습니다. 집 PC의 공인 주소는 `198.51.100.30`입니다. 출력 예시는 앞과 같이 conntrack-tools 매뉴얼을 따랐습니다.

```console
$ sudo conntrack -L -p tcp --dport 8080
... src=198.51.100.30 dst=203.0.113.7 sport=50000 dport=8080 ...
    src=192.168.1.20 dst=198.51.100.30 sport=80 dport=50000 ...
```

첫째 줄의 출발지는 집 PC입니다. 둘째 줄을 보면 사내 서버 `192.168.1.20`의 80번 포트에서 응답이 나갑니다.

AWS에서는 사설 서브넷의 서버를 인터넷용 로드밸런서에 등록합니다. 로드밸런서는 요청을 여러 서버에 나눠 보냅니다. [AWS ELB 문서](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html#load-balancer-scheme)에 따르면 인터넷용 로드밸런서는 공인 주소로 요청을 받아 서버의 사설 주소로 전달합니다. 서버에는 공인 주소가 필요 없습니다. 서버가 인터넷에 접속할 때는 계속 NAT 게이트웨이를 씁니다.

> [!WARNING]
> 위 포트 포워딩 규칙은 출발지 주소를 가리지 않습니다. 방화벽에서 허용할 출발지 주소를 제한합니다.
