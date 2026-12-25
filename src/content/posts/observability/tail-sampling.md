---
title: "느린 요청을 골라 남기는 테일 샘플링"
description: "OpenTelemetry Collector가 느린 결제를 고를 때 120ms 만에 끝난 주문 조회까지 남기는 이유를 살펴봅니다."
category: observability
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "결제를 한 건씩 독립적으로 10% 확률로 뽑으면 느린 다섯 건을 모두 놓칠 확률은 약 59%입니다."
  - "테일 샘플링은 같은 트레이스의 스팬을 모은 뒤 걸린 시간이나 오류를 보고 트레이스를 고릅니다."
  - "느린 결제와 짧은 주문 조회를 함께 고르려면 두 스팬이 결정 전에 같은 Collector에 도착해야 합니다."
tags: [테일 샘플링, 헤드 샘플링, OpenTelemetry, Collector, tail_sampling, 트레이스]
needs: [trace-context]
next: [collector-queue]
sources:
  - { t: "OpenTelemetry, Collector 설정과 검증", u: "https://opentelemetry.io/docs/collector/configuration/" }
  - { t: "Collector Contrib, 테일 샘플링 설정과 누락 원인", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/processor/tailsamplingprocessor/README.md" }
  - { t: "Collector Contrib, 트레이스에 걸린 시간을 비교하는 코드", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/processor/tailsamplingprocessor/internal/sampling/latency.go" }
  - { t: "Collector v0.167.0, debug 익스포터의 상세 출력", u: "https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector/v0.167.0/exporter/debugexporter/README.md" }
  - { t: "Collector Contrib, 트레이스 ID로 전송할 곳 고르기", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/exporter/loadbalancingexporter/README.md" }
---

오늘은 결제 다섯 건이 유난히 오래 걸렸습니다. 어디서 얼마나 걸렸는지 보려고 결제 과정을 기록한 트레이스를 찾습니다. 그런데 저장 비용을 줄이려고 열 건에 한 건꼴로만 트레이스를 남겨 뒀습니다. [결제 로그에 적힌 `trace_id`](/posts/logs-metrics-traces/)로 검색해 보니 하필 그 다섯 건이 다 빠졌습니다.

## 다섯 건이 다 빠질 확률은 얼마일까

결제 요청이 들어올 때마다 앞선 결과와 관계없이 10% 확률로 뽑습니다. 한 건이 빠질 확률은 90%입니다. 다섯 건이 다 빠질 확률은 0.9를 다섯 번 곱하면 나옵니다.

내 PC에서 Python 3.6 이상으로 계산합니다. 계산 결과인 0.59049를 [Python 문서의 백분율 형식](https://docs.python.org/3.15/library/string.html#format-specification-mini-language)으로 표시하면 아래와 같습니다.

```console
$ python3 -c 'print(f"{0.9 ** 5:.1%}")'
59.0%
```

느린 결제를 한 건이라도 찾을 확률보다 **한 건도 못 찾을 확률이 더 높습니다.**

요청이 시작될 때 트레이스를 남길지 정하는 방식이 [헤드 샘플링(head sampling)](https://opentelemetry.io/docs/concepts/sampling/)입니다. 결제 서버는 주문 서버를 호출할 때 [`traceparent` 헤더](/posts/trace-context/)의 `sampled` 플래그에 결정을 표시합니다. 이 헤더를 받은 주문 서버가 OpenTelemetry의 [`ParentBased` 기본 설정](https://opentelemetry.io/docs/specs/otel/trace/sdk/#parentbased)을 쓰면 결제 서버의 결정을 따릅니다.

그런데 결제가 시작될 때는 주문 조회에 얼마나 걸릴지 모릅니다.

## 주문 조회가 끝나고도 기다리는 이유

여러 서버의 기록을 모아 저장소로 보내는 프로그램이 OpenTelemetry Collector입니다. 이번에는 각 서버가 작업을 마치면 그 구간의 기록인 스팬을 Collector로 보냅니다.

501ms 이상 걸린 결제는 모두 남기고 싶습니다. 마침 결제 한 건에 800ms가 걸렸습니다. 그중 주문 조회는 120ms 만에 끝났습니다.

```seq
title: 같은 트레이스의 주문 조회 기록이 먼저 도착한 경우
desc: 501ms 이상 걸린 결제를 고릅니다.
actors: [주문 서버, 결제 서버, Collector]
msgs:
  - { from: 결제 서버, to: 주문 서버, t: 주문 조회 }
  - { from: 주문 서버, to: 결제 서버, t: 조회 결과, dash: true }
  - { from: 주문 서버, to: Collector, t: 주문 조회 120ms, tone: blue }
  - { note: 결제 처리 중, at: 결제 서버, tone: orange }
  - { from: 결제 서버, to: Collector, t: 결제 전체 800ms, tone: blue }
  - { gap: 첫 스팬을 받은 지 약 30초 }
  - { note: 두 스팬 모두 선택, at: Collector, tone: green }
```

먼저 도착한 스팬은 120ms라서 기준에 못 미칩니다. 이때 버리면 800ms 중 얼마를 주문 조회에 썼는지 알 수 없습니다.

그래서 Collector는 `trace_id`가 같은 스팬을 모아 뒀다가 트레이스 단위로 고릅니다. 이 방식을 **테일 샘플링(tail sampling)**이라고 합니다.

> [!WARNING]
> 결제 서버에서 10%만 뽑아 보내면 Collector는 나머지 90%를 살펴볼 수 없습니다. 여기서는 각 서버가 모든 요청의 스팬을 Collector까지 보냅니다. 전송량이 줄어드는 구간은 Collector에서 저장소까지입니다.

## 오류가 있거나 501ms 이상 걸린 결제를 남깁니다

`otlp` 수신기가 스팬을 받으면 `tail_sampling` 프로세서가 트레이스를 고릅니다. 익스포터는 고른 트레이스를 내보냅니다. 시험에서는 `debug` 익스포터로 터미널에 출력합니다.

`curl`이 설치된 내 리눅스 PC에서 [Collector Contrib v0.167.0](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.167.0)의 압축을 풉니다. `otelcol-contrib` 실행 파일이 있는 폴더를 `PATH`에 넣습니다. 스팬을 받을 4318번과 내부 지표를 내보낼 8888번 포트가 비어 있어야 합니다.

내 PC의 새 Bash 터미널에서 빈 폴더를 만들고 설정을 저장합니다. 시간 조건으로 뽑혔는지 확인하려고 세 번째 조건은 주석으로 남겨 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > collector.yaml <<'YAML'
receivers:
  otlp:
    protocols:
      http:
        endpoint: localhost:4318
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
      # - name: sample
      #   type: probabilistic
      #   probabilistic: {sampling_percentage: 10}
exporters:
  debug:
    verbosity: detailed
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [tail_sampling]
      exporters: [debug]
YAML
```

두 조건 중 하나만 맞아도 트레이스를 남깁니다. `status_code`는 스팬에 적힌 작업 상태를 봅니다. 주문 조회에 한 번 실패했다가 다시 시도해 결제에 성공했다고 해 봅니다. 첫 조회 스팬에 `ERROR`가 남아 있으면 결제 전체를 고릅니다.

`latency`는 모인 스팬 중 가장 이른 시작 시각과 가장 늦은 종료 시각의 차이를 봅니다. 위 결제는 800ms이니 주문 조회에 오류가 없어도 남습니다.

위 설정에서는 **501ms부터** 시간 조건을 통과합니다. Collector는 시간을 밀리초 정수로 버림한 뒤 500보다 커야 고릅니다. 그래서 500.9ms도 통과하지 못합니다([v0.167.0 `latency.go`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/processor/tailsamplingprocessor/internal/sampling/latency.go#L54-L57)).

세 번째 조건의 주석을 풀면 `probabilistic`이 `trace_id`를 기준으로 약 10%를 뽑습니다. 평소에 빨리 끝난 결제와 비교할 때 쓸 표본입니다.

세 조건을 모두 쓰면 평균 **55%**를 남기는 경우도 있습니다. 결제의 절반만 시간 조건을 통과하고 나머지는 오류 없이 끝났다고 해 봅니다. 느린 절반은 다 남기고 빠른 절반에서도 약 10%를 뽑습니다. 50% + 50% × 0.1 = 55%입니다.

## 120ms짜리 주문 조회도 남았는지 확인합니다

내 PC의 같은 터미널에서 세 번째 조건을 주석으로 둔 채 설정을 검사합니다. 검사를 통과하면 Collector를 실행합니다.

```bash
otelcol-contrib validate --config=collector.yaml &&
otelcol-contrib --config=collector.yaml
```

ID와 시작 시각은 [OpenTelemetry 전송 규약(OTLP) 예제](https://raw.githubusercontent.com/open-telemetry/opentelemetry-proto/v1.12.0/examples/trace.json)에서 가져왔습니다. 두 작업이 동시에 시작했다고 가정합니다. 1ms는 100만 나노초(ns)입니다. 종료 시각은 시작 시각에 각각 120 × 100만 ns와 800 × 100만 ns를 더해 구합니다.

Collector가 오류 없이 시작하면 내 PC의 다른 Bash 터미널에서 두 스팬을 한 번에 보냅니다.

```bash
start=1544712660000000000
curl -fsS --noproxy '*' -o /dev/null -H 'Content-Type: application/json' \
  --data-binary @- http://localhost:4318/v1/traces <<JSON
{"resourceSpans":[{"scopeSpans":[{"spans":[
  {
    "traceId":"5b8efff798038103d269b633813fc60c",
    "spanId":"eee19b7ec3c1b174", "parentSpanId":"eee19b7ec3c1b173",
    "name":"order-lookup",
    "startTimeUnixNano":"$start", "endTimeUnixNano":"$((start + 120000000))"
  },
  {
    "traceId":"5b8efff798038103d269b633813fc60c",
    "spanId":"eee19b7ec3c1b173", "name":"payment",
    "startTimeUnixNano":"$start", "endTimeUnixNano":"$((start + 800000000))"
  }
]}]}]}
JSON
```

약 30초 뒤 내 PC의 첫 터미널을 봅니다. 아래는 v0.167.0의 `debug` 익스포터 문서에 나온 형식을 따른 출력 예시입니다.

```text
...
    Trace ID       : 5b8efff798038103d269b633813fc60c
    Parent ID      : eee19b7ec3c1b173
    ID             : eee19b7ec3c1b174
    Name           : order-lookup
...
    Trace ID       : 5b8efff798038103d269b633813fc60c
    Parent ID      :
    ID             : eee19b7ec3c1b173
    Name           : payment
...
```

결제(`payment`)와 주문 조회(`order-lookup`)의 `Trace ID`가 같습니다. 결제의 `ID`가 주문 조회의 `Parent ID`에도 보입니다. 800ms짜리 결제를 고르면서 120ms짜리 주문 조회까지 남겼습니다. 내 PC의 첫 터미널에서 Ctrl+C로 Collector를 종료합니다.

## 800ms 만에 끝났는데 왜 30초를 기다릴까

Collector는 앞으로 스팬이 몇 개 더 올지 모릅니다. 그래서 기본 설정에서는 **첫 스팬을 받은 때부터** 약 30초를 기다립니다. 이 대기 시간이 `decision_wait`입니다. 시간이 되면 그때까지 모인 기록으로 결정합니다.

이번에는 결제 서버의 전송이 밀려 주문 조회 스팬만 제때 도착했다고 해 봅니다. 오류도 없고 120ms밖에 안 걸려서 시험 설정에서는 이 트레이스를 버립니다. 그 결정이 메모리에 남아 있는 동안에는 뒤늦게 온 800ms짜리 결제 스팬도 버립니다.

기본 설정에서는 그 결정마저 밀려나면 늦게 온 스팬을 처음 본 것처럼 다시 모읍니다. 30초 동안 결제 스팬만 모이면 시간 조건을 통과해 결제만 남습니다.

`decision_cache`에 결정을 따로 보관하면 해당 ID가 캐시에 있는 동안 늦은 스팬도 앞선 결정을 따릅니다. `sampled_cache_size`는 남긴 ID 수, `non_sampled_cache_size`는 버린 ID 수의 상한입니다. 기본값은 둘 다 0이라 캐시를 쓰지 않습니다.

오래 기다릴수록 더 많은 스팬을 메모리에 쌓아 둬야 합니다. Collector 한 대에 매초 새로운 `trace_id`가 2,000개씩 들어오는 경우를 봅니다.

```bars
title: 초당 새 트레이스 2,000건을 받을 때 대기 시간별 필요량
desc: 초당 들어오는 건수에 대기 시간(초)을 곱한 값입니다.
rows:
  - { t: 10초, v: 20000, label: "2만 건", tone: blue }
  - { t: 20초, v: 40000, label: "4만 건", tone: blue }
  - { t: 30초, v: 60000, label: "6만 건", tone: red }
foot: 한 대의 기본 상한은 5만 건이라 30초 동안 들어오는 6만 건을 다 담지 못합니다.
```

`num_traces`는 메모리에 둘 트레이스 수의 상한입니다. 기본값인 5만 건은 25초면 찹니다. 기본 설정에서는 새 트레이스가 들어올 때 가장 오래된 트레이스부터 밀려납니다. 처음 들어온 결제는 30초를 채우기도 전에 사라집니다.

Collector는 결정을 내리기도 전에 버린 트레이스 수를 셉니다. 이 지표가 `otelcol_processor_tail_sampling_sampling_trace_dropped_too_early`입니다.

이 수가 계속 늘면 메모리 여유를 보고 시험 환경에서 `num_traces`를 늘립니다. 같은 5만 건이라도 스팬이 많고 각 스팬에 적힌 값이 길면 메모리를 더 씁니다.

대신 `decision_wait`를 20초로 줄이면 기다리는 동안 들어오는 트레이스가 4만 건으로 줄어듭니다. 다만 늦게 오는 스팬을 놓치기 쉽습니다. 조정한 뒤에는 같은 부하에서 이 지표가 더 늘지 않는지 봅니다.

## Collector를 두 대로 늘리면 어디로 보낼까

결제 스팬은 A에, 주문 조회 스팬은 B에 보냈다고 해 봅니다. 시험 설정에서 A는 800ms를 보고 결제를 남깁니다. B는 오류 없이 120ms 만에 끝난 조회를 버립니다. 결제는 찾았는데 정작 살펴보려던 주문 조회가 비어 있습니다.

이럴 때는 A와 B 앞에 스팬을 나눠 보내는 Collector를 둡니다. 앞단의 `load_balancing` 익스포터에 `routing_key: traceID`를 지정합니다. [v0.153.0부터](https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector-contrib/v0.167.0/CHANGELOG.md) 이름이 `loadbalancing`에서 `load_balancing`으로 바뀌었습니다.

앞단 Collector의 설정은 [v0.167.0 README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/exporter/loadbalancingexporter/README.md)의 예에서 값만 바꾼 것입니다. `collector-a`와 `collector-b`는 A와 B의 주소입니다. 시험망이라 TLS를 끕니다.

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: localhost:4318
exporters:
  load_balancing:
    routing_key: traceID
    protocol:
      otlp:
        tls: {insecure: true}
    resolver:
      static:
        hostnames: [collector-a:4317, collector-b:4317]
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [load_balancing]
```

A와 B는 시험망의 서버 두 대에서 하나씩 띄웁니다. 한 PC에서 셋을 함께 띄우면 포트가 겹칩니다. 각 서버에서 앞 절의 `collector.yaml`의 `protocols` 아래에 `grpc: {endpoint: 0.0.0.0:4317}`을 더해 실행합니다. 앞단은 내 PC에서 `otelcol-contrib validate`로 검사한 뒤 실행합니다.

주문 조회 스팬을 A로 보낸 뒤 **전송 대상 목록이 그대로라면** 같은 `trace_id`의 결제 스팬도 A로 보냅니다. 두 스팬이 도착하는 사이에 증설이나 재배포로 목록이 바뀌면 전송 대상이 달라질 수 있습니다.

시험 환경에서는 10% 표본 추출을 끕니다. B가 조회 스팬을 표본으로 남기면 두 스팬이 갈라진 줄 모를 수 있습니다. 이번에는 앞 절의 `curl`을 고쳐 스팬을 하나씩 두 번 앞단의 4318번으로 보냅니다. 첫 요청의 `spans`에는 주문 조회만, 둘째 요청에는 결제만 남깁니다. 약 30초 뒤 A와 B의 터미널을 봅니다. 두 스팬이 결정 전에 한곳에 모였다면 한쪽에만 `order-lookup`과 `payment`가 함께 나오고 다른 쪽에는 아무것도 나오지 않습니다. 끝나면 세 터미널에서 Ctrl+C로 Collector를 멈춥니다.
