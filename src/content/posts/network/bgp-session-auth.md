---
title: "BGP 세션에 비밀번호를 설정하면 무엇을 막을 수 있을까"
description: "TCP MD5, TCP-AO, GTSM, 수신 경로 수 제한이 위조 패킷과 이웃의 설정 실수를 어디까지 막는지 FRR과 Cilium 예시로 살펴봅니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "TCP MD5나 TCP-AO를 켜면 키를 모르는 장비가 위조한 RST와 UPDATE를 수신 측 커널이 버립니다."
  - "GTSM(TTL 255만 받기)은 한 홉보다 먼 곳의 위조만 막고, 받는 경로 수 제한은 정상 이웃의 설정 실수를 막습니다."
  - "FRR 10.7.1과 Cilium 1.20.6의 BGP 설정에서는 TCP MD5만 쓸 수 있고, FRR은 암호를 바꾸는 즉시 세션을 다시 맺습니다."
tags: [BGP, TCP MD5, TCP-AO, GTSM, maximum-prefix, FRR]
needs: [bgp]
next: [ecmp-hash, metallb-vs-cilium]
sources:
  - { t: "RFC 2385, TCP MD5 서명 옵션", u: "https://www.rfc-editor.org/rfc/rfc2385.html" }
  - { t: "RFC 5925, TCP Authentication Option", u: "https://www.rfc-editor.org/rfc/rfc5925.html" }
  - { t: "RFC 7454 5장과 8장, BGP 세션 보호와 경로 수 제한", u: "https://www.rfc-editor.org/rfc/rfc7454.html" }
  - { t: "FRR 10.7.1 문서, password, ttl-security, maximum-prefix", u: "https://github.com/FRRouting/frr/blob/frr-10.7.1/doc/user/bgp.rst" }
  - { t: "Cilium 1.20, BGP 이웃 설정과 MD5 암호", u: "https://docs.cilium.io/en/v1.20/network/bgp-control-plane/bgp-control-plane-configuration/" }
---

한 랙에 쿠버네티스 노드 세 대가 있습니다. 각 노드는 Cilium으로 상위 라우터와 BGP 세션을 맺고 LoadBalancer 주소를 광고합니다. 같은 서브넷에 다른 팀 서버도 연결돼 있습니다. 보안 점검에서 BGP 세션에 인증을 설정하지 않았다는 지적을 받았습니다.

## BGP 세션은 TCP 연결 하나를 씁니다

