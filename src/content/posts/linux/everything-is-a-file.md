---
title: "로그 하나만 열었는데 왜 Too many open files일까"
description: "로그 파일 하나만 열었는데도 Too many open files가 뜨는 이유를 /proc에서 찾아봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "파일 디스크립터(fd)는 프로세스가 열린 파일이나 소켓 등을 가리킬 때 쓰는 번호입니다."
  - "웹 서버가 소프트 한도보다 작은 번호를 다 쓰면 새 TCP 연결을 받는 `accept()`가 `Too many open files`로 실패합니다."
  - "오류가 난 프로세스의 `/proc/PID/fd`에서 각 번호가 무엇을 가리키는지 보고, `/proc/PID/limits`에서 한도를 확인합니다."
tags: [파일 디스크립터, fd, 소켓, ulimit, LimitNOFILE, EMFILE]
needs: [pipes-redirect]
next: [epoll, accept-queue, socket-kernel, fd-limit-layers]
sources:
  - { t: "Linux 매뉴얼: proc_pid_fd(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html" }
  - { t: "리눅스 커널 문서: 가상 파일 시스템과 파일 연산", u: "https://docs.kernel.org/filesystems/vfs.html" }
  - { t: "Linux 매뉴얼: accept(2)", u: "https://man7.org/linux/man-pages/man2/accept.2.html" }
  - { t: "Linux 매뉴얼: getrlimit(2)의 RLIMIT_NOFILE", u: "https://man7.org/linux/man-pages/man2/getrlimit.2.html" }
  - { t: "systemd.exec(5): LimitNOFILE과 select(2)의 제약", u: "https://man7.org/linux/man-pages/man5/systemd.exec.5.html" }
---

쇼핑몰에서 할인을 시작하자 사람이 몰립니다. 뒤늦게 들어온 사람은 첫 화면조차 열 수 없습니다. 서버에는 `Too many open files`라는 오류가 찍힙니다. 열어 둔 파일은 로그 하나뿐인데 왜 파일이 너무 많다고 할까요?

## 로그 파일은 3번에 있습니다

로그 파일을 하나 열고 소켓과 파이프를 하나씩 만들어 번호를 세어 봅니다. 소켓은 프로그램이 데이터를 주고받는 통로의 한쪽 끝입니다.

파이썬 3이 설치된 리눅스 시험 서버에서 터미널을 두 개 엽니다. 첫 번째 터미널의 Bash에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

첫 번째 터미널에서 `ulimit -n`으로 한도가 16 이상인지 확인합니다. 방금 만든 폴더에 아래 코드를 `demo.py`로 저장합니다.

