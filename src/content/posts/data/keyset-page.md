---
title: "주문 목록은 왜 뒤로 갈수록 느려질까"
description: "PostgreSQL에서 오래된 주문 두 건을 찾을 때 인덱스가 왜 1만 행을 넘기는지 실행 계획에서 확인합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PostgreSQL은 인덱스 순서대로 읽어도 `OFFSET`만큼 앞의 행을 하나씩 세고 건너뛰므로 뒤쪽 페이지일수록 일이 늘어납니다."
  - "다음 페이지를 찾을 때 마지막 주문의 생성 시각만 쓰면 같은 시각에 들어온 다른 주문을 놓칠 수 있습니다."
  - "생성 시각과 고유 번호가 모두 내림차순이고 빈 값이 없다면, 정렬에 맞는 B-tree 인덱스에서 마지막으로 본 (시각, 번호) 바로 다음부터 읽을 수 있습니다."
tags: [PostgreSQL, 페이지네이션, OFFSET, LIMIT, 키셋 페이지네이션, 복합 인덱스]
needs: [index-prefix]
next: [pg-snapshot]
sources:
  - { t: "PostgreSQL 19, LIMIT과 OFFSET이 처리하는 행", u: "https://www.postgresql.org/docs/19/queries-limit.html" }
  - { t: "PostgreSQL 19, 두 행을 왼쪽 열부터 비교하는 규칙", u: "https://www.postgresql.org/docs/19/functions-comparisons.html" }
  - { t: "PostgreSQL 19, B-tree 인덱스와 정렬 방향", u: "https://www.postgresql.org/docs/19/indexes-ordering.html" }
  - { t: "PostgreSQL 19, 실행 계획에서 행 수 읽기", u: "https://www.postgresql.org/docs/19/using-explain.html" }
  - { t: "PostgreSQL 19.0 소스, Limit이 앞의 행을 건너뛰는 과정", u: "https://github.com/postgres/postgres/blob/REL_19_0/src/backend/executor/nodeLimit.c#L90-L118" }
---

주문 관리 화면을 열면 가장 최근에 들어온 주문이 금방 뜹니다. 그런데 ‘다음’을 눌러 오래된 주문으로 갈수록 목록이 늦게 뜹니다. 한 번에 보여 주는 주문 수는 첫 페이지와 똑같습니다.

## 정오에 들어온 두 주문이 서로 다른 페이지에 나옵니다

한 페이지에 두 건씩만 띄워 봅니다. 생성 시각(`created_at`)이 가장 최근인 주문이 맨 위에 옵니다. 시각이 같으면 주문 번호(`id`)가 큰 쪽이 먼저입니다. 이 순서대로 정렬하려고 `ORDER BY`에서 두 열에 모두 내림차순을 뜻하는 `DESC`를 붙입니다.

