---
title: "주문 번호가 다른데 왜 교착이 날까"
description: "PostgreSQL에서 머그잔과 접시의 재고를 빼는 순서를 바꿔 보고, 교착으로 취소된 주문을 어디서부터 다시 처리해야 하는지 확인합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "주문 번호가 달라도 두 주문이 재고표에서 한 행씩 잠근 채 상대가 잠근 행을 기다리면 교착이 생깁니다."
  - "두 주문 모두 머그잔부터 빼면 머그잔을 기다리는 쪽이 접시를 먼저 잠글 수 없어 두 상품 사이의 교착을 피합니다."
  - "PostgreSQL이 교착으로 중단한 트랜잭션은 주문 프로그램이 처음부터 다시 실행합니다. 중복 결제 같은 위험이 없을 때만 그렇게 합니다."
tags: [PostgreSQL, 교착 상태, deadlock, 행 잠금, 40P01, 트랜잭션]
needs: [stock-update]
next: [skip-locked]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 행 잠금과 교착을 피하는 순서", u: "https://www.postgresql.org/docs/19/explicit-locking.html" }
  - { t: "PostgreSQL 19 매뉴얼, 교착을 검사하기 전에 기다리는 시간(deadlock_timeout)", u: "https://www.postgresql.org/docs/19/runtime-config-locks.html" }
  - { t: "PostgreSQL 19 매뉴얼, 교착 오류 코드와 재시도 범위", u: "https://www.postgresql.org/docs/19/mvcc-serialization-failure-handling.html" }
  - { t: "PostgreSQL 19 매뉴얼, psql의 SQLSTATE와 ROW_COUNT, CSV 출력", u: "https://www.postgresql.org/docs/19/app-psql.html" }
  - { t: "PostgreSQL 19 매뉴얼, Read Committed에서 대기 후 갱신하는 행", u: "https://www.postgresql.org/docs/19/transaction-iso.html" }
---

두 사람이 머그잔과 접시를 하나씩 주문했습니다. 머그잔도 접시도 두 개씩 있으니 두 주문을 다 받을 수 있습니다. 그런데 두 주문 모두 첫 상품의 재고를 뺀 뒤 두 번째 상품에서 멈췄습니다. 잠시 뒤 한쪽에만 오류가 떴습니다.

두 사람이 장바구니에 상품을 담은 순서가 달랐습니다. 주문 프로그램은 장바구니에 먼저 담은 상품부터 재고를 뺐습니다.

## 첫 상품은 양쪽 다 한 개씩 뺍니다

주문 A의 첫 상품은 머그잔이고 주문 B의 첫 상품은 접시입니다. 주문마다 두 상품의 재고를 빼는 일을 한 트랜잭션으로 묶습니다. 두 상품을 다 뺄 수 있을 때만 변경을 확정합니다.

