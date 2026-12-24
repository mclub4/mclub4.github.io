---
title: "처음 보는 서버에 들어갔을 때 치는 명령 12개"
description: "SSH로 접속한 뒤 서버 이름을 확인하고, 웹 요청이 어디까지 왔는지 로그와 서비스 상태를 따라가 봅니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "먼저 `whoami`로 계정을, `hostname`으로 서버를, `pwd`로 현재 폴더를 확인합니다."
  - "메모리 여유는 `free -h`의 `available`에서 봅니다. 로그를 더 쓸 공간은 로그 폴더에서 `df -h .`을 치고 `Avail`을 봅니다."
  - "웹 서버가 실행 중이어도 요청이 도착했는지는 따로 확인해야 합니다. 접속 로그를 열어 두고 페이지를 다시 불러옵니다."
tags: [리눅스, SSH, ls, tail, free, systemctl]
needs: []
next: [directories, permissions]
sources:
  - { t: "GNU Coreutils 매뉴얼", u: "https://www.gnu.org/software/coreutils/manual/coreutils.html" }
  - { t: "Linux 매뉴얼: free(1)", u: "https://man7.org/linux/man-pages/man1/free.1.html" }
  - { t: "Linux 매뉴얼: ss(8)", u: "https://man7.org/linux/man-pages/man8/ss.8.html" }
  - { t: "systemd 매뉴얼: systemctl(1)", u: "https://man7.org/linux/man-pages/man1/systemctl.1.html" }
  - { t: "systemd 매뉴얼: journalctl(1)", u: "https://man7.org/linux/man-pages/man1/journalctl.1.html" }
---

웹 페이지가 열리지 않는다고 합니다. 처음 보는 서버에 SSH로 접속하니 까만 화면에 커서만 깜빡입니다. 옆에 띄워 둔 다른 서버 창도 똑같이 생겼습니다. 어느 쪽이 방금 들어온 서버일까요?

```console
$ whoami
app
$ hostname
web-01
```

계정은 `app`, 서버는 `web-01`입니다. 점검할 서버가 맞는지 먼저 봅니다.

계정이 속한 그룹은 `id`의 `groups=` 뒤에 나옵니다. 어떤 리눅스를 쓰는지 궁금하면 `cat /etc/os-release`에서 `PRETTY_NAME` 줄을 읽습니다.

## 로그 파일은 어디에 있을까

로그는 프로그램이 남긴 기록입니다. 연습용으로 `logs` 폴더에 두 줄짜리 파일을 만들었습니다.

```console
$ pwd
/tmp/check-web
$ cd logs
$ pwd
/tmp/check-web/logs
$ ls -al
total 16
drwxrwxr-x 3 app app 4096 Dec 24 15:54 .
drwx------ 3 app app 4096 Dec 24 15:54 ..
-rw-rw-r-- 1 app app   31 Dec 24 15:54 access.log
drwxrwxr-x 2 app app 4096 Dec 24 15:54 old
```

`cd logs`를 쳤을 때는 아무 말이 없습니다. 다시 `pwd`를 쳐 보니 경로 끝에 `/logs`가 붙었습니다.

`ls -al`에서 `a`는 점으로 시작하는 이름까지, `l`은 파일 정보를 길게 보여 달라는 뜻입니다. **맨 오른쪽에서 이름을 찾고 맨 왼쪽에서 종류를 봅니다.** `d`로 시작하는 `old`는 폴더고, `-`로 시작하는 `access.log`는 일반 파일입니다.

```dirs
title: logs에서 본 폴더와 파일
items:
  - t: /tmp/check-web
    d: "한 단계 위로 가려면 `cd ..`"
    children:
      - t: logs
        d: "현재 폴더 `.`"
        tone: blue
        children:
          - access.log | less로 열 파일
          - old | cd old로 들어갈 폴더
```

## 새로 고침을 하면 한 줄이 늘어날까

이미 찍힌 기록을 읽을 때는 `less access.log`를 씁니다. 긴 로그에서 `/error`를 치고 Enter를 누르면 다음 `error`가 있는 줄로 이동합니다. 다음 검색 결과로 가려면 `n`, 다 읽고 나오려면 `q`를 누릅니다.

새 기록이 올라오는 모습은 `tail -f`로 봅니다.

```console
$ tail -f access.log
request received
response sent
```

처음 보이는 두 줄은 파일에 있던 내용입니다. `tail`은 기본으로 끝에서 10줄까지 보여 줍니다. `-f`를 붙이면 그 뒤에 더 쓰이는 줄도 계속 보여 줍니다.

실제 서버에서는 접속 로그에 이렇게 `tail -f`를 걸어 두고 페이지를 새로 고칩니다. 새 줄에 방금 요청한 시각과 주소가 찍히는지 봅니다. 새 줄이 없으면 접속 기록을 다른 파일에 쓰는지도 확인합니다. 다 봤으면 `Ctrl+C`로 멈춥니다.

