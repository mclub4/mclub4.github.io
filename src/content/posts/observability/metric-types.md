---
title: "작업 건수는 카운터일까, 게이지일까"
description: "예제 앱의 /metrics에서 접수한 작업 수와 대기 중인 작업 수를 구별하고, 히스토그램에서 처리 시간을 읽습니다."
category: observability
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "지금까지 접수한 작업 수는 카운터로 세고, 지금 대기 중인 작업 수는 게이지로 잽니다."
  - "처리 시간이 어떻게 분포하는지 보려면 히스토그램을 씁니다."
  - "서머리로 구한 서버별 중앙값의 평균은 전체 작업의 중앙값과 다를 수 있습니다."
tags: [Prometheus, 카운터, 게이지, 히스토그램, 서머리]
needs: [logs-metrics-traces]
next: [prometheus-rate, histogram-quantile-error]
sources:
  - { t: "Prometheus 메트릭의 종류", u: "https://prometheus.io/docs/concepts/metric_types/" }
  - { t: "Prometheus 메트릭과 라벨 이름 짓기", u: "https://prometheus.io/docs/practices/naming/" }
  - { t: "Prometheus 히스토그램과 서머리", u: "https://prometheus.io/docs/practices/histograms/" }
  - { t: "Prometheus 메트릭 출력 형식", u: "https://prometheus.io/docs/instrumenting/exposition_formats/" }
---

작업을 한 건씩 꺼내 처리하는 앱의 `/metrics` 화면을 엽니다. 작업 건수가 한 줄에는 6, 다른 줄에는 2로 나옵니다. 다음 작업을 한 건 꺼내면 어느 숫자가 줄어들까요?

예제 앱에 작업 여섯 건을 넣고 먼저 마친 네 건의 처리 시간을 입력했습니다. 프로메테우스가 읽어 갈 [메트릭](/posts/logs-metrics-traces/)을 화면에 찍어 봅니다. 먼저 `# TYPE`으로 시작하는 줄의 맨 끝을 봅니다.

```console
$ python3 app.py /metrics
# TYPE worker_jobs_accepted_total counter
worker_jobs_accepted_total 6
# TYPE worker_jobs_queued gauge
worker_jobs_queued 2
# TYPE worker_job_duration_seconds histogram
worker_job_duration_seconds_bucket{le="0.25"} 2
worker_job_duration_seconds_bucket{le="0.5"} 3
worker_job_duration_seconds_bucket{le="+Inf"} 4
worker_job_duration_seconds_sum 1.875
worker_job_duration_seconds_count 4
```

## 작업을 꺼내면 2가 1로 줄어듭니다

첫 줄의 `counter`는 횟수를 누적해서 세는 **카운터**입니다. 이 앱은 작업을 접수할 때마다 1씩 더합니다. 작업을 꺼내도 접수한 건수는 그대로 6입니다. 새 작업이 들어와야 7로 늘어납니다.

이 앱을 다시 시작하면 카운터는 0부터 다시 셉니다. 최근에 초당 몇 건씩 들어왔는지 보려면 [`rate()` 함수](/posts/prometheus-rate/)를 씁니다. 이 함수는 카운터가 0으로 돌아간 경우도 고려합니다.

세 번째 줄의 `gauge`는 오르내리는 현재 값을 나타내는 **게이지**입니다. 이 앱의 게이지는 차례를 기다리는 작업이 대기열에 몇 건 남았는지 보여 줍니다. 대기열에서 한 건을 꺼내는 순간 길이가 2에서 1로 줄어듭니다.

## 네 건을 마쳤는데 왜 2, 3, 4가 다 나올까

마지막 `# TYPE` 줄에는 히스토그램(`histogram`)이 나옵니다. 히스토그램을 보면 처리 시간이 짧은 작업과 긴 작업이 각각 몇 건인지 알 수 있습니다. 예제에서 쓴 클래식 히스토그램은 이름 끝에 `_bucket`, `_sum`, `_count`를 붙여 여러 줄로 내보냅니다.

`_count`는 시간을 잰 작업 수입니다. 아직 기다리는 두 건은 빠집니다. `_sum`은 마친 네 건의 처리 시간을 모두 더한 값입니다. 네 건의 합계는 1.875초입니다.

그중 몇 건이 0.5초 안에 끝났을까요? `_bucket` 한 줄을 버킷이라고 합니다. 각 버킷은 `le`에 적힌 시간 안에 끝난 작업을 셉니다.

| 예제에 넣은 처리 시간 | 0.25초 이하 | 0.5초 이하 | 전체(`+Inf`) |
| --- | --- | --- | --- |
| 0.125초 | 포함 | 포함 | 포함 |
| 0.25초 | 포함 | 포함 | 포함 |
| 0.5초 | | 포함 | 포함 |
| 1초 | | | 포함 |
| 건수 | 2건 | 3건 | 4건 |

0.5초 안에 끝난 세 건에는 0.25초 안에 끝난 두 건도 들어 있습니다. 0.25초를 넘겼지만 0.5초 안에 끝난 작업만 세려면 두 건을 뺍니다. 한 건이 남습니다.

## 서버별 중앙값을 평균 내도 될까

처리 시간을 짧은 순으로 늘어놓고 특정 비율에 해당하는 값을 고릅니다. 이 값을 분위수라고 합니다. 50% 지점에 있는 값이 중앙값입니다.

서머리(`summary`)를 쓰면 앱이 미리 정한 분위수를 직접 계산해 내보낼 수 있습니다. 두 서버가 각각 중앙값을 알려 줬다면 전체 작업의 중앙값도 알 수 있을까요?

```compare
title: 같은 시간에 두 서버가 마친 작업 다섯 건
panels:
  - t: 서버별 중앙값
    tone: orange
    list:
      - A에서 1초, 1초, 1초
      - B에서 5초, 5초
    note: 두 중앙값 1초와 5초의 평균은 3초
  - t: 전체 중앙값
    tone: green
    list:
      - 1초, 1초, 1초, 5초, 5초
    note: 가운데인 세 번째 작업은 1초
```

> [!WARNING]
> 서버별 분위수만으로는 전체 분위수를 구할 수 없습니다. 여러 서버의 작업을 모아 분위수를 추정하려면 히스토그램을 씁니다. 예제처럼 클래식 히스토그램을 쓴다면 모든 서버에서 버킷의 경계를 맞춰 둡니다.

## 어떤 메트릭을 만들까

| 알고 싶은 값 | 종류 | 이름 예시 |
| --- | --- | --- |
| 지금까지 접수한 작업 수 | 카운터 | `worker_jobs_accepted_total` |
| 지금 대기열에 남은 작업 수 | 게이지 | `worker_jobs_queued` |
| 현재 메모리 사용량 | 게이지 | `worker_memory_used_bytes` |
| 현재 온도 | 게이지 | `room_temperature_celsius` |
| 여러 서버의 작업 처리 시간 분포 | 히스토그램 | `worker_job_duration_seconds` |
| 앱 한 대에서 직접 구한 처리 시간의 중앙값 | 서머리 | `batch_job_duration_seconds` |

카운터 이름 끝에는 누적한 값이라는 뜻으로 `_total`을 붙입니다. 시간과 용량은 초와 바이트처럼 기본 단위로 기록합니다. 예를 들어 처리 시간이 250밀리초라면 이름 끝에 `_seconds`를 붙이고 값은 0.25로 넣습니다.
