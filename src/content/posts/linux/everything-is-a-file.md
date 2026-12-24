---
title: "리눅스는 소켓까지 파일처럼 다룬다"
description: "로그 파일 하나만 열었는데도 Too many open files가 뜨는 이유를 /proc에서 찾아봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "파일 디스크립터(fd)는 프로세스가 열린 파일이나 소켓 등을 가리킬 때 쓰는 번호입니다."
  - "새 연결을 받을 때도 빈 번호가 하나 필요합니다. 번호를 다 쓰면 Too many open files가 뜹니다."
  - "오류가 난 프로세스의 `/proc/PID/fd`에서 각 번호가 무엇을 가리키는지 보고, `/proc/PID/limits`에서 한도를 확인합니다."
tags: [파일 디스크립터, fd, 소켓, ulimit, LimitNOFILE, EMFILE]
needs: [pipes-redirect]
next: [epoll, accept-queue]
sources:
  - { t: "Linux 매뉴얼: proc_pid_fd(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html" }
  - { t: "리눅스 커널 문서: 가상 파일 시스템과 파일 연산", u: "https://docs.kernel.org/filesystems/vfs.html" }
  - { t: "Linux 매뉴얼: accept(2)", u: "https://man7.org/linux/man-pages/man2/accept.2.html" }
  - { t: "Linux 매뉴얼: getrlimit(2)의 RLIMIT_NOFILE", u: "https://man7.org/linux/man-pages/man2/getrlimit.2.html" }
  - { t: "systemd.exec: LimitNOFILE", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html" }
---

쇼핑몰에서 할인을 시작하자 사람이 몰립니다. 뒤늦게 들어온 사람은 첫 화면조차 열 수 없습니다. 서버에는 `Too many open files`라는 오류가 찍힙니다. 열어 둔 파일은 로그 하나뿐인데 왜 파일이 너무 많다고 할까요?

## 로그 파일은 3번에 있습니다

시험 삼아 프로그램 하나를 띄워 로그 파일을 열고 소켓과 파이프를 만들었습니다. 소켓은 통신하는 두 프로그램이 각자 자기 쪽에서 데이터를 주고받을 때 씁니다.

실행 중인 프로그램을 프로세스라고 합니다. `/proc`에는 커널이 각 프로세스의 현재 상태를 파일과 폴더로 보여 줍니다. 아래의 `$pid`는 시험용 프로세스의 번호입니다.

```console
$ ls -l /proc/$pid/fd
total 0
lr-x------ 1 app app 64 Dec 24 15:57 0 -> /dev/null
l-wx------ 1 app app 64 Dec 24 15:57 1 -> pipe:[41390309]
l-wx------ 1 app app 64 Dec 24 15:57 2 -> pipe:[41390309]
l-wx------ 1 app app 64 Dec 24 15:57 3 -> /tmp/tmp.BMjYWZWLxQ/app.log
lrwx------ 1 app app 64 Dec 24 15:57 4 -> socket:[41371575]
lr-x------ 1 app app 64 Dec 24 15:57 5 -> pipe:[41371576]
l-wx------ 1 app app 64 Dec 24 15:57 6 -> pipe:[41371576]
lrwx------ 1 app app 64 Dec 24 15:57 7 -> anon_inode:[eventpoll]
```

화살표 바로 왼쪽을 보세요. 0부터 7까지 번호가 붙어 있습니다. 프로세스가 열어 둔 대상을 가리키는 이 번호가 **파일 디스크립터**입니다. 영어로 file descriptor, 줄여서 fd라고 씁니다.

0은 표준 입력, 1은 표준 출력, 2는 표준 오류입니다. 이 셋만 쓰고 있을 때 파일을 열면 3번을 받습니다. 커널이 비어 있는 번호 중 가장 작은 번호를 주기 때문입니다. 다른 프로세스의 3번은 전혀 다른 파일을 가리킬 수 있습니다.

4번은 소켓입니다. 5번과 6번은 대괄호 안의 숫자가 같습니다. 같은 파이프에서 5번으로 읽고 6번으로 씁니다. 7번의 `eventpoll`은 `epoll`을 만들면 생깁니다. 웹 서버는 `epoll`로 여러 소켓 중 어디에 데이터가 도착했는지 한꺼번에 확인합니다.

## 출력할 곳을 바꿔도 프로그램은 그대로입니다

1번과 2번도 같은 파이프를 가리킵니다. 프로그램을 띄울 때 셸에서 `2>&1`을 붙여서 표준 오류를 표준 출력과 같은 곳으로 보냈습니다.

이번에는 표준 출력만 바꿔 보겠습니다. `echo`는 어느 쪽이든 1번에 씁니다.

```compare
title: 셸이 미리 연결해 둔 1번을 따라가 봅니다
panels:
  - t: 파일로 보낼 때
    sub: "`echo ok > app.log`"
    tone: blue
    steps:
      - echo | 1번에 ok와 줄바꿈을 씁니다
      - 1번 | app.log
      - 파일 | 다음에 열어도 ok가 남아 있습니다
  - t: 파이프로 보낼 때
    sub: "`echo ok | wc -c`"
    tone: green
    steps:
      - echo | 1번에 ok와 줄바꿈을 씁니다
      - 1번 | 파이프의 쓰는 쪽
      - wc | 반대쪽에서 3바이트를 읽습니다
```

파일에 저장하는 일과 파이프에 데이터를 넣는 일은 커널 안에서 서로 다른 함수가 맡습니다. 어느 함수를 부를지는 커널의 **가상 파일 시스템(VFS)**이 정합니다.

프로그램이 `write`로 1번에 써 달라고 하면 VFS는 1번이 가리키는 대상을 찾아냅니다. 그런 다음 그 대상의 쓰기 함수를 부릅니다. 연결된 TCP 소켓이라면 상대에게 데이터를 보냅니다. `/dev/null`이라면 쓴 내용을 그대로 버립니다.

읽을 때도 `read`에 번호를 넘깁니다. 다 쓴 번호는 `close`로 반납합니다. 다만 번호가 있다고 다 읽을 수 있지는 않습니다. 위의 6번은 쓰기 전용이라 읽으려 하면 오류가 납니다.

프로세스에도 이런 번호를 붙일 수 있습니다. 리눅스 5.3부터는 `pidfd_open`에 프로세스 번호를 넘기면 파일 디스크립터(`pidfd`)를 받습니다. 이 번호를 `epoll`에 등록해 두면 그 프로세스가 끝났을 때 알 수 있습니다.

그렇다고 “모든 것은 파일”이라는 말을 곧이곧대로 받아들이면 곤란합니다. 가령 네트워크 인터페이스 `eth0` 자체는 파일이 아닙니다. 웹 서버가 파일 디스크립터로 다루는 대상은 그 인터페이스를 거쳐 통신하는 소켓입니다.

## 3번을 닫으니 소켓이 하나 더 열립니다

시험용 프로세스에는 일부러 한도를 작게 잡았습니다.

```console
$ grep 'Max open files' /proc/$pid/limits
Max open files            8                    16                   files
$ ls /proc/$pid/fd | wc -l
8
```

앞의 8은 지금 적용되는 한도입니다. 이 프로세스는 별도 권한 없이도 한도를 뒤에 적힌 16까지 올릴 수 있습니다. 지금 새로 받을 수 있는 번호는 8 미만입니다. 0부터 7까지 이미 다 썼습니다.

이 상태에서 소켓을 하나 더 만들어 보니 `[Errno 24] Too many open files`가 나왔습니다. 로그 파일을 닫고 다시 시도하니 이번에는 3번을 받았습니다.

```bits
title: 한도가 8일 때 3번 자리가 바뀌는 과정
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

웹 서버가 TCP 연결을 받을 때도 마찬가지입니다. 서버가 `accept`를 호출하면 새로 연결된 상대와 통신할 소켓을 하나 더 받습니다. 원래 소켓은 계속 다음 연결을 기다립니다. 이때 빈 번호가 없으면 `accept`가 같은 오류로 실패합니다.

## 한도를 올리기 전에 어디를 볼까

Bash에서 `ulimit -n`을 치면 지금 셸의 한도가 나옵니다. 이미 실행 중인 웹 서버의 한도는 이 값과 다를 수 있습니다. 오류를 낸 프로세스의 번호로 위의 두 명령을 실행합니다.

소켓이 많다면 접속자가 빠져나간 뒤에 다시 세어 봅니다. 연결이 줄어도 소켓 수가 계속 늘면 프로그램에서 오류를 처리하는 부분을 살펴봅니다. 예를 들어 요청을 처리하다가 실패하면 소켓을 닫는 코드를 건너뛸 수 있습니다. 닫지 않고 남겨 둔다면 한도를 올려도 다시 찹니다.

정상적인 접속만으로 한도에 닿는다면 로그와 파이프에 쓸 번호까지 더해 한도를 잡습니다. systemd가 띄우는 서비스라면 서비스 설정의 `[Service]` 아래에 `LimitNOFILE=`로 지정합니다. 서비스를 다시 띄운 뒤에는 새 프로세스의 `/proc/PID/limits`에서 값이 바뀌었는지 확인합니다.
