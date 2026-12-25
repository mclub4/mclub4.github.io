---
title: "10번 연속 실패했는데 왜 서킷 브레이커가 안 열릴까"
description: "배송 조회가 1초에 한 번씩 실패할 때 Resilience4j가 몇 건을 세고 언제 다음 호출을 막는지 확인합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Resilience4j는 집계 범위 안의 성공과 실패를 합쳐 최소 호출 수를 채워야 실패율과 느린 호출 비율을 계산합니다."
  - "최근 5초에 최소 10건이 필요한데 1초에 한 건씩만 끝나면, 계속 실패해도 5건밖에 남지 않습니다."
  - "최소 호출 수를 채운 상태에서 두 비율 중 하나라도 기준 이상이면 서킷 브레이커가 열려 새 호출을 막습니다."
tags: [서킷 브레이커, Resilience4j, 실패율, sliding window, Half Open]
needs: [retry-storm]
next: [bulkhead, overload-shed]
sources:
  - { t: "Resilience4j 공식 문서, 서킷 브레이커의 설정과 기본값", u: "https://resilience4j.readme.io/docs/circuitbreaker" }
  - { t: "Resilience4j 2.4.0, 집계 범위와 최소 호출 수, 두 비율의 판정", u: "https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerMetrics.java" }
  - { t: "Resilience4j 2.4.0, 초 단위로 기록을 빼고 더하는 코드", u: "https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-core/src/main/java/io/github/resilience4j/core/metrics/SlidingTimeWindowMetrics.java" }
  - { t: "Resilience4j 2.4.0, 호출 허용과 상태 전환", u: "https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerStateMachine.java" }
  - { t: "Resilience4j 2.4.0 시험 코드, Half Open에서 다시 열리거나 닫히는 경우", u: "https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/test/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerStateMachineTest.java" }
---

쇼핑몰에서 배송 조회를 누를 때마다 ‘배송 정보를 불러오지 못했습니다’가 뜹니다. 택배사에 보낸 요청이 벌써 열 번 연속 실패했습니다. 실패율이 50%에 이르면 잠시 요청을 멈추도록 해 뒀습니다. 그런데 열한 번째 요청도 택배사로 나갑니다.

## 열 번 실패했는데 다섯 건만 남았습니다

주문 서버는 택배사의 배송 조회 API를 부르기 전에 서킷 브레이커를 거칩니다. 서킷 브레이커는 최근 호출 결과를 보고 다음 호출을 보낼지 정합니다. 닫혀 있으면(`CLOSED`) 호출을 보내고, 열리면(`OPEN`) 새 호출을 거절합니다.

