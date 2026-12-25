---
title: "부하 시험의 p99는 왜 실제보다 좋게 나올까"
description: "서버가 2초 멈춘 1분짜리 부하 시험에서 닫힌 모델은 p99 10ms, 열린 모델은 1,410ms를 남기는 이유를 계산합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "응답을 받아야 다음 요청을 보내는 닫힌 모델은 서버가 멈춘 동안 요청을 거의 보내지 않아 느린 표본을 적게 남깁니다. 이 측정 오류를 coordinated omission이라고 합니다."
  - "응답이 10ms인 서버가 초당 1,000건을 받다 2초 멈추면, 이 글의 계산에서 닫힌 모델의 p99는 10ms이고 정해진 시각에 보내는 열린 모델은 1,410ms입니다."
  - "k6에서는 constant-arrival-rate 실행기로 시험하고, 가상 사용자가 모자라 버린 반복(dropped_iterations)이 0인지 확인합니다."
tags: [부하 시험, coordinated omission, p99, k6, wrk2, HdrHistogram]
needs: [p99, littles-law]
next: [utilization-latency, histogram-quantile-error]
sources:
  - { t: "k6 v2.4 문서, Open and closed models", u: "https://grafana.com/docs/k6/v2.4.x/using-k6/scenarios/concepts/open-vs-closed/" }
  - { t: "k6 v2.4 문서, Arrival-rate VU allocation", u: "https://grafana.com/docs/k6/v2.4.x/using-k6/scenarios/concepts/arrival-rate-vu-allocation/" }
  - { t: "k6 v2.4.0 소스, constant-arrival-rate가 반복을 버리는 곳", u: "https://github.com/grafana/k6/blob/v2.4.0/lib/executor/constant_arrival_rate.go#L325-L357" }
  - { t: "wrk2 README, 지연 측정 방식", u: "https://github.com/giltene/wrk2/blob/44a94c17d8e6a0bac8559b53da76848e430cb7a7/README.md" }
  - { t: "HdrHistogram 2.2.2 소스, recordValueWithExpectedInterval", u: "https://github.com/HdrHistogram/HdrHistogram/blob/HdrHistogram-2.2.2/src/main/java/org/HdrHistogram/AbstractHistogram.java#L482-L603" }
---

새 주문 API를 내놓기 전에 가상 사용자 10명으로 1분 동안 부하 시험을 했습니다. 보고서의 p99는 10ms입니다. 그런데 같은 시각 서버 로그에는 2초 동안 아무 응답도 하지 않은 구간이 찍혀 있습니다. 그 2초 동안 들어온 사용자는 길게 기다렸을 텐데 p99에는 흔적이 없습니다.

## 부하 도구도 서버를 따라 멈춥니다

부하 시험 도구가 흉내 내는 사용자 한 명을 가상 사용자(VU)라고 합니다. 가상 사용자가 응답을 받은 뒤에야 다음 요청을 보내는 방식을 **닫힌 모델**이라고 합니다. 응답과 상관없이 정해진 시각마다 요청을 보내면 **열린 모델**입니다.

k6 공식 문서에 두 모델을 견주는 예제가 있습니다. 둘 다 응답에 6초가 걸리는 시험용 주소로 1분 동안 요청합니다. 닫힌 쪽은 `constant-vus` 실행기로 가상 사용자 1명을 돌리고, 열린 쪽은 `constant-arrival-rate` 실행기로 1초에 한 번씩 반복을 시작합니다. 아래는 문서에 나온 두 출력입니다.

```text
running (1m01.5s), 0/1 VUs, 10 complete and 0 interrupted iterations
running (1m09.3s), 000/011 VUs, 60 complete and 0 interrupted iterations
```

닫힌 쪽은 10번, 열린 쪽은 60번 요청했습니다. [리틀의 법칙](/posts/littles-law/)으로 보면 닫힌 모델의 처리량은 `동시 요청 수 ÷ 응답 시간`입니다. 1명이 6초씩 기다리니 초당 1/6건, 1분에 10건입니다. 서버가 느려질수록 도구가 보내는 요청도 줄어듭니다.

