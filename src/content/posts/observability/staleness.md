---
title: "꺼진 서버의 그래프는 언제 끊길까"
description: "서버를 껐는데 접속자 수가 그대로라면 마지막으로 값을 읽은 시각과 수집 결과를 함께 봅니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "프로메테우스는 그래프에 점을 찍을 때 기본으로 최근 5분 안의 마지막 표본을 씁니다."
  - "그 사이에 시계열이 끝났다는 표시가 있으면 이전 값은 쓰지 않습니다."
  - "수집에 실패하면 `up`이 0이 됩니다. 수집 대상 목록에서 빠지면 잠시 뒤 `up`도 사라집니다."
tags: [Prometheus, PromQL, staleness, lookback delta, up, 알림]
needs: [prometheus-rate]
next: [cardinality]
sources:
  - { t: "Prometheus 쿼리 문서, Staleness", u: "https://prometheus.io/docs/prometheus/latest/querying/basics/#staleness" }
  - { t: "Prometheus 3.5.0 소스, 수집 실패와 대상 삭제 처리", u: "https://github.com/prometheus/prometheus/blob/v3.5.0/scrape/scrape.go#L1390-L1518" }
  - { t: "Prometheus 3.0부터 달라진 조회 구간의 시작점", u: "https://prometheus.io/docs/prometheus/latest/migration/#range-selectors-and-lookback-exclude-samples-coinciding-with-the-left-boundary" }
  - { t: "Prometheus 변경 기록, 2.0과 2.48의 시계열 처리 방식", u: "https://github.com/prometheus/prometheus/blob/v3.5.0/CHANGELOG.md" }
  - { t: "Prometheus 쿼리 함수 time(), timestamp(), absent()", u: "https://prometheus.io/docs/prometheus/latest/querying/functions/" }
---

웹 서버를 껐는데 그래프에는 접속자 수가 여전히 8명으로 나옵니다. 새로 고침을 해도 선이 옆으로 쭉 이어집니다. 다른 서버를 껐을 때는 금세 선이 끊겼는데 무슨 차이일까요?

## 서버를 끄면 0이 될까

