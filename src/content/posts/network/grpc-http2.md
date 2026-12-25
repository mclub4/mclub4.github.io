---
title: "gRPC 호출이 실패했는데 왜 접속 기록은 200일까"
description: "gRPC 요청과 응답을 HTTP/2 프레임별로 살펴보고, 재고 조회가 실패해도 Envoy 접속 기록에 200이 찍히는 이유를 설명합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "gRPC 호출을 한 번 시도할 때마다 HTTP/2 스트림 하나를 씁니다. 재고 조회 요청의 `:path`는 `/shop.v1.Inventory/GetStock`입니다. 메시지 앞의 5바이트는 압축 여부와 길이를 나타냅니다."
  - "서버가 gRPC 오류를 보내도 HTTP 상태는 200입니다. 호출 결과를 확인하려면 프록시 접속 기록에 트레일러의 `grpc-status`도 남깁니다."
  - "여러 호출이 한 연결을 공유할 수 있습니다. 스트리밍 호출은 끝날 때까지 같은 스트림을 씁니다. 마감 시각까지 남은 시간은 `grpc-timeout`으로 보냅니다."
tags: [gRPC, HTTP/2, 스트림, grpc-status, 트레일러, grpc-timeout]
needs: [l4-l7, proto-field]
next: [grpc-lb]
sources:
  - { t: "gRPC 1.86.1, gRPC over HTTP2 프로토콜 문서", u: "https://github.com/grpc/grpc/blob/v1.86.1/doc/PROTOCOL-HTTP2.md" }
  - { t: "gRPC 1.86.1, 상태 코드 목록", u: "https://github.com/grpc/grpc/blob/v1.86.1/doc/statuscodes.md" }
  - { t: "gRPC 공식 문서, 네 가지 호출 방식", u: "https://grpc.io/docs/what-is-grpc/core-concepts/" }
  - { t: "gRPC Go v1.86.0 소스, grpc-timeout 값 만들기", u: "https://github.com/grpc/grpc-go/blob/v1.86.0/internal/grpcutil/encode_duration.go" }
  - { t: "Envoy 1.40.2, 접속 기록의 GRPC_STATUS", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/configuration/observability/access_log/usage" }
---

재고 서비스 앞에 프록시로 Envoy를 뒀습니다. 접속 기록을 보니 재고 조회 요청마다 `200`이 찍혀 있습니다. 그런데 주문 앱 로그에는 `NOT_FOUND`로 조회에 실패했다는 기록이 쌓입니다. 두 기록 모두 맞습니다.

## 호출을 시도할 때마다 스트림 하나를 씁니다

gRPC를 쓰면 다른 서버의 함수를 호출할 수 있습니다. 호출할 함수와 메시지 형식은 보통 Protobuf의 `.proto` 파일에 정의합니다. 다음은 재고 서비스의 예입니다.

```text
syntax = "proto3";
package shop.v1;

service Inventory {
  rpc GetStock(StockRequest) returns (StockReply);
  rpc WatchStock(StockRequest) returns (stream StockReply);
}
message StockRequest { string item = 1; }
message StockReply { int32 count = 1; }
```

gRPC는 HTTP/2 위에서 동작합니다. HTTP/2에서는 요청 하나와 그 응답이 오가는 흐름을 스트림이라고 합니다. 스트림 안에서 주고받는 단위는 프레임입니다. **gRPC 호출을 재시도하면 새 스트림을 엽니다.**

gRPC 프로토콜 문서의 요청 예입니다. HEADERS 프레임에는 요청 헤더가, DATA 프레임에는 메시지가 들어 있습니다.

```text
HEADERS (flags = END_HEADERS)
:method = POST
:scheme = http
:path = /google.pubsub.v2.PublisherService/CreateTopic
:authority = pubsub.googleapis.com
grpc-timeout = 1S
content-type = application/grpc+proto
...
DATA (flags = END_STREAM)
<Length-Prefixed Message>
```

HTTP 메서드는 `POST`입니다. `:path`는 `/서비스 이름/메서드 이름` 형식이고 대소문자를 구별합니다. 패키지가 있으면 서비스 이름 앞에 패키지 이름과 점을 붙입니다. 재고 조회 경로는 `/shop.v1.Inventory/GetStock`입니다.

`content-type`은 `application/grpc`로 시작합니다. 위 예에는 없지만 요청 헤더에 `te: trailers`도 넣습니다. 응답 끝에 붙는 헤더를 트레일러라고 합니다. `te: trailers`는 트레일러를 전달하지 못하는 프록시를 가려내는 데 씁니다.

클라이언트는 마지막 DATA 프레임에 `END_STREAM`을 표시해 요청을 다 보냈다고 알립니다.

## 메시지 앞에는 5바이트가 붙습니다

첫 바이트는 압축 여부를 나타냅니다. 다음 4바이트에는 메시지 길이를 부호 없는 정수로 적습니다. 길이의 단위는 바이트이며 상위 바이트부터 보냅니다.

`StockReply`의 `count`가 150이면 [Protobuf 인코딩](/posts/proto-field/) 결과는 `08 96 01` 3바이트입니다. 압축하지 않으면 앞의 5바이트까지 합쳐 8바이트를 보냅니다.

```bits
title: 길이 머리가 붙은 StockReply
rows:
  - cells: ["00", "00", "00", "00", "03", "08", "96", "01"]
    groups:
      - { n: 1, t: 압축 안 함, tone: gray }
      - { n: 4, t: 길이 3바이트, tone: blue }
      - { n: 3, t: count 150, tone: green }
foot: 칸 하나가 1바이트입니다. 16진수로 적었습니다.
```

받는 쪽은 지정한 길이만큼 읽어 메시지 하나를 꺼냅니다. 메시지와 DATA 프레임의 경계는 다를 수 있습니다. 한 메시지를 여러 프레임에 나눠 보내거나 한 프레임에 여러 메시지를 담을 수 있습니다.

## 호출 결과는 트레일러에서 확인합니다

gRPC 프로토콜 문서의 응답 예입니다. 메시지 뒤에 오는 HEADERS 프레임에 트레일러가 들어 있습니다.

```text
HEADERS (flags = END_HEADERS)
:status = 200
grpc-encoding = gzip
content-type = application/grpc+proto

DATA
<Length-Prefixed Message>

HEADERS (flags = END_STREAM, END_HEADERS)
grpc-status = 0 # OK
trace-proto-bin = jher831yy13JHy3hc
```

첫 HEADERS 프레임의 `:status`는 HTTP 상태입니다. 트레일러의 **`grpc-status`는 gRPC 호출 결과**입니다. 성공해도 `grpc-status`를 보냅니다. 0은 `OK`, 5는 `NOT_FOUND`, 4는 `DEADLINE_EXCEEDED`입니다. 오류 설명은 `grpc-message`에 덧붙일 수 있습니다.

서버는 곧바로 오류를 알릴 때 **Trailers-Only** 형식으로 응답할 수 있습니다. 메시지 없이 `:status 200`과 `content-type`, `grpc-status`를 HEADERS 프레임 하나에 담아 보내고 스트림을 닫습니다.

두 형식 모두 HTTP 상태는 200입니다. 다만 프록시가 직접 오류를 돌려주면 HTTP 상태가 200이 아니거나 `grpc-status`가 빠질 수 있습니다.

Envoy의 기본 접속 기록에는 HTTP 상태만 남습니다. 그래서 `NOT_FOUND`로 끝난 재고 조회도 `200`으로 찍힙니다. Envoy 1.40.2 문서의 기본 형식에 맞춰 앞뒤를 줄인 예입니다.

```text
[...] "POST /shop.v1.Inventory/GetStock HTTP/2" 200 - ...
```

Envoy 설정에서 HTTP 연결 관리자(`http_connection_manager`)의 `access_log`를 바꿉니다. `%GRPC_STATUS(SNAKE_STRING)%`는 코드 5를 `NOT_FOUND`로 표시합니다.

```yaml
access_log:
  - name: envoy.access_loggers.stdout
    typed_config:
      "@type": type.googleapis.com/envoy.extensions.access_loggers.stream.v3.StdoutAccessLog
      log_format:
        text_format_source:
          inline_string: "%REQ(:PATH)% %RESPONSE_CODE% %GRPC_STATUS(SNAKE_STRING)%\n"
```

`access_log`는 목록이라 기존 기록 설정을 지우지 않고 이 항목을 하나 더 넣어도 됩니다. Envoy 서버에서 바꾸기 전 설정 파일을 복사해 두고, [`envoy --mode validate -c <설정 파일>`](https://www.envoyproxy.io/docs/envoy/v1.40.2/operations/cli)이 종료 코드 0으로 끝난 뒤에 Envoy를 다시 시작합니다. 되돌릴 때는 복사본을 제자리에 놓고 같은 순서를 밟습니다. 확인이 끝나면 복사본을 둔 작업 폴더를 지웁니다.

이제 Envoy는 접속 기록을 표준 출력에 씁니다. 같은 요청을 Envoy 문서의 형식에 맞춰 적은 예입니다.

```text
/shop.v1.Inventory/GetStock 200 NOT_FOUND
```

`200`과 `NOT_FOUND`가 한 줄에 보입니다. 호출 오류율도 gRPC 상태 코드로 계산합니다. 다만 응답에 HTTP 상태만 있으면 Envoy는 그 값으로 gRPC 상태를 추정합니다.

## 한 연결에서 여러 호출을 동시에 처리합니다

주문 앱이 재고 변화를 계속 받아 보는 `WatchStock`을 연 채로 `GetStock`을 또 호출한다고 해 봅니다. 두 호출은 같은 TCP 연결에서 서로 다른 스트림을 쓸 수 있습니다. 클라이언트는 스트림에 [1, 3, 5처럼 홀수 번호](/posts/h2-goaway/)를 붙입니다. 프레임이 섞여 와도 이 번호로 구별합니다.

```seq
title: 한 연결에서 두 호출이 함께 흐릅니다
actors: [주문 앱, 재고 서버]
msgs:
  - { from: 주문 앱, to: 재고 서버, t: 스트림 1 HEADERS, d: /shop.v1.Inventory/WatchStock }
  - { from: 주문 앱, to: 재고 서버, t: 스트림 1 DATA, d: 요청 메시지와 END_STREAM }
  - { from: 재고 서버, to: 주문 앱, t: 스트림 1 DATA, d: 재고 150, tone: blue }
  - { from: 주문 앱, to: 재고 서버, t: 스트림 3 HEADERS, d: /shop.v1.Inventory/GetStock }
  - { from: 주문 앱, to: 재고 서버, t: 스트림 3 DATA, d: 요청 메시지와 END_STREAM }
  - { from: 재고 서버, to: 주문 앱, t: 스트림 3 HEADERS, d: Trailers-Only · grpc-status 5, tone: red }
  - { from: 재고 서버, to: 주문 앱, t: 스트림 1 DATA, d: 재고 149, tone: blue }
  - { note: 스트림 1은 계속 열려 있음, at: 재고 서버 }
foot: 스트림 1의 응답 머리는 생략했습니다. 재고 서버는 스트림 3에서 메시지 없이 바로 실패했습니다.
```

메시지를 여러 번 보낼 수 있는 방식을 스트리밍이라고 합니다. 다음 표는 호출에 성공했을 때 주고받는 메시지 수를 보여 줍니다.

| 호출 방식 | `.proto`의 표시 | 요청 메시지 | 응답 메시지 |
| --- | --- | --- | --- |
| 단항(unary) | 표시 없음 | 1개 | 1개 |
| 서버 스트리밍 | `returns (stream ...)` | 1개 | 0개 이상 |
| 클라이언트 스트리밍 | `rpc M(stream ...)` | 0개 이상 | 1개 |
| 양방향 스트리밍 | 양쪽 모두 `stream` | 0개 이상 | 0개 이상 |

양방향 스트리밍에서는 양쪽이 상대의 메시지를 기다리지 않고도 메시지를 보낼 수 있습니다. 스트리밍 호출은 끝날 때까지 같은 연결과 스트림을 씁니다. 도중에 다른 파드로 옮길 수 없어 [파드를 늘려도 한 파드만 바쁜](/posts/grpc-lb/) 상황이 생길 수 있습니다.

## 마감 시각까지 남은 시간을 보냅니다

마감 시간(deadline)은 클라이언트가 언제까지 응답을 기다릴지 정한 시각입니다. 요청 헤더의 `grpc-timeout`에는 마감까지 **남은 시간**을 적습니다. 앞의 예에서 `1S`는 1초입니다.

양의 정수를 8자리 이내로 쓰고 단위 한 글자를 붙입니다. `H`는 시간, `M`은 분, `S`는 초입니다. `m`은 밀리초, `u`는 마이크로초, `n`은 나노초입니다.

gRPC Go는 요청 헤더를 만들 때 남은 시간을 계산합니다. 올림해도 8자리를 넘지 않는 가장 작은 단위를 고릅니다.

1초 중 900밀리초가 남았다고 해 봅니다. 나노초로는 9자리(900,000,000), 마이크로초로는 6자리(900,000)입니다. 이때 `grpc-timeout`은 `900000u`입니다.

서버는 남은 시간으로 마감 시각을 계산합니다. 그래서 두 컴퓨터의 시계 차이가 대기 시간에 영향을 주지 않습니다.

gRPC Go의 컨텍스트(`ctx`)에는 마감 시각 같은 호출 정보가 들어 있습니다. 재고 서버가 받은 `ctx`로 가격 서버를 호출하면 gRPC Go가 남은 시간을 다시 계산해 보냅니다. 마감 시간을 자동으로 전달하는지는 구현마다 다릅니다.

`grpc-timeout`이 없으면 서버는 마감이 없는 호출로 봅니다. gRPC에는 기본 마감 시간이 없으므로 클라이언트 코드에서 직접 정합니다.

마감까지 호출이 끝나지 않으면 클라이언트는 `DEADLINE_EXCEEDED` 오류를 반환합니다. 스트림이 열려 있으면 gRPC Go 클라이언트는 `RST_STREAM` 프레임에 취소 코드 `CANCEL`을 담아 보냅니다. 이때 해당 스트림만 닫힙니다.

> [!WARNING]
> 마감이 지나면 gRPC가 서버 쪽 호출을 취소합니다. 이미 시작한 DB 쓰기 같은 작업은 서버 코드에서 취소를 확인하고 중단해야 합니다. 그래서 `DEADLINE_EXCEEDED`를 받았어도 서버에서 작업이 끝났을 수 있습니다.
