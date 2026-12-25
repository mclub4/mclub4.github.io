---
title: "IPv6에는 ARP가 없는데 이웃을 어떻게 찾을까"
description: "IPv6 주소의 끝 여섯 자리가 같은 두 서버가 요청을 함께 받고도 한 대만 답하는 이유를 살펴봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "이더넷에서 IPv6로 패킷을 보낼 때 다음 홉의 MAC 주소를 모르면 이웃 탐색(ND)을 씁니다."
  - "주소를 처음 찾을 때는 대상 IPv6 주소의 하위 24비트로 정한 그룹에 요청을 보내고, 받은 쪽은 대상 주소 전체를 보고 답합니다."
  - "서버 방화벽에서 ICMPv6를 통째로 막으면 이웃의 MAC 주소를 묻고 답하는 메시지까지 막힙니다."
tags: [IPv6, 이웃 탐색, NDP, ICMPv6, 멀티캐스트, 라우터 광고]
needs: [arp-next-hop]
next: [mtu-black-hole]
sources:
  - { t: "RFC 4861, 라우터 광고와 이웃의 MAC 주소를 알아내는 과정", u: "https://www.rfc-editor.org/rfc/rfc4861.html" }
  - { t: "RFC 4291 2.7.1절, solicited-node 멀티캐스트 주소", u: "https://www.rfc-editor.org/rfc/rfc4291.html#section-2.7.1" }
  - { t: "RFC 2464 7절, IPv6 멀티캐스트에 쓰는 이더넷 주소", u: "https://www.rfc-editor.org/rfc/rfc2464.html#section-7" }
  - { t: "RFC 4890 4.4.1절, 호스트에서 차단하면 안 되는 ICMPv6 메시지", u: "https://www.rfc-editor.org/rfc/rfc4890.html#section-4.4.1" }
  - { t: "리눅스 매뉴얼, ip-neighbour(8)의 조회 조건과 이웃 상태", u: "https://man7.org/linux/man-pages/man8/ip-neighbour.8.html" }
---

우리 서버에서 옆 서버로 파일을 보내려는데 접속부터 안 됩니다. 두 서버 모두 IPv6 주소가 있고 같은 망에 연결돼 있습니다. 옆 서버의 랜카드 주소(MAC 주소)를 찾으려고 우리 서버의 ARP 표를 열어 보니 텅 비어 있습니다.

## IPv6 이웃은 어디에 보일까

