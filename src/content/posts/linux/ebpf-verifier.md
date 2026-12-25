---
title: "커널은 eBPF 코드를 실행하기 전에 어떻게 오류를 찾을까"
description: "파일 열기 실패 횟수를 0으로 바꾸는 코드가 왜 거절됐는지 검증기 로그를 따라가며 찾아봅니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "커널의 검증기는 eBPF 프로그램을 올릴 때 실행 경로에 따라 포인터가 가리킬 수 있는 곳과 읽고 쓸 범위를 따집니다."
  - "해시 맵에 키가 없으면 조회 결과는 NULL입니다. 0을 쓰는 경로에서 조회 결과가 NULL일 가능성이 남아 있으면 검증기는 프로그램을 거절합니다."
tags: [eBPF, 검증기, verifier, bpftool, BPF 맵]
needs: [ebpf-hooks]
next: [xdp]
sources:
  - { t: "리눅스 커널 문서, eBPF 검증기가 경로를 검사하는 방법과 오류 로그", u: "https://docs.kernel.org/bpf/verifier.html" }
  - { t: "리눅스 커널 문서, 해시 맵의 조회와 갱신, 삭제", u: "https://docs.kernel.org/bpf/map_hash.html" }
  - { t: "리눅스 커널 예제, openat의 반환값을 받는 추적 프로그램", u: "https://raw.githubusercontent.com/torvalds/linux/v6.12/samples/bpf/syscall_tp_kern.c" }
  - { t: "bpftool 매뉴얼, eBPF 프로그램을 올리고 연결하는 C 헤더 생성", u: "https://raw.githubusercontent.com/torvalds/linux/v6.12/tools/bpf/bpftool/Documentation/bpftool-gen.rst" }
  - { t: "리눅스 커널 문서, eBPF 명령 수와 스택 한도", u: "https://docs.kernel.org/bpf/bpf_design_QA.html" }
---

파일 열기에 몇 번 연속으로 실패했는지 세려고 합니다. 파일을 여는 데 성공하면 실패 횟수를 0으로 돌립니다. 그런데 0을 쓰는 한 줄을 넣자 커널이 추적 프로그램을 받아 주지 않습니다. 프로그램을 한 번도 실행하지 않고 어떻게 잘못된 줄을 찾았을까요?

## 0을 쓰려는 주소가 어디일까

[파일 열기 요청을 추적하는 eBPF 프로그램](/posts/ebpf-hooks/)에서 스레드마다 실패 횟수를 따로 셉니다. 횟수는 [맵(map)](/posts/ebpf/)에 저장합니다. 여기서는 스레드 번호를 키로 삼아 실패 횟수를 찾는 해시 맵을 씁니다.

eBPF 프로그램은 커널 안에서 돕니다. 횟수를 쓸 주소를 잘못 짚으면 커널이 쓰는 다른 데이터까지 망가질 수 있습니다. 그래서 커널은 프로그램을 올릴 때 **검증기(verifier)**로 실행해도 안전한지 먼저 살핍니다.

맵에 0을 쓰려다 거절된 부분을 봅니다. 커널 문서에 나온 검증기 로그입니다.

```text
...
4: (85) call 1
5: (7a) *(u64 *)(r0 +0) = 0
R0 invalid mem access 'map_value_or_null'
```

마지막 줄의 `or_null`부터 봅니다. 해시 맵에서 키를 찾으면 값이 있는 메모리 주소를 받습니다. 이런 주소를 담은 변수를 포인터라고 합니다. 키가 없으면 가리킬 곳이 없다는 뜻으로 `NULL`을 받습니다.

이제 한 줄씩 거슬러 올라가 봅니다. 맨 앞의 5는 eBPF 명령 번호입니다. 5번 명령은 `r0`에 든 주소부터 8바이트에 0을 씁니다. `u64`가 64비트, 곧 8바이트짜리 부호 없는 정수입니다.

eBPF 명령이 계산 도중에 값을 잠깐 담아 두는 자리를 레지스터라고 합니다. 4번 명령인 `call 1`이 맵을 조회하고 그 결과를 `R0` 레지스터에 남깁니다. **조회와 쓰기 사이에 키를 찾았는지 확인하는 명령이 없습니다.**

## 첫 시도에 파일을 열면 어떻게 될까

각 스레드가 처음 실패했을 때 맵에 항목을 만든다고 해 봅니다. 한 번 실패하고 다음에 성공하면 맵에 1이 있으니 0으로 바꾸면 됩니다. 처음부터 성공한 스레드는 0을 쓸 자리 자체가 없습니다.

