---
title: "주소창에 URL을 치고 화면이 뜰 때까지"
description: "curl로 첫 문서를 받기까지 걸린 시간을 재고, 브라우저가 화면을 그리기까지 어디서 더 기다리는지 짚어 봅니다."
category: network
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "HTTPS로 처음 접속할 때 브라우저는 서버 주소를 찾고 암호화된 연결을 맺은 뒤 첫 문서인 HTML을 요청합니다."
  - "이 예에서 curl은 시작부터 각 단계가 끝날 때까지 시간을 재므로 앞 단계의 값을 빼면 구간별 시간이 나옵니다."
  - "화면을 그리는 데 필요한 CSS가 늦게 오면 HTML을 다 받은 뒤에도 첫 글자가 늦게 뜰 수 있습니다."
tags: [curl, DNS, TCP, TLS, HTTP, 브라우저]
needs: []
next: [tcp-handshake, dns-ttl, certificate-chain]
sources:
  - { t: "curl 매뉴얼의 --write-out", u: "https://curl.se/docs/manpage.html#-w" }
  - { t: "Susam Pal의 example.com 측정 기록", u: "https://susam.github.io/timing-with-curl.html" }
  - { t: "MDN의 브라우저 동작 원리", u: "https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/How_browsers_work" }
  - { t: "Chrome 개발자 도구의 Network 탭과 연결 시간", u: "https://developer.chrome.com/docs/devtools/network/reference#timing" }
  - { t: "Chrome 개발자 도구의 Performance 탭과 FCP", u: "https://developer.chrome.com/docs/devtools/performance/reference" }
---

주소창에 `https://example.com/`을 입력하고 엔터를 눌렀는데 한참 동안 흰 화면만 보입니다. 같은 페이지를 닫았다가 다시 열면 이번에는 금방 뜹니다. 처음엔 뭘 기다리느라 그렇게 오래 걸렸을까요?

## 첫 문서를 받는 데 얼마나 걸릴까

`curl`은 웹 서버에 문서를 요청하는 명령입니다. `-o /dev/null`로 받은 내용은 버리고 `-w`로 시간만 찍습니다. `curl`이 설치된 내 리눅스 PC의 터미널에서 실행합니다.

```bash
curl -q -sS --http1.1 -o /dev/null -w 'time_namelookup: %{time_namelookup}
time_connect: %{time_connect}
time_appconnect: %{time_appconnect}
time_starttransfer: %{time_starttransfer}
time_total: %{time_total}\n' https://example.com/
```

