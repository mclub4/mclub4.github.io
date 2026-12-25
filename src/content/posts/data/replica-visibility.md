---
title: "주문은 성공했는데 왜 내역에 바로 안 보일까"
description: "PostgreSQL에서 주문을 저장한 서버와 내역을 읽는 서버가 다를 때, 복제본에 새 주문이 보이기 시작하는 시점을 확인합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "비동기 복제에서는 주 서버가 주문을 확정하고 성공을 알려도 읽기 복제본에는 아직 주문이 안 보일 수 있습니다."
  - "주문 직후 내역을 보여 줘야 한다면 커밋 성공 후 그 주문을 받은 주 서버에서 새로 조회합니다."
  - "동기 복제에서 `remote_apply`로 커밋해도 재생을 확인해 주지 않은 복제본에서는 다음 조회에 주문이 빠질 수 있습니다."
tags: [PostgreSQL, 읽기 복제본, 복제 지연, WAL, LSN, synchronous_commit]
needs: [pg-snapshot, page-cache-fsync]
next: [slot-wal, cache-stale-fill]
sources:
  - { t: "PostgreSQL 19, 복제본에서 새 주문이 보이는 시점", u: "https://www.postgresql.org/docs/19/hot-standby.html" }
  - { t: "PostgreSQL 19, pg_stat_replication의 WAL 위치", u: "https://www.postgresql.org/docs/19/monitoring-stats.html#MONITORING-PG-STAT-REPLICATION-VIEW" }
  - { t: "PostgreSQL 19, synchronous_commit이 기다리는 단계", u: "https://www.postgresql.org/docs/19/runtime-config-wal.html#GUC-SYNCHRONOUS-COMMIT" }
  - { t: "PostgreSQL 19, 동기 복제에 참여할 서버를 고르는 방법", u: "https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-SYNCHRONOUS-STANDBY-NAMES" }
  - { t: "PostgreSQL 19, psql의 CSV 출력과 변수 사용법", u: "https://www.postgresql.org/docs/19/app-psql.html" }
---

원두를 주문하고 ‘주문 완료’ 화면에서 곧바로 내역을 열었습니다. 어제 산 머그잔만 보입니다. 다시 주문할까 하다가 새로 고침을 눌렀더니 머그잔 아래에 원두가 한 줄 더 뜹니다.

## 주문을 넣은 곳과 내역을 읽은 곳이 다릅니다

앱은 주문을 **주 서버**에 저장합니다. 내역을 조회하는 사람이 많아지자 서버를 한 대 더 두었습니다. 주 서버의 변경 내용을 받아 사본을 유지하면서 조회를 맡는 **읽기 복제본**입니다.

