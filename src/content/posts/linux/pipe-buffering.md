---
title: "tail -f | grep | grep은 왜 아무것도 안 보여 줄까"
description: "로그가 쌓이는데도 파이프 가운데의 grep이 결과를 내보내지 않는 이유를 확인하고, 줄마다 내보내게 고칩니다."
category: linux
level: 1
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "glibc의 stdio로 쓰는 프로그램은 따로 정하지 않으면 표준 출력이 터미널일 때 줄마다, 파이프나 파일일 때 버퍼가 찰 때까지 모았다가 씁니다. 그래서 파이프 가운데의 grep은 걸러 낸 줄을 한참 쥐고 있습니다."
  - "가운데 명령에 `grep --line-buffered`나 `stdbuf -oL`을 붙이면 줄마다 내보냅니다. 마지막 명령은 터미널에 쓰므로 그대로 둡니다."
  - "Ctrl-C로 끊으면 신호를 받고 끝난 grep의 버퍼에 남은 줄은 화면에 나오지 않습니다."
tags: [파이프, 버퍼링, grep, stdbuf, tail -f, glibc]
needs: [pipes-redirect, everything-is-a-file]
next: [tty-control-keys, logrotate]
sources:
  - { t: "Linux 매뉴얼: setbuf(3), 버퍼링 방식 세 가지", u: "https://man7.org/linux/man-pages/man3/setvbuf.3.html" }
  - { t: "glibc 2.43 소스: 출력 버퍼의 크기와 방식을 정하는 곳", u: "https://sourceware.org/git/?p=glibc.git;a=blob;f=libio/filedoalloc.c;hb=glibc-2.43" }
  - { t: "GNU Coreutils 9.13 매뉴얼: stdbuf가 듣는 프로그램의 조건", u: "https://raw.githubusercontent.com/coreutils/coreutils/v9.13/doc/coreutils.texi" }
  - { t: "Linux 매뉴얼: grep(1)의 --line-buffered", u: "https://man7.org/linux/man-pages/man1/grep.1.html" }
  - { t: "Julia Evans, 파이프가 버퍼링 때문에 멈추는 이유", u: "https://jvns.ca/blog/2024/11/29/why-pipes-get-stuck-buffering/" }
---

주문 처리에서 오류가 난다는 연락을 받고 `tail -f app.log | grep ERROR | grep order`를 실행합니다. 로그 파일에는 오류 줄이 계속 쌓이는데 화면은 비어 있습니다. Ctrl-C로 끊어도 그동안 걸러졌어야 할 줄은 하나도 나오지 않습니다.

가운데의 첫 번째 grep이 결과를 메모리에 모아 두기 때문입니다. 이를 `/proc`에서 확인하고 줄마다 내보내게 고쳐 봅니다.

## 같은 장면을 만들어 봅니다

GNU grep이 깔린 리눅스 시험 서버에 터미널을 두 개 엽니다. 터미널 1의 Bash에서 빈 작업 폴더와 로그 파일을 만들고 경로를 출력합니다.

```bash
work=$(mktemp -d) && cd "$work" && touch app.log && echo "$work"
```

터미널 1에서 문제의 명령을 실행해 둡니다. `tail -f`는 파일 끝에 붙는 새 줄을 계속 읽어 내보냅니다.

```console
$ tail -f app.log | grep ERROR | grep order
```

터미널 2에서 아래 명령을 실행하고, 터미널 1에 나온 경로를 붙여 넣은 뒤 Enter를 누릅니다.

```bash
read -r work && cd "$work"
```

터미널 2에서 1초 간격으로 오류 줄 세 개를 로그에 덧붙입니다.

```bash
for i in 1 2 3; do
  echo "ERROR order=$i payment failed" >>app.log
  sleep 1
done
```

`cat app.log`로 보면 세 줄이 들어 있습니다. 그런데 터미널 1의 화면에는 아무것도 나오지 않습니다.

## 첫 번째 grep의 출력은 파이프로 갑니다

