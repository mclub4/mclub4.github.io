---
title: "XDP로 패킷을 일찍 버리면 CPU가 덜 바쁠까"
description: "iptables 첫 규칙에서 패킷을 버릴 때와 랜카드 드라이버에서 바로 버릴 때, CPU가 하는 일은 어떻게 다를까요?"
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "물리 랜카드의 드라이버는 보통 패킷 정보를 담을 `sk_buff`를 만들기 전에 native XDP 프로그램을 실행합니다."
  - "여기서 `XDP_DROP`으로 버리면 `sk_buff`를 만들고 IP 주소에 따라 패킷의 경로를 정하는 일을 건너뜁니다."
  - "generic XDP는 드라이버의 지원 없이도 쓸 수 있지만 `sk_buff`를 만든 뒤에 실행됩니다."
tags: [XDP, eBPF, iptables, DDoS, sk_buff, veth]
needs: [nic-rx-path, ebpf-verifier]
next: [cilium-kpr]
sources:
  - { t: "XDP 논문, CPU 코어 수에 따른 패킷 처리량과 CPU 사용률", u: "https://raw.githubusercontent.com/xdp-project/xdp-paper/master/xdp-the-express-data-path.pdf#page=8" }
  - { t: "리눅스 6.12 소스, igb 드라이버가 XDP를 실행하고 sk_buff를 만드는 순서", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/igb/igb_main.c#L8939-L8960" }
  - { t: "Cilium의 BPF 가이드, XDP 반환값과 드라이버별 지원 버전", u: "https://docs.cilium.io/en/stable/reference-guides/bpf/progtypes/" }
  - { t: "bpftool net 매뉴얼, 장치별 XDP 프로그램과 실행 모드 확인", u: "https://github.com/libbpf/bpftool/blob/main/docs/bpftool-net.rst" }
  - { t: "ip-link(8) 매뉴얼, XDP 프로그램을 붙이고 떼는 방법", u: "https://man7.org/linux/man-pages/man8/ip-link.8.html" }
---

서버 한 대에 공격 패킷이 초당 수백만 개씩 쏟아집니다. 리눅스 방화벽 도구인 `iptables`로 차단 규칙을 넣었습니다. 방화벽이 버린 패킷 수는 계속 올라가는데 CPU는 여전히 쉴 틈이 없습니다. 패킷을 버리는 데도 이렇게 일이 많을까요?

## 방화벽 규칙을 읽기 전에 무슨 일을 할까

`iptables`에서 이 서버가 받을 패킷을 거르는 규칙 목록이 [`INPUT`](https://man7.org/linux/man-pages/man8/iptables.8.html)입니다. 첫 규칙에서 패킷을 버리면 나머지 규칙은 읽지 않아도 됩니다. 그런데 커널은 이 패킷이 `INPUT`을 거쳐야 한다는 걸 어떻게 알았을까요?

서버는 다른 컴퓨터로 가는 패킷을 중간에서 전달하기도 합니다. 그래서 커널은 목적지 IP 주소를 보고 **이 서버가 받을지 다른 곳으로 보낼지** 먼저 정합니다. 첫 규칙을 읽을 때는 이미 이 일을 마친 뒤입니다.

[랜카드가 패킷을 받는 과정](/posts/nic-rx-path/)으로 조금 더 거슬러 올라가 봅니다. 랜카드가 메모리에 패킷을 써 두면 드라이버가 수신 링에서 그 패킷을 찾습니다.

커널은 패킷의 데이터가 어디에 있고 길이가 얼마인지 따로 기록합니다. 이 정보를 담는 구조체가 [`sk_buff`](https://docs.kernel.org/networking/skbuff.html)입니다. 줄여서 `skb`라고 부릅니다. 패킷이 작아도 이 구조체를 준비하고 내용을 채우는 일은 남습니다.

그런데 버릴 패킷이라면 `skb`까지 만들어야 할까요? 드라이버가 수신 버퍼에서 바로 패킷을 살펴보고 버릴 수도 있습니다. 이때 실행할 [eBPF 프로그램](/posts/ebpf/)을 붙이는 자리가 XDP(eXpress Data Path)입니다.

## 같은 XDP도 실행하는 자리가 다릅니다

`bpftool net`으로 네트워크 장치에 붙은 eBPF 프로그램을 봅니다. 매뉴얼의 예에서 첫 두 줄만 보겠습니다.

```console
$ sudo bpftool net
xdp:
eth0(2) driver id 198
...
```

`eth0`에 붙은 프로그램의 번호는 198입니다. 여기서 눈여겨볼 말은 **`driver`**입니다. 랜카드 드라이버가 직접 프로그램을 실행하는 native 모드입니다. 드라이버도 커널의 일부입니다.

[리눅스 4.12부터](https://github.com/torvalds/linux/commit/b5cdae3291f7)는 드라이버가 XDP를 지원하지 않아도 generic 모드로 쓸 수 있습니다. 이때는 여러 장치가 공통으로 쓰는 커널의 수신 코드에서 프로그램을 실행합니다. 위 출력에서 `driver` 자리에 `generic`이 나옵니다.

```compare
title: 물리 랜카드로 들어온 패킷 하나를 버리기까지
panels:
  - t: native XDP
    tone: blue
    steps:
      - 드라이버 | 수신 버퍼 확인
      - XDP_DROP | 여기서 버림
  - t: generic XDP
    steps:
      - 드라이버 | 수신 버퍼 확인
      - sk_buff 준비 | 패킷 정보 기록
      - XDP_DROP | 여기서 버림
  - t: iptables
    steps:
      - 드라이버 | 수신 버퍼 확인
      - sk_buff 준비 | 패킷 정보 기록
      - IP 처리 | 이 서버가 받을 패킷
      - INPUT | 첫 규칙에서 버림
```

리눅스 6.12의 `igb` 드라이버에서 native 모드의 실행 순서를 볼 수 있습니다. 먼저 `igb_run_xdp()`가 프로그램을 실행합니다. 프로그램이 패킷을 통과시키면 그제야 드라이버가 `igb_build_skb()` 같은 함수로 `skb`를 만듭니다. generic 모드에서는 프로그램이 패킷을 볼 때 이미 `skb`가 있습니다.

## XDP를 붙이기만 해도 빨라질까

2018년 XDP 논문에 나온 실험을 봅니다. 연구진은 CPU 코어 하나로 1초에 패킷을 몇 개나 버릴 수 있는지 쟀습니다. `iptables`에서도 패킷을 최대한 일찍 버리려고 `raw` 테이블에 차단 규칙을 넣었습니다. 이 규칙은 `skb`를 만든 뒤, `INPUT`에 도착하기 전에 적용됩니다.

```bars
title: CPU 코어 하나가 1초 동안 버린 패킷 수
rows:
  - { t: iptables raw, v: 480, label: 480만 개 }
  - { t: XDP 통과 후 raw, v: 450, label: 450만 개, tone: orange }
  - { t: XDP에서 버림, v: 2400, label: "2,400만 개", tone: blue }
foot: 2018년 논문의 실험 장비에서 측정한 값입니다.
```

가운데 줄을 봅니다. XDP에서 패킷 수만 세고 전부 통과시켰더니 오히려 초당 30만 개를 덜 처리했습니다. 원래 하던 일에 개수를 세는 일까지 더했으니까요. 마지막 줄에서야 `skb`를 만들고 방화벽 규칙을 읽는 일이 통째로 빠집니다.

## 패킷을 버릴지 누가 정할까

그래프 가운데 줄과 마지막 줄에서 프로그램이 돌려준 값은 각각 `XDP_PASS`와 `XDP_DROP`입니다. 패킷을 받을 때마다 프로그램은 다음 다섯 가지 중 하나를 고릅니다.

| 반환값 | 다음에 할 일 |
| --- | --- |
| `XDP_PASS` | 평소처럼 커널의 수신 처리를 이어 갑니다. |
| `XDP_DROP` | 여기서 패킷을 버립니다. |
| `XDP_TX` | 패킷을 받은 장치로 다시 내보냅니다. |
| `XDP_REDIRECT` | 프로그램이 지정한 다른 장치나 CPU 등으로 넘깁니다. |
| `XDP_ABORTED` | 패킷을 버립니다. `xdp_exception`에서 예외를 추적할 수 있습니다. |

공격 패킷을 알아보고 의도대로 버렸다면 `XDP_DROP`입니다. 프로그램이 처리 도중 오류를 만났다면 `XDP_ABORTED`로 알립니다. 둘 다 `INPUT`까지 가지 않으니 기존 차단 규칙에 찍히는 패킷 수는 늘지 않습니다.

## 가상 랜카드 한쪽에만 붙여 봅니다

> [!WARNING]
> 아래 프로그램은 들어오는 패킷을 전부 버립니다. [커널 검증기](/posts/ebpf-verifier/)를 통과해도 원격 서버의 관리용 랜카드에 붙이면 SSH 연결까지 끊깁니다. 실습용 가상 장치에만 붙입니다.

리눅스 실습 환경에 관리자 권한과 `ip`, `ping`, `bpftool`이 필요합니다. 컴파일에는 리눅스 헤더와 BPF를 지원하는 Clang을 씁니다. 아래는 [Cilium 가이드의 예제](https://docs.cilium.io/en/stable/reference-guides/bpf/toolchain/)를 조금 바꾼 코드입니다. 빈 폴더에 `drop.c`로 저장합니다.

```c
#include <linux/bpf.h>
#define SEC(name) __attribute__((section(name), used))

SEC("xdp")
int drop_all(struct xdp_md *ctx)
{
    return XDP_DROP;
}

char license_id[] SEC("license") = "GPL";
```

`SEC("xdp")`는 컴파일한 파일에서 이 함수를 `xdp`라는 구역에 넣으라는 뜻입니다. 우분투에서 GCC를 쓰는 경우 `cc -print-multiarch`로 헤더가 있는 폴더 이름을 구합니다.

```bash
clang -O2 -g -target bpf -I/usr/include/$(cc -print-multiarch) -c drop.c -o drop.o
```

[가상 랜카드인 veth](https://man7.org/linux/man-pages/man4/veth.4.html)는 한 쌍으로 만듭니다. 한쪽에서 내보낸 패킷을 다른 쪽이 받습니다. 두 장치를 같은 서버에 그냥 두면 커널이 자기 주소로 가는 패킷을 내부에서 바로 전달할 수 있습니다.

그래서 장치와 주소를 따로 관리하는 공간인 [네트워크 네임스페이스](https://man7.org/linux/man-pages/man7/network_namespaces.7.html)를 두 개 만듭니다. `left`에 `tx0`을, `right`에 `rx0`을 둡니다. `ip -n` 뒤에는 작업할 공간의 이름을 적습니다. 이미 쓰는 이름이 있다면 실습 전체에서 다른 이름으로 바꿉니다.

```bash
sudo ip netns add left
sudo ip netns add right
sudo ip link add tx0 netns left type veth peer name rx0 netns right
sudo ip -n left addr add 192.0.2.1/24 dev tx0
sudo ip -n right addr add 192.0.2.2/24 dev rx0
sudo ip -n left link set dev tx0 up
sudo ip -n right link set dev rx0 up
```

`ip netns exec left` 뒤에 적은 명령은 `left` 안에서 실행됩니다. 여기서 `right`로 `ping`을 한 번 보냅니다. 설명을 위해 출력은 숨기고 `$?`로 직전 명령의 종료 코드만 봅니다.

```console
$ sudo ip netns exec left ping -c 1 -W 1 192.0.2.2 >/dev/null; echo $?
0
```

0이면 답을 받은 겁니다. 여기서부터 답이 없으면 두 장치의 주소와 상태를 먼저 확인합니다.

이제 받는 쪽인 `rx0`에 프로그램을 붙입니다. `sec xdp`는 `drop.o`의 `xdp` 구역에서 함수를 찾으라는 뜻입니다.

```bash
sudo ip netns exec right ip link set dev rx0 xdp obj drop.o sec xdp
sudo ip netns exec right bpftool net
```

`xdp:` 아래에서 `rx0` 옆에 `driver`가 나오는지 봅니다. `ip link`에 `xdp`라고 쓰면 드라이버가 지원할 때는 native로 붙고 지원하지 않으면 generic으로 붙습니다. native만 허용하려면 `xdp obj` 대신 `xdpdrv obj`를 씁니다. generic으로 시험하려면 `xdpgeneric obj`를 씁니다.

## 프로그램을 떼면 다시 답이 올까

같은 요청을 다시 보냅니다. `-W 1`로 1초 동안 기다려도 답이 없으면 1입니다. 이어서 `xdp off`로 프로그램을 떼고 한 번 더 보냅니다.

```console
$ sudo ip netns exec left ping -c 1 -W 1 192.0.2.2 >/dev/null; echo $?
1
$ sudo ip netns exec right ip link set dev rx0 xdp off
$ sudo ip netns exec left ping -c 1 -W 1 192.0.2.2 >/dev/null; echo $?
0
```

**0, 1, 0 순서**로 나오면 프로그램을 붙인 동안에만 답이 끊긴 겁니다. `bpftool net`에 나온 프로그램 번호만으로는 패킷을 버렸는지 알 수 없습니다.

리눅스 4.19부터 veth 드라이버도 native XDP를 지원합니다. 다만 이 실습에서는 `tx0`으로 보낼 때 [이미 `skb`를 만듭니다](https://github.com/torvalds/linux/blob/v6.12/drivers/net/veth.c#L723-L746). `rx0`에서 버려도 보내는 쪽이 들인 시간은 그대로입니다. 그래서 물리 랜카드에서 `skb` 생성을 건너뛰면 얼마나 빨라질지 이 실습으로는 알 수 없습니다.

실습을 마치면 두 공간을 지웁니다. 안에 넣어 둔 가상 랜카드도 함께 사라집니다.

```bash
sudo ip netns del left
sudo ip netns del right
```

## 패킷 하나만 보고 결정할 수 있을까

여러 곳에서 패킷을 한꺼번에 보내 서비스를 방해하는 공격을 DDoS라고 합니다. 처음 장면에서 서버가 쓰지 않는 UDP 포트로 공격 패킷이 몰렸다고 해 봅니다. 목적지 포트 번호를 읽으면 그 자리에서 버릴 수 있습니다. 반면 로그인에 실패한 요청은 패킷 하나만 보고 알아낼 수 없습니다.

[실제 DDoS 차단 기록](https://blog.cloudflare.com/l4drop-xdp-ebpf-based-ddos-mitigations/)을 보면 공격 패킷의 특징이 바뀌자 새 규칙을 넣을 때까지 일부가 통과했습니다. 규칙을 바꾼 뒤에는 XDP가 버린 패킷 수와 서버까지 들어온 패킷 수를 함께 봅니다. 정상 요청에 여전히 답이 오는지도 확인합니다.

여러 서버 중 요청을 받을 한 대를 고르는 로드밸런서도 XDP를 씁니다. 쿠버네티스에서 서버 한 대를 노드라고 합니다. 외부 요청이 A 노드로 들어왔는데 로드밸런서가 고른 웹 서버는 B 노드에서 돌고 있다고 해 봅니다.

쿠버네티스에서 네트워크를 맡는 [Cilium은 1.8부터](https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/#loadbalancer-nodeport-xdp-acceleration) 이런 요청에 XDP 가속을 지원합니다. 가속을 켜면 A의 랜카드 드라이버에서 곧바로 B로 패킷을 보낼 수 있습니다. [같은 클러스터 안에서 앱이 연결을 열 때](/posts/cilium-kpr/)는 첫 패킷을 만들기도 전에 요청을 받을 곳을 고를 수 있습니다.