## 로그를 더 쓸 자리가 있을까

```console
$ df -h .
Filesystem      Size  Used Avail Use% Mounted on
/dev/sdd       1007G  228G  729G  24% /tmp
```

서버 한 대에서도 폴더마다 쓰는 디스크가 다를 수 있습니다. 그래서 로그 폴더에서 `df -h` 뒤에 점을 붙였습니다. `Mounted on`은 이 디스크가 연결된 폴더입니다. 남은 공간은 `Avail` 아래의 `729G`입니다.

## 메모리는 얼마나 더 쓸 수 있을까

```console
$ free -h
               total        used        free      shared  buff/cache   available
Mem:            31Gi       9.9Gi       6.1Gi       189Mi        15Gi        21Gi
...
```

`Mem:` 줄에서 빈 메모리는 `6.1Gi`인데, 쓸 수 있는 메모리는 `21Gi`입니다. 어떻게 빈자리보다 더 쓸 수 있을까요?

```bars
title: 같은 메모리를 두 가지 기준으로 봅니다
rows:
  - { t: 지금 비어 있는 양, v: 6.1, label: 6.1Gi, tone: gray }
  - { t: 새로 쓸 수 있는 양, v: 21, label: 21Gi, tone: blue }
foot: 두 번째 막대에 첫 번째 막대가 포함됩니다.
```

리눅스는 한 번 읽은 파일 내용을 메모리에 남겨 둡니다. 다음에 같은 파일을 읽을 때 디스크까지 가지 않아도 됩니다. 이렇게 남겨 둔 내용을 캐시라고 합니다. 프로그램에 메모리가 필요하면 캐시 일부를 비울 수 있습니다. 그만큼을 감안해 추정한 값이 `available`입니다.

## 어떤 프로그램이 돌고 있을까

서버를 켠 뒤 흐른 시간은 `uptime`의 `up` 뒤에 나옵니다.

실행 중인 프로그램을 프로세스라고 합니다. `ps -ef`의 `CMD`에서 명령을 찾으면 같은 줄의 `PID`가 프로세스 번호입니다. CPU 사용률이 궁금하면 `top`의 `%CPU` 열을 봅니다.

## 웹 서버가 연결을 받고 있을까

포트는 서버에서 어느 프로그램으로 연결할지 구분하는 번호입니다. `ss -tlnp`를 치면 TCP 연결을 기다리는 포트가 나옵니다. `Local Address:Port`에서 콜론 뒤의 번호를 봅니다. `Process`에는 프로그램 이름과 PID가 나옵니다. 다른 계정의 프로그램은 권한에 따라 이름이 안 보일 수 있습니다.

웹 서버로 nginx를 쓰고 systemd로 서비스를 관리한다면 두 군데를 더 봅니다.

- `systemctl status nginx`의 `Active:` 줄이 `active (running)`이면 지금 실행 중입니다.
- `journalctl -u nginx`는 nginx 서비스의 기록을 보여 줍니다. 문제가 생긴 시각의 오류를 찾습니다. 기록이 안 보이면 `sudo`를 붙입니다.

`running`인데 접속 기록이 없다면 포트 번호 옆의 주소도 봅니다. 주소가 `127.0.0.1`뿐이면 다른 서버에서 그 포트로 직접 연결할 수 없습니다.

## 처음 접속했을 때 꺼내 볼 명령 12개

| 명령 | 먼저 볼 곳 |
| --- | --- |
| `whoami` | 현재 계정 이름 |
| `hostname` | 서버 이름 |
| `pwd` | 현재 폴더의 전체 경로 |
| `ls -al` | 오른쪽 이름과 맨 앞 글자 |
| `cd logs` | 이동한 뒤 `pwd`로 확인한 경로 |
| `less access.log` | `/`로 찾은 오류 앞뒤 줄 |
| `tail -f access.log` | 요청 직후에 늘어난 줄 |
| `df -h .` | 현재 폴더가 있는 디스크의 `Avail` |
| `free -h` | `Mem:` 줄의 `available` |
| `ss -tlnp` | `Local Address:Port` |
| `systemctl status nginx` | `Active:` 줄 |
| `journalctl -u nginx` | 문제가 생긴 시각의 기록 |

옵션이 기억나지 않으면 `ls --help`로 짧은 설명을 봅니다. 더 자세한 설명은 `man ls`에 있습니다. 파일 이름이 길면 `less acc`까지만 치고 Tab을 눌러 보세요. 그 글자로 시작하는 파일이 하나면 나머지를 채워 줍니다.

> [!WARNING]
> `rm -rf "$dir"/*`에서 변수 `dir`이 비어 있으면 경로가 `/*`로 바뀝니다. 지우기 전에 변수에 어느 경로가 들어 있는지 확인합니다.
> 출력을 파일로 보내는 `>`는 기본적으로 파일을 덮어씁니다. 로그를 읽으려다 `less > access.log`를 치면 파일이 비어 버립니다.
