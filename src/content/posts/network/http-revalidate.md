---
title: "304 응답에는 본문이 없는데 글은 어디서 왔을까"
description: "같은 글을 다시 열 때 브라우저가 저장한 본문을 곧바로 쓰는 경우와 서버의 304 응답을 기다리는 경우를 비교합니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "브라우저가 저장한 문서의 버전(ETag)을 보내고 304를 받으면, 캐시에서 이번 요청에 맞는 그 버전의 본문을 꺼내 씁니다."
  - "304에는 본문이 없어도 요청을 보내고 답을 기다리는 시간은 듭니다."
  - "캐시에 요청과 맞는 문서가 있고 유효 시간이 남았다면, 재검증을 요구하는 규칙이 없는 한 서버에 묻지 않고 바로 쓸 수 있습니다."
tags: [HTTP 캐시, "304", ETag, If-None-Match, Cache-Control, 재검증]
needs: [url-to-page]
next: [cdn-version, stale-response]
sources:
  - { t: "MDN, HTTP 캐시의 ETag와 새로고침 예시", u: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching#etagif-none-match" }
  - { t: "RFC 9110 13.1.2절, If-None-Match 비교 방법", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.2" }
  - { t: "RFC 9110 15.4.5절, 304 응답에 담는 정보", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.5" }
  - { t: "RFC 9111 4절, 저장한 응답의 재사용과 갱신", u: "https://www.rfc-editor.org/rfc/rfc9111.html#section-4" }
  - { t: "Chrome 개발자 도구, 네트워크 기록과 헤더 확인", u: "https://developer.chrome.com/docs/devtools/network/reference" }
---

공지 사항을 읽다가 새로고침을 누릅니다. 제목도 본문도 아까와 똑같이 뜹니다. 브라우저의 네트워크 기록을 보면 공지 문서의 `Status` 칸에 `304`가 보입니다. 그런데 이번에는 서버가 본문을 한 글자도 보내지 않았습니다.

## 처음 받은 응답에 단서가 있습니다

공지의 제목과 본문이 HTML 문서 하나에 들어 있다고 해 봅니다. 브라우저가 이 문서를 처음 받았을 때 서버의 답은 어땠을까요? 아래는 [MDN의 HTTP 캐시 예시](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching#etagif-none-match)에서 첫 응답을 줄인 겁니다.

```http
HTTP/1.1 200 OK
...
ETag: "33a64df5"
Cache-Control: max-age=3600

<!doctype html>
...
```

첫 줄의 `200 OK`는 요청이 성공했다는 뜻입니다. 빈 줄 아래가 공지 내용이 든 본문입니다. 그 위에 `이름: 값`으로 적힌 줄을 헤더라고 합니다.

`ETag`는 서버가 문서의 버전을 구별하려고 붙인 값입니다. 브라우저가 응답을 보관했다가 다시 꺼내 쓰는 곳을 HTTP 캐시라고 합니다. 여기서는 브라우저가 캐시에 **본문과 함께 `ETag`도 저장했습니다.**

## 본문을 다시 받기 전에 버전을 비교합니다

새로고침을 누르면 브라우저는 저장한 문서를 그대로 써도 될지 서버에 물어볼 수 있습니다. 이 과정을 **재검증**이라고 합니다. 아래는 같은 MDN 예시에 나온 재검증 요청입니다.

```http
GET /index.html HTTP/1.1
Host: example.com
Accept: text/html
If-None-Match: "33a64df5"
```

맨 아래 `If-None-Match`에 처음 받은 `ETag` 값이 그대로 들어갔습니다. 이 `GET` 요청은 “지금 공지의 버전이 내가 가진 것과 다르면 본문을 보내 주세요”라는 뜻입니다.

그사이 공지에 한 줄을 덧붙여서 `ETag`가 달라졌다면 서버는 `200 OK`와 함께 새 본문을 보냅니다. 공지가 그대로라서 값이 같으면 서버는 `304 Not Modified`로 답합니다.

## 304를 받으면 캐시에서 무엇이 바뀔까

공지 내용은 그대로 두고 서버가 캐시 규칙만 바꾼 경우를 보겠습니다. 아래는 [RFC 9110의 304 응답 형식](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.5)에 맞춰 필요한 헤더만 남긴 예시입니다.

```http
HTTP/1.1 304 Not Modified
...
ETag: "33a64df5"
Cache-Control: no-cache
```

304 응답은 헤더 뒤에 본문이 없습니다. 브라우저는 같은 주소에서 `GET`으로 받아 둔 응답을 캐시에서 찾습니다. 저장한 응답에 `Vary`가 있으면 [그 값이 가리키는 요청 헤더](/posts/http-compression/)도 비교합니다.

이 예에서는 그중 `ETag`가 304에 적힌 `"33a64df5"`와 같은 응답을 고릅니다. 일치하는 응답이 없으면 이 304로 다른 문서를 갱신할 수 없습니다.

브라우저는 [골라낸 응답의 헤더를 갱신합니다](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.3.4). 응답을 만든 시각인 `Date`가 새로 왔다면 그 시각을 기록합니다. 캐시 규칙을 정하는 `Cache-Control`은 `max-age=3600`에서 `no-cache`로 바뀝니다. **화면을 그릴 때는 처음에 200으로 받은 HTML을 그대로 씁니다.**

## 같은 본문을 써도 기다리는 시간이 다릅니다

새로고침을 누르기 전에 공지 링크를 한 번 더 열었다고 해 봅니다. 처음 받은 `max-age=3600`은 응답의 유효 시간이 3,600초라는 뜻입니다. 응답을 만든 지 한 시간이 안 됐고 요청도 재검증을 요구하지 않으면 캐시에서 곧바로 읽을 수 있습니다.

그런데 새로고침을 누르면 유효 시간이 남아 있어도 브라우저가 재검증을 요청할 수 있습니다. [MDN의 새로고침 예시](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching#reload)를 보면 브라우저가 요청에 `Cache-Control: max-age=0`을 넣어 보냅니다. 서버가 앞에서 본 304 응답을 보내면 다음 요청부터는 `no-cache`가 적용됩니다.

`no-cache`라는 이름만 보면 캐시에 저장하지 말라는 뜻 같지만 본문은 보관해도 됩니다. 다만 다음 요청에 그 본문을 쓰려면 먼저 서버에 확인을 받아야 합니다.

```seq
title: 새로고침 전후에 같은 공지 링크를 열면
actors: [브라우저, HTTP 캐시, 서버]
msgs:
  - { gap: max-age=3600 · 아직 한 시간이 지나지 않음 }
  - { from: 브라우저, to: HTTP 캐시, t: 공지 열기 }
  - { from: HTTP 캐시, to: 브라우저, t: 저장한 HTML, tone: green }
  - { gap: 새로고침으로 재검증 }
  - { from: 브라우저, to: HTTP 캐시, t: 새로고침 }
  - { from: HTTP 캐시, to: 서버, t: GET, d: 'If-None-Match: "33a64df5"' }
  - { note: 현재 ETag와 일치, at: 서버 }
  - { from: 서버, to: HTTP 캐시, t: 304, d: "Cache-Control: no-cache", tone: blue }
  - { from: HTTP 캐시, to: 브라우저, t: 저장한 HTML, tone: green }
  - { gap: no-cache 적용 후 }
  - { from: 브라우저, to: HTTP 캐시, t: 공지 열기 }
  - { from: HTTP 캐시, to: 서버, t: GET, d: 'If-None-Match: "33a64df5"' }
  - { note: 현재 ETag와 일치, at: 서버 }
  - { from: 서버, to: HTTP 캐시, t: 304, d: 본문 없음, tone: blue }
  - { from: HTTP 캐시, to: 브라우저, t: 저장한 HTML, tone: green }
foot: 브라우저 안의 HTTP 캐시를 따로 그렸습니다. 요청에 맞는 문서가 캐시에 남아 있고 링크를 누르면 저장된 캐시 규칙에 따라 재검증 여부를 정하는 예입니다.
```

그림에서 맨 위와 맨 아래의 ‘공지 열기’를 비교해 봅니다. 같은 링크를 눌렀는데 아래쪽에만 서버까지 오가는 화살표가 있습니다. 본문을 다시 내려받지 않아도 그만큼 기다려야 합니다.

## 새로고침 전후의 기록을 나란히 봅니다

내 PC의 크롬 개발자 도구에서 `Network` 탭을 엽니다. `Preserve log`를 켜서 새로고침 전 기록을 남깁니다. 캐시를 끄는 `Disable cache`는 체크를 풉니다.

페이지를 엽니다. 목록에서 서버가 `200 OK`로 보낸 HTML 문서를 선택합니다. `Headers` 탭의 `Response Headers`에서 `ETag`를 찾습니다. 이 값이 있으면 브라우저의 새로고침 버튼을 누릅니다.

같은 주소에 304가 찍혔다면 그 줄을 누릅니다. 이번에는 `Request Headers`의 `If-None-Match`를 봅니다. 여기에 앞서 본 `ETag`가 있으면 브라우저가 어느 버전을 확인했는지 알 수 있습니다.

이 요청의 `Timing` 탭에서 [`Waiting for server response`](/posts/url-to-page/)를 봅니다. 본문을 한 글자도 받지 않은 이번 요청에도 서버의 첫 응답을 기다린 시간이 남습니다.
