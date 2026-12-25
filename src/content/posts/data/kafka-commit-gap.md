---
title: "Kafka에서 2번보다 4번이 먼저 끝나면 어디까지 커밋할까"
description: "사진을 올린 순서와 처리를 마친 순서가 다를 때, Kafka에서 몇 번부터 다시 읽어야 한 장도 빠지지 않을까요?"
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "일반 컨슈머 그룹에서 한 파티션의 레코드를 병렬로 처리한다면, 아직 끝나지 않은 첫 레코드의 offset을 커밋합니다."
  - "0번부터 4번까지 받아 다음 읽기 위치가 5여도, 2번만 처리 중이라면 2를 커밋합니다."
  - "이때 2번까지 마치면 다섯 건이 모두 끝나므로 5를 커밋할 수 있습니다."
tags: [Kafka, offset, 병렬 처리, commitSync, nextOffsets, 리밸런스]
needs: [kafka]
next: [kafka-poll, kafka-eos, kafka-rebalance]
sources:
  - { t: "Kafka 4.4 자바 API, KafkaConsumer의 읽기 위치와 수동 커밋, pause()", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html" }
  - { t: "Kafka 4.4 자바 API, ConsumerRecords.nextOffsets()", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/ConsumerRecords.html" }
  - { t: "Kafka 4.4 자바 API, 파티션을 반납할 때와 이미 잃었을 때", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/ConsumerRebalanceListener.html" }
  - { t: "Kafka 2.4.0의 변경 사항, onPartitionsLost() 추가", u: "https://kafka.apache.org/36/getting-started/upgrade/" }
  - { t: "JDK 21 매뉴얼, jshell로 표준 입력에서 코드 읽기", u: "https://docs.oracle.com/en/java/javase/21/docs/specs/man/jshell.html" }
---

상품 사진 다섯 장을 한꺼번에 올렸습니다. 상품 목록에 쓸 작은 사진을 만드는 프로그램이 네 장을 저장하고 멈췄습니다. 원본이 큰 세 번째 사진만 아직 줄이는 중이었습니다. 프로그램을 다시 켜도 세 번째 사진 자리는 비어 있습니다.

## 세 번째 사진은 2번입니다

사진을 올릴 때마다 원본의 위치를 Kafka에 한 건씩 보냅니다. 이렇게 보낸 한 건을 레코드라고 합니다. 다섯 건이 모두 같은 파티션에 들어갔습니다. 이 파티션에서 각 레코드에 붙은 번호(offset)는 0부터 4까지입니다.

Kafka에서 레코드를 읽는 프로그램을 컨슈머라고 합니다. 여기서는 사진을 줄이는 프로그램이 Kafka 4.4 자바 클라이언트로 레코드를 읽습니다. 이 프로그램은 `poll()`을 한 번 호출해 다섯 건을 받습니다. 사진마다 원본을 따로 불러와 동시에 줄이니 뒤에 올린 사진이 먼저 끝날 수 있습니다.

```bits
title: 한 파티션에서 0번부터 4번까지 받은 뒤
desc: 칸 안의 숫자는 offset입니다. 작은 사진을 저장해야 그 작업이 끝납니다.
rows:
  - label: 컨슈머가 읽은 레코드
    cells: [0, 1, 2, 3, 4]
    groups:
      - { n: 5, t: "다섯 건을 받아 다음 읽기 위치는 5", tone: blue }
  - label: 프로그램이 사진을 저장한 결과
    cells: [0, 1, 2, 3, 4]
    groups:
      - { n: 2, t: 저장 완료, tone: green }
      - { n: 1, t: 처리 중, tone: orange }
      - { n: 2, t: 저장 완료, tone: green }
foot: 네 장을 저장했지만 앞에서부터 빠짐없이 저장한 건 1번까지입니다.
```

프로그램은 저장을 마친 사진 중 가장 큰 번호인 4에 1을 더해 5를 커밋했습니다. [일반 컨슈머 그룹이 파티션마다 커밋하는 값](/posts/kafka/)은 다음에 읽을 위치입니다. 그룹이 5부터 다시 읽으면 Kafka에 2번이 남아 있어도 그 사진을 건너뜁니다.

## 1번까지 끝났으면 2를 커밋합니다

그림 왼쪽부터 한 칸씩 짚어 봅니다. 0번과 1번은 다시 읽지 않아도 됩니다. 아직 저장하지 못한 첫 사진이 2번입니다. **2를 커밋하고 곧바로 프로그램을 다시 켜면 2번부터 읽습니다.**

그런데 커밋 직후에 같은 컨슈머에서 `position(partition)`으로 읽기 위치를 확인하면 여전히 5입니다. 이미 4번까지 받았으니 다음 위치는 `4 + 1 = 5`입니다. 커밋은 다시 시작할 위치를 저장할 뿐, 지금 읽는 위치를 되돌리지는 않습니다.

이번에는 프로그램이 멈추지 않고 2번까지 저장합니다. 3번과 4번은 이미 끝났으니 커밋할 수 있는 위치가 2에서 바로 5로 넘어갑니다.

| 한 파티션에서 0~4번을 받은 뒤 | 읽기 위치 | 앞에서부터 끝낸 범위 | 커밋 가능한 최댓값 |
| --- | --- | --- | --- |
| 아직 한 건도 저장하지 않음 | 5 | 없음 | 0 |
| 0번과 1번 저장 | 5 | 0~1번 | 2 |
| 3번과 4번도 저장 | 5 | 0~1번 | 2 |
| 마지막으로 2번 저장 | 5 | 0~4번 | 5 |

## 받은 순서대로 완료 여부를 확인합니다

읽은 순서대로 번호를 담은 목록이 `batch`입니다. 사진을 저장할 때마다 그 번호를 `done`이라는 집합에 넣습니다. 아래 함수 `restart()`는 목록 앞에서부터 `done`에 없는 첫 번호를 찾습니다. 다 끝났으면 그 묶음을 받았을 때의 다음 읽기 위치 `next`를 돌려줍니다.

JDK 21을 설치한 내 PC의 Bash에서 두 계산을 비교합니다. `jshell -`는 입력한 자바 코드를 읽어 실행합니다. Kafka에 접속하지 않고 그림의 숫자만 넣습니다. 맨 아래 세 줄은 [JShell 매뉴얼](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jshell.html)의 형식에 맞춰 계산한 출력 예시입니다.

```console
$ jshell - <<'EOF'
import java.util.*;
var batch = List.of(0L, 1L, 2L, 3L, 4L);
var done = new HashSet<>(List.of(0L, 1L, 3L, 4L));
long next = 5L;
long restart() {
    for (long offset : batch) {
        if (!done.contains(offset)) return offset;
    }
    return next;
}
System.out.println(Collections.max(done) + 1);
System.out.println(restart());
done.add(2L);
System.out.println(restart());
EOF
5
2
5
```

첫 줄의 5는 저장을 마친 번호 중 가장 큰 4에 1을 더한 값입니다. 똑같은 네 장을 저장한 상태에서 `restart()`를 부르면 둘째 줄처럼 2가 나옵니다. 2번을 `done`에 넣고 같은 함수를 다시 부르면 그때 5가 나옵니다.

Kafka에서는 번호가 중간에 빌 수도 있습니다. 로그 압축으로 지워진 레코드나 트랜잭션의 커밋 표시 레코드 자리는 컨슈머에게 오지 않습니다. 예를 들어 1번 다음에 받은 레코드가 3번이라면 1번을 마친 뒤에는 3번의 완료 여부를 봅니다. 받은 적 없는 2번을 기다리면 더는 커밋 위치를 옮길 수 없습니다.

## 자동 커밋을 꺼도 5가 저장될 수 있습니다

사진을 줄이는 동안에도 컨슈머는 [그룹에 남으려고 `poll()`을 계속 호출합니다](/posts/kafka-poll/). 이때 읽은 위치가 자동으로 저장되지 않도록 컨슈머 설정에 `enable.auto.commit=false`를 넣습니다.

그런데 인자 없이 `commitSync()`를 호출하면 컨슈머는 각 파티션에서 읽어 온 위치를 커밋합니다. 사진을 몇 장 저장했는지는 컨슈머가 모릅니다. 그림처럼 2번이 끝나지 않은 상태에서 이 함수를 호출하면 5를 커밋합니다.

프로그램 안에서 일을 나눠 맡는 실행 단위를 스레드라고 합니다. 여러 스레드가 같은 자바 컨슈머를 동시에 호출하면 오류가 날 수 있습니다. 그래서 이 프로그램에서는 레코드를 읽는 스레드 하나가 커밋도 맡습니다. 사진을 저장하는 스레드는 저장에 성공하면 어느 파티션의 몇 번이 끝났는지만 알려 줍니다.

읽는 스레드는 작업을 맡기기 전에 파티션별로 받은 번호를 순서대로 적어 둡니다. 작업이 남은 파티션은 `pause()`로 잠시 멈춥니다. 그러면 `poll()`을 계속 호출해도 이 파티션에서는 새 레코드를 받지 않습니다.

완료 소식이 오면 그 번호에 표시하고 목록 맨 앞에서부터 끝난 항목만 지웁니다. 2번이 맨 앞에 남아 있으면 3번과 4번의 완료 표시도 남겨 둡니다. 이때는 파티션과 커밋할 위치를 짝지어 `commitSync(offsets)`에 넘깁니다. 이 파티션에 넣을 값은 2입니다.

2번이 끝나면 2번부터 4번까지 한꺼번에 지웁니다. 목록이 비면 처음 다섯 건을 받은 `poll()`의 결과에서 다음 위치를 가져옵니다. Kafka 4.0부터는 `ConsumerRecords.nextOffsets()`로 이 값을 파티션별로 얻을 수 있습니다. 이 예에서는 5를 커밋하고 `resume()`으로 이 파티션을 다시 읽습니다.

읽는 스레드의 반복문에서 `poll()` 사이에 실행하는 부분만 옮기면 아래와 같습니다. `pending`은 파티션마다 받은 offset과 완료 여부를 offset 순서로 담은 `TreeMap`입니다. 작업 스레드는 완료 소식을 큐에 넣고, 읽는 스레드가 그 소식을 꺼내 `put(offset, true)`로 표시합니다. `next`는 다섯 건을 받은 `poll()` 결과의 `nextOffsets()`입니다.

```java
for (TopicPartition tp : List.copyOf(pending.keySet())) {
    TreeMap<Long, Boolean> list = pending.get(tp);
    while (!list.isEmpty() && list.firstEntry().getValue()) {
        list.pollFirstEntry();              // 맨 앞에서부터 끝난 항목만 지웁니다
    }
    long commit = list.isEmpty() ? next.get(tp).offset() : list.firstKey();
    consumer.commitSync(Map.of(tp, new OffsetAndMetadata(commit)));
    if (list.isEmpty()) {
        pending.remove(tp);
        consumer.resume(List.of(tp));
    }
}
```

2번이 끝나지 않았으면 `list.firstKey()`가 2라서 2를 커밋합니다. 레코드를 받아 `pending`에 넣을 때 `consumer.pause(List.of(tp))`를 부르는 부분과 작업 스레드는 앞의 설명대로 만듭니다.

## 2번을 기다리다 파티션을 넘겨주면

그룹에서 파티션을 다시 나누는 일을 리밸런스라고 합니다. `pause()`로 읽기를 멈춘 파티션도 다른 컨슈머에게 넘어갈 수 있습니다.

컨슈머는 `subscribe()`로 토픽을 구독할 때 `ConsumerRebalanceListener`를 등록할 수 있습니다. 여기에 파티션을 반납할 때 실행할 코드를 넣습니다.

정상적으로 반납할 때는 컨슈머가 `onPartitionsRevoked()`를 부릅니다. 반납 목록에 든 파티션에서는 새 작업을 시작하지 않습니다. 남은 작업을 얼마나 기다릴지 미리 정해 두고 그 안에 도착한 완료 소식까지 반영합니다.

그사이 2번도 끝났다면 5를 커밋합니다. 2번이 아직 처리 중이라면 작업 취소를 요청하고 2를 커밋합니다. 커밋에 실패하면 이전에 저장한 위치부터 다시 읽을 수 있습니다.

> [!WARNING]
> 파티션을 이미 잃었다면 다른 컨슈머가 읽고 있을 수 있습니다. Kafka 2.4.0부터 자바 컨슈머는 이때 `onPartitionsLost()`를 부릅니다. 기본 구현은 `onPartitionsRevoked()`를 그대로 부릅니다. 반납할 때 커밋하는 코드가 있다면 `onPartitionsLost()`를 따로 구현해 커밋 없이 작업을 정리합니다.

리밸런스 뒤에도 일시 정지 상태가 유지되는지는 [파티션 배정 방식](/posts/kafka-rebalance/)에 따라 다릅니다. 그래서 어느 방식을 쓰든 리밸런스 뒤에 작업이 남은 파티션에는 다시 `pause()`를 호출합니다.

반납한 파티션에서는 취소를 요청한 뒤에도 사진 저장이 늦게 끝날 수 있습니다. 같은 컨슈머가 이 파티션을 다시 맡으면 예전 작업과 새 작업 모두 2번입니다. 그래서 이 프로그램은 파티션을 새로 맡을 때마다 배정 번호를 매깁니다. 작업을 맡길 때 이 번호도 함께 보내고, 결과가 오면 지금 배정 번호와 일치할 때만 완료 표시를 합니다.

2를 커밋하는 데 성공했는지는 프로그램을 다시 켜기 전에 봅니다. 그룹 이름을 `thumbnails`, 토픽을 `photos`라고 하면 Kafka가 설치된 PC의 설치 폴더에서 아래처럼 조회합니다. 아래는 4.4.0 `ConsumerGroupCommand` 소스의 출력 형식에 이 예의 값을 넣고 오른쪽 열을 줄인 예시입니다.

```console
$ bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --group thumbnails
GROUP       TOPIC   PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  ...
thumbnails  photos  0          2               5               3    ...
```

그룹의 컨슈머가 모두 꺼져 있으면 표 위에 `Consumer group 'thumbnails' has no active members.`가 먼저 나옵니다. `CURRENT-OFFSET`이 2이고 `LAG`가 3이면 2번부터 세 건을 다시 읽습니다. 다섯 건이 그대로 남았다면 같은 그룹에서 이어받은 컨슈머는 2번부터 읽습니다. 3번과 4번도 다시 받습니다. 원본 사진마다 작은 사진을 저장할 이름을 하나씩 정해 두면 같은 작업을 다시 해도 파일이 늘지 않습니다.

이때는 다시 읽은 세 건을 원본과 대조합니다. 2번 자리에 작은 사진이 새로 생기고 3번과 4번에도 한 장씩만 남아야 합니다.
