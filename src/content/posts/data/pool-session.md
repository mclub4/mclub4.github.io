---
title: "DB 연결을 그대로 뒀는데 왜 방금 바꾼 설정이 사라질까"
description: "PgBouncer에 두 창으로 접속해 한쪽에서 정한 쿼리 제한 시간이 왜 다른 쪽에 남는지 확인합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PgBouncer의 `session` 모드에서는 앱이 연결을 끊을 때까지 같은 PostgreSQL 세션을 씁니다."
  - "`transaction` 모드에서 다음 트랜잭션이 다른 세션을 받으면 PgBouncer는 앞서 `SET`으로 정한 제한 시간(`statement_timeout`)을 새 세션에 옮겨 주지 않습니다."
  - "제한 시간이 필요한 트랜잭션마다 `BEGIN` 뒤에 `SET LOCAL statement_timeout`으로 시간을 정하고 커밋 전에 조회합니다."
tags: [PgBouncer, PostgreSQL, 커넥션 풀, 세션, SET LOCAL, 임시 테이블]
needs: [pool-budget, tx-rollback]
next: [pg-snapshot]
sources:
  - { t: "PgBouncer 공식 문서, 풀 방식별로 지원하는 SQL 기능", u: "https://www.pgbouncer.org/features.html" }
  - { t: "PgBouncer 1.26.2 설정, 서버 연결을 돌려주는 시점과 추적하는 설정", u: "https://github.com/pgbouncer/pgbouncer/blob/pgbouncer_1_26_2/doc/config.md" }
  - { t: "PostgreSQL 19 매뉴얼, SET과 SET LOCAL의 적용 범위", u: "https://www.postgresql.org/docs/19/sql-set.html" }
  - { t: "PostgreSQL 19 매뉴얼, 임시 테이블의 ON COMMIT 옵션", u: "https://www.postgresql.org/docs/19/sql-createtable.html" }
  - { t: "PostgreSQL 19 매뉴얼, psql 접속 옵션과 CSV 출력 형식", u: "https://www.postgresql.org/docs/19/app-psql.html" }
---

주문 내역을 조회하는 데 1분이 넘게 걸리면 데이터베이스(DB)가 조회를 취소하도록 설정했습니다. 앱에서 설정값을 읽어 보니 1분이 맞습니다. 그런데 다음 조회 직전에 같은 연결로 다시 읽어 보니 시간제한이 사라졌습니다.

## 왼쪽 창에서 정한 1분이 오른쪽 창에 보입니다

앱과 PostgreSQL 사이에 PgBouncer가 있습니다. 앱에서 PgBouncer까지가 클라이언트 연결입니다. PgBouncer는 PostgreSQL에 열어 둔 서버 연결을 [커넥션 풀](/posts/pool-budget/)에 모아 두고 앱에 빌려줍니다.

