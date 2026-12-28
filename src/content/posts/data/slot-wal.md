---
title: "복제본을 껐는데 왜 주 서버 디스크가 찰까"
description: "PostgreSQL에서 복제본이 멈춘 동안 주 서버가 남겨 둔 변경 기록의 양을 가늠하고, 같은 슬롯으로 복제를 이어 갈 수 있는지 확인합니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "영구 복제 슬롯을 쓰는 복제본을 꺼도 주 서버는 복제본이 나중에 받을 변경 기록(WAL)을 남겨 둡니다."
  - "기본 설정에서는 슬롯이 보관할 수 있는 WAL의 양에 제한이 없어, 쓰기가 계속되면 주 서버의 디스크가 찰 수 있습니다."
  - "체크포인트 때 `max_slot_wal_keep_size` 한도를 넘어 필요한 WAL이 지워지면 같은 슬롯으로 복제를 이어 갈 수 없습니다."
tags: [PostgreSQL, 복제 슬롯, WAL, pg_wal, restart_lsn, max_slot_wal_keep_size]
needs: [replica-visibility]
next: [pitr-window, failover-data-loss]
sources:
  - { t: "PostgreSQL 19, 물리 복제 슬롯과 복제본의 재접속", u: "https://www.postgresql.org/docs/19/warm-standby.html" }
  - { t: "PostgreSQL 19, pg_replication_slots의 위치와 상태", u: "https://www.postgresql.org/docs/19/view-pg-replication-slots.html" }
  - { t: "PostgreSQL 19, 복제 슬롯의 WAL 보관 한도", u: "https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-MAX-SLOT-WAL-KEEP-SIZE" }
  - { t: "PostgreSQL 19, 체크포인트와 WAL 파일 재사용", u: "https://www.postgresql.org/docs/19/wal-configuration.html" }
  - { t: "PostgreSQL 19 시험 코드, WAL 보관 한도를 넘긴 복제본의 재접속", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/test/recovery/t/019_replslot_limit.pl" }
---

주문 내역 조회를 맡은 복제 서버를 점검하느라 잠시 껐습니다. 주 서버는 평소처럼 주문을 받습니다. 그런데 디스크에 빈자리가 얼마 없다는 경고가 주 서버에서 뜹니다. 가장 빠르게 커지는 폴더는 `pg_wal`입니다.

## 복제본을 꺼도 주 서버에 슬롯이 남습니다

PostgreSQL은 [데이터를 어떻게 바꿨는지 적은 기록](/posts/page-cache-fsync/)을 `pg_wal` 폴더에 저장합니다. 이 기록이 WAL입니다. 복제본을 다시 켜면 꺼져 있던 동안의 WAL을 받아야 밀린 주문을 반영할 수 있습니다.

주 서버는 복제본마다 어디서부터 WAL을 남겨 둬야 하는지 **물리 복제 슬롯**에 기록할 수 있습니다. 영구 슬롯은 복제본이 연결을 끊어도 남습니다.

[PostgreSQL 19](https://www.postgresql.org/support/versioning/) 주 서버에 [비동기 복제본](/posts/replica-visibility/) 한 대가 직접 연결돼 있었다고 해 봅니다. 복제본은 점검 전까지 `primary_slot_name`에 지정한 영구 슬롯 `rep1`을 쓰고 있었습니다. 이미 이런 환경이 있다면 복제본을 끄지 않고도 주 서버에서 슬롯을 조회할 수 있습니다.

내 PC의 터미널에서 SQL을 실행하는 도구인 `psql`로 주 서버에 접속합니다. 주소와 계정, 데이터베이스 이름은 접속할 환경에 맞춥니다. [`psql`](https://www.postgresql.org/docs/19/app-psql.html)의 `-X`는 시작 설정 파일을 건너뛰고 `--csv`는 결과를 쉼표로 구분합니다.

```bash
psql -X --csv -h primary.example.com -U app -d shop
```

슬롯 목록인 `pg_replication_slots`에서 영구 물리 슬롯만 고릅니다. 마지막 열 `gap_mib`는 슬롯이 기억하는 위치부터 주 서버가 WAL을 쓴 위치까지의 거리입니다. 주 서버에 연결한 `psql`에서 다음 SQL을 1분 간격으로 두 번 실행합니다.

```sql
SELECT slot_name, active, wal_status,
       trunc(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) / 1048576) AS gap_mib
FROM pg_replication_slots
WHERE slot_type = 'physical' AND NOT temporary;
```

PostgreSQL은 WAL을 세그먼트라는 파일로 나눠 씁니다. [파일 하나의 기본 크기](https://www.postgresql.org/docs/19/wal-internals.html)는 16MiB입니다. 첫 조회 때 한 파일 분량이 밀렸다고 해 봅니다. 1분 사이에 세 파일 분량이 더 쌓이면 차이는 `16 × 4 = 64`MiB입니다.

다음은 [공식 문서의 슬롯 상태](https://www.postgresql.org/docs/19/view-pg-replication-slots.html)와 `psql`의 CSV 형식을 따른 예시입니다.

```csv
slot_name,active,wal_status,gap_mib
rep1,f,reserved,16
slot_name,active,wal_status,gap_mib
rep1,f,reserved,64
```

`active`가 두 번 다 `f`입니다. 지금 이 슬롯으로 WAL을 받는 복제본이 없다는 뜻입니다. 그런데 `wal_status`는 여전히 `reserved`입니다. **연결은 끊겼어도 복제본에 보낼 WAL은 주 서버에 남아 있습니다.** [`reserved`](https://www.postgresql.org/docs/19/view-pg-replication-slots.html)는 남겨 둔 WAL이 `max_wal_size` 안에 있다는 뜻입니다. 이 크기를 넘으면 `extended`로 바뀌지만 파일은 계속 남습니다.

## 한쪽 끝만 움직이면 간격이 벌어집니다

WAL에서 바이트 단위로 센 위치를 LSN이라고 합니다. 복제본에 아직 필요할 수 있는 WAL 중 가장 오래된 기록의 위치가 `restart_lsn`입니다.

복제본은 WAL을 어디까지 디스크에 동기화했는지 주 서버에 알립니다. 주 서버는 [이 위치를 기준으로 물리 슬롯의 `restart_lsn`을 갱신합니다](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/replication/walsender.c#L2502-L2643). 복제본이 꺼져 있으면 주 서버는 새 위치를 알 수 없습니다. 그동안 주문이 들어올 때마다 주 서버의 쓰기 위치만 앞으로 나아갑니다.

앞의 SQL에서 [`pg_current_wal_lsn()`은 주 서버가 WAL을 쓴 위치](https://www.postgresql.org/docs/19/functions-admin.html)입니다. `pg_wal_lsn_diff()`는 이 위치에서 `restart_lsn`을 뺀 값을 바이트로 돌려줍니다. 1MiB는 1,024 × 1,024 = 1,048,576바이트입니다. 이 수로 나누고 `trunc`로 소수점 아래를 버렸습니다.

```spans
title: 복제본을 꺼 둔 동안과 다시 연결한 뒤의 WAL 위치
desc: "기본 설정의 영구 물리 슬롯입니다. 점검 중의 `restart_lsn`을 0으로 놓았습니다."
axis: { from: 0, to: 80, step: 16, unit: MiB }
rows:
  - t: 첫 조회
    bars: [{ from: 0, to: 16, t: 16MiB, tone: blue }]
  - t: 두 번째 조회
    bars: [{ from: 0, to: 64, t: 64MiB, tone: orange }]
  - t: 재연결 뒤
    bars: [{ from: 64, to: 80, t: 16MiB, tone: green }]
foot: "각 막대의 왼쪽 끝이 그때의 `restart_lsn`, 오른쪽 끝이 주 서버의 현재 쓰기 위치입니다."
```

이 간격을 그대로 `pg_wal` 폴더 크기로 보면 안 됩니다. 가령 `restart_lsn`이 파일 한가운데 있으면 주 서버는 앞쪽 절반도 함께 남겨 둡니다. WAL을 파일 단위로 정리하기 때문입니다.

슬롯이 여러 개여도 각 슬롯의 `gap_mib`를 더할 필요는 없습니다. 주 서버는 [여러 슬롯의 `restart_lsn` 중 가장 오래된 위치를 기준으로](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/replication/slot.c#L1306-L1369) WAL을 남깁니다. 두 번째 조회 때 다른 복제본도 최근 16MiB를 받지 못했다고 해 봅니다. 이 구간은 `rep1`에 필요한 64MiB에 이미 포함됩니다.

## 한도를 넘는 순간에 파일이 사라질까

주 서버가 슬롯의 보관 한도를 적용하는 시점은 **체크포인트**입니다. PostgreSQL은 이때 변경 내용을 데이터 파일에 쓰고 장애가 나면 WAL을 어디서부터 읽을지 기록합니다. 그런 다음 오래된 WAL 파일 중 어디까지 정리할 수 있는지 따집니다.

주 서버에 연결한 같은 `psql`에서 슬롯의 보관 한도를 확인합니다.

```sql
SHOW max_slot_wal_keep_size;
```

[PostgreSQL 19의 기본값](https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-MAX-SLOT-WAL-KEEP-SIZE)을 `psql`에서 CSV로 출력하면 다음과 같습니다.

```csv
max_slot_wal_keep_size
-1
```

`-1`은 크기 제한이 없다는 뜻입니다. 주 서버 자신은 체크포인트가 끝난 WAL을 장애 복구에 더 쓰지 않습니다. 하지만 복제본은 그 WAL을 아직 받지 못했을 수 있습니다. 주 서버는 이 파일들을 남겨 두고 새 파일에 WAL을 씁니다. 점검이 길어지면 이렇게 쌓인 파일이 디스크를 가득 채울 수 있습니다.

[PostgreSQL 13부터](https://www.postgresql.org/docs/13/release-13.html) `max_slot_wal_keep_size`로 슬롯이 보관할 WAL의 양을 제한할 수 있습니다. 한도를 두면 주 서버는 체크포인트 때 `restart_lsn`이 현재 위치에서 얼마나 뒤처졌는지 봅니다. 차이가 한도를 넘으면 복제본에 필요한 파일까지 정리할 수 있습니다. [PostgreSQL 18부터](https://www.postgresql.org/docs/18/release-18.html)는 [`idle_replication_slot_timeout`](https://www.postgresql.org/docs/19/runtime-config-replication.html#GUC-IDLE-REPLICATION-SLOT-TIMEOUT)으로 정한 시간보다 오래 쓰지 않은 슬롯을 체크포인트 때 무효로 만들 수도 있습니다. 단위 없이 쓰면 초이고, 기본값 `0`은 이 기능을 꺼 둔 상태를 뜻합니다. 한도를 두었다면 `safe_wal_size` 열을 감시합니다. 이 슬롯이 `lost`가 되기 전까지 더 쓸 수 있는 WAL 바이트 수이고, 한도가 `-1`이면 NULL입니다.

한도를 넘어도 다음 체크포인트 전까지는 파일이 남아 있을 수 있습니다. 또 [별도 보관소로 복사](/posts/pitr-window/)하도록 설정했다면 복사를 마칠 때까지 파일을 지울 수 없습니다. 그래서 슬롯에 한도를 둬도 `pg_wal` 전체가 그 크기에서 멈추지는 않습니다.

## 파일이 남아 있을 때와 사라진 뒤가 다릅니다

[PostgreSQL 19의 복제 시험](https://github.com/postgres/postgres/blob/REL_19_0/src/test/recovery/t/019_replslot_limit.pl#L15-L253)에서는 세그먼트 크기를 1MiB로 줄였습니다. 슬롯의 WAL 보관 한도는 6MiB로 정했습니다. 설정에는 `6MB`라고 씁니다. [PostgreSQL 설정에서 `MB`는 1,024 × 1,024바이트](https://www.postgresql.org/docs/19/config-setting.html)입니다.

첫 번째 시험에서는 `wal_status`가 `unreserved`일 때 복제본을 켰습니다. `unreserved`는 필요한 파일 중 일부가 다음 체크포인트 때 정리될 수 있다는 뜻입니다. 복제본은 그 전에 다시 연결돼 밀린 WAL을 받았습니다.

두 번째 시험에서는 주 서버가 체크포인트 때 필요한 파일을 정리한 뒤에 복제본을 켰습니다. 이번에는 같은 슬롯으로 연결하지 못했습니다.

[PostgreSQL 17부터](https://www.postgresql.org/docs/17/release-17.html) 슬롯을 쓸 수 없게 된 이유도 조회할 수 있습니다. 주 서버에 연결한 `psql`에서 `rep1` 자리에 점검 중인 슬롯 이름을 넣어 확인합니다.

```sql
SELECT slot_name, wal_status, invalidation_reason
FROM pg_replication_slots
WHERE slot_name = 'rep1';
```

시험 코드에서 확인한 상태와 오류 원인을 [공식 문서의 열 이름](https://www.postgresql.org/docs/19/view-pg-replication-slots.html)에 맞춰 `psql`의 CSV 형식으로 적은 예시입니다.

```csv
slot_name,wal_status,invalidation_reason
rep1,lost,wal_removed
```

`lost`는 이 슬롯을 더 쓸 수 없다는 뜻입니다. 마지막 열의 `wal_removed`를 보면 복제에 필요한 WAL이 지워졌습니다. 슬롯을 새로 만들어도 빠진 WAL은 돌아오지 않습니다.

복제본이 별도 보관소에서 빠진 구간을 읽을 수 있다면 그 기록으로 따라잡을 수 있습니다. [필요한 WAL을 어디서도 구할 수 없다면](https://www.postgresql.org/docs/19/warm-standby.html) 주 서버의 데이터 파일을 통째로 복사해 새 물리 백업을 만듭니다. 이 백업으로 복제본을 다시 구성해야 합니다.

## 점검이 끝나면 간격이 줄어드는지 봅니다

한도를 두지 않은 첫 예로 돌아갑니다. 복제본을 꺼 둔 1분 동안 두 위치의 차이가 `64 - 16 = 48`MiB 늘었습니다. 이 속도로 30분 더 점검하면 WAL이 `48 × 30 = 1,440`MiB 더 쌓입니다. [`max_wal_size`의 기본값 1GB](https://www.postgresql.org/docs/19/runtime-config-wal.html#GUC-MAX-WAL-SIZE)를 넘으므로 그때 조회하면 `wal_status`는 `extended`입니다. 점검을 연장하기 전에 이 예상치와 `pg_wal`이 있는 디스크의 남은 공간을 비교합니다.

여기서는 두 번째 조회 직후 점검을 마치고 복제본을 다시 켰다고 해 봅니다. 주 서버가 WAL을 한 파일 분량 더 쓰면 그림에서 쓰기 위치는 `64 + 16 = 80`MiB입니다. 그사이 복제본이 64MiB 지점까지 디스크에 동기화했다고 알립니다.

주 서버에 연결한 `psql`에서 처음에 쓴 SQL로 `gap_mib`를 다시 조회합니다. [물리 슬롯의 갱신 방식](https://github.com/postgres/postgres/blob/REL_19_0/src/test/recovery/t/019_replslot_limit.pl#L47-L52)을 바탕으로 작성한 `psql`의 CSV 출력 예시입니다.

```csv
slot_name,active,wal_status,gap_mib
rep1,t,reserved,16
```

`active`가 `t`로 바뀌었으니 복제본이 슬롯을 다시 쓰고 있습니다. 두 위치의 차이도 `80 - 64 = 16`MiB로 줄었습니다. 주 서버가 새로 쓰는 속도보다 복제본이 밀린 WAL을 받는 속도가 더 빨랐습니다.

이때도 디스크의 빈자리가 곧바로 늘지 않을 수 있습니다. 주 서버는 더 이상 필요 없는 WAL 파일을 지우기도 하고, 이름을 바꿔 다음 WAL을 쓰는 데 [재사용하기도 합니다](https://www.postgresql.org/docs/19/wal-configuration.html).
