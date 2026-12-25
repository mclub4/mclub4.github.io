---
title: "cron 작업이 서른 개를 넘었다면, Airflow"
description: "새벽 2시에 시작한 주문 수집이 늦어져도 집계가 먼저 돌지 않도록 Airflow에 작업 순서를 적습니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "작업이 서른 개라도 서로 기다릴 일이 없다면 cron으로 충분합니다."
  - "Airflow에서는 기본적으로 바로 앞에 연결된 작업이 모두 성공해야 다음 작업이 시작됩니다."
  - "집계만 실패했고 수집 결과가 남아 있다면 해당 실행에서 집계만 골라 다시 돌릴 수 있습니다."
tags: [Airflow, cron, DAG, 재시도, backfill, XCom]
needs: [timer-lock]
next: [job-retry, retry-storm]
sources:
  - { t: "POSIX: crontab", u: "https://www.man7.org/linux/man-pages/man1/crontab.1p.html" }
  - { t: "Apache Airflow 3.4.1: Pythonic Dags with the TaskFlow API", u: "https://airflow.apache.org/docs/apache-airflow/3.4.1/tutorial/taskflow.html" }
  - { t: "Apache Airflow 3.4.1: Timetables", u: "https://airflow.apache.org/docs/apache-airflow/3.4.1/authoring-and-scheduling/timetable.html" }
  - { t: "Apache Airflow 3.4.1: Dag Runs", u: "https://airflow.apache.org/docs/apache-airflow/3.4.1/core-concepts/dag-run.html" }
  - { t: "Apache Airflow 3.4.1: UI Overview", u: "https://airflow.apache.org/docs/apache-airflow/3.4.1/ui.html" }
---

아침에 보고서를 열었더니 어제 들어온 주문이 0건입니다. 주문 내역에는 분명히 두 건이 있습니다. 새벽 2시에 시작한 프로그램이 주문을 다 받아 오기도 전에 3시 집계가 빈 파일을 읽었습니다.

## 빈 파일의 줄 수를 세어도 명령은 성공합니다

주문 파일을 먼저 만들고 주문이 도착하면 번호를 한 줄에 하나씩 적습니다.

내 리눅스 PC의 Bash에서 빈 작업 폴더를 만듭니다. 폴더 생성이나 이동에 실패하면 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work"
```

같은 셸에서 주문 번호를 적기 전과 후에 줄 수를 셉니다. 출력은 [wc(1) 매뉴얼](https://man7.org/linux/man-pages/man1/wc.1.html)의 형식을 따른 예시입니다.

```console
$ : > orders
$ wc -l < orders
0
$ printf 'A001\nA002\n' >> orders
$ wc -l < orders
2
```

첫 줄에서 빈 파일을 만들었습니다. `wc -l`은 줄바꿈 문자를 셉니다. 빈 파일에는 하나도 없고 두 줄을 쓰면 두 개입니다. 주문이 없어서 빈 파일인지, 아직 못 받아서 빈 파일인지는 구별할 수 없습니다.

cron은 정해 둔 시각에 명령을 실행합니다. 서버의 crontab에 수집과 집계를 따로 등록했다고 해 봅니다. 수집은 `0 2 * * *`, 집계는 `0 3 * * *`입니다. 맨 앞 두 칸은 분과 시입니다. 매일 새벽 3시가 되면 수집이 끝났는지 확인하지 않고 집계를 시작합니다.

```spans
title: 수집에 80분이 걸린 날
desc: 새벽 2시부터 지난 시간입니다. 집계는 시작할 때 한 번만 파일을 읽는 예입니다.
axis: { from: 0, to: 100, step: 20, unit: 분 }
rows:
  - t: 주문 수집
    bars: [{ from: 0, to: 80, t: 주문을 받는 중, tone: blue }]
  - t: 3시에 집계
    bars: [{ from: 60, to: 80, t: 0건, tone: red }]
  - t: 수집 성공 뒤 집계
    bars: [{ from: 80, to: 100, t: 2건, tone: green }]
