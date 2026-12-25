---
title: "내 프로그램을 서버가 켜질 때마다 띄우는 법"
description: "메일 프로그램 대신 짧은 시험 프로그램을 systemd 서비스로 등록하고, 부팅 때 뜨는지와 오류로 끝났을 때 다시 뜨는지 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "서버에서 `worker.service`에 실행 명령과 `WantedBy=multi-user.target`을 적습니다."
  - "`sudo systemctl enable --now worker.service`로 지금 시작하고 부팅 때 `multi-user.target`과 함께 시작하도록 등록합니다."
  - "`Restart=on-failure`를 쓰면 오류로 끝났을 때 시작 횟수 제한 안에서 다시 띄웁니다."
tags: [systemd, systemctl, 자동 시작, 서비스, journalctl]
needs: [signals]
next: [airflow]
sources:
  - { t: "systemctl(1) 자동 시작 등록과 실행 상태 확인", u: "https://man7.org/linux/man-pages/man1/systemctl.1.html" }
  - { t: "systemd.unit(5) 유닛 사이의 관계와 시작 횟수 제한", u: "https://man7.org/linux/man-pages/man5/systemd.unit.5.html" }
  - { t: "systemd.service(5) 시작 완료 시점과 재시작 조건", u: "https://man7.org/linux/man-pages/man5/systemd.service.5.html" }
  - { t: "systemd.exec(5) 실행 계정과 환경 변수, 권한", u: "https://man7.org/linux/man-pages/man5/systemd.exec.5.html" }
  - { t: "journalctl(1) 부팅별 서비스 로그 확인", u: "https://man7.org/linux/man-pages/man1/journalctl.1.html" }
---

서버에 접속해서 가입 안내 메일을 보내는 프로그램을 켰습니다. 시험 삼아 가입해 보니 메일이 잘 옵니다. 그런데 터미널을 닫고 나니 그다음에 가입한 사람부터 메일을 받지 못합니다.

터미널 연결이 끊기면 셸이 실행 중인 프로그램에 신호(`SIGHUP`)를 보낼 수 있습니다. 이 신호를 받고 프로그램이 끝나면 메일 발송도 멈춥니다. 신호를 무시하게 해 둬도 서버를 껐다 켜면 누군가 다시 프로그램을 띄워야 합니다.

## 자동 시작 목록은 어디에 있을까

systemd는 리눅스가 부팅할 때 프로그램을 띄우고 관리합니다. `multi-user.target`은 서버가 평소처럼 부팅할 때 함께 띄울 서비스들을 묶어 둔 이름입니다. 이 묶음에 메일 프로그램을 `worker.service`로 등록하면 `.wants` 폴더에 링크가 생깁니다.

서비스를 등록한 서버에서 `readlink`로 링크가 어느 파일을 가리키는지 확인합니다.

```console
$ cd /etc/systemd/system
$ readlink multi-user.target.wants/worker.service
/etc/systemd/system/worker.service
```

이 파일에 실행 방법을 적습니다. 링크는 나중에 `systemctl enable`이 만들어 줍니다.

## 터미널에서 치던 명령을 파일에 옮깁니다

메일 프로그램은 발송 요청이 쌓이는 대기열에서 한 건씩 꺼내 메일을 보냅니다. 실습에서는 메일을 보내는 대신 대기열 이름을 출력하고 기다리는 프로그램을 씁니다.

