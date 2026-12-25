---
title: "일감이 남았는데 왜 서버 한 대는 놀고 있을까"
description: "RabbitMQ에서 미확인 메시지가 두 건일 때 한 작업자가 두 건을 다 받았는지, 둘이 한 건씩 나눠 받았는지 확인합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "다른 작업자가 먼저 일을 마쳤다고 해서 RabbitMQ가 느린 작업자에게 이미 보낸 메시지를 회수해 다시 나눠 주지는 않습니다."
  - "RabbitMQ 4.4에서 AMQP 0-9-1로 구독할 때 `global=false`로 정한 미확인 건수 상한(prefetch)은 새 소비자마다 따로 적용됩니다."
  - "수동 확인을 쓰고 소비자별 prefetch를 1로 두면 RabbitMQ가 한 건의 확인 응답을 받아야 그 소비자에게 다음 건을 보낼 수 있습니다."
tags: [RabbitMQ, prefetch, 메시지 큐, basic.qos, 수동 확인, rabbitmqctl]
needs: [queue-confirm]
next: [overload-shed]
sources:
  - { t: "RabbitMQ 4.4, 소비자마다 따로 적용하는 prefetch", u: "https://www.rabbitmq.com/docs/consumer-prefetch" }
  - { t: "RabbitMQ 4.4, 확인 응답과 다음 전달 시점, 연결이 끊겼을 때의 처리", u: "https://www.rabbitmq.com/docs/confirms" }
  - { t: "RabbitMQ 4.4, 큐 구독과 소비자에게 메시지를 나눠 주는 순서", u: "https://www.rabbitmq.com/docs/consumers" }
  - { t: "RabbitMQ 4.4, rabbitmqctl로 큐와 채널 조회하기", u: "https://www.rabbitmq.com/docs/man/rabbitmqctl.8" }
  - { t: "RabbitMQ 4.4.2 소스, rabbitmqctl의 표 출력 형식", u: "https://github.com/rabbitmq/rabbitmq-server/blob/v4.4.2/deps/rabbitmq_cli/lib/rabbitmq/cli/formatters/table.ex" }
---

앨범에 올린 사진 세 장으로 서버 두 대가 미리보기 사진을 만듭니다. 서버 A는 용량이 큰 첫 번째 사진을 아직 줄이고 있습니다. 서버 B는 두 번째 사진을 금방 줄이고 다음 일을 기다립니다. 그런데 세 번째 사진에는 아무도 손을 대지 않습니다.

## 남은 두 건은 누가 받았을까

