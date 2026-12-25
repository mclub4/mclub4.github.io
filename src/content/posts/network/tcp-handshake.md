---
title: "TCP는 왜 세 번 주고받고 시작할까"
description: "뒤늦게 도착한 연결 요청을 보면 TCP에 마지막 확인이 왜 필요한지 알 수 있습니다."
category: network
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "TCP로 연결을 맺을 때 양쪽은 각자 시작 번호를 알리고 상대가 그 번호를 받았는지 확인합니다."
  - "보통 서버는 첫 답에 자기 시작 번호도 함께 보내므로 세 번이면 됩니다."
  - "서버는 마지막 확인을 기다려 뒤늦게 도착한 옛 요청만으로 연결을 맺지 않습니다."
tags: [TCP, 3-way handshake, SYN, ACK, ss, keep-alive]
needs: [url-to-page]
next: [time-wait, accept-queue, nat-gateway-inbound]
sources:
  - { t: "RFC 9293 §2.2, §3.5, TCP의 역할과 연결을 맺는 순서", u: "https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5" }
  - { t: "Cloudflare, 연결이 시간 초과로 끝난 사례와 ss 출력", u: "https://blog.cloudflare.com/this-is-strictly-a-violation-of-the-tcp-specification/" }
  - { t: "리눅스 커널 문서, 첫 SYN 재전송 시간", u: "https://docs.kernel.org/networking/ip-sysctl.html" }
  - { t: "Azure 지역 간 왕복 시간, Korea Central에서 East US까지", u: "https://learn.microsoft.com/en-us/azure/networking/azure-network-latency" }
  - { t: "RFC 8446 §2, TLS 1.3에서 처음 연결할 때 주고받는 메시지", u: "https://www.rfc-editor.org/rfc/rfc8446.html#section-2" }
---

브라우저가 웹 서버에 새 TCP 연결을 요청합니다. 서버가 요청을 받아 주면 그걸로 끝일 것 같습니다. 그런데 내 PC에서 서버로 확인 답장이 한 번 더 갑니다.

## 양쪽이 따로 번호를 매깁니다

웹 페이지에 사진이 한 장 있습니다. 서버가 사진을 여러 조각으로 나눠 보냈는데 뒤쪽이 먼저 도착했습니다. 그래도 브라우저는 사진 데이터를 앞에서부터 읽습니다.

내 PC의 운영체제에서 TCP가 순서를 맞춰 주기 때문입니다. 서버 쪽 TCP는 데이터를 보낼 때 바이트마다 차례로 번호를 매깁니다. 각 조각에는 첫 바이트의 번호를 적습니다. 내 PC의 TCP는 이 번호를 보고 앞부분이 도착할 때까지 뒷부분을 브라우저에 넘기지 않습니다.

반대쪽으로 가는 데이터도 있습니다. 브라우저가 보내는 “사진을 주세요”라는 요청입니다. 이 요청에는 내 PC의 TCP가 따로 번호를 매깁니다. 양쪽이 처음에 고르는 번호를 **초기 순서 번호(ISN)**라고 합니다.

자기 시작 번호를 알리는 표시가 `SYN`입니다. 상대에게 어디까지 받았는지 알려 주는 표시가 `ACK`입니다. 이때는 다음에 받을 번호를 적습니다. 아래처럼 데이터 없이 `SYN`만 보내도 번호 하나를 씁니다. 100번으로 시작하면 답은 101번입니다.

```seq
title: 데이터 없이 TCP 연결을 맺는 예
actors: [내 PC의 TCP, 서버의 TCP]
msgs:
  - { from: 내 PC의 TCP, to: 서버의 TCP, t: SYN, d: 시작 번호 100 }
  - { from: 서버의 TCP, to: 내 PC의 TCP, t: SYN + ACK, d: "시작 번호 500, 다음에 받을 번호 101", tone: blue }
  - { from: 내 PC의 TCP, to: 서버의 TCP, t: ACK, d: 다음에 받을 번호 501, tone: green }
```

가운데 화살표 하나에 두 가지가 들어 있습니다. “100번을 받았습니다”와 “저는 500번부터 시작합니다”입니다. 따로 보내면 화살표가 네 개가 됩니다. 둘 다 서버에서 내 PC로 가니 한 번에 보낼 수 있습니다. 이렇게 세 번 주고받아 연결을 맺는 절차를 **3-way handshake**라고 합니다.

