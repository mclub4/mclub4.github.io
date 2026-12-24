---
title: "load average 8은 높은 걸까"
description: "uptime에 찍힌 8.00을 읽고, 작업이 CPU를 기다리는지 입출력을 기다리는지 가려 봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "CPU를 쓰려는 작업이 줄곧 8개라면 CPU가 4개일 때는 4개가 기다리고, 32개일 때는 여유가 있습니다."
  - "리눅스는 입출력 등을 기다리는 D 상태 작업도 load average에 넣습니다. CPU가 한가한데도 값이 높으면 vmstat의 b와 ps의 D를 살펴봅니다."
tags: [load average, uptime, CPU, vmstat, PSI, D 상태]
needs: []
next: [nice-value, free-memory]
sources:
  - { t: "procps-ng 매뉴얼: uptime(1)", u: "https://man7.org/linux/man-pages/man1/uptime.1%40%40procps-ng.html" }
  - { t: "리눅스 커널 소스: load average 계산", u: "https://github.com/torvalds/linux/blob/master/kernel/sched/loadavg.c" }
  - { t: "procps-ng 매뉴얼: vmstat(8)", u: "https://man7.org/linux/man-pages/man8/vmstat.8.html" }
  - { t: "procps-ng 매뉴얼: ps(1)", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "리눅스 커널 문서: PSI", u: "https://docs.kernel.org/accounting/psi.html" }
---

웹 페이지가 늦게 뜹니다. 서버에서 `uptime`을 쳤더니 `load average` 뒤에 맨 먼저 보이는 숫자가 `8.00`입니다. CPU를 8%밖에 안 쓴다는 뜻일까요? 아니면 작업 8개가 밀렸다는 뜻일까요?

## CPU 하나를 바쁘게 해 봅니다

Bash에서 8초 동안 쉬지 않고 반복문을 돌렸습니다. 시작하기 전과 끝난 직후에 `uptime`의 뒷부분만 잘라 봤습니다.

```console
$ uptime | grep -o 'load average:.*'
load average: 23.03, 27.60, 30.21
$ timeout 8s bash -c 'while :; do :; done' & pid=$!
$ sleep 5
$ ps --ppid "$pid" -o stat,pcpu,comm
STAT %CPU COMMAND
RN   98.0 bash
$ wait "$pid"
$ uptime | grep -o 'load average:.*'
load average: 23.48, 27.55, 30.16
```

`timeout`이 띄운 Bash를 5초 뒤에 `ps`로 살펴봤습니다. Bash는 그동안 CPU 하나를 98% 썼습니다. 그런데 맨 앞 숫자는 23.03에서 23.48로 조금 올랐고 뒤의 두 숫자는 오히려 내렸습니다.

`uptime`에 나온 세 숫자는 모두 **작업 수의 평균**입니다. 서버 전체를 세니까 Bash가 도는 동안 다른 작업이 끝나면 평균이 내려갈 수도 있습니다.

## 어떤 작업을 셀까

리눅스에서 `ps`의 상태 표시가 `R`로 시작하면 CPU에서 실행 중이거나 실행할 차례를 기다리는 작업입니다. 위의 Bash도 `R`입니다. 그 옆의 `N`은 우선순위를 낮춰 둔 작업에 붙습니다. 직접 따라 하면 `R`만 보일 수도 있습니다.

한 프로그램 안에서 따로 실행할 수 있는 작업 단위를 스레드라고 합니다. 한 프로그램에서 스레드 8개가 모두 `R`이면 작업 8개로 셉니다.

여기에 **D 상태**인 작업도 더합니다. 커널 안에서 보통의 신호로는 깨울 수 없는 대기 상태입니다. 디스크에서 파일을 다 읽어 오길 기다릴 때 흔히 보입니다. 이때는 CPU가 비어 있어도 작업을 이어 갈 수 없습니다.

처음에 본 8.00을 논리 CPU 수로 나눠 봅니다. 논리 CPU는 리눅스가 한 번에 작업 하나를 맡길 수 있는 실행 단위입니다. 우선 D 상태 없이 계산할 작업만 줄곧 8개 있다고 가정합니다. 각 작업은 어느 CPU에서나 돌 수 있습니다.

```bars
title: CPU 하나당 계산할 작업 수
rows:
  - { t: CPU 4개, v: 2, label: "8 ÷ 4 = 2개", tone: orange }
  - { t: CPU 8개, v: 1, label: "8 ÷ 8 = 1개", tone: blue }
  - { t: CPU 32개, v: 0.25, label: "8 ÷ 32 = 0.25개", tone: green }
```

