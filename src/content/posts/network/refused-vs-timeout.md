---
title: "Connection refused와 timed out은 다른 말입니다"
description: "서버에 접속할 때 뜨는 오류 네 가지를 구분하고, 서버 안에서만 접속이 될 때 어디를 봐야 하는지 짚습니다."
category: network
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "TCP 연결을 시도할 때 `Connection refused`는 요청이 거절됐다는 뜻입니다."
  - "이때는 서버가 연결을 받는 주소와 포트, 방화벽의 거부 규칙을 먼저 봅니다."
  - "같은 단계에서 `Connection timed out`이 뜨면 정해진 시간 안에 연결을 맺지 못했다는 뜻입니다."
tags: [TCP, Connection refused, timeout, ss, 방화벽]
needs: [subnet-cidr]
next: [tcp-handshake, l4-l7]
sources:
  - { t: "RFC 9293, TCP 연결 요청과 리셋 처리", u: "https://www.rfc-editor.org/rfc/rfc9293.html#section-3.10.7" }
  - { t: "OpenSSH 10.6p2 소스, 접속 실패 메시지", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshconnect.c#L552-L557" }
  - { t: "Linux 매뉴얼, ip(7)의 주소와 포트", u: "https://man7.org/linux/man-pages/man7/ip.7.html" }
  - { t: "Linux 매뉴얼, ss(8)의 옵션과 포트 조건", u: "https://man7.org/linux/man-pages/man8/ss.8.html" }
  - { t: "nginx 공식 문서, listen으로 주소와 포트 지정하기", u: "https://nginx.org/en/docs/http/ngx_http_core_module.html#listen" }
---

두 사람이 똑같이 “서버에 접속이 안 돼요”라고 합니다. 한 사람은 엔터를 누르자마자 오류가 떴습니다. 다른 사람은 한참을 기다린 뒤에야 오류를 봤습니다. 두 사람에게 화면의 마지막 줄을 보내 달라고 해 봅니다.

## 마지막 줄을 비교해 봅니다

원격 접속 명령인 `ssh`로 두 오류를 비교합니다. 포트는 서버에서 어느 프로그램에 접속할지 구분하는 번호입니다. `-p 8080`은 8080번 포트로 접속하라는 뜻입니다.

내 리눅스 PC에서 `127.0.0.1`로 접속합니다. 내 PC를 가리키는 주소입니다. 8080번 포트가 비어 있으면 보통 바로 거절됩니다. 출력은 OpenSSH 소스의 형식을 따른 영문 예시입니다.

```console
$ ssh -F none -o ConnectTimeout=3 -p 8080 127.0.0.1
ssh: connect to host 127.0.0.1 port 8080: Connection refused
```

`-F none`은 SSH 설정 파일을 읽지 말라는 뜻입니다. [`ConnectTimeout=3`](https://man.openbsd.org/ssh_config#ConnectTimeout)으로 연결을 기다릴 시간을 3초로 정했습니다.

같은 PC에서 주소만 [문서용 IP](https://www.rfc-editor.org/rfc/rfc5737.html#section-4)인 `192.0.2.1`로 바꿉니다. 아래는 3초 동안 연결 요청에 답이 없을 때의 예시입니다. 출력은 OpenSSH 소스의 형식을 따릅니다.

```console
$ ssh -F none -o ConnectTimeout=3 -p 8080 192.0.2.1
ssh: connect to host 192.0.2.1 port 8080: Connection timed out
```

문서용 주소라고 꼭 시간 초과가 나지는 않습니다. `Connection refused`나 `No route to host`가 뜨면 아래 표에서 그 오류가 적힌 행을 봅니다.

## 거절도 답입니다

`ssh`는 먼저 TCP로 연결을 맺습니다. TCP는 두 컴퓨터가 연결을 맺고 데이터를 순서대로 주고받는 통신 규칙입니다. 연결을 시작할 때 보내는 요청을 SYN이라고 합니다.

```seq
title: 서버가 거절한 경우와 방화벽이 요청을 버린 경우
actors: [내 컴퓨터, 방화벽, 서버]
msgs:
  - { note: 8080번 포트가 비어 있음, at: 서버 }
  - { from: 내 컴퓨터, to: 서버, t: SYN, d: 8080번 포트로 연결 요청, tone: blue }
  - { from: 서버, to: 내 컴퓨터, t: RST, d: 연결 거절, tone: red }
  - { note: Connection refused, at: 내 컴퓨터, tone: red }
  - { gap: 이번에는 방화벽이 요청을 버립니다 }
  - { from: 내 컴퓨터, to: 방화벽, t: SYN, tone: blue }
  - { note: DROP, at: 방화벽, tone: red }
  - { from: 내 컴퓨터, to: 방화벽, t: SYN 재전송, tone: blue }
  - { note: DROP, at: 방화벽, tone: red }
  - { gap: 대기 시간 만료 }
  - { note: Connection timed out, at: 내 컴퓨터, tone: orange }
```

그림 위쪽에서는 요청이 서버의 빈 포트에 도착합니다. 서버의 운영체제는 연결을 거절하는 답인 RST를 보냅니다. [방화벽도 RST를 보낼 수 있습니다](https://man7.org/linux/man-pages/man8/iptables-extensions.8.html). 그래서 `refused`만 보고 요청이 서버까지 갔다고 단정할 수는 없습니다.

그림 아래쪽에서는 방화벽이 답을 보내지 않고 요청을 버립니다. 이 동작을 DROP이라고 합니다.

서버가 보낸 답이 돌아오는 길에 계속 사라져도 시간 초과가 납니다. 기다린 시간만으로는 어디서 막혔는지 알 수 없습니다.

## 오류마다 먼저 볼 곳이 다릅니다

| 접속할 때 뜬 오류 | 뜻 | 먼저 볼 곳 |
| --- | --- | --- |
| `Connection refused` | TCP 연결 요청이 거절됨 | 서버가 연결을 받는 주소와 포트, 방화벽의 거부 규칙 |
| `Connection timed out` | 시간 안에 TCP 연결을 맺지 못함 | 목적지 IP 오타, 방화벽 규칙, 왕복 경로 |
| `No route to host` | 목적지에 닿을 수 없다고 운영체제가 알림 | 목적지까지 가는 경로와 방화벽의 거부 규칙 |
| `Name or service not known` | 호스트 이름이나 서비스 이름을 찾지 못함 | 이름의 철자와 주소 조회 결과 |

맨 아래 오류는 연결을 시도하기도 전에 납니다. 서버 이름을 IP 주소로 바꾸지 못했다면 아직 어느 서버에 SYN을 보낼지도 모릅니다.

## 서버 안에서만 접속이 된다면 어디를 볼까요?

이번에는 8080번 포트에서 웹 서버인 nginx가 실행 중입니다. 서버 안에서 `http://127.0.0.1:8080/`을 열면 웹 페이지가 잘 뜹니다. 다른 컴퓨터에서 `http://192.0.2.10:8080/`을 열면 연결이 거절됩니다. 예시의 `192.0.2.10`은 서버에 할당된 IPv4 주소로 바꿔 씁니다.

리눅스 서버에서 `ss`로 새 TCP 연결을 기다리는 주소를 확인합니다. `sport = :8080`은 서버 쪽 포트가 8080번인 줄만 고릅니다. [Red Hat 문서 33.14.1절](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html-single/monitoring_and_managing_system_status_and_performance/index)의 출력에서 주소와 포트를 바꾸고 일부 열을 생략했습니다.

```console
$ ss -ltn 'sport = :8080'
State   ...   Local Address:Port   ...
LISTEN  ...       127.0.0.1:8080   ...
```

`LISTEN`은 연결을 기다리는 상태입니다. 그 줄에서 **Local Address:Port**를 봅니다. 여기서는 `127.0.0.1:8080`으로만 연결을 받습니다.

```compare
title: 웹 서버가 127.0.0.1에서만 연결을 받을 때
desc: 방화벽이 요청과 답을 모두 통과시키는 경우입니다.
panels:
  - t: 서버 안에서
    tone: green
    steps:
      - 브라우저 | 서버에서 실행
      - "127.0.0.1:8080 | 주소와 포트가 모두 일치"
      - 웹 서버 | 연결을 받음
  - t: 다른 컴퓨터에서
    tone: red
    steps:
      - 브라우저 | 다른 컴퓨터에서 실행
      - "192.0.2.10:8080 | 포트만 일치"
      - 서버 운영체제 | RST를 보냄
```

서버에서 같은 명령을 실행했을 때 주소가 `0.0.0.0`으로 나오면 의미가 달라집니다. 아래는 [`ss` 소스](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/ss.c#L1740-L1770)에 나온 형식에 맞춘 출력 예시입니다.

```console
$ ss -ltn 'sport = :8080'
State   ...   Local Address:Port   ...
LISTEN  ...         0.0.0.0:8080   ...
```

`0.0.0.0:8080`은 서버의 **모든 로컬 IPv4 주소**에서 연결을 받는다는 뜻입니다. `127.0.0.1`과 `192.0.2.10`도 포함됩니다. 이때 외부 접속이 안 되면 방화벽과 왕복 경로를 확인합니다. IPv6도 함께 받는 서버에서는 `[::]:8080`이나 `*:8080`으로 보일 수 있습니다.

제목 줄만 나오고 `LISTEN` 줄이 없으면 8080번에서 새 TCP 연결을 기다리는 프로그램이 없습니다. nginx가 실행 중인지, 포트 번호가 맞는지 확인합니다.

## 서버 IP로도 연결을 받으려면

처음처럼 `127.0.0.1:8080`만 보이는 경우로 돌아갑니다. 외부 접속을 허용할 서버라면 `server` 블록이 든 파일을 먼저 복사해 둡니다. 파일이 `/etc/nginx/conf.d/app.conf`라면 `sudo cp -a /etc/nginx/conf.d/app.conf /root/app.conf.bak`처럼 nginx가 읽지 않는 곳에 둡니다. 그다음 기존 `listen` 줄 아래에 서버 IP를 추가합니다.

```nginx
listen 127.0.0.1:8080;
listen 192.0.2.10:8080;
```

기본 설정 파일을 쓰는 서버에서 `sudo nginx -t`로 설정을 검사합니다. [nginx 소스](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/nginx.c#L303-L307)를 보면 검사를 통과했을 때 출력의 마지막 줄이 `test is successful`로 끝납니다. 이때만 같은 서버에서 [`sudo nginx -s reload`](https://nginx.org/en/docs/switches.html)를 실행해 nginx가 설정을 다시 읽도록 합니다.

서버에서 `ss`로 두 주소를 다시 확인합니다. 출력은 `ss` 소스의 형식을 따른 예시입니다.

```console
$ ss -ltn 'sport = :8080'
State   ...   Local Address:Port   ...
LISTEN  ...       127.0.0.1:8080   ...
LISTEN  ...      192.0.2.10:8080   ...
```

이제 `192.0.2.10:8080`으로 오는 연결도 받습니다. 처음에 거절당한 컴퓨터에서 `http://192.0.2.10:8080/`을 다시 엽니다. 서버 안에서 본 페이지가 여기서도 뜨면 외부 접속까지 확인한 셈입니다. 이번에는 `timed out`이 나온다면 앞의 표대로 방화벽을 봅니다. 되돌릴 때는 복사해 둔 파일을 제자리에 놓고 검사와 `reload`를 다시 합니다.
