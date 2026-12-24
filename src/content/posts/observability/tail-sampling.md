---
title: "느린 요청을 골라 남기는 테일 샘플링"
description: "OpenTelemetry Collector가 느린 결제를 고를 때 120ms 만에 끝난 주문 조회까지 남기는 이유를 살펴봅니다."
category: observability
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "요청이 들어올 때 10%를 뽑으면 느린 요청이 하나도 안 뽑힐 수 있습니다."
  - "테일 샘플링은 같은 요청의 스팬을 모은 뒤 걸린 시간과 오류를 보고 트레이스를 고릅니다."
  - "같은 요청의 스팬은 결정을 내리기 전에 Collector 한 대에 모여야 합니다."
tags: [테일 샘플링, 헤드 샘플링, OpenTelemetry, Collector, tail_sampling, 트레이스]
needs: [trace-context]
next: [flame-graph]
sources:
  - { t: "OpenTelemetry, 헤드 샘플링과 테일 샘플링", u: "https://opentelemetry.io/docs/concepts/sampling/" }
  - { t: "Collector Contrib, 테일 샘플링 설정과 누락 원인", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/processor/tailsamplingprocessor/README.md" }
  - { t: "Collector Contrib, 트레이스에 걸린 시간을 비교하는 코드", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/processor/tailsamplingprocessor/internal/sampling/latency.go" }
  - { t: "Collector Contrib, 버전별 변경 기록", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/CHANGELOG.md" }
  - { t: "Collector Contrib, 트레이스 ID로 전송할 곳 고르기", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/exporter/loadbalancingexporter/README.md" }
---

오늘은 결제 다섯 건이 유난히 오래 걸렸습니다. 어디서 얼마나 걸렸는지 보려고 결제 과정을 기록한 트레이스를 찾습니다. 그런데 저장 비용을 줄이려고 열 건에 한 건꼴로만 트레이스를 남겨 뒀습니다. [결제 로그에 적힌 `trace_id`](/posts/logs-metrics-traces/)로 검색해 보니 하필 그 다섯 건이 다 빠졌습니다.

## 다섯 건이 다 빠질 확률은 얼마일까

결제 요청이 들어올 때마다 10% 확률로 뽑습니다. 앞선 요청이 뽑혀도 다음 요청이 뽑힐 확률은 그대로입니다. 한 건이 빠질 확률은 90%입니다. 다섯 건이 다 빠질 확률은 0.9를 다섯 번 곱하면 나옵니다.

```console
$ python3 -c 'print(f"{0.9 ** 5:.1%}")'
59.0%
```

느린 결제를 한 건이라도 찾을 확률보다 **한 건도 못 찾을 확률이 더 높습니다.** 하루에 결제가 몇 건이든 그중 느린 결제가 다섯 건이라면 계산은 같습니다.

요청이 시작될 때 트레이스를 남길지 정하는 방식이 헤드 샘플링(head sampling)입니다. 결제 서버가 주문 서버를 호출할 때도 이 결정이 따라갑니다. [`traceparent` 헤더](/posts/trace-context/)의 `sampled` 플래그에 표시해 보냅니다. 주문 서버가 OpenTelemetry의 `ParentBased` 기본 설정을 쓰면 결제 서버의 결정을 따릅니다.

그런데 주문 조회가 평소보다 오래 걸릴지는 호출하고 나서야 압니다. 느린 결제를 골라 남기려면 언제 결정해야 할까요?

## 주문 조회가 끝나고도 기다리는 이유

여러 서버의 기록을 모아 저장소로 보내는 프로그램이 OpenTelemetry Collector입니다. 이번에는 각 서버가 작업을 마치면 그 구간의 기록인 스팬을 Collector로 보냅니다.

500ms가 넘게 걸린 결제는 모두 남기고 싶습니다. 마침 결제 한 건에 800ms가 걸렸습니다. 그중 주문 조회는 120ms 만에 끝났습니다.

```seq
title: 주문 조회 기록이 먼저 도착한 경우
actors: [주문 서버, 결제 서버, Collector]
msgs:
  - { from: 결제 서버, to: 주문 서버, t: 주문 조회 }
  - { from: 주문 서버, to: 결제 서버, t: 조회 결과, dash: true }
  - { from: 주문 서버, to: Collector, t: 주문 조회 120ms, tone: blue }
  - { note: 결제 처리 중, at: 결제 서버, tone: orange }
  - { from: 결제 서버, to: Collector, t: 결제 전체 800ms, tone: blue }
  - { gap: 첫 스팬을 받은 지 30초 }
  - { note: 두 스팬 모두 보관, at: Collector, tone: green }
```

먼저 도착한 스팬만 보면 120ms라서 기준에 못 미칩니다. 이때 조회 기록을 버리면 어떻게 될까요? 뒤늦게 결제 기록을 받아도 800ms 중 얼마를 주문 조회에 썼는지 알 길이 없습니다.

그래서 Collector는 `trace_id`가 같은 스팬을 모아 뒀다가 트레이스 단위로 고릅니다. 이 방식을 **테일 샘플링(tail sampling)**이라고 합니다.

> [!WARNING]
> 결제 서버에서 여전히 10%만 뽑아 보낸다면 Collector는 나머지 90%를 살펴볼 수 없습니다. 여기서는 모든 요청의 스팬을 Collector까지 보냅니다. 전송량이 줄어드는 구간은 Collector에서 저장소까지입니다.

## 오류가 났거나 500ms를 넘긴 결제는 남깁니다

프로세서(processor)는 Collector에서 데이터를 가공합니다. 여기서는 OpenTelemetry Collector Contrib v0.167.0을 씁니다. `tail_sampling` 프로세서에 트레이스를 고를 조건 세 가지를 설정합니다.

```yaml
processors:
  tail_sampling:
    decision_wait: 30s
    num_traces: 50000
    policies:
      - name: errors
        type: status_code
        status_code: {status_codes: [ERROR]}
      - name: slow
        type: latency
        latency: {threshold_ms: 500}
      - name: sample
        type: probabilistic
        probabilistic: {sampling_percentage: 10}
```

위 설정은 프로세서를 정의한 부분입니다. 실제로 쓰려면 `service.pipelines.traces` 아래 `processors` 목록에도 `tail_sampling`을 넣습니다.

이 예에서는 세 조건 중 하나만 맞아도 트레이스를 남깁니다. `status_code`가 보는 값은 스팬에 적힌 작업 상태입니다. 주문 조회에 한 번 실패했다가 다시 시도해 결제에 성공했다고 해 봅니다. 첫 조회 스팬에 `ERROR`가 남아 있으면 결제 전체를 저장합니다.

`latency`는 모인 스팬 중 가장 이른 시작 시각과 가장 늦은 종료 시각의 차이를 봅니다. 위 결제는 800ms이니 주문 조회에 오류가 없어도 남습니다.

정확히 500ms가 걸렸다면 어떨까요? 위처럼 상한을 두지 않으면 v0.156.0에서는 500ms도 골랐습니다. v0.157.0부터는 500보다 커야 합니다. 이때 밀리초로 환산한 뒤 소수점 아래를 버리고 비교합니다. 그래서 500.9ms도 시간 조건에는 못 미칩니다. 501ms부터 통과합니다.

세 번째 조건인 `probabilistic`은 나머지 결제를 10% 확률로 뽑습니다. 평소에 빨리 끝난 결제와 비교할 때 쓸 표본입니다.

그럼 전체 결제 중 몇 퍼센트를 저장할까요? 절반은 1초가 걸리고 나머지 절반은 오류 없이 금방 끝났다고 해 봅니다. 느린 절반은 모두 남기고 빠른 절반에서도 10%를 뽑습니다. 평균을 내면 전체의 55%입니다.

## 800ms 만에 끝났는데 왜 30초를 기다릴까

스팬에는 작업이 시작되고 끝난 시각이 적혀 있습니다. 하지만 Collector는 앞으로 스팬이 몇 개 더 올지 모릅니다. 그래서 **첫 스팬을 받은 때부터** 일정 시간을 기다립니다. 이 대기 시간이 `decision_wait`이고 기본값은 30초입니다. 시간이 되면 그때까지 모인 기록으로 결정합니다.

가령 주문 조회 스팬이 도착한 뒤 결제 서버의 전송이 한동안 밀렸다고 해 봅니다. Collector가 결정할 때까지 주문 조회만 와 있다면 보이는 시간은 120ms뿐입니다. 10% 표본에서도 빠졌다면 이 트레이스는 버립니다. 그 결정이 메모리에 남아 있는 동안에는 800ms짜리 결제 스팬이 뒤늦게 와도 다시 고르지 않습니다.

그렇다면 넉넉히 기다리면 될까요? 오래 기다릴수록 더 많은 스팬을 메모리에 쌓아 둬야 합니다. Collector 한 대에 매초 새로운 `trace_id`가 2,000개씩 들어오는 경우를 봅니다.

```bars
title: 초당 2,000건씩 들어올 때 대기 시간별 트레이스 수
rows:
  - { t: 10초, v: 20000, label: "2만 건", tone: blue }
  - { t: 20초, v: 40000, label: "4만 건", tone: blue }
  - { t: 30초, v: 60000, label: "6만 건", tone: red }
foot: 기본 설정으로 한 대가 메모리에 둘 수 있는 트레이스는 5만 건입니다.
```

`num_traces`는 메모리에 둘 트레이스 수의 상한입니다. 기본값은 50,000입니다. 위 예에서는 25초면 5만 건이 찹니다. 기본 설정대로라면 새 트레이스가 들어올 때 가장 오래된 트레이스부터 밀려납니다. 처음 들어온 결제는 30초를 채우기도 전에 사라집니다.

Collector는 결정을 내리기도 전에 버린 트레이스 수를 셉니다. 이 지표가 `otelcol_processor_tail_sampling_sampling_trace_dropped_too_early`입니다.

이 수가 계속 늘면 메모리에 여유가 있는지 보고 `num_traces`를 올립니다. 같은 5만 건이라도 한 건에 스팬이 많고 각 스팬에 적힌 값이 길면 메모리를 더 씁니다. `decision_wait`를 줄이면 결정을 앞당길 수 있습니다. 다만 그만큼 늦게 오는 스팬을 놓치기 쉽습니다.

## Collector를 두 대로 늘리면 어디로 보낼까

한 대로 감당하기 어려워 두 대로 나눠 받기로 했습니다. 결제 스팬은 A에, 주문 조회 스팬은 B에 보냈다고 해 봅니다. A는 800ms를 보고 결제를 남깁니다. B에 도착한 120ms짜리 조회는 10% 표본에 들지 못하면 사라집니다. 결제는 찾았는데 정작 살펴보려던 주문 조회가 비어 있습니다.

이럴 때는 A와 B 앞에 스팬을 나눠 보내는 Collector를 둡니다. Collector에서 데이터를 내보내는 부분을 익스포터(exporter)라고 합니다. 앞단의 `load_balancing` 익스포터에 `routing_key: traceID`를 지정합니다. v0.153.0부터 이름이 `loadbalancing`에서 `load_balancing`으로 바뀌었습니다.

이제 앞단에서 주문 조회 스팬을 A로 보냈다면 같은 `trace_id`의 결제 스팬도 A로 보냅니다.

시험 환경에서는 확률로 뽑는 세 번째 조건을 잠시 빼고 확인합니다. 두 스팬이 갈라졌는데도 B가 우연히 조회 기록을 남기면 문제를 놓칠 수 있기 때문입니다. 800ms 걸린 결제의 트레이스를 열어 120ms짜리 주문 조회도 있는지 봅니다.
