---
title: "2>&1은 무슨 뜻일까"
description: "터미널에서 리다이렉션 순서에 따라 오류가 화면에 남거나 파일에 들어가는 이유를 살펴봅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "`2>&1`은 표준 오류(2번)를 그 순간 표준 출력(1번)이 가는 곳으로 보냅니다."
  - "`>a 2>&1`은 둘 다 파일 a에 씁니다."
  - "처음에 1번이 화면을 가리키면 `2>&1 >b`에서 오류는 화면에 남습니다."
tags: [Bash, 리다이렉션, 파일 디스크립터, 표준 오류, tee, pipefail]
needs: [first-commands]
next: [everything-is-a-file, exit-256, pipe-buffering]
sources:
  - { t: "Bash 매뉴얼, 리다이렉션과 파이프라인", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
  - { t: "GNU Coreutils 9.13 소스, cat의 오류 처리와 종료 코드", u: "https://raw.githubusercontent.com/coreutils/coreutils/v9.13/src/cat.c" }
  - { t: "GNU Coreutils 매뉴얼, tee(1)", u: "https://man7.org/linux/man-pages/man1/tee.1.html" }
  - { t: "Cronie 매뉴얼, crontab(5)", u: "https://man7.org/linux/man-pages/man5/crontab.5.html" }
  - { t: "Cronie 1.8.0 소스, 작업의 표준 출력과 표준 오류", u: "https://github.com/cronie-crond/cronie/blob/cronie-1.8.0/src/do_command.c#L248-L260" }
---

밤마다 명령을 실행하려고 cron에 작업을 예약합니다. 아침에 결과를 보려고 명령 끝에 `> app.log 2>&1`을 복사해 붙입니다. `> app.log`만 쓰면 어떻게 될까요?

## 파일에는 오류 한 줄이 빠졌습니다

연습용 리눅스 서버의 터미널에서 Bash를 엽니다. Bash는 명령을 읽고 실행하는 셸입니다. 빈 작업 폴더를 만들고 그 안으로 이동합니다. 두 단계 중 하나라도 실패하면 멈춥니다. 오류 문구는 영어로 맞추고 뒤에서 비교할 `pipefail` 옵션은 먼저 꺼 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
export LC_ALL=C &&
set +o pipefail
```

서버의 새 작업 폴더에서 `ok`를 만들고 `cat`으로 두 파일을 차례로 읽습니다. 두 번째 파일 `missing`은 일부러 만들지 않습니다. GNU `cat`과 glibc 소스의 오류 형식을 따른 예시입니다.

```console
$ echo hello >ok
$ cat ok missing >app.log
cat: missing: No such file or directory
$ cat app.log
hello
```

`missing`을 찾지 못했다는 말은 화면에 나왔습니다. 정작 아침에 열어 볼 `app.log`에는 `hello`만 남았습니다.

프로그램은 보통 세 통로를 열어 둔 채 시작합니다. 프로그램이 열린 파일이나 통로를 구별할 때 쓰는 번호를 **파일 디스크립터**라고 합니다.

| 번호 | 이름 | 세 통로가 터미널에 연결됐을 때 |
| --- | --- | --- |
| 0 | 표준 입력 | 키보드로 친 글자를 읽습니다 |
| 1 | 표준 출력 | `hello`를 화면에 씁니다 |
| 2 | 표준 오류 | 파일을 찾지 못한 이유를 화면에 씁니다 |

평소에는 1번과 2번이 같은 화면에 나오니 구별하기 어렵습니다. `>app.log`를 생략 없이 쓰면 `1>app.log`입니다. 1번만 파일로 가고 2번은 그대로 화면으로 갑니다.

이렇게 입력을 읽어 올 곳이나 출력을 보낼 곳을 바꾸는 일을 리다이렉션이라고 합니다. 같은 서버의 작업 폴더에서 `>` 앞에 2를 붙여 오류만 모읍니다. Bash 매뉴얼과 GNU `cat` 소스를 따른 예시입니다.

```console
$ cat ok missing 2>err.log
hello
$ cat err.log
cat: missing: No such file or directory
```

## 2번은 언제 1번을 복사할까

같은 서버의 작업 폴더에서 두 줄을 파일 `a`에 담아 봅니다. 순서를 바꾼 결과는 새 파일 `b`에 씁니다. Bash 매뉴얼과 GNU `cat` 소스를 따른 예시입니다.

```console
$ cat ok missing >a 2>&1
$ cat a
hello
cat: missing: No such file or directory
$ cat ok missing 2>&1 >b
cat: missing: No such file or directory
$ cat b
hello
```

셸은 `cat`을 실행하기 전에 리다이렉션을 **왼쪽부터 하나씩** 처리합니다.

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
  - t: "`2>&1 >b`"
    tone: orange
    steps:
      - 시작 | 1 → 화면　2 → 화면
      - t: "`2>&1`"
        d: "1 → 화면　2 → 화면"
      - t: "`>b`"
        d: "1 → 파일 b　2 → 화면"
        tone: orange
```

`2>&1 >b`에서는 복사할 때 1번이 아직 화면을 가리킵니다. 나중에 1번이 파일로 바뀌어도 2번이 따라가지는 않습니다.

> [!WARNING]
> `>app.log`는 명령을 실행하기 전에 기존 파일을 비웁니다. 어제 기록 아래에 오늘 결과를 덧붙이려면 `>>app.log 2>&1`을 씁니다.

같은 서버에서 결과만 버리려면 1번을 `/dev/null`로 보냅니다. 이 특수 파일은 쓰는 대로 내용을 버립니다. Linux null(4) 매뉴얼과 GNU `cat` 소스를 따른 예시입니다.

```console
$ cat ok missing >/dev/null
cat: missing: No such file or directory
```

## 화면에서도 보고 파일에도 남기려면

파이프 기호 `|`는 왼쪽 명령의 표준 출력을 오른쪽 명령의 표준 입력에 연결합니다. `tee`는 받은 내용을 표준 출력과 파일 양쪽에 씁니다. 여기서는 표준 출력이 화면으로 갑니다.

> [!WARNING]
> `tee app.log`도 기존 파일을 비웁니다. 앞선 기록을 남기려면 `tee -a app.log`로 덧붙입니다.

```tree
title: "터미널에서 `cat ok missing | tee -a app.log`를 실행하면"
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
            - { t: app.log, d: hello 한 줄 추가 }
    - t: 2번 표준 오류
      d: missing 오류
      tone: orange
      children:
        - { t: 화면, d: missing 오류, tone: orange }
```

화면에 두 줄이 다 보여도 `tee`가 받은 줄은 하나뿐입니다. 오류까지 넘기려면 `|` 바로 앞에 `2>&1`을 붙입니다. 셸이 파이프를 먼저 연결하므로 이때 1번은 이미 파이프를 가리킵니다.

같은 서버에서 첫 실습의 `app.log`에 두 줄을 덧붙입니다. `echo $?`로 방금 파이프로 이은 명령 전체의 종료 코드를 확인합니다. 종료 코드가 0이면 성공이고 0이 아니면 실패입니다. Bash와 `tee` 매뉴얼, GNU `cat` 소스를 따른 예시입니다.

```console
$ cat ok missing 2>&1 | tee -a app.log
hello
cat: missing: No such file or directory
$ echo $?
0
$ cat app.log
hello
hello
cat: missing: No such file or directory
```

`app.log`의 첫 `hello`는 첫 실습에서 쓴 줄입니다. 그 아래 두 줄은 `tee`가 덧붙였습니다.

## 파일을 못 읽었는데 왜 성공일까

Bash는 기본적으로 파이프로 이은 명령 중 맨 끝 명령의 종료 코드를 씁니다. 앞에서 `cat`은 실패했지만 끝에서 `tee`가 두 줄을 잘 받아 적어 0이 나왔습니다.

같은 서버의 Bash에서 `pipefail` 옵션을 켜고 종료 코드를 다시 확인합니다. Bash 매뉴얼과 GNU `cat`, glibc 소스를 따른 예시입니다.

```console
$ set -o pipefail
$ cat ok missing 2>&1 | tee -a app.log
hello
cat: missing: No such file or directory
$ echo $?
1
```

화면에 나온 두 줄은 그대로입니다. 이번에는 `cat`이 돌려준 1이 남았습니다. 여러 명령이 실패하면 그중 가장 오른쪽 명령의 종료 코드를 씁니다.

실습을 마치면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 밤에 예약한 작업의 오류는 어디로 갈까

리눅스에서 쓰는 cron의 한 종류인 Cronie를 예로 들어 봅니다. 명령 끝에 `>app.log`만 붙이면 표준 오류는 터미널 대신 Cronie로 갑니다. 메일 전송을 설정했다면 이 오류를 메일로 받을 수 있습니다. `/usr/sbin/sendmail`이 없으면 Cronie는 메일을 보내는 대신 오류를 [시스템 로그(syslog)](https://man7.org/linux/man-pages/man8/cron.8.html)에 기록합니다. 예약 작업을 등록하는 파일을 crontab이라고 합니다. 여기에 `MAILTO=""`를 지정하면 Cronie는 메일을 보내지 않습니다. Debian과 Ubuntu에 기본으로 깔리는 cron은 Cronie가 아니라서 이 동작이 다를 수 있습니다.

Cronie의 기본 셸은 `/bin/sh`입니다. 위 예시처럼 앞 명령의 실패도 종료 코드에 반영하려면 Bash로 스크립트를 실행합니다. 스크립트 안에서 파이프를 쓰기 전에 `set -o pipefail`로 옵션을 켭니다.

아침에 파일에서 결과와 오류를 함께 보려면 처음처럼 명령 끝에 `>app.log 2>&1`을 붙입니다. 어제 기록도 남기려면 `>>app.log 2>&1`을 씁니다.
