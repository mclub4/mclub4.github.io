---
title: "오류 예산 알림은 왜 1시간과 5분 두 창을 볼까"
description: "30일 99.9% SLO에서 소진 속도 14.4와 6을 계산하고, 두 창을 함께 볼 때 알림이 언제 울리고 꺼지는지 시험합니다."
category: sre
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "소진 속도는 지금 오류율을 SLO가 허용한 오류율로 나눈 값입니다. 1이면 30일이 끝날 때 오류 예산을 딱 다 씁니다."
  - "30일 99.9% SLO에서 1시간에 예산 2%를 쓰는 속도는 14.4, 6시간에 5%를 쓰는 속도는 6입니다."
  - "요청 수가 고르고 직전 창에 오류가 없었다면 긴 창이 울리는 시각을, 짧은 창이 꺼지는 시각을 정합니다. 5% 오류가 20분 이어지면 17.3분에 울리고 복구 3.6분 뒤에 꺼집니다."
tags: [오류 예산, 소진 속도, burn rate, SLO, Prometheus, 알림 규칙]
needs: [slo-error-budget, alert-design, prometheus-rate]
next: [rule-tests, mttr-trap]
sources:
  - { t: "Google SRE Workbook 5장, Alerting on SLOs", u: "https://sre.google/workbook/alerting-on-slos/" }
  - { t: "Prometheus 3.17, 기록 규칙과 규칙 묶음", u: "https://prometheus.io/docs/prometheus/3.17/configuration/recording_rules/" }
  - { t: "Prometheus, 기록 규칙 이름 짓는 법", u: "https://prometheus.io/docs/practices/rules/" }
  - { t: "Prometheus 3.17, and와 or, bool", u: "https://prometheus.io/docs/prometheus/3.17/querying/operators/" }
  - { t: "Prometheus 3.17.0 소스, rate()의 외삽", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/promql/functions.go#L633-L837" }
---

결제 서비스에 새 버전을 배포한 뒤 20분 동안 결제 요청의 5%가 실패했습니다. 이전 버전으로 되돌리자 실패는 멈췄습니다. 그런데 ‘최근 1시간 오류율’ 알림은 그 뒤로도 40분 넘게 울립니다. 당직자는 장애가 아직 이어지는지 대시보드를 다시 열어 봅니다.

## 소진 속도 1은 30일에 예산을 딱 다 쓰는 속도입니다

결제 성공률 목표(SLO)를 30일간 99.9%로 잡으면 허용하는 오류율은 0.1%입니다. 이 0.1%만큼의 실패가 [오류 예산](/posts/slo-error-budget/)입니다.

**소진 속도**(burn rate)는 지금 오류율을 허용 오류율로 나눈 값입니다. 오류율이 30일 내내 0.1%면 소진 속도는 1이고, 30일째에 예산이 딱 0이 됩니다. 오류율이 5%면 소진 속도는 50입니다. 이 속도면 30일치 예산을 `720시간 ÷ 50 = 14.4시간`에 다 씁니다.

어떤 창(최근 몇 시간) 동안 쓴 예산의 비율은 `소진 속도 × 창 길이 ÷ 30일`입니다. 거꾸로 풀면 알림 기준이 나옵니다. 30일은 720시간이고 3일은 72시간입니다.

내 PC의 터미널에서 1시간에 2%, 6시간에 5%, 3일에 10%를 쓰는 소진 속도를 구합니다. 출력은 awk의 기본 숫자 형식으로 적은 계산 결과입니다.

```console
$ awk 'BEGIN { print 0.02 * 720 / 1, 0.05 * 720 / 6, 0.1 * 720 / 72 }'
14.4 6 1
```

[SRE 워크북](https://sre.google/workbook/alerting-on-slos/)은 99.9% SLO의 출발점으로 이 세 묶음을 권합니다. 긴 창은 예산을 충분히 썼는지 보고, 짧은 창은 지금도 오류가 나는지 봅니다. 짧은 창은 긴 창의 12분의 1로 잡습니다.

| 통지 | 긴 창 | 짧은 창 | 소진 속도 기준 | 울릴 때까지 쓴 예산 |
| --- | --- | --- | --- | --- |
| 당직 호출 | 1시간 | 5분 | 14.4 | 2% |
| 당직 호출 | 6시간 | 30분 | 6 | 5% |
| 티켓 | 3일 | 6시간 | 1 | 10% |

## 창 하나만 보면 늦게 꺼지거나 너무 자주 울립니다

처음 장면을 숫자로 따라가 봅니다. 요청은 분마다 같은 수만큼 들어오고, 장애 전 1시간 동안 오류는 없었다고 놓습니다.

1시간 창의 오류율은 `5% × 오류가 이어진 분 ÷ 60`입니다. 이 값이 1.44%(14.4 × 0.1%)를 넘으려면 오류가 `60 × 1.44 ÷ 5 = 17.28`분 이어져야 합니다. 복구한 뒤에도 20분치 오류는 40분 동안 창 안에 그대로 남습니다. 그다음부터 빠지기 시작해 복구 42.72분 뒤에야 기준 아래로 내려갑니다.

5분 창만 보면 반대입니다. 장애 1.44분 만에 울리니 빠릅니다. 그런데 1분 동안 10%만 실패하고 끝난 짧은 튐에도 5분 평균이 2%가 되어 울립니다. 이 튐이 쓴 예산은 0.23%뿐입니다. 30일 예산은 전면 장애 43.2분어치이고, 10% 실패 1분은 전면 장애 0.1분어치입니다.

```spans
title: 5% 오류가 20분 이어질 때 각 조건이 참인 구간
desc: 요청이 분마다 같고 장애 전에는 오류가 없었다고 놓았습니다.
axis: { from: 0, to: 70, step: 10, unit: 분 }
rows:
  - t: 실제 오류
    bars: [{ from: 0, to: 20, t: 오류율 5%, tone: red }]
  - t: 5분 창 기준 초과
    bars: [{ from: 1.4, to: 23.6, t: 1.4~23.6분, tone: orange }]
  - t: 1시간 창 기준 초과
    bars: [{ from: 17.3, to: 62.7, t: 17.3~62.7분, tone: orange }]
  - t: 둘 다 참일 때 알림
    bars: [{ from: 17.3, to: 23.6, t: 17.3~23.6분, tone: blue }]
```

두 조건을 `and`로 묶으면 1시간 창이 기준을 넘는 17.28분에 울립니다. 이때 쓴 예산은 `50 × 17.28분 ÷ 43,200분 = 2%`입니다. 복구한 뒤에는 5분 창의 오류율 `5% × (5 - 지난 분) ÷ 5`가 1.44% 아래로 내려가는 3.56분 뒤에 꺼집니다.

짧은 창은 긴 창의 12분의 1이라 같은 오류율이면 12분의 1 시간 만에 기준을 넘습니다. 그래서 울리는 시각은 긴 창이 정하고, 꺼지는 시각은 짧은 창이 정합니다.

## 오류율에 따라 먼저 울리는 규칙이 다릅니다

직전 창에 오류가 없었다면 긴 창이 기준에 닿는 시간은 `창 길이 × 소진 속도 기준 × 0.1% ÷ 오류율`입니다. 오류율이 기준보다 낮으면 그 규칙은 끝내 울리지 않습니다.

| 오류율 | 1시간·14.4 규칙 | 6시간·6 규칙 | 예산을 다 쓰는 시간 |
| --- | --- | --- | --- |
| 100% | 52초 | 2.2분 | 43.2분 |
| 5% | 17.3분 | 43.2분 | 14.4시간 |
| 1% | 울리지 않음 | 3시간 36분 | 3일 |
| 0.5% | 울리지 않음 | 울리지 않음 | 6일 |

오류율 1%는 1시간 규칙의 기준 1.44%에 못 미칩니다. 대신 6시간 규칙이 예산 5%를 쓴 3시간 36분에 당직자를 부릅니다. 0.5%는 두 호출 규칙을 모두 피하지만 3일 티켓 규칙이 14.4시간에 잡습니다.

## 기록 규칙으로 네 창의 오류 비율을 만듭니다

결제 서버는 받은 요청 수를 `slo_requests_total`, 실패한 요청 수를 `slo_errors_total`에 0부터 누적합니다. 두 카운터에는 `service="checkout"` 라벨이 붙습니다.

호출 규칙 두 개에는 5분, 30분, 1시간, 6시간 창이 필요합니다. 6시간 창은 읽을 표본이 많아서 대시보드와 여러 알림이 저마다 계산하면 부담이 커집니다. 그래서 기록 규칙(recording rule)으로 1분마다 한 번 계산해 새 시계열로 저장하고, 알림과 대시보드는 그 값을 읽습니다.

내 PC에서 [Prometheus 배포 파일](https://prometheus.io/download/) v3.17.0을 풀고 `promtool`이 든 폴더를 `PATH`에 추가합니다. 같은 PC에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `slo.yml`로 저장합니다. 이름은 Prometheus가 권하는 `집계 수준:지표:연산` 형식을 따릅니다.

```yaml
groups:
  - name: checkout-slo
    interval: 1m
    rules:
      - record: service:slo_errors_per_request:ratio_rate5m
        expr: |
          sum by (service) (rate(slo_errors_total[5m]))
          /
          sum by (service) (rate(slo_requests_total[5m]))
      - record: service:slo_errors_per_request:ratio_rate30m
        expr: |
          sum by (service) (rate(slo_errors_total[30m]))
          /
          sum by (service) (rate(slo_requests_total[30m]))
      - record: service:slo_errors_per_request:ratio_rate1h
        expr: |
          sum by (service) (rate(slo_errors_total[1h]))
          /
          sum by (service) (rate(slo_requests_total[1h]))
      - record: service:slo_errors_per_request:ratio_rate6h
        expr: |
          sum by (service) (rate(slo_errors_total[6h]))
          /
          sum by (service) (rate(slo_requests_total[6h]))
      - alert: ErrorBudgetBurn
        expr: |
          (
            service:slo_errors_per_request:ratio_rate1h > (14.4 * 0.001)
            and
            service:slo_errors_per_request:ratio_rate5m > (14.4 * 0.001)
          )
          or
          (
            service:slo_errors_per_request:ratio_rate6h > (6 * 0.001)
            and
            service:slo_errors_per_request:ratio_rate30m > (6 * 0.001)
          )
        labels:
          severity: page
        annotations:
          summary: 30일 오류 예산을 빠르게 쓰고 있습니다
```

`0.001`은 `1 - 0.999`, 곧 허용 오류율입니다. 한 묶음 안의 규칙은 같은 평가 시각에 위에서부터 차례로 돌기 때문에 알림은 방금 기록한 값을 읽습니다.

`and`가 짝을 찾는 규칙은 [알림 설계 글](/posts/alert-design/)에서 다뤘습니다. 여기서는 지표 이름을 빼면 `service` 라벨만 남아 서비스별로 짝이 맞습니다. 두 호출 조건을 `or`로 한 알림에 묶었습니다. 둘이 동시에 참이어도 알림은 서비스마다 하나입니다.

같은 폴더에서 문법을 검사합니다. 출력은 v3.17.0 [promtool 소스](https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/main.go#L930-L962)가 찍는 형식입니다.

```console
$ promtool check rules slo.yml
Checking slo.yml
  SUCCESS: 5 rules found
```

## 울리는 시각과 꺼지는 시각을 시험합니다

처음 장면을 시험 입력으로 옮깁니다. 6시간 창이 정상 요청으로 차도록 360분 동안은 분당 1,000건이 모두 성공합니다. 360분부터 20분 동안은 분당 50건, 곧 5%가 실패합니다. 같은 폴더에 아래 내용을 `test.yml`로 저장합니다. 시험 파일 문법은 [promtool로 규칙 시험하기](/posts/rule-tests/)에서 다뤘습니다.

```yaml
rule_files: [slo.yml]
evaluation_interval: 1m
tests:
  - interval: 1m
    input_series:
      - series: 'slo_requests_total{service="checkout"}'
        values: '0+1000x400'
      - series: 'slo_errors_total{service="checkout"}'
        values: '0x360 50+50x19 1000x20'
    alert_rule_test:
      - eval_time: 376m
        alertname: ErrorBudgetBurn
        exp_alerts: []
      - eval_time: 379m
        alertname: ErrorBudgetBurn
        exp_alerts:
          - exp_labels: {service: checkout, severity: page}
            exp_annotations: {summary: 30일 오류 예산을 빠르게 쓰고 있습니다}
      - eval_time: 382m
        alertname: ErrorBudgetBurn
        exp_alerts:
          - exp_labels: {service: checkout, severity: page}
            exp_annotations: {summary: 30일 오류 예산을 빠르게 쓰고 있습니다}
      - eval_time: 385m
        alertname: ErrorBudgetBurn
        exp_alerts: []
    promql_expr_test:
      - expr: 'service:slo_errors_per_request:ratio_rate1h > bool (14.4 * 0.001)'
        eval_time: 385m
        exp_samples:
          - labels: '{service="checkout"}'
            value: 1
```

장애 16분째인 376분에는 1시간 창이 800건 ÷ 6만 건으로 1.33%라 알림이 없어야 합니다. 19분째인 379분에는 1.58%로 울려 있어야 합니다. 복구 2분 뒤인 382분에는 5분 창이 2.5%라 아직 울립니다.

복구 5분 뒤인 385분에는 5분 창에 실패가 없어 알림이 꺼져야 합니다. 이때도 1시간 창은 1.67%로 기준을 넘습니다. 마지막 `promql_expr_test`가 이를 확인합니다. `bool`을 붙인 비교는 참이면 1을 돌려주고 지표 이름을 뺍니다.

시험은 1분마다 찍은 표본으로 `rate()`를 계산하고, 창 끝의 빈 구간은 [외삽](/posts/prometheus-rate/)으로 채웁니다. 그래서 연속으로 계산한 17.28분, 3.56분과 1분 안쪽에서 어긋날 수 있어 경계에서 먼 시각을 골랐습니다.

같은 폴더에서 시험을 실행합니다. 출력은 v3.17.0 [promtool 소스](https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/unittest.go#L63-L76)가 찍는 형식입니다.

```console
$ promtool test rules test.yml
Processing test file: test.yml
  SUCCESS
```

`SUCCESS`는 네 시각의 알림 목록과 385분의 1시간 창 결과가 모두 예상과 같았다는 뜻입니다. 확인이 끝나면 작업 폴더를 지웁니다.

```bash
cd ~ && rm -r -- "$work"
```

## 요청이 적으면 실패 한 건이 예산의 14%입니다

시간당 요청이 10건인 서비스라면 30일 동안 7,200건이고 예산은 7.2건입니다. 실패 한 건이 예산의 13.9%를 씁니다. 그 시간의 오류율은 10%, 소진 속도는 100이라 두 창이 모두 기준을 넘어 바로 울립니다. 워크북은 이 예를 1,000배라고 적었지만 `10% ÷ 0.1%`는 100이고, 예산 13.9%도 100배일 때의 값입니다.

워크북은 이럴 때 합성 요청을 넣거나, 같은 제품을 이루는 작은 서비스들을 하나로 묶어 세거나, 재시도로 실패 한 건의 피해를 줄이는 방법을 듭니다. 실패 한 건이 정말 사람을 깨울 일이 아니라면 SLO를 낮추는 것도 방법입니다. [합성 요청으로 감시하는 예](/posts/alert-design/)는 따로 다뤘습니다.

> [!WARNING]
> 소진 속도의 최댓값은 `1 ÷ 허용 오류율`입니다. SLO가 90%면 전면 장애에도 소진 속도는 10이라 14.4 규칙은 울리지 않습니다. 반대로 99.999%면 30일 예산이 전면 장애 26초어치라 알림이 닿기 전에 예산이 바닥날 수 있습니다. 목표가 아주 낮거나 높으면 기준과 창을 다시 계산합니다.
