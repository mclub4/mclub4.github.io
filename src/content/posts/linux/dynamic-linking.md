---
title: "error while loading shared libraries는 왜 뜰까"
description: "실행 파일과 함께 복사한 라이브러리를 리눅스가 왜 못 찾는지 readelf와 ldd로 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "프로그램을 시작할 때 동적 링커가 필요한 공유 라이브러리를 불러오지 못하면 이 오류가 납니다."
  - "신뢰하는 실행 파일에서 `ldd`가 `not found`를 표시하면 검색 경로와 접근 권한, ELF 비트 수를 확인합니다."
  - "이 예제에서는 실행 파일의 `RUNPATH`에 `$ORIGIN/lib`를 넣어 직접 쓰는 `libsum.so`를 실행 파일 옆의 `lib`에서 찾습니다."
tags: [동적 링커, 공유 라이브러리, readelf, ldd, RUNPATH, LD_LIBRARY_PATH]
needs: [strace]
next: [capabilities, command-path]
sources:
  - { t: "리눅스 매뉴얼, ld.so의 검색 순서와 보안 실행 모드", u: "https://man7.org/linux/man-pages/man8/ld.so.8.html" }
  - { t: "리눅스 매뉴얼, ldd의 출력과 주의점", u: "https://man7.org/linux/man-pages/man1/ldd.1.html" }
  - { t: "glibc 소스, 라이브러리 검색과 ELF 형식 검사", u: "https://sourceware.org/git/?p=glibc.git;a=blob;f=elf/dl-load.c;hb=glibc-2.44" }
  - { t: "glibc 소스, not found를 출력하는 조건", u: "https://sourceware.org/git/?p=glibc.git;a=blob;f=elf/rtld.c;hb=glibc-2.44#l2078" }
  - { t: "GNU 링커 매뉴얼, -L과 -rpath 및 --enable-new-dtags", u: "https://sourceware.org/binutils/docs-2.47/ld/Options.html" }
---

다른 서버에서 잘 돌던 프로그램을 복사해 왔습니다. 실행하니 파일이 없다고 합니다. 오류에 나온 이름을 보니 분명히 같이 복사해 온 파일입니다.

테스트 서버에서 두 수를 더하는 프로그램 `add`를 실행하고 옆의 `lib` 폴더를 확인합니다. [glibc 소스](https://sourceware.org/git/?p=glibc.git;a=blob;f=elf/dl-catch.c;hb=glibc-2.44#l83)의 형식을 따른 예입니다. 긴 오류는 두 줄로 나눴습니다.

```console
$ ./add
./add: error while loading shared libraries: libsum.so:
cannot open shared object file: No such file or directory
$ ls lib
libsum.so
```

`add`는 3과 4를 더해서 결과를 출력합니다. 덧셈을 맡은 함수는 `libsum.so`에 따로 넣습니다. 이렇게 여러 프로그램이 실행 중에 불러다 쓰는 코드를 담은 파일을 공유 라이브러리라고 합니다.

## 같은 오류를 만들어 봅니다

표준 C 라이브러리로 glibc를 쓰는 x86-64 리눅스 테스트 서버를 준비합니다. GCC와 C 개발용 헤더, GNU binutils, `ldd`, `file`이 필요합니다. `libsum.so`가 따로 설치돼 있지 않고 임시 폴더에서 프로그램을 실행할 수 있는 서버를 씁니다.

서버에서 일반 계정으로 실습용 Bash를 열고 빈 작업 폴더를 만듭니다. 이 셸에서 검색 경로에 영향을 주는 두 변수를 지우고 출력 언어를 영어로 맞춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
unset LD_LIBRARY_PATH LD_RUN_PATH &&
export LC_ALL=C &&
mkdir lib &&
cat > sum.c <<'EOF' &&
int sum(int a, int b) {
    return a + b;
}
EOF
cat > add.c <<'EOF' &&
#include <stdio.h>
int sum(int, int);

int main(void) {
    printf("%d\n", sum(3, 4));
    return 0;
}
EOF
gcc -fPIC -shared sum.c -o lib/libsum.so &&
gcc add.c -L./lib -lsum -o add
```

첫 번째 `gcc` 명령은 공유 라이브러리를 만듭니다. 두 번째 명령에서 `-lsum`은 `libsum.so`를 쓰겠다는 뜻입니다. `-L./lib`는 **빌드할 때** 이 파일을 찾을 폴더를 지정합니다. 실행할 때 쓸 경로는 따로 적지 않았습니다.

서버의 작업 폴더에서 `./add`와 `ls lib`를 차례로 실행하면 맨 위와 같은 오류와 파일 이름이 나옵니다.

## 실행 파일에는 어디까지 적혀 있을까

리눅스에서 흔히 쓰는 실행 파일 형식을 ELF라고 합니다. 테스트 서버의 작업 폴더에서 `readelf -d`로 `add`에 필요한 라이브러리와 검색 경로를 확인합니다. [GNU readelf 소스](https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=binutils/readelf.c;hb=binutils-2_47)의 출력 형식을 따른 예입니다.

```console
$ readelf -d add | grep -E 'RPATH|RUNPATH|NEEDED'
 0x0000000000000001 (NEEDED)             Shared library: [libsum.so]
 0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]
