---
title: "tcpdump 한 줄은 어떻게 읽을까"
description: "tcpdump 출력 한 줄에서 TCP 패킷을 캡처한 시각과 전송 방향을 확인하고, 플래그와 seq, ack, win, length를 읽는 법을 설명합니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "tcpdump는 TCP 패킷을 한 줄에 하나씩 표시합니다. 왼쪽부터 시각, 출발지 > 목적지, Flags, seq, ack, win, length 순으로 읽습니다. 주소에서 마지막 점 뒤의 숫자가 포트 번호입니다."
  - "Flags에서 S는 SYN, 점은 ACK, P는 PSH, F는 FIN, R은 RST를 뜻합니다. tcpdump는 연결에서 처음 본 패킷과 SYN 패킷의 번호를 기준으로 삼습니다. 이후에는 seq와 ack에서 기준 번호를 뺀 상대 번호를 보여 줍니다."
  - "-n을 붙이면 주소와 포트가 숫자로 보입니다. 필터로 필요한 패킷만 골라 -w로 파일에 저장하면 나중에 Wireshark에서 열어 볼 수 있습니다."
tags: [tcpdump, 패킷 캡처, TCP 플래그, pcap, Wireshark]
needs: [tcp-handshake]
next: [tcp-loss, traceroute-stars]
sources:
  - { t: "tcpdump 4.99.7 매뉴얼, OUTPUT FORMAT의 TCP Packets 절", u: "https://www.tcpdump.org/manpages/tcpdump.1-4.99.7.html" }
  - { t: "tcpdump 4.99.7 시험 자료, HTTP 연결 한 개의 출력(print-A.out)", u: "https://github.com/the-tcpdump-group/tcpdump/blob/tcpdump-4.99.7/tests/print-A.out" }
  - { t: "tcpdump 4.99.7 소스, TCP 줄을 찍는 print-tcp.c", u: "https://github.com/the-tcpdump-group/tcpdump/blob/tcpdump-4.99.7/print-tcp.c" }
  - { t: "pcap-filter(7), host와 port 필터 문법", u: "https://www.tcpdump.org/manpages/pcap-filter.7.html" }
  - { t: "RFC 7323 §2, 창 크기 배율(window scale)", u: "https://www.rfc-editor.org/rfc/rfc7323.html#section-2" }
---

웹 서버 `web-01`에 접속하면 가끔 연결이 끊긴다고 합니다. 서버에서 `tcpdump`를 실행하니 숫자와 기호가 빽빽한 줄이 쉴 새 없이 올라옵니다. 어디부터 봐야 할지 막막합니다.

## 80번 포트에서 패킷 10개만 봅니다

패킷은 네트워크로 주고받는 데이터의 단위입니다. 패킷을 붙잡는 일을 캡처라고 합니다. `tcpdump`는 랜카드를 오가는 패킷을 캡처해 한 줄씩 보여 줍니다. 관리자(root) 권한이 필요해 `sudo`를 붙입니다.

`web-01`에서 `-i eth0`으로 랜카드를 지정합니다. 필터 `'tcp port 80'`은 TCP 80번 포트를 오가는 패킷만 고릅니다. `-c 10`을 붙이면 패킷 10개를 캡처한 뒤 멈춥니다.

`-n`을 붙이면 주소와 포트를 숫자로 표시합니다. DNS로 이름을 조회하지도 않습니다. tcpdump 4.99.7에서는 `-nn`도 `-n`과 같습니다.

아래는 tcpdump 4.99.7 시험 자료에 나온 HTTP 연결 하나의 출력입니다. 주소만 문서용으로 바꾸고 긴 줄은 `...`로 줄였습니다.

```console
$ sudo tcpdump -i eth0 -n -c 10 'tcp port 80'
tcpdump: verbose output suppressed, use -v[v]... for full protocol decode
listening on eth0, link-type EN10MB (Ethernet), snapshot length 262144 bytes
03:57:35.938066 IP 192.0.2.10.55920 > 192.0.2.20.80: Flags [S], seq 928549246, ...
03:57:35.938122 IP 192.0.2.20.80 > 192.0.2.10.55920: Flags [S.], seq 930778609, ...
03:57:35.938167 IP 192.0.2.10.55920 > 192.0.2.20.80: Flags [.], ack 1, win 8192, ...
03:57:35.939423 IP 192.0.2.10.55920 > 192.0.2.20.80: Flags [P.], seq 1:203, ack 1, ...
...
```

`listening on`은 캡처 시작을 알립니다. 그 아래는 한 줄에 한 패킷입니다.

## 한 줄을 어떻게 읽을까

