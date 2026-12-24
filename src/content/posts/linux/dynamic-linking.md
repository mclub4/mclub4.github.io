---
title: "error while loading shared libraries는 왜 뜰까"
description: "실행 파일과 함께 복사한 라이브러리를 리눅스가 왜 못 찾는지 readelf와 ldd로 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "동적 링커가 프로그램을 시작할 때 필요한 공유 라이브러리를 열지 못하면 이 오류가 납니다."
  - "`readelf -d`로 실행 파일에 적힌 이름을 읽고, 신뢰할 수 있는 프로그램이면 `ldd`로 실제 경로를 확인합니다."
  - "실행 파일 옆의 `lib` 폴더까지 검색하려면 실행 파일의 `RUNPATH`에 `$ORIGIN/lib`를 넣습니다."
tags: [동적 링커, 공유 라이브러리, readelf, ldd, RUNPATH, LD_LIBRARY_PATH]
needs: [strace]
next: [capabilities]
sources:
  - { t: "리눅스 매뉴얼, ld.so의 검색 순서와 LD_PRELOAD", u: "https://man7.org/linux/man-pages/man8/ld.so.8.html" }
  - { t: "리눅스 매뉴얼, ldd의 출력과 주의점", u: "https://man7.org/linux/man-pages/man1/ldd.1.html" }
  - { t: "리눅스 매뉴얼, ldconfig와 캐시", u: "https://man7.org/linux/man-pages/man8/ldconfig.8.html" }
  - { t: "리눅스 매뉴얼, execve가 실행 파일의 인터프리터를 찾는 과정", u: "https://man7.org/linux/man-pages/man2/execve.2.html" }
  - { t: "Alpine Linux가 쓰는 musl libc", u: "https://alpinelinux.org/about/" }
---

다른 서버에서 잘 돌던 프로그램을 복사해 왔습니다. 실행하니 파일이 없다고 합니다. 오류에 나온 이름을 보니 분명히 같이 복사해 온 파일입니다.

두 수를 더하는 작은 프로그램으로 같은 상황을 만들어 봤습니다. 오류가 길어 두 줄로 나눴습니다.

```console
$ ./add
./add: error while loading shared libraries: libsum.so:
cannot open shared object file: No such file or directory
$ ls lib
libsum.so
```

`add`는 3과 4를 더해서 결과를 출력합니다. 덧셈을 맡은 함수는 `libsum.so`에 따로 넣었습니다. 공유 라이브러리는 여러 프로그램이 실행 중에 불러다 쓰는 코드를 담은 파일입니다.

## 실행 파일에는 어디까지 적혀 있을까

리눅스에서 흔히 쓰는 실행 파일 형식을 ELF라고 합니다. `readelf -d`로 ELF 파일에서 실행할 때 필요한 라이브러리와 검색 경로를 읽어 봅니다.

```console
$ readelf -d add | grep -E 'RPATH|RUNPATH|NEEDED'
 0x0000000000000001 (NEEDED)             Shared library: [libsum.so]
 0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]
```

`NEEDED`는 이 프로그램이 직접 필요로 하는 라이브러리입니다. 첫 줄은 덧셈을 맡긴 파일이고 둘째 줄은 출력 함수가 들어 있는 C 표준 라이브러리입니다. 첫 줄을 보면 **`libsum.so` 앞에 폴더 이름이 없습니다.** 검색 경로를 적는 `RPATH`와 `RUNPATH`도 보이지 않습니다.

이름만 보고 실제 파일을 찾아 메모리에 올리는 프로그램이 동적 링커(`ld.so`)입니다. 동적 링커가 이 일을 마쳐야 `add`가 덧셈을 시작할 수 있습니다.

직접 만든 프로그램이니 `ldd`로 동적 링커가 찾은 결과를 봅니다.

```console
$ ldd ./add | grep libsum
        libsum.so => not found
```

`not found`는 동적 링커가 검색한 곳에 이 파일이 없다는 뜻입니다. 프로그램이 잘 돌아가던 원래 서버에서도 같은 명령을 실행해 봅니다. 화살표 오른쪽을 보면 어느 폴더에서 파일을 찾았는지 알 수 있습니다.

`ldd`는 찾은 라이브러리가 다시 불러오는 라이브러리까지 보여 줍니다. [xz 백도어 사건](/posts/xz-backdoor/)에서 SSH 서버가 직접 쓰지 않던 압축 라이브러리까지 불러온 경우가 그 예입니다.

> [!WARNING]
> 출처를 모르는 실행 파일에는 `ldd`를 쓰지 않습니다. 검사 중에 파일 안의 코드가 실행될 수 있습니다. 필요한 이름만 보려면 `readelf -d`로 읽습니다.

## lib 폴더를 어디에 적어야 할까

리눅스에서 널리 쓰는 C 표준 라이브러리인 glibc에는 동적 링커도 들어 있습니다. 일반 권한으로 `add`를 실행해 봅니다. 이때 링커는 `libsum.so`처럼 이름에 `/`가 없는 파일을 다음 순서로 찾습니다.

