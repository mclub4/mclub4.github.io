---
title: "서비스 하나만 재시작할 권한을 어떻게 줄까"
description: "sudoers에 서비스 이름까지 적고, 다른 서비스를 재시작하거나 같은 서비스를 멈추는 명령은 거절되는지 확인합니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "sudoers에 운영자 계정과 서버를 지정하고, 관리자 권한으로 실행할 명령을 `(root) /usr/bin/systemctl restart worker.service`로 한정합니다."
  - "`visudo -c`로 설정을 검사한 뒤 `sudo -l`로 그룹에서 받은 권한까지 살펴보고, 다른 서비스의 재시작과 `worker.service`의 중지가 거절되는지 확인합니다."
  - "재시작만 맡기려면 운영자가 서비스 설정이나 실행 파일을 수정하거나 교체할 수 없어야 합니다."
tags: [sudo, sudoers, visudo, systemctl, 최소 권한]
needs: [permissions, group-session]
next: [capabilities, systemd-service]
sources:
  - { t: "sudoers(5), 실행할 계정과 명령 인수를 지정하는 법", u: "https://manpages.debian.org/trixie/sudo/sudoers.5.en.html" }
  - { t: "visudo(8), 설정 파일 전체 검사", u: "https://manpages.debian.org/trixie/sudo/visudo.8.en.html" }
  - { t: "sudo(8), 다른 계정의 권한 조회와 종료 코드", u: "https://manpages.debian.org/trixie/sudo/sudo.8.en.html" }
  - { t: "systemctl(1), restart의 동작과 서비스 설정 조회", u: "https://manpages.debian.org/trixie/systemd/systemctl.1.en.html" }
  - { t: "systemd.exec(5), 서비스 실행 계정과 환경 변수 파일", u: "https://manpages.debian.org/trixie/systemd/systemd.exec.5.en.html" }
---

가입 안내 메일이 밀리면 당직자가 메일 발송 프로그램을 재시작하기로 했습니다. 같은 서버에는 결제를 처리하는 프로그램도 있습니다. 당직자가 실수로 결제 프로그램까지 멈출 수 있다면 권한을 너무 넓게 준 셈입니다.

## 허용 목록에서 명령 끝까지 봅니다

`sudo`는 허가받은 명령을 다른 계정의 권한으로 실행합니다. `-l`을 붙이면 명령을 실행하지 않고 권한을 조회합니다.

