---
title: "가장 느린 요청이 320ms인데 p99가 왜 450ms일까"
description: "응답 시간은 그대로 두고 히스토그램의 버킷 경계만 바꿔서 p99가 얼마나 달라지는지 계산합니다."
category: observability
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "클래식 히스토그램에서 `histogram_quantile`은 응답 시간이 두 버킷 경계 사이에 고르게 퍼졌다고 봅니다."
  - "95건이 100ms, 5건이 320ms일 때 250ms와 500ms가 이웃한 경계라면 p99 추정값은 450ms입니다."
  - "서버마다 300ms를 버킷 경계로 두면 300ms 이내에 끝난 요청의 비율을 보간 없이 구할 수 있습니다."
tags: [Prometheus, histogram_quantile, 히스토그램, p99, 버킷, SLO]
needs: [p99, metric-types]
next: [alert-design]
sources:
  - { t: "Prometheus 3.17.0 소스 코드, BucketQuantile", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/promql/quantile.go#L70-L175" }
  - { t: "Prometheus 3.17 쿼리 함수, histogram_quantile", u: "https://prometheus.io/docs/prometheus/3.17/querying/functions/#histogram_quantile" }
  - { t: "Prometheus 공식 문서, 히스토그램과 서머리의 오차", u: "https://prometheus.io/docs/practices/histograms/" }
  - { t: "Prometheus 3.17.0 소스 코드, promtool의 검사 결과 출력", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/unittest.go#L63-L76" }
  - { t: "Prometheus 네이티브 히스토그램 명세, 버킷 경계와 보간", u: "https://prometheus.io/docs/specs/native_histograms/" }
---

요청 100건을 보낸 뒤 응답 시간을 하나씩 확인한다고 해 봅니다. 가장 오래 걸린 요청도 320밀리초(ms) 만에 끝났습니다. 그런데 같은 100건을 놓고 그래프를 보니 99번째로 빠른 응답(p99)이 450ms라고 나옵니다.

## 그래프를 그릴 때는 어떤 숫자가 남아 있을까

95건은 100ms, 나머지 5건은 320ms가 걸렸습니다. 응답 시간을 짧은 순으로 정렬하면 96번째부터 100번째까지가 모두 320ms입니다.

파이썬 3이 설치된 내 PC에서 터미널을 엽니다. 99번째 값과 최댓값을 차례로 구합니다. 아래 출력은 계산 결과입니다.

```console
$ python3 -c 'a = [100]*95 + [320]*5; print(sorted(a)[98], max(a))'
320 320
```

첫 숫자가 [원래 기록에서 구한 p99](/posts/p99/)입니다. 파이썬은 0부터 세므로 99번째 값은 `sorted(a)[98]`입니다. 그래프의 p99는 프로메테우스의 `histogram_quantile` 함수로 구했습니다. 이 함수는 히스토그램만 보고 99번째 응답 시간을 추정합니다.

클래식 히스토그램(classic histogram)의 경계를 0.1초, 0.25초, 0.5초, 1초로 잡았습니다. 응답 시간이 각 경계값 이하인 요청을 세는 칸이 버킷입니다. 여기서는 버킷의 상한(`le`)을 초 단위로 적습니다. 각 버킷을 0에서 시작해 앞의 100건만 셉니다.

| 상한(`le`, 초) | 누적 건수 | 직전 행과의 차이 |
| --- | ---: | ---: |
| `0.1` | 95건 | |
| `0.25` | 95건 | 0건 |
| `0.5` | 100건 | 5건 |
| `1` | 100건 | 0건 |
| `+Inf` | 100건 | 0건 |

맨 아래 `+Inf`는 아무리 오래 걸린 요청도 모두 셉니다. 함수가 받는 건 왼쪽 두 열입니다. 오른쪽 열은 각 행의 누적 건수에서 바로 위 행의 건수를 뺀 값입니다.

## 5건 중 4번째는 몇 ms일까

250ms까지 95건이 끝났습니다. 500ms까지는 100건이 모두 끝났습니다. 그러니 99번째 응답은 그사이의 5건 중 4번째입니다. 여기까지는 정확합니다.

표만 봐서는 이 5건이 250ms 쪽에 몰렸는지 500ms 쪽에 몰렸는지 알 수 없습니다. 함수는 응답 시간이 구간 안에 고르게 퍼졌다고 가정합니다. 5건 중 4번째라면 왼쪽 경계에서 오른쪽으로 5분의 4만큼 간 지점입니다. 이렇게 두 경계 사이의 값을 비율에 따라 구하는 계산이 **선형 보간**입니다.

```spans
title: 250ms를 넘긴 5건 중 4번째 응답까지
desc: 100건 중 95건은 100ms, 5건은 320ms가 걸렸습니다. 막대의 오른쪽 끝을 봅니다.
axis: { from: 250, to: 500, step: 50, unit: ms }
rows:
  - t: 버킷 구간
    bars: [{ from: 250, to: 500, t: 250ms 너비, tone: gray }]
  - t: 실제 p99
    bars: [{ from: 250, to: 320, t: 320ms, tone: green }]
  - t: 추정 p99
    bars: [{ from: 250, to: 450, t: 450ms, tone: orange }]
```

구간의 시작은 250ms입니다. 여기에 구간 너비 250ms의 5분의 4인 200ms를 더합니다. 내 PC의 터미널에서 `awk`로 계산합니다.

```console
$ awk 'BEGIN {print 250 + (500-250) * (99-95)/(100-95)}'
450
```

## promtool로 같은 값이 나오는지 확인합니다

[프로메테우스 3.17.0 배포 파일](https://github.com/prometheus/prometheus/releases/tag/v3.17.0)을 내 PC에 내려받아 압축을 풉니다. 검사 도구인 `promtool`이 든 폴더를 `PATH`에 추가합니다. 내 PC의 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `p99.yml`로 저장합니다. [공식 문서의 쿼리 검사 형식](https://prometheus.io/docs/prometheus/3.17/configuration/unit_testing_rules/)에 따라 표의 왼쪽 두 열에 있는 값을 `input_series`에 넣습니다. `exp_samples`에는 예상 결과를 적습니다. 상한의 단위가 초라서 450ms는 `0.45`입니다.

```yaml
tests:
  - input_series:
      - { series: 'request_seconds_bucket{le="0.1"}', values: '95' }
      - { series: 'request_seconds_bucket{le="0.25"}', values: '95' }
      - { series: 'request_seconds_bucket{le="0.5"}', values: '100' }
      - { series: 'request_seconds_bucket{le="1"}', values: '100' }
      - { series: 'request_seconds_bucket{le="+Inf"}', values: '100' }
    promql_expr_test:
      - expr: histogram_quantile(0.99, request_seconds_bucket)
        eval_time: 0m
        exp_samples:
          - { labels: '{}', value: 0.45 }
```

내 PC의 작업 폴더에서 검사를 실행합니다. 출력은 프로메테우스 3.17.0의 `promtool` 소스 코드에 나온 성공 메시지 형식을 따랐습니다.

```console
$ promtool test rules p99.yml
Processing test file: p99.yml
  SUCCESS
```

여기서 `SUCCESS`는 계산 결과가 0.45초와 같다는 뜻입니다. 실제 p99와 일치하는지는 검사하지 않습니다.

## 300ms에 경계를 하나 더 두면 어떨까

서비스 목표(SLO)를 ‘최근 5분간 요청의 99% 이상을 300ms 이내에 처리한다’로 정해 봅니다. 이 5분 동안 앞의 100건이 들어왔습니다. 느린 5건이 모두 320ms에서 280ms로 빨라졌다면 목표를 달성합니다. 그런데 280ms도 320ms도 250ms와 500ms 사이입니다. 표의 숫자가 하나도 바뀌지 않으니 그래프는 여전히 450ms입니다.

서버마다 `le="0.3"`인 버킷을 추가하면 이 차이가 보입니다. 정확히 300ms가 걸린 요청도 이 버킷에 들어갑니다. 느린 5건이 320ms일 때는 `95 ÷ 100 = 95%`, 280ms일 때는 `100 ÷ 100 = 100%`입니다.

운영 중인 서버에서는 요청 수가 계속 쌓입니다. 여기서는 `job="web"`인 서버가 클래식 히스토그램 `request_seconds`를 내보냅니다. 프로메테우스는 이 값을 15초마다 읽습니다. 먼저 서버마다 최근 5분 동안 0.3초 버킷과 전체 건수(`_count`)를 함께 수집했는지 확인합니다. 일부 서버에 0.3초 버킷이 없으면 그 서버의 요청은 분모에만 들어갑니다.

아래 식은 `_count`는 있는데 0.3초 버킷이 없는 서버를 찾습니다. [`unless`](https://prometheus.io/docs/prometheus/3.17/querying/operators/#logicalset-binary-operators)는 오른쪽에 같은 `instance`가 있는 줄을 왼쪽 결과에서 뺍니다. 결과가 비어 있으면 모든 서버가 이 버킷을 보내고 있습니다.

```promql
count by (instance) (request_seconds_count{job="web"})
unless
count by (instance) (request_seconds_bucket{job="web", le="0.3"})
```

내 PC에서 프로메테우스 조회 화면에 다음 식을 넣습니다.

```promql
sum(rate(request_seconds_bucket{job="web", le="0.3"}[5m]))
/
sum(rate(request_seconds_count{job="web"}[5m]))
```

[서버별로 먼저 `rate()`를 구한 뒤](/posts/prometheus-rate/) 초당 평균 요청 수를 더합니다. 분자는 300ms 이내에 끝난 요청, 분모는 전체 요청의 합입니다. 두 합의 비가 95 대 100이면 결과는 `0.95`로 목표인 `0.99`에 못 미칩니다. 느린 5건이 빨라진 뒤 같은 식으로 다시 확인합니다. 두 합의 비가 100 대 100이면 결과는 `1`로 목표를 넘습니다. 분모가 0이면 비율을 구할 수 없습니다.

## 구간을 좁히면 오차도 꼭 줄어들까

느린 5건이 320ms씩 걸렸던 처음으로 돌아가 봅니다. 이번에는 응답 시간을 그대로 두고 버킷 경계만 바꿉니다.

| 추가한 경계 | 99번째 응답이 든 구간 | p99 추정값(ms) | 320ms와 차이 |
| --- | --- | --- | ---: |
| 없음 | 250ms 초과 500ms 이하 | 250 + 250 × 4/5 = 450 | 130ms |
| 300ms | 300ms 초과 500ms 이하 | 300 + 200 × 4/5 = 460 | 140ms |
| 300ms와 350ms | 300ms 초과 350ms 이하 | 300 + 50 × 4/5 = 340 | 20ms |

300ms 경계만 넣으면 오히려 10ms 더 빗나갑니다. 5건 모두 300ms를 넘겼으니 여전히 구간의 5분의 4 지점을 찾습니다. 오른쪽 끝인 500ms까지 남은 거리는 구간 너비의 5분의 1입니다. 이 거리가 50ms에서 40ms로 줄어 추정값이 500ms에 더 가까워졌습니다.

**두 경계 사이에서는 구간 너비가 보간 오차의 상한입니다.** 마지막 줄에서는 실제 p99와 추정값이 모두 폭 50ms인 구간에 있습니다. 5건이 이 구간 어디에 몰려 있어도 둘의 차이는 50ms를 넘지 않습니다.

Go용 프로메테우스 라이브러리의 [서머리](/posts/metric-types/)는 오차를 시간이 아니라 순위로 정합니다. 100건 중 99번째 응답이 320ms이고 마지막 응답이 5초인 경우를 봅니다. 99번째 대신 100번째 값을 고르는 오차만으로 답이 5초가 될 수 있습니다.

> [!WARNING]
> 처음 표에서 1초 다음은 `+Inf`입니다. 99번째 응답이 1초를 넘으면 `histogram_quantile`은 마지막 유한한 경계값인 1초를 돌려줍니다. 느린 5건이 모두 2초여도 5초여도 그래프는 1초입니다. 이때는 `+Inf` 버킷의 증가분에서 같은 기간의 1초 버킷 증가분을 뺍니다. 그 차이가 1초를 넘긴 건수입니다.

## 넓은 범위를 촘촘히 나누려면 어떻게 할까

평소에는 300ms 근처를 자세히 보고 싶어도 장애가 나면 2초와 5초를 구별해야 합니다. 한 항목의 값을 시간순으로 쌓은 기록을 시계열이라고 합니다. 클래식 히스토그램은 버킷마다 시계열이 따로 필요합니다.

네이티브 히스토그램은 여러 버킷을 한 시계열에 담습니다. 표준 지수 방식에서는 이웃한 두 경계의 비율이 일정합니다. 예를 들어 경계가 2배씩 커지면 250ms 다음은 500ms, 그다음은 1초입니다.

프로메테우스 3.17은 수집 설정의 [`scrape_native_histograms`](https://prometheus.io/docs/prometheus/3.17/configuration/configuration/)가 기본값 `false`라서, 해당 job에 `scrape_native_histograms: true`를 넣어야 네이티브 히스토그램을 저장합니다. 앱도 클라이언트 라이브러리에서 네이티브 히스토그램을 켜서 내보내야 합니다. Go용 [client_golang v1.25.0](https://github.com/prometheus/client_golang/blob/v1.25.0/prometheus/histogram.go#L411-L439)이라면 `HistogramOpts`의 `NativeHistogramBucketFactor`를 1.1로 두면 2배 구간마다 버킷이 8개입니다.

이번에는 해상도를 높여 250ms와 500ms 사이를 여덟 구간으로 나눠 봅니다. 250ms에서 출발해 같은 비율로 여덟 번 늘리면 500ms가 됩니다. 두 번 늘리면 약 297.3ms, 세 번 늘리면 약 324.2ms입니다. 처음에 320ms가 걸린 5건은 모두 이 좁은 구간에 들어갑니다.

[프로메테우스 3.0부터](https://github.com/prometheus/prometheus/releases/tag/v3.0.0) 표준 지수 방식의 양수 버킷에서는 지수 보간을 씁니다. 구간 안에서도 같은 비율로 시간을 늘려 가며 5분의 4 지점을 찾습니다. 아래 식에서 `i`는 250ms부터 몇 구간을 지났는지를 뜻합니다. 두 구간을 지나 세 번째 구간의 5분의 4만큼 더 가면 `i`는 2.8입니다.

내 PC의 터미널에서 두 경계와 그 사이의 p99를 계산합니다.

```console
$ python3 -c 'print([round(250 * 2**(i/8), 1) for i in (2, 2.8, 3)])'
[297.3, 318.6, 324.2]
```

가운데 값인 318.6ms가 p99 추정값입니다. 같은 요청 100건에서 이번에는 실제 p99인 320ms와 약 1.4ms 차이가 납니다.
