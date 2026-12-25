---
title: "Ctrl-C는 누가 받아서 프로그램을 멈출까"
description: "Ctrl-C, Ctrl-Z, Ctrl-D, Ctrl-S를 프로그램보다 먼저 받는 커널의 터미널 설정을 stty로 읽고, 멈춘 화면을 되돌립니다."
category: linux
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "터미널에서 친 Ctrl-C, Ctrl-Z, Ctrl-\\는 커널의 터미널 드라이버가 먼저 받습니다. isig 설정이 켜져 있으면 SIGINT, SIGTSTP, SIGQUIT 신호로 바꿔 포그라운드 작업에 보냅니다."
  - "icanon 설정이 켜져 있으면 Enter를 칠 때까지 커널이 줄을 모으며 Backspace와 Ctrl-W를 처리합니다. 줄 첫머리의 Ctrl-D는 입력의 끝이 됩니다."
  - "ixon 설정이 켜진 터미널에서 Ctrl-S로 멈춘 화면은 Ctrl-Q로 풉니다. vim처럼 isig를 끈 프로그램에는 Ctrl-C가 신호가 아니라 글자로 갑니다."
tags: [터미널, stty, termios, Ctrl-C, SIGINT, vim]
needs: [signals, ssh-hangup]
next: [pipe-buffering, container-pid1]
sources:
  - { t: "Linux 매뉴얼: termios(3), 특수 문자와 canonical 모드", u: "https://man7.org/linux/man-pages/man3/termios.3.html" }
  - { t: "Linux 매뉴얼: stty(1), -a, -g, sane", u: "https://man7.org/linux/man-pages/man1/stty.1.html" }
  - { t: "리눅스 6.12 소스: n_tty가 특수 문자를 처리하는 곳", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/tty/n_tty.c#L1354-L1373" }
  - { t: "vim 9.2.1588 소스: 터미널을 raw 모드로 바꾸는 곳", u: "https://github.com/vim/vim/blob/v9.2.1588/src/os_unix.c#L3821-L3830" }
  - { t: "Julia Evans, 터미널의 ASCII 제어 문자", u: "https://jvns.ca/blog/2024/10/31/ascii-control-characters/" }
---

vim에서 고친 파일을 열어 둔 채 Ctrl-C를 누릅니다. vim은 끝나지 않고 맨 아래에 `Type  :qa!  and press <Enter> to abandon all changes and exit Vim`이라는 문장만 띄웁니다. 셸로 돌아와 로그를 보다가 Ctrl-S를 잘못 누르자 화면이 그대로 멈춥니다.

두 일 모두 키를 프로그램보다 먼저 받는 커널의 터미널 설정과 관계가 있습니다. 이 설정을 `stty`로 읽고, 멈춘 화면과 망가진 터미널을 되돌려 봅니다.

## 키는 커널을 먼저 지납니다

Ctrl-C를 누르면 터미널은 ASCII 코드 3번인 바이트 하나를 보냅니다. 이 바이트는 프로그램에 가기 전에 커널의 터미널 드라이버를 지납니다. 그 안에서 입력 바이트를 해석하는 부분이 line discipline이고, 리눅스의 기본값은 `n_tty`입니다.

`n_tty`는 [들어온 바이트를 특수 문자와 견줍니다](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/n_tty.c#L1354-L1373). `isig` 설정이 켜져 있고 바이트가 `intr` 문자와 같으면 `SIGINT` 신호를 보냅니다. 받는 쪽은 그 터미널의 포그라운드 프로세스 그룹, 즉 지금 앞에서 실행 중인 작업입니다. 파이프로 이은 명령이라면 그 프로세스 모두가 받습니다. 바이트 3은 프로그램에 넘기지 않습니다. 신호를 받은 뒤의 일은 [신호를 다룬 글](/posts/signals/)에 있습니다.

```compare
title: Ctrl-C가 보낸 바이트 3이 가는 곳
panels:
  - t: isig 켜짐
    sub: 셸에서 실행한 sleep 100
    tone: green
    steps:
      - 커널 | intr 문자와 같음
      - SIGINT | 포그라운드 작업에 보냄
      - sleep | 기본 동작대로 끝남
  - t: isig 꺼짐
    sub: vim이 실행 중일 때
    tone: blue
    steps:
      - 커널 | 신호로 바꾸지 않음
      - 바이트 3 | 그대로 vim이 읽음
      - vim | 스스로 판단해 안내만 띄움
```

## stty -a로 키와 설정을 읽습니다

리눅스 PC나 SSH로 접속한 서버의 터미널에서 Bash로 `stty -a`를 실행하면 지금 터미널의 설정이 모두 나옵니다. 아래는 GNU coreutils 9.13의 `stty` 소스에 있는 출력 형식과 기본값을 따라 필요한 부분만 남긴 예시입니다.

```console
$ stty -a
...
intr = ^C; quit = ^\; erase = ^?; kill = ^U; eof = ^D; ...
... start = ^Q; stop = ^S; susp = ^Z; rprnt = ^R; werase = ^W; ...
...
... icrnl ixon -ixoff ...
...
isig icanon iexten echo ...
```

`^C`는 Ctrl-C입니다. 이름 앞에 `-`가 붙은 설정은 꺼져 있습니다. [termios(3)](https://man7.org/linux/man-pages/man3/termios.3.html)에 적힌 뜻을 옮기면 아래와 같습니다.

| 키 | stty 이름 | 커널이 하는 일 | 켜져 있어야 할 설정 |
| --- | --- | --- | --- |
| Ctrl-C | `intr` | `SIGINT`를 보냅니다 | `isig` |
| `Ctrl-\` | `quit` | `SIGQUIT`을 보냅니다 | `isig` |
| Ctrl-Z | `susp` | `SIGTSTP`를 보냅니다 | `isig` |
| Ctrl-D | `eof` | 줄 첫머리에서 입력의 끝을 알립니다 | `icanon` |
| Ctrl-W | `werase` | 앞 낱말 하나를 지웁니다 | `icanon`, `iexten` |
| Ctrl-S, Ctrl-Q | `stop`, `start` | 출력을 멈추고, 다시 내보냅니다 | `ixon` |

같은 터미널에서 `sleep 100`을 실행하고 Ctrl-Z를 누른 뒤 `fg`를 칩니다. 다시 실행되면 Ctrl-C로 끝냅니다. Bash 5.3 소스의 작업 상태 형식을 따른 예시입니다.

```console
$ sleep 100
^Z
[1]+  Stopped                 sleep 100
$ fg
sleep 100
^C
```

`SIGTSTP`를 받은 `sleep`은 끝나지 않고 멈추며, `fg`가 이 작업을 다시 포그라운드로 데려옵니다.

## Enter를 치기 전에는 커널이 줄을 들고 있습니다

`icanon`이 켜진 상태를 canonical 모드라고 합니다. 커널이 입력을 줄 단위로 모으고, Enter를 쳐야 프로그램이 그 줄을 읽습니다. 그 전에 Backspace와 Ctrl-W로 고치는 일은 커널이 합니다.

같은 터미널에서 읽은 바이트를 한 글자씩 보여 주는 `od -c`로 확인합니다. `hello wrld`를 치고 Ctrl-W를 눌러 `wrld`를 지운 뒤, `world`를 치고 Enter를 누릅니다. 새 줄에서 Ctrl-D를 누르면 결과가 나옵니다. coreutils 9.13의 `od` 시험 코드에 나온 출력 형식을 따른 예시입니다.

```console
$ od -c
hello world
0000000   h   e   l   l   o       w   o   r   l   d  \n
0000014
```

```seq
title: canonical 모드에서 od가 읽는 때
actors: [키보드, 커널, od]
msgs:
  - { from: 키보드, to: 커널, t: hello wrld }
  - { from: 키보드, to: 커널, t: Ctrl-W }
  - { note: 아직 줄 안이라 wrld를 지움, at: 커널, tone: blue }
  - { from: 키보드, to: 커널, t: world와 Enter }
  - { from: 커널, to: od, t: "hello world\\n", d: "read()가 한 줄을 받음", tone: green }
  - { from: 키보드, to: 커널, t: 새 줄에서 Ctrl-D }
  - { from: 커널, to: od, t: 입력의 끝, d: "read()가 0을 돌려줌" }
  - { note: 받은 12바이트를 출력, at: od }
```

`od`가 받은 바이트에는 지운 `wrld`가 없습니다. 마지막 줄의 `0000014`는 8진수로 쓴 바이트 수 12입니다. Bash 프롬프트에서 누른 Ctrl-W는 커널이 아니라 Bash가 처리합니다. Bash는 readline 라이브러리로 canonical 모드를 끄고 줄 편집을 직접 합니다.

## isig를 끄면 Ctrl-C는 글자가 됩니다

같은 터미널에서 지금 설정을 변수에 저장해 두고 `isig`를 끕니다. `stty -g`는 `stty`가 다시 읽을 수 있는 형식으로 설정을 출력합니다.

```console
$ saved=$(stty -g)
$ stty -isig
```

이 상태에서 `od -c`를 실행하고 Ctrl-C, Enter, Ctrl-D를 차례로 누릅니다. `od` 시험 코드의 형식과 termios(3)의 `ECHOCTL` 설명을 따른 예시입니다.

```console
$ od -c
^C
0000000 003  \n
0000002
```

`od`가 바이트 3을 받았습니다. 화면의 `^C`는 커널이 입력을 화면에 되돌려 보여 준 것입니다. 같은 터미널에서 설정을 되돌리고 확인합니다.

```console
$ stty "$saved"
$ stty -a | grep -o -- '-*isig'
isig
```

vim도 [실행 중에 같은 일을 합니다](https://github.com/vim/vim/blob/v9.2.1588/src/os_unix.c#L3821-L3830). `icanon`, `echo`, `isig`를 끄고 기본 설정에서는 `ixon`도 끕니다. 그래서 vim은 Ctrl-C를 글자로 받아 직접 처리하고, Ctrl-S에도 화면이 멈추지 않습니다.

## 멈춘 화면과 망가진 터미널을 되돌립니다

Ctrl-S로 멈춘 화면은 Ctrl-Q로 풉니다. 멈춘 것은 출력뿐이라 그동안 친 키는 사라지지 않고 입력으로 쌓입니다. 화면에 쓰려던 프로그램은 쓰는 자리에서 기다립니다. 명령을 치고 Enter를 눌렀다면 화면에 보이지 않았어도, 셸이 그 줄을 읽는 대로 실행됩니다.

Ctrl-S를 자주 잘못 누른다면 `stty -ixon`으로 지금 터미널의 멈춤 기능을 끕니다. 되돌릴 때는 같은 터미널에서 `stty ixon`을 실행하고 확인합니다.

```console
$ stty ixon
$ stty -a | grep -o -- '-*ixon'
ixon
```

`stty sane`은 `ixon`을 되돌리지 않습니다. [stty(1)](https://man7.org/linux/man-pages/man1/stty.1.html)이 `sane`으로 바꾸는 설정 목록에 `ixon`이 없기 때문입니다.

> [!TIP]
> 프로그램이 터미널 설정을 바꾼 채 죽으면 친 글자가 안 보이거나 Enter가 듣지 않을 수 있습니다. 이때는 안 보여도 `stty sane`을 치고 Ctrl-J를 누릅니다. Enter가 보내는 CR(캐리지 리턴, 바이트 13)을 줄바꿈으로 바꾸는 `icrnl`이 꺼져 있어도 Ctrl-J는 줄바꿈 문자 자체입니다.