첫 패킷의 줄을 tcpdump 매뉴얼의 TCP Packets 절에 따라 항목별로 나눴습니다. TCP 옵션만 생략했습니다.

```text
03:57:35.938066       시각 (시:분:초.마이크로초)
IP                    IPv4 패킷
192.0.2.10.55920      출발지 IP 192.0.2.10, 포트 55920
>                     보내는 방향
192.0.2.20.80:        목적지 IP 192.0.2.20, 포트 80
Flags [S],            TCP 플래그
seq 928549246,        순서 번호
win 32767,            보낸 쪽이 더 받을 수 있는 양
options [...],        TCP 옵션 (여기서는 생략)
length 0              실어 보낸 데이터의 바이트 수
```

커널은 패킷을 주고받은 시각을 서버 시계로 기록합니다.

`>` 왼쪽이 출발지, 오른쪽이 목적지입니다. 주소에서 마지막 점 뒤의 숫자가 포트 번호입니다. 그래서 같은 연결의 답장은 두 주소의 자리가 바뀌어 찍힙니다.

TCP 헤더에서 연결 요청이나 수신 확인 등을 나타내는 비트를 플래그라고 합니다. `Flags`에는 켜진 플래그의 기호를 붙여 씁니다. `[S.]`는 SYN과 ACK가 함께 켜졌다는 뜻입니다.

| 글자 | 표시 | 뜻 |
| --- | --- | --- |
| `S` | SYN | 연결을 시작할 때 첫 순서 번호를 알립니다 |
| `.` | ACK | `ack` 칸의 번호가 유효합니다 |
| `P` | PSH | 받은 데이터를 앱에 바로 넘기라고 알립니다 |
| `F` | FIN | 더 보낼 데이터가 없다고 알립니다 |
| `R` | RST | 연결을 거절하거나 끊습니다 |

`seq`는 바이트마다 매긴 순서 번호이고 `ack`는 다음에 받을 번호입니다. 자세한 설명은 [3-way handshake 글](/posts/tcp-handshake/)에 있습니다.

## 열 줄로 연결 과정을 따라갑니다

시험 자료의 열 줄을 그림으로 옮겼습니다. 화살표 위는 `Flags`와 번호, 아래는 패킷의 역할입니다.

```seq
title: tcpdump 시험 자료의 HTTP 연결 한 개
actors: [클라이언트 192.0.2.10, 서버 192.0.2.20]
msgs:
  - { from: 클라이언트 192.0.2.10, to: 서버 192.0.2.20, t: "[S] seq 928549246", d: 연결 요청 }
  - { from: 서버 192.0.2.20, to: 클라이언트 192.0.2.10, t: "[S.] seq 930778609, ack 928549247", tone: blue }
  - { from: 클라이언트 192.0.2.10, to: 서버 192.0.2.20, t: "[.] ack 1", d: 연결이 맺어짐 }
  - { from: 클라이언트 192.0.2.10, to: 서버 192.0.2.20, t: "[P.] seq 1:203, length 202", d: HTTP 요청, tone: green }
  - { from: 서버 192.0.2.20, to: 클라이언트 192.0.2.10, t: "[.] ack 203", dash: true }
  - { from: 서버 192.0.2.20, to: 클라이언트 192.0.2.10, t: "[P.] seq 1:5560, length 5559", d: HTTP 응답, tone: green }
  - { from: 클라이언트 192.0.2.10, to: 서버 192.0.2.20, t: "[.] ack 5560", dash: true }
  - { from: 클라이언트 192.0.2.10, to: 서버 192.0.2.20, t: "[F.] seq 203", d: 다 보냄, tone: orange }
  - { from: 서버 192.0.2.20, to: 클라이언트 192.0.2.10, t: "[F.] seq 5560, ack 204", tone: orange }
  - { from: 클라이언트 192.0.2.10, to: 서버 192.0.2.20, t: "[.] ack 5561", dash: true }
foot: 화살표에는 본문에서 읽는 칸만 남겼습니다. 시험 자료의 줄에는 ack, win, options도 찍혀 있습니다.
```

첫 두 줄은 번호가 아홉 자리인데 셋째 줄부터 `ack 1`처럼 작아집니다.

tcpdump는 연결에서 처음 본 패킷과 SYN 패킷의 번호를 기준으로 삼습니다. 그 뒤에는 `seq`와 `ack`에서 기준 번호를 뺀 상대 번호를 보여 줍니다. 원래 번호를 보려면 `-S`를 붙입니다.

