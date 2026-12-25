---
title: "DB가 한가한데 커넥션 풀은 왜 꽉 찼을까"
description: "주문 두 건이 각각 DB 연결 하나를 잡고도 기다리는 이유를 Spring의 REQUIRES_NEW 호출 순서와 HikariCP 로그로 확인합니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "주문과 이력이 같은 JDBC 풀을 쓸 때 Spring의 `REQUIRES_NEW`로 이력을 쓰면 주문에 쓰던 연결을 둔 채 하나 더 빌립니다."
  - "주문 두 건이 풀의 연결 두 개를 하나씩 차지하고 서로 반납을 기다리면 DB에서 잠금을 기다리는 쿼리가 없어도 처리가 멈춥니다."
  - "주문과 이력을 함께 확정하거나 취소해야 한다면 같은 트랜잭션 관리자에서 `REQUIRED`로 주문용 연결을 함께 쓸 수 있습니다."
tags: [커넥션 풀, HikariCP, Spring, REQUIRES_NEW, 트랜잭션, 교착 상태]
needs: [pool-budget, tx-rollback]
next: [pg-deadlock]
sources:
  - { t: "Spring Framework 7.1, REQUIRED와 REQUIRES_NEW의 차이", u: "https://docs.spring.io/spring-framework/reference/7.1/data-access/transaction/declarative/tx-propagation.html" }
  - { t: "Spring Framework 7.1.1, JDBC 연결을 빌리고 돌려주는 시점", u: "https://github.com/spring-projects/spring-framework/blob/v7.1.1/spring-jdbc/src/main/java/org/springframework/jdbc/datasource/DataSourceTransactionManager.java" }
  - { t: "Spring Framework 7.1.1, 기존 트랜잭션을 멈추거나 그 안에서 실행할 때 남기는 로그", u: "https://github.com/spring-projects/spring-framework/blob/v7.1.1/spring-tx/src/main/java/org/springframework/transaction/support/AbstractPlatformTransactionManager.java" }
  - { t: "HikariCP 7.1.0, 풀 통계와 연결 대기 시간 초과 처리", u: "https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/src/main/java/com/zaxxer/hikari/pool/HikariPool.java" }
  - { t: "HikariCP, 한 스레드가 연결을 여러 개 빌릴 때 교착을 피하는 계산", u: "https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing#pool-locking" }
---

두 사람이 서로 다른 상품을 주문했습니다. 두 화면 모두 ‘주문 처리 중’에서 멈췄습니다. 데이터베이스(DB)는 앱에서 다음 명령을 보내길 기다립니다. 그런데 앱에서는 DB 연결이 하나도 남지 않아 다음 명령을 보낼 수 없습니다.

## 연결을 빌린 두 요청이 또 기다립니다

앱이 DB 연결을 모아 두고 빌려주는 곳이 커넥션 풀입니다. 여기서는 HikariCP 7.1.0으로 관리하는 풀 하나에 연결이 두 개 있습니다. [풀에서 열 수 있는 연결 수](/posts/pool-budget/)(`maximumPoolSize`)와 여유 연결 수 목표(`minimumIdle`)를 둘 다 2로 둡니다.

요청을 받아 코드를 실행하는 단위를 스레드라고 합니다. 스레드 A와 B가 주문을 한 건씩 맡았습니다. 다른 작업은 이 풀을 쓰지 않습니다.

내 리눅스 PC의 새 Bash 셸에서 빈 작업 폴더를 만들고 예시 로그를 저장합니다. 스레드는 A와 B, 연결은 C1과 C2, 풀은 orders로 표시했습니다. 트랜잭션 이름에서는 패키지 이름을 뺐습니다. 예시는 Spring과 HikariCP 소스 코드에 나온 상세 로그(`DEBUG`) 형식에 맞췄습니다. 필요한 줄만 남기고 시각 등은 생략했습니다.

```bash
work=$(mktemp -d /tmp/pool.XXXXXXXX) && cd "$work" &&
cat > before.log <<'EOF'
[A] Acquired Connection [C1] for JDBC transaction
[B] Acquired Connection [C2] for JDBC transaction
[A] Suspending current transaction, creating new transaction with name [History.save]
[B] Suspending current transaction, creating new transaction with name [History.save]
orders - Pool stats (total=2/2, idle=0/2, active=2, waiting=2)
EOF
```

