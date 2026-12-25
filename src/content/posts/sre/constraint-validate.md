---
title: "주문이 쌓인 테이블에 외래 키를 어떻게 걸까"
description: "PostgreSQL에서 주문 테이블에 외래 키를 먼저 걸고, 쓰기를 막는 잠금을 푼 뒤 기존 주문을 검사합니다."
category: sre
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PostgreSQL 19에서 파티션을 쓰지 않는 주문 테이블에 외래 키를 추가한다고 가정합니다. `NOT VALID`를 붙이면 새 주문을 넣거나 상품 코드를 바꿀 때부터 검사합니다."
  - "외래 키를 추가하는 동안에는 주문과 상품 두 테이블에 쓸 수 없습니다. 그래서 기존 주문을 검사하기 전에 외래 키 추가를 먼저 커밋합니다."
  - "이후 별도 트랜잭션에서 실행하는 `VALIDATE CONSTRAINT`의 테이블 잠금은 두 테이블의 일반적인 쓰기와 충돌하지 않습니다."
tags: [PostgreSQL, 외래 키, NOT VALID, VALIDATE CONSTRAINT, 테이블 잠금]
needs: [deploy-strategies, pg-snapshot, concurrent-index]
next: [flag-stickiness]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 제약 조건을 추가하고 검증할 때의 잠금", u: "https://www.postgresql.org/docs/19/sql-altertable.html" }
  - { t: "PostgreSQL 17 매뉴얼, NOT VALID를 쓸 수 있는 제약 조건", u: "https://www.postgresql.org/docs/17/sql-altertable.html" }
  - { t: "PostgreSQL 18 릴리스 노트, NOT NULL과 파티션 테이블의 외래 키", u: "https://www.postgresql.org/docs/18/release-18.html" }
  - { t: "PostgreSQL 19 매뉴얼, 테이블 잠금의 충돌과 해제 시점", u: "https://www.postgresql.org/docs/19/explicit-locking.html" }
  - { t: "PostgreSQL 19 매뉴얼, pg_constraint의 검증 상태", u: "https://www.postgresql.org/docs/19/catalog-pg-constraint.html" }
---

주문 내역에서 지난달에 산 펜을 눌렀더니 상품을 찾을 수 없다고 나옵니다. 주문에 적힌 상품 코드가 상품 목록에 없습니다. 쇼핑몰에서는 앞으로 목록에 있는 상품만 주문할 수 있게 하려고 합니다. 그런데 몇 년 치 주문을 다 확인할 때까지 새 주문을 받을 수 없다면 곤란합니다.

## 같은 펜인데 새 주문만 거절합니다

