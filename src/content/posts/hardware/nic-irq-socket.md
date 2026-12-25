---
title: "평균 CPU는 여유로운데 한 프로세스만 느린 이유"
description: "랜카드 인터럽트가 한 소켓의 CPU에 몰리면 그 CPU에서 도는 프로세스만 늦어집니다. CPU별 인터럽트 수와 랜카드 위치로 확인합니다."
category: hardware
level: 3
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "인터럽트를 처리하는 동안 그 CPU에서는 하던 프로세스가 멈춥니다. 랜카드 인터럽트가 몇몇 CPU에 몰리면 서버 평균 CPU가 낮아도 그 CPU에서 도는 프로세스만 늦어질 수 있습니다."
  - "`/proc/interrupts`를 30초 간격으로 두 번 읽어 CPU별 차이를 구합니다. 랜카드의 `numa_node`와 IRQ의 `effective_affinity_list`로 인터럽트가 어느 소켓에 가는지 봅니다."
  - "`active-backup` 본딩은 한 포트로만 보냅니다. mlx5나 bnxt처럼 카드가 붙은 노드의 CPU부터 인터럽트를 배정하는 드라이버라면 인터럽트가 한 소켓에 몰릴 수 있습니다."
tags: [인터럽트, IRQ affinity, NUMA, 본딩, "/proc/interrupts", softirq]
needs: [rss-rps-xps, numa, lacp-bond]
next: [cpu-manager-numa, pcie-lanes]
sources:
  - { t: "토스증권 기술 블로그, 평균 CPU는 여유로운데, 커밋은 왜 느릴까?", u: "https://toss.tech/article/nic-interrupt-bottleneck" }
  - { t: "리눅스 6.12 문서, SMP IRQ affinity", u: "https://docs.kernel.org/6.12/core-api/irq/irq-affinity.html" }
  - { t: "리눅스 6.12 소스, managed 인터럽트는 사용자가 바꿀 수 없음", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/irq/proc.c#L135-L143" }
  - { t: "리눅스 6.12 소스, softirq를 다시 도는 한도", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/softirq.c#L462-L476" }
  - { t: "sysstat 12.8.1, mpstat(1)의 -T와 %irq, %soft", u: "https://github.com/sysstat/sysstat/blob/v12.8.1/man/mpstat.1" }
---

데이터베이스(DB)에서 커밋이 가끔 0.1초 넘게 걸립니다. 서버의 평균 CPU 사용률도, 디스크와 네트워크 지표도 정상입니다. 그런데 커밋 기록을 디스크에 쓰는 프로세스가 특정 CPU 하나에서 돌 때만 느립니다.

토스증권 기술 블로그가 Oracle DB에서 겪은 이 문제의 원인은 랜카드 인터럽트였습니다. 이 글을 따라가면 서버에서 세 가지를 확인할 수 있습니다. 느린 프로세스가 어느 CPU에서 돌았는지, 그 CPU가 인터럽트를 얼마나 받았는지, 랜카드가 어느 소켓에 붙어 있는지입니다.

## 느린 순간에 프로세스가 있던 CPU를 찾습니다

원문의 DB에서 커밋 대기는 `log file sync`라는 이름으로 잡혔습니다. 커밋 기록을 디스크에 쓰는 프로세스는 LGWR입니다. LGWR 프로세스가 28번 CPU에서 실행될 때만 커밋이 느렸습니다.

DB 서버에서 `pidstat -t -p <pid> 1`을 실행합니다. `<pid>`는 지연에 민감한 프로세스의 번호입니다. `-t`를 붙이면 스레드마다 한 줄씩 나옵니다. [pidstat(1)](https://man7.org/linux/man-pages/man1/pidstat.1.html)에 따르면 맨 끝 `Command` 앞의 `CPU` 칸은 그 스레드가 배정된 CPU 번호입니다. 1초마다 남긴 이 번호를 응용 로그에서 느렸던 시각과 맞춰 봅니다.

## 서버 평균에는 몇 개 CPU의 일이 묻힙니다

같은 서버에서 `LC_ALL=C mpstat -T -P ALL 30 1`을 실행합니다. 모든 CPU의 사용률을 30초 동안 한 번 잽니다. `-T`는 sysstat 12.3.1부터 있는 옵션입니다. 각 CPU가 속한 소켓(`SOCK`)과 NUMA 노드(`NODE`)를 함께 보여 줍니다.

`%irq`는 하드웨어 인터럽트를, `%soft`는 softirq를 처리한 시간의 비율입니다. softirq는 커널이 인터럽트 처리기에서 미뤄 둔 일을 이어서 하는 방식입니다. [mpstat(1)](https://man7.org/linux/man-pages/man1/mpstat.1.html)에 따르면 `%sys`에는 이 두 시간이 들어가지 않습니다. 그래서 `%sys`만 보면 인터럽트 부하를 놓칩니다.

원문의 서버는 소켓이 4개이고 소켓마다 물리 코어가 8개입니다. 하이퍼스레딩으로 논리 CPU는 64개입니다. 랜카드 인터럽트는 한 소켓의 논리 CPU 16개에 몰려 있었습니다. 이 16개가 100% 바쁘고 나머지 48개가 놀아도 `all` 행은 `16 ÷ 64 = 25%`입니다.

## 30초 동안 늘어난 인터럽트를 셉니다

`/proc/interrupts`는 부팅한 뒤 각 CPU가 받은 인터럽트 횟수를 IRQ 번호별로 보여 줍니다. 누적값이라 두 번 읽어 빼야 지금 몰리는 곳이 보입니다. 원문도 이 방법을 썼습니다.

서버에서 빈 작업 폴더를 만들고 30초 간격으로 두 번 저장합니다. 차이를 계산할 awk 스크립트도 같은 폴더에 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat /proc/interrupts > before.txt && sleep 30 &&
cat /proc/interrupts > after.txt &&
cat > irqdiff.awk <<'EOF'
FNR == 1 { n = NF; for (i = 1; i <= n; i++) cpu[i] = $i; next }
$NF !~ dev { next }
FILENAME == ARGV[1] { for (i = 1; i <= n; i++) old[$1, i] = $(i + 1); next }
{ for (i = 1; i <= n; i++) sum[i] += $(i + 1) - old[$1, i] }
END { for (i = 1; i <= n; i++) if (sum[i] > 0) print cpu[i], sum[i] }
EOF
```

첫 줄은 `CPU0`, `CPU1`처럼 CPU 이름을 담은 머리줄입니다. 나머지 줄은 IRQ 번호, CPU별 횟수, 장치 이름 순입니다. 스크립트는 맨 끝 칸이 `dev`와 맞는 줄만 골라 CPU별로 차이를 더합니다. 횟수가 늘어난 CPU만 출력합니다.

줄 이름은 드라이버마다 다릅니다. 인터페이스 이름이 들어가기도 하고 PCI 주소만 들어가기도 합니다. 먼저 `grep`으로 랜카드의 줄을 찾아 `dev`에 그 일부를 적습니다. `dev`는 정규식이라 `eth1`은 `eth10`에도 맞습니다. 같은 폴더에서 `awk -v dev=eth1 -f irqdiff.awk before.txt after.txt`로 실행합니다. 늘어난 횟수를 30으로 나누면 초당 횟수입니다. 원문은 초당 1,000번 넘게 인터럽트를 처리한 코어를 셌고, 바꾸기 전에는 물리 코어 8개였습니다.

## 인터럽트를 받을 CPU는 드라이버와 설정이 정합니다

[커널 문서](https://docs.kernel.org/6.12/core-api/irq/irq-affinity.html)에 따르면 `/proc/irq/<번호>/smp_affinity_list`는 그 IRQ를 받아도 되는 CPU 목록입니다. 커널이 실제로 고른 CPU는 같은 폴더의 `effective_affinity_list`에 있습니다. 허용 목록보다 좁을 수 있으니 둘 다 읽습니다.

랜카드는 PCIe 슬롯에 꽂히고, 슬롯은 보통 소켓 하나에 연결됩니다. 서버에서 `cat /sys/class/net/eth1/device/numa_node`로 카드가 붙은 노드를 봅니다. [`-1`이면 커널도 모르는 경우](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci#L344-L354)입니다. 그 노드의 CPU는 `/sys/devices/system/node/node0/cpulist`에 있습니다. 숫자 0은 앞에서 읽은 노드 번호로 바꿉니다.

큐마다 처음 배정할 CPU는 드라이버가 고릅니다. 리눅스 6.12의 [mlx5](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/mellanox/mlx5/core/eq.c#L838-L841)와 [bnxt](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/broadcom/bnxt/bnxt.c#L10938-L10942)는 `cpumask_local_spread()`로 카드가 붙은 노드의 CPU부터 차례로 고릅니다. 반면 [i40e](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/i40e/i40e_main.c#L4196)는 노드를 지정하지 않고, 고른 CPU를 `affinity_hint`에 힌트로만 남깁니다.

원문의 서버는 인터커넥트용 랜카드 두 장을 `active-backup`으로 묶었습니다. 이 방식은 [한 포트로만 트래픽을 보냅니다](/posts/lacp-bond/). 트래픽과 인터럽트가 모두 활성 포트가 연결된 소켓 하나로 몰렸습니다.

```compare
title: 원문 서버에서 본딩과 슬롯을 바꾼 전후
panels:
  - t: 바꾸기 전. active-backup
    tone: red
    steps:
      - 활성 포트 하나 | 소켓 하나에 연결된 카드
      - 큐 인터럽트 | 그 소켓의 논리 CPU 16개로
      - 다른 세 소켓 | 인터럽트를 거의 받지 않음
  - t: 바꾼 뒤. 두 포트를 함께 씀
    tone: green
    steps:
      - 카드 두 장 | 서로 다른 소켓의 슬롯으로
      - 두 포트 모두 활성 | 트래픽을 나눠 보냄
      - 큐 인터럽트 | 두 소켓의 CPU가 나눠 받음
    note: "초당 1,000번 넘게 받은 물리 코어가 8개에서 15개로"
```

## 같은 CPU에서는 인터럽트가 먼저입니다

패킷이 도착하면 랜카드가 인터럽트를 겁니다. 그 CPU는 실행하던 프로세스를 멈추고 인터럽트 처리기를 실행합니다. 처리기가 미뤄 둔 패킷 처리는 보통 인터럽트를 빠져나오는 자리에서 같은 CPU가 softirq로 이어 갑니다. 이 과정은 [CPU 하나만 softirq로 바쁜 이유](/posts/rss-rps-xps/)에서 자세히 다룹니다.

```flow
title: 28번 CPU에서 LGWR 프로세스가 기다리는 순서
dir: down
steps:
  - t: LGWR 실행 중
    d: 커밋 기록을 디스크에 쓰려던 참
    next: 패킷 도착
  - t: 하드웨어 인터럽트
    d: 실행 중이던 프로세스를 멈춤
    tone: red
  - t: softirq
    d: 같은 CPU에서 받은 패킷을 처리
    tone: orange
  - t: ksoftirqd
    d: 한도를 넘긴 남은 일은 이 스레드로
    tone: orange
  - t: LGWR 다시 실행
    d: 그사이 커밋은 계속 기다림
    tone: blue
```

리눅스 6.12는 softirq를 처리한 뒤 일이 또 쌓이면 다시 돕니다. [정해 둔 시간(코드에는 2ms)이 지나거나 열 번을 돌았거나 다른 작업이 CPU를 기다리면](https://github.com/torvalds/linux/blob/v6.12/kernel/softirq.c#L462-L476) 멈춥니다. 남은 일은 CPU마다 하나씩 있는 `ksoftirqd` 스레드에 넘깁니다. 이 스레드도 같은 CPU에서 LGWR 프로세스와 실행 시간을 나눠 씁니다. 그래서 인터럽트가 몰린 CPU에 배정된 프로세스만 계속 늦어집니다.

## 원문은 카드를 다른 소켓 슬롯으로 옮겼습니다

먼저 인터럽트를 여러 CPU에 나눠 주는 `irqbalance`를 시험했습니다. 원문에 따르면 그 장비에서는 NIC 큐와 CPU의 매핑 제약 때문에 설정이 적용되지 않았습니다. LGWR 프로세스를 `taskset`으로 다른 소켓의 CPU에 묶는 방법도 있었습니다. 다만 Oracle을 시작할 때마다 다시 설정해야 해서 고르지 않았습니다.

결국 인터커넥트용 랜카드 두 개를 서로 다른 소켓에 연결된 슬롯으로 옮기고 본딩을 두 포트를 함께 쓰는 방식으로 바꿨습니다. 초당 1,000번 넘게 인터럽트를 처리한 물리 코어는 8개에서 15개(논리 CPU 16개에서 31개)로 늘었습니다. 0.1초를 넘던 커밋 대기도 대부분 개선됐습니다.

같은 변경을 한 다른 DB 클러스터에서는 동시 사용자가 28% 많았습니다. 그런데도 장이 열린 뒤 첫 10분의 평균 CPU 사용률은 36.6%에서 17.4%로 내려갔습니다. 이 숫자는 처음 문제를 찾은 서버가 아니라 다른 클러스터에서 잰 값입니다.

## 소프트웨어로만 옮길 때는 원래 값을 적어 둡니다

슬롯을 바꿀 수 없으면 IRQ의 허용 CPU를 직접 바꿉니다. 카드가 붙은 노드의 CPU 가운데 지연에 민감한 프로세스가 쓰지 않는 CPU로 옮기는 것이 먼저입니다.

> [!WARNING]
> 시험 서버에서 IRQ 하나로 먼저 해 봅니다. `irqbalance`가 실행 중이면 바꾼 값을 다시 바꿀 수 있으니 그 IRQ를 `--banirq`로 제외합니다. 이 옵션은 시험을 마치면 원래대로 뺍니다. 바꾼 값은 재부팅하면 사라집니다.

[커널 문서](https://docs.kernel.org/6.12/core-api/irq/irq-affinity.html)의 예는 CPU가 8개인 서버의 IRQ44(eth1)입니다. 이 IRQ를 CPU 4~7로 옮겨 보겠습니다. IRQ 번호와 CPU 목록은 자기 서버의 값으로 바꿉니다. 서버의 같은 작업 폴더에서 원래 값을 파일에 저장하고 바꿉니다.

```bash
cat /proc/irq/44/smp_affinity_list > irq44.orig &&
echo 4-7 | sudo tee /proc/irq/44/smp_affinity_list
```

`Operation not permitted`가 나오면 대개 커널이 CPU 배정을 직접 맡은 managed 인터럽트입니다. 리눅스 6.12는 이런 IRQ를 [사용자가 바꾸지 못하게 막습니다](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/proc.c#L135-L143).

바꿨으면 같은 폴더에서 다시 30초 간격으로 두 번 읽고 차이를 셉니다. 아래 출력은 서버에서 잰 값이 아닙니다. 커널 문서에 나온 IRQ44의 바꾸기 전후 두 줄을 `before.txt`와 `after.txt`에 넣었다고 보고 계산한 예시입니다.

```console
$ cat /proc/interrupts > before.txt && sleep 30 && cat /proc/interrupts > after.txt
$ awk -v dev=eth1 -f irqdiff.awk before.txt after.txt
CPU4 1784
CPU5 1069
CPU6 1070
CPU7 1069
```

CPU0~3은 늘어난 횟수가 0이라 출력되지 않았습니다. 인터럽트가 4~7번 CPU로만 갔습니다.

되돌릴 때는 같은 폴더에서 `sudo tee /proc/irq/44/smp_affinity_list < irq44.orig`를 실행합니다. 확인을 마치면 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
