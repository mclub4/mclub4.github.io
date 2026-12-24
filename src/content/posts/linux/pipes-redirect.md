---
title: "2>&1은 무슨 뜻일까"
description: "같은 명령인데도 2>&1을 앞에 쓰면 오류가 화면에 남고 뒤에 쓰면 파일에 들어가는 이유를 살펴봅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`2>&1`은 표준 오류(2번)를 그 순간 표준 출력(1번)이 가는 곳으로 보냅니다."
  - "`>a 2>&1`은 둘 다 파일 a에 씁니다. 터미널에서 `2>&1 >a`로 순서를 바꾸면 오류는 화면에 남습니다."
tags: [Bash, 리다이렉션, 파일 디스크립터, 표준 오류, tee, pipefail]
needs: [first-commands]
next: [everything-is-a-file, exit-256]
sources:
  - { t: "POSIX unistd.h 표준 입출력 번호", u: "https://man7.org/linux/man-pages/man0/unistd.h.0p.html" }
  - { t: "GNU Bash 매뉴얼 3.6 Redirections, 3.2.3 Pipelines, 4.3.1 The Set Builtin", u: "https://www.gnu.org/software/bash/manual/bash.pdf" }
  - { t: "Bash 소스 코드 redir.c", u: "https://sources.debian.org/src/bash/4.3-11%2Bdeb8u1/redir.c/" }
  - { t: "GNU Coreutils 매뉴얼 17.1 tee", u: "https://www.gnu.org/software/coreutils/manual/coreutils.html#tee-invocation" }
  - { t: "Linux 매뉴얼 null(4)", u: "https://man7.org/linux/man-pages/man4/null.4.html" }
---

밤마다 명령을 실행해 주는 cron에 작업을 등록합니다. 아침에 결과를 보려고 명령 끝에 `> app.log 2>&1`을 복사해 붙입니다. `> app.log`만 써도 파일에 저장될 텐데, 뒤에 붙은 `2>&1`은 무슨 일을 할까요?

## 파일에는 오류 한 줄이 빠졌습니다

빈 폴더에서 Bash를 열고 `ok`라는 파일을 하나 만듭니다. `cat`으로 파일 두 개를 차례로 읽어 봅니다. 두 번째 파일 `missing`은 일부러 만들지 않습니다.

```console
$ echo hello >ok
$ cat ok missing >app.log
cat: missing: No such file or directory
$ cat app.log
hello
```

`missing`을 찾지 못했다는 말은 화면에 나왔습니다. 정작 아침에 열어 볼 `app.log`에는 `hello`만 남았습니다.

프로그램은 보통 세 통로를 열어 둔 채 시작합니다. 프로그램이 열린 파일이나 통로를 구별할 때 쓰는 번호를 **파일 디스크립터**라고 합니다.

| 번호 | 이름 | 터미널에서 쓰는 예 |
| --- | --- | --- |
| 0 | 표준 입력 | 키보드로 친 글자를 읽습니다 |
| 1 | 표준 출력 | `hello`를 화면에 씁니다 |
| 2 | 표준 오류 | 파일을 찾지 못한 이유를 화면에 씁니다 |

평소에는 1번과 2번이 같은 화면에 나오니 구별하기 어렵습니다. `>app.log`를 생략 없이 쓰면 `1>app.log`입니다. 1번만 파일로 가고 2번은 그대로 화면으로 갑니다.

이렇게 입력을 읽어 올 곳이나 출력을 보낼 곳을 바꾸는 일을 리다이렉션이라고 합니다. 오류만 따로 모으려면 `>` 앞에 2를 붙입니다.

```console
$ cat ok missing 2>err.log
hello
$ cat err.log
cat: missing: No such file or directory
```

## 2번은 언제 1번을 복사할까

이번에는 두 줄을 한 파일에 담아 봅니다. 순서를 알아보기 쉽게 파일 이름을 `a`로 줄였습니다.

```console
$ cat ok missing >a 2>&1
$ cat a
hello
cat: missing: No such file or directory
$ cat ok missing 2>&1 >a
cat: missing: No such file or directory
$ cat a
hello
```

명령을 읽고 실행하는 프로그램을 셸이라고 합니다. 셸은 `cat`을 실행하기 전에 리다이렉션을 **왼쪽부터 하나씩** 처리합니다.

