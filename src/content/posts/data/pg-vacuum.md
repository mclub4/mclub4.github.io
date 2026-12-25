---
title: "주문을 절반이나 지웠는데 왜 테이블 파일은 그대로일까"
description: "PostgreSQL에서 주문을 지운 자리에 새 주문을 넣어 보고, 같은 테이블에서 다시 쓸 수 있는 공간과 운영체제에 돌려준 공간을 구분합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PostgreSQL의 `DELETE`는 행을 지운 것으로 표시만 합니다. 어느 트랜잭션도 그 행을 볼 수 없게 된 뒤 `VACUUM`이 그 자리를 정리합니다."
  - "일반 `VACUUM`은 같은 테이블에서 빈자리를 다시 쓰게 하고, 기본 설정에서는 잠금을 얻으면 파일 끝의 빈 페이지를 잘라 낼 수도 있습니다."
  - "`VACUUM FULL`은 남은 행을 새 파일에 모아 공간을 운영체제에 돌려주지만, 추가 디스크 공간이 필요하고 작업 중 해당 테이블의 읽기와 쓰기가 막힙니다."
tags: [PostgreSQL, VACUUM, VACUUM FULL, autovacuum, pg_relation_size]
needs: [pg-snapshot]
next: [slot-wal, pg-xid-wraparound]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 죽은 행 버전과 디스크 공간 회수", u: "https://www.postgresql.org/docs/19/routine-vacuuming.html" }
  - { t: "PostgreSQL 19 매뉴얼, VACUUM과 VACUUM FULL이 거는 잠금", u: "https://www.postgresql.org/docs/19/explicit-locking.html" }
  - { t: "PostgreSQL 19 매뉴얼, VACUUM의 TRUNCATE와 FULL 옵션", u: "https://www.postgresql.org/docs/19/sql-vacuum.html" }
  - { t: "PostgreSQL 19 매뉴얼, pg_relation_size로 파일 크기 재기", u: "https://www.postgresql.org/docs/19/functions-admin.html" }
  - { t: "PostgreSQL 19 매뉴얼, psql의 접속 옵션과 CSV 출력", u: "https://www.postgresql.org/docs/19/app-psql.html" }
---

디스크에 여유가 없어 오래된 주문부터 절반을 지웠습니다. 주문 관리 화면에 나오는 건수도 반으로 줄었습니다. 그런데 주문 테이블 파일은 한 바이트도 줄지 않았습니다.

## 주문 건수와 파일 크기를 나란히 봅니다

내 PC에서 기본 설정으로 실행 중인 PostgreSQL 19 실습 서버를 씁니다. 현재 계정으로 `postgres` 데이터베이스에 접속해 임시 테이블을 만들 수 있어야 합니다. PostgreSQL 17에서도 일반 `VACUUM`과 `VACUUM FULL`은 각각 19와 같은 방식으로 공간을 회수합니다.

