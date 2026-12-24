---
title: "kill -9부터 쓰면 안 되는 이유"
description: "강제로 끝낸 작업이 왜 아직 실행 중이라고 나오는지 Bash의 trap으로 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`kill`은 기본으로 SIGTERM을 보냅니다. 프로그램은 이 신호를 받으면 잠금 파일을 지우고 끝나도록 만들 수 있습니다."
  - "`kill -9`를 쓰면 프로그램이 정리할 기회가 없습니다. 먼저 TERM을 보내고 기다린 뒤, 끝나지 않는 이유를 살펴보고 마지막에 KILL을 씁니다."
tags: [kill, SIGTERM, SIGKILL, trap, 좀비 프로세스]
needs: []
next: [systemd-service, graceful-shutdown-502]
sources:
  - { t: "POSIX: kill(1p)", u: "https://man7.org/linux/man-pages/man1/kill.1p.html" }
  - { t: "Linux 매뉴얼: signal(7)", u: "https://man7.org/linux/man-pages/man7/signal.7.html" }
  - { t: "NGINX 공식 문서: Controlling nginx", u: "https://nginx.org/en/docs/control.html" }
  - { t: "Linux 매뉴얼: ps(1)", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "Linux 매뉴얼: wait(2)", u: "https://man7.org/linux/man-pages/man2/waitpid.2.html" }
---

백업이 절반쯤에서 멈췄습니다. 한참을 기다려도 그대로라 `kill -9`를 써서 백업을 강제로 끝냈습니다. 그런데 백업을 다시 시작하자마자 “이미 실행 중입니다”라는 말이 나옵니다.

이미 끝난 백업을 왜 실행 중이라고 할까요? 이 프로그램은 시작할 때 `job.lock`이라는 빈 파일을 만들고 끝날 때 지웁니다. 같은 작업이 겹치지 않도록 만든 **잠금 파일**입니다. 다음번에 실행할 때는 이 파일이 있는지만 봅니다.

## 9를 넣었더니 파일이 남았습니다

잠금 파일만으로 같은 상황을 만들어 봅니다. 빈 폴더에 아래 내용을 `job.sh`로 저장합니다.

```bash
if [[ -e job.lock ]]; then
  echo '이미 실행 중입니다'
  exit 1
fi
trap 'rm job.lock; echo "잠금 파일 삭제"; exit 0' TERM
touch job.lock
echo '작업 시작'
kill "-$1" "$$"
```

마지막 줄에서 스크립트가 자기 자신에게 신호를 보냅니다. `$$`는 이 스크립트를 실행하는 Bash의 프로세스 번호(PID)입니다. `$1` 자리에 첫 번째 인자가 들어가니 `TERM`과 `9`를 차례로 넣어 봅니다.

```console
$ bash job.sh TERM
작업 시작
잠금 파일 삭제
$ ls -1
job.sh
$ bash job.sh 9
작업 시작
Killed
$ ls -1
job.lock
job.sh
$ bash job.sh TERM
이미 실행 중입니다
```

두 번째 실행에서는 “잠금 파일 삭제”가 빠졌습니다. 세 번째 실행은 앞에서 남긴 `job.lock`을 보고 첫 줄의 `if`에서 끝났습니다. 이때는 앞서 실행한 스크립트가 이미 끝난 뒤입니다.

## 파일을 지운 건 누구일까

`kill`은 프로세스에 신호를 보내는 명령입니다. 신호 이름을 생략하면 종료를 요청하는 `SIGTERM`을 보냅니다. `kill`에 신호 이름을 적을 때는 앞의 `SIG`를 빼도 됩니다.

프로그램은 기본적으로 `SIGTERM`을 받으면 끝납니다. 프로그램이 따로 할 일을 정해 둘 수도 있습니다. 위에서 `trap`으로 시작하는 줄이 바로 그 부분입니다. Bash가 TERM을 받으면 따옴표 안의 명령을 실행합니다.

```console
$ kill -l 9
KILL
```

9번 신호는 `SIGKILL`입니다. 이 신호를 보내면 커널이 프로세스를 강제로 끝냅니다. 프로그램은 이 신호를 무시할 수도, `trap`으로 받아서 뒷정리를 할 수도 없습니다.

