---
title: "커널을 고치지 않고 커널 안을 들여다보는 법"
description: "ps로는 놓치기 쉬운 짧은 프로세스가 어떤 파일을 지웠는지 eBPF로 추적합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "eBPF로 커널 안에 작은 프로그램을 붙여 두면 파일 삭제 요청이 들어올 때마다 누가 요청했는지 기록할 수 있습니다."
  - "삭제 요청과 그 결과는 스레드 번호로 짝을 맞춥니다. unlink와 unlinkat의 반환값이 0이면 삭제에 성공한 겁니다."
tags: [eBPF, bpftrace, tracepoint, 시스템 콜, unlinkat]
needs: [everything-is-a-file]
next: [ebpf-hooks, cluster-ip, nic-rx-path]
sources:
  - { t: "eBPF 재단의 eBPF 동작 원리", u: "https://ebpf.io/what-is-ebpf/" }
  - { t: "bpftrace 0.22 매뉴얼", u: "https://bpftrace.org/docs/0.22" }
  - { t: "POSIX 매뉴얼의 unlink와 unlinkat", u: "https://man7.org/linux/man-pages/man3/unlink.3p.html" }
  - { t: "리눅스 커널 소스의 BPF 추적 권한", u: "https://github.com/torvalds/linux/blob/master/include/uapi/linux/capability.h" }
  - { t: "Synacktiv의 LinkPro 루트킷 침해 사고 분석", u: "https://www.synacktiv.com/en/publications/linkpro-ebpf-rootkit-analysis.html" }
---

밤마다 보고서 파일이 사라집니다. 오늘은 폴더를 열어 놓고 기다리다가 파일이 사라지는 순간을 봤습니다. 곧바로 실행 중인 프로그램 목록을 열었는데, 파일을 지울 만한 프로그램은 보이지 않습니다.

## 파일을 지우기 전과 후에 한 번씩 보면 어떨까

빈 임시 폴더에서 파일을 하나 만들고 지워 봅니다. 실행 중인 프로그램을 프로세스라고 합니다. `ps`로 프로세스 번호(PID)와 이름을 확인할 수 있습니다.

```console
$ touch report.csv
$ sh -c 'ps -p $$ -o pid,comm; exec /usr/bin/rm -v report.csv'
    PID COMMAND
      4 sh
removed 'report.csv'
$ ps -p 4 -o pid,comm
    PID COMMAND
```

`$$`는 셸 자신의 프로세스 번호입니다. 여기서는 4가 나왔습니다. 따라 할 때는 마지막 명령의 4 자리에 앞에서 나온 번호를 넣습니다.

첫 번째 `ps`에는 셸인 `sh`가 보입니다. 이어서 `exec`로 셸 자리에 `rm`을 실행합니다. 프로세스 번호는 그대로입니다. `removed`까지 찍혔는데 두 번째 `ps`에는 제목 줄만 남았습니다. **두 번 조회하는 사이에 `rm`이 실행되고 끝났습니다.**

## 프로세스 번호를 몰라도 볼 수 있습니다

리눅스에서 파일을 관리하는 일은 커널이 맡습니다. 프로그램이 커널에 파일 삭제 같은 일을 요청하는 방법을 시스템 콜이라고 합니다. 의심 가는 프로세스가 있으면 `strace`를 붙여 어떤 시스템 콜을 쓰는지 볼 수 있습니다.

지금은 어느 프로세스를 봐야 할지 모릅니다. 대신 요청을 받는 커널 쪽에서 기다려 봅니다. 커널에는 시스템 콜의 시작과 끝처럼 추적을 위해 미리 표시해 둔 지점이 있습니다. 이런 지점을 **tracepoint**라고 합니다.

eBPF를 쓰면 여기에 작은 프로그램을 붙일 수 있습니다. 어느 프로세스든 이 지점을 지날 때마다 커널이 그 프로그램을 실행합니다. 커널 소스를 고치거나 추적용 커널 모듈을 따로 만들 필요가 없습니다.

앞의 예에서 셸은 `execve`로 실행할 프로그램을 바꿉니다. 이어서 GNU `rm`은 `unlinkat`으로 파일을 지웁니다. 두 시스템 콜에 들어가는 순간의 이름을 보세요.

