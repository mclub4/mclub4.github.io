---
title: "Kafka는 같은 메시지를 보낼 때마다 디스크를 읽을까"
description: "주문 한 건을 알림과 통계에 각각 보낼 때 페이지 캐시와 sendfile이 어떤 일을 줄이는지 살펴봅니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "같은 브로커의 페이지 캐시에 로그가 남아 있으면 여러 컨슈머 그룹이 그 구간을 읽어도 디스크에서 다시 읽지 않습니다."
  - "리눅스에서 Kafka 4.4는 평문 연결로 로그를 그대로 보낼 때 `sendfile()`을 쓸 수 있습니다. 이때 로그는 브로커의 버퍼를 거치지 않습니다."
  - "Kafka 4.4는 TLS로 전송할 때 `sendfile()`을 쓰지 않습니다. 그래도 페이지 캐시에 남은 로그는 메모리에서 읽습니다."
tags: [Kafka, 페이지 캐시, sendfile, 제로 카피, TLS, 컨슈머 그룹]
needs: [kafka, page-cache-fsync]
next: [kafka-batch]
sources:
  - { t: "Apache Kafka 4.4 설계 문서, 파일 전송과 TLS", u: "https://kafka.apache.org/44/design/design/" }
  - { t: "Apache Kafka 4.4 운영 문서, 메모리 용량 계산", u: "https://kafka.apache.org/44/operations/hardware-and-os/" }
  - { t: "Linux 매뉴얼, sendfile(2)", u: "https://man7.org/linux/man-pages/man2/sendfile.2.html" }
  - { t: "Linux 매뉴얼, 프로세스별 입출력 통계", u: "https://man7.org/linux/man-pages/man5/proc_pid_io.5.html" }
  - { t: "Apache Kafka 4.4 모니터링 문서, 토픽별 전송량", u: "https://kafka.apache.org/44/operations/monitoring/" }
---

주문이 들어오면 알림 프로그램이 Kafka에서 주문 내역을 읽어 갑니다. 매출을 집계하는 프로그램도 같은 주문을 읽기 시작했습니다. 이제 Kafka가 주문 한 건을 두 곳에 보냅니다. 그런데 네트워크 전송량은 늘어도 디스크에서 읽는 양은 거의 그대로입니다.

## 주문을 쓸 때 이미 캐시에 들어갑니다

메시지를 읽는 프로그램을 컨슈머라고 합니다. 메시지를 보관하고 컨슈머에게 보내는 Kafka 서버가 브로커입니다. 알림과 통계는 [서로 다른 컨슈머 그룹](/posts/kafka/)으로 주문 토픽을 읽습니다. 두 그룹이 같은 브로커에 같은 파티션의 최신 주문을 요청한다고 해 봅니다.

이 브로커는 리눅스 서버의 로컬 디스크에 로그 파일을 둡니다. 리눅스 커널이 파일 내용을 메모리에 보관하는 곳이 [페이지 캐시](/posts/free-memory/)입니다. 브로커가 [로그 파일에 주문을 쓸 때](/posts/page-cache-fsync/) 그 내용이 캐시에 들어갑니다. 그래서 **처음 읽는 알림 그룹도** 메모리에서 바로 주문을 받아 갈 수 있습니다.

```seq
title: 두 그룹이 읽을 때까지 새 주문이 캐시에 남아 있다면
actors: [알림 그룹, 브로커, 통계 그룹]
msgs:
  - { note: 주문을 로그에 추가, at: 브로커, tone: blue }
  - { from: 알림 그룹, to: 브로커, t: 새 주문 요청 }
  - { from: 브로커, to: 알림 그룹, t: 캐시에 있는 주문, tone: green }
  - { gap: 디스크에 쓰기를 마친 뒤에도 캐시에 사본이 남음 }
  - { from: 통계 그룹, to: 브로커, t: 같은 주문 요청 }
  - { from: 브로커, to: 통계 그룹, t: 같은 사본에서 전송, tone: green }
foot: 주문 내용을 디스크에서 읽은 횟수는 0번, 네트워크로 보낸 횟수는 2번입니다.
```

디스크 쓰기가 끝나면 커널은 필요할 때 메모리에 있는 사본을 지울 수 있습니다. 통계 프로그램이 어제 주문부터 다시 집계할 때는 그 자리에 이미 다른 파일이 들어와 있을 수 있습니다. 그러면 어제 주문을 디스크에서 읽어 옵니다. 이때 캐시에 올린 주문은 다음에 또 읽을 때 쓸 수 있습니다.