```

집계를 4시로 미루면 이날은 무사히 넘어갑니다. 수집이 아예 실패한 날은 4시까지 기다려도 소용이 없습니다.

## 집계 시각을 빼고 순서를 적습니다

셸에서 두 명령을 `&&`로 이으면 앞 명령이 성공했을 때만 뒤 명령이 실행됩니다. 서버의 crontab에는 새벽 2시에 실행할 한 줄만 남깁니다.

내 PC의 같은 작업 폴더에서 `printf`로 수집을 대신해 봅니다. 출력은 wc(1) 매뉴얼의 형식을 따른 예시입니다.

```console
$ printf 'A001\nA002\n' > collected && wc -l < collected
2
```

두 줄을 다 쓴 뒤에야 집계가 시작됩니다. 여기에 보고서 작성과 발송까지 이어 봅니다. 아침에 보고서가 오지 않으면 어디서 멈췄는지 로그부터 뒤져야 합니다. 발송만 실패했다면 보고서를 새로 만들 필요는 없습니다.

Airflow는 작업마다 실행 결과를 기록합니다. 작업 하나를 태스크(task)라고 부릅니다. 태스크를 실행 순서대로 화살표로 이은 구조가 DAG(Directed Acyclic Graph)입니다. 화살표를 따라가다 출발점으로 돌아오는 길이 없어야 합니다.

```flow
title: 기본 실행 규칙에서 집계가 실패한 날
steps:
  - t: 주문 수집
    d: 주문 파일을 저장했습니다
    tone: green
    next: 성공
  - t: 주문 집계
    d: 주문 수를 세다가 멈췄습니다
    tone: red
    next: 실패
  - t: 보고서 작성
    d: 시작하지 않았습니다
    tone: orange
```

화살표는 **어느 작업을 기다려야 하는지** 알려 줍니다. 기본 규칙은 `all_success`입니다. 바로 앞에 연결된 태스크가 여럿이면 모두 성공해야 시작합니다.

## 파이썬 코드에서 두 작업을 어떻게 이을까

Airflow 3에서는 `@dag`로 작업 묶음을 정의하고 `@task`로 각 작업을 만듭니다. 실제 주문 대신 예시 번호 두 개를 씁니다. 집계만 실패하도록 `count`에 일부러 오타를 넣었습니다.

내 PC에서 [공식 설치 안내](https://airflow.apache.org/docs/apache-airflow/3.4.1/start.html)에 따라 연습용 Airflow 3.4를 준비합니다. 기본 설정으로 `airflow standalone`을 실행하고 웹 화면에 로그인합니다. `~/airflow/dags` 폴더가 없으면 만듭니다. 같은 이름의 파일이나 DAG가 없는지 확인하고 이 폴더에 `daily_orders.py`를 새로 만듭니다.

```python
import pendulum
from airflow.sdk import dag, task

@dag(
    schedule="0 2 * * *",
    start_date=pendulum.datetime(2026, 1, 1, tz="Asia/Seoul"),
    catchup=False,
)
def daily_orders():
    @task(retries=2)
    def collect(*, data_interval_end):
        end = data_interval_end.in_timezone("Asia/Seoul")
        day = end.subtract(days=1).to_date_string()
        return {"day": day, "orders": ["A001", "A002"]}

    @task(retries=0)
    def count(batch):
        print(batch["day"], len(batch["order"]))

    count(collect())

daily_orders()
```

`schedule`에는 한국 시각으로 새벽 2시만 남았습니다. `catchup=False`로 두면 처음 켰을 때 밀린 작업 중 가장 최근 것만 실행합니다.

이 설정에서 Airflow가 `collect`에 넘기는 `data_interval_end`는 예약 시각입니다. Airflow 3의 기본값(`create_cron_data_intervals = False`)에서는 cron 문자열을 CronTriggerTimetable로 처리합니다. 그래서 구간의 시작과 끝이 모두 예약 시각입니다. 한국 시각으로 바꾼 뒤 하루를 빼면 집계할 날짜인 `day`가 됩니다. 실제 수집 코드에서는 `day`에 해당하는 주문만 조회합니다.

Airflow는 파일을 읽을 때 `count(collect())`를 보고 두 태스크를 잇습니다. 실제로 날짜와 주문 목록을 `count`에 넘기는 시점은 `collect`가 성공한 뒤입니다.

태스크끼리 작은 값을 주고받는 기능이 XCom입니다. 주문 파일이 크면 두 작업이 함께 읽는 저장소에 두고 파일 경로만 넘깁니다.

> [!WARNING]
> 수집 중에 오류가 났는데도 예외를 잡아서 빈 목록을 돌려주면 Airflow는 수집을 성공으로 봅니다. 주문을 다 받았는지 확인할 수 없다면 태스크를 실패로 끝내야 합니다.

## 어제 집계만 다시 돌리려면

Airflow 웹 화면에서 `daily_orders`의 일시 정지를 풉니다. 예약 실행이 끝나면 `Grid`에서 그 실행의 `count`를 누릅니다. `Logs`에 `KeyError`가 남습니다. 수집은 `orders`라는 키로 목록을 보냈는데 집계는 `order`를 찾았기 때문입니다.

`retries=2`인 수집은 실패하면 최대 두 번 더 시도합니다. 집계는 오타를 고치기 전까지 실패하므로 자동 재시도를 껐습니다. 내 PC의 `daily_orders.py`에서 `count`의 한 줄을 고칩니다.

```python
        print(batch["day"], len(batch["orders"]))
