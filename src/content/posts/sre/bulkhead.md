---
title: "추천 API가 느린데 왜 결제까지 멈출까"
description: "추천 두 건이 웹 서버의 스레드를 다 차지했을 때, 추천을 한 건만 허용하면 결제가 언제 시작되는지 확인합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "추천과 결제가 같은 스레드 풀을 쓸 때 추천 응답을 기다리느라 스레드가 다 차면 결제 요청은 대기열에 남습니다."
  - "웹 스레드 두 개 중 하나만 추천 응답을 기다리도록 두 번째 추천을 바로 생략하면 그 스레드가 다음 차례인 결제를 맡을 수 있습니다."
  - "추천 전용 풀을 따로 둬도 웹 스레드가 그 자리에서 결과를 기다리면 결제가 다시 밀릴 수 있습니다."
tags: [벌크헤드, Bulkhead, Resilience4j, 스레드 풀, 세마포어, 동시성]
needs: [littles-law, deadline-budget, breaker-window]
next: [rate-scope, overload-shed]
sources:
  - { t: "Microsoft Azure 아키텍처 센터, 호출 대상별로 자원을 나누는 벌크헤드 패턴", u: "https://learn.microsoft.com/en-us/azure/architecture/patterns/bulkhead" }
  - { t: "Google SRE 책, 요청이 오래 걸릴 때 스레드와 대기열에 생기는 일", u: "https://sre.google/sre-book/addressing-cascading-failures/" }
  - { t: "Resilience4j 공식 문서, 두 가지 벌크헤드와 설정값", u: "https://resilience4j.readme.io/docs/bulkhead" }
  - { t: "Resilience4j 2.4.0, 세마포어에서 호출을 허용하거나 거절하는 코드", u: "https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/internal/SemaphoreBulkhead.java" }
  - { t: "Resilience4j 2.4.0, 전용 풀에 작업을 넣고 거절을 알리는 코드", u: "https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/internal/FixedThreadPoolBulkhead.java" }
---

쇼핑몰에서 손님 두 명이 상품 페이지를 열었습니다. 두 화면 모두 ‘함께 많이 산 상품’ 자리가 한참 동안 비어 있습니다. 그사이 세 번째 손님이 장바구니에서 결제 버튼을 눌렀는데 화면이 넘어가지 않습니다. 결제 서버에는 그 손님의 요청이 들어온 기록조차 없습니다.

## 결제 요청은 어디까지 왔을까

세 요청 모두 같은 웹 서버까지는 왔습니다. 상품 페이지를 열면 웹 서버가 추천 API를 호출해 함께 보여 줄 상품을 받아 옵니다. 결제할 때는 추천 목록이 필요 없으니 곧장 결제 서버를 부릅니다.

웹 서버에서 요청을 맡아 코드를 실행하는 단위가 스레드입니다. 여러 요청에 돌려 쓸 스레드를 모아 둔 곳을 스레드 풀이라고 합니다. 여기서는 스레드 하나가 요청을 맡으면 응답을 보낼 때까지 그 일만 합니다.

웹 서버에 스레드가 두 개뿐이라고 해 봅니다. 둘 다 일하는 중이면 새 요청은 대기열에서 순서를 기다립니다.

```compare
title: 추천 응답이 한 건도 오지 않았을 때
desc: 웹 스레드 두 개로 상품 조회 두 건과 뒤이어 온 결제 한 건만 처리합니다.
panels:
  - t: 추천 두 건 허용
    tone: orange
    list:
      - 스레드 A는 첫 번째 추천 응답 대기
      - 스레드 B는 두 번째 추천 응답 대기
    note: 결제는 웹 서버 대기열에 남습니다.
  - t: 추천 한 건 허용
    tone: green
    list:
      - 스레드 A는 첫 번째 추천 응답 대기
      - 스레드 B는 두 번째 추천을 생략하고 결제 시작
    note: 두 번째 손님에게는 상품만 보여 줍니다.
foot: 한도를 넘긴 추천은 기다리지 않고 바로 생략합니다.
```

추천 응답을 기다리는 동안에는 CPU가 한가해도 스레드가 다음 요청을 맡지 못합니다. 두 스레드가 모두 추천 응답을 기다린다면 **결제 요청은 아직 웹 서버의 대기열에 있습니다.** 결제 서버에 기록이 없는 이유입니다.

## 추천 응답이 오기 전에 결제가 시작될까