```

`NEEDED`에는 이 프로그램이 직접 쓰는 라이브러리 이름이 나옵니다. 첫 줄은 덧셈을 맡긴 파일이고 둘째 줄은 출력 함수가 들어 있는 C 표준 라이브러리입니다. 첫 줄을 보면 **`libsum.so` 앞에 폴더 이름이 없습니다.** 검색 경로를 적는 `RPATH`와 `RUNPATH`도 보이지 않습니다.

이름만 보고 실제 파일을 찾아 메모리에 올리는 프로그램이 동적 링커(`ld.so`)입니다. 동적 링커가 이 일을 마쳐야 `add`가 덧셈을 시작할 수 있습니다.

`ldd`는 동적 링커가 찾은 경로를 보여 줍니다. 라이브러리가 다시 불러오는 라이브러리까지 나옵니다. [xz 백도어 사건](/posts/xz-backdoor/)에서 SSH 서버가 직접 쓰지 않던 압축 라이브러리까지 불러온 경우가 그 예입니다.

> [!WARNING]
> 출처를 모르는 실행 파일에는 `ldd`를 쓰지 않습니다. 검사 중에 파일 안의 코드가 실행될 수 있습니다. 직접 필요한 이름만 보려면 `readelf -d`로 읽습니다.

테스트 서버의 작업 폴더에서 직접 만든 `add`를 `ldd`로 확인합니다. glibc 소스의 출력 형식을 따른 예입니다.

```console
$ ldd ./add | grep libsum
        libsum.so => not found
```

`not found`는 동적 링커가 **사용할 수 있는 라이브러리를 찾지 못했다**는 뜻입니다. 검색한 폴더에 파일이 있어도 접근 권한이 부족하면 이렇게 나올 수 있습니다. 64비트 프로그램에 32비트 라이브러리만 있어도 마찬가지입니다.

테스트 서버의 작업 폴더에서 `add`를 실행한 계정으로 권한과 파일 형식을 확인합니다. [`test`](https://man7.org/linux/man-pages/man1/test.1.html)로 검사할 때 두 권한이 모두 있으면 `echo`가 `OK`를 출력합니다. [`file`의 ELF 판별 규칙](https://raw.githubusercontent.com/file/file/FILE5_48/magic/Magdir/elf)에 맞춰 출력 앞부분만 적었습니다.

```console
$ test -x lib && test -r lib/libsum.so && echo OK
OK
$ file -N add lib/libsum.so
add: ELF 64-bit LSB ...
lib/libsum.so: ELF 64-bit LSB ...
```

`-x`는 `lib` 안에서 파일을 찾을 권한을, `-r`은 파일을 읽을 권한을 확인합니다. 여기서는 `OK`가 나왔고 두 파일 모두 `64-bit`입니다. 이제 검색 경로를 봅니다.

## lib 폴더를 어디에 적어야 할까

glibc의 동적 링커는 라이브러리 이름에 `/`가 있으면 그 경로를 그대로 씁니다. `libsum.so`처럼 이름만 있으면 다음 순서로 찾습니다.

```flow
title: glibc가 add에 적힌 libsum.so를 찾는 순서
steps:
  - t: RPATH
    d: 실행 파일에 RUNPATH가 없을 때만
  - t: 환경 변수
    d: LD_LIBRARY_PATH (보안 실행 모드 제외)
    tone: blue
  - t: RUNPATH
    d: 실행 파일에 적어 둔 폴더
  - t: 캐시
    d: /etc/ld.so.cache에 기록된 경로
  - t: 기본 경로
    d: /lib 다음 /usr/lib 등
foot: add가 직접 요구하고 이름에 /가 없는 경우입니다. 일부 64비트 환경에서는 기본 경로가 /lib64와 /usr/lib64입니다.
```

`add` 옆의 `lib`와 맨 아래의 `/lib`는 다른 폴더입니다. 테스트 서버의 작업 폴더에서 이번 실행에만 `./lib`를 검색 경로에 넣습니다. 출력은 위 코드에서 3과 4를 더한 값입니다.

```console
$ LD_LIBRARY_PATH=./lib ./add
7
```

경로만 알려 줘도 덧셈 결과가 나옵니다. 다만 `./lib`는 명령을 내린 폴더를 기준으로 합니다. 다른 폴더에서 실행하면 엉뚱한 곳을 찾습니다.

> [!WARNING]
> 보안 실행 모드에서 glibc는 `LD_LIBRARY_PATH`를 무시합니다. 일반 계정으로 프로그램을 실행하면서 [`setcap`으로 파일에 붙인 권한](/posts/capabilities/)을 새로 얻을 때가 그 예입니다.

프로그램과 라이브러리를 한 묶음으로 배포한다면 실행 파일의 `RUNPATH`에 `$ORIGIN/lib`를 넣을 수 있습니다. 여기서 `$ORIGIN`은 **실행 파일이 있는 폴더**입니다.

[`-Wl,`](https://gcc.gnu.org/onlinedocs/gcc-16.2.0/gcc/Link-Options.html) 뒤에는 GCC가 링커에 넘길 옵션을 적습니다. 셸이 `$ORIGIN`을 변수로 해석하지 않도록 작은따옴표로 감쌉니다. 테스트 서버의 작업 폴더에서 같은 소스로 `add-fixed`를 만듭니다.

```bash
gcc add.c -L./lib -lsum -Wl,--enable-new-dtags,-rpath,'$ORIGIN/lib' -o add-fixed
```

서버의 작업 폴더에서 경로를 다시 확인하고 `lib` 안에서도 실행합니다. 앞의 `readelf`와 glibc 출력 형식을 따르고 긴 경로와 주소는 줄였습니다. 마지막 줄은 같은 덧셈의 결과입니다.

```console
$ readelf -d add-fixed | grep RUNPATH
 0x000000000000001d (RUNPATH)            Library runpath: [$ORIGIN/lib]
