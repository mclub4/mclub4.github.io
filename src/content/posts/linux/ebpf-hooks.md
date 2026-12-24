---
title: "파일을 세 개 열었는데 왜 하나만 찍힐까"
description: "설정 파일 세 개를 여는 프로그램에 uprobe, tracepoint, kprobe를 걸고 각 지점에서 어떤 요청이 보이는지 비교합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "이 예제에서 glibc의 `open()`에 건 uprobe는 세 요청 중 이 함수를 거치는 첫 요청만 기록합니다."
  - "glibc 2.26 이상에서 세 요청을 다 보려면 `openat`과 `openat2`의 진입 tracepoint를 함께 봅니다."
  - "리눅스 6.12에서는 커널 함수 `do_filp_open()`에 kprobe를 걸어도 이 세 요청을 볼 수 있습니다."
tags: [eBPF, bpftrace, kprobe, tracepoint, uprobe, openat]
needs: [ebpf]
next: [ebpf-verifier]
sources:
  - { t: "bpftrace 0.22 매뉴얼, 추적 지점과 인자 찾기", u: "https://bpftrace.org/docs/0.22" }
  - { t: "리눅스 매뉴얼, open과 openat을 호출할 때 glibc가 쓰는 시스템 콜", u: "https://man7.org/linux/man-pages/man2/open.2.html" }
  - { t: "리눅스 매뉴얼, openat2의 호출 방법과 반환값", u: "https://man7.org/linux/man-pages/man2/openat2.2.html" }
  - { t: "리눅스 6.12 소스, openat과 openat2가 do_filp_open을 부르는 과정", u: "https://raw.githubusercontent.com/torvalds/linux/v6.12/fs/open.c" }
  - { t: "리눅스 커널 문서, kprobe를 걸 수 있는 곳과 인라인 함수의 제약", u: "https://docs.kernel.org/trace/kprobes.html" }
---

프로그램이 시작할 때 설정 파일 세 개를 열어야 합니다. 파일을 여는 함수인 `open()`을 부를 때마다 파일 이름을 찍어 봅니다. 그런데 첫 번째 파일만 보입니다. 나머지 두 파일은 건너뛴 걸까요?

## 세 파일을 여는 방법이 다릅니다

리눅스 6.12와 glibc 2.26 이상을 쓰는 x86-64 시험 서버를 기준으로 합니다. glibc는 리눅스에서 많이 쓰는 C 라이브러리입니다. C 컴파일러(`cc`), glibc 개발 헤더와 리눅스 6.12의 사용자 공간용 헤더를 준비합니다.

커널은 자료형 정보(BTF)를 제공해야 합니다. `sudo`로 bpftrace 0.22를 실행할 수 있어야 합니다.

같은 서버에 터미널 두 개를 엽니다. 첫 번째 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d "$HOME/ebpf.XXXXXXXXXX") || exit 1
cd "$work" || exit 1
```

이 폴더에 아래 코드를 `reader.c`로 저장합니다. C를 몰라도 `a =`, `b =`, `c =`가 있는 세 줄만 보면 됩니다. 각 줄에서 서로 다른 함수를 호출합니다.

```c
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/openat2.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <unistd.h>

