---
title: "처음 보는 서버에 들어갔을 때 치는 명령 12개"
description: "SSH로 접속한 뒤 서버 이름을 확인하고, 웹 요청이 어디까지 왔는지 로그와 서비스 상태를 따라가 봅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "먼저 `whoami`로 계정을, `hostname`으로 서버를, `pwd`로 현재 폴더를 확인합니다."
  - "로그 폴더에서 `df -h .`의 `Avail`로 남은 공간을, `free -h`의 `available`로 메모리 여유를 가늠합니다."
  - "웹 서버가 실행 중이어도 요청이 도착했는지는 접속 로그에서 따로 확인합니다."
tags: [리눅스, SSH, ls, tail, free, systemctl]
needs: []
next: [directories, permissions]
sources:
  - { t: "Red Hat 시스템 관리 가이드, df 출력 예시", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/7/html/system_administrators_guide/ch-system_monitoring_tools" }
  - { t: "리눅스 커널 6.12, si_mem_available 계산", u: "https://github.com/torvalds/linux/blob/v6.12/mm/show_mem.c" }
  - { t: "Linux 매뉴얼: ip(7)", u: "https://man7.org/linux/man-pages/man7/ip.7.html" }
  - { t: "Ubuntu 문서, nginx 실행 상태 확인", u: "https://ubuntu.com/os/docs/latest/how-to/servers/web-services/install-nginx/" }
  - { t: "Ubuntu 버그 보고서 1835464, nginx 시작 실패 기록", u: "https://lists.ubuntu.com/archives/foundations-bugs/2019-October/399172.html" }
---

웹 페이지가 열리지 않는다고 합니다. 처음 보는 서버에 SSH로 원격 접속하니 까만 화면에 커서만 깜빡입니다. 옆에 띄워 둔 다른 서버 창도 똑같이 생겼습니다. 어느 쪽이 방금 들어온 서버일까요?

두 창에서 각각 계정과 서버 이름을 확인합니다. 아래는 방금 들어온 창의 출력이고, `whoami`와 `hostname` 매뉴얼을 따른 예시입니다.

```console
$ whoami
app
$ hostname
web-01
```

계정은 `app`, 서버는 `web-01`입니다.

## 로그 파일은 어디에 있을까

로그는 프로그램이 남긴 기록입니다. 연습용 서버의 첫 번째 창에서 Bash로 두 줄짜리 로그를 만듭니다. `mktemp -d`로 빈 폴더를 만들고 경로를 `work`에 담습니다. 폴더 생성이나 이동에 실패하면 `&&` 뒤의 명령은 실행하지 않습니다.

```bash
work=$(mktemp -d /tmp/check-web.XXXXXX) && cd "$work" &&
mkdir -p logs/old &&
printf 'request received\nresponse sent\n' > logs/access.log
```

첫 창에서 `logs`로 이동합니다. Bash와 `ls` 매뉴얼의 형식을 따른 예시입니다.

```console
$ pwd
/tmp/check-web.AbcDef
$ cd ./logs
$ pwd
/tmp/check-web.AbcDef/logs
$ ls -al
...
drwxrwxr-x ... .
drwx------ ... ..
-rw-rw-r-- ... access.log
drwxrwxr-x ... old
```

`cd`로 이동한 뒤 `pwd`로 현재 경로를 보니 끝에 `/logs`가 붙었습니다.

`ls -al`에서 `a`는 점으로 시작하는 이름까지, `l`은 파일 정보를 길게 보여 달라는 뜻입니다. **오른쪽에서 이름을, 맨 왼쪽에서 종류를 봅니다.** `d`는 폴더, `-`는 일반 파일입니다.

```dirs
title: logs에서 본 폴더와 파일
items:
  - t: /tmp/check-web.AbcDef
    d: "한 단계 위 폴더 `..`"
    children:
      - t: logs
        d: "현재 폴더 `.`"
        tone: blue
        children:
          - access.log | less로 열 파일
          - old | 비어 있는 폴더
```

## 새로 고침을 하면 한 줄이 늘어날까

첫 창에서 `less access.log`로 파일을 엽니다. `/response`를 치고 Enter를 누르면 둘째 줄을 찾습니다. `q`로 나옵니다.

같은 서버에 같은 계정으로 창을 하나 더 엽니다. 새 창에서 경로의 `AbcDef`를 첫 창의 `pwd`에 나온 값으로 바꿔 실행합니다. `tail` 매뉴얼과 연습 파일을 바탕으로 한 예시입니다.

```console
$ tail -f /tmp/check-web.AbcDef/logs/access.log
request received
response sent
```

`tail`은 기본으로 끝에서 10줄까지 보여 줍니다. `-f`를 붙이면 파일에 새 내용이 추가될 때마다 보여 줍니다.

첫 번째 창으로 돌아가 `>>`로 연습 파일 끝에 한 줄을 덧붙입니다. `>>`는 파일 끝에 덧붙이고, `>`는 파일을 비우고 새로 씁니다. 실제 로그에 `>`를 잘못 쓰면 기록이 사라집니다.

```bash
printf 'request received\n' >> "$work/logs/access.log"
```

`tail` 매뉴얼에 나온 대로 두 번째 창에 한 줄이 더 나타납니다.

```text
request received
```

`Ctrl+C`로 멈춥니다. 연습이 끝나면 첫 창에서 `cd / && rm -r -- "$work"`로 연습 폴더를 지웁니다.

실제 웹 서버에서는 `tail -f`로 접속 로그를 열어 둡니다. 내 PC에서 페이지를 새로 고치고 요청 시각과 경로가 맞는 줄을 찾습니다. 새 줄이 없으면 다른 파일에 쓰는지, 여러 줄을 모아 쓰는지도 봅니다.

## 로그를 더 쓸 자리가 있을까

서버의 로그 폴더에서 실행합니다. Red Hat 문서의 `df -h` 출력에서 `/` 행을 골라 장치 이름을 바꿨습니다.

```console
$ df -h .
Filesystem      Size  Used Avail Use% Mounted on
/dev/example     18G  4.2G   13G  25% /
```

서버 한 대에서도 폴더마다 파일시스템이 다를 수 있습니다. 점을 붙이면 현재 폴더가 속한 파일시스템의 공간을 봅니다. 남은 공간은 `Avail` 아래의 `13G`(약 13GiB)입니다.

## 메모리는 얼마나 더 쓸 수 있을까

서버에서 메모리를 봅니다. `free` 매뉴얼의 형식을 따른 예시입니다.

```console
$ free -h
               total        used        free      shared  buff/cache   available
Mem:            31Gi       9.9Gi       6.1Gi       189Mi        15Gi        21Gi
...
```

`Mem:` 줄에서 빈 메모리(`free`)는 6.1GiB인데 새로 쓸 수 있는 양(`available`)은 약 21GiB입니다.

```bars
title: 같은 메모리를 두 가지 기준으로 봅니다
rows:
  - { t: 지금 비어 있는 양, v: 6.1, label: 6.1GiB, tone: gray }
  - { t: 새로 쓸 수 있는 양, v: 21, label: 약 21GiB, tone: blue }
foot: available은 메모리의 일부를 저장 장치로 옮기는 스왑 없이 새 프로그램에 내줄 수 있는 양의 추정치입니다.
```

리눅스는 한 번 읽은 파일 내용을 메모리에 남겨 둡니다. 이를 캐시라고 합니다. `available`을 추정할 때는 빈 메모리에서 예약분을 뺍니다. 여기에 캐시 등에서 비울 수 있는 양을 더합니다.

## 웹 서버가 연결을 받고 있을까

포트는 연결할 서비스를 구분하는 번호입니다. 웹 서버가 여러 대라면 잘 되는 서버와 안 되는 서버를 비교할 때 차이가 잘 보입니다. 두 웹 서버에서 각각 TCP 연결을 기다리는 포트를 봅니다. `-p`는 포트를 연 프로그램 이름을 보여 주는데, 다른 계정의 프로그램은 `sudo`를 붙여야 보입니다. 아래는 `ss` 소스 코드와 `ip` 매뉴얼을 바탕으로 만든 예시입니다.

```console
$ sudo ss -tlnp
State  ... Local Address:Port ...
LISTEN ...     127.0.0.1:80 ...

$ sudo ss -tlnp
State  ... Local Address:Port ...
LISTEN ...       0.0.0.0:80 ...
```

두 출력 모두 콜론 뒤에 포트 번호 80이 보입니다. `127.0.0.1`로만 기다리면 같은 서버 안에서만 직접 연결할 수 있습니다. `0.0.0.0`이면 서버의 모든 IPv4 주소에서 기다립니다. 이때도 방화벽이 연결을 막을 수 있습니다.

systemd는 서비스를 시작하고 관리하는 프로그램이고, journalctl은 systemd가 모은 로그를 읽는 명령입니다. 서버에서 systemd로 웹 서버 nginx를 관리한다면 실행 상태도 봅니다. Ubuntu 공식 문서의 출력 일부입니다.

```console
$ systemctl status nginx
...
     Active: active (running) since Sun 2023-08-20 01:04:22 UTC; 53s ago
...
```

`active (running)`은 지금 실행 중이라는 뜻입니다. 서버에서 시스템 로그를 읽을 수 있는 계정으로 장애 시각의 기록도 봅니다. 아래는 Ubuntu 버그 보고서의 기록을 `journalctl` 형식에 맞춘 예시입니다.

```console
$ journalctl -u nginx
...
... systemd[1]: nginx.service: Start-pre operation timed out. Terminating.
... systemd[1]: nginx.service: Failed with result 'timeout'.
...
```

이 예에서는 nginx가 시작 준비 단계(`Start-pre`)에서 제한 시간을 넘겨 시작하지 못했습니다.

## 처음 접속했을 때 꺼내 볼 명령 12개

| 명령 | 먼저 볼 곳 |
| --- | --- |
| `whoami` | 현재 계정 이름 |
| `hostname` | 서버 이름 |
| `pwd` | 현재 폴더의 전체 경로 |
| `ls -al` | 오른쪽 이름과 맨 앞 글자 |
| `cd ./logs` | 이동 뒤 `pwd`로 본 경로 |
| `less access.log` | `/`로 찾은 줄 |
| `tail -f access.log` | 요청 시각과 경로 |
| `df -h .` | 현재 폴더가 속한 파일시스템의 `Avail` |
| `free -h` | `Mem:` 줄의 `available` 추정치 |
| `sudo ss -tlnp` | `Local Address:Port` |
| `systemctl status nginx` | 현재 상태(`Active:`) |
| `journalctl -u nginx` | 장애 시각의 서비스 기록 |
