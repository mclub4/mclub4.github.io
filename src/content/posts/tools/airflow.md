---
title: "cron 작업이 서른 개를 넘었다면, Airflow"
description: "새벽 2시에 시작한 주문 수집이 늦어져도 집계가 먼저 돌지 않도록 Airflow에 작업 순서를 적습니다."
category: tools
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "cron에 두 작업을 따로 등록하면 앞 작업이 끝나지 않아도 정해진 시각에 뒤 작업이 시작됩니다."
  - "Airflow에 두 작업을 DAG로 연결하면 기본적으로 앞 작업이 성공해야 뒤 작업이 시작됩니다."
  - "집계만 실패했다면 이미 받아 둔 주문은 그대로 두고 집계부터 다시 돌릴 수 있습니다."
tags: [Airflow, cron, DAG, 재시도, backfill, XCom]
needs: []
next: [kafka, retry-storm]
sources:
  - { t: "POSIX: crontab", u: "https://www.man7.org/linux/man-pages/man1/crontab.1p.html" }
  - { t: "Apache Airflow: Pythonic Dags with the TaskFlow API", u: "https://airflow.apache.org/docs/apache-airflow/stable/tutorial/taskflow.html" }
  - { t: "Apache Airflow: Architecture Overview", u: "https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/overview.html" }
  - { t: "Apache Airflow: Dag Runs", u: "https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dag-run.html" }
  - { t: "Apache Airflow: Best Practices", u: "https://airflow.apache.org/docs/apache-airflow/stable/best-practices.html" }
---

아침에 보고서를 열었더니 어제 들어온 주문이 0건입니다. 주문 내역을 열어 보면 분명히 두 건이 있습니다. 새벽 2시에 시작한 프로그램이 주문을 다 받아 오기도 전에 3시 집계가 빈 파일을 읽었습니다.

## 빈 파일의 줄 수를 세어도 명령은 성공합니다

주문 번호를 한 줄에 하나씩 적는 파일이 있습니다. 파일을 먼저 만들어 두고 주문이 도착하면 번호를 적습니다. 그사이에 줄 수를 세면 어떻게 될까요?

```console
$ : > orders
$ wc -l < orders
0
$ printf 'A001\nA002\n' > orders
$ wc -l < orders
2
```

첫 줄에서 빈 파일을 만들었습니다. 첫 번째 `wc`도 줄 수를 제대로 셌습니다. 주문이 정말 없어서 빈 파일인지, 아직 못 받아서 빈 파일인지 구별할 수 없을 뿐입니다.

cron은 정해 둔 시각에 명령을 실행합니다. 주문 수집과 집계를 아래처럼 두 줄로 등록했습니다.

```text
0 2 * * * collect-orders
0 3 * * * count-orders
```

맨 앞 두 칸은 분과 시입니다. 두 번째 줄은 매일 3시에 집계를 시작하라는 뜻입니다. 첫 번째 줄의 명령이 성공했는지는 확인하지 않습니다.

```spans
title: 수집에 80분이 걸린 날
desc: 새벽 2시부터 지난 시간입니다. 60분째가 새벽 3시입니다.
axis: { from: 0, to: 100, step: 20, unit: 분 }
rows:
  - t: 주문 수집
    bars: [{ from: 0, to: 80, t: 주문을 받는 중, tone: blue }]
  - t: 시각에 맞춘 집계
    bars: [{ from: 60, to: 80, t: 빈 파일, tone: red }]
  - t: 수집 뒤 집계
    bars: [{ from: 80, to: 100, t: 2건, tone: green }]
```

집계를 4시로 미루면 이날은 무사히 넘어갑니다. 수집이 아예 실패한 날은 4시까지 기다려도 소용이 없습니다.

## 집계 시각을 빼고 순서를 적습니다

셸에서 두 명령을 `&&`로 이으면 앞 명령이 성공했을 때만 뒤 명령이 실행됩니다. 새벽 2시에 아래 한 줄만 실행하면 됩니다.

```bash
collect-orders && count-orders
```

그런데 집계 뒤에 보고서 작성과 발송까지 이어지면 어떨까요? 아침에 보고서가 오지 않으면 어디서 멈췄는지 로그부터 뒤져야 합니다. 발송만 실패했다면 보고서를 새로 만들 필요는 없습니다.

Airflow는 이런 일을 작은 작업으로 나눠 각각의 실행 결과를 기록합니다. 이때 작업 하나를 태스크(task)라고 부릅니다. 태스크와 실행 순서를 화살표로 나타낸 구조를 DAG(Directed Acyclic Graph)라고 합니다. 화살표를 따라가다 출발점으로 돌아오는 길이 없어야 합니다.

```flow
title: 집계에서 오류가 난 날
steps:
  - t: 주문 수집
    d: 주문 파일을 저장했습니다
    tone: green
    next: 성공
  - t: 주문 집계
    d: 합계를 쓰다가 멈췄습니다
    tone: red
    next: 실패
  - t: 보고서 작성
    d: 시작하지 않았습니다
    tone: orange
```

화살표는 **어느 작업을 기다려야 하는지** 알려 줍니다. 기본 규칙은 `all_success`입니다. 바로 앞에 연결된 태스크가 여럿이면 모두 성공해야 시작합니다.

