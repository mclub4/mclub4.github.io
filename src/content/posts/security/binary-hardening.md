---
title: "실행 파일에 메모리 방어가 켜졌는지 readelf로 보기"
description: "직접 빌드한 C 프로그램과 배포판 nginx에 NX, PIE, RELRO, 스택 쿠키, FORTIFY, CET가 켜졌는지 readelf의 흔적으로 확인하고, 빠진 것을 빌드 옵션으로 채웁니다."
category: security
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "readelf로 보면 NX는 GNU_STACK의 RW, PIE는 Type의 Position-Independent Executable입니다. Full RELRO는 GNU_RELRO와 BIND_NOW 또는 NOW가 함께 있어야 합니다."
  - "스택 쿠키는 __stack_chk_fail, FORTIFY는 __memset_chk 같은 _chk 함수, CET는 x86 feature의 IBT와 SHSTK로 남습니다."
  - "흔적은 빌드할 때 켰다는 증거일 뿐입니다. 쿠키나 _chk 함수가 없어도 보호할 함수나 크기를 아는 버퍼가 없었을 수 있고, 섀도 스택은 실행 중 상태를 따로 봅니다."
  - "직접 빌드하는 프로그램은 OpenSSF 가이드의 옵션을 넣고 시험 서버에서 동작과 성능을 비교한 뒤 바꿉니다. 문제가 생기면 이전 빌드로 되돌립니다."
