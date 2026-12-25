---
title: "결제 응답이 안 오면 다시 보내도 될까"
description: "서버가 두 번 다 같은 주문 번호를 돌려줘도 주문이 두 건 남는 이유를 SQLite로 확인합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "결제 응답이 끊겼다면 결제 API가 멱등 키로 중복을 막아 주는 기간 안에만 같은 키와 같은 내용으로 다시 보냅니다."
  - "주문 서버는 요청 키에 고유 제약을 걸고 주문과 응답을 한 트랜잭션에 저장합니다."
  - "응답표의 고유 제약으로는 외부 결제의 중복을 막을 수 없으므로 결제사에 보낼 키도 따로 저장합니다."
tags: [멱등 키, Idempotency-Key, 중복 결제, 재시도, SQLite]
needs: [retry-storm, tx-rollback]
next: [kafka, job-retry]
sources:
  - { t: "RFC 9110 §9.2.2, HTTP 메서드의 멱등성", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2" }
  - { t: "파이썬 3.15, sqlite3의 트랜잭션과 조회 결과", u: "https://docs.python.org/3.15/library/sqlite3.html" }
  - { t: "SQLite, UNIQUE 제약", u: "https://www.sqlite.org/lang_createtable.html#unique_constraints" }
  - { t: "SQLite, 동시에 열 수 있는 쓰기 트랜잭션", u: "https://www.sqlite.org/lang_transaction.html" }
  - { t: "Stripe API, Idempotent requests", u: "https://docs.stripe.com/api/idempotent_requests" }
---

머그잔 하나를 장바구니에 담고 결제 버튼을 눌렀습니다. 서버는 주문을 저장했는데, 앱이 주문 번호를 받기 직전에 연결이 끊겼습니다. 화면에 결제 버튼이 다시 뜨자 한 번 더 눌렀습니다. 머그잔이 두 개 오는 건 아닐까요?

## 주문 한 건에 키를 하나 붙입니다

서버가 받은 두 요청에는 같은 사람, 같은 상품, 같은 수량이 적혀 있습니다. 이것만 보면 답을 못 받아서 다시 눌렀는지, 하나 더 사려는지 알 수 없습니다.

그래서 앱은 첫 요청을 보내기 전에 주문마다 고유한 값을 하나 만들어 저장합니다. 서버가 [재시도](/posts/retry-storm/)를 알아보는 데 쓰는 이 값을 **멱등 키**라고 합니다. 답을 못 받아 다시 누르면 앱은 처음 만든 키를 꺼내 씁니다. 머그잔을 하나 더 사면 그때 새 키를 만듭니다.

서버는 키를 처음 받으면 주문 번호를 발급합니다. 같은 키로 같은 주문이 또 들어오면 보관해 둔 번호를 돌려줍니다. 여기까지 구현해도 주문이 두 건 남을 수 있습니다.

## 주문 번호는 같은데 주문이 두 건입니다

결제는 잠시 빼고 주문을 저장하는 부분만 파이썬으로 옮겨 봅니다. 한 사용자가 보내는 주문만 받습니다. 예시 키는 `A`이고 요청 본문에는 상품 이름만 들어갑니다.

SQLite에 표를 두 개 만듭니다. 주문표(`orders`)에는 주문 번호와 상품을 적습니다. 응답표(`replies`)에는 키와 처음 받은 상품, 앱에 돌려줄 주문 번호를 적습니다. 응답표의 키에 고유 제약(`UNIQUE`)을 걸어 같은 키가 두 번 들어가지 못하게 합니다.

예제는 [파이썬 3.15.3](https://www.python.org/downloads/release/python-3153/)과 [SQLite 3.55.0](https://www.sqlite.org/releaselog/3_55_0.html)을 기준으로 합니다. `sqlite3` 모듈의 `autocommit` 옵션을 쓰려면 `python3`가 3.12 이상이어야 합니다. 내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 그 안에 `submit.py`를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > submit.py <<'PY'
import sqlite3
import sys

mode, second = sys.argv[1:]
db = sqlite3.connect(":memory:", autocommit=(mode == "auto"))
with db:
    db.execute("CREATE TABLE orders(id INTEGER PRIMARY KEY, item TEXT)")
    db.execute("""CREATE TABLE replies(
        k TEXT NOT NULL UNIQUE, item TEXT, order_id INTEGER
    )""")

def order(key, item):
    try:
        with db:
            cur = db.execute("INSERT INTO orders(item) VALUES (?)", (item,))
            number = cur.lastrowid
            db.execute("INSERT INTO replies VALUES (?, ?, ?)", (key, item, number))
        return number
    except sqlite3.IntegrityError:
        sql = "SELECT item, order_id FROM replies WHERE k = ?"
        saved = db.execute(sql, (key,)).fetchone()
        if saved is None:
            raise
        if saved[0] != item:
            return "상품 불일치"
        return saved[1]

print("첫 요청", order("A", "머그잔"))
print("둘째 요청", order("A", second))
print("주문표", db.execute("SELECT id, item FROM orders ORDER BY id").fetchall())
db.close()
PY
```

실행할 때 `auto`를 주면 주문과 응답을 따로 확정합니다. 그 뒤에 두 번째 요청으로 보낼 상품을 적습니다. 출력의 처음 두 줄은 서버가 앱에 돌려주려던 주문 번호입니다. 첫 줄은 연결이 끊겨 앱이 받지 못한 답입니다. 마지막 줄은 주문 번호순으로 읽은 주문표입니다.

내 PC의 같은 작업 폴더에서 머그잔 주문을 두 번 보냅니다. 출력은 [SQLite의 번호 부여 규칙](https://www.sqlite.org/autoinc.html)과 [파이썬 공식 문서](https://docs.python.org/3.15/library/sqlite3.html)의 `fetchall()` 형식을 따른 예시입니다.

```console
$ python3 submit.py auto 머그잔
첫 요청 1
둘째 요청 1
주문표 [(1, '머그잔'), (2, '머그잔')]
```

빈 주문표에 첫 주문을 넣으면 SQLite가 1번을 붙입니다. 코드에서 `lastrowid`로 읽은 번호입니다. 두 번째 요청도 일단 주문부터 넣으니 `1 + 1 = 2`번을 받습니다.

그다음 응답표에 키 `A`를 또 넣으려다 고유 제약에 걸립니다. 이때 파이썬이 알리는 오류가 `IntegrityError`입니다. `except`에서 키 `A`로 첫 응답을 찾아 1번을 돌려줍니다. 하지만 **2번 주문은 응답표에 쓰기 전에 이미 확정됐습니다.**

[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)에서 말하는 멱등성의 기준은 사용자가 의도한 결과입니다. 같은 요청을 여러 번 보내도 한 번 보냈을 때와 서버에 남는 결과가 같아야 합니다. 접속 기록은 두 줄이어도 됩니다. 주문이 두 건 생겼으니 이 예에는 멱등성이 없습니다.

## 2번 주문까지 취소하려면

이번에는 `auto`를 `tx`로 바꿉니다. 두 표에 쓰는 일을 [한 트랜잭션으로 묶어](/posts/tx-rollback/) 함께 확정하거나 취소합니다.

```compare
title: 키 A로 머그잔 주문을 다시 보냈을 때
desc: 첫 주문과 응답은 이미 확정됐습니다. 두 경우 모두 응답표에만 키 A의 중복을 막는 제약이 있습니다.
panels:
  - t: "auto"
    sub: "autocommit=True"
    tone: red
    steps:
      - 주문표 | 2번 추가와 동시에 확정
      - 응답표 | 키 A 중복으로 추가 실패
      - 오류 처리 | 1번을 돌려줍니다
    note: 주문표에 1번과 2번이 남습니다.
  - t: "tx"
    sub: "autocommit=False"
    tone: green
    steps:
      - 주문표 | 2번 추가 후 확정 보류
      - 응답표 | 키 A 중복으로 추가 실패
      - 오류 처리 | 2번을 취소하고 1번을 돌려줍니다
    note: 주문표에 1번만 남습니다.
```

`tx`에서는 `except`의 위치가 중요합니다. 응답표에 쓰다가 난 오류가 `with db:` 블록 밖으로 나가면 파이썬이 2번 주문까지 되돌립니다. 그 뒤에 `except`에서 첫 주문 번호를 읽습니다.

블록 안에서 오류를 잡고 곧장 1번을 돌려주면 어떻게 될까요? 파이썬은 블록이 정상적으로 끝났다고 보고 2번까지 확정합니다.

실행할 때마다 메모리(`:memory:`)에 빈 표를 새로 만듭니다. 내 PC의 같은 작업 폴더에서 앞과 똑같이 주문표를 확인합니다. 출력은 SQLite의 트랜잭션 규칙과 [파이썬 공식 문서의 `with` 예제](https://docs.python.org/3.15/library/sqlite3.html#how-to-use-the-connection-context-manager)를 따른 예시입니다.

```console
$ python3 submit.py tx 머그잔
첫 요청 1
둘째 요청 1
주문표 [(1, '머그잔')]
$ python3 submit.py tx 접시
첫 요청 1
둘째 요청 상품 불일치
주문표 [(1, '머그잔')]
```

첫 실행에서는 두 번 다 1번을 받았고 주문표에도 1번만 남았습니다. 다음 실행에서는 키 `A`를 그대로 두고 상품을 접시로 바꿨습니다. 응답표에서 읽은 원래 상품(`saved[0]`)은 머그잔입니다. 상품이 다르니 첫 주문 번호(`saved[1]`)를 돌려주지 않고 요청을 거절합니다.

## 첫 주문을 아직 처리 중이라면

실습에서는 두 요청을 차례로 보냈습니다. 실제로는 첫 요청이 끝나기 전에 두 번째 요청이 다른 서버에 도착할 수 있습니다. 각자 메모리에만 키를 보관하면 두 서버 모두 새 주문으로 받아들입니다.

그래서 주문 서버들이 같은 주문표와 응답표를 쓰도록 합니다. 여러 사용자가 주문한다면 사용자 번호와 키를 묶어 고유 제약을 겁니다. 첫 응답을 찾을 때도 두 값이 모두 일치하는지 봅니다.

한 PC에서 두 프로그램이 같은 SQLite 파일에 주문을 쓴다고 해 봅니다. SQLite는 한 번에 한 연결에만 쓰기를 허용합니다. 먼저 쓰던 쪽이 주문을 확정하면 기다리던 쪽은 응답표에서 고유 제약에 걸립니다. 먼저 쓰던 쪽이 주문을 취소하면 기다리던 쪽이 주문을 넣을 수 있습니다.

기다리던 쪽이 [제한 시간 안에 쓰기를 시작하지 못하면](https://www.sqlite.org/c3ref/busy_timeout.html) SQLite가 `SQLITE_BUSY` 오류를 냅니다. 파이썬에서는 `sqlite3.OperationalError: database is locked` 예외로 보입니다. 이 오류만으로는 첫 주문이 성공했는지 알 수 없습니다. 앱에 잠시 뒤 같은 키로 다시 확인하라고 알립니다.

## 결제사에 보낸 요청도 한 번만 처리될까

주문 서버가 1번 주문을 확정한 뒤 결제사에 결제를 요청합니다. 이번에는 결제사가 결제를 마쳤는데 주문 서버가 답을 못 받았습니다. 앱이 보낸 키 `A`로는 결제사가 이 요청을 처리했는지 알 수 없습니다.

그래서 결제사가 멱등 키를 지원하면 주문 서버가 결제용 키 `P`를 따로 만듭니다. 첫 결제 요청을 보내기 전에 이 키를 1번 주문과 함께 저장합니다. 그러면 서버가 재시작해도 1번 주문에서 처음 쓴 키를 찾을 수 있습니다.

```seq
title: 결제 완료 응답만 사라진 경우
desc: Stripe API v1에서 최초 요청 후 24시간 안에 같은 결제를 다시 요청합니다.
actors: [주문 서버, 결제사]
msgs:
  - { note: 1번 주문에 결제 키 P 저장, at: 주문 서버 }
  - { from: 주문 서버, to: 결제사, t: 결제 요청, d: 키 P }
  - { note: 결제 결과 저장, at: 결제사, tone: green }
  - { from: 결제사, to: 주문 서버, t: 결제 완료, lost: true, tone: red }
  - { from: 주문 서버, to: 결제사, t: 같은 내용과 키 P로 재시도 }
  - { from: 결제사, to: 주문 서버, t: 저장한 결제 결과, tone: green }
  - { note: 1번 주문에 결제 완료 표시, at: 주문 서버 }
foot: A와 P는 각각 앱과 주문 서버가 만든 키를 짧게 적은 예입니다.
```

HTTP의 `POST`만으로는 중복 처리를 막을 수 없습니다. Stripe API v1은 `POST` 요청의 `Idempotency-Key` 헤더로 키를 받습니다. 처리를 시작하면 첫 요청의 응답 상태 코드와 본문을 저장합니다. 저장한 키로 금액을 바꿔 보내면 오류가 납니다.

> [!WARNING]
> Stripe API v1은 키를 최소 24시간 보관합니다. 키를 지운 뒤에는 같은 키를 보내도 새 결제로 처리할 수 있습니다. [최초 요청 후 24시간](https://docs.stripe.com/error-low-level#post-requests)이 지나도록 결과를 모르면 재시도를 멈춥니다. Stripe 관리 화면에서 처음 보낸 요청과 결제 내역을 찾아 주문 기록과 대조합니다.
