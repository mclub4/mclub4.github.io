---
title: "주문을 날짜별로 나눴는데 왜 한 곳만 바쁠까"
description: "DynamoDB에서 오늘 주문을 네 묶음으로 나누면 주문 한 건과 하루치를 읽을 때 각각 몇 번 요청해야 할까요?"
category: data
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "DynamoDB에서 파티션 키가 주문일이고 정렬 키가 계속 커지는 주문 번호라면 오늘 주문이 한 파티션에 몰릴 수 있습니다."
  - "1씩 늘어나는 주문 번호를 4로 나눈 나머지를 날짜 뒤에 붙이면 쓰기가 네 키로 나뉩니다."
  - "이렇게 나누면 주문일과 번호로 한 건을 찾을 때는 `GetItem` 한 번이면 되지만, 하루치를 읽을 때는 `Query`가 최소 네 번 필요합니다."
tags: [DynamoDB, 파티션 키, 쓰기 샤딩, 핫 파티션, GetItem, Query]
needs: []
next: [redis-slots]
sources:
  - { t: "DynamoDB 개발자 안내서, 파티션 키 설계와 쓰기 한도", u: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html" }
  - { t: "AWS 데이터베이스 블로그, 정렬 키가 계속 커질 때 파티션 분할의 한계", u: "https://aws.amazon.com/blogs/database/part-3-scaling-dynamodb-how-partitions-hot-keys-and-split-for-heat-impact-performance/" }
  - { t: "DynamoDB 개발자 안내서, 임의로 고른 접미사와 계산한 접미사", u: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-sharding.html" }
  - { t: "DynamoDB API, GetItem에 필요한 키", u: "https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_GetItem.html" }
  - { t: "DynamoDB API, Query의 조회 조건과 다음 페이지 읽기", u: "https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_Query.html" }
---

쇼핑몰에서 하루치 배송 목록을 뽑으려고 주문을 날짜별로 모아 뒀습니다. 지난 한 달 동안 하루 주문 건수는 비슷비슷했습니다. 그런데 할인 행사를 시작하자 데이터베이스 한쪽에만 주문이 몰려 일부 주문을 저장하지 못합니다.

## 지금 들어오는 주문은 날짜가 같습니다

이 쇼핑몰에서 쓰는 Amazon DynamoDB는 주문 테이블을 파티션이라는 단위로 나눠 저장합니다. 주문을 어느 파티션에 넣을지 정할 때 쓰는 값이 **파티션 키**입니다. 여기서는 주문일을 씁니다.

같은 날짜 안에서 주문을 구별하고 순서를 정하는 값이 정렬 키입니다. 주문이 들어오는 대로 1번부터 하나씩 늘어나는 숫자를 씁니다. 12월 24일의 일곱 번째 주문은 파티션 키가 `2026-12-24`, 정렬 키가 `7`입니다.

행사 첫 1초에 1번부터 1,600번까지 주문이 들어왔다고 해 봅니다. 주문마다 한 번씩 저장을 요청합니다. DynamoDB에 접속할 필요 없이 앱이 보낼 파티션 키만 한 줄씩 만들어 봅니다.

내 리눅스 PC의 Bash에서 `sort`로 같은 줄을 모으고 `uniq -c`로 줄 수를 셉니다. 아래는 [GNU uniq 매뉴얼](https://man7.org/linux/man-pages/man1/uniq.1.html)의 출력 형식을 따른 예입니다.

```console
$ for n in {1..1600}; do echo 2026-12-24; done | sort | uniq -c
   1600 2026-12-24
```

왼쪽의 1,600은 오른쪽 날짜가 나온 횟수입니다. 주문 번호 `n`은 매번 달라도 파티션 키는 하나뿐입니다. 어제 주문이 아무리 많았어도 오늘 새로 받는 주문에 어제 날짜를 쓸 일은 없습니다.

## 주문 번호로 반씩 나누면 어떨까

DynamoDB는 파티션 키가 같은 주문도 정렬 키를 기준으로 여러 파티션에 나눠 담을 수 있습니다. 처음 여덟 건을 저장한 시점에 주문 번호 4번을 경계로 나눴다고 가정해 봅니다.

```bits
title: 같은 날 주문을 4번과 5번 사이에서 나눈다면
desc: 칸 안의 숫자는 정렬 키인 주문 번호입니다. 새 주문마다 번호가 1씩 커집니다.
rows:
  - label: 8번까지 저장했을 때
    cells: [1, 2, 3, 4, 5, 6, 7, 8]
    groups:
      - { n: 4, t: 파티션 A }
      - { n: 4, t: 파티션 B, tone: blue }
  - label: 다음 네 건이 들어온 뒤
    cells: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    groups:
      - { n: 4, t: 파티션 A }
      - { n: 4, t: 파티션 B, tone: blue }
      - { n: 4, t: B에 추가, tone: orange }
```

경계를 4번에서 6번으로 옮겨도 9번부터 12번까지는 여전히 B로 갑니다. 정렬 키가 계속 커지면 어디서 나눠도 새 쓰기는 한쪽에만 몰립니다. 그래서 DynamoDB는 이런 경우에 [쓰기 부하를 줄이기 위한 분할](https://aws.amazon.com/blogs/database/part-3-scaling-dynamodb-how-partitions-hot-keys-and-split-for-heat-impact-performance/)을 하지 않습니다.

[파티션 하나의 쓰기 한도](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html)는 초당 쓰기 단위(write unit) 1,000개입니다. 쓰기 단위 하나는 1KB까지인 항목을 초당 한 번 쓰는 양입니다. 여기서는 주문 한 건이 [1,024바이트 이하](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html)이고 한 건씩 일반 쓰기 요청(`PutItem`)으로 저장합니다. 한 건에 1단위씩, 행사 첫 1초에만 `1,600 × 1 = 1,600`단위가 필요합니다. 테이블 전체에 여유가 있어도 한 파티션이 이 요청을 다 처리할 수 없습니다.

## 날짜 뒤에 숫자를 하나 붙입니다

한 키로 몰리던 쓰기를 여러 키로 나누는 방법을 **쓰기 샤딩**이라고 합니다. [AWS의 주문 예시](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-sharding.html)를 네 키로 줄여 봅니다. 앱에서 파티션 키인 날짜 뒤에 `.0`부터 `.3`까지 네 가지 접미사 중 하나를 붙입니다. 정렬 키에는 주문 번호를 그대로 씁니다.

첫 번째 방법은 주문마다 접미사를 임의로 하나 고르는 겁니다. 네 가지를 같은 확률로 뽑으면 주문 번호에 어떤 규칙이 있어도 영향을 받지 않습니다. 다만 나중에 7번 주문을 찾을 때 번호만 보고는 어떤 숫자를 붙였는지 모릅니다.

두 번째 방법은 주문 번호를 4로 나눈 나머지를 붙이는 겁니다. 1번부터 차례로 나머지가 1, 2, 3, 0으로 반복됩니다. 네 건마다 각 키에 한 건씩 들어가니 키마다 `1,600 ÷ 4 = 400`건입니다.

같은 PC의 Bash에서 `$((n % 4))`로 나머지를 붙이고 다시 셉니다. 아래는 [GNU uniq 매뉴얼](https://man7.org/linux/man-pages/man1/uniq.1.html)의 출력 형식을 따른 예입니다.

```console
$ for n in {1..1600}; do echo 2026-12-24.$((n % 4)); done | sort | uniq -c
    400 2026-12-24.0
    400 2026-12-24.1
    400 2026-12-24.2
    400 2026-12-24.3
```

이제 한 키에 들어가는 쓰기는 400건입니다. **키가 네 개여도 파티션이 네 개라는 뜻은 아닙니다.** 한 파티션이 세 키를 맡으면 `400 × 3 = 1,200`건이라 여전히 한도를 넘습니다.

그래서 접미사 개수는 가장 몰릴 때의 초당 쓰기 단위를 1,000으로 나눈 값보다 넉넉히 크게 잡습니다. 여기서는 `1,600 ÷ 1,000`을 올린 2가 최소이고, 여러 키가 한 파티션에 모일 수 있어 그보다 크게 4를 골랐습니다. [AWS 예시](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-sharding.html)는 1부터 200까지 씁니다. 접미사가 늘어나는 만큼 하루치를 읽는 `Query`도 늘어납니다.

실제로 쓰기 제한이 줄었는지 보려면 시험 환경에서 키를 바꾸기 전후로 같은 주문을 같은 속도로 보냅니다. AWS의 모니터링 서비스인 CloudWatch에서 주문 테이블의 [`WriteKeyRangeThroughputThrottleEvents`](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/metrics-dimensions.html)를 봅니다. 파티션 한도에 걸린 쓰기 횟수입니다. 두 시험 구간의 길이를 맞추고 합계(`Sum`)가 줄었는지 비교합니다.

> [!WARNING]
> 주문 번호가 4, 8, 12처럼 4씩 늘면 나머지가 전부 0입니다. 실제로 주문이 몰렸던 시간대의 번호로 키별 건수를 세어 보고 계산식을 고릅니다.

## 7번 주문을 찾는 데 몇 번 요청할까

고객이 주문일과 주문 번호를 알려 줬습니다. 주문 한 건을 읽는 `GetItem`에는 파티션 키와 정렬 키를 함께 보냅니다. 여기서는 저장한 주문을 모두 읽을 수 있는 상태에서 한 번에 한 키씩 조회합니다. 재시도는 세지 않습니다.

임의로 고른 접미사를 따로 기록하지 않았다면 `.0`부터 차례로 찾아봅니다. 정렬 키는 매번 `7`입니다. 첫 키에서 찾으면 한 번, 마지막 키에서 찾으면 네 번입니다. 주문이 없다고 확인할 때도 네 번이 필요합니다.

주문을 한 건씩 자주 찾는 쇼핑몰이라면 접미사를 계산하는 쪽이 편합니다. 7번은 `7 = 4 × 1 + 3`이므로 접미사가 `.3`입니다. **`2026-12-24.3`과 `7`을 보내면 한 번에 찾습니다.** 주문일을 모르면 접미사를 계산해도 날짜 부분을 채울 수 없습니다.

## 하루치를 읽으려면 네 키가 다 필요합니다

배송 목록에는 7번 주문 앞뒤로 6번과 8번도 들어갑니다. 나머지로 나눴다면 6번은 `.2`, 7번은 `.3`, 8번은 `.0`에 있습니다. `.3`만 읽으면 바로 옆 번호도 빠집니다.

`Query`는 한 번에 파티션 키 값 하나를 지정해 여러 주문을 읽습니다. 날짜로 시작하는 키를 한꺼번에 지정할 수는 없습니다. 접미사를 어느 방법으로 붙였든 앱이 네 키를 각각 조회한 뒤 결과를 합칩니다.

한 번에 받아 오는 결과를 한 페이지라고 합니다. `Query`는 한 번에 최대 1MiB까지 읽습니다. 응답의 `LastEvaluatedKey`에 값이 있으면 그 값을 다음 요청의 `ExclusiveStartKey`에 넣습니다. 이렇게 값이 더는 나오지 않을 때까지 같은 키를 이어 읽습니다.

시험 테이블 `orders-test`의 파티션 키 속성 이름이 `order_day`라고 해 봅니다. AWS CLI가 설정된 내 PC의 Bash에서 네 키를 차례로 읽어 키마다 파일로 저장합니다. [AWS CLI의 `query`](https://docs.aws.amazon.com/cli/latest/reference/dynamodb/query.html)는 페이지를 나눠 받는 명령이라 `LastEvaluatedKey`를 알아서 다음 요청에 넘깁니다.

```bash
work=$(mktemp -d) &&
for s in 0 1 2 3; do
  aws dynamodb query --table-name orders-test \
    --key-condition-expression 'order_day = :d' \
    --expression-attribute-values "{\":d\":{\"S\":\"2026-12-24.$s\"}}" \
    > "$work/orders-$s.json" || break
done
```

[문서의 출력 예](https://docs.aws.amazon.com/cli/latest/reference/dynamodb/query.html)처럼 파일마다 `Items`에 주문이, `Count`에 건수가 들어 있습니다. 앱은 네 파일의 `Items`를 합쳐 배송 목록을 만듭니다. 확인을 마치면 `rm -r -- "$work"`로 파일을 지웁니다.

키마다 한 페이지면 `Query`를 `1 + 1 + 1 + 1 = 4`번 보냅니다. `.3`만 두 페이지라면 그 키에만 한 번 더 요청합니다. 이때는 하루치 배송 목록을 완성하려면 `Query`가 `1 + 1 + 1 + 2 = 5`번 필요합니다.