## 마지막 답이 없으면 무슨 일이 생길까

브라우저가 연결을 시도하다가 포기했습니다. 그때 보낸 `SYN` 하나가 한참 뒤에야 서버에 도착합니다. 서버는 이 `SYN`만 보고는 지금 막 보낸 요청과 구별할 수 없습니다.

두 번으로 끝낸다면 서버는 답을 보내자마자 연결이 맺어졌다고 봅니다. 브라우저는 포기했는데 서버 쪽에만 연결이 생깁니다.

그래서 서버는 방금 고른 500번을 내 PC가 받았는지 확인합니다. 예전에 보낸 `SYN`만 뒤늦게 도착했다면 내 PC에서 501번을 다음 번호로 적은 `ACK`가 오지 않습니다. 대신 내 PC는 모르는 연결의 답을 받았으니 연결을 끊으라는 `RST`를 보냅니다. [RFC 9293 §3.5](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5)에 따르면 서버는 `RST`를 받고 반쯤 맺던 연결을 버린 뒤 다시 새 요청을 기다립니다.

## 어느 쪽이 답을 기다릴까

웹 서버에 접속하는 데 오래 걸리면 내 리눅스 PC에서 터미널을 열고 TCP 연결 상태를 봅니다. 아래는 Cloudflare의 접속 시간 초과 사례에서 한 줄을 골라 주소를 바꾼 예시입니다. [ss 매뉴얼](https://man7.org/linux/man-pages/man8/ss.8.html)의 `-tan` 옵션에 맞춰 프로세스 정보는 뺐습니다.

```console
$ ss -tan
...
SYN-SENT   0  1   192.0.2.10:36613      192.0.2.20:5000
...
```

맨 앞의 `SYN-SENT`는 내 PC가 `SYN`을 보내고 서버의 첫 답을 기다리는 상태입니다. 답이 빨리 오면 이 상태는 금방 지나갑니다. 연결을 맺으면 `ESTAB`으로 바뀝니다. 정상 접속에서는 이 상태만 보일 수 있습니다. 서버에서 같은 명령으로 `SYN-RECV`를 보면 서버가 마지막 확인을 기다리는 중입니다.

위 사례처럼 첫 답이 오지 않으면 `SYN-SENT`가 오래 남습니다. 리눅스는 기본 설정에서 첫 `SYN`을 보낸 뒤 약 1초가 지나도 답이 없으면 다시 보냅니다. [서버의 대기열이 꽉 찬 예](/posts/accept-queue/)에서 리눅스 버전에 따라 재전송 간격이 어떻게 달라지는지 볼 수 있습니다.

## 세 번 주고받는데 왜 한 번 왕복할까

내 PC가 첫 `SYN`을 보내고 서버의 답을 받기까지 한 번 왕복합니다. 이렇게 한 번 갔다 오는 시간이 왕복 시간(RTT)입니다. 내 PC는 마지막 `ACK`를 보내고 곧바로 데이터를 보낼 수 있습니다. 서버의 답을 또 기다릴 필요가 없습니다.

Azure가 2026년 7월 30일까지 30일간 잰 왕복 시간을 예로 들어 봅니다. Korea Central에서 East US까지 왕복 시간의 중앙값은 185ms입니다. 계산하기 쉽게 200ms(0.2초)로 잡아 봅니다. HTTPS로 접속할 때는 통신을 암호화할 준비도 해야 합니다. 이때 쓰는 TLS 1.3은 처음 연결할 때 보통 한 번 더 왕복합니다.

```spans
title: 새 TCP 연결로 첫 HTTPS 요청을 보내기까지
axis: { from: 0, to: 400, step: 100, unit: ms }
rows:
  - t: TCP 연결
    bars: [{ from: 0, to: 200, t: 1회 왕복, tone: blue }]
  - t: TLS 1.3
    bars: [{ from: 200, to: 400, t: 1회 왕복, tone: green }]
foot: RTT는 200ms로 잡았습니다. 재전송과 TLS 추가 왕복은 없고 처리 시간은 뺐습니다.
```

첫 화면을 받고 나니 같은 서버에 사진도 요청해야 합니다. 이 예에서 앞서 맺은 연결을 다시 쓰면 TCP와 TLS에 걸리는 400ms(200ms + 200ms)를 아낄 수 있습니다. HTTP에서 이렇게 연결을 열어 두고 다음 요청에도 쓰는 방식을 keep-alive라고 합니다.