내 PC의 터미널에서 PostgreSQL 명령줄 도구인 `psql`로 접속합니다. `-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. `--csv`는 결과의 각 열을 쉼표로 구분합니다.

```bash
psql -X -q --csv -h localhost -d postgres
```

PostgreSQL은 테이블 파일을 같은 크기의 페이지로 나눠 씁니다. 한 페이지의 [기본 크기](https://www.postgresql.org/docs/19/runtime-config-preset.html)는 8,192바이트입니다. 주문 한 건이 한 페이지를 차지하게 만들면 파일 크기를 계산하기 쉽습니다.

방금 연 `psql`에서 주문 번호(`id`)와 메모(`memo`)를 담을 [임시 테이블](https://www.postgresql.org/docs/19/sql-createtable.html)을 만듭니다. 접속을 끊으면 사라지니 끝까지 같은 창을 씁니다.

```sql
CREATE TEMP TABLE orders (
  id integer,
  memo text STORAGE PLAIN DEFAULT repeat('x', 5000)
);
INSERT INTO pg_temp.orders (id) VALUES (1), (2), (3), (4);
```

`pg_temp`를 붙여 이번 접속에서 만든 임시 테이블만 지정합니다. 주문 한 건이 테이블의 한 줄, 곧 한 행입니다. `repeat('x', 5000)`은 메모에 영문자 x를 5,000개 채웁니다. `STORAGE PLAIN`을 지정하면 메모를 압축하지 않고 행 안에 그대로 저장합니다. 두 건이면 메모만 10,000바이트라서 한 페이지에 들어가지 않습니다.

`count(*)`는 조회에 보이는 행을 셉니다. `pg_relation_size`에 테이블 이름만 넘기면 행을 담은 파일의 크기를 바이트로 알려 줍니다. 검색에 쓰는 인덱스는 따로 저장하므로 이 크기에서 빠집니다.

기본 설정에서 아래처럼 `DELETE`를 따로 실행하면 성공하자마자 삭제를 확정합니다. 이렇게 변경을 확정하는 일을 커밋이라고 합니다. 같은 `psql`에서 1번과 2번 주문을 지우기 전후로 건수(`orders`)와 파일 크기(`bytes`)를 봅니다.

```sql
SELECT count(*) AS orders, pg_relation_size('pg_temp.orders') AS bytes
FROM pg_temp.orders;

DELETE FROM pg_temp.orders WHERE id <= 2;

SELECT count(*) AS orders, pg_relation_size('pg_temp.orders') AS bytes
FROM pg_temp.orders;
```

다음은 PostgreSQL 공식 문서의 [페이지 구조](https://www.postgresql.org/docs/19/storage-page-layout.html)와 `psql`의 CSV 형식을 따른 출력 예시입니다.

```csv
orders,bytes
4,32768
orders,bytes
2,32768
```

처음에는 네 건이라서 `4 × 8,192 = 32,768`바이트입니다. 1번과 2번을 지운 뒤에도 파일에는 네 페이지가 남아 있습니다.

## 지운 주문을 아직 읽을 수 있는 사람이 있습니다

이번에는 여러 사람이 함께 쓰는 주문 테이블을 생각해 봅니다. 정산 담당자가 주문 네 건을 읽고 잠시 자리를 비웁니다. [Repeatable Read](/posts/pg-snapshot/)로 시작한 트랜잭션은 그대로 열어 둡니다.

```seq
title: 주문 담당자에게는 두 건, 정산 담당자에게는 네 건
actors: [정산 담당자, PostgreSQL, 주문 담당자]
msgs:
  - { from: 정산 담당자, to: PostgreSQL, t: 첫 조회, d: Repeatable Read }
  - { from: PostgreSQL, to: 정산 담당자, t: 1·2·3·4번, dash: true }
  - { from: 주문 담당자, to: PostgreSQL, t: 1·2번 삭제 후 커밋 }
  - { from: 주문 담당자, to: PostgreSQL, t: 새 트랜잭션에서 조회 }
  - { from: PostgreSQL, to: 주문 담당자, t: 3·4번, dash: true }
  - { from: 정산 담당자, to: PostgreSQL, t: 같은 트랜잭션에서 재조회 }
  - { from: PostgreSQL, to: 정산 담당자, t: 1·2·3·4번, dash: true, tone: orange }
  - { from: 정산 담당자, to: PostgreSQL, t: 트랜잭션 종료 }
  - { note: 1·2번을 볼 수 있는 다른 트랜잭션이 없다면, tone: gray }
  - { note: 1·2번은 정리할 수 있는 죽은 행 버전, at: PostgreSQL, tone: green }
