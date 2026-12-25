---
title: "파티션을 늘렸더니 왜 검색 색인에 갱신이 반영되지 않을까"
description: "Kafka offset을 Elasticsearch 문서 버전으로 쓰는 커넥터에서 파티션을 늘린 뒤 갱신이 오류 없이 버려지는 이유와, 찾는 법, 고치는 법을 봅니다."
category: data
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "Confluent Elasticsearch Sink 커넥터는 key.ignore=false, write.method=insert인 기본 설정에서 Kafka offset을 문서의 외부 버전(version_type=external)으로 보냅니다."
  - "Elasticsearch는 외부 버전이 저장된 버전보다 클 때만 문서를 바꿉니다. 파티션을 늘려 키가 옮겨 간 파티션의 offset이 저장된 버전보다 작으면 갱신이 거절되고, 커넥터는 DEBUG 로그만 남깁니다."
  - "키마다 늘 커지는 값을 버전으로 씁니다. PostgreSQL 변경이라면 Debezium이 주는 LSN을 헤더에 싣고 external.version.header로 지정합니다. 이미 버려진 갱신은 원본에서 다시 색인합니다."
tags: [Kafka Connect, Elasticsearch, 외부 버전, 파티션, Debezium, LSN]
needs: [kafka-basics, kafka-commit-gap, tx-outbox]
next: [kafka-idempotence, slot-wal]
sources:
  - { t: "카카오 기술 블로그, PostgreSQL to ES: (2) Kafka Connect 트러블슈팅", u: "https://tech.kakao.com/posts/777" }
  - { t: "Confluent Elasticsearch Sink 16.0.1 소스, offset이나 헤더로 외부 버전 정하기", u: "https://github.com/confluentinc/kafka-connect-elasticsearch/blob/v16.0.1/src/main/java/io/confluent/connect/elasticsearch/DataConverter.java#L247-L358" }
  - { t: "Confluent Elasticsearch Sink 16.0.1 소스, 외부 버전 충돌을 DEBUG로만 남기는 처리", u: "https://github.com/confluentinc/kafka-connect-elasticsearch/blob/v16.0.1/src/main/java/io/confluent/connect/elasticsearch/ElasticsearchClient.java#L783-L829" }
  - { t: "Elasticsearch API, Index의 version_type=external", u: "https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-index" }
  - { t: "Debezium 3.8, 이벤트 평탄화 SMT의 add.headers", u: "https://debezium.io/documentation/reference/3.8/transformations/event-flattening.html" }
---

검색 서비스는 PostgreSQL의 글 표를 Elasticsearch에 옮겨 둡니다. Debezium이 표의 변경을 Kafka로 보내고, Confluent의 Elasticsearch Sink 커넥터가 그 메시지로 문서를 고칩니다. 처리량을 늘리려고 토픽 파티션을 3개에서 4개로 늘렸습니다. 그 뒤로 어떤 글은 제목을 고쳐도 검색 결과에 옛 제목이 나옵니다. 커넥터는 `RUNNING`이고 오류 로그도 없습니다.

카카오 기술 블로그의 트러블슈팅 글이 이 증상을 기록했습니다.

## 커넥터는 offset을 문서 버전으로 보냅니다

[offset](/posts/kafka-basics/)은 파티션 안에서 메시지마다 붙는 위치 번호입니다. 커넥터 16.0.1 소스를 보면 `key.ignore=false`, `write.method=insert`인 기본 설정에서 메시지 키를 문서 ID로, offset을 문서 버전으로 씁니다. 데이터 스트림이 아닌 인덱스라면 요청에 `version_type=external`을 붙입니다.

[Index API 문서](https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-index)에 따르면 외부 버전을 받은 Elasticsearch는 그 값이 저장된 버전보다 **클 때만** 문서를 바꿉니다. 같거나 작으면 HTTP 409 충돌로 거절합니다. 늦게 도착한 옛 변경이 새 내용을 덮지 않게 하는 장치입니다.

