---
title: "상태 검사를 통과한 새 서버는 왜 처음에만 느릴까"
description: "상품 조회를 두 서버에 반씩 보낼 때와 새 서버의 몫을 조금씩 늘릴 때를 비교합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "상태 검사를 통과한 새 서버도 캐시와 DB 연결 풀이 비어 있으면 처음 몇 건은 응답이 늦을 수 있습니다."
  - "기존 서버에 여유가 있다면 slow start로 새 서버가 받는 요청 비율을 조금씩 늘려 캐시를 채울 시간을 줍니다."
  - "새 서버들만 있는 그룹에 요청을 한꺼번에 넘기면 그룹 안에서 비율을 조절해도 새 서버들이 전부 처리해야 합니다."
tags: [slow start, 로드밸런서, ALB, Envoy, 캐시, 연결 풀]
needs: [l4-l7, deploy-strategies]
next: [alb-drain, lb-requests]
sources:
  - { t: "AWS, ALB의 요청 분배 방식과 slow start 적용 조건", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html" }
  - { t: "AWS CLI, 대상 그룹 속성 조회와 출력 예시", u: "https://docs.aws.amazon.com/cli/latest/reference/elbv2/describe-target-group-attributes.html" }
  - { t: "Amazon Builders’ Library, 새 서버의 메모리 캐시가 비어 있을 때", u: "https://aws.amazon.com/builders-library/caching-challenges-and-strategies/" }
  - { t: "Envoy, slow start의 가중치 계산과 한계", u: "https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/load_balancing/slow_start" }
  - { t: "Envoy 1.25.0 변경 내역, 상태 검사와 slow start 시작 시점", u: "https://www.envoyproxy.io/docs/envoy/latest/version_history/v1.25/v1.25.0" }
---

쇼핑몰에서 상품 설명을 보여 주는 서버를 한 대 늘렸습니다. 두 대 모두 상태 검사를 통과했는데 가끔 상품 페이지가 늦게 뜹니다. 접속 기록을 보니 새 서버가 요청을 받기 시작한 직후에만 응답이 늦습니다. 잠시 뒤에는 두 서버가 비슷한 속도로 답합니다. 이 글의 slow start는 TCP의 혼잡 제어가 아니라 새 서버에 요청을 천천히 늘려 주는 로드밸런서 기능입니다.

## 같은 상품을 보여 주는데 한쪽만 늦습니다

기존 서버를 A, 새 서버를 B라고 부르겠습니다. 두 서버는 한 번 읽은 상품 설명을 각자 메모리에 저장해 둡니다. 다음에 같은 상품을 찾을 때 바로 꺼내 쓰려고 마련한 공간이 캐시입니다.

두 사람이 같은 인기 상품을 클릭합니다. 요청을 나눠 주는 [로드밸런서](/posts/l4-l7/)가 첫 요청은 A로, 다음 요청은 B로 보냅니다. A에는 이미 이 상품의 설명이 있습니다. B는 데이터베이스(DB)에서 처음 읽어 와야 합니다.

```seq
title: 같은 상품을 A와 B에 한 번씩 요청할 때
actors: [로드밸런서, 기존 서버 A, 새 서버 B, DB]
msgs:
  - { from: 로드밸런서, to: 기존 서버 A, t: 상품 조회 }
  - { from: 기존 서버 A, to: 로드밸런서, t: 캐시에서 읽어 응답, tone: green }
  - { from: 로드밸런서, to: 새 서버 B, t: 같은 상품 조회 }
  - { from: 새 서버 B, to: DB, t: 연결 맺기, tone: orange }
  - { from: 새 서버 B, to: DB, t: 상품 조회 }
  - { from: DB, to: 새 서버 B, t: 상품 설명, dash: true }
  - { note: 캐시에 저장, at: 새 서버 B, tone: blue }
  - { from: 새 서버 B, to: 로드밸런서, t: 응답, tone: green }
foot: B는 처음 조회할 때 DB 연결을 엽니다. 두 서버는 캐시를 공유하지 않습니다.
```

B는 첫 조회를 끝내고도 DB 연결을 열어 둡니다. 이렇게 다시 쓸 연결을 모아 두는 곳을 연결 풀이라고 합니다. 다음에 캐시에 없는 상품을 조회할 때 이 연결이 비어 있으면 새로 연결을 맺을 필요가 없습니다.

이 앱은 상태 검사에 답할 때 상품을 조회하지 않습니다. 첫 상품 요청이 오기 전에는 검사를 몇 번 더 해도 캐시와 연결 풀이 비어 있습니다. 이때 요청을 반씩 보내면 B에서는 여러 요청이 한꺼번에 DB 연결과 조회를 기다릴 수 있습니다.

A에 여유가 있다면 처음에는 A에 더 많이 보내고 B에는 조금만 보냅니다. B는 그 요청을 처리하면서 캐시를 채우고 DB 연결도 확보합니다. 그동안 **B의 몫을 조금씩 늘리는 기능**이 로드밸런서의 slow start입니다.

## 처음부터 반씩 보내는지 확인합니다

쇼핑몰은 AWS의 Application Load Balancer(ALB)를 씁니다. ALB가 요청을 나눠 보낼 서버 묶음을 대상 그룹이라고 합니다. 여기서는 서버를 차례로 고르는 라운드 로빈을 쓰고, 사용자를 한 서버에 고정하지 않습니다.

새 서버를 추가하기 전으로 돌아가 봅니다. 내 PC에서 EC2 콘솔을 열고 `Target Groups`에서 A 한 대만 있는 시험용 그룹을 고릅니다. 대상 유형은 인스턴스나 IP 주소여야 합니다. A가 [ALB의 상태 검사를 통과해](/posts/alb-ready/) `healthy`로 표시되는지 봅니다.

AWS CLI도 콘솔과 같은 계정과 리전을 쓰도록 설정합니다. 대상 그룹 속성을 조회하고 바꿀 권한이 필요합니다. 콘솔에서 그룹의 식별자(ARN)를 복사합니다.

내 PC의 Bash에서 첫 줄의 따옴표 안을 복사한 값으로 바꿔 실행합니다. 출력은 AWS CLI 공식 예시에서 `--query`로 slow start 시간만 고른 값입니다.

```console
$ tg='시험용 대상 그룹의 ARN'
$ aws elbv2 describe-target-group-attributes --target-group-arn "$tg" \
    --query "Attributes[?Key=='slow_start.duration_seconds'].Value" --output text
0
```

기본값인 `0`초는 slow start가 꺼져 있다는 뜻입니다. 이대로 B를 추가하면 B가 정상 판정을 받자마자 A와 B가 번갈아 요청을 받습니다.

## B를 등록하기 전에 시간을 정합니다

ALB에서 slow start를 켤 때 이미 정상인 서버는 적용 대상에서 빠집니다. 그래서 B를 등록하기 전에 켭니다. 라운드 로빈을 쓸 때만 켤 수 있고, 시간은 30초부터 900초까지 정합니다.

B가 평소 속도를 내기까지 1분이 걸렸다면 60초로 시험해 봅니다. 내 PC의 EC2 콘솔에서 앞서 고른 그룹의 `Attributes` 탭을 열고 `Edit`을 누릅니다. `Slow start duration`에 `60`을 넣고 `Save changes`로 저장합니다. CLI로는 `aws elbv2 modify-target-group-attributes --target-group-arn "$tg" --attributes Key=slow_start.duration_seconds,Value=60`이 같은 일을 합니다. 되돌릴 때는 `Value=0`을 넣습니다.

내 PC의 같은 Bash에서 다시 조회합니다. 출력은 AWS CLI 문서의 형식에 설정값 60초를 넣은 예시입니다.

```console
$ aws elbv2 describe-target-group-attributes --target-group-arn "$tg" \
    --query "Attributes[?Key=='slow_start.duration_seconds'].Value" --output text
60
```

`60`은 설정이 바뀌었다는 뜻입니다. 새로 등록한 B에 이 설정이 적용되려면 **slow start 중이 아닌 정상 서버가 한 대 이상** 필요합니다. 여기서는 A가 그 조건을 채웁니다. B가 정상으로 바뀌면 ALB는 60초에 걸쳐 B의 몫을 절반까지 늘립니다.

응답이 빨라졌는지는 [ALB 접속 로그](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-access-logs.html)를 켜 둔 시험 환경에서 확인합니다. 설정 전후에 같은 상품을 같은 순서와 빈도로 조회합니다. 두 번 다 B의 캐시와 연결 풀이 빈 상태에서 시작합니다.

상품 조회에 성공한 기록에서 `target:port`에 적힌 주소와 포트로 A와 B를 구별합니다. `target_processing_time`은 ALB가 요청을 보낸 뒤 서버가 응답 헤더를 보내기 시작할 때까지 걸린 시간입니다. 단위는 초입니다.

처음에 B가 받은 요청이 줄었는지, 두 서버를 합쳐도 느린 조회가 줄었는지 봅니다. 두 대가 반씩 받을 때는 B도 A만큼 빨리 답하는지 확인합니다.

> [!WARNING]
> slow start 시간은 상품을 몇 건이나 조회했는지와 상관없이 흐릅니다. 한가할 때는 60초가 지나도 캐시가 거의 비어 있을 수 있습니다.

## 가중치가 절반이면 요청도 절반일까

이번에는 두 서버 앞에 로드밸런서인 Envoy를 둡니다. Envoy의 라운드 로빈에서는 각 서버를 얼마나 자주 고를지 숫자로 정할 수 있습니다. 이 숫자가 가중치입니다. 두 서버의 가중치가 10씩이면 B의 몫은 `10 ÷ (10 + 10) = 1/2`입니다.

두 서버는 같은 지역에 있고 우선순위도 같습니다. [라운드 로빈 설정](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/extensions/load_balancing_policies/round_robin/v3/round_robin.proto)의 `slow_start_config`에서 slow start 기간(`slow_start_window`)을 60초로 설정합니다. A는 slow start가 이미 끝났고 B는 이제 막 시작합니다.

[기본 설정](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/extensions/load_balancing_policies/common/v3/common.proto)에서는 가중치의 최솟값이 원래 값의 10%입니다. 따라서 B의 초기 가중치는 `10 × 10% = 1`입니다. 이때 10%는 **B의 가중치에 곱한 비율**입니다. 요청 중 B의 몫은 `1 ÷ (10 + 1) = 1/11`입니다.

가중치가 오르는 속도를 정하는 `aggression`은 기본값 1을 씁니다. 이때는 최저 가중치를 넘어서면 지난 시간에 비례해 가중치가 커집니다. 30초 뒤 B의 가중치는 `10 × 30 ÷ 60 = 5`입니다. A는 여전히 10이므로 B의 몫은 `5 ÷ (10 + 5) = 1/3`입니다.

```bars
title: Envoy가 새 서버 B에 보낼 요청 비율
desc: 같은 지역, 같은 우선순위의 두 서버에 라운드 로빈으로 나눕니다. A의 가중치는 10으로 고정하고 B에만 60초간 slow start를 적용합니다.
rows:
  - { t: 시작할 때, v: 9.1, label: "1/11 (약 9.1%)", tone: orange }
  - { t: 30초 뒤, v: 33.3, label: "5/15 (약 33.3%)", tone: blue }
  - { t: 60초 뒤, v: 50, label: "10/20 (50%)", tone: green }
foot: B의 원래 가중치는 10, 최저 비율은 10%, `aggression`은 1입니다. 각 시점의 가중치로 계산한 몫입니다.
```

Envoy가 직접 상태 검사를 하지 않으면 B가 서버 목록에 들어올 때부터 60초를 셉니다. 직접 검사할 때는 Envoy 1.25.0부터 첫 정상 판정이 기준입니다. 비정상으로 바뀌었다가 다시 정상 판정을 받으면 그때부터 새로 잽니다.

## 두 대가 다 새 서버라면

이번에는 A와 B가 동시에 같은 가중치로 시작합니다. Envoy가 둘 다 10에서 1로 낮춰도 B의 몫은 `1 ÷ (1 + 1) = 1/2`입니다. ALB에서는 빈 대상 그룹에 slow start를 켜고 두 대를 한 번에 등록하면 둘 다 slow start에 들어가지 않습니다.

[블루그린 배포](/posts/deploy-strategies/)로 새 그룹에 요청을 한꺼번에 넘기면 A와 B가 처음부터 절반씩 맡습니다. 두 대의 부담을 함께 줄이려면 기존 그룹에도 요청을 보내야 합니다. ALB에서는 [두 대상 그룹의 가중치](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/rule-action-types.html)를 따로 정할 수 있습니다.

기존 그룹과 새 그룹의 가중치를 3과 1로 두면 새 그룹의 몫은 `1 ÷ (3 + 1) = 1/4`입니다. A와 B가 반씩 나눠 받으면 한 대에 전체 요청의 `1/4 ÷ 2 = 1/8`씩입니다. 접속 로그에서 두 대가 각각 그 정도를 받는지 봅니다. 상품 조회가 늦어지지 않는지 확인한 뒤 새 그룹의 몫을 늘립니다.
