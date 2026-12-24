---
title: "파일을 지웠는데 디스크가 그대로 100%일 때"
description: "지운 로그를 누가 아직 열고 있는지 찾고, 그 로그가 차지한 공간을 비우는 방법입니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "파일을 열어 둔 프로그램이 있으면 마지막 이름을 지워도 내용은 남습니다."
  - "`sudo lsof +L1`으로 지운 로그를 열고 있는 프로세스를 찾습니다."
  - "마지막 프로세스가 옛 로그를 닫아야 그 공간을 다시 쓸 수 있습니다."
tags: [디스크 용량, df, du, lsof, inode, logrotate]
needs: [directories]
next: [page-cache-fsync, everything-is-a-file]
sources:
  - { t: "POSIX 매뉴얼: unlink(3p)", u: "https://man7.org/linux/man-pages/man3/unlink.3p.html" }
  - { t: "GNU Coreutils 매뉴얼: tail, du, df, truncate", u: "https://www.gnu.org/software/coreutils/manual/coreutils.html" }
  - { t: "Red Hat: 파일을 지워도 공간이 비지 않는 사례와 조치", u: "https://access.redhat.com/kb/2316" }
  - { t: "logrotate 매뉴얼: postrotate 설정 예시", u: "https://github.com/logrotate/logrotate/blob/main/logrotate.8.in" }
  - { t: "Linux 매뉴얼: mke2fs(8)의 예약 블록 비율", u: "https://man7.org/linux/man-pages/man8/mke2fs.8.html" }
---

서버 디스크가 꽉 찼습니다. 마침 20GB나 되는 로그 파일이 보여서 `rm`으로 지웠습니다. 폴더에서 파일은 사라졌는데 `df -h`로 보니 사용률이 여전히 **100%**입니다. 20GB는 어디로 갔을까요?

## 로그를 읽던 tail을 끄면 얼마나 줄어들까

빈 폴더에 작은 로그 파일을 하나 만듭니다. `fallocate`는 파일에 쓸 디스크 공간을 미리 잡아 둡니다. 여기서는 8MiB만 잡습니다. 1MiB는 1,024KiB입니다.

```console
$ cd "$(mktemp -d /tmp/log.XXXXXX)"
$ fallocate -l 8M app.log
$ tail -n 0 -f app.log &
$ pid=$!
```

`tail -n 0 -f`는 지금부터 파일 끝에 붙는 내용만 보여 줍니다. 뒤에 `&`를 붙여서 같은 셸에서 다음 명령을 칠 수 있습니다. `$!`는 방금 백그라운드에서 시작한 프로세스의 번호(PID)입니다.

`du`로 이 폴더가 차지한 공간을 KiB 단위로 봅니다. `df`로는 이 폴더가 속한 파일 시스템 전체의 사용량을 MiB 단위로 봅니다. 파일 시스템은 디스크에 파일을 저장하고 빈자리를 관리합니다.

```console
$ du -sk .
8196    .
$ df -BM --output=used .
   Used
232756M
$ rm app.log
$ du -sk .
4       .
$ df -BM --output=used .
   Used
232756M
```

`du`에서 정확히 8,192KiB가 빠졌습니다. 그런데 `df`는 끝자리까지 같습니다. 아직 돌아가는 `tail`이 무슨 파일을 열고 있는지 봅니다.

```console
$ ls -l /proc/$pid/fd | grep app.log
lr-x------ 1 app app 64 Dec 24 15:54 3 -> /tmp/log.bwBG6v/app.log (deleted)
```

맨 끝에 `(deleted)`가 붙었습니다. 화살표 왼쪽의 3은 `tail`이 이 파일을 열 때 받은 번호입니다. 이 번호를 파일 디스크립터(fd)라고 합니다. 리눅스에서는 `/proc/프로세스번호/fd/` 아래에 열린 파일이 번호별로 보입니다.

```console
$ kill "$pid"
$ wait "$pid"
$ df -BM --output=used .
   Used
232748M
```

`kill`로 종료를 요청하고 `wait`로 `tail`이 끝날 때까지 기다립니다. 그제야 8MiB가 빠졌습니다. 다른 프로그램도 디스크를 쓰고 있다면 숫자가 꼭 이만큼씩 바뀌지는 않습니다.

## 파일 이름은 언제 필요할까

`tail`은 처음에 `app.log`라는 이름으로 파일을 찾습니다. 일단 열고 나면 읽을 때마다 이름을 찾을 필요가 없습니다. GNU `tail -f`는 처음 받은 번호로 계속 읽습니다. 파일을 열고 읽는 요청은 운영체제의 핵심인 커널이 처리합니다.

```seq
title: 3번으로 읽는 동안 이름이 사라집니다
actors: [셸, 리눅스 커널, tail]
msgs:
  - { from: tail, to: 리눅스 커널, t: app.log 열기 }
  - { from: 리눅스 커널, to: tail, t: 3번, tone: blue }
  - { from: 셸, to: 리눅스 커널, t: rm app.log, tone: red }
  - { from: 셸, to: 리눅스 커널, t: app.log 찾기 }
  - { from: 리눅스 커널, to: 셸, t: 파일 없음, tone: red }
  - { from: tail, to: 리눅스 커널, t: 3번에서 읽기, tone: blue }
  - { note: tail 종료로 3번이 닫힘, at: tail }
  - { note: 8MiB 반환, at: 리눅스 커널, tone: green }
```