[BGP](/posts/bgp/) 이웃은 TCP 179번 포트로 연결을 맺고 이 연결로 경로를 주고받습니다. [RFC 4271](https://www.rfc-editor.org/rfc/rfc4271.html#section-3)에 따라 연결이 끊기면 라우터는 그 이웃에게서 받은 경로를 지웁니다. 노드가 광고하던 주소로 가는 경로도 사라질 수 있습니다. graceful restart를 켜 두면 라우터가 경로를 잠시 유지합니다.

FRR 라우터의 셸에서 `vtysh` 실행 권한이 있는 계정으로 노드 한 대(`192.0.2.21`)의 상태를 봅니다. FRR 공식 문서의 출력에서 주소와 AS 번호를 바꿨고, 홀드 타임 줄은 FRR 10.7.1 소스 형식에 맞췄습니다. 홀드 타임은 상대의 메시지를 기다리는 최대 시간입니다. 여기서는 Cilium 기본값인 90초입니다.

```console
$ vtysh -c 'show bgp neighbors 192.0.2.21'
BGP neighbor is 192.0.2.21, remote AS 65001, local AS 65000, external link
...
  BGP state = Established, up for 02:15:28
  Last read 00:00:28, Last write 00:00:28
  Hold time is 90 seconds, keepalive interval is 30 seconds
...
```

`Established`는 TCP 연결에 이어 BGP 세션도 맺었다는 뜻입니다. 이 연결을 흔드는 대표적인 경우는 세 가지입니다.

첫째, 공격자가 TCP 연결을 끊는 RST를 위조할 수 있습니다. [RFC 5961](https://www.rfc-editor.org/rfc/rfc5961.html#section-3.2)을 따르는 TCP는 순서 번호가 다음에 받을 번호와 정확히 같을 때만 연결을 끊지만, 패킷을 볼 수 있는 장비는 이 번호도 압니다.

둘째, ARP 스푸핑 등으로 통신에 끼어든 공격자가 경로를 알리는 UPDATE 메시지를 위조할 수 있습니다(RFC 7454). 셋째는 공격이 아니라, 정상 이웃이 설정 실수로 경로를 너무 많이 보내 라우터 메모리를 채우는 경우입니다.

## 어떤 문제를 어디까지 막을 수 있을까

인증과 GTSM은 TCP 연결을 지키고, 경로 수 제한은 정상 세션으로 들어온 내용을 제한합니다. 표의 재전송 공격(replay)은 TCP 세그먼트(TCP의 전송 단위)를 가로채 다시 보내는 수법입니다.

| 방법 | 효과 | 한계 |
| --- | --- | --- |
| TCP MD5(RFC 2385) | 키를 모르는 장비가 위조한 RST와 UPDATE를 차단 | 재전송 공격에 취약하고 연결 중 키 교체가 어려움 |
| TCP-AO(RFC 5925) | TCP MD5와 같은 범위의 위조를 막고 재전송 공격도 차단. 연결 중 키 교체 가능 | 지원하는 BGP 구현이 아직 적음 |
| GTSM(RFC 5082) | 한 홉보다 멀리서 보낸 위조 패킷을 차단 | 같은 서브넷에서 보낸 위조 패킷은 통과 |
| 수신 경로 수 제한 | 이웃이 상한을 넘겨 경로를 보내면 세션을 종료 | 위조 패킷은 차단하지 못함 |

## 서명이 틀린 세그먼트는 커널이 버립니다

TCP MD5를 켜면 모든 세그먼트에 16바이트 MD5 값을 담은 옵션(kind 19)이 붙습니다. 이 값은 IP 주소가 든 가상 헤더, 옵션을 뺀 TCP 헤더, 데이터, 미리 공유한 암호로 계산하며 암호 자체는 보내지 않습니다. FRR은 `TCP_MD5SIG` 소켓 옵션으로 커널에 암호를 넘기고, 수신 측 커널은 값이 다른 세그먼트를 응답 없이 버립니다.

```seq
title: TCP MD5를 켠 세션에 서명 없는 RST가 오면
actors: [라우터, 노드, 같은 서브넷 서버]
msgs:
  - { from: 노드, to: 라우터, t: "KEEPALIVE + MD5 서명", tone: green }
  - { note: 서명이 맞아 받음, at: 라우터, tone: green }
  - { from: 같은 서브넷 서버, to: 라우터, t: "노드 주소로 위조한 RST", d: 서명 없음, tone: red }
  - { note: 응답 없이 버림, at: 라우터, tone: red }
  - { from: 노드, to: 라우터, t: "UPDATE + MD5 서명", tone: green }
  - { note: 세션 유지, at: 라우터, tone: green }
```

상대가 재부팅한 뒤 보낸 RST도 서명이 없으면 커널이 버립니다. 이때는 홀드 타이머가 만료돼야 라우터가 세션을 정리합니다.

[리눅스 커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/tcp_ao.rst)는 MD5가 암호학적으로 약하다고 설명합니다. TCP MD5는 연결마다 키를 하나만 쓰므로 연결을 유지하면서 키를 바꾸기도 어렵습니다.

TCP-AO는 TCP MD5를 대체하는 표준입니다. TCP 옵션(kind 29)에 서명에 쓴 키(KeyID)와 상대가 다음에 써도 되는 키(RNextKeyID)를 함께 담아 연결 중에 키를 바꿉니다. 순서 번호 확장(SNE)으로 재전송 공격도 막습니다. 필수 알고리즘은 [RFC 5926](https://www.rfc-editor.org/rfc/rfc5926.html)의 HMAC-SHA-1-96과 AES-128-CMAC-96입니다.

RFC 7454는 지원하는 환경에서는 TCP-AO를 쓰라고 권합니다. TCP-AO는 리눅스 [6.7](https://github.com/torvalds/linux/blob/v6.7/net/ipv4/Kconfig#L747-L756)에 들어왔습니다. 64비트 커널에서만 `CONFIG_TCP_AO`로 켤 수 있습니다.

다만 FRR 10.7.1에는 BGP 세션에 TCP-AO를 켜는 명령이 없고, 소켓 코드도 `TCP_MD5SIG`만 씁니다. Cilium 1.20.6의 `authSecretRef` 암호도 TCP MD5용입니다.

## FRR과 Cilium에 같은 암호를 설정합니다

> [!WARNING]
> FRR은 `neighbor ... password`를 입력하는 즉시 세션을 끊고 재연결을 시도합니다. 양쪽 암호가 일치할 때까지 세션이 끊기고 해당 이웃의 경로도 사라집니다. Cilium은 같은 `CiliumBGPPeerConfig`를 쓰는 모든 이웃의 설정을 한꺼번에 바꿉니다. 경로가 둘 이상인지 확인하고 작업 시간에 암호를 설정합니다.

내 PC에서 빈 작업 폴더를 만들고 암호를 저장합니다. FRR은 1~80자를 허용합니다. 24바이트 난수를 base64로 바꾸면 32자입니다.

같은 PC에서 `kubectl get ciliumbgppeerconfig`로 이웃 설정 이름(이 예에서는 `cilium-peer`)을 확인합니다. 아래는 바꾸기 전 설정을 저장하고, Cilium이 기본으로 쓰는 `kube-system`에 Secret을 만듭니다. 키 이름은 `password`여야 합니다. 같은 이름의 Secret이 이미 있으면 `AlreadyExists` 오류가 나니 다음 단계로 가지 말고 이름을 바꿉니다.

```bash
work=$(mktemp -d) &&
kubectl get ciliumbgppeerconfig cilium-peer -o yaml > "$work/peer-before.yaml" &&
(umask 077 && openssl rand -base64 24 | tr -d '\n' > "$work/bgp-password") &&
kubectl -n kube-system create secret generic bgp-auth-secret \
  --from-file=password="$work/bgp-password"
```

같은 PC에서 이웃 설정에 Secret 이름을 넣습니다.

```bash
kubectl patch ciliumbgppeerconfig cilium-peer --type merge \
  -p '{"spec":{"authSecretRef":"bgp-auth-secret"}}'
```

라우터에서 `vtysh` 실행 권한이 있는 계정으로 `vtysh`를 실행합니다. 먼저 `show running-config`로 지금 설정을 기록해 둔 뒤 `configure terminal`을 입력합니다. `<암호>`에는 내 PC의 `$work/bgp-password` 파일 내용을 넣습니다. 노드 세 대의 `neighbor` 줄을 모두 입력하고 `write memory`로 저장합니다.

```text
router bgp 65000
 neighbor 192.0.2.21 password <암호>
```

라우터에 입력을 마쳤으면 내 PC에서 암호 파일을 지웁니다. 암호는 Secret과 라우터 설정에 남습니다.

```bash
rm -- "$work/bgp-password"
```

되돌릴 때는 라우터의 `router bgp 65000` 아래에서 노드마다 `no neighbor 192.0.2.21 password`를 입력하고 `write memory`로 저장합니다. 내 PC에서는 아래 명령으로 Secret을 빼고 지웁니다. 어느 쪽을 먼저 바꿔도 양쪽이 같아질 때까지 세션은 끊겨 있습니다.

```bash
kubectl patch ciliumbgppeerconfig cilium-peer --type merge \
  -p '{"spec":{"authSecretRef":null}}' &&
  kubectl -n kube-system delete secret bgp-auth-secret
```

되돌린 뒤 이웃 설정의 `spec`이 `peer-before.yaml`과 같은지 보고 `rm -r -- "$work"`로 작업 폴더를 지웁니다.

Cilium 문서에 따르면 암호가 다를 때 에이전트 로그에는 `dial: i/o timeout`만 남습니다. Secret을 찾지 못하면 `Failed to fetch secret`을 남기고 빈 암호로 세션을 엽니다.

서명 계산에 IP 주소를 쓰므로 노드와 라우터 사이에서 NAT로 주소를 바꾸면 TCP MD5를 쓸 수 없습니다.

## 커널 카운터로 인증 오류를 찾습니다

암호가 다르면 커널은 SYN부터 버리고, FRR의 세션은 `Connect`나 `Active`에 머뭅니다. 어느 쪽이 틀렸는지는 라우터 커널의 카운터가 알려 줍니다([리눅스 6.12 소스](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp.c#L4745-L4835) 기준).

- `TcpExtTCPMD5NotFound`: 라우터에는 키가 있는데 서명 없는 세그먼트가 왔습니다.
- `TcpExtTCPMD5Unexpected`: 라우터에는 키가 없는데 서명한 세그먼트가 왔습니다.
- `TcpExtTCPMD5Failure`: 둘 다 키가 있지만 값이 다릅니다.

양쪽 암호를 맞춘 뒤 라우터에서 확인합니다. `nstat -n`으로 지금 값을 기록하면 다음 `nstat`은 늘어난 값만 보여 주고, `-z`는 0인 항목도 보여 줍니다. 아래는 iproute2 7.4.0 소스(`misc/nstat.c`)의 출력 형식에 맞춘 예시입니다.

```console
$ nstat -n; sleep 60; nstat -z 'TcpExtTCPMD5*'
#kernel
TcpExtTCPMD5NotFound            0                  0.0
TcpExtTCPMD5Unexpected          0                  0.0
TcpExtTCPMD5Failure             0                  0.0
```

1분 동안 인증 오류로 버린 세그먼트가 없습니다. 같은 셸에서 `vtysh -c 'show bgp neighbors 192.0.2.21'`을 다시 실행해 `BGP state = Established`가 나오는지 확인합니다.

## GTSM은 같은 서브넷의 위조를 막지 못합니다

IP 패킷의 TTL은 라우터를 하나 지날 때마다 1씩 줄어듭니다. GTSM은 이 값으로 거리를 잽니다. 직접 연결된 이웃끼리 TTL을 최댓값 255로 보내고 255인 패킷만 받습니다.

```compare
title: GTSM이 TTL 255만 받을 때
panels:
  - t: 다른 망의 장비
    tone: green
    steps:
      - TTL 255로 위조해 보냄 | 출발지는 노드 주소
      - 라우터 하나를 지남 | TTL이 254가 됨
      - 받는 라우터 | TTL이 모자라 버림
  - t: 같은 서브넷의 장비
    tone: orange
    steps:
      - TTL 255로 위조해 보냄 | 출발지는 노드 주소
      - 거치는 라우터 없음 | TTL 255 그대로 도착
      - 받는 라우터 | GTSM은 통과, 인증으로 막아야 함
```

FRR의 `neighbor 192.0.2.21 ttl-security hops 1` 명령은 송신 TTL을 255로, 커널의 최소 수신 TTL을 `256 - 1 = 255`로 설정합니다. `ebgp-multihop`과 함께 쓸 수 없습니다.

GTSM은 양쪽에서 켜야 합니다. Cilium 문서에 따르면 eBGP 패킷의 기본 TTL은 1이고, Cilium 1.20.6의 `CiliumBGPPeerConfig`에는 GTSM 항목이 없습니다. 라우터에서만 `ttl-security`를 켜면 노드의 TTL 1 패킷을 버려 세션이 맺어지지 않습니다.

## 이웃마다 받을 경로 수를 제한합니다

정상 이웃이 실수로 인터넷 전체 경로를 보내면 인증과 GTSM은 그대로 통과합니다. 그래서 RFC 7454는 이웃마다 받을 경로 수에 상한을 두라고 권합니다.

노드 세 대가 LoadBalancer 주소 몇 개만 광고한다면 상한을 낮게 잡습니다. 라우터의 `vtysh` 설정 모드에서 `router bgp 65000` 아래에 입력합니다.

```text
address-family ipv4 unicast
 neighbor 192.0.2.21 maximum-prefix 100
exit-address-family
```

FRR 10.7.1의 기본 경고 기준은 상한의 75%입니다. 이 예에서는 76번째 경로에서 `%MAXPFX` 로그를, 101번째 경로에서 `%MAXPFXEXCEED` 로그를 남깁니다. 이어서 Cease 알림([RFC 4486](https://www.rfc-editor.org/rfc/rfc4486.html)의 하위 코드 1)을 보내고 세션을 끊습니다.

`restart`로 대기 시간(분)을 지정하지 않으면 FRR은 자동으로 재연결하지 않습니다. 원인을 해결한 뒤 라우터에서 `vtysh -c 'clear bgp 192.0.2.21'`을 실행합니다.

세션을 유지하려면 `warning-only`로 로그만 남기고 prefix-list로 받을 주소 대역(프리픽스)을 거릅니다.
