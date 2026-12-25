---
title: "한산한 새벽에 Kafka 전송이 더 늦는 이유"
description: "주문 한 건을 보내고 답을 받기까지, 자바 프로듀서가 다음 주문을 기다린 시간과 Kafka 서버가 요청을 처리한 시간을 구분합니다."
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Kafka 자바 프로듀서는 요청 횟수를 줄이려고 같은 파티션에 보낼 메시지를 한 묶음으로 모읍니다."
  - "Kafka 4.4 자바 프로듀서는 기본 설정에서 다음 메시지를 최대 5ms 기다립니다. 주문이 몰려 묶음이 가득 차면 더 일찍 보낼 수 있습니다."
  - "메시지가 프로듀서에서 전송을 기다린 시간은 브로커의 요청 처리 시간에 포함되지 않습니다."
tags: [Kafka, 프로듀서, 배치, batch.size, linger.ms, 전송 지연]
needs: [kafka, latency-numbers]
next: [kafka-acks, kafka-sendfile, kafka-idempotence]
sources:
  - { t: "Apache Kafka 4.4 자바 프로듀서 설정과 기본값", u: "https://kafka.apache.org/44/configuration/producer-configs/" }
  - { t: "KafkaProducer의 send()와 flush()", u: "https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html" }
  - { t: "Kafka 4.4.0 소스, 설정을 로그에 쓰는 형식", u: "https://raw.githubusercontent.com/apache/kafka/4.4.0/clients/src/main/java/org/apache/kafka/common/config/AbstractConfig.java" }
  - { t: "Kafka 4.4.0 소스, 파티션별 배치와 브로커별 전송 조건", u: "https://raw.githubusercontent.com/apache/kafka/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/internals/RecordAccumulator.java" }
  - { t: "Apache Kafka 4.4 프로듀서와 브로커의 시간 지표", u: "https://kafka.apache.org/44/operations/monitoring/" }
---

주문 앱은 결제가 끝날 때마다 Kafka에 결제 내역을 보냅니다. 주문이 쏟아지는 점심에도 금세 답이 옵니다. 그런데 한산한 새벽에는 한 건만 보냈는데도 답이 더 늦게 옵니다. Kafka 서버가 요청을 처리하는 데 걸린 시간은 점심과 비슷합니다.

## 주문 앱에서 다음 주문을 기다립니다

주문 앱 안에서 Kafka로 메시지를 보내는 쪽을 프로듀서라고 합니다. 메시지를 받는 Kafka 서버가 브로커입니다. 프로듀서는 다음 주문도 함께 보내려고 잠깐 기다립니다. 새벽에는 이 시간이 길어질 수 있습니다.

여기서는 주문 앱이 Kafka 4.4 자바 프로듀서를 씁니다. 앱이 `send()`를 호출하면 프로듀서는 메시지를 메모리에 담아 둡니다. 보통 `send()`는 브로커의 답을 기다리지 않고 끝납니다. 덕분에 앱은 첫 주문의 답이 오기 전에 다음 주문도 맡길 수 있습니다.

프로듀서가 시작할 때 남긴 INFO 로그에서 `ProducerConfig values`를 찾습니다. 여기서는 로그 파일 `app.log`에 프로듀서 하나의 설정이 한 줄에 하나씩 찍혀 있다고 가정합니다.

주문 앱 서버의 로그 폴더에서 `app.log`를 실제 로그 파일 이름으로 바꿔 실행합니다. 아래 예시는 Kafka 소스에 나온 로그 형식과 4.4 버전의 기본값을 따릅니다.

```console
$ awk '$1 == "batch.size" || $1 == "linger.ms" {print $1, $2, $3}' app.log
batch.size = 16384
linger.ms = 5
```

Kafka에서 메시지 한 건을 레코드라고 합니다. 프로듀서가 레코드를 한꺼번에 보내려고 모은 묶음이 배치입니다. 첫 줄의 `batch.size`는 배치 하나에 얼마나 모을지 정하는 값입니다. 여기서는 16,384바이트입니다. 둘째 줄의 `linger.ms`는 배치를 채우려고 기다릴 수 있는 최대 시간입니다.

