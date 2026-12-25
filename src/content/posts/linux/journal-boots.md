---
title: "재부팅 직전의 로그는 어디에 있을까"
description: "journalctl로 이전 부팅의 마지막 기록을 찾고, 같은 시간에 커널과 서비스가 남긴 로그를 대조합니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버에서 `sudo journalctl --list-boots`로 장애 시각과 맞는 부팅을 찾습니다."
  - "그 부팅이 목록에서 `-1`이면 `sudo journalctl -b -1 -n 20`으로 마지막 기록을 20개까지 봅니다."
  - "이전 부팅이 안 보이면 저널을 읽을 권한이 있는지, 그때 로그를 디스크에 저장했는지 확인합니다."
tags: [journalctl, systemd, journald, 재부팅, 커널 로그]
needs: [systemd-service]
next: [boot-root, first-15-minutes, free-memory]
sources:
  - { t: "systemd 매뉴얼, journalctl(1) 부팅별 조회와 읽기 권한", u: "https://www.freedesktop.org/software/systemd/man/latest/journalctl.html" }
  - { t: "systemd 매뉴얼, journald.conf(5) 저장 위치와 보관 한도", u: "https://www.freedesktop.org/software/systemd/man/latest/journald.conf.html" }
  - { t: "systemd 변경 기록, 부팅 목록과 설정 조회 명령, 259의 저장 기본값", u: "https://raw.githubusercontent.com/systemd/systemd/v259/NEWS" }
  - { t: "systemd 이슈 28250, 부팅 목록 출력 예시", u: "https://github.com/systemd/systemd/issues/28250" }
  - { t: "systemd 이슈 39062, 재부팅 직전의 저널 기록", u: "https://github.com/systemd/systemd/issues/39062" }
---

밤사이 가입 안내 메일이 한동안 나가지 않았습니다. 아침에 보니 서버가 재부팅됐고 밀린 메일도 다 나갔습니다. 메일이 끊긴 이유를 찾으려고 로그를 열었는데, 맨 위까지 올라가도 발송에 성공했다는 기록뿐입니다.

이 서버의 [메일 서비스](/posts/systemd-service/) 이름은 `worker.service`입니다. 서버에서 `sudo journalctl -u worker.service -b`로 로그를 열었습니다. `-b` 뒤에 아무것도 적지 않으면 **이번에 서버가 켜진 뒤**의 기록만 나옵니다.

## 부팅 목록에서 마지막 시각을 봅니다

systemd가 커널과 서비스에서 모은 로그를 저널이라고 합니다. `journalctl`은 이 저널을 읽는 명령입니다. systemd 209부터는 `--list-boots`로 저널에 남아 있는 부팅을 한 줄씩 볼 수 있습니다.

