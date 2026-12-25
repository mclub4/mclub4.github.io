---
title: "Kafka에 같은 주문을 다시 보내면 두 번 저장될까"
description: "Kafka가 이미 저장한 주문을 다시 받았을 때, 누가 다시 보냈느냐에 따라 기록이 한 건일 수도 두 건일 수도 있습니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "멱등 전송을 켠 Kafka 프로듀서 객체가 스스로 재시도하면 이미 기록한 메시지를 또 저장하지 않습니다."
  - "앱이 같은 프로듀서로 `send()`를 다시 호출하면 새 전송입니다. 키와 내용이 같아도 두 전송이 모두 성공하면 두 건이 기록됩니다."
tags: [Kafka, 프로듀서, 멱등성, enable.idempotence, 재시도, 순번]
needs: [kafka-acks, kafka-batch]
next: [kafka-eos]
sources:
  - { t: "Apache Kafka 4.4 자바 API, KafkaProducer의 재시도와 send() 반환값", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html" }
  - { t: "Apache Kafka 4.4 프로듀서 설정, 멱등 전송의 조건", u: "https://kafka.apache.org/44/configuration/producer-configs/" }
  - { t: "Apache Kafka 업그레이드 안내, 3.0.0과 3.1.0의 기본값 오류", u: "https://kafka.apache.org/31/getting-started/upgrade/" }
  - { t: "Apache Kafka 4.4.0 소스, 프로듀서 세대와 배치 순번 비교", u: "https://github.com/apache/kafka/blob/4.4.0/storage/src/main/java/org/apache/kafka/storage/internals/log/ProducerStateEntry.java#L128-L137" }
  - { t: "Apache Kafka 4.4.0 소스, 중복 배치에 처음 기록한 위치를 반환하는 처리", u: "https://github.com/apache/kafka/blob/4.4.0/storage/src/main/java/org/apache/kafka/storage/internals/log/UnifiedLog.java#L1261-L1268" }
---

주문 앱이 Kafka에 주문 한 건을 보냈습니다. Kafka는 주문을 저장하고 성공이라고 답했는데, 그 답이 도중에 사라졌습니다. 잠시 뒤 똑같은 주문이 Kafka에 한 번 더 도착합니다.

## 앱은 몇 번 보냈을까

앱이 전송 함수 `send()`를 한 번만 호출해도 주문이 두 번 도착할 수 있습니다. 앱 안에서 주문을 받아 Kafka 서버로 보내는 일을 프로듀서가 맡습니다. 서버에서 답이 오지 않으면 프로듀서가 알아서 다시 보낼 수 있습니다.

이때 같은 메시지가 두 번 기록되는 일을 막는 기능이 **멱등 전송**입니다. 앱이 직접 `send()`를 두 번 호출했다면 이 기능이 켜져 있어도 두 건이 기록될 수 있습니다.

먼저 주문 앱에서 멱등 전송이 켜져 있는지 봅니다. 예제에서는 Kafka 4.4.0 자바 프로듀서를 사용합니다. 여러 건의 전송을 한꺼번에 확정하는 트랜잭션은 쓰지 않습니다.

주문 앱이 시작할 때 프로듀서를 하나 만들고 설정을 `INFO` 수준으로 기록했다고 해 봅니다. 내 리눅스 PC에서 로그 파일 `app.log`를 저장해 둔 폴더를 엽니다. 이 파일에서 멱등 전송 항목만 뽑습니다. 아래는 [Kafka 설정 로그의 출력 형식](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/common/config/AbstractConfig.java#L373-L387)을 따른 예시입니다.

```console
$ grep -oE 'enable\.idempotence = (true|false)' app.log
enable.idempotence = true
```

`true`면 켜져 있고 `false`면 꺼져 있습니다. 아무것도 나오지 않으면 로그에 프로듀서 설정을 출력한 부분(`ProducerConfig values`)이 있는지 먼저 확인합니다.

## 프로듀서는 같은 순번으로 다시 보냅니다

주문을 받는 Kafka 서버를 브로커라고 합니다. 브로커가 [저장에 성공했다고 답할 조건](/posts/kafka-acks/)을 정하는 설정이 `acks`입니다. 이 조건을 충족해도 답이 프로듀서에 도착하기 전에 연결이 끊길 수 있습니다.

프로듀서는 주문이 가는 길에 사라졌는지, 답이 오는 길에 사라졌는지 알 수 없습니다. 첫 요청이 브로커에 닿지 않았다면 다시 보낸 주문을 저장해야 합니다. 답만 사라졌다면 한 번 더 저장할 필요가 없습니다.

이 둘을 구별하려고 브로커는 [프로듀서마다 ID를 발급합니다](https://kafka.apache.org/44/design/design/). 프로듀서는 주문을 보낼 때 ID와 함께 순번을 보냅니다. 이 순번은 [토픽의 파티션](/posts/kafka/)마다 따로 셉니다. 같은 프로듀서가 두 파티션에 처음으로 주문을 한 건씩 보내면 양쪽 모두 [순번 0부터 시작합니다](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/internals/TxnPartitionEntry.java#L66-L73).

프로듀서 ID를 P라고 하겠습니다. 같은 ID로 순번을 다시 0부터 매길 때는 세대 번호(epoch)로 이전 순번과 구별합니다. 여기서는 세대가 바뀌지 않고 P가 주문 한 건만 보냅니다.

```seq
title: 앱은 한 번 호출하고 프로듀서는 두 번 보냅니다
desc: 멱등 전송을 켠 프로듀서 P가 같은 세대에서 주문 토픽의 0번 파티션에 보냅니다.
actors: [주문 앱, 프로듀서, 브로커]
msgs:
  - { from: 주문 앱, to: 프로듀서, t: "send() 한 번" }
  - { from: 프로듀서, to: 브로커, t: "ID P · 순번 0" }
  - { note: 주문 한 건 기록, at: 브로커, tone: green }
  - { from: 브로커, to: 프로듀서, t: 저장 성공, lost: true, tone: red }
  - { gap: 연결을 다시 맺고 자동 재시도 }
  - { from: 프로듀서, to: 브로커, t: "ID P · 순번 0" }
  - { note: 이미 기록한 순번, at: 브로커, tone: blue }
  - { from: 브로커, to: 프로듀서, t: 처음 저장한 위치, tone: green }
  - { from: 프로듀서, to: 주문 앱, t: 전송 성공, tone: green }
```

두 번째 요청을 받은 브로커는 주문 번호나 본문을 비교하지 않습니다. 0번 파티션에서 P가 보낸 순번 0을 찾습니다. 이미 기록한 주문이므로 로그 끝에 덧붙이지 않고 처음 저장한 위치(offset)를 알려 줍니다.

순번과 offset은 용도가 다릅니다. 순번은 프로듀서가 보내기 전에 붙입니다. offset은 브로커가 저장하면서 정합니다. 다른 프로듀서가 먼저 주문을 써 둔 파티션이라면 P의 첫 순번은 0이어도 저장 위치는 0보다 뒤입니다.

## 앱이 다시 보내면 순번이 달라집니다

프로듀서는 같은 파티션으로 가는 메시지 여러 건을 묶어서 보낼 수 있습니다. 이 묶음을 배치(batch)라고 합니다. 브로커는 프로듀서 ID별로 최근 배치의 첫 순번과 마지막 순번을 기억합니다.

이번에는 P가 처음부터 주문 세 건을 한 배치에 담았다고 해 봅니다. 각 주문의 순번은 0, 1, 2입니다. 프로듀서는 [주문 수만큼 다음 순번을 올립니다](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/internals/RecordAccumulator.java#L958-L967). 다음 배치는 `0 + 3 = 3`부터 시작합니다.

첫 배치의 성공 응답이 사라지면 프로듀서는 순번 0부터 2까지를 그대로 다시 보냅니다. 브로커는 이 파티션에서 P가 보낸 최근 배치를 확인합니다. 세대 번호가 같고 첫 순번과 마지막 순번까지 일치하므로 세 건 모두 다시 쓰지 않습니다.

이번에는 앱이 첫 주문을 넣어 `send()`를 한 번 더 호출합니다. 같은 파티션으로 보내는 다음 메시지이므로 순번은 3입니다. 주문 번호를 메시지 키로 쓰고 본문을 그대로 보내도 마찬가지입니다. 이 전송까지 성공하면 주문 세 건에 메시지는 네 건입니다.

프로듀서를 한 번 만들어 닫을 때까지를 한 세션이라고 합니다. 멱등 전송이 중복을 막아 주는 범위는 한 세션 안에서 프로듀서가 재시도한 전송입니다. 앱을 재시작한 뒤 새 프로듀서로 밀린 주문을 보내도 이전 세션의 주문과 합쳐 주지 않습니다.

## 설정을 생략해도 켜질까

Kafka 자바 프로듀서는 3.0부터 다른 설정과 충돌하지 않으면 멱등 전송을 기본으로 켜도록 바뀌었습니다. 다만 [3.0.0과 3.1.0에는 버그](https://kafka.apache.org/31/getting-started/upgrade/)가 있었습니다. 두 버전에서는 `enable.idempotence=true`를 직접 지정해야 켜졌습니다. 3.0.1, 3.1.1, 3.2.0에서 이 문제를 고쳤습니다.

주문 앱에서 쓰는 자바 클라이언트 버전을 확인한 다음 프로듀서에 넘긴 설정을 봅니다. Kafka 4.4.0에서 멱등 전송을 쓰려면 아래 세 조건을 모두 충족해야 합니다.

| 프로듀서 설정 | 멱등 전송에 필요한 값 |
| --- | --- |
| `acks` | `all` 또는 같은 뜻인 `-1` |
| `retries` | 재시도 횟수가 0보다 큼 |
| `max.in.flight.requests.per.connection` | 한 연결에서 답을 기다리는 요청이 최대 5개 |

마지막 조건이 5개인 이유는 브로커가 기억하는 배치 수에 있습니다. 각 파티션에서 프로듀서 ID별로 최근 배치를 다섯 개까지 기억합니다. 답을 받기 전에 요청을 더 많이 보내면 재시도할 배치가 이 범위에서 밀려날 수 있습니다.

예를 들어 나머지는 기본값으로 두고 `acks=1`만 지정하면 멱등 전송이 꺼집니다. 여기에 `enable.idempotence=true`도 명시하면 [설정 오류](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/ProducerConfig.java#L662-L670)(`ConfigException`)가 나서 프로듀서를 만들 수 없습니다.

`max.in.flight.requests.per.connection`은 `acks`와 다르게 동작합니다. Kafka [4.0부터](https://kafka.apache.org/44/getting-started/upgrade/) 이 값을 5보다 크게 설정할 때는 `enable.idempotence=false`도 지정해야 합니다. 생략하면 [같은 오류](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/ProducerConfig.java#L672-L676)가 납니다.

## 앱의 대기 시간이 먼저 끝났다면

그림처럼 주문 한 건만 보냈을 때로 돌아가 봅니다. 자바 프로듀서의 `send()`는 브로커의 답을 기다리지 않고 `Future`를 돌려줍니다. `Future`는 앱이 나중에 전송 결과를 확인할 때 쓰는 객체입니다.

앱은 `Future`의 `get()`을 호출해 결과를 기다립니다. 프로듀서가 전송을 재시도하는 동안 앱이 지정한 대기 시간이 끝날 수 있습니다. 이때 `get()`이 알리는 [시간 초과](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/internals/FutureRecordMetadata.java#L69-L80)는 앱이 더 이상 기다리지 않는다는 뜻입니다. **기다리던 전송은 취소되지 않습니다.**

주문 앱에서 이 시간 초과를 처리하는 코드를 봅니다. 처음 받은 `Future`에서 `get()`을 다시 호출하면 순번 0의 결과를 기다립니다. 같은 프로듀서로 같은 파티션에 `send()`를 다시 호출하면 순번 1로 같은 주문을 또 보냅니다.

두 번의 `send()`가 모두 성공했다면 각각의 전송 결과(`RecordMetadata`)에서 파티션과 offset을 비교합니다. 같은 토픽의 같은 파티션에 주문 번호는 하나인데 offset이 둘이면, 그 주문이 두 번 기록된 겁니다.

그래서 시간 초과가 나면 새로 `send()`하지 않고 처음 받은 `Future`를 다시 기다리도록 고칩니다. 프로듀서가 스스로 전송을 포기하는 시점은 [`delivery.timeout.ms`](https://kafka.apache.org/44/configuration/producer-configs/#producerconfigs_delivery.timeout.ms)(기본 120,000ms)입니다. 그 뒤에는 `get()`이 오류를 알립니다. 앱을 재시작해 다시 보내야 하는 경우는 멱등 전송이 막지 못합니다. 이때는 읽는 쪽에서 주문 번호로 중복을 거르거나 [트랜잭션](/posts/kafka-eos/)을 씁니다. 고친 뒤에도 같은 방법으로 주문 번호 하나에 offset이 하나인지 확인합니다.
