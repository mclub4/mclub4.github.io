---
title: "설정 파일이 있는데 왜 못 찾을까? strace로 경로 찾기"
description: "strace로 프로그램이 어느 폴더에서 설정 파일을 찾았는지 확인하고, 느린 명령은 시스템 콜 횟수부터 살펴봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`strace -e trace=openat`으로 파일을 열려고 한 경로와 결과를 봅니다. `ENOENT`는 파일이나 경로 중간의 폴더를 찾지 못했다는 뜻입니다."
  - "`openat`의 첫 인자가 `AT_FDCWD`이고 경로가 상대 경로라면 프로세스의 현재 작업 폴더에서 찾습니다."
  - "명령이 느리면 `-c`로 어떤 시스템 콜을 몇 번 했는지 보고, `-T`로 한 번에 얼마나 걸렸는지 봅니다."
tags: [strace, 시스템 콜, openat, ENOENT, 상대 경로]
needs: [everything-is-a-file]
next: [dynamic-linking, ebpf]
sources:
  - { t: "strace 매뉴얼, 추적 범위와 시간 집계", u: "https://man7.org/linux/man-pages/man1/strace.1.html" }
  - { t: "리눅스 매뉴얼, openat의 경로와 오류", u: "https://man7.org/linux/man-pages/man2/open.2.html" }
  - { t: "Brendan Gregg의 Linux Performance, 38쪽 dd 추적 예제", u: "https://www.brendangregg.com/Slides/SCaLE_Linux_Performance2013.pdf#page=38" }
  - { t: "GNU dd 매뉴얼, 블록 크기와 개수", u: "https://man7.org/linux/man-pages/man1/dd.1.html" }
  - { t: "Docker 실행 문서, SYS_PTRACE 권한", u: "https://docs.docker.com/engine/containers/run/" }
---

보고서를 만드는 스크립트가 “설정 파일이 없습니다”라는 말만 남기고 끝납니다. 스크립트 옆에 설정 파일을 뒀는데도 그렇습니다. 대체 어디서 파일을 찾은 걸까요?

## 파일을 열 때 쓴 경로를 봅니다

같은 상황을 짧은 셸 스크립트로 만들어 봤습니다. `run`이 스크립트이고 `app.conf`가 설정 파일입니다.

```console
$ ls -1 report
app.conf
run
$ sh report/run
설정 파일이 없습니다
```

프로그램이 파일을 열려면 리눅스 커널에 경로를 알려 줘야 합니다. 이렇게 프로그램이 커널에 일을 요청하는 방법을 시스템 콜이라고 합니다. `strace`는 프로그램이 커널에 무엇을 요청했고 어떤 답을 받았는지 보여 줍니다.

앞의 명령에 `strace`를 붙입니다. `-e trace=openat`으로 파일을 여는 시스템 콜 중 `openat`만 고릅니다. `-o trace.log`를 주면 추적 기록만 파일로 보내고 프로그램이 찍는 문구는 그대로 볼 수 있습니다.

기록에서 설정 파일 이름이 들어간 줄을 찾아봅니다.

```console
$ strace -e trace=openat -o trace.log sh report/run
설정 파일이 없습니다
$ grep -F app.conf trace.log
openat(AT_FDCWD, "app.conf", O_RDONLY)  = -1 ENOENT (No such file or directory)
```

따옴표 안을 보세요. **`app.conf` 앞에 `report/`가 빠져 있습니다.** 그러면 어디서부터 찾았을까요?

## 괄호 안에 기준 폴더가 있습니다

괄호 앞의 `openat`은 시스템 콜 이름입니다. 괄호 안에 프로그램이 넘긴 값을 인자라고 합니다. 두 번째 인자 `app.conf`는 `/`로 시작하지 않는 상대 경로입니다. 이때 첫 번째 인자가 기준 폴더를 정합니다.

`AT_FDCWD`는 이 요청을 보낸 프로세스의 현재 작업 폴더를 쓰라는 뜻입니다. 여기서는 셸에서 명령을 친 폴더입니다. `sh`에 스크립트 경로를 넘겨도 셸이 그 폴더로 옮겨 가지는 않습니다. 마지막 인자 `O_RDONLY`는 읽기 전용으로 열겠다는 뜻입니다.

```dirs
title: report의 한 단계 위에서 실행했을 때
items:
  - t: "."
    d: 현재 작업 폴더
    children:
      - t: app.conf
        d: 열려고 한 자리에는 파일이 없습니다
        tone: red
      - t: report
        children:
          - run | 셸이 실행한 스크립트
          - t: app.conf
            d: 설정 파일이 실제로 있는 자리
            tone: green
```

`=` 오른쪽은 반환값입니다. 파일을 열었다면 [파일 디스크립터](/posts/everything-is-a-file/)라는 번호가 나옵니다. 여기서는 `-1`이니 열지 못했습니다. 바로 뒤의 `ENOENT`가 오류 이름입니다. 파일 자체가 없어도, 경로 중간에 폴더가 하나 빠져도 이 오류가 납니다.

