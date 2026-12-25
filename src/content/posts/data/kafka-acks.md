---
title: "Kafka의 acks=all은 몇 대의 답을 기다릴까"
description: "주문을 복제하는 서버 세 대 중 한 대가 늦어지고 다른 한 대가 꺼지면, 두 대가 켜져 있어도 새 주문을 기록하지 못할 수 있습니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Kafka 4.4에서 프로듀서가 `acks=all`로 메시지를 보내면 리더 한 대의 응답만 기다립니다."
  - "리더를 포함해 현재 동기화된 복제본(ISR)이 모두 메시지를 기록해야 리더가 성공 응답을 보냅니다."
  - "`min.insync.replicas=2`이면 ISR에 한 대만 남았을 때 리더는 새 `acks=all` 요청을 거절합니다."
tags: [Kafka, acks, ISR, min.insync.replicas, 복제, 프로듀서]
needs: [kafka]
next: [kafka-idempotence, kraft-controller]
sources:
  - { t: "Apache Kafka 4.4 설계 문서, 파티션 복제와 리더 선출", u: "https://kafka.apache.org/44/design/design/" }
  - { t: "Apache Kafka 4.4 프로듀서 설정, acks", u: "https://kafka.apache.org/44/configuration/producer-configs/" }
  - { t: "Apache Kafka 4.4 브로커 설정, 최소 ISR 크기와 복제 지연", u: "https://kafka.apache.org/44/configuration/broker-configs/" }
  - { t: "Apache Kafka 4.4.0 소스, 리더의 쓰기 처리와 ISR 변경", u: "https://github.com/apache/kafka/blob/4.4.0/core/src/main/scala/kafka/cluster/Partition.scala" }
  - { t: "Apache Kafka 4.4.0 소스, 토픽 설정과 파티션 상태 출력 형식", u: "https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/TopicCommand.java#L268-L374" }
---

주문 서비스가 Kafka에 주문 한 건을 보내면 서버 세 대가 같은 내용을 기록합니다. 한 대가 뒤처지자 저장을 마쳤다는 답이 늦게 옵니다. 그런데 잠시 뒤 응답이 다시 빨라집니다. 뒤처진 서버에는 아직 복사할 주문이 잔뜩 남아 있습니다.

## 복제본은 세 개인데 ISR에는 두 대만 보입니다

