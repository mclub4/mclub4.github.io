---
title: "배송지를 바꿨는데 왜 옛 주소로 돌아갔을까"
description: "PostgreSQL에서 배송지를 새 열로 옮길 때 빈칸만 채우고 나서도 두 열을 대조해야 하는 이유를 확인합니다."
category: sre
level: 3
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "앱이 두 열에 새 주소를 함께 써도 복사 작업이 미리 읽어 둔 주소를 나중에 쓰면 새 열에만 옛 주소가 남습니다."
  - "새 열의 `NULL`이 ‘아직 복사하지 않음’만 뜻한다면 `UPDATE` 한 문장으로 빈칸을 골라 같은 행의 주소를 복사합니다."
  - "빈칸이 없어도 잘못 복사한 주소는 남을 수 있으니 새 열을 읽기 전에 `IS DISTINCT FROM`으로 두 열을 대조합니다."
tags: [PostgreSQL, 백필, 데이터 마이그레이션, Read Committed, 멱등성, expand-contract]
needs: [deploy-strategies, stock-update]
next: [constraint-validate, concurrent-index]
sources:
  - { t: "Prisma 문서, 두 열을 함께 쓰고 읽는 열을 바꾸는 순서", u: "https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/customizing-migrations" }
  - { t: "GitLab 문서, 일괄 작업을 다시 실행할 때의 멱등성", u: "https://docs.gitlab.com/development/database/batched_background_migrations/" }
  - { t: "PostgreSQL 19 매뉴얼, Read Committed에서 갱신 조건 재검사", u: "https://www.postgresql.org/docs/19/transaction-iso.html#XACT-READ-COMMITTED" }
  - { t: "PostgreSQL 19 매뉴얼, UPDATE의 대입식과 갱신한 행 수", u: "https://www.postgresql.org/docs/19/sql-update.html" }
  - { t: "PostgreSQL 19 매뉴얼, NULL을 포함한 두 값 비교", u: "https://www.postgresql.org/docs/19/functions-comparison.html" }
---

쇼핑몰에서 집 주소를 A동에서 B동으로 바꿨습니다. 배송지 목록을 다시 열어도 B동입니다. 그런데 저녁에 주문하려고 보니 집 주소가 다시 A동으로 돌아가 있습니다.

쇼핑몰은 배송지 표에 주소를 적을 열을 하나 더 만들었습니다. 목록을 열었을 때는 기존 열을 읽었고 저녁에는 새 열을 읽었습니다. 주소를 저장할 때만 해도 두 열에 똑같이 B동을 썼습니다.

## 새 열에만 A동이 남았습니다

기존 열은 `addr`, 새 열은 `ship_addr`입니다. 새 열을 만들기 전에 등록한 배송지는 `addr`에만 주소가 있습니다. 이런 행의 새 열을 채우는 작업을 **백필(backfill)**이라고 합니다.

