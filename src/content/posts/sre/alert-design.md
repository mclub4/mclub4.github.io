---
title: "새벽 3시에 울려도 되는 알림의 조건"
description: "매일 밤 울리는 CPU 알림을 걷어 내고, 주문 오류가 지금도 이어지는지 확인하는 규칙을 만듭니다."
category: sre
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "사용자가 지금 불편을 겪고, 당직자가 당장 할 일이 있을 때만 깨웁니다."
  - "최근 1시간과 5분의 오류 비율을 함께 보면 이미 끝난 장애로 당직자를 깨우는 일을 줄일 수 있습니다."
  - "낮에 해도 되는 일은 티켓으로 남기고, 원인을 찾을 때 쓸 수치는 대시보드에 둡니다."
tags: [알림, 당직, 오류 예산, SLO, Prometheus, Alertmanager]
needs: [slo-error-budget]
next: [first-15-minutes, prometheus-rate]
sources:
  - { t: "Google SRE 책 6장, 분산 시스템 모니터링", u: "https://sre.google/sre-book/monitoring-distributed-systems/" }
  - { t: "Google SRE 워크북 5장, 오류 예산 소모 속도와 알림", u: "https://sre.google/workbook/alerting-on-slos/" }
  - { t: "Prometheus 알림 규칙과 for", u: "https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/" }
  - { t: "Alertmanager 설정, group_by와 inhibit_rules", u: "https://prometheus.io/docs/alerting/latest/configuration/" }
  - { t: "Prometheus 함수, predict_linear", u: "https://prometheus.io/docs/prometheus/latest/querying/functions/#predict_linear" }
---

매일 새벽 3시면 휴대폰이 울립니다. ‘주문 서버 CPU 사용률 90%.’ 잠에서 깨 노트북을 열어 보면 주문은 잘 들어오고 속도도 평소와 같습니다. 오늘도 아무것도 손대지 않고 다시 눕습니다.

## CPU가 30%면 안 깨워도 될까

주문 버튼을 누른 뒤에 무슨 일이 생기는지 두 경우를 견줘 봅니다.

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
      - 주문한 사람 | 다시 시도하라는 문구가 뜹니다
    note: 당직자가 배포를 멈출 수 있습니다.
```

CPU 사용률이 90%에 이르면 전화가 오게 해 뒀다면 정작 주문이 안 되는 밤에는 조용합니다.

당직자를 깨울 때는 두 가지를 묻습니다. **지금 누가 어떤 불편을 겪고 있나? 아침까지 기다리면 늦는 일이 있나?** 두 번째 밤에는 배포를 멈춰서 같은 오류가 다른 서버로 퍼지는 일을 막을 수 있습니다.

그래서 주문 서버라면 전체 주문 요청 중 몇 건이 실패했는지부터 봅니다. 성공했어도 주문 번호가 뜨기까지 한참 걸렸다면 이 역시 사용자가 겪는 증상입니다. CPU 사용률은 응답이 왜 늦었는지 찾을 때 보도록 대시보드에 남겨 둡니다.

## 몇 건이나 실패하면 깨울까

예를 들어 주문 성공률 목표를 30일간 99.9%로 잡습니다. 이 목표를 SLO라고 합니다. 목표를 지키면서 실패해도 되는 몫은 전체 요청의 0.1%입니다. 이게 오류 예산입니다.

30일 내내 오류 비율이 0.1%면 마지막 날에 예산을 딱 맞게 다 씁니다. 이 속도를 1배로 잡습니다. 오류 비율이 0.2%면 예산을 두 배 빨리 씁니다.

구글 SRE 워크북에 나온 기준 하나를 써 봅니다. 한 시간에 30일치 오류 예산의 2%를 쓰는 속도입니다. 시간마다 요청 수가 같다고 놓고 계산합니다.

```console
$ awk 'BEGIN { print 30 * 24 * 0.02 / 1 }'
14.4
$ awk 'BEGIN { print 0.1 * 14.4 }'
1.44
```

30일은 720시간입니다. 1배 속도로 예산의 2%를 쓰려면 720시간의 2%인 14.4시간이 걸립니다. 그만큼을 한 시간에 쓰니 14.4배입니다. 둘째 명령은 허용한 오류 비율 0.1%에 이 배수를 곱합니다. **예산의 2%**를 쓰는 동안 **요청의 1.44%**가 실패한 셈입니다.

> [!WARNING]
> 새벽에 주문이 뜸하면 같은 오류 비율이라도 실패한 건수는 적습니다. 실제로 예산을 얼마나 썼는지 알려면 실패 건수를 30일 동안 허용한 실패 건수로 나눕니다.

## 지금도 주문이 실패할까

새벽 3시에 지난 한 시간의 주문 기록을 봅니다. 6만 건 중 1,200건이 실패했습니다. 오류 비율은 2%입니다. 기준인 1.44%를 넘었는데, 지금 배포를 멈춰야 할까요?

```spans
title: 새벽 2시부터 3시까지 들어온 주문
desc: 2시를 0분으로 놓았습니다. 60분이 지금입니다.
axis: { from: 0, to: 60, step: 5, unit: 분 }
rows:
  - t: 오류 발생
    bars: [{ from: 20, to: 40, t: "1,200건 실패", tone: red }]
  - t: 최근 1시간
    bars: [{ from: 0, to: 60, t: "6만 건 중 1,200건 실패", tone: orange }]
  - t: 최근 5분
    bars: [{ from: 55, to: 60, t: 0건, tone: green }]
