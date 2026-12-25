---
title: "설정 파일이 있는데 왜 못 찾을까? strace로 경로 찾기"
description: "strace로 프로그램이 어느 폴더에서 설정 파일을 찾았는지 확인하고, 작업 폴더를 바꿔 다시 추적합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "`strace -e trace=openat`으로 `openat`에 넘긴 경로와 결과를 봅니다."
  - "경로가 상대 경로이고 첫 인자가 `AT_FDCWD`라면 호출한 프로세스의 현재 작업 폴더에서 찾습니다."
  - "설정 파일 이름이 안 보이면 `-f -e trace=%file`로 자식 프로세스와 파일 이름을 받는 다른 시스템 콜까지 살펴봅니다."
tags: [strace, 시스템 콜, openat, ENOENT, 상대 경로]
needs: [everything-is-a-file]
next: [dynamic-linking, ebpf, vfs-lookup]
sources:
  - { t: "strace 매뉴얼, 추적 범위와 경로 표시", u: "https://man7.org/linux/man-pages/man1/strace.1.html" }
  - { t: "리눅스 매뉴얼, openat의 경로와 오류", u: "https://man7.org/linux/man-pages/man2/open.2.html" }
  - { t: "dash 매뉴얼, 입력 리다이렉션과 read", u: "https://man7.org/linux/man-pages/man1/dash.1.html" }
  - { t: "dash 0.5.12 소스, 입력 파일을 여는 openredirect", u: "https://github.com/herbertx/dash/blob/v0.5.12/src/redir.c#L201-L231" }
  - { t: "strace 5.15 변경 기록, AT_FDCWD의 작업 폴더 표시", u: "https://github.com/strace/strace/blob/v5.15/NEWS#L10-L11" }
---

보고서를 만드는 스크립트가 “설정 파일이 없습니다”라는 말만 남기고 끝납니다. 스크립트 옆에 설정 파일을 뒀는데도 그렇습니다. 대체 어디서 파일을 찾은 걸까요?

## 파일을 열 때 쓴 경로를 봅니다

짧은 셸 스크립트로 같은 상황을 재현해 봅니다. 예시에서는 x86-64용 Ubuntu 26.04 LTS를 설치한 서버를 씁니다. 셸은 `dash` 0.5.12이고 추적 도구는 `strace` 6.19입니다. glibc 2.26 이상과 `strace` 5.15 이상을 쓰면 출력 형식은 같습니다.

서버에서 빈 작업 폴더를 만들고 그 안에 `report` 폴더를 만듭니다. 설정 파일 `app.conf`와 스크립트 `run`을 나란히 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
mkdir report &&
printf '%s\n' 'lang=ko' > report/app.conf &&
cat > report/run <<'EOF'
exec 2>/dev/null
if IFS= read -r line < app.conf; then
    printf '%s\n' "$line"
else
    printf '%s\n' '설정 파일이 없습니다'
    exit 1