k6 문서는 부하 시험 문헌에서 이 문제를 coordinated omission이라고 부른다고 소개합니다. 서버가 느린 구간에 도구가 요청을 덜 보내서, 느린 표본이 결과에서 빠진다는 뜻입니다.

## 2초 멈춤이 남기는 표본을 세어 봅니다

처음 장면을 숫자로 옮깁니다. 서버는 평소 10ms 만에 응답하고, 1분 시험 중 한 번 2초 동안 멈춥니다. 멈춤이 풀리면 쌓인 요청을 한꺼번에 처리한다고 놓습니다.

닫힌 모델에서는 가상 사용자 10명이 10ms마다 요청하니 초당 1,000건입니다. 멀쩡한 58초 동안 10ms 표본이 58,000개 쌓입니다. 멈춘 2초 동안은 10명이 보낸 요청 10건이 갇혔다가 2,000~2,010ms 만에 끝납니다. 계산에서는 10건 모두 2,010ms로 놓습니다.

열린 모델에서는 1ms마다 한 건씩 보냅니다. 멈춘 2초 동안 2,000건을 보내고, 멈춘 지 `u`ms 뒤에 보낸 요청은 `2,010 - u`ms를 기다립니다.

```bars
title: 서버가 멈춘 2초 동안 보낸 요청
rows:
  - { t: 닫힌 모델, v: 10, label: 10건, tone: red }
  - { t: 열린 모델, v: 2000, label: "2,000건", tone: green }
```

p99는 [작은 쪽부터 세어 99%에 처음 닿는 값](/posts/p99/)으로 구합니다. 파이썬 3가 설치된 내 PC에서 빈 작업 폴더를 만들고 계산 스크립트를 저장합니다. `corrected` 목록은 마지막 절에서 설명합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > omission.py <<'EOF'
def p99(ms):
    ms = sorted(ms)
    rank = (99 * len(ms) + 99) // 100  # 99%를 올림한 순위
    return ms[rank - 1]

normal = [10] * 58_000                             # 멀쩡한 58초
closed = normal + [2_010] * 10                     # 10명이 한 건씩 갇힘
open_model = normal + [2_010 - u for u in range(2_000)]  # 1ms마다 보냄
corrected = normal + [v for _ in range(10) for v in range(2_010, 9, -10)]

for name, ms in [("closed", closed), ("open", open_model), ("corrected", corrected)]:
    print(name, len(ms), p99(ms), max(ms))
EOF
```

같은 폴더에서 실행합니다. 출력은 파이썬 공식 문서의 `print()` 형식에 맞춰 계산한 결과입니다. 열은 차례로 표본 수, p99, 최댓값(ms)입니다.

```console
$ python3 omission.py
closed 58010 10 2010
open 60000 1410 2010
corrected 60010 1410 2010
```

최댓값은 둘 다 2,010ms입니다. 닫힌 모델은 느린 표본이 58,010개 중 10개(0.017%)뿐이라 p99가 10ms입니다. 열린 모델은 느린 표본이 2,000개입니다. 그중 1,410ms보다 느린 표본이 600개, 곧 전체의 1%라서 p99가 1,410ms입니다.

## k6에서는 실행기가 모델을 정합니다

`constant-vus`는 닫힌 모델, `constant-arrival-rate`와 `ramping-arrival-rate`는 열린 모델입니다. 열린 모델에서도 반복 하나를 가상 사용자 하나가 맡습니다. 빈 가상 사용자가 없으면 k6는 그 반복을 [시작하지 않고 버립니다](https://github.com/grafana/k6/blob/v2.4.0/lib/executor/constant_arrival_rate.go#L325-L357). 버린 반복은 `dropped_iterations`에 1씩 쌓이고 지연 표본은 남지 않습니다.

멈춤이 끝날 무렵에는 멈춘 동안 보낸 2,000건과 직전에 보낸 10건이 모두 응답을 기다립니다. 그래서 가상 사용자가 약 2,010명 필요합니다. 문서는 시험 중에 가상 사용자를 늘리면 부하 도구가 무거워져 결과가 흔들릴 수 있다며 미리 만들어 두라고 권합니다.

> [!WARNING]
> 아래 스크립트는 초당 1,000건을 보냅니다. 운영 서버가 아닌 시험 환경 주소로만 실행합니다.

부하를 보낼 시험용 PC의 같은 작업 폴더에 아래 내용을 `open.js`로 저장합니다. `__ENV.BASE_URL`은 실행할 때 `-e`로 넘기는 값입니다.

```js
import http from 'k6/http';

