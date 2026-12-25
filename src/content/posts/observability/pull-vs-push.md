---
title: "Prometheus는 왜 직접 값을 가져갈까"
description: "대기 중인 작업이 0건일 때와 앱이 응답하지 않을 때를 Prometheus가 어떻게 구별하는지 살펴봅니다."
category: observability
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "프로메테우스는 앱에 직접 값을 요청하므로 앱이 알려 준 0과 수집 실패를 구별할 수 있습니다."
  - "수집 대상 목록에 있는 앱은 수집에 성공하면 `up`이 1, 실패하면 0입니다."
  - "서비스 전체의 주문 집계처럼 특정 서버에 묶이지 않는 짧은 배치 작업은 Pushgateway에 마지막 성공 시각을 남길 수 있습니다."
tags: [Prometheus, pull, push, up, Pushgateway]
needs: [metric-types]
next: [staleness]
sources:
  - { t: "Prometheus가 수집할 때 기록하는 지표", u: "https://prometheus.io/docs/concepts/jobs_instances/" }
  - { t: "Prometheus 지표의 텍스트 형식", u: "https://prometheus.io/docs/instrumenting/exposition_formats/" }
  - { t: "Prometheus 수집 설정과 조회 화면", u: "https://prometheus.io/docs/prometheus/3.17/getting_started/" }
  - { t: "Prometheus에서 Pushgateway를 쓰는 경우", u: "https://prometheus.io/docs/practices/pushing/" }
  - { t: "Pushgateway가 기록하는 마지막 전송 성공 시각", u: "https://github.com/prometheus/pushgateway/blob/v1.11.5/README.md#about-timestamps" }
---

작업 대기 건수 그래프가 한동안 0을 가리킵니다. 잠시 뒤 선이 아예 끊깁니다. 기다리는 작업이 없는 걸까요, 앱이 멈춘 걸까요?

## 앱이 알려 준 0은 무슨 뜻일까

대기 중인 작업을 한 건씩 꺼내 봅니다. Python 3와 `curl`, `grep`이 있는 내 PC의 첫 번째 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

[앞 글](/posts/metric-types/)의 Python 코드 전체를 이 폴더에 `app.py`로 저장합니다. 내 PC의 첫 번째 터미널에서 앱을 새로 시작합니다.

```bash
python3 app.py
```

앱은 여섯 건을 접수하고 네 건을 마친 상태로 시작합니다. `POST /take` 요청마다 `queue.popleft()`로 한 건을 꺼냅니다. `/metrics` 응답에는 남은 건수인 `len(queue)`가 들어갑니다.

내 PC의 두 번째 터미널에서 두 건을 꺼내기 전후의 대기 건수를 비교합니다. `grep`으로 HTTP 응답에서 대기 건수만 골라냅니다. 출력은 예제 앱의 코드와 프로메테우스 공식 문서의 형식을 따른 예시입니다.

```console
$ curl -fsS http://127.0.0.1:8000/metrics | grep worker_jobs_queued
# TYPE worker_jobs_queued gauge
worker_jobs_queued 2
$ curl -fsS -X POST http://127.0.0.1:8000/take
$ curl -fsS -X POST http://127.0.0.1:8000/take
$ curl -fsS http://127.0.0.1:8000/metrics | grep worker_jobs_queued
# TYPE worker_jobs_queued gauge
worker_jobs_queued 0
```

마지막 줄의 0은 기다리는 작업이 한 건도 없다는 뜻입니다. 앱이 멈췄다면 이 한 줄조차 받을 수 없습니다.

## 값을 요청한 쪽이 성공과 실패를 기록합니다

프로메테우스(Prometheus)는 대기 건수 같은 지표를 모아 시간순으로 저장하는 프로그램입니다. 웹 브라우저가 페이지를 열 때처럼 앱에 HTTP 요청을 보냅니다. 기본으로 요청하는 경로는 `/metrics`입니다.

이렇게 값을 가져가는 방식을 **pull**이라고 합니다. 한 번 요청해서 값을 읽어 오는 일을 스크레이프(scrape)라고 합니다. 수집 간격은 프로메테우스의 `scrape_interval` 설정으로 정합니다.

```seq
title: 앱이 수집 대상 목록에 남아 있을 때
actors: [프로메테우스, 앱]
msgs:
  - { from: 프로메테우스, to: 앱, t: GET /metrics }
  - { from: 앱, to: 프로메테우스, t: 대기 중인 작업 0건, dash: true }
  - { note: "up = 1", at: 프로메테우스, tone: green }
  - { gap: 다음 수집 전에 앱이 멈춤 }
  - { from: 프로메테우스, to: 앱, t: GET /metrics, lost: true, tone: red }
  - { note: "up = 0", at: 프로메테우스, tone: red }
```

앱이 보낸 0은 대기 건수입니다. **`up`은 프로메테우스가 직접 기록하는 수집 결과**입니다. 수집에 성공하면 1, 실패하면 0입니다.

앱은 프로메테우스의 주소도, 다음 수집 시각도 알 필요가 없습니다.

## 그래프가 끊기면 어디부터 볼까

그래프가 끊긴 시각에 해당 앱의 `up`부터 확인합니다. 앞의 앱을 수집 대상으로 등록해 봅니다. 내 PC의 두 번째 터미널에서 빈 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

