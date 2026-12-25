---
title: "주문일도 인덱스에 있는데 왜 표를 다 읽을까"
description: "똑같이 주문 100건을 찾는데 날짜로 검색할 때만 표 전체를 읽는 이유를 SQLite 실행 계획에서 찾습니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "고객 번호가 첫 열인 복합 인덱스에서는 같은 날 주문이 고객별로 흩어질 수 있습니다. 날짜만으로 자주 찾는다면 주문일이 첫 열인 인덱스도 시험해 봅니다."
  - "날짜가 첫 열이어도 그날 주문이 표의 대부분을 차지한다고 SQLite가 추정하면 표 전체를 훑을 수 있습니다."
tags: [SQLite, 복합 인덱스, 실행 계획, EXPLAIN QUERY PLAN, 선택도]
needs: [latency-numbers, btree-index]
next: [keyset-page, littles-law, disk-await]
sources:
  - { t: "SQLite, Query Planning 1.6절과 1.7절", u: "https://www.sqlite.org/queryplanner.html" }
  - { t: "SQLite, EXPLAIN QUERY PLAN 출력 읽기", u: "https://www.sqlite.org/eqp.html" }
  - { t: "SQLite, 첫 열을 건너뛰는 skip-scan", u: "https://www.sqlite.org/optoverview.html#the_skip_scan_optimization" }
  - { t: "SQLite, ANALYZE와 실행 계획", u: "https://www.sqlite.org/lang_analyze.html" }
  - { t: "파이썬 표준 라이브러리, sqlite3", u: "https://docs.python.org/3/library/sqlite3.html" }
---

쇼핑몰에서 고객 번호를 넣으면 주문 내역이 바로 뜹니다. 그런데 주문 날짜만 넣고 검색하면 한참 걸립니다. 두 화면에 뜨는 주문은 똑같이 100건입니다.

주문 표에서 가로 한 줄을 행이라고 합니다. 여기서는 한 행에 주문 한 건을 담습니다. **화면에 100건이 떴다고 해서 데이터베이스가 100행만 읽었다는 뜻은 아닙니다.**

## 두 조회가 어디서 달라질까

고객 100명이 1월 1일부터 100일 동안 날마다 한 건씩 주문했다고 해 봅니다. 표에는 `100 × 100 = 10,000`행이 들어갑니다. 2번 고객은 100일 동안 100건을 주문했고, 1월 2일에는 100명이 한 건씩 주문했습니다.

이 주문을 SQLite라는 데이터베이스에 넣어 봅니다. 주문 표에는 고객 번호, 주문일, 금액 세 열이 있습니다. 고객 번호와 행 번호를 짝지어 고객 번호순으로 정렬해 두면 한 사람의 주문을 빨리 찾을 수 있습니다. 이렇게 따로 만든 목록이 인덱스입니다. 고객 번호와 주문일처럼 여러 열을 묶어 만들면 복합 인덱스라고 합니다.

SQLite가 어디를 어떻게 읽을지 정한 게 실행 계획입니다. 조회문 앞에 `EXPLAIN QUERY PLAN`을 붙이면 조회 결과 대신 실행 계획이 나옵니다. 아래 코드는 그중 읽는 방법을 설명하는 마지막 열만 출력합니다.

주문 금액은 한 건에 1,000원으로 잡습니다. 파이썬 3의 `sqlite3` 모듈로 실행할 때마다 주문 표를 메모리에 새로 만듭니다. 내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 그 안에 `plan.py`를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > plan.py <<'PY'
import sqlite3
import sys
from datetime import date, timedelta

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE orders(customer INTEGER, day TEXT, amount INTEGER)")
days = [(date(2026, 1, 1) + timedelta(days=i)).isoformat() for i in range(100)]
db.executemany("INSERT INTO orders VALUES (?, ?, ?)",
               ((c, d, 1000) for c in range(1, 101) for d in days))
db.execute("CREATE INDEX by_customer ON orders(customer, day)")
if "--by-day" in sys.argv:
    db.execute("CREATE INDEX by_day ON orders(day, customer)")
