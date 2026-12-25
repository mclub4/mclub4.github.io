---
title: "Kafka에 주문이 쌓이는데 왜 한 건도 안 읽힐까"
description: "앱 주문 한 건 때문에 뒤에 들어온 매장 주문까지 주방 화면에 뜨지 않는 이유를 오프셋으로 짚어 봅니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`read_committed` 컨슈머는 열린 트랜잭션의 첫 메시지에서 멈추므로 같은 파티션에 뒤이어 쓴 다른 프로듀서의 메시지도 읽지 못합니다."
  - "복제 경계(HW)만 커지고 다음 읽기 위치와 읽기 경계(LSO)가 같은 값에 멈췄다면 이 파티션에서 더 읽을 수 없습니다."
  - "커밋이나 취소 표시까지 복제되고 같은 파티션에 결과를 기다리는 트랜잭션이 더 없으면 LSO가 HW까지 올라갑니다."
tags: [Kafka, LSO, high watermark, read_committed, 트랜잭션, lag]
needs: [kafka-eos, kafka-acks]
next: [kafka-poll, kafka-tombstone]
sources:
  - { t: "Kafka 4.4 자바 API, 트랜잭션 메시지와 endOffsets()", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html" }
  - { t: "Kafka 4.4.0 소스, describe-producers의 출력 형식", u: "https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/TransactionsCommand.java#L289-L374" }
  - { t: "Kafka 4.4.0 소스, 파티션의 읽기 경계 계산", u: "https://github.com/apache/kafka/blob/4.4.0/storage/src/main/java/org/apache/kafka/storage/internals/log/UnifiedLog.java#L671-L686" }
  - { t: "Kafka 4.4.0 소스, 종료 표시가 복제될 때까지 기다리는 이유", u: "https://github.com/apache/kafka/blob/4.4.0/storage/src/main/java/org/apache/kafka/storage/internals/log/ProducerStateManager.java#L241-L266" }
  - { t: "Kafka 4.4.0 자바 소스, 읽기 설정에 따른 파티션별 lag 계산", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/internals/SubscriptionState.java#L651-L660" }
---

매장 계산대에서 받은 주문 두 건이 주방 화면에 떴습니다. 그다음에 앱으로 받은 주문 한 건은 화면에 뜨지 않았습니다. 그때부터 계산대에서 받은 주문도 Kafka에 저장은 되는데 주방에는 보이지 않습니다.

## 2번에서 시작한 트랜잭션이 열려 있습니다

주문을 보내는 프로그램을 프로듀서라고 합니다. 앱 주문을 보내는 A와 매장 주문을 보내는 B가 [같은 파티션](/posts/kafka/)에 씁니다. 파티션 안에서 메시지의 위치를 나타내는 번호가 오프셋입니다. 매장 주문 두 건이 0번과 1번을 차지했으니 앱 주문은 2번입니다.

A는 [트랜잭션](/posts/kafka-eos/)을 열고 2번을 썼습니다. 아직 이 주문을 확정할지 취소할지 정하지 못했습니다. B는 트랜잭션 없이 3번, 4번, 5번을 잇따라 씁니다.

이미 주문이 들어오는 토픽 `orders`의 0번 파티션을 조회해 봅니다. 여기서는 두 프로듀서 모두 [멱등 전송](/posts/kafka-idempotence/)을 써서 Kafka가 각각의 전송 상태를 기록합니다.

관리 서버에 [Kafka 4.4.0](https://kafka.apache.org/community/downloads/) 배포판과 [JDK 21](https://kafka.apache.org/44/operations/java-version/)이 설치돼 있다고 가정합니다. 이 서버에서 `localhost:9092`로 별도 인증 없이 Kafka에 접속할 수 있습니다. 주문 토픽의 [읽기와 조회 권한](https://kafka.apache.org/44/security/authorization-and-acls/)이 필요합니다.

관리 서버의 Kafka 설치 폴더에서 실행합니다. 아래는 Kafka의 `TransactionsCommand` 소스에 나온 형식에 맞춰 두 프로듀서의 마지막 열만 남긴 예입니다. 첫 줄이 A, 둘째 줄이 B입니다. 실제 출력에서는 `ProducerId` 열로 구별합니다.

```console
$ bin/kafka-transactions.sh --bootstrap-server localhost:9092 \
  describe-producers --topic orders --partition 0
... CurrentTransactionStartOffset
... 2
... None
```

`CurrentTransactionStartOffset`은 현재 트랜잭션의 첫 메시지가 이 파티션에서 몇 번인지 알려 줍니다. 2는 A의 앱 주문을 가리킵니다. B에는 열린 트랜잭션이 없어서 `None`이 나옵니다.

## 2번을 건너뛰고 3번부터 읽으면 안 될까

주방 화면에 주문을 띄우는 프로그램이 Kafka에서 메시지를 읽는 컨슈머입니다. 취소한 주문이 주방에 들어가면 안 되므로 자바 컨슈머에 [`isolation.level=read_committed`](https://kafka.apache.org/44/configuration/consumer-configs/)를 설정했습니다.

지금 3번을 먼저 읽었다고 해 봅니다. 잠시 뒤 A가 2번을 확정하면 주방은 3번 다음에 2번을 받게 됩니다. Kafka는 한 파티션에서 오프셋 순서대로 메시지를 돌려줍니다. 그래서 **2번을 돌려줄지 건너뛸지 정해져야 3번도 받을 수 있습니다.**

파티션에 차례로 쌓인 기록을 로그라고 합니다. 이 파티션의 쓰기 요청을 받는 서버가 리더입니다. 리더는 자기 로그에 5번까지 썼지만 [복제](/posts/kafka-acks/)가 끝났다고 확인한 주문은 4번까지입니다.

```bits
title: 주문 토픽 0번 파티션에서 본 세 경계
desc: A는 2번을 쓴 뒤 트랜잭션을 끝내지 않았습니다. B는 트랜잭션 없이 썼습니다.
rows:
  - label: 리더의 로그 끝(LEO) 6
    cells: [B0, B1, A2, B3, B4, B5]
    groups:
      - { n: 6, t: 리더가 기록함, tone: blue }
  - label: 복제 경계(HW) 5
    cells: [B0, B1, A2, B3, B4, B5]
    groups:
      - { n: 5, t: 복제 확인, tone: blue }
      - { n: 1, t: 대기, tone: gray }
  - label: read_committed의 읽기 경계(LSO) 2
    cells: [B0, B1, A2, B3, B4, B5]
    groups:
      - { n: 2, t: 읽을 수 있음, tone: green }
      - { n: 4, t: 아직 읽을 수 없음, tone: orange }
foot: 글자는 프로듀서, 숫자는 오프셋입니다. 경계와 같은 번호는 그 범위에 들지 않습니다.
```

로그 끝(Log End Offset, LEO)은 리더가 다음에 쓸 위치입니다. 5번 다음이니 `5 + 1 = 6`입니다. 복제 경계(High Watermark, HW)는 복제를 확인한 마지막 위치에 1을 더한 값입니다. 여기서는 `4 + 1 = 5`입니다.

자바 컨슈머의 `endOffsets()`는 파티션별로 어디까지 읽을 수 있는지 알려 줍니다. 기본 설정인 `read_uncommitted`에서는 HW를 돌려줍니다. 이 설정으로도 5번은 아직 읽을 수 없습니다.

`read_committed`에서는 읽기 경계인 LSO(Last Stable Offset)를 돌려줍니다. 복제가 끝난 메시지 중 트랜잭션 결과를 기다리는 첫 메시지의 오프셋이 LSO입니다. 그런 메시지가 없으면 LSO는 HW와 같습니다. 그림에서는 **LSO가 2이므로 읽을 수 있는 마지막 주문은 1번**입니다.

## 주방 프로그램이 주문을 못 따라가는 걸까

그사이 B가 6번을 썼고 6번까지 복제도 끝났습니다. HW는 `6 + 1 = 7`이 됐습니다. A의 트랜잭션이 아직 열려 있다면 LSO는 그대로 2입니다.

두 설정으로 `endOffsets()`를 한 번씩 호출해 봅니다. 주문 내용은 가져오지 않고 주방 프로그램의 읽기 위치도 바꾸지 않습니다. 관리 서버의 Kafka 설치 폴더에서 새 Bash 셸을 열고 빈 작업 폴더에 조회 코드를 저장합니다.

```bash
kafka=$PWD
work=$(mktemp -d) && cd "$work" &&
cat > Ends.java <<'EOF'
import java.util.List;
import java.util.Map;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;

class Ends {
    public static void main(String[] args) {
        var part = new TopicPartition("orders", 0);
        for (var level : List.of("read_uncommitted", "read_committed")) {
            var config = Map.<String, Object>of(
                "bootstrap.servers", "localhost:9092",
                "isolation.level", level,
                "enable.auto.commit", false,
                "allow.auto.create.topics", false);
            try (var c = new KafkaConsumer<>(config,
                    new ByteArrayDeserializer(), new ByteArrayDeserializer())) {
                System.out.println(level + " " + c.endOffsets(List.of(part)).get(part));
            }
        }
    }
}
EOF
```

관리 서버의 같은 셸에서 Kafka 설치 폴더의 `libs`를 지정해 실행합니다. 아래는 자바 API의 `endOffsets()` 설명에 따라 앞에서 계산한 값을 넣은 출력 예시입니다.

```console
$ java -cp "$kafka/libs/*" Ends.java
read_uncommitted 7
read_committed 2
```

두 줄은 서로 다른 시각에 조회한 값입니다. 주문이 계속 들어오면 같은 명령을 여러 번 실행해 어느 쪽이 움직이는지 봅니다.

이번에는 주방 프로그램에서 같은 파티션의 다음 읽기 위치를 봅니다. 실행 중인 자바 컨슈머의 `position()`이 알려 주는 값입니다. [그룹이 재시작할 때 쓸 위치](/posts/kafka/)와는 다를 수 있습니다.

주방 프로그램은 1번까지 받아서 다음 위치가 2입니다. `read_committed` 컨슈머의 파티션별 지표 [`records-lag`](https://kafka.apache.org/44/operations/monitoring/)는 LSO에서 다음 읽기 위치를 뺀 값입니다. 여기서는 `2 − 2 = 0`입니다. 복제까지 끝난 주문이 `7 − 2 = 5`건이나 남았는데도 주방이 당장 더 받을 주문은 없습니다.

반대로 일곱 건 모두 트랜잭션 없이 썼다면 LSO도 HW와 같은 7입니다. 다음 읽기 위치가 2라면 `records-lag`는 `7 − 2 = 5`입니다. 이번에는 다섯 건을 지금 읽을 수 있습니다.

열린 트랜잭션이 없는데도 `records-lag`가 계속 커진다면 주방 프로그램이 [`poll()`을 얼마나 자주 부르는지](/posts/kafka-poll/) 확인합니다. `poll()`은 주문을 한 묶음씩 받아 오는 함수입니다. 이미 받은 주문을 화면에 띄우느라 다음 호출이 늦어질 수 있습니다.

## 앱 주문을 취소해도 매장 주문은 들어옵니다

처음처럼 2번에서 트랜잭션이 열려 있다면 A의 실행 로그를 봅니다. 2번을 쓴 뒤 어느 작업에서 멈췄는지, Kafka에 커밋이나 취소를 요청했는지 확인합니다.

트랜잭션을 관리하는 브로커를 트랜잭션 코디네이터라고 합니다. A가 아무것도 하지 않아도 제한 시간이 지나면 코디네이터가 트랜잭션을 취소합니다. A는 [`transaction.timeout.ms`](https://kafka.apache.org/44/configuration/producer-configs/#producerconfigs_transaction.timeout.ms)로 제한 시간을 정합니다. 기본값은 60초입니다. 이 시간은 브로커의 [`transaction.max.timeout.ms`](https://kafka.apache.org/44/configuration/broker-configs/#brokerconfigs_transaction.max.timeout.ms)로 정한 최댓값을 넘을 수 없습니다. 이 설정의 기본값은 15분입니다.

브로커가 정한 최대 시간이 지나도 `CurrentTransactionStartOffset`이 2라면 [KIP-664](https://cwiki.apache.org/confluence/display/KAFKA/KIP-664%3A+Provide+tooling+to+detect+and+abort+hanging+transactions)에서 도입한 `kafka-transactions.sh`를 씁니다. `find-hanging`으로 끝나지 않은 트랜잭션을 확인한 뒤 `abort`로 취소합니다. 이 파티션이라면 `abort --topic orders --partition 0 --start-offset 2`입니다.

> [!WARNING]
> `abort`는 되돌릴 수 없습니다. 취소한 트랜잭션의 2번 앱 주문은 `read_committed` 컨슈머에게 전달되지 않으므로 A가 다시 보내야 합니다. 먼저 A의 프로세스가 끝났는지 확인합니다. 도구 도움말에는 이 명령에 관리자 권한이 필요하다고 적혀 있습니다([`TransactionsCommand` 소스](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/TransactionsCommand.java#L105-L127)). 브로커는 클러스터 자원의 `Alter` 권한을, 그것이 없으면 `ClusterAction` 권한을 확인합니다([`KafkaApis` 소스](https://github.com/apache/kafka/blob/4.4.0/core/src/main/scala/kafka/server/KafkaApis.scala#L1749-L1754)). 앞에서 말한 읽기와 조회 권한으로는 실행할 수 없습니다.

A가 트랜잭션을 커밋하거나 취소하면 Kafka는 같은 파티션에 결과를 표시합니다. 이 종료 표시도 오프셋 하나를 차지합니다. B가 6번에서 쓰기를 멈췄다면 종료 표시는 7번입니다.

리더가 종료 표시를 쓰면 A의 시작 위치는 `None`으로 바뀝니다. 그래도 **종료 표시까지 복제돼야** LSO가 2를 넘어갑니다. 다른 트랜잭션이 없으므로 그때는 HW와 LSO가 모두 `7 + 1 = 8`입니다.

종료 표시까지 복제된 뒤 관리 서버의 같은 셸과 작업 폴더에서 다시 확인합니다. 아래는 `TransactionsCommand` 소스의 출력 형식과 `endOffsets()`의 반환 규칙을 따른 예입니다.

```console
$ "$kafka/bin/kafka-transactions.sh" --bootstrap-server localhost:9092 \
  describe-producers --topic orders --partition 0
... CurrentTransactionStartOffset
... None
... None
$ java -cp "$kafka/libs/*" Ends.java
read_uncommitted 8
read_committed 8
```

커밋과 취소 중 어느 쪽이든 두 경계는 8입니다. 차이는 주방 프로그램이 2번부터 다시 읽을 때 처음 받는 주문에 있습니다.

| 7번 종료 표시까지 복제된 뒤 | `read_committed`로 2번부터 읽은 결과 | 새로 받은 주문 수 |
| --- | --- | --- |
| A가 커밋 | 2, 3, 4, 5, 6 | 앱 1건과 매장 4건 |
| A가 취소 | 3, 4, 5, 6 | 매장 4건 |

7번은 Kafka가 트랜잭션 결과를 적어 둔 자리라 주방에는 전달하지 않습니다. 앱 주문을 취소했다면 화면에는 1번 다음에 매장 주문 3번이 뜹니다.

확인을 마쳤으면 같은 셸에서 작업 폴더를 나와 조회 코드를 넣은 폴더를 지웁니다.

```bash
cd "$kafka" && rm -r -- "$work"
```