systemd와 GNU `sleep`을 쓰는 시험 서버에서 실습합니다. 재부팅해도 되는 서버를 고릅니다. 다음 명령으로 `worker.service`나 `app` 계정 또는 그룹이 있는지 봅니다. 하나라도 있으면 멈춥니다. 같은 이름의 계정이 있으면 뒤에서 쓸 [`DynamicUser=`](https://github.com/systemd/systemd/blob/v263/man/systemd.exec.xml)가 새 계정 대신 그 계정으로 실행합니다.

```bash
systemctl list-unit-files worker.service
getent passwd app
getent group app
```

시험 서버에서 빈 폴더를 만들고 프로그램과 환경 변수 파일을 준비합니다. `/opt/queue`가 이미 있으면 설치를 중단합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > worker <<'EOF' &&
#!/bin/sh
printf 'QUEUE=%s\n' "$QUEUE"
[ "$QUEUE" = mail ] || exit 1
exec /usr/bin/sleep infinity
EOF
printf 'QUEUE=mail\n' > worker.env &&
sudo mkdir -m 755 /opt/queue &&
sudo install -m 755 worker /opt/queue/worker &&
sudo install -m 644 worker.env /opt/queue/worker.env
```

서버의 작업 폴더에서 프로그램을 직접 실행합니다. 대기열 이름이 나오면 `Ctrl+C`로 멈춥니다.

```console
$ QUEUE=mail sh ./worker
QUEUE=mail
```

뒤에서 재부팅하니 작업 폴더는 지금 지웁니다.

```bash
cd ~ && rm -r -- "$work"
```

systemd가 관리하는 대상 하나를 유닛(unit)이라고 합니다. 시험 서버에서 `sudoedit /etc/systemd/system/worker.service`로 새 유닛 파일을 만듭니다.

```ini
[Unit]
Description=Mail queue worker
StartLimitIntervalSec=30s
StartLimitBurst=3

[Service]
User=app
DynamicUser=yes
EnvironmentFile=/opt/queue/worker.env
ExecStart=/opt/queue/worker
Restart=on-failure
RestartSec=5s
StandardOutput=journal
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
```

`[Service]`의 `DynamicUser=yes`는 서비스가 실행되는 동안 쓸 `app` 계정을 마련합니다. 부팅할 때는 터미널에서 지정한 `QUEUE` 값이 없습니다. 그래서 systemd가 프로그램을 띄울 때마다 `EnvironmentFile`에서 값을 읽어 넘깁니다.

`ExecStart`에는 실행 파일의 절대 경로를 적었습니다. 이 설정에서는 systemd가 직접 띄운 프로세스가 끝나면 서비스도 끝납니다. 그래서 프로그램이 스스로 백그라운드로 빠지지 않게 합니다.

`[Service]`의 마지막 세 줄은 프로그램의 권한을 제한합니다.

| 설정 | 달라지는 점 |
| --- | --- |
| `NoNewPrivileges=yes` | 다른 프로그램을 실행할 때 더 높은 권한을 얻지 못합니다. |
| `PrivateTmp=yes` | 이 서비스만 쓰는 `/tmp`와 `/var/tmp`가 생깁니다. |
| `ProtectSystem=strict` | 파일 시스템 대부분이 읽기 전용으로 보입니다. |

systemd v263의 `systemd.exec(5)`에 따르면 `DynamicUser=yes`는 `NoNewPrivileges=`와 `ProtectSystem=strict`를 이미 켭니다. `PrivateTmp=`를 적지 않으면 새 tmpfs를 붙이는 `disconnected`가 됩니다. `yes`라고 적으면 전용 폴더가 호스트의 `/tmp` 아래에 생깁니다. 앞의 두 줄은 뜻을 보이려고 적었습니다.

전용 임시 폴더에는 파일을 쓸 수 있습니다. 이 예에서는 `StandardOutput=journal`로 프로그램이 출력한 줄을 시스템 로그에 남깁니다.

## 지금도 띄우고 다음 부팅 때도 띄웁니다

시험 서버에서 유닛 파일을 검사합니다. 오류가 없으면 `daemon-reload`로 설정을 다시 읽고 서비스를 등록합니다.

```bash
sudo systemd-analyze verify /etc/systemd/system/worker.service &&
sudo systemctl daemon-reload &&
sudo systemctl enable --now worker.service
```

`enable`은 `[Install]`의 `WantedBy`를 보고 앞서 본 링크를 만듭니다. 여기에 `--now`를 붙이면 **지금 바로 시작**합니다.

```compare
title: 처음 만든 worker.service에 명령 하나만 쓴다면
desc: 다른 서비스가 이 프로그램을 띄우지 않는 경우입니다.
panels:
  - t: start
    tone: blue
    steps:
      - 지금 | 시작 요청
      - 부팅 때 | 자동 시작 안 함
  - t: enable
    tone: orange
    steps:
      - 지금 | 등록만 함
      - 부팅 때 | 시작 요청
  - t: enable --now
    tone: green
    steps:
      - 지금 | 등록하고 시작 요청
      - 부팅 때 | 시작 요청
foot: 부팅 때 multi-user.target을 시작하는 경우입니다.
```

시험 서버에서 자동 시작 등록과 현재 실행 상태를 따로 확인합니다.

```bash
systemctl is-enabled worker.service
systemctl is-active worker.service
```

첫 명령의 결과가 `enabled`면 등록됐고, 두 번째가 `active`면 지금 실행 중입니다. `systemctl status`의 `Loaded` 줄에서 `preset: enabled`는 기본 정책입니다. 등록 상태가 `disabled`여도 이렇게 보일 수 있습니다.

시험 서버를 재부팅하고 다시 접속합니다. 서비스를 직접 띄우기 전에 실행 상태와 이번 부팅(`-b`)의 로그를 봅니다.

```bash
systemctl is-active worker.service
sudo journalctl -b -u worker.service
```

`active`가 나오고 부팅 직후 로그에 `QUEUE=mail`이 있으면 시험 프로그램이 뜬 겁니다. 실제 메일 프로그램이라면 시험 메일을 한 통 요청합니다. 발송 기록이 남는지, 받은편지함에 메일이 오는지까지 봅니다.

## 대기열을 먼저 띄워야 한다면

같은 서버에서 `queue.service`가 대기열을 관리한다면 `worker.service`의 `[Unit]`에 시작 순서를 적습니다.

| 설정 | 메일 프로그램을 시작할 때 |
| --- | --- |
| `After=queue.service`만 사용 | 대기열을 따로 띄우지 않습니다. 둘 다 시작할 때만 대기열의 시작 작업이 끝나길 기다립니다. |
| `After`에 `Wants=queue.service` 추가 | 대기열 시작도 요청합니다. 실패해도 메일 프로그램을 띄웁니다. |
| `After`에 `Requires=queue.service` 추가 | 대기열 시작도 요청합니다. 실패하면 메일 프로그램을 띄우지 않습니다. |

대기열이 `Type=simple`이면 요청을 받을 준비가 되기 전에 메일 프로그램이 뜰 수 있습니다. 같은 서버에서도 연결에 실패하면 다시 시도해야 합니다. 대기열 프로그램이 준비를 마치고 `READY=1`을 보낼 수 있다면 `queue.service`에 `Type=notify`를 씁니다. 그러면 systemd는 그 알림을 기다립니다.

대기열이 다른 서버에 있다면 `network-online.target`을 기다려도 이 서버의 네트워크 설정까지만 확인합니다. 상대 서버가 연결을 받아 주는지는 메일 프로그램이 직접 확인해야 합니다.

## 몇 번 다시 뜨더니 멈췄습니다

시험 프로그램은 대기열 이름이 `mail`과 다르면 종료 코드 1로 끝납니다. `Restart=on-failure`라서 systemd는 `RestartSec`에 적은 5초를 기다렸다가 다시 띄웁니다. 정상적으로 코드 0을 돌려주거나 관리자가 `systemctl stop`으로 멈추면 다시 띄우지 않습니다.

시험 서버에서 `systemctl status worker.service`로 실행 시간을 확인합니다. 앞선 실행이 횟수에 들지 않도록 30초가 지날 때까지 기다립니다. 같은 서버에서 `QUEUE=mail`을 `QUEUE=mall`로 바꿔 저장하고 서비스를 재시작합니다.

```bash
sudoedit /opt/queue/worker.env
sudo systemctl restart worker.service
```

```timeline
title: 30초 동안 시작을 3번까지 허용하고 매번 곧바로 실패할 때
events:
  - { at: 0초, t: 첫 실행, d: 종료 코드 1 }
  - { at: 약 5초, t: 첫 재시작, d: 두 번째 실행도 실패, tone: orange }
  - { at: 약 10초, t: 두 번째 재시작, d: 세 번째 실행도 실패, tone: orange }
  - { at: 약 15초, t: 시작 거부, d: 네 번째는 실행하지 않음, tone: red }
```

`StartLimitIntervalSec`을 30초로, `StartLimitBurst`를 3회로 정했습니다. 이 3회에는 **첫 실행도 들어갑니다**.

시험 서버에서 재시작이 멈춘 뒤 상태와 로그를 확인합니다.

```bash
systemctl is-active worker.service
sudo journalctl -b -u worker.service
```

상태가 `failed`라면 로그에서 `Start request repeated too quickly` 위쪽을 봅니다. 처음 실패했을 때 찍힌 `QUEUE=mall`에서 오타를 찾을 수 있습니다.

시험 서버에서 `sudoedit /opt/queue/worker.env`로 `QUEUE=mail`을 복원합니다. 같은 서버에서 실패 표시와 시작 횟수를 지우고 다시 띄웁니다.

```bash
sudo systemctl reset-failed worker.service
sudo systemctl start worker.service
systemctl is-active worker.service
sudo journalctl -b -u worker.service
```

상태가 `active`로 돌아오고 새 로그에 `QUEUE=mail`이 찍히는지 확인합니다.

실습을 마치면 시험 서버에서 서비스를 멈추고 만든 파일을 지웁니다. `daemon-reload`로 지운 유닛 파일을 systemd가 잊게 합니다.

```bash
sudo systemctl disable --now worker.service
sudo rm /etc/systemd/system/worker.service
sudo rm -r /opt/queue
sudo systemctl daemon-reload
```