tags: [readelf, PIE, RELRO, 스택 쿠키, FORTIFY_SOURCE, CET]
needs: [memory-war, dynamic-linking]
next: [vuln-triage, seccomp-filter]
sources:
  - { t: "OpenSSF, Compiler Options Hardening Guide for C and C++ (2026-08-20)", u: "https://best.openssf.org/Compiler-Hardening-Guides/Compiler-Options-Hardening-Guide-for-C-and-C++.html" }
  - { t: "binutils 2.47 readelf 소스, 출력 형식", u: "https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=binutils/readelf.c;hb=binutils-2_47" }
  - { t: "Debian 13 man page, dpkg-buildflags의 hardening 기능", u: "https://manpages.debian.org/trixie/dpkg-dev/dpkg-buildflags.1.en.html" }
  - { t: "리눅스 6.12 문서, randomize_va_space", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/kernel.rst" }
  - { t: "리눅스 6.12 문서, CET 섀도 스택", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/x86/shstk.rst" }
---

보안 점검 요청이 왔습니다. 서버에는 직접 빌드해 올린 C 프로그램 `app`과 배포판 꾸러미로 설치한 nginx가 있습니다. 두 실행 파일에 NX, PIE, RELRO, 스택 쿠키가 똑같이 켜져 있는지 확인해 달라는 내용입니다. 소스나 빌드 기록이 없어도 실행 파일에는 흔적이 남습니다. 이 글을 읽으면 그 흔적을 `readelf`로 읽고, 빠진 방어를 빌드 옵션으로 채우고, 서버의 ASLR까지 확인할 수 있습니다.

## 방어마다 남는 흔적이 다릅니다

[메모리 공격 글](/posts/memory-war/)에서 제어 흐름 탈취를 여섯 단계로 나눴습니다. 아래 표는 방어마다 막는 단계와 실행 파일에 남는 흔적입니다.

| 방어 | 막는 단계 | `readelf`로 보는 흔적 |
| --- | --- | --- |
| NX | 6. 공격 코드 실행 | `-lW`의 `GNU_STACK`이 `RW` (실행 권한 `E` 없음) |
| PIE | 4. 공격 코드의 주소 맞히기 | `-h`의 Type이 `DYN (Position-Independent Executable file)` |
| Full RELRO | 3. 코드 포인터 바꾸기 (GOT만) | `GNU_RELRO` 줄과 `-d`의 `BIND_NOW`나 `FLAGS_1`의 `NOW` |
| 스택 쿠키 | 5. 바뀐 주소로 이동 (리턴만) | 동적 기호에 `__stack_chk_fail` |
| FORTIFY_SOURCE | 2. 그 포인터로 읽거나 쓰기 (일부 libc 함수만) | `__memset_chk` 같은 `_chk` 함수 |
| CET | 5. 바뀐 주소로 이동 | `-n`의 `x86 feature: IBT, SHSTK` |

GOT(Global Offset Table)는 공유 라이브러리 함수의 주소를 담는 표입니다. 함수를 처음 부를 때 주소를 채우는 방식이면 GOT가 실행 중에도 쓰기 가능해야 합니다. `-z now`로 시작할 때 모든 주소를 채우면 RELRO가 GOT 전체를 읽기 전용으로 바꿉니다. 이것이 Full RELRO입니다. 라이브러리를 찾는 과정은 [동적 링커 글](/posts/dynamic-linking/)에 있습니다.

FORTIFY_SOURCE는 컴파일러가 버퍼 크기를 아는 `memcpy`, `memset`, `sprintf` 같은 호출을 크기를 검사하는 `_chk` 함수로 바꿉니다. CET(Control-flow Enforcement Technology)는 x86 CPU의 제어 흐름 보호 기능입니다. IBT는 간접 호출이 도착할 자리를, SHSTK는 리턴 주소를 지킵니다.

## 흔적을 한 번에 읽는 스크립트

시험 서버에서 빈 작업 폴더를 만들고 들어갑니다. 이 셸을 끝까지 씁니다.

```bash
work=$(mktemp -d) && cd "$work"
```

같은 폴더에 아래 내용을 `check.sh`로 저장합니다. 실행 파일 하나를 받아 표의 흔적만 골라 찍습니다. `$7`은 64비트 파일의 `-lW` 출력에서 권한(Flg) 칸입니다.

```bash
#!/bin/sh
f=$1
readelf -h "$f" | grep 'Type:'
readelf -lW "$f" | awk '$1 == "GNU_STACK" || $1 == "GNU_RELRO" {print $1, $7}'
readelf -dW "$f" | grep -E '\((FLAGS|FLAGS_1|BIND_NOW)\)'
readelf --dyn-syms -W "$f" | grep -oE '__[a-z0-9_]+_chk(_fail)?' | sort -u
readelf -n "$f" | grep 'x86 feature:'
```

`readelf`는 파일을 읽기만 합니다. 운영 서버에 스크립트를 복사해 `sh check.sh /usr/sbin/nginx`로 nginx도 보고, 두 결과에서 빠진 줄을 찾습니다.

## 직접 빌드하는 프로그램은 옵션을 채웁니다

`app`에서 빠진 줄이 있으면 [OpenSSF 가이드](https://best.openssf.org/Compiler-Hardening-Guides/Compiler-Options-Hardening-Guide-for-C-and-C++.html)의 옵션을 넣어 다시 빌드합니다. 실제 빌드 스크립트를 고치기 전에 작은 확인용 프로그램으로 옵션이 흔적을 남기는지 봅니다. 시험 서버의 작업 폴더에 아래 코드를 `app.c`로 저장합니다. 지역 배열이 있고, 인자로 받은 `n`이 16보다 크면 넘치는 `memset`이 있습니다.

```c
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(int argc, char **argv)
{
    char line[16];
    size_t n;

    if (argc < 2)
        return 1;
    n = strtoul(argv[1], NULL, 10);
    memset(line, '=', n);
    fwrite(line, 1, n, stdout);
    putchar('\n');
    return 0;
}
```

같은 폴더에서 x86-64용 GCC로 빌드하고 스크립트로 확인합니다. `-U_FORTIFY_SOURCE`는 배포판이 미리 정한 FORTIFY 단계를 지우고 3으로 다시 정합니다. OpenSSF 가이드에 따르면 3단계는 GCC 12 이상(Clang 9 이상)에서 쓸 수 있고, `-O1` 이상의 최적화가 있어야 효과가 있습니다. 아래 출력은 [binutils 2.47 readelf 소스](https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=binutils/readelf.c;hb=binutils-2_47)의 형식을 따른 예시입니다. 직접 실행한 결과가 아니며, `_chk` 함수 이름은 컴파일러 판에 따라 다를 수 있습니다.

```console
$ gcc -O2 -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=3 \
    -fstack-protector-strong -fstack-clash-protection -fcf-protection=full \
    -fPIE -pie -Wl,-z,noexecstack -Wl,-z,relro -Wl,-z,now app.c -o app
$ sh check.sh ./app
  Type:                              DYN (Position-Independent Executable file)
GNU_STACK RW
GNU_RELRO R
 0x000000000000001e (FLAGS)              BIND_NOW
 0x000000006ffffffb (FLAGS_1)            Flags: NOW PIE
__memset_chk
__stack_chk_fail
      Properties: x86 feature: IBT, SHSTK
```

`FLAGS_1`의 `PIE`는 링커가 남긴 PIE 표시입니다. 공유 라이브러리(`.so`)도 Type이 `DYN`이라서 `DYN`만 보고 PIE라고 판단하면 안 됩니다. readelf는 이 `PIE` 표시만 보고 둘을 나누므로, 표시가 없는 파일은 실행 파일이어도 `DYN (Shared object file)`로 적습니다.

마지막 줄은 기본 설정에서 링크한 모든 오브젝트 파일에 IBT와 SHSTK 표시가 있을 때만 남습니다. 줄이 없으면 링크 옵션에 `-Wl,-z,cet-report=warning`을 더해 다시 빌드합니다. [GNU ld 매뉴얼](https://sourceware.org/binutils/docs-2.47/ld/Options.html)에 따르면 링커가 표시가 빠진 입력 파일을 경고로 알려 줍니다.

> [!WARNING]
> OpenSSF 가이드는 `-z now`가 시작 시간을, FORTIFY 3단계가 드물게 성능을 해칠 수 있다고 적습니다. 운영 서버에 올리기 전에 지금 쓰는 실행 파일을 보관해 두고, 시험 서버에서 새 빌드의 동작과 성능을 비교합니다. 문제가 생기면 보관한 이전 빌드로 되돌립니다.

확인이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 흔적이 없다고 꺼진 것은 아닙니다

`__stack_chk_fail`이 없으면 쿠키를 넣을 함수가 없었을 수도 있습니다. `-fstack-protector-strong`은 지역 배열이 있거나 지역 변수의 주소를 넘기는 함수 같은 곳에만 쿠키를 넣습니다. FORTIFY도 `-O1` 이상에서, 컴파일러가 버퍼 크기를 알 때만 `_chk` 함수로 바꿉니다.

nginx처럼 배포판이 빌드한 꾸러미는 배포판의 기본값을 따릅니다. [Debian 13의 dpkg-buildflags](https://manpages.debian.org/trixie/dpkg-dev/dpkg-buildflags.1.en.html)는 relro, stackprotectorstrong, fortify(2단계)를 기본으로 켭니다. 하지만 bindnow는 켜지 않습니다. 꾸러미가 bindnow를 따로 켜지 않았다면 Full RELRO가 아니라서 GOT 일부가 쓰기 가능한 채로 남습니다. Debian 13 서버에서 dpkg-dev 꾸러미가 있으면 아래처럼 확인합니다. 출력은 man page의 형식과 기본값 설명을 따른 예시입니다.

```console
$ dpkg-buildflags --query-features hardening | grep -A1 'Feature: bindnow'
Feature: bindnow
Enabled: no
```

[Ubuntu 보안 문서](https://documentation.ubuntu.com/security/security-features/process-memory/compiler-flags/)는 PIE, BIND_NOW, RELRO, 스택 쿠키, `-fcf-protection`을 기본 빌드 옵션으로 적습니다. 배포판 꾸러미에서 줄이 빠졌다면 배포판의 버그 보고 창구에 알립니다.

## 실행 중인 상태는 따로 봅니다

`readelf`는 실행 파일에 적힌 표시를 읽습니다. 실제 보호는 실행할 때 커널과 동적 링커가 그 표시를 보고 적용합니다.

```flow
title: 빌드 옵션이 실제 보호가 되기까지
steps:
  - t: 컴파일러와 링커
    d: 옵션대로 검사 코드와 표시를 넣음
    next: 빌드
  - t: 실행 파일
    d: readelf로 표시를 읽음
    tone: blue
    next: 실행
  - t: 커널과 동적 링커
    d: 표시를 보고 권한과 주소를 정함
    next: 확인
  - t: 실행 중인 프로세스
    d: /proc에서 실제 상태를 봄
    tone: green
```

PIE는 커널이 실제로 주소를 무작위로 놓아야 효과가 있습니다. 서버에서 커널 설정을 읽습니다.

```console
$ cat /proc/sys/kernel/randomize_va_space
2
```

[커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/kernel.rst)에 따르면 1은 스택, mmap 영역, vDSO와 PIE 본체의 위치를 무작위로 놓습니다. 2는 힙까지 무작위로 놓습니다. 0이면 꺼져 있습니다.

같은 서버에서 스택 위치가 실행할 때마다 바뀌는지도 봅니다. `grep`이 읽는 `/proc/self/maps`는 그때 실행된 `grep` 자신의 메모리 배치입니다. 아래 출력은 커널 문서가 설명하는 동작에 맞춘 예시입니다.

```console
$ a=$(grep '\[stack\]' /proc/self/maps); b=$(grep '\[stack\]' /proc/self/maps)
$ [ "$a" != "$b" ] && echo 다름
다름
```

SHSTK 표시도 켤 준비가 됐다는 뜻일 뿐입니다. [리눅스 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/x86/shstk.rst)에 따르면 사용자 공간 섀도 스택에는 이를 지원하는 CPU, `X86_USER_SHADOW_STACK`로 빌드한 커널, 그 기능을 켜는 라이브러리가 모두 필요합니다. 켜졌으면 그 프로세스의 `/proc/<pid>/status`에 아래 줄이 보입니다. 커널 문서에 나온 출력입니다.

```text
x86_Thread_features: shstk wrss
x86_Thread_features_locked: shstk wrss
```

OpenSSF 가이드는 리눅스 6.6 이상과 glibc 2.39 이상이 필요하고, 실행할 때 `GLIBC_TUNABLES=glibc.cpu.hwcaps=SHSTK`로 따로 켜야 한다고 적습니다. 배포판의 glibc는 빌드 설정에 따라 다를 수 있으니 실제로 켜졌는지는 위의 `/proc/<pid>/status`로 확인합니다. 켤 때도 시험 서버에서 한 프로그램에 먼저 적용해 봅니다.
