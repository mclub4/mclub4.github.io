---
title: "Kafka 로그를 끝까지 읽었는데 왜 탈퇴한 회원이 남을까"
description: "Kafka가 삭제 표시를 지운 뒤에는 같은 로그를 처음부터 읽어도 어떤 명단에서 시작하느냐에 따라 결과가 달라집니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`compact` 정책에서 Kafka는 한 파티션 안에서 같은 키의 옛 값을 정리하고, 보관 기한이 지난 삭제 표시도 지울 수 있습니다."
  - "삭제 표시를 놓치면 남은 로그를 처음부터 다시 읽어도 기존 명단에 탈퇴한 회원이 남을 수 있습니다."
  - "`compact`만 쓰는 토픽에서 빈 명단을 채울 때는 로그를 처음부터 끝까지 읽는 시간이 `delete.retention.ms`보다 짧아야 합니다."
tags: [Kafka, 로그 압축, compaction, tombstone, delete.retention.ms, 오프셋]
needs: [kafka]
next: [kafka-commit-gap, tx-outbox]
sources:
  - { t: "Apache Kafka 4.4, 로그 정리와 오프셋, 삭제 표시", u: "https://kafka.apache.org/44/design/design/#log-compaction" }
  - { t: "Apache Kafka 4.4, 토픽별 정리 정책과 삭제 표시 보관 시간", u: "https://kafka.apache.org/44/configuration/topic-configs/" }
  - { t: "Kafka 4.4.0 소스, 옛 값과 삭제 표시를 정리하는 순서", u: "https://github.com/apache/kafka/blob/4.4.0/storage/src/main/java/org/apache/kafka/storage/internals/log/LogCleaner.java#L47-L77" }
  - { t: "Kafka 4.4.0 소스, 삭제 표시의 보관 기한 계산", u: "https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/common/record/internal/MemoryRecords.java#L167-L181" }
  - { t: "Kafka 4.4.0 소스, 토픽 설정 조회 결과 형식", u: "https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/ConfigCommand.java#L582-L602" }
---

매장에서 쓰는 회원 명단을 갱신하는 프로그램이 한동안 꺼져 있었습니다. 그사이 회원 B가 탈퇴했습니다. 프로그램을 다시 켜서 Kafka에 쌓인 변경 내역을 끝까지 읽었습니다. 그런데 매장에서 B를 검색하면 아직도 우수 회원으로 나옵니다.

## 회원이 탈퇴하면 어떤 기록을 보낼까

회원 서비스는 누군가 가입하거나 등급이 바뀔 때마다 Kafka에 메시지를 보냅니다. 메시지에서 누구의 기록인지 구별하는 항목을 키라고 합니다. 여기서는 회원 ID가 키이고 등급이 값입니다. 매장 프로그램은 키로 회원을 찾아 등급을 바꿉니다. 처음 보는 키라면 명단에 한 줄을 추가합니다.

B가 일반 회원에서 우수 회원이 됐다가 탈퇴했습니다. 회원 서비스는 같은 키 `B`로 값을 `일반`, `우수`, `null` 순서로 보냅니다. 마지막 메시지처럼 키는 있고 값이 없는 기록을 **삭제 표시(tombstone)**라고 합니다. 매장 프로그램은 이 표시를 읽으면 명단에서 B를 지웁니다.

빈 문자열 `""`이나 영문 네 글자 `"null"`을 보내면 Kafka는 둘 다 값이 있다고 봅니다. 어느 쪽도 삭제 표시로 쓰지 못합니다.

## Kafka가 옛 값을 골라서 지웁니다

먼저 회원 기록을 모아 둔 토픽의 설정을 봅니다. 내 PC에서 Kafka 4.4가 `localhost:9092`로 실행 중이라고 가정합니다. 인증 없이 설정을 조회할 수 있는 토픽 `members`가 있습니다. 다른 토픽을 확인할 때는 `members`를 그 이름으로 바꿉니다.

