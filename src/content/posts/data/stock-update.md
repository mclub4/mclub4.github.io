---
title: "재고가 하나인데 어떻게 두 사람이 주문했을까"
description: "PostgreSQL에서 두 주문이 재고를 0으로 덮어쓰는 과정을 따라가며, 재고가 남을 때만 한 개를 빼도록 UPDATE를 고칩니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "두 주문이 재고 1개를 읽고 각각 0을 써 넣으면, 두 주문을 모두 커밋해도 재고는 한 개만 줄어듭니다."
  - "PostgreSQL의 Read Committed에서 먼저 재고를 줄인 쪽이 커밋하면, 기다리던 `UPDATE`는 바뀐 행이 `WHERE` 조건에 맞는지 다시 검사합니다."
  - "한 개씩 주문받을 때는 해당 상품의 재고가 1개 이상인지 확인하고 1을 빼는 일을 `UPDATE` 한 문장에 담습니다. 한 행을 갱신했을 때만 주문을 넣고 함께 커밋합니다."
tags: [PostgreSQL, 재고 차감, UPDATE, Read Committed, 행 잠금]
needs: [pg-snapshot]
next: [pg-deadlock, skip-locked, write-skew]
sources:
  - { t: "PostgreSQL 19 매뉴얼, Read Committed에서 UPDATE가 기다린 뒤 검사하는 조건", u: "https://www.postgresql.org/docs/19/transaction-iso.html" }
  - { t: "PostgreSQL 19 격리 시험, 기다린 UPDATE가 바뀐 행으로 계산하고 조건을 다시 검사하는 예", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/test/isolation/expected/eval-plan-qual.out#L3-L47" }
  - { t: "PostgreSQL 19 매뉴얼, UPDATE의 계산식과 갱신한 행 수", u: "https://www.postgresql.org/docs/19/sql-update.html" }
  - { t: "PostgreSQL 19 매뉴얼, 행 잠금이 풀리는 시점", u: "https://www.postgresql.org/docs/19/explicit-locking.html" }
  - { t: "PostgreSQL 19 매뉴얼, psql 접속 옵션과 CSV 출력", u: "https://www.postgresql.org/docs/19/app-psql.html" }
---

창고에 머그잔이 딱 한 개 남았습니다. 두 사람이 거의 동시에 한 개씩 주문했습니다. 두 사람 모두 주문 완료 화면을 봤습니다. 그런데 재고표에는 한 개만 팔렸을 때와 똑같이 0개라고 나옵니다.

주문을 받을 때마다 [재고 차감과 주문 저장을 한 트랜잭션으로 묶었습니다](/posts/tx-rollback/). 첫 번째 주문은 재고를 1에서 0으로 바꿨습니다. **두 번째 주문은 이미 0인 자리에 다시 0을 썼습니다.**

## 두 사람이 모두 재고 1개를 봅니다

내 PC에서 실행 중인 PostgreSQL 19 실습용 서버를 씁니다. 현재 계정으로 이 서버에 접속해 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 [`createdb`](https://www.postgresql.org/docs/19/app-createdb.html)로 새 데이터베이스를 만듭니다.

```bash
createdb -h localhost stock_lab
```

같은 이름의 데이터베이스가 이미 있거나 생성에 실패하면 여기서 멈춥니다.

터미널에서 SQL을 실행할 때는 `psql`을 씁니다. `-X`는 시작 설정 파일을 건너뛰고 `--csv`는 조회 결과의 각 값을 쉼표로 구분합니다. 내 PC에서 터미널 창을 두 개 열고 양쪽에서 방금 만든 데이터베이스에 접속합니다.

```bash
psql -h localhost -X --csv -d stock_lab
```

왼쪽 창을 A, 오른쪽 창을 B라고 부르겠습니다. 각 창에서 한 사람의 주문을 처리합니다. 먼저 A에서 재고표(`stock`)와 주문표(`orders`)를 만들고 머그잔(`mug`) 한 개를 넣습니다.

```sql
CREATE TABLE stock (item text PRIMARY KEY, qty integer NOT NULL);
CREATE TABLE orders (order_id text PRIMARY KEY, item text NOT NULL);
INSERT INTO stock VALUES ('mug', 1);
```

`PRIMARY KEY`로 지정한 값은 한 표 안에서 중복될 수 없습니다. 재고표에는 상품마다 한 행이 있고, 주문표에는 주문 번호마다 한 행이 생깁니다.

두 창 모두 조회를 마칠 때까지 재고를 그대로 둡니다. 격리 수준은 PostgreSQL의 기본값인 Read Committed로 맞춥니다. A와 B에서 각각 트랜잭션을 열고 수량(`qty`)을 읽습니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT qty FROM stock WHERE item = 'mug';
```

다음은 PostgreSQL 공식 문서의 조회 규칙과 `psql`의 CSV 형식을 따른 예시입니다.

```csv
qty
1
```

두 창 모두 1이 나옵니다. Read Committed에서는 [일반 SELECT를 시작할 때까지 다른 쪽이 커밋한 내용](/posts/pg-snapshot/)을 읽습니다. A가 먼저 조회해도 그 한 개를 A 몫으로 따로 빼 두지는 않습니다.

## 0을 다시 써도 한 행을 갱신합니다

주문 프로그램이 방금 읽은 수에서 한 개를 빼면 양쪽 다 `1 - 1 = 0`입니다. 프로그램이 계산을 마치고 보낸 SQL을 먼저 A에서 실행합니다. 결과가 나오면 B에서도 같은 SQL을 실행합니다.

```sql
UPDATE stock SET qty = 0 WHERE item = 'mug';
```

A에는 바로 결과가 나옵니다. PostgreSQL 공식 문서의 [UPDATE 출력 형식](https://www.postgresql.org/docs/19/sql-update.html)을 따른 예시입니다.

```text
UPDATE 1
```

뒤의 1은 갱신한 행 수입니다. A의 `UPDATE`는 다른 주문이 동시에 같은 행을 고치지 못하도록 그 행을 잠급니다. 이 **행 잠금**은 A의 트랜잭션이 끝나야 풀립니다. 그래서 A에 결과가 나온 뒤에도 B는 기다립니다.

B가 기다리는 사이에 A에서 주문을 넣고 커밋합니다.

```sql
INSERT INTO orders VALUES ('A', 'mug');
COMMIT;
```

이제 B에도 결과가 나옵니다. 공식 문서의 Read Committed 규칙과 `UPDATE` 출력 형식을 따른 예시입니다.

```text
UPDATE 1
```

A가 커밋하면 B의 `UPDATE`는 A가 바꾼 행이 `WHERE` 조건에 맞는지 다시 검사합니다. 수량은 0이 됐지만 상품명은 여전히 `mug`입니다. 조건에 맞으니 B는 미리 계산해 둔 0을 다시 씁니다. PostgreSQL은 **갱신 전후의 값이 같은 행도 셉니다.**

B에서도 한 행을 갱신했으니 주문을 넣고 커밋합니다.

```sql
INSERT INTO orders VALUES ('B', 'mug');
COMMIT;
```

주문 한 건에 머그잔이 한 개씩이므로 `count(*)`로 주문표의 행을 세면 팔린 개수를 알 수 있습니다. A에서 남은 재고와 주문 건수(`sold`)를 함께 읽습니다.

```sql
SELECT qty, (SELECT count(*) FROM orders) AS sold
FROM stock WHERE item = 'mug';
```

다음은 `psql` 공식 문서의 CSV 형식을 따른 조회 결과 예시입니다.

```csv
qty,sold
0,2
```

재고는 한 개 줄었습니다. 주문은 A와 B가 한 건씩, 모두 두 건입니다.

## 재고가 남았는지도 같은 UPDATE에서 검사합니다

앞에서 B가 다시 검사한 조건은 `item = 'mug'` 하나뿐입니다. 여기에 `AND qty >= 1`을 붙이면 B는 A가 커밋한 뒤 재고가 한 개 이상 남았는지도 확인합니다. [PostgreSQL 19 매뉴얼](https://www.postgresql.org/docs/19/transaction-iso.html#XACT-READ-COMMITTED)에 따르면, 기다리던 `UPDATE`는 바뀐 행이 `WHERE` 조건에 맞는지 다시 검사합니다.

```compare
title: 마지막 한 개를 두 사람이 주문할 때
desc: PostgreSQL의 Read Committed에서 A가 재고를 0으로 바꾼 뒤 B가 같은 행을 갱신하려고 합니다.
panels:
  - t: 계산한 값 쓰기
    tone: red
    steps:
      - B가 대기 | A가 커밋하기 전
      - A가 커밋 | 머그잔 0개
      - { t: 상품명만 검사, d: "여전히 `mug`이므로 0을 씁니다" }
      - { t: "B도 UPDATE 1", tone: red }
  - t: 조건부 차감
    tone: green
    steps:
      - B가 대기 | A가 커밋하기 전
      - A가 커밋 | 머그잔 0개
      - { t: 수량도 검사, d: "`0 >= 1`이 거짓이라 건너뜁니다" }
      - { t: "B는 UPDATE 0", tone: green }
```

수량을 계산하는 곳도 바꿉니다. 처음에 두 개가 있었다고 해 봅니다. 두 주문이 모두 2를 읽고 `2 - 1 = 1`을 계산합니다. A가 한 개를 남겼으니 이번에는 B도 재고 조건을 통과합니다. 그런데 B가 미리 계산한 1을 쓰면 두 개가 팔렸는데도 한 개가 남습니다.

그래서 `SET qty = qty - 1`로 PostgreSQL에 계산을 맡깁니다. B 차례가 오면 A가 남긴 수량에서 한 개를 뺍니다. 이제 `1 - 1 = 0`이 됩니다.

## 같은 순서로 다시 주문해 봅니다

`stock_lab`에 접속한 A에서 실습용 주문 두 건을 지우고 재고를 한 개로 되돌립니다.

```sql
BEGIN;
DELETE FROM orders WHERE order_id IN ('A', 'B');
UPDATE stock SET qty = 1 WHERE item = 'mug';
COMMIT;
```

이번에는 재고를 따로 조회하지 않습니다. A에서 다음 두 문장을 실행하고 `UPDATE 1`이 나오면 B에서도 두 문장을 실행합니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
UPDATE stock SET qty = qty - 1
WHERE item = 'mug' AND qty >= 1;
```

B가 `UPDATE`를 시작할 때는 A가 아직 커밋하지 않았습니다. B가 처음 찾은 행에는 한 개가 남아 있어 `qty >= 1`이 참입니다. B가 기다리는 동안 A에서 주문을 넣고 커밋합니다.

```sql
INSERT INTO orders VALUES ('A', 'mug');
COMMIT;
```

이번에는 B에서 수량 조건을 다시 검사할 때 재고가 0입니다. 공식 문서의 `UPDATE` 형식에 따른 B의 출력 예시입니다.

```text
UPDATE 0
```

`UPDATE 0`은 오류 없이 명령을 마쳤지만 갱신한 행이 없다는 뜻입니다. 오류가 났는지만 확인하면 또 두 번째 주문을 받게 됩니다. 주문 프로그램은 갱신한 행 수가 1일 때만 같은 트랜잭션에서 주문을 저장합니다. 여러 개를 한 번에 주문받는다면 n개일 때 `SET qty = qty - n WHERE item = 'mug' AND qty >= n`으로 씁니다. B에서는 주문을 넣지 않고 트랜잭션을 끝냅니다.

```sql
ROLLBACK;
```

A에서 앞과 같은 쿼리로 재고와 주문 건수를 확인합니다.

```sql
SELECT qty, (SELECT count(*) FROM orders) AS sold
FROM stock WHERE item = 'mug';
```

다음은 `psql` 공식 문서의 CSV 형식을 따른 조회 결과 예시입니다.

```csv
qty,sold
0,1
```

남은 재고는 앞과 똑같이 0개입니다. 이번에는 주문표에 A의 주문 한 건만 남았습니다.

실습을 마치면 두 창에서 `\q`로 `psql`을 끝내고 터미널에서 `dropdb -h localhost stock_lab`으로 실습용 데이터베이스를 지웁니다.
