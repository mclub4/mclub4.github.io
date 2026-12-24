---
title: "Connection refused와 timed out은 다른 말입니다"
description: "서버에 접속할 때 뜨는 오류 네 가지를 구분하고, 서버 안에서만 접속이 될 때 어디를 봐야 하는지 짚습니다."
category: network
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`Connection refused`는 연결을 거절하는 답을 받았다는 뜻입니다. 서버에서 어느 주소와 포트로 연결을 받는지 먼저 봅니다."
  - "`Connection timed out`은 기다리는 동안 연결을 맺지 못했다는 뜻입니다. 목적지 IP와 방화벽, 요청과 답이 오가는 경로를 확인합니다."
tags: [TCP, Connection refused, timeout, ss, 방화벽]
needs: [subnet-cidr]
next: [tcp-handshake, l4-l7]
sources:
  - { t: "RFC 9293, TCP 연결 요청과 리셋 처리", u: "https://www.rfc-editor.org/rfc/rfc9293.html#section-3.10.7" }
  - { t: "OpenSSH 소스, 접속 실패 메시지", u: "https://github.com/openssh/openssh-portable/blob/master/sshconnect.c" }
  - { t: "Linux 매뉴얼, ip(7)의 주소와 포트", u: "https://man7.org/linux/man-pages/man7/ip.7.html" }
  - { t: "Linux 매뉴얼, 방화벽의 REJECT와 tcp-reset", u: "https://man7.org/linux/man-pages/man8/iptables-extensions.8.html" }
  - { t: "RFC 5737, 문서용 IPv4 주소 대역", u: "https://www.rfc-editor.org/rfc/rfc5737.html" }
---

두 사람이 똑같이 “서버에 접속이 안 돼요”라고 합니다. 한 사람은 엔터를 누르자마자 오류가 떴습니다. 다른 사람은 한참을 기다린 뒤에야 오류를 봤습니다. 두 사람에게 화면의 마지막 줄을 보내 달라고 해 봅니다.

## 마지막 줄을 비교해 봅니다

원격 접속 명령인 `ssh`로 직접 해 봅니다. 포트는 서버에서 어느 프로그램에 접속할지 구분하는 번호입니다. `-p 8080`은 8080번 포트로 접속하라는 뜻입니다.

먼저 `127.0.0.1`로 접속합니다. 자기 컴퓨터를 가리키는 주소입니다. 8080번 포트가 비어 있으면 다음과 같은 오류가 바로 뜹니다.

```console
$ ssh -F none -o ConnectTimeout=3 -p 8080 127.0.0.1
ssh: connect to host 127.0.0.1 port 8080: Connection refused
```

이번에는 주소만 문서용 IP인 `192.0.2.1`로 바꿉니다. 아무 답도 오지 않으면 이렇게 끝납니다.

```console
$ ssh -F none -o ConnectTimeout=3 -p 8080 192.0.2.1
ssh: connect to host 192.0.2.1 port 8080: Connection timed out
```

여기서 3초는 `ConnectTimeout=3`으로 직접 정한 대기 시간입니다. `-F none`은 SSH 설정 파일을 읽지 말라는 뜻입니다.

문서용 주소라고 늘 3초를 기다리지는 않습니다. 네트워크 장비가 그 주소로 갈 수 없다고 바로 알려 줄 수도 있습니다.

## 거절도 답입니다

`ssh`는 먼저 TCP로 연결을 맺습니다. TCP는 두 컴퓨터가 연결을 맺고 데이터를 순서대로 주고받는 통신 규칙입니다. 연결을 시작할 때 보내는 요청을 SYN이라고 합니다.

```seq
title: 같은 SYN을 보낸 두 경우
actors: [내 컴퓨터, 방화벽, 서버]
msgs:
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

그림 위쪽에서는 요청이 서버까지 갔습니다. 그런데 그 포트에서 연결을 기다리는 프로그램이 없습니다. 이때 서버의 운영체제가 연결을 거절하는 답인 RST를 보냅니다. 방화벽도 RST를 보낼 수 있어서 `refused`만 보고 서버까지 갔다고 단정할 수는 없습니다.

그림 아래쪽에서는 방화벽이 답을 보내지 않고 요청을 버립니다. 이 동작을 DROP이라고 합니다. 클라우드에서 서버에 드나드는 통신을 제한하는 규칙을 보안 그룹으로 묶어 둡니다. 보안 그룹이 요청을 조용히 버려도 `timed out`이 뜹니다.

서버가 답을 보냈는데 돌아오는 길에 사라져도 결과는 같습니다. 그래서 기다린 시간만으로는 어디서 막혔는지 알 수 없습니다.

## 오류마다 먼저 볼 곳이 다릅니다

| 오류 | 무슨 뜻일까 | 먼저 볼 곳 |
| --- | --- | --- |
| `Connection refused` | 연결을 거절하는 답이 옴 | 서버 프로그램이 연결을 받는 주소와 포트 |
| `Connection timed out` | 시간 안에 연결을 맺지 못함 | 목적지 IP 오타, 방화벽 규칙, 왕복 경로 |
| `No route to host` | 목적지에 닿을 수 없다고 운영체제가 알림 | 목적지까지 가는 경로와 방화벽의 거부 규칙 |
| `Name or service not known` | 호스트 이름이나 서비스 이름을 찾지 못함 | 이름의 철자와 주소 조회 결과 |

맨 아래 오류는 연결을 시도하기도 전에 납니다. 서버 이름을 IP 주소로 바꾸지 못했다면 아직 어느 서버에 SYN을 보낼지도 모릅니다.

## 서버 안에서만 접속이 된다면 어디를 볼까요?

서버에서 `127.0.0.1:8080`으로 접속하면 웹 페이지가 잘 뜹니다. 이번에는 다른 컴퓨터에서 서버의 IP 주소로 접속해 봅니다. 포트는 그대로 8080번인데 `Connection refused`가 뜹니다. 왜 그럴까요?

서버에서 다음 명령으로 새 TCP 연결을 기다리는 프로그램을 찾습니다.

```bash
sudo ss -tlnp 'sport = :8080'
```

`LISTEN`은 연결을 기다리는 상태입니다. 그 줄에서 **Local Address:Port**를 봅니다. 콜론 앞에 적힌 주소까지 맞아야 웹 서버가 연결을 받습니다. 그림에서는 서버의 IP 주소를 `192.0.2.10`이라고 하겠습니다.

```compare
title: 웹 서버가 127.0.0.1에만 열려 있을 때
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

`127.0.0.1:8080`만 보인다면 서버 안에서 한 번 더 접속해 봅니다. 이번에는 `127.0.0.1` 대신 다른 컴퓨터에서 썼던 서버의 IP 주소를 넣습니다. 서버 안에서도 똑같이 거절당합니다.

외부에서 직접 접속해야 하는 웹 서버라면 설정을 바꿉니다. 연결을 받을 주소에 서버의 IP를 추가합니다. 설정을 적용한 뒤 `ss`로 그 주소가 보이는지 확인합니다. 마지막으로 처음 오류가 났던 컴퓨터에서 같은 주소로 다시 접속해 봅니다.
