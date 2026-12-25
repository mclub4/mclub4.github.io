---
title: "주문 번호가 21억을 넘으면 INSERT가 왜 멈출까"
description: "PostgreSQL에서 SERIAL로 만든 주문 번호가 2,147,483,647에 닿으면 새 주문이 모두 실패하는 이유를 보고, 남은 번호를 재고, 쓰기를 멈추지 않고 BIGINT로 옮깁니다."
category: data
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "PostgreSQL의 `serial`은 4바이트 `integer` 칸과 `integer` 시퀀스를 만듭니다. 시퀀스가 2,147,483,647을 내준 뒤에는 기본값으로 번호를 받는 INSERT는 하나도 저장되지 않습니다."
  - "`pg_sequences`의 `last_value`를 2,147,483,647로 나눠 쓴 비율을 재고, 하루에 쓰는 양으로 남은 날수를 계산해 알림을 겁니다."
  - "새 `bigint` 칸을 더해 값을 채우고 인덱스를 `CONCURRENTLY`로 만든 뒤, 짧은 트랜잭션에서 이름을 바꿉니다. 그 전까지는 새 칸을 지우면 되돌아갑니다."
tags: [PostgreSQL, SERIAL, BIGINT, 시퀀스, 기본 키, 정수 오버플로]
needs: [btree-index, concurrent-index, constraint-validate]
next: [pg-xid-wraparound, write-skew]
sources:
  - { t: "Crunchy Data, Postgres Serials Should be BIGINT (and How to Migrate) (2026-01-20)", u: "https://www.crunchydata.com/blog/postgres-serials-should-be-bigint-and-how-to-migrate" }
  - { t: "PostgreSQL 19 매뉴얼, 정수 형식과 serial", u: "https://www.postgresql.org/docs/19/datatype-numeric.html" }
  - { t: "PostgreSQL 19 매뉴얼, ALTER SEQUENCE의 AS", u: "https://www.postgresql.org/docs/19/sql-altersequence.html" }
  - { t: "PostgreSQL 19 매뉴얼, ALTER TABLE의 잠금과 테이블 다시 쓰기", u: "https://www.postgresql.org/docs/19/sql-altertable.html" }
  - { t: "PostgreSQL 19 매뉴얼, 행의 구조와 정렬", u: "https://www.postgresql.org/docs/19/storage-page-layout.html" }
---

쇼핑몰에서 어느 날 새벽부터 주문 저장이 모두 실패합니다. 마지막으로 저장된 주문 번호는 2,147,483,647입니다.

Crunchy Data의 블로그도 이 문제로 번호 칸을 처음부터 `bigint`로 만들라고 권합니다. 이 글을 읽으면 번호가 얼마나 남았는지 재고, 주문을 받으면서 칸을 바꿀 수 있습니다.

## 마지막 번호 다음에서 멈춥니다

내 PC에서 기본 설정으로 실행 중인 PostgreSQL 19 실습 서버를 씁니다. 지금 계정으로 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 빈 데이터베이스를 만들고, 성공했을 때만 `psql`로 접속합니다.

```bash
createdb -h localhost serial_lab && psql -h localhost -X -q --csv -d serial_lab
```

`-X`는 시작 설정 파일을 건너뛰고, `-q`는 안내 문구를 숨기고, `--csv`는 열을 쉼표로 나눕니다. 아래 SQL은 모두 이 `psql`에서 실행합니다. 출력은 PostgreSQL 19 매뉴얼의 규칙에 맞춰 적은 예시입니다.

