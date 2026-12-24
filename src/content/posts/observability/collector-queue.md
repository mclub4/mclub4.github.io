---
title: "수집기가 로그를 받았다는데 왜 검색이 안 될까"
description: "로그 세 건을 한 번에 보내고 OpenTelemetry Collector의 전송 큐에 들어가지 못한 한 건과 재시도하다 놓친 두 건을 구별합니다."
category: observability
level: 3
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "앱이 수집기에서 받은 성공 응답만으로는 저장소에 로그가 도착했는지 알 수 없습니다."
  - "Collector의 전송 큐에 넣지 못한 로그와 재시도 끝에 전송을 포기한 로그는 서로 다른 지표에 잡힙니다."
  - "영속 큐는 재시작 후에도 디스크에 남은 요청을 다시 보낼 수 있지만, 배치 프로세서의 메모리에만 있던 로그는 복구할 수 없습니다."
tags: [OpenTelemetry, Collector, OTLP, 로그 유실, 전송 큐, 재시도]
needs: [trace-context, logs-metrics-traces]
next: [tail-sampling, alert-design]
sources:
  - { t: "OpenTelemetry 전송 규약, 성공 응답이 보장하는 범위", u: "https://opentelemetry.io/docs/specs/otlp/" }
  - { t: "OpenTelemetry Collector, 전송 재시도와 영속 큐", u: "https://opentelemetry.io/docs/collector/resiliency/" }
  - { t: "OpenTelemetry Collector, 내부 지표 이름과 집계 단위", u: "https://opentelemetry.io/docs/collector/internal-telemetry/" }
  - { t: "Collector v0.167.0, 배치 프로세서가 로그를 받고 내보내는 코드", u: "https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/processor/batchprocessor/batch_processor.go" }
  - { t: "Collector v0.167.0, 전송 큐의 크기와 오류 처리", u: "https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/exporterhelper/README.md" }
---

주문 앱이 주문 접수, 결제 승인, 주문 완료를 한 줄씩 기록했습니다. 앱은 세 줄을 한꺼번에 보내고 수집기에서 성공 응답을 받았습니다. 그런데 저장소에서 그 시간대의 로그를 찾아보니 앞뒤 주문은 보이고 이 주문만 세 줄 다 빠져 있습니다.

## 성공이라고 답한 쪽은 어디일까

