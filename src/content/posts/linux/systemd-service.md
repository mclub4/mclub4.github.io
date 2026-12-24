---
title: "내 프로그램을 서버가 켜질 때마다 띄우는 법"
description: "메일을 보내는 프로그램을 systemd 서비스로 등록하고, 부팅 때 뜨는지와 오류로 끝났을 때 다시 뜨는지 확인합니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "실행할 계정과 명령을 `worker.service`에 적고 `sudo systemctl daemon-reload`를 실행합니다."
  - "`sudo systemctl enable --now worker.service`를 실행하면 지금 한 번 뜨고 다음 부팅부터는 자동으로 뜹니다."
  - "`Restart=on-failure`를 넣으면 프로그램이 오류로 끝났을 때 systemd가 다시 띄웁니다."
tags: [systemd, systemctl, 자동 시작, 서비스, journalctl]
needs: [signals]
next: [airflow]
sources:
  - { t: "systemctl(1) 서비스 시작과 등록", u: "https://man7.org/linux/man-pages/man1/systemctl.1.html" }
  - { t: "systemd.unit(5) 유닛 사이의 관계와 시작 횟수 제한", u: "https://man7.org/linux/man-pages/man5/systemd.unit.5.html" }
  - { t: "systemd.service(5) 실행 명령과 재시작 조건", u: "https://man7.org/linux/man-pages/man5/systemd.service.5.html" }
  - { t: "systemd.exec(5) 실행 환경과 권한", u: "https://man7.org/linux/man-pages/man5/systemd.exec.5.html" }
  - { t: "systemd 공식 문서, Running Services After the Network Is Up", u: "https://systemd.io/NETWORK_ONLINE/" }
---

서버에 접속해서 가입 안내 메일을 보내는 프로그램을 켰습니다. 시험 삼아 가입해 보니 메일이 잘 옵니다. 그런데 터미널을 닫고 나니 그다음에 가입한 사람부터 메일을 받지 못합니다.

터미널을 닫으면 셸이 실행 중인 프로그램에 연결이 끊겼다는 신호(`SIGHUP`)를 보낼 수 있습니다. 이 신호를 받고 프로그램도 끝난 겁니다. 신호를 무시하게 해 둬도 서버를 껐다 켜면 누군가 다시 접속해서 프로그램을 띄워야 합니다.

## 자동 시작 목록은 어디에 있을까

systemd는 리눅스가 부팅할 때 프로그램을 띄우고 관리합니다. 메일 프로그램을 `worker.service`라는 이름으로 자동 시작 목록에 넣어 두면 아래처럼 링크가 하나 생깁니다.

```console
$ cd /etc/systemd/system
$ readlink multi-user.target.wants/worker.service
/etc/systemd/system/worker.service
```

`readlink`는 링크가 가리키는 곳을 보여 줍니다. `multi-user.target`은 서버가 평소처럼 부팅할 때 함께 띄울 서비스들을 묶어 둔 이름입니다. systemd는 이 묶음을 시작할 때 `.wants` 폴더에 링크가 있는 서비스도 불러옵니다.

출력에 나온 파일에 실행 방법을 적습니다. 링크는 나중에 `systemctl enable`이 만들어 줍니다.

## 터미널에서 치던 명령을 파일에 옮깁니다

예시로 쓸 프로그램은 발송 요청이 쌓이는 대기열에서 한 건씩 꺼내 메일을 보냅니다. 실행 파일은 `/opt/queue/worker`이고, 서버에 있는 `app` 계정으로 실행합니다. 어느 대기열을 읽을지는 `QUEUE`라는 환경 변수로 알려 줍니다.

먼저 `/etc/worker.env`에 대기열 이름을 한 줄 적습니다.

```ini
QUEUE=mail
```

systemd가 관리하는 대상 하나를 유닛(unit)이라고 합니다. 이제 `/etc/systemd/system/worker.service`라는 유닛 파일을 만듭니다.

```ini
[Unit]
Description=Mail queue worker
StartLimitIntervalSec=30s
StartLimitBurst=3

[Service]
User=app
EnvironmentFile=/etc/worker.env
ExecStart=/opt/queue/worker
Restart=on-failure
RestartSec=5s
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
```

가운데 `[Service]`부터 읽어 보세요. `User`가 실행할 계정이고 `EnvironmentFile`이 아까 만든 파일입니다. 터미널에서 `export QUEUE=mail`을 해 둬도 부팅할 때는 그 셸이 없습니다. 그래서 systemd가 프로그램을 띄울 때마다 파일에서 값을 읽어 넘깁니다.

`ExecStart`에는 실행 파일의 절대 경로를 적었습니다. 이 설정에서 systemd는 직접 띄운 프로세스가 끝나면 서비스도 끝났다고 봅니다. 그래서 터미널에서 실행하면 끝날 때까지 프롬프트가 돌아오지 않는 방식으로 띄웁니다.

`[Service]`의 마지막 세 줄은 프로그램의 권한을 제한합니다.

| 설정 | 달라지는 점 |
| --- | --- |
| `NoNewPrivileges=yes` | 다른 프로그램을 실행할 때 더 높은 권한을 얻지 못합니다. |
| `PrivateTmp=yes` | 이 서비스만 쓰는 `/tmp`와 `/var/tmp`가 생깁니다. |
| `ProtectSystem=strict` | 파일 시스템 대부분이 읽기 전용으로 보입니다. |

