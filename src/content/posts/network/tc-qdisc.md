---
title: "리눅스는 보낼 패킷을 어디서 줄 세울까"
description: "tc qdisc show의 mq와 fq_codel을 읽는 법, netem으로 지연을 더하고 원래 qdisc로 되돌리는 법을 살펴봅니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "드라이버가 바쁘면 보낼 패킷은 qdisc에서 기다립니다. 물리 랜카드에 송신 큐가 여럿이면 커널은 기본적으로 `mq` 아래에 큐마다 qdisc를 하나씩 둡니다."
  - "리눅스 6.12의 빌드 기본값은 `pfifo_fast`입니다. systemd v263의 기본 설정 파일은 `fq_codel`을 지정합니다. 서버의 기본값은 `net.core.default_qdisc`에서 확인합니다."
  - "`tc qdisc add dev <장치> root netem delay 100ms`는 그 장치의 `mq`와 자식 qdisc를 모두 대신합니다. 시험이 끝나고 `tc qdisc del dev <장치> root`로 지우면, 켜져 있는 장치에는 커널이 기본 qdisc를 다시 붙입니다."
tags: [qdisc, tc, fq_codel, netem, mq]
needs: [rss-rps-xps]
next: [xdp, ebpf]
sources:
  - { t: "tc(8)와 tc-fq_codel(8), tc-netem(8) 매뉴얼 (iproute2 7.4.0)", u: "https://github.com/iproute2/iproute2/tree/v7.4.0/man/man8" }
  - { t: "리눅스 6.12 소스, 기본 qdisc를 붙이는 attach_default_qdiscs", u: "https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_generic.c#L1168-L1228" }
  - { t: "리눅스 6.12 소스, __dev_queue_xmit의 egress 훅과 qdisc 순서", u: "https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L4340-L4400" }
  - { t: "리눅스 6.12 소스, root qdisc를 바꾸고 지우는 qdisc_graft", u: "https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_api.c#L1100-L1180" }
  - { t: "systemd v263, sysctl.d/50-default.conf", u: "https://github.com/systemd/systemd/blob/v263/sysctl.d/50-default.conf" }
---

시험 서버의 응답을 100ms 늦추려고 합니다. `tc qdisc` 명령 한 줄이면 된다고 합니다. 먼저 `tc qdisc show`로 설정을 확인하니 `mq` 한 줄 아래에 `fq_codel`이 여러 줄 나옵니다. 왜 한 장치에 qdisc가 여러 개일까요?

## `tc qdisc show`에서 부모와 자식을 구분합니다

qdisc(queueing discipline)는 보낼 패킷을 잠시 보관하고 드라이버에 넘길 순서를 정하는 커널 기능입니다.