## 버전 7인 문서에 버전 0을 보내 봅니다

Kafka 없이 거절만 확인합니다. 관리 서버에서 실습용 Elasticsearch 9.6에 `curl`로 닿고 `jq`가 있어야 합니다. 보안 기능이 켜져 있으면 `curl`에 인증 옵션을 더합니다. 관리 서버의 Bash에서 실습 인덱스 이름이 비어 있는지 봅니다.

```console
$ ES=http://localhost:9200
$ curl -s -o /dev/null -w '%{http_code}\n' "$ES/articles-lab"
404
```

404가 아니면 같은 이름의 인덱스가 있으니 여기서 멈춥니다. 같은 셸에서 문서 `abc`를 버전 7로 넣고, 이어서 버전 0으로 고쳐 봅니다. 출력은 Index API 문서의 규칙과 Elasticsearch 9.6.0 [소스의 충돌 문구](https://github.com/elastic/elasticsearch/blob/v9.6.0/server/src/main/java/org/elasticsearch/index/VersionType.java#L78-L96)를 따른 예시입니다.

```console
$ curl -s -X PUT -H 'Content-Type: application/json' -d '{"title":"첫 제목"}' \
  "$ES/articles-lab/_doc/abc?version=7&version_type=external" | jq -c '{_version, result}'
{"_version":7,"result":"created"}
$ curl -s -X PUT -H 'Content-Type: application/json' -d '{"title":"고친 제목"}' \
  "$ES/articles-lab/_doc/abc?version=0&version_type=external" |
  jq -r '.status, .error.type, .error.reason'
409
version_conflict_engine_exception
[abc]: version conflict, current version [7] is higher or equal to the one provided [0]
```

같은 셸에서 문서를 읽으면 버전도 제목도 그대로입니다.

```console
$ curl -s "$ES/articles-lab/_doc/abc" | jq -c '{_version, _source}'
{"_version":7,"_source":{"title":"첫 제목"}}
```

## 파티션을 늘리면 새 파티션은 0부터 셉니다

Debezium이 쓰는 Kafka 자바 프로듀서는 키의 해시를 파티션 수로 나눈 나머지로 파티션을 고릅니다. 키 바이트를 문자열 `abc`로 단순화하면 [계산한 글](/posts/kafka-basics/)대로 파티션이 3개면 0번, 4개면 3번입니다. 새로 생긴 3번 파티션의 offset은 0부터 시작합니다.

```seq
title: 파티션을 늘린 뒤 키 abc의 갱신
actors: [파티션 0, 파티션 3, 커넥터, Elasticsearch]
msgs:
  - { from: 파티션 0, to: 커넥터, t: offset 7, d: 제목 변경 }
  - { from: 커넥터, to: Elasticsearch, t: version 7, tone: green }
  - { note: 파티션 3개에서 4개로, tone: orange }
  - { from: 파티션 3, to: 커넥터, t: offset 0, d: 제목 다시 변경 }
  - { from: 커넥터, to: Elasticsearch, t: version 0, tone: red }
  - { from: Elasticsearch, to: 커넥터, t: 409 충돌, dash: true, tone: red }
  - { note: DEBUG 로그만 남김, at: 커넥터, tone: red }
```

3번 파티션의 offset이 7을 넘을 때까지 `abc`의 갱신은 모두 버려집니다. 운영 토픽은 0번 파티션의 offset이 훨씬 커서 더 오래 버려집니다. 원래 있던 파티션으로 옮겨 간 키도 그 파티션의 offset이 더 작으면 같은 일을 겪습니다. [Kafka 4.4 운영 문서](https://kafka.apache.org/44/operations/basic-kafka-operations/)도 기존 메시지는 옮기지 않는다고 적습니다.

## 커넥터는 이 충돌을 DEBUG로만 남깁니다

16.0.1 소스는 외부 버전 요청이 409를 받으면 같은 메시지가 다시 왔거나 순서가 뒤바뀐 것으로 보고 넘어갑니다. 작업을 멈추지 않고 오류 기록용 토픽(DLQ)에도 보내지 않으니, 기본 로그 수준인 INFO에서는 아무것도 보이지 않습니다.

Kafka Connect REST API로 이 클래스의 로그 수준만 잠시 올립니다. `CONNECT`에는 커넥터 작업이 도는 워커의 주소를 넣습니다. 관리 서버의 같은 셸에서 지금 수준을 확인하고 DEBUG로 바꿉니다. 출력은 Kafka 4.4.0 소스의 응답 형식과 기본 로그 설정(루트 INFO)을 따른 예시입니다.

```console
$ CONNECT=http://localhost:8083
$ LOGGER=io.confluent.connect.elasticsearch.ElasticsearchClient
$ curl -s "$CONNECT/admin/loggers/$LOGGER" | jq -r .level
INFO
$ curl -s -X PUT -H 'Content-Type: application/json' -d '{"level":"DEBUG"}' \
  "$CONNECT/admin/loggers/$LOGGER"
["io.confluent.connect.elasticsearch.ElasticsearchClient"]
```

이 요청은 그 워커 한 대에만 적용되니, 그 워커의 로그에서 아래 문구를 찾습니다. 16.0.1 소스의 문구에 이 예의 값을 넣었습니다(15.0.0 판은 문서 ID도 적습니다).

```text
Ignoring EXTERNAL version conflict for operation Index version 0 in index 'articles'.
```

확인이 끝나면 처음에 본 수준으로 되돌립니다.

```bash
curl -s -X PUT -H 'Content-Type: application/json' -d '{"level":"INFO"}' \
  "$CONNECT/admin/loggers/$LOGGER"
```

로그에 문서 ID가 없으니 원본과 색인을 직접 견줍니다. 관리 서버에서 파티션을 늘린 뒤에 고친 글의 제목을 두 곳에서 읽습니다. 데이터베이스와 열 이름은 자기 것으로 바꿉니다. 두 줄이 다르면 그 갱신이 버려졌습니다.

```bash
psql -X -At -d blog -c "SELECT title FROM articles WHERE id = 'abc'"
curl -s "$ES/articles/_doc/abc" | jq -r '._source.title'
```

## 키마다 늘 커지는 값을 버전으로 씁니다

PostgreSQL은 모든 변경을 WAL(변경 기록 파일)에 차례로 적고, 그 위치를 LSN이라는 숫자로 나타냅니다. [매뉴얼](https://www.postgresql.org/docs/19/wal-internals.html)은 LSN이 기록마다 커진다고 적습니다. 같은 행을 고치는 두 번째 트랜잭션은 행 잠금을 기다렸다가 기록하므로, 나중 변경이 더 큰 LSN을 받습니다. Debezium이 WAL에서 읽은 변경 이벤트에는 이 값이 `source.lsn`으로 들어 있습니다. 스냅샷으로 읽은 행은 모두 스냅샷 시작 위치를 받으므로, 스냅샷과 겹친 변경은 따로 확인합니다.

SMT는 커넥터가 메시지를 하나씩 고치는 단계입니다. Debezium 커넥터가 이벤트 평탄화 SMT(`ExtractNewRecordState`)를 `unwrap`이라는 이름으로 쓴다고 하겠습니다. 이 SMT에 `add.headers=lsn`을 주면 메시지 헤더에 `__lsn`이 붙습니다. Elasticsearch 커넥터에는 14.0.12 판부터 있는 `external.version.header=__lsn`을 줍니다. 워커의 `header.converter`가 기본값이면 헤더는 10진 문자열로 실리고 커넥터가 이를 long으로 읽습니다.

> [!WARNING]
> 헤더를 지정한 뒤 헤더가 없는 메시지를 만나면 커넥터 작업이 오류로 멈춥니다. 그래서 Debezium 쪽을 먼저 바꾸고, 싱크가 옛 메시지를 다 처리한 뒤에 싱크를 바꿉니다. 값이 빈 메시지로 문서를 지운다면(`behavior.on.null.values=delete`) 그 메시지에도 헤더가 있어야 합니다. Debezium 3.8.0 SMT의 기본 삭제 처리는 `__lsn`을 남깁니다. `rewrite-with-tombstone`이 함께 남기는 원래 삭제 표시(tombstone)에는 붙지 않습니다.

관리 서버에서 새 작업 폴더를 만들고 두 커넥터의 지금 설정을 저장합니다. 커넥터 이름 `articles-pg`와 `articles-es`는 자기 것으로 바꿉니다. 마지막 줄이 `null`이 아니면 기존 값 뒤에 쉼표와 `lsn`을 붙여 아래 명령에 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
curl -sf "$CONNECT/connectors/articles-pg/config" > pg-before.json &&
curl -sf "$CONNECT/connectors/articles-es/config" > es-before.json &&
jq '."transforms.unwrap.add.headers"' pg-before.json
```

같은 폴더에서 Debezium 커넥터에 헤더를 더합니다.

```bash
jq '. + {"transforms.unwrap.add.headers": "lsn"}' pg-before.json > pg-after.json &&
curl -sf -X PUT -H 'Content-Type: application/json' --data @pg-after.json \
  "$CONNECT/connectors/articles-pg/config" > /dev/null
```

원본에서 글 하나를 고친 뒤 Kafka 설치 폴더에서 새 메시지의 헤더를 봅니다. 토픽 이름은 자기 것으로 바꿉니다. 출력은 Kafka 4.4.0 콘솔 컨슈머의 형식에 Debezium 공식 문서 예시의 LSN을 넣었습니다.

```console
$ bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 \
  --topic blog.public.articles --max-messages 1 \
  --formatter-property print.headers=true --formatter-property print.value=false |
  tr ',' '\n' | grep '^__lsn:'
__lsn:24023128
Processed a total of 1 messages
```

`bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group connect-articles-es`로 싱크 그룹의 모든 파티션에서 `LAG`가 0인지 봅니다. 0이면 남은 메시지에는 모두 헤더가 있습니다. 작업 폴더로 돌아가 싱크를 바꾸고 작업 상태를 봅니다.

```console
$ jq '. + {"external.version.header": "__lsn"}' es-before.json > es-after.json &&
  curl -sf -X PUT -H 'Content-Type: application/json' --data @es-after.json \
  "$CONNECT/connectors/articles-es/config" > /dev/null
$ curl -s "$CONNECT/connectors/articles-es/status" | jq -r '.tasks[].state'
RUNNING
```

글을 다시 고치고 앞의 `psql`과 `curl` 두 줄로 제목을 견줍니다. 이제는 같은 제목이 나오고, 문서의 `_version`은 그 변경의 LSN입니다.

되돌릴 때는 싱크를 `es-before.json`으로, 그다음 Debezium을 `pg-before.json`으로 같은 `PUT` 명령에 넣습니다. 다만 LSN 버전으로 저장된 문서는 그보다 작은 offset 버전을 모두 거절하므로, 되돌린 뒤에는 다시 색인해야 합니다.

이미 버려진 갱신은 Kafka에 다시 오지 않습니다. 파티션을 늘린 시각 뒤에 바뀐 행을 원본에서 다시 읽어 색인하고 같은 비교로 확인합니다. 옛 offset 버전이 새 LSN보다 큰 문서가 있다면 새 인덱스에 처음부터 다시 넣습니다.

실습 인덱스는 관리 서버에서 `curl -s -X DELETE "$ES/articles-lab"`로 지웁니다. 성공하면 `{"acknowledged":true}`가 나옵니다.
