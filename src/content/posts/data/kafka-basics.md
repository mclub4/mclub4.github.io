---
title: "Kafka는 왜 같은 키의 메시지를 같은 파티션에 넣을까"
description: "주문 하나의 메시지 세 건이 순서대로 읽히는 조건을 파티션과 키의 해시로 확인하고, 파티션을 늘릴 때 깨지는 이유를 봅니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Kafka는 한 파티션 안에서만 쓴 순서대로 읽힌다고 보장합니다. 파티션이 다르면 어느 메시지를 먼저 읽을지 정해지지 않습니다."
  - "Kafka 4.4 자바 프로듀서는 파티션을 지정하지 않은 메시지에 키가 있으면 키의 murmur2 해시를 파티션 수로 나눈 나머지로 파티션을 고릅니다."
  - "파티션 수를 늘리면 나누는 수가 바뀌어 같은 키의 새 메시지가 다른 파티션으로 갈 수 있습니다. 이미 쓴 메시지는 옮겨지지 않습니다."
tags: [Kafka, 파티션, 메시지 키, 파티셔너, 순서 보장, 컨슈머 그룹]
needs: [queue-confirm]
next: [kafka, kafka-acks]
sources:
  - { t: "Apache Kafka 4.4 소개, 같은 키와 파티션 안의 순서", u: "https://kafka.apache.org/44/getting-started/introduction/" }
  - { t: "Apache Kafka 4.4.0 소스, 프로듀서가 파티션을 고르는 코드", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/KafkaProducer.java#L1556-L1576" }
  - { t: "Apache Kafka 4.4.0 소스, 키가 없을 때의 기본 동작 설명", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/ProducerConfig.java#L341-L353" }
  - { t: "Apache Kafka 4.4.0 시험 코드, murmur2 해시값", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/test/java/org/apache/kafka/common/utils/UtilsTest.java#L106-L119" }
  - { t: "Apache Kafka 4.4 운영 문서, 파티션을 늘릴 때 주의할 점", u: "https://kafka.apache.org/44/operations/basic-kafka-operations/" }
---

주문 서비스는 주문마다 ‘주문 생성’, ‘결제 완료’, ‘배송 준비’ 메시지를 차례로 Kafka에 보냅니다. 배송 서비스가 이 메시지를 읽어 화면에 주문 상태를 띄웁니다. 그런데 어떤 주문은 ‘배송 준비’가 뜬 뒤에 ‘결제 완료’로 되돌아갑니다. 주문 서비스는 메시지에 키를 붙이지 않았습니다.

## 주문 메시지 하나가 지나가는 길

메시지를 받아 보관하는 Kafka 서버를 [브로커](/posts/queue-confirm/)라고 합니다. 메시지를 보내는 프로그램은 프로듀서, 읽는 프로그램은 컨슈머입니다.

같은 종류의 메시지를 모아 두는 이름이 토픽입니다. 토픽은 여러 파티션으로 나뉩니다. 파티션은 메시지를 들어온 순서대로 끝에 덧붙이는 기록입니다. 파티션 안의 위치 번호를 offset이라고 합니다.

운영에서는 보통 파티션 하나를 여러 브로커에 복사해 둡니다. 이 사본이 복제본입니다. 복제본끼리 맞추는 방법은 [acks 글](/posts/kafka-acks/)에 있습니다.

컨슈머는 컨슈머 그룹을 이뤄 파티션을 나눠 맡습니다. 일반 컨슈머 그룹에서는 파티션 하나를 그룹 안의 컨슈머 한 개만 읽습니다.

```map
title: 주문 메시지가 컨슈머에게 가는 길
size: [14, 7]
groups:
  - { t: 토픽 orders-lab, x: 4.2, y: 0, w: 5.2, h: 7, tone: blue }
  - { t: 배송 서비스의 그룹, x: 10.4, y: 0, w: 3.6, h: 7, tone: green }
nodes:
  - { id: prod, x: 0, y: 2.6, w: 2.2, h: 1.8, t: 주문 서비스, d: 프로듀서, tone: ink }
  - { id: p0, x: 4.6, y: 0.6, w: 4.4, h: 1.6, t: 파티션 0, d: "offset 0, 1, 2 …" }
  - { id: p1, x: 4.6, y: 2.7, w: 4.4, h: 1.6, t: 파티션 1 }
  - { id: p2, x: 4.6, y: 4.8, w: 4.4, h: 1.6, t: 파티션 2 }
  - { id: ca, x: 10.8, y: 1.2, w: 2.8, h: 1.8, t: 컨슈머 A, d: 0번과 1번 }
  - { id: cb, x: 10.8, y: 4.2, w: 2.8, h: 1.8, t: 컨슈머 B, d: 2번 }
edges:
  - { from: prod, to: p0, t: 키 abc, tone: blue }
  - { from: p0, to: ca }
  - { from: p1, to: ca }
  - { from: p2, to: cb }
foot: 파티션은 브로커에 저장됩니다. 그룹 안에서 한 파티션은 컨슈머 한 개가 맡습니다.
```

컨슈머 A가 0번에 쌓인 메시지는 offset 순서대로 읽습니다. 하지만 0번과 1번 중 어느 쪽을 먼저 읽을지는 정해져 있지 않습니다. 같은 주문의 메시지가 두 파티션에 나뉘면 ‘결제 완료’를 나중에 읽을 수 있습니다.

## 키를 붙이면 한 파티션에 모입니다

내 PC에서 실습용 Kafka 4.4 브로커 한 대가 `localhost:9092`로 떠 있다고 가정합니다. 내 PC의 Kafka 설치 폴더에서 파티션 3개짜리 토픽을 만듭니다. 같은 이름의 토픽이 이미 있으면 명령이 오류로 끝납니다. 그때는 이름을 바꿔서 아래 명령에 똑같이 씁니다.

```console
$ bin/kafka-topics.sh --bootstrap-server localhost:9092 --create \
  --topic orders-lab --partitions 3 --replication-factor 1
Created topic orders-lab.
```

같은 폴더에서 고객 ID `abc`를 키로 붙여 메시지 세 건을 보냅니다. `parse.key=true`는 한 줄을 `:` 앞의 키와 뒤의 값으로 나누라는 뜻입니다.

```bash
printf '%s\n' 'abc:주문 생성' 'abc:결제 완료' 'abc:배송 준비' |
  bin/kafka-console-producer.sh --bootstrap-server localhost:9092 \
  --topic orders-lab --reader-property parse.key=true \
  --reader-property key.separator=:
```

같은 폴더에서 0번 파티션만 처음부터 읽습니다. 아래 출력은 Kafka 4.4.0 콘솔 컨슈머 소스의 출력 형식에 맞춘 예시입니다.

```console
$ bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 \
  --topic orders-lab --partition 0 --offset earliest --max-messages 3 \
  --formatter-property print.partition=true \
  --formatter-property print.offset=true \
  --formatter-property print.key=true --formatter-property key.separator=,
Partition:0,Offset:0,abc,주문 생성
Partition:0,Offset:1,abc,결제 완료
Partition:0,Offset:2,abc,배송 준비
Processed a total of 3 messages
```

세 건이 모두 0번에 보낸 순서대로 들어 있습니다.

## 파티션 번호는 키의 해시로 정합니다

Kafka 4.4 자바 프로듀서는 메시지에 파티션이 지정돼 있으면 그대로 씁니다. 지정이 없고 키가 있으면 키의 바이트로 murmur2 해시를 구합니다. 해시는 입력이 같으면 늘 같은 숫자가 나오는 계산입니다. 이 숫자를 양수로 만든 뒤 파티션 수로 나눈 나머지가 파티션 번호입니다.

Kafka 시험 코드에 따르면 `abc`의 murmur2 값은 479,470,107입니다. 이 값은 이미 양수입니다. 3으로 나누면 몫이 159,823,369이고 나머지가 0입니다. 그래서 `abc`가 붙은 메시지는 파티션이 3개인 동안 늘 0번으로 갑니다.

키가 없으면 4.4 자바 프로듀서는 한 파티션에 `batch.size`(기본 16,384바이트) 이상을 보낸 뒤 다른 파티션으로 옮깁니다. 배치는 프로듀서가 파티션마다 모아 한 번에 보내는 메시지 묶음입니다. 2.3까지는 메시지마다 돌아가며 골랐고, 2.4부터 3.2까지는 새 배치를 만들 때 바꿨습니다. 어느 판이든 한 주문의 메시지가 한 파티션에 모인다는 보장은 없습니다.

키를 해시하는 방법은 클라이언트마다 다릅니다. C 라이브러리 librdkafka 2.16.0의 기본값 `consistent_random`은 CRC32라는 다른 해시를 씁니다. 자바 프로듀서와 같은 파티션을 고르게 하려면 `partitioner=murmur2_random`으로 맞춥니다.

## 파티션을 늘리면 같은 키가 옮겨 갑니다

배송 서비스를 더 빨리 돌리려고 파티션을 4개로 늘렸다고 해 봅니다. 늘린 파티션은 되돌릴 수 없으니 실습 토픽에서만 해 봅니다. 내 PC의 같은 폴더에서 실행하며, 성공하면 아무것도 출력하지 않습니다.

```bash
bin/kafka-topics.sh --bootstrap-server localhost:9092 --alter \
  --topic orders-lab --partitions 4
```

이제 479,470,107을 4로 나눕니다. 4 × 119,867,526 = 479,470,104이므로 나머지는 3입니다.

```compare
title: "키 abc의 메시지가 들어가는 파티션"
desc: Kafka 4.4 자바 프로듀서의 기본 동작입니다.
panels:
  - t: 파티션 3개
    sub: "479,470,107을 3으로 나눈 나머지 0"
    tone: green
    steps:
      - 주문 생성 | 0번 offset 0
      - 결제 완료 | 0번 offset 1
      - 배송 준비 | 0번 offset 2
  - t: 4개로 늘린 뒤
    sub: "479,470,107을 4로 나눈 나머지 3"
    tone: orange
    steps:
      - 앞의 세 건 | 0번에 그대로 남음
      - 배송 시작 | 3번 offset 0
    note: 0번과 3번 사이에는 읽는 순서가 정해지지 않습니다.
```

같은 폴더에서 같은 키로 한 건을 더 보냅니다.

```bash
printf '%s\n' 'abc:배송 시작' |
  bin/kafka-console-producer.sh --bootstrap-server localhost:9092 \
  --topic orders-lab --reader-property parse.key=true \
  --reader-property key.separator=:
```

같은 폴더에서 이번에는 3번 파티션을 읽습니다. 출력은 앞과 같은 소스의 형식에 계산한 파티션 번호를 넣은 예시입니다.

```console
$ bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 \
  --topic orders-lab --partition 3 --offset earliest --max-messages 1 \
  --formatter-property print.partition=true \
  --formatter-property print.offset=true \
  --formatter-property print.key=true --formatter-property key.separator=,
Partition:3,Offset:0,abc,배송 시작
Processed a total of 1 messages
```

Kafka는 기존 메시지를 새 파티션으로 옮기지 않습니다. 0번을 맡은 컨슈머가 밀려 있으면 ‘배송 시작’을 ‘배송 준비’보다 먼저 처리할 수 있습니다.

> [!WARNING]
> Kafka는 파티션 수를 줄이지 못합니다. 순서가 중요한 토픽은 늘리기 전에 공식 문서의 주의 사항을 봅니다. `auto.offset.reset=latest`를 쓰는 컨슈머는 새 파티션을 알아채기 전에 들어온 메시지를 건너뛸 수 있습니다.

## 컨슈머를 파티션보다 많이 띄우면

일반 컨슈머 그룹에서는 파티션 4개를 컨슈머 5개가 나눠 맡을 수 없습니다. 한 파티션은 컨슈머 하나만 읽으므로 다섯 번째 컨슈머는 맡을 파티션이 없습니다. 다른 컨슈머가 멈추면 그 파티션을 넘겨받을 수 있습니다. 각 컨슈머가 어디까지 읽었는지 저장하는 방법은 [offset 글](/posts/kafka/)에 있습니다.

실습을 마쳤으면 내 PC의 Kafka 설치 폴더에서 실습 토픽을 지웁니다.

```bash
bin/kafka-topics.sh --bootstrap-server localhost:9092 --delete --topic orders-lab
```
