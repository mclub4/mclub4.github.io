---
title: "동기 복제를 켰는데 승격하면 왜 주문이 사라질 수 있을까"
description: "PostgreSQL의 ANY 1 동기 복제와 MySQL 반동기 복제에서 성공을 받은 커밋이 장애 조치 뒤 빠지는 경우와 미리 찾는 방법을 봅니다."
category: data
level: 3
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "PostgreSQL에서 ANY 1 (s1, s2)는 synchronous_commit 기본값 on일 때 커밋마다 두 복제본 중 한 대가 WAL을 디스크에 썼다는 것만 보장합니다. 승격할 복제본은 두 대의 위치를 견줘 앞선 쪽으로 고릅니다."
  - "동기 복제를 걸어도 synchronous_commit을 local이나 off로 바꾼 트랜잭션과 대기 중에 취소된 커밋은 새 주 서버에 없을 수 있습니다. 옛 주 서버를 막지 않고 승격하면 남은 복제본이 확인해 준 커밋도 빠집니다."
  - "MySQL 9.7과 8.4의 반동기 복제는 기본 10초 동안 확인을 못 받으면 비동기로 바뀝니다. Rpl_semi_sync_source_status가 OFF인지, Rpl_semi_sync_source_no_times가 늘었는지 봅니다."
tags: [PostgreSQL, 동기 복제, synchronous_standby_names, MySQL, 반동기 복제, 장애 조치]
needs: [replica-visibility, slot-wal, split-brain-fencing]
next: [redis-failover, dr-tiers]
sources:
  - { t: "PostgreSQL 19, synchronous_standby_names의 FIRST와 ANY", u: "https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-SYNCHRONOUS-STANDBY-NAMES" }
  - { t: "PostgreSQL 19, 동기 복제와 고가용성 계획", u: "https://www.postgresql.org/docs/19/warm-standby.html#SYNCHRONOUS-REPLICATION" }
  - { t: "Patroni v5.0.0, 복제 모드와 승격 후보", u: "https://github.com/patroni/patroni/blob/v5.0.0/docs/replication_modes.rst" }
  - { t: "MySQL 9.7, 반동기 복제의 타임아웃과 대기 시점", u: "https://dev.mysql.com/doc/refman/9.7/en/replication-semisync-interface.html" }
  - { t: "ClickHouse, 살아 있을지 모르는 PostgreSQL 주 서버를 펜싱하기(2026-11-04)", u: "https://clickhouse.com/blog/fencing-a-postgres-primary-that-might-still-be-alive" }
---

주문 데이터베이스의 PostgreSQL 주 서버 `pg-0`에 복제본 `s1`과 `s2`가 붙어 있습니다. 주문을 잃지 않으려고 동기 복제를 걸었습니다. `pg-0`이 꺼지자 장애 조치 도구가 `s1`을 새 주 서버로 올립니다. 그런데 고객이 ‘주문 완료’를 받은 주문 한 건이 `s1`에 없습니다.

성공을 받은 커밋이 장애 조치 뒤에 빠지는 경우는 몇 가지로 나뉩니다. 어느 복제본을 올려야 했는지, 동기 대기를 건너뛴 커밋이 있었는지는 명령 몇 개로 확인할 수 있습니다. PostgreSQL부터 보고 MySQL 반동기 복제로 넘어갑니다.

## 커밋을 확인하는 복제본은 두 대 중 한 대입니다

`pg-0`의 `postgresql.conf`에는 이렇게 적혀 있습니다. 이름은 각 복제본이 접속할 때 쓰는 `application_name`입니다.

```text
synchronous_standby_names = 'ANY 1 (s1, s2)'
```

[`ANY 1`](https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-SYNCHRONOUS-STANDBY-NAMES)이면 커밋은 목록의 복제본 중 **아무나 한 대**가 답할 때까지 기다립니다. 기본값 `synchronous_commit = on`에서 그 답은 커밋 기록을 디스크에 썼다는 뜻입니다. 커밋마다 먼저 답한 복제본이 다를 수 있습니다.

관리 서버에서 `pg-0`에 접속해 지금 두 복제본의 상태를 봅니다. 복제 위치를 읽으려면 `pg_read_all_stats` 권한이 있는 `monitor` 계정이 필요합니다. 접속 옵션의 뜻은 [복제본 조회 글](/posts/replica-visibility/)과 같습니다.