리눅스의 [ARP 표](https://man7.org/linux/man-pages/man8/arp.8.html)는 IPv4 주소와 MAC 주소를 짝지어 보여 줍니다. IPv6로 통신이 잘될 때도 이 표는 비어 있을 수 있습니다.

라우터를 거치지 않고 직접 통신할 수 있는 구간을 링크라고 합니다. 같은 링크에 있는 장비가 이웃입니다. 리눅스에서 이웃 테이블을 조회할 때 [`-6`](https://man7.org/linux/man-pages/man8/ip.8.html)을 붙이면 IPv6 이웃만 보입니다.

옆 서버를 A라고 하겠습니다. `to` 뒤에는 A의 실제 IPv6 주소를 넣습니다. 우리 리눅스 서버에서 A에 접속하지 못하면 곧바로 다음 명령을 실행합니다. 아래 예시는 ip-neighbour 매뉴얼과 [iproute2 7.4.0 소스](https://git.kernel.org/pub/scm/network/iproute2/iproute2.git/tree/ip/ipneigh.c?h=v7.4.0#n404)의 출력 형식에 맞췄습니다.

```console
$ ip -6 neigh show to 2001:db8::ab12:3456
2001:db8::ab12:3456 dev enp1s0 FAILED
```

`enp1s0`은 우리 서버의 랜카드 이름입니다. 맨 끝에 `FAILED`가 보입니다. 리눅스가 이웃과 통신할 수 있는지 여러 번 확인했지만 실패했다는 뜻입니다. 여기서는 A의 MAC 주소를 처음 알아내는 과정에서 실패했다고 해 봅니다.

## MAC 주소를 모르는데 어디로 물어볼까

이더넷에서는 IPv6로 통신할 때도 [바로 다음에 패킷을 받을 장비](/posts/arp-next-hop/)의 MAC 주소가 필요합니다. IPv6는 이 주소를 알아낼 때 이웃 탐색(Neighbor Discovery, ND)을 씁니다. 이때 보내는 요청이 Neighbor Solicitation(NS)입니다.

IPv6에는 같은 망 전체로 보내는 브로드캐스트가 없습니다. 대신 특정 그룹에 보내는 **멀티캐스트**를 씁니다. A는 IPv6 주소를 할당받으면 그 주소를 찾는 요청을 받을 그룹에 가입합니다. 우리 서버도 A의 IPv6 주소만 알면 같은 그룹 주소를 계산할 수 있습니다.

이 그룹의 주소를 solicited-node 멀티캐스트 주소라고 합니다. IPv6 주소 128비트 중 앞 104비트는 `ff02::1:ff00:0/104`로 정해져 있습니다. 남은 24비트에는 찾을 주소의 맨 뒤 24비트를 그대로 씁니다.

IPv6 주소를 16진수로 쓸 때 한 자리는 4비트입니다. 24비트는 여섯 자리입니다. A의 주소 끝은 `ab12:3456`입니다. 콜론을 빼고 오른쪽부터 여섯 자리를 세면 `123456`이 남습니다.

```bits
title: IPv6 주소의 마지막 32비트를 한 칸에 4비트씩 보면
rows:
  - label: A의 주소 끝
    cells: [a, b, 1, 2, 3, 4, 5, 6]
    groups:
      - { n: 2, t: 제외, tone: gray }
      - { n: 6, t: 하위 24비트, tone: blue }
  - label: 요청을 보낼 그룹 주소 끝
    cells: [f, f, 1, 2, 3, 4, 5, 6]
    groups:
      - { n: 2, t: 고정, tone: ink }
      - { n: 6, t: A에서 가져온 값, tone: blue }
```

같은 망에 주소가 `cd12:3456`으로 끝나는 서버 B도 있습니다. 두 서버가 각각 어느 그룹에 가입할지 계산만 해 봅니다. 패킷은 보내지 않습니다. 파이썬 3이 설치된 내 PC의 Bash에서 다음 코드를 실행합니다.

```bash
python3 - <<'PY'
from ipaddress import IPv6Address

base = int(IPv6Address("ff02::1:ff00:0"))
for addr in ("2001:db8::ab12:3456", "2001:db8::cd12:3456"):
    low = int(IPv6Address(addr)) & 0xffffff
    print(addr, f"{low:06x}", IPv6Address(base | low))
PY
```

`int`로 IPv6 주소를 정수로 바꾸고 `& 0xffffff`로 맨 뒤 여섯 자리만 남깁니다. `base | low`는 그 값을 그룹 주소 끝의 0 여섯 자리에 채웁니다. 아래는 파이썬 [ipaddress 문서](https://docs.python.org/3.15/library/ipaddress.html#ipaddress.IPv6Address)의 표기법에 맞춰 계산한 출력 예시입니다.

```text
2001:db8::ab12:3456 123456 ff02::1:ff12:3456
2001:db8::cd12:3456 123456 ff02::1:ff12:3456
```

두 줄의 맨 오른쪽이 같습니다. 이더넷에서 이 그룹으로 보낼 때 쓸 MAC 주소도 정해집니다. `33:33` 뒤에 그룹 주소의 마지막 4바이트인 `ff:12:34:56`을 붙입니다. 그래서 A의 MAC 주소를 몰라도 `33:33:ff:12:34:56`으로 요청을 보낼 수 있습니다.

## 두 서버가 받는데 왜 한 대만 답할까

요청을 담은 IPv6 패킷의 목적지는 그룹 주소입니다. 그 안에 있는 NS의 **대상 주소(Target Address)** 칸에는 A의 IPv6 주소 전체가 들어갑니다. B는 자기 주소의 `cd12`와 대상 주소의 `ab12`가 달라서 답하지 않습니다.

우리 서버는 패킷의 출발지에 자기 IPv6 주소를 쓰고 NS에 자기 MAC 주소를 넣습니다. 덕분에 A는 우리 서버에만 답을 보낼 수 있습니다. A가 자기 MAC 주소를 담아 보내는 이 응답을 Neighbor Advertisement(NA)라고 합니다.

```seq
title: A의 MAC 주소를 처음 알아낼 때
desc: A와 B가 같은 그룹에 가입했고 각자 자기 주소에만 답하는 경우입니다.
actors: [우리 서버, 서버 A, 서버 B]
msgs:
  - { note: 우리 서버가 보낸 NS 한 건을 A와 B가 함께 받음, tone: blue }
  - { note: 대상 주소 일치, at: 서버 A, tone: green }
  - { note: 대상 주소 불일치, at: 서버 B }
  - { from: 서버 A, to: 우리 서버, t: NA, d: A의 MAC 주소, tone: green }
  - { from: 우리 서버, to: 서버 A, t: 대기하던 패킷, d: A의 MAC 주소로 전송, tone: blue }
```

리눅스는 답을 기다리는 동안 이웃 테이블에 `INCOMPLETE`라고 표시합니다. 요청에 맞는 답을 받으면 A의 MAC 주소를 기록하고 기다리던 패킷을 보냅니다.

## 라우터도 이웃입니다

A에는 접속이 되는데 다른 망으로 나갈 수 없다면 기본 라우터를 확인합니다. [기본 경로](/posts/subnet-cidr/)로 보낼 패킷을 넘겨받는 장비입니다. IPv6에서는 이웃 탐색으로 기본 라우터도 찾을 수 있습니다.

라우터가 주기적으로 보내는 안내를 라우터 광고(Router Advertisement, RA)라고 합니다. RA의 출발지는 라우터의 [링크 로컬 주소](https://www.rfc-editor.org/rfc/rfc4291.html#section-2.5.6)입니다. `fe80::/10` 대역에 속하는 이 주소는 같은 링크 안에서만 씁니다. 목적지가 멀리 있어도 첫 번째 라우터는 이웃이니 링크 로컬 주소로 찾을 수 있습니다.

RA로 기본 경로를 설정하는 서버는 `Router Lifetime`을 봅니다. 광고를 보낸 라우터를 몇 초 동안 기본 라우터 후보로 둘지 알려 주는 값입니다. 값이 0이면 후보에서 뺍니다.

RA에는 같은 링크에 있는 주소 대역과 그 대역의 유효 시간도 따로 실을 수 있습니다. 기본 라우터가 한 대뿐인데 다음 광고가 오기 전에 `Router Lifetime`이 끝났다고 해 봅니다. 기본 경로가 사라져도 A가 속한 대역 정보가 아직 유효하면 A에는 직접 보낼 수 있습니다.

## 방화벽에서 어느 쪽이 막혔을까

처음처럼 A에 직접 보낼 때는 기본 라우터를 거치지 않습니다. `FAILED`만으로는 요청과 응답 중 어디서 막혔는지 알 수 없습니다.

> [!WARNING]
> IPv6에서 제어 메시지와 오류를 주고받는 규약이 ICMPv6입니다. 서버 방화벽에서 ICMPv6를 한꺼번에 차단하면 이웃을 찾는 요청과 응답은 물론 라우터 광고도 막힙니다.

양쪽 서버의 방화벽에 차단 기록이 남는다면 접속을 시도한 시각을 찾아봅니다. [RFC 4890](https://www.rfc-editor.org/rfc/rfc4890.html#section-4.4.1)에 나온 ICMPv6 종류 번호로 구분할 수 있습니다. A 쪽에서는 우리 서버가 보낸 NS(135번)를, 우리 쪽에서는 A가 보낸 NA(136번)를 찾습니다.

가령 우리 서버의 방화벽이 A가 보낸 136번 메시지를 버렸다고 해 봅니다. 이때는 우리 서버의 `enp1s0`에서 같은 링크의 이웃이 보낸 NA를 받도록 차단 규칙을 고칩니다. 아래는 [nftables](https://www.netfilter.org/projects/nftables/manpage.html)의 `inet filter` 표, `input` 체인에서 거르는 경우입니다. 표와 체인 이름은 `sudo nft list ruleset`으로 보고 맞춥니다.

우리 서버에서 먼저 지금 규칙을 빈 작업 폴더에 저장합니다. 그다음 ND 메시지 세 종류를 받는 규칙을 체인 맨 앞에 넣습니다.

```bash
work=$(mktemp -d) && sudo nft list ruleset > "$work/before.nft" &&
  sudo nft -e -a insert rule inet filter input iifname enp1s0 \
    icmpv6 type '{ nd-neighbor-solicit, nd-neighbor-advert, nd-router-advert }' \
    ip6 hoplimit 255 accept
```

[RFC 4861](https://www.rfc-editor.org/rfc/rfc4861.html#section-3.1)은 ND 메시지를 hop limit 255로 보내게 합니다. 라우터를 하나라도 지나면 이 값이 줄기 때문에 `ip6 hoplimit 255` 조건이 다른 망에서 보낸 위조 메시지를 걸러 냅니다.

`-e`는 넣은 규칙을 다시 찍고 `-a`는 끝에 `# handle` 번호를 붙입니다. 되돌릴 때는 이 번호로 `sudo nft delete rule inet filter input handle <번호>`를 실행합니다. 재부팅 뒤에도 남기려면 nftables 설정 파일의 같은 체인에 같은 조건을 적습니다. 확인을 마치면 `rm -r -- "$work"`로 작업 폴더를 지웁니다.

우리 서버에서 A에 다시 접속을 시도한 직후 같은 명령으로 확인합니다. [NVIDIA 문서](https://docs.nvidia.com/networking-ethernet-software/cumulus-linux-519/Layer-3/Neighbor-Discovery-ND/)의 출력 형식에 맞춰 주소와 랜카드 이름을 바꾼 예시입니다.

```console
$ ip -6 neigh show to 2001:db8::ab12:3456
2001:db8::ab12:3456 dev enp1s0 lladdr 00:00:5e:00:53:02 REACHABLE
```

이번에는 `lladdr` 뒤에 A의 MAC 주소가 보입니다. `REACHABLE`은 우리 서버가 최근에 A와 통신할 수 있음을 확인했다는 뜻입니다. 처음에 보내려던 파일도 다시 보내서 끝까지 전송되는지 확인합니다.
