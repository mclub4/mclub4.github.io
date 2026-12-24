---
title: "로그, 메트릭, 트레이스는 각각 무엇을 답할까"
description: "결제가 느려진 시각을 그래프에서 찾고, 요청 하나를 골라 어디서 왜 기다렸는지 확인합니다."
category: observability
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "메트릭은 지금 이상이 있는지 숫자로 보여 줍니다."
  - "트레이스는 요청 하나가 어디서 시간을 썼는지 보여 줍니다."
  - "트레이스의 `trace_id`로 로그를 찾으면 그때 무슨 일이 있었는지 읽을 수 있습니다."
tags: [로그, 메트릭, 트레이스, trace_id, OpenTelemetry, 카디널리티]
needs: []
next: [metric-types, prometheus-rate, p99]
sources:
  - { t: "Google SRE Workbook, Monitoring", u: "https://sre.google/workbook/monitoring/" }
  - { t: "OpenTelemetry, Observability primer", u: "https://opentelemetry.io/docs/concepts/observability-primer/" }
  - { t: "OpenTelemetry, Trace Context in non-OTLP Log Formats", u: "https://opentelemetry.io/docs/specs/otel/compatibility/logging_trace_context/" }
  - { t: "OpenTelemetry가 하는 일", u: "https://opentelemetry.io/docs/what-is-opentelemetry/" }
  - { t: "Prometheus, Metric and label naming", u: "https://prometheus.io/docs/practices/naming/" }
---

“결제 버튼을 누르면 한참 뒤에야 완료 화면이 떠요.” 오후 두 시쯤 이런 연락이 왔습니다. 결제 기록을 열어 보니 한 줄 한 줄 모두 성공입니다. 어디부터 봐야 할까요?

## 느린 결제가 얼마나 늘었을까

성공한 결제도 오래 걸릴 수 있습니다. 결제에 2초 이상 걸린 건수를 분마다 세어 봅니다. 아래는 매분 100건씩 결제가 끝난 예시입니다.

`payment.log`에는 결제 한 건이 한 줄씩 들어 있습니다. `jq`는 항목별로 이름과 값을 적은 JSON 형식의 자료를 읽는 도구입니다. `duration_ms`는 결제에 걸린 시간을 밀리초(ms)로 적은 값입니다. 1초가 1,000밀리초이니 2,000 이상인 줄만 고릅니다. 그런 다음 결제가 끝난 시각(`minute`)이 같은 줄끼리 모아 셉니다.

```console
$ jq -r 'select(.duration_ms >= 2000) | .minute' payment.log | sort | uniq -c
      1 13:59
      2 14:00
     30 14:01
```

왼쪽이 건수입니다. 14시 1분에 끝난 결제 100건 중 **30건**이 2초 이상 걸렸습니다. 1분 전에는 2건뿐이었습니다.

이렇게 시간에 따라 기록한 숫자를 **메트릭**이라고 합니다. 매번 파일을 다 읽을 필요는 없습니다. 프로그램이 느린 결제 건수를 세고 있으면 그 숫자만 주기적으로 읽어도 됩니다. 요청마다 긴 기록을 보관하고 검색하는 데 비해 비용이 적게 듭니다.

이 메트릭을 그래프로 그리면 14시 1분에 선이 가파르게 올라갑니다. 결제 건수 자체가 들쭉날쭉하다면 전체 결제 중 느린 결제의 비율을 봅니다. 이 비율이 평소보다 높은 상태로 몇 분간 이어지면 알림을 받도록 해 둡니다.

## 결제에 걸린 3초를 어디서 썼을까

그래프에 찍힌 30이라는 숫자만 봐서는 어느 결제가 느렸는지 모릅니다. 이제 요청 하나가 어떤 작업을 거쳤고 각 작업에 얼마나 걸렸는지 봅니다. 이 기록이 **트레이스**입니다.

트레이스 검색 화면에서 14시 1분에 끝난 결제 중 2초 이상 걸린 요청을 찾습니다. 그중 하나를 열면 아래처럼 작업마다 막대가 하나씩 보입니다. 주문 조회나 카드 승인처럼 시작과 끝이 있는 작업 한 구간을 스팬(span)이라고 합니다.

```spans
title: 결제 요청을 받은 뒤 흐른 시간
axis: { from: 0, to: 3000, step: 1000, unit: ms }
rows:
  - t: 결제 전체
    bars: [{ from: 0, to: 3000, t: "3,000ms", tone: ink }]
  - t: 주문 조회
    bars: [{ from: 100, to: 2600, t: "2,500ms", tone: orange }]
  - t: 카드 승인
    bars: [{ from: 2600, to: 2900, t: "300ms", tone: blue }]
```

