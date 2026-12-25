---
title: "힙 그래프가 계단처럼 오르다 툭 떨어지는 이유"
description: "G1에서 힙 그래프가 계단처럼 오르내리는 이유와 GC 멈춤이 p99에 미치는 영향을 살펴보고, 언제 메모리 누수를 의심할지 알아봅니다."
category: observability
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "G1이 Eden을 비우면 힙 사용량 그래프에 톱니가 생깁니다. 살아남은 객체가 old 영역에 쌓이면 사용량이 계단처럼 오르다가 Remark나 Mixed GC, Full GC 때 떨어질 수 있습니다."
  - "요청이 고르게 들어올 때 2초마다 80ms씩 멈추면 요청의 4%가 기다립니다. 처리 시간과 추가 대기를 무시하면 앱 밖에서 잰 응답 시간의 p99는 약 60ms 늘어납니다."
  - "부하가 비슷한데도 GC 후 old 사용량이 날마다 늘면 누수를 의심합니다. JDK 25의 ZGC는 힙 크기와 관계없이 GC 멈춤을 1ms 이하로 줄이는 게 목표입니다."
tags: [JVM, GC, G1, ZGC, 힙 메모리, Micrometer]
needs: [metric-types]
next: [p99, flame-graph]
sources:
  - { t: "JDK 25 GC 튜닝 가이드, G1 수집 주기와 기본값", u: "https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html" }
  - { t: "JDK 25 GC 튜닝 가이드, Z Garbage Collector", u: "https://docs.oracle.com/en/java/javase/25/gctuning/z-garbage-collector1.html" }
  - { t: "JDK 25 도구 문서, jstat", u: "https://docs.oracle.com/en/java/javase/25/docs/specs/man/jstat.html" }
  - { t: "Micrometer v1.18.1 소스, GC 지표 이름과 계산", u: "https://github.com/micrometer-metrics/micrometer/blob/v1.18.1/micrometer-core/src/main/java/io/micrometer/core/instrument/binder/jvm/JvmGcMetrics.java" }
  - { t: "JDK 25 소스, G1 메모리 풀과 수집기 이름", u: "https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1MonitoringSupport.cpp" }
---

Java 앱의 힙 사용량이 잘게 오르내리며 계단처럼 높아집니다. 몇 칸 오르다 툭 떨어질 때 응답 시간의 99백분위수(p99)가 치솟습니다. 메모리가 새는 걸까요?

## jstat으로 GC 전후를 비교합니다

힙은 자바 가상 머신(JVM)이 객체를 저장하는 메모리입니다. GC(garbage collection)는 앱에서 더는 참조할 수 없는 객체의 공간을 회수합니다.

서버에서 앱과 같은 계정으로 `jcmd`를 실행해 프로세스 번호를 찾습니다. `jstat -gcutil`에 이 번호를 넣으면 영역별 사용률(%)과 GC 횟수가 나옵니다.

JDK 25 jstat 문서의 예시를 줄였습니다. 250ms 간격으로 일곱 번 잰 값입니다. 문서에 수집기 이름은 없습니다.

```console
$ jstat -gcutil 21891 250 7
  S0     S1     E      O    ...   YGC     YGCT  ...
  0.00  97.02  70.31  66.80 ...      7    0.300 ...
  0.00  97.02  86.23  66.80 ...      7    0.300 ...
  0.00  97.02  96.53  66.80 ...      7    0.300 ...
 91.03   0.00   1.98  68.19 ...      8    0.378 ...
 91.03   0.00  15.82  68.19 ...      8    0.378 ...
...
```

`E`는 새 객체를 담는 Eden, `S0`과 `S1`은 살아남은 객체를 잠시 두는 survivor의 사용률입니다. Eden과 survivor를 합쳐 young이라고 합니다. 여기서 공간을 회수하는 일이 young GC입니다. `O`는 오래 살아남은 객체가 모이는 old의 사용률입니다.

세 번째와 네 번째 측정 사이에 young GC 횟수(`YGC`)가 7회에서 8회로 늘었습니다. 70%에서 96%까지 오른 Eden 사용률은 1.98%로 떨어졌습니다. old 사용률은 66.80%에서 68.19%로 올랐습니다.

