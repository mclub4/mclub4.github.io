---
title: "캐시 키 하나가 만료됐는데 왜 DB가 느려질까"
description: "인기 상품 하나에 몰린 DB 조회를 Go singleflight로 합쳐 보고, 여러 상품의 만료 시각을 흩어야 할 때와 비교합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "캐시 적중률이 높아도 인기 상품의 캐시가 빈 사이에 요청마다 원본을 읽으면 DB에 같은 조회가 몰립니다."
  - "Go의 singleflight는 같은 키의 동시 조회를 Group 안에서만 합치므로 서버마다 Group을 두면 서버별로 한 번씩 조회할 수 있습니다."
  - "여러 상품의 캐시가 한꺼번에 만료될 때는 상품마다 유효 기간을 조금씩 달리하면 조회를 분산할 수 있습니다."
tags: [캐시 스탬피드, cache stampede, singleflight, TTL, 지터]
needs: [redis-expiry, cache-stale-fill]
next: [redis-unlock, overload-shed]
sources:
  - { t: "AWS Builders’ Library, 캐시가 비었을 때 같은 요청 합치기", u: "https://aws.amazon.com/builders-library/caching-challenges-and-strategies/" }
  - { t: "AWS 캐싱 모범 사례, TTL에 무작위 시간을 더해 만료 시각을 흩는 이유", u: "https://aws.amazon.com/caching/best-practices/" }
  - { t: "Go x/sync v0.25.0, singleflight의 Group과 DoChan 예제", u: "https://pkg.go.dev/golang.org/x/sync@v0.25.0/singleflight#example-Group" }
  - { t: "Go x/sync v0.25.0 소스, 진행 중인 호출의 등록과 삭제", u: "https://raw.githubusercontent.com/golang/sync/v0.25.0/singleflight/singleflight.go" }
  - { t: "USENIX 논문 Scaling Memcache at Facebook, 3.2.1절의 DB 조회량 비교", u: "https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf#page=4" }
---

쇼핑몰 첫 화면에 오늘의 특가 상품으로 머그잔을 올렸습니다. 처음에는 사진을 누르자마자 상품 설명이 떴습니다. 그런데 갑자기 머그잔 페이지가 느려지더니 어제 산 접시의 주문 내역까지 한참 뒤에 뜹니다.

## 적중률이 99%여도 조회가 몰립니다

상품 설명은 데이터베이스(DB)에 있고, 자주 읽는 설명은 캐시에 복사해 둡니다. 캐시에서 상품을 찾을 때 쓰는 이름이 키입니다. 머그잔 설명의 키는 `product:mug`입니다.

상품 조회 1만 건 중 9,900건은 캐시에서 설명을 찾았다고 해 봅니다. 캐시에서 값을 찾은 비율인 적중률은 `9,900 ÷ 10,000 = 99%`입니다. 나머지 100건이 하루 내내 띄엄띄엄 들어와도, 한순간에 몰려도 적중률은 같습니다.

머그잔 키가 [만료된](/posts/redis-expiry/) 직후 두 사람이 차례로 상품을 누릅니다. 앱은 캐시에 설명이 없으면 [DB에서 읽어 캐시에 넣습니다](/posts/cache-stale-fill/).

```seq
title: 첫 번째 요청이 캐시를 채우기 전에 두 번째 요청이 오면
desc: 두 요청은 같은 머그잔을 찾습니다. 앱은 요청마다 따로 DB를 조회합니다.
actors: [요청 A, 캐시, DB, 요청 B]
msgs:
  - { from: 요청 A, to: 캐시, t: 머그잔 조회 }
  - { from: 캐시, to: 요청 A, t: 없음, dash: true }
  - { from: 요청 A, to: DB, t: 설명 조회, tone: blue }
  - { from: 요청 B, to: 캐시, t: 머그잔 조회 }
  - { from: 캐시, to: 요청 B, t: 없음, dash: true }
  - { from: 요청 B, to: DB, t: 설명 조회, tone: red }
  - { from: DB, to: 요청 A, t: 머그잔 설명, dash: true }
  - { from: 요청 A, to: 캐시, t: 설명 저장, tone: green }
foot: A가 설명을 저장할 때는 B도 이미 DB에 같은 설명을 요청한 뒤입니다.
```