맨 위 막대에 아래 두 작업이 모두 들어 있습니다. 세 막대의 시간을 더하면 같은 시간을 두 번 세게 됩니다. 카드 승인은 0.3초 만에 끝났습니다. 우선 2.5초가 걸린 주문 조회를 살펴봅니다.

## 주문을 읽는 데 2.5초나 걸렸을까

로그는 프로그램이 그때 무슨 일을 했는지 글로 남긴 기록입니다. 14시 1분에 끝난 결제만 100건이니 시각만 보고 한 건을 고르기는 어렵습니다.

트레이스마다 고유한 번호가 붙습니다. 이 번호가 `trace_id`입니다. 트레이스 화면에서 이 값을 복사해 로그에서 찾습니다.

```console
$ id=4bf92f3577b34da6a3ce929d0e0e4736
$ jq --arg id "$id" 'select(.trace_id == $id)' payment.log
{
  "minute": "14:01",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "duration_ms": 3000,
  "msg": "DB 연결이 모두 사용 중이라 대기",
  "wait_ms": 2400
}
```

주문을 읽으려면 주문 내역을 보관하는 데이터베이스(DB)에 연결해야 합니다. 이 프로그램은 연결을 여러 개 미리 열어 두고 돌려 씁니다. 마침 다른 요청들이 전부 쓰고 있어서 하나가 빌 때까지 **2.4초**를 기다렸습니다.

2.5초에서 대기 시간을 빼면 0.1초밖에 남지 않습니다. 다른 느린 결제에서도 같은 대기 기록이 보이는지 확인합니다.

## 로그와 트레이스를 어떻게 이어 둘까

위 예시처럼 메시지와 대기 시간에 각각 이름을 붙여 기록하면 구조화된 로그라고 합니다. 문구가 바뀌어도 `wait_ms`가 큰 줄만 골라 볼 수 있습니다. 여기에 지금 처리 중인 요청의 `trace_id`도 따로 적습니다.

결제 서버가 주문 서버에 조회를 부탁할 때도 같은 `trace_id`를 넘깁니다. 양쪽이 이 값을 로그에 적으면 한 번의 검색으로 두 서버의 기록을 찾을 수 있습니다.

OpenTelemetry는 이런 기록을 남기는 데 쓰는 표준과 도구 모음입니다. 서버끼리 `trace_id`를 주고받도록 돕습니다. 메트릭, 트레이스, 로그를 모아 아래와 같은 도구로 보내는 일도 합니다.

| 기록 | 저장하고 찾아볼 때 쓰는 도구 |
| --- | --- |
| 메트릭 | Prometheus, VictoriaMetrics |
| 트레이스 | Tempo, Jaeger |
| 로그 | Loki, Elasticsearch |

트레이스를 전부 저장하면 비용이 많이 듭니다. 그래서 일부만 골라 저장하는 곳도 있습니다. 이걸 [샘플링(sampling)](https://opentelemetry.io/docs/concepts/sampling/)이라고 합니다.

일부만 저장하면 찾으려던 느린 요청의 트레이스가 없을 수도 있습니다. 이런 요청을 놓치지 않으려면 오류가 났거나 오래 걸린 요청의 트레이스는 남기도록 조건을 정합니다.

## 메트릭에도 ID를 붙이면 어떨까

Prometheus에서는 결제 건수를 카드와 이체로 나눠 셀 수 있습니다. 이때 붙이는 `method="card"` 같은 표시를 라벨(label)이라고 합니다. 메트릭 이름과 라벨 조합이 같은 값을 시간순으로 늘어놓으면 시계열 하나가 됩니다.

```compare
title: 1만 명이 카드와 이체를 한 번씩 썼다면
panels:
  - t: 결제 수단만
    tone: green
    list:
      - 카드 1만 건
      - 이체 1만 건
    note: 시계열 2개
  - t: 사용자 ID도 추가
    tone: orange
    list:
      - 첫 사용자 카드 1건, 이체 1건
      - 둘째 사용자 카드 1건, 이체 1건
      - 나머지 9,998명도 각각 2개
    note: 시계열 2만 개
```

한 메트릭에서 서로 다른 라벨 조합의 수를 카디널리티라고 합니다. 시계열이 늘면 그만큼 메모리와 저장 공간이 더 듭니다.

> [!WARNING]
> 사용자 ID나 `trace_id`는 메트릭 라벨에서 뺍니다. 특히 `trace_id`를 붙이면 결제 요청이 올 때마다 새 시계열이 생깁니다.
