---
title: "XDP로 패킷을 일찍 버리면 CPU가 덜 바쁠까"
description: "같은 양의 패킷을 iptables와 랜카드 드라이버에서 각각 버릴 때 CPU 사용률이 얼마나 다른지 비교합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "64바이트 패킷을 초당 300만 개씩 버린 실험에서 코어 하나의 사용률은 `iptables raw`가 70.8%, native XDP가 35.2%였습니다."
  - "물리 랜카드 드라이버에서 `XDP_DROP`으로 일찍 버리면 패킷 정보를 담을 `sk_buff`를 만드는 일을 건너뛸 수 있습니다."
  - "generic XDP는 `sk_buff`를 만든 뒤에 실행됩니다."
tags: [XDP, eBPF, iptables, DDoS, sk_buff, veth]
needs: [nic-rx-path, ebpf-verifier]
next: [cilium-kpr]
sources:
  - { t: "XDP 논문 4.1절과 4.2절, 최대 처리량과 CPU 사용률", u: "https://raw.githubusercontent.com/xdp-project/xdp-paper/672dc5ad9022229ead875c605e1ff030dee02bee/xdp-the-express-data-path.pdf#page=8" }
  - { t: "XDP 논문 저자들의 실험 기록, 그림 4의 부하별 CPU 유휴율", u: "https://github.com/tohojo/xdp-paper/blob/672dc5ad9022229ead875c605e1ff030dee02bee/benchmarks/bench01_baseline.org#cpu-usage-for-lower-pps" }
  - { t: "리눅스 6.12 소스, igb 드라이버가 XDP를 실행하고 sk_buff를 만드는 순서", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/igb/igb_main.c#L8939-L8960" }
  - { t: "bpftool net 매뉴얼, 장치별 XDP 프로그램과 실행 모드 확인", u: "https://github.com/torvalds/linux/blob/v6.12/tools/bpf/bpftool/Documentation/bpftool-net.rst" }
  - { t: "RFC 8900 3.4절, IP 조각에서 포트 번호를 확인할 수 있는 조건", u: "https://www.rfc-editor.org/rfc/rfc8900.html#section-3.4" }
---

서버 한 대에 공격 패킷이 초당 수백만 개씩 쏟아집니다. 리눅스 방화벽 도구인 `iptables`로 차단 규칙을 넣었습니다. 방화벽이 버린 패킷 수는 계속 올라가는데 CPU는 여전히 쉴 틈이 없습니다. 패킷을 버리는 데도 이렇게 일이 많을까요?

## INPUT 규칙을 읽기 전에 무슨 일을 할까

커널은 목적지 IP 주소를 보고 **이 서버가 받을지 다른 곳으로 보낼지** 먼저 정합니다. 이 서버가 받을 패킷을 거르는 규칙 목록이 `iptables`의 `filter` 테이블에 있는 [`INPUT`](https://man7.org/linux/man-pages/man8/iptables.8.html)입니다. 첫 규칙에서 버려도 이미 경로를 정하는 데 CPU를 쓴 뒤입니다.

[랜카드가 패킷을 받는 과정](/posts/nic-rx-path/)으로 조금 더 거슬러 올라가 봅니다. 랜카드가 메모리에 패킷을 써 두면 드라이버가 수신 링에서 그 패킷을 찾습니다.

커널은 패킷의 데이터가 어디에 있고 길이가 얼마인지 따로 기록합니다. 이 정보를 담는 구조체가 [`sk_buff`](https://docs.kernel.org/networking/skbuff.html)입니다. 줄여서 `skb`라고 부릅니다. 패킷이 작아도 이 구조체를 준비하고 내용을 채우는 일은 남습니다.

드라이버가 수신 버퍼에서 패킷을 살펴보고 버리면 `skb`를 만드는 일도 줄일 수 있습니다. 이때 실행할 [eBPF 프로그램](/posts/ebpf/)을 붙이는 자리가 XDP(eXpress Data Path)입니다.

## 같은 XDP도 실행하는 자리가 다릅니다

리눅스 서버에서 네트워크 장치에 붙은 eBPF 프로그램을 봅니다. 아래는 `bpftool net` 매뉴얼에 나온 출력의 첫 두 줄입니다.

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
desc: 리눅스 6.12의 igb 드라이버로 이 서버가 받을 IPv4 패킷을 처리하는 예입니다.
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
  - t: iptables filter
    steps:
      - 드라이버 | 수신 버퍼 확인
      - sk_buff 준비 | 패킷 정보 기록
      - IP 처리 | 이 서버가 받을 패킷
      - INPUT | 첫 규칙에서 버림
```

리눅스 6.12의 `igb` 드라이버에서 native 모드의 실행 순서를 볼 수 있습니다. 먼저 `igb_run_xdp()`가 프로그램을 실행합니다. 프로그램이 패킷을 통과시키면 그제야 드라이버가 `igb_build_skb()` 같은 함수로 `skb`를 만듭니다. generic 모드에서는 프로그램이 패킷을 볼 때 이미 `skb`가 있습니다.

## XDP를 붙이기만 해도 빨라질까

2018년 XDP 논문의 그림 4를 봅니다. 연구진은 64바이트 패킷을 보내는 속도를 바꿔 가며 코어 하나의 사용률을 쟀습니다. `iptables`에서도 일찍 버리려고 `raw` 테이블의 `PREROUTING`에 차단 규칙을 넣었습니다. 이 규칙은 `skb`를 만든 뒤, `INPUT`으로 보낼지 정하기 전에 적용됩니다.

[연구진의 측정표](https://github.com/tohojo/xdp-paper/blob/672dc5ad9022229ead875c605e1ff030dee02bee/benchmarks/bench01_baseline.org#cpu-usage-for-lower-pps)에는 코어가 쉬는 시간이 전체의 몇 퍼센트인지 표시돼 있습니다. 100%에서 이 비율을 빼면 CPU 사용률이 나옵니다. 측정은 앞 그림의 `igb`가 아니라 `mlx5` 드라이버를 쓰는 Mellanox 랜카드(측정 기록의 `mlx5p1`)에서 했습니다.

| 버린 위치 | 64바이트 패킷이 초당 300만 개 들어올 때 코어 하나의 사용률 |
| --- | --- |
| `iptables raw`의 `PREROUTING` | 100% − 29.2% = **70.8%** |
| 랜카드 드라이버의 native XDP | 100% − 64.8% = **35.2%** |

같은 수의 패킷을 버릴 때 XDP 쪽이 CPU를 덜 썼습니다. 이번에는 패킷을 더 보내서 코어 하나가 초당 최대 몇 개까지 버릴 수 있는지 봅니다.

```bars
title: CPU 코어 하나가 1초 동안 버린 최대 패킷 수
rows:
  - { t: iptables raw, v: 480, label: 480만 개 }
  - { t: XDP로 세고 raw에서 버림, v: 450, label: 450만 개, tone: orange }
  - { t: XDP에서 버림, v: 2400, label: "2,400만 개", tone: blue }
foot: 2018년 논문의 64바이트 패킷 실험입니다. XDP는 native 모드로 실행했습니다.
```

가운데 줄을 봅니다. 패킷 수를 세고 전부 통과시키는 XDP 프로그램을 붙이자 최대 처리량이 초당 약 30만 개 줄었습니다. 프로그램을 실행하고 패킷을 넘기는 비용까지 합친 차이입니다. 마지막 줄에서야 `skb`를 만들고 방화벽 규칙을 읽는 일이 통째로 빠집니다.

## 패킷을 버릴지 누가 정할까

그래프 가운데 줄과 마지막 줄에서 프로그램이 돌려준 값은 각각 `XDP_PASS`와 `XDP_DROP`입니다. XDP 프로그램은 [다섯 가지 반환값](https://docs.cilium.io/en/v1.20/reference-guides/bpf/progtypes/) 중 하나로 드라이버에 할 일을 알립니다.

| 반환값 | 다음에 할 일 |
| --- | --- |
| `XDP_PASS` | 평소처럼 커널의 수신 처리를 이어 갑니다. |
| `XDP_DROP` | 여기서 패킷을 버립니다. |
| `XDP_TX` | 패킷을 받은 장치로 다시 내보냅니다. |
| `XDP_REDIRECT` | 프로그램이 지정한 다른 장치나 CPU 등으로 넘깁니다. |
| `XDP_ABORTED` | 패킷을 버립니다. `xdp_exception`에서 예외를 추적할 수 있습니다. |

의도한 차단에는 `XDP_DROP`을 쓰고 오류를 알릴 때는 `XDP_ABORTED`를 씁니다. 둘 다 `INPUT`까지 가지 않으니 그곳의 차단 규칙에 패킷 수가 찍히지 않습니다.

## 가상 랜카드 한쪽에만 붙여 봅니다

> [!WARNING]
> 아래 프로그램은 이더넷 헤더에 IPv4라고 표시된 패킷을 버립니다. 관리용 랜카드에 붙이면 IPv4로 연결한 SSH도 끊길 수 있습니다. 실습용 가상 장치에만 붙입니다.

우분투 실습 서버에 관리자 권한과 `ip`, `ping`(iputils), `bpftool`이 필요합니다. 컴파일에는 BPF를 지원하는 Clang과 GCC, `linux-libc-dev`, `libbpf-dev`를 씁니다. 서버에서 새 Bash 셸을 열고 빈 작업 폴더를 만듭니다. 실습이 끝날 때까지 같은 셸을 씁니다.

```bash
work=$(mktemp -d) && cd "$work"
```

실습 서버의 작업 폴더에 아래 코드를 `drop.c`로 저장합니다. [XDP 프로젝트의 예제](https://github.com/xdp-project/xdp-tutorial/blob/4e2bf5658434e8ae12f281b9b182bb188766a319/packet03-redirecting/xdp_prog_kern.c#L72-L73)처럼 이더넷 헤더를 읽어 그 뒤에 어떤 프로토콜이 오는지 확인합니다.

```c
#include <linux/bpf.h>
#include <linux/if_ether.h>
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_endian.h>

SEC("xdp")
int drop_ipv4(struct xdp_md *ctx)
{
    struct ethhdr *eth = (void *)(long)ctx->data;
    void *end = (void *)(long)ctx->data_end;

    if ((void *)(eth + 1) > end)
        return XDP_PASS;
    if (eth->h_proto == bpf_htons(ETH_P_IP))
        return XDP_DROP;
    return XDP_PASS;
}

char license_id[] SEC("license") = "GPL";
```

`eth + 1`은 이더넷 헤더 바로 다음 주소입니다. 이 주소가 패킷 끝인 `data_end`를 넘으면 헤더를 읽지 않고 통과시킵니다. 덕분에 [커널 검증기](/posts/ebpf-verifier/)는 `h_proto`를 읽는 경로에서 헤더 전체가 범위 안에 있음을 확인할 수 있습니다. `bpf_htons`는 IPv4를 뜻하는 `ETH_P_IP`를 헤더와 같은 바이트 순서로 바꿉니다.

`SEC("xdp")`는 컴파일한 파일에서 이 함수를 `xdp` 구역에 넣으라는 뜻입니다. 실습 서버의 작업 폴더에서 GCC로 헤더 경로를 구하고 Clang으로 컴파일합니다.

```bash
clang -O2 -g -target bpf -I"/usr/include/$(gcc -print-multiarch)" -c drop.c -o drop.o
```

[가상 랜카드인 veth](https://man7.org/linux/man-pages/man4/veth.4.html)는 한 쌍으로 만듭니다. 한쪽에서 내보낸 패킷을 다른 쪽이 받습니다.

[네트워크 네임스페이스](https://man7.org/linux/man-pages/man7/network_namespaces.7.html)는 장치와 주소를 따로 관리하는 공간입니다. 두 장치를 같은 공간에 두면 커널이 veth를 거치지 않고 자기 주소로 패킷을 보낼 수 있습니다.

실습 서버에서 작업 폴더 이름을 붙여 두 공간을 만듭니다. `ip -n` 뒤에 공간 이름을 적어 왼쪽의 `tx0`과 오른쪽의 `rx0`을 설정합니다.

```bash
left="left-${work##*/}"
right="right-${work##*/}"
sudo ip netns add "$left" &&
sudo ip netns add "$right" &&
sudo ip link add tx0 netns "$left" type veth peer name rx0 netns "$right" &&
sudo ip -n "$left" addr add 192.0.2.1/24 dev tx0 &&
sudo ip -n "$right" addr add 192.0.2.2/24 dev rx0 &&
sudo ip -n "$left" link set dev tx0 up &&
sudo ip -n "$right" link set dev rx0 up
```

실습 서버에서 `ip netns exec`를 쓰면 지정한 공간 안에서 명령이 실행됩니다. 왼쪽에서 오른쪽으로 `ping`을 한 번 보내고 `$?`로 종료 코드만 봅니다. 아래는 [ping(8) 매뉴얼](https://man7.org/linux/man-pages/man8/ping.8.html)의 종료 코드를 따른 예시입니다.

```console
$ sudo ip netns exec "$left" ping -c 1 -W 1 192.0.2.2 >/dev/null; echo $?
0
```

0이면 답을 받은 겁니다. 여기서부터 답이 없으면 두 장치의 주소와 상태를 먼저 확인합니다.

`sec xdp`는 `drop.o`의 `xdp` 구역에서 함수를 찾으라는 뜻입니다. 실습 서버의 작업 폴더에서 오른쪽 `rx0`에 프로그램을 붙이고 실행 모드를 확인합니다.

```bash
sudo ip -n "$right" link set dev rx0 xdp obj drop.o sec xdp
sudo ip netns exec "$right" bpftool net
```

`xdp:` 아래에서 `rx0` 옆에 `driver`가 나오는지 봅니다. [`ip link`](https://man7.org/linux/man-pages/man8/ip-link.8.html)에 `xdp`라고 쓰면 드라이버가 지원할 때는 native로 붙고 지원하지 않으면 generic으로 붙습니다.

## 프로그램을 떼면 다시 답이 올까

실습 서버의 왼쪽 공간에서 같은 IPv4 요청을 보냅니다. `-W 1`로 1초 동안 기다려도 답이 없으면 종료 코드는 1입니다. 오른쪽에서 `xdp off`로 프로그램을 떼고 왼쪽에서 한 번 더 보냅니다. 아래는 `ping(8)` 매뉴얼의 종료 코드를 따른 예시입니다.

```console
$ sudo ip netns exec "$left" ping -c 1 -W 1 192.0.2.2 >/dev/null; echo $?
1
$ sudo ip -n "$right" link set dev rx0 xdp off
$ sudo ip netns exec "$left" ping -c 1 -W 1 192.0.2.2 >/dev/null; echo $?
0
```

**0, 1, 0 순서**로 나오면 프로그램을 붙인 동안에만 답이 끊긴 겁니다. `bpftool net`에 나온 프로그램 번호만으로는 패킷을 버렸는지 알 수 없습니다.

리눅스 4.19부터 veth 드라이버도 native XDP를 지원합니다. 다만 이 실습에서는 `tx0`으로 보낼 때 [이미 `skb`를 만듭니다](https://github.com/torvalds/linux/blob/v6.12/drivers/net/veth.c#L723-L746). `rx0`에서 버려도 보내는 쪽이 들인 시간은 그대로입니다. 그래서 물리 랜카드에서 `skb` 생성을 건너뛰면 얼마나 빨라질지 이 실습으로는 알 수 없습니다.

실습 서버에서 방금 만든 두 공간을 지우면 안에 둔 가상 랜카드도 함께 사라집니다.

```bash
sudo ip netns del "$left"
sudo ip netns del "$right"
```

## 패킷 하나만 보고 결정할 수 있을까

여러 곳에서 패킷을 한꺼번에 보내 서비스를 방해하는 공격을 DDoS라고 합니다. 처음 장면에서 서버가 쓰지 않는 UDP 포트로 공격 패킷이 몰렸다고 해 봅니다.

실습에서 읽은 이더넷 헤더만으로는 포트를 알 수 없습니다. UDP 헤더까지 읽을 수 있으면 목적지 포트를 확인하고 그 자리에서 버릴 수 있습니다. 그런데 IP 패킷이 여러 조각으로 나뉘면 [첫 조각에만 포트 번호가 있습니다](https://www.rfc-editor.org/rfc/rfc8900.html#section-3.4). 나머지 조각은 따로 처리해야 합니다.

[실제 DDoS 차단 기록](https://blog.cloudflare.com/l4drop-xdp-ebpf-based-ddos-mitigations/)을 보면 공격 패킷의 특징이 바뀌자 새 규칙을 넣을 때까지 일부가 통과했습니다. 규칙을 바꾼 뒤에는 XDP가 버린 패킷 수와 통과시킨 패킷 수를 함께 봅니다. 정상 요청에 여전히 답이 오는지도 확인합니다.
