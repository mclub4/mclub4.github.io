---
title: "로그, 메트릭, 트레이스는 각각 무엇을 답할까"
description: "결제가 느려진 시각을 그래프에서 찾고, 요청 하나를 골라 어디서 왜 기다렸는지 확인합니다."
category: observability
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "메트릭은 느린 결제가 언제 얼마나 늘었는지 숫자로 보여 줍니다."
  - "트레이스는 요청 한 건을 처리할 때 각 작업에 얼마나 걸렸는지 보여 줍니다."
  - "로그에도 같은 `trace_id`를 남기면 그 요청을 처리할 때 무슨 일이 있었는지 찾아볼 수 있습니다."
tags: [로그, 메트릭, 트레이스, trace_id, 샘플링]
needs: []
next: [metric-types, json-logs, otel-basics, trace-context]
sources:
  - { t: "jq 1.8 매뉴얼", u: "https://jqlang.org/manual/v1.8/" }
  - { t: "GNU Coreutils, uniq(1)", u: "https://man7.org/linux/man-pages/man1/uniq.1.html" }
  - { t: "OpenTelemetry, Observability primer", u: "https://opentelemetry.io/docs/concepts/observability-primer/" }
  - { t: "OpenTelemetry, Context propagation", u: "https://opentelemetry.io/docs/concepts/context-propagation/" }
  - { t: "Prometheus, Metric and label naming", u: "https://prometheus.io/docs/practices/naming/" }
---

“결제 버튼을 누르면 한참 뒤에야 완료 화면이 떠요.” 오후 두 시쯤 이런 연락이 왔습니다. 결제 기록을 열어 보니 한 줄 한 줄 모두 성공입니다. 어디부터 봐야 할까요?

## 느린 결제가 얼마나 늘었을까

성공한 결제도 오래 걸릴 수 있습니다. 결제에 2초 이상 걸린 건수를 분마다 세어 봅니다. 매분 100건씩 결제가 끝났다고 가정합니다.

`jq`는 항목마다 이름과 값을 적은 JSON 형식의 자료를 읽고 쓰는 도구입니다. `minute`은 결제가 끝난 시각이고 `duration_ms`는 걸린 시간입니다. 단위가 밀리초(ms)라서 2초는 2 × 1,000 = 2,000ms입니다.

`jq`와 GNU Coreutils가 설치된 내 리눅스 PC에서 새 Bash 터미널을 엽니다. 빈 폴더를 만들고 결제 한 건을 한 줄씩 `payment.log`에 씁니다. `range(0; 100)`은 분마다 0부터 99까지 번호를 만듭니다. 번호가 `slow`보다 작으면 2초 이상 걸린 결제로 기록합니다. 14시 1분의 첫 결제에는 대기 기록도 넣습니다.

```bash
work=$(mktemp -d) && cd "$work" &&
jq -nc '
  ({"minute":"13:59","slow":1},
   {"minute":"14:00","slow":2},
   {"minute":"14:01","slow":30}) |
  range(0; 100) as $i |
  if .minute == "14:01" and $i == 0 then
    {minute, trace_id:"4bf92f3577b34da6a3ce929d0e0e4736",
     duration_ms:3000, msg:"주문 조회 중 DB 연결이 모두 사용 중이라 대기",
     wait_ms:2400}
  else
    {minute, duration_ms:(if $i < .slow then 2000 else 1000 end)}
  end
' > payment.log
```

