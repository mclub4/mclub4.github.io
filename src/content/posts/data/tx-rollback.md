---
title: "주문은 저장됐는데 재고는 왜 그대로일까"
description: "재고가 한 개 남았을 때 두 개를 주문해 보고, SQLite에서 주문까지 취소하려면 어디에 롤백을 넣어야 하는지 확인합니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "SQLite에서 주문을 먼저 자동 커밋하면 재고 차감이 실패해도 주문은 남습니다."
  - "같은 연결에서 주문을 넣기 전에 `BEGIN`으로 트랜잭션을 열고 재고까지 줄인 뒤에 `COMMIT`으로 확정합니다."
  - "재고가 음수가 되는 걸 막는 `CHECK` 조건에 걸리면 같은 트랜잭션에서 `ROLLBACK`으로 주문까지 취소합니다."
tags: [트랜잭션, SQLite, 자동 커밋, 롤백, 원자성, 지속성]
needs: []
next: [stock-update, tx-outbox, request-dedup, page-cache-fsync]
sources:
  - { t: "SQLite 문서, 자동으로 시작한 트랜잭션과 BEGIN", u: "https://www.sqlite.org/lang_transaction.html" }
  - { t: "SQLite 문서, 조건을 어겼을 때 ABORT가 취소하는 범위", u: "https://www.sqlite.org/lang_conflict.html" }
  - { t: "SQLite 문서, 같은 연결에서 읽을 수 있는 변경", u: "https://www.sqlite.org/isolation.html" }
  - { t: "파이썬 3.15 문서, sqlite3의 트랜잭션 제어와 조회 결과", u: "https://docs.python.org/3.15/library/sqlite3.html" }
  - { t: "PostgreSQL 19 튜토리얼, 트랜잭션의 원자성과 지속성, 오류 뒤의 COMMIT", u: "https://www.postgresql.org/docs/19/tutorial-transactions.html" }
---

상품 페이지에 머그잔이 한 개 남았다고 뜹니다. 두 개를 주문하니 재고가 부족하다는 안내가 나옵니다. 그런데 주문 내역을 열어 보니 방금 실패한 주문이 한 건 있습니다. 재고도 그대로 한 개입니다.

## 재고가 모자라면 주문은 몇 건 남을까

쇼핑몰은 주문표에 주문 한 건을 적고 나서 재고표에서 주문한 수량만큼 뺍니다. 파이썬으로 SQLite 데이터베이스에 두 표를 만들어 봅니다.

데이터베이스에 명령을 내릴 때 쓰는 언어가 SQL입니다. 표의 한 줄을 행이라고 합니다. `INSERT`로 주문표(`orders`)에 행을 추가하고, `UPDATE`로 재고표(`stock`)의 수량을 바꿉니다.

처음에 주문표는 비어 있고 재고표에는 머그잔 한 개가 있습니다. 재고표에 `CHECK(qty >= 0)`이라는 조건을 겁니다. 수량(`qty`)이 0보다 작아지면 변경을 거부하라는 뜻입니다. 두 개를 빼면 `1 - 2 = -1`이므로 이 조건에 걸립니다.

`python3`로 파이썬 3.12 이상을 실행할 수 있는 환경이 필요합니다. `sqlite3` 모듈의 `autocommit` 옵션이 3.12부터 생겼기 때문입니다. 내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 그 안에 `order.py`를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > order.py <<'PY'
import sqlite3
import sys

mode, amount = sys.argv[1:]
qty = int(amount)
db = sqlite3.connect(":memory:", autocommit=True)
db.execute("CREATE TABLE orders(qty INTEGER)")
db.execute("CREATE TABLE stock(qty INTEGER CHECK(qty >= 0))")
db.execute("INSERT INTO stock VALUES (1)")

def state():
    sql = "SELECT (SELECT count(*) FROM orders), qty FROM stock"
    return db.execute(sql).fetchone()

if mode == "tx":
    db.execute("BEGIN")
try:
    db.execute("INSERT INTO orders VALUES (?)", (qty,))
    db.execute("UPDATE stock SET qty = qty - ?", (qty,))
except sqlite3.IntegrityError:
    print("오류 직후", state())
    if db.in_transaction:
        db.execute("ROLLBACK")
else:
    if db.in_transaction:
        db.execute("COMMIT")