여기서는 자바 라이브러리 [Resilience4j 2.4.0](https://github.com/resilience4j/resilience4j/releases/tag/v2.4.0)으로 만든 서킷 브레이커 하나만 봅니다. 처음에는 기록이 비어 있습니다. [재시도](/posts/retry-storm/) 없이 1초에 한 건씩 조회가 끝날 때마다 실패를 기록합니다.

[공식 문서의 설정 예시](https://resilience4j.readme.io/docs/circuitbreaker)처럼 최근 5초 동안 적어도 10건이 쌓여야 실패율을 계산하도록 해 봅니다. 이때 10건이 `minimumNumberOfCalls`, 곧 최소 호출 수입니다. 성공과 실패를 합쳐서 셉니다.

```bits
title: 열 번째 실패를 기록한 순간
desc: 첫 실패가 난 시각을 0초로 잡았습니다. 한 칸에 실패가 한 건씩 있습니다.
rows:
  - label: 최근 5초
    cells: [0초, 1초, 2초, 3초, 4초, 5초, 6초, 7초, 8초, 9초]
    groups:
      - { n: 5, t: 집계에서 빠진 5건 }
      - { n: 5, t: "남은 5건, 판정 보류", tone: orange }
  - label: 최근 10초
    cells: [0초, 1초, 2초, 3초, 4초, 5초, 6초, 7초, 8초, 9초]
    groups:
      - { n: 10, t: "10건 중 10건 실패, 실패율 100%", tone: red }
foot: 최소 호출 수가 10건이고 실패율 기준이 50%면 최근 10초를 볼 때만 다음 호출을 막습니다.
```

시간 기준(`TIME_BASED`)으로 집계하면 결과를 기록한 시각에 따라 1초씩 묶습니다. 최근 5초를 볼 때는 5초에 여섯 번째 실패가 들어오면서 0초에 기록한 첫 실패가 빠집니다. 열 번째 실패를 기록한 9초에는 5초부터 9초까지 다섯 칸만 셉니다.

이렇게 새 결과가 들어오거나 시간이 흐르면서 달라지는 집계 범위를 슬라이딩 윈도우라고 합니다. **1초에 한 건씩 끝난다면 아무리 기다려도 5초 안에 10건이 모이지 않습니다.**

## 실패율 자리에 왜 -1이 찍힐까

실패율을 읽는 함수 `getFailureRate()`는 최소 호출 수를 채우지 못하면 `-1`을 돌려줍니다. 앞에서 본 실패 열 건을 넣고 실패율을 읽어 봅니다. `tryAcquirePermission()`으로는 다음 호출을 허용하는지도 확인합니다.

[JDK 21](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/InstantSource.html)과 [JBang](https://www.jbang.dev/documentation/jbang/latest/installation.html)을 준비합니다. JBang은 처음 실행할 때 [`//DEPS`](https://www.jbang.dev/documentation/jbang/latest/script-directives.html)에 적힌 라이브러리를 내려받습니다. 내 PC의 Bash에서 빈 작업 폴더를 만들고 그 안에 파일을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > Window.java <<'JAVA'
//DEPS io.github.resilience4j:resilience4j-circuitbreaker:2.4.0
import io.github.resilience4j.circuitbreaker.*;
import java.time.*;
import static java.util.concurrent.TimeUnit.SECONDS;

public class Window {
    static long second;

    public static void main(String[] args) {
        InstantSource time = () -> Instant.ofEpochSecond(second);
        var config = CircuitBreakerConfig.custom()
            .clock(time.withZone(ZoneOffset.UTC))
            .slidingWindowType(CircuitBreakerConfig.SlidingWindowType.valueOf(args[0]))
            .slidingWindowSize(Integer.parseInt(args[1]))
            .minimumNumberOfCalls(10)
            .failureRateThreshold(50)
            .slowCallDurationThreshold(Duration.ofSeconds(2))
            .slowCallRateThreshold(50)
            .permittedNumberOfCallsInHalfOpenState(3)
            .build();
        var cb = CircuitBreaker.of("delivery", config);
        for (int i = 0; i < 10; i++) {
            second = i;
            cb.acquirePermission();
            cb.onError(0, SECONDS, new RuntimeException());
        }
        var m = cb.getMetrics();
        System.out.println(m.getNumberOfBufferedCalls() + " "
            + m.getNumberOfFailedCalls() + " " + m.getFailureRate() + " "
            + cb.getState() + " " + cb.tryAcquirePermission());

        if (args.length < 3) return;
        second += 61;
        for (char result : args[2].toCharArray()) {
            cb.acquirePermission();
            if (result == 'F') cb.onError(0, SECONDS, new RuntimeException());
            else cb.onSuccess(result == 'L' ? 3 : 0, SECONDS);
            System.out.println(result + " " + cb.getState());
        }
    }
}
JAVA
```

택배사에 요청을 보내지 않고 `onError`로 실패를 한 건씩 기록합니다. Resilience4j [2.3.0부터](https://github.com/resilience4j/resilience4j/blob/v2.4.0/RELEASENOTES.adoc)는 설정에서 시계를 지정할 수 있습니다. 예제의 시계는 `second`를 1씩 늘릴 때마다 1초씩 갑니다. 이 시계는 창을 기본값인 `SYNCHRONIZED` 방식으로 관리할 때만 시간 기준 창에 쓰입니다. `slidingWindowSynchronizationStrategy`를 `LOCK_FREE`로 바꾸면 2.4.0은 [시스템 시계를 씁니다](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerMetrics.java#L189-L199).

내 PC의 같은 폴더에서 집계 방식과 크기(`slidingWindowSize`)를 차례로 지정합니다. 아래는 [집계 코드](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerMetrics.java)에 따라 계산한 표준 출력 예시입니다.

```console
$ jbang run --quiet Window.java TIME_BASED 5
5 5 -1.0 CLOSED true
```

앞의 두 숫자는 집계한 5건 중 5건이 실패했다는 뜻입니다. 그 옆의 `-1.0`은 아직 실패율을 계산하지 않았다는 표시입니다. 서킷 브레이커는 여전히 닫혀 있고(`CLOSED`) 열한 번째 호출도 허용합니다(`true`).

## 최근 10초와 최근 100건은 어떻게 다를까

같은 PC의 작업 폴더에서 집계 범위를 10초로 늘린 뒤, 횟수 기준(`COUNT_BASED`)으로도 확인합니다. 같은 집계 코드로 계산한 출력 예시입니다.

```console
$ jbang run --quiet Window.java TIME_BASED 10
10 10 100.0 OPEN false
$ jbang run --quiet Window.java COUNT_BASED 100
10 10 100.0 OPEN false
```

두 경우 모두 열 번째 결과를 기록할 때 실패율이 `10 ÷ 10 = 100%`입니다. 기준인 50% 이상이라 서킷 브레이커가 열립니다. 열 번째 호출은 이미 끝났고 **열한 번째 호출부터 거절합니다**(`false`).

횟수 기준에서 100건은 보관할 수 있는 최대 건수입니다. 예제에서는 최소 호출 수를 10건으로 정했으니 100건이 다 찰 때까지 기다리지 않습니다. Resilience4j의 [기본 설정](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/CircuitBreakerConfig.java)에서는 최근 100건을 보고 최소 호출 수도 100건입니다.

이미 100건이 쌓여 있다면 새 결과가 들어올 때마다 가장 오래된 한 건을 뺍니다. 앞선 100건이 전부 성공했고 그 뒤 열 번 연속 실패했다면 성공 90건이 남습니다. 이때 실패율은 `10 ÷ 100 = 10%`에 그칩니다.

다시 빈 기록에서 시작해 배송 조회가 2초에 한 번씩 실패한다고 해 봅니다. 최근 10초에는 5건만 남습니다. 횟수 기준이라면 첫 실패에서 `2 × 9 = 18`초 뒤에 열 번째 실패가 쌓입니다.

조회 간격이 길어져도 최근 결과를 그대로 쓰려면 횟수 기준을 고릅니다. 오래전 실패를 빼고 싶다면 시간 기준을 고릅니다. 이때는 조회가 가장 뜸한 시간대에도 집계 구간 안에 최소 호출 수가 모이는지 확인합니다. 서버마다 서킷 브레이커를 따로 둔다면 서버 한 대가 집계 구간 안에 최소 호출 수를 채우는지 확인합니다.

## 성공해도 느리면 따로 셉니다

예제에서 `slowCallDurationThreshold`는 2초입니다. 호출이 끝났을 때 걸린 시간이 2초를 **넘어야** 느린 호출로 셉니다. 정확히 2초면 세지 않습니다. 이 설정은 [호출의 제한 시간](/posts/deadline-budget/)과 달라서 2초가 지나도 호출을 중단하지 않습니다.

최근 10건이 모두 성공했는데 다섯 건은 1초씩, 나머지 다섯 건은 3초씩 걸렸다고 해 봅니다. 실패율은 0%입니다. 느린 호출 비율은 `5 ÷ 10 = 50%`로 예제의 기준(`slowCallRateThreshold`)과 같습니다. 최소 10건을 채웠으므로 이때도 서킷 브레이커가 열립니다.

실패한 호출도 느릴 수 있습니다. 첫 호출이 3초 만에 실패하면 실패와 느린 호출 양쪽에 한 건씩 더합니다. 전체 호출 수는 한 건입니다.

## 다시 보낸 세 건이 모두 성공해도 열릴 수 있습니다

서킷 브레이커가 열리면 기본 설정에서는 60초 동안 새 호출을 막습니다. 그 시간이 지난 뒤 첫 호출이 들어올 때 `HALF_OPEN`으로 바뀝니다. 택배사 API가 회복했는지 확인하려고 일부 호출만 허용하는 상태입니다.

예제에서는 `permittedNumberOfCallsInHalfOpenState`를 3으로 정했습니다. 앞서 실패한 열 건은 빼고 새로 허용한 세 건만 셉니다. 이때 판정에 필요한 건수는 최소 호출 수와 허용 건수 중 작은 쪽입니다. 여기서는 `min(10, 3) = 3`건입니다. 세 건을 이미 보냈다면 결과가 다 나올 때까지 추가 호출은 거절합니다.

세 번째 인수를 주면 예제의 시계를 61초 앞으로 돌려 대기 시간 60초를 넘깁니다. 인수의 한 글자가 호출 한 건의 결과입니다. `F`는 즉시 실패, `S`는 즉시 성공, `L`은 3초 만에 성공입니다.

같은 PC의 작업 폴더에서 세 건의 결과를 바꿔 가며 실행합니다. 아래는 [상태 전환 코드](https://github.com/resilience4j/resilience4j/blob/v2.4.0/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerStateMachine.java)에 따라 각 결과를 기록한 뒤의 상태를 적은 출력 예시입니다.

```console
$ jbang run --quiet Window.java COUNT_BASED 100 FSS
10 10 100.0 OPEN false
F HALF_OPEN
S HALF_OPEN
S CLOSED
$ jbang run --quiet Window.java COUNT_BASED 100 SLL
10 10 100.0 OPEN false
S HALF_OPEN
L HALF_OPEN
L OPEN
```

`FSS`에서는 첫 호출이 실패해도 세 번째 결과까지 기다립니다. 실패율은 `1 ÷ 3 ≈ 33.3%`이고 느린 호출은 없습니다. 두 비율 모두 50% 미만이라 다시 닫히고 다음 배송 조회를 허용합니다.

`SLL`에서는 세 건 모두 성공했습니다. 그런데 두 건이 느려서 느린 호출 비율이 `2 ÷ 3 ≈ 66.7%`입니다. 세 번째 성공을 기록하는 순간 다시 열려 다음 배송 조회를 막습니다.
