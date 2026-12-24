---
title: "메모장에 붙여 넣은 SSH 키가 먹히지 않는 이유"
description: "똑같아 보이는 SSH 개인 키에서 줄 끝의 숨은 문자와 빠진 줄바꿈을 찾아 고칩니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "OpenSSH 개인 키를 저장할 때 줄바꿈이 LF에서 CRLF로 바뀌면 첫 줄부터 읽지 못할 수 있습니다."
  - "첫 줄을 `cat -A`로 봤을 때 끝에 `^M$`가 보이면 `dos2unix`로 고칩니다."
  - "같은 오류가 나도 마지막 줄바꿈이 빠졌다면 맨 끝에 LF를 하나 넣어야 합니다."
tags: [SSH, 개인 키, CRLF, dos2unix, Git]
needs: []
next: [permissions]
sources:
  - { t: "OpenSSH 9.6p1 소스 코드, 개인 키의 시작과 끝을 읽는 부분", u: "https://github.com/openssh/openssh-portable/blob/V_9_6_P1/sshkey.c#L2869-L2897" }
  - { t: "RFC 5234 부록 B.1, CR과 LF의 값", u: "https://www.rfc-editor.org/rfc/rfc5234#appendix-B.1" }
  - { t: "GitLab 문서, SSH 개인 키의 마지막 줄바꿈과 libcrypto 오류", u: "https://docs.gitlab.com/ci/jobs/ssh_keys/#error-error-in-libcrypto" }
  - { t: "Git 설정 매뉴얼, core.autocrlf", u: "https://git-scm.com/docs/git-config#Documentation/git-config.adoc-coreautocrlf" }
  - { t: "Git 속성 매뉴얼, text와 eol", u: "https://git-scm.com/docs/gitattributes" }
---

서버에 접속할 때 쓰던 SSH 개인 키를 메모장에 붙여 넣고 저장했습니다. 원본으로는 접속이 되는데 새로 저장한 파일로는 안 됩니다. 두 파일을 나란히 열어 보니 글자 하나, 줄 하나 다른 데가 없습니다.

## 서버에 접속하지 않고 키만 읽어 봅니다

`ssh-keygen -y`는 개인 키를 읽고 짝이 되는 공개 키를 보여 줍니다. 여기서는 키를 읽을 수 있는지만 확인합니다. 공개 키는 `/dev/null`로 보내고 성공했을 때만 `OK`를 찍습니다.

OpenSSH 9.6p1에서 시험용 키를 만들고 줄 끝만 바꿔 봤습니다. 따라 해 보려면 빈 폴더에서 시작하세요.

```console
$ ssh-keygen -q -t ed25519 -N '' -C test -f key
$ ssh-keygen -y -f key > /dev/null && echo OK
OK
$ sed -i 's/$/\r/' key
$ ssh-keygen -y -f key > /dev/null && echo OK
Load key "key": error in libcrypto
```

처음에는 키를 읽어서 `OK`가 찍혔습니다. 그런데 `sed`로 각 줄 끝에 `\r`을 하나씩 넣자 키를 읽지 못합니다. 오류 문구에는 줄바꿈 얘기가 한마디도 없습니다. 문구는 버전마다 달라서 OpenSSH 10.6p1에서는 `invalid format`이라고 나옵니다.

## 첫 줄 끝의 `^M`은 뭘까

```console
$ file key
key: OpenSSH private key
$ head -n 1 key | cat -A
-----BEGIN OPENSSH PRIVATE KEY-----^M$
```

`file`은 원본에도 똑같이 `OpenSSH private key`라고 답합니다. 그래서 `head -n 1`로 첫 줄만 꺼냈습니다. `cat -A`는 평소 눈에 보이지 않는 문자도 표시합니다. 맨 끝의 `$`는 줄 끝을 가리킵니다. 바로 앞의 **`^M`이 아까 넣은 문자 하나**입니다.

`od -c`로 파일에 든 문자를 하나씩 읽어 봅니다. 첫 줄에서 마지막 7바이트만 남기면 이렇게 보입니다.

```console
$ head -n 1 key | tail -c 7 | od -An -c
   -   -   -   -   -  \r  \n
```