`YGCT`는 young GC에 쓴 누적 시간(초)입니다. 이번에는 0.378 − 0.300 = 0.078초, 곧 78ms가 걸렸습니다.

## G1은 왜 톱니와 계단을 만들까요

JDK 25는 CPU 2개 이상과 물리 메모리 1792MB 이상을 감지하면 기본으로 G1을 씁니다. G1은 힙을 같은 크기의 구역(region)으로 나누고, 각 region을 Eden, survivor, old 가운데 하나로 씁니다.

새 객체는 보통 Eden에, 아주 큰 객체는 old에 바로 둡니다. Eden이 차면 G1은 앱 스레드를 모두 멈추고 young GC를 합니다. 이런 멈춤을 stop-the-world(STW)라고 합니다.

살아 있는 객체를 survivor나 old로 복사해 Eden을 비웁니다. Eden이 차고 비면서 톱니가 생기고, old에 객체가 쌓이면 계단이 생깁니다. 아래는 Mixed GC까지 이어지는 예입니다.

```cycle
title: G1이 old 영역을 비우는 주기
center: G1 수집 주기
steps:
  - Young-Only | young GC가 되풀이되고 old가 쌓임
  - Concurrent Start | 기준 비율에 닿으면 살아 있는 객체 표시 시작
  - Remark, Cleanup | STW 멈춤, 완전히 빈 region 회수
  - Mixed GC | STW 멈춤, Eden과 old region을 함께 비움
```

