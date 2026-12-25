---
title: "처리량이 10% 줄었는데 왜 밀린 일은 세 배 늦게 끝날까"
description: "밀린 로그를 따라잡는 시간은 밀린 양을 처리량과 유입량의 차이로 나눈 값입니다. 여유가 줄면 회복 시간이 얼마나 늘어나는지 계산합니다."
category: sre
level: 2
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "유입량이 처리량보다 적어진 뒤 밀린 일을 따라잡는 시간은 밀린 양 ÷ (처리량 − 유입량)입니다."
  - "초당 12만 건이 5분 동안 들어온 뒤 8만 건으로 줄 때, 처리량이 10만에서 9만으로 10% 줄면 밀린 양은 1.5배, 줄어드는 속도는 절반이 되어 회복 시간이 5분에서 15분이 됩니다."
  - "밀림은 건수보다 가장 오래 기다린 메시지의 나이로 재고, 한 노드에 같은 파이프라인의 파드가 몰리지 않게 나눕니다."
tags: [밀린 메시지, 큐 지연, 처리량, consumer lag, ApproximateAgeOfOldestMessage, 토폴로지 분산]
needs: [littles-law, utilization-latency, spread-pods]
next: [kafka-poll, overload-shed]
sources:
  - { t: "토스증권, 데이터 플랫폼 쿠버네티스의 Capacity Engineering", u: "https://toss.tech/article/data-platform-kubernetes" }
  - { t: "Amazon Builders' Library, Avoiding insurmountable queue backlogs", u: "https://builder.aws.com/content/3EuRcgkTP1MI0c7zM8W6HL3WIqA/avoiding-insurmountable-queue-backlogs" }
  - { t: "Amazon SQS, CloudWatch 지표 ApproximateAgeOfOldestMessage", u: "https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-available-cloudwatch-metrics.html" }
  - { t: "Kafka 4.4, 컨슈머 그룹의 위치와 LAG 확인", u: "https://kafka.apache.org/44/operations/basic-kafka-operations/" }
  - { t: "쿠버네티스 v1.38, 파드 토폴로지 분산 제약 조건", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/" }
---

오전 9시에 주식 시장이 열리자 서비스가 남기는 로그가 평소보다 많이 들어옵니다. 9시 1분에 로그 화면을 열었는데 9시 정각의 오류 로그가 아직 보이지 않습니다. 로그를 모아 저장하는 파이프라인이 밀려 있기 때문입니다. 평소에는 9시 10분이면 따라잡는데, 처리량이 10% 줄어든 날에는 9시 20분이 되어서야 따라잡습니다.

이 글의 숫자는 토스증권 데이터 플랫폼 팀이 공개한 글의 예를 따랐습니다.

## 밀린 양은 들어온 양과 처리한 양의 차이입니다

이 파이프라인은 초당 최대 10만 건을 처리합니다. 평소에는 초당 8만 건이 들어옵니다. 9시부터 5분 동안은 초당 12만 건이 들어오다가 다시 8만 건으로 줄어듭니다. 9시 전에 밀린 로그는 없다고 가정합니다.

9시부터 5분 동안 매초 2만 건이 처리되지 못하고 쌓입니다. 9시 5분에는 `2만 × 300초 = 600만` 건이 밀려 있습니다.

600만 건을 초당 10만 건씩 처리하면 1분이면 끝날 것 같습니다. 그런데 그 1분 동안에도 초당 8만 건이 새로 들어옵니다. 밀린 양이 실제로 줄어드는 속도는 처리량에서 유입량을 뺀 초당 2만 건입니다.

> [!KEY]
> 회복 시간 = 밀린 양 ÷ (처리량 − 유입량). 괄호 안이 0 이하이면 밀린 양은 줄지 않습니다.

Python 3가 있는 내 PC에서 처리량이 10만, 9만, 8만일 때를 차례로 계산합니다. 출력은 아래 식의 값을 Python의 `print` 형식에 맞춰 적었습니다.

```console
$ python3 - <<'EOF'
peak, normal, sec = 120000, 80000, 300
for cap in (100000, 90000, 80000):
    backlog = (peak - cap) * sec
    spare = cap - normal
    print(cap, backlog, backlog / spare / 60 if spare > 0 else "줄지 않음")
EOF
100000 6000000 5.0
90000 9000000 15.0
80000 12000000 줄지 않음
```

마지막 열이 9시 5분부터 다 따라잡을 때까지 걸리는 시간(분)입니다. 처리량이 10만이면 9시 10분, 9만이면 9시 20분에 밀린 로그가 0건이 됩니다. 8만이면 1,200만 건이 그대로 남습니다.

```spans
title: 오전 9시부터 밀린 로그가 0건이 될 때까지
axis: { from: 0, to: 25, step: 5, unit: 분 }
rows:
  - t: 처리량 10만
    bars:
      - { from: 0, to: 5, t: 600만까지 쌓임, tone: orange }
      - { from: 5, to: 10, t: 초당 2만씩 줄어듦, tone: green }
  - t: 처리량 9만
    bars:
      - { from: 0, to: 5, t: 900만까지 쌓임, tone: orange }
      - { from: 5, to: 20, t: 초당 1만씩 줄어듦, tone: green }
  - t: 처리량 8만
    bars:
      - { from: 0, to: 5, t: 1,200만까지 쌓임, tone: orange }
      - { from: 5, to: 25, t: 줄지 않음, tone: red }
foot: 세 경우 모두 유입량은 9시부터 5분 동안 초당 12만 건, 그 뒤로는 초당 8만 건입니다.
```

## 여유가 절반이 되면 회복은 두 배 걸립니다

처리량에서 유입량을 뺀 값을 여기서는 여유라고 부릅니다. 처리량이 10만에서 9만으로 10% 줄면 여유는 2만에서 1만으로 절반이 됩니다. 같은 5분 동안 밀린 양도 600만에서 900만으로 1.5배가 됩니다. 분자는 1.5배, 분모는 절반이 되니 회복 시간은 `1.5 × 2 = 3`배입니다.

처리량이 8만까지 떨어지면 여유가 0이라 밀린 양이 줄지 않습니다. [이용률과 대기 시간](/posts/utilization-latency/)에서 이용률이 100%에 다가갈 때 대기 시간이 길어지던 것과 같은 방향입니다.

Amazon Builders' Library의 [큐 밀림 글](https://builder.aws.com/content/3EuRcgkTP1MI0c7zM8W6HL3WIqA/avoiding-insurmountable-queue-backlogs)도 같은 계산을 보여 줍니다. 한 시간 동안 메시지를 처리하지 못한 시스템은 복구 뒤 한 시간 동안 두 배의 처리 용량이 필요하다고 합니다. 유입량을 `λ`로 쓰면 밀린 양은 `λ × 1시간`이고, 처리량이 `2λ`이면 여유가 `λ`이니 회복 시간은 1시간입니다.

## 밀림은 건수보다 나이로 잽니다

600만 건이 많은지는 처리량을 알아야 압니다. 사용자가 느끼는 것은 로그가 몇 초 늦게 보이는지입니다. 먼저 들어온 것부터 처리하는 큐에서는 방금 들어온 메시지가 앞에 밀린 건수를 처리량으로 나눈 시간만큼 기다립니다.

9시 5분에 들어온 로그는 처리량이 10만이면 `600만 ÷ 10만 = 60`초 뒤에 처리됩니다. 9만이면 `900만 ÷ 9만 = 100`초 뒤입니다. 8만이면 `1,200만 ÷ 8만 = 150`초이고, 여유가 0이니 그 뒤에 들어온 로그도 계속 150초씩 늦습니다. [리틀의 법칙](/posts/littles-law/)의 `대기 시간 = 대기 건수 ÷ 처리율`과 같은 모양이지만, 먼저 들어온 것부터 일정한 속도로 처리한다고 가정한 계산입니다.

Builders' Library 글도 큐에 있는 메시지의 나이를 잰다고 합니다. Amazon SQS는 큐에서 가장 오래 처리되지 않은 메시지의 나이를 `ApproximateAgeOfOldestMessage` 지표로 초 단위로 냅니다. 표준 큐에서 세 번 이상 받고도 지우지 않은 메시지는 큐 뒤로 보내져 이 값에서 빠집니다. 같은 메시지가 계속 실패해도 이 지표만으로는 보이지 않습니다.

Kafka는 밀림을 건수로 보여 줍니다. Kafka 4.4가 설치된 관리 서버의 Kafka 폴더에서 컨슈머 그룹을 조회합니다. 아래는 [공식 문서](https://kafka.apache.org/44/operations/basic-kafka-operations/)의 출력에서 세 열만 고른 예입니다. 4.4의 도구는 문서의 예와 달리 맨 앞에 `GROUP` 열과 빈 줄을 찍습니다. 그래서 `awk`로 빈 줄을 건너뛰고 2·3·6번째 열을 고릅니다.

```console
$ bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
    --describe --group my-group | awk 'NF {print $2, $3, $6}'
TOPIC PARTITION LAG
my-topic 0 2
my-topic 1 1
my-topic 2 1
```

`LAG`은 파티션 끝의 오프셋과 컨슈머가 커밋한 오프셋의 차이, 곧 건수입니다. 시간으로 바꾸려면 파티션마다 이 값을 그 파티션의 초당 처리 건수로 나눕니다. 컨슈머 앱에서 처리하는 레코드의 [`timestamp()`](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/ConsumerRecord.html)와 지금 시각의 차이를 지표로 내면 더 직접 볼 수 있습니다. 이 값은 밀리초 단위입니다.

## 새 로그부터 처리하는 방법도 있습니다

장이 열린 직후 운영자가 보고 싶은 것은 지금 들어오는 로그입니다. Builders' Library 글은 실시간 시스템이 밀림을 겪으면 새 데이터부터 처리하길 원한다고 설명합니다.

메시지를 꺼낼 때 나이를 보고, 기준보다 오래된 메시지는 다른 큐로 옮기는 방법이 있습니다. 새 메시지를 받는 큐를 다 따라잡은 뒤에 옮겨 둔 큐를 처리합니다. 옮기는 일이 원래 처리보다 가벼우면 새 메시지를 더 빨리 처리할 수 있습니다.

나중에 전체를 다시 맞추는 작업이 따로 도는 시스템이라면 그 작업보다 먼저 들어온 메시지는 버려도 됩니다. 로그처럼 한 건도 다시 만들 수 없는 데이터는 옮기기만 하고 버리지 않습니다.

## 같은 파이프라인의 파드를 여러 노드에 나눕니다

원문에는 한 로그 파이프라인의 Kafka Connect 파드 20개가 모두 한 노드에 놓였던 기록이 있습니다. 노드의 5분 load average를 파드에 줄 수 있는 CPU 코어 수로 나눈 값이 120%를 넘었고, 다른 노드는 30%가 안 됐습니다. 워커 20개는 1코어씩, 모두 20코어를 요청했는데 9시 8분에는 직전 5분 평균으로 75.7코어를 썼습니다.

요청량(requests)은 스케줄러가 파드를 놓을 때 계산에 넣는 CPU입니다. 실제 사용량이 요청량보다 크게 튀는 파드가 한 노드에 모이면 그 노드의 CPU만 모자랍니다. 다른 노드에 CPU가 남아도 이 파드들은 쓰지 못합니다. 원문은 두 그래프만으로 그날 노드 부하가 오른 원인을 단정하기 어렵다고 밝히고, 처리량이 9만으로 줄었다고 가정해 앞의 계산을 합니다.

[토폴로지 분산 규칙](/posts/spread-pods/)을 쓰면 노드마다 같은 파이프라인의 파드 수를 맞출 수 있습니다. 예시 Deployment는 `logs` 네임스페이스의 `log-connect`이고 파드 레이블은 `app=log-connect`입니다. 파드가 다시 만들어지므로 장 시간이 아닐 때 진행합니다.

`kubectl`로 클러스터에 연결한 내 PC에서 작업 폴더를 만들고, 지금 설정을 저장한 뒤 패치 파일을 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl -n logs get deployment log-connect -o yaml > before.yaml &&
cat > spread.yaml <<'EOF'
spec:
  template:
    spec:
      topologySpreadConstraints:
        - topologyKey: kubernetes.io/hostname
          maxSkew: 1
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels: {app: log-connect}
          matchLabelKeys: [pod-template-hash]
EOF
```

이 설정은 노드마다 파드 수를 세어 가장 많은 노드와 가장 적은 노드의 차이를 1까지 허용합니다. `ScheduleAnyway`는 이 조건을 점수로만 반영해서, 자리가 없으면 파드를 몰아서라도 띄웁니다. `matchLabelKeys`에 `pod-template-hash`를 넣으면 배포 중에 남아 있는 옛 판의 파드는 빼고 같은 판의 파드끼리 셉니다.

같은 폴더에서 패치를 적용하고, 배포가 끝나면 노드마다 파드 수를 셉니다. 노드 네 대에 고르게 나뉘었다면 `uniq -c` 형식으로 이렇게 보입니다.

```console
$ kubectl -n logs patch deployment log-connect --patch-file spread.yaml &&
  kubectl -n logs rollout status deployment/log-connect
...
$ kubectl -n logs get pods -l app=log-connect \
    -o custom-columns=NODE:.spec.nodeName --no-headers | sort | uniq -c
      5 node-01
      5 node-02
      5 node-03
      5 node-04
```

한 노드에 여전히 크게 몰려 있으면 노드 자원이 모자란지 먼저 봅니다. 되돌릴 때는 같은 폴더에서 `kubectl -n logs rollout undo deployment/log-connect`를 실행합니다. 이전 설정은 `before.yaml`에 남아 있고, 확인이 끝나면 `cd / && rm -r -- "$work"`로 폴더를 지웁니다.