이렇게 설정해도 전용 임시 폴더에는 파일을 쓸 수 있습니다. 반면 프로그램이 실행 파일 옆에 로그를 쓰려고 하면 실패합니다. 이 예에서는 로그를 표준 출력에 씁니다.

## 지금도 띄우고 다음 부팅 때도 띄웁니다

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now worker.service
```

첫 줄은 systemd에 유닛 파일을 다시 읽으라고 알립니다. 두 번째 줄에서 `enable`이 맨 아래 `WantedBy`를 보고 앞서 본 링크를 만듭니다. 여기에 `--now`를 붙이면 **지금 바로 시작**합니다. `start`만 쓰면 지금 실행은 해도 링크는 생기지 않습니다.

```compare
title: 처음 등록하는 서비스에 명령 하나만 쓴다면
panels:
  - t: start
    tone: blue
    steps:
      - 지금 | 실행 중
      - 재부팅 뒤 | 꺼져 있음
  - t: enable
    tone: orange
    steps:
      - 지금 | 꺼져 있음
      - 재부팅 뒤 | 실행 중
  - t: enable --now
    tone: green
    steps:
      - 지금 | 실행 중
      - 재부팅 뒤 | 실행 중
```

```bash
systemctl status worker.service
sudo journalctl -u worker.service -f
```

`status`의 `Loaded` 줄에 `enabled`가 있으면 자동 시작 등록을 마친 상태입니다. `Active` 줄에 `active (running)`이 보이면 지금 실행 중입니다. 두 곳이 다 맞아도 메일이 갔는지는 아직 모릅니다.

두 번째 명령은 `-u`로 이 서비스의 로그만 고르고 `-f`로 새로 생기는 줄을 계속 보여 줍니다. 시험 메일을 한 통 요청하고 로그에 발송 기록이 남는지, 받은편지함에 메일이 오는지 봅니다. 여기서 `Ctrl+C`를 누르면 로그 보기만 끝납니다.

## 대기열을 먼저 띄워야 한다면

같은 서버에 대기열을 관리하는 `queue.service`가 있습니다. `worker.service`의 `[Unit]`에 `After=queue.service`만 적으면 대기열도 알아서 뜰까요?

`After`는 둘 다 시작할 때 **순서만** 정합니다. 이 예에서는 대기열 서비스의 시작 작업이 끝난 뒤에 메일 프로그램을 띄웁니다. 대기열도 함께 띄우려면 `Wants=queue.service`나 `Requires=queue.service`를 더 적습니다.

대기열 서비스가 시작에 실패하면 어떻게 될까요? `After`와 `Wants`를 함께 쓰면 메일 프로그램은 일단 뜹니다. 스스로 연결을 재시도할 수 있다면 이쪽이 맞습니다. `After`와 `Requires`를 함께 쓰면 systemd는 메일 프로그램도 띄우지 않습니다.

대기열이 다른 서버에 있다면 어떨까요? `network-online.target`을 `Wants`와 `After`에 적어도 기다리는 범위는 이 서버의 네트워크 설정까지입니다. 무엇을 준비 완료로 볼지는 네트워크 관리 프로그램에 따라 다릅니다. 상대 서버가 연결을 받아 주는지는 메일 프로그램이 직접 확인하고 다시 시도해야 합니다.

## 몇 번 다시 뜨더니 멈췄습니다

대기열 이름을 잘못 적은 경우를 예로 들어 보겠습니다. 이 프로그램은 대기열을 찾지 못하면 곧바로 종료 코드 1로 끝납니다. `Restart=on-failure`라서 systemd는 `RestartSec`에 적은 5초를 기다렸다가 다시 띄웁니다. 정상적으로 코드 0을 돌려주거나 관리자가 `systemctl stop`으로 멈추면 다시 띄우지 않습니다.

```timeline
title: 30초 동안 시작을 3번까지 허용한 경우
events:
  - { at: 0초, t: 첫 실행, d: 곧바로 오류로 끝남 }
  - { at: 약 5초, t: 첫 재시작, d: 두 번째 실행도 실패, tone: orange }
  - { at: 약 10초, t: 두 번째 재시작, d: 세 번째 실행도 실패, tone: orange }
  - { at: 약 15초, t: 시작 거부, d: 네 번째는 실행조차 못 함, tone: red }
```

앞에서 `StartLimitIntervalSec`을 30초로, `StartLimitBurst`를 3회로 정했습니다. 이 3회에는 **첫 실행도 들어갑니다**.

`sudo journalctl -u worker.service -b`로 이번 부팅 이후의 로그를 엽니다. `Start request repeated too quickly`라는 문구가 보입니다. 그 줄 위에서 처음 실행했을 때 어떤 오류가 났는지 확인합니다. `status`의 `Result` 값은 systemd 버전에 따라 `exit-code`나 `start-limit-hit`으로 나옵니다.

`/etc/worker.env`의 대기열 이름을 고쳤다면 다음 두 줄로 바로 다시 띄울 수 있습니다.

```bash
sudo systemctl reset-failed worker.service
sudo systemctl start worker.service
```

`reset-failed`는 실패 표시와 함께 시작 횟수도 지웁니다. 환경 변수 파일은 시작할 때 새로 읽습니다. 유닛 파일 자체를 고쳤다면 `start` 전에 `sudo systemctl daemon-reload`도 실행합니다.
