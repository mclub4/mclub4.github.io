---
title: "한 트랜잭션에서 읽었는데 주문 건수와 목록이 왜 다를까"
description: "PostgreSQL에서 주문 건수와 목록을 따로 읽을 때, 그사이에 들어온 주문이 어느 쪽에 보이는지 두 세션으로 확인합니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PostgreSQL의 기본값인 Read Committed에서는 건수와 목록을 따로 조회하면 그사이에 다른 사람이 커밋한 주문이 목록에만 보일 수 있습니다."
  - "Repeatable Read에서는 첫 조회나 데이터 변경을 시작한 뒤 다른 사람이 커밋한 주문은 같은 트랜잭션 안에서 보이지 않습니다."
  - "어느 쪽이든 내가 같은 트랜잭션에서 앞서 넣은 주문은 커밋 전에도 다음 조회에 보입니다."
tags: [PostgreSQL, 트랜잭션, 격리 수준, 스냅샷, Read Committed, Repeatable Read]
needs: [tx-rollback]
next: [stock-update, pg-vacuum, replica-visibility]
sources:
  - { t: "PostgreSQL 19 매뉴얼, 격리 수준에 따라 조회에 보이는 행", u: "https://www.postgresql.org/docs/19/transaction-iso.html" }
  - { t: "PostgreSQL 19 매뉴얼, Repeatable Read가 스냅샷을 정하는 시점", u: "https://www.postgresql.org/docs/19/sql-set-transaction.html" }
  - { t: "PostgreSQL 19 매뉴얼, BEGIN과 자동 커밋", u: "https://www.postgresql.org/docs/19/sql-begin.html" }
  - { t: "PostgreSQL 19 매뉴얼, psql의 접속 옵션과 CSV 출력 형식", u: "https://www.postgresql.org/docs/19/app-psql.html" }
---

주문 관리 화면 맨 위에는 ‘총 1건’이라고 적혀 있습니다. 그런데 바로 아래 목록에는 연필 주문과 공책 주문이 한 줄씩 보입니다. 주문 번호도 서로 다릅니다.

이 화면을 만드는 프로그램은 주문 건수를 먼저 세고 나서 목록을 읽습니다. 두 조회를 [한 트랜잭션으로 묶어도](/posts/tx-rollback/) 그사이에 들어온 주문이 목록에만 뜰 수 있습니다.

## 건수를 센 뒤에 공책 주문이 들어옵니다

