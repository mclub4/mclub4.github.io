---
title: "로그 비용이 몇 배가 됐다면 보존 기간만 줄이면 될까"
description: "로그 비용을 받기, 색인, 보관으로 나누고 Loki 볼륨 API로 무엇이 쌓였는지 잰 뒤, 수집기에서 DEBUG 줄을 버리고 다시 잽니다."
category: observability
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "보존 기간을 줄이면 쌓여 있는 양만 줄어듭니다. 날마다 받는 양과 그에 붙는 수집 비용은 그대로입니다."
  - "Loki 3.7에서는 볼륨 API로 서비스별 하루 수집량을, bytes_over_time으로 로그 수준별 양을 먼저 잽니다. 볼륨 API의 값은 압축 전 크기입니다."
  - "OpenTelemetry Collector의 filter 프로세서로 TRACE와 DEBUG를 버리기 전에 버릴 양을 Loki에서 먼저 셉니다. 수집기에서 버린 로그는 되살릴 수 없습니다."
tags: [로그 비용, Loki, 보존 기간, OpenTelemetry Collector, filter 프로세서, Elasticsearch ILM]
needs: [json-logs, collector-queue, cardinality]
next: [cloud-cost-basics, tail-sampling]
sources:
  - { t: "Loki v3.7.11 문서, 볼륨 조회와 즉시 조회 API", u: "https://github.com/grafana/loki/blob/v3.7.11/docs/sources/reference/loki-http-api.md" }
  - { t: "Loki v3.7.11 문서, compactor의 보존 기간 설정", u: "https://github.com/grafana/loki/blob/v3.7.11/docs/sources/operations/storage/retention.md" }
  - { t: "Loki v3.7.11 소스, OTLP severity number로 detected_level 정하기", u: "https://github.com/grafana/loki/blob/v3.7.11/pkg/distributor/field_detection.go#L180-L203" }
  - { t: "Collector Contrib v0.167.0, filter 프로세서", u: "https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/v0.167.0/processor/filterprocessor/README.md" }
  - { t: "Amazon CloudWatch Logs, 로그 등급과 기능 차이", u: "https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CloudWatch_Logs_Log_Classes.html" }
---

결제 서비스 `checkout`의 오류를 쫓느라 운영 환경에서 DEBUG 로그를 켰습니다. 문제는 하루 만에 풀렸지만 설정을 되돌리는 걸 잊었습니다. 한 달 뒤 로그 저장소 비용이 몇 배로 늘었습니다. 무엇이 늘었는지 모르는 채로 보존 기간을 30일에서 7일로 줄이자는 말이 나옵니다.

## 로그 비용은 받기, 색인, 보관에서 붙습니다

받기는 저장소가 하루에 받는 로그의 양입니다. 색인(index)은 검색을 빠르게 하려고 미리 만들어 두는 자료입니다. 보관은 받은 로그를 얼마나 오래, 어느 저장 계층에 두느냐입니다. Amazon CloudWatch Logs 같은 관리형 서비스는 받은 양과 보관한 양에 요금을 따로 매깁니다.

Elasticsearch는 기본 동적 매핑에서 JSON의 문자열 필드를 `text`와 `.keyword` 두 가지로 색인합니다. Loki는 라벨만 색인하고 로그 본문은 압축한 청크(chunk)로 묶어 객체 저장소에 둡니다.

```compare
title: 무엇을 색인하는가
panels:
  - t: Elasticsearch
    tone: blue
    list:
      - 문자열 필드마다 색인을 만듭니다
      - 본문의 낱말로 바로 찾습니다
      - 색인도 디스크를 차지합니다
  - t: Loki
    tone: green
    list:
      - 라벨 조합만 색인합니다
      - 본문은 압축해 객체 저장소에 둡니다
      - 라벨로 고른 청크를 풀어 찾습니다
```

Loki에서는 라벨 값의 조합 하나가 스트림(stream)입니다. 값이 많은 라벨을 붙이면 스트림이 쪼개져 작은 청크가 많이 생깁니다. [Prometheus 시계열](/posts/cardinality/)과 같은 원리라서 Loki 문서는 `k8s.pod.name`을 색인 라벨에서 빼라고 권합니다.

## 무엇이 쌓였는지 서비스별로 잽니다

앱은 OpenTelemetry Collector(아래에서 수집기)를 거쳐 Loki 3.7의 OTLP 엔드포인트로 로그를 보낸다고 해 봅니다. Loki는 리소스 속성 `service.name`을 라벨 `service_name`으로 저장합니다.