실행 중인 프로그램을 프로세스라고 합니다. 아래 코드의 [`setrlimit`](https://docs.python.org/3/library/resource.html)은 파이썬 프로세스 하나의 한도만 바꿉니다.

```python
import errno
import os
import resource
import select
import socket

log = open("app.log", "x")
first = socket.socket()
reader, writer = os.pipe()
ep = select.epoll()
resource.setrlimit(resource.RLIMIT_NOFILE, (8, 16))
print("PID", os.getpid())
input()

try:
    extra = socket.socket()
except OSError as e:
    print("닫기 전", errno.errorcode[e.errno])
log.close()
with socket.socket() as extra:
    print("닫기 후", extra.fileno())
```

첫 번째 터미널에서 실행합니다. [파이썬 문서](https://docs.python.org/3/library/os.html#os.getpid)에 나온 `os.getpid()`의 반환값은 프로세스 번호(PID)입니다. 예시에서는 실행할 때마다 달라질 수 있는 숫자를 생략했습니다.

```console
$ python3 demo.py
PID ...
```

첫 번째 터미널에서는 아직 Enter를 누르지 않습니다. 프로그램이 `input()`에서 기다리는 동안 커널이 `/proc`에 보여 주는 목록을 봅니다.

두 번째 터미널에서 같은 계정으로 `read -r pid`를 실행합니다. 방금 나온 PID 숫자만 입력하고 Enter를 누릅니다. 이어서 이 터미널에서 목록을 확인합니다. 아래는 `proc_pid_fd(5)`의 형식을 따라 필요한 부분만 남긴 예시입니다.

```console
$ ls -l /proc/"$pid"/fd
...
... 3 -> .../app.log
... 4 -> socket:[...]
... 5 -> pipe:[...]
... 6 -> pipe:[...]
... 7 -> anon_inode:[eventpoll]
```

화살표 바로 왼쪽을 보세요. 프로세스가 열어 둔 대상을 가리키는 이 번호가 **파일 디스크립터**입니다. 영어로 file descriptor, 줄여서 fd라고 씁니다.

0은 표준 입력, 1은 표준 출력, 2는 표준 오류입니다. 이 셋만 쓰고 있을 때 파일을 열면 3번을 받습니다. 커널이 비어 있는 번호 중 가장 작은 번호를 주기 때문입니다. 다른 프로세스의 3번은 전혀 다른 파일을 가리킬 수 있습니다.

4번은 소켓입니다. 같은 파이프에서 5번으로 읽고 6번으로 씁니다. 실제 목록에서는 두 줄의 대괄호 안에 같은 숫자가 보입니다. 7번의 `eventpoll`은 `epoll`을 만들면 생깁니다. 웹 서버는 `epoll`로 여러 소켓 중 어디에 읽을 데이터가 있는지 한꺼번에 확인합니다.

## 출력할 곳을 바꿔도 프로그램은 그대로입니다

셸에서 표준 출력을 파일로 보낼 때와 파이프로 보낼 때를 견줘 봅니다. `echo`는 어느 쪽이든 1번에 씁니다.

```compare
title: 셸이 미리 연결해 둔 1번을 따라가 봅니다
panels:
  - t: 파일로 보낼 때
    tone: blue
    steps:
      - echo ok | 1번에 ok와 줄바꿈을 씁니다
      - 1번 | 새 파일
      - 파일 | 다음에 열어도 ok가 남아 있습니다
  - t: 파이프로 보낼 때
    tone: green
    steps:
      - echo ok | 1번에 ok와 줄바꿈을 씁니다
      - 1번 | 파이프의 쓰는 쪽
      - wc -c | ok 2바이트와 줄바꿈 1바이트를 셉니다
```

파일에 저장하는 일과 파이프에 데이터를 넣는 일은 커널 안에서 서로 다른 함수가 맡습니다. 어느 함수를 부를지는 커널의 **가상 파일 시스템(VFS)**이 정합니다.

프로그램이 `write`로 1번에 써 달라고 하면 VFS는 1번이 가리키는 대상을 찾아냅니다. 그런 다음 그 대상의 쓰기 함수를 부릅니다. 연결된 TCP 소켓이라면 상대에게 데이터를 보냅니다. `/dev/null`이라면 쓴 내용을 그대로 버립니다.

읽을 때도 `read`에 번호를 넘깁니다. 다 쓴 번호는 `close`로 반납합니다. 다만 번호가 있다고 다 읽을 수 있지는 않습니다. 위의 6번은 쓰기 전용이라 읽으려 하면 오류가 납니다.

## 3번을 닫으니 소켓이 하나 더 열립니다

두 번째 터미널에서 시험용 프로세스의 한도를 확인하고 지금 쓰는 번호가 몇 개인지 셉니다. 아래는 위 코드의 설정과 [커널 소스의 출력 형식](https://github.com/torvalds/linux/blob/v6.12/fs/proc/base.c#L612-L673)을 반영한 예시입니다.

```console
$ grep 'Max open files' /proc/"$pid"/limits
Max open files            8                    16                   files
$ ls /proc/"$pid"/fd | wc -l
8
```

앞의 8은 지금 적용되는 **소프트 한도**입니다. 뒤의 16은 하드 한도입니다. 이 프로세스는 별도 권한 없이도 소프트 한도를 16까지 올릴 수 있습니다.

지금 새로 받을 수 있는 번호는 8 미만입니다. 표준 입력과 출력, 오류에 3개를 씁니다. 로그와 소켓에 하나씩, 파이프에 2개, `epoll`에 하나를 더 쓰면 모두 8개입니다. 0부터 7까지 빈 번호가 없습니다.

이제 첫 번째 터미널에서 Enter를 누릅니다. 프로그램이 소켓을 하나 더 만들려다 실패하면 로그 파일을 닫고 다시 시도합니다. [파이썬의 오류 이름](https://docs.python.org/3/library/errno.html)과 [리눅스의 소켓 번호 할당 규칙](https://man7.org/linux/man-pages/man2/socket.2.html)을 따른 출력 예시입니다.

```text
닫기 전 EMFILE
닫기 후 3
```

`EMFILE`은 처음에 본 `Too many open files`입니다. 로그 파일을 닫으니 새 소켓이 방금 빈 3번을 받습니다.

프로그램이 끝나면 첫 번째 터미널에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

```bits
title: 소프트 한도가 8일 때 3번 자리가 바뀌는 과정
rows:
  - label: 소켓을 더 만들 수 없을 때
    cells: [0, 1, 2, 3, 4, 5, 6, 7]
    groups:
      - { n: 3, t: 표준 입출력 }
      - { n: 1, t: 로그, tone: orange }
      - { n: 4, t: 사용 중 }
  - label: 로그 파일을 닫은 직후
    cells: [0, 1, 2, 3, 4, 5, 6, 7]
    groups:
      - { n: 3, t: 표준 입출력 }
      - { n: 1, t: 빈칸, tone: green }
      - { n: 4, t: 사용 중 }
  - label: 새 소켓을 만든 뒤
    cells: [0, 1, 2, 3, 4, 5, 6, 7]
    groups:
      - { n: 3, t: 표준 입출력 }
      - { n: 1, t: 소켓, tone: blue }
      - { n: 4, t: 사용 중 }
```

웹 서버가 TCP 연결을 받을 때도 마찬가지입니다. 서버가 `accept()`를 호출하면 새로 연결된 상대와 통신할 소켓을 하나 더 받습니다. 원래 소켓은 계속 다음 연결을 기다립니다. 소프트 한도보다 작은 빈 번호가 없으면 `accept()`도 `EMFILE`로 실패합니다.

## 한도를 올리기 전에 어디를 볼까

서버의 Bash에서 `ulimit -n`으로 보는 값은 지금 셸의 소프트 한도입니다. 이미 실행 중인 웹 서버의 한도는 이 값과 다를 수 있습니다.

nginx처럼 요청을 처리하는 워커가 여럿이면 오류를 남긴 워커부터 찾습니다. nginx [오류 로그](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/ngx_log.c#L122-L124)에서 `#` 바로 앞에 있는 숫자가 프로세스 ID(PID)입니다. 오류가 난 서버에서 `ps`를 실행하고 첫 번째 열에서 이 번호를 찾습니다. [nginx 공식 문서](https://nginx.org/en/docs/control.html)의 예에서 PID와 명령만 추려 [리눅스 `ps`](https://man7.org/linux/man-pages/man1/ps.1.html) 형식으로 표시했습니다.

```console
$ ps -C nginx -o pid,args
  PID COMMAND
33126 nginx: master process ...
33127 nginx: worker process ...
33128 nginx: worker process ...
33129 nginx: worker process ...
```

가령 로그에 `33128#`이 찍혔다면 확인할 대상은 33128번 워커입니다. 해당 워커가 아직 실행 중이면 서버의 Bash에서 `pid=33128`로 지정합니다. 위의 `ls -l`과 `grep`을 같은 셸에서 실행합니다. 워커가 다른 계정으로 실행 중이면 내 계정으로는 [`fd` 목록](https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html)을 볼 수 없습니다. 이때는 `ls` 앞에 `sudo`를 붙입니다. `/proc/33128/fd`에서 링크 대상이 `socket:`으로 시작하는 항목을 찾습니다. 소프트 한도는 `/proc/33128/limits`에서 확인합니다.

소켓이 많다면 접속자가 빠져나간 뒤에 다시 세어 봅니다. 연결이 줄어도 소켓 수가 계속 늘면 프로그램에서 오류를 처리하는 부분을 살펴봅니다. 예를 들어 요청을 처리하다가 실패하면 소켓을 닫는 코드를 건너뛸 수 있습니다. 닫지 않고 남겨 둔다면 한도를 올려도 다시 찹니다.

정상적인 접속만으로 한도에 닿는다면 로그와 파이프에 쓸 번호까지 더해 한도를 잡습니다. systemd는 서비스를 시작할 때 `[Service]`의 `LimitNOFILE=` 설정을 적용합니다. 바꾼 뒤에는 `sudo systemctl daemon-reload`로 설정을 다시 읽히고 서비스를 재시작해야 새 한도로 시작합니다.

nginx라면 먼저 설정 파일에 [`worker_rlimit_nofile`](https://nginx.org/en/docs/ngx_core_module.html#worker_rlimit_nofile)이 있는지 봅니다. 이 지시어가 있으면 워커의 한도는 systemd 값이 아니라 이 값입니다. 공식 문서는 마스터 프로세스를 재시작하지 않고 워커의 한도를 올릴 때 쓴다고 설명합니다. 고친 뒤 `sudo nginx -t`로 문법을 검사하고 `sudo systemctl reload nginx`로 새 워커를 띄웁니다. 어느 쪽을 바꿨든 새 워커의 PID로 같은 `grep`을 실행해 첫 번째 숫자가 원하는 값인지 확인합니다.

> [!WARNING]
> 소프트 한도를 1024보다 높이기 전에 프로그램과 라이브러리가 1024번 이상의 fd를 처리할 수 있는지 확인합니다. 리눅스에서 [glibc의 `select()`](https://man7.org/linux/man-pages/man2/select.2.html)로 감시할 수 있는 번호는 0부터 1023까지입니다.