## 파이썬 코드에서 두 작업을 어떻게 이을까

Airflow 3에서는 `@dag`로 작업 묶음을 정의하고 `@task`로 각 작업을 만듭니다. 순서가 보이도록 주문을 받아 오는 부분은 주문 번호 두 개로 대신했습니다.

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
    def collect():
        return ["A001", "A002"]

    @task
    def count(orders):
        print(len(orders))

    count(collect())

daily_orders()
```

`schedule`에는 한국 시각으로 새벽 2시만 남았습니다. `catchup=False`는 처음 켰을 때 시작일부터 밀린 작업을 한꺼번에 돌리지 않겠다는 뜻입니다. Airflow 3에서는 이 값이 기본값입니다.

두 함수를 잇는 `count(collect())`를 봅니다. 보통 파이썬 함수라면 여기서 주문을 받아 곧바로 개수를 셉니다. Airflow가 이 파일을 읽을 때는 두 태스크의 순서만 정해 둡니다. 나중에 `collect`가 성공하면 그때 돌려준 값을 `count`가 받습니다.

두 태스크 사이에서 작은 값을 주고받는 기능을 XCom이라고 합니다. 실제 주문 파일이 크면 두 작업이 함께 읽을 수 있는 저장소에 둡니다. `collect`는 파일 경로만 돌려주고 `count`는 그 경로에서 파일을 읽습니다.

> [!WARNING]
> 수집 중에 오류가 났는데도 예외를 잡아서 빈 목록을 돌려주면 Airflow는 수집을 성공으로 봅니다. 주문을 다 받았는지 확인할 수 없다면 태스크를 실패로 끝내야 합니다.

## 어제 집계만 다시 돌리려면

`retries=2`를 적은 수집 작업은 첫 시도가 실패하면 최대 두 번 더 시도합니다. 다시 시도할 때는 함수 첫 줄부터 실행합니다.

집계 코드에 오류가 있다면 몇 번을 돌려도 같은 자리에서 멈춥니다. Airflow 화면에서 해당 날짜의 실행 기록을 열고 실패한 태스크의 로그를 봅니다. 코드를 고친 뒤 집계 태스크를 골라 **Clear**를 누릅니다. 앞의 그림처럼 보고서 작성도 남았다면 `Downstream`을 골라 뒤 작업까지 포함합니다. 실행 상태를 초기화하면 스케줄러가 집계부터 다시 실행합니다.

`GitDagBundle`을 쓰면 Git 저장소에서 DAG 파일을 바로 읽습니다. 이때 Clear를 누르면 기본 설정에서는 [처음 실행했을 때의 코드](https://airflow.apache.org/docs/apache-airflow/stable/administration-and-deployment/dag-bundles.html)로 태스크를 다시 실행합니다. 고친 코드로 돌리려면 `Run with latest bundle version`을 켭니다.

지난주 내내 집계에서 환불 건을 빼먹었다면 어떨까요? 날짜 범위를 정해 지난 작업을 다시 돌리는 기능이 backfill입니다. 이때는 이미 성공한 날짜도 다시 처리하도록 설정합니다.

여기서 집계 코드가 실행할 때마다 ‘어제’를 계산하면 지난주 어느 날을 골라도 같은 파일을 읽습니다. **집계할 날짜를 매개변수로 받습니다.** 12월 10일을 넘기면 언제 실행하든 12월 10일 주문만 읽습니다. 결과를 쓸 때도 그날 합계가 이미 있으면 새 값으로 덮어씁니다. 그래야 같은 자료로 두 번 돌려도 합계가 같습니다.

## 서른 개면 꼭 옮겨야 할까

Airflow를 쓰면 작업 외에도 챙길 곳이 늘어납니다. 새로 만든 DAG가 화면에 안 뜨면 DAG processor가 파일을 읽었는지 봅니다. 화면에 뜨는데도 작업이 시작되지 않으면 스케줄러가 그 작업을 골랐는지 확인합니다.

| 구성 요소 | 하는 일 |
| --- | --- |
| DAG processor | 파이썬 파일을 읽어 작업과 순서를 데이터베이스에 기록합니다 |
| 메타데이터 DB | DAG 정의와 태스크별 실행 상태를 보관합니다 |
| 스케줄러 | 시각과 앞 작업의 상태를 보고 실행할 태스크를 고릅니다 |
| executor | 스케줄러 안에서 직접 태스크를 실행하거나 다른 서버에 실행을 맡깁니다 |
| API 서버 | 웹 화면을 제공하고 태스크에서 실행 상태를 전달받습니다 |

주문이 들어오는 즉시 한 건씩 처리해야 한다면 Airflow는 맞지 않습니다. 하루치 주문을 모아 집계하듯 시작과 끝이 뚜렷한 일에 어울립니다. 비슷한 도구로 Dagster, Prefect, Argo Workflows도 있습니다.

작업이 서른 개라도 서로 기다릴 일이 없다면 cron으로 충분합니다. 반대로 작업이 몇 개뿐이어도 매일 아침 누군가 로그를 보며 어디부터 다시 돌릴지 정한다면 그 순서부터 DAG로 적어 볼 만합니다.
