---
title: "chmod 755의 숫자는 어떻게 나왔을까"
description: "ls -l에 찍힌 rwxr-xr-x를 755로 읽고, 파일과 폴더에 어떤 권한을 줄지 고릅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "읽기(r)는 4, 쓰기(w)는 2, 실행(x)은 1입니다."
  - "소유자, 그룹, 나머지 사용자 순으로 권한을 더해 한 자리씩 적습니다."
  - "rwx는 4 + 2 + 1, r-x는 4 + 1이니 rwxr-xr-x를 숫자로 쓰면 755입니다."
tags: [chmod, 파일 권한, ls, chown, "755"]
needs: [first-commands]
next: [readonly-overwritten, tmp-first]
sources:
  - { t: "POSIX: ls의 출력 형식", u: "https://man7.org/linux/man-pages/man1/ls.1p.html" }
  - { t: "GNU Coreutils: chmod(1)", u: "https://man7.org/linux/man-pages/man1/chmod.1.html" }
  - { t: "GNU Coreutils: chown(1)", u: "https://man7.org/linux/man-pages/man1/chown.1.html" }
  - { t: "Linux 매뉴얼: inode(7)의 파일 권한", u: "https://man7.org/linux/man-pages/man7/inode.7.html" }
  - { t: "리눅스 소스: 파일을 만들고 지울 때 권한을 확인하는 코드", u: "https://github.com/torvalds/linux/blob/master/fs/namei.c" }
---

`Permission denied`. 방금 만든 파일을 실행했더니 권한이 없다고 나옵니다. 열어서 내용을 고칠 수도 있는데 왜 실행은 안 될까요?

```console
$ ./hello.sh
bash: ./hello.sh: Permission denied
$ ls -l hello.sh
-rw-r--r-- 1 app app 21 Dec 24 15:54 hello.sh
```

## 앞쪽 10칸에서 내 권한을 찾습니다

맨 앞 한 칸은 파일 종류입니다. `-`는 일반 파일, `d`는 폴더입니다. 그 뒤 아홉 칸을 셋씩 끊어 읽으면 `rw-`, `r--`, `r--`입니다.

어느 세 칸이 내 권한일까요? 숫자 1 옆에 `app`이 두 번 나옵니다. 앞은 파일을 소유한 계정 이름이고, 뒤는 파일에 지정된 그룹 이름입니다. 그룹은 여러 계정에 같은 권한을 주려고 계정을 묶어 둔 겁니다.

소유자라면 첫 세 칸을 봅니다. 소유자가 아니면서 이 그룹에 속하면 가운데 세 칸을 봅니다. 나머지 사용자는 끝 세 칸을 봅니다.

`r`은 읽기, `w`는 쓰기, `x`는 실행입니다. 권한이 빠진 자리에는 `-`가 찍힙니다. 지금 명령을 친 계정이 `app`이라면 내 권한은 `rw-`입니다. 마지막에 **실행 권한 하나가 빠졌습니다.**

```console
$ chmod u+x hello.sh
$ ./hello.sh
hello
```

`chmod`는 권한을 바꾸는 명령입니다. `u+x`는 소유자(`u`)에게 실행 권한(`x`)을 더하라는 뜻입니다. 다른 두 묶음은 그대로입니다.

## 755는 세 묶음을 숫자로 쓴 겁니다

모든 사용자가 이 파일을 실행해야 한다면 세 묶음에 모두 `x`가 필요합니다. 이때는 권한을 숫자 세 자리로 한꺼번에 정할 수 있습니다.

```console
$ chmod 755 hello.sh
$ ls -l hello.sh
-rwxr-xr-x 1 app app 21 Dec 24 15:54 hello.sh
```

한 묶음 안에서 **읽기는 4, 쓰기는 2, 실행은 1**로 셉니다. 글자가 있는 자리만 더합니다.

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

이제 누구나 읽고 실행할 수 있지만 내용을 고칠 수 있는 사람은 소유자뿐입니다.

아래에서 실행 권한을 세 군데 다 빼 보세요. 각 자리에서 1씩 빠져 `644`가 됩니다. 맨 처음에 본 `rw-r--r--`입니다.

```widget
title: 실행 권한을 빼면 숫자가 어떻게 바뀔까요?
name: chmod
value: 755
```

다른 사람도 읽어야 하는 안내문이라면 `644`가 알맞습니다. 나만 읽고 고칠 메모라면 그룹과 나머지 사용자의 읽기 권한도 뺍니다. 아무 권한도 없는 `---`는 0이니 `600`입니다.

## 파일 이름이 보이는데 왜 열리지 않을까요?

폴더에서 `r`은 안에 든 파일의 이름을 읽는 권한입니다. `cd`로 폴더에 들어가거나 그 안에서 이름으로 파일을 찾으려면 `x`가 필요합니다.

`box` 폴더에 누구나 읽을 수 있는 `note` 파일이 있습니다. 파일은 그대로 두고 폴더 권한만 바꿔 봅니다. 왼쪽은 소유자에게 `r`만, 오른쪽은 `x`만 줬을 때입니다.

```compare
title: 폴더 권한에 따라 달라지는 두 명령의 결과
panels:
  - t: "400 (r--)"
    tone: orange
    steps:
      - t: "ls box"
        d: note가 보입니다
      - t: "cat box/note"
        d: Permission denied
        tone: red
  - t: "100 (--x)"
    tone: blue
    steps:
      - t: "ls box"
        d: Permission denied
        tone: red
      - t: "cat box/note"
        d: hello가 나옵니다
        tone: green
```

그래서 `cat box/note`가 막히면 파일만 살펴봐서는 원인을 놓치기 쉽습니다. `ls -ld box`로 폴더 자체의 권한도 봅니다. 경로에 폴더가 여러 개라면 지나가는 폴더마다 `x`가 있어야 합니다.

파일을 만들거나 지울 때는 폴더 안의 이름 목록이 달라집니다. 그래서 폴더에 `x`와 함께 `w`도 필요합니다. 파일에 쓰기 권한이 있어도 폴더에 쓰기 권한이 없으면 그 파일을 지울 수 없습니다.

특수 권한이 붙으면 `x` 자리에 다른 글자가 보이기도 합니다. 소유자의 `x` 자리에 `s`가 보이면 setuid가 켜져 있습니다. 이 권한이 적용되면 프로그램은 파일 소유자의 권한으로 실행됩니다. `/tmp`처럼 여럿이 쓰는 폴더에서 맨 끝에 보이는 `t`는 sticky bit입니다. 이때 일반 사용자는 파일이나 폴더 중 하나라도 소유해야 그 파일을 지우거나 이름을 바꿀 수 있습니다.

## 소유자가 잘못됐다면

`app` 계정으로 메모 파일을 열었더니 또 `Permission denied`가 나옵니다. `ls -l`로 보니 권한은 `600`이고 소유자는 `root`입니다. 이때 첫 자리 6은 `root`의 권한입니다.

소유자를 바꾸는 명령은 `chown`입니다. 관리자가 `sudo chown app:app note`를 실행하면 소유자와 그룹이 모두 `app`으로 바뀝니다. 이제 `app`이 메모를 읽고 고칠 수 있습니다.

> [!WARNING]
> `hello.sh`를 실행하려고 `chmod 777 hello.sh`를 쓰면 다른 계정에도 쓰기 권한이 생깁니다. 누군가 파일에 명령을 한 줄 더 넣으면 다음에 실행할 때 그 명령도 내 권한으로 돌아갑니다.
