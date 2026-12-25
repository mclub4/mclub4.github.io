---
title: "새벽 3시에 울려도 되는 알림의 조건"
description: "매일 밤 울리는 CPU 알림을 걷어 내고, 주문 오류가 지금도 이어지는지 확인하는 규칙을 만듭니다."
category: sre
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "이미 생긴 사용자 피해를 줄이거나 임박한 장애를 막기 위해 지금 조치해야 할 때 당직자를 깨웁니다."
  - "주문이 꾸준히 들어올 때는 최근 1시간과 5분의 오류 비율을 함께 보고, 요청 중단과 지표 누락은 따로 감시합니다."
  - "낮에 해도 되는 일은 티켓으로 남기고, 원인을 찾을 때 쓸 수치는 대시보드에 둡니다."
tags: [알림, 당직, 오류 예산, SLO, Prometheus, Alertmanager]
needs: [slo-error-budget]
next: [burn-rate-alert, rule-tests, first-15-minutes, prometheus-rate]
sources:
  - { t: "Google SRE 책 6장, 분산 시스템 모니터링", u: "https://sre.google/sre-book/monitoring-distributed-systems/" }
  - { t: "Google SRE 워크북 5장, 오류 예산 소모 속도와 알림", u: "https://sre.google/workbook/alerting-on-slos/" }
  - { t: "Prometheus 연산자, and와 라벨 일치 조건", u: "https://prometheus.io/docs/prometheus/3.17/querying/operators/#logicalset-binary-operators" }
  - { t: "Prometheus 함수, absent와 rate, predict_linear", u: "https://prometheus.io/docs/prometheus/3.17/querying/functions/" }
---

매일 새벽 3시면 휴대폰이 울립니다. ‘주문 서버 CPU 사용률 90%.’ 잠에서 깨 노트북을 열어 보면 주문은 잘 들어오고 속도도 평소와 같습니다. 오늘도 아무것도 손대지 않고 다시 눕습니다.

## CPU가 30%면 안 깨워도 될까

CPU 사용률이 30%여도 주문 오류가 번지기 전에 배포를 멈춰야 한다면 깨웁니다.

```compare
title: 같은 쇼핑몰의 서로 다른 두 밤
panels:
  - t: CPU 90%
    tone: green
    steps:
      - 야간 집계 시작 | 어제 매출을 계산합니다
      - 주문 1,000건 | 1,000건 모두 성공
      - 주문한 사람 | 바로 주문 번호를 받습니다
    note: 집계가 끝나면 사용률도 내려갑니다.
  - t: CPU 30%
    tone: red
    steps:
      - 새 버전 배포 | 일부 주문에서 오류가 납니다
      - 주문 1,000건 | 20건 실패
      - 주문에 실패한 사람 | 다시 시도하라는 문구가 뜹니다
    note: 당직자가 배포를 멈출 수 있습니다.
```

CPU 사용률이 90%에 이르러야 전화가 오게 해 두면 정작 주문이 실패하는 밤에는 조용합니다.

그래서 전체 주문 요청 중 몇 건이 실패했는지부터 봅니다. 성공해도 주문 번호가 뜨기까지 한참 걸리면 사용자는 불편합니다. CPU 사용률은 응답이 왜 늦었는지 찾을 때 보도록 대시보드에 남겨 둡니다.

## 몇 건이나 실패하면 깨울까

주문 성공률 목표(SLO)를 30일간 99.9%로 잡습니다. 그러면 오류 예산은 전체 요청의 0.1%입니다. 지금 오류 비율을 이 0.1%로 나눈 값을 소진 속도(burn rate)라고 합니다. 30일 내내 오류 비율이 0.1%면 소진 속도는 1이고, 30일째에 예산을 딱 다 씁니다.

구글 SRE 워크북은 한 시간에 30일치 예산의 2%를 쓰는 속도인 14.4를 당직 호출 기준으로 권합니다. 오류 비율로 바꾸면 14.4 × 0.1%, 곧 **1.44%**입니다.

> [!WARNING]
> 새벽에 주문이 뜸하면 같은 오류 비율이라도 실패한 건수는 적습니다. 실제로 예산을 얼마나 썼는지 알려면 실패 건수를 30일 동안 허용한 실패 건수로 나눕니다.

## 지금도 주문이 실패할까

최근 1시간의 오류 비율만 보면 복구한 뒤에도 실패한 주문이 한동안 창 안에 남아 알림이 계속 울립니다. 최근 5분만 보면 1분 동안 10%가 실패하고 끝난 짧은 튐에도 울립니다. 그래서 이 규칙은 최근 1시간과 5분의 오류 비율이 **둘 다 1.44%를 넘을 때**만 알립니다.

요청이 고르게 들어오고 직전 한 시간에 오류가 없었다면 울리는 시각은 1시간 창이, 꺼지는 시각은 5분 창이 정합니다. 5% 오류가 20분 이어지면 17.3분에 울리고 복구 3.6분 뒤에 꺼집니다. 14.4를 구하는 계산과 이 시각을 promtool로 시험하는 방법은 [오류 예산 알림의 두 창](/posts/burn-rate-alert/)에서 다룹니다.