[데비안 13의 리눅스 6.12](https://www.debian.org/releases/trixie/release-notes/whats-new.en.html)를 쓰는 x86-64 시험 서버를 기준으로 합니다. 서버에 `clang`, `build-essential`, `linux-libc-dev`, `libbpf-dev`, `bpftool` 패키지를 준비합니다. `sudo`로 `syscalls:sys_exit_openat`을 추적할 수 있어야 합니다. 커널과 같은 스레드 번호를 보려면 컨테이너 밖에서 실행합니다.

시험 서버의 Bash에서 홈 디렉터리 아래에 빈 작업 폴더를 만듭니다. 아래 파일은 모두 이 폴더에 저장합니다.

```bash
work=$(mktemp -d "$HOME/ebpf.XXXXXXXXXX") && cd "$work"
```

먼저 검사에서 거절될 코드를 `watch.bpf.c`로 저장합니다. [커널 예제](https://raw.githubusercontent.com/torvalds/linux/v6.12/samples/bpf/syscall_tp_kern.c)처럼 `openat`이 끝날 때 `ctx->ret`으로 반환값을 읽습니다. 음수면 실패입니다. 실습에서는 스레드 하나만 추적하므로 맵도 한 칸이면 됩니다.

```c
#include <linux/bpf.h>
#include <bpf/bpf_helpers.h>

struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, 1);
    __type(key, __u32);
    __type(value, __u64);
} failures SEC(".maps");

struct open_exit {
    __u64 unused;
    long syscall_nr;
    long ret;
};

__u32 target;

SEC("tracepoint/syscalls/sys_exit_openat")
int count_open(struct open_exit *ctx)
{
    __u32 tid = bpf_get_current_pid_tgid();
    if (tid != target)
        return 0;

    __u64 *p = bpf_map_lookup_elem(&failures, &tid);
    if (ctx->ret < 0) {
        __u64 one = 1;
        if (p)
            (*p)++;
        else
            bpf_map_update_elem(&failures, &tid, &one, BPF_NOEXIST);
    } else {
        *p = 0;
    }
    return 0;
}

char license_id[] SEC("license") = "GPL";
```

[`bpf_get_current_pid_tgid()`](https://man7.org/linux/man-pages/man7/bpf-helpers.7.html)이 돌려준 값의 하위 32비트가 스레드 번호입니다. `bpf_map_lookup_elem()`으로 이 번호(`tid`)를 찾습니다. 파일 열기에 실패하면 키가 있을 때만 횟수를 늘립니다. 키가 없으면 1을 넣습니다. 그런데 파일 열기에 성공하면 마지막 `else`에서 곧바로 `*p`에 0을 씁니다.

## 조건을 하나 넣고 실패 횟수를 확인합니다

시험 서버의 같은 폴더에 `check.c`를 저장합니다. 이 코드는 [libbpf](https://docs.kernel.org/bpf/libbpf/libbpf_overview.html)로 추적 프로그램을 커널에 올립니다. `watch__load()`에서 검사를 통과하면 `watch__attach()`로 추적 지점에 붙입니다. 그런 다음 자기 스레드 번호를 `target`에 넣습니다. `openat()`이 끝날 때마다 `failures`에서 그 번호로 횟수를 찾습니다.

```c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>
#include <bpf/libbpf.h>
#include "watch.skel.h"

int main(void)
{
    struct watch *s = watch__open();
    __u32 tid = gettid();
    const char *paths[] = {"check.c", "missing", "check.c"};
    int result = 1;

    if (!s)
        return 1;
    if (watch__load(s) || watch__attach(s))
        goto out;

    s->bss->target = tid;
    for (int i = 0; i < 3; i++) {
        int fd = openat(AT_FDCWD, paths[i], O_RDONLY);
        if (fd >= 0)
            close(fd);
        else if (errno != ENOENT)
            goto out;

        __u64 count;
        int err = bpf_map__lookup_elem(s->maps.failures, &tid, sizeof(tid),
                                       &count, sizeof(count), 0);
        if (err == -ENOENT)
            printf("%s 없음\n", paths[i]);
        else if (!err)
            printf("%s %llu\n", paths[i], count);
        else
            goto out;
    }
    result = 0;
out:
    watch__destroy(s);
    return result;
}
```

시험 서버의 같은 폴더에 다음 내용을 `check.sh`로 저장합니다. Clang이 eBPF 코드를 컴파일하면 `bpftool`이 그 결과로 `watch.skel.h`를 만듭니다. 이 헤더에 `check.c`에서 쓰는 `watch__load()` 같은 함수가 들어 있습니다.

```bash
set -eu
out=$(mktemp -d ./build.XXXXXXXXXX) || exit 1
clang -O2 -g -target bpf -I/usr/include/x86_64-linux-gnu \
    -c watch.bpf.c -o "$out/watch.o"
/usr/sbin/bpftool gen skeleton "$out/watch.o" name watch > "$out/watch.skel.h"
gcc -O2 -I"$out" check.c -lbpf -o "$out/check"
sudo "$out/check"
```

시험 서버의 작업 폴더에서 `check.sh`를 실행합니다. 아래는 [커널의 오류 형식](https://github.com/torvalds/linux/blob/v6.12/kernel/bpf/verifier.c#L7136-L7138)과 [libbpf의 로그 형식](https://github.com/libbpf/libbpf/blob/v1.5.0/src/libbpf.c#L7634-L7640)에 맞춘 출력 예입니다.

```console
$ bash check.sh
...
R0 invalid mem access 'map_value_or_null'
...
```

컴파일 결과에 따라 명령 번호나 레지스터는 달라질 수 있습니다. 처음 본 로그와 같은 `map_value_or_null`을 찾습니다. `watch.bpf.c`에서 마지막 `else`에 조건을 하나 넣습니다.

```c
    } else if (p != NULL) {
        *p = 0;
    }
```

파일을 열었다는 사실만으로는 맵에 키가 있는지 알 수 없습니다. 이제 검증기는 `p != NULL`의 결과에 따라 `p`를 담은 레지스터의 상태를 둘로 나눕니다.

```tree
title: openat 성공 경로에서 검증기가 아는 값
root:
  t: 조회 직후
  d: "`map_value_or_null`"
  tone: blue
  children:
    - t: "p == NULL"
      d: "숫자 0 (NULL)"
      children:
        - { t: 쓰기 생략, d: 맵에 항목이 없음, tone: gray }
    - t: "p != NULL"
      d: "`map_value`"
      children:
        - { t: "*p = 0", d: 값의 첫 8바이트에 씀, tone: green }
```

키를 미리 넣어 둬도 이 검사가 필요합니다. 사용자 공간의 관리 프로그램이 추적 도중에 키를 지울 수도 있습니다. 지금 맵에 든 값으로는 다음 조회가 성공한다고 장담할 수 없습니다.

시험 서버의 같은 폴더에서 다시 실행합니다. [맵 조회 규칙](https://man7.org/linux/man-pages/man2/bpf.2.html)과 위 `check.c`의 출력 형식을 따른 예시입니다.

```console
$ bash check.sh
check.c 없음
missing 1
check.c 0
```

`없음`, `1`, `0`이 차례로 나오면 검사를 통과한 프로그램이 실패 횟수까지 제대로 기록한 겁니다.

첫 줄의 `없음`은 맵에 키가 없다는 뜻입니다. 첫 시도에 `check.c`를 열었으니 0을 쓰지 않고 지나갑니다. 다음에는 만들지 않은 파일 `missing`을 열려고 합니다. 한 번 실패했으니 맵에 1을 넣습니다. 마지막에 `check.c`를 다시 열면 그 자리에 0을 씁니다. **항목이 없는 경우와 값이 0인 경우**가 다릅니다.

사용자 공간의 `check.c`는 맵에서 [값을 복사해서 받습니다](https://man7.org/linux/man-pages/man2/bpf.2.html). 복사본인 `count`를 0으로 바꿔도 커널 쪽 횟수는 그대로입니다.

이 예제에서는 추적을 끝내면 맵도 함께 사라집니다. 여러 스레드를 오래 추적할 때는 커널이 [같은 번호를 다른 스레드에 줄 수 있습니다](https://man7.org/linux/man-pages/man5/proc_sys_kernel.5.html). 이전 횟수가 섞이지 않게 스레드가 끝날 때 그 항목을 지웁니다. 이때는 `sched_process_exit`에 붙인 프로그램에서 `bpf_map_delete_elem()`을 부릅니다.

## 주소를 확인했으면 몇 바이트까지 읽을 수 있을까

맵을 만들 때 값 하나의 크기를 정합니다. 실패 횟수에 8바이트를 배정했다면 첫 바이트 번호는 0, 마지막은 7입니다. 이번에는 중간부터 4바이트를 읽는다고 해 봅니다. 시작과 끝이 모두 이 안에 드는지 살펴봅니다.

```bits
title: 8바이트짜리 값에서 4바이트를 읽는 두 경우
rows:
  - label: 4번부터 읽으면 7번에서 끝납니다
    cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
    groups:
      - { n: 4, t: 건너뜀 }
      - { n: 4, t: 읽는 범위, tone: green }
      - { n: 2, t: 값 바깥 }
  - label: 6번부터 읽으면 마지막 두 바이트가 범위를 벗어납니다
    cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
    groups:
      - { n: 6, t: 건너뜀 }
      - { n: 2, t: 값 안쪽, tone: green }
      - { n: 2, t: 값 바깥, tone: red }
```

검증기는 6번부터 4바이트를 읽는 코드를 거절합니다. 시작 위치가 변수라면 그 값의 범위를 봅니다. 0부터 7까지라면 한 바이트를 읽어도 됩니다. 4바이트를 읽으려면 시작 위치가 0부터 4 사이여야 합니다. 정렬까지 검사하는 경우에는 4의 배수인 0과 4만 남습니다.

검증기는 이 범위를 보고 한 번 마친 검사를 건너뛰기도 합니다. 앞에서 한 바이트를 읽는 명령부터 프로그램 끝까지 검사했다고 해 봅니다. 그때 시작 위치는 0부터 7까지였습니다. 다른 경로로 같은 명령에 왔더니 이번에는 0부터 3입니다. 앞에서 확인한 범위에 다 들어갑니다. 나머지 조건도 같다면 그 뒤를 다시 따라갈 필요가 없습니다.

## 짧은 프로그램도 명령 수 한도에 걸립니다

[리눅스 5.3부터](https://github.com/torvalds/linux/commit/2589726d12a1b12eaaa93c7f1ea64287e383c7a5) 권한을 갖춰 올리는 프로그램에는 반복문을 쓸 수 있습니다. 검증기가 최대 몇 번 도는지 확인할 수 있어야 합니다. 끝이 보여도 검사할 경로가 너무 많으면 통과하지 못할 수 있습니다.

[리눅스 5.2부터](https://github.com/torvalds/linux/commit/c04c0d2b968a) 권한을 갖춰 올리는 프로그램에는 명령을 최대 100만 개까지 넣을 수 있습니다. 별도 권한 없이 올릴 수 있는 프로그램은 최대 4,096개입니다.

검증기가 **검사하는 명령 수**에도 100만 개 한도가 있습니다. 경로마다 값의 범위가 다르면 같은 명령을 여러 번 셀 수 있습니다. 반복문 안에서 조건을 여럿 따질수록 검사량이 늘어나는 이유입니다. 파일 이름 앞부분만 필요하다면 반복문에 들어가기 전에 읽을 길이를 그만큼으로 제한합니다.

파일 이름을 통째로 복사해 두려면 스택 크기도 봅니다. 스택은 함수가 임시로 값을 보관하는 메모리입니다. 리눅스 7.3까지는 최대 512바이트였습니다.

[리눅스 7.4부터](https://github.com/torvalds/linux/commit/55fbedcec622a943cb09a969aef1ddcba87ee40a) x86-64와 arm64의 JIT 컴파일러는 최대 2KiB의 스택을 지원합니다. JIT 컴파일러는 eBPF 명령을 기계어로 바꿉니다. 명령을 하나씩 해석해 실행할 때는 여전히 최대 512바이트입니다.

실습이 끝나면 시험 서버에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다. `check.sh`가 만든 `build.*` 폴더도 그 안에 있어 함께 지워집니다.

## 검증기 로그가 없다면 권한부터 봅니다

시험 서버에서 `sysctl kernel.unprivileged_bpf_disabled`로 [일반 사용자의 BPF 호출 제한](https://docs.kernel.org/admin-guide/sysctl/kernel.html#unprivileged-bpf-disabled)을 확인합니다. 값이 1이나 2면 권한 없이 프로그램을 올릴 수 없습니다. 1은 재부팅 전까지 되돌릴 수 없습니다. 리눅스 5.13부터 쓸 수 있는 2는 관리자가 나중에 바꿀 수 있습니다.

0이어도 추적 프로그램을 올릴 권한은 따로 검사합니다. [리눅스 5.8부터](https://raw.githubusercontent.com/torvalds/linux/v5.8/kernel/bpf/syscall.c) 이 예제처럼 tracepoint에 붙일 프로그램은 `CAP_BPF`와 `CAP_PERFMON`이 모두 필요합니다. 더 넓은 권한인 `CAP_SYS_ADMIN`으로도 두 검사를 통과합니다.

> [!WARNING]
> 검증기도 비트 연산 뒤에 값의 범위를 잘못 계산한 적이 있습니다. [우분투 보안 공지](https://ubuntu.com/security/notices/USN-4949-1)에서 이 오류(CVE-2021-3490)를 고친 커널 버전을 확인할 수 있습니다. 서버에서 쓰는 배포판의 보안 공지와 실행 중인 커널 버전을 대조합니다.