Kafka 4.0부터 자바 프로듀서의 `linger.ms` 기본값이 0ms에서 5ms로 바뀌었습니다. 브로커만 4.4로 올려도 주문 앱에서 쓰는 프로듀서 라이브러리가 4.0 미만이면 기본값은 여전히 0ms입니다.

## 어느 파티션의 배치가 먼저 찰까

주문 토픽이 [파티션](/posts/kafka/) 두 개로 나뉘어 있다고 해 봅니다. 프로듀서는 0번으로 갈 레코드끼리, 1번으로 갈 레코드끼리 따로 모읍니다. 0번에 주문이 몰려도 1번 배치의 빈자리는 그대로입니다.

두 파티션에 쓸 주문이 한 건씩 동시에 들어왔다고 해 봅니다. 이때를 0ms로 잡습니다. 0번에는 점심처럼 주문이 이어져서 4ms에 배치가 꽉 찹니다. 1번에는 새벽처럼 주문이 한 건뿐입니다.

```spans
title: 파티션마다 레코드를 더 기다리는 시간
desc: 자바 프로듀서에서 batch.size는 16,384바이트, linger.ms는 5ms입니다.
axis: { from: 0, to: 5, step: 1, unit: ms }
rows:
  - t: 0번 파티션
    bars: [{ from: 0, to: 4, t: 4ms에 가득 참, tone: blue }]
  - t: 1번 파티션
    bars: [{ from: 0, to: 5, t: 한 건만 담고 5ms 대기, tone: orange }]
foot: 서로 다른 브로커로 보내며, 배치를 일찍 내보낼 다른 조건은 없다고 가정합니다. 막대 끝은 레코드를 더 기다리지 않아도 되는 시점입니다.
```

0번은 4ms에 배치가 차서 남은 1ms를 기다릴 필요가 없습니다. 1번은 5ms가 지나면 한 건만 담은 채로 보낼 수 있습니다.