foot: 2시 40분에 복구됐습니다. 마지막 5분 동안은 5천 건이 모두 성공했습니다.
```

한 시간치 기록에는 복구 전에 실패한 주문이 한동안 남습니다. 그래서 최근 5분도 따로 봅니다. 두 구간 모두 1.44%를 넘을 때만 알립니다. 그러면 복구 뒤에 한 시간치 오류 비율이 내려갈 때까지 기다릴 필요가 없습니다.

## 알림을 받고 처음 할 일을 적습니다

Prometheus는 수집한 수치가 규칙에 맞는지 주기적으로 확인합니다. 아래 규칙을 쓰려면 주문 오류 비율을 두 지표로 미리 계산해 둡니다. 최근 1시간은 `order_error_ratio_1h`, 최근 5분은 `order_error_ratio_5m`입니다. 각각 실패 건수를 같은 구간의 전체 요청 수로 나눕니다. 두 지표에는 같은 `service` 이름표를 붙입니다.

```yaml
groups:
  - name: orders
    rules:
      - alert: OrderErrors
        expr: |
          (order_error_ratio_5m{service="orders"} > 0.0144)
          and
          (order_error_ratio_1h{service="orders"} > 0.0144)
        labels:
          severity: page
        annotations:
          summary: '최근 5분 주문 실패율 {{ $value | humanizePercentage }}'
          dashboard: https://example.com/orders/errors
          action: "버전별 실패율을 보고 새 버전에서만 높으면 배포를 멈추세요."
```

`and`로 두 조건을 이으면 왼쪽 값이 남습니다. 그래서 휴대폰에 보낼 문구의 `$value`에는 최근 5분의 오류 비율이 들어갑니다. `humanizePercentage`는 이 값을 백분율로 바꿉니다.

여기서 `for: 5m`을 쓰면 뜻이 달라집니다. Prometheus는 조건이 처음 맞으면 5분을 더 기다립니다. 그동안 한 번이라도 조건이 깨지면 대기 시간을 처음부터 다시 셉니다. 최근 5분치를 이미 계산했으니 이 규칙에는 대기 시간을 더하지 않았습니다.

## 서버마다 전화가 오지 않게 합니다

Prometheus가 보낸 알림을 받아 당직자에게 전달하는 쪽은 Alertmanager입니다. 위 예에서는 `severity: page`가 붙은 알림을 당직자에게 보내도록 설정합니다. 통지 문구에는 실패율과 그래프 링크, 배포를 멈출 기준을 함께 넣습니다.

서버별로 따로 오는 알림은 `group_by: [service, alertname]`으로 묶습니다. 서버가 달라도 서비스와 알림 이름이 같으면 한 번에 보낼 수 있습니다.

같은 주문 장애로 경고와 긴급 알림이 함께 올 때는 `inhibit_rules`를 씁니다. 서비스와 알림 이름이 같고 긴급 알림이 떠 있는 동안에는 경고 통지를 막도록 정합니다.

## 아침에 해도 되는 일은 어디에 남길까

디스크가 90% 찼다면 남은 10%를 며칠 만에 쓸지 봅니다. Prometheus의 `predict_linear`는 지금까지의 변화를 직선으로 이어 앞으로의 값을 추정합니다.

남은 공간을 바이트 단위로 기록한 지표가 `disk_free_bytes`라면 이렇게 씁니다.

```promql
predict_linear(disk_free_bytes[6h], 3 * 86400) < 0
```

지난 6시간의 추세로 사흘 뒤를 내다봅니다. 두 번째 인수는 초 단위라 하루치인 86,400에 3을 곱했습니다. 예측값이 음수면 그 전에 디스크가 찬다는 뜻입니다. 아침에 증설을 시작해도 충분하면 담당자가 낮에 처리할 티켓을 만듭니다.

당직을 넘길 때는 밤에 울린 알림 옆에 실제로 한 일을 한 줄씩 적어 봅니다. 매일 새벽 3시마다 ‘주문 정상 확인, 조치 없음’만 적힌다면 CPU 90% 알림은 지웁니다.
