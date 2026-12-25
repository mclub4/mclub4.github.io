---
title: "Kafka 컨트롤러가 멈추면 메시지도 멈출까"
description: "Kafka에서 새 토픽을 만들 수 없는데도 기존 토픽에는 주문이 계속 쌓이는 이유를 두 리더의 역할로 풀어 봅니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "컨트롤러 과반수를 잃어도 기존 파티션의 리더가 요청을 받고 복제 조건을 충족하면 쓰기는 계속될 수 있습니다."
  - "컨트롤러 과반수가 없으면 새 토픽을 만들거나 멈춘 파티션 리더를 교체할 수 없습니다."
  - "컨트롤러 과반수를 잃은 동안에는 멈춘 복제본을 동기화 목록에서 뺄 수 없어 `acks=all` 요청이 시간 초과로 끝날 수 있습니다."
tags: [Kafka, KRaft, 컨트롤러, 메타데이터 로그, 파티션 리더, ISR]
needs: [kafka-acks, etcd-quorum]
next: [kafka-idempotence, lease-election]
sources:
  - { t: "Apache Kafka 4.4의 KRaft 구성과 메타데이터 쿼럼 조회", u: "https://kafka.apache.org/44/operations/kraft/" }
  - { t: "Apache Kafka 4.4 설계 문서의 복제와 파티션 리더 선출", u: "https://kafka.apache.org/44/design/design/" }
  - { t: "Apache Kafka 4.4.0 소스에서 브로커가 직접 처리하는 요청과 컨트롤러에 넘기는 요청", u: "https://github.com/apache/kafka/blob/4.4.0/core/src/main/scala/kafka/server/KafkaApis.scala#L163-L220" }
  - { t: "Apache Kafka 4.4.0 소스에서 읽을 수 있는 위치와 ISR 변경을 처리하는 코드", u: "https://github.com/apache/kafka/blob/4.4.0/core/src/main/scala/kafka/cluster/Partition.scala" }
  - { t: "Confluent의 KRaft 운영 문서에서 설명하는 컨트롤러 과반수 상실 시 브로커 동작", u: "https://docs.confluent.io/platform/8.4/kafka-metadata/kraft.html#loss-of-controller-quorum" }
---

주문 내역을 Kafka에 저장하는 쇼핑몰에서 반품 내역도 따로 저장하기로 했습니다. 반품 메시지를 모아 둘 토픽을 만들어 달라고 요청했는데 한참을 기다려도 답이 없습니다. 그사이 주문 서비스에는 새 주문을 저장했다는 답이 계속 옵니다.

## 같은 서버에 물었는데 리더가 둘입니다

Kafka에서 주문을 받아 저장하는 서버를 브로커라고 합니다. 컨트롤러는 파티션마다 리더와 복제본을 어느 브로커에 둘지 정합니다. 토픽 이름이나 담당 브로커처럼 Kafka가 관리하는 정보를 **메타데이터**라고 합니다.

