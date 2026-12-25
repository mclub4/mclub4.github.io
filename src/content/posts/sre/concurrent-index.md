---
title: "인덱스를 하나 추가했는데 왜 주문 저장이 멈출까"
description: "PostgreSQL에서 인덱스를 만들 때 주문 저장이 밀리는 이유와 생성을 취소한 뒤에도 인덱스가 남는 이유를 확인합니다."
category: sre
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PostgreSQL에서 일반 `CREATE INDEX`가 주문표에 `SHARE` 잠금을 걸면 다른 세션은 잠금이 풀려야 주문을 저장할 수 있습니다."
  - "`CREATE INDEX CONCURRENTLY`는 주문 저장과 충돌하지 않는 잠금을 쓰는 대신 표를 두 번 훑고 기존 트랜잭션을 기다립니다."
  - "두 번째 스캔 뒤 예전 스냅샷을 기다리다 생성을 취소하면 새 주문을 기록하면서도 조회에는 쓸 수 없는 `INVALID` 인덱스가 남습니다."
tags: [PostgreSQL, CREATE INDEX, CONCURRENTLY, 테이블 잠금, INVALID, pg_index]
needs: [index-prefix, pg-snapshot]
next: [constraint-validate]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 쓰기를 허용하면서 인덱스 만들기와 실패 후 복구", u: "https://www.postgresql.org/docs/19/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY" }
  - { t: "PostgreSQL 19 매뉴얼, 테이블 잠금의 종류와 충돌 조건", u: "https://www.postgresql.org/docs/19/explicit-locking.html" }
  - { t: "PostgreSQL 19 매뉴얼, pg_index의 indisready와 indisvalid", u: "https://www.postgresql.org/docs/19/catalog-pg-index.html" }
  - { t: "PostgreSQL 19 소스, validate_index가 빠진 행을 찾는 방법", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/backend/catalog/index.c#L3408-L3464" }
  - { t: "PostgreSQL 19 소스, CONCURRENTLY가 인덱스 상태를 바꾸는 순서", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/backend/commands/indexcmds.c#L1737-L1836" }
---

쇼핑몰 관리 화면에서 배송을 기다리는 주문만 골라 보려면 한참 걸립니다. 이 목록을 빨리 띄우려고 주문 상태를 담은 열에 [인덱스](/posts/index-prefix/)를 만듭니다. 그런데 그동안 손님이 주문 버튼을 눌러도 완료 화면으로 넘어가지 않습니다. 기존 주문 내역은 여전히 잘 열립니다.

## 주문 저장은 어디서 기다릴까

내 PC에서 기본 설정으로 실행 중인 PostgreSQL 19 실습용 서버를 씁니다. `CREATE INDEX`에 `CONCURRENTLY`를 붙일 때와 붙이지 않을 때를 비교합니다. [PostgreSQL 19 매뉴얼](https://www.postgresql.org/docs/19/explicit-locking.html)에 각 명령이 주문표에 어떤 잠금을 거는지 나옵니다.

지금 쓰는 계정으로 서버에 접속해 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 [`createdb`](https://www.postgresql.org/docs/19/app-createdb.html)로 빈 데이터베이스를 만듭니다. 만들지 못하면 여기서 멈춥니다.

```bash
createdb -h localhost index_lab
```

SQL을 실행할 도구는 [`psql`](https://www.postgresql.org/docs/19/app-psql.html)입니다. `-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. `--csv`는 열 사이에 쉼표를 찍습니다. 내 PC에서 터미널 창을 세 개 열고 각 창에서 같은 계정으로 접속합니다.

```bash
psql -h localhost -X -q --csv -d index_lab
```

각 창에서 맺은 연결을 세션이라고 합니다. A는 인덱스를 만들고 B는 주문을 저장합니다. C는 주문을 조회하고 잠금을 확인합니다.

여러 명령을 한꺼번에 확정하거나 취소할 수 있게 묶은 단위를 트랜잭션이라고 합니다. A 창에서 상품명(`item`)과 주문 상태(`status`)를 담을 표를 만듭니다. 빈 표에서도 잠금을 볼 수 있게 `BEGIN`으로 시작한 트랜잭션은 열어 둡니다.

```sql
CREATE TABLE orders (item text, status text);
BEGIN;
CREATE INDEX orders_status_idx ON orders (status);
```

A에 다음 명령을 입력할 수 있게 되면 B 창에서 결제를 마친 연필 주문을 넣습니다. B는 응답이 올 때까지 그대로 둡니다.

```sql
INSERT INTO orders VALUES ('pencil', 'paid');
```

한 작업이 잠금을 얻으면 그와 충돌하는 작업은 잠금이 풀릴 때까지 기다립니다. `'orders'::regclass`는 표 이름을 PostgreSQL이 쓰는 식별 번호로 바꿉니다. C 창에서 [`pg_locks`](https://www.postgresql.org/docs/19/view-pg-locks.html)를 조회해 A와 B가 주문표에 요청한 잠금을 봅니다.

```sql
SELECT mode, granted
FROM pg_locks
WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND locktype = 'relation' AND relation = 'orders'::regclass
  AND mode IN ('ShareLock', 'ShareUpdateExclusiveLock', 'RowExclusiveLock')
ORDER BY mode COLLATE "C";
```

이 글의 출력은 모두 PostgreSQL 19 공식 문서의 규칙과 `psql`의 CSV 형식에 맞춰 적은 예시입니다. C 창에 나오는 결과입니다.

```csv
mode,granted
RowExclusiveLock,f
ShareLock,t
```

`granted`가 `t`면 잠금을 얻었고 `f`면 기다리는 중입니다. A는 인덱스를 만들려고 `SHARE` 잠금(`ShareLock`)을 얻었습니다. B의 `INSERT`는 `ROW EXCLUSIVE` 잠금(`RowExclusiveLock`)을 기다립니다.

이름에 `Row`가 들어가도 여기서는 **표 전체에 거는 잠금**입니다. 두 잠금은 서로 충돌합니다. 아직 주문이 한 건도 없는 표에 첫 주문을 넣을 때도 B가 기다리는 이유입니다. 일반 조회에 필요한 `ACCESS SHARE`는 A의 잠금과 충돌하지 않습니다.

## 트랜잭션을 열어 두면 잠금이 남습니다

일반 `CREATE INDEX`는 쓰기를 막고 표를 한 번 훑습니다. 이렇게 표에서 행을 차례로 읽는 작업을 스캔이라고 합니다. 표가 크면 스캔이 길어져 그만큼 주문이 밀릴 수 있습니다.

지금은 빈 표라서 스캔은 이미 끝났습니다. 그런데 A가 얻은 잠금은 **트랜잭션이 끝날 때까지** 남습니다. 인덱스를 만든 뒤 같은 트랜잭션에서 다른 작업을 계속하면 주문도 그만큼 더 기다립니다.

A 창에서 인덱스를 만든 트랜잭션을 되돌립니다. 주문표는 `BEGIN` 전에 만들었으니 남습니다.

```sql
ROLLBACK;
```

이제 B의 `INSERT`가 끝납니다. B에서는 `BEGIN`을 쓰지 않아 명령이 성공하면 [자동으로 커밋](https://www.postgresql.org/docs/19/sql-begin.html)됩니다. 커밋은 변경을 확정하는 일입니다.

한 시점에 조회할 수 있는 데이터의 상태를 스냅샷이라고 합니다. C 창에서 [첫 조회 때의 스냅샷을 유지하는](/posts/pg-snapshot/) Repeatable Read로 트랜잭션을 시작합니다. 결제를 마치고 배송을 기다리는 주문(`paid`)을 찾습니다.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT item FROM orders WHERE status = 'paid';
```

[조회 규칙](https://www.postgresql.org/docs/19/transaction-iso.html)에 따라 C 창에 다음과 같이 나옵니다.

```csv
item
pencil
```

C는 이대로 두고 B 창에서 연필 주문을 배송 중으로 바꿉니다.

```sql
UPDATE orders SET status = 'shipped' WHERE item = 'pencil';
```

## 이번에는 인덱스를 만드는 쪽이 기다립니다

아직 주문을 받지 않는 새 표라면 한 번만 훑는 일반 방식이 유리합니다. 주문을 계속 받아야 할 때는 `CONCURRENTLY`를 붙입니다. 이 명령은 `BEGIN`과 `COMMIT` 사이에서 실행할 수 없습니다. 여기서부터 세 창을 오가는 순서는 아래 그림과 같습니다.

```seq
title: 세 창에서 실행하는 순서
desc: 위에서 아래로 차례대로 실행합니다. C는 연필 주문을 조회한 트랜잭션을 열어 둔 상태입니다.
actors: [A 인덱스, B 주문, C 조회]
msgs:
  - { note: CREATE INDEX CONCURRENTLY, at: A 인덱스, tone: orange }
  - { note: 진행 단계 조회, at: B 주문 }
  - { note: BEGIN 뒤 공책 주문 INSERT, at: B 주문 }
  - { note: pg_locks 조회, at: C 조회 }
  - { note: COMMIT, at: B 주문, tone: green }
  - { note: Ctrl+C로 취소, at: A 인덱스, tone: red }
  - { note: COMMIT, at: C 조회 }
  - { note: pg_index 조회, at: B 주문 }
```

A 창에서 다음 한 문장만 실행합니다.

```sql
CREATE INDEX CONCURRENTLY orders_status_idx ON orders (status);
```

A에 응답이 오지 않는 동안 B 창에서 인덱스 생성 작업이 어느 단계에 있는지 봅니다.

```sql
SELECT phase FROM pg_stat_progress_create_index
WHERE datname = current_database() AND relid = 'orders'::regclass;
```

`waiting for old snapshots`가 나올 때까지 B에서 같은 조회를 반복합니다. 단계 이름은 [공식 문서](https://www.postgresql.org/docs/19/progress-reporting.html#CREATE-INDEX-PROGRESS-REPORTING)에 있습니다.

```csv
phase
waiting for old snapshots
```

A는 C가 예전 스냅샷을 다 쓸 때까지 기다립니다. 이때 B 창에서 공책 주문을 넣습니다. 이번에는 C에서 잠금을 볼 수 있도록 B가 커밋을 잠시 미룹니다.

```sql
BEGIN;
INSERT INTO orders VALUES ('notebook', 'paid');
```

B에 다음 명령을 입력할 수 있게 되면 C 창에서 처음과 같은 조회를 합니다.

```sql
SELECT mode, granted
FROM pg_locks
WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND locktype = 'relation' AND relation = 'orders'::regclass
  AND mode IN ('ShareLock', 'ShareUpdateExclusiveLock', 'RowExclusiveLock')
ORDER BY mode COLLATE "C";
```

```csv
mode,granted
RowExclusiveLock,t
ShareUpdateExclusiveLock,t
```

`RowExclusiveLock` 옆이 `f`에서 `t`로 바뀌었습니다. 이번에 A가 얻은 잠금은 `SHARE UPDATE EXCLUSIVE`입니다. B의 `ROW EXCLUSIVE`와 충돌하지 않습니다. A가 아직 기다리는 동안 B 창에서 공책 주문을 확정합니다.

```sql
COMMIT;
```

## 표를 두 번 훑고도 왜 기다릴까

공책 주문은 A가 이미 표를 두 번 다 읽은 뒤에 넣었습니다. 이번에는 공책 주문이 첫 스캔 도중에 들어왔다고 가정해 봅니다.

PostgreSQL은 첫 스캔 전에 새 인덱스를 등록합니다. 그 전에 주문표를 바꾸기 시작한 트랜잭션은 새 인덱스를 모른 채 작업을 계속할 수 있습니다. 그래서 이들이 끝나기를 기다린 뒤 첫 스캔으로 인덱스를 채웁니다.

```seq
title: CONCURRENTLY로 첫 스캔을 하는 도중 주문이 들어오면
actors: [인덱스 생성, 주문표, 주문 저장]
msgs:
  - { from: 인덱스 생성, to: 주문표, t: 첫 스캔 시작 }
  - { from: 주문 저장, to: 주문표, t: 공책 주문 추가, tone: blue }
  - { note: 아직 커밋 전, at: 주문 저장 }
  - { note: 첫 스캔 끝, at: 인덱스 생성 }
  - { note: 주문 확정 대기, at: 인덱스 생성, tone: orange }
  - { from: 주문 저장, to: 주문표, t: 커밋, tone: green }
  - { from: 인덱스 생성, to: 주문표, t: 두 번째 스캔 }
  - { from: 주문표, to: 인덱스 생성, t: 공책 주문 발견, tone: green }
foot: 첫 스캔을 시작할 때의 스냅샷에는 공책 주문이 없습니다.
```

첫 스캔을 마친 뒤부터는 새 주문을 넣으면 인덱스에도 기록합니다. 그림 속 공책 주문은 그 전에 표에만 들어갔습니다. 첫 스캔이 끝난 시점에는 아직 커밋 전이라 바로 다시 읽어도 보이지 않습니다.

그래서 두 번째 스캔 전에도 주문표를 바꾸던 트랜잭션들이 끝나기를 기다립니다. 그 뒤 새 스냅샷으로 표를 다시 읽으면서 인덱스에서 빠진 공책 주문을 찾아 넣습니다.

실습에서 C가 읽은 연필 주문으로 돌아가 봅니다. 연필은 첫 스캔 전에 이미 배송 중으로 바뀌었습니다. 새 인덱스에는 연필 주문이 `shipped`로 들어갑니다. 그런데 C에서는 여전히 `paid`로 보여야 합니다. C가 새 인덱스에서 `paid`를 찾으면 연필을 놓칩니다.

그래서 두 번째 스캔이 끝나도 그보다 앞선 스냅샷을 쓰는 트랜잭션을 기다립니다. C처럼 조회만 하는 세션도 인덱스 완성을 늦출 수 있습니다.

## 생성을 취소했는데 인덱스가 남습니다

지금 C에서 커밋하면 A가 작업을 마칠 수 있습니다. 이번에는 실패 후 상태를 보려고 C를 그대로 두고 **실습용 A 창에서만** `Ctrl+C`를 눌러 생성을 취소합니다. A 창에 취소 메시지가 나온 것을 확인한 뒤, C 창에서 다음을 실행해 조회를 끝냅니다.

```sql
COMMIT;
```

일반 방식에서는 A가 트랜잭션을 되돌리자 인덱스도 사라졌습니다. `CONCURRENTLY`는 인덱스 등록과 두 번의 스캔을 각각 별도 트랜잭션에서 확정합니다. 마지막 대기를 취소해도 앞에서 확정한 내용은 남습니다.

B 창에서 인덱스 상태를 기록하는 [`pg_index`](https://www.postgresql.org/docs/19/catalog-pg-index.html)를 조회합니다.

```sql
SELECT indisready, indisvalid FROM pg_index
WHERE indexrelid = 'orders_status_idx'::regclass;
```

값의 근거는 [PostgreSQL 소스의 인덱스 상태 변경 순서](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/commands/indexcmds.c#L1737-L1836)입니다.

```csv
indisready,indisvalid
t,f
```

`indisready`가 `t`라서 새 주문을 넣으면 이 인덱스에도 기록합니다. 그런데 `indisvalid`가 `f`라서 조회에는 쓰지 못합니다. `psql`에서 표의 구조를 볼 때 `INVALID`라고 표시하는 상태입니다.

첫 스캔 도중에 실패했다면 `indisready`도 `f`입니다. 이 경우 새 주문을 넣을 때 이 인덱스를 건너뜁니다.

> [!WARNING]
> 만드는 도중에도 `indisvalid`는 `f`입니다. 생성 작업이 끝났는지 먼저 확인합니다. 같은 이름으로 `IF NOT EXISTS`를 붙여 다시 실행해도 기존 인덱스를 고쳐 주지 않습니다.

여기서는 A의 작업이 취소됐고 C의 조회도 끝났습니다. A 창에서 방금 확인한 실습용 인덱스만 [삭제](https://www.postgresql.org/docs/19/sql-dropindex.html)하고 다시 만듭니다. 두 문장은 각각 따로 실행합니다.

```sql
DROP INDEX CONCURRENTLY orders_status_idx;
CREATE INDEX CONCURRENTLY orders_status_idx ON orders (status);
```

[공식 문서](https://www.postgresql.org/docs/19/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY)는 지우지 않고 `REINDEX INDEX CONCURRENTLY orders_status_idx;`로 다시 빌드하는 방법도 적어 둡니다. 둘 중 하나만 씁니다.

A가 작업을 마치면 B 창에서 같은 두 열을 다시 확인합니다.

```sql
SELECT indisready, indisvalid FROM pg_index
WHERE indexrelid = 'orders_status_idx'::regclass;
```

```csv
indisready,indisvalid
t,t
```

오른쪽 `indisvalid`도 `t`로 바뀌었습니다. 이제 PostgreSQL은 주문을 조회할 때 이 인덱스를 쓸 수 있습니다.

실습을 마치면 세 창에서 `\q`로 `psql`을 끝내고, 내 PC의 터미널에서 실습용 데이터베이스를 지웁니다.

```bash
dropdb -h localhost index_lab
```
