---
title: "DB에는 주문이 있는데 왜 Kafka에는 없을까"
description: "주문과 함께 저장한 아웃박스 한 줄을 따라가며, 같은 메시지가 두 번 와도 창고에서 주문을 한 번만 접수하는 법을 확인합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "주문 커밋과 Kafka 발행 사이에 서버가 꺼지면 메모리에만 있던 메시지는 사라집니다."
  - "주문을 저장하는 DB 트랜잭션 안에서 메시지도 아웃박스에 넣으면 별도 프로그램이 나중에 찾아 보낼 수 있습니다."
  - "발행 후 완료 표시를 못 남기면 같은 메시지가 또 올 수 있으므로 창고에서는 포장 목록의 기본 키로 이벤트 ID를 씁니다."
tags: [트랜잭셔널 아웃박스, Kafka, PostgreSQL, CDC, 중복 처리]
needs: [tx-rollback, kafka]
next: [skip-locked, kafka-eos, external-version-partition]
sources:
  - { t: "AWS 설계 지침, 트랜잭셔널 아웃박스와 중복 발행", u: "https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html" }
  - { t: "PostgreSQL 19, 트랜잭션과 커밋", u: "https://www.postgresql.org/docs/19/tutorial-transactions.html" }
  - { t: "PostgreSQL 19, psql 출력 설정", u: "https://www.postgresql.org/docs/19/app-psql.html" }
  - { t: "PostgreSQL 19, 논리 디코딩과 복제 슬롯의 재시작 위치", u: "https://www.postgresql.org/docs/19/logicaldecoding-explanation.html" }
  - { t: "PostgreSQL 19, INSERT와 ON CONFLICT DO NOTHING", u: "https://www.postgresql.org/docs/19/sql-insert.html" }
---

어제 주문한 원두가 아직도 배송 준비 중입니다. 쇼핑몰 주문 내역에는 원두 한 봉지가 뜨는데 창고의 포장 목록에는 없습니다. 창고에서 어제 들어온 주문 메시지를 처음부터 다시 읽어도 이 주문만 빠져 있습니다.

## 주문은 저장했지만 메시지는 보내지 못했습니다

원두 주문에 A라는 번호를 붙여 봅니다. 주문 서버는 데이터베이스(DB)에 주문 A를 저장합니다. DB가 저장을 확정하는 일을 커밋이라고 합니다. 커밋이 끝나면 주문 서버는 ‘주문 A가 들어왔다’는 메시지를 Kafka에 보냅니다. 창고 프로그램은 이 메시지를 읽고 포장 목록에 한 줄을 추가합니다.

그런데 커밋 직후에 주문 서버가 꺼졌습니다. 보낼 메시지는 서버 메모리에만 있었고 Kafka에는 한 번도 도착하지 않았습니다. 그래서 [Kafka에서 읽을 위치를 어제로 돌려도](/posts/kafka/) 주문 A는 나오지 않습니다.

순서를 바꿔 Kafka에 먼저 보낸 뒤 DB에 주문을 저장하지 못하면 반대 상황이 벌어집니다. 창고에서는 주문 내역에도 없는 원두를 포장하게 됩니다. [Kafka 트랜잭션](/posts/kafka-eos/)으로도 외부 DB의 주문까지 함께 확정할 수는 없습니다.

## 주문과 함께 무엇을 남길까

‘주문이 들어왔다’처럼 이미 일어난 일을 다른 프로그램에 알리는 기록을 이벤트라고 합니다. 주문과 같은 DB에 표를 하나 더 만들어 보낼 이벤트를 적어 둡니다. 이 표가 **아웃박스(outbox)**입니다.

주문만 저장할 때와 이벤트까지 저장할 때를 비교해 봅니다. 여기서는 DB에 남는 행만 확인합니다. Kafka로 메시지를 보내는 과정은 뒤에서 그림으로 봅니다.

내 PC에 PostgreSQL 19와 접속 도구인 `psql` 19가 있고, 현재 계정으로 실습용 DB에 접속할 수 있어야 합니다. 이 계정에는 임시 표를 만들 권한이 필요합니다. 내 PC의 터미널에서 `shop`을 실습용 DB 이름으로 바꿔 실행합니다.

```bash
psql -X -qAt -P null=없음 -d shop
```

`-X`는 시작 설정 파일을 건너뜁니다. `-qAt`로 안내 문구와 열 이름을 빼고 열 사이에 `|`만 찍습니다. `-P null=없음`은 값이 없는 자리(`NULL`)에 `없음`을 표시합니다.