실습에는 내 PC에서 실행 중인 [PostgreSQL 19](https://www.postgresql.org/docs/19/transaction-iso.html) 서버를 씁니다. PostgreSQL 17과 18에서도 주문이 건수와 목록에 반영되는 조건은 같습니다.

한글을 쓸 수 있도록 서버와 터미널의 문자 인코딩을 UTF-8로 맞춥니다. 현재 계정으로 실습용 서버에 접속해 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 [`createdb`](https://www.postgresql.org/docs/19/tutorial-createdb.html)로 새 데이터베이스를 만듭니다. 만들지 못하면 여기서 멈춥니다.

```bash
createdb -h localhost snapshot_lab
```

터미널에서 PostgreSQL에 접속해 SQL을 실행하는 도구가 `psql`입니다. `-X`는 시작 설정 파일을 건너뛰고 `-q`는 안내 메시지를 숨깁니다. `--csv`를 쓰면 한 줄 안에서 값을 쉼표로 구분합니다.

내 PC에서 터미널 창을 두 개 열고 양쪽에서 같은 데이터베이스에 접속합니다.

```bash
psql -h localhost -X -q --csv -d snapshot_lab
```

데이터베이스에 한 번 접속해서 연결을 끊을 때까지가 한 세션입니다. 왼쪽 창이 세션 A, 오른쪽 창이 세션 B입니다. 두 창을 열어 둔 채 아래 순서대로 번갈아 실행합니다.

A에서 주문 번호(`id`)와 상품명(`item`)을 담을 주문표를 만듭니다. 이어서 `BEGIN`으로 화면에 쓸 두 조회를 한 트랜잭션으로 묶습니다.

```sql
CREATE TABLE orders (id integer, item text);
BEGIN ISOLATION LEVEL READ COMMITTED;
```

B에서는 `BEGIN`을 쓰지 않습니다. 기본 설정에서는 `INSERT`가 성공할 때마다 주문을 확정합니다. 이렇게 변경을 확정하는 일을 커밋이라고 합니다. 먼저 B에서 연필 주문을 넣습니다.

```sql
INSERT INTO orders VALUES (1, '연필');
```

주문표 한 줄이 주문 한 건입니다. A에서 `count(*)`로 줄 수를 세고 결과에 `total`이라는 이름을 붙입니다.

```sql
SELECT count(*) AS total FROM orders;
```

건수가 나오면 B에서 공책 주문을 넣습니다.

```sql
INSERT INTO orders VALUES (2, '공책');
```

B가 커밋한 뒤 A에서 주문 번호순으로 목록을 읽고 트랜잭션을 끝냅니다.

```sql
SELECT id, item FROM orders ORDER BY id;
COMMIT;
```

A의 두 조회 결과를 이어서 보면 다음과 같습니다. PostgreSQL 공식 문서의 조회 규칙과 `psql`의 CSV 출력 형식을 따른 예시입니다.

```text
total
1
id,item
1,연필
2,공책
```

`total` 아래의 1은 연필 주문 한 건을 센 결과입니다. `id,item` 아래에는 공책 주문까지 두 줄이 나옵니다.

## 주문을 세는 도중에 새 주문이 들어오면

다른 트랜잭션이 바꾼 내용을 언제부터 볼 수 있는지 정하는 규칙을 **격리 수준**이라고 합니다. A에서 `BEGIN` 뒤에 적은 Read Committed가 PostgreSQL의 기본 격리 수준입니다.

어느 한 시점에 조회할 수 있는 데이터의 상태를 **스냅샷**이라고 합니다. Read Committed에서는 위와 같은 일반 `SELECT`를 시작할 때마다 스냅샷을 새로 정합니다.

실습에서는 A가 건수를 다 센 뒤에 B가 공책 주문을 넣었습니다. 이번에는 A가 주문을 세는 도중에 B가 공책 주문을 커밋했다고 해 봅니다. 이때도 건수는 1입니다. A가 주문을 세기 시작할 때는 B가 아직 공책 주문을 확정하지 않았기 때문입니다. 그 뒤에 A가 목록을 읽을 때는 새 스냅샷에 공책 주문도 들어 있습니다.

조회할 때마다 그때까지 확정된 주문을 보려면 이대로 두면 됩니다. 한 화면에 표시할 건수와 목록을 같은 시점에 맞추려면 두 조회가 같은 스냅샷을 써야 합니다.

## 첫 조회 전에 들어온 주문은 보일까

Repeatable Read에서도 `BEGIN`만 실행한 시점에는 아직 스냅샷이 없습니다. [첫 조회나 데이터 변경을 시작할 때](https://www.postgresql.org/docs/19/sql-set-transaction.html) 스냅샷을 정하고 트랜잭션이 끝날 때까지 그대로 씁니다.

앞서 넣은 연필과 공책은 그대로 둡니다. A에서 이번에는 격리 수준을 Repeatable Read로 지정합니다.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ;
```

A가 주문을 세기 전에 B에서 지우개 주문을 넣습니다.

```sql
INSERT INTO orders VALUES (3, '지우개');
```

A에서 앞과 같은 `SELECT`로 주문을 셉니다.

```sql
SELECT count(*) AS total FROM orders;
```

건수가 나오면 B에서 가위 주문을 넣습니다.

```sql
INSERT INTO orders VALUES (4, '가위');
```

B가 커밋한 뒤 A에서 목록을 읽습니다. A의 트랜잭션은 잠시 열어 둡니다.

```sql
SELECT id, item FROM orders ORDER BY id;
```

공식 문서의 Repeatable Read 규칙과 `psql` 출력 형식에 따르면 A의 두 조회 결과는 다음과 같습니다.

```text
total
3
id,item
1,연필
2,공책
3,지우개
```

처음 두 건에 지우개 한 건을 더해 건수도 세 건, 목록도 세 줄입니다. 지우개와 가위는 둘 다 A가 `BEGIN`을 실행한 뒤에 들어왔습니다. 두 주문을 가른 시점은 **A가 건수를 세기 시작한 순간**입니다.

```compare
title: PostgreSQL에서 A의 두 조회 사이에 B가 주문을 한 건 더 넣으면
desc: A는 한 트랜잭션에서 건수와 목록을 차례로 읽습니다. B는 주문을 넣을 때마다 커밋합니다.
panels:
  - t: Read Committed
    sub: 빈 주문표에서 시작
    steps:
      - A에서 BEGIN
      - B가 연필 주문 | 커밋
      - { t: A가 1건 확인, d: 첫 스냅샷, tone: blue }
      - B가 공책 주문 | 커밋
      - { t: A의 목록 2줄, d: 새 스냅샷에 공책 포함, tone: orange }
  - t: Repeatable Read
    sub: 연필과 공책 두 건에서 시작
    steps:
      - A에서 BEGIN
      - B가 지우개 주문 | 커밋
      - { t: A가 3건 확인, d: 첫 스냅샷, tone: blue }
      - B가 가위 주문 | 커밋
      - { t: A의 목록 3줄, d: 첫 스냅샷을 그대로 사용, tone: blue }
```

## 내가 넣은 주문은 커밋 전에도 보입니다

스냅샷이 같아도 A가 직접 주문을 넣으면 목록이 달라집니다. 두 격리 수준 모두 같은 트랜잭션에서 앞서 쓴 값을 읽을 수 있기 때문입니다. A에서 색종이 주문을 넣고 커밋하기 전에 목록을 다시 읽습니다.

```sql
INSERT INTO orders VALUES (5, '색종이');
SELECT id, item FROM orders ORDER BY id;
```

다음은 PostgreSQL 공식 문서의 조회 규칙과 `psql` 형식을 따른 출력 예시입니다.

```csv
id,item
1,연필
2,공책
3,지우개
5,색종이
```

B가 커밋한 4번은 빠졌는데 A가 아직 커밋하지 않은 5번은 보입니다. A에서 `ROLLBACK`으로 색종이 주문을 취소하고 같은 조회를 다시 실행합니다.

```sql
ROLLBACK;
SELECT id, item FROM orders ORDER BY id;
```

공식 문서의 트랜잭션 규칙을 적용하면 이번에는 `psql`에 다음과 같이 나옵니다.

```csv
id,item
1,연필
2,공책
3,지우개
4,가위
```

이번에도 네 줄이지만 마지막 줄이 바뀌었습니다. A가 취소한 5번은 사라졌습니다. 새 트랜잭션에서 목록을 읽으니 B가 이미 커밋한 4번이 보입니다.

실습을 마쳤으면 두 창에서 `\q`로 접속을 끊고, 내 PC의 터미널에서 `dropdb -h localhost snapshot_lab`으로 실습용 데이터베이스를 지웁니다.
