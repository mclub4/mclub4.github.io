---
title: "파일을 지웠는데 디스크가 그대로 100%일 때"
description: "지운 로그를 누가 아직 열고 있는지 찾고, 그 로그가 차지한 공간을 비우는 방법입니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "프로그램이 열어 둔 로그는 마지막 이름을 지워도 `df` 사용량에 잡힙니다."
  - "지운 로그의 내용을 그대로 두면 마지막 프로그램이 파일을 닫을 때 공간이 돌아옵니다."
  - "서버에서 `sudo lsof +L1`으로 지운 로그를 열고 있는 프로세스를 찾습니다."
tags: [디스크 용량, df, du, lsof, inode, tail]
needs: [directories, file-links]
next: [logrotate, page-cache-fsync, everything-is-a-file]
sources:
  - { t: "Linux 매뉴얼: unlink(2)", u: "https://man7.org/linux/man-pages/man2/unlink.2.html" }
  - { t: "Linux 매뉴얼: truncate(2)", u: "https://man7.org/linux/man-pages/man2/truncate.2.html" }
  - { t: "GNU Coreutils 매뉴얼: tail(1)", u: "https://man7.org/linux/man-pages/man1/tail.1.html" }
  - { t: "Linux 매뉴얼: proc_pid_fd(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html" }
  - { t: "lsof 매뉴얼: 링크 수와 열린 파일 정보", u: "https://man7.org/linux/man-pages/man8/lsof.8.html" }
---

서버 디스크가 꽉 찼습니다. 마침 20GiB나 되는 로그 파일이 보여서 `rm`으로 지웠습니다. 폴더에서 파일은 사라졌는데 `df -h`로 보니 사용률이 여전히 **100%**입니다. 20GiB는 어디로 갔을까요?

## 로그를 읽던 tail을 끄면 얼마나 줄어들까

작은 로그로 같은 상황을 만들어 봅니다. `lsof`가 설치된 리눅스 시험 서버에서 `/tmp`의 파일 시스템 종류와 남은 공간을 봅니다.

```console
$ findmnt -n -o FSTYPE -T /tmp
ext4
$ df -BM --output=avail /tmp
  Avail
737819M
```

여기서는 `/tmp`가 ext4에 있고 빈 공간(`Avail`)도 8MiB보다 넉넉합니다. `tmpfs`라면 가상 메모리에 파일을 저장합니다. 디스크 사용량을 비교하려면 `/tmp`가 ext4나 XFS 같은 디스크 파일시스템에 있는 시험 서버를 고릅니다.

시험 서버에서 `bash --norc`로 실습용 셸을 새로 엽니다. 이 셸에서 빈 폴더를 만들고 그 안으로 들어갑니다. 이 글의 명령은 어느 하나라도 오류가 나면 다음 줄로 넘어가지 말고 거기서 멈춥니다.

```bash
work=$(mktemp -d /tmp/log.XXXXXX) && cd "$work" && set -C
```

`set -C`는 `>`로 기존 일반 파일을 덮어쓰지 못하게 합니다. 시험 서버의 빈 폴더에서 로그 파일을 만들고 `tail`로 읽습니다. 아래 출력에서 계정과 경로, 프로세스 번호와 장치 번호는 예시로 바꿨습니다.

```console
$ fallocate -l 8M app.log
$ tail -n 0 -f app.log &
[1] 2410
$ pid=$!
```

`fallocate`로 로그에 쓸 공간을 8MiB만 미리 잡았습니다. `tail -n 0 -f`는 지금부터 파일 끝에 붙는 내용만 보여 줍니다. 뒤에 `&`를 붙여서 같은 셸에서 다음 명령을 칠 수 있습니다. `$!`는 방금 백그라운드에서 시작한 프로세스의 번호(PID)입니다.

셸은 `tail`이 파일을 열 때까지 기다려 주지 않습니다. 시험 서버의 같은 셸에서 `tail`이 연 파일을 먼저 확인합니다.

```console
$ ls -l /proc/"$pid"/fd | grep app.log
lr-x------ 1 app app 64 Dec 24 20:14 3 -> /tmp/log.a1b2c3/app.log
```

화살표 왼쪽의 3은 `tail`이 이 파일을 열 때 받은 번호입니다. 이 번호를 파일 디스크립터(fd)라고 합니다. `app.log`가 안 보이면 잠시 뒤 다시 확인합니다. 경로가 실습 폴더의 로그와 일치할 때만 다음 단계로 넘어갑니다.

삭제 전후에 `du`로 폴더 사용량을 KiB 단위로 봅니다. `df`로는 파일 시스템 전체의 사용량을 MiB 단위로 봅니다. 시험 서버의 실습용 셸에서 방금 본 번호를 `fd` 경로 끝에 넣습니다. `-ef`로 두 경로가 같은 파일을 가리키는지 확인한 뒤에만 지웁니다.

