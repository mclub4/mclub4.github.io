---
title: "load average 8은 높은 걸까"
description: "uptime에 찍힌 8.00을 읽고, 작업이 CPU를 기다리는지 입출력을 기다리는지 가려 봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "리눅스의 load average에는 입출력 등을 기다리는 D 상태 작업도 들어가므로 8.00만 보고 CPU가 부족한지 알 수 없습니다."
  - "어느 논리 CPU에서나 돌 수 있는 계산 작업만 줄곧 8개라면 CPU가 4개일 때는 4개가 기다리고, 32개일 때는 여유가 있습니다."
  - "CPU 대기는 vmstat의 r과 논리 CPU 수를 비교하고, 입출력 대기는 vmstat의 b와 ps의 D 상태를 함께 봅니다."
tags: [load average, uptime, CPU, vmstat, PSI, D 상태]
needs: []
next: [nice-value, free-memory, container-loadavg]
sources:
  - { t: "리눅스 6.12 커널 소스: load average에 포함하는 작업", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/loadavg.c" }
  - { t: "리눅스 6.12 커널 소스: 갱신 주기와 지수 이동 평균", u: "https://github.com/torvalds/linux/blob/v6.12/include/linux/sched/loadavg.h#L20-L38" }
  - { t: "procps-ng 매뉴얼: vmstat(8)", u: "https://man7.org/linux/man-pages/man8/vmstat.8.html" }
  - { t: "리눅스 커널 문서: PSI", u: "https://docs.kernel.org/accounting/psi.html" }
  - { t: "리눅스 6.12 커널 소스: CPU별 PSI 집계와 평균 계산", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/psi.c#L59-L137" }
---

웹 페이지가 늦게 뜹니다. 서버에서 `uptime`을 쳤더니 `load average` 뒤에 맨 먼저 보이는 숫자가 `8.00`입니다. 이 숫자만 보고 CPU가 부족하다고 판단해도 될까요?

## CPU 하나를 바쁘게 해 봅니다

8초 동안 쉬지 않고 반복문을 돌려 봅니다. 시작하기 전과 끝난 직후에 `uptime`의 뒷부분만 봅니다. 시험용 리눅스 서버에서 Bash를 새로 열고 다음 명령을 차례로 실행합니다.

```console
$ export LC_ALL=C
$ uptime | grep -o 'load average:.*'
load average: 3.86, 8.10, 10.48
$ timeout 8s bash -c 'while :; do :; done' & pid=$!
$ sleep 5
$ ps --ppid "$pid" -o stat,pcpu,comm
STAT %CPU COMMAND
R    99.8 bash
$ wait "$pid"
$ uptime | grep -o 'load average:.*'
load average: 3.87, 8.03, 10.44
```

`timeout`이 띄운 Bash를 5초 뒤에 `ps`로 살펴봤습니다. Bash는 그동안 CPU 하나를 평균 99.8% 썼습니다. 그런데 맨 앞 숫자는 3.86에서 3.87로 조금 올랐고 뒤의 두 숫자는 오히려 내렸습니다.

`uptime`에 나온 세 숫자는 모두 **작업 수의 평균**입니다. 커널은 약 5초마다 평균을 갱신합니다. 8초짜리 실험이면 보통 한두 번입니다. 1분 평균은 한 번 갱신할 때 새로 센 작업 수를 약 8%만 반영합니다. [커널 소스](https://github.com/torvalds/linux/blob/v6.12/include/linux/sched/loadavg.h#L20-L38)의 `EXP_1`이 1884/2048, 곧 e^(−5/60)이므로 새 값의 비중은 1 − 1884/2048 ≈ 0.08입니다. 그래서 작업 하나가 8초 동안 더 돌아도 맨 앞 숫자는 많아야 0.16쯤 오릅니다. 서버 전체를 세니까 Bash가 도는 동안 다른 작업이 끝나면 평균이 내려갈 수도 있습니다.

## 어떤 작업을 셀까

리눅스에서 `ps`의 상태 표시가 `R`로 시작하면 CPU에서 실행 중이거나 실행할 차례를 기다리는 작업입니다. 위의 Bash도 `R`입니다.

한 프로그램 안에서 따로 실행할 수 있는 작업 단위를 스레드라고 합니다. 한 프로그램에서 스레드 8개가 모두 `R`이면 작업 8개로 셉니다.

여기에 **D 상태**인 작업도 더합니다. 커널 안에서 보통의 신호로는 깨울 수 없는 대기 상태입니다. 디스크에서 파일을 다 읽어 오길 기다릴 때 흔히 보입니다. 이때는 CPU가 비어 있어도 작업을 이어 갈 수 없습니다.

처음에 본 8.00을 두 가지 경우로 나눠 봅니다. 우선 D 상태 없이 계산할 작업만 줄곧 8개 있다고 가정합니다. 각 작업은 어느 논리 CPU에서나 돌 수 있습니다. 논리 CPU는 리눅스가 한 번에 작업 하나를 맡길 수 있는 실행 단위입니다.

```bars
title: 논리 CPU 하나당 계산할 작업 수
desc: D 상태 없이 계산 작업만 줄곧 8개이고, 어느 CPU에서나 돌 수 있습니다.
rows:
  - { t: CPU 4개, v: 2, label: "8 ÷ 4 = 2개", tone: orange }
  - { t: CPU 8개, v: 1, label: "8 ÷ 8 = 1개", tone: blue }
  - { t: CPU 32개, v: 0.25, label: "8 ÷ 32 = 0.25개", tone: green }
```

CPU가 4개라면 한 번에 4개가 돌고 나머지 4개는 기다립니다. 32개라면 8개가 다 돌아도 24개가 빕니다.

이번에는 8개 중 6개가 D 상태로 디스크를 기다립니다. CPU를 쓸 작업은 2개뿐입니다. 이제는 CPU가 4개인 서버에서도 절반이 빕니다.

## 일이 끝나도 숫자는 천천히 내려갑니다

`uptime`의 세 숫자는 왼쪽부터 1분, 5분, 15분 평균입니다. 1분 평균이라고 해서 60초 전의 작업 수를 한꺼번에 빼지는 않습니다. 새로 센 작업 수를 평균에 섞을 때마다 예전 값의 비중을 조금씩 줄입니다. 이런 계산을 지수 이동 평균이라고 합니다.

1분 평균이 가장 빨리 움직입니다. 왼쪽으로 갈수록 크면 최근에 일이 늘었을 가능성이 큽니다. 반대로 왼쪽으로 갈수록 작으면 한차례 바빴다가 한가해졌을 수 있습니다.

실험 직후의 세 숫자를 다시 봅니다. 3.87이 셋 중 가장 작지만 실험 전의 3.86보다는 큽니다. **방금 전보다 올랐는지** 알려면 같은 자리를 두 번 읽어야 합니다. 변화를 더 길게 보려면 한가한 시험 서버에서 반복문이 끝난 뒤에도 5초마다 `uptime`을 읽어 봅니다.

## 지금은 뭘 기다릴까

같은 서버에서 `getconf`로 온라인 상태인 논리 CPU 수를 확인합니다. 이어서 `vmstat`의 맨 앞 두 열을 1초 간격으로 다섯 번 봅니다.

```console
$ getconf _NPROCESSORS_ONLN
20
$ vmstat 1 5 | awk 'NR>1 {print $1,$2}'
r b
2 0
4 0
2 2
3 0
3 1
```

`r`은 그 순간 CPU를 쓰고 있거나 차례를 기다리는 작업 수입니다. 논리 CPU 수보다 크면 그때 CPU를 기다리는 작업이 있습니다. 여기서는 `r`이 2~4개로 다섯 번 모두 논리 CPU 20개보다 적습니다. 이 결과만으로는 서버 전체의 CPU가 부족하다고 보기 어렵습니다.

`b`는 입출력이 끝나길 기다리는 작업 수입니다. 세 번째로 측정했을 때는 2개가 기다렸습니다. 같은 서버에서 `ps`로 지금 D 상태인 스레드를 찾아봅니다.

```console
$ ps -eLo state,pid,tid,comm | awk 'NR==1 || $1=="D"'
S     PID     TID COMMAND
```

여기서는 제목 줄만 나왔습니다. 맨 앞의 `S`는 상태를 적는 열의 이름입니다. D 상태인 스레드가 있으면 그 아래에 프로세스 번호와 스레드 번호, 명령 이름이 나옵니다. `ps`를 실행할 때는 이미 대기가 끝났을 수 있습니다. D 상태에는 입출력 외의 대기도 있으니 `b`와 D의 개수가 꼭 같지는 않습니다.

## 얼마나 오래 기다렸을까

`vmstat`을 1초마다 읽으면 그사이에 시작해서 끝난 대기는 놓칠 수 있습니다. 이럴 때는 리눅스의 PSI(Pressure Stall Information)를 봅니다. CPU나 입출력을 기다리느라 작업이 멈춘 시간의 비율을 보여 줍니다.

```spans
title: 논리 CPU가 하나인 서버에서 두 작업이 입출력을 기다린 구간
axis: { from: 0, to: 10, step: 1, unit: 초 }
rows:
  - t: 작업 A
    bars: [{ from: 1, to: 5, t: 4초, tone: orange }]
  - t: 작업 B
    bars: [{ from: 3, to: 7, t: 4초, tone: orange }]
  - t: some
    bars: [{ from: 1, to: 7, t: 6초, tone: blue }]
```

논리 CPU가 하나일 때 입출력 `some`은 한 작업이라도 입출력을 기다린 시간을 셉니다. 그림에서 3초부터 5초까지는 둘이 함께 기다렸으니 한 번만 셉니다. 1초부터 7초까지 모두 6초입니다.

논리 CPU가 여러 개면 커널은 CPU별로 `some`을 구한 뒤 가중 평균을 냅니다. 각 CPU에서 실행 중이거나 CPU·입출력·메모리를 기다리는 작업이 하나라도 있던 시간을 잽니다. 이 시간이 긴 CPU일수록 평균에 더 큰 영향을 줍니다.

> [!NOTE]
> 서버에 `/proc/pressure`가 없다면 커널이 PSI를 지원하는지 먼저 확인합니다. `psi=1`은 PSI가 기본으로 꺼져 있을 때 켜는 부팅 옵션입니다. 커널을 `CONFIG_PSI=y`로 빌드했을 때만 쓸 수 있습니다.

PSI를 쓸 수 있는 서버에서 CPU와 입출력의 `some`을 10초 간격으로 두 번 읽습니다.

```console
$ awk '/^some/ {print FILENAME, $1, $2, $5}' /proc/pressure/cpu /proc/pressure/io
/proc/pressure/cpu some avg10=0.40 total=4866660585
/proc/pressure/io some avg10=2.41 total=1948377928
$ sleep 10
$ awk '/^some/ {print FILENAME, $1, $2, $5}' /proc/pressure/cpu /proc/pressure/io
/proc/pressure/cpu some avg10=0.14 total=4866699338
/proc/pressure/io some avg10=0.88 total=1948402935
```

`avg10`도 앞에서 본 지수 이동 평균입니다. 10초를 기준으로 예전 값의 비중을 줄입니다. 마지막 줄의 입출력 대기 비율은 0.88%입니다. 여기에는 10초보다 더 오래전에 끝난 대기도 영향을 줍니다.

두 번 읽는 사이에 커널이 집계한 대기 시간은 누적값인 `total`의 차이로 구합니다. 입출력은 1,948,402,935에서 1,948,377,928을 빼면 25,007마이크로초입니다. 약 25밀리초입니다.

페이지가 늦게 뜰 때 같은 간격으로 다시 읽어 봅니다. CPU와 입출력 중 어느 쪽 대기 시간이 평소보다 늘었는지 비교합니다.
