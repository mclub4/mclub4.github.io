---
title: "PostgreSQL에서 왜 두 작업자가 같은 일을 가져갈까"
description: "PostgreSQL에서 첫 행이 잠겼을 때 두 번째 작업자가 다음 행을 고르게 하고, 잠금이 풀린 뒤에도 같은 일을 다시 가져가지 않게 합니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "먼저 잠근 쪽이 상태를 바꾸지 않고 커밋하면 `FOR UPDATE`로 기다리던 쪽도 같은 행을 받습니다."
  - "`FOR UPDATE SKIP LOCKED`는 지금 잠글 수 있는 첫 행을 고르므로 뒤에 있던 작업이 먼저 끝날 수 있습니다."
  - "커밋하면 행 잠금이 풀리므로 대기 중인 행을 고른 트랜잭션에서 처리 중으로 바꾼 뒤 커밋합니다."
tags: [PostgreSQL, 작업 큐, FOR UPDATE, SKIP LOCKED, 행 잠금]
needs: [pg-deadlock, stock-update]
next: [tx-outbox, queue-prefetch]
sources:
  - { t: "PostgreSQL 19, SELECT의 행 잠금과 SKIP LOCKED, LIMIT", u: "https://www.postgresql.org/docs/19/sql-select.html" }
  - { t: "PostgreSQL 19, 행 잠금이 막는 명령과 잠금이 풀리는 시점", u: "https://www.postgresql.org/docs/19/explicit-locking.html" }
  - { t: "PostgreSQL 19.0, 두 연결에서 SKIP LOCKED를 시험한 결과", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/test/isolation/expected/skip-locked.out#L30-L55" }
  - { t: "PostgreSQL 19, WITH로 행을 골라 UPDATE하고 RETURNING으로 결과 받기", u: "https://www.postgresql.org/docs/19/sql-update.html" }
  - { t: "PostgreSQL 19, psql의 CSV 출력과 자동 커밋", u: "https://www.postgresql.org/docs/19/app-psql.html" }
---

사진 두 장을 올렸습니다. 사진을 한 장씩 나눠서 미리 보기 이미지를 만들려고 프로그램을 두 개 띄웠습니다. 그런데 두 프로그램이 차례로 첫 번째 사진을 가져갑니다. 두 번째 사진은 아직 아무도 손대지 않았습니다.

## 2번을 맡을 수 있는데도 1번을 기다립니다

사진이 올라올 때마다 데이터베이스에 한 줄씩 할 일을 적어 둡니다. 이렇게 작업을 쌓아 두는 목록을 작업 큐라고 합니다. 목록에서 한 건씩 꺼내 처리하는 프로그램이 작업자입니다.

내 PC에서 PostgreSQL 19 실습 서버가 기본 설정으로 실행 중이라고 가정합니다. 명령줄 도구도 19를 씁니다. 현재 계정으로 서버에 접속해 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 [실습용 데이터베이스를 만듭니다](https://www.postgresql.org/docs/19/app-createdb.html).

```bash
createdb -h localhost photo_queue_lab
```

같은 이름이 이미 있거나 생성에 실패하면 여기서 멈춥니다. `psql`의 `-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 문구를 숨깁니다. `--csv`는 열 사이에 쉼표를 찍습니다. 내 PC에서 터미널 창을 두 개 열고 양쪽에서 방금 만든 데이터베이스에 접속합니다.

```bash
psql -X -q --csv -h localhost -d photo_queue_lab
```

왼쪽 창이 작업자 A, 오른쪽 창이 작업자 B입니다. `id`는 사진 번호이고 상태(`status`)가 `NEW`면 처리 대기 중입니다. A에서 [PostgreSQL의 잠금 시험](https://github.com/postgres/postgres/blob/REL_19_0/src/test/isolation/specs/skip-locked.spec)처럼 두 건을 넣습니다.

```sql
CREATE TABLE queue (id integer PRIMARY KEY, status text NOT NULL);
INSERT INTO queue VALUES (1, 'NEW'), (2, 'NEW');
```

두 작업자 모두 대기 중인 사진을 번호순으로 봅니다. `FOR UPDATE`로 행을 잠그고 `LIMIT 1`로 한 건만 받습니다. 두 창에서 동시에 실행하면 누가 먼저 잠글지 모릅니다. 여기서는 순서를 정해 A에서 먼저 실행합니다.

```sql
BEGIN;
SELECT id, status FROM queue
WHERE status = 'NEW'
ORDER BY id LIMIT 1 FOR UPDATE;
```

이 글의 출력은 모두 공식 시험 결과와 문서의 동작을 [psql의 CSV 형식](https://www.postgresql.org/docs/19/app-psql.html)으로 옮긴 예시입니다. 근거가 다를 때만 따로 적습니다. 먼저 A의 조회 결과입니다.

```csv
id,status
1,NEW
```

A의 조회는 끝났지만 `BEGIN`으로 연 트랜잭션은 아직 끝나지 않았습니다. 그래서 1번의 잠금도 남아 있습니다. A를 그대로 두고 B에서 위의 `BEGIN`과 `SELECT`를 똑같이 실행합니다.

B에는 아직 결과가 나오지 않습니다. B도 1번부터 잠그려고 하기 때문입니다. A는 B를 기다릴 일이 없으니 [서로 상대의 잠금이 풀리기를 기다리는 교착](/posts/pg-deadlock/)은 아닙니다.

A에서 상태를 바꾸지 않고 트랜잭션을 끝냅니다.

```sql
COMMIT;
```

이때 B에 뜨는 결과입니다. 근거는 [행 잠금 문서](https://www.postgresql.org/docs/19/explicit-locking.html)입니다.

```csv
id,status
1,NEW
```

**두 작업자가 서로 다른 시점에 같은 행을 잠갔습니다.** A가 잠금을 풀었을 때도 1번은 여전히 대기 중이었습니다.

만약 A가 1번을 처리 중으로 바꿔 커밋했다면 결과가 달라집니다. PostgreSQL의 기본 설정인 [Read Committed](https://www.postgresql.org/docs/19/transaction-iso.html)에서는 기다리던 B가 [바뀐 행에 `WHERE` 조건을 다시 적용합니다](/posts/stock-update/). 그러면 1번이 조건에서 빠져 B는 기다린 끝에 2번을 받습니다.

지금은 상태를 그대로 뒀으니 B가 잠근 행은 1번입니다. B에서 커밋해 잠금을 풉니다.

```sql
COMMIT;
```

## 1번을 건너뛰면 2번을 고릅니다

이번에는 `FOR UPDATE` 뒤에 `SKIP LOCKED`를 붙입니다. `SKIP LOCKED`는 [PostgreSQL 9.5](https://www.postgresql.org/docs/9.5/release-9-5.html)부터 쓸 수 있습니다. 아래 쿼리는 PostgreSQL [19](https://www.postgresql.org/docs/19/sql-select.html)에서도 잠긴 행을 건너뜁니다.

A에서 먼저 쿼리를 실행합니다. 결과가 나오면 A에서 커밋하기 전에 B에서도 같은 쿼리를 실행합니다.

```sql
BEGIN;
SELECT id, status FROM queue
WHERE status = 'NEW'
ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED;
```

A는 앞에서처럼 1번을 받습니다. 아래는 [PostgreSQL 공식 시험 결과](https://github.com/postgres/postgres/blob/REL_19_0/src/test/isolation/expected/skip-locked.out#L30-L55)에서 B가 받은 번호와 상태입니다.

```csv
id,status
2,NEW
```

`LIMIT 1`인데도 B가 두 번째 행까지 봤습니다. `LIMIT`은 **결과로 돌려줄 행 수**를 제한합니다. PostgreSQL은 1번을 바로 잠글 수 없으면 [다음 행을 가져와서](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/executor/nodeLockRows.c#L185-L195) 잠금을 시도합니다. 2번을 잠그면 한 건을 채웠으니 더는 행을 읽지 않습니다.

`SKIP LOCKED`는 행을 잠글 때만 적용됩니다. 테이블 전체에 걸린 잠금과 충돌하면 이 조회도 기다릴 수 있습니다.

이제 A에서 사진 번호만 받아 두고 상태를 바꾸지 않은 채 커밋합니다.

```sql
COMMIT;
```

B는 아직 2번을 잠그고 있습니다. B의 트랜잭션은 아직 열려 있으므로 `BEGIN`을 다시 입력하지 않고 조회만 실행합니다.

```sql
SELECT id, status FROM queue
WHERE status = 'NEW'
ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED;
```

같은 공식 시험에서 A가 커밋한 뒤 B가 받은 결과입니다.

```csv
id,status
1,NEW
```

```seq
title: A가 상태를 바꾸지 않고 커밋할 때
desc: 두 작업자 모두 FOR UPDATE SKIP LOCKED로 NEW인 행을 번호순으로 한 건씩 고릅니다.
actors: [작업자 A, PostgreSQL, 작업자 B]
msgs:
  - { from: 작업자 A, to: PostgreSQL, t: 첫 행 잠금 요청 }
  - { from: PostgreSQL, to: 작업자 A, t: 1번, dash: true }
  - { from: 작업자 B, to: PostgreSQL, t: SKIP LOCKED }
  - { from: PostgreSQL, to: 작업자 B, t: 2번, dash: true, tone: blue }
  - { from: 작업자 A, to: PostgreSQL, t: COMMIT }
  - { note: 1번 잠금 해제, at: PostgreSQL, tone: orange }
  - { from: 작업자 B, to: PostgreSQL, t: SKIP LOCKED }
  - { from: PostgreSQL, to: 작업자 B, t: 1번, dash: true, tone: orange }
```

B는 조회할 때마다 번호가 작은 행부터 다시 봅니다. A가 1번 사진을 한창 줄이고 있어도 데이터베이스에는 그 사실이 남아 있지 않습니다.

B에서 트랜잭션을 끝내 두 행의 잠금을 풉니다.

```sql
COMMIT;
```

## 잠금을 풀기 전에 처리 중이라고 적습니다

사진을 다 줄일 때까지 트랜잭션을 열어 두면 그동안 행 잠금도 남습니다. 반대로 [psql의 기본 설정](https://www.postgresql.org/docs/19/app-psql.html)에서 `BEGIN`을 빼고 조회만 하면 조회가 끝나자마자 자동으로 커밋합니다. 다음 문장으로 상태를 바꾸기 전에 다른 작업자가 같은 행을 가져갈 수 있습니다.

사진을 고르고 처리 중(`RUNNING`)이라고 적는 데까지만 한 트랜잭션으로 묶습니다.

앞의 조회에 `picked`라는 이름을 붙이고, 여기서 받은 번호로 한 행만 바꿉니다. `RETURNING`은 실제로 바꾼 행의 번호와 새 상태를 돌려줍니다. A에서 [공식 문서의 UPDATE 예시](https://www.postgresql.org/docs/19/sql-update.html)를 작업 큐에 맞춰 실행합니다.

```sql
BEGIN;
WITH picked AS (
    SELECT id FROM queue
    WHERE status = 'NEW'
    ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE queue AS q SET status = 'RUNNING'
FROM picked
WHERE q.id = picked.id
RETURNING q.id, q.status;
```

아래는 A가 `RETURNING`으로 받은 값입니다.

```csv
id,status
1,RUNNING
```

A에서 커밋하기 전에 B에서도 위의 `BEGIN`과 `WITH`로 시작하는 갱신 문장을 실행합니다. B는 1번을 건너뜁니다. 다음은 B의 결과입니다.

```csv
id,status
2,RUNNING
```

`RUNNING`이 양쪽에 다 나왔지만 아직 어느 쪽도 변경을 확정하지 않았습니다. 이번에는 B에서 먼저 커밋하고 두 사진의 상태를 조회합니다.

```sql
COMMIT;
SELECT id, status FROM queue ORDER BY id;
```

아래는 [Read Committed](https://www.postgresql.org/docs/19/transaction-iso.html)에서 B가 보는 값입니다.

```csv
id,status
1,NEW
2,RUNNING
```

일반 조회는 A의 행 잠금을 기다리지 않습니다. A가 바꾼 값은 아직 커밋 전이라 B에는 1번의 이전 값인 `NEW`가 보입니다. B에서 앞과 같은 쿼리로 지금 맡을 수 있는 일을 찾아봅니다.

```sql
SELECT id, status FROM queue
WHERE status = 'NEW'
ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED;
```

1번은 A가 잠갔고 2번은 이미 처리 중입니다. [psql의 CSV 출력 코드](https://github.com/postgres/postgres/blob/REL_19_0/src/fe_utils/print.c#L1883-L1920)에 따르면 조회 결과에 행이 없을 때는 아래처럼 열 이름만 나옵니다.

```csv
id,status
```

**지금 가져갈 행이 없어도 큐에 대기 중인 행은 남아 있을 수 있습니다.** A가 여기서 변경을 취소하면 다음 조회에서 다시 1번을 고를 수 있습니다.

이번에는 A에서 변경을 확정합니다.

```sql
COMMIT;
```

B에서 두 사진의 상태를 확인한 뒤 앞과 같은 쿼리로 다음 일을 찾아봅니다.

```sql
SELECT id, status FROM queue ORDER BY id;
SELECT id, status FROM queue
WHERE status = 'NEW'
ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED;
```

두 조회 결과를 이어 썼습니다. 마지막 `id,status`가 두 번째 조회의 결과입니다.

```csv
id,status
1,RUNNING
2,RUNNING
id,status
```

두 번 다 B가 가져갈 일은 없었지만 이유가 다릅니다. 커밋 전에는 1번이 `NEW`로 보여도 잠겨 있어 건너뛰었습니다. 커밋 후에는 잠금이 풀렸지만 상태가 `RUNNING`이라 `WHERE` 조건에서 빠집니다.

작업자는 `RETURNING`으로 한 건을 받고 **커밋까지 성공한 뒤에** 그 사진을 줄이기 시작합니다. 다 줄이면 같은 행의 상태를 `DONE`으로 바꿔 커밋합니다.

작업자가 처리 도중에 꺼지면 그 행은 `RUNNING`으로 남고 아무도 다시 가져가지 않습니다. 그래서 실제 큐에는 맡은 시각을 담을 `picked_at timestamptz` 열을 두고, `RUNNING`으로 바꿀 때 `picked_at = now()`도 함께 적습니다. 맡은 지 오래된 행은 주기적으로 대기 상태로 돌립니다.

```sql
UPDATE queue SET status = 'NEW', picked_at = NULL
WHERE status = 'RUNNING' AND picked_at < now() - interval '10 minutes';
```

예시의 10분은 사진 한 장을 처리하는 가장 긴 시간보다 넉넉하게 잡습니다. 아직 처리 중인 사진을 다른 작업자가 다시 가져갈 수도 있으니, 미리 보기를 저장하는 일은 두 번 실행돼도 결과가 같게 만듭니다.

실습을 마치면 두 창에서 `\q`로 `psql`을 끝내고 `dropdb -h localhost photo_queue_lab`으로 실습용 데이터베이스를 지웁니다.

## 2번 사진을 먼저 처리해도 될까

두 사진이 서로 관련이 없다면 어느 쪽이 먼저 끝나도 됩니다. 앞에서 B가 커밋했을 때 A는 아직 1번을 맡을지 확정하지 않았습니다. 그사이 B가 2번의 미리 보기를 만들어 올릴 수 있습니다. `ORDER BY id`는 각 작업자가 후보를 살피는 순서만 정합니다.

이번에는 사진 한 장에 할 일이 두 가지라고 해 봅니다. A가 옆으로 누운 사진을 바로 세우는 동안 B가 원본을 읽으면 미리 보기에는 사진이 누워 있습니다. 이때는 바로 세운 사진을 저장한 뒤에 미리 보기 작업을 큐에 넣습니다.
