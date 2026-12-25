---
title: "명령 뒤에 &를 붙였는데 SSH를 끊으니 복사가 멈췄다"
description: "백그라운드로 보낸 작업에 SIGHUP이 어떻게 전달되는지 살펴보고, nohup을 붙이기 전과 후의 복사 결과를 비교합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "터미널에서 명령 뒤에 `&`를 붙이면 작업은 같은 터미널에 연결된 채 백그라운드에서 실행됩니다."
  - "대화형 Bash가 연결이 끊겼다는 신호(`SIGHUP`)를 받고 종료하면 백그라운드 작업에도 이 신호가 전달될 수 있습니다."
  - "`nohup`은 작업이 `SIGHUP`을 무시하게 하지만 서버의 로그아웃 정책에 따른 종료까지 막지는 못합니다."
tags: [SSH, Bash, 백그라운드, SIGHUP, nohup, disown]
needs: [signals]
next: [systemd-service]
sources:
  - { t: "Bash 매뉴얼, Signals와 Job Control", u: "https://man7.org/linux/man-pages/man1/bash.1.html#SIGNALS" }
  - { t: "Linux 매뉴얼, credentials(7)의 세션과 제어 터미널", u: "https://man7.org/linux/man-pages/man7/credentials.7.html" }
  - { t: "GNU Coreutils 매뉴얼, nohup(1)", u: "https://man7.org/linux/man-pages/man1/nohup.1.html" }
  - { t: "tmux 공식 가이드, 터미널 분리와 다시 연결하기", u: "https://github.com/tmux/tmux/wiki/Getting-Started" }
  - { t: "systemd 매뉴얼, logind.conf의 KillUserProcesses", u: "https://www.freedesktop.org/software/systemd/man/latest/logind.conf.html#KillUserProcesses=" }
---

SSH로 서버에 접속해서 큰 폴더를 다른 디스크로 복사합니다. 오래 걸릴 것 같아 명령 뒤에 `&`를 붙였더니 곧바로 다음 명령을 칠 수 있습니다. 이제 창을 닫아도 복사는 계속될 것 같습니다. 그런데 나중에 다시 접속해 보니 파일은 절반만 복사됐고 작업은 이미 끝났습니다.

## 백그라운드로 보내도 터미널은 같습니다

복사 대신 3초 동안 기다리는 `sleep`을 띄워 봅니다. 리눅스 서버에서 명령을 한 줄씩 입력받는 대화형 Bash를 씁니다. 작업마다 번호를 붙여 관리하는 기능인 작업 제어가 켜진 상태에서 실행합니다.

```console
$ sleep 3 & jobs; ps -o pid,sid,tty,comm -p "$$,$!"
[1] 4318
[1]+  Running                 sleep 3 &
    PID     SID TT       COMMAND
   4217    4217 pts/1    bash
   4318    4217 pts/1    sleep
$ wait "$!"
[1]+  Done                    sleep 3
```

`&`를 붙이면 Bash는 `sleep`이 끝나기 전에 다음 명령인 `jobs`를 실행합니다. 이렇게 뒤에서 돌아가는 작업을 백그라운드 작업이라고 합니다. `jobs`는 **지금 이 Bash가 관리하는 작업 목록**을 보여 줍니다. 여기서는 1번 작업이 실행 중입니다.

`ps`로는 실행 중인 프로그램, 즉 프로세스를 살펴봤습니다. `$$`는 지금 쓰는 Bash의 프로세스 번호(PID)인 4217입니다. `$!`는 방금 백그라운드로 보낸 `sleep`의 PID인 4318입니다. 마지막 줄의 `wait`는 이 프로세스가 끝날 때까지 기다립니다.

두 줄에서 **SID와 TT가 같습니다.** 리눅스는 여러 작업을 세션이라는 단위로 묶습니다. `SID`는 세션 번호입니다. 이 세션에 연결된 터미널을 제어 터미널이라고 합니다. `TT`에 나온 `pts/1`이 그 터미널입니다.

## 터미널을 닫으면 누가 신호를 보낼까

SSH로 터미널을 열면 서버 쪽에도 소프트웨어로 만든 가상 터미널이 생깁니다. 위 예에서 세션을 만든 프로세스는 Bash입니다. Bash의 PID와 세션 번호가 둘 다 4217인 이유입니다.