```bash
psql -X -q --csv -h pg-0.example.com -U monitor -d shop
```

`flushed`는 복제본이 디스크에 쓴 위치가 주 서버가 지금 디스크에 쓴 위치에 닿았는지를 뜻합니다.

```sql
SELECT application_name, sync_state,
       flush_lsn >= pg_current_wal_flush_lsn() AS flushed
FROM pg_stat_replication ORDER BY application_name;
```

[PostgreSQL 19 문서의 `sync_state` 값](https://www.postgresql.org/docs/19/monitoring-stats.html#MONITORING-PG-STAT-REPLICATION-VIEW)과 `psql`의 CSV 형식을 따른 예시입니다.

```csv
application_name,sync_state,flushed
s1,quorum,t
s2,quorum,f
```

두 대 모두 `quorum`입니다. `ANY` 방식에서 둘 다 커밋을 확인해 줄 후보라는 뜻입니다. 이 순간 마지막 커밋까지 가진 쪽은 `s1`뿐입니다. 잠시 뒤에는 `s2`가 앞서 있을 수도 있습니다.

## 먼저 답하지 않은 복제본을 올리면 주문이 빠집니다

```seq
title: ANY 1에서 두 커밋을 다른 복제본이 확인했을 때
actors: [앱, pg-0, s1, s2]
msgs:
  - { from: 앱, to: pg-0, t: 주문 101 커밋 }
  - { from: s1, to: pg-0, t: 101까지 기록, dash: true }
  - { from: pg-0, to: 앱, t: 성공, tone: green }
  - { from: 앱, to: pg-0, t: 주문 102 커밋 }
  - { from: pg-0, to: s1, t: 102의 WAL, lost: true, tone: red }
  - { from: s2, to: pg-0, t: 102까지 기록, dash: true }
  - { from: pg-0, to: 앱, t: 성공, tone: green }
  - { note: pg-0 꺼짐, at: pg-0, tone: red }
  - { note: s1 승격, 102 없음, at: s1, tone: red }
foot: 두 커밋 모두 ANY 1 조건을 채웠습니다. 102를 가진 복제본은 s2뿐입니다.
```

두 커밋 모두 한 대의 답을 받았으니 앱에는 성공으로 돌아갔습니다. 손실을 막으려면 장애 조치 도구가 **102까지 가진 복제본**을 골라야 합니다.

Patroni의 [quorum 모드](https://github.com/patroni/patroni/blob/v5.0.0/docs/replication_modes.rst)는 그래서 후보의 LSN(WAL 안의 위치)을 다른 후보와 견줘 뒤처지지 않을 때만 승격합니다. `synchronous_mode: on`은 동기 목록에 있던 복제본만 자동 승격 후보로 삼습니다. 자동 승격 도구가 없다면 같은 비교를 사람이 합니다.

비교는 옛 주 서버를 [펜싱](/posts/split-brain-fencing/)한 뒤에 합니다. 옛 주 서버가 살아 있으면 비교하는 동안에도 WAL을 더 보냅니다. 관리 서버에서 두 복제본이 디스크에 받아 쓴 위치를 읽고 견줍니다.

```bash
lsn='SELECT pg_last_wal_receive_lsn()' &&
s1=$(psql -X -At -h s1.example.com -U monitor -d shop -c "$lsn") &&
s2=$(psql -X -At -h s2.example.com -U monitor -d shop -c "$lsn") &&
psql -X -At -h s1.example.com -U monitor -d shop \
  -c "SELECT '$s1'::pg_lsn >= '$s2'::pg_lsn"
```

그림의 상황이라면 마지막 줄은 `f`를 찍습니다. `s1`이 `s2`보다 뒤라는 뜻이니 `s2`를 올립니다.

## 동기 대기를 건너뛴 커밋도 성공으로 남습니다

ClickHouse가 2026년 11월에 공개한 [관리형 PostgreSQL 운영 글](https://clickhouse.com/blog/fencing-a-postgres-primary-that-might-still-be-alive)은 동기 복제가 막지 못하는 커밋을 더 짚었습니다. PostgreSQL 문서와 소스로 다시 확인한 것만 옮깁니다.

첫째, 옛 주 서버를 막지 않고 `s1`을 승격하면 그동안에도 옛 주 서버가 커밋을 확정할 수 있습니다. 승격된 `s1`은 더는 답하지 않지만 `s2`의 답으로 `ANY 1`을 채웁니다. 이 커밋은 옛 주 서버와 `s2`에만 있고 새 주 서버 `s1`에는 없습니다.

둘째, `synchronous_commit`은 [세션이나 트랜잭션마다 바꿀 수 있습니다](https://www.postgresql.org/docs/19/warm-standby.html#SYNCHRONOUS-REPLICATION). `local`이나 `off`로 바꾼 트랜잭션은 복제본을 기다리지 않습니다.

셋째, 대기 중인 커밋을 클라이언트가 취소해도 커밋은 이미 주 서버의 WAL에 있습니다. `psql`에서 `COMMIT`을 보낸 뒤 Ctrl+C를 누르면 아래처럼 보입니다. PostgreSQL 19 [`syncrep.c`의 경고 문구](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/replication/syncrep.c#L321-L335)와 `psql`의 알림 형식을 따른 예시입니다.

```text
shop=> COMMIT;
Cancel request sent
WARNING:  canceling wait for synchronous replication due to user request
DETAIL:  The transaction has already committed locally, but might not have been ...
COMMIT
```

이 주문은 다른 세션에서 곧바로 보입니다. 대기 중에 주 서버가 다시 시작해도 [문서](https://www.postgresql.org/docs/19/warm-standby.html#SYNCHRONOUS-REPLICATION-HA)대로 기다리던 트랜잭션은 커밋으로 표시됩니다.

## MySQL 반동기 복제는 10초 뒤 비동기로 바뀝니다

MySQL의 반동기 복제는 기본값에서 복제본 한 대가 이벤트를 relay log에 쓰고 디스크에 동기화했다고 답할 때까지 커밋을 붙잡습니다. [MySQL 9.7과 8.4 문서](https://dev.mysql.com/doc/refman/9.7/en/replication-semisync-interface.html)에 따르면 `rpl_semi_sync_source_timeout`(기본 10,000밀리초) 안에 답이 없으면 주 서버는 비동기 복제로 돌아갑니다. 복제본이 따라잡으면 다시 반동기로 돌아옵니다.

답을 기다리는 시점은 `rpl_semi_sync_source_wait_point`로 정합니다. 두 값의 차이는 다른 세션이 커밋을 보는 시점입니다.

```compare
title: 반동기 복제에서 커밋이 다른 세션에 보이는 시점
panels:
  - t: AFTER_SYNC(기본)
    tone: green
    steps:
      - binlog 동기화 | 주 서버 디스크에 씀
      - 복제본 답 대기 | 아직 아무도 못 봄
      - 엔진에 커밋 | 모든 세션에 보임
  - t: AFTER_COMMIT
    tone: orange
    steps:
      - binlog 동기화 | 주 서버 디스크에 씀
      - 엔진에 커밋 | 다른 세션에 먼저 보임
      - 복제본 답 대기 | 이때 장애면 본 값이 사라질 수 있음
foot: 두 값 모두 반동기가 켜져 있는 동안의 이야기입니다. 타임아웃 뒤에는 기다리지 않습니다.
```

`rpl_semi_sync_source_enabled`는 비동기로 떨어진 뒤에도 1로 남습니다. 그래서 [상태 변수](https://dev.mysql.com/doc/refman/9.7/en/server-status-variables.html)를 봅니다. `Rpl_semi_sync_source_status`는 지금 반동기로 동작하는지, `_no_times`는 반동기를 끈 횟수, `_no_tx`는 복제본의 확인 없이 확정한 커밋 수입니다.

관리 서버에서 주 서버 `my-0`에 묻습니다. 복제본 회선이 끊겨 커밋 한 건이 10초 뒤 타임아웃되고, 그 뒤 네 건이 비동기로 확정됐다고 해 봅니다. MySQL 9.7.4 [소스](https://github.com/mysql/mysql-server/blob/mysql-9.7.4/plugin/semisync/semisync_source.cc#L803-L836)는 타임아웃 난 커밋도 `_no_tx`로 셉니다. 그래서 `1 + 4 = 5`입니다. 출력은 `mysql` 클라이언트의 표 형식을 따른 예시입니다.

```console
$ mysql -h my-0.example.com -u monitor -p -e "SHOW GLOBAL STATUS WHERE Variable_name IN
  ('Rpl_semi_sync_source_status', 'Rpl_semi_sync_source_no_times',
   'Rpl_semi_sync_source_no_tx')"
+-------------------------------+-------+
| Variable_name                 | Value |
+-------------------------------+-------+
| Rpl_semi_sync_source_no_times | 1     |
| Rpl_semi_sync_source_no_tx    | 5     |
| Rpl_semi_sync_source_status   | OFF   |
+-------------------------------+-------+
```

회선을 고쳐 복제본이 따라잡은 뒤 같은 명령을 다시 실행하면 `status`가 `ON`으로 바뀝니다. `_no_times`는 누적값이라 1 그대로이므로, 알림은 이 값이 늘었는지를 기준으로 겁니다. 그사이 주 서버가 꺼졌다면 다섯 건은 복제본에 없었을 수 있습니다.

## 손실을 받아들일 수 없는 쓰기만 기다리게 합니다

PostgreSQL에서는 역할이나 데이터베이스에 `synchronous_commit`을 따로 걸어 둘 수 있습니다. 앞의 `psql`에서 [`pg_db_role_setting`](https://www.postgresql.org/docs/19/catalog-pg-db-role-setting.html)을 봅니다.

```sql
SELECT r.rolname, d.datname, s.setconfig
FROM pg_db_role_setting s
LEFT JOIN pg_roles r ON r.oid = s.setrole
LEFT JOIN pg_database d ON d.oid = s.setdatabase
WHERE array_to_string(s.setconfig, ',') LIKE '%synchronous_commit%';
```

아래는 `batch` 역할에 `off`를 걸어 둔 경우의 예시입니다. `datname`이 비어 있으면 모든 데이터베이스에 적용됩니다. 앱이 세션 안에서 `SET`으로 바꾼 값은 여기 나오지 않습니다.

```csv
rolname,datname,setconfig
batch,,{synchronous_commit=off}
```

그런 역할로도 주문을 쓴다면 주문 트랜잭션 안에서만 값을 `on`으로 되돌립니다. `SET LOCAL`은 트랜잭션이 끝나면 원래 값으로 돌아가므로 따로 되돌릴 필요가 없습니다. `batch`로 접속한 `psql`에서 확인합니다.

```sql
BEGIN;
SET LOCAL synchronous_commit = on;
SHOW synchronous_commit;
ROLLBACK;
```

[`SET LOCAL`의 동작](https://www.postgresql.org/docs/19/sql-set.html)과 CSV 형식을 따른 출력입니다.

```csv
synchronous_commit
on
```

`ROLLBACK` 뒤 같은 세션에서 `SHOW synchronous_commit;`을 다시 하면 `off`가 나옵니다. 실제 앱에서는 `SHOW`와 `ROLLBACK` 자리에 주문을 넣고 `COMMIT`합니다.

커밋을 확인해 줄 복제본의 수는 주 서버에서 주기적으로 셉니다. 0이면 `synchronous_standby_names`가 비어 커밋이 기다리지 않거나, 목록의 복제본이 모두 끊겨 커밋이 멈춘 상태입니다. 어느 쪽이든 알림을 보냅니다.

```sql
SELECT count(*) FROM pg_stat_replication WHERE sync_state IN ('sync', 'quorum');
```

승격이 끝난 옛 주 서버는 그대로 복제본으로 붙일 수 없습니다. 새 주 서버에 없는 커밋을 가지고 있을 수 있기 때문입니다. [`pg_rewind`](https://www.postgresql.org/docs/19/app-pgrewind.html)로 새 주 서버에 맞춰 되감거나 새 복제본으로 다시 만듭니다. 되감으면 옛 주 서버에만 있던 주문은 사라지므로, 그 주문은 먼저 따로 꺼내 둡니다.

> [!WARNING]
> Patroni가 `synchronous_standby_names`를 관리한다면 `ALTER SYSTEM`으로 바꾸지 않습니다. Patroni의 `synchronous_mode`는 `synchronous_mode_strict`가 없으면 쓸 수 있는 동기 복제본이 없을 때 동기 복제를 풀고 쓰기를 계속 받습니다.
