---
title: "Kafka에서 읽은 메시지가 사라지지 않는 이유"
description: "알림 서비스가 놓친 주문을 어제 것부터 다시 읽으려면 Kafka에서 어느 숫자를 바꿔야 할까요?"
category: data
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Kafka는 메시지를 읽어도 지우지 않습니다. 일반 컨슈머 그룹은 파티션마다 다음에 읽을 위치(offset)를 저장합니다."
  - "메시지가 남아 있으면 알림 그룹의 컨슈머를 모두 멈추고 그 그룹의 위치만 되돌릴 수 있습니다."
tags: [Kafka, offset, 컨슈머 그룹, 파티션, lag]
needs: [kafka-basics]
next: [kafka-commit-gap, kafka-poll, kafka-acks]
sources:
  - { t: "Apache Kafka의 토픽과 메시지 보관", u: "https://kafka.apache.org/intro/" }
  - { t: "Apache Kafka 컨슈머 그룹 조회와 offset 변경", u: "https://kafka.apache.org/44/operations/basic-kafka-operations/" }
  - { t: "KafkaConsumer의 읽기 위치와 커밋", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html" }
  - { t: "Apache Kafka 토픽별 메시지 시각과 보관 설정", u: "https://kafka.apache.org/44/configuration/topic-configs/" }
  - { t: "Apache Kafka 컨슈머의 자동 커밋 설정", u: "https://kafka.apache.org/44/configuration/consumer-configs/" }
---

어제부터 쿠폰을 쓴 주문만 앱 알림함에 결제 내역이 뜨지 않습니다. 알림 프로그램에 버그가 있어 쿠폰 주문을 건너뛰고도 다 읽었다고 기록했습니다. 버그를 고치고 나니 오늘 주문부터는 알림이 잘 뜹니다. 어제 빠진 알림은 어떻게 채울까요?

## 어디까지 읽었을까

주문 서비스는 결제가 끝날 때마다 Kafka에 메시지를 한 건씩 보냅니다. 이렇게 같은 종류의 메시지를 모아 두는 곳을 토픽이라고 합니다. 토픽은 파티션이라는 단위로 나뉩니다. Kafka는 파티션마다 파일 끝에 새 메시지를 차례로 덧붙입니다. 이렇게 쌓인 기록을 로그라고 합니다. 메시지를 읽어 가도 그 기록은 그대로 남습니다.

메시지를 읽는 프로그램을 컨슈머라고 합니다. 알림을 만드는 컨슈머끼리 한 그룹을 이뤄 파티션을 나눠 맡습니다. 그룹이 다음에 읽을 위치를 Kafka에 저장하는 일을 커밋이라고 합니다.

내 PC에서 Kafka 4.4가 `localhost:9092`로 실행 중이라고 가정합니다. 주문 토픽은 `my-topic`이고 알림 프로그램은 일반 컨슈머 그룹 `my-group`으로 이 토픽을 구독합니다.

내 PC의 Kafka 설치 폴더에서 그룹이 커밋한 위치를 조회합니다. 아래는 Kafka 공식 문서의 출력에 4.4의 `GROUP` 열을 더하고 오른쪽 열을 생략한 예입니다.

```console
$ bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --group my-group
GROUP     TOPIC     PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG  ...
my-group  my-topic  0          2               4               2    ...
my-group  my-topic  1          2               3               1    ...
my-group  my-topic  2          2               3               1    ...
```

0번 파티션의 2와 4를 봅니다. 파티션 안에서 메시지의 위치를 나타내는 번호가 offset입니다. `CURRENT-OFFSET`이 2면 이 그룹은 **2번부터 다시 읽겠다**고 저장한 겁니다.

`LOG-END-OFFSET`은 로그 끝의 위치입니다. 끝에서 그룹이 저장한 위치를 뺀 값이 `LAG`입니다. 여기서는 4에서 2를 빼면 2입니다. 중간에 빈 번호가 있으면 이 차이와 남은 메시지 수가 다를 수 있습니다.

다만 **LAG가 0이어도 알림은 빠질 수 있습니다.** 쿠폰 주문을 건너뛰고 읽을 위치만 끝까지 옮겨도 0이 나옵니다.

## 알림만 어제부터 다시 읽습니다

주문 통계를 내는 프로그램도 같은 토픽을 읽는다고 해 봅니다. 통계용 컨슈머 그룹을 따로 만들면 알림과 통계가 각자 읽을 위치를 저장합니다.

```bits
title: 0번 파티션을 두 그룹이 읽는 모습
desc: 0번부터 3번까지 메시지가 모두 남아 있는 예입니다.
rows:
  - label: 알림 그룹
    cells: [0, 1, 2, 3]
    groups:
      - { n: 2, t: 읽음, tone: gray }
      - { n: 2, t: 2번부터 재개, tone: blue }
  - label: 통계 그룹
    cells: [0, 1, 2, 3]
    groups:
      - { n: 1, t: 읽음, tone: gray }
      - { n: 3, t: 1번부터 재개, tone: green }
foot: 칸 안의 숫자는 offset입니다. 두 그룹이 같은 로그를 읽습니다.
```

그림에서 어제 첫 주문의 offset이 0이라면 알림 그룹의 위치만 0으로 돌립니다. 통계 그룹은 그대로 1번에서 이어 읽습니다. 주문 서비스에 어제 주문을 다시 보내 달라고 할 필요가 없습니다.

> [!WARNING]
> Kafka의 기본 삭제 정책에서 보관 기간은 7일입니다. Kafka는 로그를 파일 단위로 지우므로 메시지마다 정확히 7일 뒤에 사라지지는 않습니다. 파티션에 용량 제한을 뒀다면 더 일찍 지울 수도 있습니다. 이미 지운 메시지는 offset을 돌려도 읽을 수 없습니다.

어제 첫 주문의 offset은 파티션마다 다를 수 있습니다. 시각으로 찾으려면 먼저 내 PC의 Kafka 설치 폴더에서 토픽 설정을 봅니다.

```bash
bin/kafka-configs.sh --bootstrap-server localhost:9092 \
  --entity-type topics --entity-name my-topic --describe --all
```

`message.timestamp.type`의 기본값은 `CreateTime`입니다. 메시지를 보낸 쪽에서 붙인 시각을 씁니다. `LogAppendTime`이면 Kafka 서버가 로그에 쓴 시각을 씁니다. 둘 다 실제 결제 시각과 다를 수 있습니다.

어제 결제 내역과 알림함을 결제 번호로 대조해 빠진 알림을 세어 둡니다. 해당 주문의 결제 시각과 메시지 시각을 비교합니다. 메시지 시각이 결제 시각보다 이르게 찍혔다면 그 차이만큼 뒤의 `--to-datetime` 시각을 앞당깁니다. 다시 읽은 주문 중 복구할 대상은 실제 결제 시각으로 고릅니다.

위치를 바꾸기 전에 알림 그룹의 컨슈머를 모두 멈춥니다. 그룹에 실행 중인 컨슈머가 있으면 도구가 위치 변경을 거부합니다. 내 PC의 Kafka 설치 폴더에서 처음 쓴 조회 명령에 `--state`를 붙여 실행합니다.

```bash
bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --group my-group --state
```

`#MEMBERS`가 0이면 지금 위치를 파일로 남겨 둡니다. 같은 셸과 폴더에서 빈 작업 폴더를 만들고, 지금 커밋된 위치(`--to-current`)를 CSV로 저장합니다. `--dry-run`이므로 위치는 바뀌지 않습니다.

```bash
work=$(mktemp -d) &&
bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --group my-group --topic my-topic --reset-offsets \
  --to-current --dry-run --export > "$work/before.csv"
cat "$work/before.csv"
```

여기서는 한국 시각으로 12월 23일 자정부터 읽으면 된다고 가정합니다. 내 PC의 같은 폴더에서 변경할 위치를 미리 봅니다.

```bash
bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --group my-group --topic my-topic --reset-offsets \
  --to-datetime 2026-12-23T00:00:00.000+09:00 --dry-run
```

`--dry-run`은 위치를 바꾸지 않습니다. 파티션마다 지정한 시각과 같거나 더 늦은 첫 메시지의 위치가 `NEW-OFFSET`에 나옵니다. 그런 메시지가 없으면 로그 끝을 가리킵니다. 새 값이 기존 값보다 크면 안 읽은 주문을 건너뛸 수 있으니 멈춥니다.

그림의 0번 파티션에서는 기존 값이 2이고 예상한 새 값은 0입니다. 각 파티션의 값이 예상과 맞으면 내 PC의 같은 폴더에서 `--dry-run`을 `--execute`로 바꿔 실행합니다.

프로그램을 켜기 전에 같은 폴더에서 처음의 `--describe` 명령을 다시 실행합니다. `CURRENT-OFFSET`이 미리 본 값과 일치해야 합니다. 0번 파티션이라면 2에서 0으로 바뀌어야 합니다.

값이 틀렸다면 프로그램을 켜지 말고 저장해 둔 CSV로 되돌립니다. 같은 셸과 폴더에서 실행한 뒤 `--describe`로 다시 확인합니다.

```bash
bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --group my-group --reset-offsets --from-file "$work/before.csv" --execute
```

## 어제 알림이 두 개씩 생기지 않을까

어제 자정부터 읽으면 쿠폰을 쓰지 않은 주문도 다시 들어옵니다. 어제 제대로 만든 알림까지 두 번 만들 수 있습니다. 위치를 되돌리지 않아도 알림을 만든 직후에 프로그램이 멈추면 같은 일이 생깁니다.

```seq
title: 알림은 남았는데 커밋은 못 했습니다
desc: 마지막으로 커밋한 위치가 2이고, 2번 메시지가 남아 있습니다.
actors: [Kafka, 알림 프로그램, 알림함]
msgs:
  - { from: Kafka, to: 알림 프로그램, t: 메시지 2번 }
  - { from: 알림 프로그램, to: 알림함, t: 결제 알림 저장, tone: green }
  - { note: 3을 커밋하기 전에 종료, at: 알림 프로그램, tone: red }
  - { gap: 프로그램 재시작 }
  - { from: Kafka, to: 알림 프로그램, t: 같은 2번 메시지, tone: orange }
  - { from: 알림 프로그램, to: 알림함, t: 같은 알림 저장 시도, tone: orange }
```

반대로 3을 먼저 커밋하고 알림을 쓰기 전에 멈추면 2번 알림이 빠집니다. 그래서 빠뜨리면 안 되는 일은 처리를 마친 뒤에 커밋합니다. 실패하면 다시 읽어서 적어도 한 번은 처리하는 방식입니다. 이를 at-least-once라고 합니다.

Kafka 4.4의 자바 컨슈머는 기본 설정에서 자동으로 커밋합니다(`enable.auto.commit=true`). 기본 간격은 5초입니다. `poll()`로 메시지를 받아 오면 다음 `poll()`을 호출하기 전에 모두 처리해야 합니다. `close()`로 컨슈머를 닫기 전에도 마찬가지입니다. 정상 종료할 때도 처리하지 못한 메시지 다음 위치까지 커밋할 수 있기 때문입니다.

같은 메시지를 몇 번 처리해도 결과가 같으면 멱등하다고 합니다. 결제 한 건에 알림 하나라면 알림함에 결제 번호와 알림 종류를 함께 저장합니다. 데이터베이스에서 두 값의 조합이 중복되지 않게 하고, 이미 있으면 건너뜁니다.

## 컨슈머를 늘리면 더 빨리 따라잡을까

고친 알림 프로그램을 켜면 앞에서 정한 위치부터 다시 읽습니다. 일반 컨슈머 그룹에서는 한 파티션을 한 번에 한 컨슈머가 맡습니다. 처음 출력처럼 파티션이 3개인 토픽 하나만 구독하면 컨슈머를 4개 띄워도 하나는 놀게 됩니다. [share group](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaShareConsumer.html)에서는 여러 컨슈머가 같은 파티션을 나눠 읽고 메시지별로 처리 결과를 알립니다.

알림 그룹이 얼마나 따라잡았는지는 내 PC의 Kafka 설치 폴더에서 처음의 `--describe` 명령으로 확인합니다. `LAG`가 0이 돼도 알림이 다 생겼는지는 따로 봅니다.

어제 결제 내역과 알림함을 결제 번호로 다시 대조합니다. 쿠폰 주문 한 건의 알림만 빠졌다면 누락은 1건에서 0건으로 줄어야 합니다. 이미 알림이 있던 주문도 결제 번호마다 알림이 한 건씩이어야 합니다. 대조까지 끝나 되돌릴 일이 없으면 `rm -r -- "$work"`로 CSV를 넣어 둔 작업 폴더를 지웁니다.