아래 실습에서는 컨테이너에 `web-01`이라는 서버 이름을 붙입니다. 컨테이너 안에서 관리자(`root`)로 당직자 계정 `ubuntu`의 권한을 조회합니다. 이때 `-U ubuntu`로 조회할 계정을 지정합니다. [sudo 소스](https://github.com/sudo-project/sudo/blob/SUDO_1_9_16p2/plugins/sudoers/display.c#L472-L531)의 출력 형식을 따른 예시입니다.

```console
$ sudo -l -U ubuntu
...
User ubuntu may run the following commands on web-01:
    (root) /usr/bin/systemctl restart worker.service
```

`systemctl`은 리눅스에서 서비스를 관리하는 systemd에 요청을 보냅니다. 명령 뒤에 붙여서 넘기는 값을 **인수**라고 합니다. 여기서 `restart`는 재시작하라는 뜻이고, `worker.service`는 메일 발송 서비스의 이름입니다.

여기서 마지막 줄이 `/usr/bin/systemctl`로 끝났다면 어땠을까요? **명령 경로만 적으면 뒤에 어떤 인수든 붙일 수 있습니다.** 서비스를 멈추는 `stop`도, 다른 서비스 이름도 허용됩니다.

## 당직자가 쓸 명령을 한 줄로 정합니다

`sudo`가 읽는 권한 규칙을 `sudoers`에 적습니다. 앞의 목록에 해당하는 규칙은 한 줄입니다.

```text
ubuntu web-01 = (root) /usr/bin/systemctl restart worker.service
```

등호 왼쪽에는 요청할 계정(`ubuntu`)과 서버 이름(`web-01`)을 적습니다. 오른쪽 괄호 안의 `root`는 `systemctl`을 실행할 계정입니다. 그 뒤에 실행 파일의 전체 경로와 인수를 적습니다.

`sudoers`는 인수를 공백으로 이어 붙인 문자열로 비교합니다. 이때 `*`는 공백까지 포함한 임의의 문자열을 뜻합니다. 서비스 이름 자리에 `*`를 쓰면 이름을 여럿 적어도 규칙에 맞습니다. 그래서 `restart worker.service`를 끝까지 적습니다.

> [!WARNING]
> 당직자가 속한 그룹에 더 넓은 권한이 있다면 이 한 줄을 추가해도 그 권한은 남습니다. `sudo -l`에서 다른 줄에 허용된 명령도 함께 봅니다.

## 컨테이너 안에 규칙과 서비스를 준비합니다

도커를 쓸 수 있는 PC에서 [Debian 13 안정판](https://www.debian.org/releases/trixie/)의 [13.8-slim 이미지](https://hub.docker.com/_/debian)를 씁니다. 컨테이너에는 `sudo`와 `systemctl`을 설치합니다. 여기서는 관리자가 당직자의 권한만 조회합니다. 당직자 계정에 비밀번호를 설정하거나 systemd를 띄울 필요가 없습니다.

`/etc/sudoers`의 `@includedir /etc/sudoers.d`는 이 폴더의 규칙도 함께 읽으라는 뜻입니다. 이때 이름에 점이 든 파일은 건너뜁니다. PC의 새 Bash 셸에서 빈 작업 폴더를 만들고 규칙을 `worker-restart`에 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > worker-restart <<'EOF'
ubuntu web-01 = (root) /usr/bin/systemctl restart worker.service
EOF
```

[메일 발송 서비스](/posts/systemd-service/)에서 권한을 확인할 부분만 가져옵니다. 시험 프로그램은 메일을 보낼 대기열 이름을 출력하고 기다립니다. PC의 같은 작업 폴더에서 서비스 설정과 실행 파일을 만듭니다.

```bash
cat > worker.service <<'EOF'
[Service]
User=app
EnvironmentFile=/opt/queue/worker.env
ExecStart=/opt/queue/worker
EOF
printf 'QUEUE=mail\n' > worker.env
cat > worker <<'EOF'
#!/bin/sh
printf 'QUEUE=%s\n' "$QUEUE"
exec /usr/bin/sleep infinity
EOF
```

[`COPY --chmod`](https://docs.docker.com/reference/dockerfile/#copy---chmod)로 파일을 이미지에 복사하면서 권한을 정합니다. PC의 같은 폴더에서 `Dockerfile`을 만들고 이미지를 빌드합니다. 마지막 줄에서 서버 이름을 `web-01`로 지정하고 컨테이너의 `root` 셸을 엽니다.

```bash
cat > Dockerfile <<'EOF'
FROM debian:13.8-slim
RUN apt-get update && apt-get install -y --no-install-recommends sudo systemd passwd
RUN useradd ubuntu && useradd app && mkdir -m 755 /opt/queue
COPY --chmod=0440 worker-restart /etc/sudoers.d/worker-restart
COPY --chmod=0644 worker.service /etc/systemd/system/worker.service
COPY --chmod=0644 worker.env /opt/queue/worker.env
COPY --chmod=0755 worker /opt/queue/worker
EOF
image=$(docker build -q .) &&
docker run --rm -it --hostname web-01 "$image" bash
```

## 문법이 맞아도 허용 범위는 따로 봅니다

컨테이너의 `root` 셸에서 `visudo -c`로 설정 전체를 검사합니다. [visudo 소스](https://github.com/sudo-project/sudo/blob/SUDO_1_9_16p2/plugins/sudoers/visudo.c#L1011-L1029)의 성공 메시지에 실습에서 쓴 파일 경로를 넣었습니다.

```console
$ visudo -c
/etc/sudoers: parsed OK
...
/etc/sudoers.d/worker-restart: parsed OK
```

파일을 따로 지정하지 않으면 문법과 함께 소유자와 파일 권한도 검사합니다. 새로 넣은 파일의 경로까지 나오는지 봅니다. 검사에 실패하거나 그 줄이 빠졌다면 여기서 멈춥니다.

컨테이너의 같은 셸에서 맨 앞의 `sudo -l -U ubuntu`로 목록을 확인합니다. 이어서 명령을 붙여 하나씩 조회합니다. 대문자 `-U`는 당직자, 소문자 `-u`는 명령을 실행할 계정을 가리킵니다. 아래는 [sudo(8)](https://manpages.debian.org/trixie/sudo/sudo.8.en.html)의 출력 형식과 종료 코드를 따른 예시입니다.

```console
$ sudo -l -U ubuntu -u root /usr/bin/systemctl restart worker.service
/usr/bin/systemctl restart worker.service
$ echo $?
0
$ sudo -l -U ubuntu -u root /usr/bin/systemctl stop worker.service
$ echo $?
1
$ sudo -l -U ubuntu -u root /usr/bin/systemctl restart payment.service
$ echo $?
1
```

`echo $?`는 바로 앞 명령의 종료 코드를 보여 줍니다. 허용된 첫 조회에서만 명령이 찍히고 0이 나옵니다. 같은 서비스를 멈추거나 결제 서비스를 재시작하는 요청은 둘 다 1입니다. 오류 메시지가 함께 나온다면 조회 자체가 실패했는지 먼저 확인합니다.

> [!WARNING]
> 실제 서버에서 `restart`는 실행 중인 서비스를 멈췄다가 다시 띄웁니다. 이미 멈춰 있는 서비스라면 새로 시작합니다. 점검 때문에 꺼 둔 서비스도 켤 수 있는 권한입니다.

## 메일 프로그램도 root로 실행될까

이 설정에서 메일 프로그램은 `app` 권한으로 실행됩니다. 앞에서 본 `(root)`는 `systemctl`에 적용됩니다. systemd는 메일 프로그램을 띄울 때 서비스 설정의 `User=app`을 따릅니다.

```seq
title: 이 설정으로 서버에서 재시작을 요청하면
actors: [당직자 ubuntu, sudo, systemctl, systemd]
msgs:
  - { from: 당직자 ubuntu, to: sudo, t: 재시작 요청 }
  - { note: 권한 확인과 인증 통과, at: sudo }
  - { from: sudo, to: systemctl, t: root로 실행, tone: blue }
  - { from: systemctl, to: systemd, t: worker.service 재시작 }
  - { note: worker.env 읽기, at: systemd }
  - { note: worker를 app으로 실행, at: systemd, tone: green }
```

`ExecStart=`에는 [서비스를 시작할 때 실행할 명령](https://manpages.debian.org/trixie/systemd/systemd.service.5.en.html)을 적습니다. systemd는 실행 직전에 `EnvironmentFile=`에 적힌 파일에서 환경 변수를 읽습니다.

당직자가 `worker.env`에서 `QUEUE` 값을 바꾸면 다음에 시험 프로그램이 출력할 이름이 바뀝니다. 실제 메일 프로그램이 이 값으로 대기열을 고른다면 당직자가 메일을 가져올 곳까지 정하게 됩니다. 실행 파일도 바꿀 수 있다면 `app` 권한으로 어떤 코드가 돌지도 정할 수 있습니다.

컨테이너의 `root` 셸에서 `stat`으로 권한, 소유자와 그룹, 경로를 봅니다. [stat(1)](https://manpages.debian.org/trixie/coreutils/stat.1.en.html)의 형식에 위에서 정한 권한을 넣은 예시입니다.

```console
$ stat -c '%A %U:%G %n' / /etc /etc/systemd /etc/systemd/system /opt \
    /etc/systemd/system/worker.service /opt/queue /opt/queue/*
...
-rw-r--r-- root:root /etc/systemd/system/worker.service
drwxr-xr-x root:root /opt/queue
-rwxr-xr-x root:root /opt/queue/worker
-rw-r--r-- root:root /opt/queue/worker.env
```

마지막 네 줄에서 쓰기 권한(`w`)은 소유자인 `root`에만 있습니다. `worker`를 직접 고칠 수 없어도 `/opt/queue`에서 파일을 교체할 수 있다면 실행할 코드가 바뀝니다. 그래서 위에서 생략한 줄까지 [상위 폴더의 권한](/posts/permissions/)을 하나씩 봅니다.

컨테이너의 셸에서 `exit`를 입력하면 실습용 컨테이너가 사라집니다.

실제 서버에서는 `COPY` 대신 `sudo visudo -f /etc/sudoers.d/worker-restart`로 규칙 파일을 만듭니다. [visudo](https://manpages.debian.org/trixie/sudo/visudo.8.en.html)는 저장할 때 문법을 검사하고, 오류가 있으면 저장하기 전에 어떻게 할지 묻습니다. 작업 전에 다른 터미널에 root 셸을 하나 열어 둡니다. sudoers를 잘못 고쳐 sudo를 쓸 수 없게 되어도 그 셸에서 되돌릴 수 있습니다. 저장한 뒤 앞의 `visudo -c`와 `sudo -l -U ubuntu`로 같은 결과가 나오는지 봅니다. 되돌릴 때는 열어 둔 root 셸에서 그 파일을 지웁니다.

실제 서버에서는 관리자가 `systemctl cat worker.service`로 기본 설정과 추가 설정 파일을 찾습니다. 이 명령은 디스크에 저장된 내용을 보여 줍니다. 설정을 고친 뒤 systemd가 다시 읽기 전이라면 현재 적용된 내용과 다를 수 있습니다.

시작 전이나 중지할 때 따로 실행하는 명령이 있다면 그 파일도 확인합니다. 당직자가 [속한 그룹](/posts/group-session/)까지 따져서 설정과 실행 파일을 고치거나 교체할 수 없는지 봅니다.
