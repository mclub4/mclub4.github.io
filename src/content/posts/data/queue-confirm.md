---
title: "메시지 전송에 성공했다고 답한 건 누구일까"
description: "RabbitMQ에서 사진 변환 요청이 큐에 들어가지 못한 경우와 작업자가 요청을 받고도 처리하지 못한 경우를 구분합니다."
category: data
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "발행 확인을 켜면 작업자가 사진을 열기도 전에 RabbitMQ가 발행 프로그램에 성공 응답(`basic.ack`)을 보낼 수 있습니다."
  - "`mandatory=true`로 보낸 메시지가 어느 큐에도 가지 못하면 `basic.ack`보다 먼저 `basic.return`이 옵니다."
  - "수동 확인 방식에서는 작업자가 사진을 저장한 뒤 RabbitMQ에 따로 `basic.ack`를 보내도록 합니다."
tags: [RabbitMQ, 메시지 큐, publisher confirm, consumer acknowledgement, basic.ack]
needs: []
next: [queue-prefetch, kafka]
sources:
  - { t: "RabbitMQ 4.4, 발행 확인과 소비자 확인", u: "https://www.rabbitmq.com/docs/confirms" }
  - { t: "RabbitMQ 4.4, 메시지를 보낼 큐가 없을 때", u: "https://www.rabbitmq.com/docs/publishers" }
  - { t: "RabbitMQ 4.4, 기본 교환기와 큐 이름", u: "https://www.rabbitmq.com/docs/exchanges" }
  - { t: "RabbitMQ 4.4, 연결이 끊긴 뒤 메시지 재전달", u: "https://www.rabbitmq.com/docs/reliability" }
  - { t: "RabbitMQ 4.4, rabbitmqctl의 list_queues 명령", u: "https://www.rabbitmq.com/docs/man/rabbitmqctl.8" }
---

사진을 한 장 올리면 앨범 목록에 쓸 작은 사진도 한 장 만듭니다. 원본은 잘 열리는데 목록에는 빈칸만 보입니다. 사진 크기를 줄여 달라는 메시지를 보낸 프로그램은 벌써 **전송 성공**을 기록했습니다.

## 기다리는 메시지는 0건입니다