Kafka에서 메시지를 저장하는 서버를 브로커라고 합니다. [주문 토픽의 0번 파티션](/posts/kafka/)을 브로커 5번, 6번, 7번이 맡습니다. 토픽 이름과 브로커 번호는 Kafka [공식 문서의 예시](https://kafka.apache.org/44/operations/basic-kafka-operations/)를 따릅니다.

6번 서버에서는 `localhost:9092`로 별도 인증 없이 Kafka에 접속할 수 있다고 가정합니다. 응답이 빨라진 뒤 6번 서버의 Kafka 설치 폴더에서 주문 토픽 `foo`를 조회합니다. 아래 예시는 Kafka 4.4의 `TopicCommand` 소스에 나온 출력 형식을 따릅니다.

```console
$ bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --topic foo
Topic: foo  ...  ReplicationFactor: 3  Configs: min.insync.replicas=2
  Topic: foo  Partition: 0  Leader: 5  Replicas: 5,6,7  Isr: 5,6  ...
```

`Replicas`는 이 파티션을 맡은 브로커 목록입니다. 주문을 처음 받아 기록하는 **리더**는 `Leader`에 나온 5번입니다. 리더에게서 주문을 가져와 자기 로그에 기록하는 6번과 7번을 **팔로워**라고 합니다. 리더까지 합쳐 복제본이 세 개라서 `ReplicationFactor`가 3입니다.

오른쪽 `Isr`에는 5번과 6번만 있습니다. ISR(in-sync replicas)은 Kafka가 동기화된 상태로 보는 복제본들의 집합입니다. 리더 자신과 리더의 기록을 제때 따라잡는 팔로워가 여기에 속합니다. 7번은 여전히 팔로워지만 복제가 늦어져 ISR에서 빠졌습니다.

## 성공했다는 답은 누가 보낼까

이 파티션에서는 리더인 5번만 주문 서비스에 답합니다. 주문 서비스처럼 메시지를 보내는 프로그램을 프로듀서라고 합니다. 프로듀서가 `acks=all`로 주문을 보내면 리더는 **ISR에 속한 복제본 전부**가 주문을 기록해야 성공이라고 답합니다.

팔로워는 리더에게 다음에 읽을 위치를 알려 주며 메시지를 요청합니다. 리더는 이 위치를 보고 팔로워가 앞서 가져간 메시지를 어디까지 기록했는지 압니다.

```seq
title: 7번이 ISR에서 빠진 뒤 들어온 주문 한 건
desc: "Kafka 4.4, `acks=all`, `min.insync.replicas=2`, ISR은 5번과 6번입니다."
actors: [프로듀서, 리더 5번, 팔로워 6번]
msgs:
  - { from: 프로듀서, to: 리더 5번, t: 주문 전송 }
  - { note: 주문 기록, at: 리더 5번 }
  - { from: 팔로워 6번, to: 리더 5번, t: 새 메시지 요청 }
  - { from: 리더 5번, to: 팔로워 6번, t: 주문 전달 }
  - { note: 주문 기록, at: 팔로워 6번 }
  - { from: 팔로워 6번, to: 리더 5번, t: 이 주문 다음부터 요청, tone: blue }
  - { from: 리더 5번, to: 프로듀서, t: 저장 성공, tone: green }
```

앞서 조회한 토픽의 `Configs`에 `min.insync.replicas=2`가 보입니다. 리더가 `acks=all` 요청을 받으려면 ISR에 적어도 두 대가 있어야 한다는 뜻입니다.

## 두 대가 기록해도 7번을 기다릴 때가 있습니다

7번이 처음 뒤처졌을 때로 돌아가 봅니다. 5번과 6번은 방금 들어온 주문을 기록했고 7번은 아직 가져가지 못했습니다. 이때는 세 대 모두 ISR에 있습니다.

ISR에 두 대 이상 있으니 리더는 주문을 받을 수 있습니다. 하지만 성공이라고 답하기엔 이릅니다. `acks=all`의 `all`에는 아직 7번도 들어 있기 때문입니다.

리더는 팔로워가 얼마 동안 로그 끝을 따라잡지 못했는지 봅니다. 이때 기준이 되는 `replica.lag.time.max.ms`의 기본값은 30,000ms(30초)입니다. 7번이 이 시간을 넘겨 계속 뒤처지면 리더는 7번을 ISR에서 빼도록 요청합니다.

ISR이 5번과 6번으로 줄어든 뒤에는 두 대가 새 주문을 기록하면 리더가 성공이라고 답할 수 있습니다. 앞에서 응답이 빨라진 이유입니다.

이때 5번을 점검하려고 한다면 7번이 ISR로 돌아올 때까지 기다리는 편이 좋습니다. 지금 5번을 끄면 ISR에 6번 한 대만 남습니다. 끄기 전에 6번 서버의 Kafka 설치 폴더에서 ISR이 모자란 파티션을 찾습니다.

```bash
bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe \
  --topic foo --under-replicated-partitions
```

이 옵션은 ISR이 복제본 수보다 적은 파티션만 보여 줍니다([`TopicCommand` 소스](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/TopicCommand.java#L774-L781)). 지금은 0번 파티션 줄이 나옵니다. 출력이 비어야 5번을 끕니다.

```timeline
title: 0번 파티션의 리더와 ISR이 바뀌는 순서
desc: "Kafka 4.4, 복제본 3개, `acks=all`, `min.insync.replicas=2`입니다."
events:
  - at: 평소
    t: 리더 5 · 팔로워 6, 7
    d: ISR 5, 6, 7 · 세 대가 기록하면 성공
    tone: green
  - at: 7번 지연
    t: 리더 5 · 팔로워 6, 7
    d: ISR 5, 6, 7 · 7번의 기록을 기다리는 중
    tone: orange
  - at: 7번 제외 후
    t: 리더 5 · 팔로워 6, 7
    d: ISR 5, 6 · 두 대가 기록하면 성공
    tone: blue
  - at: 5번 정지 후
    t: 새 리더 6 · 팔로워 7
    d: ISR 6 · 새 쓰기 거절
    tone: red
```

## 새 리더가 있어도 쓰기를 거절합니다

7번이 따라잡기 전에 5번이 꺼졌습니다. Kafka에서 브로커 상태를 관리하고 리더를 뽑는 일을 컨트롤러가 맡습니다. 컨트롤러가 5번의 장애를 감지하면 ISR에 남은 6번을 새 리더로 뽑습니다.

새 리더가 정해진 뒤 6번 서버의 Kafka 설치 폴더에서 다시 조회합니다. 아래는 `TopicCommand`의 출력 형식을 따라 0번 파티션만 남긴 예시입니다.

```console
$ bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --topic foo
...
  Topic: foo  Partition: 0  Leader: 6  Replicas: 5,6,7  Isr: 6  ...
```

켜져 있는 브로커는 6번과 7번 두 대입니다. 하지만 `Isr`에는 6번 하나만 남았습니다. 최소 두 대가 필요하므로 6번은 새 `acks=all` 요청을 거절합니다. 리더가 자기 로그에 주문을 쓰기도 전에 `NotEnoughReplicasException`이 발생합니다.

이 오류는 다시 보내면 성공할 수 있는 종류(`RetriableException`)입니다. 그래서 자바 프로듀서는 [`delivery.timeout.ms`](https://kafka.apache.org/44/configuration/producer-configs/#producerconfigs_delivery.timeout.ms)(기본 120,000ms) 동안 다시 보냅니다. 그때까지 ISR이 회복되지 않으면 주문 서비스의 `send()` 콜백이 오류를 받습니다.

[ELR](https://kafka.apache.org/44/operations/eligible-leader-replicas/)은 ISR에 속하지 않아도 새 리더가 될 수 있는 복제본을 따로 관리하는 기능입니다. Kafka 4.1부터는 클러스터를 새로 만들면 기본으로 켜집니다. 이 예시에서는 ISR에 늘 한 대 이상 남으므로 ELR을 켜든 끄든 새 리더와 쓰기 거절 여부가 같습니다. 위 출력에서 `...`로 생략한 자리에 `Elr` 칸이 있습니다.

5번이 꺼진 채로 7번이 밀린 주문을 마저 복사해 ISR에 다시 들어왔다고 해 봅니다. 6번 서버의 Kafka 설치 폴더에서 같은 명령으로 확인합니다. 아래도 `TopicCommand`의 출력 형식을 따른 예시입니다.

```console
$ bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --topic foo
...
  Topic: foo  Partition: 0  Leader: 6  Replicas: 5,6,7  Isr: 6,7  ...
```

`Leader`와 `Replicas`는 그대로인데 `Isr`에 7번이 돌아왔습니다. 이제 6번은 새 주문을 받아 자기 로그에 씁니다. 7번이 그 주문의 다음 위치부터 요청해 오면 6번은 주문 서비스에 성공이라고 답합니다.
