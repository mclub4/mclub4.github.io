---
title: "커널을 고치지 않고 커널 안을 들여다보는 법"
description: "ps로는 놓치기 쉬운 파일 삭제 요청을 eBPF로 추적하고 성공 여부를 확인합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "eBPF로 커널에서 unlink와 unlinkat의 시작과 끝을 추적하면 짧게 실행된 프로세스의 삭제 요청도 볼 수 있습니다."
  - "스레드 번호로 요청과 결과를 짝지으면 삭제에 성공한 요청(반환값 0)만 골라낼 수 있습니다."
  - "스레드 이름은 바꿀 수 있고 경로는 잘리거나 상대 경로일 수 있어 실행 기록과 대조해야 합니다."
tags: [eBPF, bpftrace, tracepoint, 시스템 콜, unlinkat]
needs: [everything-is-a-file]
next: [ebpf-hooks, cluster-ip, nic-rx-path]
sources:
  - { t: "eBPF 재단의 eBPF 동작 원리", u: "https://ebpf.io/what-is-ebpf/" }
  - { t: "bpftrace 0.27.1 표준 라이브러리 문서", u: "https://github.com/bpftrace/bpftrace/blob/v0.27.1/docs/stdlib.md" }
  - { t: "리눅스 매뉴얼의 스레드 이름 proc_pid_comm(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_comm.5.html" }
  - { t: "리눅스 매뉴얼의 unlink(2)와 unlinkat(2)", u: "https://man7.org/linux/man-pages/man2/unlink.2.html" }
  - { t: "libbpf-bootstrap의 파일 삭제 추적 예제", u: "https://github.com/libbpf/libbpf-bootstrap/blob/0938e0f8b81b6c1d083b1f2dc217f23c4617d3dc/README.md#fentry" }
---

밤마다 보고서 파일이 사라집니다. 오늘은 폴더를 열어 놓고 기다리다가 파일이 사라지는 순간을 봤습니다. 곧바로 실행 중인 프로그램 목록을 열었는데, 파일을 지울 만한 프로그램은 보이지 않습니다.

## 파일을 지우기 전과 후에 한 번씩 보면 어떨까

실행 중인 프로그램을 프로세스라고 합니다. `ps`로 프로세스 번호(PID)와 이름을 확인할 수 있습니다. 리눅스 시험 서버의 첫 번째 터미널에서 빈 폴더를 만듭니다. 그 안에 보고서 파일을 하나 만들고 지워 봅니다.

```console
$ work=$(mktemp -d /tmp/ebpf.XXXXXXXXXX)
$ cd "$work"
$ touch report.csv
$ LC_ALL=C sh -c 'ps -p $$ -o pid,comm; exec /usr/bin/rm -v report.csv'
    PID COMMAND
      5 sh
removed 'report.csv'
$ ps -p 5 -o pid,comm
    PID COMMAND
```

`$$`는 셸 자신의 프로세스 번호입니다. 출력의 PID는 예시로 바꿨습니다. 마지막 명령의 `5` 대신 앞에서 나온 번호를 넣습니다.

첫 번째 `ps`에는 셸인 `sh`가 보입니다. 이어서 `exec`로 셸 자리에 `rm`을 실행합니다. 프로세스 번호는 그대로입니다. `removed`까지 찍혔는데 두 번째 `ps`에는 제목 줄만 남았습니다. **두 번 조회하는 사이에 `rm`이 실행되고 끝났습니다.**

## 프로세스 번호를 몰라도 볼 수 있습니다

리눅스에서 파일을 관리하는 일은 커널이 맡습니다. 프로그램이 커널에 파일 삭제 같은 일을 요청하는 방법을 시스템 콜이라고 합니다. 의심 가는 프로세스가 있으면 `strace`를 붙여 어떤 시스템 콜을 쓰는지 볼 수 있습니다.

지금은 어느 프로세스를 봐야 할지 모릅니다. 대신 요청을 받는 커널 쪽에서 기다려 봅니다. 커널에는 시스템 콜의 시작과 끝처럼 추적을 위해 미리 표시해 둔 지점이 있습니다. 이런 지점을 **tracepoint**라고 합니다.

