---
title: "그룹에 넣었는데 왜 다시 로그인해야 할까"
description: "같은 셸에서 id app과 id가 서로 다른 그룹을 보여 주는 이유를 확인합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`id app`은 지금 계정에 등록된 그룹을 조회하고, `id`는 셸에서 물려받은 그룹을 보여 줍니다."
  - "계정에 그룹을 추가해도 이미 열린 셸의 그룹 목록은 그대로입니다."
  - "다시 로그인하면 로그인 프로그램이 최신 그룹 목록을 읽어 새 셸에 넘깁니다."
tags: [id, 보조 그룹, 로그인, 셸, usermod]
needs: [permissions]
next: [file-acl, sudo-scope]
sources:
  - { t: "GNU Coreutils 매뉴얼, id가 그룹을 조회하는 방법", u: "https://www.gnu.org/software/coreutils/manual/html_node/id-invocation.html" }
  - { t: "Linux 매뉴얼, credentials(7)", u: "https://man7.org/linux/man-pages/man7/credentials.7.html" }
  - { t: "Linux 매뉴얼, initgroups(3)", u: "https://man7.org/linux/man-pages/man3/initgroups.3.html" }
  - { t: "Linux 매뉴얼, getgroups(2)", u: "https://man7.org/linux/man-pages/man2/getgroups.2.html" }
  - { t: "Linux 매뉴얼, proc_pid_status(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_status.5.html" }
---

점검용 계정 `app`으로 서버 로그를 읽으려고 합니다. 이 서버에서는 `logs` 그룹에 읽기 권한을 줬습니다. 관리자가 `app`을 그룹에 넣고 확인한 화면까지 보내 줬습니다. 그런데 미리 접속해 둔 터미널에서 내 그룹을 확인하면 `logs`가 빠져 있습니다.

## 계정 이름을 붙이면 결과가 달라집니다

`id`는 사용자와 그룹을 보여 주는 명령입니다. `-nG`를 붙이면 그룹 이름만 나옵니다. 다음은 이 글 뒷부분의 도커 실습에서 얻은 결과입니다. `app`으로 서버에 미리 접속해 둔 터미널에서 두 명령을 차례로 실행합니다.

```console
$ id -nG app
app logs
$ id -nG
app
```

**계정 이름을 붙였을 때만 `logs`가 나옵니다.**

실행 중인 프로그램을 프로세스라고 합니다. 명령을 받아 실행하는 셸도, 방금 실행한 `id`도 각각 프로세스입니다. 리눅스는 프로세스마다 사용자 번호(UID)와 그룹 번호(GID)를 따로 기억합니다.

`id app`은 서버에 등록된 계정 정보를 읽어 `app`이 지금 어느 그룹에 속하는지 찾습니다. 반면 `id`만 치면 `id` 프로세스가 셸에서 물려받은 그룹을 보여 줍니다. 관리자가 계정 정보를 고쳐도 이미 실행 중인 셸의 그룹 목록은 바뀌지 않습니다.

## 셸을 하나 더 띄워도 그대로입니다

`bash -c`는 새 Bash 셸에서 뒤에 적은 명령을 실행하고 끝냅니다. 같은 서버의 기존 셸에서 한 번 더 그룹을 확인합니다.

```console
$ bash -c 'id -nG'
app
```

이번에도 `logs`가 없습니다. 프로세스가 다른 프로세스를 만들면 둘을 부모와 자식이라고 부릅니다. 자식은 부모의 사용자 번호와 그룹 목록을 물려받습니다. 방금 띄운 Bash의 부모는 그룹을 추가하기 전에 열어 둔 셸입니다. Bash가 `id`를 실행할 때도 그 목록이 그대로 이어집니다.

```compare
title: app을 logs 그룹에 추가한 뒤
panels:
  - t: 기존 셸에서 실행
    tone: orange
    steps:
      - 기존 셸 | 변경 전 목록
      - bash | 부모 셸의 목록을 물려받음
      - id | logs 없음
  - t: 다시 로그인
    tone: green
    steps:
      - 로그인 프로그램 | 변경된 계정 정보를 조회
      - 새 셸 | 새 목록으로 시작
      - id | logs 있음
```

로그인 프로그램은 셸을 실행하기 전에 계정 정보를 새로 읽습니다. 계정에 기본으로 지정한 그룹 하나를 **기본 그룹**이라고 합니다. `logs`처럼 추가로 속한 그룹은 **보조 그룹**입니다. 로그인 프로그램은 둘 다 새 셸에 넘깁니다.

커널은 프로세스와 파일 등을 관리하는 운영체제의 핵심입니다. 커널은 [파일의 그룹 권한](/posts/permissions/)을 확인할 때 파일을 열려는 프로세스의 그룹 번호를 봅니다. 그래서 새 그룹이 적용됐는지 확인하려면 로그를 열 터미널에서 계정 이름을 빼고 `id`를 칩니다.