fi
EOF
```

`< app.conf`는 셸이 파일을 열어 `read`에 입력으로 건네라는 뜻입니다. 첫 줄을 읽으면 그대로 출력합니다. `exec 2>/dev/null`로 셸의 오류 메시지는 숨겼습니다. 파일을 열지 못해도, 파일이 비어 있어도 스크립트는 같은 말만 남깁니다.

서버의 작업 폴더에서 실행합니다. 출력은 위 스크립트와 `dash` 매뉴얼의 동작을 따른 예시입니다.

```console
$ dash report/run
설정 파일이 없습니다
```

프로그램이 파일을 열려면 리눅스 커널에 경로를 알려 줘야 합니다. 이렇게 프로그램이 커널에 일을 요청하는 방법을 시스템 콜이라고 합니다. `strace`는 프로그램이 커널에 무엇을 요청했고 어떤 답을 받았는지 보여 줍니다.

앞의 명령에 `strace`를 붙입니다. `-e trace=openat`으로 파일을 여는 시스템 콜 중 `openat`만 고릅니다. `-o`로 추적 기록을 별도 파일에 남기면 스크립트의 출력과 섞이지 않습니다.

서버의 같은 작업 폴더에서 추적한 뒤 `app.conf`가 들어간 줄을 찾습니다. 출력은 위 스크립트와 `strace` 매뉴얼의 형식을 따른 예시입니다.

```console
$ log=$(mktemp "$PWD/trace.XXXXXXXX")
$ strace -e trace=openat -o "$log" dash report/run
설정 파일이 없습니다
$ grep -F app.conf "$log"
openat(AT_FDCWD, "app.conf", O_RDONLY)  = -1 ENOENT (No such file or directory)
```

따옴표 안을 보세요. **`app.conf` 앞에 `report/`가 빠져 있습니다.**

## 괄호 안에 기준 폴더가 있습니다

괄호 앞의 `openat`은 시스템 콜 이름입니다. 괄호 안에 프로그램이 넘긴 값을 인자라고 합니다. 두 번째 인자 `app.conf`는 `/`로 시작하지 않는 상대 경로입니다. 이때 첫 번째 인자가 기준 폴더를 정합니다.

`AT_FDCWD`는 이 요청을 보낸 프로세스의 현재 작업 폴더를 쓰라는 뜻입니다. 여기서는 셸에서 명령을 친 폴더입니다. `dash`에 스크립트 경로를 넘겨도 셸이 그 폴더로 옮겨 가지는 않습니다. 마지막 인자 `O_RDONLY`는 읽기 전용으로 열겠다는 뜻입니다.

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

이 예시에서는 경로에 폴더 이름이 없습니다. 따라서 셸이 작업 폴더에서 찾지 못한 건 `app.conf`입니다. `report/app.conf`가 있는지는 이 호출로 확인하지 않았습니다.

## 작업 폴더를 바꿔 다시 추적합니다

이번에는 서버에서 `report`로 들어가 같은 스크립트를 추적합니다. 괄호 안에서만 폴더를 바꾸므로 명령이 끝나면 원래 자리에서 기록을 볼 수 있습니다. 출력은 위 스크립트와 `strace` 매뉴얼의 형식을 따른 예시입니다.

```console
$ log=$(mktemp "$PWD/trace.XXXXXXXX")
$ (cd report && strace -e trace=openat -o "$log" dash run)
lang=ko
$ grep -F app.conf "$log"
openat(AT_FDCWD, "app.conf", O_RDONLY)  = 3
```

**경로는 여전히 `app.conf`인데 이번에는 열렸습니다.** 기준 폴더가 `report`로 바뀌었기 때문입니다. 예시에서는 0, 1, 2 다음으로 가장 작은 빈 번호가 3입니다. 이 번호는 실행할 때마다 다를 수 있습니다. `lang=ko`까지 나왔으니 첫 줄도 읽었습니다.

예약 작업에서만 같은 문제가 생긴다면 작업을 시작할 폴더를 확인합니다. 스크립트 경로를 절대 경로로 적어도 그 안의 `< app.conf`는 여전히 작업 폴더를 기준으로 합니다.

## 기록에 설정 파일이 없다면

셸이 다른 프로그램을 띄우고 그 프로그램이 설정을 읽을 수도 있습니다. `-f`를 붙이면 셸이 새로 만든 자식 프로세스까지 따라갑니다. 다만 `openat`만 고른 상태라면 자식이 `open`으로 파일을 열어도 보이지 않습니다. `-e trace=%file`로 파일 이름을 인자로 받는 시스템 콜까지 범위를 넓힙니다.

기준 폴더도 함께 보려면 `-y`를 붙입니다. 이 옵션은 파일 디스크립터에 해당하는 경로를 보여 줍니다. `strace` 5.15부터는 `AT_FDCWD` 옆에도 현재 작업 폴더를 표시합니다.

서버의 작업 폴더에서 처음 실패한 명령을 다시 추적합니다. 아래는 `strace` 매뉴얼의 형식을 따른 예시입니다. 작업 폴더는 `/tmp/example`로 바꾸고 추적 기록은 경로 주변만 남겼습니다.

```console
$ log=$(mktemp "$PWD/trace.XXXXXXXX")
$ strace -f -y -e trace=%file -o "$log" dash report/run
설정 파일이 없습니다
$ grep -F app.conf "$log"
... openat(AT_FDCWD</tmp/example>, "app.conf", O_RDONLY) = -1 ENOENT ...
```

꺾쇠괄호 안의 폴더에 따옴표 안의 이름을 붙여 봅니다. 셸이 열려고 한 경로는 `/tmp/example/app.conf`입니다. 설정 파일이 있는 곳은 `/tmp/example/report/app.conf`입니다.

실습을 마치면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더와 추적 기록을 지웁니다.

> [!WARNING]
> 시스템 콜이 잦은 프로그램은 추적하는 동안 크게 느려질 수 있습니다. 운영 서버에서는 추적할 대상과 시간을 먼저 정합니다.

이미 실행 중인 프로그램은 해당 서버에서 `strace -f -y -e trace=%file -p PID`로 추적합니다. `PID` 자리에 대상 프로세스 번호를 넣습니다. 추적 권한이 있어야 합니다. [Yama](https://docs.kernel.org/admin-guide/LSM/Yama.html)의 `kernel.yama.ptrace_scope`가 1이면 같은 계정의 프로세스라도 자식이 아니면 붙을 수 없습니다. [Ubuntu는 이 제한을 기본으로 켭니다](https://documentation.ubuntu.com/security/security-features/security-features-overview/). 이때는 앞에 `sudo`를 붙여 `sudo strace -f -y -e trace=%file -p PID`로 붙습니다. `-f`와 `-p`를 함께 쓰면 대상의 다른 스레드도 따라갑니다.

추적을 시작하기 전에 연 파일은 기록에 나오지 않습니다. 프로그램에 설정을 다시 읽는 기능이 있다면 추적을 시작한 뒤에 그 기능을 씁니다. `-p`로 붙었다면 `Ctrl+C`로 추적을 끝내도 프로그램은 계속 실행됩니다.