int main(void)
{
    struct open_how how = { .flags = O_RDONLY };
    const char *pa = "a.conf", *pb = "b.conf", *pc = "c.conf";
    access(pa, F_OK);
    access(pb, F_OK);
    access(pc, F_OK);

    int a = open(pa, O_RDONLY);
    int b = openat(AT_FDCWD, pb, O_RDONLY);
    long c = syscall(SYS_openat2, AT_FDCWD, pc, &how, sizeof how);

    printf("a.conf %d\nb.conf %d\nc.conf %ld\n", a, b, c);
}
```

첫 번째 터미널의 작업 폴더에서 컴파일하고 빈 설정 파일 세 개를 만듭니다. 아래는 open(2)의 번호 배정 규칙과 `reader.c`의 출력 형식을 따른 예시입니다.

```console
$ cc -o reader reader.c
$ touch a.conf b.conf c.conf
$ ./reader
a.conf 3
b.conf 4
c.conf 5
```

파일 이름 옆의 숫자를 보세요. 파일을 열면 프로그램은 그 파일을 가리키는 번호를 받습니다. 이 번호를 파일 디스크립터라고 합니다. 성공하면 0 이상의 번호가, 실패하면 `-1`이 나옵니다. 여기서는 **세 파일을 모두 열었습니다.**

커널은 비어 있는 가장 작은 번호부터 줍니다. 표준 입력·출력·오류만 0, 1, 2를 쓰고 있으면 세 파일은 차례로 3, 4, 5를 받습니다.

`a.conf`는 `open()`으로, `b.conf`는 `openat()`으로 엽니다. `c.conf`는 `syscall()`로 커널에 `openat2`라는 시스템 콜을 직접 요청합니다. `openat2`는 리눅스 5.6부터 쓸 수 있습니다. 세 파일 모두 현재 폴더에서 읽기 전용으로 엽니다.

`access()`에 `F_OK`를 주면 파일이 있는지 확인합니다. 여기서는 커널이 파일을 열기 전에 경로 문자열을 미리 읽게 하려고 넣었습니다.

## 커널에는 어떤 이름으로 요청이 들어올까

커널에는 `a.conf`와 `b.conf` 둘 다 `openat`으로 들어옵니다. glibc 2.26부터는 `open()`도 `openat` 시스템 콜을 씁니다. 일부 CPU 아키텍처에서는 그전부터 그랬습니다. 시스템 콜 이름만 봐서는 프로그램이 어느 함수를 불렀는지 알 수 없습니다.

eBPF 프로그램을 붙여 두는 지점을 훅(hook)이라고 합니다. 그림에서 색을 칠한 세 곳에 추적 코드를 걸어 봅니다. 위에서부터 프로그램이 부른 함수, 시스템 콜, 커널 내부 함수입니다.

```map
title: 세 번의 요청이 커널 함수 한 곳에 모입니다
desc: 리눅스 6.12와 glibc 2.26 이상에서 reader가 세 파일을 열 때
size: [12, 8]
nodes:
  - { id: a, x: 0, y: 0, w: 3.6, h: 1.8, t: a.conf, d: "open() · uprobe", tone: blue }
  - { id: b, x: 4.2, y: 0, w: 3.6, h: 1.8, t: b.conf, d: "openat()" }
  - { id: c, x: 8.4, y: 0, w: 3.6, h: 1.8, t: c.conf, d: "syscall()" }
  - { id: at, x: 2.1, y: 3, w: 3.6, h: 1.8, t: openat, d: tracepoint, tone: orange }
  - { id: at2, x: 8.4, y: 3, w: 3.6, h: 1.8, t: openat2, d: 시스템 콜 }
  - { id: f, x: 5.25, y: 6, w: 3.6, h: 1.8, t: do_filp_open, d: kprobe, tone: green }
edges:
  - { from: a, to: at }
  - { from: b, to: at }
  - { from: c, to: at2 }
  - { from: at, to: f }
  - { from: at2, to: f }
```

## 어디에 걸 수 있는지 먼저 찾습니다

시험 서버의 두 번째 터미널에서 `bpftrace -l`로 추적 지점을 찾습니다. 가운데 줄은 끝에 `*`를 붙여 `sys_enter_open`으로 시작하는 이벤트를 모두 찾습니다.

```bash
sudo bpftrace -l 'uprobe:libc:open'
sudo bpftrace -l 'tracepoint:syscalls:sys_enter_open*'
sudo bpftrace -l 'kprobe:do_filp_open'
```

첫 번째와 마지막 목록에서 각각 glibc의 `open`과 커널의 `do_filp_open`을 찾습니다. 가운데 목록에서는 `sys_enter_openat`과 `sys_enter_openat2`를 찾습니다. `sys_enter`는 시스템 콜에 들어가는 순간을 뜻합니다.

두 번째 터미널에서 `-v`를 붙여 그때 읽을 수 있는 값을 확인합니다. bpftrace 0.22 매뉴얼의 출력에서 `openat` 부분만 골랐습니다.

```console
$ sudo bpftrace -lv 'tracepoint:syscalls:sys_enter_openat'
tracepoint:syscalls:sys_enter_openat
    int __syscall_nr
    int dfd
    const char * filename
    int flags
    umode_t mode