## 메모리에 있는 주문을 어디로 옮길까

주문이 캐시에 있어도 브로커는 그 내용을 알림 프로그램으로 보내야 합니다. 프로그램이 네트워크로 데이터를 주고받을 때 쓰는 커널 자원을 소켓이라고 합니다. 암호화하지 않은 데이터인 평문을 보내는 경우부터 봅니다.

가장 단순한 방법은 파일을 읽어 소켓에 쓰는 겁니다. 프로그램은 읽은 내용을 잠시 담아 둘 메모리인 버퍼를 준비합니다. `read()`를 부르면 커널은 페이지 캐시에 있는 주문을 이 버퍼에 복사합니다. 프로그램이 그 내용을 그대로 `write()`에 넘기면 커널은 소켓의 송신 버퍼에 다시 복사합니다.

주문을 고칠 일이 없다면 프로그램이 사본을 받을 필요도 없습니다. 리눅스에서는 `sendfile()`을 불러 커널에 파일 전송을 맡길 수 있습니다.

```compare
title: 리눅스에서 캐시에 있는 로그를 평문으로 보낼 때
desc: 파일 내용을 바꾸지 않고 소켓으로 보내는 두 경로입니다.
panels:
  - t: "read()와 write()"
    steps:
      - 페이지 캐시 | 커널에 있는 주문
      - 프로그램 버퍼 | read()로 주문을 복사
      - 소켓 | write()로 다시 복사
  - t: "sendfile()"
    tone: blue
    steps:
      - 페이지 캐시 | 커널에 있는 주문
      - 소켓 | 커널 안에서 바로 전달
    note: 프로그램 버퍼를 거치지 않습니다.
```

프로그램은 `sendfile()`에 파일과 소켓을 지정합니다. 파일의 어디서부터 몇 바이트를 보낼지도 알려 줍니다. 호출이 성공하면 커널이 소켓에 넘긴 바이트 수가 돌아옵니다.

이 전송 방식을 제로 카피(zero-copy)라고 합니다. 여기서 생략한 복사는 커널에서 프로그램으로 한 번, 프로그램에서 다시 커널로 한 번입니다. 두 그룹에 보낸다면 네트워크로는 여전히 같은 내용이 두 번 나갑니다.

## Kafka는 파일에서 보낼 구간을 찾습니다

컨슈머는 파티션 안에서 어디부터 읽을지 메시지 번호인 offset으로 알려 줍니다. 반면 `sendfile()`에는 파일의 시작점에서 몇 바이트 떨어진 곳인지 알려 줘야 합니다. 주문마다 길이가 다르니 메시지 번호만으로는 그 위치를 알 수 없습니다.

