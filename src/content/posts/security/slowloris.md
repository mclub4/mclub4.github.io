---
title: "요청을 끝내지 않는 것만으로 웹 서버가 멈춘다"
description: "Slowloris가 적은 트래픽으로 웹 서버의 프로세스를 모두 차지하는 원리와 머리글을 기다리는 시간을 제한하는 방법을 살펴봅니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Slowloris는 HTTP 요청의 머리글을 끝까지 보내지 않습니다. Apache prefork에서는 기다리는 연결마다 프로세스가 하나씩 묶입니다."
  - "nginx의 `limit_conn`은 머리글을 다 읽어야 연결을 셉니다. 머리글을 기다리는 시간은 `client_header_timeout`으로 제한합니다."
tags: [Slowloris, HTTP, nginx, Apache, 서비스 거부]
needs: [tcp-handshake]
next: [epoll, accept-queue]
sources:
  - { t: "LWN, 2009년 Slowloris 공개 당시 보도", u: "https://lwn.net/Articles/337853/" }
  - { t: "RFC 9112, HTTP/1.1 메시지 형식", u: "https://www.rfc-editor.org/rfc/rfc9112.html#section-2.1" }
  - { t: "Apache HTTP Server 2.4, mod_reqtimeout", u: "https://httpd.apache.org/docs/2.4/mod/mod_reqtimeout.html" }
  - { t: "nginx, limit_conn이 연결을 세는 조건", u: "https://nginx.org/en/docs/http/ngx_http_limit_conn_module.html" }
  - { t: "Google Cloud, HTTP/2 Rapid Reset 공격 분석", u: "https://cloud.google.com/blog/products/identity-security/how-it-works-the-novel-http2-rapid-reset-ddos-attack" }
---

사이트가 열리지 않습니다. 첫 화면은커녕 작은 그림 한 장도 뜨지 않습니다. 서버가 주고받는 데이터는 평소보다 적고 CPU 사용률도 낮습니다. 서버는 뭘 기다리고 있을까요?

## 맨 아래 빈 줄도 요청의 일부입니다

첫 화면을 요청하는 짧은 HTTP/1.1 예문입니다. 줄이 어디서 끝나는지 보려고 `sed`로 줄 끝에 표시를 붙였습니다.

```console
$ printf 'GET / HTTP/1.1\r\nHost: example.com\r\n\r\n' | sed -n l
GET / HTTP/1.1\r$
Host: example.com\r$
\r$
```

첫 줄은 `/`를 달라는 뜻입니다. 그 아래가 요청에 필요한 정보를 적는 머리글입니다. 여기서는 어느 사이트를 찾는지 `Host` 한 줄로 적었습니다.

각 줄 끝에 붙은 `\r\n`은 줄을 바꾸는 두 문자입니다. 출력에서는 `\r`이 그대로 보이고 줄 끝에는 `$`가 찍힙니다. 맨 아래 `\r$`만 있는 줄은 내용이 비어 있습니다. 서버는 **이 빈 줄을 보고 머리글이 끝났다고 판단합니다.**

`Host`까지 읽었는데 빈 줄이 오지 않으면 어떨까요? 브라우저가 쿠키를 한 줄 더 보낼 수도 있습니다. 서버는 다음 줄을 기다립니다.

2009년 보안 연구자 RSnake가 공개한 Slowloris는 이 점을 이용합니다. 여러 연결을 열어 머리글을 조금씩 보내되 마지막 빈 줄은 보내지 않습니다.

## 기다리는 동안 다른 요청을 받을 수 있을까

Apache의 `prefork`는 미리 프로세스를 여럿 띄워 둡니다. 프로세스 하나가 한 번에 연결 하나를 맡습니다. 머리글을 기다리는 동안 CPU를 거의 쓰지 않아도 다른 연결을 맡을 수는 없습니다.

`event`에서는 프로세스 대신 스레드가 연결을 맡습니다. 이때도 머리글을 읽는 동안에는 스레드 하나가 다른 연결을 맡을 수 없습니다.

```spans
title: 프로세스를 세 개까지만 띄울 수 있다면
desc: 느린 연결 세 개와 정상 연결 한 개가 차례로 들어오는 예입니다.
axis: { from: 0, to: 6, step: 1, unit: 초 }
rows:
  - t: 프로세스 A
    bars: [{ from: 0, to: 6, t: 머리글 대기, tone: orange }]
  - t: 프로세스 B
    bars: [{ from: 1, to: 6, t: 머리글 대기, tone: orange }]
  - t: 프로세스 C
    bars: [{ from: 2, to: 6, t: 머리글 대기, tone: orange }]
  - t: 정상 연결
    bars: [{ from: 3, to: 6, t: 순서 대기, tone: red }]
foot: 3초에 도착한 연결은 6초가 돼도 아직 머리글을 읽어 줄 프로세스가 없습니다.
```

프로세스가 모자라면 Apache는 더 띄울 수 있습니다. 다만 `MaxRequestWorkers`로 정한 수까지입니다. 한도에 이른 상태에서 모든 프로세스가 다음 줄을 기다리면 새 연결은 대기열에 쌓입니다. 이때 새로 접속한 사람에게는 사이트가 멈춘 것처럼 보입니다.

nginx는 한 연결에서 다음 줄을 기다리는 동안 다른 연결을 처리합니다. 먼저 맡았던 연결에 데이터가 도착하면 그때 다시 읽습니다. 이렇게 데이터가 도착할 때마다 해당 연결을 처리하는 방식을 이벤트 방식이라고 합니다. 한 프로세스가 여러 연결을 맡을 수 있어 느린 연결이 많아도 훨씬 잘 버팁니다.

