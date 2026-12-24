---
title: "/etc, /var, /proc은 왜 따로 있을까"
description: "디스크가 찼을 때 어디부터 살펴볼지, 리눅스 폴더마다 어떤 파일이 쌓이는지 알아봅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "설정은 /etc에, 설치한 프로그램은 /usr에, 프로그램을 쓰면서 쌓이는 자료는 /var에 둡니다."
  - "디스크가 차면 df로 어느 파일 시스템이 찼는지 확인하고 du로 그 안에서 큰 폴더를 찾습니다."
  - "/proc과 /sys에서 읽는 시스템 정보는 커널이 그때그때 만들어 보여 줍니다."
tags: [리눅스, 디렉터리, FHS, df, du, /proc]
needs: [first-commands]
next: [deleted-but-full, everything-is-a-file]
sources:
  - { t: "Linux Foundation, Filesystem Hierarchy Standard 3.0", u: "https://refspecs.linuxfoundation.org/FHS_3.0/fhs-3.0.pdf" }
  - { t: "systemd, File Hierarchy Requirements", u: "https://systemd.io/SYSTEMD_FILE_HIERARCHY_REQUIREMENTS/" }
  - { t: "GNU Coreutils 매뉴얼 14장, File space usage", u: "https://www.gnu.org/software/coreutils/manual/coreutils.html#File-space-usage" }
  - { t: "리눅스 커널 소스, fs/proc/uptime.c", u: "https://github.com/torvalds/linux/blob/master/fs/proc/uptime.c" }
  - { t: "리눅스 커널 문서, sysfs", u: "https://docs.kernel.org/filesystems/sysfs.html" }
---

웹 서버의 디스크가 꽉 찼습니다. 어제부터 접속자가 부쩍 늘었으니 접속 기록도 꽤 쌓였을 겁니다. 기록이 얼마나 쌓였는지 보려면 어느 폴더부터 열어 봐야 할까요?

접속 기록처럼 프로그램이 남기는 기록을 로그라고 합니다. 이런 로그 파일을 흔히 두는 곳이 `/var/log`입니다.

## /var 안에서 어디가 제일 클까

연습용 폴더에 `var`를 만들고 그 안에 접속 기록 대신 쓸 파일과 다른 예제 파일을 넣었습니다. `du`는 폴더 안의 파일이 차지하는 공간을 더해 줍니다.

```console
$ du -xk --max-depth=1 var | sort -nr
10256	var
8196	var/log
2052	var/lib
4	var/cache
```

맨 위의 `10256`은 `var` 전체 크기입니다. 그중 `var/log`가 `8196`을 씁니다. 여기서는 `-k`를 써서 1,024바이트를 한 단위로 셉니다. `var/log` 하나가 전체의 5분의 4쯤을 차지합니다.

`--max-depth=1`은 바로 아래 폴더까지만 따로 보여 달라는 뜻입니다. 더 깊이 들어 있는 파일도 합계에는 들어갑니다. `sort -nr`은 숫자가 큰 줄부터 보여 줍니다.

## 웹 서버 파일은 왜 여러 폴더에 흩어져 있을까

웹 서버가 요청을 받을 때마다 접속 기록은 한 줄씩 늘어납니다. 그렇다고 웹 서버의 실행 파일까지 매번 바뀌지는 않습니다. 리눅스에서는 이렇게 **언제, 왜 바뀌는지**에 따라 파일을 나눠 둡니다.

배포판에서 제공하는 프로그램은 주로 `/usr`에 설치합니다. 별도로 구한 프로그램은 `/opt` 아래에 한데 모아 설치하기도 합니다. 이 서버에서 쓸 설정은 `/etc`에 둡니다. 접속 기록을 어디에 남길지 바꿀 때 여는 파일이 설정 파일입니다. 그 설정에 따라 쌓이는 기록은 보통 `/var` 아래에 둡니다.

덕분에 `/usr`를 읽기 전용으로 두고도 로그를 계속 쓸 수 있습니다. 이런 용도에 맞춰 폴더별로 어떤 파일을 둘지 정한 표준이 FHS(Filesystem Hierarchy Standard)입니다.

