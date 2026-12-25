---
title: "Kafka에서 주문을 두 번 읽고도 한 번만 세는 법"
description: "집계 토픽에 한 건을 쓴 직후 프로그램이 멈췄습니다. 다시 읽은 주문을 한 번만 세려면 어디까지 함께 커밋해야 할까요?"
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "같은 Kafka 클러스터에서 집계 결과와 주문을 읽는 그룹의 다음 오프셋을 한 트랜잭션으로 커밋합니다."
  - "첫 시도를 취소하고 같은 주문을 다시 처리해 커밋하면, 집계 토픽을 `read_committed`로 읽을 때 두 번째 결과만 보입니다."
  - "Kafka는 외부 DB가 커밋한 변경이나 결제사가 승인한 결제까지 취소할 수 없습니다."
tags: [Kafka, exactly-once, 트랜잭션, sendOffsetsToTransaction, read_committed]
needs: [kafka-idempotence, kafka-commit-gap, tx-rollback]
next: [kafka-lso, tx-outbox]
sources:
  - { t: "Apache Kafka 4.4 설계 문서, 정확히 한 번 처리하는 조건과 실패 복구", u: "https://kafka.apache.org/44/design/design/" }
  - { t: "Kafka 4.4 자바 API, KafkaProducer의 트랜잭션과 오프셋 커밋", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html" }
  - { t: "Kafka 4.4 컨슈머 설정, isolation.level과 enable.auto.commit", u: "https://kafka.apache.org/44/configuration/consumer-configs/" }
  - { t: "Kafka 4.4.0 통합 테스트, 트랜잭션을 취소한 뒤 다시 읽는 위치", u: "https://github.com/apache/kafka/blob/4.4.0/storage/src/test/java/org/apache/kafka/tiered/storage/integration/TransactionsTestHelper.java#L219-L297" }
  - { t: "Kafka 4.4 자바 API, KafkaConsumer의 오프셋을 외부 DB에 저장하기", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html" }
---

빵집에서 식빵 한 봉지가 팔렸습니다. 주문을 읽은 프로그램이 판매 집계에 ‘식빵 한 봉지 추가’라고 쓰고 곧바로 멈췄습니다. 다시 켜자 같은 주문을 읽고 똑같은 내용을 한 번 더 씁니다. 오늘 판매량에 식빵은 몇 봉지로 잡힐까요?

## 취소한 기록까지 읽으면 두 봉지입니다

주문과 집계 결과를 같은 Kafka 클러스터의 서로 다른 토픽에 저장합니다. 토픽에 쓴 메시지 한 건을 레코드라고 합니다. 판매량을 표시하는 프로그램은 집계 토픽에서 ‘식빵 한 봉지 추가’를 읽을 때마다 한 봉지씩 더합니다.

집계 프로그램은 주문 한 건을 처리할 때마다 [트랜잭션](/posts/tx-rollback/)을 엽니다. 함께 확정하거나 취소할 작업을 한데 묶는 겁니다. 첫 번째 트랜잭션은 프로그램을 다시 켤 때 취소합니다. 두 번째 트랜잭션은 변경 내용을 확정합니다. 이 일을 커밋이라고 합니다.

취소해도 처음 쓴 레코드가 곧바로 사라지지는 않습니다. 두 레코드가 모두 남아 있을 때 집계 토픽을 처음부터 읽어 봅니다.

```compare
title: 같은 집계 토픽을 처음부터 한 번 읽은 결과
desc: 첫 트랜잭션은 취소됐고 두 번째는 커밋됐습니다. 두 기록 모두 남아 있습니다.
panels:
  - t: 기본 설정
    sub: "`read_uncommitted`"
    tone: orange
    steps:
      - 첫 시도 | 취소한 기록도 읽음
      - 두 번째 시도 | 확정한 기록을 읽음
    note: 식빵 1 + 1 = 2봉지
  - t: 확정한 결과만
    sub: "`read_committed`"
    tone: green
    steps:
      - 첫 시도 | 취소한 기록은 건너뜀
      - 두 번째 시도 | 확정한 기록을 읽음
    note: 식빵 0 + 1 = 1봉지
```

토픽에서 레코드를 읽는 프로그램을 컨슈머라고 합니다. 판매량을 표시하는 프로그램은 Kafka 4.4 자바 컨슈머의 `poll()`을 호출해 레코드를 가져옵니다. `isolation.level` 설정으로 취소한 기록까지 받을지 정합니다. 기본값은 `read_uncommitted`입니다.

`read_committed`로 설정하면 컨슈머는 트랜잭션이 끝날 때까지 그 안의 레코드를 넘겨주지 않습니다. 트랜잭션이 끝나면 Kafka는 레코드를 쓴 곳에 커밋 또는 취소 표시를 남깁니다. 컨슈머는 이 표시를 보고 취소한 레코드를 건너뜁니다. 트랜잭션 없이 쓴 레코드는 어느 설정에서나 읽습니다.

## 집계 결과와 함께 무엇을 커밋할까

집계 프로그램 안에는 주문을 읽는 컨슈머와 집계 결과를 쓰는 프로듀서가 있습니다. 토픽은 파티션이라는 단위로 나뉩니다. 파티션 안에서 레코드의 위치를 나타내는 번호가 오프셋입니다. 주문 토픽의 한 파티션에서 식빵 주문은 0번이고 바로 다음 주문은 1번입니다.

[컨슈머 그룹이 다음에 읽을 위치](/posts/kafka/)로 0을 저장해 뒀습니다. 집계 결과만 먼저 커밋하고 멈추면 그룹은 여전히 0번부터 읽습니다. 앱이 같은 주문을 읽고 다시 `send()`를 부르면 [멱등 전송을 켜도 새 전송입니다](/posts/kafka-idempotence/). 두 번째 결과까지 커밋하면 `read_committed`로 읽어도 두 건입니다.

Kafka는 그룹의 오프셋도 내부 토픽에 레코드로 씁니다. 그래서 **집계 레코드와 주문 토픽의 다음 오프셋**을 한 트랜잭션으로 묶을 수 있습니다.

주문을 읽는 컨슈머에는 `enable.auto.commit=false`를 지정해 자동 커밋을 끕니다. 이 컨슈머도 `read_committed`로 주문을 읽습니다. 오프셋은 프로듀서가 맡으므로 컨슈머에서 따로 `commitSync()`나 `commitAsync()`를 호출하지 않습니다.

동시에 실행하는 프로듀서마다 서로 다른 `transactional.id`를 줍니다. 같은 작업을 재시작할 때는 이 값을 그대로 씁니다. 프로듀서를 만들면 먼저 `initTransactions()`로 이전 실행에서 남긴 트랜잭션을 정리합니다.

```seq
title: 식빵 주문을 읽고 집계를 확정하기까지
desc: 그룹이 저장한 위치는 0입니다. 첫 시도는 send() 뒤에 멈추고, 재시작한 두 번째 시도가 끝까지 진행합니다.
actors: [집계 프로그램, Kafka]
msgs:
  - { from: Kafka, to: 집계 프로그램, t: "poll()로 주문 0번 수신" }
  - { note: "beginTransaction()", at: 집계 프로그램, tone: blue }
  - { from: 집계 프로그램, to: Kafka, t: "send()", d: 집계 토픽에 식빵 한 봉지 추가 }
  - { note: 첫 시도는 여기서 멈춤, tone: red }
  - { gap: "재시작. initTransactions()가 첫 트랜잭션을 취소" }
  - { from: Kafka, to: 집계 프로그램, t: "poll()로 주문 0번 다시 수신" }
  - { note: "beginTransaction()", at: 집계 프로그램, tone: blue }
  - { from: 집계 프로그램, to: Kafka, t: "send()", d: 식빵 한 봉지를 다시 추가 }
  - { from: 집계 프로그램, to: Kafka, t: "sendOffsetsToTransaction()", d: 주문 파티션의 다음 위치 1과 그룹 정보 }
  - { from: Kafka, to: 집계 프로그램, t: 오프셋 접수, d: 아직 커밋 전, dash: true }
  - { from: 집계 프로그램, to: Kafka, t: "commitTransaction()" }
  - { note: 집계 한 건과 다음 위치 1을 함께 확정, tone: green }
```

프로듀서는 `sendOffsetsToTransaction()`으로 그룹의 다음 위치를 트랜잭션에 넣습니다. 그림에서는 0번 한 건만 읽었고 바로 뒤에 1번이 있습니다. 그래서 다음 오프셋은 `0 + 1 = 1`입니다. 그룹 정보는 주문을 읽은 컨슈머의 `groupMetadata()`에서 가져옵니다.

오프셋은 중간에 번호가 빌 수도 있습니다. Kafka 4.0부터는 `poll()`의 반환값에 [`nextOffsets()`](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/ConsumerRecords.html) 메서드가 있습니다. 받은 레코드를 [빠짐없이 처리했다면](/posts/kafka-commit-gap/) 이 메서드가 돌려주는 파티션별 다음 위치를 씁니다.

`sendOffsetsToTransaction()`이 성공해도 그룹이 커밋한 위치는 아직 0입니다. 마지막에 프로듀서가 `commitTransaction()`으로 트랜잭션을 커밋해야 1이 됩니다.

집계 프로그램의 반복문은 아래와 같습니다. 예외를 나누는 방식은 [`KafkaProducer` Javadoc](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html)의 예를 따랐습니다. `resetToCommitted()`는 아래 절에서 봅니다.

```java
producer.initTransactions();
while (running) {
    ConsumerRecords<String, String> records = consumer.poll(Duration.ofMillis(100));
    if (records.isEmpty()) continue;
    try {
        producer.beginTransaction();
        for (ConsumerRecord<String, String> r : records) {
            producer.send(new ProducerRecord<>("sales", r.value(), "1"));
        }
        producer.sendOffsetsToTransaction(records.nextOffsets(), consumer.groupMetadata());
        producer.commitTransaction();
    } catch (ProducerFencedException | OutOfOrderSequenceException | AuthorizationException e) {
        producer.close();  // 복구할 수 없으므로 프로그램을 끝냅니다
        break;
    } catch (KafkaException e) {
        producer.abortTransaction();
        resetToCommitted(consumer);
    }
}
```

## 취소하면 주문 0번을 다시 받을까

처음에 프로그램은 Kafka가 집계 레코드를 쓴 직후에 멈췄습니다. 커밋 요청은 보내지 못했습니다. 새 프로듀서는 이전과 같은 `transactional.id`를 씁니다. 이때 `initTransactions()`를 호출하면 아직 열려 있던 트랜잭션은 취소됩니다. 오프셋을 보낸 뒤라도 커밋 요청 전에 멈췄다면 결과는 같습니다.

새 컨슈머는 같은 그룹에 저장된 0부터 읽습니다. 이번에는 커밋까지 마쳤으니 다음에 재시작하면 1번부터 읽습니다. 식빵 주문을 두 번 처리했지만 집계 토픽에서 확정된 결과는 한 건입니다. Kafka에서 말하는 **정확히 한 번 처리**는 이 결과를 두고 하는 말입니다.

이번에는 프로그램이 멈추지 않고 오류를 처리하면서 직접 트랜잭션을 취소합니다. 컨슈머는 `poll()`로 0번을 받자마자 읽기 위치를 1로 옮겼습니다. 프로듀서가 `abortTransaction()`을 호출해도 **그룹이 저장한 위치는 0이고 실행 중인 컨슈머의 위치는 1입니다.**

Kafka 4.4.0의 통합 테스트 `testSendOffsetsWithGroupMetadata`도 [`abortTransaction()` 다음 줄](https://github.com/apache/kafka/blob/4.4.0/storage/src/test/java/org/apache/kafka/tiered/storage/integration/TransactionsTestHelper.java#L268-L270)에 읽기 위치를 되돌립니다. 위 반복문의 `resetToCommitted()`는 이 테스트의 [`resetToCommittedPositions`](https://github.com/apache/kafka/blob/4.4.0/storage/src/test/java/org/apache/kafka/tiered/storage/integration/TransactionsTestHelper.java#L1159-L1169)와 같은 일을 합니다.

```java
static void resetToCommitted(Consumer<?, ?> consumer) {
    var committed = consumer.committed(consumer.assignment());
    for (var tp : consumer.assignment()) {
        var om = committed.get(tp);
        if (om != null) consumer.seek(tp, om.offset());
        else consumer.seekToBeginning(List.of(tp));
    }
}
```

그룹이 커밋한 위치를 조회하고, 있으면 `seek()`로 컨슈머의 읽기 위치를 그곳으로 되돌립니다. 식빵 주문이라면 1에서 0으로 돌아갑니다. 이 단계를 빠뜨리고 다음 주문까지 처리해 커밋하면 0번은 집계에서 빠집니다.

이 테스트는 서로 다른 레코드 500건을 다른 토픽으로 복사하면서 커밋과 취소를 번갈아 합니다. 마지막에 확정된 결과가 500건인지 확인합니다. 중복을 빼고 세어도 500건인지 한 번 더 확인합니다. 한 건이 빠지고 다른 한 건이 두 번 들어가도 총건수는 같기 때문입니다.

## 판매량을 DB에 바로 더한다면

이번에는 식빵 주문을 읽고 외부 데이터베이스(DB)의 판매량을 한 봉지 늘립니다. DB에서는 커밋을 마쳤는데 Kafka에 다음 위치를 저장하기 전에 프로그램이 멈춥니다. Kafka 트랜잭션을 취소해도 DB에는 한 봉지가 남습니다. 0번을 다시 읽고 더하면 두 봉지입니다.

한 파티션을 한 프로그램만 맡아 순서대로 처리한다면 다음 읽기 위치를 DB에 함께 저장할 수 있습니다. Kafka의 자동 커밋은 끄고, DB에 그룹과 토픽, 파티션별로 다음 위치를 적습니다. 판매량을 늘리는 작업과 위치를 옮기는 작업을 **같은 DB 트랜잭션**에 넣습니다.

파티션을 배정받을 때마다 `ConsumerRebalanceListener.onPartitionsAssigned()`에서 DB의 위치를 읽고 컨슈머의 `seek()`에 넘깁니다. 식빵 판매량과 다음 위치가 모두 0이었다면 재시작할 때 두 값은 아래처럼 짝을 이룹니다.

| 판매량과 위치를 한 DB 트랜잭션에 쓴 결과 | DB에 남은 판매량 | DB에 저장한 다음 위치 |
| --- | --- | --- |
| DB 트랜잭션을 취소한 경우 | 0봉지 | 0번, 식빵 주문부터 |
| DB 커밋 직후 멈춘 경우 | 1봉지 | 1번, 다음 주문부터 |

첫째 줄에서는 0번을 다시 읽어 한 봉지를 더합니다. 둘째 줄에서는 이미 한 봉지가 있으니 1번부터 읽습니다. 어느 쪽이든 다음 주문을 처리하기 직전의 식빵 판매량은 한 봉지입니다.

> [!WARNING]
> Kafka는 결제 API가 이미 승인한 결제도 되돌릴 수 없습니다. 결제사가 [재시도를 알아보는 키](https://docs.stripe.com/api/idempotent_requests)를 지원하는지 확인합니다. 지원한다면 같은 결제를 재시도할 때 처음 보낸 키와 요청 내용을 그대로 씁니다. 결제사가 키를 더는 보관하지 않으면 새 결제로 처리할 수 있습니다.
