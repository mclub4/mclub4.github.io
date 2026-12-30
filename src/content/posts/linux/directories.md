---
title: "/etc, /var, /proc은 왜 따로 있을까"
description: "디스크가 찼을 때 어디부터 살펴볼지, 리눅스 폴더마다 어떤 파일이 쌓이는지 알아봅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-30
tldr:
  - "파일을 용도에 따라 나눠 서버 설정은 주로 /etc에, 배포판의 프로그램은 /usr에, 로그는 /var/log에 둡니다."
  - "디스크가 차면 서버에서 df로 어느 파일 시스템이 찼는지 확인합니다. 그런 다음 du -x로 그 안에서 용량이 큰 폴더를 찾습니다."
  - "저절로 실행되는 것은 systemd 유닛 폴더, cron 파일, /etc/profile에 적혀 있습니다. SSH 공개 키 목록의 기본 위치는 /etc/ssh가 아니라 홈 폴더의 .ssh/authorized_keys입니다."
tags: [리눅스, 디렉터리, FHS, df, du, /proc, systemd, cron, authorized_keys]
needs: [first-commands]
next: [deleted-but-full, everything-is-a-file]
sources:
  - { t: "Filesystem Hierarchy Standard", u: "https://specifications.freedesktop.org/fhs/latest/" }
  - { t: "UAPI Group, Linux File System Hierarchy", u: "https://uapi-group.org/specifications/specs/linux_file_system_hierarchy/" }
  - { t: "GNU Coreutils 매뉴얼 14장, File space usage", u: "https://www.gnu.org/software/coreutils/manual/html_node/File-space-usage.html" }
  - { t: "GNU Coreutils 9.13 소스, df의 출력과 사용률 계산", u: "https://raw.githubusercontent.com/coreutils/coreutils/v9.13/src/df.c" }
  - { t: "리눅스 커널 6.12 소스, fs/proc/uptime.c", u: "https://raw.githubusercontent.com/torvalds/linux/v6.12/fs/proc/uptime.c" }
  - { t: "systemd.unit(5), Unit file load path", u: "https://man7.org/linux/man-pages/man5/systemd.unit.5.html" }
  - { t: "crontab(5), cronie", u: "https://man7.org/linux/man-pages/man5/crontab.5.html" }
  - { t: "Debian trixie cron(8)", u: "https://manpages.debian.org/trixie/cron/cron.8.en.html" }
  - { t: "bash(1), INVOCATION", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
  - { t: "Debian base-files 13.8, /etc/profile 원본", u: "https://sources.debian.org/data/main/b/base-files/13.8+deb13u8/share/profile" }
  - { t: "Fedora setup 패키지, /etc/profile 원본", u: "https://src.fedoraproject.org/rpms/setup/raw/rawhide/f/profile" }
  - { t: "Fedora setup 패키지, /etc/bashrc 원본", u: "https://src.fedoraproject.org/rpms/setup/raw/rawhide/f/bashrc" }
  - { t: "sshd_config(5), AuthorizedKeysFile", u: "https://man7.org/linux/man-pages/man5/sshd_config.5.html" }
  - { t: "sshd(8), -T 옵션", u: "https://man7.org/linux/man-pages/man8/sshd.8.html" }
---

웹 서버의 디스크가 꽉 찼습니다. 어제부터 접속자가 부쩍 늘었으니 접속 기록도 꽤 쌓였을 겁니다. 기록이 얼마나 쌓였는지 보려면 어느 폴더부터 열어 봐야 할까요?

접속 기록처럼 프로그램이 남기는 기록을 로그라고 합니다. 이런 로그 파일을 흔히 두는 곳이 `/var/log`입니다.

## /var 안에서 어디가 제일 클까

여유 공간이 있는 리눅스 연습 서버에서 시작합니다. 아래 명령은 Bash와 GNU Coreutils를 기준으로 합니다. [`mktemp -d -p "$HOME"`](https://man7.org/linux/man-pages/man1/mktemp.1.html)로 홈 폴더 아래에 빈 작업 폴더를 만듭니다. 배포판에 따라 `/tmp`는 메모리를 쓰는 tmpfs라서 폴더 크기가 다르게 나오기 때문입니다. 폴더를 만들거나 이동하는 데 실패하면 멈춥니다.

```bash
work=$(mktemp -d -p "$HOME") && cd "$work" &&
mkdir -p var/log var/lib var/cache &&
head -c 8M /dev/zero > var/log/sample &&
head -c 2M /dev/zero > var/lib/sample
```

`head -c`로 `/dev/zero`에서 값이 0인 바이트를 읽습니다. 접속 기록 대신 `var/log`에 8MiB를 쓰고 `var/lib`에 2MiB를 씁니다. `var/cache`는 비워 둡니다.

같은 서버의 작업 폴더에서 `du`로 폴더별 사용량을 봅니다. 여기서는 ext4 같은 파일 시스템을 가정합니다. 파일은 기록한 데이터 크기만큼, 폴더 자체는 하나당 4KiB를 차지한다고 봅니다. 아래 예시는 GNU `du` 소스 코드에 나온 출력 형식에 맞췄습니다.

```console
$ du -xk --max-depth=1 var | sort -nr
10256	var
8196	var/log
2052	var/lib
4	var/cache
```

`-k`를 쓰면 1KiB(1,024바이트) 단위로 표시합니다. 1MiB는 1,024KiB입니다. `var/log`는 8 × 1,024 + 4 = 8,196KiB를 씁니다. 맨 위의 `var` 전체는 8,196 + 2,052 + 4 + 4 = 10,256KiB입니다. `var/log` 하나가 전체의 5분의 4쯤을 차지합니다.

`--max-depth=1`은 바로 아래 폴더까지만 따로 보여 달라는 뜻입니다. 더 깊이 들어 있는 파일도 합계에는 들어갑니다. 파이프(`|`)는 왼쪽 명령의 출력을 오른쪽 명령에 입력으로 건넵니다. 여기서는 `sort -nr`이 `du`가 출력한 줄을 숫자가 큰 순서로 정렬합니다.

연습이 끝나면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 웹 서버 파일은 왜 여러 폴더에 흩어져 있을까

웹 서버가 요청을 한 건씩 기록하면 접속 로그는 한 줄씩 늘어납니다. 그렇다고 웹 서버의 실행 파일까지 매번 바뀌지는 않습니다. 리눅스에서는 이렇게 **언제, 왜 바뀌는지**에 따라 파일을 나눠 둡니다.

배포판에서 제공하는 프로그램은 주로 `/usr`에 설치합니다. 접속 기록을 어디에 남길지 정하는 설정 파일은 보통 `/etc`에 둡니다. 그 설정에 따라 쌓이는 기록은 흔히 `/var` 아래에 둡니다.

덕분에 `/usr`를 읽기 전용으로 두고도 로그를 계속 쓸 수 있습니다. 이런 용도에 맞춰 폴더별로 어떤 파일을 둘지 정한 표준이 FHS(Filesystem Hierarchy Standard)입니다.

## 로그를 정리하면 어디에 여유가 생길까

리눅스에서 맨 위 폴더는 `/`입니다. 그 아래 폴더가 모두 같은 저장 공간을 쓰는 건 아닙니다. 파일 시스템은 파일과 폴더를 저장하고 관리하는 체계입니다. 폴더에 다른 파일 시스템을 연결하는 일을 마운트라고 합니다.

```compare
title: /가 꽉 찼을 때 오래된 로그가 쓰던 공간을 비우면
panels:
  - t: /에 함께 저장
    tone: blue
    list:
      - "같은 공간을 쓰는 경로"
      - "`/etc`, `/usr`, `/var/log`"
    note: "로그를 정리하면 `/`에 여유가 생깁니다."
  - t: /var를 따로 마운트
    tone: orange
    list:
      - "`/` 쪽은 `/etc`, `/usr`"
      - "`/var` 쪽은 `/var/log`"
    note: "로그를 정리해도 `/`는 여전히 꽉 차 있습니다."
```

실제 웹 서버에서는 **`df -h`부터** 실행합니다. 두 파일 시스템이 각각 10GiB를 쓴 경우입니다. GNU `df` 소스의 출력 형식을 따른 예시입니다.

```console
$ df -h
Filesystem      Size  Used Avail Use% Mounted on
...
/dev/example1    20G   10G   10G  50% /
/dev/example2    10G   10G     0 100% /var
...
```

`Use%`는 사용률이고 `Mounted on`은 파일 시스템을 연결한 경로입니다. `/`는 20GiB 중 10GiB를 써서 50%입니다. `/var`는 10GiB를 다 써서 **100%**입니다. 연습 폴더의 `var`는 홈 폴더 안에 만든 흉내이고, 실제 `/var`는 `/` 바로 아래에 있습니다.

같은 웹 서버에서 관리자 권한으로 `/var`를 살펴봅니다. 아래 예시에서는 로그가 10GiB 중 8GiB를 차지합니다. 출력 형식은 앞의 `du` 예시와 같습니다.

```console
$ sudo du -xh --max-depth=1 /var | sort -hr
10G	/var
8.0G	/var/log
...
```

`-h`를 쓰면 크기에 따라 M(MiB)이나 G(GiB)가 붙습니다. `sort -hr`은 단위까지 따져 큰 순서로 정렬합니다. 여기서는 `/var/log`부터 살펴봅니다. `du`의 `-x`는 다른 파일 시스템으로 넘어가지 말라는 뜻입니다. `/var/log`가 별도 파일 시스템이라면 그 안의 파일은 합계에서 빠집니다.

> [!WARNING]
> `/var/lib`에는 데이터베이스에 저장한 자료도 들어갑니다. 용량이 크다고 바로 지우지 마세요.

## 저절로 실행되는 것은 어디에 적혀 있을까

systemd는 부팅과 서비스를 관리합니다. 서비스를 정의한 파일을 유닛이라고 합니다. cron은 적어 둔 시각에 명령을 실행합니다. 점검할 때는 아래 네 곳부터 봅니다.

- **서비스**: 배포판 패키지의 유닛은 `/usr/lib/systemd/system`에, 관리자가 만든 유닛은 `/etc/systemd/system`에 있습니다. 켜 둔 서비스는 부팅할 때 실행됩니다. 앞에서 본 대로 `/usr`는 배포판이, `/etc`는 관리자가 바꾸는 곳입니다. 이름이 같으면 `/etc` 쪽을 씁니다.
- **예약 작업**: 관리자와 패키지는 `/etc/crontab`, `/etc/cron.d`에 적습니다. 사용자가 `crontab -e`로 만든 작업은 `/var/spool/cron` 아래에 쌓입니다. Debian 계열에서는 `/var/spool/cron/crontabs`입니다.
- **로그인 스크립트**: Bash는 로그인할 때 뜨는 로그인 셸일 때만 `/etc/profile`을 읽습니다. 이 파일이 `/etc/profile.d`의 `.sh` 파일을 불러옵니다. Fedora 계열은 로그인 셸이 아닐 때도 `/etc/bashrc`가 이 폴더를 불러옵니다.
- **SSH 키**: 공개 키 목록의 기본 위치는 홈 폴더의 `.ssh/authorized_keys`와 `.ssh/authorized_keys2`입니다. `/etc/ssh` 아래에 두는 것은 `AuthorizedKeysFile`을 바꾼 서버뿐입니다.

아래 명령은 읽기만 합니다.

```bash
systemctl list-unit-files --state=enabled
ls -l /etc/systemd/system /etc/cron.d
sudo ls -lR /var/spool/cron
sudo sshd -T | grep -i authorizedkeysfile
```

낯선 항목을 찾으면 지우기 전에 누가 만들었는지부터 확인합니다.

## /proc에 보이는 파일도 디스크를 쓸까

커널은 CPU와 메모리, 장치를 관리하는 리눅스의 핵심 부분입니다. 리눅스 서버에서 `cat`으로 `/proc/uptime`을 두 번 읽어 봅니다. 아래는 커널 소스의 출력 형식을 따른 예시입니다.

```console
$ cat /proc/uptime
84843.47 1457574.18
$ sleep 1
$ cat /proc/uptime
84844.48 1457579.80
```

첫 번째 숫자는 부팅한 뒤 몇 초가 지났는지 보여 줍니다. `sleep 1`로 1초 기다린 사이에 약 1초 늘었습니다. 두 번째 숫자는 각 CPU가 쉬었던 시간을 초 단위로 더한 값입니다. 여러 CPU가 동시에 쉬면 이 값이 첫 번째 숫자보다 클 수 있습니다.

```seq
title: /proc/uptime의 숫자는 언제 바뀔까
actors: [cat, 커널]
msgs:
  - { from: cat, to: 커널, t: 첫 번째 읽기 }
  - { note: 경과 시간과 쉬었던 시간을 계산, at: 커널 }
  - { from: 커널, to: cat, t: "84843.47 1457574.18", tone: blue }
  - { gap: sleep 1로 대기 }
  - { from: cat, to: 커널, t: 두 번째 읽기 }
  - { note: 두 값을 다시 계산, at: 커널 }
  - { from: 커널, to: cat, t: "84844.48 1457579.80", tone: blue }
```

커널은 `/proc/uptime`을 열어 읽는 순간에 두 값을 구해 글자로 바꿔 줍니다. 시간이 아무리 흘러도 디스크에 기록이 쌓이지 않습니다.

`/proc`에서는 이렇게 시스템이나 실행 중인 프로그램의 상태를 봅니다. `/sys`에서는 디스크 크기 같은 장치 정보를 읽습니다.

## /run에 둔 파일은 재부팅하면 어떻게 될까

실행 중인 프로그램에 붙는 번호를 PID라고 합니다. 웹 서버는 시작할 때 자기 PID를 `/run` 아래 파일에 적어 두기도 합니다.

부팅을 관리하는 systemd는 보통 `/run`에 tmpfs를 연결합니다. tmpfs는 메모리에 파일을 저장하는 파일 시스템입니다. 재부팅하면 그 안에 둔 파일은 사라집니다.

리눅스 서버에서 `/run`에 연결된 파일 시스템의 종류를 확인합니다. [findmnt(8)](https://man7.org/linux/man-pages/man8/findmnt.8.html)의 `-o FSTYPE`은 종류만 보여 줍니다. systemd가 `/run`을 연결한 서버라면 아래처럼 나옵니다.

```console
$ findmnt -n -o FSTYPE /run
tmpfs
```