터미널 2에서 두 grep의 표준 출력이 가리키는 곳을 봅니다. 프로세스가 연 파일에는 파일 디스크립터라는 번호가 붙고, 표준 출력은 1번입니다. `pgrep -nf`는 명령줄로 프로세스 번호를 찾습니다. 아래는 [proc_pid_fd(5)](https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html)의 형식을 따라 줄인 예시입니다.

```console
$ ls -l /proc/$(pgrep -nf 'grep.*ERROR')/fd/1
... 1 -> pipe:[...]
$ ls -l /proc/$(pgrep -nf 'grep.*order')/fd/1
... 1 -> /dev/pts/...
```

첫 번째 grep은 [파이프](/posts/pipes-redirect/)에, 두 번째 grep은 터미널 장치에 씁니다.

GNU grep은 C 표준 라이브러리(리눅스에서는 보통 glibc)의 입출력 함수인 stdio로 씁니다. [setbuf(3)](https://man7.org/linux/man-pages/man3/setvbuf.3.html)에 따르면 stdio는 출력이 터미널이면 줄바꿈마다 내보냅니다(줄 버퍼링). 그 밖의 파일과 파이프에는 버퍼가 찰 때까지 모았다가 씁니다(블록 버퍼링).

glibc 2.43은 처음 쓸 때 출력 대상을 살펴 버퍼링 방식과 버퍼 크기를 정합니다. 크기는 기본이 `BUFSIZ`인 8,192바이트이고, 출력 대상이 알려 주는 블록 크기가 더 작으면 그 값을 씁니다. 리눅스의 파이프는 블록 크기로 메모리 페이지 크기를 알려 주므로, 페이지가 4KiB인 서버에서는 4,096바이트입니다.

오류 한 줄은 줄바꿈까지 29바이트입니다. 4,096 ÷ 29 ≈ 141이니, 첫 번째 grep은 141줄 넘게 걸러야 처음으로 파이프에 씁니다.

```flow
title: 걸러 낸 줄이 멈춰 있는 곳
foot: glibc 2.43, 페이지 크기 4KiB인 리눅스 기준
steps:
  - t: tail -f
    d: 새 줄을 읽을 때마다 바로 씁니다
    next: 파이프
  - t: grep ERROR
    d: 출력이 파이프라 4,096바이트를 모읍니다
    tone: orange
    next: 파이프
  - t: grep order
    d: 출력이 터미널이라 줄마다 씁니다
    tone: green
    next: 터미널
  - t: 화면
    d: 받은 줄이 없어 비어 있습니다
```

GNU `tail`은 새 내용을 쓸 때마다 [버퍼를 비우므로](https://raw.githubusercontent.com/coreutils/coreutils/v9.13/src/tail.c) 문제는 가운데에만 있습니다.

Ctrl-C를 누르면 커널의 터미널 드라이버가 파이프라인의 세 프로세스 모두에 `SIGINT` 신호를 보냅니다([Ctrl-C를 누가 받는지](/posts/tty-control-keys/)). 기본 동작은 종료입니다. 프로그램이 `exit()`로 끝날 때는 stdio가 버퍼를 비우지만, 신호로 끝날 때는 그 단계를 거치지 않습니다. 첫 번째 grep이 모아 둔 줄은 그대로 사라집니다.

## 가운데 명령이 줄마다 내보내게 합니다

터미널 1에서 Ctrl-C로 앞의 명령을 끝내고, 가운데 grep에 `--line-buffered`를 붙여 다시 실행합니다. `tail -f`는 먼저 마지막 10줄을 보여 주므로 아까 넣은 세 줄이 곧바로 나옵니다. grep(1) 매뉴얼의 동작을 따른 출력 예시입니다.

```console
$ tail -f app.log | grep --line-buffered ERROR | grep order
ERROR order=1 payment failed
ERROR order=2 payment failed
ERROR order=3 payment failed
```

터미널 2에서 앞의 `for` 반복문을 `4 5 6`으로 바꿔 다시 실행하면 터미널 1에 1초마다 한 줄씩 늘어납니다.

가운데 프로그램에 그런 옵션이 없으면 앞에 `stdbuf -oL`을 붙입니다. `-o`는 표준 출력, `L`은 줄 버퍼링입니다. `LD_PRELOAD`는 프로그램이 시작할 때 동적 링커(공유 라이브러리를 이어 주는 프로그램)가 먼저 읽을 공유 라이브러리를 정하는 환경 변수입니다. `stdbuf`는 이것으로 작은 라이브러리를 먼저 읽혀 프로그램이 시작할 때 stdio 설정을 바꿉니다. 터미널 1에서 앞의 명령을 끝내고 실행하면 파일에 있는 줄이 곧바로 나옵니다.

```console
$ tail -f app.log | stdbuf -oL grep ERROR | grep order
```

자주 쓰는 도구에는 같은 일을 하는 옵션이 있습니다.

| 도구 | 옵션 | 매뉴얼의 설명 |
| --- | --- | --- |
| GNU grep | `--line-buffered` | 출력에 줄 버퍼링을 씁니다 |
| GNU sed | `-u` | 입력을 조금씩 읽고 출력을 자주 비웁니다 |
| tcpdump | `-l` | 표준 출력을 줄 버퍼링으로 바꿉니다 |
| jq | `--unbuffered` | JSON 값을 하나 쓸 때마다 비웁니다 |
| python3 | `-u` | 표준 출력과 표준 오류의 버퍼를 끕니다 |

마지막 명령은 터미널에 쓰므로 이미 줄 버퍼링입니다. 두 조건을 마지막 명령 하나로 합쳐도 됩니다. `ERROR` 뒤에 `order`가 오는 로그라면 `grep 'ERROR.*order'` 하나로 거를 수 있습니다.

> [!WARNING]
> awk 하나로 합칠 때는 awk 종류를 봅니다. Debian 13의 기본 awk인 mawk 1.3.4-20250131은 파이프에서 읽을 때 [입력 버퍼를 다 채울 때까지](https://raw.githubusercontent.com/ThomasDickey/mawk-snapshots/648b29253f5e5e4553fd2ef2dc95f5c19f30dea2/fin.c) 기다립니다. 이때는 `mawk -W interactive`로 실행합니다.

## stdbuf가 듣지 않는 프로그램도 있습니다

[GNU Coreutils 매뉴얼](https://raw.githubusercontent.com/coreutils/coreutils/v9.13/doc/coreutils.texi)에 따르면 `stdbuf`는 C의 `FILE` 스트림으로 입출력하고 버퍼 설정을 스스로 바꾸지 않는 프로그램에만 듣습니다. `tee`는 버퍼 설정을 직접 바꾸고, `dd`는 `FILE` 스트림을 쓰지 않습니다.

파이썬 3의 `sys.stdout`은 C의 stdio가 아니라 [자체 `io` 모듈](https://github.com/python/cpython/blob/v3.13.18/Python/pylifecycle.c#L2630-L2660)로 만든 객체입니다. 그래서 `stdbuf`가 바꾸는 stdio 설정이 닿지 않고, [출력이 터미널이 아니면](https://docs.python.org/3.15/library/sys.html#sys.stdout) 그대로 블록 버퍼링입니다. 이때는 `python3 -u`나 `PYTHONUNBUFFERED=1`을 씁니다.

필요한 라이브러리를 실행 파일 안에 넣은 프로그램(정적으로 링크한 프로그램)은 동적 링커를 거치지 않아 `LD_PRELOAD`를 [읽지 않습니다](https://sourceware.org/git/?p=glibc.git;a=blob;f=elf/dl-support.c;hb=glibc-2.43). 이때도 그 프로그램의 옵션을 찾습니다.

실습을 마치면 터미널 2에서 `cd /`로 작업 폴더를 나옵니다. 터미널 1에서는 Ctrl-C로 명령을 끝내고 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
