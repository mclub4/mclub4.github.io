---
title: "Prometheus는 왜 직접 값을 가져갈까"
description: "대기 중인 작업이 0건일 때와 앱이 응답하지 않을 때를 Prometheus가 어떻게 구별하는지 살펴봅니다."
category: observability
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "프로메테우스는 앱에 주기적으로 값을 요청합니다. 앱이 응답하지 않아도 수집에 실패했다는 기록을 남길 수 있습니다."
  - "수집에 성공하면 `up`은 1, 실패하면 0입니다. 대상 목록에서 빠진 앱에는 더 이상 요청하지 않습니다."
  - "수집 사이에 끝나는 작업은 Pushgateway에 마지막 성공 시각을 남겨 두면 다음 수집 때 읽을 수 있습니다."
tags: [Prometheus, pull, push, up, Pushgateway, OTLP]
needs: [metric-types]
next: [staleness]
sources:
  - { t: "Prometheus가 수집할 때 기록하는 지표", u: "https://prometheus.io/docs/concepts/jobs_instances/" }
  - { t: "Prometheus 수집 간격과 서비스 디스커버리 설정", u: "https://prometheus.io/docs/prometheus/latest/configuration/configuration/" }
  - { t: "Prometheus에서 Pushgateway를 쓰는 경우", u: "https://prometheus.io/docs/practices/pushing/" }
  - { t: "Prometheus 3.0에서 바뀐 OTLP 수신 옵션", u: "https://github.com/prometheus/prometheus/blob/v3.0.0/CHANGELOG.md#L19" }
  - { t: "Prometheus HTTP API의 OTLP 수신 경로와 실행 옵션", u: "https://prometheus.io/docs/prometheus/latest/querying/api/#otlp-receiver" }
---

작업 대기 건수 그래프가 한동안 0을 가리킵니다. 잠시 뒤 선이 아예 끊깁니다. 여전히 기다리는 작업이 없는 걸까요? 아니면 앱이 멈춘 걸까요?

## 앱이 알려 준 0은 무슨 뜻일까

[작업 건수를 세는 앱](/posts/metric-types/)에서 대기 건수만 표시하도록 했습니다. 앱이 `/metrics` 요청에 돌려줄 내용을 화면에 찍어 봅니다.

```console
$ python3 app.py /metrics
# TYPE worker_jobs_queued gauge
worker_jobs_queued 0
```

마지막 줄의 0은 기다리는 작업이 한 건도 없다는 뜻입니다. 앱이 멈췄다면 이 한 줄조차 받을 수 없습니다. 그럼 값을 받지 못했다는 기록은 누가 남길까요?

## 값을 요청한 쪽이 성공과 실패를 기록합니다

프로메테우스(Prometheus)는 앱의 지표를 모아 시간순으로 저장하는 프로그램입니다. 웹 브라우저가 페이지를 열 때처럼 앱에 HTTP 요청을 보냅니다. 기본으로 요청하는 경로는 `/metrics`입니다.

이렇게 값을 가져가는 방식을 **pull**이라고 합니다. 한 번 요청해서 값을 읽어 오는 일을 스크레이프(scrape)라고 합니다. 수집 간격은 프로메테우스의 `scrape_interval` 설정으로 정합니다.

```seq
title: 대기 건수가 0일 때와 수집이 실패할 때
actors: [프로메테우스, 앱]
msgs:
  - { from: 프로메테우스, to: 앱, t: GET /metrics }
  - { from: 앱, to: 프로메테우스, t: 대기 중인 작업 0건, dash: true }
  - { note: "up = 1", at: 프로메테우스, tone: green }
  - { gap: 다음 수집 전에 앱이 멈춤 }
  - { from: 프로메테우스, to: 앱, t: GET /metrics, lost: true, tone: red }
  - { note: "up = 0", at: 프로메테우스, tone: red }
```

앱의 출력에는 `up`이 없습니다. 프로메테우스가 수집할 때마다 직접 기록하는 지표입니다. 수집에 걸린 시간도 `scrape_duration_seconds`에 초 단위로 남깁니다.

앱은 요청이 올 때마다 현재 대기 건수만 알려 주면 됩니다. 프로메테우스의 주소도, 다음 수집 시각도 알 필요가 없습니다.

## 그래프가 끊기면 어디부터 볼까

