---
title: "작업 건수는 카운터일까, 게이지일까"
description: "예제 앱의 /metrics에서 접수한 작업 수와 대기 중인 작업 수를 구별하고, 히스토그램에서 처리 시간을 읽습니다."
category: observability
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "앱을 시작한 뒤 접수한 작업 수는 카운터로 세고, 지금 대기 중인 작업 수는 게이지로 잽니다."
  - "처리 시간이 어떻게 분포하는지 보려면 히스토그램을 씁니다."
  - "서버별 중앙값의 평균은 전체 작업의 중앙값과 다를 수 있습니다."
tags: [Prometheus, 카운터, 게이지, 히스토그램, 서머리]
needs: [logs-metrics-traces]
next: [pull-vs-push, prometheus-rate, histogram-quantile-error, gc-sawtooth]
sources:
  - { t: "Prometheus 메트릭의 종류", u: "https://prometheus.io/docs/concepts/metric_types/" }
  - { t: "Prometheus 메트릭과 라벨 이름 짓기", u: "https://prometheus.io/docs/practices/naming/" }
  - { t: "Prometheus 히스토그램과 서머리", u: "https://prometheus.io/docs/practices/histograms/" }
  - { t: "Prometheus 메트릭 출력 형식", u: "https://prometheus.io/docs/instrumenting/exposition_formats/" }
  - { t: "Prometheus 공식 Python 클라이언트의 서머리", u: "https://prometheus.github.io/client_python/instrumenting/summary/" }
---

작업을 한 건씩 꺼내 처리하는 앱이 있습니다. 브라우저에서 이 앱의 `/metrics` 화면을 열면 작업 건수가 한 줄에는 6, 다른 줄에는 2로 나옵니다. 다음 작업을 한 건 꺼내면 어느 숫자가 줄어들까요?

Python 표준 라이브러리로 예제 앱을 만들어 봅니다. 앱은 시작할 때 작업 여섯 건을 접수합니다. 그중 먼저 마친 네 건의 처리 시간을 기록합니다. 내 PC에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `app.py`로 저장하고 `python3 app.py`로 실행합니다. 앱은 내 PC의 8000번 포트로 요청을 받습니다. 실습을 마치면 이 터미널에서 Ctrl+C로 앱을 멈춥니다.

```python
from collections import deque
from http.server import BaseHTTPRequestHandler, HTTPServer

queue = deque()
accepted = 0
for job in range(6):  # 작업 여섯 건을 접수합니다
    queue.append(job)
    accepted += 1

durations = [0.125, 0.25, 0.5, 1]  # 먼저 마친 네 건의 처리 시간(초)
for _ in durations:
    queue.popleft()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/metrics":
            return self.send_error(404)
        lines = [
            "# TYPE worker_jobs_accepted_total counter",
            f"worker_jobs_accepted_total {accepted}",
            "# TYPE worker_jobs_queued gauge",
            f"worker_jobs_queued {len(queue)}",
            "# TYPE worker_job_duration_seconds histogram",
        ]
        for le in ["0.25", "0.5", "+Inf"]:
            n = sum(d <= float(le) for d in durations)
            lines.append(f'worker_job_duration_seconds_bucket{{le="{le}"}} {n}')
        lines.append(f"worker_job_duration_seconds_sum {sum(durations)}")
        lines.append(f"worker_job_duration_seconds_count {len(durations)}")
        body = ("\n".join(lines) + "\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; version=0.0.4")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/take":
            return self.send_error(404)
        if queue:  # 대기열이 비었으면 꺼내지 않습니다
            queue.popleft()  # 대기열에서 다음 작업을 꺼냅니다
        self.send_response(204)
        self.end_headers()


HTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
```