내 PC의 같은 터미널에서 `jq`로 2,000ms 이상 걸린 결제의 시각만 뽑습니다. 따옴표 밖의 파이프(`|`)는 앞 명령의 출력을 다음 명령에 넘깁니다. `sort`로 정렬하면 같은 시각이 붙습니다. 아래는 jq 매뉴얼과 [sort 매뉴얼](https://man7.org/linux/man-pages/man1/sort.1.html)의 형식을 따른 예시입니다.

```console
$ jq -r 'select(.duration_ms >= 2000) | .minute' payment.log | sort
13:59
14:00
14:00
14:01
...
```

내 PC의 같은 터미널에서 앞 명령 끝에 `uniq -c`를 붙입니다. 같은 줄이 연달아 몇 번 나왔는지 셉니다. 아래는 GNU uniq 매뉴얼의 형식을 따른 예시입니다.

```console
$ jq -r 'select(.duration_ms >= 2000) | .minute' payment.log | sort | uniq -c
      1 13:59
      2 14:00
     30 14:01
```

왼쪽이 건수입니다. 14시 1분에 끝난 결제 100건 중 **30건**이 2초 이상 걸렸습니다. 1분 전에는 2건뿐이었습니다.

이렇게 시간에 따라 기록한 숫자를 **메트릭**이라고 합니다. 프로그램이 분마다 느린 결제 건수를 따로 기록하면 매번 파일을 다 읽을 필요가 없습니다.

이 메트릭을 그래프로 그리면 14시 1분에 선이 가파르게 올라갑니다. 결제 건수 자체가 들쭉날쭉하다면 전체 결제 중 느린 결제의 비율을 봅니다. 이 비율이 평소보다 높은 상태로 몇 분간 이어지면 알림을 받도록 해 둡니다.

## 결제에 걸린 3초를 어디서 썼을까

그래프에 찍힌 30이라는 숫자만 봐서는 어느 결제가 느렸는지 모릅니다. 이제 요청 하나가 어떤 작업을 거쳤고 각 작업에 얼마나 걸렸는지 봅니다. 이 기록이 **트레이스**입니다.

트레이스 검색 화면에서 14시 1분에 끝난 결제 중 2초 이상 걸린 요청을 찾습니다. 예제의 3초짜리 결제에 아래와 같은 트레이스가 남았다고 가정합니다. 주문 조회나 카드 승인처럼 시작과 끝이 있는 작업 한 구간을 스팬(span)이라고 합니다.

```spans
title: 결제 요청을 받은 뒤 흐른 시간
axis: { from: 0, to: 3000, step: 1000, unit: ms }
rows:
  - t: 결제 전체
    bars: [{ from: 0, to: 3000, t: "3,000ms", tone: ink }]
  - t: 주문 조회
    bars: [{ from: 100, to: 2600, t: "2,500ms", tone: orange }]
  - t: 카드 승인
    bars: [{ from: 2600, to: 2900, t: "300ms", tone: blue }]
```

맨 위 막대에 아래 두 작업이 모두 들어 있습니다. 세 막대의 시간을 더하면 같은 시간을 두 번 세게 됩니다. 카드 승인은 0.3초 만에 끝났습니다. 우선 2.5초가 걸린 주문 조회를 살펴봅니다.

## 주문을 읽는 데 왜 2.5초나 걸렸을까

로그는 프로그램이 그때 무슨 일을 했는지 글로 남긴 기록입니다. 14시 1분에 끝난 결제만 100건이니 시각만 보고 한 건을 고르기는 어렵습니다.

트레이스를 구별하는 값이 `trace_id`입니다. 로그에도 이 값을 남겼다면 트레이스 화면에서 복사해 검색할 수 있습니다. 내 PC의 같은 터미널에서는 예제에 넣은 값을 씁니다. 아래는 jq 매뉴얼의 형식을 따른 예시입니다.

```console
$ id=4bf92f3577b34da6a3ce929d0e0e4736
$ jq --arg id "$id" 'select(.trace_id == $id)' payment.log
{
  "minute": "14:01",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "duration_ms": 3000,
  "msg": "주문 조회 중 DB 연결이 모두 사용 중이라 대기",
  "wait_ms": 2400
}
```

주문을 읽으려면 주문 내역을 보관하는 데이터베이스(DB)에 연결해야 합니다. 이 프로그램은 연결을 여러 개 미리 열어 두고 돌려 씁니다. 마침 다른 요청들이 전부 쓰고 있어서 하나가 빌 때까지 **2.4초**를 기다렸습니다.

2.5초에서 대기 시간을 빼면 0.1초밖에 남지 않습니다. 이 한 건만으로 나머지 29건도 같은 이유로 느렸는지는 알 수 없습니다. 실제 서비스에서는 다른 느린 결제의 로그에도 같은 대기 기록이 있는지 확인합니다.

## 로그와 트레이스를 어떻게 이어 둘까

위 예시처럼 메시지와 대기 시간에 각각 이름을 붙여 기록하면 구조화된 로그라고 합니다. 문구가 바뀌어도 `wait_ms`가 큰 줄만 골라 볼 수 있습니다. 여기에 지금 처리 중인 요청의 `trace_id`도 따로 적습니다.

결제 서버가 주문 서버에 조회를 부탁할 때도 같은 `trace_id`를 넘깁니다. 두 서버가 이 값을 로그에 적고 로그를 한곳에 모으면 한 번의 검색으로 양쪽 기록을 찾을 수 있습니다.

트레이스 중 일부만 골라 저장하는 일을 [샘플링(sampling)](https://opentelemetry.io/docs/concepts/sampling/)이라고 합니다. 요청이 시작될 때 버린 트레이스는 나중에 느린 결제로 밝혀져도 찾을 수 없습니다. 전체 소요 시간으로 고르려면 요청이 끝날 때까지 스팬을 모아 둔 뒤 저장 여부를 정합니다. 이 방식은 [테일 샘플링 글](/posts/tail-sampling/)에서 다룹니다.

## 메트릭에도 ID를 붙이면 어떨까

Prometheus에서 결제 건수를 카드와 이체로 나눠 셀 때 붙이는 표시를 라벨이라고 합니다. 같은 메트릭도 라벨 조합마다 숫자를 시간순으로 따로 저장합니다. 이 한 묶음이 시계열입니다.

```compare
title: 1만 명이 카드와 이체를 각각 한 번씩 썼다면
desc: 결제 건수만 세고 다른 라벨 값은 같다고 가정합니다.
panels:
  - t: 결제 수단만
    tone: green
    list:
      - 카드 1만 건
      - 이체 1만 건
    note: 시계열 2개
  - t: 사용자 ID도 추가
    tone: orange
    list:
      - 첫 사용자 카드 1건, 이체 1건
      - 둘째 사용자 카드 1건, 이체 1건
      - 나머지 9,998명도 각각 2개
    note: 시계열 2만 개
```

> [!WARNING]
> 사용자 ID나 `trace_id`는 메트릭 라벨에서 뺍니다. 요청마다 값이 다르면 매번 새 시계열이 생겨 저장 공간이 더 듭니다. 자세한 내용은 [카디널리티 글](/posts/cardinality/)에 있습니다.
