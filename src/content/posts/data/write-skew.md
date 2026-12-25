---
title: "두 당직 의사가 동시에 빠지면 왜 아무도 안 남을까"
description: "PostgreSQL Repeatable Read에서 서로 다른 행을 고친 두 트랜잭션이 함께 커밋되는 과정을 보고, Serializable과 FOR UPDATE로 막아 봅니다."
category: data
level: 3
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "PostgreSQL의 Repeatable Read는 두 트랜잭션이 같은 행을 고칠 때만 충돌로 봅니다. 둘 다 당직자 2명을 읽고 각자 자기 행만 고치면 둘 다 커밋되어 당직자가 0명이 됩니다."
  - "당직표를 고치는 트랜잭션이 모두 Serializable이면 먼저 커밋한 쪽만 성공하고, 나중 쪽의 커밋은 SQLSTATE 40001로 거절됩니다. 거절된 요청은 조회부터 다시 실행합니다."
  - "Read Committed에서 SELECT ... FOR UPDATE로 당직자 행을 잠근 뒤 세어도 막을 수 있습니다. MySQL InnoDB의 Repeatable Read는 이름만 같고, Jepsen의 8.0.34 시험에서는 같은 행의 갱신이 사라지는 일까지 나왔습니다."
tags: [PostgreSQL, write skew, 격리 수준, Serializable, SELECT FOR UPDATE, MySQL]
needs: [pg-snapshot, stock-update]
next: [pg-deadlock, skip-locked]
sources:
  - { t: "PostgreSQL 19 매뉴얼, Repeatable Read와 Serializable의 동작과 오류 문구", u: "https://www.postgresql.org/docs/19/transaction-iso.html" }
  - { t: "PostgreSQL 19.0 격리 시험, 두 번 읽고 두 번 쓴 뒤 나중 커밋이 거절되는 결과", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/test/isolation/expected/classroom-scheduling.out#L97-L114" }
  - { t: "PostgreSQL 19 매뉴얼, Serializable로 규칙을 지키는 조건과 FOR UPDATE", u: "https://www.postgresql.org/docs/19/applevel-consistency.html" }
  - { t: "Jepsen, MySQL 8.0.34 분석(2023-12-19)", u: "https://jepsen.io/analyses/mysql-8.0.34" }
  - { t: "Marc Brooker, Snapshot Isolation vs Serializability", u: "https://brooker.co.za/blog/2024/12/17/occ-and-isolation.html" }
---

오늘 밤 병원 당직표에는 앨리스와 밥 두 사람이 올라 있습니다. 규칙은 당직 의사가 적어도 한 명은 남아야 한다는 것입니다. 당직 앱은 '빠지기'를 누르면 지금 당직자가 두 명 이상인지 세고, 그렇다면 누른 사람의 당직을 끕니다. 두 사람이 거의 같은 순간에 버튼을 눌렀고, 둘 다 '빠졌습니다' 화면을 봤습니다. 당직표에는 아무도 남지 않았습니다.

두 요청은 각자 트랜잭션 하나로 세고 고쳤습니다. PostgreSQL 세션 두 개로 이 장면을 만들고, 규칙을 지키는 격리 수준과 잠금을 확인해 봅니다.

## 두 세션이 모두 당직자 두 명을 봅니다

내 PC에서 실행 중인 PostgreSQL 19 실습 서버를 씁니다. 내 PC의 터미널에서 실습용 데이터베이스를 만듭니다. 같은 이름이 이미 있거나 생성에 실패하면 여기서 멈춥니다.

```bash
createdb -h localhost oncall_lab
```

내 PC에서 터미널 창을 두 개 열고 양쪽에서 접속합니다. `-X`는 시작 설정 파일을 건너뛰고, `--csv`는 조회 결과를 쉼표로 구분합니다.

```bash
psql -h localhost -X --csv -d oncall_lab
```

왼쪽 창은 앨리스의 요청을 처리하는 세션 A, 오른쪽 창은 밥의 요청을 처리하는 세션 B입니다. A에서 당직표를 만듭니다. `on_call`이 참이면 당직 중입니다.

```sql
CREATE TABLE doctors (name text PRIMARY KEY, on_call boolean NOT NULL);
INSERT INTO doctors VALUES ('alice', true), ('bob', true);
```

A와 B에서 각각 Repeatable Read 트랜잭션을 열고 당직자를 셉니다.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT count(*) AS on_call FROM doctors WHERE on_call;
```

두 창에 같은 결과가 나옵니다. PostgreSQL 공식 문서의 조회 규칙과 `psql`의 CSV 형식을 따른 예시입니다.

```csv
on_call
2
```

두 요청 모두 한 명이 더 있으니 빠져도 된다고 판단합니다. A에서 앨리스의 당직을 끕니다.

```sql
UPDATE doctors SET on_call = false WHERE name = 'alice';
```

A에 `UPDATE 1`이 나오면 B에서 밥의 당직을 끕니다.

```sql
UPDATE doctors SET on_call = false WHERE name = 'bob';
```

[재고를 두 번 뺀 글](/posts/stock-update/)에서는 두 번째 `UPDATE`가 같은 행의 잠금을 기다렸습니다. 이번에는 고치는 행이 달라서 B도 기다리지 않고 `UPDATE 1`을 받습니다. A와 B에서 차례로 `COMMIT`을 실행하면 둘 다 `COMMIT`으로 끝납니다.

트랜잭션을 마친 A에서 다시 셉니다. 새 조회는 두 커밋을 모두 봅니다. 공식 문서의 규칙과 `psql` 형식을 따른 출력입니다.

```csv
on_call
0
```

## 스냅샷 격리는 쓴 행끼리만 견줍니다

PostgreSQL 매뉴얼은 Repeatable Read를 스냅샷 격리(snapshot isolation)라는 방식으로 구현한다고 적습니다. 트랜잭션은 [첫 문장을 실행할 때 정한 스냅샷](/posts/pg-snapshot/)을 끝까지 읽습니다. 그사이 다른 트랜잭션이 고치고 커밋한 행을 내가 고치려 하면 `could not serialize access due to concurrent update` 오류로 멈춥니다.

A가 읽은 행은 alice와 bob이고 쓴 행은 alice입니다. B는 같은 두 행을 읽고 bob을 썼습니다. 쓴 행끼리는 겹치지 않으니 둘 다 통과합니다.

두 트랜잭션이 같은 데이터를 읽고 그 결과를 근거로 서로 다른 행을 고쳐 규칙이 깨지는 현상을 **write skew**라고 합니다. 두 요청을 하나씩 실행했다면 뒤의 요청은 당직자를 1명으로 세고 빠지지 않았습니다.

동시에 실행한 결과가 어떤 차례로 하나씩 실행한 결과와 같다는 성질을 직렬 가능성(serializability)이라고 합니다. [Marc Brooker의 글](https://brooker.co.za/blog/2024/12/17/occ-and-isolation.html)은 이것을 지키려면 쓴 행뿐 아니라 읽은 행까지 견줘야 한다고 설명합니다.

```compare
title: A가 먼저 커밋한 뒤 B가 커밋할 때
desc: 두 트랜잭션 모두 alice와 bob을 읽었습니다. A는 alice를, B는 bob을 고쳤습니다.
panels:
  - t: Repeatable Read
    sub: 쓴 행끼리 견줌
    tone: red
    steps:
      - A가 쓴 행 | alice
      - B가 쓴 행 | bob
      - { t: 겹치지 않음, d: B도 커밋, tone: red }
  - t: Serializable
    sub: 읽은 행까지 견줌
    tone: green
    steps:
      - B가 읽은 alice | A가 고친 행
      - A가 읽은 bob | B가 고친 행
      - { t: 서로 고치기 전 값을 읽음, d: B의 커밋을 거절, tone: green }
```

## Serializable에서는 나중 커밋이 거절됩니다

PostgreSQL의 Serializable은 Repeatable Read와 똑같이 읽으면서, 트랜잭션끼리 무엇을 읽고 썼는지 따로 기록합니다. 어떤 차례로도 나올 수 없는 결과가 생길 수 있으면 한쪽을 되돌립니다. 이 기록 때문에 기다리는 일은 생기지 않습니다.

A에서 두 사람을 당직으로 되돌립니다.

```sql
UPDATE doctors SET on_call = true;
```

이번에는 A와 B에서 아래 두 줄로 Serializable 트랜잭션을 엽니다. 그다음 앞의 두 `UPDATE`를 같은 순서로 실행합니다. 두 창 모두 당직자 2명을 보고, 각자 자기 행을 고쳐 `UPDATE 1`을 받습니다.

```sql
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT count(*) AS on_call FROM doctors WHERE on_call;
```

A에서 `COMMIT`을 실행하면 성공합니다. 이어서 B에서 `COMMIT`을 실행합니다. PostgreSQL 19.0 소스의 [격리 시험](https://github.com/postgres/postgres/blob/REL_19_0/src/test/isolation/expected/classroom-scheduling.out#L97-L114)은 두 세션이 읽기, 쓰기, 커밋을 이 순서로 하면 두 번째 `COMMIT`에서 아래 오류를 냅니다. `DETAIL`과 `HINT`는 [predicate.c](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/storage/lmgr/predicate.c#L4650-L4656)의 문구입니다. A가 커밋할 때 B를 실패할 트랜잭션으로 표시해 두고, B의 `COMMIT`이 그 표시를 보고 거절하는 경로입니다.

```text
ERROR:  could not serialize access due to read/write dependencies among transactions
DETAIL:  Reason code: Canceled on identification as a pivot, during commit attempt.
HINT:  The transaction might succeed if retried.
```

B에서 `\echo :SQLSTATE`를 실행하면 `40001`이 나옵니다. [PostgreSQL 매뉴얼](https://www.postgresql.org/docs/19/mvcc-serialization-failure-handling.html)은 직렬화 실패의 문구가 상황마다 달라도 이 코드는 늘 같다고 적습니다. 실패한 `COMMIT`은 트랜잭션을 되돌리고 끝냅니다.

앱은 이 코드를 받으면 오류가 난 문장만이 아니라 **트랜잭션 전체**를 처음부터 다시 실행합니다. B에서 같은 두 줄을 다시 실행하면 A의 커밋이 보입니다.

```csv
on_call
1
```

당직자가 1명이니 앱은 밥의 당직을 끄지 않습니다. B에서 `ROLLBACK`으로 트랜잭션을 끝냅니다.

이 보호는 당직표를 고치는 트랜잭션이 모두 Serializable일 때만 작동합니다. 앱의 다른 경로 하나가 Repeatable Read로 당직을 끄면 그 경로는 검사에서 빠집니다.

## FOR UPDATE로 당직자 행을 잠급니다

격리 수준을 바꾸지 않고 막을 수도 있습니다. A에서 두 사람을 다시 당직으로 되돌립니다.

```sql
UPDATE doctors SET on_call = true;
```

A에서 Read Committed 트랜잭션을 열고 당직자 행을 잠그며 읽습니다. 행 수는 앱이 셉니다. PostgreSQL은 `count(*)` 같은 집계와 `FOR UPDATE`를 함께 쓰지 못하게 합니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT name FROM doctors WHERE on_call FOR UPDATE;
```

A에는 alice와 bob 두 행이 나옵니다. B에서도 같은 두 줄을 실행합니다. A가 잠근 행이라 B에는 결과가 나오지 않습니다. 그동안 A에서 앨리스의 당직을 끄고 커밋합니다.

```sql
UPDATE doctors SET on_call = false WHERE name = 'alice';
COMMIT;
```

이제 B의 조회가 끝납니다. Read Committed에서 기다리던 `FOR UPDATE`는 상대가 고친 행이 `WHERE` 조건에 여전히 맞는지 다시 검사합니다. alice는 조건에서 빠집니다. 공식 문서의 규칙과 `psql` 형식을 따른 B의 출력입니다.

```csv
name
bob
```

B의 앱은 한 행만 받았으니 빠지지 않고 `ROLLBACK`합니다. A와 B가 차례로 일했으므로 차례로 실행했을 때와 결과가 같습니다.

> [!WARNING]
> `FOR UPDATE`는 조회 결과로 돌려준 행만 잠급니다. 같은 시간대에 예약이 없을 때만 새 예약 행을 넣는 경우처럼, 규칙이 아직 없는 행에 달려 있으면 잠글 행이 없어 막지 못합니다. 그때는 Serializable을 쓰거나 고유 제약 같은 제약 조건으로 막습니다. Repeatable Read에서 같은 순서로 실행하면 B는 `bob`을 받지 않고 `could not serialize access due to concurrent update` 오류를 받습니다. B가 잠그려던 alice 행을 A가 고치고 커밋했기 때문입니다.

## MySQL의 Repeatable Read는 이름만 같습니다

MySQL InnoDB의 기본 격리 수준도 이름은 Repeatable Read입니다. [MySQL 8.4 매뉴얼](https://dev.mysql.com/doc/refman/8.4/en/innodb-consistent-read.html)에 따르면 일반 `SELECT`는 첫 조회 때의 스냅샷을 읽습니다. 그런데 `UPDATE`와 `DELETE`는 그 뒤에 다른 트랜잭션이 커밋한 행도 고칠 수 있고, 고친 뒤에는 그 행이 보입니다.

Jepsen은 2023년에 [MySQL 8.0.34를 시험했습니다](https://jepsen.io/analyses/mysql-8.0.34). 장애가 없는 서버 한 대의 Repeatable Read에서도 write skew가 나왔습니다. 두 트랜잭션이 같은 행의 같은 값을 읽고 둘 다 그 행을 고쳐 커밋하는 lost update도 나왔습니다.

| 같은 값을 읽은 두 트랜잭션이 | PostgreSQL Repeatable Read | MySQL 8.0.34 Repeatable Read(Jepsen) |
| --- | --- | --- |
| 서로 다른 행을 고치고 커밋 | 둘 다 커밋 | 둘 다 커밋 |
| 같은 행을 고치고 커밋 | 먼저 고친 쪽이 커밋하면 나중 쪽의 `UPDATE`가 오류 | 둘 다 커밋될 수 있음 |

Jepsen은 Serializable을 쓰거나 Read Committed에서 `SELECT ... FOR UPDATE`로 잠그라고 권합니다. PostgreSQL에서 옮겨 온 코드가 같은 이름의 격리 수준에 기댄다면 MySQL에서 다시 시험합니다.

## Serializable로 바꾼 뒤 재시도 비율을 봅니다

Serializable은 기다리게 하지 않는 대신 커밋을 거절합니다. PostgreSQL 19의 `pg_stat_database`에는 교착 횟수(`deadlocks`)는 있어도 직렬화 실패만 세는 열이 없습니다. 그래서 앱이 트랜잭션 종류마다 시도 횟수, `40001` 횟수, 재시도를 다 쓰고도 실패한 횟수를 지표로 남깁니다.

서버 전체 기본값보다 당직 앱의 연결에 먼저 적용합니다. 연결마다 아래처럼 기본 격리 수준을 바꾸면, 격리 수준을 적지 않은 `BEGIN`도 Serializable로 열립니다. `psql`에서 확인해 봅니다.

```sql
SET default_transaction_isolation = 'serializable';
SHOW default_transaction_isolation;
```

공식 문서의 형식을 따른 `psql` 출력 예시입니다.

```csv
default_transaction_isolation
serializable
```

재시도 비율이 너무 높으면 그 연결에서 `RESET default_transaction_isolation`으로 되돌리고 `FOR UPDATE` 방식을 씁니다. 표를 순차 스캔으로 읽으면 표 전체를 읽은 것으로 기록되어 실패가 늘 수 있습니다. 인덱스로 필요한 행만 읽게 하면 줄어들 수 있습니다.

실습을 마치면 두 창에서 `\q`로 접속을 끊고, 내 PC의 터미널에서 `dropdb -h localhost oncall_lab`으로 실습용 데이터베이스를 지웁니다.