```

여기서 찾을 이름은 `filename`입니다. 프로그램이 넘긴 경로가 들어 있는 메모리 주소입니다. `str(args.filename)`으로 그 주소에서 문자열을 읽습니다.

## 같은 프로세스를 세 곳에서 봅니다

`comm`은 요청한 스레드의 이름입니다. 이름이 `reader`일 때만 훅 이름과 프로세스 번호(`pid`), 스레드 이름, 경로를 찍습니다. 시험 서버의 두 번째 터미널에서 추적을 시작합니다.

```bash
sudo bpftrace -e '
uprobe:libc:open
/comm == "reader"/ {
  printf("uprobe %d %s %s\n", pid, comm, str(arg0));
}
tracepoint:syscalls:sys_enter_openat
/comm == "reader"/ {
  printf("tracepoint %d %s %s\n", pid, comm, str(args.filename));
}
kprobe:do_filp_open
/comm == "reader"/ {
  $path = (struct filename *)arg1;
  printf("kprobe %d %s %s\n", pid, comm, str($path->name));
}'
```

추적이 시작되면 첫 번째 터미널의 작업 폴더에서 `./reader`를 다시 실행합니다. 두 번째 터미널에서 같은 프로세스 번호가 찍힌 줄을 봅니다.

프로세스 번호는 `<PID>`로 표시했습니다. 아래는 [bpftrace의 opensnoop 출력](https://raw.githubusercontent.com/bpftrace/bpftrace/v0.22.0/tools/opensnoop_example.txt)을 참고해 위 `printf()` 형식에 맞춘 예시입니다.

```text
...
tracepoint <PID> reader /lib/.../libc.so.6
kprobe <PID> reader /lib/.../libc.so.6
...
uprobe <PID> reader a.conf
tracepoint <PID> reader a.conf
kprobe <PID> reader a.conf
tracepoint <PID> reader b.conf
kprobe <PID> reader b.conf
kprobe <PID> reader c.conf
```

`libc.so.6`은 프로그램이 시작할 때 불러온 라이브러리입니다. 그 아래 `a.conf` 세 줄은 **같은 요청이 세 훅을 지난 기록**입니다. `b.conf`는 두 곳에, `c.conf`는 마지막 한 곳에만 찍힙니다.

uprobe와 진입 tracepoint는 커널이 이번 요청의 경로를 복사하기 전에 실행됩니다. 커널은 메모리를 페이지 단위로 관리합니다. 경로가 든 페이지를 새로 불러와야 한다면 [추적 코드가 문자열을 읽지 못해](https://raw.githubusercontent.com/torvalds/linux/v6.12/kernel/trace/bpf_trace.c) 경로가 빈칸으로 보일 수 있습니다.

세 경로가 같은 페이지에 있으면 `access()`로 `a.conf`만 확인해도 나머지 두 경로까지 메모리에 올라옵니다. 하지만 세 문자열이 같은 페이지에 놓인다는 보장은 없습니다. 그래서 예제에서는 경로마다 `access()`를 불렀습니다.

### uprobe는 왜 첫 파일만 볼까

uprobe는 사용자 공간의 프로그램이나 라이브러리 함수에 겁니다. 여기서는 `uprobe:libc:open`으로 glibc의 `open()`을 골랐습니다. 이 함수는 첫 번째 인자(`arg0`)로 경로를 받습니다.

`b.conf`를 열 때 부른 `openat()`은 `open()`을 거치지 않습니다. `c.conf`를 열 때 쓴 `syscall()`도 마찬가지입니다.

### tracepoint를 하나 더 걸면 어떨까

tracepoint는 커널 개발자가 추적할 이벤트에 이름을 붙이고 인자를 정해 둔 자리입니다. 커널을 올려도 내부 함수에 비해 이름과 인자가 잘 바뀌지 않습니다. 다만 [커널이 호환성을 보장하지는 않습니다](https://docs.kernel.org/bpf/bpf_design_QA.html).

`openat`만 보면 `c.conf`가 빠집니다. 두 번째 터미널에서 `Ctrl+C`로 추적을 끝냅니다. 같은 터미널에서 이번에는 `openat2`도 함께 봅니다.

```bash
sudo bpftrace -e '
tracepoint:syscalls:sys_enter_openat,
tracepoint:syscalls:sys_enter_openat2
/comm == "reader"/ {
  printf("%s %d %s %s\n", probe, pid, comm, str(args.filename));
}'
```

쉼표로 이으면 두 지점에서 같은 코드를 실행합니다. 두 시스템 콜 모두 경로를 `filename`으로 받습니다. `probe`는 추적 지점의 이름입니다.

첫 번째 터미널의 작업 폴더에서 `./reader`를 다시 실행합니다. 두 번째 터미널에서 `c.conf`가 찍힌 줄만 `sys_enter_openat2`인지 봅니다. bpftrace 매뉴얼과 위 `printf()` 형식을 따른 예시입니다.

```text
...
tracepoint:syscalls:sys_enter_openat <PID> reader a.conf
tracepoint:syscalls:sys_enter_openat <PID> reader b.conf
tracepoint:syscalls:sys_enter_openat2 <PID> reader c.conf
```

서버에서 어느 프로세스가 파일을 여는지 모를 때는 추적 범위를 넓힙니다. 두 번째 터미널에서 `Ctrl+C`로 추적을 멈춥니다. 위 명령에서 `/comm == "reader"/`만 빼고 중괄호는 남깁니다. 이렇게 다시 실행하면 다른 프로세스도 보이지만 추적하는 시스템 콜은 여전히 두 개입니다.

`open` 시스템 콜을 직접 쓰는 프로그램까지 찾으려면 앞의 목록에서 `sys_enter_open`을 확인합니다. 목록에 있으면 첫 tracepoint 앞에 `tracepoint:syscalls:sys_enter_open,`을 추가합니다. `io_uring`은 비동기 입출력 인터페이스입니다. [`io_uring`으로 파일 열기를 요청하면](https://github.com/torvalds/linux/blob/v6.12/io_uring/openclose.c#L114-L140) 커널은 이 세 tracepoint를 거치지 않고 `do_filp_open()`을 호출합니다.

### kprobe 한 곳에서 세 파일이 다 보이는 이유

리눅스 6.12에서 `openat`과 `openat2`는 모두 파일을 찾을 때 `do_filp_open()`을 부릅니다. 이 함수에 kprobe를 걸면 두 시스템 콜 중 어느 쪽에서 왔든 한 곳에서 볼 수 있습니다.

[이 함수의 두 번째 인자](https://github.com/torvalds/linux/blob/v6.12/fs/namei.c#L3952-L3953)인 `arg1`은 경로와 관련 정보를 묶은 `struct filename`을 가리킵니다. bpftrace는 BTF를 보고 [구조체 안의 `name`](https://github.com/torvalds/linux/blob/v6.12/include/linux/fs.h#L2685-L2691)을 찾습니다. 이때는 커널이 이미 경로를 복사해 뒀습니다.

kprobe는 커널이 추적을 금지한 곳을 빼면 거의 모든 커널 함수에 걸 수 있습니다. 다만 컴파일러가 함수 본문을 호출한 자리에 복사해 넣기도 합니다. 이를 인라인이라고 합니다. 이렇게 끼워 넣은 코드에는 원래 함수 이름으로 건 kprobe가 작동하지 않습니다.

커널을 바꾸면 함수 이름이나 인자 순서가 달라질 수도 있습니다. 같은 이름이 목록에 남아 있어도 두 번째 인자가 여전히 `struct filename`을 가리키는지 확인합니다.

## 없는 파일도 kprobe에 찍힐까

두 번째 터미널에서 `Ctrl+C`로 추적을 끝냅니다. 같은 터미널에서 세 훅을 함께 보는 명령을 다시 실행합니다.

첫 번째 터미널의 작업 폴더에서 마지막 파일을 새 폴더로 옮기고 `reader`를 실행합니다. openat2(2)의 반환값과 `reader.c`의 출력 형식을 따른 예시입니다.

```console
$ saved=$(mktemp -d ./saved.XXXXXXXXXX) || exit 1
$ mv c.conf "$saved/"
$ ./reader
a.conf 3
b.conf 4
c.conf -1
```

이번에는 `c.conf`를 열지 못했습니다. 그래도 두 번째 터미널에는 `kprobe <PID> reader c.conf`가 찍힙니다. 커널이 `do_filp_open()`에 들어간 뒤에야 그 이름으로 파일을 찾기 때문입니다. 두 번째 터미널에서 `Ctrl+C`로 추적을 멈춥니다.

> [!WARNING]
> 성공한 요청만 찾으려면 [같은 스레드의 진입과 반환을 짝지어](/posts/ebpf/) 봅니다. `sys_enter_openat2`에서 스레드 번호별로 경로를 저장합니다. `sys_exit_openat2`에서 `args.ret`이 0 이상일 때만 경로를 출력합니다.