if "--one-day" in sys.argv:
    db.execute("UPDATE orders SET day = '2026-01-02'")

def plan(sql):
    for row in db.execute("EXPLAIN QUERY PLAN " + sql):
        print(row[-1])

by_day = "SELECT amount FROM orders WHERE day = '2026-01-02'"
plan("SELECT amount FROM orders WHERE customer = 2")
plan(by_day)
if "--one-day" in sys.argv:
    db.execute("ANALYZE")
    plan(by_day)
db.close()
PY
```

처음에는 고객 번호가 앞에 오는 인덱스 하나만 만듭니다. 먼저 2번 고객의 주문 금액(`amount`)을 찾고, 다음엔 1월 2일의 주문 금액을 찾습니다.

같은 PC의 작업 폴더에서 실행합니다. 출력은 [SQLite 공식 문서](https://www.sqlite.org/eqp.html)의 형식에 맞춰 적은 예상 결과입니다. 계획은 SQLite 버전에 따라 다를 수 있으니 직접 실행해 확인합니다.

```console
$ python3 plan.py
SEARCH orders USING INDEX by_customer (customer=?)
SCAN orders
```

첫 줄의 `SEARCH`는 읽을 범위를 좁혔다는 뜻입니다. 괄호 안의 `customer=?`를 보면 어떤 조건으로 좁혔는지 알 수 있습니다. 여기서 물음표 자리에 들어갈 값은 2입니다.

둘째 줄의 `SCAN orders`는 주문 표를 처음부터 끝까지 훑겠다는 뜻입니다. `SCAN` 뒤에 인덱스 이름이 붙을 때도 있습니다. 이때는 인덱스 순서로 훑으니 인덱스 이름만 보고 범위를 좁혔다고 판단하면 안 됩니다.

SQLite는 3.24.0에서 출력 형식을 크게 바꿨고 3.36.0에서 한 번 더 손봤습니다. 버전에 따라 문구가 다를 수 있습니다.

## 고객이 바뀌면 날짜가 다시 1일부터 시작합니다

복합 인덱스에서 맨 앞에 오는 열을 선두 열이라고 합니다. `by_customer`는 고객 번호가 선두 열입니다. 고객 번호가 같을 때만 날짜를 비교해 순서를 정합니다.

```compare
title: 두 고객이 사흘 동안 하루 한 건씩 주문한 경우
desc: 고객 번호 없이 1월 2일만 검색했을 때 나올 주문에 화살표를 붙였습니다.
panels:
  - t: 고객 번호가 먼저
    code: |
      1번   1월 1일
      1번   1월 2일  ←
      1번   1월 3일
      2번   1월 1일
      2번   1월 2일  ←
      2번   1월 3일
    note: 두 건 사이에 다른 날 주문이 끼어 있습니다.
  - t: 주문일이 먼저
    tone: blue
    code: |
      1월 1일   1번
      1월 1일   2번
      1월 2일   1번  ←
      1월 2일   2번  ←
      1월 3일   1번
      1월 3일   2번
    note: 두 건을 이어서 읽을 수 있습니다.
