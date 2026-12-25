---
title: "Kafka 컨슈머를 늘렸는데 왜 다른 작업도 멈출까"
description: "담당이 그대로인 파티션을 반납했다가 다시 받는 이유를 Kafka 컨슈머 로그에서 짚어 봅니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Kafka 4.4 자바 컨슈머가 모두 기본 방식으로 구독하면 새 멤버가 들어올 때 읽기가 잠시 끊깁니다. 기존 멤버가 다시 맡을 파티션까지 반납하기 때문입니다."
  - "Classic 그룹에서 모두 협력적 재할당을 쓰면 담당이 바뀌는 파티션만 반납합니다. 그래도 그룹 전체가 다시 모여야 합니다."
  - "Kafka 4.0부터는 멤버가 모두 Consumer 프로토콜을 쓰면 서버가 멤버별로 파티션을 배정합니다. 이때 서버는 그룹 전체가 모일 때까지 기다리지 않습니다."
tags: [Kafka, 컨슈머 그룹, 리밸런싱, CooperativeStickyAssignor, group.protocol, KIP-848]
needs: [kafka-poll]
next: [kafka-eos]
sources:
  - { t: "Kafka 4.4의 Consumer 프로토콜과 서버 및 클라이언트 설정", u: "https://kafka.apache.org/44/operations/consumer-rebalance-protocol/" }
  - { t: "Kafka 4.4 자바 컨슈머의 그룹 프로토콜과 기본 할당 전략", u: "https://kafka.apache.org/44/configuration/consumer-configs/" }
  - { t: "KIP-429, 협력적 재할당에서 파티션을 넘기는 순서", u: "https://cwiki.apache.org/confluence/spaces/KAFKA/pages/103090108/KIP-429%2BKafka%2BConsumer%2BIncremental%2BRebalance%2BProtocol" }
  - { t: "KIP-848, 코디네이터가 멤버별로 할당을 조정하는 과정", u: "https://cwiki.apache.org/confluence/spaces/KAFKA/pages/217387038/KIP-848%2BThe%2BNext%2BGeneration%2Bof%2Bthe%2BConsumer%2BRebalance%2BProtocol" }
  - { t: "Kafka 4.4.0 소스, 컨슈머 그룹 유형과 할당 전략 출력", u: "https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/consumer/group/ConsumerGroupCommand.java" }
---

주문이 들어올 때마다 재고를 차감하는 서버가 두 대 있습니다. 주문이 밀려 한 대를 더 켰습니다. 그런데 잠시 동안 초당 처리하는 주문 수가 오히려 줄었습니다. 새 서버에 일감을 하나도 넘기지 않은 쪽까지 주문을 읽지 못했습니다.

## 로그에 같은 파티션이 두 번 찍힙니다

주문을 Kafka에서 읽어 오는 프로그램을 컨슈머라고 합니다. 서버마다 자바 컨슈머를 하나씩 띄웁니다. 기존 두 대를 A와 B, 새로 들어온 한 대를 C라고 부르겠습니다.

주문을 모아 두는 곳이 토픽이고, 토픽 안에서 주문을 나눠 담는 단위가 파티션입니다. 셋은 [같은 그룹에서 파티션을 나눠 맡습니다](/posts/kafka/). 처음에 A는 0번과 1번을, B는 2번을 읽습니다. C가 들어오면서 A의 1번만 C로 넘어간다고 해 봅니다.