```flow
title: glibc가 실행 파일에 적힌 라이브러리를 찾는 순서
steps:
  - t: RPATH
    d: 실행 파일에 RUNPATH가 없을 때만
  - t: 환경 변수
    d: LD_LIBRARY_PATH에 지정한 폴더
    tone: blue
  - t: RUNPATH
    d: 실행 파일에 적어 둔 폴더
  - t: 캐시
    d: /etc/ld.so.cache에 기록된 경로
  - t: 기본 경로
    d: /lib 다음 /usr/lib 등
foot: 일부 64비트 환경에서는 기본 경로가 /lib64와 /usr/lib64입니다.
```

`add` 옆의 `lib`와 맨 아래의 `/lib`는 다른 폴더입니다. 이번 실행에만 `./lib`를 검색 경로에 넣어 봅니다.

```console
$ LD_LIBRARY_PATH=./lib ./add
7
```

파일을 다시 복사할 필요가 없었습니다. 다만 `./lib`는 명령을 내린 폴더를 기준으로 합니다. 다른 폴더에서 실행하면 엉뚱한 곳을 찾습니다.

프로그램과 라이브러리를 한 묶음으로 배포한다면 실행 파일을 만들 때 `RUNPATH`에 `$ORIGIN/lib`를 넣을 수 있습니다. 여기서 `$ORIGIN`은 **실행 파일이 있는 폴더**입니다.

GCC로 `add`를 만들 때 `-Wl,--enable-new-dtags,-rpath,'$ORIGIN/lib'`를 붙였습니다. 셸이 `$ORIGIN`을 변수로 해석하지 않도록 작은따옴표로 감쌉니다. 이번에는 `lib` 안으로 들어가 봅니다.

```console
$ readelf -d add | grep RUNPATH
 0x000000000000001d (RUNPATH)            Library runpath: [$ORIGIN/lib]
$ (cd lib && ../add)
7
```

`add`의 `RUNPATH`는 `add`가 직접 불러오는 파일에만 쓰입니다. `libsum.so`가 같은 폴더에서 다른 라이브러리를 찾아야 한다면 `libsum.so`에도 `RUNPATH`를 따로 적습니다.

## 서버에 설치한 라이브러리는 어디서 확인할까

여러 프로그램이 함께 쓰는 라이브러리라면 배포판에서 해당 파일을 제공하는 패키지를 찾아 설치합니다. 동적 링커가 매번 폴더를 뒤지지 않도록 이름과 경로를 미리 모아 둔 파일이 `/etc/ld.so.cache`입니다.

`ldconfig -p`로 이 캐시를 읽을 수 있습니다. 앞에서 본 `libc.so.6`을 찾아봅니다.

```console
$ /sbin/ldconfig -p | grep 'libc.so.6 ' | head -1
        libc.so.6 (libc6,x86-64) => /lib/x86_64-linux-gnu/libc.so.6
```

`ldconfig`는 기본 폴더와 `/etc/ld.so.conf`에 지정한 폴더 등을 살펴 캐시를 만듭니다. 관리자가 여기에 폴더를 추가했다면 `sudo ldconfig`로 캐시를 갱신합니다. 그래도 못 찾으면 [strace로 열려고 한 파일 경로](/posts/strace/)를 확인합니다.

## Alpine에서는 왜 실행 파일까지 없다고 할까

`add`를 Alpine Linux 이미지에 복사하면 `libsum.so`라는 말도 없이 파일이 없다는 오류가 날 수 있습니다. 라이브러리를 찾기 전에 커널이 먼저 열어야 할 파일이 있습니다.

```console
$ readelf -l add | grep interpreter
      [Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]
```

`interpreter` 뒤에 동적 링커의 경로가 적혀 있습니다. Alpine은 C 표준 라이브러리로 glibc 대신 musl을 씁니다. 이미지에 위 경로의 링커가 없으면 커널은 `add`를 시작하지 못합니다. 이때는 빌드할 때와 호환되는 glibc 이미지를 쓰거나 musl용으로 다시 빌드합니다.

## Go로 만든 실행 파일 하나만 옮겨도 될까

같은 덧셈을 Go로 작성하고 필요한 코드를 실행 파일 안에 넣었습니다. 이런 방식을 정적 링크라고 합니다.

```console
$ file add-go | grep -o 'statically linked'
statically linked
$ ./add-go
7
```

이 파일은 시작할 때 glibc의 동적 링커도 `libsum.so`도 찾지 않습니다. Go로 만들어도 C 라이브러리를 동적으로 불러올 수 있으니 배포할 파일을 직접 확인합니다.

> [!WARNING]
> glibc의 동적 링커는 `LD_PRELOAD`에 지정한 라이브러리를 먼저 불러옵니다. 함수 호출을 가로챌 수 있어 디버깅에 쓰이지만 공격에도 쓰입니다. 예상하지 못한 라이브러리가 보이면 서비스의 환경 변수와 시스템 전체에 적용되는 `/etc/ld.so.preload`를 함께 점검합니다.