단위는 초입니다. 아래는 [2010년에 공개된 example.com 측정 기록](https://susam.github.io/timing-with-curl.html)에서 뽑은 다섯 항목입니다.

```text
time_namelookup: 0.001403
time_connect: 0.245464
time_appconnect: 0.757656
time_starttransfer: 0.982111
time_total: 0.982326
```

맨 아래 두 줄을 봅니다. 응답의 첫 바이트를 받기까지 0.982111초, 다 받기까지 0.982326초가 걸렸습니다. 나머지를 받는 데는 두 값의 차이인 **0.000215초**밖에 안 걸렸습니다.

## 요청을 보내기 전에 무슨 일을 할까

서버에 직접 새 연결을 맺는 경우를 봅니다. `https://example.com/`에서 서버 이름은 `example.com`입니다. 이 이름으로 서버의 IP 주소를 찾을 때 쓰는 게 DNS입니다. 주소를 찾은 시점이 첫 줄의 `time_namelookup`입니다.

주소를 알면 서버와 TCP 연결을 맺습니다. TCP는 데이터를 보낸 순서대로 빠짐없이 받을 수 있게 해 주는 통신 규칙입니다. 여기까지가 `time_connect`입니다.

그다음은 통신 내용을 암호화하는 TLS 차례입니다. 서버가 보낸 인증서로 접속한 곳이 맞는지 확인하고 암호화에 쓸 키를 정합니다. 이 과정이 끝난 시점이 `time_appconnect`입니다.

세 번째 줄을 보면 TLS에 0.76초가 걸린 듯합니다. 그런데 다섯 줄 모두 **처음부터 잰 시간**입니다. 0.757656초에서 TCP 연결까지 걸린 0.245464초를 빼면 TLS에 쓴 시간은 약 0.51초입니다.

2010년 기록은 계산 예시입니다. 지금 재면 TLS 버전이나 네트워크 상태에 따라 시간이 달라질 수 있습니다.

```spans
title: example.com에 새로 연결해 응답을 받기까지
axis: { from: 0, to: 1000, step: 200, unit: ms }
rows:
  - t: DNS 조회
    bars: [{ from: 0, to: 1.403, tone: gray }]
  - t: TCP 연결
    bars: [{ from: 1.403, to: 245.464, t: 244ms, tone: blue }]
  - t: TLS
    bars: [{ from: 245.464, to: 757.656, t: 512ms, tone: orange }]
  - t: TLS 뒤 첫 바이트까지
    bars: [{ from: 757.656, to: 982.111, t: 224ms, tone: green }]
  - t: 나머지 수신
    bars: [{ from: 982.111, to: 982.326, tone: ink }]
foot: 위 공개 기록을 밀리초(ms)로 바꿨습니다. 1초는 1,000ms입니다. DNS 조회는 1.4ms, 마지막 구간은 0.215ms라 거의 보이지 않습니다.
```

이제 서버에 첫 문서를 요청합니다. 이렇게 요청을 보내고 응답을 받는 규칙이 HTTP입니다. 그림의 224ms에는 요청을 보내는 시간도 들어갑니다.

> [!NOTE]
> 위 명령은 `--http1.1`로 HTTP/1.1을 골랐습니다. HTTP/3은 TCP 대신 QUIC을 쓰고, [QUIC은 TLS 핸드셰이크를 연결 수립 안에서 함께 합니다](https://www.rfc-editor.org/rfc/rfc9001.html#section-4). 그래서 TCP 연결 구간과 TLS 구간을 따로 빼서 비교할 수 없습니다. 구간을 나눠 보려고 TCP를 쓰는 HTTP/1.1로 고정했습니다.

## 문서를 다 받으면 화면도 다 떴을까

`GET /`는 경로가 `/`인 문서를 달라는 요청입니다. 서버가 보내는 HTML은 제목, 문단, 버튼처럼 페이지에 들어갈 내용을 적은 문서입니다.

위 명령은 문서를 받으면 끝납니다. 브라우저는 HTML이 오는 대로 읽기 시작합니다. 글자 크기나 색을 정하는 CSS 파일 이름을 발견하면 바로 요청할 수 있습니다. 버튼을 누르면 실행할 코드가 든 자바스크립트 파일도 마찬가지입니다.

```seq
title: HTML을 읽으면서 다른 파일도 요청하는 예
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
foot: 이 예에서는 `menu.js`를 불러오는 태그에 `defer`를 붙여 HTML을 다 읽을 때까지 실행을 미룹니다. 메뉴가 작동하기 전에 버튼이 먼저 보일 수 있습니다.
```

브라우저는 HTML과 CSS를 보고 글자와 버튼을 어디에 얼마나 크게 그릴지 계산합니다. 화면을 그리는 데 필요한 CSS가 늦게 오면 본문을 다 받고도 흰 화면이 한동안 남습니다.

## 어디서 오래 걸렸을까

내 리눅스 PC의 크롬에서 페이지를 열고 `F12`로 개발자 도구를 엽니다. Network 탭을 연 채 페이지를 다시 불러옵니다. 목록에서 첫 HTML 문서를 누르고 Timing 탭을 봅니다.

HTTPS 요청에 새 TCP 연결을 쓰면 **`Initial connection`에 `SSL` 시간이 포함됩니다.** 두 값을 더하면 TLS에 쓴 시간(`SSL`)을 두 번 셉니다. 연결을 다시 쓰면 이 항목들은 보이지 않습니다.

| 오래 걸린 구간 | 먼저 확인할 일 |
| --- | --- |
| `DNS lookup` | 같은 DNS 서버에 다른 이름을 물어봐도 답이 늦는지 봅니다. |
| `Initial connection` | `SSL`이 보이면 연결 시간 중 얼마를 차지하는지 봅니다. |
| `Waiting for server response` | 서버 기록에서 같은 요청을 처리한 시간을 봅니다. |
| `Content download` | 내려받은 파일이 평소보다 커졌는지 봅니다. |

`Waiting for server response`는 요청을 보낸 뒤 첫 바이트를 기다린 시간입니다. 서버가 응답을 준비한 시간과 네트워크를 왕복한 시간이 함께 들어갑니다.

## 화면에 첫 내용은 언제 뜰까

개발자 도구의 Performance 탭에서 `Record and reload`를 누릅니다. 페이지를 다시 불러온 기록에서 `FCP` 표시를 찾습니다. FCP는 브라우저가 글자나 그림 같은 내용을 처음 그린 시점입니다.

같은 기록에서 Network를 펼칩니다. 첫 HTML 요청 막대의 진한 부분이 끝나는 곳이 문서를 다 받은 시점입니다. 오른쪽의 가는 선은 빼고 봅니다. `Shift`를 누른 채 막대 끝에서 FCP까지 드래그하면 두 시점의 차이가 나옵니다.

FCP가 막대 끝보다 왼쪽에 있으면 문서를 받는 도중에 첫 내용이 뜬 겁니다. 한참 오른쪽에 있다면 그사이에 필요한 CSS가 도착했는지 봅니다.

## 두 번째는 왜 빠를까

앞서 맺은 연결을 다시 쓰면 TCP와 TLS 단계를 건너뜁니다.

다음에 쓰려고 결과를 저장해 두는 곳을 캐시라고 합니다. DNS 캐시에 주소가 남아 있으면 다시 물어볼 필요가 없습니다.

브라우저는 파일도 저장해 둡니다. Network 탭에서 `Disable cache`가 꺼져 있는지 확인합니다. 같은 페이지를 다시 열고 Size 열을 봅니다. `(memory cache)`나 `(disk cache)`라고 적힌 파일은 메모리나 디스크에서 읽어 온 겁니다.