이때 B의 프로그램 로그에서 주문 토픽 이름인 `orders`를 찾아봅니다. 아래는 [Kafka 4.4.0 자바 소스](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/internals/ConsumerRebalanceListenerInvoker.java#L56-L83)의 INFO 로그 형식을 따른 예입니다.

```text
... Revoke previously assigned partitions [orders-2]
...
... Adding newly assigned partitions: [orders-2]
```

첫 줄에서 B는 `orders-2`, 즉 주문 토픽의 2번 파티션을 반납합니다. 마지막 줄에서 같은 2번을 다시 받습니다. 그사이 B는 2번에서 새 주문을 읽을 수 없습니다. C가 들어오기 전과 후의 담당 목록만 비교하면 읽기가 끊긴 걸 알 수 없습니다.

## 담당을 정하기 전에 먼저 반납합니다

컨슈머 그룹이 파티션을 다시 나누는 과정을 리밸런싱이라고 합니다. [다음 `poll()` 호출이 늦어져도](/posts/kafka-poll/) 리밸런싱이 일어날 수 있습니다. 여기서는 A와 B가 모두 제때 주문을 읽고 있었습니다. C가 같은 그룹에 들어오면서 리밸런싱이 시작됐습니다.

여기서는 두 가지를 나눠 봅니다. 그룹 프로토콜(Classic 또는 Consumer)은 누가 파티션을 나누는지 정합니다. 반납 방식(일괄 반납 또는 협력적 재할당)은 언제 파티션을 내려놓는지 정합니다. 앞의 예에서 세 컨슈머는 `subscribe()`로 주문 토픽 하나만 구독합니다. 그룹 프로토콜로는 Kafka 4.4 자바 컨슈머의 기본값인 Classic을 씁니다.

Classic에서는 컨슈머 중 하나가 리더를 맡아 파티션을 나눕니다. 그룹을 관리하는 Kafka 서버를 코디네이터라고 합니다. 코디네이터는 멤버들의 구독 정보를 모아 리더에게 건넵니다. 리더가 각자 맡을 파티션을 정하면 코디네이터가 그 결과를 멤버들에게 돌려줍니다.

리더가 파티션을 나누는 방법을 할당 전략이라고 합니다. 기본 전략인 [`RangeAssignor`](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/RangeAssignor.html)는 토픽마다 파티션을 번호순으로 나눕니다. 여기서는 멤버의 실제 ID를 정렬하면 A, C, B 순이라고 가정합니다. 파티션이 세 개이니 A가 0번, C가 1번, B가 2번을 맡습니다.

그런데 이 전략을 쓰면 기존 멤버가 **새 배정을 알기 전에 맡은 파티션을 전부 반납합니다.** 이를 일괄 반납(eager) 방식이라고 합니다. B가 2번을 반납했는데 A가 아직 앞서 받은 주문을 처리 중이라고 해 봅니다. A도 그룹에 다시 참여해야 리더가 새 배정을 계산할 수 있습니다. 그동안 2번 파티션에 들어온 주문도 밀립니다.

## Classic에서도 1번만 반납할 수 있습니다

Kafka [2.4부터](https://kafka.apache.org/24/javadoc/org/apache/kafka/clients/consumer/CooperativeStickyAssignor.html) 자바 컨슈머는 협력적 재할당(cooperative)도 지원합니다. 세 대 모두 할당 전략으로 `CooperativeStickyAssignor`만 쓰는 경우를 봅니다. 이번에는 A와 B가 그룹에 다시 참여할 때 지금 맡은 파티션 목록을 보냅니다.

```compare
title: Classic 그룹에서 A의 1번만 C로 옮기는 경우
desc: 처음에 A는 0번과 1번을, B는 2번을 맡습니다. 도중에 멤버가 더 바뀌지 않습니다.
panels:
  - t: 일괄 반납
    tone: orange
    sub: RangeAssignor
    steps:
      - 배정 전 | A는 0번과 1번 반납, B는 2번 반납
      - 첫 배정 | A는 0번, C는 1번, B는 2번
    note: B가 2번을 다시 받습니다.
  - t: 협력적 재할당
    tone: blue
    sub: CooperativeStickyAssignor
    steps:
      - 첫 배정 | A는 0번 유지, B는 2번 유지
      - 반납 | A가 1번만 반납
      - 다음 배정 | C가 1번을 받음
    note: B는 2번을 반납하지 않습니다.
```

리더는 A가 보낸 목록을 보고 아직 A가 1번을 맡고 있다는 걸 압니다. 이때 C에게도 1번을 주면 둘이 같은 파티션을 읽을 수 있습니다. 그래서 첫 배정에서는 A와 C 어느 쪽의 새 목록에도 1번을 넣지 않습니다.

A는 새 목록에 0번만 남은 걸 보고 1번을 반납합니다. 이어서 A가 다시 참여를 요청하면 리밸런싱이 한 번 더 일어납니다. 이제 1번을 맡고 있다고 알리는 멤버가 없으니 C가 1번을 받습니다.

B는 그사이에도 2번 파티션에서 주문을 읽을 수 있습니다. 다만 Classic에서는 리밸런스마다 모든 멤버가 다시 참여해야 리더가 배정을 계산합니다. 그래서 두 번째 배정 때도 B가 그룹에 다시 참여해야 합니다. 이번에는 B의 참여가 늦다고 해 봅니다. **A가 1번을 이미 반납했어도 C가 B를 기다릴 수 있습니다.**

## Consumer 프로토콜에서는 누구를 기다릴까

C가 1번을 받으려면 A의 반납을 기다려야 합니다. 이때 B가 다시 참여할 필요는 없습니다.

Kafka가 [4.0부터 정식 지원하는 Consumer 프로토콜](https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/)에서는 코디네이터가 직접 파티션을 나눕니다. C가 들어오면 코디네이터는 최종적으로 누가 어느 파티션을 맡을지 정합니다. 이를 목표 할당이라고 합니다.

멤버는 코디네이터에 하트비트라는 신호를 주기적으로 보내고, 맡은 파티션이 바뀌면 현재 목록을 담습니다. 코디네이터는 하트비트 응답에 새 파티션 목록을 담습니다.

```seq
title: A가 1번을 반납하면 C가 1번을 받습니다
desc: 세 대 모두 Consumer 프로토콜을 씁니다. A가 0번과 1번을, B가 2번을 맡은 상태에서 C가 합류합니다.
actors: [A, 코디네이터, C]
msgs:
  - { from: C, to: 코디네이터, t: 첫 하트비트로 가입 }
  - { note: "목표 할당은 A 0번, C 1번, B 2번", tone: blue }
  - { from: 코디네이터, to: C, t: 아직 배정 없음, dash: true, tone: orange }
  - { from: A, to: 코디네이터, t: 하트비트 }
  - { from: 코디네이터, to: A, t: 0번만 유지, dash: true }
  - { note: 1번 반납, at: A, tone: orange }
  - { from: A, to: 코디네이터, t: 0번만 보유, d: 하트비트로 알림 }
  - { from: C, to: 코디네이터, t: 하트비트 }
  - { from: 코디네이터, to: C, t: 1번 배정, dash: true, tone: green }
foot: B는 2번을 계속 맡습니다. B의 하트비트는 그림에서 생략했습니다.
```

목표 할당에는 처음부터 C의 몫으로 1번이 들어 있습니다. 그런데 첫 응답에서 C가 받은 목록은 비어 있습니다. 코디네이터가 보기에는 여전히 A가 1번을 맡고 있기 때문입니다.

A가 0번만 맡고 있다고 알리면 코디네이터는 C의 다음 하트비트에 답하면서 1번을 배정합니다. 이렇게 멤버마다 준비가 끝난 파티션부터 나눠 주는 방식을 점진적 할당이라고 합니다. B의 하트비트가 조금 늦어져도 1번을 넘길 수 있습니다. 다만 A의 반납이 늦어지면 1번 파티션에 들어온 주문은 밀릴 수 있습니다.

## 서버가 지원해도 그룹은 Classic일 수 있습니다

먼저 [서버 설정](https://kafka.apache.org/44/configuration/broker-configs/#group.coordinator.rebalance.protocols) `group.coordinator.rebalance.protocols`에 `consumer`가 있는지 봅니다. 4.4의 기본값에는 들어 있고, 이 설정은 5.0에서 없어질 예정입니다. 목록에 `consumer`가 있으면 다음으로 클러스터의 `group.version`을 확인합니다.

내 PC에서 Kafka 4.4가 실행 중이고 `localhost:9092`에서 인증 없이 조회할 수 있다고 가정합니다. 설치 폴더에서 기능 버전을 조회합니다. 아래는 [조회 도구 소스](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/FeatureCommand.java#L248-L256)의 출력 형식에 맞춘 예입니다. `awk`로 기능 이름과 확정된 버전만 골랐습니다.

```console
$ bin/kafka-features.sh --bootstrap-server localhost:9092 describe \
  | awk '$2 == "group.version" {print $2, $7, $8}'
group.version FinalizedVersionLevel: 1
```

Kafka 4.4에서 `FinalizedVersionLevel`이 [1이면 새 프로토콜이 켜져 있고 0이면 꺼져 있습니다](https://github.com/apache/kafka/blob/4.4.0/server-common/src/main/java/org/apache/kafka/server/common/GroupVersion.java#L23-L69). 여기까지는 서버 쪽 조건입니다.

이제 각 프로그램이 자바 컨슈머에 넘긴 설정을 봅니다. Kafka 4.4에서 `group.protocol`을 생략하면 기본값인 `classic`을 씁니다. Consumer 프로토콜을 쓰려면 `group.protocol=consumer`를 지정합니다. Kafka 문서에 따르면 [5.0부터 기본값을 `consumer`로 바꿀 계획](https://kafka.apache.org/44/operations/consumer-rebalance-protocol/#evolution-timeline)입니다.

재고 그룹 이름은 `inventory`입니다. 내 PC의 같은 설치 폴더에서 그룹 유형을 조회합니다. 아래는 [Kafka 4.4.0 소스](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/consumer/group/ConsumerGroupCommand.java#L238-L269)의 출력 형식을 따른 예입니다.

```console
$ bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --list --type
GROUP                     TYPE
inventory                 Classic
```

`TYPE`이 `Consumer`라면 코디네이터가 할당을 조정합니다. 위처럼 `Classic`이면 일괄 반납인지 협력적 재할당인지 한 번 더 확인합니다.

내 PC의 같은 설치 폴더에서 그룹 상태를 조회합니다. 아래는 [그룹 상태 출력 형식](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/consumer/group/ConsumerGroupCommand.java#L512-L535)에 맞춰 오른쪽 세 열만 고른 예입니다.

```console
$ bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --group inventory --state | awk 'NF {print $(NF-2), $(NF-1), $NF}'
ASSIGNMENT-STRATEGY STATE #MEMBERS
range Stable 3
```

세 대가 모두 참여해 배정이 끝난 상태(`Stable`)입니다. 첫 열의 `range`는 `RangeAssignor`를 뜻합니다. 세 대 모두 `CooperativeStickyAssignor`만 쓴다면 이 자리에 [`cooperative-sticky`](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/CooperativeStickyAssignor.java#L56)가 나옵니다.

Classic에서는 자바 컨슈머마다 `partition.assignment.strategy`에 지원하는 할당 전략을 나열합니다. Kafka 4.4의 기본 목록에는 두 전략이 모두 들어 있습니다. 세 대 모두 기본값을 쓰면 그룹은 목록 맨 앞의 `RangeAssignor`를 선택합니다. 그래서 B도 2번을 반납했다가 다시 받았습니다. 그룹이 `cooperative-sticky`를 선택해도 컨슈머마다 반납 방식이 다를 수 있습니다. 목록에 `RangeAssignor`가 남아 있는 컨슈머는 [맡은 파티션을 전부 반납합니다](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/consumer/internals/ConsumerCoordinator.java#L250-L271).

## 협력적 재할당으로 바꿉니다

세 대가 기본 목록을 쓰고 있다면 각 컨슈머 설정에 `partition.assignment.strategy=org.apache.kafka.clients.consumer.CooperativeStickyAssignor`를 넣습니다. 그리고 한 대씩 다시 시작합니다. 한 대를 다시 시작할 때마다 앞의 `--state` 명령으로 `Stable`과 멤버 수 3을 확인한 뒤 다음 대로 넘어갑니다. [3.0 업그레이드 안내](https://kafka.apache.org/36/getting-started/upgrade/)는 기본 목록에서 `RangeAssignor`를 빼는 이 한 번의 롤링 재시작으로 바꿀 수 있다고 적었습니다. `RangeAssignor`만 적어 둔 그룹이라면 두 전략을 함께 넣고 한 번, `RangeAssignor`를 빼고 한 번, 두 번에 나눠 다시 시작합니다.

세 대를 모두 다시 시작한 뒤 같은 설치 폴더에서 그룹 상태를 다시 조회합니다. 아래도 앞과 같은 출력 형식에 따른 예입니다.

```console
$ bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --group inventory --state | awk 'NF {print $(NF-2), $(NF-1), $NF}'
ASSIGNMENT-STRATEGY STATE #MEMBERS
cooperative-sticky Stable 3
```

되돌릴 때는 넣은 설정 줄을 지우고 같은 방법으로 한 대씩 다시 시작합니다. 다음에 컨슈머를 늘리면 B의 로그에 `orders-2`를 반납하는 줄이 더는 찍히지 않아야 합니다.