그래도 연결마다 소켓을 열어 둬야 합니다. 소켓은 데이터를 주고받는 통로입니다. 프로세스가 이 통로를 가리키는 번호를 파일 디스크립터라고 합니다. nginx는 프로세스마다 `worker_connections`로 연결 수를 제한합니다. 이 수에 못 미쳐도 파일 디스크립터가 바닥나면 새 연결을 받을 수 없습니다.

## 연결을 맺고 뭘 기다리는지 봅니다

리눅스에서는 `ss`로 TCP 연결을 봅니다. 서버의 443번 포트에 들어온 연결을 상태별로 세어 봅니다. 그다음에는 어느 IP에서 연결을 많이 맺었는지 봅니다.

```bash
ss -Hnt 'sport = :443' | awk '{print $1}' | sort | uniq -c

ss -Hnt 'sport = :443' |
  awk '$1 == "ESTAB" {sub(/:[0-9]+$/, "", $5); print $5}' |
  sort | uniq -c | sort -nr
```

첫 번째 명령에서 `ESTAB`은 TCP 연결을 맺었다는 뜻입니다. 두 번째 명령은 그중 상대 주소가 같은 줄을 모읍니다. 다섯 번째 칸에서 끝의 포트 번호를 떼야 같은 IP가 한데 모입니다.

TCP 연결만 봐서는 머리글을 다 받았는지 알 수 없습니다. nginx에서 `stub_status`를 켜 뒀다면 상태 화면의 `Reading`을 봅니다. 지금 요청 머리글을 읽는 연결 수입니다. 응답을 마치고 다음 요청을 기다리는 연결은 `Waiting`에 잡힙니다. 상대가 연결을 맺고 아직 한 글자도 보내지 않았다면 이 연결도 `Waiting`에 포함됩니다.

`ESTAB`이 늘어도 `Waiting`만 늘었다면 머리글을 보내다 만 연결 때문은 아닙니다. 눈여겨볼 때는 초당 처리한 요청이 평소보다 적은데도 `Reading`이 계속 높을 때입니다. 다만 통신이 느려도 이런 모습이 나타날 수 있습니다.

> [!WARNING]
> 앞에 프록시가 있으면 `ss`에 보이는 상대는 프록시일 수 있습니다. 연결이 많다고 그 IP를 막으면 프록시를 거치는 사용자도 함께 막힙니다.

## 머리글을 다 읽기 전에 제한을 걸어야 합니다

nginx에는 IP별로 동시 연결 수를 제한할 수 있는 `limit_conn`이 있습니다. 이름만 보면 느린 연결도 셀 것 같지만, 언제부터 세는지 봐야 합니다.

```compare
title: 같은 IP에서 HTTP/1.1 연결을 세 개 맺었다면
desc: A와 B는 요청을 처리 중이고 C는 머리글을 보내는 중입니다. IP별 한도는 세 개로 가정합니다.
panels:
  - t: C의 빈 줄이 오기 전
    tone: orange
    list:
      - A · 요청 처리 중
      - B · 요청 처리 중
      - C · 머리글 대기 중
    note: TCP 연결 3개 중 limit_conn은 2개만 셉니다.
  - t: C의 빈 줄이 온 뒤
    tone: green
    list:
      - A · 요청 처리 중
      - B · 요청 처리 중
      - C · 요청 처리 시작
    note: 이제 limit_conn도 3개를 셉니다.
```

그래서 `limit_conn`만으로는 머리글을 보내다 만 연결을 막을 수 없습니다. nginx에서 머리글을 **전부 받기까지** 기다릴 시간은 `client_header_timeout`으로 정합니다. 기본값은 60초입니다. 그 안에 다 받지 못하면 nginx는 연결을 끊고 접속 로그에 408(Request Timeout)을 남깁니다.

Apache 2.4에서는 `mod_reqtimeout`을 켰는지 확인합니다. 이 모듈의 `RequestReadTimeout` 기본값 중 머리글 부분은 `header=20-40,MinRate=500`입니다. 처음에 20초를 주고 500바이트를 받을 때마다 1초씩 늘려 줍니다. 아무리 늘려도 40초를 넘기지 않습니다.

웹 서버 앞에 CDN이나 L7 프록시를 뒀다면 그쪽 설정부터 봅니다. 사용자에게서 HTTP 요청을 직접 받는 곳에서 머리글 대기 시간을 제한해야 합니다. HAProxy에서는 `timeout http-request`로 머리글을 기다릴 시간을 정합니다. 통신이 느린 사용자도 있습니다. 대기 시간을 줄일 때는 접속 로그에 408이 평소보다 자주 찍히는지 살핍니다.

## HTTP/2에서는 요청을 바로 취소해도 문제가 됐습니다

HTTP/2는 한 연결에서 여러 요청을 동시에 주고받습니다. 2023년에 공개된 Rapid Reset(CVE-2023-44487)은 요청을 보내자마자 취소하는 일을 되풀이했습니다. 취소가 도착했을 때는 서버가 이미 요청을 읽고 처리에 들어간 뒤일 수 있습니다. 요청은 매번 제때 도착하므로 머리글 대기 시간을 줄여도 막기 어렵습니다. HTTP/2를 받는 서버와 프록시에 해당 보안 패치를 적용했는지 확인합니다.