```compare
title: job.lock을 만든 직후에 신호를 보내면
panels:
  - t: TERM
    sub: 위 스크립트 그대로
    tone: green
    steps:
      - "rm job.lock"
      - "exit 0"
    note: 파일이 사라집니다
  - t: TERM
    sub: trap 줄을 뺀 경우
    tone: orange
    steps:
      - 기본 동작으로 종료
    note: 파일이 남습니다
  - t: KILL
    sub: 위 스크립트 그대로
    tone: red
    steps:
      - 커널이 강제 종료
    note: 파일이 남습니다
```

`trap` 한 줄을 빼고 실행해 보면 TERM을 보내도 파일이 남습니다. **잠금 파일을 지우는 일은 프로그램 몫입니다.** 백업 파일을 반쯤 쓰다 멈췄다면 그 파일을 지울지, 다음에 이어 쓰려고 남길지도 프로그램이 정합니다.

## 프로그램마다 신호를 다르게 씁니다

터미널에서 `Ctrl+C`를 누를 때도 신호가 갑니다. 보통은 터미널에서 키보드 입력을 받는 작업에 중단 신호인 `SIGINT`가 갑니다. `SIGHUP`은 원래 터미널 연결이 끊겼음을 알리는 신호입니다.

웹 서버인 Nginx는 `SIGHUP`을 받으면 설정 파일을 다시 읽습니다. 종료할 때도 신호를 골라야 합니다. Nginx를 관리하는 마스터 프로세스에 `TERM`을 보내면 곧바로 종료에 들어갑니다. 처리 중인 요청까지 마치고 끝내려면 `QUIT`을 보냅니다.

## 기다려도 끝나지 않으면 어디를 볼까

따로 정해진 종료 방법이 없다면 먼저 `kill -TERM "$pid"`로 종료를 요청합니다. 여기서 `pid`에는 끝낼 프로세스의 번호를 넣습니다. `kill`이 성공했다는 말은 신호를 보냈다는 뜻입니다. 프로그램은 아직 파일을 쓰고 있을 수 있습니다.

평소 종료에 걸리는 시간만큼 기다립니다. 로그에 백업한 파일 수가 계속 늘고 있다면 조금 더 기다릴 만합니다. 로그도 멎었다면 `ps`로 프로세스 상태를 봅니다.

```bash
ps -o pid,ppid,stat,comm -p "$pid"
```

`STAT`의 첫 글자가 **D**라면 일반적인 신호로는 깨울 수 없는 대기 상태입니다. 디스크에 쓰기를 요청하고 응답을 기다릴 때가 한 예입니다. 이때는 `SIGKILL`을 보내도 대기가 풀릴 때까지 끝나지 않을 수 있습니다. D가 계속 보인다면 디스크나 네트워크로 연결한 저장소에 오류가 없는지 살펴봅니다.

**Z**는 이미 끝난 프로세스입니다. 좀비라고 부릅니다. 자식 프로세스를 띄운 부모가 아직 종료 결과를 받아 가지 않아서 목록에 남아 있습니다.

```seq
title: 좀비가 생겼다가 사라지는 시점
actors: [자식, 커널, 부모]
msgs:
  - { from: 자식, to: 커널, t: 종료 코드 전달 }
  - { note: 종료 정보 보관, at: 커널, tone: orange }
  - { gap: 이 사이에 ps를 보면 Z }
  - { from: 부모, to: 커널, t: "waitpid() 호출" }
  - { from: 커널, to: 부모, t: 종료 결과 전달 }
  - { note: 목록에서 자식이 사라짐, at: 커널, tone: green }
```

파이썬으로 자식 프로세스를 하나 띄우고 곧바로 끝냈습니다. 부모가 자식의 종료 결과를 받는 함수가 `waitpid()`입니다. 이 함수를 부르기 전과 후에 `ps`를 실행해 봤습니다.

```console
$ ps -o pid,ppid,stat,comm -p 4
    PID    PPID STAT COMMAND
      4       2 Z    python3
$ ps -o pid,ppid,stat,comm -p 4
    PID    PPID STAT COMMAND
```

좀비가 계속 쌓이면 `PPID` 열에서 부모의 프로세스 번호를 봅니다. 여기서는 4번에 신호를 더 보내 봐야 소용없습니다. 2번이 왜 자식의 종료 결과를 거두지 않는지 확인합니다.

> [!WARNING]
> 원인을 살펴본 뒤 작업을 중간에 끊어도 괜찮을 때만 `kill -KILL "$pid"`를 씁니다. 기다리는 사이에 원래 프로세스가 끝나고 다른 프로세스가 같은 번호를 받을 수도 있습니다. 신호를 보내기 직전에 대상이 맞는지 다시 확인합니다.
