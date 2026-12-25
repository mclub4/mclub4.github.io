---
title: "카운터에 알림을 그대로 걸면 안 되는 이유"
description: "요청이 끊겨도 알림이 꺼지지 않는 이유를 15초마다 기록한 요청 수로 살펴봅니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "누적 요청 수가 기준을 넘은 채로 계속 수집되면 새 요청이 끊겨도 알림이 꺼지지 않습니다."
  - "15초마다 수집할 때 최근 1분간 초당 평균 100건을 넘는지 확인하는 알림 조건은 `rate(http_requests_total[1m]) > 100`입니다."
  - "조회 구간은 수집 간격의 4배 이상으로 잡고, 여러 서버의 초당 요청 수는 시계열마다 `rate()`를 구한 뒤 더합니다."
tags: [Prometheus, PromQL, 카운터, "rate()", 알림]
needs: [logs-metrics-traces]
next: [histogram-quantile-error, staleness, p99, promql-match]
sources:
  - { t: "Prometheus 알림 규칙", u: "https://prometheus.io/docs/prometheus/3.17/configuration/alerting_rules/" }
  - { t: "Prometheus 쿼리 함수", u: "https://prometheus.io/docs/prometheus/3.17/querying/functions/" }
  - { t: "Prometheus 3.0에서 바뀐 조회 구간", u: "https://prometheus.io/docs/prometheus/3.17/migration/#range-selectors-and-lookback-exclude-samples-coinciding-with-the-left-boundary" }
  - { t: "Prometheus 3.17.0의 카운터 초기화와 외삽 처리", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/promql/functions.go#L633-L837" }
  - { t: "Grafana Labs의 rate() 구간 선택 기준", u: "https://grafana.com/blog/new-in-grafana-7-2-rate-interval-for-prometheus-rate-queries-that-just-work/" }
---

웹 서버에 요청이 너무 많이 몰리면 알림이 오게 해 뒀습니다. 낮에 한 번 울린 알림이 밤까지 꺼지지 않습니다. 지금은 아무도 사이트에 들어오지 않는데도 말입니다.

웹 서버 한 대가 요청을 받을 때마다 `http_requests_total`을 1씩 올립니다. 이렇게 횟수를 쌓아 가는 값을 **카운터**라고 합니다. 프로메테우스에 적어 둔 알림 조건은 이렇습니다.

```promql
http_requests_total > 10000
```

10,035번째 요청이 마지막이라면 값은 10,035에서 멈춥니다. 밤에 다시 읽어도 여전히 10,000보다 큽니다. 이 서버에서는 프로그램을 다시 시작하면 카운터가 0으로 돌아갑니다.

## 1분 동안 초당 몇 건이 들어왔을까

여기서는 프로메테우스가 15초마다 요청 수를 읽습니다. 최근 1분 동안 초당 평균 100건을 넘는지 보려면 내 PC에서 프로메테우스 조회 화면에 다음 식을 넣습니다.

```promql
rate(http_requests_total[1m]) > 100
```

`[1m]`은 최근 1분 동안 읽은 값을 고릅니다. `rate()`는 그동안 카운터가 얼마나 늘었는지 보고 초당 평균을 구합니다.

프로메테우스는 **식의 결과에 행이 남으면** 그 행의 알림을 활성화합니다. `rate()`만 쓰면 값이 0인 행도 남습니다. `> 100`을 붙이면 초당 100건을 넘는 행만 남습니다.

한 번 읽은 값과 그 시각을 묶어 표본이라고 합니다. 메트릭 이름과 라벨이 같은 표본을 시간순으로 모으면 시계열 하나가 됩니다. 다음은 12시 1분 정각에 `[1m]`으로 고른 표본의 예입니다.

| 시각 | 누적 요청 수(건) | 앞 표본보다 늘어난 수(건) |
| --- | ---: | ---: |
| 12:00:15 | 9,990 | |
| 12:00:30 | 10,020 | 30 |
| 12:00:45 | 10,035 | 15 |
| 12:01:00 | 10,035 | 0 |

프로메테우스 3.0부터는 구간의 시작 시각에 찍힌 표본을 뺍니다. 그래서 12시 정각에 읽은 값은 빠지고 끝 시각인 12시 1분에 읽은 값은 들어갑니다.

```spans
title: 12시 정각부터 1분 동안 (프로메테우스 3.0 이상)
axis: { from: 0, to: 60, step: 15, unit: 초 }
rows:
  - t: 조회 구간
    bars: [{ from: 0, to: 60, t: "0초 제외, 60초 포함", tone: gray }]
  - t: 첫 표본부터
    bars: [{ from: 15, to: 60, t: 45초 동안 45건, tone: blue }]
  - t: 마지막 두 표본
    bars: [{ from: 45, to: 60, t: 0건, tone: orange }]
```

첫 표본과 마지막 표본의 차이는 45건입니다. 두 시각 사이도 45초입니다. 내 PC의 터미널에서 45초 전체와 마지막 15초의 초당 요청 수를 차례로 계산합니다.

```console
$ awk 'BEGIN {print (10035-9990)/45, (10035-10035)/15}'
1 0
```

이 예에서 `rate()`는 초당 1건, `irate()`는 초당 0건입니다. `irate()`는 똑같이 `[1m]`을 줘도 마지막 두 표본만 씁니다. 잠깐 요청이 뜸해져도 값이 뚝 떨어지니 알림에는 보통 `rate()`를 씁니다.

`rate()`는 표본이 적어도 두 개 있어야 계산할 수 있습니다. 정확히 1분마다 읽으면 `[1m]`에는 표본이 하나뿐입니다. 수집이 늦거나 빠질 때를 생각해 조회 구간은 **수집 간격의 4배 이상**으로 잡는 게 좋습니다. 15초마다 읽으면 1분, 1분마다 읽으면 4분부터입니다.

## 요청 수가 왜 소수로 나올까

1분 동안 들어온 요청 수를 추정하려면 `increase(http_requests_total[1m])`를 씁니다. 위 표에서 직접 확인할 수 있는 건 45초 동안 늘어난 45건입니다. 첫 표본 앞의 15초는 평균 수집 간격과 같습니다. 이때는 초당 1건씩 거슬러 올라가도 카운터가 0보다 큽니다. 그래서 15초를 다 채워 15건을 더합니다.

이렇게 표본이 있는 범위 밖까지 값을 추정하는 계산을 외삽이라고 합니다. 기능 플래그를 켜지 않은 기본 설정에서 프로메테우스 3.17.0은 구간 양 끝에서 가장 가까운 표본까지의 시간을 각각 잽니다. 그 시간이 평균 표본 간격의 1.1배 이상이면 그쪽으로는 평균 간격의 절반만 연장합니다. 앞쪽으로는 카운터가 0이 되는 시점도 넘지 않습니다.

`rate()`도 같은 계산을 거칩니다. 위 예에서는 60건을 60초로 나누니 초당 1건입니다.

마지막 값만 10,036으로 바꾸면 45초 동안 46건이 늘어납니다. 내 PC의 터미널에서 같은 속도로 60초 동안 들어올 요청 수를 계산합니다.

```console
$ awk 'BEGIN {print 46*60/45}'
61.3333
```

요청은 한 건씩 세지만 `increase()`가 돌려주는 수는 이렇게 소수일 수 있습니다.

## 서버 두 대의 값을 먼저 더하면 뭐가 달라질까

서버 A의 카운터가 100에서 5로 떨어졌습니다. `rate()`는 카운터가 0으로 돌아갔다고 보고 새로 센 5건을 반영합니다. 마지막으로 100을 읽고 나서 프로그램이 꺼질 때까지 몇 건이 더 들어왔는지는 알 수 없습니다.

> [!WARNING]
> 현재 접속자 수처럼 오르내리는 값을 게이지(gauge)라고 합니다. 게이지에 `rate()`를 쓰면 접속자가 줄어든 순간을 카운터가 0으로 돌아간 때로 잘못 봅니다.

같은 15초 동안 서버 B는 120건을 더 받았습니다. 아래 그림에서 A의 막대와 합계 막대를 비교해 보세요.

```bars
title: A만 재시작한 15초 동안의 누적 요청 수(건)
rows:
  - { t: A 처음, v: 100, label: 100 }
  - { t: A 15초 뒤, v: 5, label: 5, tone: orange }
  - { t: B 처음, v: 200, label: 200 }
  - { t: B 15초 뒤, v: 320, label: 320, tone: blue }
  - { t: 합계 처음, v: 300, label: 300 }
  - { t: 합계 15초 뒤, v: 325, label: 325, tone: ink }
```

합계는 300에서 325로 늘었습니다. 합계만 보면 값이 한 번도 줄지 않아 A의 재시작을 알아챌 수 없습니다. A와 B에서 따로 세면 5건과 120건을 합쳐 125건인데, 합계의 차이는 25건뿐입니다.

그래서 **시계열마다 `rate()`를 구한 뒤 `sum()`으로 더합니다**. 이 카운터를 A와 B에서만 수집한다면 내 PC에서 프로메테우스 조회 화면에 다음 식을 넣습니다.

```promql
sum(rate(http_requests_total[1m]))
```

## 알림 조건을 2분 동안 확인합니다

처음처럼 웹 서버 한 대의 요청 수를 봅니다. 프로메테우스 서버에서 `prometheus.yml`의 `rule_files`에 등록한 규칙 파일을 엽니다. 누적 요청 수 대신 초당 평균을 기준으로 삼은 규칙의 예입니다.

```yaml
groups:
  - name: web
    interval: 15s
    rules:
      - alert: HighRequestRate
        expr: rate(http_requests_total[1m]) > 100
        for: 2m
```

`interval: 15s`는 15초마다 `expr`에 적은 조건을 확인하라는 뜻입니다. 매번 `[1m]`으로 최근 1분간의 초당 평균을 구합니다. `for: 2m`을 쓰면 처음 초당 100건을 넘었을 때 알림은 대기 상태(`pending`)가 됩니다. 이후 2분 동안 확인할 때마다 같은 시계열이 기준을 넘으면 발동 상태(`firing`)로 바뀝니다.

규칙 파일을 저장했으면 프로메테우스가 다시 읽게 하기 전에 문법을 검사합니다. 파일 이름이 `rules.yml`이라면 프로메테우스 서버에서 다음 명령을 실행합니다. 출력은 [promtool 3.17.0 소스](https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/main.go#L934-L957)에 나온 형식입니다.

```console
$ promtool check rules rules.yml
Checking rules.yml
  SUCCESS: 1 rules found
```

검사를 통과하면 프로메테우스 프로세스에 `SIGHUP`을 보내 규칙을 다시 읽게 합니다. `--web.enable-lifecycle` 플래그로 띄웠다면 `/-/reload`에 POST 요청을 보내도 됩니다([설정 문서](https://prometheus.io/docs/prometheus/3.17/configuration/configuration/)).

내 PC에서 프로메테우스 조회 화면에 두 식을 차례로 넣고 같은 시각의 결과를 비교합니다. 위 표의 12시 1분이라면 `http_requests_total > 10000`은 10,035인 행을 남깁니다. `rate(http_requests_total[1m]) > 100`은 초당 1건이라 행이 남지 않습니다. 이 규칙에는 알림을 더 유지하는 `keep_firing_for`가 없습니다. 알림이 울리던 중이라면 조건을 벗어났다고 처음 확인한 시점에 꺼집니다.

## 알림이 꺼졌는데 요청 수가 안 보인다면

요청이 끊긴 뒤 1분 동안 15초마다 10,035를 읽으면 `rate()`는 0입니다. 반면 수집이 끊겨 표본이 하나만 남으면 계산 결과가 없습니다. 어느 쪽이든 `> 100`을 붙이면 행이 남지 않습니다.

웹 서버에 `job="web"` 라벨을 붙였다면 요청 수 시계열이 하나도 보이지 않을 때 따로 알림을 걸 수 있습니다. 프로메테우스 서버에서 별도 알림 규칙의 `expr`에 다음 식을 씁니다.

```promql
absent(http_requests_total{job="web"})
```

`absent()`는 조건에 맞는 시계열이 하나도 없을 때만 1을 돌려줍니다. 서버가 두 대라면 한 대의 값만 보여도 이 알림은 울리지 않습니다.
