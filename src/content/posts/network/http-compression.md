---
title: "703바이트를 받았는데 왜 파일은 4,576바이트일까"
description: "curl로 같은 상품 목록을 두 번 받아 보고, 서버가 언제 응답을 압축하고 캐시는 어떤 응답을 골라야 하는지 살펴봅니다."
category: network
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "브라우저는 `Accept-Encoding`에 풀 수 있는 방식을, 서버는 `Content-Encoding`에 쓴 방식을 적습니다."
  - "`curl --compressed`는 압축을 풀어 저장하므로 파일이 `Content-Length`보다 클 수 있습니다."
  - "같은 주소에서 요청에 따라 압축 방식을 바꾼다면 캐시가 응답을 구분하도록 `Vary: Accept-Encoding`을 보냅니다."
tags: [HTTP 압축, gzip, Brotli, zstd, curl, nginx]
needs: [compression-tradeoff, url-to-page]
next: [l4-l7]
sources:
  - { t: "RFC 9110, HTTP 압축 방식 협상", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.3" }
  - { t: "curl 매뉴얼, --compressed", u: "https://curl.se/docs/manpage.html#--compressed" }
  - { t: "MDN, Content-Encoding의 브라우저별 지원 버전", u: "https://github.com/mdn/browser-compat-data/blob/main/http/headers/Content-Encoding.json" }
  - { t: "nginx 공식 문서, gzip 모듈", u: "https://nginx.org/en/docs/http/ngx_http_gzip_module.html" }
  - { t: "BREACH 연구진이 설명한 원리와 방어 방법", u: "https://breachattack.com/" }
---

상품 목록을 내려받았습니다. 서버는 703바이트를 보냈다고 하는데 저장한 파일은 4,576바이트입니다. 같은 목록인데 어느 쪽이 맞을까요?

## 내려받은 파일의 크기를 재 봅니다

시험용 서버에 상품 100개를 담은 JSON을 준비했습니다. 주소는 예시입니다. `-D -`로 응답 헤더를 화면에 찍고, 본문은 파일에 저장합니다.

```console
$ curl -q -sS -D - -o auto.json --compressed http://example.com/items
HTTP/1.1 200 OK
Content-Type: application/json
Vary: Accept-Encoding
Content-Encoding: gzip
Content-Length: 703

$ wc -c auto.json
4576 auto.json
```

마지막 두 헤더를 같이 봅니다. `Content-Encoding: gzip`은 서버가 본문을 gzip으로 압축했다는 뜻입니다. 그 아래 `Content-Length`는 **압축한 본문**의 크기입니다. 헤더는 여기에 들어가지 않습니다.

그런데 `--compressed`를 붙이면 curl이 압축된 응답을 요청하고, 받으면서 압축을 풉니다. 화면에 찍은 헤더는 그대로 둡니다. 그래서 파일의 바이트 수를 세는 `wc -c`에는 압축을 푼 크기가 나옵니다.

이번에는 `-H`로 요청 헤더를 직접 적습니다. `identity`는 압축하지 않은 본문을 달라는 뜻입니다.

```console
$ curl -q -sS -D - -o plain.json -H 'Accept-Encoding: identity' http://example.com/items
HTTP/1.1 200 OK
Content-Type: application/json
Vary: Accept-Encoding
Content-Length: 4576

$ cmp auto.json plain.json
```

이번에는 `Content-Encoding`이 없고 길이가 4,576바이트입니다. 두 파일을 바이트 단위로 비교하는 `cmp`도 아무 차이를 찾지 못했습니다.

## 압축 방식은 누가 고를까

서버는 브라우저가 gzip을 풀 수 있는지 어떻게 알까요? 브라우저는 요청을 보낼 때 `Accept-Encoding`에 자기가 풀 수 있는 방식을 적습니다. 가령 `Accept-Encoding: gzip, br, zstd`라면 셋 다 괜찮다는 뜻입니다. `br`은 Brotli, `zstd`는 Zstandard의 줄임말입니다.

이 목록을 보고 서버가 방식을 고릅니다. gzip을 골랐다면 앞에서 본 대로 `Content-Encoding: gzip`을 보냅니다. 이 요청에는 압축하지 않은 본문으로 답해도 됩니다.

요즘 Chrome, Edge, Firefox, Safari는 모두 gzip과 Brotli를 지원합니다. HTTPS로 접속해도 브라우저 버전에 따라 zstd가 목록에 없을 수 있습니다.

| 브라우저 | zstd로 압축한 응답을 지원하는 버전 |
| --- | --- |
| Chrome, Edge(데스크톱) | 123부터 |
| Firefox(데스크톱) | 126부터 |
| Safari | iOS, iPadOS, macOS 26.3에서 Safari 26.3부터 |

특히 Mac에서는 [Safari 버전과 macOS 버전](https://developer.apple.com/documentation/safari-release-notes/safari-26_3-release-notes)을 함께 봅니다. macOS가 26.3보다 오래됐다면 Safari만 26.3으로 올려도 zstd를 풀 수 없습니다.

## 캐시가 먼저 답하면 어떻게 될까

[브라우저가 파일을 저장해 두듯이](/posts/url-to-page/) 서버 앞의 캐시도 응답을 저장해 둡니다. 여기서는 누구나 같은 상품 목록을 봅니다. 그런데 두 브라우저가 풀 수 있는 압축 방식이 다르면 어떻게 될까요?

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

브라우저 B는 gzip만 풀 수 있는데 A가 받은 zstd 응답을 받았습니다. B의 요청이 서버까지 가지도 않았으니 서버가 gzip을 고를 기회도 없습니다.

앞에서 curl로 받은 두 응답을 다시 봅니다. 압축하지 않은 응답에도 `Vary: Accept-Encoding`이 붙어 있습니다. `Vary`는 [캐시가 저장한 응답을 다시 쓸 때 비교할 요청 헤더](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.1)를 알려 줍니다. 두 브라우저의 `Accept-Encoding` 값이 다르니 캐시는 A의 응답을 그대로 B에게 줄 수 없습니다.

## nginx에서는 언제 압축할까

상품 목록처럼 내용이 자주 바뀌면 nginx가 요청을 받을 때마다 응답을 압축할 수 있습니다. `gzip on;`으로 압축을 켭니다. JSON도 압축하려면 `gzip_types`에 `application/json`을 넣습니다. `gzip_vary on;`도 함께 설정하면 nginx가 `Vary: Accept-Encoding`을 붙입니다. 응답을 보내면서 압축할 때는 최종 본문 길이를 미리 알 수 없습니다. 그래서 nginx는 `Content-Length` 대신 `Transfer-Encoding: chunked` 헤더를 붙입니다. 본문은 여러 조각으로 나눠 보냅니다.

짧은 응답은 압축하면 오히려 더 커지기도 합니다. 두 글자짜리 응답을 gzip으로 압축해 봅니다. `-n`은 원래 파일 이름과 수정 시각을 저장하지 않는 옵션입니다.

```console
$ printf 'OK' | gzip -n | wc -c
22
```

원래 2바이트였는데 gzip 파일의 앞뒤에 붙는 정보까지 합쳐 22바이트가 됐습니다. nginx의 `gzip_min_length`는 압축할 본문의 최소 크기입니다. 기본값은 20바이트입니다. 다만 nginx는 압축 전 `Content-Length`만 보고 판단합니다. 애플리케이션이 이 헤더를 보내지 않으면 짧은 응답도 이 기준으로 걸러낼 수 없습니다.

JPEG 사진이나 이미 압축한 동영상, ZIP 파일은 대개 다시 압축해도 별로 줄지 않습니다. 이런 파일은 압축 대상에서 뺍니다.

배포할 때만 바뀌는 자바스크립트 파일은 어떨까요? `app.js` 옆에 미리 압축한 `app.js.gz`를 둡니다. nginx에 [gzip_static 모듈](https://nginx.org/en/docs/http/ngx_http_gzip_static_module.html)이 있다면 `gzip_static on;`으로 켭니다. 브라우저가 `app.js`를 요청할 때 gzip을 받을 수 있으면 nginx가 `app.js.gz`를 보냅니다. 요청이 올 때마다 같은 파일을 압축할 일이 없어집니다.

> [!WARNING]
> 검색 결과에 검색어와 로그인한 사용자만 알아야 할 비밀값이 함께 들어간다고 해 봅니다. 검색어 일부가 비밀값과 일치하면 같은 문자열이 반복됩니다. 그러면 압축한 본문이 조금 더 짧아질 수 있습니다. 공격자가 검색어를 바꿔 가며 응답 길이를 관찰할 수 있다면 HTTPS로 내용을 가려도 비밀값을 짐작할 수 있습니다. 이 원리를 이용하는 공격이 BREACH입니다. 비밀값과 외부 입력을 서로 다른 응답에 담거나 해당 응답의 압축을 끕니다.