[임시 표](https://www.postgresql.org/docs/19/sql-createtable.html)는 접속을 끊으면 사라지므로 실습이 끝날 때까지 같은 연결을 씁니다. 실제 서비스에서는 주문 서버가 꺼져도 기록이 남도록 일반 표를 씁니다.

아웃박스에는 주문 접수 이벤트만 담습니다. 주문 번호(`order_id`)와 별개로 이벤트마다 고유한 ID(`event_id`)를 붙입니다. 이벤트를 메시지로 만들어 Kafka에 보내는 일을 발행이라고 합니다. `state`에는 발행 상태를 적습니다.

내 PC에서 방금 연 `psql`에 아래 SQL을 입력합니다. 먼저 주문표(`orders`)에만 A를 넣고 커밋합니다.

```sql
CREATE TEMP TABLE orders (order_id text PRIMARY KEY);
CREATE TEMP TABLE outbox (
    event_id text PRIMARY KEY,
    order_id text NOT NULL,
    state text NOT NULL
);

BEGIN;
INSERT INTO orders VALUES ('A');
COMMIT;

SELECT order_id, event_id, state
FROM orders LEFT JOIN outbox USING (order_id)
ORDER BY order_id;
```

`LEFT JOIN`은 주문 번호로 두 표를 짝지을 때 아웃박스에 짝이 없는 주문도 보여 줍니다. 아래는 [psql 공식 문서](https://www.postgresql.org/docs/19/app-psql.html)의 출력 형식을 따른 예시입니다.

```text
A|없음|없음
```

주문표만 봐서는 A의 메시지를 보냈는지 알 수 없습니다. 이번에는 주문 B를 저장할 때 ‘주문 B가 들어왔다’는 이벤트 E도 넣습니다. `pending`은 발행 완료를 아직 기록하지 않았다는 뜻입니다.

같은 PC의 `psql`에서 두 행을 [한 트랜잭션으로 묶어](/posts/tx-rollback/) 커밋하고 같은 쿼리로 조회합니다.

```sql
BEGIN;
INSERT INTO orders VALUES ('B');
INSERT INTO outbox VALUES ('E', 'B', 'pending');
COMMIT;

SELECT order_id, event_id, state
FROM orders LEFT JOIN outbox USING (order_id)
ORDER BY order_id;
```

아래는 PostgreSQL의 트랜잭션 규칙과 `psql` 공식 문서의 출력 형식을 따른 예시입니다.

```text
A|없음|없음
B|E|pending
```

두 번째 줄에 주문 B와 이벤트 E가 나란히 보입니다. 이벤트를 넣다가 오류가 나서 트랜잭션을 취소하면 주문 B도 남지 않습니다. 이렇게 두 행을 함께 저장하고 별도 프로그램이 나중에 메시지를 보내는 방식을 **트랜잭셔널 아웃박스**라고 합니다.

## 대기 중인데 이미 보냈을 수도 있습니다

발행 프로그램이 주기적으로 아웃박스를 조회하는 방식을 폴링이라고 합니다. 이 프로그램은 `pending`인 행에서 주문 번호와 이벤트 ID를 읽어 Kafka에 보냅니다. Kafka가 저장에 성공했다고 답하면 그때 DB에 `sent`라고 표시합니다.

```seq
title: 발행 프로그램이 이벤트 E를 두 번 보내는 경우
desc: 주문 서버와 발행 프로그램이 같은 DB의 일반 표를 씁니다.
actors: [주문 서버, DB, 발행 프로그램, Kafka]
msgs:
  - { from: 주문 서버, to: DB, t: 주문 B와 이벤트 E, d: 한 트랜잭션으로 커밋 }
  - { note: 주문 서버 종료, at: 주문 서버, tone: red }
  - { from: 발행 프로그램, to: DB, t: 대기 목록 조회 }
  - { from: DB, to: 발행 프로그램, t: 이벤트 E, dash: true }
  - { from: 발행 프로그램, to: Kafka, t: 이벤트 E 발행 }
  - { from: Kafka, to: 발행 프로그램, t: 저장 성공, dash: true, tone: green }
  - { note: sent를 기록하기 전에 발행 프로그램 종료, tone: red }
  - { gap: 발행 프로그램 재시작 }
  - { from: 발행 프로그램, to: DB, t: 대기 목록 조회 }
  - { from: DB, to: 발행 프로그램, t: 여전히 E가 대기 중, dash: true }
  - { from: 발행 프로그램, to: Kafka, t: 이벤트 E 재발행, tone: orange }
```

주문 서버가 꺼진 뒤에도 발행 프로그램은 E를 찾아냅니다. 문제는 Kafka에서 성공 응답을 받은 다음입니다. 이때 발행 프로그램이 멈추거나 DB에 `sent`를 쓰지 못하면 앞서 본 조회 결과는 그대로 `B|E|pending`입니다.

**`pending`만 봐서는 Kafka가 E를 받았는지 알 수 없습니다.** 발행 프로그램은 다음 조회 때 E를 또 보냅니다. Kafka 4.4의 [자바 클라이언트](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html)는 프로그램이 같은 내용으로 다시 발행을 요청해도 새 전송으로 처리합니다.

반대로 `sent`부터 적고 보내기 전에 멈추면 다음 조회 때 E가 빠집니다. 그래서 발행이 성공한 뒤에 완료 표시를 남깁니다. `sent`로 표시한 행은 발행 프로그램이 다시 읽지 않으므로 주기적으로 지워도 됩니다. `pending`인 행은 지우지 않습니다.

## 변경 로그를 읽으면 중복이 사라질까

로그에서 같은 변경을 다시 읽을 때도 중복이 생길 수 있습니다. PostgreSQL은 데이터가 어떻게 바뀌었는지 로그(WAL)에 기록합니다. 이 로그를 읽어 어느 표에 어떤 행이 들어왔는지 알아내는 기능이 논리 디코딩입니다.

이 기능으로 DB의 변경을 찾아 다른 시스템에 전달할 수 있습니다. 이를 변경 데이터 캡처(CDC)라고 합니다. 여기서는 아웃박스에 새 행을 넣은 기록만 골라 커밋을 확인한 뒤 Kafka에 보냅니다.

폴링에서는 행마다 `sent`를 적었습니다. 여기서는 로그를 어디까지 읽었는지 추적합니다. PostgreSQL이 이 위치를 관리하는 곳을 논리 복제 슬롯이라고 합니다. DB가 비정상 종료되면 슬롯의 위치가 이전으로 돌아가 최근 변경을 다시 내보낼 수 있습니다. 발행 프로그램이 중복을 걸러 내지 않으면 E가 또 Kafka에 들어갑니다.

## 창고에는 한 줄만 남깁니다

어느 방식이든 다시 보낼 때는 아웃박스에 저장한 이벤트 ID를 그대로 씁니다. 여기서는 발행 프로그램이 이벤트 ID를 메시지 [헤더](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/ProducerRecord.html)에 `event_id`로 넣고, 창고 프로그램은 같은 헤더에서 E를 꺼냅니다. Kafka에 메시지가 두 건 있어도 ID가 둘 다 E라면 창고에서는 같은 주문 접수 이벤트로 봅니다.

창고 프로그램은 포장할 주문과 처리한 이벤트 ID를 한 행에 적습니다. 이때 이벤트 ID를 포장 목록의 기본 키(`PRIMARY KEY`)로 정합니다. DB가 같은 ID로 두 줄을 넣지 못하게 막아 줍니다.

같은 PC에서 열어 둔 `psql`로 돌아갑니다. 포장 목록(`packing`)에 같은 내용을 두 번 넣고 매번 주문 B의 행을 셉니다.

```sql
CREATE TEMP TABLE packing (event_id text PRIMARY KEY, order_id text NOT NULL);

INSERT INTO packing VALUES ('E', 'B') ON CONFLICT (event_id) DO NOTHING;
SELECT count(*) FROM packing WHERE order_id = 'B';

INSERT INTO packing VALUES ('E', 'B') ON CONFLICT (event_id) DO NOTHING;
SELECT count(*) FROM packing WHERE order_id = 'B';
```

아래는 PostgreSQL의 [중복 행 처리 규칙](https://www.postgresql.org/docs/19/sql-insert.html)과 `psql` 공식 문서의 출력 형식을 따른 예시입니다.

```text
1
1
```

처음에는 빈 목록에 한 줄을 넣습니다. 두 번째에는 E가 이미 있어서 `ON CONFLICT (event_id) DO NOTHING`에 따라 추가를 건너뜁니다. 그래서 두 번째 조회에서도 주문 B는 한 줄입니다. 다시 보낼 때 새 ID를 붙였다면 두 번째 행도 들어갔을 겁니다.

> [!WARNING]
> 포장을 마치자마자 목록에서 행을 지우면 E를 다시 받았을 때 새 주문으로 들어갑니다. 같은 이벤트를 다시 받을 수 있는 동안에는 포장 완료로 표시하고 ID를 남겨 둡니다.
