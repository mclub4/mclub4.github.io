---
title: "요청을 끝내지 않는 것만으로 웹 서버가 멈춘다"
description: "Slowloris가 적은 트래픽으로도 새 요청을 지연시키는 원리와 웹 서버에서 요청 머리글을 기다리는 시간을 제한하는 방법을 살펴봅니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Slowloris는 HTTP/1.1 요청의 머리글을 끝까지 보내지 않습니다."
  - "Apache의 `prefork`에서 한도까지 띄운 자식 프로세스가 모두 머리글을 기다리면 새 연결은 대기열에 쌓입니다."
  - "nginx의 `limit_conn`은 머리글을 읽는 중인 연결을 세지 않으므로 대기 시간은 `client_header_timeout`으로 제한합니다."
tags: [Slowloris, HTTP, nginx, Apache, 서비스 거부]
needs: [tcp-handshake]
next: [epoll, accept-queue]
sources:
  - { t: "Apache HTTP Server 2.4, MaxRequestWorkers가 제한하는 수", u: "https://httpd.apache.org/docs/2.4/mod/mpm_common.html#maxrequestworkers" }
  - { t: "Red Hat Enterprise Linux 9, 33.12.1절의 ss 출력", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/monitoring_and_managing_system_status_and_performance/tuning-the-network-performance_monitoring-and-managing-system-status-and-performance" }
  - { t: "nginx, stub_status의 출력과 각 항목의 뜻", u: "https://nginx.org/en/docs/http/ngx_http_stub_status_module.html" }
  - { t: "nginx, limit_conn이 연결을 세는 조건", u: "https://nginx.org/en/docs/http/ngx_http_limit_conn_module.html" }
  - { t: "nginx, 요청 머리글을 기다리는 시간", u: "https://nginx.org/en/docs/http/ngx_http_core_module.html#client_header_timeout" }
---

사이트가 열리지 않습니다. 첫 화면은커녕 작은 그림 한 장도 뜨지 않습니다. 서버가 주고받는 데이터는 평소보다 적고 CPU 사용률도 낮습니다. 서버는 뭘 기다리고 있을까요?

## 맨 아래 빈 줄도 요청의 일부입니다

내 PC의 리눅스 셸에서 첫 화면을 요청하는 HTTP/1.1 메시지를 출력합니다. 서버로 보내지 않고 `sed`로 줄 끝에 표시를 붙입니다.

```console
$ printf 'GET / HTTP/1.1\r\nHost: example.com\r\n\r\n' | sed -n l
GET / HTTP/1.1\r$
Host: example.com\r$
\r$
```

첫 줄은 `/`를 달라는 뜻입니다. 그 아래가 요청에 필요한 정보를 적는 머리글입니다. 여기서는 어느 사이트를 찾는지 `Host` 한 줄로 적었습니다.

각 줄 끝에 붙은 `\r\n`은 줄을 바꾸는 두 문자입니다. 출력에서는 `\r`이 그대로 보이고 줄 끝에는 `$`가 찍힙니다. 맨 아래 `\r$`만 있는 줄은 내용이 비어 있습니다. 서버는 **이 빈 줄을 보고 머리글이 끝났다고 판단합니다.**

브라우저는 `Host` 뒤에 쿠키를 한 줄 더 보낼 수도 있습니다. 그래서 빈 줄이 오지 않으면 서버는 다음 줄을 기다립니다.

Slowloris는 이 점을 이용한 서비스 거부 공격입니다. 여러 연결에서 머리글을 조금씩 보내되 마지막 빈 줄은 보내지 않습니다.

## 기다리는 동안 다른 요청을 받을 수 있을까

Apache 2.4의 `prefork`는 미리 자식 프로세스를 여럿 띄워 둡니다. 프로세스 하나가 한 번에 연결 하나를 맡습니다. 머리글을 기다리는 동안 CPU를 거의 쓰지 않아도 다른 연결을 맡을 수는 없습니다.

```spans
title: Apache prefork에서 자식 프로세스 한도가 세 개라면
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

`prefork`는 새 연결을 맡을 자식 프로세스가 모자라면 더 띄웁니다. 자식 프로세스 수의 상한은 `MaxRequestWorkers`로 정합니다. 한도에 이른 상태에서 모두 다음 줄을 기다리면 새 연결은 대기열에 쌓입니다. 이때 새로 접속한 사람에게는 사이트가 멈춘 것처럼 보입니다.

Apache의 `event`에서는 한 프로세스 안에 여러 작업 스레드가 있습니다. HTTP/1.1 머리글을 읽는 동안은 작업 스레드 하나가 그 연결을 맡습니다. 여기서 `MaxRequestWorkers`는 요청을 처리하는 작업 스레드 수의 상한입니다. 자식 프로세스마다 따로 세지 않고 전부 합쳐서 셉니다.

nginx에서는 프로세스 하나가 여러 연결을 맡습니다. 한 연결에서 다음 줄을 기다리는 동안 다른 연결을 처리합니다. 먼저 맡았던 연결에 데이터가 도착하면 그때 다시 읽습니다.

그래도 연결마다 소켓을 열어 둬야 합니다. 소켓은 데이터를 주고받는 통로입니다. 프로세스가 이 통로를 가리키는 번호를 파일 디스크립터라고 합니다. nginx는 작업 프로세스마다 `worker_connections`로 연결 수를 제한합니다. 이 수에 못 미쳐도 파일 디스크립터가 바닥나면 새 연결을 받을 수 없습니다.

## 연결을 맺고 뭘 기다리는지 봅니다

리눅스 웹 서버에서 `ss`로 443번 포트의 TCP 연결을 봅니다. 같은 목록을 두 번 세려고 셸 변수 `rows`에 담습니다. 아래는 Red Hat 공식 문서의 `ss -nti` 출력에서 연결 정보 세 줄만 뽑은 예입니다.

```console
$ rows=$(ss -Hnt 'sport = :443')
$ printf '%s\n' "$rows"
ESTAB   0        0        192.0.2.1:443        192.0.2.125:41574
ESTAB   78       0        192.0.2.1:443        192.0.2.56:42612
ESTAB   88       0        192.0.2.1:443        192.0.2.97:40313
```

첫 번째 칸의 `ESTAB`은 TCP 연결을 맺었다는 뜻입니다. 웹 서버의 같은 셸에서 상태별로 셉니다. 위 세 줄로 실행한 결과입니다.

```console
$ printf '%s\n' "$rows" | awk 'NF {print $1}' | sort | uniq -c
      3 ESTAB
```

다섯 번째 칸은 상대 IP와 포트입니다. 같은 셸에서 `ESTAB`인 줄만 골라 끝의 포트 번호를 떼고 IP별로 셉니다. 위 세 줄에서는 세 IP가 한 번씩 나옵니다.

```console
$ printf '%s\n' "$rows" |
  awk '$1 == "ESTAB" {sub(/:[0-9]+$/, "", $5); print $5}' |
  sort | uniq -c | sort -nr
      1 192.0.2.97
      1 192.0.2.56
      1 192.0.2.125
```

TCP 연결만 봐서는 머리글을 다 받았는지 알 수 없습니다. nginx에서 `stub_status`를 켜 뒀다면 같은 시각에 상태 화면도 봅니다. 아래는 앞의 세 연결과는 별개로 nginx 공식 문서에 나온 출력입니다.

```text
Active connections: 291
server accepts handled requests
 16630948 16630948 31070465
Reading: 6 Writing: 179 Waiting: 106
```

머리글을 읽는 연결은 6개(`Reading`)입니다. 요청이 오기를 기다리는 연결은 106개(`Waiting`)입니다. 이 수치는 nginx 전체 집계입니다. 443번 포트의 어느 IP가 머리글을 보내는지는 알 수 없습니다.

서버에서 `ss`로 목록을 새로 받을 때마다 상태 화면도 함께 봅니다. `ESTAB`과 `Waiting`이 늘어도 `Reading`이 평소와 비슷하면 머리글이 늦게 도착한다고 보기 어렵습니다. 다만 아직 한 글자도 받지 못한 새 연결은 `Reading`이 아니라 `Waiting`에 포함됩니다.

`requests`는 누적 요청 수입니다. 같은 시간 동안 이 값이 평소보다 적게 늘었는데도 `Reading`이 계속 높다면 머리글이 늦게 도착하는지 살핍니다. 다만 통신이 느려도 이런 모습이 나타날 수 있습니다.

> [!WARNING]
> 앞에 프록시가 있으면 `ss`에 보이는 상대는 프록시일 수 있습니다. 연결이 많다고 그 IP를 막으면 프록시를 거치는 사용자도 함께 막힙니다.

## 머리글을 다 읽기 전에 제한을 걸어야 합니다

nginx의 `limit_conn`으로 IP별 동시 연결 수를 제한할 수 있습니다. HTTP/1.1에서는 머리글을 다 읽고 요청을 처리 중인 연결만 셉니다.

```compare
title: 같은 IP에서 HTTP/1.1 연결을 세 개 맺었다면
desc: IP당 한도는 3개입니다. A와 B의 요청은 두 장면 모두 처리 중입니다.
panels:
  - t: C의 빈 줄이 오기 전
    tone: orange
    list:
      - A · 요청 처리 중
      - B · 요청 처리 중
      - C · 머리글 대기 중
    note: TCP 연결 3개 중 limit_conn은 2개만 셉니다.
  - t: C의 빈 줄을 읽은 뒤
    tone: green
    list:
      - A · 요청 처리 중
      - B · 요청 처리 중
      - C · 요청 처리 시작
    note: 이제 limit_conn도 3개를 셉니다.
```

그래서 `limit_conn`만으로는 머리글을 보내다 만 연결을 막을 수 없습니다. nginx에서 머리글을 **전부 받기까지** 기다릴 시간은 `client_header_timeout`으로 정합니다. 기본값은 60초입니다.

마지막 빈 줄이 6초 뒤에 도착한다고 가정합니다. 기본값이면 nginx는 그때까지 기다립니다. nginx의 `http` 블록에서 `client_header_timeout 5s;`로 정했다면 대기 시간은 5초입니다. 이 설정이 적용되면 같은 요청도 빈 줄이 오기 전에 시간 초과(408)로 끝납니다.

nginx 서버에서 설정 파일을 고치기 전에 작업 폴더에 저장합니다.

```bash
work=$(mktemp -d) &&
sudo cp /etc/nginx/nginx.conf "$work/nginx.conf.before"
```

`http` 블록에 `client_header_timeout 5s;`를 넣고 문법을 검사한 뒤 다시 읽게 합니다. 검사 문구는 nginx 1.30.9의 [`ngx_cycle.c`](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/ngx_cycle.c#L291)와 [`nginx.c`](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/nginx.c#L305)에 있는 문구입니다. `reload`는 새 worker를 띄우고 기존 worker가 맡은 연결을 마저 처리하게 하므로 열린 연결을 끊지 않습니다.

```console
$ sudo nginx -t
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
$ sudo systemctl reload nginx
```

문제가 생기면 `sudo cp "$work/nginx.conf.before" /etc/nginx/nginx.conf`로 되돌리고 같은 검사와 `reload`를 반복합니다.

Apache 2.4에서는 `mod_reqtimeout`을 켰는지 확인합니다. `sudo apachectl -M | grep reqtimeout`에 `reqtimeout_module`이 나오면 켜진 것입니다. 이 모듈의 [RequestReadTimeout 기본값](https://httpd.apache.org/docs/2.4/mod/mod_reqtimeout.html) 중 머리글 부분은 `header=20-40,MinRate=500`입니다. 처음에 20초를 주고 500바이트를 받을 때마다 1초씩 늘려 줍니다. 아무리 늘려도 40초를 넘기지 않습니다.

웹 서버 앞에서 CDN이나 프록시가 HTTP 요청을 먼저 받는다면 그쪽 설정부터 봅니다. 대기 시간을 너무 줄이면 통신이 느린 사용자도 접속에 실패할 수 있습니다.

nginx에서 시간을 줄였다면 같은 서버에서 앞의 `ss` 집계와 상태 화면을 다시 봅니다. 요청량이 비슷할 때 `Reading`이 평소 수준으로 돌아오는지 확인합니다. 접속 로그에 상태 코드를 기록한다면 408이 늘지는 않았는지도 봅니다.

> [!NOTE]
> HTTP/2의 [Rapid Reset](https://cloud.google.com/blog/products/identity-security/how-it-works-the-novel-http2-rapid-reset-ddos-attack)에서는 요청을 곧바로 취소해도 서버가 이미 처리를 시작했을 수 있습니다. 머리글은 제때 도착하므로 대기 시간을 줄여도 이 공격을 막기 어렵습니다. HTTP/2 요청을 받는 서버와 프록시에 CVE-2023-44487 보안 패치를 적용했는지 확인합니다.
