---
title: "주소창에 URL을 치고 화면이 뜰 때까지"
description: "curl로 첫 문서를 받기까지 걸린 시간을 재고, 브라우저가 화면을 그리기까지 어디서 더 기다리는지 짚어 봅니다."
category: network
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "브라우저는 서버 주소를 찾고 암호화된 연결을 맺은 뒤 첫 문서인 HTML을 요청합니다."
  - "curl이 보여 주는 시간은 시작부터 잰 값이라 앞 단계의 값을 빼야 각 단계에 걸린 시간이 나옵니다."
  - "브라우저는 HTML을 읽으면서 CSS와 자바스크립트도 요청하므로 첫 문서를 빨리 받아도 화면은 늦게 뜰 수 있습니다."
tags: [curl, DNS, TCP, TLS, HTTP, 브라우저]
needs: []
next: [tcp-handshake, dns-ttl, certificate-chain]
sources:
  - { t: "curl 매뉴얼의 --write-out", u: "https://curl.se/docs/manpage.html#-w" }
  - { t: "Susam Pal의 example.com 측정 기록", u: "https://susam.github.io/timing-with-curl.html" }
  - { t: "MDN의 브라우저 동작 원리", u: "https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/How_browsers_work" }
  - { t: "RFC 9114 HTTP/3", u: "https://www.rfc-editor.org/rfc/rfc9114.html" }
  - { t: "Chrome 개발자 도구의 네트워크 탭", u: "https://developer.chrome.com/docs/devtools/network/reference#timing" }
---

주소창에 `https://example.com/`을 입력하고 엔터를 눌렀는데 한참 동안 흰 화면만 보입니다. 같은 페이지를 닫았다가 다시 열면 이번에는 금방 뜹니다. 처음엔 뭘 기다리느라 그렇게 오래 걸렸을까요?

## 첫 문서를 받는 데 얼마나 걸릴까

웹 서버에 파일을 요청하는 명령인 `curl`로 시간을 재 봅니다. `-o /dev/null`로 받은 내용은 버리고 `-w`로 시간만 찍습니다.

```bash
curl -q -sS --http1.1 -o /dev/null -w 'time_namelookup: %{time_namelookup}
time_connect: %{time_connect}
time_appconnect: %{time_appconnect}
time_starttransfer: %{time_starttransfer}
time_total: %{time_total}\n' https://example.com/
```

