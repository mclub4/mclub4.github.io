---
title: "SNAT와 MASQUERADE는 무엇이 다를까"
description: "게이트웨이의 공인 주소가 바뀐 뒤 두 NAT 규칙이 새 연결에 어떤 출발지 주소를 쓰는지 리눅스 커널 소스에서 확인합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "SNAT는 규칙에 지정한 주소로 출발지를 바꾸고, MASQUERADE는 새 연결마다 패킷이 나갈 인터페이스에서 먼저 주소를 찾습니다."
  - "인터페이스가 내려가거나 주소가 사라지면 리눅스는 관련 MASQUERADE 기록을 연결 추적 표(conntrack)에서 지웁니다. SNAT 규칙에 옛 주소가 남아 있으면 새 연결에도 그 주소를 씁니다."
  - "Cilium은 기본으로 iptables의 MASQUERADE를 써서 파드가 외부로 보내는 패킷의 출발지를 노드 IPv4 주소로 바꿉니다."
tags: [SNAT, MASQUERADE, nftables, iptables, Cilium, conntrack]
needs: [nat-conntrack]
next: [nat-gateway-inbound, external-traffic-policy]
sources:
  - { t: "iptables-extensions(8), SNAT와 MASQUERADE 대상", u: "https://man7.org/linux/man-pages/man8/iptables-extensions.8.html" }
  - { t: "nft(8), NAT 문(snat, masquerade)과 규칙 바꾸기", u: "https://www.netfilter.org/projects/nftables/manpage.html" }
  - { t: "리눅스 6.12 소스, MASQUERADE의 주소 고르기와 연결 지우기", u: "https://github.com/torvalds/linux/blob/v6.12/net/netfilter/nf_nat_masquerade.c" }
  - { t: "Cilium 1.20 문서, Masquerading", u: "https://docs.cilium.io/en/v1.20/network/concepts/masquerading/" }
  - { t: "Cilium v1.20.6 소스, iptables 방식의 masquerade 규칙", u: "https://github.com/cilium/cilium/blob/v1.20.6/pkg/datapath/iptables/iptables.go#L2266-L2290" }
---

회선이 끊겼다 다시 연결되면서 게이트웨이의 공인 주소가 `203.0.113.7`에서 `203.0.113.9`로 바뀌었습니다. 같은 일을 하는 리눅스 게이트웨이 두 대 중 한 대에서만 새 연결이 안 됩니다. 두 대 모두 내부망 `192.168.1.0/24`에서 인터넷으로 나가는 패킷의 출발지를 바꿔 주던 장비입니다.

## 공인 주소가 바뀌기 전에는 결과가 같습니다

