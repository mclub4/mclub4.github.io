---
title: "서버가 느릴 때 어느 자원부터 볼까"
description: "CPU, 메모리, 디스크, 네트워크마다 사용률, 포화, 오류를 차례로 묻고 평균 뒤에 숨은 바쁜 코어 하나를 찾습니다."
category: observability
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "USE 방법은 자원마다 세 가지를 묻습니다. 얼마나 바빴는지(사용률), 일이 얼마나 밀렸는지(포화), 실패가 있었는지(오류)입니다."
  - "CPU 전체 평균은 코어 하나가 꽉 찬 것을 가립니다. 나머지가 그대로일 때 96개 중 하나가 0%에서 100%가 되면 평균은 약 1%p만 오릅니다. 그래서 mpstat -P ALL 1로 코어마다 1초 간격으로 봅니다."
  - "네 자원이 모두 멀쩡하면 스레드 상태, 작업 큐, GC 같은 런타임 지표를 보고, 그다음 프로파일러로 코드를 봅니다."
tags: [USE 방법, mpstat, vmstat, iostat, 성능 분석, CPU 코어]
needs: [first-commands, load-average]
next: [disk-await, container-loadavg, crisis-tools]
sources:
  - { t: "Brendan Gregg, The USE Method", u: "https://www.brendangregg.com/usemethod.html" }
  - { t: "Brendan Gregg, USE Method: Linux Performance Checklist", u: "https://www.brendangregg.com/USEmethod/use-linux.html" }
  - { t: "sysstat 12.8.1 시험 코드, mpstat -A의 예상 출력", u: "https://github.com/sysstat/sysstat/blob/v12.8.1/tests/expected.mpstat-A" }
  - { t: "Pinterest Engineering, Finding zombies in our systems", u: "https://medium.com/pinterest-engineering/finding-zombies-in-our-systems-a-real-world-story-of-cpu-bottlenecks-ea4722e552eb" }
  - { t: "카카오 기술 블로그, 메시징 서버의 스트레스 테스트 노하우", u: "https://tech.kakao.com/posts/822" }
---

주문 화면이 느리다는 연락을 받고 서버에 접속했습니다. `top`을 켜 보니 CPU는 대부분 놀고 있고 메모리도 넉넉합니다. 그런데 응답은 여전히 느립니다. 첫 화면의 CPU 숫자는 서버 전체의 평균이라 코어 하나가 꽉 찬 것이 드러나지 않습니다. 자원마다 같은 질문 세 개를 던지면 막힌 곳을 좁힐 수 있습니다.

## 평균이 코어 하나를 가립니다

