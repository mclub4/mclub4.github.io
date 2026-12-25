---
title: "랜카드가 받은 패킷은 어디서 사라질까"
description: "UDP로 보낸 측정값이 빠졌을 때 랜카드가 놓쳤는지 소켓에 자리가 없었는지 어떻게 구별할까요?"
category: network
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "UDP 패킷은 순서가 바뀔 수 있으니 빠진 번호가 뒤늦게 도착했는지 먼저 확인합니다."
  - "번호가 빠진 동안 `igb` 드라이버의 `rx_missed_errors`가 늘었다면 랜카드의 수신 링을 살핍니다."
  - "IPv4의 `UdpRcvbufErrors`와 해당 소켓의 폐기 횟수가 함께 늘면 소켓 수신 버퍼가 찼는지 봅니다."
tags: [rx ring, UDP, NAPI, ethtool, RSS, 패킷 손실]
needs: [ring-buffer]
next: [rss-rps-xps, xdp, ebpf, dpu]
sources:
  - { t: "Red Hat Enterprise Linux 9 네트워크 성능 조정 가이드", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/monitoring_and_managing_system_status_and_performance/tuning-the-network-performance_monitoring-and-managing-system-status-and-performance" }
  - { t: "udp(7) 매뉴얼의 패킷 순서와 중복", u: "https://man7.org/linux/man-pages/man7/udp.7.html" }
  - { t: "리눅스 6.12의 CPU별 대기열과 흐름 제한", u: "https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L4817-L4906" }
  - { t: "리눅스 6.12의 IPv4 UDP 수신 처리와 폐기 통계", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/udp.c#L2052-L2086" }
  - { t: "ss(8) 매뉴얼의 소켓 메모리 항목", u: "https://man7.org/linux/man-pages/man8/ss.8.html" }
---

온도계가 측정값에 번호를 붙여 서버로 보냅니다. 온도계의 전송 기록에는 41번, 42번, 43번이 차례로 찍혀 있습니다. 서버 프로그램의 로그에는 41번 다음이 바로 43번입니다. 오류는 한 줄도 없습니다.

온도계는 측정값 하나를 패킷 하나에 담아 보냅니다. 패킷은 네트워크로 주고받는 데이터 한 덩어리입니다. 여기서 쓰는 통신 방식인 UDP는 빠진 패킷을 알아서 다시 보내 주지 않습니다.

UDP 패킷은 순서가 바뀌거나 중복해서 올 수 있습니다. 먼저 수신 기록에서 42번을 찾습니다. 43번 뒤에 도착했을 수도 있습니다. 프로그램이 정한 마감 시각까지 42번이 없으면 이번 집계에서 한 건이 빠집니다.

42번은 오는 길에 사라졌을 수도 있고, **서버에 도착한 뒤에 사라졌을 수도 있습니다.**

## 커널이 버린 패킷은 어디에 찍힐까

리눅스 커널은 패킷을 버린 이유에 따라 횟수를 따로 셉니다. 여기서는 온도계가 IPv4로 서버 한 대에 측정값을 보냅니다. 수신 서버에 `iproute2`의 `nstat`과 `ss`, 랜카드 설정 도구인 `ethtool`이 필요합니다.

측정값이 들어오기 전에 수신 서버에서 UDP 통계를 확인합니다. [nstat 소스 코드](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/nstat.c#L310-L352)의 출력 형식에 맞춘 예시입니다.

```console
$ nstat -asz UdpNoPorts UdpRcvbufErrors
#kernel
UdpNoPorts                      0                  0.0
UdpRcvbufErrors                 0                  0.0
```

이름 바로 뒤의 정수가 누적 횟수입니다. 예전에 버린 패킷도 여기에 들어갑니다. 아래 통계도 미리 기록해 두고 43번을 읽은 뒤 같은 명령으로 다시 봅니다.

서버 프로그램은 UDP로 데이터를 받으려고 소켓을 열고 포트 번호를 지정합니다. 소켓은 프로그램이 데이터를 주고받을 때 쓰는 커널 자원입니다. 커널은 소켓마다 프로그램이 아직 읽지 않은 데이터를 보관할 메모리를 둡니다. 이게 소켓 수신 버퍼입니다.

`UdpNoPorts`는 목적지 포트에 받을 소켓이 없을 때 늘어납니다. 소켓은 찾았는데 수신 버퍼에 자리가 모자라면 `UdpRcvbufErrors`가 늘어납니다.

지금은 둘 다 0입니다. 랜카드에서 놓친 패킷은 커널이 UDP 패킷으로 처리할 기회조차 없으니 두 줄 어디에도 잡히지 않습니다.

```layers
title: 패킷이 어디까지 왔을까
desc: IPv4 UDP 패킷을 한 서버로 보낼 때 단계별로 볼 통계입니다.
layers:
  - t: 랜카드 (igb)
    d: I210 내부에 자리가 없어 패킷을 놓침
    items: [rx_missed_errors]
    tone: red
  - t: CPU별 대기열
    d: RPS로 넘길 때만 지남. 차면 버림
    items: ["softnet_stat 두 번째 칸"]
    tone: orange
  - t: IP와 UDP
    d: 목적지에 받을 소켓이 없음
    items: [UdpNoPorts]
    tone: red
  - t: 소켓 수신 버퍼
    d: 다음 패킷이 들어갈 자리가 없음
    items: [UdpRcvbufErrors]
    tone: red
  - t: 프로그램
    d: 여기까지 온 측정값만 로그에 남음
    items: ["read()"]
    tone: green
```

## 랜카드는 어디에 패킷을 쓸까

커널에서 랜카드를 다루는 코드를 드라이버라고 합니다. 드라이버는 패킷이 오기 전에 메모리에 빈 버퍼를 여러 개 마련합니다. [`igb` 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/igb/igb_main.c#L9072-L9135)는 **수신 링(rx ring)**의 각 칸에 버퍼 주소를 하나씩 적습니다.

랜카드는 링에서 주소를 읽고 그 주소가 가리키는 버퍼에 패킷을 씁니다. 이렇게 CPU가 일일이 옮길 필요 없이 장치가 메모리에 직접 데이터를 쓰는 방식을 DMA라고 합니다.

랜카드는 CPU에 인터럽트를 보냅니다. 처리할 일이 생겼다는 신호입니다.

리눅스에서는 보통 인터럽트 한 번에 드라이버가 여러 패킷을 확인합니다. 이때 쓰는 방식이 NAPI입니다. 인터럽트를 받으면 드라이버는 우선 수신 처리를 예약합니다. 커널이 이렇게 미뤄 둔 일을 처리하는 방식 중 하나가 softirq입니다.

softirq에서 드라이버는 링을 훑어 수신이 끝난 패킷을 커널에 넘깁니다. 랜카드가 다시 쓸 빈 버퍼도 채워 둡니다. 한 번에 처리할 패킷 수에는 한도가 있습니다. 한도까지 처리하고도 일이 남으면 다음 인터럽트를 기다리지 않고 다시 링을 봅니다.

## CPU 하나만 바빠도 링이 찰 수 있습니다

드라이버가 빈 버퍼를 채우는 속도보다 패킷이 더 빨리 들어오면 링이 찹니다. 랜카드 안에 남은 공간까지 다 쓰면 새 패킷을 놓칩니다.

수신 서버에서 `ethtool -S enp1s0`으로 랜카드 통계를 봅니다. `enp1s0`은 패킷을 받는 장치 이름으로 바꿉니다. 항목 이름은 드라이버마다 다릅니다.

인텔 I210과 `igb` 드라이버를 예로 들겠습니다. `rx_missed_errors`는 랜카드 내부에 자리가 없어 놓친 패킷 수입니다. `rx_no_buffer_count`는 [서버 메모리에 빈 버퍼가 없던 횟수](https://cdrdv2-public.intel.com/333016/333016%20-%20I210_Datasheet_v_3_7.pdf#page=490)입니다. 랜카드 안에 자리가 있으면 그 패킷도 받습니다. 그래서 뒤의 값만으로는 패킷을 잃었는지 알 수 없습니다.

서버 전체의 CPU 사용률이 낮아도 `rx_missed_errors`는 늘 수 있습니다. 랜카드가 패킷을 받는 대기열을 수신 큐라고 합니다. 큐가 여러 개면 큐마다 링을 따로 두고 서로 다른 CPU에 맡길 수 있습니다. 랜카드가 출발지와 목적지의 IP 주소나 포트 번호를 보고 큐를 고르는 기능이 RSS입니다.

양쪽 주소와 포트가 같으면 패킷은 대개 같은 큐로 갑니다. 그 큐를 맡은 CPU가 처리를 못 따라가면 옆 CPU가 한가해도 패킷을 놓칠 수 있습니다. 수신 서버의 `/proc/interrupts`에서 큐별로 어느 CPU의 인터럽트 횟수가 늘어나는지 봅니다.

NAPI 드라이버에서 RPS(받은 패킷을 다른 CPU에 나눠 주는 기능)를 켜지 않았다면 패킷은 softirq에서 [바로 IP 처리로 갑니다](https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L5847-L5872). RPS를 켰다면 커널은 고른 CPU의 대기열(backlog)에 패킷을 넣습니다. 대기열이 가득 차면 패킷을 버립니다. [흐름 제한](https://docs.kernel.org/networking/scaling.html)을 켜 두면 한 흐름에 패킷이 몰릴 때 대기열이 차기 전에도 일부를 버릴 수 있습니다. 두 경우 모두 `softnet_stat`의 둘째 칸에 잡힙니다.

수신 서버에서 CPU별 통계의 앞 두 줄만 봅니다. [리눅스 6.12 소스 코드](https://raw.githubusercontent.com/torvalds/linux/v6.12/net/core/net-procfs.c)의 출력 형식을 따른 예시입니다.

```console
$ awk 'NR <= 2 {print $1, $2, $3}' /proc/net/softnet_stat
0040b6df 00000000 00000009
0036b38a 00000000 00000014
```

한 줄이 CPU 하나이고 숫자는 16진수입니다. 첫 칸은 처리한 패킷 수입니다. 셋째 칸은 패킷 수나 처리 시간이 한도에 이르러 처리를 멈춘 횟수입니다.

가운데가 둘 다 `00000000`입니다. 모든 CPU를 보려면 `NR <= 2`를 뺍니다. 번호가 빠지는 동안 가운데 칸의 값이 늘어난 줄이 있는지 봅니다.

## 42번이 빠져도 `read()`는 성공합니다

커널은 목적지 IP 주소를 보고 이 서버가 받을 패킷인지 확인합니다. UDP라면 목적지 포트 번호 등을 보고 받을 소켓을 찾습니다. 프로그램이 `read()`를 호출해 데이터를 읽을 때까지 커널은 측정값을 소켓 수신 버퍼에 둡니다.

프로그램이 앞서 읽은 측정값을 디스크에 쓰는 동안에도 패킷은 계속 옵니다. 41번이 들어오면서 버퍼가 가득 차서 커널이 42번만 버렸다고 해 보겠습니다.

```seq
title: 42번이 들어올 때만 자리가 없었습니다
actors: [UDP, 소켓 수신 버퍼, 프로그램]
msgs:
  - { from: UDP, to: 소켓 수신 버퍼, t: 41번 }
  - { note: 버퍼가 가득 참, at: 소켓 수신 버퍼, tone: orange }
  - { from: UDP, to: 소켓 수신 버퍼, t: 42번, lost: true, tone: red }
  - { gap: 프로그램이 밀린 측정값을 40번까지 읽음 }
  - { from: 소켓 수신 버퍼, to: 프로그램, t: "read()로 41번", tone: green }
  - { from: UDP, to: 소켓 수신 버퍼, t: 43번 }
  - { from: 소켓 수신 버퍼, to: 프로그램, t: "read()로 43번", tone: green }
```

커널이 42번을 버려도 버퍼에 있던 41번은 그대로 남습니다. 프로그램이 41번을 읽고 나면 43번이 들어갈 자리도 있습니다. `read()`는 두 번 다 성공합니다.

`nstat`의 UDP 통계에는 다른 소켓의 수치도 섞입니다. 수신 서버에서 `ss -uanm`을 실행해 온도계의 측정값을 받는 포트를 찾습니다. `-m`을 붙이면 소켓마다 메모리 통계인 `skmem`이 나옵니다.

이 소켓에서 처음 버린 패킷이 42번이면 버린 횟수(`d`)는 0에서 1로 늘어납니다. 수신 메모리 한도(`rb`)가 208 KiB라면 208 × 1024 = 212992바이트입니다. 수신 서버에서 43번까지 읽은 뒤의 출력을 `ss(8)` 매뉴얼 형식에 맞춰 줄인 예시입니다.

```console
$ ss -uanm
...
    skmem:(r0,rb212992,...,d1)
...
```

`r0`은 지금 수신에 쓰는 메모리가 0바이트라는 뜻입니다. 버퍼가 비어도 같은 소켓을 열어 둔 동안에는 버린 패킷 수가 `d1`로 남습니다.

41번이 오기 전과 43번을 읽은 뒤의 통계를 비교합니다. 그림처럼 소켓 수신 버퍼에서 42번만 버렸다고 가정한 예입니다.

| 확인한 곳 | 늘어난 횟수 |
| --- | --- |
| I210의 `rx_missed_errors` | 0회 |
| 각 CPU의 `softnet_stat` 둘째 칸 | 0회 |
| IPv4 UDP의 `UdpNoPorts` | 0회 |
| IPv4 UDP의 `UdpRcvbufErrors` | 1회 |
| 온도계 데이터를 받는 소켓의 `d` | 1회 |

이 예에서는 **같은 패킷 하나를 두 곳에서 셉니다.** 실제 통계에는 측정값 번호가 없고 `d`에는 버린 이유도 없습니다. 두 값이 함께 늘어도 42번이 여기서 사라졌다고 단정할 수는 없습니다. 다만 소켓 수신 버퍼가 찼을 가능성이 있으니 프로그램이 읽는 간격부터 봅니다. 예를 들어 디스크에 쓰느라 다음 `read()`까지 얼마나 걸렸는지 재 봅니다.

## 링은 언제 키울까

프로그램이 늦게 읽어서 소켓이 찬다면 랜카드의 링을 키워도 소용이 없습니다. 패킷이 잠깐 몰릴 때만 랜카드에서 놓친다면 링을 키워 드라이버가 따라잡을 시간을 벌 수 있습니다. 계속 들어오는 양이 처리량보다 많으면 큰 링도 결국 찹니다.

장치마다 링 크기와 최댓값이 다릅니다. 수신 서버에서 두 값을 먼저 확인합니다. 아래는 Red Hat 문서에 나온 장치의 출력에서 수신 링만 남긴 예입니다.

```console
$ ethtool -g enp1s0
Ring parameters for enp1s0:
Pre-set maximums:
RX:             4096
...
Current hardware settings:
RX:             255
...
```

아래쪽 `RX`가 현재 크기인 255칸입니다. 위쪽 `RX`는 이 장치의 최댓값인 4096칸입니다.

> [!WARNING]
> 드라이버에 따라 링크와 원격 접속이 잠깐 끊길 수 있습니다. 점검 시간에 대상 장치와 최댓값을 확인하고 바꿉니다.

예시의 수신 서버에서 `-G`로 크기를 바꾸고 `-g`로 다시 조회합니다. 변경에 성공했을 때의 출력은 Red Hat 문서의 조회 결과에서 현재 크기만 남겼습니다.

```console
$ sudo ethtool -G enp1s0 rx 4096
$ ethtool -g enp1s0
...
Current hardware settings:
RX:             4096
...
```

4096칸으로 바뀌었어도 손실이 줄었는지는 따로 봐야 합니다. 수신 서버에서 같은 양의 패킷이 같은 시간 동안 몰릴 때 `ethtool -S enp1s0`을 다시 봅니다. 변경 전보다 놓친 패킷 수의 증가폭이 작아졌는지 비교합니다. 효과가 없으면 처음에 본 값으로 되돌립니다(`sudo ethtool -G enp1s0 rx 255`). `ethtool -G`로 바꾼 크기는 재부팅하면 사라지므로, 계속 쓰려면 부팅 때 다시 적용되게 설정해야 합니다.
