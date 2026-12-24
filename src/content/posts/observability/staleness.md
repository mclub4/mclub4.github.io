---
title: "꺼진 서버의 그래프는 언제 끊길까"
description: "서버를 껐는데 접속자 수가 그대로라면 마지막으로 값을 읽은 시각과 수집 결과를 함께 봅니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "프로메테우스 3.0부터 기본 설정으로 `active_users`를 조회하면 각 시점에서 5분이 채 안 지난 마지막 표본을 씁니다."
  - "마지막 표본이 끝 표시라면 접속자 수는 보이지 않지만, `count_over_time(active_users[5m])`은 구간 안의 이전 표본도 셉니다."
  - "수집에 실패하면 `up`은 0이 되고, 대상이 목록에서 빠진 채로 있으면 잠시 뒤 `up`도 사라집니다."
tags: [Prometheus, PromQL, staleness, lookback delta, up, 알림]
needs: [prometheus-rate]
next: [cardinality]
sources:
  - { t: "Prometheus 쿼리 문서, Staleness", u: "https://prometheus.io/docs/prometheus/latest/querying/basics/#staleness" }
  - { t: "Prometheus 3.5.0 소스, 수집 실패와 대상 삭제 처리", u: "https://github.com/prometheus/prometheus/blob/v3.5.0/scrape/scrape.go#L1390-L1518" }
  - { t: "Prometheus 3.5.0의 즉시 벡터와 범위 벡터 시험", u: "https://raw.githubusercontent.com/prometheus/prometheus/v3.5.0/promql/promqltest/testdata/staleness.test" }
  - { t: "Prometheus HTTP API의 up 조회 예시", u: "https://prometheus.io/docs/prometheus/latest/querying/api/#instant-queries" }
  - { t: "promtool로 PromQL 식 시험하기", u: "https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/" }
---

웹 서버를 껐는데 그래프에는 접속자 수가 여전히 8명으로 나옵니다. 새로 고침을 해도 선이 옆으로 쭉 이어집니다. 다른 서버를 껐을 때는 금세 선이 끊겼는데 무슨 차이일까요?

## 서버를 끄면 0이 될까

