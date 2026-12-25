---
title: "Kafka 컨슈머가 살아 있는데 왜 파티션이 넘어갈까"
description: "택배사 API가 매번 1초 만에 답해도 송장 500건을 차례로 조회하면 다음 poll()이 늦어집니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Kafka 4.4 자바 컨슈머가 기본 `classic` 방식으로 구독할 때 하트비트는 메시지 처리가 어디까지 진행됐는지 알려 주지 않습니다."
  - "`poll()` 호출 간격이 `max.poll.interval.ms`(기본 5분)를 넘으면 동적 멤버는 그룹 탈퇴를 요청합니다."
  - "같은 제한을 넘긴 정적 멤버는 하트비트를 멈추고, 그 상태로 세션이 만료되면 다른 멤버가 파티션을 넘겨받습니다."
tags: [Kafka, 컨슈머 그룹, 하트비트, max.poll.interval.ms, max.poll.records, 정적 멤버]
needs: [kafka]
next: [kafka-rebalance, kafka-commit-gap]
sources:
  - { t: "Kafka 4.4 컨슈머 설정과 기본값", u: "https://kafka.apache.org/44/configuration/consumer-configs/" }
  - { t: "Kafka 4.4 자바 API, 그룹에 남으려면 poll()을 호출해야 하는 이유", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html" }
  - { t: "Kafka 4.4.0 자바 소스, 시간 초과 경고와 그룹 탈퇴 조건", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/internals/AbstractCoordinator.java#L1149-L1194" }
  - { t: "Kafka 버전별 변경 사항, 하트비트 전용 스레드와 정적 멤버 도입 시점", u: "https://kafka.apache.org/31/getting-started/upgrade/" }
  - { t: "Kafka 4.4.0 자바 소스, poll() 호출 간격을 재는 시점과 단위", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/internals/metrics/KafkaConsumerMetrics.java#L41-L101" }
---

배송 조회 프로그램 A와 B가 송장 번호를 나눠 처리합니다. A가 택배사에 배송 상태를 묻고 답을 기다립니다. 그사이 B가 A 몫까지 넘겨받습니다. 그런데 A는 꺼진 적도 없고 상태 확인 요청에도 바로 답합니다.

## A의 로그에 남은 경고

A와 B는 Kafka에서 송장 번호를 읽는 컨슈머입니다. 둘은 [같은 그룹에서 파티션을 나눠 맡습니다](/posts/kafka/). 여기서는 [2026년 10월에 나온 Kafka 4.4](https://kafka.apache.org/44/configuration/consumer-configs/)의 자바 컨슈머가 기본 그룹 프로토콜인 `classic`을 씁니다. 둘 다 `subscribe()`로 배송 조회 토픽을 구독해 파티션을 자동으로 배정받습니다.

파티션이 B로 넘어가기 직전, A의 로그에서 이런 경고를 찾을 수 있습니다. 다음은 Kafka 4.4.0 자바 소스에 나오는 경고의 첫 문장입니다.

```text
... consumer poll timeout has expired. ...
```

A 안에서 Kafka와 통신하는 부분이 Kafka 클라이언트입니다. 배송 조회 코드는 클라이언트의 `poll()` 함수를 호출해 메시지를 한 묶음씩 받아 옵니다. 그런 다음 송장 번호를 하나씩 꺼내 택배사 API를 호출합니다. 마지막 송장까지 조회를 마쳐야 다시 `poll()`을 부릅니다.

이 경고는 **정해진 시간 안에 다음 `poll()` 호출이 없었다**는 뜻입니다. 택배사가 매번 제때 답해도 이 경고가 나올 수 있습니다.

## 하트비트는 누가 보낼까

그룹을 관리하는 Kafka 서버를 코디네이터라고 합니다. 컨슈머는 코디네이터에 주기적으로 신호를 보내 자신이 살아 있다고 알립니다. 이 신호가 하트비트(heartbeat)입니다.

한 프로그램 안에서 서로 다른 일을 동시에 맡을 수 있는 실행 단위를 스레드라고 합니다. Kafka 0.10.1.0부터 자바 컨슈머는 하트비트를 보낼 스레드를 따로 둡니다. 배송 조회를 맡은 스레드가 응답을 기다리는 동안에도 하트비트를 보낼 수 있습니다.

`group.instance.id`를 지정하지 않은 컨슈머를 동적 멤버라고 합니다. A와 B는 둘 다 동적 멤버이고 코디네이터와 통신하는 데 문제가 없습니다.

```seq
title: A가 택배사 응답을 기다리는 동안
desc: Kafka 4.4 자바 컨슈머가 classic 방식으로 구독한 예입니다. A와 B는 동적 멤버입니다.
actors: [A의 조회 코드, A의 클라이언트, 코디네이터]
msgs:
  - { from: A의 조회 코드, to: A의 클라이언트, t: "poll()" }
  - { from: A의 클라이언트, to: A의 조회 코드, t: 송장 번호 한 묶음, dash: true }
  - { note: 택배사 응답 대기, at: A의 조회 코드, tone: orange }
  - { from: A의 클라이언트, to: 코디네이터, t: 하트비트, tone: blue }
  - { gap: 조회를 계속하지만 다음 poll() 호출은 없음 }
  - { from: A의 클라이언트, to: 코디네이터, t: 하트비트, tone: blue }
  - { note: "poll() 간격이 기본 5분을 넘김", at: A의 클라이언트, tone: red }
  - { from: A의 클라이언트, to: 코디네이터, t: 그룹 탈퇴 요청, tone: red }
  - { note: 파티션을 다시 나눠 B가 맡음, tone: orange }
```

코디네이터가 A를 그룹 멤버로 인정하는 기간을 세션이라고 합니다. 코디네이터는 하트비트를 받을 때마다 세션을 연장합니다. 마지막 하트비트 이후 `session.timeout.ms`가 지나면 세션을 끝내고 A를 그룹에서 뺍니다. 이 설정의 기본값은 Kafka 3.0.0부터 45초입니다.

A의 클라이언트는 조회 코드가 다시 `poll()`을 부르는지 봅니다. 두 호출 사이의 최대 간격은 `max.poll.interval.ms`로 정합니다. 기본값은 300,000ms, 즉 5분입니다. **하트비트가 도착해도 5분을 새로 세지 않습니다.**

그림에서는 A의 클라이언트가 5분이 지나자 먼저 탈퇴를 요청합니다. 코디네이터가 이 요청을 받으면 그룹이 파티션을 다시 나눠 맡습니다. 이 과정을 리밸런스라고 합니다.

탈퇴한 A가 남은 송장을 마저 조회한 뒤 `commitSync()`를 부르면 `CommitFailedException`으로 실패합니다([`ConsumerCoordinator` 소스](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/internals/ConsumerCoordinator.java#L1308-L1330)). B는 마지막으로 커밋된 위치부터 같은 송장을 다시 조회합니다.

## 정적 멤버라면 언제 파티션이 넘어갈까

Kafka 2.3.0부터는 그룹 안에서 서로 다른 고정 ID를 `group.instance.id`에 지정할 수 있습니다. 이렇게 참여한 컨슈머가 정적 멤버입니다.

A가 정적 멤버라면 `poll()` 간격이 제한을 넘어도 탈퇴를 요청하지 않습니다. 하트비트 전송만 멈춥니다. 이때 B가 바로 A의 파티션을 가져가지는 않습니다. A가 돌아오지 않으면 세션이 끝난 뒤에야 B가 넘겨받습니다.

5분은 A가 `poll()`을 호출한 때부터 셉니다. 45초는 코디네이터가 A의 마지막 하트비트를 받은 때부터 셉니다. 하트비트는 5분이 되기 직전까지 갔으므로, 파티션은 마지막 `poll()` 뒤 5분에 45초 가까이를 더한 때 넘어갑니다. 정확한 시각은 마지막 하트비트가 도착한 때에 따라 달라집니다.

## 한 건에 1초인데 5분을 넘깁니다

`max.poll.records`는 `poll()` 한 번에 돌려주는 메시지 수의 상한입니다. Kafka 0.10.1.0부터 기본값은 500건입니다. 이 설정은 클라이언트가 서버에서 한 번에 읽어 오는 양을 제한하지 않습니다. 이미 읽어 둔 메시지가 상한보다 많으면 여러 번에 나눠 돌려줍니다.

송장 한 건을 조회하는 데 매번 1초가 걸린다고 해 봅니다. 500건을 한 번에 받아 차례로 조회하면 `500 × 1초 = 500초`가 걸립니다. 300번째 답이 왔을 때 이미 5분을 다 썼습니다. A가 다음 `poll()`을 부르려면 아직 200건을 더 조회해야 합니다.

시험 환경에서 A의 `max.poll.records`를 절반인 250으로 줄여 봅니다. A의 컨슈머 설정에 `max.poll.records=250`을 넣고 다시 시작합니다. 같은 500건을 처리하는 데 여전히 500초가 걸립니다. 달라지는 건 **중간에 한 번 더 `poll()`을 부른다**는 점입니다.

```spans
title: 송장 500건을 한 건에 1초씩 조회할 때
desc: 매번 상한만큼 받아 한 건씩 조회합니다. 조회 외에 걸리는 시간은 뺐습니다.
axis: { from: 0, to: 500, step: 100, unit: 초 }
rows:
  - t: 기본 호출 간격 상한
    bars: [{ from: 0, to: 300, t: 첫 호출부터 300초, tone: blue }]
  - t: 한 번에 500건
    bars: [{ from: 0, to: 500, t: 다음 호출까지 500초, tone: red }]
  - t: 한 번에 250건
    bars:
      - { from: 0, to: 250, t: 첫 250건, tone: green }
      - { from: 250, to: 500, t: 다음 250건, tone: green }
foot: 250초에 다시 poll()을 부르면 그때부터 새로 300초를 셉니다.
```

경고 로그는 `max.poll.interval.ms`를 늘리는 방법도 권합니다. 이 값을 늘리면 정말 멈춘 컨슈머를 그만큼 늦게 찾아냅니다. 그동안 그 파티션의 송장은 아무도 조회하지 않습니다.

> [!WARNING]
> 기본 설정에서 송장 한 건을 조회하다 5분을 넘긴다면 `max.poll.records`를 1로 줄여도 늦습니다. [재시도까지 포함해 API 응답을 얼마나 기다릴지](/posts/deadline-budget/) 먼저 정합니다.

## 다음 호출이 아직 없다면

A의 자바 컨슈머 지표에서 `last-poll-seconds-ago`를 봅니다. 마지막으로 `poll()`을 부른 뒤 흐른 시간입니다. 조회가 도중에 멈췄다면 이 값은 초 단위로 계속 커집니다.

`time-between-poll-max`는 최근에 기록한 `poll()` 호출 간격 중 가장 긴 값을 밀리초로 보여 줍니다. 기본 설정에서는 각 기록이 1분~1분 30초 동안만 남습니다. **`poll()`을 다시 호출해야** 직전 호출과의 간격이 이 지표에 반영됩니다. A가 아직 응답을 기다린다면 최댓값만 봐서는 지금 얼마나 늦었는지 모릅니다.

`max.poll.records`를 바꾸기 전과 후에 같은 송장 500건으로 두 지표를 비교합니다. 아래는 자바 클라이언트의 지표 계산법을 앞 그림에 적용한 예입니다. A는 파티션이 넘어가도 이미 받은 송장을 끝까지 조회한다고 가정합니다. 마지막 응답이 오면 곧바로 `poll()`을 부릅니다.

| 순서대로 조회한 시간만 계산(건당 1초) | 한 번에 500건 | 한 번에 250건 |
| --- | --- | --- |
| 300초에 본 `last-poll-seconds-ago` | 300초 | 300 − 250 = 50초 |
| 500초에 다시 호출한 직후의 `time-between-poll-max` | 500,000ms | 250,000ms |

250건씩 받으면 한 묶음을 조회하고도 `300 − 250 = 50`초의 여유가 있습니다. 실제로는 재시도와 결과 저장에도 시간이 듭니다. 이 시간까지 더한 호출 간격이 300,000ms보다 짧은지 확인합니다.

같은 시간대에 배송 조회를 마친 송장 수도 함께 봅니다. 조회를 다른 스레드에 맡기면 한 건도 끝내지 못한 채 `poll()`만 제때 부를 수 있기 때문입니다.