```console
$ fd=/proc/$pid/fd/3
$ du -sk .
8196    .
$ df -BM --output=used .
   Used
240764M
$ [[ "$fd" -ef app.log ]] && rm app.log
$ du -sk .
4       .
$ df -BM --output=used .
   Used
240764M
$ readlink "$fd"
/tmp/log.a1b2c3/app.log (deleted)
```

`du`에서 정확히 8,192KiB가 빠졌습니다. 1MiB가 1,024KiB이니 처음 잡아 둔 8MiB입니다. 그런데 `df`는 끝자리까지 같습니다. `tail`이 열어 둔 파일 경로 끝에는 `(deleted)`가 붙었습니다.

시험 서버에서 `kill`로 실습용 `tail`에 종료를 요청합니다. 같은 셸에서 `wait`로 끝날 때까지 기다린 뒤 다시 사용량을 봅니다.

```console
$ kill "$pid"
$ wait "$pid"
[1]+  Terminated              tail -n 0 -f app.log
$ df -BM --output=used .
   Used
240756M
```

그제야 8MiB가 빠졌습니다. 다른 프로그램도 디스크를 쓰고 있다면 숫자가 꼭 이만큼씩 바뀌지는 않습니다.

## 파일 이름은 언제 필요할까

`tail`은 처음에 `app.log`라는 이름으로 파일을 찾습니다. 일단 열고 나면 읽을 때마다 이름을 찾을 필요가 없습니다. GNU `tail -f`는 처음 받은 번호로 계속 읽습니다.

```seq
title: tail만 8MiB 로그를 열어 둔 경우
actors: [rm, 리눅스 커널, tail]
msgs:
  - { from: tail, to: 리눅스 커널, t: app.log 열기 }
  - { from: 리눅스 커널, to: tail, t: 3번, tone: blue }
  - { from: rm, to: 리눅스 커널, t: 마지막 이름 삭제, tone: red }
  - { note: 3번으로 계속 읽을 수 있음, at: tail, tone: blue }
  - { note: tail 종료로 3번이 닫힘, at: tail }
  - { note: 8MiB 반환, at: 리눅스 커널, tone: green }
```

`rm`은 폴더에서 파일 이름을 지웁니다. 한 파일에 이름이 여럿 붙어 있을 수도 있습니다. 마지막 이름까지 지웠어도 누군가 파일을 열고 있으면 내용은 남습니다.

여기서 두 명령의 차이가 생깁니다. `du`는 폴더 안의 이름을 따라가며 파일마다 차지한 공간을 더합니다. 이름이 사라진 로그는 합계에서 빠집니다. `df`는 파일 시스템에 빈자리가 얼마나 남았는지 묻습니다. 아직 다른 파일에 내줄 수 없는 8MiB는 계속 사용량에 들어갑니다.

그럼 같은 이름으로 파일을 새로 만들면 어떻게 될까요? 시험 서버의 실습 폴더에서 첫 파일에 `old`를 적습니다. 새로 띄운 `tail`이 이 파일을 열었는지 다시 확인합니다.

```console
$ echo old > app.log
$ tail -n 0 -f app.log &
[1] 2421
$ pid=$!
$ ls -l /proc/"$pid"/fd | grep app.log
lr-x------ 1 app app 64 Dec 24 20:14 3 -> /tmp/log.a1b2c3/app.log
```

이번에도 3번입니다. 시험 서버의 같은 셸에서 방금 확인한 번호로 `fd`를 다시 정합니다. 로그를 쓰는 서비스 역할은 Bash가 맡습니다. `exec 9>>app.log`로 9번을 열어 둔 뒤 파일을 지우고 새 파일에 `new`를 적습니다.

```bash
fd=/proc/$pid/fd/3
exec 9>>app.log
[[ "$fd" -ef app.log ]] && rm app.log && echo new > app.log
```

시험 서버에서 같은 셸로 두 경로를 읽어 봅니다. 이름으로 찾으면 새 파일이, `tail`의 3번을 따라가면 옛 파일이 나옵니다.

```compare
title: 두 경로로 읽은 결과
panels:
  - t: 새로 만든 파일
    tone: green
    code: |
      $ cat app.log
      new
  - t: tail이 열어 둔 파일
    tone: blue
    code: |
      $ cat "$fd"
      old
```

## 누가 옛 로그를 열고 있을까

서버에서는 **`sudo lsof +L1`**으로 찾습니다. `lsof`는 프로세스가 열고 있는 파일을 보여 줍니다. `+L1`은 파일에 붙은 이름이 하나도 없는 항목만 고릅니다.

시험 서버의 실습용 셸에서는 `-p`로 Bash(`$$`)와 `tail`(`$pid`)만 지정합니다. `-a`를 붙이면 두 프로세스가 연 파일 중 이름이 사라진 파일만 나옵니다. 일반 계정으로 `lsof`를 실행하면 다른 파일 시스템을 조회하지 못했다는 경고가 먼저 나오는 서버도 있습니다.

