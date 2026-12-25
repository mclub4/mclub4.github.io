---
title: "PostgreSQL이 갑자기 모든 쓰기를 거부하는 이유"
description: "트랜잭션 ID가 한 바퀴 돌기 전에 PostgreSQL이 새 쓰기를 막는 원리와, 남은 여유를 재고 막힌 원인을 풀어 되살리는 순서를 정리합니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PostgreSQL의 트랜잭션 ID(XID)는 32비트라서 지금 XID에서 약 21억 개 앞뒤까지만 과거와 미래를 가립니다. VACUUM이 오래된 행을 freeze해야 이 범위를 넘지 않습니다."
  - "PostgreSQL 19는 한계까지 1억 개가 남으면 경고하고, 300만 개가 남으면 새 XID를 주지 않아 쓰기가 모두 실패합니다. 14~18은 경고가 4천만 개부터 나옵니다."
  - "멈췄다면 오래된 준비된 트랜잭션, 긴 트랜잭션, 복제 슬롯의 xmin을 먼저 정리하고 superuser로 그 데이터베이스에 VACUUM을 실행합니다. VACUUM FULL과 VACUUM FREEZE는 쓰지 않습니다."
tags: [PostgreSQL, 트랜잭션 ID, XID wraparound, VACUUM, autovacuum, datfrozenxid]
needs: [pg-vacuum, pg-snapshot, slot-wal]
next: [pitr-window, alert-design]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 트랜잭션 ID wraparound 막기", u: "https://www.postgresql.org/docs/19/routine-vacuuming.html#VACUUM-FOR-WRAPAROUND" }
  - { t: "PostgreSQL 19 매뉴얼, freeze와 failsafe 설정", u: "https://www.postgresql.org/docs/19/runtime-config-vacuum.html" }
  - { t: "PostgreSQL 19.0 소스, 경고와 할당 거부 기준(varsup.c)", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/transam/varsup.c#L377-L416" }
  - { t: "PostgreSQL 19 매뉴얼, VACUUM 진행 상황 보기", u: "https://www.postgresql.org/docs/19/progress-reporting.html#VACUUM-PROGRESS-REPORTING" }
  - { t: "Sentry, 2015년 7월 트랜잭션 ID wraparound 장애 회고", u: "https://blog.sentry.io/transaction-id-wraparound-in-postgres/" }
---

새벽에 주문 API가 모든 주문 등록에 오류를 냅니다. 주문 조회 화면은 멀쩡히 열립니다. 데이터베이스 로그를 거슬러 올라가 보니 며칠 전부터 같은 경고가 계속 찍혀 있었습니다.

## 조회는 되고 쓰기만 막힙니다

PostgreSQL은 트랜잭션이 처음 데이터를 바꿀 때 트랜잭션 ID(XID)라는 번호를 붙입니다. 조회만 하는 트랜잭션은 XID를 받지 않습니다. 주문 API가 받은 오류는 이 번호를 더 나눠 줄 수 없다는 뜻입니다.

아래는 [PostgreSQL 19.0 소스](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/transam/varsup.c#L135-L158)에 있는 메시지를 데이터베이스 이름 `mydb`로 채운 것입니다. 줄이 길어 단어 사이에서 나눴습니다.

```text
ERROR:  database is not accepting commands that assign new transaction IDs
to avoid wraparound data loss in database "mydb"
HINT:  Execute a database-wide VACUUM in that database.
You might also need to commit or roll back old prepared transactions,
or drop stale replication slots.
```

공식 문서에 따르면 이 상태에서도 이미 진행 중인 트랜잭션은 계속됩니다. 새로 시작할 수 있는 것은 읽기 전용 트랜잭션뿐입니다. 행을 바꾸거나 테이블을 비우는 명령은 실패하지만 `VACUUM`은 실행할 수 있습니다.

## XID는 원 위에서 앞뒤를 비교합니다

PostgreSQL은 행마다 그 행을 만든 트랜잭션의 XID를 적어 둡니다. [조회할 때](/posts/pg-snapshot/) 이 XID가 지금 트랜잭션보다 뒤면 아직 보이면 안 되는 미래의 행으로 봅니다.

XID는 32비트라서 약 42.9억 개를 쓰고 나면 다시 처음으로 돌아옵니다. 그래서 PostgreSQL은 XID를 2³²로 나눈 나머지 위에서 비교합니다. 어느 XID든 약 21억 개는 과거, 약 21억 개는 미래입니다.

```ring
title: XID 공간을 원으로 그리면
size: 8
cells:
  - { t: 지금, tone: ink }
  - { t: 미래, tone: orange }
  - { t: 미래, tone: orange }
  - { t: 미래, tone: orange }
  - { t: 경계, tone: red }
  - { t: 과거, tone: green }
  - { t: 과거, tone: green }
  - { t: 과거, tone: green }
marks:
  - { at: 0, t: 지금 XID }
  - { at: 4, t: 약 21억 떨어진 곳, tone: red }
center: "2³²개\n시계 방향이 새 XID"
foot: 지금 XID가 시계 방향으로 움직이면 오래된 행의 XID가 경계를 넘어 미래 쪽에 들어갑니다.
```

행을 만든 XID에서 21억 개 넘게 트랜잭션이 지나면 그 행은 갑자기 미래의 행이 됩니다. 그대로 두면 커밋된 주문이 조회에서 사라집니다. 그래서 PostgreSQL은 그 전에 새 XID 할당을 멈춥니다.

그런 일이 없도록 `VACUUM`은 충분히 오래된 행을 freeze합니다. freeze한 행은 모든 일반 XID보다 과거로 취급합니다.

테이블에서 아직 freeze하지 않은 가장 오래된 XID는 `pg_class.relfrozenxid`에 남습니다. 데이터베이스에서는 그중 가장 오래된 값이 `pg_database.datfrozenxid`입니다. `age()`는 이 XID와 지금 XID 사이의 트랜잭션 수를 돌려줍니다.

## 여유가 줄면 단계마다 다르게 움직입니다

`datfrozenxid`에서 2³¹ − 1 = 2,147,483,647개가 지나면 경계에 닿습니다.

```bars
title: 가장 오래된 XID의 age에 따라 일어나는 일
desc: PostgreSQL 19 기본값입니다. 한 바퀴의 절반은 2³¹ − 1입니다.
rows:
  - { t: 강제 autovacuum, v: 200, label: 2억, tone: blue }
  - { t: failsafe, v: 1600, label: 16억, tone: orange }
  - { t: 경고 시작, v: 2047, label: 약 20.47억, tone: orange }
  - { t: 새 XID 거부, v: 2144, label: 약 21.44억, tone: red }
  - { t: 경계, v: 2147, label: 약 21.47억, tone: ink }
foot: 14~18은 경고가 남은 4천만 개, 곧 age 약 21.07억부터 나옵니다.
```

테이블의 `relfrozenxid` age가 `autovacuum_freeze_max_age`(기본 2억)를 넘으면 autovacuum이 꺼져 있어도 그 테이블에 강제 autovacuum이 돕니다. 이 작업의 쿼리 이름은 `pg_stat_activity`에서 `(to prevent wraparound)`로 끝납니다. 다른 명령과 잠금이 부딪혀도 스스로 물러나지 않습니다.

`vacuum_failsafe_age`(기본 16억)를 넘으면 `VACUUM`은 비용 기반 지연을 끄고 인덱스 정리 같은 일을 건너뜁니다. freeze를 최대한 빨리 끝내려는 마지막 수단입니다.

[REL_19_0의 계산](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/transam/varsup.c#L400-L416)으로는 경계까지 1억 개가 남으면 XID를 줄 때마다 경고합니다. 300만 개가 남으면 할당을 거부합니다. 14부터 18까지는 경고가 4천만 개부터였습니다. 300만 개 기준도 14부터입니다.

PostgreSQL 19 공식 문서에 나온 경고입니다. 마지막 줄은 길어서 나눴습니다.

```text
WARNING:  database "mydb" must be vacuumed within 99985967 transactions
DETAIL:  Approximately 4.66% of transaction ID space remains before wraparound.
HINT:  To avoid transaction ID assignment failures,
execute a database-wide VACUUM in that database.
```

99,985,967을 2,147,483,647로 나누면 약 4.66%입니다. 이때 `mydb`의 age는 2,147,483,647 − 99,985,967 = 2,047,497,680 안팎입니다.

## 남은 여유를 쿼리로 잽니다

관리 서버에서 `psql`로 `mydb`에 superuser로 접속합니다. 뒤의 복구 작업까지 같은 접속을 씁니다.

```bash
psql -X -h db-01.example.com -U postgres -d mydb
```

같은 `psql`에서 age가 4억을 넘은 데이터베이스를 찾습니다. 4억은 기본 `autovacuum_freeze_max_age`의 두 배로 이 글에서 정한 알림 기준입니다. 설정을 바꿨다면 그 값의 두 배로 맞춥니다. 이 기준을 넘었다면 강제 autovacuum이 아직 끝나지 않았거나, 끝나고도 `datfrozenxid`를 올리지 못한 것입니다.

```sql
SELECT datname, age(datfrozenxid) AS age
FROM pg_database
WHERE age(datfrozenxid) > 400000000;
```

앞의 경고가 찍힌 때라면 다음처럼 나옵니다. 숫자는 위에서 계산한 값이고 형식은 `psql` 기본 출력입니다.

```text
 datname |    age
---------+------------
 mydb    | 2047497680
(1 row)
```

같은 `psql`에서 공식 문서의 쿼리로 테이블별 age를 봅니다. TOAST 테이블은 긴 값을 따로 담는 보조 테이블이라 둘 중 큰 값을 씁니다.

```sql
SELECT c.oid::regclass AS table_name,
       greatest(age(c.relfrozenxid), age(t.relfrozenxid)) AS age
FROM pg_class c
LEFT JOIN pg_class t ON c.reltoastrelid = t.oid
WHERE c.relkind IN ('r', 'm')
ORDER BY age DESC
LIMIT 3;
```

데이터베이스의 age는 맨 위 테이블의 age와 같거나 큽니다. `datfrozenxid`는 테이블 값 가운데 가장 오래된 것을 따라가는 하한이기 때문입니다.

이 글의 기준이라면 4억을 넘을 때 낮 시간 알림을, 10억을 넘을 때 바로 사람을 깨우는 알림을 보냅니다. 10억이면 failsafe가 켜지는 16억까지 6억 개가 남습니다. 로그에 `must be vacuumed within`이 찍히면 바로 깨웁니다.

## freeze를 막는 트랜잭션을 찾습니다

`VACUUM`은 아직 누군가 옛 행을 볼 수 있는 범위의 XID를 freeze하지 못합니다. 그 범위는 가장 오래 열린 트랜잭션이나 복제 슬롯이 잡고 있는 xmin에서 시작합니다. 그래서 오래 열린 무언가가 있으면 몇 번을 돌려도 `datfrozenxid`가 그 자리에 머뭅니다.

공식 문서는 준비된 트랜잭션, 긴 트랜잭션, 복제 슬롯을 원인으로 꼽습니다. 여기에 복제본이 알려 온 값까지 같은 `psql`에서 한 번에 모아 봅니다.

```sql
SELECT 'activity' AS kind, pid::text AS id,
       greatest(age(backend_xid), age(backend_xmin)) AS age
FROM pg_stat_activity
WHERE backend_xid IS NOT NULL OR backend_xmin IS NOT NULL
UNION ALL
SELECT 'prepared', gid, age(transaction) FROM pg_prepared_xacts
UNION ALL
SELECT 'slot', slot_name::text, greatest(age(xmin), age(catalog_xmin))
FROM pg_replication_slots
WHERE xmin IS NOT NULL OR catalog_xmin IS NOT NULL
UNION ALL
SELECT 'standby', application_name, age(backend_xmin)
FROM pg_stat_replication WHERE backend_xmin IS NOT NULL
ORDER BY age DESC LIMIT 5;
```

`activity`는 끝나지 않은 트랜잭션입니다. 이 쿼리를 실행하는 세션도 여기에 잡히므로 age가 작은 줄은 무시합니다. `prepared`는 `PREPARE TRANSACTION` 뒤에 커밋도 롤백도 하지 않은 트랜잭션입니다. 연결이 끊겨도 남고, `max_prepared_transactions`가 기본값인 0이면 생기지 않습니다.

`slot`은 [복제 슬롯](/posts/slot-wal/)이 잡고 있는 xmin입니다. 복제본이 꺼져 있어도 남습니다. `hot_standby_feedback`을 켠 복제본은 자기에게 걸린 긴 쿼리의 xmin을 주 서버에 알립니다. 슬롯을 쓰면 그 값이 `slot` 줄에, 슬롯이 없으면 `standby` 줄에 나옵니다.

맨 위 줄의 age가 앞에서 본 데이터베이스 age에 가까우면 그 항목이 freeze를 막고 있습니다.

## 막힌 원인부터 풀고 VACUUM을 돌립니다

공식 문서는 앞의 세 원인을 먼저 정리하라고 합니다. 세 작업 모두 되돌릴 수 없으니 이름을 두 번 확인합니다.

준비된 트랜잭션은 `pg_prepared_xacts`의 `database` 열에 적힌 데이터베이스에 접속해 `ROLLBACK PREPARED 'gid'`나 `COMMIT PREPARED 'gid'`로 끝냅니다. 긴 트랜잭션은 `pg_terminate_backend(pid)`로 세션을 끊습니다. 복제본의 긴 쿼리는 그 복제본에 접속해 끝냅니다.

> [!WARNING]
> `pg_drop_replication_slot('이름')`으로 지운 슬롯을 아직 쓰는 복제본이 있으면 그 복제본을 다시 만들어야 할 수 있습니다. 슬롯 이름에 해당하는 서버가 정말 없어졌는지 먼저 확인합니다.

원인을 풀었으면 같은 `psql`에서 강제 autovacuum이 이미 도는지 봅니다. `started_by` 열은 19부터 있고, 18 이하에서는 앞의 쿼리 이름으로 구분합니다.

```sql
SELECT pid, relid::regclass, phase, heap_blks_scanned, heap_blks_total, started_by
FROM pg_stat_progress_vacuum;
```

`autovacuum_wraparound`로 도는 테이블에 다시 `VACUUM`을 걸면 앞의 작업이 끝날 때까지 기다리기만 합니다. 같은 `psql`에서 `SKIP_LOCKED`를 붙여 데이터베이스 전체에 `VACUUM`을 겁니다. 바로 잠글 수 없는 테이블은 건너뛰므로 그 테이블은 강제 autovacuum의 진행률을 지켜봅니다.

```sql
VACUUM (SKIP_LOCKED);
```

superuser가 아니면 시스템 카탈로그를 건너뛰어 `datfrozenxid`가 올라가지 않습니다. `VACUUM FULL`은 XID가 필요해서 실패하고, `VACUUM FREEZE`는 필요 이상으로 일을 합니다.

16까지는 오류의 HINT가 서버를 멈추고 single-user 모드로 `VACUUM`하라고 권했습니다. 17부터는 위처럼 데이터베이스 전체 `VACUUM`을 권합니다. 지금 문서는 필요 없는 테이블을 `TRUNCATE`나 `DROP`해서 `VACUUM`을 피하려 할 때만 single-user 모드를 쓰라고 합니다.

Sentry는 2015년 7월 20일 이 상태로 미국 업무 시간 대부분 동안 멈췄습니다. 회고에 따르면 autovacuum을 3시간 가까이 기다렸지만 아주 큰 테이블 하나가 끝나지 않았습니다. single-user 모드에서 그 테이블을 비우자 5분 뒤 서비스가 돌아왔습니다.

## 새 XID를 받는지 확인합니다

`VACUUM`이 끝나면 같은 `psql`에서 XID를 하나 받아 봅니다. `pg_current_xact_id()`는 XID가 없으면 새로 받으므로 막혀 있으면 처음의 오류가 납니다.

```sql
SELECT pg_current_xact_id() IS NOT NULL AS xid_ok;
```

`psql` 기본 출력 형식으로는 다음과 같습니다.

```text
 xid_ok
--------
 t
(1 row)
```

건너뛴 테이블의 강제 autovacuum까지 끝나면 같은 `psql`에서 앞의 4억 기준 쿼리를 다시 실행합니다. 공식 문서에 따르면 모든 페이지를 훑은 `VACUUM` 뒤 테이블 age는 `vacuum_freeze_min_age`(기본 5천만)를 조금 넘는 값 이하로 내려갑니다. 다른 데이터베이스가 기준을 넘지 않았다면 결과는 0줄입니다. 남은 데이터베이스가 있으면 거기서도 같은 순서를 밟습니다.

```text
 datname | age
---------+-----
(0 rows)
```