Kafka는 [4.0부터](https://kafka.apache.org/44/getting-started/upgrade/) 메타데이터를 자체적으로 관리하는 KRaft 방식만 지원합니다. 여기서는 [Kafka 4.4.0](https://kafka.apache.org/downloads/)을 씁니다. 컨트롤러 세 대와 브로커 세 대를 서로 다른 서버에 둔 예입니다.

장애가 나기 전에 두 리더의 번호부터 확인합니다. 브로커 6번 서버에서 `localhost:9092`로 인증 없이 접속할 수 있다고 가정합니다. 클러스터와 토픽 정보를 조회할 권한이 필요합니다. 아래 명령은 모두 Kafka 배포본에 들어 있습니다.

6번 서버의 Kafka 설치 폴더에서 메타데이터 로그의 리더를 조회합니다. 아래는 Kafka 4.4의 KRaft 공식 문서에서 리더 번호만 남긴 출력입니다.

```console
$ bin/kafka-metadata-quorum.sh --bootstrap-server localhost:9092 describe --status
...
LeaderId:               3002
...
```

토픽이 생기거나 담당 브로커가 바뀌면 컨트롤러는 그 내용을 순서대로 기록합니다. 이 기록이 [메타데이터 로그](https://cwiki.apache.org/confluence/spaces/KAFKA/pages/158864865/KIP-631%2BThe%2BQuorum-based%2BKafka%2BController)입니다. 컨트롤러들은 이 로그에 변경을 기록할 리더를 한 대 뽑습니다. 지금은 3002번이 이 역할을 맡은 **활성 컨트롤러**입니다. 나머지 두 컨트롤러는 3002번에서 변경 내용을 가져옵니다.

이번에는 주문 토픽 `foo`를 봅니다. [Kafka는 토픽을 파티션으로 나눕니다](/posts/kafka/). 여기서는 주문을 모두 0번 파티션 하나에 저장합니다. 6번 서버의 같은 폴더에서 주문 토픽을 조회합니다. 아래는 [Kafka 4.4 공식 문서](https://kafka.apache.org/44/operations/basic-kafka-operations/)의 출력에서 파티션 한 줄만 남긴 예입니다.

```console
$ bin/kafka-topics.sh --bootstrap-server localhost:9092 --topic foo --describe
...
  Topic: foo  Partition: 0  Leader: 5  Replicas: 5,6,7  Isr: 5,6,7  ...
```

이번에는 `Leader: 5`가 나옵니다. 주문 서비스는 0번 파티션의 리더인 브로커 5번에 주문을 보냅니다. 6번과 7번은 5번에서 주문을 가져와 기록합니다. 두 명령의 `--bootstrap-server`에는 조회를 시작할 때 접속할 브로커를 지정합니다.

```map
title: 장애가 나기 전 두 리더가 맡은 기록
desc: 컨트롤러와 브로커를 따로 둔 예입니다. 화살표는 기록이 복사되는 방향입니다.
size: [10.4, 5.8]
groups:
  - { t: 컨트롤러 · 메타데이터 로그, x: 0, y: 0, w: 5, h: 5.8, tone: blue }
  - { t: 브로커 · 주문 토픽 0번 파티션, x: 5.4, y: 0, w: 5, h: 5.8, tone: green }
nodes:
  - { id: c, x: 0.8, y: 1, w: 3.4, h: 1.7, t: 리더 3002번, d: 0번의 리더는 5번, tone: blue }
  - { id: a, x: 0.3, y: 4, w: 2, h: 1.4, t: 3000번 }
  - { id: b, x: 2.7, y: 4, w: 2, h: 1.4, t: 3001번 }
  - { id: p, x: 6.2, y: 1, w: 3.4, h: 1.7, t: 리더 5번, d: 주문 내역, tone: green }
  - { id: f, x: 5.7, y: 4, w: 2, h: 1.4, t: 6번 }
  - { id: g, x: 8.1, y: 4, w: 2, h: 1.4, t: 7번 }
edges:
  - { from: c, to: a, tone: blue }
  - { from: c, to: b, tone: blue }
  - { from: p, to: f, tone: green }
  - { from: p, to: g, tone: green }
foot: 브로커도 확정된 메타데이터를 받아 둡니다. 그림에서는 이 연결을 생략했습니다.
```

## 컨트롤러 두 대가 멈추면 어디서 막힐까

3000번과 3001번이 꺼졌다고 해 봅니다. 메타데이터 변경을 확정하려면 [투표권이 있는 세 대 중 적어도 두 대](/posts/etcd-quorum/)가 같은 내용을 기록해야 합니다. 브로커 세 대는 이 투표에 참여하지 않습니다. 3002번 혼자서는 과반수를 채울 수 없어 활성 컨트롤러 자리도 유지할 수 없습니다.

이때 반품 토픽을 만들어 달라는 요청이 브로커에 도착합니다. 평소에는 브로커가 이 요청을 활성 컨트롤러에 넘깁니다. 컨트롤러는 메타데이터 로그에 [새 토픽의 이름과 파티션별 복제본 배치](https://github.com/apache/kafka/blob/4.4.0/metadata/src/main/java/org/apache/kafka/controller/ReplicationControlManager.java#L845-L856)를 기록해야 합니다. 지금은 이 변경을 확정할 수 없어 반품 토픽이 생기지 않습니다.

주문 서비스는 이미 5번에 연결돼 있습니다. 5번은 자신이 0번 파티션의 리더이고 6번과 7번이 주문을 복제한다는 사실을 압니다. 이 배치가 그대로라면 **주문 한 건을 더 받을 때 메타데이터를 바꿀 필요가 없습니다.**

주문 서비스는 [`acks=all`로 주문을 보냅니다](/posts/kafka-acks/). Kafka가 동기화된 상태로 보는 복제본 목록을 ISR이라고 합니다. 앞서 본 `Isr`에 있는 5번과 6번, 7번이 모두 새 주문을 기록하면 5번은 성공이라고 답할 수 있습니다. 이때 컨트롤러의 답은 기다리지 않습니다.

## 주문이 더 쌓이는지 확인합니다

장애 중에 주문 토픽을 조회했을 때 응답이 없어도 주문은 계속 들어올 수 있습니다. Kafka 4.4.0의 [`kafka-topics.sh --describe`](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/TopicCommand.java#L577-L589)는 복제본을 다른 브로커로 옮기는 중인지도 확인합니다. 브로커가 이 확인 요청을 컨트롤러에 넘기기 때문에 조회가 늦어질 수 있습니다.

이럴 때는 주문 서비스가 받은 응답을 확인하고 파티션 리더에게 어디까지 읽을 수 있는지 묻습니다. 여기서는 주문 서비스만 이 토픽에 쓰고 주문마다 메시지를 한 건씩 보냅니다. 여러 쓰기를 묶어 한꺼번에 확정하는 트랜잭션은 쓰지 않습니다.

파티션에서 메시지의 위치를 나타내는 번호가 offset입니다. `--time latest`로 조회하면 읽을 수 있는 마지막 메시지의 **다음 위치**가 나옵니다. 장애가 났을 때 첫 주문 한 건만 기록돼 있었다고 해 봅니다. 첫 주문의 위치는 0이므로 다음 위치는 1입니다.

6번 서버의 Kafka 설치 폴더에서 주문 토픽의 offset을 조회합니다. 아래는 Kafka 4.4.0 [GetOffsetShell의 출력 형식](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/GetOffsetShell.java#L83-L95)에 맞춘 출력 예시입니다.

```console
$ bin/kafka-get-offsets.sh --bootstrap-server localhost:9092 --topic foo --time latest
foo:0:1
```

왼쪽부터 토픽 이름, 파티션 번호, 다음 위치입니다. 컨트롤러 두 대가 여전히 꺼져 있는 동안 주문 서비스가 두 번째 주문을 보냅니다. 성공 응답이 오면 6번 서버의 같은 폴더에서 다시 조회합니다. 아래도 같은 소스의 형식을 따른 예입니다.

```console
$ bin/kafka-get-offsets.sh --bootstrap-server localhost:9092 --topic foo --time latest
foo:0:2
```

맨 끝 숫자가 1에서 2로 바뀌었습니다. 두 번째 주문이 1번에 들어가서 다음 위치가 `1 + 1 = 2`가 됐습니다. 여러 프로그램이 함께 쓰는 토픽이라면 이 숫자만으로 어느 주문이 들어갔는지 알 수 없습니다.

## 브로커도 한 대 멈추면 어떻게 될까

컨트롤러 두 대가 멈춘 상태에서 리더인 5번까지 꺼졌다고 해 봅니다. 6번과 7번에는 같은 주문 두 건이 남아 있습니다. 하지만 두 브로커가 투표로 다음 리더를 뽑지는 않습니다.

평소에는 활성 컨트롤러가 새 리더를 정하고 그 결과를 메타데이터 로그에 남깁니다. 지금은 컨트롤러 과반수가 없어 리더를 바꿀 수 없습니다. 주문 서비스가 6번에 접속해도 6번은 세 번째 주문을 받을 수 없습니다. 앞서 실행한 명령은 [파티션 리더에게 offset을 묻습니다](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/admin/internals/ListOffsetsHandler.java#L66). 따라서 5번이 꺼지면 새 값을 얻지 못합니다.

같은 상황에서 5번 대신 7번이 꺼지면 리더는 그대로입니다. [최소 동기화 복제본 수](https://kafka.apache.org/44/configuration/topic-configs/)를 `min.insync.replicas=2`로 정했다면 남은 두 대로도 충분해 보입니다.

그런데 ISR에서 7번을 빼려면 메타데이터를 바꿔야 합니다. 5번은 [ISR에서 7번을 빼 달라고 요청한 뒤에도](https://github.com/apache/kafka/blob/4.4.0/core/src/main/scala/kafka/cluster/Partition.scala#L1636-L1659) 변경이 확정될 때까지 7번이 주문을 복제하기를 기다립니다. 5번과 6번에 세 번째 주문이 기록돼도 `acks=all` 요청은 시간 초과로 끝날 수 있습니다. 주문 서비스의 프로듀서가 이 요청을 스스로 다시 보내는 경우라면 [멱등 전송](/posts/kafka-idempotence/)이 같은 주문을 두 번 기록하지 않게 막습니다. 앱이 `send()`를 다시 부르면 새 전송이라 두 건이 될 수 있습니다.

이때는 5번이 offset 조회에 답할 수 있습니다. 7번이 세 번째 주문을 복제하지 못한 채 ISR에 남아 있으면 두 번째 주문까지만 읽을 수 있습니다. 그래서 앞의 조회 결과도 `foo:0:2`에 머뭅니다.
