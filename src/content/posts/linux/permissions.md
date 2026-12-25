---
title: "chmod 755의 숫자는 어떻게 나왔을까"
description: "ls -l에 찍힌 rwxr-xr-x를 755로 읽고, 파일과 폴더에 어떤 권한을 줄지 고릅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "일반 파일의 읽기(r), 쓰기(w), 실행(x)을 이진수 세 자리로 쓰면 각 자리의 값은 4, 2, 1입니다."
  - "소유자, 그룹, 나머지 사용자 순으로 각 묶음을 8진수 한 자리로 적습니다."
  - "rwx는 4 + 2 + 1, r-x는 4 + 1이니 rwxr-xr-x를 숫자로 쓰면 755입니다."
tags: [chmod, 파일 권한, ls, chown, "755"]
needs: [first-commands]
next: [readonly-overwritten, tmp-first, selinux-denied]
sources:
  - { t: "POSIX: ls의 출력 형식", u: "https://man7.org/linux/man-pages/man1/ls.1p.html" }
  - { t: "GNU Coreutils: chmod(1)", u: "https://man7.org/linux/man-pages/man1/chmod.1.html" }
  - { t: "GNU Coreutils 매뉴얼 27.3절: 권한을 8진수로 쓰는 법", u: "https://www.gnu.org/software/coreutils/manual/html_node/Numeric-Modes.html" }
  - { t: "Linux 매뉴얼: 경로를 찾을 때 필요한 권한", u: "https://man7.org/linux/man-pages/man7/path_resolution.7.html" }
  - { t: "Linux 매뉴얼: 소유자를 바꾸는 데 필요한 권한", u: "https://man7.org/linux/man-pages/man2/chown.2.html" }
---

`Permission denied`. 방금 만든 파일을 실행했더니 권한이 없다고 나옵니다. 열어서 내용을 고칠 수도 있는데 왜 실행은 안 될까요?

홈 폴더에서 파일을 실행할 수 있는 리눅스 시험 서버를 씁니다. 예시의 일반 계정과 그룹 이름은 둘 다 `app`입니다.

서버의 Bash에서 빈 작업 폴더와 `hello`를 출력할 파일을 만듭니다. 권한을 바꾸는 명령인 `chmod`로 실행 권한을 빼 둡니다.

```bash
work=$(mktemp -d "$HOME/permissions.XXXXXX") && cd "$work" &&
printf '%s\n' '#!/bin/sh' 'echo hello' > hello.sh &&
chmod 644 hello.sh
```

서버의 같은 폴더에서 파일을 실행하고 권한을 봅니다. `execve`와 `ls` 매뉴얼을 따른 예시입니다.

```console
$ ./hello.sh
bash: ./hello.sh: Permission denied
$ ls -l hello.sh
-rw-r--r-- ... app app ... hello.sh
```

## 앞쪽 10칸에서 내 권한을 찾습니다

맨 앞 `-`는 일반 파일, `d`는 폴더를 뜻합니다. 뒤의 아홉 칸을 셋씩 끊으면 `rw-`, `r--`, `r--`입니다.

`app`이 두 번 나옵니다. 앞은 파일을 소유한 계정 이름이고, 뒤는 파일에 지정된 그룹 이름입니다. 그룹은 여러 계정에 같은 권한을 주려고 계정을 묶어 둔 겁니다.

소유자라면 첫 세 칸을 봅니다. 소유자가 아니면서 이 그룹에 속하면 가운데 세 칸을 봅니다. 나머지 사용자는 끝 세 칸을 봅니다.

`r`은 읽기, `w`는 쓰기, `x`는 실행입니다. 소유자 `app`의 권한은 `rw-`입니다. 끝의 `-`는 **실행 권한이 없다**는 뜻입니다.

서버의 작업 폴더에서 `u+x`로 소유자(`u`)에게만 실행 권한(`x`)을 더합니다. `ls` 매뉴얼의 형식과 위 스크립트에 따른 예시입니다.

```console
$ chmod u+x hello.sh
$ ls -l hello.sh
-rwxr--r-- ... app app ... hello.sh
$ ./hello.sh
hello
```

첫 묶음만 `rw-`에서 `rwx`로 바뀌었습니다.

## 755는 세 묶음을 숫자로 쓴 겁니다

이번에는 세 묶음에 모두 `x`를 줍니다. 서버의 작업 폴더에서 권한을 숫자 세 자리로 한꺼번에 정합니다. `ls` 매뉴얼의 형식을 따른 예시입니다.

```console
$ chmod 755 hello.sh
$ ls -l hello.sh
-rwxr-xr-x ... app app ... hello.sh
```

한 묶음에서 권한이 있으면 1, 없으면 0으로 씁니다. 이렇게 0과 1로 수를 쓰는 방법이 이진법입니다. 맨 오른쪽 자리의 값은 1입니다. 왼쪽으로 한 칸 갈 때마다 자릿값이 두 배가 됩니다.

그래서 읽기만 있으면 `100`(4), 쓰기만 있으면 `010`(2), 실행만 있으면 `001`(1)입니다. **1이 있는 자리의 값만 더합니다.** 합은 0부터 7까지입니다. 8진수는 이 여덟 숫자를 쓰므로 한 묶음이 한 자리에 딱 맞습니다.

```bits
title: rwxr-xr-x를 숫자로 읽는 법
rows:
  - cells: [r, w, x, r, "-", x, r, "-", x]
    groups:
      - { n: 3, t: 소유자, tone: blue }
      - { n: 3, t: 그룹, tone: green }
      - { n: 3, t: 나머지, tone: orange }
  - cells: [4, 2, 1, 4, 0, 1, 4, 0, 1]
    groups:
      - { n: 3, t: "4 + 2 + 1 = 7", tone: blue }
      - { n: 3, t: "4 + 1 = 5", tone: green }
      - { n: 3, t: "4 + 1 = 5", tone: orange }
```

