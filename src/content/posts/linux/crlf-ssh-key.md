---
title: "메모장에 붙여 넣은 SSH 키가 먹히지 않는 이유"
description: "똑같아 보이는 SSH 개인 키에서 줄 끝의 숨은 문자와 빠진 줄바꿈을 찾아 고칩니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "OpenSSH 형식의 개인 키를 저장할 때 첫 줄의 줄바꿈이 LF에서 CRLF로 바뀌면 키를 읽지 못할 수 있습니다."
  - "실제 키는 `od`로 시작 문구 뒤의 줄바꿈만 확인하고, CRLF라면 복사본에서 줄 끝의 CR을 지웁니다."
  - "끝 문구가 온전하고 그 뒤의 LF만 빠졌다면 복사본 끝에 LF를 하나 붙입니다."
tags: [SSH, 개인 키, CRLF, ssh-keygen, od]
needs: []
next: [permissions]
sources:
  - { t: "OpenSSH 9.6p1 소스, 개인 키의 시작과 끝을 읽는 부분", u: "https://github.com/openssh/openssh-portable/blob/V_9_6_P1/sshkey.c#L2869-L2922" }
  - { t: "OpenSSH 10.6p2 소스, OpenSSL 오류를 바꿔 알리는 부분", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshkey.c#L3454-L3497" }
  - { t: "OpenBSD 매뉴얼, ssh-keygen(1)의 -y 옵션", u: "https://man.openbsd.org/ssh-keygen.1" }
  - { t: "GNU Coreutils 매뉴얼, head(1)의 줄 수와 바이트 수 제한", u: "https://man7.org/linux/man-pages/man1/head.1.html" }
  - { t: "GNU Coreutils 매뉴얼, od(1)의 읽는 범위와 출력 형식", u: "https://man7.org/linux/man-pages/man1/od.1.html" }
---

서버에 접속할 때 쓰던 SSH 개인 키를 메모장에 붙여 넣고 저장했습니다. 원본으로는 접속이 되는데 새로 저장한 파일로는 안 됩니다. 두 파일을 나란히 열어 보니 글자 하나, 줄 하나 다른 데가 없습니다.

## 서버에 접속하지 않고 키만 읽어 봅니다

`ssh-keygen -y`는 개인 키를 읽고 짝이 되는 공개 키를 보여 줍니다. 여기서는 키를 읽을 수 있는지만 확인합니다. 공개 키는 `/dev/null`로 보내고 성공했을 때만 `echo`로 `OK`를 찍습니다.

내 리눅스 PC에서 OpenSSH와 GNU 명령을 씁니다. 새 Bash 창을 열고 빈 작업 폴더를 만듭니다. `umask 077`로 새 파일을 나만 읽고 쓰게 합니다. `set -C`는 `>`로 기존 일반 파일을 덮어쓰지 못하게 합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
umask 077 &&
set -C
```

내 PC의 작업 폴더에서 암호 없는 시험용 키를 만듭니다. `sed`로 줄 끝마다 문자 하나(`\r`)를 더한 복사본도 만듭니다. 이 글의 출력은 OpenSSH 9.6p1 소스의 [키 읽기](https://raw.githubusercontent.com/openssh/openssh-portable/V_9_6_P1/ssh-keygen.c)와 [오류 문구](https://raw.githubusercontent.com/openssh/openssh-portable/V_9_6_P1/ssherr.c), 그리고 명령마다 링크한 매뉴얼의 형식에 맞춘 예시입니다.

```console
$ ssh-keygen -q -t ed25519 -N '' -C test -f original
$ ssh-keygen -y -f original > /dev/null && echo OK
OK
$ sed 's/$/\r/' original > key
$ ssh-keygen -y -f key > /dev/null && echo OK
Load key "key": error in libcrypto
```

원본은 읽었는데 복사본은 읽지 못합니다. 오류 메시지에는 줄바꿈에 관한 설명이 없습니다. 위의 `error in libcrypto`는 OpenSSL 3을 쓰는 OpenSSH 9.6p1의 오류 메시지입니다. OpenSSH 10.4p1부터는 같은 상황에서 [`invalid format`](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshkey.c#L3490-L3494)이 나옵니다. OpenSSL 없이 빌드한 OpenSSH도 같은 메시지를 표시합니다.

## 첫 줄 끝의 `^M`은 뭘까

`^M`은 아까 넣은 `\r`을 화면에 표시한 겁니다. `cat -A`는 평소 눈에 보이지 않는 문자도 표시합니다.

> [!WARNING]
> 첫 줄을 통째로 출력하는 명령은 **시험용 키에만** 씁니다. 실제 키에서 줄바꿈이 모두 사라졌다면 `head -n 1`도 키 본문 전체를 보여 줍니다.

내 PC의 작업 폴더에서 시험용으로 복사한 키의 첫 줄을 확인합니다. 참고한 형식은 [`file`의 판별 규칙](https://github.com/file/file/blob/FILE5_48/magic/Magdir/ssh#L8)과 [`cat` 매뉴얼](https://man7.org/linux/man-pages/man1/cat.1.html)입니다.

```console
$ file key
key: OpenSSH private key
$ head -n 1 key | cat -A
-----BEGIN OPENSSH PRIVATE KEY-----^M$
```

`file`은 첫 줄의 문구만 보고도 `OpenSSH private key`라고 답합니다. 차이는 `cat -A`의 출력 맨 끝에 보입니다. 줄 끝을 뜻하는 `$` 바로 앞에 `^M`이 있습니다.

내 PC에서 시험용 키의 첫 줄 끝을 `od -c`로 한 글자씩 봅니다. 붙임표 다섯 개와 줄바꿈 두 글자를 합쳐 7바이트입니다.

```console
$ head -n 1 key | tail -c 7 | od -An -c
   -   -   -   -   -  \r  \n
```

줄을 바꿀 때 리눅스에서는 보통 `\n` 하나를 씁니다. 이 문자를 LF라고 합니다. 윈도우에서 흔히 쓰는 CRLF는 그 앞에 CR(`\r`)이 하나 더 붙습니다. 편집기가 두 방식 모두 줄바꿈으로 표시하면 눈으로 구별하기 어렵습니다.

```bits
title: OpenSSH 형식의 개인 키 첫 줄 끝
desc: 한 칸이 1바이트입니다. 아래 숫자는 16진수로 적은 값입니다.
rows:
  - label: LF
    cells: ["-", "-", "-", "-", "-", '\n']
    groups:
      - { n: 5, t: "2d 2d 2d 2d 2d" }
      - { n: 1, t: "0a", tone: green }
  - label: CRLF
    cells: ["-", "-", "-", "-", "-", '\r', '\n']
    groups:
      - { n: 5, t: "2d 2d 2d 2d 2d" }
      - { n: 1, t: "0d", tone: red }
      - { n: 1, t: "0a", tone: green }
```

OpenSSH 9.6p1과 10.6p2는 첫 줄을 정해진 문구와 비교할 때 **줄바꿈까지** 확인합니다. 마지막 붙임표 바로 뒤에는 LF가 와야 하는데, 이 복사본에는 CR이 먼저 나옵니다. 그래서 키 본문을 읽기 전에 첫 줄에서 막힙니다.

## 줄 끝의 CR만 지웁니다

[메모장](https://devblogs.microsoft.com/commandline/extended-eol-in-notepad/)은 새로 만든 파일을 CRLF로 저장하고, 상태 표시줄에 `Windows (CRLF)`처럼 지금 파일의 형식을 보여 줍니다. 이 안내에는 줄바꿈 형식을 바꾸는 방법이 나오지 않으므로 아래처럼 리눅스 PC에서 고칩니다.

실제 키라면 시작 문구 바로 뒤만 확인합니다. `BEGIN OPENSSH PRIVATE KEY`는 공백까지 25바이트입니다. 양쪽 붙임표를 다섯 개씩 더하면 35바이트입니다.

내 PC에서 `od`로 35바이트를 건너뛰고 최대 2바이트만 읽습니다. LF 다음에 키 본문이 와도 `grep -o`는 줄바꿈 값만 보여 줍니다. `key` 자리에 확인할 파일 경로를 넣습니다. `grep -o`의 동작은 [`grep` 매뉴얼](https://man7.org/linux/man-pages/man1/grep.1.html)에 있습니다.

```console
$ od -An -tx1 -j35 -N2 key | grep -oE '^ *(0d )?0a'
 0d 0a
```

`0d 0a`는 CRLF이고 `0a`만 보이면 LF입니다. 아무것도 나오지 않으면 이 위치에서 줄바꿈을 찾지 못한 겁니다. 줄바꿈이 모두 사라졌다면 원본에서 다시 복사합니다.

`sed`에서 줄 끝을 뜻하는 `$` 앞에 `\r`을 적으면 줄 끝의 CR만 지웁니다. 내 PC의 작업 폴더에서 시험용 키 `key`를 고쳐 새 파일 `fixed`에 씁니다.

```console
$ sed 's/\r$//' key > fixed
$ od -An -tx1 -j35 -N2 fixed | grep -oE '^ *(0d )?0a'
 0a
$ ssh-keygen -y -f fixed > /dev/null && echo OK
OK
```

## 첫 줄이 멀쩡해도 같은 오류가 날 수 있습니다

키를 복사할 때 마지막 줄의 붙임표까지만 선택하면 그 뒤의 줄바꿈이 빠집니다. OpenSSH는 끝 문구 뒤의 LF까지 확인합니다.

내 PC의 작업 폴더에서 방금 고친 시험용 키의 마지막 1바이트를 봅니다. LF가 맞으면 `head -c -1`로 그 바이트만 뺀 복사본을 만듭니다.

```console
$ tail -c 1 fixed | od -An -c
  \n
$ head -c -1 fixed > no-lf
$ tail -c 1 no-lf | od -An -c
   -
$ ssh-keygen -y -f no-lf > /dev/null && echo OK
Load key "no-lf": error in libcrypto
```

마지막 문자가 `\n`이면 그대로 둡니다. 붙임표라면 끝 문구가 온전한지도 봅니다. 시작 문구에서 `BEGIN`이 `END`로 바뀌니 두 글자 짧은 33바이트입니다.

내 PC에서 복사본의 마지막 33바이트가 끝 문구와 일치하는지 확인합니다.

```console
$ tail -c 33 no-lf | grep -Fx -e '-----END OPENSSH PRIVATE KEY-----'
-----END OPENSSH PRIVATE KEY-----
```

위처럼 끝 문구가 온전하고 LF만 빠졌다면 내 PC에서 복사본 끝에 LF를 하나 붙입니다.

```console
$ printf '\n' >> no-lf
$ tail -c 1 no-lf | od -An -c
  \n
$ ssh-keygen -y -f no-lf > /dev/null && echo OK
OK
```

시험이 끝나면 같은 창에서 `cd / && rm -r -- "$work"`로 시험용 키와 작업 폴더를 지웁니다.
