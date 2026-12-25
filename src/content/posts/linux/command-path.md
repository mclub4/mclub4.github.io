---
title: "터미널에선 되는데 왜 정기 작업에선 command not found일까"
description: "Bash가 같은 이름의 실행 파일 두 개 중 어느 쪽을 고르는지 보고, 정기 작업에서도 원하는 파일을 실행해 봅니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "정기 작업의 검색 경로(`PATH`)에 설치 폴더가 빠지면 터미널에서 되던 명령도 `command not found`로 끝날 수 있습니다."
  - "기본 설정의 Bash는 실행 파일을 찾을 때 기억해 둔 경로가 없으면 `PATH`를 앞에서부터 검색합니다."
  - "정기 작업에 실행 파일 경로를 `/`부터 적으면 셸은 `PATH`를 검색하지 않습니다."
tags: [Bash, PATH, command not found, type, hash, 정기 작업]
needs: [first-commands]
next: [package-owner, systemd-service, dynamic-linking]
sources:
  - { t: "GNU Bash 매뉴얼, Command Search and Execution", u: "https://www.gnu.org/software/bash/manual/html_node/Command-Search-and-Execution.html" }
  - { t: "Bash 매뉴얼, type과 hash 내장 명령", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
  - { t: "리눅스 매뉴얼, environ(7)의 환경 변수와 PATH", u: "https://man7.org/linux/man-pages/man7/environ.7.html" }
  - { t: "리눅스 매뉴얼, execvp(3)의 실행 파일 검색", u: "https://man7.org/linux/man-pages/man3/execvp.3.html" }
  - { t: "GNU Coreutils 매뉴얼, env(1)의 -i 옵션", u: "https://man7.org/linux/man-pages/man1/env.1.html" }
---

하루치 주문을 집계하는 프로그램을 설치했습니다. 터미널에서 `day-report`를 치면 보고서가 나옵니다. 그런데 밤마다 돌리는 정기 작업에는 `day-report: command not found`라는 오류만 남습니다. 서버도 계정도 같습니다.

## 같은 파일을 한쪽에서만 찾습니다

Bash는 명령을 읽고 실행하는 셸입니다. 리눅스 터미널에서 실습용 Bash를 하나 엽니다. `--norc`로 개인 설정 파일을 건너뛰고 `HISTFILE`을 비워 명령 기록을 파일에 남기지 않습니다. 실습이 끝나면 이 창에서 `exit`를 쳐서 원래 셸로 돌아갑니다.

```bash
env -i PATH=/usr/bin:/bin HISTFILE= bash --norc
```

새 Bash에서 임시 폴더를 만들고 그 경로를 `work`에 담습니다. 그 안에 `old`와 `new` 두 폴더를 만들고 양쪽에 `day-report`를 하나씩 둡니다. 어느 파일이 실행됐는지 알 수 있게 폴더 이름을 출력하도록 했습니다. 우선 `old` 쪽에만 `chmod +x`로 실행 권한을 줍니다.

```bash
work=$(mktemp -d /tmp/path.XXXXXX) && cd "$work" &&
mkdir old new &&
printf '%s\n' '#!/bin/sh' 'echo old' > old/day-report &&
printf '%s\n' '#!/bin/sh' 'echo new' > new/day-report &&
chmod +x old/day-report
```

`PATH`는 셸이 실행 파일을 찾을 폴더를 콜론(`:`)으로 구분해 적은 목록입니다. 실습용 Bash에서 두 폴더를 목록 앞에 넣고 실행해 봅니다. 임시 폴더 이름은 예시로 바꿨습니다.

```console
$ PATH="$work/new:$work/old:/usr/bin:/bin"
$ echo "$PATH"
/tmp/path.abc123/new:/tmp/path.abc123/old:/usr/bin:/bin
$ day-report
old
```

`new`가 앞에 있는데도 `old`가 나왔습니다. Bash는 `PATH`를 왼쪽부터 검색하다가 **실행 권한이 있는 파일**을 찾으면 멈춥니다. 아직 `new` 쪽에는 실행 권한이 없어 다음 폴더까지 간 겁니다.

프로그램이 시작할 때 물려받는 설정값을 환경 변수라고 합니다. `PATH`도 그중 하나입니다. 처음에 쓴 `env -i`는 물려받은 환경 변수를 모두 비우고 시작하라는 뜻입니다.

이번에는 같은 터미널에서 두 폴더를 뺀 `PATH`만 새 Bash에 넘겨 봅니다. `bash -c`는 뒤에 적은 따옴표 안의 명령을 실행합니다.

```console
$ env -i PATH=/usr/bin:/bin bash -c 'echo "$PATH"; day-report'
/usr/bin:/bin
bash: line 1: day-report: command not found
```

오류 바로 위에 찍힌 폴더는 `/usr/bin`과 `/bin`뿐입니다. 파일은 그대로 있지만 이번 Bash는 `old`를 들여다보지 않았습니다.

정해진 시각에 작업을 시작하는 프로그램을 스케줄러라고 합니다. 터미널에서 `PATH`를 바꿔도 스케줄러가 시작하는 작업에는 그 값이 적용되지 않습니다. Ubuntu 26.04의 cron(패키지 3.0pl1-200ubuntu1)을 예로 들어 봅니다. 작업 목록(crontab)에 `PATH`를 따로 적지 않으면 cron은 작업에 [소스에 정한](https://salsa.debian.org/debian/cron/-/blob/debian/3.0pl1-200/entry.c#L259-L261) `/usr/bin:/bin`만 넘깁니다. **정기 작업으로 실행하는 Bash 스크립트**에서 실패한 명령 바로 앞에 `echo "$PATH"`를 넣어 봅니다. 작업 기록에 찍힌 값과 터미널에서 본 값을 비교해 설치 폴더가 빠졌는지 확인합니다.

## 파일을 찾기 전에 확인하는 두 가지

터미널에서 실행한 `day-report`가 파일이라는 보장은 없습니다. 셸에서 실행할 명령에 이름을 붙여 둔 함수일 수도 있습니다. 실습용 Bash는 먼저 같은 이름의 함수를 찾습니다. 함수가 없으면 `echo`처럼 셸 자체에 들어 있는 내장 명령을 찾습니다.

실습용 Bash에서 파일과 같은 이름으로 함수를 만듭니다. `type -t`는 Bash가 그 이름을 어떤 종류의 명령으로 보는지 알려 줍니다.

```console
$ type -t echo
builtin
$ day-report() { echo shell; }
$ type -t day-report
function
$ day-report
shell
$ unset -f day-report
$ type -t day-report
file
$ day-report
old
```

함수가 있을 때는 `shell`이 나왔습니다. `unset -f`로 함수만 지우자 다시 파일이 실행됐습니다. 터미널에서만 정의한 함수라면 정기 작업의 `PATH`에 폴더를 더해도 그 함수는 생기지 않습니다.

## 첫 줄은 new인데 왜 old가 실행될까

`PATH` 맨 앞에는 처음부터 `new`가 있었습니다. 실습용 Bash의 작업 폴더에서 `new` 쪽에도 실행 권한을 줍니다. 이어서 `type -a`로 같은 이름의 명령을 모두 찾습니다.

```console
$ chmod +x new/day-report
$ type -a day-report
day-report is /tmp/path.abc123/new/day-report
day-report is /tmp/path.abc123/old/day-report
$ day-report
old
```

`type -a`는 지금 찾을 수 있는 후보를 보여 줍니다. 그런데 Bash는 아까 찾은 `old/day-report`의 경로를 기억하고 있습니다. 다음에 같은 명령을 실행할 때 쓰려고 경로를 저장해 두는 곳이 캐시입니다.

```flow
title: 기본 설정의 Bash가 day-report를 찾는 순서
desc: 명령 이름에 /가 없고 별칭도 없을 때입니다.
steps:
  - t: 함수
    next: 없으면
  - t: 내장 명령
    next: 없으면
  - t: 캐시
    d: 앞서 찾은 old/day-report
    tone: orange
    next: 없으면
  - t: PATH 검색
    d: new부터 차례로
    tone: blue
```

지금 쓰는 Bash가 **기억해 둔 경로**는 `hash -t`로 확인합니다. 같은 셸에서 `hash -r`로 캐시를 비우고 다시 실행해 봅니다.

```console
$ hash -t day-report
/tmp/path.abc123/old/day-report
$ day-report
old
$ hash -r
$ day-report
new
$ hash -t day-report
/tmp/path.abc123/new/day-report
```

`PATH`에 값을 다시 넣으면 Bash는 기억해 둔 경로를 모두 지웁니다. 실습용 Bash에서 두 폴더의 순서를 바꿔 봅니다.

```console
$ PATH="$work/old:$work/new:/usr/bin:/bin"
$ type -a day-report
day-report is /tmp/path.abc123/old/day-report
day-report is /tmp/path.abc123/new/day-report
$ day-report
old
```

이번에는 `type -a`의 첫 줄과 실행 결과가 모두 `old`입니다.

## 정기 작업에서 새 파일을 고릅니다

실행할 파일이 하나로 정해져 있다면 정기 작업에 절대 경로를 적습니다. 절대 경로는 맨 위 폴더인 `/`부터 적은 경로입니다. Bash는 명령 이름에 `/`가 들어 있으면 `PATH`를 검색하지 않습니다.

실습용 Bash에서 처음 실패했을 때와 같은 `PATH`로 새 파일을 실행해 봅니다. 큰따옴표 안의 `$work`는 지금 쓰는 Bash가 임시 폴더의 절대 경로로 바꿔 줍니다.

```console
$ env -i PATH=/usr/bin:/bin bash -c "$work/new/day-report"
new
```

같은 폴더에 있는 여러 명령을 이름으로 불러야 한다면 정기 작업에 넘길 `PATH`를 정합니다. 실습용 Bash에서 `new`를 맨 앞에 넣고 처음 실패한 명령을 다시 실행합니다.

```console
$ env -i PATH="$work/new:/usr/bin:/bin" bash -c 'echo "$PATH"; day-report'
/tmp/path.abc123/new:/usr/bin:/bin
new
```

실습이 끝나면 실습용 Bash에서 `cd / && rm -r -- "$work"`로 임시 폴더를 지우고 `exit`를 칩니다.

## crontab에 적는 줄

실제 서버에서는 터미널에서 먼저 프로그램이 설치된 경로를 찾습니다. `command -v`는 지금 셸이 실행할 경로를 한 줄로 알려 줍니다. 함수로 나오면 위의 `unset -f`부터 봅니다. 아래 경로는 `/usr/local/bin`에 설치한 경우의 예입니다.

```console
$ command -v day-report
/usr/local/bin/day-report
```

`crontab -e`로 작업 목록을 열고 두 방법 중 하나만 적습니다. 두 예 모두 매일 새벽 2시에 실행합니다. 첫째는 절대 경로를 적는 방법입니다.

```text
0 2 * * * /usr/local/bin/day-report
```

둘째는 `PATH`를 정하고 이름으로 부르는 방법입니다. `PATH=` 줄은 그 아래에 적은 모든 작업에 적용됩니다.

```text
PATH=/usr/local/bin:/usr/bin:/bin
0 2 * * * day-report
```

[crontab(5)](https://manpages.debian.org/trixie/cron/crontab.5.en.html)에 따르면 이 줄에서는 `$PATH` 같은 변수를 풀어 주지 않습니다. 그래서 필요한 폴더를 모두 그대로 적습니다. 저장한 뒤 다음 실행의 작업 기록에 `command not found`가 다시 나오지 않는지 봅니다.