사진 한 장마다 크기를 줄여 달라는 메시지 한 건이 [RabbitMQ 4.4.2](https://www.rabbitmq.com/release-information)의 `photo` 큐에 들어갑니다. 각 서버에는 사진을 한 번에 한 장씩 처리하는 작업자가 하나씩 있습니다. 작업자 A와 B는 사진을 저장한 뒤 [수동으로 확인 응답(`basic.ack`)을 보냅니다](/posts/queue-confirm/).

시험용 RabbitMQ의 기본 가상 호스트 `/`에는 `photo` 큐만 있습니다. 관리 명령 `rabbitmqctl`에 `-q`를 붙이면 안내 문구를 줄일 수 있습니다.

B가 두 번째 사진을 저장하고 보낸 확인 응답이 방금 도착했습니다. RabbitMQ가 실행 중인 리눅스 서버에서 `list_queues`로 큐를 조회합니다. 출력은 [매뉴얼](https://www.rabbitmq.com/docs/man/rabbitmqctl.8)과 [표 출력 코드](https://github.com/rabbitmq/rabbitmq-server/blob/v4.4.2/deps/rabbitmq_cli/lib/rabbitmq/cli/formatters/table.ex)의 형식을 따르고 열 간격을 맞춘 예시입니다.

```console
$ sudo rabbitmqctl -q list_queues name messages_ready messages_unacknowledged
name    messages_ready    messages_unacknowledged
photo   0                 2
```

새로 건넬 수 있는 메시지(`ready`)는 0건입니다. 세 건을 다 건넸고 B에게서 한 건만 답을 받았습니다. 그래서 답을 기다리는 메시지(`unacknowledged`)가 `3 - 1 = 2`건입니다. 이 두 건을 누가 받았는지는 큐 합계만 봐서는 모릅니다.

RabbitMQ와 맺은 연결 안에서 메시지와 응답을 주고받는 통로를 채널이라고 합니다. 여기서는 A와 B가 채널을 하나씩 쓰고 다른 채널은 없습니다. 접속 계정은 각각 `app-a`와 `app-b`입니다.

같은 RabbitMQ 서버에서 이번에는 채널별로 조회합니다. 출력은 앞과 같은 매뉴얼과 소스의 형식을 따른 예시입니다.

```console
$ sudo rabbitmqctl -q list_channels user prefetch_count messages_unacknowledged
user    prefetch_count    messages_unacknowledged
app-a   2                 2
app-b   2                 0
```

맨 오른쪽 열을 보면 **미확인 두 건이 모두 A에 있습니다.** A가 지금 처리하는 첫 번째 사진도, 아직 열어 보지 않은 세 번째 사진도 여기에 포함됩니다.

## 한 장씩 처리하는데 어떻게 두 건을 받았을까

작업자가 큐를 구독하면 RabbitMQ가 메시지를 보내 줍니다. 구독 하나를 소비자 하나로 셉니다. 여기서는 A와 B가 같은 우선순위로 한 번씩 구독했습니다. 둘 다 받을 수 있으면 RabbitMQ는 번갈아 가며 보냅니다.

RabbitMQ는 소비자에게 보낸 뒤 아직 답을 받지 못한 메시지 수에 상한을 둘 수 있습니다. 이 상한이 **prefetch**입니다. 채널 조회 결과에서 가운데 열인 `prefetch_count`는 그 채널에 새로 등록할 소비자에게 적용할 값입니다.

두 작업자 모두 구독 전에 이 값을 2로 정하고 그대로 뒀습니다. A는 첫 번째 사진을 처리하는 동안 한 건을 더 받을 수 있습니다.

세 요청에 순서대로 1번부터 3번까지 번호를 붙여 봅니다. RabbitMQ가 A에게 1번을 먼저 보냅니다. B가 2번을 끝내기 전에 3번도 도착합니다.

```seq
title: 세 번째 요청까지 보낸 뒤 B가 먼저 일을 마칩니다
desc: 두 소비자가 한 장씩 처리하고 수동으로 확인합니다. 소비자별 prefetch는 2입니다.
actors: [A, RabbitMQ, B]
msgs:
  - { from: RabbitMQ, to: A, t: 1번 }
  - { from: RabbitMQ, to: B, t: 2번 }
  - { from: RabbitMQ, to: A, t: 3번, tone: orange }
  - { note: 1번 처리 중, at: A }
  - { from: B, to: RabbitMQ, t: 2번 basic.ack, tone: green }
  - { note: 보낼 메시지 없음, at: RabbitMQ }
  - { note: 다음 일 대기, at: B, tone: orange }
foot: B의 응답을 받은 뒤에도 A의 미확인 건수는 2입니다.
```

B가 2번을 끝냈을 때 새 요청이 들어오면 B가 받을 수 있습니다. 하지만 3번은 이미 A에게 갔습니다. B가 일을 마쳤다는 이유로 RabbitMQ가 3번을 회수하지는 않습니다.

여기서 A가 멈추고 연결까지 끊겼다고 해 봅니다. 큐가 그대로 남아 있다면 RabbitMQ는 연결이 끊긴 걸 감지한 뒤 1번과 3번을 다시 큐에 넣습니다. B가 멀쩡해도 3번은 그때까지 기다려야 합니다. 프로세스가 멈췄는데 TCP 연결이 남아 있으면 [하트비트](https://www.rabbitmq.com/docs/heartbeats) 시간 초과(RabbitMQ가 권하는 기본값 60초)가 지나야 감지합니다.

## 3번을 큐에 남겨 두려면

두 작업자는 AMQP 0-9-1이라는 통신 규칙을 씁니다. `basic.qos`로 메시지를 몇 건까지 미리 받을지 정합니다. RabbitMQ [3.3.0부터](https://github.com/rabbitmq/rabbitmq-server/blob/v4.4.2/release-notes/README-3.3.0.txt#L69-L71)는 `global=false`로 상한을 정하면 새 소비자마다 그 상한을 따로 적용합니다. 예를 들어 상한을 1로 정하고 같은 채널에 소비자 둘을 등록합니다. 그러면 각각 한 건씩, 합쳐서 두 건까지 받을 수 있습니다.

시험 환경에서 두 작업자 서버의 [자바 코드](https://www.rabbitmq.com/docs/consumer-prefetch)를 봅니다. `channel.basicConsume`으로 구독하기 직전에 `channel.basicQos(2, false)`가 있습니다. 첫 번째 인수만 바꿔 아래처럼 씁니다. 두 번째 인수는 앞에서 본 `global`이고, `basicConsume`의 `false`는 수동 확인을 쓴다는 뜻입니다.

```java
channel.basicQos(1, false);                  // 소비자마다 미확인 1건까지
channel.basicConsume("photo", false, consumer);
```

앞선 작업이 다 끝나면 기존 구독을 종료합니다. 두 작업자가 새 설정으로 다시 구독한 뒤 같은 순서로 세 건을 보냅니다. 이번에도 A가 1번을 먼저 받습니다.

```compare
title: A가 1번을, B가 2번을 처리하는 동안 3번은 어디에 있을까
desc: 세 건이 들어왔고 아직 수동 확인 응답은 없습니다. 두 소비자는 한 번에 한 장씩 처리합니다.
panels:
  - t: 소비자별 상한 2
    tone: orange
    list:
      - 대기(ready) 0건
      - 미확인 3건 중 A가 1번과 3번, B가 2번
    note: 3번은 A가 1번을 마칠 때까지 기다립니다.
  - t: 소비자별 상한 1
    tone: blue
    list:
      - 대기(ready) 1건은 3번
      - 미확인 2건 중 A가 1번, B가 2번
    note: 둘 다 상한에 닿아 3번은 큐에 남습니다.
foot: 미확인(unacknowledged) 건수에는 작업자가 미리 받은 메시지도 들어갑니다.
```

이번에도 B가 2번을 먼저 저장합니다. B의 미확인 건수는 **RabbitMQ가 B의 확인 응답을 받았을 때** 1에서 0으로 줄어듭니다. 이제 RabbitMQ는 A의 답을 기다리지 않고 3번을 B에게 보낼 수 있습니다. 3번을 보내면 B의 미확인 건수는 다시 1이 됩니다.

이때 A의 연결이 끊겨도 다시 큐에 넣을 메시지는 1번뿐입니다. B는 RabbitMQ가 A의 연결 끊김을 감지하기 전에도 3번을 마칠 수 있습니다.

> [!WARNING]
> 한 건씩 받으면 확인 응답이 가고 다음 메시지가 오는 동안 작업자가 쉽니다. 사진 한 장을 처리하는 시간보다 이 대기 시간이 길다면 처리량이 크게 줄 수 있습니다.

## 큐 합계는 그대로인데 B가 일합니다

두 작업자가 모두 연결된 상태에서 A는 1번을, B는 3번을 처리 중입니다. 같은 RabbitMQ 서버에서 앞의 두 명령으로 다시 확인합니다. 출력은 같은 매뉴얼과 소스의 형식을 따랐고, 건수는 사진 세 장을 기준으로 계산했습니다.

```console
$ sudo rabbitmqctl -q list_queues name messages_ready messages_unacknowledged
name    messages_ready    messages_unacknowledged
photo   0                 2
$ sudo rabbitmqctl -q list_channels user prefetch_count messages_unacknowledged
user    prefetch_count    messages_unacknowledged
app-a   1                 1
app-b   1                 1
```

큐에는 처음과 똑같이 대기 0건, 미확인 2건이 찍힙니다. 채널별로 보면 A와 B가 한 건씩 맡았습니다. 이제 1번을 다 줄이기 전에도 앨범에 세 번째 사진이 뜰 수 있습니다.
