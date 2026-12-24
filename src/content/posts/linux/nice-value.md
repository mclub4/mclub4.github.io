---
title: "nice 값은 왜 낮을수록 셀까"
description: "백업이 웹 서버에 CPU를 얼마나 양보하는지 한 코어에서 두 작업을 돌려 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "nice 값은 다른 작업에 CPU를 얼마나 양보할지 나타냅니다. 값이 낮을수록 덜 양보합니다."
  - "같은 그룹에서 CPU를 두고 경쟁할 때 nice 값이 한 단계 낮은 쪽이 약 1.25배 오래 실행됩니다."
  - "CPU가 남으면 nice 값이 높은 백업도 한 코어를 다 쓸 수 있습니다."
tags: [nice, renice, CPU, 스케줄러, CPUWeight]
needs: [load-average]
next: [red-black-tree, requests-limits]
sources:
  - { t: "Linux 매뉴얼: sched(7)의 nice와 autogroup", u: "https://man7.org/linux/man-pages/man7/sched.7.html" }
  - { t: "Linux 매뉴얼: setpriority(2)의 기본값과 권한", u: "https://man7.org/linux/man-pages/man2/setpriority.2.html" }
  - { t: "Linux 6.6 소스: nice 값별 가중치", u: "https://github.com/torvalds/linux/blob/v6.6/kernel/sched/core.c#L11530-L11551" }
  - { t: "Linux 커널 문서: EEVDF 스케줄러", u: "https://docs.kernel.org/scheduler/sched-eevdf.html" }
  - { t: "systemd 매뉴얼: CPUWeight=", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html" }
---

밤마다 백업을 시작하면 웹 페이지가 늦게 뜹니다. 백업 파일을 압축하느라 웹 서버가 쓸 CPU가 모자랍니다. 백업은 조금 늦게 끝나도 됩니다. 누군가 페이지를 열 때만 백업이 웹 서버에 CPU를 양보하게 할 수 있을까요?

## 백업 쪽 숫자를 올립니다

리눅스에서는 프로그램을 시작할 때 `nice`로 우선순위를 정할 수 있습니다. 명령 뒤에 아무것도 안 쓰면 현재 nice 값을 보여 줍니다.

```console
$ nice
0
$ nice -n 10 nice
10
```

두 번째 명령에서 `nice -n 10`은 지금 값에 10을 더합니다. 뒤의 `nice`는 그 값을 받아서 출력합니다. 뒤의 `nice` 자리에 압축 프로그램을 넣어 봅니다.

```bash
nice -n 10 gzip -c backup.tar > backup.tar.gz
```

영어로 nice는 친절하다는 뜻입니다. 숫자가 클수록 **다른 작업에 더 많이 양보합니다**. 그래서 우선순위를 높이려면 반대로 숫자를 낮춥니다. 리눅스에서 기본값은 0입니다. 가장 덜 양보하는 쪽이 -20이고 가장 많이 양보하는 쪽이 19입니다.

## 같은 CPU에서 둘을 돌려 봅니다

코어가 두 개면 웹 서버와 백업이 하나씩 맡아 쓸 수 있습니다. 그러면 누가 얼마나 양보했는지 알기 어렵습니다. `taskset -c 0`으로 두 작업 모두 0번 CPU에서만 돌게 합니다.

웹 서버와 백업 대신 `yes`를 두 번 띄웁니다. `yes`는 멈출 때까지 y를 계속 찍어서 쉴 틈 없이 CPU를 씁니다. 출력은 `/dev/null`로 버립니다.

0번 CPU를 쓸 수 있는 시험 환경에서 아래 명령을 같은 Bash 창에서 실행합니다. 명령 끝에 `&`를 붙이면 작업이 끝나길 기다리지 않고 다음 명령으로 넘어갑니다. `$!`에는 방금 이렇게 띄운 프로세스의 번호가 들어 있습니다. 괄호 안의 명령이 끝나면 `trap`에 적어 둔 대로 둘 다 멈춥니다.

```console
$ ( taskset -c 0 yes >/dev/null & a=$!
    taskset -c 0 nice -n 10 yes >/dev/null & b=$!
    trap "kill $a $b" EXIT
    sleep 12
    ps -o ni,pcpu,comm -p "$a,$b" )
 NI %CPU COMMAND
  0 89.7 yes
 10  9.5 yes
```

`NI`가 nice 값이고 `%CPU`는 시작할 때부터 지금까지의 평균 CPU 사용률입니다. nice 값이 0인 쪽이 10인 쪽보다 9배 넘게 CPU를 썼습니다.

그럼 nice 값이 10이면 아무리 바빠도 10%쯤밖에 못 쓸까요? 이번에는 두 번째 작업만 새로 띄워 봅니다.

```console
$ ( taskset -c 0 nice -n 10 yes >/dev/null & b=$!
    trap "kill $b" EXIT
    sleep 10
    ps -o ni,pcpu,comm -p "$b" )
 NI %CPU COMMAND
 10 99.5 yes
```

혼자서는 한 코어를 거의 다 썼습니다. 웹 서버가 다음 요청을 기다리는 동안에는 백업이 이렇게 빈 시간을 씁니다.

## 10을 더했는데 왜 9배나 차이 날까

커널은 nice 값마다 CPU 시간을 나눌 때 쓸 숫자를 정해 뒀습니다. 이 숫자를 가중치라고 합니다. 같은 그룹에서 두 작업이 계속 CPU를 쓰려고 하면 가중치에 비례해 시간을 나눠 갖습니다.

nice 값이 0, 1, 2로 올라가면 가중치는 1024, 820, 655로 줄어듭니다. 1024를 820으로 나눠도, 820을 655로 나눠도 약 1.25입니다. 한 단계마다 이 차이가 쌓입니다.

10까지 가면 가중치가 110입니다. 둘의 가중치를 합친 1134 중에 백업 몫은 110입니다. 백분율로 바꾸면 약 9.7%로, 앞에서 잰 9.5%와 가깝습니다.

```widget
title: 두 작업의 nice 값을 바꿔 보세요
desc: nice 값이 한 단계 차이 날 때와 열 단계 차이 날 때의 CPU 몫을 비교해 보세요.
name: nice
```

다음에 어느 작업을 실행할지 고르는 커널 코드를 스케줄러라고 합니다. 리눅스 6.6부터 일반 작업을 고르는 방식이 CFS에서 EEVDF로 바뀌기 시작했습니다. 이때도 nice 값별 가중치 표는 그대로였습니다.

## 터미널이 다르면 왜 반반씩 쓰기도 할까

리눅스의 autogroup 기능은 같은 터미널 세션에서 시작한 작업들을 한 그룹으로 묶어 줍니다. 이 기능이 켜져 있을 때 창을 두 개 열고 창마다 `yes`를 하나씩 띄우면 어떻게 될까요?

```tree
title: 창마다 그룹이 다르고 두 그룹의 가중치가 같을 때
root:
  t: CPU 한 개
  children:
    - t: 터미널 A
      d: CPU 시간의 절반
      tone: blue
      children:
        - { t: "yes 한 개", d: "nice 0 · A의 몫을 전부 씁니다" }
    - t: 터미널 B
      d: CPU 시간의 절반
      tone: orange
      children:
        - { t: "yes 한 개", d: "nice 10 · B의 몫을 전부 씁니다" }
```

먼저 그룹끼리 시간을 나눕니다. 그다음에야 그룹 안에서 각 작업의 nice 값을 따집니다. B 안에는 양보할 상대가 없습니다. 앞에서 한 터미널에 두 명령을 넣은 이유입니다.

## 이미 백업이 돌고 있다면

압축을 중단할 필요는 없습니다. `ps`에서 압축 프로세스의 번호를 찾아 `renice 10 -p 번호`로 바꿉니다. 리눅스의 `renice`는 이렇게 쓰면 10을 더하지 않고 값을 10으로 맞춥니다.

리눅스에서는 스레드마다 nice 값이 따로 있습니다. 위 명령으로는 첫 번째 스레드의 nice 값만 바뀝니다. 스레드 여러 개로 압축하는 프로그램이라면 `renice 10 -p $(ls /proc/번호/task)`로 모두 바꿉니다.

> [!WARNING]
> 자기 작업의 nice 값은 올릴 수 있어도 다시 내리려면 보통 root 권한이 필요합니다. 일반 사용자에게도 값을 내릴 수 있는 범위를 따로 허용한 경우는 예외입니다.

## 서비스끼리 CPU를 나눌 때는 무엇을 바꿀까

매번 systemd로 백업을 시작한다면 서비스 파일의 `[Service]`에 `Nice=10`을 적어 둡니다. systemd가 설정을 다시 읽고 나면 다음 백업부터 nice 값이 10입니다.

그런데 웹과 백업이 서로 다른 서비스라면 앞의 터미널 두 개처럼 그룹이 갈릴 수 있습니다. 리눅스에서 프로세스를 묶어 자원을 나누는 기능을 cgroup이라고 합니다. cgroup으로 CPU 시간을 나누면 그 그룹에 속한 프로세스에는 autogroup이 적용되지 않습니다.

cgroup v2에서 같은 상위 그룹에 속한 두 서비스라면 `CPUWeight=`로 가중치를 정합니다. 웹에 `CPUWeight=100`, 백업에 `CPUWeight=50`을 줬다고 해 봅니다. 둘이 한 CPU를 놓고 계속 경쟁하면 웹이 백업보다 두 배 오래 실행됩니다.

CPU가 남는데도 백업 때마다 웹이 느려지면 디스크를 기다리는 시간도 살펴봅니다. 디스크 읽기와 쓰기의 우선순위를 따로 조절하는 명령은 `ionice`입니다. 실제로 이 우선순위를 따르는지는 디스크 요청을 처리하는 스케줄러에 달려 있습니다.