$ ldd ./add-fixed | grep libsum
        libsum.so => .../lib/libsum.so ...
$ (cd ./lib && ../add-fixed)
7
```

`not found` 자리에 파일 경로가 나옵니다. `add-fixed`의 `RUNPATH`는 이 실행 파일이 직접 불러오는 파일에만 쓰입니다. `libsum.so`가 같은 폴더에서 다른 라이브러리를 찾아야 할 수도 있습니다. 이때는 `libsum.so`의 `RUNPATH`에 `$ORIGIN`을 넣습니다.

복사해 온 프로그램을 다시 빌드할 수 없다면 [patchelf](https://github.com/NixOS/patchelf/blob/0.19.3/patchelf.1)로 이미 만든 파일의 `RUNPATH`를 바꿉니다. 매뉴얼에 따르면 `--set-rpath`는 `DT_RUNPATH`를 바꿉니다. patchelf는 따로 설치해야 합니다. 테스트 서버의 작업 폴더에서 원본은 두고 복사본만 고칩니다. 출력 형식은 앞의 `readelf`와 같습니다.

```console
$ cp -n add add-patched
$ patchelf --set-rpath '$ORIGIN/lib' add-patched
$ readelf -d add-patched | grep RUNPATH
 0x000000000000001d (RUNPATH)            Library runpath: [$ORIGIN/lib]
$ ./add-patched
7
```

원본 `add`는 그대로이므로 되돌릴 때는 `add-patched`만 지웁니다.

## 서버에 설치한 라이브러리는 어디서 확인할까

동적 링커가 매번 폴더를 뒤지지 않도록 라이브러리 이름과 경로를 미리 모아 둔 파일이 `/etc/ld.so.cache`입니다.

테스트 서버에서 `ldconfig -p`로 캐시에 있는 `libc.so.6`을 찾아봅니다. [glibc의 출력 형식](https://sourceware.org/git/?p=glibc.git;a=blob;f=elf/cache.c;hb=glibc-2.44#l165)과 Debian 13의 glibc 패키지가 [`/lib/x86_64-linux-gnu`를 `/usr/lib/x86_64-linux-gnu`보다 먼저 적는 설정](https://salsa.debian.org/glibc-team/glibc/-/blob/debian/2.41-12/debian/rules.d/build.mk#L269-L276)을 따른 예입니다. Debian 13에서 `/lib`는 `/usr/lib`를 가리키므로 [실제 파일](https://packages.debian.org/trixie/amd64/libc6/filelist)은 `/usr/lib/x86_64-linux-gnu/libc.so.6`입니다.

```console
$ /sbin/ldconfig -p | grep 'libc.so.6 ' | head -1
        libc.so.6 (libc6,x86-64) => /lib/x86_64-linux-gnu/libc.so.6
```

[`ldconfig`](https://man7.org/linux/man-pages/man8/ldconfig.8.html)는 기본 폴더와 `/etc/ld.so.conf`에 지정한 폴더 등을 살펴 캐시를 만듭니다. 캐시에 나온 경로는 후보입니다. 실제로 열려고 한 경로는 [strace로 확인합니다](/posts/strace/).

## Alpine에서는 왜 실행 파일까지 없다고 할까

`add`를 Alpine Linux 이미지에 복사하면 `libsum.so`라는 말도 없이 파일이 없다는 오류가 날 수 있습니다. 라이브러리를 찾기 전에 커널이 먼저 열어야 할 파일이 있습니다.

테스트 서버에서 `add`를 만든 폴더로 이동해 그 파일의 경로를 확인합니다. GNU readelf의 출력 형식과 [x86-64용 GCC 설정](https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-16.2.0/gcc/config/i386/linux64.h)을 따른 예입니다.

```console
$ readelf -l add | grep interpreter
      [Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]
```

`interpreter` 뒤에 동적 링커의 경로가 적혀 있습니다. [Alpine](https://alpinelinux.org/about/)은 C 표준 라이브러리로 musl을 씁니다. 이미지에 위 경로의 링커가 없으면 [커널은 파일이 없다는 오류를 돌려줍니다](https://man7.org/linux/man-pages/man2/execve.2.html). 이때는 `libsum.so`를 찾는 단계까지 가지 못합니다.

실습이 끝나면 실습용 Bash에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