```

정산 담당자가 돌아와 같은 트랜잭션에서 다시 조회하면 처음 읽은 네 건이 나와야 합니다. 삭제를 커밋한 순간 1번과 2번 자리에 새 주문을 덮어쓰면 이때 보여 줄 값이 사라집니다. 그래서 PostgreSQL은 옛 행을 남겨 둡니다.

이 예에서는 정산 담당자가 트랜잭션을 끝내면 더는 아무도 1번과 2번을 읽을 수 없습니다. 이렇게 어느 트랜잭션에서도 볼 수 없게 된 옛 행을 **죽은 행 버전**이라고 합니다. 이제야 두 행이 차지한 자리를 비울 수 있습니다.

운영 중인 테이블에서 죽은 행 수는 `pg_stat_user_tables`의 `n_dead_tup`으로 봅니다. 이 값이 줄지 않으면 오래 열린 트랜잭션을 찾습니다. [통계 문서](https://www.postgresql.org/docs/19/monitoring-stats.html)에 나온 `pg_stat_activity`의 두 열을 씁니다.

```sql
SELECT pid, usename, state, xact_start, backend_xmin
FROM pg_stat_activity
WHERE backend_xmin IS NOT NULL
ORDER BY xact_start;
```

`backend_xmin`이 있는 세션이 아직 볼 수 있는 옛 행은 `VACUUM`이 남겨 둡니다. 맨 위 줄이 가장 오래 열린 트랜잭션입니다. 다른 계정의 세션을 보려면 `pg_read_all_stats` 권한이 필요합니다. 복제 슬롯도 같은 이유로 정리를 막을 수 있습니다([slot-wal](/posts/slot-wal/)).

## 빈 페이지가 파일 앞쪽에 있습니다

실습용 임시 테이블로 돌아옵니다. 여기서는 삭제를 확정했고 옛 주문을 읽을 트랜잭션도 없습니다. 같은 `psql`에서 일반 `VACUUM`으로 죽은 행 버전을 정리하고 다시 크기를 잽니다. `VACUUM`은 `BEGIN`과 `COMMIT` 사이에 넣을 수 없습니다.

```sql
VACUUM pg_temp.orders;
SELECT count(*) AS orders, pg_relation_size('pg_temp.orders') AS bytes
FROM pg_temp.orders;
```

공식 문서의 일반 `VACUUM` 동작과 `psql` 형식을 따른 예시입니다.

```csv
orders,bytes
2,32768
```

앞의 두 페이지가 비어도 맨 뒤에 4번 주문이 있습니다. 일반 `VACUUM`은 3번과 4번을 앞 페이지로 옮기지 않습니다.

```bits
title: 두 건씩 지워도 빈 페이지의 위치가 다릅니다
desc: 한 칸은 한 페이지입니다. 숫자는 주문 번호이고 오른쪽이 파일 끝입니다.
rows:
  - label: 1·2번의 죽은 행 버전을 정리한 경우
    cells: [빈칸, 빈칸, 3, 4]
    groups:
      - { n: 2, t: 다시 쓸 자리, tone: green }
      - { n: 2, t: 파일 끝까지 사용 중, tone: blue }
  - label: 처음 네 건 중 3·4번을 지우고 정리했다면
    cells: [1, 2, 빈칸, 빈칸]
    groups:
      - { n: 2, t: 사용 중, tone: blue }
      - { n: 2, t: 잘라 낼 수 있는 부분, tone: orange }