먼저 새 연결이 잘 되는 게이트웨이에서 nftables의 주소 변환(NAT) 규칙을 봅니다. 아래는 [nft 매뉴얼](https://www.netfilter.org/projects/nftables/manpage.html)의 출력 형식을 따른 예시입니다.

```console
$ sudo nft list chain ip nat postrouting
table ip nat {
	chain postrouting {
		type nat hook postrouting priority srcnat; policy accept;
		oifname "eth0" ip saddr 192.168.1.0/24 masquerade
	}
}
```

`postrouting`은 패킷이 게이트웨이를 떠나기 직전에 거치는 단계입니다. `oifname`은 패킷이 나갈 인터페이스 이름을, `ip saddr`는 출발지 IPv4 주소를 뜻합니다.

응답이 없는 쪽에서 같은 명령을 실행하면 이 규칙의 끝부분만 다릅니다.

```text
		oifname "eth0" ip saddr 192.168.1.0/24 snat to 203.0.113.7
```

iptables에서는 각각 `-j MASQUERADE`와 `-j SNAT --to-source 203.0.113.7`로 씁니다.

커널은 연결 추적 표(`conntrack`)에 요청과 응답이 오갈 주소를 기록합니다. 공인 주소가 바뀌기 전에는 양쪽 모두 응답의 목적지가 `203.0.113.7`이었습니다. 표를 읽는 법은 [공인 IP 하나로 수백 대가 인터넷을 쓰는 방법](/posts/nat-conntrack/)에서 설명합니다.

## 첫 패킷의 출발지 주소를 어떻게 고를까

커널은 새 연결의 첫 패킷만 NAT 규칙과 대조합니다. 위 규칙에 맞으면 검사를 멈추고 변환할 주소를 `conntrack`에 기록합니다. 이후에는 이 기록을 따르므로 규칙을 바꿔도 기존 연결은 같은 주소를 씁니다.

`snat to 203.0.113.7`은 규칙에 적힌 주소를 그대로 씁니다. 커널은 `eth0`에 이 주소가 아직 남아 있는지 확인하지 않습니다.

MASQUERADE를 쓰면 [리눅스 6.12 커널](https://github.com/torvalds/linux/blob/v6.12/net/netfilter/nf_nat_masquerade.c#L52-L58)은 새 연결마다 `inet_select_addr()`를 호출합니다. 이 함수는 패킷이 나갈 인터페이스의 주 IPv4 주소를 살피고 보조 주소는 건너뜁니다.

패킷을 다음에 받을 장비를 **다음 홉**이라고 합니다. 커널은 다음 홉과 같은 서브넷에 속한 주 주소를 우선합니다. 없으면 해당 인터페이스에서 쓸 수 있는 첫 번째 주 주소를 고릅니다. 그런 주소도 없으면 다른 인터페이스까지 살핍니다. 끝내 주소를 찾지 못하면 커널은 패킷을 버립니다. 패킷이 나갈 인터페이스가 `eth0`이라면 로그에 `eth0 ate my IP address`가 남습니다.

[iptables-extensions(8)](https://man7.org/linux/man-pages/man8/iptables-extensions.8.html)에 따르면 인터페이스가 내려가면 커널은 해당 인터페이스의 MASQUERADE 기록을 지웁니다. 커널 소스를 보면 주소 하나만 삭제할 때는 그 주소로 변환한 연결만 정리합니다. 별도 작업으로 처리하므로 기록이 잠시 남을 수 있습니다. 이때 SNAT 기록은 지우지 않습니다.

아래 그림은 옛 주소로 응답을 받을 수 없을 때 두 규칙이 TCP 연결을 어떻게 처리하는지 보여 줍니다.

```compare
title: 공인 주소가 203.0.113.7에서 203.0.113.9로 바뀐 뒤
panels:
  - t: "snat to 203.0.113.7"
    tone: red
    steps:
      - 옛 기록이 남음 | conntrack 항목을 지우지 않습니다
      - 새 연결 | 출발지를 여전히 203.0.113.7로 씁니다
      - 응답 | 이 주소는 더 이상 게이트웨이 것이 아닙니다
  - t: masquerade
    tone: green
    steps:
      - 옛 기록을 지움 | 주소가 지워질 때 커널이 정리합니다
      - 새 연결 | 지금 붙은 203.0.113.9를 고릅니다
      - 응답 | 게이트웨이로 돌아옵니다
    note: 옛 주소로 맺었던 연결은 어느 쪽이든 끊깁니다.
```

## 공인 주소가 바뀌는 회선에는 MASQUERADE를 씁니다

응답이 없는 게이트웨이에서 `eth0`의 주소와 SNAT 규칙을 비교합니다. 출력은 iproute2의 `-brief` 형식과 nft 매뉴얼을 따랐습니다. `nft`에 `-a`를 붙이면 줄 끝에 규칙 번호(`handle`)가 나옵니다.

```console
$ ip -4 -brief addr show dev eth0
eth0             UP             203.0.113.9/24
$ sudo nft -a list chain ip nat postrouting
...
		oifname "eth0" ip saddr 192.168.1.0/24 snat to 203.0.113.7 # handle 4
...
```

`eth0`의 주소는 `203.0.113.9`인데 SNAT 규칙에는 여전히 `203.0.113.7`이 남아 있습니다.

> [!WARNING]
> 게이트웨이에 원격으로 접속했다면 바꿀 규칙이 지금 접속에도 적용되는지 먼저 확인합니다. 게이트웨이가 두 대라면 한 대에서 바꾸고 확인한 뒤 다른 한 대로 넘어갑니다.

같은 게이트웨이에서 전체 규칙을 새 작업 폴더에 저장합니다. 그런 다음 `replace rule`로 SNAT 규칙만 교체합니다. `handle`에는 직접 확인한 번호를 넣습니다.

```bash
work=$(mktemp -d) &&
sudo nft list ruleset > "$work/before.nft" &&
handle=4 &&
sudo nft replace rule ip nat postrouting handle "$handle" \
  oifname eth0 ip saddr 192.168.1.0/24 masquerade
```

같은 게이트웨이에서 규칙을 다시 확인합니다. 아래는 nft 매뉴얼의 출력 형식을 따른 예시입니다.

```console
$ sudo nft -a list chain ip nat postrouting
...
		oifname "eth0" ip saddr 192.168.1.0/24 masquerade # handle 4
...
```

`snat to 203.0.113.7`이 `masquerade`로 바뀌었습니다. 리눅스 6.12 커널은 규칙을 교체해도 번호를 유지하므로 `handle 4`는 그대로입니다.

내부망 PC에서 IPv4로 웹 서버의 TCP 443번 포트에 새 HTTPS 연결을 시도합니다. 게이트웨이에서 `sudo conntrack -L -p tcp --dport 443`을 실행합니다.

해당 연결의 두 번째 `dst`가 응답의 목적지입니다. `dst=203.0.113.9`는 커널이 새 출발지 주소를 골랐다는 뜻입니다. PC에서 요청한 페이지가 실제로 열리는지도 확인합니다. 부팅할 때 읽는 규칙 파일도 같은 내용으로 고칩니다.

되돌릴 때는 같은 게이트웨이의 같은 셸에서 같은 `handle`에 원래 규칙을 다시 넣습니다.

```bash
sudo nft replace rule ip nat postrouting handle "$handle" \
  oifname eth0 ip saddr 192.168.1.0/24 snat to 203.0.113.7
```

저장한 `before.nft`를 `nft -f`로 그대로 읽으면 기존 표를 비우지 않고 규칙을 덧붙여서 같은 규칙이 두 번 들어갑니다. 이 파일은 원래 규칙을 확인하는 용도로 씁니다. 작업이 끝나면 `rm -r -- "$work"`로 지웁니다.

고정 주소에는 SNAT를 권장합니다. 거래처 방화벽이 `203.0.113.7`만 허용한다면 SNAT 규칙에 이 주소를 지정합니다. 인터페이스에 주소가 여럿이면 MASQUERADE가 다른 주소를 고를 수 있습니다.

## Cilium은 어떤 패킷의 출발지를 바꿀까

쿠버네티스 파드는 보통 사설 IPv4 주소를 씁니다. 외부 라우터에 파드로 돌아오는 경로가 없으면 응답이 파드에 닿지 않습니다. [Cilium 1.20 문서](https://docs.cilium.io/en/v1.20/network/concepts/masquerading/)에 따르면 Cilium은 기본적으로 외부로 나가는 패킷의 출발지를 노드 주소로 바꿉니다. 파드 주소로 직접 통신할 수 있도록 지정한 대역은 제외합니다.

Cilium v1.20.6 Helm 차트의 기본 설정은 `bpf.masquerade: false`입니다. 이때 IPv4 주소 변환을 켜면 Cilium은 iptables를 씁니다.

내 PC에서 `kubectl`로 Cilium 에이전트 하나의 상태를 확인합니다. 아래는 v1.20.6 소스의 출력 형식을 따른 IPv4 전용 환경의 예시입니다.

```console
$ kubectl -n kube-system exec ds/cilium -- cilium-dbg status | grep Masquerading
Masquerading:            IPTables [IPv4: Enabled, IPv6: Disabled]
```

`IPTables`가 보이면 해당 노드에서 Cilium이 만든 규칙을 확인합니다. 아래는 [Cilium 소스](https://github.com/cilium/cilium/blob/v1.20.6/pkg/datapath/iptables/iptables.go#L2266-L2290)의 규칙을 `iptables -S` 형식으로 옮긴 예시입니다.

```console
$ sudo iptables -t nat -S CILIUM_POST_nat | grep MASQUERADE
-A CILIUM_POST_nat -s 10.0.1.0/24 ! -d 10.0.0.0/16 ! -o cilium_+ ... -j MASQUERADE
```

이 노드의 파드 대역은 `10.0.1.0/24`입니다. 목적지가 `ipv4NativeRoutingCIDR`로 지정한 `10.0.0.0/16`에 속하면 이 규칙을 적용하지 않습니다. `! -o cilium_+`는 이름이 `cilium_`으로 시작하는 인터페이스로 나가는 패킷을 제외합니다.

이 조건에 맞으면 MASQUERADE를 적용합니다. 노드에서 변환에 쓰던 주소를 삭제하면 커널이 해당 연결의 `conntrack` 기록을 정리합니다.

`bpf.masquerade=true`로 설정하면 iptables 대신 Cilium의 eBPF 프로그램이 주소를 바꿉니다. 이 프로그램을 붙인 인터페이스에서만 TCP, UDP, 일부 ICMP 패킷을 변환합니다. 노드의 포트로 서비스를 제공하는 BPF NodePort 기능도 필요합니다.

이때 `cilium-dbg status`의 `Masquerading` 값은 `BPF`로 시작합니다. 상태 응답에 `KubeProxyReplacement` 정보가 있으면 인터페이스 목록도 나옵니다.

> [!WARNING]
> Cilium의 주소 변환 방식은 점검 시간에 바꿉니다. 에이전트를 재시작한 뒤 새 설정이 적용됐는지 확인합니다.