내 PC에서 기본 설정으로 실행 중인 PostgreSQL 19 실습 서버를 씁니다. 같은 버전의 명령줄 도구와 데이터베이스를 만들 수 있는 계정이 필요합니다. 내 PC의 터미널에서 [`createdb`](https://www.postgresql.org/docs/19/app-createdb.html)로 실습용 데이터베이스를 만듭니다.

```bash
createdb -h localhost deadlock_lab
```

같은 이름이 이미 있거나 생성에 실패하면 여기서 멈춥니다. `psql`의 `-X`는 시작 설정 파일을 건너뛰고 `--csv`는 조회 결과를 쉼표로 구분합니다. 내 PC에서 터미널 창을 두 개 열고 양쪽에서 방금 만든 데이터베이스에 접속합니다.

```bash
psql -X -h localhost --csv -d deadlock_lab
```

왼쪽 창에서 주문 A를, 오른쪽 창에서 주문 B를 처리합니다. 머그잔의 상품 코드는 `mug`, 접시는 `plate`입니다. A에서 재고표를 만들고 상품마다 한 행씩 넣습니다.

```sql
CREATE TABLE stock (item text PRIMARY KEY, qty integer NOT NULL);
INSERT INTO stock VALUES ('mug', 2), ('plate', 2);
```

[재고가 남았을 때만 한 개를 빼는 UPDATE](/posts/stock-update/)를 상품마다 한 번씩 씁니다. 먼저 A에서 트랜잭션을 열고 머그잔을 한 개 뺍니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
UPDATE stock SET qty = qty - 1 WHERE item = 'mug' AND qty >= 1;
```

A는 아직 변경을 확정하지 않습니다. B에서 접시를 한 개 뺍니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
UPDATE stock SET qty = qty - 1 WHERE item = 'plate' AND qty >= 1;
```

`psql`은 방금 실행한 SQL의 결과를 변수에 담아 둡니다. `SQLSTATE`는 성공 여부와 오류 종류를 나타내는 코드입니다. `ROW_COUNT`는 여기서 갱신한 행 수입니다. 양쪽 창에서 `\echo`로 두 값을 읽습니다.

```text
\echo :SQLSTATE :ROW_COUNT
```

양쪽 결과가 같습니다. `UPDATE` 바로 아래에는 이미 `UPDATE 1`이 나와 있고, `\echo`는 아래 한 줄을 출력합니다. [psql 공식 문서](https://www.postgresql.org/docs/19/app-psql.html)의 출력 형식을 따른 예시입니다.

```text
00000 1
```

`00000`은 성공이고, 뒤의 1은 한 행을 고쳤다는 뜻입니다. 주문 번호는 달라도 두 주문은 **같은 재고표의 같은 두 행**을 고칩니다. 아직은 A가 머그잔 행만 잠갔으니 B가 접시 행을 고칠 수 있습니다.

## 어느 순간에 교착이 될까

이제 A에서 접시 재고를 한 개 줄여 봅니다.

```sql
UPDATE stock SET qty = qty - 1 WHERE item = 'plate' AND qty >= 1;
```

A에는 결과가 나오지 않습니다. B가 접시 행을 잠그고 있기 때문입니다. 아직은 B가 트랜잭션을 끝내면 A가 진행할 수 있습니다. B가 한참 뒤에 끝나더라도 여기까지는 한쪽만 기다립니다.

한쪽만 오래 기다린다면 먼저 잠근 쪽이 왜 일을 끝내지 못하는지 봅니다. 가령 재고를 뺀 뒤 배송지 입력을 기다린다면 배송지를 먼저 받고 트랜잭션을 엽니다.

A를 그대로 두고 B에서 머그잔을 뺍니다.

```sql
UPDATE stock SET qty = qty - 1 WHERE item = 'mug' AND qty >= 1;
```

```seq
title: 각자 첫 상품을 잠근 채 두 번째 상품을 갱신할 때
desc: 화살표는 기다리는 쪽에서 잠금을 가진 쪽으로 향합니다.
actors:
  - { t: 트랜잭션 A, d: 머그잔 행 잠금 }
  - { t: 트랜잭션 B, d: 접시 행 잠금 }
msgs:
  - { from: 트랜잭션 A, to: 트랜잭션 B, t: 접시 잠금 대기, tone: orange }
  - { from: 트랜잭션 B, to: 트랜잭션 A, t: 머그잔 잠금 대기, tone: red }
  - { note: 두 번째 화살표가 생기면 교착, tone: red }
```

첫 번째 `UPDATE`가 끝나도 트랜잭션이 끝날 때까지 그 행의 잠금은 남습니다. 이제 B도 A가 머그잔 행의 잠금을 풀어야 다음으로 넘어갑니다. 화살표를 따라가면 A에서 B를 거쳐 다시 A로 돌아옵니다. 어느 쪽도 먼저 끝낼 수 없는 **교착 상태**입니다. 교착이 생겼을 때는 시간을 더 줘도 어느 쪽도 먼저 잠금을 풀 수 없습니다.

## 첫 상품에서 뺀 한 개는 어떻게 될까

[PostgreSQL 19](https://www.postgresql.org/docs/19/explicit-locking.html)는 교착을 발견하면 두 트랜잭션 중 하나를 중단합니다. 어느 쪽이 중단될지는 미리 알 수 없습니다. 기본 설정에서는 잠금을 1초 동안 기다려도 얻지 못하면 교착 여부를 검사합니다. 이 대기 시간은 [`deadlock_timeout`](https://www.postgresql.org/docs/19/runtime-config-locks.html)으로 정합니다.

트랜잭션이 중단된 창에는 `deadlock detected` 오류가 뜹니다. [`DETAIL`](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/storage/lmgr/deadlock.c#L1106-L1138)에는 두 프로세스가 각각 어떤 잠금을 기다리는지 나옵니다. 두 창에 결과가 나오면 다른 SQL을 실행하기 전에 양쪽에서 다시 확인합니다.

```text
\echo :SQLSTATE :ROW_COUNT
```

한쪽은 앞과 같은 `00000 1`입니다. 오류가 난 창의 출력은 [교착 오류 코드](https://www.postgresql.org/docs/19/mvcc-serialization-failure-handling.html)와 [psql 공식 문서의 출력 형식](https://www.postgresql.org/docs/19/app-psql.html)을 따른 예시입니다.

```text
40P01 0
```

`40P01`이 교착을 뜻합니다. 오류가 나면 `ROW_COUNT`는 0입니다. 이 예에서는 [트랜잭션 도중에 돌아갈 지점](https://www.postgresql.org/docs/19/tutorial-transactions.html)을 따로 두지 않았습니다. PostgreSQL은 중단한 트랜잭션에서 **첫 상품의 재고를 뺀 일까지** 되돌립니다. 그 행의 잠금도 풀려서 상대가 두 번째 상품을 뺄 수 있습니다.

`40P01`이 나온 창에서 실패한 트랜잭션을 정리합니다.

```sql
ROLLBACK;
```

두 번 다 `00000 1`이 나온 창에서 변경을 확정합니다.

```sql
COMMIT;
```

두 창에서 처리를 마친 뒤 A에서 남은 수량을 봅니다.

```sql
SELECT item, qty FROM stock ORDER BY item;
```

한 주문만 확정했으니 두 상품 모두 `2 - 1 = 1`개입니다. 다음은 `psql` 공식 문서의 CSV 형식을 따른 예시입니다.

```csv
item,qty
mug,1
plate,1
```

## 오류가 난 문장만 다시 실행하면

B가 중단됐다고 해 봅니다. B에서 오류가 난 문장은 머그잔을 빼는 `UPDATE`입니다. 새 트랜잭션에서 이 문장만 실행하고 확정하면 머그잔은 0개, 접시는 1개가 됩니다. 두 사람이 접시를 하나씩 샀는데 재고표에는 한 개가 남습니다.

주문 프로그램이 `40P01`을 받으면 같은 주문을 다시 처리해도 안전한지 확인합니다. 안전하다면 새 트랜잭션에서 주문 한 건을 처음부터 다시 처리합니다. 그사이 다른 주문이 마지막 한 개를 가져갔을 수도 있으니 두 상품의 재고 조건도 다시 검사합니다. 이 예에서 어느 한쪽이라도 갱신한 행 수가 0이면 재고가 부족하므로 주문 전체를 취소합니다.

> [!WARNING]
> 데이터베이스에서 주문을 취소해도 외부 결제까지 취소되지는 않습니다. [같은 결제 요청이 두 번 처리되는 일을 막을 수 없다면](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel04-bp04.html) 결제까지 자동으로 반복하지 않습니다.

## 두 주문 모두 머그잔부터 뺍니다

장바구니에 담은 순서를 그대로 쓰면 다음 두 주문도 같은 교착을 겪을 수 있습니다. 주문 프로그램에서 상품 코드를 정렬한 뒤 그 순서대로 한 행씩 갱신합니다. 이 예에서는 `mug`가 `plate`보다 앞섭니다.

같은 두 주문으로 다시 시험하려고 A에서 실습용 재고를 두 개씩으로 돌려놓습니다.

```sql
UPDATE stock SET qty = 2 WHERE item IN ('mug', 'plate');
```

A에서 먼저 아래 두 문장을 실행합니다. A가 머그잔을 뺀 뒤 B에서도 같은 두 문장을 실행합니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
UPDATE stock SET qty = qty - 1 WHERE item = 'mug' AND qty >= 1;
```

이번에는 B가 첫 상품에서 기다립니다. **B는 아직 접시 행을 잠그지 않았습니다.** 그래서 A는 B를 기다릴 일이 없습니다. A에서 접시를 빼고 두 번째 갱신 결과를 확인합니다.

```sql
UPDATE stock SET qty = qty - 1 WHERE item = 'plate' AND qty >= 1;
\echo :SQLSTATE :ROW_COUNT
```

A에서 `00000 1`을 확인하고 `COMMIT`으로 변경을 확정합니다.

```sql
COMMIT;
```

이제 B의 첫 번째 갱신이 끝납니다. [Read Committed에서 B가 재고 조건을 다시 검사할 때](/posts/stock-update/) 머그잔은 한 개 남아 있습니다. B에서 머그잔을 뺀 결과가 `UPDATE 1`인지 확인한 뒤 접시를 빼고 결과를 봅니다.

```sql
UPDATE stock SET qty = qty - 1 WHERE item = 'plate' AND qty >= 1;
\echo :SQLSTATE :ROW_COUNT
```

다음은 [UPDATE의 응답](https://www.postgresql.org/docs/19/sql-update.html)과 [psql의 출력 형식](https://www.postgresql.org/docs/19/app-psql.html)을 따른 B의 예시입니다.

```text
UPDATE 1
00000 1
```

B의 두 번째 갱신도 성공했습니다. B에서 커밋합니다.

```sql
COMMIT;
```

A에서 앞과 같은 쿼리로 재고를 확인합니다.

```sql
SELECT item, qty FROM stock ORDER BY item;
```

이번에는 두 주문을 모두 확정해 각각 `2 - 1 - 1 = 0`개입니다. 다음은 `psql` 공식 문서의 CSV 형식을 따른 예시입니다.

```csv
item,qty
mug,0
plate,0
```

실습을 마쳤으면 두 창에서 `\q`로 접속을 끊습니다. 그다음 내 PC의 터미널에서 `dropdb -h localhost deadlock_lab`으로 실습용 데이터베이스를 지웁니다.