줄을 바꿀 때 리눅스에서는 보통 `\n` 하나를 씁니다. 이 문자를 LF라고 합니다. 윈도우에서 흔히 쓰는 CRLF는 그 앞에 CR(`\r`)이 하나 더 붙습니다. 두 방식 다 편집기에서는 다음 줄로 넘어갈 뿐입니다.

```bits
title: 개인 키 첫 줄의 마지막 다섯 글자와 줄바꿈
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

OpenSSH 9.6p1은 첫 줄이 정해진 문구와 일치하는지 **줄바꿈까지** 대조합니다. 맨 끝 붙임표 바로 뒤에 LF가 와야 하는데 CR이 나왔습니다. 그래서 키 본문을 읽기 전에 첫 줄에서 막힙니다.

## 줄 끝의 CR만 지웁니다

원본은 따로 두고 복사본에서 고칩니다. 이번에는 `sed`에서 줄 끝을 뜻하는 `$` 앞에 `\r`을 적습니다. 그러면 줄 끝에 있는 CR만 골라 지웁니다.

```console
$ sed -i 's/\r$//' key
$ ssh-keygen -y -f key > /dev/null && echo OK
OK
```

`dos2unix`가 설치돼 있다면 `sed` 대신 `dos2unix key`를 써도 됩니다. 두 방법 모두 파일을 직접 고칩니다.

> [!WARNING]
> 실제 개인 키를 확인할 때는 `cat -A key`로 파일 전체를 출력하지 마세요. 화면을 공유하거나 작업 기록을 남길 때 키 본문까지 노출됩니다.

## 첫 줄이 멀쩡해도 같은 오류가 날 수 있습니다

키를 복사할 때 마지막 줄의 붙임표까지만 선택하면 그 뒤의 줄바꿈이 빠집니다. 시험용 키에서 맨 끝의 LF 하나만 빼도 똑같이 `error in libcrypto`가 나왔습니다.

```console
$ tail -c 1 key | od -An -c
   -
```

마지막 문자가 `\n`이면 그대로 둡니다. 위처럼 붙임표로 끝나고 마지막 줄의 문구가 온전하다면 `printf '\n' >> key`로 줄바꿈을 하나 덧붙입니다.

반면 `Permissions 0644 for 'key' are too open.`은 다른 사람도 키를 읽을 수 있다는 경고입니다. 내 소유의 키라면 `chmod 600 key`로 나만 읽고 쓸 수 있게 합니다.

## Bash가 있는데도 없다고 합니다

첫 줄이 `#!/usr/bin/env bash`인 셸 스크립트를 CRLF로 저장하고 리눅스에서 실행해 봅니다.

```console
$ ./hello.sh
/usr/bin/env: 'bash\r': No such file or directory
...
```

첫 줄은 `env`에 Bash를 찾아 실행하라고 알려 줍니다. 리눅스는 LF 앞의 CR까지 프로그램 이름에 붙여 넘깁니다. 그래서 오류 메시지에도 `bash` 뒤에 `\r`이 붙었습니다.

`dos2unix hello.sh`로 고쳤는데 Git에서 파일을 다시 꺼낼 때마다 같은 일이 생길 수도 있습니다. Git 설정이 `core.autocrlf=true`이면 저장소에 LF로 들어 있는 텍스트 파일도 꺼낼 때 CRLF로 바뀔 수 있습니다.

```compare
title: 같은 hello.sh를 Git에서 꺼낸 뒤 첫 줄을 cat -A로 보면
desc: 양쪽 모두 core.autocrlf가 true이고 저장소에는 LF로 들어 있습니다.
panels:
  - t: 별도 규칙 없음
    tone: red
    code: '#!/usr/bin/env bash^M$'
    note: 'env가 찾는 이름은 `bash\r`'
  - t: LF로 지정
    tone: green
    code: '#!/usr/bin/env bash$'
    note: "env가 찾는 이름은 `bash`"
```

저장소 맨 위의 `.gitattributes`에 다음 한 줄을 넣으면 Git이 `.sh` 파일을 꺼낼 때 LF를 씁니다.

```text
*.sh text eol=lf
```

이미 꺼내 둔 스크립트는 `dos2unix`로 한 번 고쳐 둡니다. SSH 개인 키는 Git 저장소에 넣지 않습니다.