print("처리 후", state())
db.close()
PY
```

`auto`는 두 명령을 따로 처리하고, `tx`는 두 명령을 묶어서 처리합니다. 뒤에 적는 주문 수량이 두 명령의 `?` 자리에 들어갑니다.

`state()`는 `SELECT`로 두 표를 조회합니다. `count(*)`로 주문표의 행을 세고 재고표에서 수량을 읽습니다. `fetchone()`으로 결과 한 줄을 꺼내면 **(주문 건수, 남은 재고)** 순서입니다.

같은 PC의 작업 폴더에서 먼저 `auto`로 두 개를 주문합니다. 출력은 SQLite의 자동 커밋 규칙과 파이썬 공식 문서의 `fetchone()` 형식을 따른 예시입니다.

```console
$ python3 order.py auto 2
오류 직후 (1, 1)
처리 후 (1, 1)
```

앞의 1은 머그잔 두 개를 주문한 기록이 한 건 있다는 뜻입니다. 뒤의 1은 처음 넣어 둔 재고 한 개입니다. 재고를 줄이지 못했는데도 주문표에 한 줄이 남았습니다.

## 주문은 언제 확정됐을까

데이터베이스에서 함께 확정하거나 함께 취소할 작업 단위를 **트랜잭션**이라고 합니다. 변경을 확정하는 일을 커밋이라고 합니다.

예제에서는 `autocommit=True`로 SQLite에 연결했습니다. 이 상태에서 `BEGIN` 없이 두 명령을 차례로 실행하면 각각 별개의 트랜잭션이 됩니다. `INSERT`가 성공하면 SQLite가 곧바로 주문을 확정합니다. 이를 자동 커밋이라고 합니다. 다음 트랜잭션에서 `UPDATE`가 실패해도 앞서 확정한 주문은 남습니다.

두 명령을 묶으려면 `tx`처럼 주문을 넣기 전에 `BEGIN`으로 트랜잭션을 시작합니다. 같은 연결에서 재고까지 줄인 다음 `COMMIT`으로 두 변경을 함께 확정합니다.

그런데 `BEGIN`을 넣어도 오류를 무시하고 `COMMIT`을 하면 주문만 남습니다. 예제의 `CHECK` 조건에 걸리면 SQLite가 **실패한 `UPDATE`만 취소하기 때문입니다.** 앞서 넣은 주문까지 취소하려면 `ROLLBACK`을 실행합니다. 이렇게 진행 중인 트랜잭션의 변경을 되돌리는 일을 롤백이라고 합니다. PostgreSQL은 이와 달리 오류가 난 트랜잭션에서는 `COMMIT`도 `ROLLBACK`처럼 전부 취소합니다.

```compare
title: SQLite에서 같은 오류 뒤에 달라지는 주문 건수
desc: BEGIN으로 시작해 빈 주문표에 한 건을 넣었습니다. 재고 한 개에서 두 개를 빼려다 CHECK 조건에 걸렸습니다.
panels:
  - t: 오류 뒤에 COMMIT
    tone: red
    steps:
      - INSERT 성공 | 주문 한 건 추가
      - UPDATE 실패 | 재고 한 개 유지
      - COMMIT | 앞서 넣은 주문을 확정
    note: 주문 1건, 재고 1개
  - t: 오류 뒤에 ROLLBACK
    tone: green
    steps:
      - INSERT 성공 | 주문 한 건 추가
      - UPDATE 실패 | 재고 한 개 유지
      - ROLLBACK | 앞서 넣은 주문을 취소
    note: 주문 0건, 재고 1개
```

## 롤백 전후에 같은 주문표를 읽어 봅니다

파이썬은 재고 조건에 걸리면 `IntegrityError`라는 오류를 알립니다. 코드에서 이 오류를 처리하는 부분이 `except`입니다. 먼저 두 표를 읽고 `db.in_transaction`으로 트랜잭션이 열려 있는지 확인합니다. `auto`에서는 이미 끝났습니다. `tx`에서는 아직 열려 있으므로 `ROLLBACK`을 실행합니다.

`:memory:`로 연 데이터베이스는 메모리에만 있어서 연결을 닫으면 사라집니다. 실행할 때마다 빈 주문표와 재고 한 개로 시작합니다.

같은 PC의 작업 폴더에서 `tx`로 두 개를 주문한 뒤 한 개만 주문해 봅니다. 출력은 SQLite의 트랜잭션 규칙과 파이썬 공식 문서의 `fetchone()` 형식을 따른 예시입니다.

```console
$ python3 order.py tx 2
오류 직후 (1, 1)
처리 후 (0, 1)
$ python3 order.py tx 1
처리 후 (1, 0)
```

첫 번째 결과를 보면 오류 직후에는 여전히 주문이 한 건입니다. 주문을 넣은 연결에서 조회하면 아직 확정하지 않은 행도 읽을 수 있기 때문입니다. 롤백한 뒤에야 주문 건수가 1에서 0으로 줄었습니다.

한 개만 주문하면 재고가 `1 - 1 = 0`이라 조건을 통과합니다. 두 명령이 모두 성공했으니 `else`에서 `COMMIT`을 실행합니다. 주문이 한 건 생기고 재고도 한 개 줄었습니다. 확인을 마치면 같은 셸에서 `rm -r -- "$work"`로 작업 폴더를 지웁니다.

이처럼 한 트랜잭션 안의 변경이 전부 남거나 하나도 남지 않는 성질이 **원자성**입니다.

확정한 주문이 정전 뒤에도 남는 성질은 **지속성**입니다. 메모리에서만 실행한 이 예제로는 지속성을 확인할 수 없습니다. 디스크에 기록을 남기는 과정은 [PostgreSQL이 저장 완료를 알리기 전에 기다리는 일](/posts/page-cache-fsync/)에서 볼 수 있습니다.

> [!WARNING]
> 메일 서비스가 이미 보낸 주문 확인 메일은 롤백해도 회수되지 않습니다. SQLite가 되돌리는 범위는 이 트랜잭션 안에서 바꾼 데이터까지입니다. 재고가 부족해 거절한 주문에 확인 메일이 나가지 않도록 커밋에 성공한 뒤에 발송을 요청합니다. 커밋 직후 프로그램이 꺼지면 발송 요청이 빠질 수 있는데, 이를 막는 방법은 [아웃박스 글](/posts/tx-outbox/)에 있습니다.