```

DAG의 `Code` 탭에 수정한 줄이 보이면 `Grid`에서 실패한 `count`를 고릅니다. **Clear**를 누르고 대상이 그 실행의 `count` 하나인지 확인한 뒤 확정합니다. 상태를 초기화한 집계만 다시 실행됩니다.

같은 실행의 `Grid`에서 상태와 시도 기록을 다시 봅니다. Airflow 공식 문서의 상태 이름을 따른 예시입니다.

| 태스크 | 첫 실행 후 | 집계만 다시 실행한 뒤 |
| --- | --- | --- |
| 수집 `collect` | `success` | `success` (첫 시도 그대로) |
| 집계 `count` | `failed` | `success` (두 번째 시도) |

두 번째 시도의 `Logs`에서 주문 날짜와 건수를 확인합니다. 예를 들어 한국 시각으로 2026년 12월 11일 새벽 2시에 실행한 작업을 보겠습니다. 며칠 뒤 다시 돌려도 12월 10일 주문을 셉니다. 주문이 두 건이므로 `print`는 [태스크 로그](https://airflow.apache.org/docs/apache-airflow/3.4.1/administration-and-deployment/logging-monitoring/logging-tasks.html)에 `2026-12-10 2`를 남깁니다.

기본 로컬 폴더에서는 수정한 파일을 씁니다. [GitDagBundle](https://airflow.apache.org/docs/apache-airflow/3.4.1/administration-and-deployment/dag-bundles.html)로 버전을 관리하면 기본적으로 그 작업을 실행할 때 기록한 버전을 씁니다. 최신 버전을 쓰려면 Clear 창에서 `Run with latest bundle version`이 켜져 있는지 확인합니다. 3.3.0부터는 `[core] rerun_with_latest_version`으로 이 확인란의 기본값을 바꿀 수 있습니다. 이 값을 비워 두면 Clear는 원래 버전을, backfill은 최신 버전을 씁니다.

지난주 내내 환불 건을 빠뜨렸다면 [backfill](https://airflow.apache.org/docs/apache-airflow/3.4.1/core-concepts/backfill.html)로 날짜 범위를 정해 다시 실행합니다. 이 예에서는 주문일 다음 날 새벽 2시(한국 시각)를 기준으로 범위를 잡습니다. 성공한 실행도 포함하려면 `All Runs`를 고릅니다. 그날 합계가 이미 있으면 새 값으로 바꿉니다. 그래야 두 번 돌려도 중복으로 더하지 않습니다.

## 서른 개면 꼭 옮겨야 할까

작업이 서른 개라도 서로 기다릴 일이 없다면 cron으로 충분합니다. Airflow는 하루치 주문을 모아 집계하듯 시작과 끝이 뚜렷한 일에 어울립니다.

Airflow를 쓰면 챙길 곳이 늘어납니다. 새 DAG가 화면에 안 뜨면 파일 위치부터 봅니다. 다음으로 파일을 읽는 DAG processor의 로그에서 오류를 찾습니다. 화면에 뜨는데도 실행되지 않으면 일시 정지 여부와 예약 시각을 봅니다. 그다음 `Grid`에서 앞 작업이 성공했는지 확인합니다.

작업이 몇 개뿐이어도 매일 아침 누군가 로그를 보며 어디부터 다시 돌릴지 정한다면 그 순서부터 DAG로 적어 볼 만합니다.