CPU가 4개라면 한 번에 4개가 돌고 나머지 4개는 기다립니다. 32개라면 8개가 다 돌아도 24개가 빕니다.

그런데 8개 중 6개가 디스크를 기다린다면 어떨까요? CPU를 쓸 작업은 2개뿐입니다. 이제는 CPU가 4개인 서버에서도 절반이 빕니다.

## 일이 끝나도 숫자는 천천히 내려갑니다

`uptime`의 세 숫자는 왼쪽부터 1분, 5분, 15분 평균입니다. 1분 평균이라고 해서 60초 전의 작업 수를 한꺼번에 빼지는 않습니다. 새로 센 작업 수를 평균에 섞을 때마다 예전 값의 비중을 조금씩 줄입니다. 이런 계산을 지수 이동 평균이라고 합니다.

1분 평균이 가장 빨리 움직입니다. 왼쪽으로 갈수록 크면 최근에 일이 늘었을 가능성이 큽니다. 반대로 왼쪽으로 갈수록 작으면 한차례 바빴다가 한가해졌을 수 있습니다.

실험 직후의 세 숫자를 다시 봅니다. 23.48이 셋 중 가장 작지만 실험 전의 23.03보다는 큽니다. **방금 전보다 올랐는지** 알려면 같은 자리를 두 번 읽어야 합니다.

## 지금은 뭘 기다릴까

`vmstat`을 실행해 1초마다 한 번씩 다섯 번 봅니다. 맨 앞 두 열만 남겼습니다.

```console
$ vmstat 1 5 | awk 'NR>1 {print $1,$2}'
r b
11 0
10 0
16 0
26 0
15 0
```

`r`은 CPU를 쓰고 있거나 차례를 기다리는 작업 수입니다. 이 값이 매번 논리 CPU 수보다 크면 CPU를 기다리는 작업이 계속 있다는 뜻입니다. 한 번만 보면 판단하기 어렵습니다. 위에서도 26까지 올랐다가 1초 만에 15로 줄었습니다.

`b`는 입출력이 끝나길 기다리는 작업 수입니다. CPU는 한가한데 `b`가 계속 크다면 어떤 작업이 D 상태인지 찾아봅니다.

```console
$ ps -eLo state,pid,tid,comm | awk 'NR==1 || $1=="D"'
S     PID     TID COMMAND
```

여기서는 제목 줄만 나왔습니다. 맨 앞의 `S`는 상태를 적는 열의 이름입니다. D 상태인 스레드가 있으면 그 아래에 프로세스 번호와 스레드 번호, 명령 이름이 나옵니다. D 상태에는 입출력 외의 대기도 있으니 `b`와 D의 개수가 꼭 같지는 않습니다.

## 얼마나 오래 기다렸을까

`vmstat`을 1초마다 읽으면 그사이에 시작해서 끝난 대기는 놓칠 수 있습니다. 이럴 때는 리눅스의 PSI(Pressure Stall Information)를 봅니다. CPU나 입출력을 기다리느라 작업이 멈춘 시간의 비율을 보여 줍니다.

```spans
title: 10초 동안 두 작업이 입출력을 기다린 구간
axis: { from: 0, to: 10, step: 1, unit: 초 }
rows:
  - t: 작업 A
    bars: [{ from: 1, to: 5, t: 4초, tone: orange }]
  - t: 작업 B
    bars: [{ from: 3, to: 7, t: 4초, tone: orange }]
  - t: some
    bars: [{ from: 1, to: 7, t: 6초, tone: blue }]
```

`some`은 하나라도 기다린 시간을 셉니다. 3초부터 5초까지는 둘이 함께 기다렸으니 한 번만 셉니다. 그래서 4초씩 기다려도 합치면 8초가 아니라 6초입니다.

```console
$ awk '/^some/ {print FILENAME, $1, $2}' /proc/pressure/cpu /proc/pressure/io
/proc/pressure/cpu some avg10=8.09
/proc/pressure/io some avg10=9.02
```

`avg10`은 10초 평균입니다. 아래 줄의 9.02는 입출력을 기다리는 작업이 하나라도 있던 시간의 비율이 9.02%라는 뜻입니다. 페이지가 늦게 뜰 때마다 평소보다 어느 쪽 숫자가 커지는지 비교해 봅니다.

`/proc/pressure`가 없다면 커널에서 PSI가 꺼져 있습니다. RHEL 9와 10처럼 기본으로 꺼 둔 배포판도 있습니다. 커널 옵션에 `psi=1`을 넣고 다시 부팅하면 켜집니다.