이제 `sleep` 자리에 복사 작업이 있다고 해 봅니다. 접속이 끊겨 서버 쪽 가상 터미널이 닫히면 [리눅스 커널](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/tty_jobctrl.c#L185-L236)이 Bash에 `SIGHUP`을 보냅니다. 터미널 연결이 끊겼다는 신호입니다.

```seq
title: 대화형 Bash가 SIGHUP을 받고 종료하는 경우
actors: [커널, Bash, 복사 작업]
msgs:
  - { note: 제어 터미널 연결이 끊김, at: 커널 }
  - { from: 커널, to: Bash, t: SIGHUP, d: 세션을 만든 Bash }
  - { note: 작업 목록 확인, at: Bash, tone: blue }
  - { from: Bash, to: 복사 작업, t: SIGHUP, d: 신호 전달을 막지 않은 경우, tone: red }
  - { note: 기본 동작은 종료, at: 복사 작업, tone: red }
```

백그라운드 작업까지 신호가 닿는 건 두 번째 화살표 때문입니다. 대화형 Bash는 `SIGHUP`을 받고 끝나기 전에 자신이 관리하는 작업에 같은 신호를 보냅니다.

직접 `exit`를 입력해서 나갈 때는 다릅니다. 로그인할 때 처음 뜨는 대화형 Bash에서 `huponexit` 옵션을 켜 두면 정상 종료할 때도 작업에 `SIGHUP`을 보냅니다.

## 이미 복사를 시작했다면

아직 접속 중이라면 두 번째 화살표를 끊을 수 있습니다. 작업을 띄운 Bash에서 `jobs`로 번호를 확인합니다. 복사가 1번이라면 `disown %1`로 목록에서 뺍니다. 목록에 남겨 두고 신호 전달만 막으려면 대신 `disown -h %1`을 씁니다.

`disown`은 작업의 입출력 설정을 바꾸지 않습니다. 화면에 나오던 메시지를 파일에 남겨 주지도 않습니다. 나중에 같은 화면에서 계속 작업하려면 처음부터 서버에서 `tmux`를 열고 그 안에서 작업을 시작합니다. `tmux`가 별도 터미널을 유지해 주므로 SSH로 다시 접속해서 그 화면을 이어 쓸 수 있습니다.

## 복사 직전에 신호를 보내 봅니다

복사처럼 키보드 입력이 필요 없는 작업은 처음부터 `SIGHUP`을 무시하게 할 수 있습니다. 먼저 이 신호를 받으면 끝나는 복사 스크립트를 만듭니다. 서버의 같은 Bash에서 아래 블록을 통째로 실행합니다.

```bash
work=$(mktemp -d /tmp/ssh-hangup.XXXXXXXX) && cd "$work" &&
echo hello >original &&
cat >copy.sh <<'EOF'
echo start
kill -HUP "$$"
cp original duplicate && echo done
EOF
```

`copy.sh`를 새 Bash로 실행하면 파일 안의 `$$`는 그 자식 Bash의 번호입니다. 실제로 접속을 끊는 대신 자식이 `start`를 찍고 [자기 자신에게 신호를 보냅니다](/posts/signals/). 이 줄을 지나야 `original`을 `duplicate`로 복사합니다. 복사에 성공하면 `done`을 찍습니다.

> [!WARNING]
> `kill -HUP "$$"` 한 줄만 터미널에 입력하면 지금 쓰는 Bash에 신호가 가서 접속이 끊길 수 있습니다.

서버의 같은 임시 폴더에서 스크립트를 실행합니다. 실습에서는 종료 상태를 확인하려고 `&` 뒤에 `wait "$!"`를 붙입니다.

```console
$ bash copy.sh & wait "$!"
[1] 22
start
[1]+  Hangup                  bash copy.sh
$ echo $?
129
$ ls
copy.sh  original
```

화면에 `start`만 찍히고 `Hangup`이 나왔습니다. `$?`는 바로 앞의 `wait`가 돌려준 값입니다. 여기서 129는 Bash가 128에 `SIGHUP`의 번호 1을 더한 값입니다. 복사본도 없습니다.

## nohup을 붙이면 출력은 어디로 갈까

`nohup`은 `SIGHUP`을 무시하도록 설정하고 명령을 실행합니다. 새 세션을 만들거나 작업을 백그라운드로 보내지는 않습니다. 서버의 같은 폴더에서 `&`는 그대로 두고 앞에 `nohup`만 붙여 다시 실행합니다.

```console
$ nohup bash copy.sh & wait "$!"
[1] 24
nohup: ignoring input and appending output to 'nohup.out'
[1]+  Done                    nohup bash copy.sh
$ echo $?
0
$ ls
copy.sh  duplicate  nohup.out  original
$ cat nohup.out
start
done
$ cat duplicate
hello
```

이번에는 화면에 `start`조차 안 보이지만 종료 상태는 0입니다. [표준 출력](/posts/pipes-redirect/)이 터미널로 향하면 GNU `nohup`은 현재 폴더의 `nohup.out`에 출력을 덧붙입니다. 거기에 쓸 수 없으면 홈 폴더의 `nohup.out`을 열어 봅니다. 여기서는 파일에 `done`까지 남았고 복사본에도 `hello`가 들어 있습니다.

실제로 오래 걸리는 복사를 맡기고 바로 다음 명령을 치려면 `&`까지만 씁니다. `wait "$!"`까지 쓰면 복사가 끝날 때까지 기다리게 됩니다.

실습을 마치면 같은 Bash에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

> [!WARNING]
> 서버가 로그아웃 때 프로세스를 따로 종료할 수도 있습니다. 로그인을 관리하는 systemd-logind에서 내 계정에 `KillUserProcesses=yes`를 적용한 경우가 그 예입니다. 이때는 `nohup`이나 `tmux`를 써도 로그아웃할 때 해당 세션에 속한 프로세스가 종료될 수 있습니다. [Ubuntu 26.04](https://manpages.ubuntu.com/manpages/resolute/man5/logind.conf.5.html)와 [Debian 13](https://manpages.debian.org/trixie/systemd/logind.conf.5.en.html)에서는 이 설정의 기본값이 `no`입니다.