이번에는 설정 파일이 있는 폴더로 들어가서 실행합니다.

```console
$ (cd report && sh run)
lang=ko
```

이제 설정 파일의 첫 줄이 나옵니다. 예약 작업에서만 같은 문제가 생긴다면 작업을 시작할 폴더를 지정합니다. 프로그램이 설정 파일 경로를 인자로 받는다면 절대 경로를 넘겨도 됩니다.

## 기록에 설정 파일이 없다면

셸이 다른 프로그램을 띄우고 그 프로그램이 설정을 읽을 수도 있습니다. 이때는 `strace -f -e trace=openat sh report/run`처럼 `-f`를 붙입니다. 셸이 새로 만든 자식 프로세스까지 따라갑니다.

이미 실행 중인 서버라면 `strace -e trace=openat -p PID`에서 `PID` 자리에 프로세스 번호를 넣습니다. 서버의 모든 스레드를 추적하려면 `-f`도 붙여야 합니다. Ubuntu처럼 실행 중인 프로세스의 추적을 제한하는 배포판에서는 `sudo`가 필요합니다. 추적을 시작하기 전에 연 파일은 기록에 나오지 않습니다. 서버에 설정을 다시 읽는 기능이 있다면 추적을 시작한 뒤에 그 기능을 씁니다. `Ctrl+C`를 누르면 추적이 끝나고 서버는 계속 실행됩니다.

## 한 번에 오래 걸릴까, 너무 자주 읽을까

파일 복사가 느릴 때는 읽고 쓴 기록을 한 줄씩 보기가 어렵습니다. `-c`를 붙이면 명령이 끝날 때 시스템 콜별로 시간과 호출 횟수, 오류 횟수를 보여 줍니다.

Brendan Gregg의 강의 자료에 나오는 `dd` 복사 예를 직접 돌려 봅니다. `/dev/zero`는 읽을 때마다 0으로 채운 데이터를 내주고 `/dev/null`은 쓴 데이터를 버립니다. 디스크에 파일을 저장할 일도 없는데 어디에 시간이 들까요?

```console
$ strace -c dd if=/dev/zero of=/dev/null bs=512 count=1024k
...
% time     seconds  usecs/call     calls    errors syscall
------ ----------- ----------- --------- --------- ----------------
 50.34   16.722605          15   1048577           read
 49.66   16.499380          15   1048579           write
...
```

기본적으로 `seconds`에는 커널이 CPU를 쓴 시간이 나옵니다. `% time`을 보면 읽기와 쓰기가 그 시간을 절반씩 차지합니다. 그런데 `calls`를 보면 **읽기도 쓰기도 각각 100만 번이 넘습니다.** `bs=512`로 한 번에 512바이트씩만 옮겼기 때문입니다.

`bs`는 한 번에 옮길 크기이고 `count`는 그 크기로 몇 번 읽을지 정하는 값입니다. 한 번에 1MiB씩 읽고 횟수를 512번으로 줄여 봅니다. 두 번 다 총 512MiB를 옮깁니다. 이번에는 추적을 끄고 직접 실행했습니다.

```console
$ dd if=/dev/zero of=/dev/null bs=512 count=1024k
...
536870912 bytes (537 MB, 512 MiB) copied, 0.438091 s, 1.2 GB/s
$ dd if=/dev/zero of=/dev/null bs=1M count=512
...
536870912 bytes (537 MB, 512 MiB) copied, 0.0152136 s, 35.3 GB/s
```

이번 실행에서는 약 0.44초에서 0.015초로 줄었습니다. 같은 양을 옮겨도 잘게 나눠 읽고 쓰는 데 시간이 든 겁니다.

반대로 한 번 읽을 때 오래 기다렸다면 `-c`로는 놓치기 쉽습니다. 데이터가 올 때까지 프로세스가 잠든 시간은 CPU 시간에서 빠집니다. 이럴 때는 `-T`를 붙입니다. 각 줄 끝의 꺾쇠괄호 안에 호출 시작부터 끝까지 걸린 시간이 초 단위로 찍힙니다.

> [!WARNING]
> 시스템 콜이 잦은 프로그램은 `strace`를 붙이면 크게 느려질 수 있습니다. 앞에서 `bs=512`로 실행한 `dd`도 `strace -c`로 추적하니 3분 넘게 걸렸습니다. 운영 서버에서는 [perf trace](https://man7.org/linux/man-pages/man1/perf-trace.1.html)나 [bpftrace](/posts/ebpf/)로 필요한 호출만 살펴보는 방법도 있습니다.
>
> 컨테이너 안에서 다른 프로세스에 붙으려면 추적 기능인 `ptrace`를 쓸 권한(`CAP_SYS_PTRACE`)이 필요할 수 있습니다.