`2>1`이라 쓰면 2번 출력을 이름이 `1`인 파일에 씁니다. `2>&1`에서 `&`는 뒤의 1을 파일 디스크립터로 읽으라는 표시입니다. 셸은 그 순간 1번이 가리키는 곳을 2번에 복사합니다.

```compare
title: 1번과 2번이 가리키는 곳
panels:
  - t: "`>a 2>&1`"
    tone: blue
    steps:
      - 시작 | 1 → 화면　2 → 화면
      - t: "`>a`"
        d: "1 → 파일 a　2 → 화면"
      - t: "`2>&1`"
        d: "1 → 파일 a　2 → 파일 a"
        tone: blue
  - t: "`2>&1 >a`"
    tone: orange
    steps:
      - 시작 | 1 → 화면　2 → 화면
      - t: "`2>&1`"
        d: "1 → 화면　2 → 화면"
      - t: "`>a`"
        d: "1 → 파일 a　2 → 화면"
        tone: orange
```

`2>&1 >a`에서는 복사할 때 1번이 아직 화면을 가리킵니다. 나중에 1번이 파일로 바뀌어도 2번이 따라가지는 않습니다.

> [!WARNING]
> `>app.log`는 명령을 실행하기 전에 기존 파일을 비웁니다. 어제 기록 아래에 오늘 결과를 덧붙이려면 `>>app.log 2>&1`을 씁니다.

결과는 버리고 오류만 화면에서 보고 싶을 때도 있습니다. `/dev/null`은 쓰는 대로 내용을 버리는 특수 파일입니다.

```console
$ cat ok missing >/dev/null
cat: missing: No such file or directory
```

## 화면에서도 보고 파일에도 남기려면

파이프 기호 `|`는 왼쪽 명령의 표준 출력을 오른쪽 명령의 표준 입력에 연결합니다. 오른쪽에 `tee`를 쓰면 받은 내용을 화면과 파일 양쪽에 씁니다.

```tree
title: "`cat ok missing | tee app.log`에서 두 줄이 가는 곳"
root:
  t: cat
  children:
    - t: 1번 표준 출력
      d: hello
      tone: blue
      children:
        - t: tee
          d: 0번으로 읽음
          tone: blue
          children:
            - { t: 화면, d: hello }
            - { t: app.log, d: hello }
    - t: 2번 표준 오류
      d: missing 오류
      tone: orange
      children:
        - { t: 화면, d: missing 오류, tone: orange }
```

화면에 두 줄이 다 보여도 `tee`가 받은 줄은 하나뿐입니다. 오류까지 넘기려면 `|` 바로 앞에 `2>&1`을 붙입니다. 셸이 파이프를 먼저 연결하므로 이때 1번은 이미 파이프를 가리킵니다.

```console
$ cat ok missing 2>&1 | tee app.log
hello
cat: missing: No such file or directory
$ echo $?
0
$ cat app.log
hello
cat: missing: No such file or directory
```

## 파일을 못 읽었는데 왜 성공일까

셸은 방금 실행한 명령의 성공 여부를 숫자로 알려 줍니다. 이 숫자를 종료 코드라고 부릅니다. `echo $?`로 확인할 수 있습니다. 0이면 성공, 0이 아니면 실패입니다. 그런데 분명히 `missing`을 읽지 못했는데도 0이 나왔습니다.

Bash의 기본 설정에서는 파이프로 이은 명령 중 맨 끝 명령의 종료 코드만 봅니다. 앞에서 `cat`은 실패했지만 끝에서 `tee`는 두 줄을 잘 받아 적었습니다.

앞 명령이 실패해도 스크립트가 알아차리려면 어떻게 할까요? Bash에는 `pipefail`이라는 옵션이 있습니다. 파이프를 쓰기 전에 이 옵션을 켭니다.

```console
$ set -o pipefail
$ cat ok missing 2>&1 | tee app.log
hello
cat: missing: No such file or directory
$ echo $?
1
```

화면에 나온 두 줄은 그대로입니다. 이번에는 `cat`이 돌려준 1이 남았습니다. 여러 명령이 실패하면 그중 가장 오른쪽 명령의 종료 코드를 씁니다.
