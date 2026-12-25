---
title: "도메인이 다른데 왜 같은 HTTP/2 연결로 요청이 갈까"
description: "와일드카드 인증서와 같은 IP를 쓰는 서비스에서 브라우저가 연결을 같이 쓸 때 엉뚱한 서비스가 답하는 이유와 421로 막는 법입니다."
category: network
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "Chrome은 기존 HTTP/2 연결의 인증서 SAN에 새 이름이 들어 있고 새 이름의 IP가 그 연결의 서버 IP와 같으면 그 연결을 다시 씁니다."
  - "SNI만 보고 뒤쪽 서버를 고르는 프록시 뒤에서는, 다시 쓴 연결로 온 다른 이름의 요청이 처음 고른 서버에 도착합니다."
  - "뒤쪽 서버가 모르는 이름에 421로 답하면 Chrome은 새 연결로 다시 보냅니다. 서비스마다 인증서를 나누면 처음부터 연결을 같이 쓰지 않습니다."
tags: [HTTP/2, connection coalescing, "421", SNI, SAN, nginx]
needs: [certificate-chain, l4-l7, url-to-page]
next: [grpc-http2, h2-goaway]
sources:
  - { t: "RFC 9113 9.1.1절, HTTP/2 연결 재사용", u: "https://www.rfc-editor.org/rfc/rfc9113.html#section-9.1.1" }
  - { t: "RFC 9110 4.3.3절과 15.5.20절, https 출처와 421", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-4.3.3" }
  - { t: "Chromium 159 소스, 421을 받으면 다시 보내기", u: "https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.112/net/http/http_network_transaction.cc#1778" }
  - { t: "RFC 8336, HTTP/2 ORIGIN 프레임", u: "https://www.rfc-editor.org/rfc/rfc8336.html#section-2.4" }
  - { t: "Cloudflare 블로그, ORIGIN 프레임 실험", u: "https://blog.cloudflare.com/connection-coalescing-with-origin-frames-fewer-dns-queries-fewer-connections/" }
---

`app.example.com`과 `admin.example.com`이 같은 IP의 프록시 뒤에 있습니다. 인증서는 둘 다 `*.example.com` 와일드카드 한 장입니다. 브라우저에서 앱을 쓰다가 관리자 화면을 열면 가끔 앱의 404 페이지가 뜹니다. curl로 관리자 주소를 부르면 늘 정상입니다.

이 증상은 브라우저가 앱에 열어 둔 HTTP/2 연결로 관리자 요청까지 보내서 생깁니다. 이 글을 따라 하면 두 요청이 한 연결을 썼는지 확인하고, 뒤쪽 서버가 모르는 이름을 421로 거절하게 고칠 수 있습니다.

## 두 요청의 Connection ID가 같습니다

내 PC의 Chrome에서 개발자 도구의 Network 패널을 엽니다. [요청 표의 머리글을 오른쪽 클릭](https://developer.chrome.com/docs/devtools/network/reference#columns)해 Protocol, Remote address, Connection ID 칸을 켭니다. 앱 화면을 연 뒤 관리자 화면을 엽니다.

두 요청의 Protocol이 `h2`(HTTP/2)이고 Connection ID가 같으면 한 연결을 같이 쓴 것입니다. Remote address도 같은 IP와 포트로 보입니다. curl은 실행할 때마다 새 연결을 맺으므로 이런 일이 없습니다.

같은 PC에서 앱 서버가 보내는 인증서의 SAN(Subject Alternative Name)을 읽습니다. SAN은 인증서가 보증하는 이름 목록입니다. 아래는 OpenSSL [x509 매뉴얼](https://docs.openssl.org/3.5/man1/openssl-x509/)의 출력 형식에 맞춘 예시입니다.

```console
$ openssl s_client -connect app.example.com:443 -servername app.example.com \
    </dev/null 2>/dev/null |
  openssl x509 -noout -ext subjectAltName
X509v3 Subject Alternative Name:
    DNS:*.example.com
```

`*.example.com`은 `example.com` 바로 아래 한 단계의 이름을 모두 덮으므로 `admin.example.com`에도 맞습니다.

## 인증서와 IP가 맞으면 연결을 다시 씁니다

[RFC 9113 9.1.1절](https://www.rfc-editor.org/rfc/rfc9113.html#section-9.1.1)은 HTTP/2 연결을 다른 호스트 이름의 요청에도 다시 쓸 수 있다고 정합니다. 이를 connection coalescing이라고 합니다. https라면 그 연결의 인증서가 새 이름에도 유효해야 합니다.

[RFC 9110 4.3.3절](https://www.rfc-editor.org/rfc/rfc9110.html#section-4.3.3)은 여기에 하나를 더 적습니다. 실제 클라이언트는 새 이름을 DNS로 조회해 기존 연결의 서버 IP가 들어 있는지 확인합니다. Chrome 159 소스도 새 이름의 [IP 목록에서 기존 연결을 찾고](https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.112/net/spdy/spdy_session_pool.cc#1039) 인증서가 그 이름에 맞는지 검사합니다.

문제는 앞단 프록시가 TLS를 풀지 않고 [SNI](/posts/l4-l7/)만 보고 뒤쪽 서버를 고를 때입니다. SNI는 TLS 연결을 맺을 때 한 번만 보내는 접속 이름입니다. 그 연결로 오는 요청마다 프록시가 서버를 다시 고르지 않습니다.

```seq
title: 관리자 요청이 앱 서버에 도착합니다
actors: [브라우저, SNI 프록시, 앱 서버, 관리자 서버]
msgs:
  - { from: 브라우저, to: SNI 프록시, t: TLS 연결, d: SNI app.example.com }
  - { from: SNI 프록시, to: 앱 서버, t: 이 연결은 앱 서버로 }
  - { from: 브라우저, to: 앱 서버, t: ":authority app, GET /", tone: green }
  - { note: admin도 같은 IP, 인증서도 맞음, at: 브라우저, tone: blue }
  - { from: 브라우저, to: 앱 서버, t: ":authority admin, GET /users", tone: red }
  - { from: 앱 서버, to: 브라우저, t: 404 (앱의 페이지), tone: red, dash: true }
  - { note: 요청이 오지 않음, at: 관리자 서버 }
```

HTTP/2에서 요청이 가는 호스트 이름은 `:authority` 의사 헤더에 담깁니다. HTTP/1.1의 Host 헤더와 같은 역할입니다. 관리자 요청은 앱 서버의 nginx가 받습니다. nginx에 `admin.example.com`을 맡는 `server` 블록이 없으면 [기본 서버](https://nginx.org/en/docs/http/request_processing.html)가 처리합니다. 앱 서버 하나뿐이면 앱이 기본 서버라서 앱의 404가 나옵니다.

## SNI와 Host를 함께 기록합니다

앱 서버에서 접속 기록에 두 이름을 함께 남깁니다. `$ssl_server_name`은 [SNI로 받은 이름](https://nginx.org/en/docs/http/ngx_http_ssl_module.html#variables)이고 `$host`는 요청의 호스트 이름입니다. 여기서는 앱 설정이 `/etc/nginx/conf.d/app.conf`에 있고, 이 폴더가 `http` 블록 안에서 읽힌다고 봅니다. 먼저 앱 서버의 Bash에서 원래 파일을 새 임시 폴더에 복사해 둡니다. 새로 쓸 기록 파일이 이미 있으면 여기서 멈춥니다.

```bash
[ ! -e /var/log/nginx/sni-host.log ] && backup=$(mktemp -d) &&
  sudo cp -p /etc/nginx/conf.d/app.conf "$backup/"
```

`app.conf` 맨 위에 형식을 더하고, 앱의 `server` 블록 안에 기록 파일을 지정합니다. 기존 `access_log` 줄이 있으면 그대로 두고 한 줄을 더합니다.

```nginx
log_format sni_host 'sni=$ssl_server_name host=$host "$request" $status';

server {
    listen 443 ssl;
    http2 on;
    server_name app.example.com;
    access_log /var/log/nginx/sni-host.log sni_host;
    # 인증서와 location 설정은 그대로 둡니다
}
```

같은 셸에서 `sudo nginx -t`로 문법을 확인한 뒤 `sudo systemctl reload nginx`로 다시 읽게 합니다. 브라우저에서 앞의 장면을 다시 만든 뒤 앱 서버에서 기록을 봅니다. 아래는 nginx [log_format](https://nginx.org/en/docs/http/ngx_http_log_module.html#log_format)에 맞춘 예시입니다.

```console
$ tail -n 2 /var/log/nginx/sni-host.log
sni=app.example.com host=app.example.com "GET / HTTP/2.0" 200
sni=app.example.com host=admin.example.com "GET /users HTTP/2.0" 404
```

둘째 줄처럼 `sni`와 `host`가 다르면 다시 쓴 연결로 다른 이름의 요청이 온 것입니다.

## 모르는 이름에는 421로 답합니다

[421 Misdirected Request](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.20)는 이 서버가 그 이름의 요청을 처리하지 않는다는 응답입니다. 이 응답을 받은 클라이언트는 새 연결로 다시 보낼 수 있습니다. RFC는 이 응답을 원 서버나 그 앞의 게이트웨이(리버스 프록시)가 보낸다고 정합니다. 포워드 프록시는 이 응답을 만들면 안 됩니다.

Chrome 159는 421을 받으면 [IP로 연결을 다시 쓰는 기능을 끄고 한 번 다시 보냅니다](https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.112/net/http/http_network_transaction.cc#1778). 새 연결의 SNI는 `admin.example.com`이므로 프록시가 관리자 서버로 보냅니다. 다시 보내지 않는 클라이언트는 421을 그대로 받습니다.

```compare
title: 고친 뒤 관리자 요청이 가는 길
panels:
  - t: 421로 거절
    tone: green
    steps:
      - 앱 서버 | 모르는 이름에 421
      - 브라우저 | SNI admin으로 새 연결
      - 관리자 서버 | 요청을 받음
    note: 다시 보내느라 연결을 하나 더 맺습니다.
  - t: 인증서를 나눔
    tone: blue
    steps:
      - 앱 인증서 | SAN에 app만 있음
      - 브라우저 | 처음부터 새 연결
      - 관리자 서버 | 요청을 받음
    note: 연결 수는 서비스 수만큼 늘어납니다.
```

앱 서버의 `app.conf`에 기본 서버를 하나 더합니다. 443번의 다른 블록에 이미 `default_server`가 있으면 `nginx -t`가 오류를 내므로, 그 파일도 `$backup`에 복사한 뒤 그 말을 지웁니다. [`ssl_reject_handshake`](https://nginx.org/en/docs/http/ngx_http_ssl_module.html#ssl_reject_handshake)는 SNI가 맞는 블록이 없어 이 블록으로 온 TLS 연결을 거절합니다. SNI 없이 IP로 접속하는 연결도 거절되므로, IP 주소로 HTTPS 상태 검사를 하고 있다면 먼저 확인합니다.

```nginx
server {
    listen 443 ssl default_server;
    ssl_reject_handshake on;
    access_log /var/log/nginx/sni-host.log sni_host;
    return 421;
}
```

nginx 1.30.9는 SNI와 Host가 다르면 [Host로 `server` 블록을 다시 찾습니다](https://github.com/nginx/nginx/blob/release-1.30.9/src/http/ngx_http_request.c#L2387-L2453). 못 찾으면 기본 서버가 받으므로 관리자 요청에 421이 나갑니다.

앱 서버의 같은 셸에서 문법을 검사하고 다시 읽게 합니다. `nginx -t`의 문구는 [nginx 소스](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/ngx_cycle.c#L291)에 있는 것입니다.

```console
$ sudo nginx -t
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
$ sudo systemctl reload nginx
```

내 PC에서 SNI는 앱, Host는 관리자로 요청을 하나 보내 확인합니다. `-servername`이 SNI를 정하고 `-quiet`는 인증서 정보를 숨깁니다. 시험은 HTTP/1.1로 하지만 nginx는 HTTP/2의 `:authority`도 [같은 함수](https://github.com/nginx/nginx/blob/release-1.30.9/src/http/v2/ngx_http_v2.c#L3533-L3560)로 처리합니다. 출력은 nginx 소스의 [상태 줄](https://github.com/nginx/nginx/blob/release-1.30.9/src/http/ngx_http_header_filter_module.c#L108)을 따른 예시입니다.

```console
$ printf 'GET /users HTTP/1.1\r\nHost: admin.example.com\r\nConnection: close\r\n\r\n' |
  openssl s_client -quiet -connect app.example.com:443 \
    -servername app.example.com 2>/dev/null |
  head -n 1
HTTP/1.1 421 Misdirected Request
```

고치기 전에는 같은 명령에 앱이 답한 `404 Not Found`가 나옵니다. 브라우저 장면을 다시 만들면 앱 서버 기록의 둘째 줄 끝이 `421`로 바뀌고, 관리자 화면은 관리자 서버에서 옵니다.

되돌릴 때는 앱 서버에서 복사해 둔 파일을 되살리고 다시 읽게 합니다. `default_server`를 지운 파일이 있으면 그것도 같은 방법으로 되살립니다. 끝나면 기록 파일과 임시 폴더도 지웁니다.

```bash
sudo cp -p "$backup/app.conf" /etc/nginx/conf.d/app.conf && sudo nginx -t &&
  sudo systemctl reload nginx &&
  sudo rm -- /var/log/nginx/sni-host.log && sudo rm -r -- "$backup"
```

## 인증서를 나누거나 TLS를 앞단에서 풉니다

421은 이미 다시 쓴 연결을 바로잡습니다. 처음부터 연결을 같이 쓰지 않게 하려면 서비스마다 SAN에 자기 이름만 든 인증서를 씁니다. 앞의 `openssl x509` 명령에 `DNS:app.example.com`만 보이면 Chrome은 관리자 요청에 이 연결을 쓰지 않습니다.

앞단 프록시가 TLS를 직접 풀고 요청마다 Host로 뒤쪽 서버를 고르는 방법도 있습니다. 이때는 연결을 같이 써도 요청이 제 서버로 갑니다.

서버가 이 연결로 받을 이름을 직접 알리는 [ORIGIN 프레임](https://www.rfc-editor.org/rfc/rfc8336.html#section-2.4)도 있습니다. 이를 지원하는 클라이언트는 목록에 없는 이름에 그 연결을 쓰지 않고, 목록에 있는 이름은 DNS 확인 없이 쓸 수도 있습니다. [Cloudflare 실험](https://blog.cloudflare.com/connection-coalescing-with-origin-frames-fewer-dns-queries-fewer-connections/)에서는 당시 브라우저 중 Firefox만 이를 지원했습니다. 2022년 초에 실험한 사이트로 온 Firefox 요청의 1%를 표본으로 보니 초당 새 TLS 연결이 50% 넘게 줄었습니다.