Kafka는 일부 메시지의 번호와 파일 내 위치를 색인에 함께 기록합니다. Kafka 4.4.0 브로커는 [색인에서 가까운 위치를 찾고](https://github.com/apache/kafka/blob/4.4.0/storage/src/main/java/org/apache/kafka/storage/internals/log/LogSegment.java#L398-L462) 그 위치부터 로그를 훑습니다. 요청한 주문이 든 메시지 묶음이 어디서 시작하는지 찾습니다. 그 지점부터 응답에 몇 바이트를 담을지 정합니다.

이 구간을 그대로 보낼 수 있는 이유는 로그와 전송에 쓰는 메시지 형식이 같기 때문입니다. 예를 들어 로그에 압축해서 저장한 묶음은 컨슈머에게도 압축한 채로 보낼 수 있습니다. 브로커가 주문을 하나씩 꺼내 다시 묶을 필요가 없습니다.

Kafka 4.4.0의 [평문 전송 코드](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/common/network/PlaintextTransportLayer.java#L212-L215)는 자바의 `FileChannel.transferTo()`에 시작 위치와 길이, 소켓을 넘깁니다. 리눅스용 [OpenJDK 25](https://github.com/openjdk/jdk25u/blob/jdk-25.0.5-ga/src/java.base/linux/native/libnio/ch/FileDispatcherImpl.c#L80-L131)는 이때 `sendfile()`을 쓸 수 있습니다.

## TLS를 켜면 어디가 달라질까

TLS는 연결을 오가는 데이터를 암호화합니다. Kafka 4.4의 자바 컨슈머에서 [`security.protocol`](https://kafka.apache.org/44/configuration/consumer-configs/#security.protocol)이 `SSL`이나 `SASL_SSL`이면 브로커와 통신할 때 TLS를 씁니다.

Kafka 4.4.0의 [TLS 전송 코드](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/common/network/SslTransportLayer.java#L1002-L1062)는 파일 내용을 브로커의 버퍼로 읽어 옵니다. 브로커는 버퍼에 담긴 데이터를 직접 암호화해 소켓에 씁니다. 그래서 TLS 연결에서는 `sendfile()`을 쓰지 않습니다.

통계 그룹이 TLS로 요청한 주문이 캐시에 남아 있다면 메모리에서 읽어 암호화하면 됩니다. 반대로 평문 연결에서 `sendfile()`을 써도 어제 주문이 캐시에 없으면 디스크를 읽어야 합니다.

## 얼마나 늦게 읽어도 캐시에 남아 있을까

통계 그룹이 주문을 30초씩 늦게 읽는다면 최근 30초 동안 쌓인 로그의 크기부터 가늠합니다. [Kafka 운영 문서](https://kafka.apache.org/44/operations/hardware-and-os/)에서는 한 브로커가 로그에 초당 쓰는 바이트 수에 30초를 곱합니다. 이 값은 프로듀서가 보낸 양(`BytesInPerSec`)과 다른 브로커에서 복제해 온 양(`ReplicationBytesInPerSec`)을 합친 것입니다. 같은 구간을 두 그룹이 읽어도 캐시에 둘 로그의 크기를 두 배로 잡지 않습니다.

여기서 30초는 계산에 쓴 예입니다. 주문이 몰려 초당 쓰는 양이 두 배가 되면 같은 30초 분량도 두 배의 메모리를 차지합니다. 다른 파일이 캐시를 얼마나 쓰는지에 따라서도 주문이 메모리에 남는 시간이 달라집니다.

## 밀린 주문과 최신 주문을 읽을 때를 비교합니다

리눅스는 실행 중인 프로그램마다 저장 장치에서 몇 바이트를 읽었는지 `read_bytes`에 기록합니다. 브로커가 실행 중인 리눅스 서버에서 `pgrep -f kafka.Kafka`로 브로커의 프로세스 번호를 찾습니다. 브로커 시작 스크립트가 띄우는 클래스 이름이 `kafka.Kafka`입니다. 아래 명령의 `3828`을 그 번호로 바꿔 실행합니다. 아래는 [리눅스 매뉴얼](https://man7.org/linux/man-pages/man5/proc_pid_io.5.html)의 예시에서 한 줄만 골라낸 출력입니다.

```console
$ sudo grep '^read_bytes:' /proc/3828/io
read_bytes: 0
```

매뉴얼에 나온 프로세스는 저장 장치에서 읽은 양이 0바이트입니다. 브로커는 시작할 때부터 읽은 양이 쌓여 있으니 **얼마나 늘었는지** 봅니다.

통계 그룹이 어제 주문을 읽는 동안 같은 서버에서 위 명령을 60초 간격으로 두 번 실행합니다. 두 번째 값에서 첫 번째 값을 빼고 60으로 나누면 초당 읽은 양입니다. 최신 주문까지 따라잡은 뒤에도 같은 간격으로 두 번 더 재서 차이를 비교합니다.

두 시간대에 같은 브로커의 주문 토픽에서 [`BytesOutPerSec`](https://kafka.apache.org/44/operations/monitoring/)도 확인합니다. 브로커가 컨슈머에게 초당 몇 바이트를 보냈는지 나타냅니다. 밀린 주문을 따라잡는 동안에는 평소보다 더 많이 보낼 수 있으니 전송량이 비슷한 구간끼리 비교합니다.

`read_bytes`에는 다른 토픽을 읽은 양도 들어갑니다. 다른 토픽의 부하까지 비슷한데 어제 주문을 보낼 때만 `read_bytes`가 크게 늘었다면 어제 주문이 캐시에서 빠졌을 가능성이 큽니다.

그럴 때 고를 수 있는 길은 세 가지입니다. 밀린 주문을 읽는 작업을 주문이 적은 시간에 돌립니다. 아니면 그 그룹의 `client.id`에 [클라이언트 쿼터](https://kafka.apache.org/44/operations/basic-kafka-operations/)(`consumer_byte_rate`)를 걸어 초당 받아 가는 양을 제한합니다. 쿼터를 걸면 따라잡는 데 그만큼 오래 걸립니다. 캐시에 둘 로그가 늘 모자라다면 브로커 서버의 메모리를 늘립니다. 무엇을 바꿨든 같은 시간대에 `read_bytes` 차이를 다시 재서 바꾸기 전과 비교합니다.