같은 PC의 작업 폴더에서 `grep -E`로 스레드 A의 기록과 풀 통계를 골라냅니다. 출력은 [Spring의 연결 기록](https://github.com/spring-projects/spring-framework/blob/v7.1.1/spring-jdbc/src/main/java/org/springframework/jdbc/datasource/DataSourceTransactionManager.java#L259-L262)과 [HikariCP의 풀 통계](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/src/main/java/com/zaxxer/hikari/pool/HikariPool.java#L419-L426) 형식을 따른 예시입니다.

```console
$ grep -E '^\[A\]|Pool stats' before.log
[A] Acquired Connection [C1] for JDBC transaction
[A] Suspending current transaction, creating new transaction with name [History.save]
orders - Pool stats (total=2/2, idle=0/2, active=2, waiting=2)
```

마지막 줄부터 봅니다. `total=2/2`는 풀에서 열 수 있는 두 개를 다 열었다는 뜻입니다. 두 요청이 하나씩 빌려 갔으니 `active=2`입니다. 남은 연결은 `2 - 2 = 0`개라서 `idle=0/2`입니다. 빗금 뒤의 2는 여유 연결 수 목표(`minimumIdle`)입니다. **DB가 다음 명령을 기다리는 동안에도 빌려준 연결은 `active`에 들어갑니다.**

맨 끝의 `waiting=2`는 연결을 기다리는 스레드가 둘이라는 뜻입니다. A와 B는 이미 하나씩 빌려 갔는데 둘 다 연결을 하나씩 더 기다리고 있습니다.

## 주문 한 건에 왜 연결이 두 개나 필요할까

앱은 주문을 저장한 뒤 주문 이력에 ‘접수’라고 한 줄 씁니다. 로그에 나온 `History.save`가 이력을 쓰는 메서드입니다.

함께 확정하거나 취소할 DB 작업의 묶음을 [트랜잭션](/posts/tx-rollback/)이라고 합니다. 자바에서 DB를 다룰 때 쓰는 인터페이스가 JDBC입니다. 여기서는 Spring Framework 7.1.1의 `DataSourceTransactionManager`가 같은 풀에서 두 작업의 JDBC 연결을 빌립니다.

첫 줄의 `Acquired Connection [C1]`은 A가 주문용 연결 C1을 빌렸다는 뜻입니다. A는 이 연결로 주문을 쓴 뒤 `History.save`를 부릅니다. 그런데 이 메서드에 `@Transactional(propagation = Propagation.REQUIRES_NEW)`가 붙어 있습니다. 주문과 별개로 이력을 확정할 수 있게 새 트랜잭션을 열라는 뜻입니다.

둘째 줄의 `Suspending current transaction`은 바깥 트랜잭션인 주문 처리를 잠시 멈춘다는 뜻입니다. **이때 Spring은 C1을 풀에 돌려주지 않습니다.** 이력을 다 쓴 뒤 C1으로 돌아가야 주문을 확정할 수 있기 때문입니다. 그래서 안쪽 트랜잭션을 시작하려면 같은 풀에서 연결을 하나 더 빌려야 합니다.

```seq
title: 두 요청이 같은 풀의 연결 두 개를 먼저 하나씩 빌린 경우
actors: [요청 A, 커넥션 풀, 요청 B]
msgs:
  - { from: 커넥션 풀, to: 요청 A, t: 주문용 C1, tone: blue }
  - { from: 커넥션 풀, to: 요청 B, t: 주문용 C2, tone: blue }
  - { note: REQUIRES_NEW로 이력 저장 호출 }
  - { from: 요청 A, to: 커넥션 풀, t: 이력용 연결 요청, d: C1 보유, tone: orange }
  - { from: 요청 B, to: 커넥션 풀, t: 이력용 연결 요청, d: C2 보유, tone: orange }
  - { note: 남은 연결 0개, at: 커넥션 풀, tone: red }
foot: 두 요청 모두 이력 저장이 끝나야 주문을 마치고 연결을 돌려줍니다.
```

A가 이력을 쓰려면 B가 C2를 돌려줘야 합니다. B도 A가 C1을 돌려줘야 이력을 쓸 수 있습니다. 이렇게 서로를 기다려 어느 쪽도 진행하지 못하는 상태가 교착 상태입니다. 이력을 쓰라는 명령은 아직 DB에 도착하지도 않았습니다.

HikariCP는 [`connectionTimeout`](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/README.md?plain=1#L190-L194)으로 정한 시간 안에 연결을 빌려줄 수 없으면 오류를 냅니다. 기본 대기 시간은 30초입니다. 기다리는 시간을 늘려도 두 요청은 여전히 C1과 C2를 하나씩 쥐고 있습니다.

먼저 30초를 넘긴 요청은 `orders - Connection is not available, request timed out after 30000ms ...` 예외를 받습니다([HikariPool 소스](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/src/main/java/com/zaxxer/hikari/pool/HikariPool.java#L704-L720)). Spring은 이를 [`CannotCreateTransactionException`](https://github.com/spring-projects/spring-framework/blob/v7.1.1/spring-jdbc/src/main/java/org/springframework/jdbc/datasource/DataSourceTransactionManager.java#L305-L309)으로 감싸 던집니다. 주문 트랜잭션도 롤백되어 그 요청의 연결이 풀로 돌아갑니다. 아직 기다리던 다른 요청은 그 연결을 받아 끝날 수 있습니다. 화면은 30초 멈췄다가 한쪽이 오류로 끝납니다.

## 같은 숫자가 찍혀도 원인은 다를 수 있습니다

주문 두 건이 연결을 쓰는 동안 새 요청 두 건이 첫 연결을 기다린다고 해 봅니다. 이때도 `active=2, waiting=2`입니다. 풀 통계만으로는 누가 두 번째 연결을 기다리는지 알 수 없습니다.

실제 앱에서는 `HikariPool`과 `DataSourceTransactionManager`의 상세 로그를 같은 시간대에 맞춰 봅니다. 풀 통계는 주기적으로 찍히므로 짧은 대기는 그 사이에 끝날 수도 있습니다. 요청별로 `Acquired Connection` 뒤에 [`Suspending current transaction`](https://github.com/spring-projects/spring-framework/blob/v7.1.1/spring-tx/src/main/java/org/springframework/transaction/support/AbstractPlatformTransactionManager.java#L434-L447)이 찍혔는지 봅니다. 예시에서는 A와 B 모두 이력 저장을 시작하려다가 두 번째 `Acquired Connection`이 나오기 전에 멈췄습니다.

코드에 `REQUIRES_NEW`가 붙어 있어도 호출 경로에 따라 새 트랜잭션이 생기지 않을 수 있습니다. Spring의 기본 [프록시 방식](https://docs.spring.io/spring-framework/reference/7.1/data-access/transaction/declarative/annotations.html)에서는 호출을 가로채 트랜잭션을 관리하는 객체를 거쳐야 합니다. 같은 객체 안에서 자기 메서드를 직접 부르면 이 단계를 건너뜁니다. 예시에서는 주문과 이력을 서로 다른 객체가 맡고 이력 쪽 프록시를 거칩니다.

## 연결 세 개로 두 주문을 끝낼 수 있습니다

이번에는 풀에 연결이 세 개 있고 두 주문의 이력을 서로 독립적으로 쓸 수 있다고 해 봅니다. A가 남은 연결을 먼저 빌려서 이력을 확정합니다. 이 연결을 풀에 돌려주면 바로 B가 빌릴 수 있습니다. B는 A가 주문까지 마칠 때를 기다릴 필요가 없습니다.

두 요청이 각각 두 개씩 동시에 쓰려면 `2 × 2 = 4`개가 필요합니다. 하지만 이력을 차례로 쓰면 세 개로도 끝납니다. [HikariCP 문서](https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing#pool-locking)는 풀에서 이런 교착을 피하는 데 필요한 연결 수를 다음 식으로 구합니다.

**풀 크기 = T × (C - 1) + 1**

`T`는 이 풀을 쓰는 스레드가 최대 몇 개까지 동시에 일하는지 나타냅니다. [평균 요청 수](/posts/littles-law/)를 넣으면 요청이 몰리는 순간을 놓칩니다.

`C`는 스레드 하나가 그 풀에서 동시에 빌려 둘 수 있는 최대 연결 수입니다. 주문 하나에 이력을 두 번 쓰는 경우도 생각해 봅니다. 첫 이력용 연결을 돌려준 뒤 다음 것을 빌리면 주문용까지 합쳐도 `C`는 2입니다.

스레드마다 마지막 한 개만 더 있으면 일을 마칠 수 있는 순간을 떠올려 봅니다. 각자 `C - 1`개씩 쥐고 있으니 합계는 `T × (C - 1)`개입니다. 여기에 한 개가 더 있으면 적어도 한 스레드는 필요한 연결을 다 얻습니다. 주문 예시에서는 `2 × (2 - 1) + 1 = 3`개입니다.

이 계산은 필요한 연결을 다 얻은 스레드가 일을 마치고 연결을 돌려줄 수 있다고 가정합니다. 예를 들어 주문을 저장하면서 다른 트랜잭션이 그 주문을 바꾸지 못하게 잠갔다고 해 봅니다. 이력을 쓰는 도중에 같은 주문을 수정하려 들면 세 번째 연결을 받아도 이번에는 DB에서 기다립니다.

세 개로 풀의 교착을 피해도 B가 기다리는 시간은 A가 이력을 쓰는 시간에 달려 있습니다. 이 식으로 응답 시간이 가장 짧은 풀 크기까지 알 수는 없습니다.

## 주문과 이력을 함께 취소해도 될까

주문이 실패해도 시도한 기록을 남겨야 한다면 이력을 따로 확정할 이유가 있습니다. [풀에 할당할 수 있는 연결](/posts/pool-budget/)이 두 개뿐이라면 주문용 연결을 빌리기 전에 동시 처리를 한 건으로 제한할 수 있습니다. 그러면 주문 한 건이 두 연결을 다 쓸 수 있습니다.

여기서 쓰는 ‘접수’는 실제로 주문이 들어왔다는 기록입니다. 주문 저장이 취소되면 접수 이력도 함께 취소해야 합니다. 이 경우에는 `History.save`의 `@Transactional`에서 `Propagation.REQUIRES_NEW`를 `Propagation.REQUIRED`로 바꿉니다. 같은 스레드에서 같은 트랜잭션 관리자를 쓰므로 이력도 주문 트랜잭션에 참여합니다.

내 PC의 같은 Bash 셸에서 앞서 만든 작업 폴더에 변경 후의 로그를 저장합니다. 아래는 두 주문을 마친 상황을 Spring과 HikariCP 소스의 로그 형식에 맞춰 쓴 예시입니다.

```bash
cd "${work:?}" &&
cat > after.log <<'EOF'
[A] Acquired Connection [C1] for JDBC transaction
[B] Acquired Connection [C2] for JDBC transaction
[A] Participating in existing transaction
[B] Participating in existing transaction
[A] Releasing JDBC Connection [C1] after transaction
[B] Releasing JDBC Connection [C2] after transaction
orders - Pool stats (total=2/2, idle=2/2, active=0, waiting=0)
EOF
```

같은 PC의 작업 폴더에서 파일 이름만 바꿔 다시 확인합니다. 출력은 [Spring의 연결 반납 기록](https://github.com/spring-projects/spring-framework/blob/v7.1.1/spring-jdbc/src/main/java/org/springframework/jdbc/datasource/DataSourceTransactionManager.java#L387-L392)과 HikariCP 통계 형식을 따른 예시입니다.

```console
$ grep -E '^\[A\]|Pool stats' after.log
[A] Acquired Connection [C1] for JDBC transaction
[A] Participating in existing transaction
[A] Releasing JDBC Connection [C1] after transaction
orders - Pool stats (total=2/2, idle=2/2, active=0, waiting=0)
```

둘째 줄이 기존 트랜잭션에 참여했다는 `Participating in existing transaction`으로 바뀌었습니다. A는 C1 하나로 두 작업을 끝내고 연결을 돌려줍니다. B도 C2를 돌려줘서 `idle=2/2`입니다.

주문이 오류로 롤백돼도 Spring은 C1을 풀에 돌려줍니다. 시험용 앱에서는 주문 두 건을 동시에 넣은 뒤 주문 내역을 열어 봅니다. 두 주문이 모두 보이고 각 주문에 ‘접수’ 이력이 한 건씩 남았는지 확인합니다.
