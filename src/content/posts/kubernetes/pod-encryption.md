---
title: "같은 스위치에 연결하면 파드 간 통신이 보일까"
description: "Cilium 기본 설정에서 노드 간 파드 트래픽이 평문으로 보이는 이유를 살펴보고 WireGuard의 암호화 범위와 경로 MTU 변화를 확인합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Cilium 1.20은 기본 설정에서 다른 노드로 가는 파드 패킷을 VXLAN으로 감싸지만 암호화하지는 않습니다. 전송 경로에서 패킷을 캡처하면 파드 주소와 HTTP 요청 줄이 그대로 보입니다."
  - "WireGuard는 기본적으로 서로 다른 노드의 파드 간 트래픽만 암호화해 UDP 51871번 포트로 보냅니다. 같은 노드 안의 통신은 제외합니다. `encryption.nodeEncryption=true`로 설정하면 컨트롤 플레인 노드를 제외한 노드 트래픽도 암호화합니다."
  - "노드 랜카드의 MTU가 1500바이트이고 기본 VXLAN 터널을 쓰는 경우, WireGuard를 켜면 파드의 경로 MTU가 1450바이트에서 1355바이트로 줄어듭니다."
tags: [Cilium, WireGuard, IPsec, 투명 암호화, VXLAN, MTU]
needs: [tcpdump-read, cilium-kpr]
next: [mtu-black-hole, cilium-host-firewall]
sources:
  - { t: "Cilium 1.20, WireGuard 투명 암호화와 암호화되는 구간 표", u: "https://docs.cilium.io/en/v1.20/security/network/encryption-wireguard/" }
  - { t: "Cilium 1.20, IPsec 투명 암호화와 키 교체", u: "https://docs.cilium.io/en/v1.20/security/network/encryption-ipsec/" }
  - { t: "Cilium 1.20, 투명 암호화의 알려진 문제와 strict mode", u: "https://docs.cilium.io/en/v1.20/security/network/encryption/" }
  - { t: "Cilium 1.20.6 소스, 터널과 암호화의 MTU 계산", u: "https://github.com/cilium/cilium/blob/v1.20.6/pkg/mtu/mtu.go" }
  - { t: "tcpdump 4.99.7 시험 자료, VXLAN 안쪽 패킷 출력", u: "https://github.com/the-tcpdump-group/tcpdump/blob/tcpdump-4.99.7/tests/vxlan.out" }
---

사무실의 쿠버네티스 노드 세 대가 다른 팀 서버와 같은 스위치에 연결돼 있습니다. 파드끼리는 TLS 없이 HTTP로 통신합니다. 다른 노드로 가는 요청은 스위치를 지나는 동안 읽을 수 있는 상태일까요?

## 노드의 랜카드에서 HTTP 요청 줄이 보입니다

실습 클러스터에 기본 설정으로 설치한 Cilium 1.20.6은 다른 노드로 가는 파드 패킷을 VXLAN으로 감싸 UDP 8472번 포트로 보냅니다. VXLAN은 이더넷 프레임 앞에 두 노드의 주소를 담은 IP 헤더와 UDP, VXLAN 헤더를 붙입니다.

내 PC에서 `kubectl get nodes`로 노드 이름을 확인하고, 아래 명령으로 `node-01`에 `client`를, `node-02`에 웹 서버 `web`을 띄웁니다. `enc-demo` 네임스페이스가 이미 있으면 생성 단계에서 멈춥니다.

```bash
(
  set -e
  kubectl create namespace enc-demo
  kubectl -n enc-demo run web --image=registry.k8s.io/e2e-test-images/agnhost:2.68.0 \
    --overrides='{"spec":{"nodeName":"node-02"}}' -- netexec --http-port=8080
  kubectl -n enc-demo run client --image=nicolaka/netshoot \
    --overrides='{"spec":{"nodeName":"node-01"}}' --command -- sleep 1h
  kubectl -n enc-demo wait --for=condition=Ready pod/web pod/client --timeout=120s
)
```

`node-01`에 SSH로 접속해 스위치로 패킷을 보내는 랜카드 `eth0`에서 VXLAN 패킷을 캡처합니다. `-t`는 시각을 빼고 출력합니다.

```bash
sudo tcpdump -n -t -i eth0 -c 10 'udp port 8472'
```

`tcpdump`가 기다리는 동안 내 PC에서 `kubectl -n enc-demo get pod web -o wide`로 `web`의 IP를 확인하고, 아래 주소를 그 IP로 바꿔 요청을 보냅니다.

```bash
kubectl -n enc-demo exec client -- curl -sS http://10.244.3.78:8080/
```

`node-01`의 출력 예시입니다. tcpdump 4.99.7 시험 자료의 VXLAN 출력 형식에 Cilium 공식 문서의 HTTP 요청 줄을 넣었습니다.

```text
...
IP 192.0.2.11.45149 > 192.0.2.12.8472: VXLAN, flags [I] (0x08), ...
IP 10.244.1.35.51116 > 10.244.3.78.8080: Flags [P.], ..., length 80: HTTP: GET / HTTP/1.1
...
```