old 점유량이 기준을 넘으면 G1은 young GC 때 표시를 시작하고, 앱이 다시 돌아도 표시를 이어 갑니다. 이 기준을 IHOP(Initiating Heap Occupancy Percent)라고 합니다. 초기값은 45%이고, 이후에는 표시 시간과 old 할당 속도에 맞춰 조정합니다. [G1 가이드](https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-g1-garbage-collector1.html)는 old 영역의 45%라고 쓰지만, JDK 25 [구현](https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1Policy.cpp#L165-L175)은 현재 확보한 힙 전체(region 수 × region 크기)를 기준으로 계산합니다.

Mixed GC는 기본 목표 8회에 나눠 old region을 비웁니다. 이때 계단이 툭 떨어질 수 있습니다. 표시 중 메모리가 바닥나면 힙 전체를 압축하는 Full GC가 일어날 수 있고 대개 오래 걸립니다. GC 로그에서 `Pause Full (G1 Compaction Pause)`를 찾습니다.

## Eden과 old를 따로 그립니다

Spring Boot Actuator는 JVM 지표에 Micrometer를 씁니다. Micrometer 1.18.1의 기본 설정에서 Prometheus 메모리 사용량 지표는 `jvm_memory_used_bytes`입니다.

`id`는 메모리 풀 이름입니다. G1에서는 `G1 Eden Space`, `G1 Survivor Space`, `G1 Old Gen`입니다. Grafana에서 old만 그려 봅니다.

```promql
jvm_memory_used_bytes{area="heap", id="G1 Old Gen"}
```

이 게이지는 수집 시점의 사용량을 보여 줍니다. 톱니 주기가 2초라면 15초는 7.5주기입니다. 정확히 15초마다 수집하면 두 지점만 번갈아 읽습니다. 힙 전체를 그리면 Eden의 변동이 old의 계단을 가릴 수 있습니다.

## 2초마다 80ms씩 멈추면 p99는 얼마나 늘까요

`jvm_gc_pause_seconds`의 `gc` 레이블을 봅니다. young GC와 Mixed GC는 `G1 Young Generation`, Full GC는 `G1 Old Generation`입니다.

Remark와 Cleanup도 앱을 멈추지만, Micrometer는 이 알림(`gc="G1 Concurrent GC"`, `cause="No GC"`)을 [`jvm_gc_concurrent_phase_time_seconds`에 기록합니다](https://github.com/micrometer-metrics/micrometer/blob/v1.18.1/micrometer-core/src/main/java/io/micrometer/core/instrument/binder/jvm/JvmMemory.java#L39-L45). 그래서 아래 식의 멈춤 비율에는 이 두 멈춤이 들어가지 않습니다.

`instance`마다 JVM이 하나라고 가정합니다. 최근 5분간 누적 멈춤 시간(초)의 초당 증가량을 더해 멈춤 비율을 추정합니다.

```promql
sum by (instance) (rate(jvm_gc_pause_seconds_sum[5m]))
```

young GC로 2초마다 80ms씩 멈추면 멈춤 비율은 0.08 ÷ 2 = 4%입니다. 요청이 고르게 들어오면 4%가 이때 도착합니다. 응답 시간은 앱 밖에서 재고 처리 시간과 추가 대기는 무시합니다.

```spans
title: 2초 가운데 80ms를 멈출 때
axis: { from: 0, to: 2000, step: 500, unit: ms }
rows:
  - t: 앱 스레드
    bars:
      - { from: 0, to: 1920, t: 요청 처리, tone: green }
      - { from: 1920, to: 2000, t: STW, tone: red }
  - t: 늦어지는 요청
    bars: [{ from: 1920, to: 2000, t: 대기, tone: orange }]
```

대기 시간은 0~80ms에 고르게 퍼집니다. 전체 요청의 1%는 기다린 요청의 4분의 1입니다. 가장 느린 1%는 80 × 3/4 = 60ms 이상 기다립니다. 따라서 p99는 약 60ms 늘어납니다.

10초마다 80ms씩 멈추면 0.8%만 기다립니다. 이때 [p99](/posts/p99/)는 그대로이고 p99.9에 지연이 나타납니다.

## 바닥이 계속 오르면 누수를 의심합니다

Mixed GC는 old 일부만 비웁니다. GC 직후에도 회수할 객체가 남을 수 있습니다.

`jvm_gc_live_data_size_bytes`에는 GC로 old 사용량이 줄거나 Full GC가 끝났을 때의 old 사용량이 남습니다. 레이블이 같은 시계열끼리 하루 전 값을 빼 봅니다.

```promql
jvm_gc_live_data_size_bytes - jvm_gc_live_data_size_bytes offset 1d
```

캐시가 다 찰 때까지는 며칠간 그래프의 바닥이 오를 수 있습니다. 아래 예처럼 부하가 비슷한 시간대끼리 비교하고, 어느 높이에서 멈추는지 봅니다.

```compare
title: Mixed GC 뒤의 바닥
desc: 비슷한 부하에서 하루에 한 번씩 본 값입니다.
panels:
  - t: 정상
    tone: green
    steps:
      - 1일째 | 1.2GiB
      - 2일째 | 1.3GiB
      - 3일째 | 1.3GiB
    note: 캐시가 다 차고 멈췄습니다.
  - t: 누수 의심
    tone: red
    steps:
      - 1일째 | 1.2GiB
      - 2일째 | 1.5GiB
      - 3일째 | 1.8GiB
    note: 하루에 0.3GiB씩 오릅니다.
```

오른쪽 예만으로 누수를 단정할 수는 없습니다. 여유 공간이 줄면 Full GC가 잦아질 수 있습니다. GC 후에도 새 객체를 담을 곳이 없고 힙도 더 늘릴 수 없으면 `OutOfMemoryError`가 날 수 있습니다.

## ZGC는 앱이 실행되는 동안에도 힙을 비웁니다

ZGC(`-XX:+UseZGC`)는 시간이 오래 걸리는 작업을 앱과 동시에 처리합니다. 힙 크기와 관계없이 GC 멈춤을 1ms 이하로 줄이는 게 목표입니다. 그래서 힙이 떨어지는 때와 앱이 멈추는 때가 G1처럼 겹치지 않습니다.

JDK 24부터 ZGC는 세대형만 지원합니다. 메모리 풀은 `ZGC Young Generation`과 `ZGC Old Generation`입니다.

`jvm_gc_pause_seconds`의 `gc` 값은 `ZGC Minor Pauses`와 `ZGC Major Pauses`입니다. `jvm_gc_concurrent_phase_time_seconds`에는 멈춤을 포함한 수집 주기 전체 시간이 쌓입니다.

대신 ZGC는 수집하는 동안 앱이 새로 만들 객체를 담을 여유가 힙에 있어야 합니다. 힙이 차면 새 객체를 만들려는 스레드는 공간이 생길 때까지 기다립니다. JDK 25 문서는 최대 힙 크기(`-Xmx`)를 가장 중요한 조정 항목으로 꼽습니다. ZGC로 바꾼 뒤에도 p99가 치솟으면 힙 여유부터 확인합니다.