프로메테우스는 서버에서 값을 읽을 때마다 수집에 성공했는지 따로 기록합니다. 이 지표가 [`up`](https://prometheus.io/docs/concepts/jobs_instances/)입니다. 접속자 수는 웹 서버가 알려 주지만 `up`은 프로메테우스가 직접 씁니다.

`jq`와 프로메테우스 3.5.0의 `promtool`을 실행할 수 있는 PC를 준비합니다. 내 PC의 Bash에서 빈 작업 폴더를 만듭니다. 여기에 [공식 문서의 `up` 조회 결과](https://prometheus.io/docs/prometheus/latest/querying/api/#instant-queries)에서 필요한 항목만 저장합니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
cat > response.json <<'JSON'
{"data":{"result":[
  {"metric":{"job":"prometheus"},"value":[1435781451.781,"1"]},
  {"metric":{"job":"node"},"value":[1435781451.781,"0"]}
]}}
JSON
```

내 PC의 같은 터미널에서 `jq`로 수집 작업 이름과 값을 꺼냅니다. 공식 문서의 두 행을 [`jq`의 출력 형식](https://jqlang.org/manual/)에 맞춰 쓴 예입니다.

```console
$ jq -r '.data.result[] | [.metric.job,.value[1]] | join(" ")' response.json
prometheus 1
node 0
```

첫 줄은 수집에 성공했고 둘째 줄은 실패했습니다. 서버가 응답하지 않으면 수집에 실패했다는 사실만 압니다. 접속자가 0명인지 알 수 없으니 접속자 수에 0을 적지는 않습니다.

## 점을 찍을 때마다 서버에 물어볼까

그래프를 그릴 때는 이미 저장한 표본을 씁니다. 프로메테우스가 1분마다 접속자 수를 읽고 그래프에는 15초마다 점을 찍는다고 해 봅니다. 웹 서버가 내보낸 첫 값은 12시 정각의 8명입니다.

이제부터는 웹 서버가 `active_users`라는 이름으로 접속자 수를 내보낸다고 가정합니다. 내 PC에서 프로메테우스 조회 화면에 넣는 쿼리(PromQL)는 이렇습니다.

```promql
active_users{job="web", instance="web-01:9100"}
```

그래프의 각 점에서 이 식은 시계열마다 표본을 최대 하나만 고릅니다. 이런 식을 즉시 벡터 선택자라고 합니다. 그 시각에 읽은 값이 없으면 시간을 거슬러 올라가 가장 가까운 표본을 고릅니다. 그래서 15초 뒤에도 정각에 읽은 8이 나옵니다.

얼마 전까지 거슬러 올라갈지 정하는 시간이 **lookback delta**입니다. 기본값은 5분입니다. [프로메테우스 3.0부터](https://prometheus.io/docs/prometheus/latest/migration/#range-selectors-and-lookback-exclude-samples-coinciding-with-the-left-boundary)는 기본 설정에서 정확히 5분 전의 표본은 빼고 고릅니다.

## 5분이 지나기 전에 선이 끊기는 이유

정각에 값을 읽은 직후 서버를 껐습니다. 12시 1분에 다시 읽으려니 연결이 안 됩니다. 여기서는 웹 서버가 표본에 시각을 따로 적지 않습니다. 수집에 실패하면 프로메테우스는 앞서 읽은 앱의 시계열마다 **여기서 끝났다는 표시**를 남깁니다. 이 표시를 staleness marker라고 합니다.

즉시 벡터 선택자는 마지막 표본이 끝 표시라면 거기서 멈춥니다. 1분 전의 8을 찾아서 쓰지 않습니다.

```spans
title: 정각에 읽은 8이 조회되는 시간
desc: 프로메테우스 3.0 이상에서 기본 설정으로 active_users를 조회합니다. 이후 새 값은 없습니다.
axis: { from: 0, to: 5, step: 1, unit: 분 }
rows:
  - t: 1분 뒤 표시
    bars: [{ from: 0, to: 1, t: 8, tone: blue }]
  - t: 표시 없음
    bars: [{ from: 0, to: 5, t: 8, tone: orange }]
foot: 막대가 끝나는 시각부터는 값이 없습니다.
```

내 PC의 같은 조회 화면에서 이번에는 최근 5분간 표본이 몇 개였는지 봅니다.

```promql
count_over_time(active_users{job="web", instance="web-01:9100"}[5m])
```

`[5m]`을 붙인 범위 벡터 선택자는 끝 표시만 건너뜁니다. 12시 1분에는 정각의 표본 하나가 남아 결과가 1입니다. 12시 5분에는 그 표본도 구간에서 빠져 결과가 없습니다.

수집에 성공해도 응답에서 접속자 수만 빠지면 그 시계열에만 끝 표시가 붙습니다. 이때 `up`은 1입니다.

앱이 측정 시각을 직접 적어 보내기도 합니다. 프로메테우스가 그 시각을 그대로 쓰면 기본 설정에서는 끝 표시를 남기지 않습니다. 이때는 마지막 측정 시각부터 5분 동안 8이 보일 수 있습니다. [프로메테우스 2.48부터](https://github.com/prometheus/prometheus/blob/v3.5.0/CHANGELOG.md)는 수집 설정에 [`track_timestamps_staleness: true`](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#scrape_config)를 넣을 수 있습니다. 그러면 앱이 시각을 적은 시계열에도 끝 표시를 남깁니다.

## 수집 목록에서 서버를 빼면 어떻게 될까

이번에는 서버를 끄면서 수집 대상 목록에서도 뺐습니다. 이제 프로메테우스는 이 서버에 접속을 시도하지 않습니다. 그래서 `up`이 0으로 바뀌는 일도 없습니다.

대상이 곧 다시 등록될 수도 있어 프로메테우스는 잠시 기다립니다. 끝 표시를 쓴 시각과 그 표시에 적힌 시각을 비교해 보세요.

```timeline
title: 프로메테우스 3.5.0에서 수집 간격이 1분일 때
desc: 앱은 시각을 따로 적지 않습니다. 삭제한 대상은 다시 등록되지 않습니다.
events:
  - at: "12:00"
    t: 마지막 수집 성공
    d: 직후에 목록에서 삭제
  - at: "12:01"
    t: 첫 수집 예정 시각
    d: 끝 표시에 쓸 시각을 기억합니다
    tone: orange
  - at: "12:02:06쯤"
    t: 끝 표시 기록
    d: 앱 지표와 up에 12시 1분으로 기록합니다
    tone: blue
```

프로메테우스는 두 번째 수집 예정 시각부터 수집 간격의 10%인 6초를 더 기다립니다. 12시 1분 30초에 조회하면 아직 `up`이 1로 보일 수 있습니다. 끝 표시가 들어온 뒤 같은 시각을 다시 조회하면 그 줄이 사라집니다.

## 같은 서버의 수집 실패와 목록 삭제를 구별해 봅니다

이번에는 한 번 수집에 실패한 뒤 대상을 목록에서 뺍니다. 내 PC에서 `promtool`에 예시 표본을 넣어 두 시점의 조회 결과를 비교합니다. 앞서 만든 작업 폴더에 다음 내용을 새 파일 `stale.yml`로 저장합니다.

```yaml
tests:
  - interval: 1m
    input_series:
      - series: 'up{job="web",instance="web-01:9100"}'
        values: '1 0 stale'
      - series: 'active_users{job="web",instance="web-01:9100"}'
        values: '8 stale _'
    promql_expr_test:
      - expr: up
        eval_time: 1m
        exp_samples:
          - labels: 'up{job="web",instance="web-01:9100"}'
            value: 0
      - expr: active_users
        eval_time: 1m
        exp_samples: []
      - expr: count_over_time(active_users[5m])
        eval_time: 1m
        exp_samples:
          - labels: '{job="web",instance="web-01:9100"}'
            value: 1
      - expr: up
        eval_time: 2m
        exp_samples: []
```

`values`는 정각부터 1분 간격으로 적은 표본입니다. `stale`은 끝 표시이고 `_`는 표본이 없는 자리입니다. 목록 삭제 뒤 끝 표시까지 저장된 상태를 가정합니다.

내 PC의 같은 작업 폴더에서 네 번의 조회 결과를 기댓값(`exp_samples`)과 비교합니다. [`promtool` 소스](https://raw.githubusercontent.com/prometheus/prometheus/v3.5.0/cmd/promtool/unittest.go)에 나온 성공 출력입니다.

```console
$ promtool test rules stale.yml
  SUCCESS
```

1분 뒤에는 `up`이 0이고 접속자 수만 사라집니다. 2분 뒤에는 `up`도 빈 결과(`[]`)여야 통과합니다.

## 멀쩡한 서버인데 주기적으로 선이 끊긴다면

기본 설정에서 6분마다 값을 읽으면 정각에 읽은 값은 12시 5분에 조회 범위를 벗어납니다. 다음 수집은 12시 6분입니다. 매번 수집에 성공해도 그 사이 1분은 비어 있습니다.

내 PC에서 프로메테우스 조회 화면에 다음 식을 넣으면 표본을 읽은 지 몇 초가 지났는지 알 수 있습니다.

```promql
time() - timestamp(active_users{job="web", instance="web-01:9100"})
```

`time()`은 식을 계산하는 시각이고 `timestamp()`는 고른 표본의 시각입니다. 정각에 읽은 표본을 12시 4분에 조회하면 4분이 지났으니 240초가 나옵니다. 12시 5분에는 뺄셈에 쓸 표본이 없어 이 식의 결과도 사라집니다.

먼저 해당 수집 작업의 간격(`scrape_interval`)을 확인합니다. 간격을 1분으로 줄여 매분 정각에 수집에 성공한다고 해 봅니다. 내 PC에서 같은 식으로 12시 5분을 다시 조회합니다. 그 시각에 읽은 새 표본이 있어 결과는 0초입니다.

프로메테우스 서버의 `--query.lookback-delta`를 6분보다 길게 잡아도 빈 구간을 줄일 수 있습니다. 다만 같은 서버의 다른 조회에도 오래된 값이 보일 수 있습니다. 끝 표시가 있으면 여전히 선이 끊깁니다.

## 서버 한 대가 목록에서 빠져도 알림을 받으려면

내 PC의 프로메테우스 조회 화면에서 웹 서버 수집 실패를 알리는 조건을 확인합니다.

```promql
up{job="web"} == 0
```

이 조건은 `up`이 0인 줄만 남깁니다. 줄 자체가 사라지면 알림 조건에서도 빠집니다. 목록에 계속 있어야 하는 서버라면 [앞 글에서 본 `absent()`](/posts/prometheus-rate/)를 씁니다. 내 PC의 같은 화면에서 서버 이름과 포트까지 지정합니다.

```promql
absent(up{job="web", instance="web-01:9100"})
```

앞 실습의 1분 시점에는 첫 식에 0인 행이 남고 둘째 식은 비어 있습니다. 2분 시점에는 첫 식이 비고 둘째 식이 1을 돌려줍니다.

> [!WARNING]
> `up`이 사라졌다고 서버가 꺼졌다고 단정할 수는 없습니다. 수집 설정에서 포트만 바꿔도 예전 주소로는 값이 나오지 않습니다. 알림에 적은 `instance`와 현재 수집 대상의 `instance`가 같은지 먼저 봅니다.