이번에는 4ms가 지났을 때 1번으로 보낼 주문이 한 건 더 들어왔다고 해 봅니다. 그래도 배치에 자리가 남습니다. 첫 전송까지 기다린 시간은 [배치를 만든 시각](https://raw.githubusercontent.com/apache/kafka/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/internals/ProducerBatch.java)부터 잽니다. 두 번째 주문이 들어와도 5ms를 새로 세지 않습니다. 남은 시간은 `5 - 4 = 1`ms입니다.

`linger.ms`가 제한하는 건 **다음 주문을 기다리는 시간**입니다. 브로커에 요청이 밀려 새 요청을 보낼 수 없다면 배치가 5ms 넘게 메모리에 남을 수도 있습니다.

## 배치 두 개를 요청 하나에 담습니다

배치는 파티션마다 만들지만 쓰기 요청은 브로커별로 만듭니다. 두 파티션의 쓰기를 같은 브로커가 맡으면 1번도 5ms 전에 출발할 수 있습니다.

```seq
title: 같은 브로커가 두 파티션의 쓰기를 맡은 경우
desc: linger.ms가 5ms이고 두 배치를 한 요청에 담을 자리가 있는 예입니다.
actors: [주문 앱, 프로듀서, 브로커]
msgs:
  - { from: 주문 앱, to: 프로듀서, t: 1번에 주문 한 건 }
  - { note: 1번 배치 대기 중, at: 프로듀서, tone: orange }
  - { from: 주문 앱, to: 프로듀서, t: 0번에 주문 여러 건 }
  - { note: 5ms가 되기 전에 0번이 가득 참, at: 프로듀서, tone: blue }
  - { from: 프로듀서, to: 브로커, t: 쓰기 요청 한 번, d: 0번 배치와 1번 배치 }
  - { from: 브로커, to: 프로듀서, t: 두 파티션의 처리 결과, dash: true }
```

0번 배치가 차면 프로듀서는 쓰기 요청에 덜 찬 1번 배치도 넣을 수 있습니다. 브로커는 두 배치를 받고 응답을 한 번만 보내면 됩니다. 이렇게 작은 요청이 줄어들면 레코드를 모으느라 잠시 기다려도 답은 오히려 빨리 올 수 있습니다.

앱이 `flush()`를 호출해도 프로듀서는 남은 시간을 기다리지 않습니다. 이때 앱은 호출 전에 맡긴 레코드의 전송이 성공하거나 실패할 때까지 기다립니다. 주문마다 `flush()`를 호출하면 다음 주문과 묶어 보낼 기회가 줄어듭니다.

## 새벽에 길어진 시간은 어디서 볼까

주문 앱에서 `send()`가 끝날 때까지만 재면 배치가 기다린 시간을 놓칩니다. 전송 결과가 나왔을 때 프로듀서가 불러 주는 함수를 콜백이라고 합니다. 브로커의 응답을 받도록 설정했다면 `send()`를 호출한 때부터 콜백에서 성공을 확인할 때까지 잽니다.

Kafka 지표를 수집하는 모니터링 화면에서 점심과 새벽을 비교합니다. 주문 앱의 프로듀서는 `client-id`로 고릅니다. 브로커에서는 주문을 받은 서버의 쓰기 요청(`request=Produce`)만 봅니다.

| 측정 위치 | 지표 | 재는 구간 |
| --- | --- | --- |
| 프로듀서 | `record-queue-time-avg` | 배치가 전송을 기다리며 메모리에 머문 평균 시간(ms) |
| 프로듀서 | `request-latency-avg` | 요청을 보내고 응답을 받기까지 걸린 평균 시간(ms) |
| 브로커 | `TotalTimeMs` (`Produce`) | 쓰기 요청을 받은 뒤 응답을 보낼 때까지 걸린 시간(ms) |

표는 브로커가 응답하는 설정을 기준으로 했습니다. `acks=0`이면 브로커가 응답하지 않아 둘째 줄과 셋째 줄의 뜻이 달라집니다. 브로커의 처리 시간은 프로듀서가 응답을 기다리는 시간에 이미 들어 있습니다. 두 값을 더하면 같은 시간을 두 번 셉니다. 또 첫 줄은 배치마다, 둘째 줄은 요청마다 잰 평균입니다. 두 평균을 더해도 주문 한 건의 전송 시간이 나오지는 않습니다.

새벽에 배치 대기 시간만 길어졌다면 같은 프로듀서의 `records-per-request-avg`를 봅니다. 요청 하나에 담은 평균 레코드 수입니다. 이 값도 한 건에 가까워졌다면 다음 주문을 기다리다 한 건만 보낸 경우와 맞아떨어집니다.

이때 `record-queue-time-avg`가 `linger.ms`(5ms)에 가깝다면 고를 수 있는 길이 있습니다. 새벽의 몇 ms가 문제가 되는 프로듀서만 `linger.ms`를 낮춥니다. [업그레이드 안내](https://kafka.apache.org/44/getting-started/upgrade/)는 기본값을 5로 올린 이유를 "더 큰 배치가 대개 비슷하거나 더 낮은 지연을 낸다"고 설명합니다. 그러니 점심처럼 주문이 많을 때는 낮춘 쪽이 더 느릴 수 있습니다. 한 프로듀서만 바꾼 뒤 점심과 새벽의 같은 세 지표를 바꾸기 전 값과 다시 비교합니다.

배치 대기 시간이 아니라 요청에 답이 오기까지 걸린 시간과 브로커의 `TotalTimeMs`가 함께 늘었다고 해 봅니다. 이때는 브로커에서 `Produce` 요청의 `RequestQueueTimeMs`를 봅니다. 이 값이 늘었다면 쓰기 요청이 브로커에 도착한 뒤에도 처리를 기다리는 시간이 길어진 겁니다.