내 PC의 Kafka 설치 폴더에서 `--all` 옵션을 붙여 기본값까지 조회합니다. 아래 예에서는 [Kafka 소스의 출력 형식](https://github.com/apache/kafka/blob/4.4.0/tools/src/main/java/org/apache/kafka/tools/ConfigCommand.java#L582-L602)에 맞춰 `awk`로 두 설정의 이름과 값만 뽑습니다.

```console
$ bin/kafka-configs.sh --bootstrap-server localhost:9092 \
  --entity-type topics --entity-name members --describe --all |
  awk '$1 ~ /^(cleanup\.policy|delete\.retention\.ms)=/ {print $1}'
cleanup.policy=compact
delete.retention.ms=86400000
```

첫 줄의 `compact`는 같은 키에 새 값이 생기면 옛 값을 지워도 된다는 뜻입니다. 이 작업을 로그 압축(log compaction)이라고 합니다. 여기서 지운 옛 값은 다시 읽을 수 없습니다.

> [!WARNING]
> 아래 예는 처음부터 `cleanup.policy=compact`만 쓴 토픽입니다. 기본 정책인 `delete`도 함께 쓰면 시간이나 용량 제한에 따라 오래된 로그 파일을 통째로 지웁니다. 그 파일에만 등급이 적힌 회원은 탈퇴하지 않았어도 명단에서 빠질 수 있습니다.

Kafka는 같은 키라도 파티션이 다르면 서로 비교하지 않습니다. 그래서 한 회원의 가입부터 탈퇴까지 같은 파티션에 보냅니다. 그 안에서는 [메시지의 위치 번호인 오프셋](/posts/kafka/)이 클수록 뒤에 쓴 기록입니다.

새 파티션의 첫 다섯 건을 보겠습니다. A가 먼저 가입하고 B가 가입해 등급을 바꾼 뒤 탈퇴합니다. 그다음 C가 가입합니다. 첫 기록을 0번으로 놓고 한 건씩 세면 C의 가입은 4번입니다.

```bits
title: 한 파티션에서 B의 기록이 사라지는 순서
desc: "숫자는 오프셋입니다. 이 토픽은 compact만 쓰고, B는 탈퇴한 뒤 다시 가입하지 않습니다."
rows:
  - label: 정리 전
    cells: [0, 1, 2, 3, 4]
    groups:
      - { n: 1, t: A 일반, tone: blue }
      - { n: 1, t: B 일반 }
      - { n: 1, t: B 우수 }
      - { n: 1, t: "B null", tone: orange }
      - { n: 1, t: C 일반, tone: blue }
  - label: 3번까지 정리한 뒤
    cells: [0, "-", "-", 3, 4]
    groups:
      - { n: 1, t: A 일반, tone: blue }
      - { n: 2, t: 옛 값 삭제 }
      - { n: 1, t: "B null", tone: orange }
      - { n: 1, t: C 일반, tone: blue }
  - label: 삭제 표시의 보관 기한이 지나고 다시 정리한 뒤
    cells: [0, "-", "-", "-", 4]
    groups:
      - { n: 1, t: A 일반, tone: blue }
      - { n: 3, t: B의 기록 없음 }
      - { n: 1, t: C 일반, tone: blue }
foot: "가로줄(-)은 그 번호로 읽을 메시지가 없다는 뜻입니다."
```

Kafka는 로그를 세그먼트라는 파일 단위로 나눠 씁니다. 지금 쓰고 있는 세그먼트는 정리에서 뺍니다. 그래서 3번을 쓴 직후에는 B의 등급 두 개와 삭제 표시가 함께 보일 수 있습니다.

Kafka에서 로그 파일을 정리하는 프로그램을 로그 클리너라고 합니다. 그림에서는 4번부터 새 파일에 쓰고 클리너가 3번까지 든 파일을 정리합니다. 클리너는 먼저 키마다 마지막 오프셋을 찾습니다. A는 0번, B는 3번입니다. 파일을 다시 쓸 때 B의 1번과 2번은 건너뜁니다. 더 오래된 0번은 A의 마지막 값이라 남깁니다.

## 3번부터 읽었는데 4번이 옵니다

매장 프로그램은 2번까지 읽고 B를 우수 회원으로 저장한 뒤 멈췄습니다. 다시 켰을 때 그림의 가운데 줄처럼 3번이 남아 있다면 B를 지울 수 있습니다. 문제는 맨 아래 줄처럼 3번까지 사라졌을 때입니다.

Kafka는 중간에 메시지를 지워도 남은 메시지의 번호를 바꾸지 않습니다. 3번부터 달라고 하면 빈자리를 건너뛰고 4번을 줍니다. 1번이나 2번부터 읽어도 마찬가지입니다.

4번을 읽은 프로그램은 C를 명단에 넣습니다. 비어 있는 세 번호만 보고는 누구의 어떤 기록이 사라졌는지 알 수 없습니다. **B를 지우라는 메시지를 한 번도 못 본 채 로그 끝에 도착한 겁니다.**

## 24시간은 언제부터 셀까

클리너가 3번을 처음 처리한 때부터 셉니다. 앞서 조회한 설정의 둘째 줄 `delete.retention.ms`가 삭제 표시를 보관하는 시간입니다. 기본값은 86,400,000밀리초입니다. 1,000으로 나누면 86,400초이고, 한 시간은 3,600초이므로 24시간입니다.

클리너는 첫 정리 시각에 `delete.retention.ms`를 더해 보관 기한을 구합니다. [Kafka 3.1.0부터](https://issues.apache.org/jira/browse/KAFKA-4545) [현재 형식(v2)의 메시지 묶음](https://kafka.apache.org/44/implementation/message-format/)에 이 기한을 적어 둡니다.

```timeline
title: B가 다시 가입하지 않고 보관 시간이 기본값일 때
events:
  - at: 탈퇴
    t: 3번 기록
    d: B의 삭제 표시를 로그에 씁니다
  - at: 첫 정리
    t: 보관 시작
    d: B의 옛 값을 빼고 3번을 남깁니다
    tone: blue
  - at: 첫 정리 24시간 뒤
    t: 보관 기한 도달
    d: 3번을 지울 수 있습니다
    tone: orange
  - at: 기한 이후
    t: 해당 구간 재정리
    d: 3번을 빼고 파일을 다시 씁니다
foot: "compact 정책에서 클리너가 3번을 처음 처리한 때를 첫 정리로 표시했습니다."
```

보관 기한이 지나도 클리너가 그 구간을 다시 정리할 때까지 3번은 남습니다. 새 기록이 뜸해서 다음 정리가 늦어지면 삭제 표시도 그만큼 오래 남습니다. 클리너는 지금 쓰는 로그 파일(세그먼트)을 정리하지 않습니다. 이 파일은 [`segment.ms`](https://kafka.apache.org/44/configuration/topic-configs/)(기본 7일)가 지나야 닫힙니다. 정리되지 않은 기록이 `min.cleanable.dirty.ratio`(기본 0.5)만큼 쌓여야 정리를 시작합니다.

## 빈 명단에서 시작해도 삭제 표시를 놓칠 수 있습니다

이번에는 새 매장에서 빈 명단으로 시작합니다. 프로그램이 0번부터 2번까지 읽어 A와 B를 넣은 직후에 멈췄습니다. 그사이 클리너가 3번까지 정리하면 프로그램이 방금 읽은 B의 옛 등급은 로그에서 사라집니다. 그래도 명단에는 B가 있습니다.

이때 프로그램을 다시 켜면 3번을 읽고 B를 지웁니다. 보관 기한이 지나 클리너가 3번까지 지운 뒤에 켜면 4번으로 건너뜁니다. 빈 명단에서 시작한 새 매장에도 B가 우수 회원으로 남습니다.

그래서 [Kafka 설계 문서](https://kafka.apache.org/44/design/design/#what-guarantees-does-log-compaction-provide)는 **로그 처음부터 끝까지 읽는 시간**이 `delete.retention.ms`보다 짧아야 한다고 설명합니다. 기본값이라면 도중에 멈춘 시간까지 합쳐 24시간 미만입니다. 이 시간을 넘겼다면 끝까지 읽었다는 이유만으로 명단이 맞다고 볼 수 없습니다.

## 새 명단을 따로 만듭니다

처음 장면의 매장으로 돌아갑니다. 이 매장의 명단에는 A와 B가 있습니다. 로그는 정리가 끝나 0번과 4번만 남았습니다. 앞 절의 새 매장은 2번까지 읽고 멈췄다가 이어 읽었지만, 이번에는 0번부터 끊지 않고 읽습니다. 기존 명단에 반영하면 A의 등급을 다시 쓰고 C를 추가합니다. 아무리 빨리 읽어도 B는 그대로입니다.

이번에는 빈 명단에도 같은 기록을 반영하고 두 결과를 비교합니다. 아래 코드는 Kafka에 접속하지 않고 첫 그림의 마지막 줄을 입력으로 씁니다. `replay`는 등급을 명단에 적고, 삭제 표시(`None`)를 만나면 해당 회원을 뺍니다. 두 번째 호출의 `{}`가 빈 명단입니다.

Python 3가 설치된 내 PC의 Bash에서 실행합니다. 아래는 [Python의 `print` 출력 형식](https://docs.python.org/ko/3/library/functions.html#print)에 맞춰 회원 ID를 정렬해 표시한 예입니다.

```console
$ python3 - <<'PY'
def replay(members, records):
    for key, grade in records:
        if grade is None:
            members.pop(key, None)
        else:
            members[key] = grade
    print(*sorted(members))

remaining = [("A", "일반"), ("C", "일반")]
replay({"A": "일반", "B": "우수"}, remaining)
replay({}, remaining)
PY
A B C
A C
```

첫 줄에는 B가 있고 둘째 줄에는 없습니다. 0번과 4번 중에는 B를 명단에 넣는 기록이 없습니다. 그래서 빈 명단에서 시작하면 B를 따로 지울 필요도 없습니다.

실제로 복원할 때는 기존 명단을 보관하고 새 명단을 따로 만듭니다. 각 파티션을 처음부터 끝까지 읽는 데 걸린 시간이 `delete.retention.ms`보다 짧은지 봅니다. 그다음 같은 시점의 회원 서비스 기록과 새 명단을 ID별로 대조합니다. 이 예에서는 B가 빠지고 A와 C가 둘 다 일반 회원으로 남았는지 확인한 뒤 매장에서 새 명단을 씁니다.