```

첫 번째 인덱스에서 2번 고객의 주문을 찾는다면 2번이 처음 나오는 자리부터 읽으면 됩니다. 2번 고객의 1월 2일 주문만 필요하면 그 안에서 날짜로 한 번 더 좁힐 수 있습니다.

반대로 날짜만 주면 1번 고객의 1월 3일 주문을 보고도 멈출 수 없습니다. 다음 고객에게도 1월 2일 주문이 남아 있으니까요. **1월 2일 주문만 모인 한 구간이 없습니다.** 그래서 첫 예시의 SQLite는 표를 훑으며 날짜를 하나씩 확인합니다.

고객마다 1월 2일로 바로 건너뛰는 방법도 있습니다. SQLite가 [3.8.2부터](https://www.sqlite.org/releaselog/3_8_2.html) 지원하는 `skip-scan`입니다. SQLite는 같은 고객 번호가 많이 반복된다는 통계가 있어야 이 방법을 고려합니다. 첫 예시에서는 통계를 아직 모으지 않았습니다.

## 날짜를 앞에 두고 다시 봅니다

고객별 조회도 계속 쓰니 기존 인덱스는 남겨 둡니다. `--by-day`를 붙이면 그림의 두 번째 예처럼 주문일을 앞에 둔 인덱스를 하나 더 만듭니다. 두 조회문은 그대로입니다.

같은 PC의 작업 폴더에서 다시 실행합니다. 출력은 같은 형식의 예상 결과입니다.

```console
$ python3 plan.py --by-day
SEARCH orders USING INDEX by_customer (customer=?)
SEARCH orders USING INDEX by_day (day=?)
```

둘째 줄이 `SCAN orders`에서 `SEARCH`로 바뀌었습니다. 이제 `by_day`에서 1월 2일의 첫 주문을 찾아 읽다가 1월 3일을 만나면 멈춥니다. 주문 금액은 인덱스에 없으니 1월 2일 주문 100건의 행 번호로 표에서 금액을 꺼냅니다.

## 주문이 하루에 다 몰렸다면

전체 행 중 조회 조건에 맞는 행의 비율을 선택도라고 합니다. 앞에서는 1월 2일 주문이 `100 ÷ 10,000 = 1%`였습니다. 주문을 전부 1월 2일로 옮기면 `10,000 ÷ 10,000 = 100%`입니다.

이때 `by_day`를 따라가면 행 번호를 1만 개 읽고 표에서 금액도 1만 번 찾아야 합니다. 이럴 때는 처음부터 금액이 든 표를 한 번 훑는 편이 나을 수 있습니다.

`--one-day`를 붙이면 날짜를 바꾼 뒤 두 조회의 계획을 출력합니다. 이어서 `ANALYZE`로 표와 인덱스의 통계를 모으고 날짜 조회의 계획을 다시 출력합니다.

같은 PC의 작업 폴더에서 실행합니다. 셋째 줄은 `ANALYZE`가 모은 통계로 SQLite가 고른 계획입니다. 이 선택은 SQLite 버전에 따라 다를 수 있는 예상 결과이므로 직접 실행해 확인합니다.

```console
$ python3 plan.py --by-day --one-day
SEARCH orders USING INDEX by_customer (customer=?)
SEARCH orders USING INDEX by_day (day=?)
SCAN orders
```

둘째 줄과 셋째 줄 사이에 바뀐 건 통계뿐입니다. 통계를 모으기 전에는 SQLite가 하루에 몇 건이 몰렸는지 모릅니다. 통계를 보면 주문일 하나당 평균 1만 건입니다. 날짜를 지정해도 읽을 행이 줄지 않으니 이 예에서는 표를 훑는 쪽을 골랐습니다.

## 서버를 늘리기 전에 어디를 볼까

다른 데이터베이스에서는 같은 인덱스를 두고도 다른 계획을 고를 수 있습니다. PostgreSQL도 [18부터](https://www.postgresql.org/docs/18/release-18.html) B-tree 인덱스의 첫 열을 건너뛰는 skip scan을 할 수 있으니 같은 방법으로 계획을 확인합니다. 시험 환경에 실제와 비슷한 분량과 날짜 분포로 주문을 넣고 **느렸던 조회문 그대로** 실행 계획을 봅니다. 금액을 빼고 날짜만 조회하면 인덱스만 읽어도 돼서 계획이 달라질 수 있습니다.

하루치 주문이 전체의 1%인데 표를 다 읽는다면 날짜를 앞에 둔 인덱스를 시험해 봅니다. 실행 계획에 `SEARCH`가 나와도 얼마나 빨라졌는지는 알 수 없습니다. 인덱스를 추가하기 전과 후에 같은 날짜로 조회해서 마지막 주문까지 받는 시간을 비교합니다.
