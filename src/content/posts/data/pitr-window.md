---
title: "오후 2시 3분에 지운 주문, 정오 백업으로 살릴 수 있을까"
description: "PostgreSQL 19에서 같은 백업을 두 번 복구해 설정 한 줄에 따라 어떤 주문이 살아나는지 비교합니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "삭제 전에 끝난 물리 백업과 백업 시작부터 삭제 확정까지 끊김 없이 이어지는 변경 기록(WAL)이 필요합니다."
  - "PostgreSQL 19에서 `recovery_target_time`에 삭제를 확정한 시각과 시간대를 정확히 적습니다."
  - "`recovery_target_inclusive`를 `off`로 두면 그 시각보다 먼저 확정한 주문은 살리고 삭제는 뺍니다."
tags: [PostgreSQL, PITR, WAL, 물리 백업, 시점 복구]
needs: [backup-restore, page-cache-fsync]
next: [slot-wal, postmortem]
sources:
  - { t: "PostgreSQL 19 매뉴얼, WAL 보관과 시점 복구", u: "https://www.postgresql.org/docs/19/continuous-archiving.html" }
  - { t: "PostgreSQL 19 매뉴얼, 복구 목표와 도달했을 때의 동작", u: "https://www.postgresql.org/docs/19/runtime-config-wal.html#RUNTIME-CONFIG-WAL-RECOVERY-TARGET" }
  - { t: "PostgreSQL 19 소스, 목표 시각과 WAL 기록 시각을 비교하는 조건", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/transam/xlogrecovery.c#L2610-L2682" }
  - { t: "PostgreSQL 19 매뉴얼, 트랜잭션 번호와 커밋 시각 조회", u: "https://www.postgresql.org/docs/19/functions-info.html" }
  - { t: "PostgreSQL 19 매뉴얼, WAL 파일 전환과 복구 일시 정지 확인", u: "https://www.postgresql.org/docs/19/functions-admin.html" }
---

쇼핑몰에서 낮 12시에 백업을 마쳤습니다. 오후 2시 3분에 102번 주문이 들어왔습니다. 마침 시험 주문을 정리하던 프로그램이 새 주문까지 지웠습니다. 정오에 만든 백업에도 102번은 없습니다.

## 1초 전으로 돌리면 주문도 빠집니다

주문을 받은 시각도 지운 시각도 초 단위로 보면 오후 2시 3분 0초입니다. 삭제를 피하려고 2시 2분 59초로 돌아가면 주문을 받기 전입니다.

주문 내역은 한국 시각으로, 서버 로그는 협정 세계시(UTC)로 남긴다고 해 봅니다. 리눅스 PC의 Bash에서 GNU `date`로 주문 시각과 삭제 시각을 차례로 UTC로 바꿉니다.

```console
$ date -u -d '2026-12-24 14:03:00.200 +09:00' '+%F %T.%3N %Z'
2026-12-24 05:03:00.200 UTC
$ date -u -d '2026-12-24 14:03:00.800 +09:00' '+%F %T.%3N %Z'
2026-12-24 05:03:00.800 UTC
```

`+09:00`은 한국 시각이 UTC보다 9시간 앞선다는 뜻입니다. 서버 로그에서 찾을 시각은 오전 5시 3분입니다. 초 뒤의 `.200`과 `.800`을 보면 주문을 받고 지우기까지 0.6초밖에 걸리지 않았습니다.

## 정오 백업에 오후 기록을 이어 붙입니다

PostgreSQL은 데이터 파일을 바꾸기 전에 [무엇을 바꿀지 로그에 먼저 적습니다](/posts/page-cache-fsync/). 이 로그가 WAL입니다. 주문을 넣은 기록도 지운 기록도 WAL에 남습니다.

복구의 출발점은 서버가 관리하는 데이터 파일을 통째로 복사한 **물리 백업(base backup)**입니다. [백업 복구 실습](/posts/backup-restore/)에서 쓴 `pg_dump`는 표의 구조와 데이터를 따로 꺼내 담습니다. 그 파일에는 WAL을 적용할 수 없습니다.

```timeline
title: 정오에 끝난 물리 백업으로 102번을 살리는 순서
desc: 한국 시각 기준입니다. 백업 시작부터 삭제 확정 기록까지 WAL이 끊김 없이 있어야 합니다.
events:
  - at: "11:55"
    t: 물리 백업 시작
    d: 101번이 이미 있습니다.
    tone: blue
  - at: "12:00"
    t: 물리 백업 완료
    d: 복구 목표는 이 뒤로 잡습니다.
    tone: blue
  - at: "14:03:00.200"
    t: 102번 주문 확정
    d: WAL을 읽어 주문을 반영합니다.
    tone: green
  - at: "14:03:00.800"
    t: 102번 삭제 확정
    d: 이 기록을 읽고 적용하기 전에 멈춥니다.
    tone: red
  - at: "14:04"
    t: 103번 주문 확정
    d: 원본에만 남습니다.
    tone: gray
```

백업을 뜨는 동안에도 주문은 들어옵니다. 주문 내역 파일은 주문을 받기 전에 복사하고 결제 내역 파일은 받은 뒤에 복사할 수 있습니다. 그래서 백업을 마친 정오부터 WAL을 모으면 늦습니다. 백업을 시작한 11시 55분부터 기록이 있어야 주문 내역에도 빠진 변경을 반영할 수 있습니다.

이 사본에 WAL을 순서대로 적용하다 원하는 지점에서 멈추는 방법이 시점 복구(PITR)입니다. 그림에서 11시 58분으로 돌아가려면 그보다 앞서 끝난 백업을 써야 합니다. 또 중간에 필요한 WAL 파일 하나를 잃어버리면 그 뒤의 파일만으로는 빈 구간을 건너뛸 수 없습니다.

## 삭제를 확정한 시각을 기준으로 삼습니다

데이터베이스에서 한꺼번에 확정하거나 취소할 작업 묶음을 트랜잭션이라고 합니다. 작업을 확정하는 일이 커밋입니다. 삭제 명령을 보낸 뒤 커밋까지 시간이 걸릴 수 있습니다. 그 사이에 다른 손님의 결제가 먼저 커밋될 수도 있습니다.

복구용 서버가 WAL에서 102번을 지운 기록을 읽어도 아직 102번은 조회됩니다. [삭제를 커밋한 기록까지 적용해야](https://www.postgresql.org/docs/19/hot-standby.html) 그 뒤에 조회한 목록에서 102번이 사라집니다.

그림에서 삭제를 커밋한 시각은 한국 시각으로 `14:03:00.800`입니다. PostgreSQL 19에서 복구할 사본의 설정 파일 `postgresql.conf`에 다음 두 줄을 넣습니다.

```ini
recovery_target_time = '2026-12-24 14:03:00.800+09:00'
recovery_target_inclusive = off
```

첫 줄에는 삭제를 커밋한 시각을 소수점 아래까지 그대로 씁니다. [시간대를 생략하면](https://www.postgresql.org/docs/19/datatype-datetime.html#DATATYPE-DATETIME-INPUT-TIME-STAMPS) 같은 시각을 입력해도 서버의 `TimeZone` 설정에 따라 실제 복구 시점이 달라질 수 있습니다. 커밋 시각은 마이크로초까지 기록되므로 로그나 `pg_waldump`에 나온 값을 자르지 않고 씁니다. 실제 값이 `.800123`인데 `.800`만 적으면 아래 표의 `on`에서도 삭제 커밋이 목표보다 늦은 기록이 되어 102번이 남습니다.

둘째 줄에서는 목표 시각과 **정확히 같은 시각**에 커밋한 변경 사항을 복구에 반영할지 정합니다. PostgreSQL은 WAL을 순서대로 읽으며 커밋이나 취소 기록에 찍힌 시각을 목표와 비교합니다.

| 삭제 커밋 시각이 목표일 때 | 멈출 위치 | 102번 |
| --- | --- | --- |
| `off` | 목표와 같거나 더 늦은 첫 커밋·취소 기록 직전 | 남음 |
| `on`(기본값) | 목표보다 늦은 첫 커밋·취소 기록 직전 | 지워짐 |

삭제를 빼더라도 삭제를 확정한 기록까지 읽을 수 있어야 합니다. 기본값 `on`에서는 삭제까지 반영하고 그보다 늦은 기록을 만나야 멈춥니다. [PostgreSQL 13부터](https://www.postgresql.org/docs/13/release-13.html) 지정한 목표에 닿기 전에 WAL이 끝나면 오류를 내고 서버가 멈춥니다.

> [!WARNING]
> 주문과 삭제의 커밋 시각이 소수점 아래까지 같으면 `off`에서 둘 다 빠질 수 있습니다. 이때 삭제 트랜잭션 번호를 안다면 `recovery_target_time` 대신 `recovery_target_xid`에 그 번호를 씁니다. `recovery_target_inclusive`는 `off`로 둡니다. 그러면 WAL에서 삭제 커밋보다 앞선 주문을 살릴 수 있습니다.

## 백업 뒤에 주문을 넣고 지워 봅니다

도커 컨테이너 하나에서 PostgreSQL 19 서버를 원본과 복구용으로 나눠 띄웁니다. 오후 2시까지 기다릴 필요는 없습니다. 실습에서 실제로 삭제를 커밋한 시각을 읽어 복구에 씁니다.

도커를 쓸 수 있는 PC의 Bash에서 빈 폴더를 만듭니다. 아래부터 같은 터미널에서 실습 파일 `drill.sh`를 세 번에 나눠 작성합니다.

```bash
work=$(mktemp -d /tmp/pitr.XXXXXXXX) && cd "$work" &&
cat > drill.sh <<'SCRIPT'
set -eu
work=$(mktemp -d /tmp/orders.XXXXXXXX) || exit 1
cd "$work" || exit 1
export PGHOST="$work" PGPORT=5432
mkdir wal
initdb -D original --auth-local=peer --auth-host=scram-sha-256 > init.log
cat >> original/postgresql.conf <<CONF
listen_addresses = ''
unix_socket_directories = '$work'
wal_level = replica
archive_mode = on
archive_command = 'cp %p ../wal/%f.part && mv ../wal/%f.part ../wal/%f'
track_commit_timestamp = on
CONF
pg_ctl -s -D original -l "$work/original.log" -w start
sql() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
orders() { sql -p "$1" -c 'SELECT array_agg(id ORDER BY id) FROM orders'; }
sql -c 'CREATE TABLE orders (id integer PRIMARY KEY)'
sql -c 'INSERT INTO orders VALUES (101)'
pg_basebackup -D base -X none -c fast
SCRIPT
```

원본 서버는 네트워크 접속을 받지 않습니다. 컨테이너 안에서 `psql`로 SQL을 실행합니다. `archive_command`는 다 쓴 WAL 파일을 `wal` 폴더에 복사합니다. `%p`는 원본 경로, `%f`는 파일 이름입니다. 복사가 끝나야 이름에서 `.part`를 뗍니다.

101번만 있을 때 [`pg_basebackup`](https://www.postgresql.org/docs/19/app-pgbasebackup.html)으로 물리 백업을 만듭니다. `-X none`을 주면 백업에 WAL을 넣지 않습니다. 복구할 때 따로 보관한 WAL을 읽게 하려는 겁니다.

삭제 시각을 알아내려고 `\gset`으로 삭제 트랜잭션 번호를 `tx`에 담습니다. 커밋한 뒤 그 번호로 시각을 찾아 `target`에 저장합니다. 같은 PC의 작업 폴더에서 102번을 넣고 지우는 부분을 덧붙입니다.

```bash
cat >> drill.sh <<'SCRIPT'
sql -c 'INSERT INTO orders VALUES (102)'
printf '삭제 전 '
orders 5432
target=$(sql <<'SQL'
SET TIME ZONE 'Asia/Seoul';
BEGIN;
SELECT pg_current_xact_id()::xid AS tx \gset
DELETE FROM orders WHERE id = 102;
COMMIT;
SELECT pg_xact_commit_timestamp(:'tx'::xid);
SQL
)
test -n "$target"
sql -c 'INSERT INTO orders VALUES (103)'
printf '현재 원본 '
orders 5432
segment=$(sql -c 'SELECT pg_walfile_name(pg_switch_wal())')
SECONDS=0
until test -f "wal/$segment"; do
  if (( SECONDS >= 60 )); then exit 1; fi
  sleep 1
done
SCRIPT
```

[`track_commit_timestamp`](https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-TRACK-COMMIT-TIMESTAMP)의 기본값은 `off`입니다. 사고 뒤에 켜도 `pg_xact_commit_timestamp()`로 예전 커밋 시각을 알아낼 수는 없습니다. 실습에서는 원본을 처음 띄울 때부터 켜 뒀습니다.

켜 두지 않은 서버라면 보관한 WAL 파일을 [`pg_waldump`](https://www.postgresql.org/docs/19/pgwaldump.html)로 읽어 삭제 트랜잭션의 커밋 시각을 찾습니다. `--rmgr=Transaction`을 주면 트랜잭션 기록만 나옵니다. 각 줄의 `tx:`가 트랜잭션 번호이고, 커밋 기록의 `desc:`에는 `COMMIT` 뒤에 [커밋 시각](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/rmgrdesc/xactdesc.c#L340-L345)이 찍힙니다. 102번을 지운 `Heap` 기록의 `tx:` 번호와 같은 번호의 `COMMIT` 줄을 찾습니다.

103번은 삭제 뒤에 들어온 주문입니다. 이 주문을 커밋한 기록이 있어야 `on`으로 복구할 때도 목표보다 늦은 시각을 만납니다.

주문이 드물면 WAL 파일 하나를 다 쓰는 데 오래 걸립니다. 그래서 103번까지 넣고 `pg_switch_wal()`을 호출해 새 파일로 넘어갑니다. 쓰던 파일을 보관 폴더에 복사할 때까지 기다린 뒤 복구를 시작합니다.

## 같은 백업을 두 번 복구합니다

복구용 서버는 `restore_command`로 보관 폴더에서 필요한 WAL 파일을 가져옵니다. [PostgreSQL 12부터](https://www.postgresql.org/docs/12/release-12.html) 복구 설정은 `postgresql.conf`에 씁니다. 데이터 폴더에 `recovery.signal` 파일을 만들고 서버를 띄우면 복구가 시작됩니다.

원본은 5432번, 복구용은 5433번 포트를 씁니다. 복구용 서버를 한 번씩 새로 띄워 `on`과 `off`를 비교합니다. 같은 PC의 작업 폴더에서 마지막 부분을 덧붙입니다.

```bash
cat >> drill.sh <<'SCRIPT'
for mode in on off; do
  cp -a base "$mode"
  cat >> "$mode/postgresql.conf" <<CONF
port = 5433
archive_mode = off
restore_command = 'cp ../wal/%f %p'
recovery_target_time = '$target'
recovery_target_inclusive = $mode
hot_standby = on
recovery_target_action = 'pause'
CONF
  touch "$mode/recovery.signal"
  pg_ctl -s -D "$mode" -l "$work/$mode.log" -w start
  SECONDS=0
  while true; do
    state=$(sql -p 5433 -c 'SELECT pg_get_wal_replay_pause_state()')
    if [ "$state" = paused ]; then break; fi
    if (( SECONDS >= 60 )); then exit 1; fi
    sleep 1
  done
  printf '%s %s ' "$mode" "$state"
  orders 5433
  pg_ctl -s -D "$mode" -w stop
done
pg_ctl -s -D original -w stop
SCRIPT
```

`hot_standby = on`이면 복구 중에도 읽기 전용으로 접속할 수 있습니다. 접속에 성공했어도 WAL을 더 읽는 중일 수 있습니다. 그래서 목표에서 잠시 멈추도록 `pause`를 지정했습니다.

[PostgreSQL 14부터](https://www.postgresql.org/docs/14/release-14.html) `pg_get_wal_replay_pause_state()`로 실제로 멈췄는지 확인할 수 있습니다. `pause requested`는 일시 정지를 요청한 상태입니다. `paused`가 나올 때까지 기다렸다가 주문을 읽습니다.

같은 PC의 작업 폴더에서 완성한 파일을 컨테이너 안의 Bash로 보냅니다. 실행이 끝나면 컨테이너와 실습용 데이터가 함께 사라집니다.

```bash
docker run --rm -i --network none --user postgres \
  --entrypoint bash postgres:19 -s < drill.sh
```

네 번 모두 `orders`로 주문 번호를 작은 순서대로 모읍니다. 아래는 실습의 주문 번호와 상태를 PostgreSQL 공식 문서의 [배열 출력 형식](https://www.postgresql.org/docs/19/arrays.html#ARRAYS-IO)과 [psql 옵션](https://www.postgresql.org/docs/19/app-psql.html)에 맞춰 적은 예상 결과입니다. 첫 줄은 백업이 끝날 때 서버가 `pg_basebackup`에 보내는 [알림](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/transam/xlog.c#L9545-L9592)입니다. 백업에 필요한 WAL 파일이 보관 폴더에 다 복사됐다는 뜻입니다.

```console
NOTICE:  all required WAL segments have been archived
삭제 전 {101,102}
현재 원본 {101,103}
on paused {101}
off paused {101,102}
```

넷째 줄과 마지막 줄 모두 `paused`입니다. 같은 시각을 지정했는데 `on`에서는 101번만 남았습니다. `off`에서는 정오 백업에 없던 102번도 살아나서 둘째 줄과 주문 번호가 같습니다.

> [!WARNING]
> 셋째 줄의 103번은 두 복구 사본에 모두 없습니다. 시점 복구는 한 서버가 관리하는 데이터베이스 전체를 함께 되돌립니다. 사본으로 원본을 교체하면 삭제 뒤에 받은 103번을 잃습니다. 102번만 살릴 때는 사본에서 해당 주문과 결제 내역을 찾아 원본과 대조한 뒤 빠진 내용을 옮깁니다.