프로메테우스 조회 화면에서 `up`을 입력합니다. 결과에서 `instance`는 수집 대상을 구별하는 표시입니다. 기본값은 앱의 주소와 포트 번호입니다. 그래프가 끊긴 시각에 해당 앱의 `up`을 확인합니다.

| 조회 결과 | 다음에 확인할 곳 |
| --- | --- |
| `up`이 1 | 앱의 `/metrics` 응답에 대기 건수가 있는지 봅니다. |
| `up`이 0 | 수집 대상(Targets) 화면에서 마지막 오류를 읽습니다. |
| 앱이 결과에 없음 | 수집 대상 목록에 앱이 남아 있는지 봅니다. |

앱이 꺼진 뒤에도 목록에 남아 있다면 다음 수집이 실패할 때 `up`이 0이 됩니다. 방화벽이 프로메테우스에서 앱으로 가는 연결을 막아도 결과는 같습니다. 이때는 프로메테우스를 앱과 같은 네트워크에 둘 수 있는지 살펴봅니다.

대상 목록은 어디서 올까요? 설정 파일에 주소를 하나씩 적어도 됩니다. 앱을 실행하는 서버 수가 자주 바뀐다면 쿠버네티스 같은 시스템에서 주소 목록을 자동으로 받아 옵니다. 이를 서비스 디스커버리(service discovery)라고 합니다.

목록에서 앱이 빠지면 프로메테우스는 그 앱에 더는 요청하지 않습니다. **수집을 시도하지 않았으니 새로 기록할 실패도 없습니다.** `up`이 0인 대상만 찾으면 이런 앱은 놓칩니다.

## 다음 수집 전에 작업이 끝나면 어떨까

매일 새벽 서비스 전체의 주문을 집계하는 프로그램이 있습니다. 이렇게 정해진 일을 한꺼번에 처리하고 끝나는 작업을 배치 작업이라고 합니다. 집계에 몇 초밖에 안 걸린다면 어떨까요? 프로메테우스가 다음 요청을 보낼 때는 이미 프로그램이 끝났을 수 있습니다.

이럴 때는 집계 프로그램이 종료 직전에 결과를 보냅니다. 이처럼 앱이 먼저 연결을 열고 값을 보내는 방식을 **push**라고 합니다. Pushgateway는 작업이 보낸 값을 맡아 두고 프로메테우스가 요청할 때 돌려주는 프로그램입니다.

```compare
title: 집계를 하루 건너뛰면 무엇이 달라질까
panels:
  - t: 어제
    tone: green
    steps:
      - 집계 성공 | 마지막 성공 시각을 Pushgateway에 보냄
      - 수집 성공 | 프로메테우스가 읽은 값은 어제 새벽
    note: "Pushgateway의 `up`은 1"
  - t: 오늘
    tone: orange
    steps:
      - 집계 누락 | 새로 보낸 값이 없음
      - 수집 성공 | 프로메테우스가 읽은 값은 여전히 어제 새벽
    note: "Pushgateway의 `up`은 1"
```

> [!WARNING]
> Pushgateway는 작업이 사라져도 마지막 값을 자동으로 지우지 않습니다. 여기서 `up`이 1이면 프로메테우스가 Pushgateway를 읽는 데 성공했다는 뜻입니다. 오늘 집계가 끝났는지 알려면 **마지막 성공 시각**이 오늘로 바뀌었는지 봅니다. 집계 작업을 없앨 때는 Pushgateway에 남은 값도 지웁니다.

## 프로메테우스에 직접 보낼 수도 있을까

OTLP는 오픈텔레메트리(OpenTelemetry)에서 지표 등을 보낼 때 쓰는 통신 규약입니다. 프로메테우스 2.47부터 OTLP로 보낸 지표를 직접 받을 수 있습니다. 기본으로는 수신 기능이 꺼져 있습니다.

| 프로메테우스 버전 | 수신 기능을 켜는 실행 옵션 |
| --- | --- |
| 2.x 중 2.47 이상 | `--enable-feature=otlp-write-receiver` |
| 3.0부터 | `--web.enable-otlp-receiver` |

앱은 `/api/v1/otlp/v1/metrics` 경로로 HTTP 요청을 보냅니다. 공식 문서는 전송량이 적은 경우에만 이 기능을 권합니다. OTLP로만 지표를 받으면 프로메테우스가 앱에 값을 요청할 일이 없습니다. 이 앱의 `up`도 생기지 않습니다.