실습에는 내 PC에서 실행 중인 PostgreSQL 19 서버를 씁니다. 현재 계정으로 실습용 서버의 `postgres` 데이터베이스에 임시 표를 만들 수 있어야 합니다. 내 PC의 터미널에서 SQL을 실행하는 도구인 [`psql`](https://www.postgresql.org/docs/19/app-psql.html)로 접속합니다.

```bash
psql -h localhost -d postgres -X -q -A -t
```

`-X`는 시작 설정을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. `-A -t`를 함께 쓰면 열 이름 없이 값만 세로줄로 구분해 보여 줍니다. 아래 SQL은 접속을 끊지 않고 같은 창에서 실행합니다.

오후 1시 주문을 1만 건 넣고 정오 무렵 주문을 네 건 더 넣습니다. [`generate_series`](https://www.postgresql.org/docs/19/functions-srf.html)는 5부터 10,004까지 번호를 하나씩 만듭니다. 주문 번호는 `PRIMARY KEY`로 지정해 중복을 막습니다. 생성 시각에는 `NOT NULL`을 붙여 값이 빠진 주문을 받지 않습니다.

표 이름 앞의 `pg_temp`는 이번 접속에서 만든 [임시 표](https://www.postgresql.org/docs/19/sql-createtable.html)를 가리킵니다. 접속을 끊으면 표도 사라집니다. 같은 `psql` 창에서 주문을 넣고 목록 순서에 맞춰 [복합 인덱스](/posts/index-prefix/)를 만듭니다. 마지막 줄의 `ANALYZE`는 주문 분포 통계를 모읍니다.

```sql
SET datestyle = 'ISO, YMD';
CREATE TEMP TABLE page_orders (
    id integer PRIMARY KEY,
    created_at timestamp NOT NULL
);
INSERT INTO pg_temp.page_orders
SELECT n, TIMESTAMP '2026-12-24 13:00' FROM generate_series(5, 10004) AS n;
INSERT INTO pg_temp.page_orders VALUES
    (1, '2026-12-24 12:01'),
    (2, '2026-12-24 12:00'),
    (3, '2026-12-24 12:00'),
    (4, '2026-12-24 11:59');
CREATE INDEX by_time ON pg_temp.page_orders (created_at DESC, id DESC);
ANALYZE pg_temp.page_orders;
```

`OFFSET`은 앞에서 건너뛸 행 수이고 `LIMIT`은 그 뒤에 받을 최대 행 수입니다. 한 행에 주문이 한 건씩 있으니 오후 1시 주문만으로 `10,000 ÷ 2 = 5,000`페이지가 찹니다.

같은 `psql` 창에서 5,001페이지와 5,002페이지를 차례로 조회합니다.

```sql
SELECT created_at, id FROM page_orders
ORDER BY created_at DESC, id DESC LIMIT 2 OFFSET 10000;

SELECT created_at, id FROM page_orders
ORDER BY created_at DESC, id DESC LIMIT 2 OFFSET 10002;
```

위 두 줄이 5,001페이지이고 아래 두 줄이 5,002페이지입니다. PostgreSQL 공식 문서의 정렬 규칙과 `psql` 출력 형식을 따른 예입니다.

```text
2026-12-24 12:01:00|1
2026-12-24 12:00:00|3
2026-12-24 12:00:00|2
2026-12-24 11:59:00|4
```

앞 페이지는 3번에서 끝나고 다음 페이지는 2번에서 시작합니다. 둘 다 정오에 들어온 주문입니다. 시각만으로 정렬하면 둘 중 어느 쪽이 앞 페이지에 나올지 정해지지 않습니다.

## 인덱스가 있는데 왜 1만 행을 다시 셀까

이 인덱스는 값을 순서대로 저장하는 B-tree입니다. PostgreSQL은 시각과 번호를 알면 인덱스에서 그 주문의 위치를 찾을 수 있습니다. 그런데 두 번째 조회에는 **앞에서 몇 건을 건너뛸지**만 적혀 있습니다.

PostgreSQL이 주문을 어떤 순서로 읽을지 정한 게 실행 계획입니다. 조회문 앞에 [`EXPLAIN ANALYZE`](https://www.postgresql.org/docs/19/sql-explain.html)를 붙이면 조회를 실행하고 단계별로 몇 행을 넘겼는지 보여 줍니다.

같은 `psql` 창에서 두 번째 조회의 실행 계획을 봅니다. `OFF`를 붙인 항목은 출력에서 빼고 행 수에 집중합니다.

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, BUFFERS OFF, SUMMARY OFF)
SELECT created_at, id FROM page_orders
ORDER BY created_at DESC, id DESC LIMIT 2 OFFSET 10002;
```

다음은 PostgreSQL이 `by_time` 인덱스를 순서대로 읽는 실행 계획을 선택한 예상 결과입니다. 출력은 PostgreSQL 19 [실행 계획의 형식](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/commands/explain.c#L1850-L1858)을 따랐습니다. 서버 설정에 따라 `Sort`와 `Seq Scan`으로 된 계획이 나올 수도 있습니다. 그래도 `Limit`이 아래 단계에서 10,004행을 받는 점은 같습니다. `ANALYZE`를 붙였으므로 `...` 자리에는 인덱스만으로 답하지 못해 표를 직접 확인한 횟수인 `Heap Fetches` 줄도 나옵니다.

```text
Limit (actual rows=2.00 loops=1)
  ->  Index Only Scan using by_time on page_orders (actual rows=10004.00 loops=1)
...
```

두 번째 줄부터 읽어 봅니다. `Index Only Scan`은 조회할 두 값을 인덱스에서 꺼내는 단계입니다. `loops=1`은 이 단계를 한 번 실행했다는 뜻입니다. `actual rows`는 실행 한 번당 위 단계로 넘긴 평균 행 수입니다. `actual rows`는 디스크를 읽은 횟수를 나타내지 않습니다.

위쪽 `Limit`은 `Index Only Scan`에서 [한 행씩 받으면서](https://github.com/postgres/postgres/blob/REL_19_0/src/backend/executor/nodeLimit.c#L90-L118) 처음 10,002행을 건너뜁니다. 그 뒤에 `Limit`이 두 행을 더 받으므로 `Index Only Scan`은 모두 `10,002 + 2 = 10,004`행을 넘깁니다. 같은 계획으로 첫 페이지를 읽을 때는 `0 + 2 = 2`행이면 됩니다.

[PostgreSQL 17](https://www.postgresql.org/docs/17/queries-limit.html)도 앞의 행을 건너뛰는 방식은 같습니다. 다만 17에서는 행 수가 `rows=10004`로 보입니다. [18부터](https://www.postgresql.org/docs/18/release-18.html)는 소수점 아래까지 표시합니다.

## 시각만 넘기면 2번이 빠집니다

‘다음’을 누를 때는 앞 페이지에서 어디까지 봤는지 압니다. 5,001페이지의 마지막 주문은 정오에 들어온 3번입니다. 이 시각을 인덱스에서 찾으면 앞의 1만 건을 세지 않고도 정오보다 이른 주문을 읽을 수 있습니다.

같은 `psql` 창에서 마지막 주문의 시각만 조건에 넣어 봅니다.

```sql
SELECT created_at, id FROM page_orders
WHERE created_at < TIMESTAMP '2026-12-24 12:00'
ORDER BY created_at DESC, id DESC LIMIT 2;
```

PostgreSQL 공식 문서의 비교 규칙과 `psql` 형식을 따른 출력 예입니다.

```text
2026-12-24 11:59:00|4
```

정오에 들어온 2번도 3번과 함께 빠졌습니다. 그렇다고 `<=`로 바꾸면 이미 본 3번이 또 나옵니다.

순서를 정하는 값을 정렬 키라고 합니다. 여기서는 **생성 시각과 주문 번호 한 쌍**이 정렬 키입니다. 마지막으로 본 키를 기준으로 다음 페이지를 찾는 방식을 키셋 페이지네이션이라고 합니다.

두 열에 모두 값이 있고, 둘 다 내림차순이므로 다음 주문의 키는 3번의 키보다 작습니다. 같은 `psql` 창에서 이번에는 두 값을 묶어 `<`로 비교합니다.

```sql
SELECT created_at, id FROM page_orders
WHERE (created_at, id) < (TIMESTAMP '2026-12-24 12:00', 3)
ORDER BY created_at DESC, id DESC LIMIT 2;
```

PostgreSQL 공식 문서의 [행 비교 규칙](https://www.postgresql.org/docs/19/functions-comparisons.html)과 `psql` 형식을 따른 예입니다.

```text
2026-12-24 12:00:00|2
2026-12-24 11:59:00|4
```

PostgreSQL은 왼쪽의 시각부터 비교합니다. 2번은 3번과 시각이 같고 번호가 더 작아서 결과에 들어갑니다. 4번은 정오보다 1분 이르니 번호까지 비교할 필요가 없습니다. 두 값이 각각 작아야 한다면 4번은 나오지 않았을 겁니다.

## 같은 두 건을 어디부터 읽었을까

`by_time`은 생성 시각과 주문 번호를 모두 내림차순으로 저장합니다. 그래서 3번 다음부터 인덱스를 따라가면 화면에 보여 줄 순서대로 주문이 나옵니다. 두 열이 모두 오름차순인 B-tree 인덱스가 이미 있다면 [거꾸로 읽어도](https://www.postgresql.org/docs/19/indexes-ordering.html) 같은 순서입니다.

```compare
title: 같은 주문 목록에서 5,002페이지를 찾는 두 방법
desc: "생성 시각과 고유 번호가 모두 내림차순인 by_time에서 두 건씩 찾습니다. 두 열에 빈 값은 없습니다."
panels:
  - t: OFFSET 10002
    tone: orange
    steps:
      - "13:00 주문 | 10,000행을 받아 건너뜁니다"
      - "12:01 · 1번 | 한 행 더 건너뜁니다"
      - "12:00 · 3번 | 한 행 더 건너뜁니다"
      - { t: "12:00 · 2번", d: 첫 번째 주문, tone: green }
      - { t: "11:59 · 4번", d: 두 번째 주문, tone: green }
  - t: 마지막 정렬 키
    tone: blue
    steps:
      - "12:00 · 3번 | 앞 페이지의 마지막 키"
      - 인덱스 탐색 | 이 키보다 작은 구간을 찾습니다
      - { t: "12:00 · 2번", d: 첫 번째 주문, tone: green }
      - { t: "11:59 · 4번", d: 두 번째 주문, tone: green }
```

사용자가 ‘다음’을 누르면 프로그램은 마지막 주문의 시각과 번호를 서버로 보냅니다. 첫 화면에서 곧장 5,002페이지로 갈 때는 이 방법을 쓰기 어렵습니다. 페이지 번호만으로는 5,001페이지의 마지막 키를 알 수 없기 때문입니다.

> [!WARNING]
> 마지막 키는 어디까지 봤는지만 알려 줍니다. 페이지를 넘기는 사이에 주문이 바뀌면 [두 조회에 보이는 주문도 달라질 수 있습니다](/posts/pg-snapshot/).

같은 `psql` 창에서 앞과 똑같이 `EXPLAIN`을 붙여 인덱스가 넘긴 행 수를 확인합니다.

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, BUFFERS OFF, SUMMARY OFF)
SELECT created_at, id FROM page_orders
WHERE (created_at, id) < (TIMESTAMP '2026-12-24 12:00', 3)
ORDER BY created_at DESC, id DESC LIMIT 2;
```

PostgreSQL 19의 실행 계획 형식과 [행 비교 시험 결과](https://github.com/postgres/postgres/blob/REL_19_0/src/test/regress/expected/btree_index.out#L176-L186)를 따른 예입니다. 시각 뒤에 붙는 자료형 이름은 `timestamp without time zone`입니다. 한 줄이 너무 길어 이 이름을 `...`으로 줄였습니다.

```text
Limit (actual rows=2.00 loops=1)
  ->  Index Only Scan using by_time on page_orders (actual rows=2.00 loops=1)
        Index Cond: (ROW(created_at, id) < ROW('2026-12-24 12:00:00'::..., 3))
...
```

`Index Cond`는 인덱스에서 읽을 범위를 좁힌 조건입니다. 여기에 시각과 번호가 함께 나옵니다. 위쪽 `Limit`은 전과 같이 두 행을 돌려줬습니다. 달라진 건 바로 아래 줄입니다. 이번에는 인덱스에서 `Limit`으로 넘어간 행도 두 개뿐입니다.