CPU 안에서 작업을 하나씩 맡아 실행하는 단위를 코어라고 합니다. 리눅스는 코어 하나가 함께 돌리는 하드웨어 스레드(하이퍼스레딩)까지 따로 세어 논리 CPU라고 부릅니다. 클라우드의 vCPU도 보통 이 논리 CPU 하나입니다. [`top` 매뉴얼](https://man7.org/linux/man-pages/man1/top.1.html)에 따르면 `%Cpu(s)` 줄은 모든 CPU를 합친 값이고, `1`을 누르면 CPU마다 따로 보여 줍니다.

`mpstat`, `iostat`, `pidstat`는 sysstat 패키지에 들어 있습니다. Ubuntu라면 `sudo apt install sysstat`로 설치합니다. 느린 서버에서 `mpstat -P ALL 1`을 실행하면 1초마다 CPU별 시간 비율이 나옵니다. 아래는 sysstat 12.8.1 시험 코드에 든 예상 출력에서 열 몇 개를 고른 것입니다.

```console
$ mpstat -P ALL 1
...
12:53:20     CPU    %usr   %nice    %sys %iowait ...   %idle
12:53:21     all    2.15   12.50    1.84    0.12 ...   82.88
12:53:21       0    2.71    0.03    2.16    0.00 ...   94.14
12:53:21       1    2.85    0.00    4.28    0.00 ...   91.99
12:53:21       2    2.25    0.03    1.51    0.68 ...   95.18
12:53:21       3    0.00   99.55    0.06    0.00 ...    0.00
12:53:21       4    2.41    0.00    1.61    0.03 ...   95.50
12:53:21       5    1.65    0.00    2.33    0.00 ...   95.57
12:53:21       6    2.41    0.00    2.03    0.16 ...   94.82
12:53:21       7    2.89    0.00    0.74    0.06 ...   96.18
...
```

`%idle`은 CPU가 놀았던 시간의 비율입니다. `all` 줄은 평균이라 82.88%가 놀았습니다. 그런데 3번 CPU의 `%idle`은 0.00입니다. 우선순위를 낮춰 실행한 프로그램(`%nice`)이 1초 가운데 99.55%를 썼습니다.

스레드는 프로그램 안에서 따로 실행되는 작업 단위이고, 한순간에 코어 하나에서만 돕니다. 일을 스레드 하나가 도맡으면 다른 코어가 놀아도 빨라지지 않습니다. 같은 서버에서 `pidstat 1`을 실행해 `CPU` 열이 3이고 `%CPU`가 100에 가까운 프로세스를 찾습니다.

Pinterest 엔지니어링 블로그의 사고 보고서에도 같은 장면이 있습니다. vCPU가 96개인 서버에서 네트워크 드라이버가 가끔 장치를 재설정했습니다. `mpstat`로 코어마다 1초 간격으로 한 시간을 기록하자 CPU 39가 몇 초씩 시스템 CPU(커널 코드를 실행한 시간) 100%를 쓰고 있었습니다. 보고서는 쿠버네티스의 kubelet이 커널에 남은 메모리 cgroup 약 7만 개를 훑느라 그 코어를 차지했다고 봤습니다. 그 코어에 올라간 네트워크 송신 스레드가 차례를 얻지 못하자, 드라이버는 송신이 멈췄다고 보고 장치를 재설정했습니다.

```bars
title: 96개 중 하나가 0%에서 100%가 되면
desc: 나머지 95개의 사용률이 그대로라고 가정합니다.
rows:
  - { t: CPU 39, v: 100, label: 100%p 증가, tone: red }
  - { t: 96개 평균, v: 1.04, label: "100 ÷ 96 ≈ 1.04%p 증가", tone: gray }
```

시간 평균도 마찬가지입니다. Brendan Gregg의 USE 방법 글에는 5분 평균이 몇 초짜리 100%를 가린 사례가 나옵니다. 장애 중에는 1초 간격으로 봅니다.

## 자원마다 세 가지를 묻습니다

Gregg가 정리한 USE 방법은 자원 하나에 세 가지를 묻습니다. **사용률**(Utilization)은 자원이 바빴던 시간의 평균 비율입니다. **포화**(Saturation)는 처리하지 못하고 기다리는 일의 양으로, 줄을 선 요청 수가 대표적입니다. **오류**(Errors)는 실패한 횟수입니다.

느린 서버에서 아래 명령을 실행합니다. 칸은 Gregg의 [리눅스 점검표](https://www.brendangregg.com/USEmethod/use-linux.html)에서 골랐습니다. CPU와 디스크의 오류 칸만 찾기 쉬운 커널 로그 메시지로 바꿨습니다.

| 자원 | 사용률 | 포화 | 오류 |
| --- | --- | --- | --- |
| CPU | `mpstat -P ALL 1`에서 100 − `%idle` − `%iowait` | `vmstat 1`의 `r`이 논리 CPU 수보다 큼 | x86 서버 커널 로그의 `Hardware Error` |
| 메모리 | `free -m`의 `available`(남은 양) | `vmstat 1`의 `si`·`so`, 커널 로그의 `Out of memory` | 커널 로그의 하드웨어 오류 |
| 디스크 | `iostat -xz 1`의 `%util` | 같은 출력의 `aqu-sz`, `r_await`, `w_await` | 커널 로그의 `I/O error` |
| 네트워크 | `sar -n DEV 1`의 `%ifutil` | `ip -s link`의 `dropped` | `ip -s link`의 `errors` |

`r`은 CPU에서 돌거나 차례를 기다리는 작업 수([load average 글](/posts/load-average/)), `si`·`so`는 스왑을 오간 양([free 메모리 글](/posts/free-memory/))입니다. `iostat`의 `-z`는 입출력이 없던 장치를 뺍니다. SSD는 `%util`이 100%여도 더 처리할 수 있습니다([디스크 사용률 글](/posts/disk-await/)).

커널 로그는 같은 서버에서 `sudo journalctl -k`로 봅니다. `ip -s link`의 숫자는 누적값이니 몇 초 간격으로 두 번 실행해 늘었는지 봅니다. Gregg는 확인이 빠르고 해석이 쉬운 오류 칸을 먼저 봐도 좋다고 합니다.

## 자원이 멀쩡하면 요청부터 다시 봅니다

열두 칸이 멀쩡해도 응답이 느릴 수 있습니다. 카카오 기술 블로그의 메시징 서버 부하 시험 글은 지표를 위에서 아래로 내려가며 봅니다.

```flow
title: 느린 원인을 찾아 내려가는 순서
steps:
  - 끝점 | 초당 요청 수, p95·p99 응답 시간, 오류 종류
  - 시스템 자원 | 위의 USE 표
  - t: 런타임
    d: 스레드 상태, 작업 큐, GC
    tone: blue
  - t: 코드
    d: 프로파일러, 스레드 덤프
    tone: ink
```

맨 위는 요청이 들어오는 입구인 끝점(endpoint)입니다. 응답 시간을 짧은 순으로 줄 세웠을 때 95% 지점이 p95, 99% 지점이 p99입니다. 5xx 오류가 늘면 서버가 처리 한계에 닿았을 수 있습니다.

자원에 여유가 있으면 프로그램을 실행하는 환경인 런타임을 봅니다. 그 글은 Java 가상 머신(JVM)의 스레드 상태를 셉니다. `blocked`가 늘면 잠금을 두고 다투는 중이고, `waiting`이 늘면 외부 호출의 응답을 기다리는 중입니다. 작업 큐가 차면 스레드가 요청을 따라가지 못한다는 뜻입니다. GC(쓰지 않는 메모리를 거두는 일)가 오래 멈추면 응답 시간이 튑니다.

그 시험에서는 메모리가 차자 GC가 따라가지 못했고, 이어 CPU 부하가 오르고 작업 큐가 차서 읽기 시간 초과가 났습니다. 한 칸만 봐서는 원인이 보이지 않았습니다. 마지막으로 프로파일러로 어느 함수가 CPU를 쓰는지, 스레드 덤프로 스레드가 어디서 멈췄는지 봅니다.