> [!WARNING]
> 새벽 한 시간에 주문이 10건뿐이고 마지막 5분에는 1건만 들어왔다고 해 봅니다. 그 1건만 실패해도 한 시간은 10%, 5분은 100%입니다. 재시도로 해결되는 실패라면 이런 시간대에는 외부에서 시험 주문을 넣고, 시험 주문이 연달아 실패할 때 깨웁니다.

주문 한 건이라도 지금 처리해야 피해를 막을 수 있는 서비스라면 비율을 기다리지 않고 첫 실패에 알립니다.

## 알림을 받고 처음 할 일을 적습니다

알림에 버전별 실패율을 볼 링크와 배포를 멈출 기준을 적습니다. Prometheus는 서버마다 0부터 누적한 전체 요청 수와 실패 수를 읽습니다. 두 지표에 서비스 이름을 나타내는 라벨 `service="orders"`를 붙입니다.

내 PC에서 규칙 파일을 둘 빈 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `orders.yml`로 저장합니다. `rate`로 구한 초당 실패 수와 초당 요청 수를 각각 서비스별로 더한 뒤 나눕니다.

```yaml
groups:
  - name: orders
    rules:
      - record: order_error_ratio_5m
        expr: |
          sum by (service) (rate(order_failures_total[5m]))
          /
          sum by (service) (rate(order_requests_total[5m]))
      - record: order_error_ratio_1h
        expr: |
          sum by (service) (rate(order_failures_total[1h]))
          /
          sum by (service) (rate(order_requests_total[1h]))
      - alert: OrderErrors
        expr: |
          (order_error_ratio_5m{service="orders"} > 0.0144)
          and on(service)
          (order_error_ratio_1h{service="orders"} > 0.0144)
        labels:
          severity: page
        annotations:
          summary: '최근 5분 주문 실패율 {{ $value | humanizePercentage }}'
          dashboard: https://example.com/orders/errors
          action: "새 버전에서만 실패율이 높으면 배포를 멈춥니다."
```

`and`는 기본적으로 지표 이름을 뺀 라벨이 모두 같아야 짝을 찾습니다. 여기서는 서비스별로 값 하나를 남기고 `on(service)`로 서비스 이름만 맞춥니다. `$value`에는 왼쪽 값인 최근 5분의 오류 비율이 들어갑니다. `humanizePercentage`는 이 값을 백분율로 바꿉니다.

여기서 `for: 5m`까지 넣으면 조건이 처음 맞은 뒤 5분을 더 기다립니다. 그동안 평가할 때마다 조건이 맞아야 알립니다. 이 규칙에는 넣지 않습니다. 5분 창이 이미 지금도 실패가 이어지는지 확인하기 때문입니다.

## 주문이 끊기면 따로 알립니다

최근 5분간 요청도 실패도 0건이면 0을 0으로 나눠 오류 비율을 구할 수 없습니다. 지표가 빠져도 이 규칙은 알림을 놓칠 수 있습니다.

| 살필 상황 | 별도 알림 조건의 예 |
| --- | --- |
| 요청 급감 | 평소 분당 1,000건이던 시간대에 최근 5분간 분당 평균 100건 미만 |
| 지표 누락 | 주문 서비스의 요청 지표가 하나도 없어 `absent(order_requests_total{service="orders"})`가 1을 반환 |
| 외부 점검 실패 | 결제와 배송이 일어나지 않는 시험 주문을 외부에서 1분마다 넣어 2회 연속 실패 |

## 서버마다 전화가 오지 않게 합니다

규칙이 제때 울려도 휴대폰까지 통지가 오는지는 따로 확인해야 합니다. Alertmanager에서 `severity: page`가 붙은 알림을 당직자에게 보내도록 정합니다. 시험용 수신처에서 실패율과 그래프 링크, 배포를 멈출 기준이 보이는지 확인합니다.

서버별 알림은 같은 통지 경로에서 `group_by: [service, alertname]`으로 묶습니다. 서비스와 알림 이름이 같으면 한 번에 보낼 수 있습니다. 긴급 알림이 떠 있는 동안 같은 서비스와 알림 이름의 경고 통지는 `inhibit_rules`로 막을 수 있습니다.

## 아침에 해도 되는 일은 어디에 남길까

디스크가 90% 찼다면 남은 10%를 언제 다 쓸지 봅니다. node_exporter는 일반 사용자가 쓸 수 있는 남은 공간을 `node_filesystem_avail_bytes`에 바이트 단위로 기록합니다. Prometheus 조회 화면에서 루트 파일 시스템(`/`)을 보는 다음 식을 실행합니다.

```promql
predict_linear(node_filesystem_avail_bytes{mountpoint="/"}[6h], 3 * 86400) < 0
```

`predict_linear`는 지난 6시간의 추세를 직선으로 연장합니다. 두 번째 인수는 초 단위라 사흘은 `3 × 86,400`초입니다. 예측값이 음수면 이 추세로는 사흘 안에 공간이 부족해질 수 있습니다.

아침에 증설을 시작해도 충분하면 티켓을 남깁니다. 반대로 30분 뒤면 디스크가 꽉 차서 주문을 저장하지 못할 상황이라면 지금 당직자를 깨웁니다.

당직을 넘길 때는 밤에 울린 알림 옆에 실제로 한 일을 한 줄씩 적어 봅니다. 매일 새벽 3시마다 ‘주문 정상 확인, 조치 없음’만 적힌다면 CPU 90% 알림은 지웁니다.