[PostgreSQL 19](https://www.postgresql.org/support/versioning/) 주 서버에 읽기 복제본 한 대가 직접 연결된 실습 환경을 씁니다. 주 서버가 변경 기록을 복제본에 계속 보내는 방식을 [스트리밍 복제](https://www.postgresql.org/docs/19/warm-standby.html)라고 합니다. 기본값은 비동기 복제입니다. 주 서버는 복제본의 답을 기다리지 않고 주문 성공을 알릴 수 있습니다.

데이터베이스 `shop`과 터미널의 문자 인코딩은 UTF-8로 맞춥니다. 두 서버에 접속할 `app` 계정에는 테이블을 만들 권한이 필요합니다. 뒤에서 복제 통계를 보려면 `pg_read_all_stats` 권한도 있어야 합니다. 주소와 계정, 데이터베이스 이름은 실습 환경에 맞게 바꿉니다.

내 PC에서 터미널 창을 두 개 엽니다. SQL을 실행하는 도구인 `psql`에서 `-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. `--csv`는 결과의 각 열을 쉼표로 구분합니다. 왼쪽 창에서 주 서버에 접속합니다.

```bash
psql -X -q --csv -h primary.example.com -U app -d shop
```

같은 PC의 오른쪽 창에서 복제본에 접속합니다.

```bash
psql -X -q --csv -h read-a.example.com -U app -d shop
```

같은 랜의 복제본은 보통 금방 따라잡아서 첫 장면을 보기 어렵습니다. 그래서 **실습용 복제본에서만** [`recovery_min_apply_delay`](https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-RECOVERY-MIN-APPLY-DELAY)로 커밋 기록의 재생을 30초 늦춥니다. 운영 복제본에서는 바꾸지 않습니다. 오른쪽 창을 하나 더 열어 복제본에 관리자 계정으로 접속하고 지금 값을 적어 둡니다. 기본값은 `0`입니다.

```sql
SHOW recovery_min_apply_delay;
ALTER SYSTEM SET recovery_min_apply_delay = '30s';
SELECT pg_reload_conf();
SHOW recovery_min_apply_delay;
```

이 설정은 [다시 읽기만 해도 바뀝니다](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/utils/misc/guc_parameters.dat#L2453). 마지막 `SHOW`가 `30s`가 아니면 실습을 멈춥니다.

왼쪽 주 서버에서 주문표를 만들고 머그잔 주문을 넣습니다. `id`는 주문마다 [자동으로 붙는 번호](https://www.postgresql.org/docs/19/ddl-identity-columns.html)이고 `item`은 상품명입니다. 마지막에 `COMMIT`으로 두 작업을 함께 확정합니다. 오류가 나면 여기서 멈춥니다.

```sql
BEGIN;
CREATE TABLE demo_orders (id integer GENERATED ALWAYS AS IDENTITY, item text);
INSERT INTO demo_orders (item) VALUES ('머그잔');
COMMIT;
```

오른쪽 복제본에서 주문 번호순으로 내역을 읽습니다. 처음 30초는 주문표가 없다는 오류가 나니 잠시 뒤에 다시 조회합니다. 머그잔이 보이면 다음으로 넘어갑니다.

```sql
SELECT item FROM demo_orders ORDER BY id;
```

이제 왼쪽 주 서버에서 원두 주문을 넣고 확정합니다. 이렇게 변경을 확정하는 일을 커밋이라고 합니다.

```sql
BEGIN;
INSERT INTO demo_orders (item) VALUES ('원두');
COMMIT;
```

커밋에 성공하면 곧바로 오른쪽 복제본에서 같은 조회를 실행합니다.

```sql
SELECT item FROM demo_orders ORDER BY id;
```

아래는 복제본이 아직 원두 주문을 반영하지 못했을 때의 예시입니다. [공식 문서의 조회 규칙](https://www.postgresql.org/docs/19/hot-standby.html)과 [`psql`의 CSV 형식](https://www.postgresql.org/docs/19/app-psql.html)을 따랐습니다.

```csv
item
머그잔
```

머그잔이 보이니 주문표를 읽는 데는 성공했습니다. 커밋 뒤 30초가 지나 복제본이 커밋 기록을 재생하면 원두까지 두 줄이 나옵니다.

## 디스크에 쓴 뒤에도 원두가 안 보일 수 있습니다

PostgreSQL이 변경 내용을 순서대로 적는 로그가 [WAL](/posts/page-cache-fsync/)입니다. 여기에는 원두를 한 줄 넣은 기록과 그 주문을 확정한 커밋 기록이 따로 있습니다. 복제본이 WAL을 읽고 기록대로 변경을 적용하는 일을 **재생**이라고 합니다.

WAL 안에서 바이트 단위로 센 위치를 [LSN](https://www.postgresql.org/docs/19/datatype-pg-lsn.html)이라고 합니다. 원두 주문의 커밋 기록이 끝나는 위치를 기준으로 복제본이 어디까지 처리했는지 봅니다.

기본 격리 수준인 Read Committed에서는 조회를 시작할 때마다 [어느 시점의 데이터를 읽을지 정합니다](/posts/pg-snapshot/). 그 시점에 보이는 데이터의 상태가 스냅샷입니다.

```seq
title: 비동기 복제에서 첫 조회가 커밋 재생보다 빨랐을 때
actors: [앱, 주 서버, 복제본]
msgs:
  - { from: 앱, to: 주 서버, t: 원두 주문 커밋 }
  - { from: 주 서버, to: 앱, t: 주문 성공, tone: blue }
  - { from: 주 서버, to: 복제본, t: WAL 전송, d: 커밋 기록까지 }
  - { note: 파일에 쓰기(write_lsn)와 디스크 동기화(flush_lsn), at: 복제본 }
  - { from: 앱, to: 복제본, t: 첫 조회 }
  - { from: 복제본, to: 앱, t: 머그잔만, dash: true, tone: orange }
  - { note: 커밋 기록 재생(replay_lsn), at: 복제본, tone: blue }
  - { from: 앱, to: 복제본, t: 새로 고침 }
  - { from: 복제본, to: 앱, t: 머그잔과 원두, dash: true, tone: green }
foot: 두 조회 모두 같은 복제본에서 새 스냅샷으로 시작합니다.
```

첫 조회 때 복제본의 디스크에는 원두 주문을 확정한 기록까지 있습니다. 주문표에 원두 한 줄을 이미 넣었더라도 **커밋 기록을 재생하기 전에는** 그 줄을 보여 주지 않습니다. 첫 조회가 끝나기 전에 재생을 마쳐도 그 조회의 스냅샷은 그대로입니다.

복제본에서 [`pg_last_wal_receive_lsn()`](https://www.postgresql.org/docs/19/functions-admin.html)을 볼 때는 이름에 주의합니다. `receive`라고 해도 스트리밍으로 받아 **디스크에 동기화한 위치**를 알려 줍니다. 재생한 위치는 `pg_last_wal_replay_lsn()`으로 따로 읽습니다.

## 복제본이 어디까지 재생했는지 확인합니다

주 서버가 성공을 알리기 전에 어디까지 기다릴지 정하는 설정이 `synchronous_commit`입니다. 기본값인 `on`에서는 주 서버가 커밋 기록을 자기 디스크에 동기화할 때까지 기다립니다.

왼쪽 주 서버에서 [디스크에 동기화한 WAL 위치](https://www.postgresql.org/docs/19/functions-admin.html)를 읽어 기준으로 삼습니다. 이미 커밋에 성공했으니 이 위치는 원두 주문의 커밋 기록 끝과 같거나 그보다 뒤입니다.

```sql
SELECT pg_current_wal_flush_lsn() AS target \gset
```

`\gset`은 결과를 화면에 찍지 않고 `target`이라는 변수에 담습니다. 같은 주 서버 창에서 복제본이 마지막으로 알려 온 위치를 이 값과 비교합니다.

```sql
SELECT write_lsn >= :'target' AS written,
       flush_lsn >= :'target' AS flushed,
       replay_lsn >= :'target' AS replayed
FROM pg_stat_replication;
```

다음은 [복제 통계](https://www.postgresql.org/docs/19/monitoring-stats.html#MONITORING-PG-STAT-REPLICATION-VIEW)와 `psql`의 CSV 형식을 따른 출력 예시입니다.

```csv
written,flushed,replayed
t,t,f
```

복제본이 알려 온 위치가 기준에 도달했으면 [`t`, 못 미쳤으면 `f`](https://www.postgresql.org/docs/19/datatype-boolean.html)입니다. 앞의 두 칸을 보면 복제본이 파일에 쓰고 디스크에 동기화하는 일까지 마쳤습니다.

마지막 칸이 `f`여도 원두가 안 보인다고 단정할 수는 없습니다. 기준 위치가 원두 커밋보다 뒤일 수 있습니다. [복제본이 재생 위치를 뒤늦게 알릴 때](https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-WAL-RECEIVER-STATUS-INTERVAL)도 있습니다.

왼쪽 주 서버에서 `target`은 그대로 두고 `pg_stat_replication` 조회만 다시 실행합니다. 아래는 커밋 뒤 30초가 지나 복제본이 기준 위치까지 재생했다고 알린 뒤의 예시입니다.

```csv
written,flushed,replayed
t,t,t
```

오른쪽 복제본에서 새로 조회합니다.

```sql
SELECT item FROM demo_orders ORDER BY id;
```

[복제본의 조회 규칙](https://www.postgresql.org/docs/19/hot-standby.html)에 따르면 이번에는 주문 두 건이 모두 보입니다.

```csv
item
머그잔
원두
```

## 동기 복제라면 어느 쪽에서 읽어도 될까

주 서버가 주문 성공을 알리기 전에 복제본의 답을 기다리는 방식을 동기 복제라고 합니다. 이때도 어느 복제본이 무슨 답을 했는지에 따라 결과가 달라집니다.

주 서버에서 `synchronous_standby_names`를 기본값인 빈 문자열로 두면 응답을 기다릴 복제본이 없습니다. 이때는 [`synchronous_commit`을 `remote_apply`로 바꿔도](https://www.postgresql.org/docs/19/runtime-config-wal.html#GUC-SYNCHRONOUS-COMMIT) 복제본의 답을 기다리지 않습니다.

이번에는 복제본 두 대가 주 서버에 각각 `a`와 `b`라는 이름으로 연결돼 있다고 해 봅니다. 주 서버의 [`synchronous_standby_names`](https://www.postgresql.org/docs/19/warm-standby.html#SYNCHRONOUS-REPLICATION-MULTIPLE-STANDBYS)가 `ANY 1 (a, b)`이면 두 대 중 한 대의 답으로 충분합니다.

`synchronous_commit = on`이면 주 서버는 `a`가 디스크 동기화를 마쳤다는 답을 받고 성공을 알릴 수 있습니다. 그림의 첫 조회처럼 `a`에서도 아직 원두가 안 보일 수 있습니다.

`remote_apply`를 썼다면 주 서버는 커밋 기록을 재생했다는 답까지 기다립니다. 그만큼 주문 완료 화면이 늦게 뜰 수 있습니다. `a`가 먼저 재생을 확인해 줬다면 성공 응답 뒤 `a`에서 새로 조회할 때 원두가 보입니다. 앱이 그 조회를 `b`로 보내면 여전히 머그잔만 보일 수 있습니다.

## 주문 직후의 조회만 주 서버로 보냅니다

비동기 복제로 돌아갑니다. 앱에서 주문 완료 화면을 거쳐 내역을 열 때만 주문을 받은 주 서버로 조회를 보냅니다. 원두 주문의 커밋이 끝난 뒤 왼쪽 주 서버에서 같은 SQL로 확인합니다.

```sql
SELECT item FROM demo_orders ORDER BY id;
```

다음은 [Read Committed의 조회 규칙](https://www.postgresql.org/docs/19/transaction-iso.html)과 `psql`의 CSV 형식을 따른 예시입니다.

```csv
item
머그잔
원두
```

복제본에 머그잔만 보이던 시점에도 주 서버에서는 원두까지 두 줄이 나옵니다.

실습이 끝나면 복제본의 관리자 창에서 `ALTER SYSTEM RESET recovery_min_apply_delay;`와 `SELECT pg_reload_conf();`를 실행합니다. `SHOW recovery_min_apply_delay;`가 처음 적어 둔 값과 같은지 확인합니다. 다르면 적어 둔 값으로 다시 `ALTER SYSTEM SET`을 합니다. 이어서 왼쪽 주 서버에서 `DROP TABLE demo_orders;`로 주문표를 지웁니다.
