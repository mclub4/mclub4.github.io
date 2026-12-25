---
title: "kill -9부터 쓰면 안 되는 이유"
description: "강제로 끝낸 작업이 왜 아직 실행 중이라고 나오는지 Bash의 trap으로 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "`kill`의 기본 신호인 SIGTERM을 받으면 프로그램은 미리 정해 둔 뒷정리를 할 수 있습니다."
  - "`kill -9`로 강제 종료하면 프로그램이 잠금 파일을 지울 기회가 없습니다."
  - "별도 종료 절차가 없다면 먼저 TERM을 보내고 기다린 뒤, 지연 원인을 살펴 중단해도 될 때만 KILL을 씁니다."
tags: [kill, SIGTERM, SIGKILL, trap, 좀비 프로세스]
needs: []
next: [systemd-service, graceful-shutdown-502, timer-lock, container-pid1]
sources:
  - { t: "bash(1) kill과 trap의 동작", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
  - { t: "signal(7) 신호 번호와 기본 동작", u: "https://man7.org/linux/man-pages/man7/signal.7.html" }
  - { t: "ps(1) 프로세스 상태와 출력 형식", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "wait(2) 자식의 종료 결과와 좀비", u: "https://man7.org/linux/man-pages/man2/waitpid.2.html" }
  - { t: "파이썬 os 모듈의 waitid와 waitpid", u: "https://docs.python.org/3.15/library/os.html" }
---

백업이 절반쯤에서 멈췄습니다. 한참을 기다려도 그대로라 `kill -9`를 써서 백업을 강제로 끝냈습니다. 그런데 백업을 다시 시작하자마자 “이미 실행 중입니다”라는 말이 나옵니다.

이 백업 프로그램은 시작할 때 `job.lock`이라는 빈 파일을 만들고 끝날 때 지웁니다. 다음번에 실행할 때 이 **잠금 파일**이 남아 있으면 앞선 백업이 아직 끝나지 않았다고 판단합니다.

## 9를 넣었더니 파일이 남았습니다

리눅스 시험 서버의 Bash에서 빈 작업 폴더를 만들고 `job.sh`를 저장합니다. 아래 명령은 같은 터미널에서 차례로 실행합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > job.sh <<'EOF'
if [[ -e job.lock ]]; then
  echo '이미 실행 중입니다'
  exit 1
fi
trap 'rm job.lock || exit 1; echo "잠금 파일 삭제"; exit 0' TERM
touch job.lock || exit 1
echo '작업 시작'
kill "-$1" "$$"
EOF
```

`job.sh`의 마지막 줄에서 스크립트가 자기 자신에게 신호를 보냅니다. `$$`는 이 스크립트를 실행하는 Bash의 프로세스 번호(PID)입니다. `$1` 자리에 첫 번째 인자가 들어갑니다.

시험 서버의 작업 폴더에서 `TERM`과 `9`를 차례로 넣어 봅니다. 셸의 종료 메시지는 생략했습니다. 스크립트와 `bash(1)`, [`ls(1)`](https://man7.org/linux/man-pages/man1/ls.1.html)의 동작을 따른 출력 예시입니다.

```console
$ bash job.sh TERM
작업 시작
잠금 파일 삭제
$ ls -1
job.sh
$ bash job.sh 9
작업 시작
...
$ ls -1
job.lock
job.sh
$ bash job.sh TERM
이미 실행 중입니다
```

두 번째 실행에서는 “잠금 파일 삭제”가 빠졌습니다. 스크립트는 끝났지만 `job.lock`은 남았습니다. 세 번째 실행은 이 파일을 보고 첫 줄의 `if`에서 끝났습니다.

> [!WARNING]
> 파일이 있는지만 보는 코드는 신호 실습용입니다. 한 작업이 검사를 마치고 `touch`를 실행하기 전에 다른 작업도 검사를 통과할 수 있습니다. 실제로 한 서버에서 중복 실행을 막으려면 [`flock -n`](https://man7.org/linux/man-pages/man1/flock.1.html)으로 백업 명령을 실행합니다. 두 작업이 같은 로컬 파일을 잠그도록 지정합니다. 한쪽이 잠금을 잡고 있으면 다른 쪽은 기다리지 않고 백업을 건너뜁니다. 자세한 사용법은 [백업이 두 개 도는 이유를 다룬 글](/posts/timer-lock/)에 있습니다.

## 파일을 지운 건 누구일까

파일을 지운 건 `job.sh`의 `rm job.lock`입니다. `kill`은 프로세스에 신호를 보내는 명령입니다. 신호를 지정하지 않으면 종료를 요청하는 `SIGTERM`을 보냅니다. Bash에서는 이름 앞의 `SIG`를 빼고 `TERM`으로 적어도 됩니다.

`SIGTERM`의 기본 동작은 종료입니다. 위 스크립트에서는 `trap`으로 TERM을 받았을 때 할 일을 정했습니다. Bash는 따옴표 안의 명령을 실행해 파일을 지우고 끝납니다.

시험 서버의 Bash에서 `kill -l`로 9번 신호의 이름을 확인합니다. `bash(1)`과 `signal(7)`을 따른 출력 예시입니다.

```console
$ kill -l 9
KILL
```

9번 신호는 `SIGKILL`입니다. 이 신호를 받으면 커널이 프로세스를 강제로 끝냅니다. 프로그램은 이 신호를 무시할 수도, `trap`으로 받아서 뒷정리를 할 수도 없습니다.

이번에는 `trap` 한 줄만 빼고 TERM을 보내 봅니다. 앞에서 남긴 `job.lock`이 있으면 첫 줄에서 끝나므로 새 폴더를 씁니다. 시험 서버의 작업 폴더에서 `sed`로 `trap` 줄을 뺀 스크립트를 만듭니다.

```bash
other=$(mktemp -d) &&
sed '/^trap /d' job.sh > "$other/job.sh" &&
cd "$other"
```

시험 서버의 새 폴더에서 같은 명령으로 확인합니다. 앞과 같이 스크립트와 `bash(1)`, `ls(1)`을 따른 출력 예시입니다.

```console
$ bash job.sh TERM
작업 시작
...
$ ls -1
job.lock
job.sh
```

```compare
title: job.sh가 job.lock을 만든 뒤 신호를 받으면
panels:
  - t: TERM
    sub: 처음처럼 trap 설정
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
    sub: 처음처럼 trap 설정
    tone: red
    steps:
      - 커널이 강제 종료
    note: 파일이 남습니다
```

이번에는 TERM을 보내도 파일이 남았습니다. **잠금 파일을 지우는 일은 프로그램 몫입니다.** 백업 파일을 반쯤 쓰다 멈췄다면 그 파일을 지울지, 다음에 이어 쓰려고 남길지도 프로그램이 정합니다.

실습을 마치면 같은 터미널에서 `cd ~ && rm -r -- "$work" "$other"`로 두 작업 폴더를 지웁니다.

## 프로그램마다 신호를 다르게 씁니다

종료할 때 어떤 신호를 보낼지는 프로그램 설명서에서 먼저 확인합니다. 예를 들어 [Nginx의 마스터 프로세스](https://nginx.org/en/docs/control.html)에 `TERM`을 보내면 빠르게 종료합니다. 처리 중인 요청까지 마치고 끝내려면 `QUIT`을 보냅니다.

## 기다려도 끝나지 않으면 어디를 볼까

백업 서버에서 `ps`로 프로세스 상태를 봅니다. 서버의 Bash에서 아래 명령을 실행하고 백업 프로세스의 PID를 하나만 입력합니다. 양의 정수만 받도록 했습니다.

```bash
if read -r -p '백업 PID: ' pid && [[ $pid =~ ^[1-9][0-9]*$ ]]; then
  ps -o pid,ppid,stat,lstart,comm -p "$pid"
else
  unset pid
fi
```

`COMMAND`에서 프로그램 이름을, `STARTED`에서 시작 시각을 봅니다. 대상이 맞는지 확인할 수 없다면 여기서 멈춥니다. 따로 정해진 종료 방법이 없다면 같은 서버에서 `kill -TERM "$pid"`로 종료를 요청합니다. `kill`이 성공했다는 말은 신호를 보냈다는 뜻입니다. 프로그램은 아직 파일을 쓰고 있을 수 있습니다.

평소 종료에 걸리는 시간만큼 기다립니다. 로그에 백업한 파일 수가 계속 늘고 있다면 조금 더 기다릴 만합니다. 같은 서버에서 위 `ps` 명령을 다시 실행합니다. 해당 PID의 행이 사라졌다면 프로세스가 끝난 겁니다. 행이 남았다면 시작 시각과 이름을 다시 확인합니다.

`STAT`의 첫 글자가 **D**라면 일반적인 신호로는 깨울 수 없는 대기 상태입니다. 디스크에 쓰기를 요청하고 응답을 기다릴 때가 한 예입니다. 이때는 `SIGKILL`을 보내도 대기가 풀릴 때까지 끝나지 않을 수 있습니다. D가 계속 보인다면 디스크나 네트워크로 연결한 저장소에 오류가 없는지 살펴봅니다.

첫 글자가 **Z**라면 이미 끝난 프로세스입니다. 좀비라고 부릅니다. 자식 프로세스를 띄운 부모가 아직 종료 결과를 받아 가지 않아서 목록에 남아 있습니다.

부모가 `waitpid()`로 종료 결과를 거두면 자식이 목록에서 사라집니다. 파이썬 3.5 이상과 procps의 `ps`가 있는 리눅스 시험 서버에서 확인해 봅니다. 앞에서 만든 새 폴더에 아래 코드를 `zombie.py`로 저장합니다.

```python
import os
import subprocess

pid = os.fork()
if pid == 0:
    os._exit(0)

os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT)
cmd = ["ps", "-o", "state=", "-p", str(pid)]
print("회수 전", flush=True)
subprocess.run(cmd, check=True)
os.waitpid(pid, 0)
print("회수 후", flush=True)
subprocess.run(cmd)
```

`fork()`로 만든 자식은 곧바로 끝납니다. 부모는 `waitid()`로 자식이 끝날 때까지 기다립니다. 이때 `WNOWAIT`을 써서 종료 결과는 나중에 거둘 수 있게 남겨 둡니다.

```seq
title: 부모가 waitpid()로 자식의 종료 결과를 거두는 과정
actors: [자식, 커널, 부모]
msgs:
  - { from: 자식, to: 커널, t: 종료 코드 전달 }
  - { note: 종료 정보 보관, at: 커널, tone: orange }
  - { from: 커널, to: 부모, t: "waitid()로 종료 확인", d: WNOWAIT 옵션 사용 }
  - { gap: 첫 번째 ps에 Z 표시 }
  - { from: 부모, to: 커널, t: "waitpid() 호출" }
  - { from: 커널, to: 부모, t: 종료 결과 전달 }
  - { gap: 두 번째 ps에 자식이 보이지 않음 }
```

시험 서버의 같은 폴더에서 `zombie.py`를 실행합니다. 파이썬 `os` 문서와 `ps(1)`을 따른 출력 예시입니다.

```console
$ python3 zombie.py
회수 전
Z
회수 후
```

`ps -o state=`는 열 제목 없이 상태 한 글자만 보여 줍니다. `waitpid()`를 부른 뒤에는 자식의 행이 사라져 “회수 후” 아래에 아무것도 나오지 않습니다.

백업 서버에서 좀비가 계속 쌓이면 `ps`의 `PPID` 열에서 부모의 프로세스 번호를 찾습니다. 이미 끝난 자식에게 신호를 더 보내 봐야 소용없습니다. 부모가 왜 종료 결과를 거두지 않는지 확인합니다.

> [!WARNING]
> 기다리는 사이에 다른 프로세스가 같은 PID를 받을 수 있습니다. 백업 서버에서 신호를 보내기 직전에 `ps`로 대상을 다시 확인합니다. 원인을 살펴본 뒤 작업을 중간에 끊어도 괜찮을 때만 `kill -KILL "$pid"`를 씁니다. 같은 서버에서 다시 `ps`로 해당 행이 사라졌는지 확인합니다.