재부팅한 서버에서 다음 명령을 실행합니다. 아래는 [systemd 프로젝트에 공개된 부팅 목록](https://github.com/systemd/systemd/issues/28250)입니다. 앞쪽 여러 줄과 부팅 ID 뒷부분은 생략했습니다.

```console
$ sudo journalctl --list-boots
IDX BOOT ID     FIRST ENTRY                 LAST ENTRY
...
 -1 3f801767... Sat 2023-08-05 13:38:49 UTC Sat 2023-08-05 13:43:30 UTC
  0 86d123bc... Sat 2023-08-05 13:43:35 UTC Sat 2023-08-05 13:51:35 UTC
```

맨 왼쪽의 `IDX`는 목록 끝에서부터 센 번호입니다. 여기서는 `0`이 이번 부팅이고 `-1`이 그 앞 부팅입니다. 중간에 기록이 통째로 빠진 부팅이 있으면 `-1`이 예상보다 오래전일 수 있습니다. 그래서 오른쪽 두 칸에서 첫 기록과 마지막 기록의 시각을 확인합니다.

`-1`의 마지막 기록은 13시 43분 30초에 찍혔습니다. `0`의 첫 기록은 5초 뒤인 13시 43분 35초에 찍혔습니다. 이 두 시각만 보고 메일이 5초 동안 끊겼다고 볼 수는 없습니다. 서버가 꺼지기 한참 전부터 메일이 밀렸을 수도 있으니까요.

## 한 번 더 재부팅하면 번호가 바뀝니다

같은 기록을 나중에 다시 보려면 두 번째 칸의 `BOOT ID`를 적어 둡니다. 리눅스가 부팅할 때마다 새로 붙이는 식별자입니다. 저널에는 로그 한 건마다 그때의 부팅 ID가 함께 남습니다.

```compare
title: 앞의 기록이 남아 있고 새 부팅이 하나 추가되면
panels:
  - t: 처음 조회
    steps:
      - { t: "3f801767...", d: "번호 -1", tone: blue }
      - { t: "86d123bc...", d: "번호 0" }
  - t: 한 번 더 재부팅
    steps:
      - { t: "3f801767...", d: "번호 -2", tone: blue }
      - { t: "86d123bc...", d: "번호 -1" }
      - { t: 새 부팅, d: "번호 0" }
```

같은 서버에서 재부팅 직전의 기록을 엽니다. 목록에서 찾은 번호가 아직 `-1`이면 첫 번째 명령을 씁니다. 번호가 바뀌었다면 두 번째 명령처럼 `-b` 뒤에 미리 복사한 ID 32자를 넣습니다.

```bash
sudo journalctl -b -1 -n 20
sudo journalctl -b 3f8017673801411285f90f21231ca8c3 -n 20
```

`-n 20`은 고른 부팅의 마지막 기록을 20개까지 보여 줍니다. 처음에는 서비스 이름을 빼고 봅니다. 메일 프로그램이 멈춘 뒤에도 다른 서비스나 커널이 기록을 남겼을 수 있습니다.

## 커널과 메일 서비스의 로그를 같은 시간대로 좁힙니다

앞의 목록에는 13시 43분에 찍힌 기록이 두 부팅에 걸쳐 있습니다. 메일 서비스의 로그를 시간으로만 고르면 재부팅 전후의 기록이 섞일 수 있습니다. [`journalctl -k`](/posts/ring-buffer/)로 커널 로그를 열면 기본으로 이번 부팅만 보입니다.

앞의 예에서 13시 43분 30초까지의 기록을 찾으려면 양쪽에 `-b -1`을 붙입니다. 직접 해 볼 때는 부팅 번호와 시각을 내 서버의 목록에 맞춥니다. `worker.service`도 조사할 서비스 이름으로 바꿉니다.

같은 서버에서 첫 번째 명령으로 커널 로그를, 두 번째 명령으로 메일 서비스 로그를 엽니다.

```bash
sudo journalctl -k -b -1 \
  --since '2023-08-05 13:43:00 UTC' --until '2023-08-05 13:43:35 UTC'
sudo journalctl -u worker.service -b -1 \
  --since '2023-08-05 13:43:00 UTC' --until '2023-08-05 13:43:35 UTC'
```

`--since`와 `--until`로 정한 범위에는 시작 시각과 끝 시각도 들어갑니다. 그런데 끝 시각을 13시 43분 35초로 잡아도 그때 찍힌 이번 부팅의 첫 줄은 나오지 않습니다. **부팅과 시간 두 조건을 모두 만족해야** 하기 때문입니다.

여기서는 목록에 맞춰 협정 세계시(`UTC`)를 썼습니다. 날짜를 빼면 오늘로 해석하므로 자정을 넘겨 조사할 때는 날짜까지 적습니다.

예를 들어 메일 서비스가 파일을 읽지 못했다면 그 시각을 표시해 둡니다. 커널 로그에서 그 직전에 디스크 읽기 오류가 있었는지 봅니다. 범위 안에 발송 실패 기록이 없다면 두 명령의 `--since`를 함께 앞당깁니다.

## 마지막 줄에서 조금 더 거슬러 올라갑니다

이번에는 다른 서버에서 이전 부팅의 로그를 열어 본 예입니다. [systemd 이슈에 실린 출력](https://github.com/systemd/systemd/issues/39062)에서 끝부분 세 줄을 고르고 서버 이름을 바꿨습니다.

```console
$ sudo journalctl -b -1
...
Sep 16 11:17:49 web-01 systemd[1]: Reached target reboot.target - System Reboot.
Sep 16 11:17:49 web-01 systemd[1]: Shutting down.
...
Sep 16 11:17:50 web-01 systemd-journald[1377]: Journal stopped
```

마지막 줄의 `Journal stopped`는 로그를 모으는 서비스인 `systemd-journald`가 멈췄다는 뜻입니다. 1초 전의 `reboot.target`과 `Shutting down.`을 보니 systemd가 이미 재부팅을 위해 종료 절차를 밟고 있었습니다. 이 세 줄로는 누가 왜 재부팅을 요청했는지 알 수 없습니다.

## 목록에 이번 부팅만 있다면

`journalctl`은 내 계정으로 읽을 수 있는 저널만 보여 줍니다. [journalctl(1)](https://www.freedesktop.org/software/systemd/man/latest/journalctl.html)에 따르면 root와 `systemd-journal`, `adm`, `wheel` 그룹의 사용자는 모든 저널을 읽을 수 있습니다. Ubuntu에서 설치할 때 만든 계정은 보통 `adm`에 들어 있습니다. 처음에 `sudo`를 빼고 조회했다면 해당 서버에서 `sudo`를 쓸 권한이 있는지 확인합니다. 권한이 있으면 `sudo journalctl --list-boots`로 목록을 다시 봅니다.

그래도 한 줄뿐이면 저널을 어디에 저장했는지 살펴봅니다. systemd 239 이상인 서버에서는 다음 명령으로 기본 설정 파일과 추가 설정 파일을 함께 읽습니다.

```bash
sudo systemd-analyze cat-config systemd/journald.conf
```

`[Journal]` 아래에서 `#`으로 시작하는 주석을 빼고 `Storage=`를 찾습니다. 여러 파일에 값이 있다면 출력에서 뒤에 나온 설정이 앞의 값을 덮어씁니다.

| Storage 값 | 새로 들어온 저널을 저장하는 곳 |
| --- | --- |
| `volatile` | 메모리의 `/run/log/journal`에만 씁니다. 재부팅하면 사라집니다. |
| `persistent` | 디스크의 `/var/log/journal`에 씁니다. 폴더가 없으면 만듭니다. 부팅 초기나 디스크에 쓸 수 없을 때는 메모리를 씁니다. |
| `auto` | `/var/log/journal`이 있으면 `persistent`처럼, 없으면 `volatile`처럼 동작합니다. |
| `none` | 저널에 저장하지 않습니다. |

설정 파일에 `Storage=`가 없으면 기본값을 따릅니다. systemd 프로젝트는 259부터 기본 저널의 저장 방식을 `auto`에서 `persistent`로 바꿨습니다. 다만 배포판이 systemd를 빌드할 때 다른 기본값을 고를 수 있습니다.

> [!WARNING]
> 지금 설정이 `persistent`여도 이전 부팅 때 디스크에 썼는지는 알 수 없습니다. 디스크에 썼어도 보관 용량을 넘으면 오래된 저널 파일부터 지울 수 있습니다. 목록에 해당 부팅이 없다면 시간 범위를 넓혀도 사라진 기록은 나오지 않습니다.

## 다음 부팅부터 디스크에 남기려면

설정이 `volatile`이거나, `auto`인데 `/var/log/journal`이 없다면 이번 부팅의 기록도 재부팅하면 사라집니다. 기본 설정 파일은 그대로 두고 [추가 설정 파일](https://www.freedesktop.org/software/systemd/man/latest/journald.conf.html)을 하나 만듭니다. 같은 이름의 파일이 있으면 바꾸지 않고 멈춥니다.

```bash
conf=/etc/systemd/journald.conf.d/persistent.conf
if [ -e "$conf" ]; then
  echo "$conf가 이미 있습니다" >&2
else
  sudo mkdir -p /etc/systemd/journald.conf.d &&
  printf '[Journal]\nStorage=persistent\n' | sudo tee "$conf" > /dev/null &&
  sudo systemctl restart systemd-journald &&
  sudo journalctl --flush
fi
```

`systemd-journald`를 재시작해야 새 설정을 읽습니다. `--flush`는 메모리에 있던 이번 부팅의 기록을 디스크로 옮깁니다. 앞의 `cat-config`를 다시 실행해 마지막 `Storage=`가 `persistent`인지 봅니다. 이 파일보다 뒤에 읽는 파일이 다른 값을 정하면 그 값이 이깁니다.

`ls /var/log/journal`에 폴더가 생겼는지, `sudo journalctl --disk-usage`가 디스크 사용량을 보여 주는지 확인합니다. 다음 재부팅 뒤 `sudo journalctl --list-boots`에 줄이 두 개 이상 나오면 이전 부팅의 기록이 남은 것입니다. 되돌릴 때는 `sudo rm /etc/systemd/journald.conf.d/persistent.conf`로 파일을 지우고 `systemd-journald`를 다시 재시작합니다. 처음에 `auto`이고 `/var/log/journal`이 없었다면 남은 폴더 때문에 계속 디스크에 씁니다. 이때는 `sudo rm -r /var/log/journal`로 폴더와 기록도 지우고 재시작합니다.