## 그룹을 추가하기 전에 셸을 열어 둡니다

두 목록이 언제 달라지는지 도커로 확인해 봅니다. 실습용 리눅스 환경을 컨테이너 하나에 따로 만듭니다. 처음에는 `app`을 기본 그룹에만 넣습니다.

도커를 쓸 수 있는 PC에서 터미널 두 개를 엽니다. 이미 `group-lab`이라는 컨테이너가 있다면 실습에 쓸 이름을 세 명령에서 모두 바꿉니다. 첫 번째 터미널에서 컨테이너를 띄우고 그 안에 계정과 그룹을 만듭니다.

```bash
docker run --rm -it --name group-lab debian:bookworm-slim sh -ec '
  groupadd -g 1000 app
  groupadd -g 1001 logs
  useradd -m -u 1000 -g app app
  exec su - app
'
```

`groupadd`로 그룹 두 개를 만들고 `useradd`로 점검용 계정을 만듭니다. 사용자 `app`과 기본 그룹 `app`의 번호는 각각 1000으로 정했습니다. `logs`의 그룹 번호는 1001입니다.

마지막 줄의 [`su - app`](https://github.com/util-linux/util-linux/blob/v2.38.1/login-utils/su-common.c#L785-L818)은 `app`으로 로그인할 때처럼 셸을 엽니다. 이때 `su`는 `initgroups()` 함수를 불러 계정 정보를 바탕으로 보조 그룹 목록을 만듭니다. 이어서 기본 그룹 번호와 사용자 번호를 설정하고 셸을 실행합니다.

첫 번째 터미널에 `app` 셸이 뜨면 그대로 둡니다. [`usermod -aG`](https://manpages.debian.org/bookworm/passwd/usermod.8.en.html)는 기존 보조 그룹을 유지하면서 새 그룹을 더합니다. PC의 두 번째 터미널에서 같은 컨테이너에 명령을 보내 `app`을 `logs` 그룹에 추가합니다.

```bash
docker exec group-lab usermod -aG logs app
```

## 기존 셸에는 1001이 없습니다

`$$`는 지금 명령을 입력하는 셸의 프로세스 번호(PID)입니다. `/proc/PID/status`에서 그 프로세스의 상태를 볼 수 있습니다.

첫 번째 터미널의 `app` 셸에서 확인합니다.

```console
$ id app
uid=1000(app) gid=1000(app) groups=1000(app),1001(logs)
$ id
uid=1000(app) gid=1000(app) groups=1000(app)
$ grep '^Groups:' /proc/$$/status
Groups:	1000
```

여기서 `gid`는 기본 그룹 번호입니다. `id`의 `groups`에는 기본 그룹과 보조 그룹이 함께 나옵니다. 반면 셸의 `Groups` 줄은 보조 그룹 목록입니다. 프로그램이 `getgroups()`를 호출하면 커널은 그 프로그램의 보조 그룹 번호를 돌려줍니다.

기본 그룹 번호인 1000이 왜 보조 그룹 목록에도 있을까요? `su`는 `initgroups()`에 계정 이름과 함께 기본 그룹 번호를 넘깁니다. 이 함수는 넘겨받은 번호도 목록에 넣습니다.

여기서 찾을 번호는 `logs`의 **1001**입니다. `id app`에도 1001이 없다면 계정에 그룹이 제대로 등록됐는지부터 확인합니다. 지금처럼 계정에만 1001이 보이면 `app`으로 다시 로그인합니다.

## 새로 로그인한 셸에서 확인합니다

PC의 두 번째 터미널에서 같은 컨테이너에 `app`의 로그인 셸을 하나 더 엽니다.

```bash
docker exec -it group-lab su - app
```

두 번째 터미널의 새 `app` 셸에서 같은 명령을 실행합니다.

```console
$ id app
uid=1000(app) gid=1000(app) groups=1000(app),1001(logs)
$ id
uid=1000(app) gid=1000(app) groups=1000(app),1001(logs)
$ grep '^Groups:' /proc/$$/status
Groups:	1000 1001
```

이제 계정 이름을 빼고 실행한 `id`에도 `logs`가 보입니다. 새 셸의 `Groups` 줄에도 1001이 생겼습니다.

다시 로그인하기 어렵다면 [`newgrp logs`](https://man7.org/linux/man-pages/man1/newgrp.1.html)로 그 그룹을 쓰는 새 셸을 열거나, [`sg logs -c '명령'`](https://man7.org/linux/man-pages/man1/sg.1.html)으로 명령 하나만 그 그룹으로 실행합니다. 같은 계정으로 도는 systemd 서비스도 그룹 목록을 시작할 때 받으므로, 재시작해야 새 그룹이 적용됩니다.

실습을 마치면 두 번째 터미널의 `app` 셸부터 `exit`로 닫습니다. 첫 번째 터미널에서도 `exit`를 치면 컨테이너가 끝나고 `--rm` 옵션 덕분에 실습용 계정도 함께 사라집니다.