[프로메테우스](https://prometheus.io/download/) 압축을 풀고 실행 파일 `prometheus`만 이 폴더에 넣습니다. 아래 설정을 같은 폴더에 `prometheus.yml`로 저장합니다. 수집 간격은 1분입니다.

```yaml
scrape_configs:
  - job_name: worker
    scrape_interval: 1m
    static_configs:
      - targets: ["127.0.0.1:8000"]
```

내 PC의 두 번째 터미널에서 프로메테우스를 실행합니다.

```bash
./prometheus --config.file=prometheus.yml --web.listen-address=127.0.0.1:9090
```

첫 수집이 끝나면 내 PC의 브라우저에서 `http://127.0.0.1:9090/query`를 엽니다. `worker_jobs_queued`를 조회하면 0이고, `up`을 조회하면 1입니다. 결과에서 `instance`는 수집 대상을 가리킵니다. 여기서는 앱의 주소와 포트 번호인 `127.0.0.1:8000`입니다.

내 PC의 첫 번째 터미널에서 Ctrl+C로 앱을 멈춥니다. 다음 수집이 끝난 뒤 같은 화면에서 `up`을 다시 조회하면 0입니다.

첫 번째 터미널에서 `python3 app.py`로 앱을 다시 시작합니다. 다음 수집에 성공한 뒤 같은 화면에서 두 값을 다시 조회합니다. `up`은 1로 돌아오고, 앱이 처음부터 시작했으니 `worker_jobs_queued`는 2입니다.

| 앱의 `up` 조회 결과 | 다음에 확인할 곳 |
| --- | --- |
| 1 | 앱의 `/metrics` 응답에 대기 건수가 있는지 봅니다. |
| 0 | 수집 대상 화면(`/targets`)에서 마지막 오류를 읽습니다. |
| 결과에 없음 | 수집 대상 목록에 앱이 남아 있는지 봅니다. |

방화벽이 프로메테우스에서 앱으로 가는 연결을 막아도 `up`은 0입니다. 수집 실패만으로 앱이 멈췄다고 단정할 수는 없습니다.

예제처럼 앱 주소를 직접 적어도 되고, 쿠버네티스에서 목록을 자동으로 받아 와도 됩니다. 목록에서 앱이 빠지면 프로메테우스는 더는 요청하지 않습니다. 새로 기록할 실패도 없어 `up`이 0인 대상만 찾으면 이런 앱은 놓칩니다.

같은 앱이 1분마다 먼저 값을 보낸다고 해 봅니다. 이 방식을 **push**라고 합니다. 프로메테우스가 앱에 직접 요청하지 않으면 이 앱의 `up`은 생기지 않습니다. 대신 마지막으로 값을 받은 시각과 전송 주기를 봅니다. 전송이 조금만 늦어도 알림이 울리지 않도록, 마지막 수신 후 전송 주기의 두세 배(여기서는 2~3분)가 지나도 새 값이 없을 때 앱과 전송 경로를 확인합니다.

## 다음 수집 전에 작업이 끝나면 어떨까

매일 새벽 서비스 전체의 주문을 5초 만에 집계하는 프로그램이 있습니다. 이렇게 정해진 일을 한꺼번에 처리하고 끝나는 작업을 배치 작업이라고 합니다. 1분마다 수집하면 두 요청 사이에 집계가 끝나 한 번도 값을 읽지 못할 수 있습니다.

이 집계는 특정 서버에 묶이지 않습니다. 이럴 때는 집계 프로그램이 성공할 때마다 그 시각을 Pushgateway에 보냅니다. Pushgateway는 이 값을 맡아 두고 프로메테우스가 요청할 때 돌려주는 프로그램입니다.

[Pushgateway README](https://github.com/prometheus/pushgateway/blob/v1.11.5/README.md)의 `curl --data-binary` 예를 따르면, 집계 프로그램은 성공한 뒤 다음 명령으로 지금 시각을 보냅니다. 주소는 README의 예시 주소이고 지표 이름은 이 글에서 정한 것입니다.

```bash
echo "orders_batch_last_success_timestamp_seconds $(date +%s)" |
  curl --data-binary @- http://pushgateway.example.org:9091/metrics/job/orders_batch
```

`date +%s`는 지금 시각을 초 단위 숫자로 찍고, `--data-binary @-`는 앞 명령의 출력을 그대로 요청 본문으로 보냅니다.

매일 한 번 도는 작업이라면 한 시간 여유를 두어 마지막 성공 뒤 25시간(90,000초)이 지났을 때 알림을 겁니다.

```promql
time() - orders_batch_last_success_timestamp_seconds > 90000
```

```compare
title: 주문 집계를 하루 건너뛰면 무엇이 달라질까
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
> Pushgateway의 `up`이 1이어도 오늘 집계가 성공했는지는 알 수 없습니다. `push_time_seconds`는 Pushgateway가 해당 작업의 지표를 마지막으로 받아들인 시각입니다. 집계 실패를 알리는 지표를 받아도 바뀝니다. 오늘 집계가 성공했는지는 집계 프로그램이 보낸 **마지막 성공 시각**으로 확인합니다. Pushgateway는 작업이 사라져도 마지막 값을 자동으로 지우지 않습니다.