Loki 조회 API(3100번 포트)에 접속할 수 있는 관리 PC의 Bash에서 변수를 정합니다. 볼륨 API는 시작과 끝을 나노초 단위 유닉스 시각으로 받습니다(`date -d`는 GNU date 문법). 테넌트를 나눠 쓰는 Loki라면 `curl`에 `-H 'X-Scope-OrgID: <테넌트>'`를 붙입니다.

```bash
loki=http://loki.example.com:3100
start=$(date -d '24 hours ago' +%s)000000000
end=$(date +%s)000000000
gib='.data.result[] | [.metric[], (.value[1] | tonumber / 1073741824 | round)] | @tsv'
```

`gib`는 응답에서 라벨 값과 크기를 골라 GiB(2³⁰바이트) 단위로 반올림하는 jq 식입니다. 같은 셸에서 최근 24시간의 양을 `service_name`별로 묻습니다. 출력은 Loki 문서의 응답 형식(Prometheus 벡터)을 따라 이 장면의 값으로 만든 예시입니다.

```console
$ curl -sG "$loki/loki/api/v1/index/volume" \
    --data-urlencode 'query={service_name=~".+"}' \
    --data-urlencode 'targetLabels=service_name' \
    --data-urlencode "start=$start" --data-urlencode "end=$end" | jq -r "$gib"
checkout	100
gateway	12
payment	8
```

볼륨 API는 색인에 적힌 청크 크기를 더해 큰 것부터 답합니다. 본문을 읽지 않아 빠르고, Loki 3.7.11 소스에서 이 크기는 압축 전 바이트 수입니다. 하루 120GiB 가운데 `checkout`이 100GiB입니다.

이번에는 `checkout`을 로그 수준별로 나눕니다. `detected_level`은 Loki가 로그를 받을 때 수준을 찾아 붙이는 구조화 메타데이터(structured metadata)입니다. OTLP 로그라면 severity number가 1~4면 `trace`, 5~8이면 `debug`, 0이면 `unknown`입니다. `bytes_over_time`은 범위 안 로그의 바이트 수를 셉니다.

같은 셸에서 실행합니다. 출력은 앞과 같은 방식으로 만든 예시입니다.

```console
$ q='sum by (detected_level) (bytes_over_time({service_name="checkout"}[24h]))'
$ curl -sG "$loki/loki/api/v1/query" --data-urlencode "query=$q" | jq -r "$gib"
debug	90
info	9
error	1
```

이 조회는 본문을 읽어서 범위가 크면 오래 걸리니 `[1h]`로 먼저 해 봅니다. 두 API는 세는 방법이 달라 합계가 꼭 맞지는 않습니다.

## 보존 기간을 줄여도 받는 양은 그대로입니다

하루 120GiB를 받아 30일 두면 압축 전 기준으로 120 × 30 = 3,600GiB가 쌓입니다. 7일로 줄이면 120 × 7 = 840GiB지만, 날마다 받는 120GiB는 그대로입니다.

DEBUG 90GiB를 버리면 하루 30GiB입니다. 30일을 그대로 두어도 30 × 30 = 900GiB가 쌓입니다. 실제로는 압축해서 두므로 더 작지만, 압축률이 비슷하면 비율은 같습니다.

```bars
title: 30일 뒤 쌓인 양(압축 전)
desc: 하루 120GiB 중 DEBUG가 90GiB인 경우입니다.
rows:
  - { t: 지금 그대로, v: 3600, label: 3600GiB, tone: red }
  - { t: 7일만 보관, v: 840, label: "840GiB, 받는 양 그대로", tone: orange }
  - { t: DEBUG 버리고 30일, v: 900, label: "900GiB, 받는 양 1/4", tone: green }
```

## 버리기 전에 버릴 양을 셉니다

먼저 `checkout` 담당자가 앱의 로그 수준을 INFO로 되돌립니다. 수집기 필터는 같은 실수가 또 생겨도 DEBUG 줄이 쌓이지 않게 막습니다.

수집기에서 버린 로그는 저장소에 닿지 않아 되살릴 수 없으므로 버릴 양을 먼저 셉니다. 아래 조건은 severity number 1~8을 버립니다. Loki가 `trace`와 `debug`로 분류하는 범위와 같으니, 앞의 수준별 조회에서 본 하루 90GiB가 버릴 양입니다.

수집기 설정 파일의 `processors`에 필터를 더하고 로그 파이프라인의 `processors` 목록에도 넣습니다. 형식은 Collector Contrib v0.167.0 문서를 따릅니다. 조건이 하나라도 참이면 그 로그를 버립니다.