메시지를 받아서 다른 프로그램에 전달하는 서버를 브로커라고 합니다. 여기서는 [RabbitMQ 4.4.2](https://www.rabbitmq.com/release-information)가 브로커입니다. 사진을 줄이는 프로그램이 작업자입니다. RabbitMQ는 작업자에게 건넬 메시지를 큐에 보관합니다.

RabbitMQ에서 큐를 나눠 관리하는 공간을 가상 호스트라고 합니다. 여기서는 기본 가상 호스트 `/`에 사진 변환용 큐 `photo`만 있습니다. 빈 큐에 요청을 한 건 보냈고 작업자는 하나뿐입니다.

관리 명령 `rabbitmqctl`의 `list_queues`는 큐마다 요청한 항목을 보여 줍니다. `-q`를 붙여 안내 문구를 숨깁니다. RabbitMQ가 실행 중인 리눅스 서버에서 큐를 조회합니다. 출력은 [매뉴얼](https://www.rabbitmq.com/docs/man/rabbitmqctl.8)과 [4.4.2 소스](https://github.com/rabbitmq/rabbitmq-server/blob/v4.4.2/deps/rabbitmq_cli/lib/rabbitmq/cli/formatters/table.ex)의 형식을 따르고 열 간격을 맞춘 예시입니다.

```console
$ sudo rabbitmqctl -q list_queues name messages_ready messages_unacknowledged
name    messages_ready    messages_unacknowledged
photo   0                 1
```

`messages_ready`는 작업자에게 보낼 수 있는 메시지 수입니다. 한 건을 받아서 한 건을 건넸으니 `1 - 1 = 0`건입니다. 오른쪽 `messages_unacknowledged`에는 그 한 건이 남아 있습니다. RabbitMQ가 작업자에게 메시지를 보냈지만 아직 작업자의 답을 못 받았다는 뜻입니다.

## 같은 이름의 답이 두 번 오갑니다

전송에 성공했다고 답한 쪽은 **RabbitMQ**입니다. 메시지를 보내는 일을 발행이라고 합니다. 발행 확인(publisher confirm)을 켜면 RabbitMQ가 발행 요청을 어떻게 처리했는지 알려 줍니다.

메시지를 받아 가는 프로그램을 소비자라고 합니다. 사진을 줄이는 작업자가 여기에 해당합니다. 작업자가 RabbitMQ에 보내는 답이 소비자 확인(consumer acknowledgement)입니다.

여기서는 AMQP 0-9-1이라는 통신 규칙으로 메시지를 주고받습니다. 두 답 모두 성공을 알릴 때는 `basic.ack`라는 이름을 씁니다.

```seq
title: 작업자가 나중에 접속해 사진을 변환하는 예
desc: 발행 프로그램은 발행 확인을 켰고 작업자는 수동 확인을 씁니다.
actors: [발행 프로그램, RabbitMQ, 작업자]
msgs:
  - { from: 발행 프로그램, to: RabbitMQ, t: 사진 변환 요청 }
  - { note: photo 큐에 한 건, at: RabbitMQ }
  - { from: RabbitMQ, to: 발행 프로그램, t: basic.ack, d: 발행 확인, tone: blue }
  - { gap: 작업자 접속 }
  - { from: RabbitMQ, to: 작업자, t: 사진 변환 요청 }
  - { note: 대기 0건 · 미확인 1건, at: RabbitMQ, tone: orange }
  - { note: 작은 사진 저장, at: 작업자 }
  - { from: 작업자, to: RabbitMQ, t: basic.ack, d: 소비자 확인, tone: green }
```

그림에서 첫 번째 `basic.ack`가 나갈 때는 작업자가 접속하기도 전입니다. 이 예에서는 `photo` 큐가 메시지를 받으면 RabbitMQ가 발행 프로그램에 성공이라고 답할 수 있습니다. 디스크에 남기라고 표시한 지속 메시지를 서버를 다시 켜도 남는 내구 큐에 [보냈다면](https://www.rabbitmq.com/docs/confirms#when-publishes-are-confirmed) RabbitMQ는 디스크에 쓴 뒤에 답합니다. 그래도 작업자가 사진을 받았다는 뜻은 아닙니다.

수동 확인 방식에서는 작업자가 두 번째 `basic.ack`를 언제 보낼지 정합니다. 이 예에서는 작은 사진을 저장한 뒤에 보냅니다. RabbitMQ는 이 답을 받으면 큐에서 메시지를 지워도 됩니다. 발행 프로그램에는 이 답이 가지 않습니다.

## 큐 이름을 틀려도 성공이라고 답할까

이번에는 발행 프로그램이 `photo`를 `phto`로 잘못 적었다고 해 봅니다. RabbitMQ에서 메시지를 어느 큐로 보낼지 정하는 곳을 교환기라고 합니다. 기본 교환기는 발행 프로그램이 보낸 값(라우팅 키)과 이름이 같은 큐를 찾습니다.

`phto`라는 큐는 없습니다. RabbitMQ 입장에서는 보낼 큐가 없다고 판단하면 발행 요청을 다 처리한 셈입니다. 그래서 발행 확인을 켜 두었다면 이때도 `basic.ack`를 보냅니다.

보낼 큐가 없을 때 메시지를 돌려받을지 정하는 옵션이 `mandatory`입니다.

```compare
title: 큐 이름을 phto로 잘못 적었을 때
desc: 발행 확인을 켜고 기본 교환기에 보냅니다. phto 큐도, 갈 곳 없는 메시지를 대신 받을 대체 교환기도 없습니다.
panels:
  - t: "mandatory=false"
    sub: 기본값
    tone: orange
    steps:
      - 메시지 폐기 | 발행 프로그램에 돌려주지 않음
      - basic.ack | 발행 확인
  - t: "mandatory=true"
    sub: 반환 요청
    tone: blue
    steps:
      - basic.return | 발행 프로그램에 메시지 반환
      - basic.ack | 발행 확인
```

`mandatory=true`를 쓸 때는 발행 프로그램에 돌아온 메시지를 기록하는 코드도 둡니다. 같은 요청의 `basic.ack` 앞에 **`basic.return`이 왔다면** 작업자에게는 이 요청이 가지 않습니다.

발행 프로그램이 [RabbitMQ 자바 클라이언트](https://rabbitmq.github.io/rabbitmq-java-client/api/current/com/rabbitmq/client/Channel.html)를 쓴다면 세 가지를 이렇게 넣습니다. 메시지를 보내는 채널(`channel`)을 연 뒤의 코드입니다.

```java
channel.confirmSelect();                       // 이 채널에서 발행 확인을 켭니다
channel.addReturnListener(ret ->               // basic.return을 받으면 기록합니다
    log.warn("돌아온 메시지: {} {}", ret.getRoutingKey(), ret.getReplyText()));
channel.basicPublish("", "photo", true, props, body);  // 셋째 인자가 mandatory
channel.waitForConfirmsOrDie(5_000);           // basic.ack를 5초까지 기다립니다
```

## 사진을 줄이기 전에 연결이 끊기면

처음처럼 `photo` 큐에서 작업자에게 한 건을 건넨 시점으로 돌아갑니다. 작업자가 사진을 열기도 전에 연결이 끊겼습니다. 이때도 `photo` 큐는 [자동으로 지워지지 않고](https://www.rabbitmq.com/docs/queues#temporary-queues) 남아 있다고 가정합니다.

수동 확인을 쓰는 작업자는 아직 답을 보내지 않았습니다. RabbitMQ는 연결이 끊긴 것을 감지하면 답을 받지 못한 한 건을 큐에 다시 넣습니다.

작업자가 다시 접속하기 전에 같은 RabbitMQ 서버에서 조회합니다. 출력은 앞과 같은 매뉴얼과 소스의 형식을 따른 예시입니다.

```console
$ sudo rabbitmqctl -q list_queues name messages_ready messages_unacknowledged
name    messages_ready    messages_unacknowledged
photo   1                 0
```

오른쪽에서 빠진 한 건이 왼쪽 대기 건수에 더해졌습니다. 발행 프로그램이 다시 보내지 않아도 작업자가 접속하면 이 메시지를 받을 수 있습니다.

> [!WARNING]
> 자동 확인 방식에서는 RabbitMQ가 메시지를 보내자마자 전달이 끝났다고 봅니다. 그 뒤 작업자가 사진을 열기 전에 멈춰도 이 메시지를 큐에 다시 넣지 않습니다.

작업자가 다시 접속해 받은 메시지에는 `redelivered=true`라고 표시됩니다. RabbitMQ가 이 메시지를 재전달했다는 뜻입니다. 작업자는 사진을 줄여 저장한 뒤 `basic.ack`를 보냅니다.

RabbitMQ가 답을 받은 뒤 같은 서버에서 다시 조회합니다. 출력은 앞과 같은 매뉴얼과 소스의 형식을 따른 예시입니다.

```console
$ sudo rabbitmqctl -q list_queues name messages_ready messages_unacknowledged
name    messages_ready    messages_unacknowledged
photo   0                 0
```

한 건을 다시 건네고 답까지 받았으니 두 칸이 모두 0입니다. 그런데 처음부터 큐 이름을 잘못 적었을 때도 빈 큐 `photo`에는 똑같이 0과 0이 찍힙니다. 그래서 앨범 목록을 다시 열어 빈칸이던 자리에 방금 올린 사진이 작게 뜨는지 확인합니다.