```timeline
title: PID 4가 보고서를 지우기까지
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

`bpftrace`는 짧은 추적 코드를 eBPF 프로그램으로 만들어 커널에 붙여 주는 도구입니다. 다음 한 줄로 `execve` 요청을 볼 수 있습니다.

```bash
sudo bpftrace -e 't:syscalls:sys_enter_execve { print((pid, comm, str(args.filename))); }'
```

`t`는 tracepoint의 줄임말입니다. `sys_enter_execve`는 커널이 실행 요청을 막 받은 시점입니다. 이때 프로세스 번호와 요청한 쪽의 이름(`comm`), 실행할 파일 경로를 차례로 찍습니다.

이 명령을 켜 두고 다른 터미널에서 앞의 실험을 반복해 봅니다. `/usr/bin/rm`을 요청한 쪽의 이름은 아직 `sh`입니다. 이때는 `rm`이 실제로 실행될지조차 모릅니다. 그 파일에 실행 권한이 없어도 요청은 들어오니까요.

## 삭제에 성공했는지는 어디서 볼까

`rm`을 한 번도 실행하지 않고 파일을 지울 수도 있습니다. 가령 파이썬 프로그램에서 `os.unlink()`를 부르면 됩니다. 그래서 파일을 지울 때 쓰는 시스템 콜인 `unlink`와 `unlinkat`을 봅니다.

시스템 콜에 들어갈 때는 지울 파일의 경로를 알 수 있습니다. 나올 때는 성공했는지 알 수 있습니다. 문제는 두 시점 사이에 다른 삭제 요청이 끼어들 수 있다는 점입니다.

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

앞의 추적을 `Ctrl+C`로 끝내고 이번에는 아래 명령을 실행합니다. bpftrace 0.22 문법으로 썼습니다. `has_key` 함수는 bpftrace 0.22부터 쓸 수 있습니다. Ubuntu 24.04에 포함된 bpftrace 0.20에서는 이 함수를 쓰면 오류가 납니다. `unlink*`에서 `*`는 뒤에 어떤 글자가 와도 된다는 뜻입니다. `unlink`와 `unlinkat`을 한꺼번에 고릅니다.

```bash
sudo bpftrace -e '
t:syscalls:sys_enter_unlink* {
  @path[tid] = str(args.pathname);
}
t:syscalls:sys_exit_unlink*
/has_key(@path, tid)/ {
  if (args.ret == 0) {
    printf("%s %d %s %s\n", strftime("%H:%M:%S", nsecs), pid, comm, @path[tid]);
  }
  delete(@path, tid);
}
END { clear(@path); }'
```

`@path`가 방금 본 map입니다. 들어올 때 `str()`로 경로를 읽어 둡니다. 나갈 때는 `has_key`로 그 스레드가 저장한 경로가 있는지 확인합니다. 추적을 켜기 전에 들어온 요청은 이렇게 건너뜁니다.

**`args.ret`이 0이면 삭제에 성공했습니다.** 이때만 삭제 시각과 프로세스 번호, 스레드 이름, 경로를 찍습니다. 실패해도 `delete`로 map에서 이번 기록을 지웁니다. `Ctrl+C`로 추적을 끝내면 `END`에서 남은 기록을 비웁니다.

경로가 `report.csv`인 줄에서 `rm`을 찾았다면 파일을 직접 지운 프로그램을 알아낸 겁니다. 이제 맨 앞에 찍힌 시각에 어떤 예약 작업이 돌았는지 로그에서 찾아봅니다.

파일은 사라졌는데 찍힌 줄이 없을 수도 있습니다. `mv`로 다른 파일을 옮겨 기존 파일을 덮어쓰면 삭제 요청이 따로 들어오지 않습니다. `unlink`나 `unlinkat` 대신 `io_uring`으로 파일을 지워도 이 명령에는 기록이 남지 않습니다.

다만 파일 이름만으로는 어느 폴더에 있던 보고서인지 알 수 없습니다. `unlink`는 현재 작업 폴더를 기준으로 상대 경로를 풉니다. `unlinkat`은 프로그램이 따로 열어 둔 폴더를 기준으로 삼을 수도 있습니다. 같은 이름의 파일이 여럿이라면 예약 작업이 어느 폴더에서 실행됐는지도 확인합니다.

## 커널 안에서 무한 반복에 빠지면 어쩔까

커널은 프로그램을 받아들일 때 검증기(verifier)로 먼저 검사합니다. 반복이 끝난다고 확인할 수 없거나 허용된 메모리 범위를 벗어날 수 있으면 거절합니다. JIT 컴파일러를 켠 커널에서는 검사를 통과한 eBPF 명령을 그 CPU가 실행할 기계어로 바꿉니다.

검사를 통과해도 실행 시간은 듭니다. 삭제 요청이 많으면 매번 경로를 복사해서 출력하는 일도 부담입니다. 어느 프로그램이 삭제를 많이 시도하는지만 궁금하다면 어떻게 할까요?

커널 밖에서 일반 프로그램이 도는 곳을 사용자 공간이라고 합니다. 사용자 공간의 프로그램도 map을 읽고 쓸 수 있습니다. 그래서 커널에서 횟수만 세고 나중에 bpftrace로 합계를 한 번에 읽어 올 수 있습니다.

```bash
sudo bpftrace -e 't:syscalls:sys_enter_unlink* { @[comm] = count(); }'
```

이번에는 `Ctrl+C`를 누르면 스레드 이름별로 모은 횟수가 나옵니다. 요청이 들어올 때 세므로 실패한 요청도 포함합니다.

## 파일을 지우지 못하게 막을 수도 있을까

앞에서 본 tracepoint는 삭제 요청을 관찰하는 자리입니다. 커널 안의 특정 함수가 불리는 순간을 보고 싶으면 그 함수에 `kprobe`를 붙입니다. 삭제를 허용할지 결정하려면 커널이 보안 정책을 검사하는 자리인 LSM에 eBPF 프로그램을 붙일 수 있습니다.

예를 들어 Falco는 시스템 콜을 살펴 수상한 행동을 알립니다. Tetragon은 LSM에서 정책에 어긋나는 파일 접근을 막을 수도 있습니다.

네트워크에서는 랜카드 드라이버가 패킷을 받자마자 eBPF 프로그램을 실행할 수 있습니다. 이 지점을 XDP라고 합니다. Cilium은 여기서 패킷을 어느 서버로 보낼지 결정할 수 있습니다.

> [!WARNING]
> 리눅스 5.8에서 BPF 관리 권한(`CAP_BPF`)과 성능 감시 권한(`CAP_PERFMON`)이 생겼습니다. 위와 같은 추적 프로그램을 올리려면 두 권한이 모두 있거나 더 넓은 시스템 관리 권한(`CAP_SYS_ADMIN`)이 있어야 합니다. 검증기는 작성자의 의도까지 검사하지 않습니다. 침입 흔적을 숨기는 악성 프로그램인 LinkPro 루트킷도 eBPF로 파일 목록에서 자기 파일을 감췄습니다.