프로메테우스는 서버에서 값을 읽을 때마다 수집에 성공했는지 따로 기록합니다. 이 지표가 [`up`](https://prometheus.io/docs/concepts/jobs_instances/)입니다. 접속자 수는 웹 서버가 알려 주지만 `up`은 프로메테우스가 직접 씁니다.

[공식 문서의 `up` 조회 결과](https://prometheus.io/docs/prometheus/latest/querying/api/#instant-queries)를 `response.json`에 담았습니다. `jq`로 수집 작업 이름과 `up` 값만 꺼내 봅니다.

```console
$ jq -r '.data.result[] | [.metric.job,.value[1]] | join(" ")' response.json
prometheus 1
node 0
```

첫 줄은 수집에 성공했고 둘째 줄은 실패했습니다. 둘째 줄에도 값이 있습니다. 서버가 응답하지 않아도 프로메테우스는 수집에 실패했다는 사실을 압니다.

그럼 접속자 수에는 얼마를 적어야 할까요? 0명을 확인한 적은 없으니 0을 적을 수 없습니다. 그렇다고 마지막으로 확인한 8명을 계속 보여 줘도 곤란합니다.

## 점을 찍을 때마다 서버에 물어볼까

프로메테우스가 1분마다 접속자 수를 읽고 그래프에는 15초마다 점을 찍는다고 해 봅니다. 12시 정각에 8명을 확인했습니다. 15초 뒤에는 어떤 값을 찍을까요?

프로메테우스의 쿼리 언어인 PromQL로 접속자 수를 조회합니다. 여기서는 웹 서버가 `active_users`라는 이름으로 접속자 수를 내보낸다고 해 봅니다.

```promql
active_users{job="web", instance="web-01:9100"}
```

그래프를 그릴 때는 점을 찍을 시각마다 이 식을 계산합니다. 그 시각에 읽은 값이 없으면 시간을 거슬러 올라가 가장 가까운 표본을 고릅니다. 그래서 15초 뒤에도 정각에 읽은 8이 나옵니다.

얼마 전까지 거슬러 올라갈지 정하는 시간이 **lookback delta**입니다. 기본값은 5분입니다. 프로메테우스 3.0부터는 정확히 5분 전의 표본은 빼고 고릅니다.

## 5분이 지나기 전에 선이 끊기는 이유

정각에 값을 읽은 직후 서버를 껐습니다. 12시 1분에 다시 읽으려니 연결이 안 됩니다. 이때 프로메테우스는 앞서 읽었던 앱의 시계열마다 **여기서 끝났다는 표시**를 남깁니다. 이 표시를 staleness marker라고 합니다.

PromQL은 마지막 표본이 이 표시라면 거기서 멈춥니다. 1분 전의 8을 찾아서 쓰지 않습니다.

```spans
title: 정각에 읽은 8이 조회되는 시간
desc: 이후에 새 값이 들어오지 않는 두 경우입니다.
axis: { from: 0, to: 5, step: 1, unit: 분 }
rows:
  - t: 1분 뒤 표시
    bars: [{ from: 0, to: 1, t: 8, tone: blue }]
  - t: 표시 없음
    bars: [{ from: 0, to: 5, t: 8, tone: orange }]
foot: 막대가 끝나는 시각부터는 값이 없습니다.
```

이번에는 서버의 응답에서 접속자 수만 빠졌다면 어떨까요? 수집에는 성공했으니 `up`은 1입니다. 빠진 시계열에만 끝 표시가 붙고 나머지 지표는 계속 보입니다.

프로메테우스는 2.0부터 끝 표시를 남깁니다. 앞서 살펴본 시계열에서는 프로메테우스가 값을 읽은 시각을 각 표본에 기록합니다.

앱이 측정 시각을 직접 적어 보내기도 합니다. 프로메테우스가 그 시각을 그대로 쓰면 기본 설정에서는 끝 표시를 남기지 않습니다. 이때는 마지막 측정 시각부터 5분 동안 8이 보일 수 있습니다. 프로메테우스 2.48부터는 수집 설정에 [`track_timestamps_staleness: true`](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#scrape_config)를 넣을 수 있습니다. 그러면 앱이 시각을 적은 시계열에도 끝 표시를 남깁니다.

## 수집 목록에서 서버를 빼면 어떻게 될까

이번에는 서버를 끄면서 수집 대상 목록에서도 뺐습니다. 이제 프로메테우스는 이 서버에 접속을 시도하지 않습니다. 그래서 `up`이 0으로 바뀌는 일도 없습니다.

대상이 곧 다시 등록될 수도 있어 프로메테우스는 잠시 기다립니다. 끝 표시를 쓴 시각과 그 표시에 적힌 시각을 비교해 보세요.

```timeline
title: 수집 간격이 1분이고 서버가 돌아오지 않을 때
events:
  - at: "12:00"
    t: 마지막 수집 성공
    d: 직후에 목록에서 삭제
  - at: "12:01"
    t: 첫 수집 예정 시각
    d: 끝 표시에 쓸 시각을 기억합니다
    tone: orange
  - at: "12:02 직후"
    t: 끝 표시 기록
    d: 앱 지표와 up에 12시 1분으로 기록합니다
    tone: blue
```

12시 1분 30초에 조회하면 아직 `up`이 1로 보일 수 있습니다. 끝 표시가 들어온 뒤 같은 시각을 다시 조회하면 그 줄이 사라집니다.

## 멀쩡한 서버인데 주기적으로 선이 끊긴다면

6분마다 값을 읽으면 정각에 읽은 값은 12시 5분에 조회 범위를 벗어납니다. 다음 수집은 12시 6분입니다. 매번 수집에 성공해도 그 사이 1분은 비어 있습니다.

그래프에서 보이는 값이 몇 초 전에 찍힌 표본인지 확인하려면 이렇게 조회합니다.

```promql
time() - timestamp(active_users{job="web", instance="web-01:9100"})
```

`time()`은 식을 계산하는 시각이고 `timestamp()`는 고른 표본의 시각입니다. 정각에 읽은 표본이라면 12시 4분에는 240이 나옵니다. 12시 5분에는 뺄셈에 쓸 표본이 없어 이 식의 결과도 사라집니다.

수집 간격(`scrape_interval`)을 줄이면 새 값을 더 자주 읽습니다. 수집 간격을 유지해야 한다면 프로메테우스를 시작할 때 `--query.lookback-delta`를 수집 간격보다 길게 줍니다. 그만큼 오래된 값도 보이지만 끝 표시를 만난 곳에서는 여전히 선이 끊깁니다.

## 서버 한 대가 목록에서 빠져도 알림을 받으려면

웹 서버에서 값을 읽지 못했을 때 쓰는 알림 조건입니다.

```promql
up{job="web"} == 0
```

이 조건은 `up`이 0인 줄만 남깁니다. 줄 자체가 사라지면 알림 조건에서도 빠집니다. 항상 목록에 있어야 하는 서버라면 [앞 글에서 본 `absent()`](/posts/prometheus-rate/)에 서버 이름과 포트까지 지정합니다.

```promql
absent(up{job="web", instance="web-01:9100"})
```

> [!WARNING]
> `up`이 사라졌다고 서버가 꺼졌다고 단정할 수는 없습니다. 수집 설정에서 포트만 바꿔도 예전 주소로는 값이 나오지 않습니다. 알림에 적은 `instance`와 현재 수집 대상의 `instance`가 같은지 먼저 봅니다.