내 PC에 PostgreSQL 19 실습용 서버와 클라이언트가 필요합니다. 현재 계정으로 한글 주소를 저장할 수 있는 데이터베이스를 만들 수 있어야 합니다. 내 PC의 터미널에서 [`createdb`](https://www.postgresql.org/docs/19/app-createdb.html)로 빈 데이터베이스를 만듭니다.

```bash
createdb -h localhost backfill_lab
```

같은 이름이 이미 있거나 생성에 실패하면 여기서 멈춥니다. 내 PC에서 터미널 창을 두 개 열고 양쪽에서 [`psql`](https://www.postgresql.org/docs/19/app-psql.html)로 접속합니다.

```bash
psql -X --csv -h localhost -d backfill_lab
```

`-X`는 시작 설정 파일을 건너뜁니다. `--csv`는 조회한 값을 쉼표로 구분해 보여 줍니다. 왼쪽은 백필 창, 오른쪽은 앱 창입니다.

백필 창에서 집(`home`), 사무실(`office`), 매장(`shop`)을 등록합니다. 주소는 동 이름만 적습니다. 기존 열에는 주소가 꼭 있어야 하고 새 열은 비어 있는 상태(`NULL`)로 시작합니다.

```sql
CREATE TABLE delivery (
  place text PRIMARY KEY,
  addr text NOT NULL,
  ship_addr text
);
INSERT INTO delivery (place, addr)
VALUES ('home', 'A동'), ('office', 'C동'), ('shop', 'E동');
```

백필 창에서 집 주소를 읽어 둡니다. 세미콜론 자리에 `\gset`을 쓰면 `psql`이 조회 결과 한 행을 변수에 담습니다. 여기서는 `saved`에 A동이 들어갑니다.

```sql
SELECT addr AS saved FROM delivery WHERE place = 'home' \gset
```

바로 이때 사용자가 집 주소를 바꿉니다. 앱 창에서 두 열에 B동을 함께 씁니다. 기본 설정의 `psql`은 `BEGIN` 없이 실행한 문장이 성공하면 곧바로 [커밋해 변경을 확정합니다](/posts/tx-rollback/).

```sql
UPDATE delivery SET addr = 'B동', ship_addr = 'B동'
WHERE place = 'home';
```

백필 창에서 아까 읽어 둔 주소를 새 열에 씁니다. `:'saved'` 자리에는 `psql`이 따옴표를 붙여 `'A동'`을 넣습니다. 이어서 두 열을 나란히 읽습니다.

```sql
UPDATE delivery SET ship_addr = :'saved' WHERE place = 'home';
SELECT place, addr, ship_addr FROM delivery ORDER BY place;
```

다음은 PostgreSQL 공식 문서의 `UPDATE` 동작과 `psql`의 CSV 형식을 따른 조회 결과 예시입니다.

```csv
place,addr,ship_addr
home,B동,A동
office,C동,
shop,E동,
```

사무실과 매장은 마지막 쉼표 뒤가 비어 있습니다. 아직 복사할 차례가 오지 않았습니다. 그런데 복사를 마친 집은 왼쪽이 B동, 오른쪽이 A동입니다.

```seq
title: 집 주소를 읽고 복사하는 사이에 앱이 저장합니다
desc: 괄호 안은 기존 열과 새 열 순서입니다.
actors: [백필, 데이터베이스, 앱]
msgs:
  - { note: "(A동, NULL)", at: 데이터베이스 }
  - { from: 백필, to: 데이터베이스, t: 집 주소 조회 }
  - { from: 데이터베이스, to: 백필, t: A동, dash: true }
  - { from: 앱, to: 데이터베이스, t: 두 열에 B동 저장 }
  - { note: "커밋 (B동, B동)", at: 데이터베이스, tone: green }
  - { from: 백필, to: 데이터베이스, t: 새 열에 A동 쓰기, d: 배송지 이름만 확인, tone: red }
  - { note: "커밋 (B동, A동)", at: 데이터베이스, tone: red }
```

앱이 주소를 바꿔도 배송지 이름은 여전히 `home`입니다. 그래서 `WHERE place = 'home'`을 통과합니다. 백필 창의 `saved`에도 처음 읽은 A동이 그대로 있습니다. 결국 백필이 앱보다 나중에 새 열에 A동을 썼습니다.

## 백필을 시작하기 전에 쓰는 쪽부터 바꿉니다

새 열을 먼저 추가하고 나중에 기존 열을 없애는 방식을 expand-contract라고 합니다. 새 열을 추가한 뒤에는 앱이 여전히 기존 열에서 주소를 읽습니다. 배송지를 등록하거나 수정할 때는 한 문장으로 두 열에 같은 주소를 씁니다.

[롤링 배포 중에는 두 버전이 함께 요청을 받습니다](/posts/deploy-strategies/). 백필이 끝난 행을 이전 버전이 고치면 기존 열만 바뀝니다. 그래서 기존 열에만 쓰는 서버와 예약 작업이 남아 있는지 먼저 확인합니다. 이전 버전이 처리하던 마지막 저장 요청까지 끝난 뒤에 백필을 시작합니다.

집 주소를 덮어쓴 예에서는 앱이 이미 두 열에 함께 쓰고 있었습니다. 이제 백필도 앱이 채운 주소를 건드리지 않게 고칩니다.

## 앱이 쓰는 동안 백필이 시작되면 어떻게 될까

이번에는 사무실 주소를 C동에서 D동으로 바꿉니다. 앱 창에서 두 열을 고치고 **커밋 직전에 멈춥니다.**

```sql
BEGIN;
UPDATE delivery SET addr = 'D동', ship_addr = 'D동'
WHERE place = 'office';
```

배송지가 많으면 여러 행씩 묶어 차례로 옮깁니다. 한 번에 처리하는 묶음을 배치(batch)라고 합니다. 여기서는 집과 사무실, 매장이 한 배치입니다.

주소를 미리 읽어 두는 대신 `SET ship_addr = addr`로 갱신할 행에서 주소를 가져옵니다. `AND ship_addr IS NULL`을 붙여 새 열에 값이 있는 행은 건너뜁니다.

다른 쪽이 고친 내용을 언제부터 볼 수 있는지는 격리 수준에 따라 달라집니다. 백필 창에서 PostgreSQL의 기본 격리 수준인 Read Committed로 배치를 실행합니다.

```sql
BEGIN ISOLATION LEVEL READ COMMITTED;
UPDATE delivery SET ship_addr = addr
WHERE place IN ('home', 'office', 'shop') AND ship_addr IS NULL;
```

백필이 사무실 행을 처음 읽을 때는 새 열이 비어 있습니다. 앱이 D동을 썼지만 아직 커밋하지 않았기 때문입니다. 백필이 이 행을 고치려면 앱이 잠금을 풀 때까지 기다려야 합니다.

백필 창에서 `UPDATE`가 기다리는 동안 앱 창에서 변경을 확정합니다.

```sql
COMMIT;
```

다음은 [PostgreSQL 19의 Read Committed 규칙](https://www.postgresql.org/docs/19/transaction-iso.html)과 `UPDATE` 출력 형식을 따른 백필 창의 예시입니다.

```text
UPDATE 1
```

처음에 빈칸은 사무실과 매장 두 곳이었습니다. 그런데 백필이 고친 행은 매장 하나뿐입니다.

앱이 커밋하면 [기다리던 `UPDATE`는 바뀐 행에 `WHERE` 조건을 다시 적용합니다](/posts/stock-update/). 이제 사무실 행의 새 열에는 D동이 들어 있어 `IS NULL` 조건에 맞지 않습니다.

순서가 반대여도 결과는 같습니다. 백필이 먼저 사무실의 새 열에 C동을 복사하고 커밋합니다. 뒤이어 앱이 두 열을 함께 D동으로 바꾸면 양쪽에 D동이 남습니다.

## 다시 돌려서 0행이면 끝난 걸까

백필 창에서 앞선 배치를 커밋한 뒤 같은 범위를 한 번 더 처리합니다.

```sql
COMMIT;
UPDATE delivery SET ship_addr = addr
WHERE place IN ('home', 'office', 'shop') AND ship_addr IS NULL;
```

다음은 PostgreSQL 공식 문서의 `UPDATE` 형식을 따른 재실행 결과 예시입니다.

```text
UPDATE 0
```

세 곳 모두 새 열에 값이 있어서 다시 쓸 행이 없습니다. 같은 작업을 여러 번 해도 한 번 했을 때와 결과가 같은 성질을 멱등성이라고 합니다.

예를 들어 데이터베이스가 배치를 커밋했는데 백필 프로그램이 응답을 받기 전에 꺼졌다고 해 봅니다. 프로그램은 그 배치가 성공했는지 모릅니다. 그래도 같은 범위를 다시 처리할 수 있습니다. 이미 채운 행은 건너뛰고 빈칸만 채우기 때문입니다.

> [!WARNING]
> 여기서는 새 열의 `NULL`이 ‘아직 복사하지 않음’만 뜻합니다. 사용자가 배송지를 지웠을 때도 새 열을 `NULL`로 두는 서비스라면 둘을 구분할 표시가 따로 필요합니다. 기존 열에 주소가 남아 있으면 백필이 지운 주소를 되살립니다.

## 빈칸이 없어도 두 열을 대조합니다

`UPDATE 0`은 이번 배치에서 갱신한 행이 없다는 뜻입니다. 백필은 사무실의 D동도, 잘못 복사한 집의 A동도 건너뛰었습니다.

두 주소를 `<>`로 비교하면 한쪽이 `NULL`인 행은 불일치 건수에서 빠집니다. `IS DISTINCT FROM`은 한쪽만 `NULL`이어도 다르다고 봅니다. 백필 창에서 표 전체를 다시 읽고 두 열이 다른 행을 [`count(*)`](https://www.postgresql.org/docs/19/functions-aggregate.html)로 셉니다.

```sql
SELECT place, addr, ship_addr FROM delivery ORDER BY place;
SELECT count(*) AS mismatches FROM delivery
WHERE addr IS DISTINCT FROM ship_addr;
```

다음은 PostgreSQL 공식 문서의 비교 규칙과 `psql`의 CSV 형식을 따른 예시입니다.

```csv
place,addr,ship_addr
home,B동,A동
office,D동,D동
shop,E동,E동
mismatches
1
```

두 주소가 다른 곳은 집 한 곳입니다. **두 값이 다르다는 사실만으로는 어느 쪽이 최신인지 알 수 없습니다.** 여기서는 앱이 B동을 저장한 뒤 백필이 새 열만 덮었으니 기존 열의 B동이 맞습니다. 백필 창에서 집 주소만 바로잡습니다.

```sql
UPDATE delivery SET ship_addr = addr
WHERE place = 'home' AND addr IS DISTINCT FROM ship_addr;
```

백필 창에서 같은 두 쿼리로 다시 확인합니다.

```sql
SELECT place, addr, ship_addr FROM delivery ORDER BY place;
SELECT count(*) AS mismatches FROM delivery
WHERE addr IS DISTINCT FROM ship_addr;
```

다음은 `psql` 공식 문서의 CSV 형식을 따른 두 조회 결과 예시입니다.

```csv
place,addr,ship_addr
home,B동,B동
office,D동,D동
shop,E동,E동
mismatches
0
```

집 주소는 어느 열을 읽어도 B동입니다. 사무실과 매장까지 세 곳 모두 두 열이 일치합니다. 이제 앱은 두 열에 계속 함께 쓰면서 배송지 목록과 주문 화면에서 새 열을 읽을 수 있습니다.
