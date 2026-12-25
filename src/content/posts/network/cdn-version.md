---
title: "CDN 캐시를 지웠는데 왜 버튼만 그대로일까"
description: "새 HTML과 옛 자바스크립트가 한 화면에 섞인 이유를 브라우저에서 확인하고, 파일 이름과 배포 순서를 바꿉니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "CloudFront 캐시를 비워도 브라우저는 주소가 같고 재검증이 필요 없으면 자기 캐시에서 옛 자바스크립트를 꺼내 실행할 수 있습니다."
  - "자바스크립트가 바뀌면 새 이름으로 먼저 올리고, 그 주소를 가리키도록 HTML을 바꿉니다."
  - "이전 HTML이나 열어 둔 탭에서 옛 파일을 요청할 수 있거나 이전 버전으로 되돌릴 일이 있으면 그 파일을 남겨 둡니다."
tags: [CDN, CloudFront, 브라우저 캐시, 캐시 무효화, 파일 버전 관리]
needs: [http-revalidate, deploy-strategies]
next: [stale-response]
sources:
  - { t: "Amazon CloudFront, 캐시 무효화가 미치는 범위", u: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Invalidation.html" }
  - { t: "Amazon CloudFront, 파일 이름에 버전을 넣는 방법", u: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/UpdatingExistingObjects.html" }
  - { t: "RFC 9111 4절, 저장한 응답을 다시 쓰는 조건", u: "https://www.rfc-editor.org/rfc/rfc9111.html#section-4" }
  - { t: "MDN, transferSize로 브라우저 캐시 사용 여부 확인하기", u: "https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/transferSize#checking_if_a_cache_was_hit" }
  - { t: "Cloudflare, 배포 전부터 열려 있던 페이지와 롤백에 필요한 파일", u: "https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/#older-pages-and-rollbacks" }
---

공연이 매진돼 예매 페이지를 대기 신청 페이지로 바꿨습니다. 처음 온 사람에게는 ‘대기 신청하기’ 버튼이 보입니다. 아까 예매 페이지를 봤던 사람이 같은 링크를 다시 누릅니다. 제목은 ‘대기 신청’으로 바뀌었는데 버튼에는 여전히 ‘예매하기’라고 적혀 있습니다.

## 버튼에 적힌 글자는 어디서 왔을까

제목은 HTML에 들어 있습니다. 빈 버튼에 글자를 채우는 일은 자바스크립트가 맡습니다. 새 HTML에서 그 부분만 떼어 보면 이렇습니다.

```html
<h1>대기 신청</h1>
<button></button>
<script src="/app.js"></script>
```

`src`는 브라우저가 읽어 올 자바스크립트 파일의 주소입니다. 예매를 받을 때도 주소는 `/app.js`였습니다. 이 파일에서 버튼 문구를 바꾼 줄은 다음과 같습니다.

```js
document.querySelector('button').textContent = '대기 신청하기'
```

브라우저가 `/app.js`를 다시 받았는지 확인해 봅니다. 여기서는 HTML과 스크립트의 프로토콜, 호스트 이름, 포트가 같습니다. 이 세 가지가 같으면 출처(origin)가 같다고 합니다. 브라우저의 요청을 가로채 대신 응답하는 서비스 워커도 쓰지 않습니다.

‘예매하기’가 보이는 PC에서 **새로고침을 누르기 전에** 크롬 개발자 도구를 엽니다. `Console` 탭에서 다음 코드를 실행해 [스크립트를 불러온 기록](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/initiatorType#filtering_resources)을 읽습니다.

```js
for (const file of performance.getEntriesByType('resource')) {
  if (file.initiatorType !== 'script') continue
  const cached = file.transferSize === 0 && file.decodedBodySize > 0
  console.log(file.name, cached)
}
```

아래는 [MDN의 캐시 확인 방법](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/transferSize#checking_if_a_cache_was_hit)에 따라 파일 주소와 캐시 사용 여부를 표시한 예입니다.

```text
https://example.com/app.js true
```

맨 끝의 `true`는 두 조건이 모두 맞았다는 뜻입니다. 네트워크로 받은 양(`transferSize`)은 0바이트입니다. 그런데 브라우저가 읽은 본문 크기(`decodedBodySize`)는 0보다 큽니다. 브라우저가 서버에 묻지 않고 자기 캐시에서 파일을 꺼냈습니다.

HTML과 스크립트의 출처가 다르면 응답 헤더도 확인해야 합니다. `Timing-Allow-Origin`은 브라우저가 측정값을 공개해도 되는지 알려 주는 헤더입니다. 이 헤더가 없으면 브라우저는 스크립트를 새로 받아도 전송량을 0으로 표시합니다. 이때는 전송량만으로 캐시에서 읽었는지 알 수 없습니다.

## CloudFront에서 지운 파일이 브라우저에 남습니다

CDN은 사용자와 가까운 서버에 파일 사본을 두고 요청이 오면 대신 보내 줍니다. 이 사이트는 AWS의 CDN인 CloudFront를 씁니다. 파일을 배포하는 곳을 원본 서버라고 합니다.

원본 서버에서 HTML과 `/app.js`를 바꿨습니다. 그런 다음 CloudFront에 두 파일의 사본을 지워 달라고 요청했습니다. 이 작업을 **무효화**라고 합니다. 무효화가 끝난 뒤 CloudFront에 해당 파일 요청이 오면 원본 서버에서 파일을 다시 가져옵니다.

```seq
title: 무효화 뒤에도 자바스크립트 요청은 브라우저 안에서 끝납니다
desc: 브라우저가 새 HTML을 받고, 이전에 저장한 /app.js는 재검증 없이 쓸 수 있는 경우입니다.
actors: [브라우저, 브라우저 캐시, CDN 캐시, 원본 서버]
msgs:
  - { gap: 배포 전 }
  - { note: 옛 app.js 보관, at: 브라우저 캐시, tone: orange }
  - { note: 옛 HTML과 app.js 보관, at: CDN 캐시, tone: orange }
  - { gap: 새 파일 배포와 CloudFront 무효화 완료 }
  - { note: 옛 app.js 그대로, at: 브라우저 캐시, tone: orange }
  - { note: 두 파일 모두 없음, at: CDN 캐시 }
  - { from: 브라우저, to: CDN 캐시, t: HTML 요청 }
  - { from: CDN 캐시, to: 원본 서버, t: HTML 요청 }
  - { from: 원본 서버, to: CDN 캐시, t: 새 HTML, tone: green }
  - { from: CDN 캐시, to: 브라우저, t: 새 HTML, tone: green }
  - { from: 브라우저, to: 브라우저 캐시, t: /app.js 조회 }
  - { from: 브라우저 캐시, to: 브라우저, t: 옛 app.js, tone: red }
foot: 브라우저 안의 HTTP 캐시를 따로 그렸습니다.
```

그림에서 CloudFront까지 간 요청은 HTML 하나뿐입니다. 브라우저는 HTML과 자바스크립트를 따로 저장합니다. `/app.js` 요청에 맞는 사본의 유효 시간이 남았고 [재검증](/posts/http-revalidate/)도 필요 없다면 그대로 쓸 수 있습니다.

처음 온 사람의 브라우저에는 그 사본이 없습니다. 그래서 이 사람의 `/app.js` 요청은 CloudFront까지 갑니다. 같은 HTML을 보고도 버튼이 달랐던 이유입니다.

## 새 파일을 먼저 올리고 HTML을 바꿉니다

예매를 마감하기 직전으로 돌아가 봅니다. 이번에는 원본 서버에 예매용 `/app.js`를 남겨 둡니다. 대기 신청용 파일은 이름에 버전을 넣어 `/app.v2.js`로 올립니다. 이 이름으로는 앞으로도 다른 내용을 올리지 않습니다.

시험 환경에서 다른 브라우저로 새 파일 주소를 열어 ‘대기 신청하기’가 들어 있는지 확인합니다. 그다음 앞서 본 HTML의 마지막 줄을 `<script src="/app.v2.js"></script>`로 바꿔 배포합니다. 순서가 바뀌면 새 HTML을 먼저 받은 사람이 아직 없는 파일을 요청할 수 있습니다.

브라우저와 CloudFront 어느 쪽에 `/app.js`가 남아 있어도 `/app.v2.js` 요청에는 쓸 수 없습니다. 요청한 주소가 다르기 때문입니다. 그래서 새 파일을 보내려고 옛 파일을 무효화할 필요가 없습니다.

이름에 버전이 든 파일은 내용이 바뀌지 않으므로 오래 저장하게 해도 됩니다. `/app.v2.js` 응답에는 [RFC 8246](https://www.rfc-editor.org/rfc/rfc8246.html#section-2)의 예처럼 `Cache-Control: max-age=31536000, immutable`을 붙입니다. 1년(31,536,000초) 동안 저장하고, 그동안은 새로고침을 해도 서버에 다시 묻지 않아도 된다는 뜻입니다. 빌드 도구가 파일 이름에 내용의 해시를 넣는 것도 같은 원리입니다.

## 주소가 그대로인 HTML은 어떻게 할까

브라우저가 옛 HTML을 꺼내 쓰면 새 파일의 주소를 알 길이 없습니다. 그래서 이 사이트는 처음부터 HTML 응답에 `Cache-Control: no-cache`를 붙입니다. 그러면 브라우저가 저장한 HTML을 다시 쓰기 전에 CloudFront에 확인합니다.

CloudFront에도 원본 서버에 다시 확인하기까지 기다리는 [최소 시간(`Minimum TTL`)](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html)이 있습니다. HTML 경로에서는 이 값을 0초로 둡니다. 0보다 크면 `no-cache`가 있어도 그동안 CloudFront가 저장한 HTML로 답할 수 있습니다.

> [!WARNING]
> 브라우저가 이미 받아 둔 HTML에는 그때 받은 캐시 규칙이 남습니다. 서버에서 지금 헤더를 바꿔도 브라우저가 그 HTML을 다시 확인하기 전까지는 옛 주소를 쓸 수 있습니다.

앞서 ‘예매하기’가 보이던 PC에서 브라우저 캐시를 지우지 않고 같은 링크를 엽니다. 크롬 개발자 도구의 `Console` 탭에서 앞의 코드를 다시 실행합니다. 아래는 새 파일을 처음 내려받았을 때 [MDN의 캐시 확인 방법](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/transferSize#checking_if_a_cache_was_hit)을 적용한 예입니다.

```text
https://example.com/app.v2.js false
```

`false`만으로는 어느 버전을 실행했는지 알 수 없습니다. 주소가 `/app.v2.js`로 바뀌고 버튼에도 ‘대기 신청하기’가 보여야 합니다. 다음에 같은 링크를 열면 이 주소 옆에 `true`가 찍혀도 괜찮습니다. 이번에 저장한 파일에는 이미 새 문구가 들어 있습니다.

## 예매용 파일은 언제 지워도 될까

예매 페이지를 열어 놓고 자리를 비운 사람이 있습니다. 이 페이지는 ‘좌석표 보기’를 처음 누를 때 좌석표를 그릴 파일을 따로 받습니다. 그사이 대기 신청을 시작하면서 예매용 파일을 전부 지우면 이 탭에서는 좌석표를 못 불러올 수 있습니다.

HTML의 유효 시간이 끝나도 열어 둔 탭은 그대로입니다. 먼저 서버와 캐시에서 **이전 HTML을 마지막으로 열 수 있는 시점**을 찾습니다. 그때 페이지를 연 사람이 새로고침 없이 쓸 수 있는 기간을 더합니다. 이 기간에 제한이 없다면 캐시 유효 시간만으로 삭제 날짜를 정할 수 없습니다.

이전 버전으로 [되돌릴 계획](/posts/deploy-strategies/)이 있으면 그때 필요한 파일도 남겨 둡니다. 정리하기 전에 예매용 HTML이 가리키는 `/app.js`부터 확인합니다. 이 파일이 나중에 불러올 좌석표 파일까지 원본 서버에 남아 있어야 합니다.

시험 환경에서 배포 전에 예매 페이지를 열고 좌석표는 열지 않습니다. 배포가 끝난 뒤 그 탭을 새로 고치지 않고 ‘좌석표 보기’를 누릅니다. 새 탭에서는 대기 신청 버튼이 보이고, 예전 탭에서도 좌석표가 떠야 합니다.
