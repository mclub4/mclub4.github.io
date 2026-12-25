---
title: "703바이트를 받았는데 왜 파일은 4,576바이트일까"
description: "curl로 같은 상품 목록을 두 번 받아 보고, 서버가 언제 응답을 압축하고 캐시는 어떤 응답을 골라야 하는지 살펴봅니다."
category: network
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "이 응답의 `Content-Length`는 gzip으로 압축한 본문 크기인 703바이트입니다."
  - "`curl --compressed`는 압축을 풀어 저장하므로 파일은 원래 크기인 4,576바이트가 됩니다."
  - "같은 주소에서 `Accept-Encoding`에 따라 응답을 고르면 압축하지 않은 응답에도 `Vary: Accept-Encoding`을 붙입니다."
tags: [HTTP 압축, gzip, Brotli, zstd, curl, nginx]
needs: [compression-tradeoff, url-to-page]
next: [l4-l7, http-revalidate]
sources:
  - { t: "RFC 9110, HTTP 압축 방식 협상", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.3" }
  - { t: "curl 매뉴얼, --compressed", u: "https://curl.se/docs/manpage.html#--compressed" }
  - { t: "RFC 9113, HTTP/2의 메시지 구성", u: "https://www.rfc-editor.org/rfc/rfc9113.html#section-8.1" }
  - { t: "RFC 9114, HTTP/3의 메시지 구성", u: "https://www.rfc-editor.org/rfc/rfc9114.html#section-4.1" }
  - { t: "nginx 공식 문서, gzip 모듈", u: "https://nginx.org/en/docs/http/ngx_http_gzip_module.html" }
---

상품 목록을 내려받았습니다. 서버가 보낸 본문은 703바이트인데 저장한 파일은 4,576바이트입니다. 같은 목록인데 어느 쪽이 맞을까요?

## 내려받은 파일의 크기를 재 봅니다

먼저 상품 100개를 담은 JSON 파일을 만들고 gzip으로 압축합니다. `-n`은 원래 파일 이름과 수정 시각을 저장하지 않는 옵션입니다. Python 3과 gzip이 있는 내 리눅스 PC에서 실행합니다.

```bash
work=$(mktemp -d /tmp/items.XXXXXXXX) && cd "$work" &&
python3 - <<'PY'
import json
items = [dict(id=i, name=f"item-{i}", price=i * 100) for i in range(1, 101)]
with open("items.json", "x") as f:
    json.dump(items, f)
PY
gzip -9n -c items.json > items.json.gz
```

내 PC의 같은 작업 폴더에서 `wc -c`로 두 파일의 바이트 수를 셉니다.

```console
$ wc -c items.json.gz items.json
 703 items.json.gz
4576 items.json
5279 total
```

gzip 1.12로 압축하니 4,576바이트가 703바이트로 줄었습니다. 시험 서버는 **이미 압축을 마친 파일**과 원본 중 하나를 고릅니다. 그래서 응답을 보내기 전에 본문 길이를 알 수 있습니다.

시험 서버는 요청의 `Accept-Encoding` 목록에 `gzip`이 있으면 압축한 파일을 보냅니다. 아래 두 요청만 처리하고 종료합니다. 내 PC의 같은 터미널에서 서버를 백그라운드로 띄웁니다.

```bash
python3 - <<'PY' &
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        enc = self.headers.get("Accept-Encoding", "")
        use_gzip = "gzip" in [s.strip() for s in enc.split(",")]
        body = Path("items.json.gz" if use_gzip else "items.json").read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Vary", "Accept-Encoding")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

with HTTPServer(("127.0.0.1", 8000), Handler) as server:
    print("ready", flush=True)
    server.handle_request()
    server.handle_request()
PY
```

8000번 포트를 이미 다른 프로그램이 쓰고 있으면 서버가 `Address already in use` 오류를 내고 끝납니다. 이때는 코드와 아래 `url`의 8000을 빈 포트 번호로 바꿉니다.

gzip을 지원하는 curl로 상품 목록을 받습니다. `-D -`로 응답 헤더를 화면에 찍고, `-o`로 본문을 파일에 저장합니다. `ready`가 뜨면 내 PC의 같은 터미널에서 실행합니다.

```bash
url=http://127.0.0.1:8000/items
curl -q -sS --noproxy '*' -D - -o auto.json --compressed "$url"
wc -c auto.json
```

아래는 앞의 시험 서버 코드가 두 요청에 돌려준 응답 헤더입니다. 첫 요청에는 `Accept-Encoding: gzip`을 넣었습니다.

```http
HTTP/1.1 200 OK
...
Content-Type: application/json
Vary: Accept-Encoding
Content-Encoding: gzip
Content-Length: 703
```

마지막 두 헤더를 같이 봅니다. `Content-Encoding: gzip`은 서버가 본문을 gzip으로 압축했다는 뜻입니다. 그 아래 `Content-Length`는 **압축한 본문**의 크기입니다. 헤더는 여기에 들어가지 않습니다.

`--compressed`를 붙이면 curl이 압축된 응답을 요청하고, 받으면서 압축을 풉니다. 화면에 찍은 헤더는 그대로 둡니다. 그래서 `wc -c auto.json`으로 잰 파일 크기는 원본과 같은 4,576바이트입니다.

이번에는 `-H`로 요청 헤더를 직접 적습니다. `identity`는 압축하지 않은 본문을 달라는 뜻입니다. 내 PC의 같은 터미널에서 다시 받아 `cmp`로 두 파일을 비교합니다.

```bash
curl -q -sS --noproxy '*' -D - -o plain.json -H 'Accept-Encoding: identity' "$url"
cmp auto.json plain.json && echo '내용이 같습니다.'
```

시험 서버 코드에 `Accept-Encoding: identity`를 넣어 얻은 응답 헤더입니다.

```http
HTTP/1.1 200 OK
...
Content-Type: application/json
Vary: Accept-Encoding
Content-Length: 4576
```

이번에는 `Content-Encoding`이 없고 길이가 4,576바이트입니다. `내용이 같습니다.`가 찍히면 압축을 푼 파일과 원본이 바이트 단위로 일치합니다. 두 요청을 처리한 시험 서버는 스스로 끝납니다. 실습을 마치면 같은 터미널에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 압축 방식은 누가 고를까

서버가 요청의 `Accept-Encoding`을 보고 고릅니다. 가령 브라우저가 `Accept-Encoding: gzip, br, zstd`를 보냈다면 셋 다 풀 수 있다는 뜻입니다. `br`은 Brotli, `zstd`는 Zstandard의 줄임말입니다.

gzip을 골랐다면 앞에서 본 대로 `Content-Encoding: gzip`을 보냅니다. 이 요청에는 압축하지 않은 본문으로 답해도 됩니다.

내 PC에서 평소 쓰는 웹 페이지의 압축 방식도 확인할 수 있습니다. Chrome 개발자 도구에서 `Network` 탭을 엽니다. 캐시에서 읽은 항목에는 실제로 보낸 요청 헤더가 나오지 않을 수 있습니다. 그래서 `Disable cache`를 선택해 캐시를 끄고 페이지를 새로 고칩니다. 상태 코드가 200인 요청을 골라 [`Headers` 탭](https://developer.chrome.com/docs/devtools/network/reference/)에서 `Request Headers`의 `Accept-Encoding`과 `Response Headers`의 `Content-Encoding`을 비교합니다. 요청에 여러 방식이 있어도 응답이 `br`이면 서버가 Brotli를 고른 것입니다.

## 캐시가 먼저 답하면 어떻게 될까

[브라우저가 파일을 저장해 두듯이](/posts/url-to-page/) 서버 앞의 캐시도 응답을 저장해 둡니다. 누구나 같은 상품 목록을 보더라도 브라우저마다 풀 수 있는 압축 방식은 다를 수 있습니다.

```seq
title: 캐시가 주소만 보고 저장한 응답을 꺼내면
actors: [브라우저 A, 캐시, 서버, 브라우저 B]
msgs:
  - { from: 브라우저 A, to: 캐시, t: /items, d: "gzip, zstd" }
  - { from: 캐시, to: 서버, t: /items, d: "gzip, zstd" }
  - { from: 서버, to: 캐시, t: zstd, d: Vary 없음 }
  - { from: 캐시, to: 브라우저 A, t: zstd, tone: green }
  - { from: 브라우저 B, to: 캐시, t: /items, d: gzip만 지원 }
  - { from: 캐시, to: 브라우저 B, t: zstd, tone: red }
  - { note: 압축을 풀 수 없음, at: 브라우저 B, tone: red }
```

캐시는 A에게 보낸 zstd 응답을 B에게도 보냈습니다. B의 요청이 서버까지 가지 않았으니 서버가 gzip을 고를 기회도 없습니다.

시험 서버의 두 응답을 다시 봅니다. 압축하지 않은 응답에도 `Vary: Accept-Encoding`이 붙어 있습니다. `Vary`는 [캐시가 저장한 응답을 다시 쓸 때 비교할 요청 헤더](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.1)를 알려 줍니다. 그림에서 A의 응답에 이 헤더를 붙이면 캐시는 두 요청의 `Accept-Encoding`을 비교합니다. 값이 다르니 서버에 다시 확인하지 않고는 A의 응답을 B에게 줄 수 없습니다.

## nginx에서는 언제 압축할까

상품 목록처럼 자주 바뀌는 JSON은 nginx가 요청을 받을 때 압축할 수 있습니다. 배포할 때만 바뀌는 자바스크립트는 미리 압축해 `app.js` 옆에 `app.js.gz`를 둡니다. nginx에 [gzip_static 모듈](https://nginx.org/en/docs/http/ngx_http_gzip_static_module.html)이 있다면 `gzip_static on;`으로 켭니다. 브라우저가 `app.js`를 요청할 때 gzip을 받을 수 있으면 nginx가 `app.js.gz`를 보낼 수 있습니다.

상품 목록을 보내는 서버에서 바꾸기 전 설정 파일(여기서는 `/etc/nginx/conf.d/shop.conf`)을 빈 작업 폴더에 저장합니다.

```bash
work=$(mktemp -d) && sudo cat /etc/nginx/conf.d/shop.conf > "$work/shop.conf"
```

같은 파일의 기존 `location /items` 블록에 세 줄을 넣습니다. [`gzip on;`](https://nginx.org/en/docs/http/ngx_http_gzip_module.html)은 압축을 켜고, `gzip_types`는 JSON을 대상에 넣고, `gzip_vary on;`은 `Vary: Accept-Encoding`을 붙입니다.

```nginx
location /items {
    # proxy_pass 같은 기존 줄은 그대로 둡니다
    gzip on;
    gzip_types application/json;
    gzip_vary on;
}
```

같은 서버에서 문법 검사를 통과했을 때만 설정을 다시 읽고, 내 PC에서 응답 헤더를 봅니다.

```bash
sudo nginx -t && sudo nginx -s reload
curl -q -sS -D - -o /dev/null --compressed https://example.com/items
```

응답 헤더에 `Content-Encoding: gzip`과 `Vary: Accept-Encoding`이 있으면 적용된 것입니다. 되돌릴 때는 `sudo cp "$work/shop.conf" /etc/nginx/conf.d/`로 저장한 파일을 돌려놓고 같은 `nginx -t`와 `reload`를 실행합니다. 끝나면 `rm -r -- "$work"`로 지웁니다.

앞의 시험 서버와 달리 nginx가 JSON을 보내면서 압축할 때는 최종 길이를 미리 알 수 없습니다. 그래서 원본의 [`Content-Length`를 뺍니다](https://github.com/nginx/nginx/blob/release-1.30.9/src/http/modules/ngx_http_gzip_filter_module.c#L291).

HTTP/1.1에서는 이때 기본으로 [`Transfer-Encoding: chunked`](https://nginx.org/en/docs/http/ngx_http_core_module.html#chunked_transfer_encoding)를 붙여 본문을 조각마다 크기를 적어 보냅니다. HTTP/2와 HTTP/3은 `chunked` 대신 `DATA` 프레임으로 보냅니다.

짧은 응답은 압축하면 오히려 더 커지기도 합니다. 내 PC에서 두 글자짜리 응답을 gzip으로 압축해 봅니다.

```console
$ printf 'OK' | gzip -n | wc -c
22
```

원래 2바이트였는데 gzip 파일의 앞뒤에 붙는 정보까지 합쳐 22바이트가 됐습니다. nginx의 `gzip_min_length`는 압축할 본문의 최소 크기입니다. 기본값은 20바이트입니다. 다만 nginx는 압축 전 `Content-Length`만 보고 판단합니다. 애플리케이션이 이 헤더를 보내지 않으면 짧은 응답도 이 기준으로 걸러낼 수 없습니다.

JPEG 사진, 동영상, ZIP 파일은 이미 압축돼 있어 대개 별로 줄지 않으니 대상에서 뺍니다.

> [!WARNING]
> 검색 결과에 검색어와 로그인한 사용자만 알아야 할 비밀값이 함께 들어간다고 해 봅니다. 검색어 일부가 비밀값과 일치하면 같은 문자열이 반복됩니다. 그러면 압축한 본문이 조금 더 짧아질 수 있습니다. 공격자가 검색어를 바꿔 가며 응답 길이를 관찰할 수 있다면 HTTPS로 내용을 가려도 비밀값을 짐작할 수 있습니다. 이 원리를 이용하는 공격이 [BREACH](https://breachattack.com/)입니다. 비밀값과 외부 입력을 서로 다른 응답에 담거나 해당 응답의 압축을 끕니다.