실제 서비스에서는 보통 [Prometheus 클라이언트 라이브러리](https://prometheus.io/docs/instrumenting/clientlibs/)가 이 형식으로 `/metrics` 응답 본문을 만들어 줍니다.

내 PC에서 새 터미널을 열고 `/metrics` 응답을 확인합니다. 프로메테우스가 수집하는 [메트릭](/posts/logs-metrics-traces/)의 종류는 `# TYPE`으로 시작하는 줄 끝에 나옵니다.

```console
$ curl -s http://127.0.0.1:8000/metrics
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

첫 줄의 `counter`는 횟수를 누적해서 세는 **카운터**입니다. 이 앱은 작업을 접수할 때마다 1씩 더합니다. 새 작업이 들어와야 6에서 7로 늘어납니다.

세 번째 줄의 `gauge`는 오르내리는 현재 값을 나타내는 **게이지**입니다. 이 앱의 게이지는 대기열에서 차례를 기다리는 작업이 몇 건인지 보여 줍니다.

새 작업이 들어오기 전에 내 PC의 다른 터미널에서 다음 두 명령을 실행합니다. `POST /take` 요청을 보내면 앱이 대기열에서 작업 한 건을 꺼냅니다. 이어서 `/metrics` 응답의 처음 네 줄을 다시 확인합니다.

```console
$ curl -s -X POST http://127.0.0.1:8000/take
$ curl -s http://127.0.0.1:8000/metrics | head -n 4
# TYPE worker_jobs_accepted_total counter
worker_jobs_accepted_total 6
# TYPE worker_jobs_queued gauge
worker_jobs_queued 1
```

접수한 작업 수(`accepted_total`)는 그대로 6이고, 대기 중인 작업 수(`queued`)만 1로 줄었습니다.

이 앱을 다시 시작하면 카운터는 0부터 다시 셉니다. 최근에 초당 평균 몇 건씩 들어왔는지 보려면 [`rate()` 함수](/posts/prometheus-rate/)를 씁니다. 이 함수는 수집한 값이 줄어들면 카운터가 0으로 돌아갔다고 봅니다.

## 네 건을 마쳤는데 왜 2, 3, 4가 다 나올까

첫 번째 응답에서 `histogram`이라고 적힌 줄을 봅니다. 히스토그램은 처리 시간 같은 값이 어떻게 분포하는지 보여 줍니다. 예제 앱은 클래식 히스토그램을 씁니다. 메트릭 이름 끝에 `_bucket`, `_sum`, `_count`를 붙여 여러 줄로 내보냅니다.

`_count`는 시간을 잰 작업 수입니다. 아직 대기열에 있는 두 건은 처리 시간을 재지 않았으니 빠집니다. `_sum`은 마친 네 건의 처리 시간을 모두 더한 값으로, 1.875초입니다.

처리 시간이 정해 둔 값 이하인 작업을 세는 칸을 버킷(`_bucket`)이라고 합니다. `le`는 ‘이하’라는 뜻입니다. `le="0.5"`인 버킷에는 정확히 0.5초가 걸린 작업도 들어갑니다. `+Inf`는 상한이 없다는 뜻입니다. 이 버킷은 시간을 잰 작업을 모두 셉니다.

| 예제에 넣은 처리 시간 | 0.25초 이하 | 0.5초 이하 | 전체(`+Inf`) |
| --- | --- | --- | --- |
| 0.125초 | 포함 | 포함 | 포함 |
| 0.25초 | 포함 | 포함 | 포함 |
| 0.5초 | | 포함 | 포함 |
| 1초 | | | 포함 |
| 건수 | 2건 | 3건 | 4건 |

0.5초 안에 끝난 세 건에는 0.25초 안에 끝난 두 건도 들어 있습니다. 0.25초를 넘겼지만 0.5초 안에 끝난 작업만 세려면 두 건을 뺍니다. 한 건이 남습니다.

## 서버별 중앙값을 평균 내도 될까

서버별 중앙값을 평균 내면 전체 작업의 중앙값과 다를 수 있습니다. 처리 시간을 짧은 순으로 늘어놓았을 때 50% 지점의 값이 중앙값입니다. 이처럼 정해진 비율에 해당하는 값을 분위수라고 합니다.

서머리(`summary`)는 관측한 값의 개수와 합계를 기록합니다. 앱에서 쓰는 라이브러리가 분위수 계산을 지원하면 중앙값도 구해 내보낼 수 있습니다.

프로메테우스 공식 Python 클라이언트의 서머리는 분위수를 계산하지 않습니다. 이때는 앱에서 히스토그램을 내보내고 프로메테우스에서 중앙값을 추정합니다.

서버 두 대가 같은 시간 동안 마친 작업 다섯 건을 놓고 두 경우를 비교해 봅니다. 두 번째 경우에는 서버 A의 작업 한 건만 처리 시간이 1초에서 9초로 늘었습니다.

```compare
title: 두 경우 모두 중앙값은 A에서 1초, B에서 5초
panels:
  - t: 처음 다섯 건
    tone: blue
    list:
      - A에서 1초, 1초, 1초
      - B에서 5초, 5초
      - 1초, 1초, **1초**, 5초, 5초
    note: 전체 중앙값은 1초
  - t: 한 건을 바꾼 뒤
    tone: green
    list:
      - A에서 1초, 1초, 9초
      - B에서 5초, 5초
      - 1초, 1초, **5초**, 5초, 9초
    note: 전체 중앙값은 5초
```

서버별 작업 건수는 그대로고 두 중앙값의 평균도 3초로 같습니다. 그런데 다섯 건을 짧은 순으로 늘어놓으면 세 번째 값이 1초에서 5초로 바뀝니다.

> [!WARNING]
> 서버별 분위수만으로는 전체 분위수를 구할 수 없습니다. 여러 서버의 작업을 모아 분위수를 추정하려면 히스토그램을 씁니다. 예제처럼 클래식 히스토그램을 쓴다면 모든 서버에서 버킷의 경계를 맞춰 둡니다.

## 어떤 메트릭을 만들까

| 알고 싶은 값 | 종류 | 이름 예시 |
| --- | --- | --- |
| 앱을 시작한 뒤 접수한 작업 수 | 카운터 | `worker_jobs_accepted_total` |
| 지금 대기열에 남은 작업 수 | 게이지 | `worker_jobs_queued` |
| 현재 메모리 사용량 | 게이지 | `worker_memory_used_bytes` |
| 현재 온도 | 게이지 | `room_temperature_celsius` |
| 여러 서버의 작업 처리 시간 분포 | 클래식 히스토그램(버킷 경계를 맞춘 경우) | `worker_job_duration_seconds` |
| 앱 한 대에서 직접 구한 처리 시간의 중앙값 | 서머리(분위수 계산을 지원하는 경우) | `batch_job_duration_seconds` |

카운터 이름 끝에는 누적한 값이라는 뜻으로 `_total`을 붙입니다. 시간과 용량은 초와 바이트처럼 기본 단위로 기록합니다. 예를 들어 처리 시간이 250밀리초라면 이름 끝에 `_seconds`를 붙이고 값은 0.25로 넣습니다.
