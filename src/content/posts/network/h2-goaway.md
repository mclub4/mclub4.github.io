---
title: "배포할 때 HTTP/2 연결은 어떻게 비울까"
description: "같은 HTTP/2 연결로 보낸 주문이라도 GOAWAY의 마지막 스트림 번호에 따라 재시도 조건이 달라집니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버의 `GOAWAY`를 받은 앱은 새 요청을 다른 연결로 보내고, 진행 중인 요청은 기존 HTTP/2 연결에서 마칠 수 있습니다."
  - "같은 연결에서 `GOAWAY`의 마지막 스트림 번호보다 큰 번호로 보낸 요청은 서버가 처리하지 않았으므로 새 연결에서 재시도할 수 있습니다."
  - "그 이하의 번호로 보낸 요청은 응답이 끊겨도 멱등성이 있거나 서버가 요청을 반영하지 않았음을 확인한 경우에만 자동으로 재시도합니다."
tags: [HTTP/2, GOAWAY, 스트림, Envoy, 재시도]
needs: [graceful-shutdown-502, tcp-handshake]
next: [websocket-close, grpc-http2]
sources:
  - { t: "RFC 9113 §5.1.1, §6.8, §8.7, 스트림 번호와 GOAWAY, 요청 재시도", u: "https://www.rfc-editor.org/rfc/rfc9113.html#section-6.8" }
  - { t: "Node.js 24.18.0 공식 문서, HTTP/2 서버와 세션 종료", u: "https://nodejs.org/download/release/v24.18.0/docs/api/http2.html" }
  - { t: "Envoy 1.40.2 HTTP 연결 관리자, drain_timeout", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/extensions/filters/network/http_connection_manager/v3/http_connection_manager.proto" }
  - { t: "Envoy 1.40.2 공식 문서, 연결을 비우는 순서", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/intro/arch_overview/operations/draining" }
  - { t: "RFC 9110 §9.2.2, 멱등성과 자동 재시도 조건", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2" }
---

쇼핑몰 앱이 주문 내역을 불러오는 중입니다. 마침 새 버전 배포가 시작돼 옛 서버는 더 이상 새 연결을 받지 않습니다. 그런데 잠시 뒤 앱에서 보낸 쿠폰 조회 요청도 옛 서버에 도착합니다.

## 같은 연결로 두 번째 요청이 옵니다

앱은 주문 내역을 받기도 전에 같은 TCP 연결로 쿠폰 목록을 요청할 수 있습니다. HTTP/2에서는 한 연결 안에서 요청과 응답 한 쌍이 오가는 흐름을 **스트림**이라고 합니다. 앱은 쿠폰을 조회할 때 스트림만 하나 더 엽니다.

요청을 보내는 쪽인 클라이언트는 스트림을 열 때마다 앞서 쓴 번호보다 큰 홀수를 붙입니다. 예제에서 앱은 스트림 번호를 [1번으로 시작해](https://github.com/nodejs/node/blob/v24.18.0/deps/nghttp2/lib/nghttp2_session.c#L682-L683) 다음 스트림부터는 [2씩 더합니다](https://github.com/nodejs/node/blob/v24.18.0/deps/nghttp2/lib/nghttp2_submit.c#L71-L77). 주문 내역은 1번, 쿠폰 목록은 3번입니다.

Node.js로 서버와 앱을 한 프로그램에 넣어 봅니다. 서버는 두 번째 요청까지 받은 뒤 `server.close()`로 새 TCP 연결을 막습니다. HTTP/2에서는 연결 하나를 세션이라고 합니다. Node.js 24부터는 `server.close()`가 이미 열린 세션마다 [`close()`도 호출합니다](https://github.com/nodejs/node/blob/v24.18.0/lib/internal/http2/core.js#L3524-L3527). Node.js 24.18.0 문서의 `server.close()` 설명에는 이 동작이 빠져 있습니다.

서버는 `localhost`의 빈 포트를 씁니다. Node.js 24를 설치한 내 PC의 Bash에서 `node`부터 마지막 `JS`까지 실행합니다. 아래는 [Node.js 공식 문서](https://nodejs.org/download/release/v24.18.0/docs/api/http2.html)와 [세션 종료 코드](https://github.com/nodejs/node/blob/v24.18.0/lib/internal/http2/core.js#L1639-L1652)를 바탕으로 작성한 출력 예시입니다.

```console
$ node --input-type=module - <<'JS'
import { createServer, connect } from 'node:http2'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'

const server = createServer()
await once(server.listen(0, 'localhost'), 'listening')
const client = connect('http://localhost:' + server.address().port)

async function open(path) {
  const incoming = once(server, 'stream')
  const req = client.request({ ':path': path })
  req.end()
  const [stream, headers] = await incoming
  console.log('서버가 받은 요청', stream.id, headers[':path'])
  return { stream, req }
}

const orders = await open('/orders')
const coupons = await open('/coupons')
const notice = once(client, 'goaway')
server.close()
console.log('server.listening', server.listening)
const [code, last] = await notice
console.log('GOAWAY', 'code', code, 'Last-Stream-ID', last)

for (const { stream, req } of [coupons, orders]) {
  stream.end('ok')
  console.log('앱이 받은 응답', req.id, await text(req))
}
JS
서버가 받은 요청 1 /orders
서버가 받은 요청 3 /coupons
server.listening false
GOAWAY code 0 Last-Stream-ID 3
앱이 받은 응답 3 ok
앱이 받은 응답 1 ok
```

앱은 `connect()`를 한 번만 호출했으니 1번과 3번은 같은 연결을 썼습니다. `server.listening false`는 서버가 새 연결을 받지 않는다는 뜻입니다.

HTTP/2에서 데이터를 주고받는 단위를 프레임이라고 합니다. `server.close()`가 세션의 `close()`를 호출했습니다. 그러자 서버가 앱에 `GOAWAY` 프레임을 보냈습니다. 이 연결에 새 스트림을 열지 말라는 뜻입니다. 앱은 그때부터 새 요청을 다른 연결로 보내야 합니다.

## 마지막 번호가 3이면 어디까지 끝났을까

앱이 `Last-Stream-ID 3`을 받은 순간에는 1번도 3번도 응답이 오지 않았습니다. 예제에서는 `await notice`로 앱이 `GOAWAY`를 받을 때까지 기다린 뒤에야 서버가 응답을 보냅니다. 옆에 적힌 `code 0`은 연결을 정상적으로 종료한다는 뜻입니다.

`Last-Stream-ID`는 **서버가 처리했거나 앞으로 처리할 수 있는 요청 중 가장 큰 스트림 번호**입니다. 가령 서버가 3번 요청의 일부만 쿠폰 조회 프로그램에 넘겼어도 마지막 번호를 3보다 작게 적을 수 없습니다.

출력의 마지막 두 줄을 보면 3번 응답이 먼저 끝났습니다. 예제에서 서버가 일부러 쿠폰 조회부터 답했기 때문입니다. 스트림을 연 순서와 응답을 마치는 순서는 이렇게 다를 수 있습니다.

이번에는 앱이 `GOAWAY`를 받기 직전에 요청을 하나 더 보냈다고 해 봅니다. 번호는 `3 + 2 = 5`입니다. 서버가 마지막 번호로 3을 알렸다면 **5번은 처리하지 않았고 앞으로도 처리하지 않습니다.** 앱은 5번 응답을 기다릴 필요가 없습니다.

## Envoy는 왜 GOAWAY를 두 번 보낼까

쿠폰 조회가 서버에 도착하기 직전으로 돌아가 봅니다. 서버가 이때 마지막 번호를 1로 정해 알리면 곧 도착할 3번을 거절해야 합니다. 예제에서 `server.close()`를 첫 요청 직후에 호출하면 이렇게 됩니다. 앱은 쿠폰 목록을 받으려면 다른 연결로 같은 요청을 또 보내야 합니다.

앱의 요청을 받아 뒤쪽 서버로 넘겨주는 [프록시](/posts/l4-l7/)로 Envoy를 쓴다고 해 봅니다. 여기서 비울 연결은 앱과 Envoy 사이의 HTTP/2 연결입니다. 앱에서 보면 Envoy가 서버입니다.

Envoy는 [RFC 9113의 권고](https://www.rfc-editor.org/rfc/rfc9113.html#section-6.8)에 따라 첫 `GOAWAY`에 오류 없음(`NO_ERROR`)과 스트림 번호의 최댓값을 담습니다. 번호가 31비트이므로 최댓값은 `2³¹ - 1 = 2,147,483,647`입니다. 이보다 큰 번호가 없으니 첫 통지만 보고 다시 보낼 요청은 없습니다.

```seq
title: 쿠폰 조회와 첫 GOAWAY가 엇갈린 경우
actors: [앱, Envoy]
msgs:
  - { from: 앱, to: Envoy, t: 1번 주문 내역 조회 }
  - { note: 3번 쿠폰 조회 전송, at: 앱, tone: blue }
  - { from: Envoy, to: 앱, t: 첫 GOAWAY, d: "마지막 번호 2,147,483,647" }
  - { note: 새 요청은 다른 연결로, at: 앱 }
  - { note: 3번 쿠폰 조회 도착, at: Envoy, tone: blue }
  - { from: Envoy, to: 앱, t: 3번 쿠폰 목록, tone: green }
  - { gap: 첫 GOAWAY를 보낸 지 5초 경과 (기본 설정) }
  - { from: Envoy, to: 앱, t: 두 번째 GOAWAY, d: 마지막 번호 3, tone: orange }
  - { from: Envoy, to: 앱, t: 1번 주문 내역, tone: green }
  - { note: 남은 스트림이 없어 연결 종료, at: Envoy }
```

앱은 **첫 통지를 받은 순간**부터 이 연결에 새 스트림을 열 수 없습니다. 반면 Envoy는 두 번째 통지를 보낼 때까지 새 스트림을 받습니다. 덕분에 앱은 이미 보낸 3번 요청을 다시 보내지 않고도 쿠폰 목록을 받습니다.

앱은 첫 통지가 닿기 직전까지도 요청을 보낼 수 있습니다. 그 요청까지 받으려면 통지가 가는 시간에 요청이 오는 시간을 더해야 합니다. RFC는 적어도 [한 번 왕복할 시간](/posts/tcp-handshake/)을 준 뒤 두 번째 통지를 보낼 수 있다고 설명합니다. 이때 Envoy는 [그동안 받은 가장 큰 스트림 번호](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/common/http/http2/codec_impl.cc#L1175-L1177)를 적습니다.

Envoy의 `drain_timeout`은 두 통지 사이의 대기 시간입니다. 기본값인 5초가 지나면 Envoy는 새 스트림을 거절합니다. 그림에서 1번 응답은 5초가 지난 뒤에도 이어집니다. 배포 기록을 볼 때는 [서버가 꺼지기 전](/posts/graceful-shutdown-502/)에 앱이 1번 응답을 끝까지 받았는지 확인합니다.

## 배포할 때 Envoy가 비우기를 시작하게 합니다

[Envoy 문서](https://www.envoyproxy.io/docs/envoy/v1.40.2/intro/arch_overview/operations/draining)에 따르면 Envoy는 기본으로 프로세스를 끌 때 리스너를 바로 닫습니다. 그래서 끄기 전에 관리 주소로 비우기를 먼저 시작합니다. Envoy가 도는 서버나 파드 안에서, 관리 주소가 `localhost:9901`일 때 실행합니다.

```bash
curl -s -X POST 'http://localhost:9901/drain_listeners?graceful'
```

[`graceful`을 붙이면](https://www.envoyproxy.io/docs/envoy/v1.40.2/operations/admin) 리스너를 닫기 전에 `--drain-time-s` 동안 연결을 비웁니다. 그동안 HTTP 연결 관리자가 HTTP/2 연결에 앞에서 본 `GOAWAY`를 보내고, 요청을 마친 연결부터 닫습니다. `--drain-time-s`의 [기본값은 600초](https://www.envoyproxy.io/docs/envoy/v1.40.2/operations/cli)입니다.

쿠버네티스라면 Envoy 컨테이너의 `preStop` 훅에서 이 요청을 보내고 비우는 시간만큼 기다립니다. 파드의 `terminationGracePeriodSeconds`(기본 30초)가 그보다 짧으면 비우는 도중에 컨테이너가 강제로 끝납니다. 그래서 `--drain-time-s`를 이 유예 시간보다 짧게 잡습니다. 관리 주소는 바깥에 열지 않습니다.

## 응답이 끊긴 주문을 다시 보내도 될까

이번에는 앱이 주문을 만드는 `POST /orders`를 보냈는데 응답이 오기 전에 연결이 끊겼습니다. 주문을 저장한 직후에 연결이 끊겼다면 한 번 더 보낼 때 주문이 두 건 생길 수 있습니다.

앱의 HTTP/2 기록에서 주문을 보낸 연결과 스트림 번호를 찾습니다. 스트림 번호는 연결마다 따로 매깁니다. 주문을 보낸 연결에서 앱이 마지막으로 받은 `GOAWAY`를 봅니다. 여기에 적힌 `Last-Stream-ID`가 3이라고 해 봅니다.

| 주문을 보낸 스트림 | 마지막 번호가 3일 때 | 앱이 새 연결로 자동 재시도할 조건 |
| --- | --- | --- |
| 5번 | 서버가 처리하지 않았음 | 주문 내용이 남아 있어 같은 요청을 다시 만들 수 있음 |
| 1번 또는 3번 | 이미 주문을 저장했을 수 있음 | 같은 요청을 반복해도 한 건만 생기거나, 원래 주문이 반영되지 않았음을 확인함 |

[HTTP/2 표준](https://www.rfc-editor.org/rfc/rfc9113.html#section-8.7)은 5번처럼 서버가 처리하지 않은 게 확실하면 `POST`도 자동으로 재시도할 수 있다고 명시합니다. 서버가 다음 `GOAWAY`에서 마지막 번호를 올릴 수 없는 이유도 여기에 있습니다. 앱이 이미 다른 연결로 주문을 다시 보냈을 수 있습니다.

1번이나 3번이라면 요청을 반복해도 되는지 봅니다. 같은 요청을 여러 번 보내도 의도한 효과가 한 번 보냈을 때와 같으면 [멱등성](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)이 있다고 합니다. 주문 내역 조회(`GET`)는 몇 번을 보내도 주문을 만들거나 바꾸지 않습니다. 그사이 목록이 달라져도 다시 조회할 수 있습니다.

이번에는 앱이 주문마다 고유한 번호를 붙입니다. 서버는 같은 주문 번호와 내용을 몇 번 받아도 주문을 한 건만 만듭니다. 이런 보장이 있다면 앱은 처음 쓴 주문 번호로 재시도할 수 있습니다. 요청마다 새 주문을 만드는 서버라면 원래 주문이 반영되지 않았음을 확인한 경우에만 자동으로 다시 보냅니다.

> [!WARNING]
> 마지막 번호가 최댓값인 첫 `GOAWAY`만 받고 연결이 끊겼다면 5번도 처리됐을 수 있습니다. `GOAWAY`를 하나도 받지 못했을 때도 마찬가지입니다. 두 경우 모두 1번과 3번에 쓴 기준으로 판단합니다.
