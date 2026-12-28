---
title: "프로메테우스 알림, 5분을 기다리는데 왜 8분에 뜰까"
description: "웹 서버를 끄지 않고 promtool로 알림이 뜨는 시각과 그때 알림에 적힐 서버 이름을 확인합니다."
category: observability
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`for: 5m`이면 규칙이 처음 실패를 확인한 때부터 5분을 기다립니다."
  - "2분마다 평가해 2분부터 줄곧 같은 서버의 실패를 확인하면 5분을 채운 뒤 첫 평가인 8분에 알림이 뜹니다."
  - "`promtool test rules`로 발동 직전과 발동 시점의 알림 목록이 예상과 맞는지 검사합니다."
tags: [Prometheus, promtool, 알림 규칙, 단위 테스트, eval_time]
needs: [prometheus-rate, alert-design]
next: [first-15-minutes, alert-routing]
sources:
  - { t: "Prometheus 공식 문서, Unit testing for rules", u: "https://prometheus.io/docs/prometheus/3.17/configuration/unit_testing_rules/" }
  - { t: "Prometheus 공식 문서, Alerting rules", u: "https://prometheus.io/docs/prometheus/3.17/configuration/alerting_rules/" }
  - { t: "Prometheus 3.17.0 소스, promtool의 평가 시각과 알림 비교", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/unittest.go" }
  - { t: "Prometheus 3.17.0 소스, 대기 시간과 발동 조건", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/rules/alerting.go#L466-L540" }
  - { t: "Prometheus 쿼리 문서, 마지막 표본과 시계열의 끝 표시", u: "https://prometheus.io/docs/prometheus/3.17/querying/basics/#staleness" }
---

웹 서버에서 5분 동안 지표를 읽지 못하면 알림이 뜨도록 설정했습니다. 12시 정각에는 잘 읽혔고 12시 1분부터 계속 실패했다고 해 봅니다. 12시 6분이면 알림이 떠 있을까요?

## 1분마다 수집하고 2분마다 평가합니다

정각부터 2분마다 알림 조건을 확인한다면 12시 6분에는 아직 대기 중입니다. 프로메테우스가 알림 조건을 확인하는 일을 규칙 평가라고 합니다.

내 리눅스 PC의 터미널에서 `seq`로 수집 시각과 평가 시각을 차례로 찍어 봅니다. 정각을 0분으로 놓고 첫 줄은 1분씩, 둘째 줄은 2분씩 늘립니다.

```console
$ seq -s ' ' 0 1 10
0 1 2 3 4 5 6 7 8 9 10
$ seq -s ' ' 0 2 10
0 2 4 6 8 10
```

수집에 처음 실패한 1분은 둘째 줄에 없습니다. 규칙이 실패를 처음 확인한 때는 **2분**입니다. 규칙에 적은 `for: 5m`은 이때부터 5분을 기다리라는 뜻입니다. 그런데 2분에 5분을 더한 7분도 둘째 줄에 없습니다.

시험에서는 `eval_time`에 알림을 확인할 시각을 적습니다. 5분을 채운 7분과 그다음 평가 시각인 8분을 짚어 봅니다.

```timeline
title: 1분부터 계속 수집에 실패할 때
desc: "0분부터 1분마다 수집하고 2분마다 평가합니다. 대기 시간은 `for: 5m`입니다."
events:
  - at: 0분
    t: 수집 성공
    tone: green
  - at: 1분
    t: 첫 실패
    d: 수집 결과만 기록
    tone: red
  - at: 2분
    t: 대기 시작
    d: 평가에서 처음 실패 확인
    tone: orange
  - at: 4분과 6분
    t: 대기 중
    d: 각각 2분, 4분 경과
    tone: orange
  - at: 7분
    t: 5분 경과
    d: "평가 없음 · `eval_time: 7m`"
  - at: 8분
    t: 알림 발동
    d: "실패 확인 · `eval_time: 8m`"
    tone: red
```

4분, 6분, 8분에도 같은 서버에서 지표를 읽지 못했다고 해 봅니다. 그러면 **12시 8분**에 알림이 대기 상태(`pending`)에서 발동 상태(`firing`)로 바뀝니다.

## 서버를 끄지 않고 시험합니다

프로메테우스는 지표 수집에 성공하면 [`up`](https://prometheus.io/docs/concepts/jobs_instances/)에 1을, 실패하면 0을 기록합니다. 한 번 기록한 값과 그 시각이 표본 하나입니다. 시험에서는 서버에 접속할 필요 없이 1과 0을 파일에 적어 줍니다. 프로메테우스 배포판에 들어 있는 `promtool`이 그 값을 시간순으로 읽어 규칙을 평가합니다.

도커를 쓸 수 있는 리눅스 PC의 Bash에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d /tmp/rule-tests.XXXXXXXX) && cd "$work"
```

이 폴더에 아래 내용을 `web.yml`로 저장합니다. `job="web"`은 웹 서버에서 지표를 읽는 수집 작업을 가리킵니다. 이 규칙은 `up`이 0인 웹 서버마다 `WebScrapeFailed`라는 이름으로 알림을 만듭니다.

```yaml
groups:
  - name: web
    interval: 2m
    rules:
      - alert: WebScrapeFailed
        expr: up{job="web"} == 0
        for: 5m
        labels:
          severity: page
```

이 글에는 간격 값이 세 개 나옵니다.

- 규칙 파일의 [`interval: 2m`](https://prometheus.io/docs/prometheus/3.17/configuration/recording_rules/#rule_group)은 운영할 때 규칙을 평가하는 간격입니다.
- 시험 파일의 `evaluation_interval: 2m`은 `promtool`이 규칙을 평가하는 간격입니다. `promtool`은 규칙 묶음의 `interval`을 보지 않으므로 운영과 같은 값을 여기에 적습니다. 적지 않으면 1분입니다.
- 시험 파일에서 `input_series` 바로 위의 `interval: 1m`은 입력 표본 사이의 간격입니다.

## 8분에 어느 서버의 알림이 떠야 할까

다섯 대 가운데 `web-01`과 `web-04`의 알림만 떠야 합니다. 두 서버 모두 1분부터 수집에 실패했는데 `web-04`는 6분에 표본이 하나 빠졌습니다.

내 PC의 같은 폴더에 아래 내용을 `test.yml`로 저장합니다. `instance`는 서버를 구별하는 라벨입니다. 각 줄의 `values`는 왼쪽부터 0분, 1분, 2분 순서로 읽습니다.

```yaml
rule_files: [web.yml]
evaluation_interval: 2m
tests:
  - interval: 1m
    input_series:
      - series: 'up{job="web", instance="web-01"}'
        values: '1 0 0 0 0 0 0 0 0 1 1'
      - series: 'up{job="web", instance="web-02"}'
        values: '1 1 1 1 1 1 1 1 1 1 1'
      - series: 'up{job="web", instance="web-03"}'
        values: '1 0 0 0 1 1 1 1 1 1 1'
      - series: 'up{job="web", instance="web-04"}'
        values: '1 0 0 0 0 0 _ 0 0 1 1'
      - series: 'up{job="web", instance="web-05"}'
        values: '1 0 0 0 0 0 stale 0 0 1 1'
    alert_rule_test:
      - eval_time: 2m
        alertname: WebScrapeFailed
        exp_alerts: []
      - eval_time: 4m
        alertname: WebScrapeFailed
        exp_alerts: []
      - eval_time: 7m
        alertname: WebScrapeFailed
        exp_alerts: []
      - eval_time: 8m
        alertname: WebScrapeFailed
        exp_alerts:
          - exp_labels: {job: web, instance: web-01, severity: page}
          - exp_labels: {job: web, instance: web-04, severity: page}
      - eval_time: 10m
        alertname: WebScrapeFailed
        exp_alerts: []
```

`eval_time: 7m`은 시험을 시작한 지 7분 뒤에 어떤 알림이 떠 있을지 검사하라는 뜻입니다. 7분에 평가를 한 번 더 하지는 않습니다. 이때 `promtool`은 직전인 6분의 평가 결과를 봅니다.

`exp_alerts: []`는 그 시각에 지정한 이름으로 **발동한 알림이 하나도 없어야 한다**는 뜻입니다. 대기 중인 알림은 세지 않습니다.

가령 규칙에 실수로 `for: 4m`을 적으면 6분에 벌써 알림이 뜹니다. 8분만 검사하면 같은 두 대의 알림이 떠 있으니 시험을 통과합니다. 7분에 목록이 비어 있어야 한다는 조건이 이 실수를 잡아냅니다.

## 6분에 표본이 빠진 서버도 왜 알림이 뜰까

프로메테우스는 6분에 `web-04`의 새 값이 없어서 1분 전에 기록한 0을 씁니다. 바로 아래 줄의 `web-05`와 비교해 보세요. 두 줄은 6분 자리에 적은 값 하나만 다릅니다.

| 서버 | 6분 입력 | 6분 평가에서 본 값 | 8분 평가 결과 |
| --- | --- | --- | --- |
| `web-04` | `_` (표본 누락) | 5분의 0 | 2분부터 대기해 발동 |
| `web-05` | `stale` (끝 표시) | 값 없음 | 8분부터 다시 대기 |

`_`는 그 시각의 표본만 비웁니다. `stale`은 [이 시계열이 끝났다는 표시](/posts/staleness/)라서 그 앞의 값을 쓰지 않습니다. 그래서 `web-05`는 6분에 대기가 끊깁니다. 7분부터 다시 0이 들어와도 규칙이 이 실패를 보는 건 8분입니다.

나머지 세 대 중 `web-01`은 1분부터 8분까지 줄곧 0입니다. `web-02`는 내내 정상이고, 잠깐 실패한 `web-03`은 4분 평가에서 이미 1로 돌아왔습니다.

## 알림에 붙은 서버 이름까지 확인합니다

`alertname`에 검사할 알림 이름을 적고, 같은 이름으로 발동할 알림을 한 목록에 모읍니다. `exp_labels`에는 입력에 있던 `job`과 `instance`를 적습니다. 규칙에서 붙인 심각도 라벨 `severity`도 들어갑니다. 두 건이 떠도 `web-04` 자리에 `web-05`가 들어가면 시험은 실패합니다.

작업 폴더를 컨테이너 안의 `/tests`에 읽기 전용으로 연결합니다. 내 PC의 작업 폴더에서 [프로메테우스 3.17.0 이미지](https://github.com/prometheus/prometheus/blob/v3.17.0/Dockerfile)의 `promtool`을 실행합니다. 아래는 [공식 소스에 나온 성공 출력 형식](https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/unittest.go#L63-L76)입니다. 파일마다 `Processing test file:` 줄이 먼저 나옵니다.

```console
$ docker run --rm --user "$(id -u):$(id -g)" \
    -v "$PWD:/tests:ro" --entrypoint /bin/promtool \
    prom/prometheus:v3.17.0 test rules /tests/test.yml
Processing test file: /tests/test.yml
  SUCCESS
```

9분에는 다섯 대 모두 `up`이 1입니다. 그래서 10분 평가에서는 두 알림이 다 꺼져야 합니다. `SUCCESS`는 이 마지막 검사까지 다섯 시점의 알림 목록이 예상과 일치했다는 뜻입니다. 휴대폰으로 통지가 오는지는 [시험용 수신처에서 따로 확인합니다](/posts/alert-design/).