시험용 PostgreSQL 19와 [PgBouncer 1.26.2](https://www.pgbouncer.org/2026/12/pgbouncer-1-26-2)를 씁니다. `app` 계정으로 PgBouncer를 거쳐 `lab` DB에 접속할 수 있는 환경을 준비합니다. 각 SQL 문장의 제한 시간인 [`statement_timeout`](https://www.postgresql.org/docs/19/runtime-config-client.html#GUC-STATEMENT-TIMEOUT)은 기본값인 0으로 둡니다. 0은 시간제한이 없다는 뜻입니다.

> [!WARNING]
> 이 예제에서는 한 창에서 바꾼 설정이 다른 창에 영향을 줍니다. 다른 사용자가 없는 새 시험용 풀에서만 실행합니다.

앱 대신 터미널 창 두 개로 접속합니다. 두 창이 동시에 하나씩 쓸 수 있도록 서버 연결을 두 개까지 허용합니다. `pool_mode`는 서버 연결을 언제 풀에 돌려줄지 정합니다.

시험용 PgBouncer의 설정 파일 `pgbouncer.ini`에서 `lab`에 적용한 설정은 다음과 같습니다. 나머지 풀 설정은 기본값이고 계정별로 따로 정한 값은 없습니다.

```ini
[databases]
lab = host=db.example.com dbname=lab pool_mode=transaction pool_size=2
```

내 PC에 PostgreSQL 접속 도구인 `psql` 19를 준비합니다. `db.example.com`은 DB 서버, `pool.example.com`은 PgBouncer 주소입니다. 주소와 포트, DB 이름, 계정은 시험 환경에 맞게 바꿉니다.

`-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 문구를 숨깁니다. `--csv`는 열을 쉼표로 구분하고 첫 줄에 열 이름을 표시합니다. 내 PC의 왼쪽 창과 오른쪽 창에서 차례로 PgBouncer에 접속합니다.

```bash
psql -Xq --csv -h pool.example.com -p 6432 -U app -d lab
```

PgBouncer가 어떤 모드로 동작하는지 [관리 콘솔](https://github.com/pgbouncer/pgbouncer/blob/pgbouncer_1_26_2/doc/usage.md#show-pools)에서 확인합니다. `monitor`는 콘솔 조회 권한이 있는 시험용 계정입니다. 내 PC에서 별도 터미널을 열고 관리용 DB인 `pgbouncer`에 접속해 풀 목록을 봅니다.

```bash
psql -X -h pool.example.com -p 6432 -U monitor -d pgbouncer -c 'SHOW POOLS;'
```

`database`가 `lab`이고 `user`가 `app`인 행을 찾습니다. 이 행의 `pool_mode`가 `transaction`인지 확인한 뒤 앞의 두 창으로 돌아갑니다.

왼쪽 창의 `psql`에서 [트랜잭션](/posts/tx-rollback/)을 시작합니다. `SET`으로 제한 시간을 1분으로 바꿉니다. `SHOW`로 값을 확인한 뒤 커밋합니다.

```sql
BEGIN;
SET statement_timeout = '1min';
SHOW statement_timeout;
COMMIT;
```

다음은 출력 예시입니다. PostgreSQL의 [설정값 표시 방식](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/utils/misc/guc.c#L5402-L5414)과 `psql` 매뉴얼의 CSV 형식을 따랐습니다.

```csv
statement_timeout
1min
```

오른쪽 창의 `psql`에서 값을 읽습니다. 이쪽은 아직 커밋하지 않습니다.

```sql
BEGIN;
SHOW statement_timeout;
```

PgBouncer가 왼쪽 창에서 쓰던 서버 연결을 오른쪽 창에 빌려준 경우입니다. 아래는 `psql` 매뉴얼의 CSV 형식을 따른 예시입니다.

```csv
statement_timeout
1min
```

오른쪽 창은 그대로 두고 왼쪽 창의 같은 `psql`에서 다시 확인합니다.

```sql
BEGIN;
SHOW statement_timeout;
COMMIT;
```

오른쪽 창이 첫 서버 연결을 쓰고 있어서 왼쪽 창은 새 연결을 받습니다. PostgreSQL의 기본값과 `psql`의 CSV 형식을 따른 예시입니다.

```csv
statement_timeout
0
```

**왼쪽 창에서 정한 1분이 오른쪽 창에 남았습니다.** 정작 왼쪽 창에는 제한이 없다는 뜻인 0이 나옵니다.

아직 첫 서버 연결을 쓰고 있는 오른쪽 창의 `psql`에서 [`RESET`](https://www.postgresql.org/docs/19/sql-reset.html)으로 원래 값을 복원합니다. 커밋하기 전에 `SHOW`로 다시 확인합니다.

```sql
RESET statement_timeout;
SHOW statement_timeout;
COMMIT;
```

PostgreSQL의 `RESET` 규칙과 `psql`의 CSV 형식을 따르면 오른쪽 창에도 0이 나옵니다.

```csv
statement_timeout
0
```

## 커밋하면 어느 연결을 돌려줄까

왼쪽 창이 커밋했을 때 PgBouncer는 **서버 연결만 풀에 돌려줬습니다.** 왼쪽 창과 PgBouncer 사이의 연결은 그대로입니다.

PostgreSQL에 접속해서 연결을 끊을 때까지가 DB 세션입니다. 서버 연결 하나에 세션이 하나씩 생깁니다. 일반 `SET`으로 바꾼 값을 커밋하면 그 값은 명령을 실행한 세션에 남습니다.

PgBouncer의 기본 모드는 `session`입니다. 이때는 왼쪽 창이 접속을 끊어야 다른 창이 그 서버 연결을 쓸 수 있습니다. 예제의 `transaction` 모드에서는 트랜잭션이 끝나면 다른 창에 빌려줄 수 있습니다.

```compare
title: 왼쪽 창이 커밋한 뒤 오른쪽 창에서 트랜잭션을 열어 두면
desc: 두 창 모두 접속을 유지합니다. A와 B는 같은 풀에 속한 DB 세션입니다.
panels:
  - t: session
    sub: 창이 접속을 끊을 때까지 같은 세션
    steps:
      - { t: 왼쪽에서 설정, d: A에 1분 설정, tone: blue }
      - { t: 왼쪽에서 커밋, d: 왼쪽이 A를 계속 사용, tone: blue }
      - { t: 오른쪽에서 조회, d: 새 세션 B에서 0, tone: orange }
      - { t: 왼쪽에서 재조회, d: A에서 1분, tone: blue }
  - t: transaction
    sub: 트랜잭션이 끝날 때까지 같은 세션
    steps:
      - { t: 왼쪽에서 설정, d: A에 1분 설정, tone: blue }
      - { t: 왼쪽에서 커밋, d: A를 풀에 반환 }
      - { t: 오른쪽에서 조회, d: A를 받아 1분, tone: blue }
      - { t: 왼쪽에서 재조회, d: 새 세션 B에서 0, tone: orange }
foot: statement_timeout의 초기값은 0입니다. transaction 모드에서 설정을 초기화하지 않고 A를 오른쪽 창에 빌려준 경우입니다.
```

서버 연결을 풀에 돌려줘도 PostgreSQL과의 연결은 끊기지 않습니다. `transaction` 모드에서는 기본적으로 [설정을 초기화하는 명령](https://github.com/pgbouncer/pgbouncer/blob/pgbouncer_1_26_2/doc/config.md#server_reset_query_always)도 실행하지 않습니다. 그래서 오른쪽 창이 서버 연결 A를 받았을 때도 제한 시간은 1분이었습니다.

혼자 시험하면 왼쪽 창에 계속 1분이 나올 수도 있습니다. PgBouncer는 기본적으로 [가장 최근에 돌아온 연결](https://github.com/pgbouncer/pgbouncer/blob/pgbouncer_1_26_2/doc/config.md#server_round_robin)부터 다시 빌려줍니다. 오른쪽 창이 A를 쓰지 않았다면 왼쪽 창이 다시 A를 받을 수 있습니다.

PgBouncer가 [클라이언트별로 기억해 두는 값](https://github.com/pgbouncer/pgbouncer/blob/pgbouncer_1_26_2/doc/config.md#track_extra_parameters)도 있습니다. 시간대(`TimeZone`)가 한 예입니다. 서버 연결이 바뀌면 PgBouncer가 그 창에서 정한 시간대로 맞춰 줍니다. 반면 PostgreSQL 19는 `statement_timeout`을 바꿔도 [새 값을 알려 주지 않습니다](https://www.postgresql.org/docs/19/protocol-flow.html#PROTOCOL-ASYNC). 그래서 PgBouncer는 이 값의 변경을 따라가지 못합니다.

다만 `track_extra_parameters`에 `statement_timeout`을 적고 접속할 때 `options`로 값을 보낼 수 있습니다. 그러면 PgBouncer는 그 클라이언트가 서버 연결을 받을 때마다 처음 받은 값을 다시 넣습니다. 접속한 뒤 `SET`으로 바꾼 값은 이때도 따라가지 않습니다.

## 임시 테이블도 다음 조회에 쓸 수 있을까

임시 테이블은 만든 세션에서만 볼 수 있는 표입니다. 주문 번호를 이 표에 모아 뒀다가 다음 트랜잭션에서 읽는다면 `session` 모드에서 같은 클라이언트 연결을 유지합니다.

PostgreSQL의 기본값인 `ON COMMIT PRESERVE ROWS`는 커밋해도 테이블과 데이터를 그 세션에 남깁니다. `ON COMMIT DELETE ROWS`는 행만 지우고 테이블은 남깁니다. 두 경우 모두 `transaction` 모드에서 다음 트랜잭션이 다른 세션을 받으면 그 테이블이 보이지 않습니다. 반대로 그 세션을 받은 다른 클라이언트에게는 이 테이블과 행이 보입니다. [PgBouncer 기능표](https://www.pgbouncer.org/features.html)도 이 둘을 `transaction` 모드에서 Never로 적었습니다.

한 트랜잭션 안에서 주문 번호를 모으고 조회까지 끝낸다면 `ON COMMIT DROP`을 씁니다. 커밋할 때 임시 테이블까지 지우므로 두 모드에서 모두 쓸 수 있습니다.

## 주문을 조회할 때만 1분으로 정합니다

제한 시간도 주문을 조회하는 동안만 필요합니다. `transaction` 모드를 그대로 쓰고 조회할 때마다 `BEGIN` 뒤에 `SET LOCAL`을 넣습니다. [자동 커밋](https://www.postgresql.org/docs/19/sql-set.html) 상태에서 `SET LOCAL`만 따로 실행하면 경고가 나오고 다음 조회에는 적용되지 않습니다. 그 계정의 모든 문장에 같은 제한이 필요하다면 [`ALTER ROLE app SET statement_timeout = '1min'`](https://www.postgresql.org/docs/19/sql-alterrole.html)으로 계정 기본값을 둡니다. 새 서버 연결마다 적용되어 풀 방식과 상관없습니다. 일부 조회에만 필요하면 `SET LOCAL`입니다.

왼쪽 창의 같은 `psql`에서 주문 조회 자리에 앞의 `SHOW`를 넣습니다. 커밋한 뒤에도 같은 명령으로 한 번 더 확인합니다.

```sql
BEGIN;
SET LOCAL statement_timeout = '1min';
SHOW statement_timeout;
COMMIT;
SHOW statement_timeout;
```

PostgreSQL의 `SET LOCAL` 규칙과 `psql`의 CSV 형식을 따른 출력 예시입니다.

```csv
statement_timeout
1min
statement_timeout
0
```

첫 번째 값은 1분입니다. 커밋 전에 주문 내역을 조회하면 같은 서버 연결에서 이 제한을 적용받습니다. 커밋하거나 롤백하면 `SET LOCAL`의 효력이 끝납니다. 여기서는 두 세션 모두 원래 값이 0이라 어느 쪽을 받아도 두 번째 값은 0입니다.