서버에서 송신 큐(tx queue)가 4개인 랜카드의 설정을 확인합니다. 기본 qdisc가 `fq_codel`인 서버를 예로 들겠습니다. [iproute2 7.4.0의 출력 코드](https://github.com/iproute2/iproute2/blob/v7.4.0/tc/q_fq_codel.c#L175-L250)와 리눅스 6.12의 기본값을 따랐습니다. 중간 두 줄과 긴 줄의 뒷부분은 생략했습니다.

```console
$ tc qdisc show dev enp1s0
qdisc mq 0: root
...
qdisc fq_codel 0: parent :2 limit 10240p flows 1024 quantum 1514 ...
qdisc fq_codel 0: parent :1 limit 10240p flows 1024 quantum 1514 ...
```

`root`는 장치에 직접 붙은 최상위 qdisc입니다. 물리 랜카드에 송신 큐가 여럿이면 커널은 기본적으로 [맨 위에 `mq`를 붙입니다](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_generic.c#L1189-L1208). `mq`는 패킷을 직접 담지 않습니다. 대신 송신 큐마다 자식 qdisc를 하나씩 둡니다.

`parent` 번호를 보면 어느 큐에 붙었는지 알 수 있습니다. `parent :1`은 첫 번째 송신 큐(`tx-0`)를 가리킵니다.

[RSS, RPS, XPS 글](/posts/rss-rps-xps/)에서 봤듯이 XPS는 패킷을 보낼 큐를 고릅니다. 그 큐에 붙은 자식 qdisc가 패킷을 처리합니다. XPS로 CPU마다 송신 큐를 나눴다면 CPU끼리 qdisc 하나의 잠금을 두고 다투지 않습니다.

커널은 `net.core.default_qdisc` 값에 따라 자식 qdisc의 종류를 정합니다. 리눅스 6.12를 빌드할 때의 [기본값은 `pfifo_fast`](https://github.com/torvalds/linux/blob/v6.12/net/sched/Kconfig#L419-L449)입니다. systemd v263의 `50-default.conf`는 `fq_codel`을 지정합니다.

서버에서 현재 기본값을 확인합니다. 아래 값은 [Red Hat 문서](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/configuring_and_managing_networking/linux-traffic-control_configuring-and-managing-networking)에 나온 RHEL 9의 것입니다.

```console
$ sysctl net.core.default_qdisc
net.core.default_qdisc = fq_codel
```

이 값을 바꿔도 이미 붙은 qdisc는 그대로입니다. 커널은 기본 qdisc를 새로 붙일 때 바뀐 값을 읽습니다.

## 드라이버가 바쁘면 패킷은 어디서 기다릴까요?

`fq_codel`이 비어 있고 실행 중이 아니면 커널은 패킷을 드라이버에 바로 넘길 수 있습니다. 그림은 패킷이 큐에서 기다리는 경우입니다.

훅은 커널이 패킷을 처리하면서 프로그램을 실행할 수 있는 지점입니다. [리눅스 6.12의 `__dev_queue_xmit()` 함수](https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L4340-L4400)는 보내는 쪽(egress) 훅을 거친 뒤 송신 큐를 고릅니다.

```flow
title: 보내는 패킷이 랜카드에 닿기까지
desc: 리눅스 6.12에서 송신 큐가 여럿인 물리 랜카드의 예입니다.
steps:
  - TCP와 IP | 데이터를 패킷으로 만들고 netfilter를 거침
  - t: tc egress 훅
    d: clsact나 tcx에 붙은 프로그램이 있으면 실행
    tone: blue
  - 송신 큐 선택 | XPS 설정이나 흐름 해시
  - t: 그 큐의 qdisc
    d: fq_codel이 흐름별로 나눠 꺼냄
    tone: ink
  - 드라이버 송신 링 | 랜카드가 DMA로 가져갈 자리
```

드라이버는 송신 링에 랜카드가 읽어 갈 데이터의 위치를 기록합니다. 링에 빈자리가 부족해지면 드라이버는 해당 송신 큐를 멈춥니다. 그동안 패킷은 qdisc에서 기다립니다.

드라이버가 패킷을 받지 못해 `NETDEV_TX_BUSY`를 반환하면 커널은 [패킷을 qdisc에 다시 넣습니다](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_generic.c#L315-L360). `tc -s qdisc show`의 `requeues`는 패킷을 다시 넣을 때마다 늘어납니다.

한 TCP 연결에서 같은 방향으로 보내는 패킷은 한 흐름에 속합니다. `fq_codel`은 흐름의 해시값으로 패킷을 넣을 칸을 정합니다. `flows 1024`는 칸이 1,024개라는 뜻입니다. 여러 흐름이 같은 칸에 들어갈 수도 있습니다.

`fq_codel`은 각 칸에서 패킷을 번갈아 꺼냅니다. 한 연결이 큰 파일을 보내더라도 다른 칸의 패킷은 그 뒤에서 오래 기다리지 않습니다. `quantum 1514`는 한 차례에 배정하는 전송량이 1,514바이트라는 뜻입니다. `limit 10240p`는 모든 칸을 합쳐 최대 10,240개의 패킷을 담는다는 뜻입니다.

패킷을 꺼낼 때는 대기 시간도 확인합니다. [tc-fq_codel(8)](https://github.com/iproute2/iproute2/blob/v7.4.0/man/man8/tc-fq_codel.8)에 따르면 목표 대기 시간(`target`)은 기본 5ms입니다. 혼잡이 계속되는지 살피는 기간(`interval`)은 기본 100ms입니다.

한 흐름에서 꺼낸 패킷이 매번 5ms 이상 기다렸다고 가정합니다. 패킷을 꺼낸 뒤에도 큐 전체에 한 패킷 분량보다 많은 데이터가 남아 있습니다. 이 상태가 100ms 넘게 이어지면 `fq_codel`은 그 흐름의 패킷을 버리거나 IP 헤더에 혼잡을 표시합니다. 패킷을 버리지 않고 혼잡을 알리는 기능을 ECN이라고 합니다.

## veth의 기본 qdisc는 `noqueue`입니다

veth는 한쪽에서 보낸 패킷을 다른 쪽에서 받는 가상 장치 한 쌍입니다. 커널은 veth에 [IFF_NO_QUEUE 표시](https://github.com/torvalds/linux/blob/v6.12/drivers/net/veth.c#L1697)를 달고 `noqueue`를 붙입니다. 패킷을 쌓지 않고 바로 드라이버에 넘긴다는 뜻입니다.

> [!WARNING]
> 운영 중인 랜카드의 `root`를 `netem`이나 `tbf`로 교체하면 `mq`와 그 아래 `fq_codel`이 함께 사라집니다. SSH를 비롯해 이 장치를 쓰는 모든 연결이 느려질 수 있습니다. 아래 실습은 새 네트워크 네임스페이스 안에 만든 veth에서만 진행합니다.

네트워크 네임스페이스는 네트워크 장치와 주소를 따로 관리하는 공간입니다. 실습 서버에 iproute2의 `ip`와 `tc`, iputils의 `ping`이 필요합니다.

실습 서버에서 네임스페이스 두 개를 만들고 veth 한 쌍으로 연결합니다. 아래 블록은 하위 셸에서 돌므로 중간에 실패해도 터미널은 닫히지 않습니다. 같은 이름의 네임스페이스가 이미 있으면 아무것도 만들지 않고 멈춥니다.

```bash
(
  set -e
  for ns in qdisc-left qdisc-right; do
    if [ -e "/run/netns/$ns" ]; then echo "$ns가 이미 있습니다"; exit 1; fi
  done
  sudo ip netns add qdisc-left
  sudo ip netns add qdisc-right
  sudo ip link add tx0 netns qdisc-left numtxqueues 1 numrxqueues 1 \
    type veth peer name rx0 netns qdisc-right
  sudo ip -n qdisc-left addr add 192.0.2.1/24 dev tx0
  sudo ip -n qdisc-right addr add 192.0.2.2/24 dev rx0
  sudo ip -n qdisc-left link set dev tx0 up
  sudo ip -n qdisc-right link set dev rx0 up
)
```

`tc -n` 뒤에는 네임스페이스 이름을 씁니다. 실습 서버에서 `qdisc-left` 안의 `tx0`을 확인합니다. 아래는 iproute2 7.4.0의 출력 형식을 따른 예시입니다.

```console
$ sudo tc -n qdisc-left qdisc show dev tx0
qdisc noqueue 0: root refcnt 2
```

`refcnt`는 qdisc의 현재 참조 수입니다. 아래 `netem`과 `tbf`처럼 `root`에 붙인 qdisc는 송신 큐 수에 따라 이 값이 달라집니다. 앞의 `numtxqueues 1`이 `tx0`의 송신 큐를 하나로 정합니다. 이 옵션을 빼면 리눅스 6.12의 veth는 [CPU 수만큼 큐를 만들어](https://github.com/torvalds/linux/blob/v6.12/drivers/net/veth.c#L1937-L1958) `refcnt`가 이 글의 출력보다 커집니다.

## 시험용 veth에 100ms 지연을 더합니다

실습 서버에서 `ping`을 한 번 보내 상대의 MAC 주소를 알아 둡니다. 이 주소가 남아 있으면 다음 `ping`은 주소를 다시 묻지 않고 바로 요청을 보냅니다.

```bash
sudo ip netns exec qdisc-left ping -c 1 -W 1 192.0.2.2
```

실습 서버에서 `tx0`의 `root`에 `netem`을 붙입니다. `delay 100ms`로 나가는 패킷을 100ms 늦춥니다. 핸들 `1:`은 이 qdisc를 구분하는 번호입니다.

같은 서버에서 `tc`로 설정을 확인하고 `ping`으로 왕복 시간을 잽니다. 아래 예시는 iproute2 7.4.0과 [iputils 20250605의 출력 형식](https://github.com/iputils/iputils/blob/20250605/ping/ping_common.c#L834-L876)을 따랐습니다.

```console
$ sudo tc -n qdisc-left qdisc add dev tx0 root handle 1: netem delay 100ms
$ sudo tc -n qdisc-left qdisc show dev tx0
qdisc netem 1: root refcnt 2 limit 1000 delay 100ms ...
$ sudo ip netns exec qdisc-left ping -c 1 192.0.2.2
...
64 bytes from 192.0.2.2: icmp_seq=1 ttl=64 time=100 ms
...
```

`root`가 `noqueue`에서 `netem`으로 바뀌었습니다. 요청은 `tx0`에서, 응답은 `rx0`에서 나갑니다. 요청만 늦어져 왕복 시간은 약 100ms 늘어납니다. 이 버전의 `ping`은 기본적으로 99.95ms부터 밀리초 단위로 반올림합니다.

대역폭을 제한하려면 `netem`을 `tbf`로 교체합니다. 기존 핸들 `1:`을 그대로 쓰면 커널이 교체를 거부하므로 새 핸들 `2:`를 씁니다.

`rate`는 평균 전송률의 상한입니다. `burst`는 한꺼번에 보낼 수 있는 데이터의 최대 크기입니다. `tc`는 최대 대기 시간(`latency`)을 바탕으로 큐 크기를 계산합니다.

실습 서버에서 `tx0`의 설정을 바꾸고 확인합니다. 세 옵션의 값은 [tc-tbf(8)](https://github.com/iproute2/iproute2/blob/v7.4.0/man/man8/tc-tbf.8)에서 가져왔습니다. iproute2 7.4.0의 출력 예시에서 `500Kbit`는 초당 0.5메가비트입니다.

```console
$ sudo tc -n qdisc-left qdisc replace dev tx0 root handle 2: \
    tbf rate 0.5mbit burst 5kb latency 70ms
$ sudo tc -n qdisc-left qdisc show dev tx0
qdisc tbf 2: root refcnt 2 rate 500Kbit ...
```

실습을 마치면 서버에서 방금 만든 네임스페이스 두 개를 지웁니다. 그 안의 veth와 qdisc도 함께 사라집니다.

```bash
sudo ip netns del qdisc-left
sudo ip netns del qdisc-right
```

## 시험 서버의 랜카드에 붙일 때는 되돌릴 길부터 둡니다

이제 도입부의 시험 서버로 돌아갑니다. `root`를 바꾸면 SSH 응답도 100ms 늦어지고, 명령을 잘못 넣으면 접속이 끊길 수 있습니다. 그래서 콘솔 접속을 먼저 준비하고, 서버에서 지금 설정을 작업 폴더에 저장합니다.

저장이 실패하면 `netem`을 붙이지 않도록 `&&`로 잇습니다.

```bash
work=$(mktemp -d) &&
  tc qdisc show dev enp1s0 > "$work/qdisc.before" &&
  sudo tc qdisc add dev enp1s0 root handle 1: netem delay 100ms
```

```console
$ tc qdisc show dev enp1s0
qdisc netem 1: root refcnt 5 limit 1000 delay 100ms ...
```

`refcnt 5`는 송신 큐가 4개인 랜카드의 예입니다. 다른 서버에서 `ping`을 보내 왕복 시간이 100ms쯤 늘었는지 봅니다.

시험이 끝나면 `root`를 지웁니다. [리눅스 6.12의 `qdisc_graft()`](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_api.c#L1100-L1180)는 root를 지운 장치가 켜져 있으면 `dev_activate()`로 기본 qdisc를 다시 붙입니다. 그래서 처음의 `mq`와 `fq_codel`이 돌아옵니다.

```console
$ sudo tc qdisc del dev enp1s0 root
$ tc qdisc show dev enp1s0 | diff "$work/qdisc.before" - && echo '처음과 같음'
처음과 같음
$ rm -r "$work"
```

`diff`가 아무것도 출력하지 않고 `처음과 같음`이 나오면 원래 설정으로 돌아온 것입니다. 처음 `root`가 기본값이 아니었다면 `diff`가 다른 줄을 보여 줍니다. 그때는 저장한 파일을 보고 원래 qdisc를 다시 붙입니다.

qdisc 중에는 패킷을 담지 않는 것도 있습니다. `clsact`는 받는 쪽과 보내는 쪽에 eBPF 프로그램을 붙일 훅만 둡니다. 이 훅이 [XDP](/posts/xdp/)와 어디서 다른지는 [eBPF 글](/posts/ebpf/)에서 다룹니다.