```yaml
processors:
  filter/drop-debug:
    error_mode: ignore
    log_conditions:
      - >-
        resource.attributes["service.name"] == "checkout" and
        log.severity_number >= SEVERITY_NUMBER_TRACE and
        log.severity_number < SEVERITY_NUMBER_INFO
service:
  pipelines:
    logs:
      # memory_limiter와 batch는 이미 쓰던 것의 예. filter/drop-debug만 더합니다
      processors: [memory_limiter, filter/drop-debug, batch]
```

> [!WARNING]
> `log.severity_number < SEVERITY_NUMBER_INFO`만 쓰면 수준이 없는 로그(0, UNSPECIFIED)까지 버립니다. 아래쪽 경계를 `SEVERITY_NUMBER_TRACE`로 함께 적습니다.

설정은 Git에 커밋해 둡니다. 배포 전에 같은 판의 `otelcol-contrib validate --config=<설정 파일>`로 문법을 검사합니다. 수집기가 여러 대면 한 대에 먼저 배포하고, 마지막 절의 조회로 `debug`가 줄었는지 봅니다. 되돌릴 때는 그 커밋을 `git revert`하고 다시 배포합니다. 그사이 버린 줄은 돌아오지 않습니다.

## 보존 기간은 스트림마다 따로 둡니다

감사 로그처럼 규정이 기간을 정한 로그는 필터에 넣지 않고 보존 기간도 따로 둡니다.

Loki 3.7은 `compactor`의 `retention_enabled`가 꺼져 있으면(기본값) 로그를 지우지 않습니다. 켜면 `delete_request_store`도 정해야 하고, 기간은 `limits_config`를 따릅니다. Loki 서버 설정 파일에 아래처럼 적으면 `audit` 서비스는 365일, 나머지는 30일 둡니다.

```yaml
limits_config:
  retention_period: 720h
  retention_stream:
    - selector: '{service_name="audit"}'
      priority: 1
      period: 8760h
```

`selector`에는 라벨 매처만 쓸 수 있고, compactor는 이것을 색인된 스트림 라벨과 맞춰 봅니다. 구조화 메타데이터는 색인하지 않으므로 `detected_level`로는 기간을 나눌 수 없습니다. `retention_stream`의 `period`는 24시간 이상이어야 합니다. 기간이 지난 청크는 `retention_delete_delay`(기본 2시간) 뒤에 지워집니다. Loki 문서는 이 지연이 설정을 잘못 넣었을 때 삭제를 취소할 수 있는 짧은 시간이 된다고 설명합니다.

> [!WARNING]
> 기간을 줄이거나 `retention_enabled`를 처음 켜기 전에, 새 기간보다 오래된 로그가 지워져도 되는지 확인합니다. Loki 문서에는 기간 변경이 이미 받은 로그에 소급되지 않는다는 주석이 있습니다. 하지만 v3.7.11 소스의 compactor는 돌 때마다 지금 설정된 기간으로 청크가 지났는지 판단합니다. 지운 청크는 되살릴 수 없으니 오래된 로그가 곧 지워진다고 보고 준비합니다.

바꾸기 전 설정 파일은 Git에 커밋해 둡니다. 배포 전에 같은 판의 `loki -config.file=<설정 파일> -verify-config`로 설정을 검사합니다.

Elasticsearch는 [ILM](https://www.elastic.co/docs/manage-data/lifecycle/index-lifecycle-management) 정책으로 인덱스를 hot, warm, cold, frozen 단계로 옮긴 뒤 delete 단계에서 지웁니다. CloudWatch Logs의 Essentials 등급(옛 Infrequent Access)은 받는 요금만 쌉니다. 대신 Live Tail과 메트릭 필터가 빠지고, 로그 그룹을 만든 뒤에는 등급을 바꿀 수 없습니다.

## 다음 날 같은 조회로 확인합니다

모든 수집기에 배포하고 하루가 지나면, 관리 PC의 새 셸에서 앞의 `bash` 블록으로 변수를 다시 정하고 볼륨 API를 부릅니다. 출력은 앞과 같은 방식으로 만든 예시입니다.

```console
$ curl -sG "$loki/loki/api/v1/index/volume" \
    --data-urlencode 'query={service_name=~".+"}' \
    --data-urlencode 'targetLabels=service_name' \
    --data-urlencode "start=$start" --data-urlencode "end=$end" | jq -r "$gib"
gateway	12
checkout	10
payment	8
```

`checkout`이 100GiB에서 10GiB로 줄어 하루 합계가 30GiB입니다. 수준별 조회를 다시 하면 `debug`가 없어야 합니다.