주문과 상품 목록을 데이터베이스의 표 두 개에 따로 저장합니다. 이 표를 테이블이라고 합니다. 주문에 적힌 코드가 상품 테이블에도 있어야 한다는 규칙을 걸어 봅니다. 이렇게 다른 테이블에 일치하는 값이 있는지 확인하는 제약 조건을 [외래 키](https://www.postgresql.org/docs/19/ddl-constraints.html#DDL-CONSTRAINTS-FK)라고 합니다.

내 PC에 PostgreSQL 19 실습용 서버와 클라이언트가 필요합니다. 현재 계정으로 서버에 접속해 데이터베이스를 만들 수 있어야 합니다.

내 PC의 터미널에서 [`createdb`](https://www.postgresql.org/docs/19/app-createdb.html)로 빈 데이터베이스를 만듭니다. `&&`로 두 명령을 이어서 생성에 성공했을 때만 [`psql`](https://www.postgresql.org/docs/19/app-psql.html)로 접속합니다.

```bash
createdb -h localhost fk_lab && psql -h localhost -X -q --csv -d fk_lab
```

생성이나 접속에 실패하면 여기서 멈춥니다. `psql`은 터미널에서 SQL을 실행하는 도구입니다. `-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. `--csv`는 조회 결과의 열을 쉼표로 구분합니다.

상품 목록에는 컵(`cup`)만 있고, 지난 주문 A에는 펜(`pen`)이 적혀 있습니다. 방금 연 `psql`에서 두 테이블을 만들고 한 줄씩 넣습니다.

```sql
CREATE TABLE products (code text PRIMARY KEY);
CREATE TABLE orders (id text PRIMARY KEY, code text NOT NULL);

INSERT INTO products VALUES ('cup');
INSERT INTO orders VALUES ('A', 'pen');
```

`PRIMARY KEY`는 테이블에서 각 행을 구별하는 기본 키입니다. 상품은 코드(`code`)로, 주문은 주문 번호(`id`)로 구별합니다. 주문의 상품 코드가 `NULL`이면 값이 없어서 이 외래 키는 일치하는 상품을 찾지 않습니다. 그래서 `NOT NULL`로 상품 코드를 꼭 적게 했습니다.

같은 `psql`에서 주문의 `code`가 상품의 `code`를 가리키도록 외래 키를 추가합니다. 뒤에 `NOT VALID`를 붙여서 **이미 들어 있는 주문 A의 검사만 미룹니다.**

```sql
ALTER TABLE orders ADD CONSTRAINT order_product
  FOREIGN KEY (code) REFERENCES products (code) NOT VALID;
```

같은 `psql`에서 펜을 주문 B로 한 번 더 넣습니다.

```sql
INSERT INTO orders VALUES ('B', 'pen');
```

[PostgreSQL 외래 키 시험 결과](https://github.com/postgres/postgres/blob/REL_19_0/src/test/regress/expected/foreign_key.out#L34-L36)에 나온 영문 오류 메시지에 실습에서 쓴 이름과 값을 넣었습니다.

```text
ERROR:  insert or update on table "orders" violates foreign key constraint "order_product"
DETAIL:  Key (code)=(pen) is not present in table "products".
```

`DETAIL`에 나온 대로 상품 목록에 `pen`이 없어 B는 저장되지 않습니다. 이미 저장한 주문 A의 상품 코드를 바꿀 때도 새 코드가 상품 목록에 있어야 합니다. 다만 A의 주문 번호만 바꾸면 상품 코드는 그대로이므로, A를 같은 트랜잭션에서 넣은 것이 아니라면 [PostgreSQL은 검사를 건너뜁니다](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/utils/adt/ri_triggers.c#L1588-L1601).

## 지난 주문을 검사하기 전에 잠금을 풉니다

PostgreSQL은 외래 키를 추가할 때 주문과 상품 두 테이블에 잠금을 겁니다. 그동안 다른 사람이 주문을 넣거나 상품을 고치려면 잠금이 풀릴 때까지 기다려야 합니다.

`NOT VALID`를 빼면 이 상태로 지난 주문의 상품 코드를 상품 목록과 대조합니다. 주문이 많으면 목록에 있는 컵을 사려는 사람까지 오래 기다릴 수 있습니다.

그래서 외래 키를 추가하는 일과 지난 주문을 검사하는 일을 나눕니다. 뒤로 미룬 검사를 실행하는 명령이 `VALIDATE CONSTRAINT`입니다.

```compare
title: 지난 주문을 검사할 때 들어온 새 주문은 언제 저장될까
desc: 지난 주문에 문제가 없고 다른 잠금과 충돌하지 않을 때 컵을 주문하는 예입니다.
panels:
  - t: 한 번에 추가
    steps:
      - 외래 키 추가 시작 | 양쪽 테이블에 잠금
      - { t: 지난 주문 검사, d: 컵 주문 대기, tone: orange }
      - 커밋 | 추가할 때 잡은 잠금 해제
      - { t: 컵 주문 저장, tone: green }
  - t: 추가와 검증 분리
    steps:
      - NOT VALID | 양쪽 테이블에 잠금
      - 커밋 | 추가할 때 잡은 잠금 해제
      - { t: 지난 주문 검사 시작, d: VALIDATE CONSTRAINT, tone: blue }
      - { t: 컵 주문 저장 가능, d: 검사 도중에도 외래 키 적용, tone: green }
```

그림에서 달라진 건 **커밋의 위치**입니다. [인덱스를 만들 때처럼](/posts/concurrent-index/) 잠금은 트랜잭션이 끝날 때까지 남습니다. 그래서 추가 직후에 커밋해서 변경을 확정하고 잠금을 풉니다.

앞에서 연 `psql`은 기본 설정대로 명령 하나가 성공할 때마다 자동으로 커밋합니다. 주문 B를 넣다가 오류가 났을 때는 이미 외래 키 추가를 확정한 뒤입니다.

> [!WARNING]
> 배포 프로그램이 두 명령을 한 트랜잭션으로 묶으면 `NOT VALID`를 붙여도 지난 주문을 검사하는 내내 쓰기가 막힙니다. 외래 키를 추가한 트랜잭션을 끝낸 뒤 별도 트랜잭션에서 검증합니다.

## 검사 도중에 들어온 주문은 누가 확인할까

PostgreSQL은 컵 주문을 저장할 때 상품 목록에 `cup`이 있는지 확인합니다. 그래서 지난 주문을 검증할 때 쓴 [스냅샷](/posts/pg-snapshot/)에 컵 주문이 보이지 않아도 이 주문은 검사를 거칩니다.

이 덕분에 검증 중에는 두 테이블의 쓰기를 막을 필요가 없습니다. `INSERT`, `UPDATE`, `DELETE`가 요청하는 테이블 잠금은 `ROW EXCLUSIVE`입니다. 아래 표는 다른 작업 없이 외래 키만 추가하고 검증할 때 이 잠금과 충돌하는지 보여 줍니다.

| 단계 | 주문 테이블 | 상품 테이블 | 다른 트랜잭션의 `ROW EXCLUSIVE`와 충돌 |
| --- | --- | --- | --- |
| 외래 키 추가 (`NOT VALID` 유무와 무관) | `SHARE ROW EXCLUSIVE` | `SHARE ROW EXCLUSIVE` | 양쪽 모두 충돌 |
| 추가를 커밋한 뒤 별도로 검증 | `SHARE UPDATE EXCLUSIVE` | `ROW SHARE` | 양쪽 모두 충돌하지 않음 |

첫 줄의 충돌은 순서를 바꿔도 마찬가지입니다. 컵 주문을 먼저 넣고 아직 커밋하지 않았다면 외래 키를 추가하는 쪽이 기다립니다. `NOT VALID`를 붙여도 이 대기는 생길 수 있습니다.

외래 키를 추가하려고 잠금을 기다리는 동안에는 뒤이어 들어온 주문의 `INSERT`도 기다립니다. PostgreSQL이 [이미 기다리는 잠금 요청과 충돌하는 새 요청도 그 뒤에 줄을 세우기](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/storage/lmgr/lock.c#L1129-L1138) 때문입니다. 그래서 외래 키를 추가하기 전에 [`SET lock_timeout`](https://www.postgresql.org/docs/19/runtime-config-client.html#GUC-LOCK-TIMEOUT)으로 대기 시간을 `'3s'`처럼 짧게 정하고, 시간 초과로 실패하면 잠시 뒤 다시 시도합니다.

대신 잠금을 얻고 나면 지난 주문을 읽지 않고 바로 커밋할 수 있습니다.

## 어떤 제약 조건에 쓸 수 있을까

[PostgreSQL 17](https://www.postgresql.org/docs/17/sql-altertable.html)에서 `NOT VALID`를 붙여 추가할 수 있는 제약은 외래 키와 `CHECK`입니다. `CHECK`는 한 행의 값이 조건에 맞는지 검사합니다. 예를 들어 주문 수량이 양수여야 한다는 규칙을 걸 때 씁니다.

주문을 월별로 나눠 저장한다면 각 달의 데이터를 담는 테이블이 파티션입니다. 17에서는 이들을 묶는 상위 테이블에 외래 키를 추가할 때 `NOT VALID`를 쓸 수 없습니다.

[PostgreSQL 18부터](https://www.postgresql.org/docs/18/release-18.html)는 상위 테이블의 외래 키에도 `NOT VALID`를 쓸 수 있습니다. 같은 버전부터 `NOT NULL` 제약도 검증을 미룰 수 있습니다. 19에서도 중복을 막는 `UNIQUE`나 기본 키인 `PRIMARY KEY`에는 `NOT VALID`를 붙일 수 없습니다.

## 빠진 상품을 복구하고 다시 검증합니다

앞서 열어 둔 `psql`에서 지난 주문까지 검사합니다.

```sql
ALTER TABLE orders VALIDATE CONSTRAINT order_product;
```

[PostgreSQL의 검증 실패 시험 결과](https://github.com/postgres/postgres/blob/REL_19_0/src/test/regress/expected/alter_table.out#L824-L833)를 보면 기존 행을 검증할 때도 오류 메시지에 `insert or update`가 나옵니다. 앞서 본 것처럼 `DETAIL`에는 상품 목록에 없는 코드 `pen`이 표시됩니다. 이번에는 지난 주문 A에서 이 코드가 나왔습니다.

PostgreSQL은 제약 조건을 [`pg_constraint`](https://www.postgresql.org/docs/19/catalog-pg-constraint.html)에 기록합니다. 검증을 마쳤는지 알려 주는 열이 `convalidated`입니다. 다른 테이블에도 같은 이름의 제약이 있을 수 있어 `'orders'::regclass`로 주문 테이블을 지정합니다.

같은 `psql`에서 검증 상태와 저장된 주문을 차례로 조회합니다.

```sql
SELECT convalidated FROM pg_constraint
WHERE conrelid = 'orders'::regclass AND conname = 'order_product';

SELECT id, code FROM orders ORDER BY id;
```

공식 문서의 [참과 거짓 표기](https://www.postgresql.org/docs/19/datatype-boolean.html)와 `psql`의 CSV 형식을 따른 예시입니다.

```csv
convalidated
f
id,code
A,pen
```

`f`는 아직 검증을 마치지 못했다는 뜻입니다. 주문에는 A만 남았습니다. 이제 주문서에 코드를 잘못 적었는지, 상품 목록에서 펜이 빠졌는지 확인해야 합니다.

상품 대장을 확인해 보니 `pen`이 맞고 목록을 옮길 때 펜이 빠졌다고 가정합니다. 같은 `psql`에서 상품을 복구하고 주문 B를 다시 넣습니다. 상품을 복구해도 `convalidated`는 아직 `f`입니다. 앞에서 추가한 외래 키를 다시 검증합니다.

```sql
INSERT INTO products VALUES ('pen');
INSERT INTO orders VALUES ('B', 'pen');
ALTER TABLE orders VALIDATE CONSTRAINT order_product;
```

같은 `psql`에서 앞의 두 조회를 다시 실행합니다.

```sql
SELECT convalidated FROM pg_constraint
WHERE conrelid = 'orders'::regclass AND conname = 'order_product';

SELECT id, code FROM orders ORDER BY id;
```

```csv
convalidated
t
id,code
A,pen
B,pen
```

주문 A는 그대로 있고 B가 새로 들어왔습니다. 상품을 복구한 뒤 검증까지 성공해서 `convalidated`가 `f`에서 `t`로 바뀌었습니다.

실습을 마치면 `\q`로 `psql`을 끝내고, 내 PC의 터미널에서 실습용 데이터베이스를 지웁니다.

```bash
dropdb -h localhost fk_lab
```