```console
$ lsof -a -p "$$,$pid" +L1
COMMAND  PID USER FD TYPE DEVICE SIZE/OFF NLINK    NODE NAME
bash    2407 app  9w  REG    8,1        4     0 4173977 /tmp/log.a1b2c3/app.log (deleted)
tail    2421 app  3r  REG    8,1        4     0 4173977 /tmp/log.a1b2c3/app.log (deleted)
```

`NAME`에서 지운 로그를 찾습니다. `DEVICE`는 장치 번호입니다. `NODE`는 파일 시스템 안에서 파일을 구별하는 inode 번호입니다. 두 줄에서 두 번호가 모두 같으니 **같은 파일 하나**입니다. Bash는 쓰기용(`9w`), `tail`은 읽기용(`3r`)으로 열었습니다. `NLINK`가 0이니 이름은 하나도 남지 않았습니다.

그대로 9번에 쓰면 옛 로그가 커집니다. 시험 서버의 같은 셸에서 9번으로 새 로그를 열고 한 줄을 덧붙입니다. 새 파일을 읽고 옛 로그를 누가 열고 있는지도 다시 봅니다.

```console
$ exec 9>>app.log
$ echo next >&9
$ cat app.log
new
next
$ lsof -a -p "$$,$pid" +L1
COMMAND  PID USER FD TYPE DEVICE SIZE/OFF NLINK    NODE NAME
tail    2421 app  3r  REG    8,1        4     0 4173977 /tmp/log.a1b2c3/app.log (deleted)
```

새 로그에 `next`가 찍혔습니다. 옛 로그는 `tail`만 열고 있습니다. 시험 서버의 실습용 셸에서 두 번째 `tail`도 끝냅니다. 이번에는 `lsof` 출력에서 지운 로그의 경로가 나오는 줄만 셉니다.

```console
$ kill "$pid"
$ wait "$pid"
[1]+  Terminated              tail -n 0 -f app.log
$ lsof -a -p "$$,$pid" +L1 | grep -Fc "$work/app.log (deleted)"
0
```

이제 옛 로그가 한 줄도 나오지 않습니다. 다만 로그가 있는 파일 시스템을 조회하지 못했다는 경고가 뜨면 0만 보고 판단할 수 없습니다. 시험 서버에서 9번을 닫고 실습 파일과 폴더를 정리합니다.

```bash
exec 9>&-
[[ "$PWD" == "$work" ]] && rm app.log
cd /tmp && rmdir "$work"
exit
```

운영 서버에서는 먼저 로그 폴더에서 `df -h .`로 빈 공간을 봅니다. `sudo lsof +L1`의 `COMMAND`와 `PID`로 해당 로그를 연 프로세스를 모두 확인합니다. 그다음 서비스가 정한 방법으로 로그를 다시 엽니다. 예를 들어 nginx는 [`sudo nginx -s reopen`](https://nginx.org/en/docs/beginners_guide.html)으로 로그 파일을 다시 엽니다. systemd 서비스의 `sudo systemctl reload <서비스>`는 유닛에 `ExecReload=`가 있을 때만 동작하고, 로그를 다시 여는지는 서비스마다 다릅니다. 로그만 따로 열 수 없다면 서비스 상태와 중단 영향을 확인한 뒤 점검 시간에 재시작합니다.

재시작도 할 수 없다면 지운 로그의 내용만 비워 공간을 돌려받습니다. `lsof` 출력의 `PID`와 `FD` 숫자(`9w`라면 9)로 `sudo truncate -s 0 /proc/<PID>/fd/<FD>`를 실행합니다. 비운 내용은 되살릴 수 없으므로 남길 부분은 먼저 다른 디스크로 `sudo cp /proc/<PID>/fd/<FD> <보관 경로>`처럼 복사합니다.

같은 서버에서 `sudo lsof +L1`으로 옛 로그가 목록에서 빠졌는지 봅니다. 같은 로그 폴더에서 `df -h .`로 `Avail`이 늘었는지 확인합니다. 새 로그에 기록이 쌓이는지도 봅니다.

> [!WARNING]
> 많은 서비스는 HUP 신호를 받으면 로그 파일을 다시 열거나 설정을 다시 읽습니다. HUP 신호를 받으면 종료하는 프로그램도 있습니다. 서비스마다 어떤 신호를 어느 프로세스에 보내야 하는지 먼저 확인합니다.
>
> 열려 있는 로그 파일도 `truncate`로 줄이면 그만큼 내용이 사라집니다. 다음 기록의 위치는 프로그램이 파일을 연 방식에 따라 다릅니다. [`O_APPEND`](https://man7.org/linux/man-pages/man2/open.2.html)로 열었다면 쓸 때마다 파일 끝으로 옮겨 0바이트부터 다시 씁니다. `O_APPEND` 없이 열었다면 예전 위치에 이어 써서 `ls -l`의 크기가 다시 커집니다. 이때 앞부분은 [구멍(hole)](https://man7.org/linux/man-pages/man2/lseek.2.html)이라 보통 디스크 블록을 다시 차지하지 않으므로 `du`로 확인합니다.
