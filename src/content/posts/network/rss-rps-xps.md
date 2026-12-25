---
title: "CPU가 8개인데 왜 하나만 softirq로 바쁠까"
description: "한 CPU에 패킷 처리가 몰리는 이유와 RSS, RPS, RFS, XPS가 큐나 CPU를 고르는 기준을 살펴봅니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "수신 큐가 하나면 보통 인터럽트를 받은 CPU에 수신 softirq가 몰립니다. `ethtool -l`로 채널 수를 확인하고, 랜카드가 지원하면 `-L`로 늘립니다."
  - "RSS는 헤더의 해시로 수신 큐를, RPS는 흐름의 해시로 IP와 TCP 처리를 맡을 CPU를 고릅니다. RSS 설정이 그대로면 한 TCP 연결로 받는 패킷은 같은 큐로 갑니다."
  - "RFS는 앱이 최근에 소켓을 쓴 CPU를 우선합니다. XPS는 보내는 CPU나 수신 큐를 기준으로 송신 큐를 고릅니다."
tags: [RSS, RPS, RFS, XPS, softirq, ethtool]
needs: [nic-rx-path]
next: [tc-qdisc, xdp, nic-irq-socket]
sources:
  - { t: "리눅스 6.12 문서, Scaling in the Linux Networking Stack", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/scaling.rst" }
  - { t: "Red Hat Enterprise Linux 9, 네트워크 성능 조정(softirq, 채널, XPS)", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/monitoring_and_managing_system_status_and_performance/tuning-the-network-performance_monitoring-and-managing-system-status-and-performance" }
  - { t: "ethtool 7.2 소스, 간접 테이블 출력 형식", u: "https://git.kernel.org/pub/scm/network/ethtool/ethtool.git/tree/common.c?h=v7.2" }
  - { t: "리눅스 6.12 소스, get_rps_cpu와 netdev_pick_tx", u: "https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L4264-L4290" }
  - { t: "리눅스 6.12 소스, rps_cpus와 xps_cpus 파일", u: "https://github.com/torvalds/linux/blob/v6.12/net/core/net-sysfs.c#L834-L854" }
---

CPU가 8개인 서버에서 파일을 받습니다. `top`에서 CPU별 사용률을 보니 한 CPU만 `si`가 높습니다. `si`는 softirq 처리에 쓴 시간의 비율입니다. 나머지 일곱 개는 거의 놀고 있는데 전송 속도는 더 오르지 않습니다.

먼저 파일을 몇 개의 TCP 연결로 받는지 봅니다. 연결이 하나면 패킷은 한 흐름이라 수신 큐(rx queue)를 늘리고 RPS를 켜도 여러 CPU가 나눠 처리하지 않습니다. 그때는 여러 연결로 나눠 받는 방법을 찾아야 합니다. 아래는 연결이 여럿인데도 한 CPU에 몰릴 때 보는 순서입니다.

## CPU7에서 수신 softirq가 가장 자주 실행됐습니다

랜카드는 인터럽트로 패킷 도착을 알립니다. 받은 패킷은 softirq에서 처리합니다. 커널이 인터럽트 처리기에서 미뤄 둔 일을 나중에 실행하는 방식입니다. [랜카드가 받은 패킷은 어디서 사라질까](/posts/nic-rx-path/)에서 이 과정을 설명합니다.

서버에서 CPU별 softirq 실행 횟수를 1초마다 봅니다. 아래는 Red Hat 문서의 출력입니다. 문서에 나온 여러 예시는 한 서버에서 얻은 결과로 가정합니다.

```console
$ watch -n1 'grep -E "CPU|NET_RX|NET_TX" /proc/softirqs'
                    CPU0       CPU1   CPU2       CPU3   CPU4   CPU5       CPU6   CPU7
      NET_TX:      49672      52610  28175      97288  12633  19843      18746 220689
      NET_RX:         96       1615    789         46     31   1735       1315 470798
```

`NET_RX`는 수신 softirq, `NET_TX`는 송신 softirq입니다. 숫자는 부팅 후 각 CPU가 처리기를 실행한 [누적 횟수](https://github.com/torvalds/linux/blob/v6.12/kernel/softirq.c#L551)입니다. 패킷 수와는 다릅니다.

CPU7의 `NET_RX`는 47만 번이 넘고 나머지는 많아야 1,735번입니다. 지금도 CPU7에 일이 몰리는지 보려면 파일을 받는 동안 각 CPU의 `NET_RX`가 얼마나 늘어나는지 비교합니다.

## 랜카드가 수신 큐를 하나만 씁니다

수신 큐는 패킷을 담을 메모리 공간을 관리하는 링 모양의 목록입니다. 보통 큐마다 인터럽트가 따로 있어 여러 CPU가 나눠 받을 수 있습니다.

[ethtool 매뉴얼](https://man7.org/linux/man-pages/man8/ethtool.8.html)은 인터럽트 하나와 그 인터럽트를 일으키는 큐들을 묶어 채널이라고 부릅니다. 서버에서 채널 수를 봅니다. Red Hat 문서의 XPS 절에 나온 출력입니다.

```console
$ ethtool -l enp1s0
Channel parameters for enp1s0:
Pre-set maximums:
RX:		0
TX:		0
Other:		0
Combined:	4
Current hardware settings:
RX:		0
TX:		0
Other:		0
Combined:	1
```

`Combined`는 수신과 송신을 함께 맡는 채널입니다. 이 랜카드는 최대 4개를 지원하지만 지금은 1개만 씁니다.

여기서는 채널마다 수신 큐와 송신 큐가 하나씩 있다고 가정합니다. 다른 CPU에 일을 넘기지 않으면 보통 인터럽트를 받은 CPU가 패킷을 처리합니다.

## RSS는 패킷 헤더를 보고 수신 큐를 고릅니다

RSS(Receive Side Scaling)를 켜면 랜카드가 패킷을 여러 수신 큐에 나눠 보냅니다. [리눅스 6.12 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/scaling.rst)의 예에서는 Toeplitz 함수로 헤더의 네 값을 섞어 해시라는 숫자를 만듭니다.

```flow
title: 랜카드가 수신 큐를 고르는 순서
desc: 흔한 RSS 구현의 예입니다. 표 크기와 해시 함수는 랜카드마다 다릅니다.
steps:
  - t: 헤더 네 값
    d: 양쪽 IP 주소와 TCP 포트
    next: Toeplitz
  - t: 해시
    d: 아래 7비트만 남김
    next: 0~127
  - t: 간접 테이블
    d: 128칸, 칸마다 큐 번호
    tone: blue
  - t: 수신 큐
    d: 큐의 인터럽트를 받은 CPU가 처리
    tone: green
```

간접 테이블은 해시로 큐 번호를 찾는 표입니다. 한 TCP 연결에서 같은 방향으로 가는 패킷은 두 IP 주소와 두 포트 번호가 같습니다. 이런 패킷의 묶음을 흐름이라고 합니다. RSS 설정이 그대로면 같은 흐름의 패킷은 해시가 같아 한 큐로 갑니다. 여러 큐에서 처리하다 순서가 뒤바뀌는 일을 막기 위해서입니다.

서버에서 채널을 4개로 늘립니다.

> [!WARNING]
> 드라이버에 따라 통신이 잠깐 끊길 수 있습니다. 원격 접속에 쓰는 랜카드라면 콘솔을 준비하고 점검 시간에 바꿉니다. `ethtool -L`로 바꾼 값은 재부팅하면 사라집니다.

```bash
sudo ethtool -L enp1s0 combined 4
```

서버에서 `ethtool -l enp1s0`을 다시 실행합니다. `Current hardware settings`에 `Combined: 4`가 보이면 간접 테이블을 확인합니다.

[ethtool 7.2 소스](https://git.kernel.org/pub/scm/network/ethtool/ethtool.git/tree/common.c?h=v7.2#n211)의 출력 형식을 따른 예시입니다. 큐 번호는 커널의 [기본 규칙](https://github.com/torvalds/linux/blob/v6.12/include/linux/ethtool.h#L158-L161)대로 칸 번호를 4로 나눈 나머지입니다.

```console
$ ethtool -x enp1s0
RX flow hash indirection table for enp1s0 with 4 RX ring(s):
    0:      0     1     2     3     0     1     2     3
    8:      0     1     2     3     0     1     2     3
...
```

표 전체에 0만 보이면 새 큐도 쓰도록 표를 바꿉니다. 드라이버가 지원하면 서버에서 `sudo ethtool -X enp1s0 equal 4`를 실행합니다. 큐 번호 0~3이 표에 고르게 들어가도 실제 패킷 수는 큐마다 다를 수 있습니다.

서버의 `/proc/interrupts`에서 각 큐의 인터럽트 횟수가 어느 CPU에서 늘어나는지 봅니다. 줄 이름은 드라이버마다 다릅니다.

한 CPU에 몰리면 인터럽트를 나눠 주는 `irqbalance`가 실행 중인지 확인합니다. Red Hat 문서에 따르면 이 서비스가 꺼져 있으면 대개 CPU0이 인터럽트 대부분을 처리합니다.

## 큐가 모자라면 RPS가 CPU를 고릅니다

CPU는 8개인데 수신 큐는 최대 4개입니다. 이럴 때 RPS(Receive Packet Steering)가 도움이 될 수 있습니다.

RPS를 켜면 커널이 흐름의 해시로 IP와 TCP 처리를 맡을 CPU를 고릅니다. 인터럽트를 받은 CPU는 커널이 고른 CPU의 대기열(backlog)에 패킷을 넣습니다.

수신 큐마다 `rps_cpus` 파일에 CPU 비트맵을 씁니다. 맨 오른쪽 비트가 CPU0이고 그 왼쪽이 CPU1입니다. 쓸 CPU의 비트를 1로 바꿉니다. 기본값 0이면 RPS가 꺼져 있습니다.

커널 문서는 인터럽트를 받는 CPU와 같은 메모리 영역의 CPU를 권합니다. NUMA는 CPU가 가까운 메모리에 더 빨리 접근하는 구조입니다. 서버에서 랜카드가 속한 NUMA 노드를 봅니다. Red Hat 문서의 출력입니다.

```console
$ cat /sys/class/net/enp1s0/device/numa_node
0
$ lscpu | grep NUMA
NUMA node(s):       2
NUMA node0 CPU(s):  0-3
NUMA node1 CPU(s):  4-7
```

노드 0에는 랜카드와 CPU 0~3이 있습니다. 인터럽트를 받는 CPU는 `/proc/interrupts`에서 따로 확인합니다. 이 네 CPU만 쓰고 각각 큐를 하나씩 맡았다면 대개 RPS가 필요 없습니다.

이번에는 수신 큐가 하나뿐인 서버에서 노드 0의 CPU가 인터럽트를 받는다고 가정합니다. CPU 0~3을 쓰려면 오른쪽 네 비트를 켭니다. 2진수 `1111`은 16진수 `f`입니다. [커널 소스](https://github.com/torvalds/linux/blob/v6.12/net/core/net-sysfs.c#L834-L854)의 출력 형식을 따른 예시입니다.

```console
$ echo f | sudo tee /sys/class/net/enp1s0/queues/rx-0/rps_cpus
f
$ cat /sys/class/net/enp1s0/queues/rx-0/rps_cpus
0f
```

`f`를 썼는데 다시 읽으면 `0f`가 나옵니다. 커널이 비트맵 크기(`nr_cpu_ids`)에 맞춰 앞에 0을 채웁니다. 여기서는 8비트라 16진수 두 자리입니다. 32비트를 넘으면 32비트마다 쉼표로 구분합니다.

RPS는 다른 CPU를 깨울 때 프로세서 간 인터럽트(IPI)를 씁니다. 랜카드 인터럽트를 받느라 바쁜 CPU는 `rps_cpus`에서 빼도 됩니다.

## RFS는 앱이 실행 중인 CPU를 우선합니다

RPS는 앱이 어디서 실행되는지 따지지 않습니다. 앱은 CPU5에서 소켓을 읽고 커널은 CPU2에서 패킷을 처리할 수 있습니다.

RFS(Receive Flow Steering)는 앱이 `recvmsg()`나 `sendmsg()` 등을 호출한 CPU를 표에 기록합니다. 이 예에서 커널은 패킷 처리를 CPU5로 옮기려 합니다. 순서를 지키려고 보통 CPU2의 대기열에서 같은 흐름의 패킷이 다 빠질 때까지 기다립니다.

수신 큐가 4개인 서버로 돌아갑니다. RFS를 켜려면 전체 표와 큐별 표의 크기를 정합니다. 전체 항목 수(`rps_sock_flow_entries`)는 커널 문서의 예대로 32768로 잡습니다. 큐마다 똑같이 나누면 큐별 항목 수(`rps_flow_cnt`)는 `32768 ÷ 4 = 8192`입니다.

서버에서 전체 표와 첫 큐의 표 크기를 설정합니다. [sysctl 소스](https://gitlab.com/procps-ng/procps/-/raw/master/src/sysctl.c)와 `tee`의 출력 형식을 따른 예시입니다.

```console
$ sudo sysctl -w net.core.rps_sock_flow_entries=32768
net.core.rps_sock_flow_entries = 32768
$ echo 8192 | sudo tee /sys/class/net/enp1s0/queues/rx-0/rps_flow_cnt
8192
```

`rx-1`부터 `rx-3`까지도 `rps_flow_cnt`에 8192를 씁니다. 두 표 모두 항목 수가 2의 거듭제곱이 아니면 커널이 다음 거듭제곱으로 올립니다.

## 보낼 때는 XPS가 큐를 고릅니다

XPS(Transmit Packet Steering)는 보내는 CPU나 수신 큐를 기준으로 송신 큐를 고릅니다. CPU마다 큐를 따로 두면 여러 CPU가 한 큐의 잠금을 두고 다툴 일이 없습니다.

Red Hat 문서에 따르면 ixgbe, i40e, mlx5 같은 드라이버는 XPS를 자동으로 설정합니다. 그렇지 않으면 서버에서 직접 설정합니다.

문서의 예처럼 `tx-0`부터 `tx-3`까지 CPU 0~3에 하나씩 연결합니다. CPU `n`의 비트만 켠 값은 `printf %x $((1 << n))`로 구합니다. 차례로 1, 2, 4, 8입니다.

```bash
for n in 0 1 2 3; do
  printf '%x\n' $((1 << n)) | sudo tee "/sys/class/net/enp1s0/queues/tx-$n/xps_cpus"
done
```

서버에서 `xps_cpus`를 다시 읽습니다. 비트맵이 8비트일 때 커널의 출력 형식을 따른 예시입니다.

```console
$ cat /sys/class/net/enp1s0/queues/tx-{0,1,2,3}/xps_cpus
01
02
04
08
```

커널은 보통 첫 패킷을 보낼 때 큐 번호를 소켓에 저장합니다. 같은 큐를 계속 쓰면 패킷 순서가 뒤바뀔 가능성이 줄어듭니다.

[리눅스 6.12의 TCP 코드](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c)에서는 재전송 큐가 비면 [송신 큐를 다시 고를 수 있습니다](https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L4264-L4290). 커널과 랜카드에 전송을 기다리는 데이터 패킷이 없다고 판단할 때도 마찬가지입니다. 이때는 확인 응답을 다 받기 전에도 큐를 바꿀 수 있습니다.

`/sys` 파일과 `sysctl -w`로 바꾼 값을 계속 쓰려면 재부팅 후 다시 적용해야 합니다. 되돌릴 때는 바꾸기 전에 `cat`으로 읽어 둔 값을 같은 파일에 씁니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/scaling.rst)에 따르면 `rps_cpus`는 0(끔)이 기본값이고 RFS도 설정하기 전에는 꺼져 있습니다. `xps_cpus`의 처음 값은 드라이버마다 다르므로 꼭 읽어 둡니다.

## 큐를 늘려도 한 CPU만 바쁘다면 연결 수를 봅니다

RSS와 XPS는 큐를 고르고 RPS와 RFS는 패킷을 처리할 CPU를 고릅니다.

| 기능 | 누가 고르나 | 고르는 기준 | 설정 |
| --- | --- | --- | --- |
| RSS | 랜카드 | 헤더 해시와 간접 테이블 | `ethtool -L`, `-X` |
| RPS | 커널 | 흐름 해시와 CPU 목록 | `rx-N/rps_cpus` |
| RFS | 커널 | 앱이 최근에 소켓을 쓴 CPU | `rps_sock_flow_entries`, `rx-N/rps_flow_cnt` |
| XPS | 커널 | 보내는 CPU(이 예) 또는 수신 큐 | `tx-N/xps_cpus`(CPU 기준) |

큰 파일을 TCP 연결 하나로 받으면 데이터는 한 흐름으로 들어옵니다. RSS 설정이 그대로면 그 흐름은 한 큐로 갑니다. RPS로 IP와 TCP 처리를 다른 CPU에 넘겨도 그 일을 여러 CPU가 나눠 맡지는 않습니다.

한 CPU에서만 `NET_RX`가 계속 빠르게 늘면 앱이 TCP 연결을 몇 개 쓰는지 확인합니다. 연결이 여럿이면 흐름마다 다른 큐와 CPU가 패킷을 처리할 수 있습니다.
