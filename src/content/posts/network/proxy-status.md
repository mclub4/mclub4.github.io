---
title: "같은 서버에 요청했는데 왜 502와 504가 번갈아 뜰까"
description: "앱이 답하기 전에 연결을 닫았을 때와 답이 늦을 때, Nginx가 남기는 접속 로그와 오류 로그를 비교합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "재시도를 끈 Nginx는 앱이 응답 없이 연결을 닫으면 502를, 응답이 오기 전에 읽기 제한 시간이 지나면 504를 보냅니다."
  - "Nginx의 `$upstream_status`에 찍힌 502는 앱이 보낸 코드일 수도 있고 Nginx가 직접 만든 코드일 수도 있습니다."
  - "어느 쪽이 502를 만들었는지 가리려면 같은 요청의 오류 로그와 응답 헤더 수신 기록을 함께 봅니다."
tags: [Nginx, "502", "504", 프록시, upstream, proxy_read_timeout]
needs: [l4-l7]
next: [graceful-shutdown-502, deadline-budget]
sources:
  - { t: "RFC 9110 15.6절, 502 Bad Gateway와 504 Gateway Timeout", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6" }
  - { t: "Nginx 프록시 모듈, 연결과 읽기 제한 시간 및 재시도 조건", u: "https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_read_timeout" }
  - { t: "Nginx upstream 모듈, 시도별 상태 코드와 응답 헤더 수신 시간", u: "https://nginx.org/en/docs/http/ngx_http_upstream_module.html#variables" }
  - { t: "Nginx 1.30.9 소스, 실패한 시도를 502·504로 정해 기록하는 부분", u: "https://github.com/nginx/nginx/blob/release-1.30.9/src/http/ngx_http_upstream.c#L4587-L4671" }
  - { t: "파이썬 socket 문서, 연결 종료와 읽기 시간 초과", u: "https://docs.python.org/3/library/socket.html#socket.socket.recv" }
---

주문 내역을 열었더니 한참 뒤에 504 오류 페이지가 뜹니다. 새로 고침을 누르자 이번에는 곧바로 502가 뜹니다. 두 요청을 받은 앱 서버는 같은데, 앱 로그에는 502도 504도 없습니다.

브라우저와 앱 사이에는 요청을 대신 전달하는 [HTTP 프록시](/posts/l4-l7/)가 있습니다. 여기서는 Nginx가 그 일을 합니다. 브라우저는 Nginx에 연결하고, Nginx는 따로 앱에 연결합니다. 앱 쪽 연결에서 문제가 생기면 Nginx가 직접 브라우저에 오류 페이지를 보낼 수 있습니다.

## 답이 안 올 때와 연결이 끊길 때

앱이 아무것도 보내지 않은 상태에서 프록시가 1바이트를 읽으려고 합니다. 앱이 연결을 열어 뒀을 때와 닫았을 때를 비교해 봅니다.

내 리눅스 PC에서 파이썬 3으로 실험합니다. `socketpair()`로 서로 연결된 소켓 두 개를 만듭니다. 소켓은 프로그램이 데이터를 주고받는 연결의 한쪽 끝입니다. 한쪽은 `proxy`, 다른 쪽은 `app`이라고 부르겠습니다.

```console
$ python3 - <<'PY'
import socket
proxy, app = socket.socketpair()
proxy.settimeout(1)
try:
    proxy.recv(1)
except socket.timeout as e:
    print(e)
app.close()
print(proxy.recv(1))
PY
timed out
b''
```

첫 번째 `recv(1)`은 `settimeout(1)`로 정한 1초를 다 기다렸습니다. 그때까지 데이터가 오지 않아 `timed out`이 찍혔습니다. 앱 쪽을 닫고 다시 읽자 곧바로 빈 바이트열 `b''`이 나왔습니다. **앞으로도 이 연결로는 데이터가 더 오지 않는다**는 뜻입니다.

HTTP 표준에서 504(Gateway Timeout)는 프록시가 필요한 응답을 제때 받지 못했다는 뜻입니다. 502(Bad Gateway)는 뒤쪽 서버가 보낸 응답이 유효하지 않았다는 뜻입니다.

Nginx는 응답이 아예 오지 않은 경우에도 502를 보낼 수 있습니다. 앱이 먼저 연결을 닫아 더는 응답을 받을 수 없을 때입니다. 그림에서는 요청마다 앱에 한 번만 접속합니다.

```seq
title: 재시도 없이 Nginx가 직접 오류를 보내는 두 경우
actors: [브라우저, Nginx, 앱]
msgs:
  - { from: 브라우저, to: Nginx, t: 주문 내역 요청 }
  - { from: Nginx, to: 앱, t: 요청 전달 }
  - { gap: 앱이 아무것도 보내지 않아 읽기 제한 시간이 지남 }
  - { from: Nginx, to: 브라우저, t: 504, tone: orange }
  - { gap: 새로 고침 }
  - { from: 브라우저, to: Nginx, t: 주문 내역 요청 }
  - { from: Nginx, to: 앱, t: 요청 전달 }
  - { from: 앱, to: Nginx, t: 응답 없이 연결 종료, tone: red }
  - { from: Nginx, to: 브라우저, t: 502, tone: red }
```

## 앱이 직접 502를 보내면 어떻게 보일까

브라우저에는 똑같이 502가 뜹니다. 앱이 요청 처리에 실패했어도 HTTP 형식에 맞춰 오류를 보냈다면 Nginx는 그 응답을 그대로 전달할 수 있습니다.

Docker Compose를 쓸 수 있는 내 리눅스 PC에서 Bash를 엽니다. 빈 작업 폴더를 만들고 경로에 따라 다르게 답하는 앱을 저장합니다.

```bash
work=$(mktemp -d /tmp/proxy-lab.XXXXXXXX) && cd "$work" &&
cat > demo.py <<'PY'
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class App(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/slow":
            time.sleep(3)
        if self.path == "/close":
            return
        self.send_response(502 if self.path == "/reply" else 200)
        self.end_headers()

ThreadingHTTPServer(("", 8000), App).serve_forever()
PY
```

`/slow`에서는 3초를 기다렸다가 200을 보냅니다. `/close`에서는 응답을 쓰지 않고 연결을 닫습니다. `/reply`에서는 곧바로 502를 보냅니다.

Nginx가 요청을 넘기는 서버를 업스트림(upstream)이라고 합니다. 여기서는 `app`이 업스트림입니다. `proxy_read_timeout`으로 읽기 제한 시간을 1초로 정합니다. `proxy_next_upstream off`로 재시도를 끕니다. 같은 PC의 작업 폴더에서 Nginx 설정을 만듭니다.

```bash
cat > lab.conf <<'EOF'
log_format lab '$uri $status $upstream_status $upstream_header_time';
server {
    listen 80;
    access_log /tmp/lab-access.log lab;
    error_log /tmp/lab-error.log;
    location / {
        proxy_pass http://app:8000;
        proxy_read_timeout 1s;
        proxy_next_upstream off;
    }
}
EOF
```

같은 폴더에서 두 컨테이너를 띄웁니다. 요청도 Nginx 컨테이너 안에서 보내므로 PC에 포트를 열 필요가 없습니다.

```bash
cat > compose.yaml <<'EOF'
services:
  app:
    image: python:3.13-slim
    volumes: ["./demo.py:/demo.py:ro"]
    command: ["python", "/demo.py"]
  proxy:
    image: nginx:1.30.9
    depends_on: [app]
    volumes: ["./lab.conf:/etc/nginx/conf.d/default.conf:ro"]
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1/ok"]
      interval: 2s
EOF
docker compose config -q &&
docker compose up --wait
```

`--wait`를 붙이면 Nginx를 거쳐 앱의 `/ok`에 접속할 수 있을 때까지 기다립니다. 같은 PC의 작업 폴더에서 세 경로에 차례로 요청을 보냅니다. [curl의 `-w`](https://curl.se/docs/manpage.html#-w) 옵션으로 응답 코드만 한 줄씩 출력합니다.

```console
$ for path in slow close reply; do
    docker compose exec -T proxy curl -sS -o /dev/null -w '%{http_code}\n' \
      "http://127.0.0.1/$path"
  done
504
502
502
```

## 두 줄 다 502인데 마지막 칸이 다릅니다

접속 로그의 첫 칸은 요청 경로입니다. 둘째 칸(`$status`)은 Nginx가 사용자에게 보낸 코드입니다. 셋째 칸(`$upstream_status`)은 Nginx가 앱에 요청한 결과입니다.

본문 앞에 오는 응답 정보를 헤더라고 합니다. 마지막 칸(`$upstream_header_time`)에는 앱의 응답 헤더를 받기까지 걸린 시간이 초 단위로 찍힙니다. Nginx 1.7.10부터 쓸 수 있는 변수입니다.

같은 PC의 작업 폴더에서 상태 확인용 `/ok`를 빼고 봅니다. 시간 값이 있는 자리는 `받음`으로 바꿔 표시합니다.

```console
$ docker compose exec -T proxy cat /tmp/lab-access.log |
    grep -v '^/ok ' | sed -E 's/[0-9]+\.[0-9]+$/받음/'
/slow 504 504 -
/close 502 502 -
/reply 502 502 받음
```

`/close`에서 앱은 502라는 숫자를 보낸 적이 없습니다. 그런데도 셋째 칸에 502가 있습니다. **Nginx가 직접 만든 오류 코드도 이 칸에 남기 때문입니다.**

두 요청을 구별할 단서는 맨 끝에 있습니다. `/close`는 응답 헤더를 받지 못해 `-`가 남습니다. `/reply`에는 `받음`이 보입니다. 이때 Nginx는 앱이 보낸 502를 그대로 전달했습니다.

운영 중인 Nginx가 다른 서버에 재시도했다면 한 줄에 여러 값이 찍힐 수 있습니다. 이때는 `$upstream_addr`에 남긴 서버 주소와 상태 코드, 헤더 수신 시간을 같은 순서로 짝지어 봅니다.

## 오류 로그에서 어디까지 갔는지 봅니다

같은 PC의 작업 폴더에서 다음 명령으로 처음 두 요청의 오류 메시지를 확인합니다. 이때 `sed`로 괄호 안의 오류 번호와 설명을 빼고 출력합니다.

```console
$ docker compose exec -T proxy cat /tmp/lab-error.log |
    grep -E 'GET /(slow|close) ' |
    grep -o 'upstream .* from upstream' | sed 's/ ([^)]*)//'
upstream timed out while reading response header from upstream
upstream prematurely closed connection while reading response header from upstream
```

두 줄 모두 `while reading response header from upstream`으로 끝납니다. Nginx가 앱에 요청을 보내고 응답 헤더를 기다리던 중입니다. 첫 줄에서는 제한 시간이 지났고, 둘째 줄에서는 그 전에 앱 쪽 연결이 닫혔습니다.

첫 줄처럼 읽다가 시간이 다 됐다면 앱이 요청을 받은 시각과 응답을 쓰기 시작한 시각을 대조합니다. 실습에서 Nginx는 1초를 기다리고 504를 보냅니다. 앱이 3초 뒤에 200을 보내려고 해도 이미 늦었습니다.

여기서 1초는 Nginx가 다음 데이터를 읽을 때까지 기다리는 시간입니다. 앱이 그보다 짧은 간격으로 데이터를 계속 보내면 응답 전체를 받는 데 1초가 넘어도 됩니다.

같은 504라도 `while connecting to upstream`이라면 아직 앱과 연결을 맺는 중이었습니다. 이때 적용되는 설정은 `proxy_connect_timeout`입니다. 앱의 처리 시간을 재기 전에 [해당 주소와 포트로 접속할 수 있는지](/posts/refused-vs-timeout/)부터 확인합니다.

둘째 줄처럼 연결이 먼저 닫혔다면 기다리는 시간을 늘려도 답이 오지 않습니다. 오류 로그 원문에서 `upstream` 뒤에 적힌 주소로 해당 앱을 찾습니다. [배포 중에 502가 났다면](/posts/graceful-shutdown-502/) 그 앱이 요청을 받은 뒤 응답을 마치기 전에 종료됐는지 확인합니다.

실습이 끝나면 같은 PC의 작업 폴더에서 두 컨테이너를 내리고 작업 폴더를 지웁니다.

```bash
docker compose down
cd / && rm -r "$work"
```