`rm`은 폴더에서 파일 이름을 지웁니다. 한 파일에 이름이 여럿 붙어 있을 수도 있습니다. 마지막 이름까지 지웠어도 누군가 파일을 열고 있으면 내용은 남습니다.

여기서 두 명령의 차이가 생깁니다. `du`는 폴더 안의 이름을 따라가며 파일마다 차지한 공간을 더합니다. 이름이 사라진 로그는 합계에서 빠집니다. `df`는 파일 시스템에 빈자리가 얼마나 남았는지 묻습니다. 아직 다른 파일에 내줄 수 없는 8MiB는 계속 사용량에 들어갑니다.

그럼 같은 이름으로 파일을 새로 만들면 어떻게 될까요? 이번에는 첫 파일에 `old`를 적고 새 파일에 `new`를 적습니다.

```console
$ echo old > app.log
$ tail -n 0 -f app.log &
$ pid=$!
$ sleep 1
$ rm app.log
$ echo new > app.log
```

`sleep 1`은 `tail`이 파일을 열 시간을 주려고 넣었습니다. 앞에서처럼 `ls -l /proc/$pid/fd`로 번호를 확인합니다. 여기서는 다시 3번이 나왔습니다.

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
      $ cat /proc/$pid/fd/3
      old
```

로그를 쓰는 프로그램도 마찬가지입니다. 예전 번호로 계속 쓰면 새 파일에는 한 줄도 추가되지 않는데 디스크 사용량은 늘어납니다. 실습을 마쳤다면 `kill "$pid"`로 두 번째 `tail`도 끝냅니다.

## 누가 옛 로그를 열고 있을까

서버에서는 **`sudo lsof +L1`**으로 찾습니다. `lsof`는 프로세스가 열고 있는 파일을 보여 줍니다. `+L1`은 파일에 붙은 이름이 하나도 없는 항목만 고릅니다.

`NAME`에서 지운 로그를 찾고 `SIZE/OFF`에서 크기를 봅니다. 같은 파일이 여러 줄에 나오면 `COMMAND`와 `PID`를 모두 봅니다. 로그를 쓰는 서비스가 파일을 닫아도 읽고 있는 `tail` 하나가 남으면 공간은 그대로입니다.

먼저 서비스 설명서에서 로그를 다시 여는 방법을 찾습니다. HUP 신호로 로그를 다시 여는 서비스라면 `kill -HUP PID`로 신호를 보냅니다. 로그만 따로 열 수 없다면 서비스가 잠시 멈춰도 될 때 재시작합니다. 이후에 `df`로 빈 공간을 확인하고 새 로그에 기록이 쌓이는지도 봅니다.

`logrotate`는 파일 크기나 날짜에 맞춰 로그 파일을 바꿉니다. 옛 로그의 이름을 바꾼 뒤에 실행할 명령은 `postrotate`에 적습니다. 여기에 로그를 다시 여는 명령을 넣어 두면 매번 직접 신호를 보낼 필요가 없습니다.

> [!WARNING]
> HUP을 받으면 종료하는 프로그램도 있습니다. 서비스마다 어떤 신호를 어느 프로세스에 보내야 하는지 먼저 확인합니다.
>
> 당장 공간이 필요할 때는 일반 로그 파일의 내용을 버려도 되는지 먼저 확인합니다. 버려도 된다면 `sudo truncate -s 0 /proc/PID/fd/N`으로 길이를 0으로 줄일 수 있습니다. 실행 직전에 PID와 파일 번호 N이 여전히 그 로그를 가리키는지 확인합니다. 열어 둔 프로그램의 쓰기 위치는 그대로라서 다음에 쓸 때 파일 크기가 다시 커질 수 있습니다.

## 용량이 남았는데도 파일을 못 만든다면

`df -h`의 `Avail`에 여유가 있는데 새 파일을 만들 때 `No space left on device`가 나오기도 합니다. 그 폴더에서 `df -i .`로 `IFree`를 봅니다. 새 파일에 쓸 수 있는 inode의 개수입니다.

inode는 파일의 소유자와 크기 등을 기록하는 자리입니다. ext4에서는 빈 파일 하나를 새로 만들어도 inode가 하나 필요합니다. 작은 파일이 많아 `IFree`가 0이라면 큰 로그 하나를 지워 봐야 inode도 하나밖에 돌아오지 않습니다. 이때는 작은 파일이 많이 쌓인 폴더부터 찾습니다.

전체 용량에서 사용량을 뺀 값보다 `Avail`이 작다면 예약 블록을 확인합니다. 블록은 파일 시스템이 공간을 나눠 쓰는 단위입니다. `mke2fs`로 ext4를 만들 때는 기본으로 전체 블록의 5%를 예약합니다. 일반 사용자가 쓸 공간이 바닥나도 관리자 권한으로 실행 중인 서비스가 쓸 수 있는 몫입니다. 이 비율은 바꿀 수 있습니다.
