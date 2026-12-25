---
title: "nice 값은 왜 낮을수록 셀까"
description: "백업이 웹 서버에 CPU를 얼마나 양보하는지 논리 CPU 하나에서 두 작업을 돌려 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "일반 작업은 nice 값이 낮을수록 CPU 시간을 나눌 때 가중치가 커져 덜 양보합니다."
  - "같은 그룹의 일반 스레드 둘이 한 CPU를 두고 계속 경쟁하면 nice 값이 한 단계 낮은 쪽이 약 1.25배 오래 실행됩니다."
  - "CPU 사용 시간에 따로 한도가 없으면 nice 값이 높은 백업도 혼자서 논리 CPU 하나를 다 쓸 수 있습니다."
tags: [nice, renice, CPU, 스케줄러, CPUWeight]
needs: [load-average]
next: [red-black-tree, requests-limits, eevdf-scheduler]
sources:
  - { t: "Linux 매뉴얼: sched(7)의 nice와 autogroup", u: "https://man7.org/linux/man-pages/man7/sched.7.html" }
  - { t: "Linux 매뉴얼: setpriority(2)의 기본값과 권한", u: "https://man7.org/linux/man-pages/man2/setpriority.2.html" }
  - { t: "Linux 6.12 소스: sched_prio_to_weight 가중치 표", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/core.c#L10000-L10021" }
  - { t: "procps 매뉴얼: ps(1)의 NI와 %CPU", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "Linux 커널 문서: cgroup v2의 CPU 제어", u: "https://docs.kernel.org/admin-guide/cgroup-v2.html" }
---

밤마다 백업을 시작하면 웹 페이지가 늦게 뜹니다. 백업 파일을 압축하느라 웹 서버가 쓸 CPU가 모자랍니다. 백업은 조금 늦게 끝나도 됩니다. 누군가 페이지를 열 때만 백업이 웹 서버에 CPU를 양보하게 할 수 있을까요?

## 백업 쪽 숫자를 올립니다

리눅스에서는 프로그램을 시작할 때 `nice`로 CPU 우선순위를 조절합니다. 명령 뒤에 아무것도 안 쓰면 현재 nice 값을 보여 줍니다.

시험 서버의 Bash에서 시작값부터 확인합니다. 아래는 [nice(1)](https://man7.org/linux/man-pages/man1/nice.1.html)의 형식을 따른 예시입니다.

```console
$ nice
0
$ nice -n 10 nice
10
```

두 번째 명령에서 `nice -n 10`은 지금 값에 10을 더합니다. 뒤의 `nice`가 바뀐 값을 출력합니다. 리눅스의 기본값은 0이고 범위는 -20부터 19까지입니다. 15에서 시작하면 10을 더해도 상한인 19가 나옵니다.

영어로 nice는 친절하다는 뜻입니다. 숫자가 클수록 **다른 작업에 더 많이 양보합니다**. 그래서 우선순위를 높이려면 반대로 숫자를 낮춥니다.

이번에는 뒤의 `nice` 자리에 압축 프로그램을 넣습니다. `noclobber`를 켜면 `>`로 기존 일반 파일을 덮어쓸 수 없습니다. 시험 서버의 Bash에서 빈 폴더를 만들고 그 안에서 예제 파일을 압축합니다.

```bash
(
  work=$(mktemp -d) || exit 1
  cd "$work" || exit 1
  set -o noclobber
  printf 'example\n' > sample.txt || exit 1
  nice -n 10 gzip -c sample.txt > sample.txt.gz || exit 1
  gzip -t sample.txt.gz || exit 1
  cd / && rm -r -- "$work"
)
```

`gzip -t`는 압축 파일을 검사합니다. 이상이 없으면 아무것도 출력하지 않습니다. 검사를 통과하면 마지막 줄이 작업 폴더를 지웁니다.

## 같은 CPU에서 둘을 돌려 봅니다

웹 서버와 백업이 서로 다른 CPU에서 돌면 누가 얼마나 양보했는지 알기 어렵습니다. 그래서 `taskset -c 0`으로 두 작업을 논리 CPU 0번에서만 돌립니다.

시험 서버의 Bash에서 셸이 쓸 수 있는 CPU 번호를 확인합니다. `$$`는 셸의 프로세스 번호입니다. 아래는 [proc_pid_status(5)](https://man7.org/linux/man-pages/man5/proc_pid_status.5.html)에 나온 예시입니다.

```console
$ grep '^Cpus_allowed_list:' /proc/$$/status
Cpus_allowed_list:      0
```

목록에 0이 없으면 목록에서 번호 하나를 골라 아래 `-c` 뒤에 똑같이 씁니다. CPU 시간에 따로 한도가 없고 다른 작업이 거의 없는 시험 서버를 씁니다.

웹 서버와 백업 대신 `yes`를 두 번 띄웁니다. `yes`는 멈출 때까지 y를 계속 찍어서 쉴 틈 없이 CPU를 씁니다. 출력은 `/dev/null`로 버립니다.

명령 끝에 `&`를 붙이면 작업이 끝나길 기다리지 않고 다음 명령으로 넘어갑니다. `$!`에는 방금 이렇게 띄운 프로세스의 번호가 들어 있습니다. 괄호 안의 명령이 끝나면 `trap`에 적어 둔 대로 둘 다 멈춥니다.

시험 서버의 같은 Bash 창에서 두 작업을 띄웁니다. 아래는 시작값이 0일 때 `ps(1)`의 형식을 따른 출력 예시입니다.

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

`NI`가 nice 값이고 `%CPU`는 시작할 때부터 지금까지의 평균 CPU 사용률입니다. 이 예시에서는 nice 값이 0인 쪽이 10인 쪽보다 9배 넘게 CPU를 썼습니다.

이번에는 시험 서버의 같은 Bash 창에서 두 번째 작업만 새로 띄웁니다. 아래도 시작값이 0일 때의 `ps(1)` 출력 예시입니다.

```console
$ ( taskset -c 0 nice -n 10 yes >/dev/null & b=$!
    trap "kill $b" EXIT
    sleep 10
    ps -o ni,pcpu,comm -p "$b" )
 NI %CPU COMMAND
 10 99.5 yes
```

혼자서는 논리 CPU 하나를 거의 다 썼습니다. **nice 값은 CPU 사용률의 상한을 정하지 않습니다.** 웹 서버가 다음 요청을 기다리는 동안에는 백업이 이렇게 빈 시간을 씁니다.

## 10을 더했는데 왜 9배나 차이 날까

커널은 nice 값마다 CPU 시간을 나눌 때 쓸 숫자를 정해 뒀습니다. 이 숫자를 가중치라고 합니다. 같은 그룹의 일반 스레드 둘이 한 CPU를 두고 계속 경쟁하면 가중치에 비례해 시간을 나눠 갖습니다. 앞의 `yes`는 스레드가 하나씩입니다.

nice 값이 0, 1, 2로 올라가면 가중치는 1024, 820, 655로 줄어듭니다. 1024를 820으로 나눠도, 820을 655로 나눠도 약 1.25입니다. 한 단계마다 이 차이가 쌓입니다.

10까지 가면 가중치가 110입니다. 두 작업의 CPU 시간은 1024 ÷ 110으로 약 9.3배 차이가 납니다. 백업 몫은 110 ÷ (1024 + 110) × 100으로 약 9.7%입니다. 앞의 예시에서 본 9.5%와 가깝습니다.

시작값이 다르면 아래에 `ps`에서 확인한 두 작업의 `NI`를 넣습니다. 예를 들어 15와 19의 가중치는 각각 36과 15입니다. 이때 백업 몫은 15 ÷ (36 + 15) × 100으로 약 29.4%입니다.

```widget
title: 두 작업의 nice 값을 바꿔 보세요
desc: 같은 그룹의 일반 스레드 둘만 한 CPU를 두고 계속 경쟁할 때의 예상 몫입니다.
foot: 별도 CPU 시간 한도는 없습니다.
name: nice
```

리눅스 6.6부터 [다음 작업을 고르는 방식](/posts/red-black-tree/)이 CFS에서 EEVDF로 바뀌기 시작했습니다. 가중치 표는 그대로입니다. [6.12의 EEVDF](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L1012-L1023)도 가중치에 비례해 CPU 시간을 나눕니다.

## 터미널이 다르면 왜 반반씩 쓰기도 할까

리눅스의 autogroup 기능은 같은 세션에서 시작한 작업들을 한 그룹으로 묶습니다. 터미널마다 세션이 다르고 이 기능이 적용되면 커널은 먼저 그룹별로 CPU 시간을 나눕니다.

```tree
title: 두 터미널에 서로 다른 autogroup이 적용될 때
desc: 가중치가 같은 두 그룹만 한 CPU를 두고 계속 경쟁합니다. CPU 시간 한도는 없습니다.
root:
  t: CPU 한 개
  children:
    - t: 터미널 A
      d: CPU 시간의 약 절반
      tone: blue
      children:
        - { t: "yes 한 개", d: "nice 0 · A의 몫을 전부 씁니다" }
    - t: 터미널 B
      d: CPU 시간의 약 절반
      tone: orange
      children:
        - { t: "yes 한 개", d: "nice 10 · B의 몫을 전부 씁니다" }
```

각 작업의 nice 값은 그룹 안에서 시간을 나눌 때 쓰입니다. B 안에는 양보할 상대가 없습니다. 앞에서 한 터미널에 두 명령을 넣은 이유입니다.

리눅스에서 프로세스를 묶어 자원을 관리하는 단위를 cgroup이라고 합니다. [`sched(7)`](https://man7.org/linux/man-pages/man7/sched.7.html)에 따르면 cpu 컨트롤러가 켜진 cgroup 가운데 루트가 아닌 곳에 들어간 작업에는 autogroup이 적용되지 않습니다.

cgroup v2를 쓰는 시험 서버에서 Bash 창을 두 개 엽니다. 각 창에서 다음 명령을 실행합니다. 한쪽 창의 출력 예시는 `sched(7)`과 커널 문서, systemd 문서의 형식에 맞췄습니다.

```console
$ pid=$$
$ cat /proc/sys/kernel/sched_autogroup_enabled
1
$ cat /proc/$pid/autogroup
/autogroup-87 nice 0
$ cat /proc/$pid/cgroup
0::/user.slice/user-1000.slice/session-3.scope
```

첫 값이 1이면 기능이 켜져 있습니다. 0이면 그룹 번호가 보여도 커널은 autogroup을 쓰지 않습니다. 두 번째 출력에서 `/autogroup-87`은 그룹 이름이고 `nice 0`은 그룹의 nice 값입니다. 그림에서는 두 창의 그룹 이름이 다르고 그룹의 nice 값은 같습니다. 실행 중인 작업을 확인할 때는 `pid`에 셸 대신 그 작업의 프로세스 번호를 넣습니다.

마지막 줄은 셸이 속한 cgroup v2의 경로입니다. systemd는 [로그인 세션마다](https://man7.org/linux/man-pages/man8/systemd-logind.service.8.html) 이런 cgroup을 만듭니다. `/sys/fs/cgroup` 아래에서 마지막 줄에 나온 경로를 찾습니다. 해당 폴더부터 상위 폴더로 올라가며 `cpu.weight` 파일이 있는지 확인합니다. 하나라도 있으면 cgroup의 CPU 제어가 우선합니다.

systemd가 cgroup v2로 서비스에 CPU 시간을 나눠 줄 때는 [CPUWeight=](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html) 설정을 봅니다. 같은 상위 cgroup 바로 아래에서 웹과 백업의 가중치가 각각 100과 50이라고 해 봅니다. 별도 한도 없이 둘만 한 CPU를 두고 계속 경쟁하면 웹이 약 두 배 오래 실행됩니다.

## 이미 백업이 돌고 있다면

압축을 중단할 필요는 없습니다. 실행 중인 작업은 [renice](https://man7.org/linux/man-pages/man1/renice.1.html)로 조절합니다. `renice 10 -p` 뒤에 프로세스 번호를 주면 nice 값을 10으로 맞춥니다.

시작값이 0인 시험 서버의 Bash에서 압축 작업 대신 `sleep`으로 확인합니다. 아래는 `ps(1)`의 형식을 따른 예시입니다.

```console
$ ( sleep 60 & pid=$!
    trap 'kill "$pid"' EXIT
    sleep 1
    ps -o ni,comm -p "$pid"
    renice 10 -p "$pid" >/dev/null
    ps -o ni,comm -p "$pid" )
 NI COMMAND
  0 sleep
 NI COMMAND
 10 sleep
```

`NI`가 0에서 10으로 바뀌었습니다. [리눅스에서는 스레드마다 nice 값이 따로 있습니다](https://man7.org/linux/man-pages/man2/setpriority.2.html#NOTES). 압축에 여러 스레드를 쓴다면 `renice`에 프로세스 번호를 줘도 주 스레드의 값만 바뀝니다. 앞의 예처럼 번호가 `$pid`에 있다면 [`/proc/$pid/task`](https://man7.org/linux/man-pages/man5/proc_pid_task.5.html)의 스레드 번호를 모두 넘겨 `renice 10 -p $(ls /proc/"$pid"/task)`로 바꿉니다.

> [!WARNING]
> 자기 작업의 nice 값은 올릴 수 있어도 다시 내리려면 보통 root 권한이 필요합니다. 일반 사용자에게도 값을 내릴 수 있는 범위를 따로 허용한 경우는 예외입니다.