앱에 답한 쪽은 로그를 모아 저장소로 보내는 수집기입니다. 여기서는 OpenTelemetry Collector를 씁니다. 앱은 로그를 주고받는 규약인 OTLP에 맞춰 수집기에 HTTP 요청을 보냅니다. 이때 [성공 응답이 보장하는 범위](https://opentelemetry.io/docs/specs/otlp/)는 앱에서 수집기까지입니다.

아래 실습에서 세 건을 보낸 뒤 수집기 자체에 남는 오류부터 봅니다. 내 PC의 Bash에서 수집기 로그를 읽습니다. `$relay`에는 수집기 컨테이너 ID가 들어 있습니다. 출력은 [전송 큐 소스](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/exporterhelper/internal/queue/queue.go#L38-L42)에 나오는 오류 문구입니다.

```console
$ docker logs "$relay" 2>&1 | grep -o 'sending queue is full' | head -n 1
sending queue is full
```

저장소로 보낼 로그를 잠시 담아 두는 전송 큐가 꽉 찼다는 뜻입니다. 그런데 로그는 이 큐에 들어가기 전에도 수집기 안에 잠깐 머뭅니다.

수집기에서 앱의 요청을 받는 부분을 리시버(receiver)라고 합니다. 리시버는 로그를 가공하는 프로세서(processor)에 세 건을 넘깁니다. 여기서 쓰는 `batch` 프로세서는 로그를 메모리에 모아 묶음으로 만듭니다. 이 묶음을 받아 저장소로 보내는 부분이 익스포터(exporter)입니다.

이 구성에서는 [배치 프로세서가 로그를 받으면](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/processor/batchprocessor/batch_processor.go#L291-L294) 리시버가 앱에 성공 응답을 보낼 수 있습니다. **익스포터가 로그를 큐에 넣을 때까지 기다리지 않습니다.** 뒤늦게 큐가 꽉 찬 걸 알아도 이미 보낸 응답은 바뀌지 않습니다.

## 전송 큐를 한 칸만 두고 세 건을 보냅니다

저장소 역할을 할 두 번째 수집기를 나중에 띄워서 받는 쪽이 멈춘 상황을 만듭니다. 두 컨테이너 모두 [Collector Contrib v0.167.0](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.167.0)을 씁니다.

> [!NOTE]
> [v0.167.0부터](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/CHANGELOG.md#L26-L29) 기존 `batch` 프로세서는 지원 중단(deprecated) 상태입니다. 이 프로세서를 쓰면 수집기가 시작할 때 설정을 바꾸라는 경고가 뜹니다. 여기서는 큐에 넣기 전에 로그를 묶던 구성에서 생기는 문제를 재현합니다.

Docker와 `curl`, `jq`가 있는 내 리눅스 PC에서 새 Bash를 엽니다. 빈 작업 폴더를 만들고 이후 명령도 이 셸에서 실행합니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
```

내 PC의 작업 폴더에 다음 설정을 `relay.yaml`로 저장합니다. 앱에서 오는 로그는 4318번 포트로 받습니다. 8888번 포트에서는 수집기 자체의 지표를 읽습니다. 익스포터 이름은 [v0.144.0부터](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/CHANGELOG.md#L1038-L1040) `otlphttp`에서 `otlp_http`로 바뀌었습니다.

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
processors:
  batch:
    send_batch_size: 2
    send_batch_max_size: 2
    timeout: 1s
exporters:
  otlp_http:
    endpoint: http://127.0.0.1:5318
    sending_queue:
      sizer: requests
      queue_size: 1
      num_consumers: 1
      block_on_overflow: false
    retry_on_failure:
      enabled: true
      initial_interval: 1s
      max_interval: 3s
      max_elapsed_time: 30s
service:
  telemetry:
    metrics:
      readers:
        - pull:
            exporter:
              prometheus:
                host: 0.0.0.0
                port: 8888
                without_type_suffix: true
  pipelines:
    logs:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp_http]
```

`send_batch_size: 2`는 두 건이 모이면 보내라는 뜻입니다. 한꺼번에 세 건이 들어오면 이 설정만으로는 세 건을 한 묶음으로 보냅니다. 그래서 [한 묶음의 상한](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/processor/batchprocessor/README.md)인 `send_batch_max_size`도 2로 정했습니다. 두 건을 못 채워도 1초짜리 타이머가 울리면 모인 만큼 보냅니다.

큐의 단위는 `requests`입니다. 여기서 요청 한 건은 **익스포터가 받은 한 묶음**입니다. 앱이 HTTP 요청 한 번에 로그 세 건을 보내면 프로세서가 두 건과 한 건으로 나눕니다. 두 묶음에 한 칸씩 필요한데 `queue_size`는 1로 정했습니다.

같은 `requests` 단위라도 [익스포터에서만 로그를 묶는 구성](https://opentelemetry.io/blog/2026/collector-batching-migration/#queue-capacity-after-migration)에서는 순서가 달라집니다. 먼저 큐에 넣고 나중에 묶습니다. 앱이 보낸 세 건이 한 요청으로 익스포터에 도착하면 큐 한 칸에 다 들어갑니다.

내 PC의 작업 폴더에서 첫 수집기를 띄웁니다. 설정 파일의 내용을 [환경 변수](https://opentelemetry.io/docs/collector/configuration/) `CONF`에 담아 건넵니다. Docker가 내 PC에서 고른 빈 포트 두 개를 `docker port`로 확인합니다.

```bash
image=otel/opentelemetry-collector-contrib:0.167.0
relay=$(docker run -d --rm -p 127.0.0.1::4318 -p 127.0.0.1::8888 \
  -e "CONF=$(cat relay.yaml)" "$image" --config=env:CONF) || exit 1
input=$(docker port "$relay" 4318/tcp) || exit 1
metrics=$(docker port "$relay" 8888/tcp) || exit 1
curl -fsS --retry 5 --retry-connrefused "http://$metrics/metrics" -o /dev/null
```

마지막 명령으로 지표를 읽을 수 있으면 내 PC의 같은 셸에서 함수를 두 개 만듭니다. `send_logs`는 인수마다 로그를 한 건씩 만들어 [OTLP의 JSON 형식](https://github.com/open-telemetry/opentelemetry-proto/blob/v1.9.0/examples/logs.json)으로 보냅니다. `queue_stats`는 지표의 이름과 값만 남깁니다. 실습에서는 익스포터가 하나라서 라벨은 뺐습니다. 누적 건수가 0인 줄도 뺍니다.

```bash
send_logs() {
  jq -cn --args '
    $ARGS.positional | map({body: {stringValue: .}}) |
    {resourceLogs: [{scopeLogs: [{logRecords: .}]}]}
  ' "$@" | curl -sS -o /dev/null -w 'HTTP %{http_code}\n' \
    -H 'Content-Type: application/json' --data-binary @- "http://$input/v1/logs"
}

queue_stats() {
  curl -fsS "http://$metrics/metrics" | sed -E 's/\{.*\}//' |
    awk '
      /^otelcol_exporter_queue_(capacity|size) / {print $1, $2}
      /^otelcol_receiver_accepted_log_records / && $2 > 0 {print $1, $2}
      /^otelcol_exporter_(enqueue_failed|send_failed|sent)_log_records / && $2 > 0 {
        print $1, $2
      }
    ' | LC_ALL=C sort
}
```

주문 접수, 결제 승인, 주문 완료를 차례로 A, B, C라고 부르겠습니다. 내 PC의 같은 셸에서 세 건을 한 번에 보내고 2초 뒤 지표를 봅니다. 아래는 OTLP 규약과 [수집기 내부 지표 문서](https://opentelemetry.io/docs/collector/internal-telemetry/)에 따라 계산한 예시입니다.

```console
$ send_logs A B C
HTTP 200
$ sleep 2
$ queue_stats
otelcol_exporter_enqueue_failed_log_records 1
otelcol_exporter_queue_capacity 1
otelcol_exporter_queue_size 1
otelcol_receiver_accepted_log_records 3
```

OTLP에서는 일부만 받아도 HTTP 200을 보냅니다. 이때 거절한 건수는 JSON 응답 본문의 `partialSuccess.rejectedLogRecords`에 나옵니다. 여기서는 응답 본문 대신 맨 아래 `accepted_log_records`를 봅니다. 수집기를 새로 띄운 뒤 앱이 보낸 세 건을 리시버가 다 받았습니다.

## 거절한 한 건과 재시도 중인 두 건

`queue_capacity`와 `queue_size`가 둘 다 1입니다. 큐 한 칸을 A와 B가 함께 쓰고 있습니다. 아직 5318번 포트에서 연결을 받는 서버가 없어 첫 전송에 실패합니다. 익스포터는 잠시 기다렸다가 같은 요청을 다시 보냅니다.

```tree
title: 전송 큐가 한 칸이고 첫 묶음을 재시도하는 동안
root:
  t: 리시버
  d: 한 요청에 A, B, C
  children:
    - t: 배치 프로세서
      d: 두 건씩 묶고 나머지는 타이머까지 대기
      children:
        - t: A와 B
          d: 큐 한 칸 사용 중
          tone: orange
        - t: C
          d: 빈칸이 없어 거절
          tone: red
foot: "이 예에서는 `block_on_overflow: false`라 자리가 날 때까지 기다리지 않습니다."
```

익스포터가 이미 A와 B를 꺼내 갔는데도 왜 빈칸이 없을까요? [v0.120.0부터](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/CHANGELOG.md#L1841-L1842) 큐 크기를 계산할 때 전송 중인 요청도 셉니다. [메모리 큐](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/exporterhelper/internal/queue/memory_queue.go#L190-L206)에서는 요청 처리가 끝나야 자리가 납니다.

1초 뒤 프로세서가 C를 넘길 때도 큐는 꽉 차 있습니다. 익스포터가 C를 거절해서 `enqueue_failed_log_records`가 1입니다. **큐에 들어가지 못한 C는 재시도 대상에도 들지 않습니다.** 내 PC의 같은 셸에서 맨 처음의 `docker logs` 명령으로 이때 남은 오류를 확인합니다.

## 큐가 비었는데도 도착하지 않은 두 건

익스포터는 한 묶음의 전송을 시작할 때부터 재시도 기한을 따집니다. `max_elapsed_time`의 기본값은 5분이고 실습에서는 30초로 줄였습니다. [다음 시도 예정 시각이 기한을 넘으면](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/exporterhelper/internal/retry_sender.go#L82-L122) 더는 전송을 시도하지 않습니다.

받는 쪽은 계속 꺼 두고 내 PC의 같은 셸에서 지표를 다시 확인합니다. 아래는 [익스포터가 전송 결과를 세는 코드](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/exporterhelper/internal/obs_report_sender.go#L81-L121)에 따른 예시입니다.

```console
$ sleep 30
$ queue_stats
otelcol_exporter_enqueue_failed_log_records 1
otelcol_exporter_queue_capacity 1
otelcol_exporter_queue_size 0
otelcol_exporter_send_failed_log_records 2
otelcol_receiver_accepted_log_records 3
```

이번에는 `queue_size`가 0입니다. **전송을 포기해도 큐는 빕니다.** `send_failed_log_records`의 2는 A와 B 두 건입니다. 익스포터는 전송을 몇 번 다시 시도했든 마지막에 실패한 묶음 안의 로그 수를 한 번만 셉니다.

운영 중에는 같은 수집기와 익스포터의 지표를 골라 장애가 난 시간대로 좁힙니다. 큐가 줄 때 `sent_log_records`가 늘었는지, `send_failed_log_records`가 늘었는지 대조합니다. 수집기를 다시 띄우면 누적값이 초기화되므로 재시작 전후를 나눠 봅니다.

실습에서는 받을 서버가 아예 없었습니다. 운영 중에는 저장소가 기록을 받고도 [응답만 도중에 끊길 수 있습니다](https://opentelemetry.io/docs/specs/otlp/#duplicate-data). 이때는 실패 건수만으로 사라진 로그가 몇 건인지 알 수 없습니다. 저장소에서도 같은 주문 번호를 찾아봐야 합니다.

## 재시작하면 어느 기록이 남을까

첫 묶음을 재시도하던 중 수집기가 갑자기 꺼졌다고 해 봅니다. 메모리 큐에만 남은 A와 B가 사라집니다. 전송을 포기하고 실패 건수를 기록할 기회도 없습니다.

디스크에 요청을 써 두는 큐를 영속 큐라고 합니다. [`file_storage` 확장 기능을 켜고 전송 큐에 연결한 경우](https://opentelemetry.io/docs/collector/resiliency/#persistent-storage-write-ahead-log---wal)를 생각해 봅니다. 컨테이너를 새로 띄워도 큐 파일이 남도록 별도 볼륨에 저장해 뒀습니다. 같은 저장 공간과 익스포터 이름으로 다시 시작하면 디스크에 남은 A와 B를 읽어 전송을 이어 갑니다.

> [!WARNING]
> 영속 큐도 배치 프로세서의 메모리에서 타이머를 기다리는 C까지 기록하지는 않습니다. 큐가 찼거나 디스크에 쓸 수 없어 거절한 묶음도 복구할 수 없습니다. 재시도 기한이 끝나 포기한 요청도 마찬가지입니다.

## 받는 쪽이 돌아오면 어떤 로그가 보일까

이번에는 D 한 건을 보낸 뒤 재시도 기한 안에 받는 쪽을 띄웁니다. 두 번째 수집기는 받은 로그를 `debug` 익스포터로 화면에 찍습니다. 내 PC의 같은 작업 폴더에 다음 설정을 `sink.yaml`로 저장합니다.

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:5318
exporters:
  debug:
    verbosity: detailed
service:
  telemetry:
    metrics:
      level: none
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [debug]
```

두 컨테이너는 [네트워크를 공유](https://docs.docker.com/engine/network/#container-networks)합니다. 첫 수집기에서 보는 로컬 주소의 5318번 포트가 둘째 수집기의 수신 포트입니다. 8888번 포트가 겹치지 않게 둘째 수집기의 지표는 껐습니다.

내 PC의 같은 셸에서 두 번째 수집기를 띄울 함수를 만듭니다.

```bash
start_sink() {
  sink=$(docker run -d --rm --network "container:$relay" \
    -e "CONF=$(cat sink.yaml)" "$image" --config=env:CONF)
}
```

내 PC의 같은 셸에서 D를 보내고 2초 뒤 받는 쪽을 띄웁니다. 앞서 쓴 명령으로 지표를 다시 읽고 두 번째 수집기에서 로그 본문을 찾습니다. 아래는 재시도 기한 안에 전송에 성공한 경우입니다. OTLP 규약과 내부 지표 문서, [debug 익스포터의 시험 출력](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/debugexporter/internal/otlptext/testdata/logs/two_records.out) 형식을 따른 예시입니다.

```console
$ send_logs D && sleep 2 && start_sink
HTTP 200
$ sleep 30
$ queue_stats
otelcol_exporter_enqueue_failed_log_records 1
otelcol_exporter_queue_capacity 1
otelcol_exporter_queue_size 0
otelcol_exporter_send_failed_log_records 2
otelcol_exporter_sent_log_records 1
otelcol_receiver_accepted_log_records 4
$ docker logs "$sink" 2>&1 | grep '^Body:'
Body: Str(D)
```

리시버가 받은 로그는 세 건에서 네 건으로 늘었습니다. 실패 건수는 그대로고 `sent_log_records`가 한 건 늘었습니다. 두 번째 수집기에 찍힌 본문도 D 한 줄입니다. A와 B는 이미 전송을 포기했고 C는 큐에 들어가지 못했습니다.

내 PC의 같은 셸에서 두 컨테이너의 상태를 확인하고 실습용으로 띄운 두 대만 멈춥니다. `--rm`으로 띄워서 멈추면 컨테이너도 사라집니다.

```bash
docker ps --filter "id=$sink" --filter "id=$relay"
docker stop "$sink" "$relay"
```
