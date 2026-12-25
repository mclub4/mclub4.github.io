---
title: "인덱스는 100만 행에서 하나를 어떻게 빨리 찾을까"
description: "PostgreSQL 19에서 100만 행 표를 다 읽는 조회와 B-tree 인덱스로 페이지 네 장만 읽는 조회를 비교하고, 쓰기가 느려지는 이유를 봅니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "인덱스가 없으면 PostgreSQL은 표의 8KB 페이지를 처음부터 끝까지 읽으며 조건을 확인합니다. 정수 두 열짜리 100만 행이면 4,425장입니다."
  - "같은 표의 정수 열에 B-tree 인덱스를 만들면 뿌리, 중간, 잎 세 단계가 됩니다. 메타페이지 내용을 기억해 둔 뒤로는 번호 하나를 찾을 때 인덱스 세 장과 표 한 장을 읽습니다."
  - "키가 정렬돼 있어 범위 조회와 정렬에도 쓰입니다. 대신 행을 넣거나 인덱스 열을 바꿀 때마다 인덱스도 고쳐야 합니다."
tags: [PostgreSQL, B-tree, 인덱스, 실행 계획, 페이지, pageinspect]
needs: [latency-numbers, tx-rollback]
next: [index-prefix, keyset-page, bloom-filter]
sources:
  - { t: "PostgreSQL 19, 인덱스 소개와 쓰기 부담", u: "https://www.postgresql.org/docs/19/indexes-intro.html" }
  - { t: "PostgreSQL 19, B-tree 구조와 페이지 분할", u: "https://www.postgresql.org/docs/19/btree.html#BTREE-STRUCTURE" }
  - { t: "PostgreSQL 19, pageinspect의 bt_metap", u: "https://www.postgresql.org/docs/19/pageinspect.html" }
  - { t: "PostgreSQL 19.0 소스, B-tree 페이지 구조와 fillfactor", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/include/access/nbtree.h#L63-L70" }
  - { t: "PostgreSQL 19, UPDATE와 HOT", u: "https://www.postgresql.org/docs/19/storage-hot.html" }
---

회원 100만 명이 든 표에서 회원 번호로 한 명을 찾습니다. 인덱스가 있으면 읽는 양이 얼마나 줄어드는지 PostgreSQL 19에서 세어 봅니다.

## 100만 행을 넣고 페이지를 세어 봅니다

표에서 가로 한 줄이 행입니다. PostgreSQL은 표를 8KB(8,192바이트)짜리 페이지로 나눠 저장하고, 디스크와 메모리 사이에서 페이지 단위로 읽고 씁니다.

실습은 내 PC의 시험용 PostgreSQL 19 서버에서 superuser 계정으로 합니다. 터미널에서 `psql`로 접속합니다.

```bash
psql -h localhost -d postgres -X -q -A -t
```

`-X`는 개인 설정 파일을 건너뛰고, `-q -A -t`는 안내 메시지와 열 이름 없이 값만 보여 줍니다. 아래 SQL은 모두 이 창에서 실행합니다.

`members`는 접속을 끊으면 사라지는 [임시 표](https://www.postgresql.org/docs/19/sql-createtable.html)입니다. 정수 두 열에 100만 행을 넣고, 표 파일 크기를 8,192로 나눠 페이지 수를 구합니다.

```sql
CREATE TEMP TABLE members (id integer, points integer);
INSERT INTO pg_temp.members
SELECT n, n % 1000 FROM generate_series(1, 1000000) AS n;
SELECT pg_relation_size('pg_temp.members') / 8192;
```

64비트 서버에서 PostgreSQL 19 소스의 크기 정의로 계산한 예상 출력입니다.

```text
4425
```

행 하나는 행 머리 24바이트와 정수 두 개 8바이트에, 페이지 안의 위치를 적는 줄 포인터 4바이트가 붙어 36바이트입니다. 페이지 머리 24바이트를 뺀 8,168바이트에 226행이 들어가고, `1,000,000 ÷ 226 = 4,424.8`이라 4,425장입니다.

PostgreSQL이 무엇을 어떤 순서로 읽을지 정한 것을 실행 계획이라고 합니다. 50만 번 회원을 찾는 계획을 봅니다. 출력은 [공식 문서의 예](https://www.postgresql.org/docs/19/using-explain.html)와 같은 형식으로 적은 예상 결과입니다.

```sql
EXPLAIN (COSTS OFF) SELECT points FROM members WHERE id = 500000;
```

```text
Seq Scan on members
  Filter: (id = 500000)
```

`Seq Scan`은 표를 첫 페이지부터 끝까지 읽고, `Filter`는 읽은 행마다 조건을 확인한다는 뜻입니다. 찾는 행은 하나인데 4,425장을 모두 읽습니다.

## B-tree는 뿌리에서 잎으로 내려갑니다

인덱스는 열 값과 그 행의 위치를 따로 모아 둔 자료입니다. 회원 번호에 인덱스를 만들고, `ANALYZE`로 표의 통계를 모은 뒤 실행 계획을 다시 봅니다.

```sql
CREATE INDEX members_id ON pg_temp.members (id);
ANALYZE pg_temp.members;
EXPLAIN (COSTS OFF) SELECT points FROM members WHERE id = 500000;
```

같은 형식의 예상 출력입니다.

```text
Index Scan using members_id on members
  Index Cond: (id = 500000)
```

`Index Cond`는 인덱스에서 찾을 조건입니다. `CREATE INDEX`가 기본으로 만드는 인덱스는 B-tree이고, 표처럼 8KB 페이지로 이뤄진 나무 모양입니다.

맨 아래 잎(leaf) 페이지에는 회원 번호와 행 위치가 번호 순서대로 들어 있습니다. 그 위의 내부 페이지에는 ‘이 번호부터는 저 아래 페이지’라는 경계 값이 들어 있습니다. 맨 위 내부 페이지 한 장이 뿌리(root)입니다.

```tree
title: 50만 번 회원을 찾아 내려가는 길
root:
  t: 뿌리
  d: level 2
  tone: ink
  children:
    - { t: 중간, d: 앞쪽 번호 }
    - t: 중간
      d: 50만이 든 범위
      tone: blue
      children:
        - { t: 잎, d: 다른 번호 }
        - t: 잎
          d: 500000과 행 위치
          tone: blue
          children:
            - { t: 표 페이지, d: points를 읽음, tone: green }
    - { t: 중간, d: 뒤쪽 번호 }
```

뿌리에서 50만이 든 범위를 따라 잎까지 내려가 행 위치를 얻고, 표 페이지 한 장에서 `points`를 꺼냅니다.

## 100만 행인데 왜 세 단계일까

정수 키를 담는 인덱스 항목은 머리 8바이트와 키 4바이트를 8바이트 단위로 맞춰 16바이트입니다. 줄 포인터를 더하면 20바이트입니다.

한 페이지에서 페이지 머리 24바이트와 B-tree가 페이지 끝에 두는 16바이트를 빼면 8,152바이트가 남습니다. `CREATE INDEX`는 나중에 들어올 키를 위해 [잎 페이지를 90%, 내부 페이지를 70%까지만](https://github.com/postgres/postgres/blob/REL_19_0/src/include/access/nbtree.h#L190-L202) 채웁니다. 그래서 잎 한 장에 키가 약 360개, 내부 페이지 한 장에 아래 페이지가 약 280개 걸립니다.

100만 행을 담으려면 잎이 `1,000,000 ÷ 360 ≈ 2,800`장 필요합니다. 이 잎을 가리키는 중간 페이지는 `2,800 ÷ 280 = 10`장이고, 이 10장을 뿌리 한 장이 가리킵니다. 키가 길면 한 장에 드는 개수가 줄어 단계가 늘 수 있습니다.

페이지 내용을 읽는 확장 기능 [`pageinspect`](https://www.postgresql.org/docs/19/pageinspect.html)를 설치해 확인합니다. 이미 설치돼 있다는 오류가 나면 그대로 씁니다.

```sql
CREATE EXTENSION pageinspect;
SELECT level FROM bt_metap('members_id');
```

`bt_metap`은 인덱스 맨 앞에서 뿌리의 위치와 층을 적어 둔 메타페이지를 읽습니다. 앞의 계산에 따른 예상 출력입니다.

```text
2
```

잎이 0층이니 뿌리가 2층이면 세 단계입니다. PostgreSQL은 메타페이지 내용을 기억해 두고 다음부터 바로 뿌리로 갑니다. 그래서 회원 하나를 찾을 때 인덱스 세 장과 표 한 장을 읽습니다.

```bars
title: 50만 번 회원 한 명을 찾을 때 읽는 페이지
desc: 정수 두 열, 100만 행, 회원 번호 B-tree 인덱스 기준입니다.
rows:
  - { t: 인덱스 없음, v: 4425, label: "4,425장", tone: red }
  - { t: B-tree 인덱스, v: 4, label: 인덱스 3장 + 표 1장, tone: green }
```

페이지가 메모리에 없으면 장마다 디스크를 읽으니 [지연 시간](/posts/latency-numbers/)이 읽은 장수만큼 쌓입니다.

## 범위와 정렬도 잎을 따라 읽습니다

B-tree의 각 층은 [페이지끼리 양옆으로 이어져](https://www.postgresql.org/docs/19/btree.html#BTREE-STRUCTURE) 있습니다. `id BETWEEN 500000 AND 500100`이면 첫 번호가 든 잎에서 500100을 넘을 때까지 오른쪽으로 읽습니다. `ORDER BY id`도 잎을 차례로 읽으면 이미 정렬돼 있습니다.

## 인덱스가 있으면 쓰기가 늘어납니다

`INSERT`로 행을 넣으면 표에 행을 쓰고, 인덱스마다 잎의 알맞은 자리에 항목을 끼워 넣습니다. 잎에 자리가 없으면 항목 일부를 새 페이지로 옮기는 페이지 분할이 일어나고, 뿌리까지 분할되면 층이 하나 늘어납니다.

PostgreSQL에서 `UPDATE`는 행의 새 판을 만듭니다. 인덱스 열을 바꾸지 않고 같은 페이지에 빈자리가 있으면 [HOT](https://www.postgresql.org/docs/19/storage-hot.html)으로 처리해 인덱스를 건드리지 않습니다. 그렇지 않으면 인덱스마다 새 판을 가리키는 항목이 들어가니, 인덱스가 많을수록 쓰기 한 번에 할 일이 늘어납니다.

그래서 공식 문서는 거의 쓰지 않는 인덱스를 지우라고 권합니다. `pg_stat_user_indexes`의 `idx_scan`은 인덱스를 읽기 시작한 횟수이니, 이 값이 0인 인덱스부터 살펴봅니다.

실습을 마치면 확장 기능을 지우고 접속을 끊습니다. 처음부터 설치돼 있었다면 첫 줄은 건너뜁니다. 임시 표와 인덱스도 함께 사라집니다.

```sql
DROP EXTENSION pageinspect;
\q
```