export const options = {
  scenarios: {
    open: {
      executor: 'constant-arrival-rate',
      rate: 1000,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 2500,
    },
  },
  thresholds: {
    dropped_iterations: ['count<1'],
  },
  summaryTrendStats: ['med', 'p(99)', 'max'],
};

export default function () {
  http.get(`${__ENV.BASE_URL}/orders`);
}
```

반복 끝에 `sleep()`을 넣지 않습니다. 시작 간격은 `rate`와 `timeUnit`이 정합니다. 같은 PC에서 k6 v2.4를 실행하고 종료 코드를 봅니다.

```bash
k6 run -e BASE_URL=http://192.0.2.10:8080 open.js
echo "exit=$?"
```

요약의 `http_req_duration`에서 `p(99)`를 읽습니다. 반복을 하나라도 버렸다면 thresholds가 실패해 k6는 [종료 코드 99](https://github.com/grafana/k6/blob/v2.4.0/errext/exitcodes/codes.go#L17-L18)로 끝납니다. 2,500명을 다 쓰면 `Insufficient VUs, reached 2500 active VUs and cannot initialize more` 경고도 한 번 남깁니다. 이때는 `preAllocatedVUs`를 늘려 다시 시험합니다. `exit=0`이면 반복을 하나도 버리지 않고 thresholds도 통과했다는 뜻입니다.

## wrk2와 HdrHistogram은 빠진 표본을 살립니다

wrk2는 연결 수(`-c`)를 고정하고 초당 요청 수(`-R`)를 맞춥니다. 연결이 응답을 기다리느라 다음 요청이 늦게 나가도 지연은 [원래 보냈어야 할 시각부터](https://github.com/giltene/wrk2/blob/44a94c17d8e6a0bac8559b53da76848e430cb7a7/README.md) 잽니다. README의 예에서는 아파치를 1.4초 멈추자 wrk2의 p99가 보정하지 않은 값의 200배로 나왔습니다.

HdrHistogram의 `recordValueWithExpectedInterval(값, 간격)`은 값을 기록하면서 빠졌을 표본을 함께 채웁니다. 값이 예상 간격보다 크면 간격만큼씩 줄인 값을 간격 이상까지 채워 넣습니다. 가상 사용자마다 10ms 간격이면 2,010ms 하나에 2,000, 1,990, …, 10ms가 붙습니다. 위 출력의 `corrected`가 이 방식이고 p99는 열린 모델과 같은 1,410ms입니다.

이 계산은 멈춤이 풀리면 쌓인 요청을 한꺼번에 처리한다고 놓았습니다. 실제 서버는 2,000건을 차례로 처리하느라 멈춤 뒤에도 한동안 [더 느립니다](/posts/utilization-latency/). 반대로 사용자가 정해진 수만큼만 있고 응답을 기다린 뒤 다음 요청을 보낸다면 닫힌 모델이 실제와 맞습니다. 예를 들어 작업자 10개가 차례로 호출하는 배치 작업이 그렇습니다.

확인이 끝나면 작업 폴더를 지웁니다.

```bash
cd ~ && rm -r -- "$work"
```
