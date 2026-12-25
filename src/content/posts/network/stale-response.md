---
title: "원본 서버는 500인데 CDN은 왜 200을 보낼까"
description: "원본 서버에 장애가 났을 때 CDN이 옛 상품 설명을 얼마나 더 보여 줄 수 있는지 응답 헤더로 계산합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "CDN에 요청과 맞는 사본이 남아 있고 만료 후 재사용을 허용하면, 원본이 오류를 보내도 사용자는 저장된 200 응답을 받을 수 있습니다."
  - "`stale-while-revalidate`는 재검증 중에, `stale-if-error`는 500 같은 오류가 났을 때 사본을 쓸 수 있게 합니다."
  - "두 규칙의 허용 시간은 각각 만료 시점부터 세며, CloudFront에서는 캐시 정책의 최대 보관 시간도 넘을 수 없습니다."
tags: [CDN, CloudFront, Cache-Control, Age, stale-while-revalidate, stale-if-error]
needs: [http-revalidate]
next: [cache-stampede]
sources:
  - { t: "RFC 5861 3절과 4절, 만료된 응답을 쓸 수 있는 두 조건과 예시", u: "https://www.rfc-editor.org/rfc/rfc5861.html" }
  - { t: "RFC 9111 4절과 5절, 캐시 재사용 조건과 Age의 뜻", u: "https://www.rfc-editor.org/rfc/rfc9111.html" }
  - { t: "Amazon CloudFront, 만료된 응답과 캐시 정책의 시간 제한", u: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html" }
  - { t: "Amazon CloudFront, 원본이 4xx와 5xx를 돌려줄 때의 차이", u: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HTTPStatusCodes.html" }
  - { t: "curl 매뉴얼, 응답 헤더를 화면에 출력하는 방법", u: "https://curl.se/docs/manpage.html#-D" }
---

가방에 파우치를 끼워 주는 행사가 끝나서 상품 설명에서 ‘파우치 포함’을 뺐습니다. 곧이어 상품 설명을 보내는 원본 서버에 장애가 났습니다. 서버 기록에는 요청이 실패했다고 나오는데, 쇼핑몰을 처음 연 손님에게도 ‘파우치 포함’이 보입니다.

## 유효 시간은 600초인데 900초가 지났습니다

이 쇼핑몰은 사용자와 가까운 곳에 상품 설명을 저장해 두고 대신 보내 주는 CDN을 씁니다. 손님이 본 문구는 행사가 끝나기 전에 CDN이 받아 둔 응답에 들어 있습니다.

내 리눅스 PC에서 `curl`로 CDN이 보내는 응답을 확인합니다. 예시 주소는 직접 관리하는 쇼핑몰의 공개 상품 설명 주소로 바꿉니다. `-D -`는 응답 헤더를 화면에 찍고 `-o /dev/null`은 본문을 버립니다.

아래는 [RFC 5861 4.1절의 응답](https://www.rfc-editor.org/rfc/rfc5861.html#section-4.1)에 [3.1절의 재검증 규칙](https://www.rfc-editor.org/rfc/rfc5861.html#section-3.1)을 더한 [curl 출력 예시](https://curl.se/docs/manpage.html#-D)입니다.

```console
$ curl -sS --http1.1 -D - -o /dev/null https://example.com/products/bag
HTTP/1.1 200 OK
...
Cache-Control: max-age=600, stale-while-revalidate=30, stale-if-error=1200
Age: 900
...
```

첫 줄의 `200 OK`는 CDN이 손님에게 보낸 상태 코드입니다. 이 줄만 봐서는 원본 서버가 어떻게 답했는지 알 수 없습니다.

캐시 규칙을 적은 `Cache-Control`에서 `max-age=600`을 봅니다. 여기서는 CDN이 이 값을 그대로 써서 유효 시간이 600초입니다. 그 아래 [`Age`](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.1)는 원본이 응답을 만들거나 마지막으로 유효하다고 확인한 뒤 몇 초가 지났는지 캐시가 추정한 값입니다.

`Age`가 900이니 **만료된 지 `900 - 600 = 300`초가 지났습니다.** 이렇게 유효 시간이 지난 응답을 `stale`이라고 합니다. 만료된 응답도 캐시에 남아 있을 수 있습니다.

## 30초와 1,200초는 언제부터 셀까

원본 서버가 낮 12시 정각에 ‘파우치 포함’이라고 적힌 응답을 보냈다고 해 봅니다. 그 뒤로 CDN은 새 설명을 받지 못했고, 기존 설명이 맞다는 확인도 받지 못했습니다. 응답은 600초 뒤인 12시 10분에 만료됩니다.

`max-age` 뒤에 붙은 두 규칙은 저마다 다른 조건에서 만료된 응답을 쓸 수 있게 합니다. 둘 다 **12시 10분부터** 시간을 셉니다.

```spans
title: 상품 설명을 다시 쓸 수 있는 시간
desc: 원본이 응답을 만든 때가 0초입니다. 요청에 맞는 사본이 남아 있고 다른 캐시 규칙이 재사용을 막지 않는 경우입니다.
axis: { from: 0, to: 1800, step: 300, unit: 초 }
rows:
  - t: 유효 시간
    bars: [{ from: 0, to: 600, t: 600초, tone: green }]
  - t: 재검증 중
    bars: [{ from: 600, to: 630, t: 최대 30초, tone: blue }]
  - t: 원본이 500일 때
    bars: [{ from: 600, to: 1800, t: 최대 1,200초, tone: orange }]
foot: 아래 두 막대는 만료 후 각각의 조건에서 허용하는 시간입니다. 캐시가 그때까지 사본을 보관한다는 보장은 없습니다.
```

`stale-while-revalidate=30`은 만료 직후 30초 동안 적용됩니다. 그 안에 요청이 오면 CDN은 저장한 설명을 계속 써도 되는지 원본에 묻습니다. 이 [재검증](/posts/http-revalidate/)이 끝나기를 기다리지 않고 손님에게 사본을 보낼 수 있습니다.

`stale-if-error=1200`은 원본이 `500` 같은 오류를 보냈을 때 사본으로 답할 수 있게 합니다. 1,200초는 20분이므로 12시 30분까지입니다. 앞의 30초도 이 20분에 들어갑니다.

> [!WARNING]
> 응답에 [`must-revalidate`](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.2.4)가 있으면 만료 후에는 재검증에 성공해야 그 사본을 다시 쓸 수 있습니다. 원본에 연결할 수 없을 때도 마찬가지입니다.

## 손님이 원본의 답을 기다렸을까

만료 뒤 첫 손님이 12시 10분 15초에 가방을 찾으면 CDN은 원본의 답이 오기 전에 옛 설명을 보낼 수 있습니다. 이때는 원본이 정상이어도 손님에게 ‘파우치 포함’이 보일 수 있습니다.

```seq
title: 만료 뒤 첫 요청이 들어온 시각에 따라 달라지는 순서
desc: 앞의 두 규칙을 쓰는 CDN에 옛 설명이 남아 있습니다. 두 경우 모두 원본은 500을 보냅니다.
actors: [손님, CDN, 원본 서버]
msgs:
  - { gap: 12시 10분 15초 · 만료 후 15초 }
  - { from: 손님, to: CDN, t: 상품 설명 요청 }
  - { from: CDN, to: 원본 서버, t: 재검증 요청, tone: blue }
  - { from: CDN, to: 손님, t: 200 · 옛 설명, tone: green }
  - { from: 원본 서버, to: CDN, t: 500 · 오류, tone: red }
  - { gap: 12시 15분에야 첫 요청이 온 경우 · 만료 후 300초 }
  - { from: 손님, to: CDN, t: 상품 설명 요청 }
  - { from: CDN, to: 원본 서버, t: 재검증 요청, tone: blue }
  - { from: 원본 서버, to: CDN, t: 500 · 오류, tone: red }
  - { from: CDN, to: 손님, t: 200 · 옛 설명, tone: green }
```

그림 아래쪽은 앞에서 본 `Age: 900`에 해당합니다. 만료 직후 30초 동안 아무도 가방을 찾지 않아 재검증이 시작되지 않았습니다. 첫 손님이 왔다고 그때부터 30초를 새로 주지는 않습니다.

이번에는 CDN이 먼저 원본의 답을 기다립니다. 원본이 새 설명을 보내면 이 손님부터 새 설명을 봅니다. 그런데 원본이 `500`을 보냈습니다. 만료 후 300초밖에 지나지 않았으니 CDN은 `stale-if-error`에 따라 저장해 둔 `200` 응답을 보낼 수 있습니다.

## 원본이 404를 보내도 옛 설명이 보일까

12시 15분에 원본이 상품을 찾지 못했다는 `404`를 보냈다고 해 봅니다. 재검증 중에 바로 답할 수 있는 30초는 지났습니다. `404`는 `stale-if-error`의 대상도 아닙니다.

[RFC 5861 4절](https://www.rfc-editor.org/rfc/rfc5861.html#section-4)은 `500`, `502`, `503`, `504`가 나올 상황을 오류로 봅니다. AWS의 CDN인 [CloudFront](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html)는 원본에 연결할 수 없거나 원본이 500번대 오류를 보낼 때 `stale-if-error`를 적용합니다. 이 지시어가 없어도 엣지 캐시에 만료된 사본이 남아 있으면 [CloudFront는 원본의 500번대 응답 대신 그 사본을 보냅니다](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HTTPStatusCodes.html). 자주 찾지 않는 사본은 그 전에 캐시에서 지워질 수 있습니다. 이 예에서 CloudFront에 별도 오류 페이지를 설정하지 않았다면 [손님도 `404`를 받습니다](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HTTPStatusCodes.html).

## 장애 중에 옛 문구가 얼마나 더 보일까

원본이 `500`을 보낸 경우로 돌아가 봅니다. 응답이 만들어진 때부터 세면 유효 시간과 오류 때 허용한 시간을 합쳐 `600 + 1,200 = 1,800`초입니다.

이제 상품 설명 경로에 적용한 CloudFront 캐시 정책을 봅니다. 여기서는 최소 캐시 시간(`Minimum TTL`)이 0초이고 최대 캐시 시간(`Maximum TTL`)은 1,800초보다 깁니다. 최대 시간이 먼저 끝나면 헤더에 적힌 시간이 남아도 CloudFront는 그 사본을 쓸 수 없습니다.

앞의 `curl` 출력과 같은 시각의 원본 서버 기록을 맞춰 봅니다. `Age: 900`만으로는 원본이 어떤 오류를 보냈는지 알 수 없습니다. 원본 서버의 접근 로그에서 12시 15분에 `/products/bag` 요청에 답한 상태 코드가 `500`인지 확인합니다.

12시 15분에 처음 `500`이 찍혔어도 만료 후 이미 300초가 지났습니다. 남은 시간은 `1,200 - 300 = 900`초입니다. 원본이 계속 `500`을 보내고 사본이 남아 있다면 손님에게 ‘파우치 포함’이 최대 15분 더 보일 수 있습니다.

이 15분이 괜찮은지는 경로마다 다릅니다. 가격이나 재고처럼 틀리면 안 되는 문구가 있는 경로는 `stale-if-error`를 짧게 잡거나 빼고, 장애 때 오류가 보이는 쪽을 택합니다. 장애 중에 그 경로를 [무효화](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Invalidation.html)하면 엣지의 사본이 지워집니다. 다음 요청은 원본으로 가므로 원본이 계속 `500`을 보내면 옛 설명 대신 오류가 나갑니다.