첫 줄은 `node-01`(192.0.2.11)에서 `node-02`로 가는 바깥쪽 패킷입니다. tcpdump는 8472번 포트를 VXLAN으로 해석해 다음 줄에 안쪽 패킷을 출력합니다. 파드 주소와 HTTP 요청 줄이 그대로 보입니다.

[VXLAN 헤더](https://www.rfc-editor.org/rfc/rfc7348.html#section-5)는 8바이트로, 플래그와 네트워크 번호(VNI)만 담습니다. VXLAN은 안쪽 패킷을 암호화하지 않습니다. 직접 라우팅 모드는 터널 없이 파드 주소로 바로 보내므로 바깥쪽 헤더도 없습니다.

스위치는 보통 목적지 장비의 포트로만 프레임을 보냅니다. 그래도 포트 미러링을 켠 스위치나 가상 머신 호스트는 이 패킷을 복사할 수 있습니다.

## WireGuard는 어느 구간을 암호화할까

Cilium의 투명 암호화는 앱을 고치지 않고 노드에서 패킷을 암호화합니다. 주로 WireGuard나 IPsec을 씁니다.

WireGuard를 켜면 각 노드의 Cilium 에이전트가 키 쌍을 만들고 공개 키를 CiliumNode 리소스의 `network.cilium.io/wg-pub-key` 주석에 등록합니다. 다른 노드는 이 키로 `cilium_wg0` 장치에 UDP 51871번 터널을 만듭니다.

```compare
title: node-01의 eth0에서 잡은 파드 요청
panels:
  - t: 기본 설정
    tone: red
    steps:
      - 바깥 IP와 UDP 8472 | 192.0.2.11 → 192.0.2.12
      - VXLAN 헤더 | 플래그와 VNI만 있음
      - 안쪽 IP와 TCP | 파드 주소와 포트가 보임
      - HTTP | GET / HTTP/1.1이 보임
  - t: WireGuard 켬
    tone: green
    steps:
      - 바깥 IP와 UDP 51871 | 192.0.2.11 → 192.0.2.12
      - WireGuard 헤더 | 받는 쪽 번호와 카운터
      - 암호문 | VXLAN과 파드 패킷이 통째로 들어 있음
    note: 기본 VXLAN 모드에서는 VXLAN으로 한 번, WireGuard로 한 번 감쌉니다.
```

암호화하지 않는 구간도 있습니다. Cilium 공식 문서의 표에서 자주 쓰는 경우만 추렸습니다.

| 보내는 쪽 → 받는 쪽 | WireGuard 기본 | `nodeEncryption=true` |
| --- | --- | --- |
| 파드 → 다른 노드의 파드 | 암호화 | 암호화 |
| 파드 → 같은 노드의 파드 | 안 함 | 안 함 |
| 노드나 `hostNetwork` 파드 → 다른 노드 | 안 함 | 암호화(컨트롤 플레인 노드 제외) |
| 클러스터 밖 클라이언트 → 노드 | 안 함 | 안 함 |

같은 노드의 파드끼리 주고받는 패킷은 랜카드 밖으로 나가지 않으므로 암호화하지 않습니다.

Cilium 1.20의 `nodeEncryption`은 WireGuard에서만 작동하는 베타 기능입니다. 켜도 `node-role.kubernetes.io/control-plane` 라벨이 있는 노드는 제외합니다. 새 공개 키를 API 서버에 올리는 연결이 바꾸려는 키로 암호화되면 노드가 API 서버에 닿지 못하기 때문입니다. 이 연결은 보통 쿠버네티스 자체의 TLS가 보호합니다.

## WireGuard를 켜고 eth0에서 다시 확인합니다

노드 커널에 WireGuard 모듈이 있어야 하며, 리눅스 5.6부터는 커널에 들어 있습니다. 노드 사이 방화벽에서 UDP 51871번 포트를 양방향으로 허용합니다.

> [!WARNING]
> 각 노드에서 Cilium 에이전트가 다시 시작됩니다. 시험 클러스터에서 먼저 테스트하고 운영 클러스터에서는 작업 시간을 미리 정합니다.

Helm 저장소 이름이 `cilium`이면 내 PC에서 지금 값을 작업 폴더에 저장한 뒤 WireGuard를 켭니다. 바뀐 설정은 에이전트를 다시 시작해야 적용됩니다.

```bash
work=$(mktemp -d) || exit 1
helm get values cilium -n kube-system -o yaml > "$work/cilium-values-before.yaml"
helm upgrade cilium cilium/cilium --version 1.20.6 -n kube-system --reuse-values \
  --set encryption.enabled=true --set encryption.type=wireguard
kubectl -n kube-system rollout restart ds/cilium
kubectl -n kube-system rollout status ds/cilium
```

내 PC에서 Cilium 파드 하나의 상태를 봅니다. 아래는 [1.20.6 소스의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/pkg/client/client.go#L822-L839)에 맞춘 예시이고, 공개 키는 `...`로 줄였습니다.

```console
$ kubectl -n kube-system exec ds/cilium -- cilium-dbg status | grep -o 'NodeEncryption.*'
NodeEncryption: Disabled, cilium_wg0 (Pubkey: ..., Port: 51871, Peers: 2)]
```

`Peers`는 전체 노드 수에서 자기 자신을 뺀 값이어야 합니다. 노드가 세 대이므로 2입니다. `NodeEncryption: Disabled`는 노드 자체가 보내는 트래픽은 암호화하지 않는다는 뜻입니다.

`node-01`에서 51871번 포트를 캡처하는 동안 내 PC에서 앞의 `curl`을 다시 실행합니다. 아래는 tcpdump 4.99.7 소스(`print-udp.c`)의 UDP 출력 형식을 따른 예시입니다.

```console
$ sudo tcpdump -n -t -i eth0 -c 1 'udp port 51871'
...
IP 192.0.2.11.51871 > 192.0.2.12.51871: UDP, length ...
```

이제 노드 주소와 패킷 길이만 보입니다. `node-01`에서 8472번 포트를 다시 캡처하며 내 PC에서 같은 요청을 보내도 HTTP 요청 줄이 나오지 않아야 합니다.

## 파드의 경로 MTU가 줄어듭니다

MTU는 패킷을 쪼개지 않고 보낼 수 있는 최대 크기입니다. Cilium 1.20.6은 IPv4 VXLAN을 쓰면 50바이트, WireGuard를 쓰면 95바이트를 노드 랜카드의 MTU에서 뺍니다. 남은 값이 파드 기본 경로의 MTU입니다. 95바이트는 WireGuard 헤더와 인증 태그 32, 바깥 IP 헤더 40(IPv6 기준), UDP 8, 길이를 맞추는 패딩 최대 15바이트의 합입니다.

```bars
title: 노드 랜카드의 MTU가 1500바이트일 때 파드 경로 MTU
desc: Cilium 1.20.6 소스의 계산입니다. IPsec은 128비트 키 기준입니다.
rows:
  - { t: 직접 라우팅, v: 1500, label: 1500바이트, tone: gray }
  - { t: VXLAN, v: 1450, label: 1450바이트, tone: gray }
  - { t: 직접 라우팅 + IPsec, v: 1423, label: 1423바이트, tone: blue }
  - { t: 직접 라우팅 + WireGuard, v: 1405, label: 1405바이트, tone: blue }
  - { t: VXLAN + IPsec, v: 1373, label: 1373바이트, tone: orange }
  - { t: VXLAN + WireGuard, v: 1355, label: 1355바이트, tone: orange }
```

실습 클러스터의 경로 MTU는 `1500 - 50 - 95 = 1355`바이트입니다. 파드의 `eth0` MTU는 1500바이트 그대로이고 기본 경로의 MTU만 줄어듭니다.

내 PC에서 `client` 파드의 기본 경로를 봅니다. 아래는 iproute2 출력 형식에 맞춘 예시입니다.

```console
$ kubectl -n enc-demo exec client -- ip route show default
default via 10.244.1.1 dev eth0 mtu 1355
```

전송 경로에 MTU가 더 작은 구간이 있다면 [큰 패킷만 멈추는 문제](/posts/mtu-black-hole/)를 확인합니다.

실습을 마치면 내 PC에서 `kubectl delete namespace enc-demo`로 파드를 지웁니다.

## 키는 누가 바꿀까

에이전트는 WireGuard 개인 키를 파일에 저장합니다. 재부팅이나 재설치로 키가 바뀌면 CiliumNode 주석의 공개 키가 바뀌고, 다른 노드도 새 공개 키를 씁니다. 패킷을 암호화하는 세션 키는 만든 지 [120초](https://github.com/torvalds/linux/blob/v6.12/drivers/net/wireguard/messages.h#L45)가 지나면 WireGuard가 상대 노드와 새로 협상합니다.

IPsec은 키를 Secret `cilium-ipsec-keys`에 저장하고 운영자가 직접 교체합니다.

## 앱 사이 mTLS와 무엇이 다를까

WireGuard와 IPsec은 노드마다 키를 두고 노드 사이 통신만 보호합니다. 받는 쪽은 어느 노드가 보냈는지만 확인합니다. 노드에서 root 권한으로 `cilium_wg0`을 캡처하면 암호화 전 패킷이 보입니다.

상호 TLS(mTLS)에서는 앱이나 앱을 대신하는 프록시가 TLS 연결을 맺고, 양쪽이 인증서로 상대가 어떤 워크로드인지 확인합니다. 같은 노드 안의 통신도 암호화합니다. 대신 인증서 발급과 교체를 따로 관리해야 합니다.

> [!WARNING]
> Cilium이 새 파드를 인식하기 전에 해당 파드로 보내는 처음 몇 개의 패킷은 평문으로 나갈 수 있습니다. 클러스터 밖으로 나가는 트래픽(egress)을 네트워크 정책으로 차단합니다. 또는 `encryption.strictMode.egress.enabled`를 켜고 파드 IP 주소 범위(CIDR)를 지정합니다. 터널 모드에서는 `allowRemoteNodeIdentities`도 켭니다. egress strict mode는 IPv4 파드 CIDR만 보호합니다.