나머지 100건이 전부 이 틈에 머그잔을 찾으면 DB 조회도 100건입니다. 여러 요청이 빈 캐시를 채우려고 한꺼번에 같은 원본을 조회합니다. 이를 **캐시 스탬피드(cache stampede)**라고 합니다.

DB가 한꺼번에 처리할 수 있는 양을 넘으면 조회가 밀립니다. 첫 응답이 늦어질수록 캐시는 더 오래 비고, 그사이에 들어온 머그잔 요청도 DB로 갑니다.

앱은 보통 DB 연결을 여러 개 열어 두고 돌려 씁니다. 이때 [연결 수에 한도](https://go.dev/doc/database/manage-connections)를 뒀다면 머그잔 조회가 연결을 다 차지할 수 있습니다. 주문 내역을 읽을 때도 이 연결들을 쓴다면 하나가 빌 때까지 기다려야 합니다.

## 만료 시각을 흩으면 나아질까

앱 로그에서 상품 키와 함께 캐시 조회 결과, DB 조회 시작 시각, 캐시 저장 시각을 찾습니다. 값이 없다는 첫 기록부터 다시 저장한 시각까지 같은 키로 DB 조회를 몇 번 시작했는지 셉니다.

머그잔, 접시, 찻잔이 한 번씩만 찍혔는데 조회 시각이 겹친다면 세 키의 만료 시각을 봅니다. 한꺼번에 저장하면서 유효 기간(TTL)도 똑같이 줬다면 만료 시각도 같습니다.

이때는 상품마다 허용 범위 안에서 TTL을 무작위로 고릅니다. 이렇게 시간에 작은 차이를 두는 방법을 지터(jitter)라고 합니다. 세 상품을 꾸준히 찾는다면 머그잔 설명을 다 채운 뒤에야 접시 키가 만료될 수 있습니다.

그런데 100건에 찍힌 키가 전부 `product:mug`라면 어떨까요? 머그잔 키가 조금 일찍 만료되면 그때부터 머그잔을 찾는 사람들이 다 같이 빈 캐시를 봅니다. **키 하나에 몰리는 조회**는 만료 시각을 옮겨도 줄지 않을 수 있습니다.

## 같은 키를 두 번 조회해 봅니다

앞의 그림에서 B가 캐시를 읽을 때 A는 이미 DB에 머그잔 설명을 요청했습니다. B는 A의 결과를 기다렸다가 같이 쓰면 됩니다.

Go의 `singleflight` 패키지는 진행 중인 함수 호출을 키별로 기록합니다. 이 기록을 담는 곳이 `Group`입니다.

먼저 두 요청이 각자 `Group`을 만들게 해 봅니다. [Go 1.27.5](https://go.dev/doc/devel/release)가 설치된 내 PC에서 새 Bash 셸을 엽니다. 빈 작업 폴더를 만들고 [`go.mod`](https://go.dev/ref/mod#go-mod-file)에 `singleflight`가 들어 있는 모듈의 버전을 적습니다. 마지막 명령은 인터넷에서 이 모듈을 내려받습니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > go.mod <<'EOF'
module example.com/mug

go 1.27.5

require golang.org/x/sync v0.25.0
EOF
go mod download golang.org/x/sync
```

같은 폴더에 아래 코드를 `main.go`로 저장합니다. 실제 DB에 접속하는 대신 `load`가 실행될 때마다 `DB 조회`를 한 줄 찍습니다.

```go
package main

import (
    "fmt"

    "golang.org/x/sync/singleflight"
)

func main() {
    a := new(singleflight.Group)
    b := new(singleflight.Group)
    ready := make(chan struct{})
    load := func() (any, error) {
        <-ready
        fmt.Println("DB 조회")
        return "머그잔", nil
    }

    first := a.DoChan("product:mug", load)
    second := b.DoChan("product:mug", load)
    close(ready)

    x, y := <-first, <-second
    fmt.Println("응답", x.Val, y.Val)
    fmt.Println("공유", x.Shared, y.Shared)
}
```

`DoChan`은 조회를 등록하고 나중에 결과를 받을 통로인 채널을 돌려줍니다. `load`는 `<-ready`에서 기다립니다. 두 요청을 다 등록한 뒤에야 `close(ready)`로 대기를 풉니다. 이렇게 하면 첫 조회가 끝나기 전에 두 번째 요청이 들어옵니다.

내 PC의 같은 작업 폴더에서 실행합니다. 아래는 [공식 예제](https://pkg.go.dev/golang.org/x/sync@v0.25.0/singleflight#example-Group)에서 그룹을 둘로 나눈 경우를 [`fmt.Println` 형식](https://pkg.go.dev/fmt@go1.27.5#Println)으로 적은 출력 예시입니다.

```console
$ go run .
DB 조회
DB 조회
응답 머그잔 머그잔
공유 false false
```

결과를 다른 요청과 함께 썼는지 알려 주는 값이 `Shared`입니다. 두 요청 모두 머그잔을 받았지만 각각 DB를 조회해서 둘 다 `false`입니다.

## 두 요청이 Group을 공유하면 어떻게 될까

내 PC의 작업 폴더에서 `main.go`의 `b := new(singleflight.Group)` 한 줄을 `b := a`로 바꿉니다. 이제 두 요청이 같은 기록을 봅니다.

같은 폴더에서 앞의 명령을 다시 실행합니다. 아래는 [공식 예제의 동작](https://pkg.go.dev/golang.org/x/sync@v0.25.0/singleflight#example-Group)과 [소스의 결과 전달 방식](https://raw.githubusercontent.com/golang/sync/v0.25.0/singleflight/singleflight.go)을 따른 출력 예시입니다.

```console
$ go run .
DB 조회
응답 머그잔 머그잔
공유 true true
```

`DB 조회`는 한 줄로 줄었고 응답은 여전히 두 개입니다. 먼저 조회한 쪽도 결과를 나눠 줬으니 `true`입니다.

두 번째 요청이 접시를 찾는다면 키가 `product:plate`로 달라집니다. 같은 `Group`을 써도 머그잔과 접시는 따로 조회합니다. 그래서 여러 상품이 한꺼번에 만료될 때는 조회를 합쳐도 여전히 지터가 도움이 됩니다.

키가 같아도 시점이 중요합니다. **조회가 끝나면 `Group`에서 그 키의 기록이 사라집니다.** B가 빈 캐시를 보고 잠시 멈춘 사이에 A가 캐시를 채우고 조회를 마쳤다고 해 봅니다. 이제 B가 `DoChan`을 부르면 `load`가 또 실행됩니다.

그래서 실제 앱에서는 `load` 안에서 캐시를 한 번 더 확인합니다. A가 채워 둔 설명이 있으면 그대로 돌려줍니다. 여전히 비어 있을 때만 DB에서 읽고 캐시에 저장한 뒤 결과를 돌려줍니다.

## 서버가 두 대라면 어디까지 합쳐질까

서버마다 앱을 하나씩 띄우고 각 앱이 `Group`을 하나씩 만든다고 해 봅니다. 두 서버가 같은 캐시를 써도 진행 중인 조회 기록은 따로 갖습니다. 앞에서 `a`와 `b`를 따로 만들었을 때와 같습니다.

두 서버가 머그잔 요청을 50건씩 받습니다. 어느 쪽도 캐시를 채우기 전에 양쪽 다 DB 조회를 시작합니다. 각 서버에서 나머지 49건이 그 조회를 기다리면 DB 조회는 두 서버를 합쳐 `1 + 1 = 2`건입니다.

서버마다 한 건씩만 보내도 DB가 버겁다면 여러 서버가 함께 쓰는 캐시에서 순서를 정할 수 있습니다. [USENIX NSDI 2013 논문 3.2.1절](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf#page=4)에 나온 캐시 서버는 같은 키를 [채울 권한](/posts/cache-stale-fill/)을 한 앱에 주면 잠시 다른 앱에는 주지 않았습니다. 권한을 받지 못한 앱은 조금 기다렸다가 캐시를 다시 읽었습니다. Redis에서는 `SET NX`로 권한을 나타내는 키를 한 앱만 만들게 합니다. 이 키를 지울 때 생기는 문제는 [redis-unlock](/posts/redis-unlock/)에서 다룹니다.

연구진은 조회가 자주 몰리는 키들을 골라 일주일 동안 조사했습니다. 이 키들이 캐시에 없을 때 발생한 DB 조회만 셌습니다. 캐시를 채울 권한을 따로 두지 않았을 때는 가장 바쁜 순간에 초당 17,000건이 몰렸습니다. 권한을 제한했을 때는 최고치가 초당 1,300건으로 줄었습니다.