번호를 하나씩 늘려 나눠 주는 객체가 시퀀스(sequence)입니다. [`serial`](https://www.postgresql.org/docs/19/datatype-numeric.html#DATATYPE-SERIAL)로 칸을 만들면 `integer` 칸과 `integer` 시퀀스가 함께 생깁니다. INSERT에 번호를 적지 않으면 칸의 기본값인 `nextval`이 다음 번호를 넣습니다. 실습에서는 `setval`로 시퀀스를 끝 가까이 옮깁니다.

```sql
CREATE TABLE orders (id serial PRIMARY KEY, item text);
SELECT setval('orders_id_seq', 2147483646);
INSERT INTO orders (item) VALUES ('pen') RETURNING id;
INSERT INTO orders (item) VALUES ('cup') RETURNING id;
```

`PRIMARY KEY`는 행마다 다른 값을 갖는 기본 키입니다. 펜 주문은 2147483647번을 받습니다. 컵 주문은 [PostgreSQL 19 소스](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/commands/sequence.c#L758-L763)에 있는 아래 오류로 실패합니다.

```text
ERROR:  nextval: reached maximum value of sequence "orders_id_seq" (2147483647)
```

`integer`는 4바이트, 즉 32비트입니다. 맨 앞 1비트가 부호에 쓰이므로 가장 큰 값은 2의 31제곱 빼기 1인 2,147,483,647입니다. 8바이트인 `bigint`는 9,223,372,036,854,775,807까지 씁니다.

실패하거나 롤백(취소)한 INSERT도 [번호를 써 버리므로](https://www.postgresql.org/docs/19/datatype-numeric.html#DATATYPE-SERIAL) 번호는 행 수보다 빨리 줄어듭니다.

## 남은 번호를 재 봅니다

[`pg_sequences`](https://www.postgresql.org/docs/19/view-pg-sequences.html)의 `last_value`는 시퀀스가 마지막으로 기록한 번호입니다. 같은 `psql`에서 `integer` 칸에 딸린 시퀀스만 골라 쓴 비율을 봅니다. `pg_get_serial_sequence`가 칸에 딸린 시퀀스 이름을 찾습니다.

```sql
SELECT s.sequencename, s.last_value,
       round(100.0 * s.last_value / 2147483647, 1) AS used_pct
FROM pg_sequences s
JOIN information_schema.columns c
  ON pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name)
     = format('%I.%I', s.schemaname, s.sequencename)
WHERE c.data_type = 'integer'
ORDER BY used_pct DESC NULLS LAST;
```

```csv
sequencename,last_value,used_pct
orders_id_seq,2147483647,100.0
```

한 번도 쓰지 않았거나 읽을 권한이 없는 시퀀스는 `last_value`가 비어 있습니다. 하루 간격으로 두 번 조회한 `last_value`의 차이가 하루 사용량입니다. 70%를 썼다면 약 6억 4천만 개가 남아, 하루 100만 개씩이면 644일을 버팁니다. 테이블을 옮기는 데 걸릴 기간보다 넉넉히 남았을 때 알림이 오게 합니다.

## BIGINT로 바꿔도 행이 커지지 않을 수 있습니다

PostgreSQL이 값을 정해진 바이트 경계에 맞춰 놓는 것을 정렬(alignment)이라고 합니다. `integer`는 4바이트, `bigint`와 `timestamptz`는 8바이트 경계에 놓입니다. 행 머리는 23바이트이고 흔한 64비트 서버에서 24바이트로 맞춰집니다.

```bits
title: 행 머리 24바이트 뒤의 16바이트
desc: 번호 칸 다음에 주문 시각(timestamptz)이 있는 행입니다.
rows:
  - label: integer 번호
    cells: [i, i, i, i, "-", "-", "-", "-", t, t, t, t, t, t, t, t]
    groups:
      - { n: 4, t: 번호 4바이트, tone: blue }
      - { n: 4, t: 빈칸, tone: red }
      - { n: 8, t: 주문 시각, tone: gray }
  - label: bigint 번호
    cells: [b, b, b, b, b, b, b, b, t, t, t, t, t, t, t, t]
    groups:
      - { n: 8, t: 번호 8바이트, tone: green }
      - { n: 8, t: 주문 시각, tone: gray }
foot: 둘 다 행 하나가 40바이트입니다.
```

빈칸이 있던 자리를 번호가 채우므로 크기가 같습니다. 번호와 수량, 두 `integer` 칸뿐인 32바이트 행은 다릅니다. 번호를 바꾸면 36바이트가 되고, 페이지에는 [8바이트 단위로 올려](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/storage/page/bufpage.c#L317) 40바이트로 들어갑니다. 10억 행이면 8GB가 늘어납니다.

이 계산은 칸을 처음부터 `bigint`로 만든 경우입니다. 아래처럼 새 칸을 더해 옮기면 새 칸은 행의 끝에 붙습니다. 옛 칸을 지워도 이미 있는 행에서는 그 자리가 [바로 줄지 않으므로](https://www.postgresql.org/docs/19/sql-altertable.html#SQL-ALTERTABLE-NOTES) 옮긴 직후에는 행이 커집니다.

## 주문을 받으면서 칸을 바꿉니다

`ALTER COLUMN id TYPE bigint`는 테이블과 [인덱스](/posts/btree-index/)를 [통째로 다시 씁니다](https://www.postgresql.org/docs/19/sql-altertable.html#SQL-ALTERTABLE-NOTES). 그동안 `ACCESS EXCLUSIVE` 잠금이 걸려 읽기와 쓰기가 모두 기다립니다. 그래서 새 칸에 값을 미리 채우고 마지막에 이름만 바꿉니다.

```flow
title: 테이블을 다시 쓰지 않고 잠금은 짧게만 겁니다
steps:
  - 새 칸 추가 | 다시 쓰기 없이 빈 bigint 칸
  - 값 채우기 | 트리거로 새 행, UPDATE로 옛 행
  - 인덱스와 제약 | CONCURRENTLY, NOT VALID 뒤 VALIDATE
  - t: 이름 바꾸기
    d: 짧은 트랜잭션 하나
    tone: orange
```

같은 `psql`에서 준비 단계를 실행합니다. 트리거는 행을 넣거나 바꿀 때마다 자동으로 실행되는 함수입니다. 여기서는 새 행의 번호를 `id_new`에도 복사합니다. `CHECK`는 행의 값이 조건에 맞는지 검사하는 제약입니다. 칸 추가와 `NOT VALID` 제약 추가는 `ACCESS EXCLUSIVE`, 트리거 만들기는 [`SHARE ROW EXCLUSIVE`](https://www.postgresql.org/docs/19/explicit-locking.html#LOCKING-TABLES) 잠금을 잠깐 잡고, 그동안 쓰기가 기다립니다. 그래서 [`lock_timeout`](https://www.postgresql.org/docs/19/runtime-config-client.html#GUC-LOCK-TIMEOUT)을 먼저 정해 잠금을 오래 기다리지 않게 합니다.

행이 많으면 `UPDATE`에 `AND id BETWEEN 1 AND 100000` 같은 구간을 붙여 나눠 실행합니다. 그 사이에 [VACUUM](/posts/pg-vacuum/)이 `UPDATE`가 남긴 옛 행을 정리하게 둡니다.

```sql
SET lock_timeout = '3s';
ALTER TABLE orders ADD COLUMN id_new bigint;
CREATE FUNCTION orders_copy_id() RETURNS trigger LANGUAGE plpgsql
  AS $$ BEGIN NEW.id_new := NEW.id; RETURN NEW; END $$;
CREATE TRIGGER orders_copy_id BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_copy_id();
UPDATE orders SET id_new = id WHERE id_new IS NULL;
CREATE UNIQUE INDEX CONCURRENTLY orders_id_new_key ON orders (id_new);
ALTER TABLE orders ADD CONSTRAINT id_new_not_null CHECK (id_new IS NOT NULL) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT id_new_not_null;
```

`CONCURRENTLY`는 쓰기를 막지 않고 [인덱스를 만들고](/posts/concurrent-index/), `NOT VALID`는 [이미 있는 행의 검사를 뒤로 미룹니다](/posts/constraint-validate/). 검증한 `CHECK`가 있으면 기본 키를 붙일 때 테이블을 다시 훑지 않습니다. 이 단계까지는 트리거, 함수, 인덱스, `id_new`를 지우면 처음 상태로 돌아갑니다.

이제 트랜잭션 하나에서 이름을 바꿉니다. 트랜잭션은 여러 명령을 한꺼번에 확정하거나 취소하는 단위입니다. 옛 칸의 기본값을 떼지 않으면 INSERT마다 번호를 두 번 받습니다. 옛 칸에는 이제 값이 들어가지 않으니 `NOT NULL`도 뗍니다. 시퀀스의 주인을 새 칸으로 옮겨야 옛 칸을 지울 때 시퀀스가 함께 지워지지 않습니다.

`LOCK TABLE`로 테이블 잠금부터 잡습니다. `ALTER SEQUENCE`는 [시퀀스를 잠가](https://www.postgresql.org/docs/19/sql-altersequence.html) 다른 접속의 `nextval`을 막습니다. 이것을 먼저 하면 테이블을 잡은 채 `nextval`을 기다리는 INSERT와 서로 기다리다가 교착 상태(deadlock) 오류가 날 수 있습니다. 잠금을 3초 안에 못 잡아 오류가 나면 `ROLLBACK;` 뒤 다시 시도합니다.

```sql
SET lock_timeout = '3s';
BEGIN;
LOCK TABLE orders IN ACCESS EXCLUSIVE MODE;
ALTER SEQUENCE orders_id_seq AS bigint;
ALTER TABLE orders DROP CONSTRAINT orders_pkey;
ALTER TABLE orders ALTER COLUMN id DROP DEFAULT, ALTER COLUMN id DROP NOT NULL;
ALTER TABLE orders RENAME COLUMN id TO id_old;
ALTER TABLE orders RENAME COLUMN id_new TO id;
ALTER TABLE orders ALTER COLUMN id SET DEFAULT nextval('orders_id_seq'),
  ALTER COLUMN id SET NOT NULL;
ALTER TABLE orders ADD CONSTRAINT orders_pkey PRIMARY KEY USING INDEX orders_id_new_key;
ALTER SEQUENCE orders_id_seq OWNED BY orders.id;
DROP TRIGGER orders_copy_id ON orders;
COMMIT;
```

[`AS bigint`](https://www.postgresql.org/docs/19/sql-altersequence.html)는 최댓값이 옛 형식의 끝(2,147,483,647)이던 시퀀스의 최댓값을 `bigint`의 끝으로 늘립니다.

이 순서는 운영 DB에 쓰기 전에 같은 구조의 시험 DB에서 먼저 실행해 봅니다. 트랜잭션 안에서 명령 하나가 실패하면 뒤 명령은 모두 거부되고, `COMMIT`을 입력해도 [`ROLLBACK`과 같게](https://www.postgresql.org/docs/19/sql-commit.html) 끝나 처음 상태로 돌아갑니다. `COMMIT`한 뒤에 되돌리려면 이름, 기본값, 기본 키를 같은 방법으로 옛 칸에 다시 옮겨야 합니다. 그 전에 새로 들어온 행의 `id_old`를 채워야 하고, 2,147,483,647을 넘은 번호는 옛 칸에 담을 수 없습니다.

같은 `psql`에서 컵 주문을 다시 넣고 시퀀스를 확인합니다.

```sql
INSERT INTO orders (item) VALUES ('cup') RETURNING id;
SELECT data_type, max_value FROM pg_sequences WHERE sequencename = 'orders_id_seq';
```

```csv
id
2147483648
data_type,max_value
bigint,9223372036854775807
```

컵 주문이 2147483648번으로 저장됐습니다. 앱이 `id_old`를 읽지 않는지 확인한 뒤 `id_old`, `id_new_not_null`, `orders_copy_id()`를 지웁니다.

> [!WARNING]
> `orders.id`를 외래 키로 가리키는 테이블이 있으면 `DROP CONSTRAINT orders_pkey`가 실패합니다. 그 테이블부터 `bigint` 칸을 만들고, 새 칸을 가리키는 외래 키를 `NOT VALID`로 걸어 검증합니다. 옛 칸을 가리키는 외래 키는 이름을 바꾸는 트랜잭션에서 `orders_pkey`보다 먼저 지웁니다.

실습을 마치면 `\q`로 `psql`을 끝내고 내 PC의 터미널에서 실습용 데이터베이스를 지웁니다.

```bash
dropdb -h localhost serial_lab
```