foot: 아래쪽 예에서 파일 끝을 자르려면 자르기 옵션이 켜져 있고 ACCESS EXCLUSIVE 잠금을 얻을 수 있어야 합니다.
```

**마지막 페이지가 통째로 비면** 일반 `VACUUM`도 파일을 줄일 수 있습니다. 맨 뒤에서부터 빈 페이지가 이어지는 만큼 잘라 내서 운영체제에 돌려줍니다. 마지막 페이지에 행이 한 건이라도 남아 있으면 그 앞이 아무리 많이 비어도 자를 수 없습니다.

일반 `VACUUM`은 테이블에 [`SHARE UPDATE EXCLUSIVE` 잠금](https://www.postgresql.org/docs/19/explicit-locking.html)을 겁니다. 이 잠금은 주문 조회나 등록을 허용합니다. 다만 파일 끝을 자를 때는 조회까지 막는 `ACCESS EXCLUSIVE` 잠금이 필요합니다.

파일 끝을 자르는 `TRUNCATE` 옵션은 기본으로 켜져 있습니다. 잠금을 얻기 어렵거나 [파일 끝에 빈 페이지가 너무 적으면](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/heap/vacuumlazy.c#L3132-L3167) 파일을 자르지 않을 수 있습니다.

## 빈자리에 새 주문이 들어갑니다

같은 `psql`에서 5번 주문을 넣고 파일 크기를 다시 봅니다.

```sql
INSERT INTO pg_temp.orders (id) VALUES (5);
SELECT count(*) AS orders, pg_relation_size('pg_temp.orders') AS bytes
FROM pg_temp.orders;
```

PostgreSQL에서 [빈 페이지를 찾는 코드](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/access/heap/hio.c#L561-L599)를 바탕으로 예상 결과를 `psql` 출력 형식에 맞춰 적었습니다. 이 코드는 마지막으로 행을 넣은 페이지를 먼저 시도하고, 자리가 없으면 빈 공간 지도(free space map)에서 빈 페이지를 찾습니다.

```csv
orders,bytes
3,32768
```

주문은 두 건에서 세 건으로 늘었는데 파일은 여전히 네 페이지입니다. 5번 주문이 앞에서 비운 두 페이지 중 하나에 들어갔습니다. 남은 한 페이지도 주문 테이블에서 다시 쓸 수 있습니다. 운영체제가 다른 파일에 내줄 수 있는 공간은 아직 늘지 않았습니다.

새 주문이 계속 들어온다면 이렇게 빈자리를 다시 쓰는 편이 낫습니다. PostgreSQL에는 데이터가 얼마나 바뀌었는지에 따라 자동으로 정리하는 `autovacuum` 기능이 있습니다. 이때도 일반 `VACUUM`을 씁니다. 실습에 쓴 임시 테이블은 `autovacuum`이 처리하지 않습니다.

## 파일 자체를 줄여야 할 때

가령 판매를 끝낸 상품의 주문만 담은 테이블이라면 새 주문이 들어올 일이 없습니다. 빈 공간을 다른 테이블에 써야 한다면 `VACUUM FULL`로 남은 행을 새 파일에 모을 수 있습니다. 인덱스도 새로 만듭니다.

> [!WARNING]
> `VACUUM FULL`은 작업 내내 `ACCESS EXCLUSIVE` 잠금을 잡아 주문 조회와 등록을 모두 막습니다. 새 테이블과 인덱스를 다 만들 때까지 기존 파일도 남아 있습니다. 운영 환경에서는 먼저 읽기와 쓰기를 멈출 수 있는 시간과 새 파일을 둘 여유 공간을 확인합니다.

[PostgreSQL 19부터](https://www.postgresql.org/docs/19/release-19.html)는 이 작업에 `REPACK`을 권장합니다. [`REPACK (CONCURRENTLY)`](https://www.postgresql.org/docs/19/sql-repack.html)는 작업 대부분을 읽기와 쓰기를 막지 않는 잠금으로 하고, 마지막에 파일을 바꿀 때만 `ACCESS EXCLUSIVE`를 잠깐 잡습니다. 문서는 이 방식이 MVCC에 안전하지 않다고 경고합니다. 작업 전에 시작한 스냅샷으로 읽는 트랜잭션에는 끝난 뒤 테이블이 비어 보입니다. 여기서는 17에서도 쓸 수 있고 19에 호환용으로 남아 있는 `VACUUM FULL`을 씁니다.

같은 `psql`에서 임시 테이블에만 `VACUUM FULL`을 실행하고 앞과 같은 조회로 확인합니다.

```sql
VACUUM FULL pg_temp.orders;
SELECT count(*) AS orders, pg_relation_size('pg_temp.orders') AS bytes
FROM pg_temp.orders;
```

공식 문서의 `VACUUM FULL` 동작과 `psql` 형식을 따른 출력 예시입니다.

```csv
orders,bytes
3,24576
```

주문은 그대로 세 건입니다. 새 파일은 세 페이지만 쓰므로 `3 × 8,192 = 24,576`바이트입니다. 이번에는 주문을 담은 파일이 한 페이지, 곧 8,192바이트만큼 줄었습니다.