`seq 1:203`은 1번부터 202번까지를 뜻합니다. 콜론 뒤의 203은 범위에 들지 않습니다. 데이터 길이(`length`)는 `203 - 1 = 202`바이트입니다. 서버는 다음에 203번부터 받겠다는 뜻으로 `ack 203`을 보냅니다.

FIN도 SYN처럼 순서 번호 하나를 씁니다. 클라이언트가 `seq 203`으로 FIN을 보내면 서버는 `ack 204`로 답합니다.

[닫힌 포트에 SYN이 오면](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.10.7.1) 상대방의 TCP는 RST와 ACK를 함께 보내 연결을 거절합니다. 이때 출력에 `[R.]`이 보입니다. 방화벽이나 서버의 포트 설정을 확인합니다. 시간 초과와 구분하는 법은 [refused와 timeout 글](/posts/refused-vs-timeout/)에서 설명합니다. 도입부처럼 맺어진 연결이 가끔 끊긴다면 연결 중간에 `[R]`이나 `[R.]`이 있는지 찾고, 그 줄의 출발지로 어느 쪽이 끊었는지 봅니다.

> [!WARNING]
> `win`은 패킷을 보낸 쪽이 더 받을 수 있는 데이터의 양입니다. tcpdump는 헤더 값을 그대로 보여 주므로 배율을 곱하지 않으면 실제보다 작게 나옵니다.
>
> 위 연결에서는 양쪽 모두 SYN에 창 크기 배율 옵션 `wscale 2`를 넣었습니다. 이때 SYN이 아닌 패킷의 `win` 값에는 2²(4)를 곱합니다. `win 8192`는 `8192 × 4 = 32768`바이트입니다.

## 필요한 패킷만 저장합니다

랜카드가 여러 개이면 `-i any`로 모든 랜카드에서 잡습니다. 이때는 시각 뒤에 랜카드 이름과 방향이 붙습니다. `Out`은 서버가 보낸 패킷이고 `In`은 받은 패킷입니다. 아래는 tcpdump 4.99.7 소스(`print-sll.c`)의 출력 형식에 맞춘 예입니다.

```text
03:57:35.938066 eth0  In  IP 192.0.2.10.55920 > 192.0.2.20.80: Flags [S], ...
```

`web-01`에서 클라이언트 한 대와 주고받는 HTTPS 패킷만 골라 봅니다. `host`로 출발지나 목적지 주소를 지정하고 `and`로 포트 조건을 잇습니다.

```bash
sudo tcpdump -i any -n -c 100 'host 192.0.2.10 and tcp port 443'
```

공유하거나 다시 볼 패킷은 파일로 저장합니다. 일부 배포판에서 tcpdump는 계정을 바꾼 뒤 파일을 엽니다. 이 계정은 내 폴더에 쓰지 못할 수 있습니다.

`web-01`에서 빈 작업 폴더를 만듭니다. `-w -`를 쓰면 tcpdump는 패킷을 요약하지 않고 표준 출력으로 보냅니다. 내 셸에서 `>`로 이 출력을 파일에 저장합니다.

```bash
work=$(mktemp -d /tmp/capture.XXXXXXXX) &&
sudo tcpdump -i any -c 100 -w - 'host 192.0.2.10 and tcp port 443' \
  > "$work/web.pcap"
```

패킷 100개를 캡처하면 끝납니다. 그 전에 멈추려면 `Ctrl+C`를 누릅니다. 같은 셸에서 파일을 읽어 첫 패킷을 확인합니다. 이때는 root 권한이 필요 없습니다.

아래는 tcpdump 4.99.7 소스(`tcpdump.c`)에 나오는 안내와 경고입니다.

```console
$ tcpdump -n -r "$work/web.pcap" -c 1
reading from file ..., link-type LINUX_SLL2 (Linux cooked v2), snapshot length 262144
Warning: interface names might be incorrect
...
```

`LINUX_SLL2`는 `-i any`로 캡처할 때 쓰는 링크 형식입니다. 파일에는 랜카드 번호만 남습니다. tcpdump는 파일을 읽는 서버에서 번호에 맞는 이름을 찾습니다. 그래서 원래 이름과 다를 수 있다는 경고가 나옵니다.

파일을 내 PC로 복사해 Wireshark에서 열면 같은 패킷을 항목별로 펼쳐 볼 수 있습니다.

> [!WARNING]
> 캡처 파일에는 IP 주소와 포트뿐 아니라 패킷 안의 데이터도 그대로 남습니다. 암호화하지 않은 HTTP라면 쿠키와 인증 헤더까지 들어 있습니다. 파일을 남에게 보내기 전에 어떤 연결이 들어 있는지 확인하고, 다 본 파일은 `rm -r "$work"`로 작업 폴더째 지웁니다.