`/bin/ls`와 `/usr/bin/ls`처럼 같은 명령이 두 곳에 보이기도 합니다. 두 폴더를 `/usr/bin`으로 합친 배포판에서는 `/bin`이 `/usr/bin`을 가리킵니다. 이렇게 다른 경로를 가리키는 파일을 심볼릭 링크라고 합니다. 이 방식으로 폴더를 합치는 일을 usr merge라고 부릅니다.

## /var/log를 비우면 어디에 여유가 생길까

리눅스에서 맨 위 폴더는 `/`입니다. 그 아래 폴더가 모두 같은 저장 공간을 쓰는 건 아닙니다. 파일 시스템은 파일과 폴더를 저장하고 관리하는 체계입니다. 폴더에 다른 파일 시스템을 연결하는 일을 마운트라고 합니다.

```compare
title: /가 꽉 찼고 /var/log에 오래된 로그가 있다면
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

그래서 실제 서버에서는 **`df -h`부터** 실행합니다. `Use%`가 사용률이고 `Mounted on`이 파일 시스템을 연결한 경로입니다. 가득 찬 줄의 맨 끝이 `/var`라면 다음처럼 확인합니다.

```bash
sudo du -xh --max-depth=1 /var | sort -hr
```

앞에서 쓴 `var`와 달리 맨 앞에 `/`가 붙습니다. 현재 폴더가 어디든 맨 위 폴더 바로 아래의 `var`를 찾습니다. `-h`를 쓰면 크기에 따라 M이나 G가 붙습니다. `-x`는 다른 파일 시스템으로 넘어가지 말라는 뜻입니다. `/var/log`를 따로 마운트했다면 그 안의 파일은 합계에서 빠집니다.

`/home`이 찼다면 사용자마다 따로 쓰는 홈 폴더를 살펴봅니다. `/boot`가 찼다면 부팅에 쓰는 파일을 확인합니다. 큰 파일을 풀다가 공간이 모자랐다면 임시 파일을 두는 `/tmp`도 확인합니다.

> [!WARNING]
> `/var/lib`에는 데이터베이스에 저장한 자료도 들어갑니다. 용량이 크다고 바로 지우지 마세요.

## /proc에 보이는 파일도 디스크를 쓸까

`cat`으로 같은 파일을 두 번 읽어 봅니다.

```console
$ cat /proc/uptime
84843.47 1457574.18
$ sleep 1
$ cat /proc/uptime
84844.48 1457579.80
```

첫 번째 숫자는 부팅한 뒤 몇 초가 지났는지 보여 줍니다. 1초 쉬었다가 읽었더니 약 1초 늘었습니다. 두 번째 숫자는 각 CPU가 쉬었던 시간을 모두 더한 값입니다. 여러 CPU가 동시에 쉬면 이 값이 첫 번째 숫자보다 클 수 있습니다.

이 숫자를 보려고 매초 디스크에 시간을 적어 둘 필요는 없습니다. 커널은 CPU와 메모리, 장치를 관리하는 리눅스의 핵심 부분입니다.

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

`/proc`에서는 이렇게 시스템이나 실행 중인 프로그램의 상태를 봅니다. 장치의 속성을 보여 주는 `/sys`도 읽을 때 커널이 값을 만들어 줍니다. 예를 들어 디스크 이름이 `sda`라면 크기는 `/sys/block/sda/size`에서 읽습니다. 이 값에 512바이트를 곱하면 디스크 크기가 됩니다. 프로그램이 디스크 자체를 읽고 쓸 때는 장치 파일인 `/dev/sda`를 엽니다.

## /run에 둔 파일은 재부팅하면 어떻게 될까

실행 중인 프로그램에 붙는 번호를 PID라고 합니다. 웹 서버는 시작할 때 자기 PID를 `/run` 아래 파일에 적어 두기도 합니다.

리눅스에서 부팅과 서비스 관리를 맡는 프로그램 중 하나가 systemd입니다. systemd는 보통 `/run`에 tmpfs를 연결합니다. tmpfs는 메모리에 파일을 저장하는 파일 시스템입니다. 재부팅하면 그 안에 둔 파일은 사라집니다.