eBPF를 쓰면 여기에 작은 프로그램을 붙일 수 있습니다. 어느 프로세스든 이 지점을 지날 때마다 커널이 그 프로그램을 실행합니다. 커널 소스를 고치거나 추적용 커널 모듈을 따로 만들 필요가 없습니다.

앞의 예에서 셸은 `execve`로 실행할 프로그램을 바꿉니다. 이어서 GNU `rm`은 `unlinkat`으로 파일 삭제를 요청합니다. 두 시스템 콜에 들어가는 순간의 이름을 보세요.

```timeline
title: PID 5가 보고서를 지우기까지
events:
  - at: 첫 번째 ps
    t: sh
    d: 셸이 자기 번호를 확인합니다
  - at: execve 진입
    t: sh
    d: 실행을 요청한 파일은 /usr/bin/rm
    tone: blue
  - at: unlinkat 진입
    t: rm
    d: 삭제를 요청한 파일은 report.csv
    tone: orange
  - at: 두 번째 ps
    t: 조회 결과 없음
    d: 프로세스가 끝났습니다
```

`bpftrace`는 짧은 추적 코드를 eBPF 프로그램으로 만들어 커널에 붙여 주는 도구입니다. 여기서는 bpftrace 0.27.1이 설치된 서버를 씁니다. [0.25부터는](https://github.com/bpftrace/bpftrace/blob/v0.27.1/docs/migration_guide.md#args-in-tracepoints-now-requires-btf) tracepoint의 인자(`args`)를 읽으려면 커널에 형식 정보(BTF)가 있어야 하므로 `/sys/kernel/btf/vmlinux`가 있는지 먼저 봅니다. 같은 서버의 두 번째 터미널에서 `execve` 요청을 추적합니다.

```bash
sudo bpftrace -e 't:syscalls:sys_enter_execve {
  print((pid, comm, str(args.filename)));
}'
```

`t`는 tracepoint의 줄임말입니다. `sys_enter_execve`는 커널이 실행 요청을 막 받은 시점입니다. 이때 프로세스 번호와 요청한 쪽의 이름(`comm`), 실행할 파일 경로를 차례로 찍습니다.

추적을 켜 두고 첫 번째 터미널에서 앞의 `touch`와 `sh` 명령을 다시 실행합니다. 두 번째 터미널에서 `/usr/bin/rm`을 요청한 쪽의 이름을 봅니다. 이때는 아직 `sh`입니다. 실행 권한이 없어도 요청은 들어오므로 이 기록만으로는 실행에 성공했는지 모릅니다.

## 삭제에 성공했는지는 어디서 볼까

`rm`을 한 번도 실행하지 않고 파일을 지울 수도 있습니다. 가령 파이썬 프로그램에서 `os.unlink()`를 부르면 됩니다. 그래서 파일을 지울 때 쓰는 시스템 콜인 `unlink`와 `unlinkat`을 봅니다.

시스템 콜에 들어갈 때는 프로그램이 넘긴 경로를 봅니다. 나올 때는 반환값으로 성공 여부를 확인합니다. 문제는 두 시점 사이에 다른 삭제 요청이 끼어들 수 있다는 점입니다.

한 프로세스 안에서도 여러 갈래로 일을 나눠서 할 수 있습니다. 각 갈래를 스레드라고 합니다. 프로세스 번호는 같아도 스레드 번호(`tid`)는 다릅니다. 그래서 스레드 번호별로 경로를 따로 적어 둡니다. eBPF 프로그램이 이렇게 값을 저장하고 다시 꺼내 쓰는 자료 구조를 `map`이라고 합니다.

```seq
title: 나중에 들어온 요청이 먼저 끝나도 됩니다
actors: [스레드 A, map, 스레드 B]
msgs:
  - { from: 스레드 A, to: map, t: A에 report.csv 저장, tone: blue }
  - { from: 스레드 B, to: map, t: B에 old.csv 저장, tone: orange }
  - { from: 스레드 B, to: map, t: B 기록만 지움, d: 삭제 실패, tone: red }
  - { note: A의 경로는 남아 있습니다, at: map }
  - { from: map, to: 스레드 A, t: report.csv, d: 삭제 성공으로 출력, tone: green }
  - { from: 스레드 A, to: map, t: A 기록도 지움, dash: true }
```

두 번째 터미널에서 `Ctrl+C`로 앞의 추적을 끝냅니다. 같은 터미널에서 커널이 제공하는 추적 지점과 인자를 확인합니다.

```bash
sudo bpftrace -lv 'tracepoint:syscalls:sys_*_unlink*'
```

`unlink*`는 `unlink`와 `unlinkat`을 함께 고릅니다. 목록에서 진입 지점(`sys_enter`)에 `pathname`이 있는지 봅니다. 반환 지점(`sys_exit`)에는 `ret`이 있어야 합니다. 두 번째 터미널에서 다음 명령으로 추적을 시작합니다.

```bash
sudo bpftrace -e '
t:syscalls:sys_enter_unlink* {
  @path[tid] = str(args.pathname);
}
t:syscalls:sys_exit_unlink*
/has_key(@path, tid)/ {
  if (args.ret == 0) {
    printf("%s %s pid = %d, filename = %s, ret = %d\n",
           strftime("%H:%M:%S", nsecs), comm, pid, @path[tid], args.ret);
  }
  delete(@path, tid);
}
END { clear(@path); }'
```

`@path`가 방금 본 map입니다. 들어올 때 `str()`로 요청에 적힌 경로를 읽어 둡니다. 나갈 때는 bpftrace [0.22.0에서 추가된](https://github.com/bpftrace/bpftrace/blob/v0.27.1/CHANGELOG.md) `has_key`로 그 스레드의 기록을 찾습니다. 추적을 켜기 전에 들어온 요청은 이렇게 건너뜁니다.

`args.ret`이 0이면 해당 폴더에서 파일 이름을 지우는 데 성공했습니다. 이때만 반환 시각과 스레드 이름, PID, 경로, 반환값을 찍습니다. 실패해도 `delete`로 map에서 이번 기록을 지웁니다. `Ctrl+C`로 추적을 끝내면 `END`에서 남은 기록을 비웁니다.

추적이 시작되면 첫 번째 터미널의 같은 임시 폴더에서 다시 파일을 지웁니다.

```console
$ touch report.csv
$ LC_ALL=C sh -c 'ps -p $$ -o pid,comm; exec /usr/bin/rm -v report.csv'
    PID COMMAND
     12 sh
removed 'report.csv'
```

PID는 예시로 바꿨습니다. 두 번째 터미널에서 방금 `ps`에 나온 PID를 찾습니다. 같은 줄에 `rm`과 `report.csv`, `ret = 0`이 보이면 `ps`가 놓친 삭제 요청을 잡은 겁니다.

다른 예제에서는 커널 함수 `do_unlinkat`이 끝날 때 같은 항목을 기록합니다. 아래는 libbpf-bootstrap 공식 문서에 나온 출력의 일부입니다.

```text
rm-9290 ... fexit: pid = 9290, filename = test_file, ret = 0
```

이 예에서 PID 9290이 지운 이름은 `test_file`입니다. 스레드 이름은 `rm`입니다. 다만 **`comm`만으로 실행 파일을 확정할 수는 없습니다**. 스레드가 이름을 바꿀 수 있고, 이름이 15바이트를 넘으면 뒷부분이 잘립니다. 실행 기록에서 삭제 시각과 PID가 일치하는 항목을 찾습니다. 그때 어떤 예약 작업이 돌았는지도 로그에서 확인합니다.

## 어느 폴더의 보고서일까

`report.csv`는 상대 경로라서 어느 폴더가 기준인지 알아야 합니다. `unlink`는 현재 작업 폴더를 기준으로 상대 경로를 풉니다. `unlinkat`도 첫 인자가 `AT_FDCWD`이면 현재 작업 폴더를 씁니다. 폴더를 열어 얻은 파일 디스크립터를 넘기면 그 폴더가 기준입니다. 위 코드는 `unlinkat`의 첫 인자를 기록하지 않습니다. 그래서 작업 폴더를 알아도 어느 보고서였는지 단정할 수 없습니다.

경로가 길면 파일 이름이 아예 안 보일 수도 있습니다. `str()`이 읽는 최대 크기는 [`max_strlen` 설정](https://github.com/bpftrace/bpftrace/blob/v0.27.1/docs/language.md#max_strlen)이 정하고, 여기에는 문자열의 끝을 표시하는 널 바이트도 포함됩니다. [CHANGELOG](https://github.com/bpftrace/bpftrace/blob/v0.27.1/CHANGELOG.md)에 따르면 기본값은 0.23.0에서 64바이트에서 1,024바이트로 늘었습니다. 그래서 0.27.1에서는 아래 예시의 경로가 잘리지 않고, 0.22 이하에서는 63바이트에서 잘립니다. 서버의 첫 번째 터미널에서 `printf`로 같은 경로를 두 번 출력해 봅니다. 처음에는 최대 63바이트까지, 다음에는 최대 127바이트까지 출력합니다.

```console
$ part=reports/reports/reports/reports
$ file="$part/$part/report.csv"
$ printf '%.63s\n%.127s\n' "$file" "$file"
reports/reports/reports/reports/reports/reports/reports/reports
reports/reports/reports/reports/reports/reports/reports/reports/report.csv
```

첫 줄은 0.22 이하의 기본값으로 읽었을 때의 모양이고 폴더 이름만 남습니다. 삭제 추적을 켜 둔 채 첫 번째 터미널의 임시 폴더에서 이 경로로 파일을 만들고 지웁니다.

```bash
mkdir -p "$part/$part" && touch "$file" && /usr/bin/rm "$file"
```

두 번째 터미널에서 `filename`이 어디까지 찍혔는지 봅니다. 0.27.1에서는 위의 두 번째 줄처럼 `report.csv`까지 나옵니다. 0.22 이하에서는 첫 줄처럼 폴더 이름만 나옵니다. 이때는 `Ctrl+C`를 누르고 `sudo`와 `bpftrace` 사이에 `BPFTRACE_MAX_STRLEN=128`을 넣어 추적을 다시 시작합니다. 이 이름은 0.20부터 쓰고, 0.19 이하에서는 `BPFTRACE_STRLEN=128`을 넣습니다. 첫 번째 터미널에서 `mkdir`로 시작하는 줄을 한 번 더 실행하면 127바이트까지 읽어 `report.csv`까지 들어갑니다. 0.27.1에서도 1,023바이트를 넘는 경로는 같은 방법으로 크기를 늘려야 끝까지 보입니다.

파일은 사라졌는데 찍힌 줄이 없을 수도 있습니다. `rename`으로 기존 파일을 덮어쓰면 삭제 요청이 따로 들어오지 않습니다. 비동기 입출력 인터페이스인 `io_uring`으로 파일을 지워도 두 시스템 콜의 추적 지점을 거치지 않습니다.

## 커널 안에서 무한 반복에 빠지면 어쩔까

커널은 프로그램을 받아들일 때 검증기(verifier)로 먼저 검사합니다. 반복이 끝난다고 확인할 수 없거나 허용된 메모리 범위를 벗어날 수 있으면 거절합니다. JIT 컴파일러를 켠 커널에서는 검사를 통과한 eBPF 명령을 그 CPU가 실행할 기계어로 바꿉니다.

검사를 통과해도 실행 시간은 듭니다. 삭제 요청이 많으면 매번 경로를 복사하고 출력하는 일도 부담입니다.

커널 밖에서 일반 프로그램이 도는 곳을 사용자 공간이라고 합니다. 사용자 공간의 프로그램도 map을 읽을 수 있습니다. 횟수만 궁금하다면 커널에서 세고 나중에 bpftrace로 합계를 한 번에 읽어 옵니다. 서버의 두 번째 터미널에서 앞의 추적을 `Ctrl+C`로 끝내고 실행합니다.

```bash
sudo bpftrace -e 't:syscalls:sys_enter_unlink* { @[comm] = count(); }'
```

이번에는 `Ctrl+C`를 누르면 스레드 이름별로 모은 횟수가 나옵니다. 이름이 같으면 한데 묶입니다. 요청이 들어올 때 세므로 실패한 요청도 포함합니다.

실습이 끝나면 첫 번째 터미널에서 `cd / && rm -r -- "$work"`로 임시 폴더와 그 안에 만든 `reports` 폴더를 지웁니다.

> [!WARNING]
> 앞의 tracepoint로는 삭제 요청을 관찰할 수만 있습니다. 삭제를 막으려면 커널이 보안 정책을 검사하는 지점에서 요청을 거부해야 합니다. BPF LSM을 켠 커널에서는 이 지점에 eBPF 프로그램을 붙일 수 있습니다.