`755`에서도 쓰기 권한은 소유자에게만 있습니다. 실행 권한은 셋 다 있지만, 파일이 `755`여도 다른 일반 계정은 이 경로로 실행할 수 없습니다. `mktemp -d`로 만든 폴더에는 소유자만 들어갈 수 있기 때문입니다.

아래에서 실행 권한을 세 군데 다 빼 보세요. 각 자리에서 1씩 빠져 `644`가 됩니다. 맨 처음에 본 `rw-r--r--`입니다.

```widget
title: 실행 권한을 빼면 숫자가 어떻게 바뀔까요?
name: chmod
value: 755
```

나만 읽고 고칠 메모라면 뒤 두 묶음에서 읽기 권한도 뺍니다. `---`는 0이니 `600`입니다.

## 파일 이름이 보이는데 왜 열리지 않을까요?

폴더에서 `r`은 안에 든 파일의 이름을 읽는 권한입니다. `cd`로 폴더에 들어가거나 그 안에서 이름으로 파일을 찾으려면 `x`가 필요합니다.

서버의 작업 폴더에서 `box` 폴더를 만들고 안에 `note`를 씁니다. 파일은 소유자가 읽고 쓸 수 있게 둡니다.

```bash
mkdir -m 700 box &&
printf 'hello\n' > box/note &&
chmod 600 box/note
```

서버의 같은 폴더에서 `box`의 권한만 바꿉니다. `ls -ld`로 폴더 자체의 권한을, `ls -1`로 이름 목록을 봅니다. `command ls`는 셸에서 `ls`에 미리 붙여 둔 색상 옵션 등을 건너뜁니다.

```bash
chmod 400 box
ls -ld box
command ls -1 box
cat box/note
chmod 100 box
ls -ld box
command ls -1 box
cat box/note
```

두 경우 모두 파일과 폴더의 소유자가 실행합니다. 아래는 `ls`와 `path_resolution` 매뉴얼을 따른 예시입니다.

```compare
title: note에 읽기 권한이 있는 소유자가 본 결과
panels:
  - t: "400 (dr--------)"
    tone: orange
    steps:
      - t: "ls -1 box"
        d: note가 보입니다
      - t: "cat box/note"
        d: Permission denied
        tone: red
  - t: "100 (d--x------)"
    tone: blue
    steps:
      - t: "ls -1 box"
        d: Permission denied
        tone: red
      - t: "cat box/note"
        d: hello가 나옵니다
        tone: green
```

경로에 폴더가 여러 개라면 지나가는 폴더마다 `x`가 있어야 합니다.

서버의 작업 폴더에서 `box`를 처음 권한으로 되돌립니다. `ls` 매뉴얼의 형식과 연습 파일을 따른 예시입니다.

```console
$ chmod 700 box
$ ls -ld box
drwx------ ... box
$ command ls -1 box
note
$ cat box/note
hello
```

파일을 만들거나 지울 때는 폴더 안의 이름 목록이 달라집니다. 그래서 폴더에 `x`와 함께 `w`도 필요합니다.

서버에서 여럿이 쓰는 `/tmp`의 권한도 봅니다. `ls`와 `chmod` 매뉴얼을 따른 예시입니다.

```console
$ ls -ld /tmp
drwxrwxrwt ... /tmp
```

끝에 `x` 대신 `t`가 보이면 `x`와 함께 sticky bit가 켜져 있습니다. 이때 일반 사용자는 파일이나 폴더 중 하나라도 소유해야 그 파일을 지우거나 이름을 바꿀 수 있습니다.

## 소유자가 잘못됐다면

이번에는 메모 파일의 소유자가 관리자 계정인 `root`입니다.

소유자를 바꾸는 명령은 `chown`입니다. 일반 계정에는 파일 소유자를 바꿀 권한이 없습니다. 여기서는 `sudo`로 허가받은 명령을 `root` 권한으로 실행합니다.

시험 서버에서 `sudo chown`이 허용된 경우만 따라 합니다. 같은 작업 폴더에 새 메모를 만듭니다.

```bash
printf 'hello\n' > note &&
chmod 600 note &&
sudo chown root:root note
```

서버의 작업 폴더에서 일반 계정으로 메모를 읽어 봅니다. `ls`와 `cat` 매뉴얼의 형식을 따른 예시입니다.

```console
$ ls -l note
-rw------- ... root root ... note
$ cat note
cat: note: Permission denied
```

`600`의 첫 자리 6은 `root`의 권한입니다. 서버의 같은 폴더에서 소유자와 그룹을 지금 계정으로 바꾸고 다시 읽습니다. `id -un`과 `id -gn`은 지금 계정과 기본 그룹의 이름을 출력합니다. 콜론 앞이 새 소유자, 뒤가 새 그룹입니다. 계정 이름이 `app`일 때 `ls` 매뉴얼과 메모 내용을 따른 예시입니다.

```console
$ sudo chown "$(id -un):$(id -gn)" note
$ ls -l note
-rw------- ... app app ... note
$ cat note
hello
```

권한은 그대로 `600`이지만 이제 `app`이 메모를 읽고 고칠 수 있습니다.

실습을 마치면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

> [!WARNING]
> 공유 폴더에서 `hello.sh`에 `777`을 주면 파일에 접근할 수 있는 다른 계정도 내용을 고칠 수 있습니다. 누군가 명령을 한 줄 더 넣으면 다음에 실행할 때 그 명령도 내 권한으로 돌아갑니다.