자바 라이브러리 [Resilience4j 2.4.0](https://github.com/resilience4j/resilience4j/releases/tag/v2.4.0)으로 그림의 두 경우를 비교합니다. 실제로 상품을 조회하거나 결제하지는 않습니다. `reply.join()`에서 추천 응답을 기다리고, `reply.complete(null)`로 응답이 왔다고 알립니다.

첫 번째 호출은 추천입니다. **두 번째 호출이 추천인지 결제인지** 확인할 때까지 첫 번째 응답을 미뤄 둡니다.

[JDK 21](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/Executors.html)과 [JBang](https://www.jbang.dev/documentation/jbang/latest/installation.html)을 준비합니다. JBang은 [`//DEPS`](https://www.jbang.dev/documentation/jbang/latest/script-directives.html)에 적힌 라이브러리를 처음 실행할 때 내려받습니다. 내 PC의 Bash에서 빈 작업 폴더를 만들고 예제를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > Shop.java <<'JAVA'
//JAVA 21
//DEPS io.github.resilience4j:resilience4j-bulkhead:2.4.0
import io.github.resilience4j.bulkhead.*;
import java.time.Duration;
import java.util.concurrent.*;

public class Shop {
    public static void main(String[] args) throws Exception {
        var config = BulkheadConfig.custom()
            .maxConcurrentCalls(Integer.parseInt(args[0]))
            .maxWaitDuration(Duration.ZERO).build();
        var rec = Bulkhead.of("recommend", config);
        var reply = new CompletableFuture<Void>();
        var starts = new LinkedBlockingQueue<String>();
        Runnable product = () -> {
            try {
                rec.executeRunnable(() -> {
                    starts.add("추천");
                    reply.join();
                });
            } catch (BulkheadFullException e) {
                System.out.println("추천 생략");
            }
        };

        try (var web = Executors.newFixedThreadPool(2)) {
            try {
                web.execute(product);
                String first = starts.take();
                web.execute(product);
                web.execute(() -> starts.add("결제"));
                String second = starts.take();
                System.out.println("추천 응답 전: " + first + ", " + second);
            } finally {
                reply.complete(null);
            }
        }
    }
}
JAVA
```

`web`은 웹 스레드 두 개를 담은 풀입니다. `starts`에는 추천이나 결제 호출을 시작할 때 이름을 넣습니다. [`take()`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/LinkedBlockingQueue.html#take())는 이름이 들어올 때까지 기다렸다가 하나를 꺼냅니다. 첫 추천이 시작된 뒤에 두 번째 상품 조회와 결제를 차례로 풀에 넣습니다.

내 PC의 같은 작업 폴더에서 추천을 두 건까지 허용합니다. 아래는 [자바의 고정 크기 풀](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/Executors.html#newFixedThreadPool(int))과 [Resilience4j의 호출 허용 코드](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/internal/SemaphoreBulkhead.java)에 따라 적은 표준 출력 예시입니다.

```console
$ jbang run --quiet Shop.java 2
추천 응답 전: 추천, 추천
```

두 번째 이름도 `추천`입니다. 남은 스레드는 `2 - 2 = 0`개입니다. 마지막에 `reply.complete(null)`을 실행해야 스레드가 대기열에서 결제 요청을 꺼낼 수 있습니다.

## 두 번째 추천은 기다리지 않고 건너뜁니다

한 기능이 자원을 다 차지하지 못하게 기능별로 몫을 나누는 방식을 **벌크헤드(bulkhead)**라고 합니다. 예제에서는 추천을 호출하기 직전에 `rec`에서 허가를 받습니다. 동시에 내줄 수 있는 허가 수를 제한하는 장치가 세마포어입니다.

허가를 받은 웹 스레드가 직접 추천 API를 호출하고, 호출이 끝나면 허가를 돌려줍니다. 그래서 두 상품 조회가 같은 `rec`을 써야 합니다. 요청마다 새로 만들면 한도를 한 건으로 낮춰도 각자 허가를 하나씩 받습니다.

허가가 하나뿐이어도 두 번째 요청이 허가를 기다리면 그동안 웹 스레드가 다시 다 찹니다. 하나는 추천 응답을 기다리고 다른 하나는 추천을 시작할 허가를 기다립니다.

`maxWaitDuration`은 허가를 기다릴 수 있는 시간입니다. 이미 시작한 [호출의 제한 시간](/posts/deadline-budget/)은 따로 정합니다. 예제에서는 허가 대기 시간을 [기본값인 0초](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/BulkheadConfig.java#L33-L34)로 뒀습니다.

허가가 없으면 [`executeRunnable`](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/Bulkhead.java#L245-L254)이 추천 코드를 실행하기 전에 `BulkheadFullException`을 던집니다. 웹 서버는 이 예외를 받으면 추천을 빼고 상품 페이지를 돌려줍니다.

같은 PC의 작업 폴더에서 동시에 보낼 수 있는 추천 요청 수(`maxConcurrentCalls`)만 1로 바꿔 다시 확인합니다. 아래는 [세마포어가 호출을 거절하는 코드](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/internal/SemaphoreBulkhead.java#L161-L170)에 따라 예상한 표준 출력입니다.

```console
$ jbang run --quiet Shop.java 1
추천 생략
추천 응답 전: 추천, 결제
```

이번에는 `추천` 뒤에 `결제`가 찍힙니다. 두 번째 상품 조회를 마친 스레드가 결제를 맡았습니다. 다만 세마포어는 추천 호출 수만 제한합니다. **결제 전용 스레드를 예약해 두지는 않습니다.** 앞에 다른 요청이 많이 쌓이면 결제도 기다립니다.

## 추천 전용 풀을 두면 어디서 기다릴까

이번에는 조금 늦더라도 두 번째 손님에게 추천 상품을 보여 주려고 합니다. Resilience4j의 `ThreadPoolBulkhead`로 추천 작업을 전용 풀에 맡깁니다. 그러면 첫 번째 추천이 끝날 때까지 두 번째 작업을 그 풀의 대기열에 둘 수 있습니다.

추천용 스레드 수와 대기열 크기를 각각 1로 고정합니다. 내 PC의 같은 Bash에서 새 작업 폴더를 만들고 추천 세 건을 넣는 예제를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > Pool.java <<'JAVA'
//JAVA 21
//DEPS io.github.resilience4j:resilience4j-bulkhead:2.4.0
import io.github.resilience4j.bulkhead.*;
import java.util.concurrent.*;

public class Pool {
    public static void main(String[] args) throws Exception {
        var config = ThreadPoolBulkheadConfig.custom()
            .coreThreadPoolSize(1).maxThreadPoolSize(1).queueCapacity(1).build();
        var reply = new CompletableFuture<Void>();
        Runnable request = () -> { reply.join(); };
        try (var pool = ThreadPoolBulkhead.of("recommend", config)) {
            try {
                pool.submit(request);
                pool.submit(request);
                System.out.println("대기 " + pool.getMetrics().getQueueDepth());
                pool.submit(request);
            } catch (BulkheadFullException e) {
                System.out.println(e.getClass().getSimpleName());
            } finally {
                reply.complete(null);
            }
        }
    }
}
JAVA
```

내 PC의 새 작업 폴더에서 실행합니다. 아래는 [전용 풀의 대기열 길이와 거절 처리 코드](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/internal/FixedThreadPoolBulkhead.java)에 맞춰 적은 표준 출력 예시입니다.

```console
$ jbang run --quiet Pool.java
대기 1
BulkheadFullException
```

첫 번째 추천은 전용 스레드가 맡고 두 번째는 대기열에 들어갑니다. `getQueueDepth()`는 대기열에 있는 한 건만 셉니다. 실행 중인 작업 한 건과 대기 중인 작업 한 건을 합쳐 총 두 건까지 받습니다.

[기본 거절 정책](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-bulkhead/src/main/java/io/github/resilience4j/bulkhead/ThreadPoolBulkheadConfig.java#L58)에 따라 `submit`은 세 번째 추천 요청을 받으면 곧바로 `BulkheadFullException`을 던집니다. 작업을 맡긴 쪽에서 이 예외를 받아야 합니다.

> [!WARNING]
> `Pool.java`의 `reply.join()`은 추천 전용 스레드에서 실행합니다. 웹 스레드도 작업을 넘기자마자 [`join()`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/CompletableFuture.html#join())으로 결과를 기다리면 결제가 다시 밀립니다. 대기열에서 아직 시작도 못 한 두 번째 추천까지 웹 스레드를 하나 차지하기 때문입니다.

웹 서버가 비동기 응답을 지원한다면 추천 결과가 올 때 실행할 코드를 미리 등록합니다. 이 코드가 상품 페이지를 완성해 보내도록 하고 웹 스레드는 먼저 풀에 돌려줍니다.

시험 환경에서 추천 응답만 늦춘 뒤 상품 조회 두 건에 이어 시험용 결제를 한 건 보냅니다. 웹 서버 접수 기록에는 두 경우 모두 결제 요청이 남습니다. 그래서 **결제 서버에 요청이 도착한 시각이 첫 추천 응답보다 빠른지** 따로 확인합니다.