[2010년에 공개된 example.com 측정 기록](https://susam.github.io/timing-with-curl.html)에서 위 다섯 항목을 뽑았습니다. 단위는 초입니다.

```text
time_namelookup: 0.001403
time_connect: 0.245464
time_appconnect: 0.757656
time_starttransfer: 0.982111
time_total: 0.982326
```

맨 아래 두 줄을 봅니다. 서버가 보낸 응답이 처음 도착하기까지 0.982111초가 걸렸습니다. 마지막 줄의 0.982326초는 응답을 다 받을 때까지 걸린 시간입니다. **첫 바이트를 받고 나서 끝까지 읽는 데는 0.000215초**밖에 안 걸렸습니다. 그럼 첫 바이트가 오기까지 왜 거의 1초나 걸렸을까요?

## 요청을 보내기 전에 무슨 일을 할까

`https://example.com/`에서 서버 이름은 `example.com`입니다. 이 이름으로 서버의 IP 주소를 찾을 때 쓰는 게 DNS입니다. 주소를 찾은 시점이 첫 줄의 `time_namelookup`입니다.

주소를 알면 서버와 TCP 연결을 맺습니다. TCP는 데이터를 보낸 순서대로 빠짐없이 받을 수 있게 해 주는 통신 규칙입니다. 여기까지가 `time_connect`입니다.

그다음은 통신 내용을 암호화하는 TLS 차례입니다. 서버가 보낸 인증서로 접속한 곳이 맞는지 확인하고 암호화에 쓸 키를 정합니다. 이 과정이 끝난 시점이 `time_appconnect`입니다.

세 번째 줄을 보고 TLS에 0.76초가 걸렸다고 읽기 쉽습니다. 그런데 다섯 줄 모두 **처음부터 잰 시간**입니다. TLS에 쓴 시간은 앞줄의 값을 빼서 구합니다. 0.757656초에서 0.245464초를 빼면 약 0.51초입니다.

```spans
title: example.com 응답을 받기까지 걸린 시간
axis: { from: 0, to: 1000, step: 200, unit: ms }
rows:
  - t: DNS 조회
    bars: [{ from: 0, to: 1.403, tone: gray }]
  - t: TCP 연결
    bars: [{ from: 1.403, to: 245.464, t: 244ms, tone: blue }]
  - t: TLS
    bars: [{ from: 245.464, to: 757.656, t: 512ms, tone: orange }]
  - t: 첫 바이트까지
    bars: [{ from: 757.656, to: 982.111, t: 224ms, tone: green }]
  - t: 나머지 수신
    bars: [{ from: 982.111, to: 982.326, tone: ink }]
foot: 위 공개 기록을 밀리초(ms)로 바꿨습니다. 1초는 1,000ms입니다. DNS 조회는 1.4ms, 마지막 구간은 0.215ms라 거의 보이지 않습니다.
```

이제 서버에 첫 문서를 요청합니다. 이렇게 요청을 보내고 응답을 받는 규칙이 HTTP입니다. 그림에서 TLS가 끝난 뒤 첫 바이트가 올 때까지 약 224ms가 걸렸습니다.

> [!NOTE]
> 위 명령은 `--http1.1`로 HTTP/1.1을 골라 TCP와 TLS를 따로 잽니다. HTTP/3은 TCP 대신 QUIC을 씁니다. QUIC은 UDP로 데이터를 주고받으며 연결을 맺을 때 TLS도 함께 처리합니다.

## 문서를 다 받으면 화면도 다 떴을까

브라우저가 첫 페이지를 요청할 때 쓰는 말이 `GET /`입니다. 서버는 요청이 성공했는지 알려 주는 상태 코드와 함께 HTML을 보냅니다. HTML은 제목, 문단, 버튼처럼 페이지에 들어갈 내용을 적은 문서입니다.

위 명령은 이 문서를 받으면 끝납니다. 브라우저는 문서를 다 받기도 전에 앞에서부터 읽기 시작합니다. 글자 크기나 색을 정하는 CSS 파일 이름을 발견하면 곧바로 요청할 수 있습니다. 버튼을 누르면 실행할 코드가 든 자바스크립트(JS) 파일도 마찬가지입니다.

```seq
title: HTML 앞부분에 다른 파일 이름이 있다면
actors: [브라우저, 서버]
msgs:
  - { from: 브라우저, to: 서버, t: GET / }
  - { from: 서버, to: 브라우저, t: HTML 앞부분, tone: blue }
  - { note: style.css와 menu.js 발견, at: 브라우저 }
  - { from: 브라우저, to: 서버, t: GET /style.css }
  - { from: 브라우저, to: 서버, t: GET /menu.js }
  - { from: 서버, to: 브라우저, t: HTML 나머지, tone: blue }
  - { from: 서버, to: 브라우저, t: style.css, tone: green }
  - { note: 글자와 버튼을 화면에 그림, at: 브라우저 }
  - { from: 서버, to: 브라우저, t: menu.js, tone: green }
foot: menu.js를 `defer`로 불렀다면 메뉴를 여는 코드보다 버튼이 먼저 보일 수 있습니다.
```

브라우저는 HTML과 CSS를 보고 글자와 버튼을 어디에 얼마나 크게 그릴지 계산합니다. 화면을 그리는 데 필요한 CSS가 늦게 오면 본문을 다 받고도 흰 화면이 한동안 남습니다.

## 어디서 오래 걸렸을까

크롬 개발자 도구에서 Network 탭을 열고 페이지를 다시 불러옵니다. 목록에서 첫 문서를 누르고 Timing 탭을 열면 구간별 시간이 나옵니다.

| 오래 걸린 구간 | 먼저 확인할 일 |
| --- | --- |
| DNS 조회 | 같은 DNS 서버에 다른 이름을 물어봐도 답이 늦는지 봅니다. |
| TCP 연결 | 다른 네트워크에서 접속해도 연결이 늦는지 비교합니다. |
| TLS | TCP 연결도 느렸다면 서버와 데이터를 한 번 주고받는 데 얼마나 걸리는지 봅니다. |
| 요청을 보낸 뒤 첫 바이트까지 | 서버 기록에서 같은 요청을 처리하는 데 얼마나 걸렸는지 봅니다. |
| 응답 내려받기 | 전송한 파일 크기가 평소보다 커졌는지 봅니다. |
| 첫 문서는 빠른데 화면이 늦게 뜰 때 | 목록에서 CSS나 JS 요청이 언제 시작하고 끝났는지 봅니다. |

첫 바이트를 기다리는 시간에는 요청이 서버까지 가고 응답이 돌아오는 시간도 들어갑니다. 이 구간이 길다고 서버에서 그만큼 오래 일했다고 볼 수는 없습니다.

## 두 번째는 왜 빠를까

다음에 다시 쓰려고 결과를 저장해 두는 곳을 캐시라고 합니다. DNS 캐시에 주소가 남아 있으면 다시 물어볼 필요가 없습니다. 앞서 맺은 연결이 아직 열려 있으면 TCP와 TLS 단계도 건너뛸 수 있습니다.

브라우저는 파일도 저장해 둡니다. 저장한 CSS를 그대로 써도 되는 동안에는 서버에 요청조차 보내지 않습니다. 다시 접속한 뒤 Network 탭의 Size 열을 봅니다. `(memory cache)`나 `(disk cache)`라고 적힌 파일은 메모리나 디스크에서 읽어 온 겁니다.
