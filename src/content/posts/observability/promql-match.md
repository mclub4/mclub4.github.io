---
title: "두 그래프는 나오는데 나누면 왜 사라질까"
description: "HTTP 500 응답 비율을 구하면서 PromQL이 나눗셈에 쓸 두 값을 어떤 라벨로 짝짓는지 확인합니다."
category: observability
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PromQL은 기본적으로 메트릭 이름을 빼고 라벨 이름과 값이 모두 같은 줄끼리 나누므로 짝이 없는 줄은 결과에서 빠집니다."
  - "메서드마다 양쪽에 한 줄씩 있고 분자에만 `code` 라벨이 더 있다면 `ignoring(code)`로 짝을 찾습니다."
  - "메서드마다 분자가 여러 줄이고 분모가 한 줄이면 `on(method) group_left`로 각 분자를 같은 분모로 나눕니다."
tags: [Prometheus, PromQL, 벡터 매칭, ignoring, group_left, promtool]
needs: [prometheus-rate]
next: [histogram-quantile-error, rule-tests]
sources:
  - { t: "Prometheus 연산자 문서, 벡터 매칭과 HTTP 오류 비율 예제", u: "https://prometheus.io/docs/prometheus/3.17/querying/operators/#vector-matching" }
  - { t: "Prometheus 3.17.0 소스, 짝을 찾는 기준과 중복 오류", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/promql/engine.go#L4137-L4235" }
  - { t: "Prometheus 공식 문서, promtool로 PromQL 식 검사하기", u: "https://prometheus.io/docs/prometheus/3.17/configuration/unit_testing_rules/" }
  - { t: "Prometheus 3.17.0 소스, promtool의 결과 비교와 출력", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/unittest.go#L63-L76" }
  - { t: "Prometheus 3.17.0 공식 이미지의 promtool 경로", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/Dockerfile" }
---

웹 서비스에 GET 요청이 초당 600건 들어옵니다. 그중 초당 24건은 서버 오류로 끝납니다. 두 그래프는 잘 보이는데 오류 건수를 전체 요청 수로 나누자 선이 사라집니다. 4%가 나와야 할 자리가 비었습니다.

## 24 옆에는 있고 600 옆에는 없는 것

프로메테우스 조회 화면을 표로 바꾸고 그래프가 빈 시각을 하나 고릅니다. 시각을 그대로 두고 나눗셈 기호(`/`) 왼쪽과 오른쪽을 따로 조회합니다. 아래는 프로메테우스 공식 문서에서 500 응답과 전체 GET 요청을 고른 두 줄입니다.

```text
method_code:http_errors:rate5m{method="get", code="500"}  24
method:http_requests:rate5m{method="get"}                600
```

두 줄 모두 [최근 5분간의 초당 평균](/posts/prometheus-rate/)을 미리 구해 뒀습니다. 중괄호 앞의 긴 문자열은 측정 항목을 가리키는 메트릭 이름입니다. 중괄호 안의 `method="get"`처럼 이름과 값을 한 쌍으로 적은 게 라벨입니다.

POST 요청까지 표에 넣고 상태 코드 열을 봅니다.

| 나눗셈에 쓸 값 | 메서드(`method`) | 상태 코드(`code`) | 초당 건수 |
| --- | --- | --- | ---: |
| 분자, 500 응답 | `get` | `500` | 24 |
| 분모, 전체 요청 | `get` | 없음 | 600 |
| 분자, 500 응답 | `post` | `500` | 6 |
| 분모, 전체 요청 | `post` | 없음 | 120 |

프로메테우스의 조회 언어를 PromQL이라고 합니다. 처음에 그래프가 비었을 때 조회 화면에 넣은 식입니다.

```promql
method_code:http_errors:rate5m{code="500"} / method:http_requests:rate5m
```

한 시각에 조회한 시계열의 값들을 모아 놓은 게 벡터입니다. PromQL은 두 벡터를 나눌 때 왼쪽 한 줄마다 오른쪽에서 짝을 찾습니다. 이 과정을 **벡터 매칭**이라고 합니다.

기본적으로 메트릭 이름을 제외한 라벨 이름과 값이 다 같아야 짝이 됩니다. `{code="500"}`으로 500 응답만 골라도 그 줄에 `code` 라벨은 그대로 남습니다. 오른쪽에는 이 라벨이 없어서 GET도 POST도 짝을 찾지 못합니다. 짝이 없는 줄은 계산에서 빠지니 그래프에 찍을 점도 없습니다.

## 짝을 찾을 때만 상태 코드를 뺍니다

프로메테우스 조회 화면에서 `/` 뒤에 `ignoring(code)`를 넣습니다.

```promql
method_code:http_errors:rate5m{code="500"} / ignoring(code) method:http_requests:rate5m
```

이제 양쪽에서 `method`가 같은 줄끼리 만납니다. 공식 문서에 나온 조회 결과입니다.

```text
{method="get"}  0.04
{method="post"} 0.05
```

GET은 24를 600으로 나눈 4%, POST는 6을 120으로 나눈 5%입니다. 이 예에서 `code`를 빼면 비교할 라벨은 `method`뿐입니다. 그래서 같은 조회 화면에 이렇게 써도 결과가 같습니다.

```promql
method_code:http_errors:rate5m{code="500"} / on(method) method:http_requests:rate5m
```

`ignoring`에는 비교에서 뺄 라벨을 적고 `on`에는 비교할 라벨만 적습니다.

> [!WARNING]
> 두 서비스가 모두 GET 요청을 받아 양쪽에 `service` 라벨을 더 붙였다고 해 봅니다. `ignoring(code)`는 서비스 이름도 비교합니다. `on(method)`로는 두 서비스의 GET 요청을 구별할 수 없습니다. 서비스와 메서드별로 양쪽에 한 줄씩 있다면 `on(service, method)`로 짝을 짓습니다.

## 오류 두 줄에 분모는 한 줄입니다

다시 서비스 하나만 봅니다. 이번에는 500과 404의 비율을 따로 구합니다. 프로메테우스 조회 화면에서 분자의 `{code="500"}`을 지우면 GET 오류가 두 줄로 늘어납니다. 공식 예제에서 404 응답은 GET이 초당 30건, POST가 초당 21건입니다.

```map
title: GET 요청에서 상태 코드별 비율을 구할 때
desc: "왼쪽은 코드별 오류, 오른쪽은 GET 요청 전체입니다. 단위는 초당 건수입니다."
size: [9, 4.6]
nodes:
  - { id: e500, x: 0, y: 0, w: 2.8, h: 1.8, t: "500 응답", d: "24건", tone: blue }
  - { id: e404, x: 0, y: 2.8, w: 2.8, h: 1.8, t: "404 응답", d: "30건", tone: blue }
  - { id: get, x: 6, y: 1.3, w: 3, h: 2, t: GET 전체, d: "600건", tone: green }
edges:
  - { from: e500, to: get, t: "4%", tone: blue }
  - { from: e404, to: get, t: "5%", tone: blue }
foot: "on(method) group_left로 GET 두 줄을 오른쪽 한 줄에 짝지었습니다."
```

`on(method)`만 쓰면 PromQL은 한 줄에 한 줄씩 짝을 지으려 합니다. GET 두 줄이 같은 분모를 쓰려 하면 오류가 납니다. 이때 여러 줄인 쪽이 왼쪽이라고 알려 주는 말이 `group_left`입니다.

프로메테우스 조회 화면에서 다음 식으로 바꿉니다.

```promql
method_code:http_errors:rate5m / on(method) group_left method:http_requests:rate5m
```

조회 결과와 비교하려고 내 PC의 터미널에서 비율을 직접 계산합니다. GET과 POST 순으로 각각 500 응답과 404 응답의 비율을 구합니다.

```console
$ awk 'BEGIN {print 24/600, 30/600, 6/120, 21/120}'
0.04 0.05 0.05 0.175
```

가운데 두 값은 똑같이 5%입니다. 하나는 GET의 404 응답이고 다른 하나는 POST의 500 응답입니다. `group_left`를 쓴 식의 결과에는 왼쪽의 `method`와 `code`가 모두 남아 어느 쪽인지 알 수 있습니다.

## 분모까지 두 줄이면 어느 값으로 나눌까

짝을 찾을 때 `method`까지 빼면 GET 오류 24건을 600으로 나눌지 120으로 나눌지 알 수 없습니다. `group_left`를 쓸 때는 **짝을 짓는 라벨 조합마다 오른쪽에 한 줄만** 있어야 합니다.

프로메테우스의 검사 도구 `promtool`로 세 식을 시험해 봅니다. 공식 예제에서 GET과 POST에 해당하는 여섯 줄만 골라 `input_series`에 넣습니다. `expr`에는 검사할 식을, `exp_samples`에는 예상 결과를 적습니다.

첫째 식은 그래프가 비었던 식이므로 빈 목록(`[]`)을 기대합니다. 둘째 식은 `ignoring(code)`로 고쳤으니 결과가 두 줄이어야 합니다. 셋째 식에서는 일부러 `on()`의 괄호를 비워 라벨을 하나도 비교하지 않습니다.

Docker를 쓸 수 있는 리눅스 PC의 Bash에서 빈 폴더를 만들고 검사 파일을 저장합니다.

```bash
work=$(mktemp -d /tmp/promql-match.XXXXXXXX) && cd "$work" &&
cat > match.yml <<'EOF'
tests:
  - input_series:
      - series: 'method_code:http_errors:rate5m{method="get",code="500"}'
        values: '24'
      - series: 'method_code:http_errors:rate5m{method="get",code="404"}'
        values: '30'
      - series: 'method_code:http_errors:rate5m{method="post",code="500"}'
        values: '6'
      - series: 'method_code:http_errors:rate5m{method="post",code="404"}'
        values: '21'
      - series: 'method:http_requests:rate5m{method="get"}'
        values: '600'
      - series: 'method:http_requests:rate5m{method="post"}'
        values: '120'
    promql_expr_test:
      - expr: >-
          method_code:http_errors:rate5m{code="500"}
          / method:http_requests:rate5m
        eval_time: 0m
        exp_samples: []
      - expr: >-
          method_code:http_errors:rate5m{code="500"}
          / ignoring(code) method:http_requests:rate5m
        eval_time: 0m
        exp_samples:
          - { labels: '{method="get"}', value: 0.04 }
          - { labels: '{method="post"}', value: 0.05 }
      - expr: >-
          method_code:http_errors:rate5m
          / on() group_left
          method:http_requests:rate5m
        eval_time: 0m
        exp_samples:
          - { labels: '{method="get",code="500"}', value: 0.04 }
          - { labels: '{method="get",code="404"}', value: 0.05 }
          - { labels: '{method="post",code="500"}', value: 0.05 }
          - { labels: '{method="post",code="404"}', value: 0.175 }
EOF
```

같은 작업 폴더의 Bash에서 다음 함수를 만듭니다. 컨테이너 안의 `promtool`이 검사 파일을 읽을 수 있도록 파일 하나만 읽기 전용으로 연결합니다.

```bash
check_ratio() {
  docker run --rm --user "$(id -u):$(id -g)" \
    -v "$PWD/match.yml:/match.yml:ro" --entrypoint /bin/promtool \
    prom/prometheus:v3.17.0 test rules /match.yml
}
```

같은 Bash에서 검사를 실행합니다. 아래는 공식 문서와 프로메테우스 3.17.0 소스에 나온 형식에 맞춰 오류 메시지를 줄인 예입니다. promtool은 파일마다 `Processing test file:` 줄을 먼저 찍습니다.

```console
$ check_ratio
Processing test file: /match.yml
  FAILED:
...many-to-many matching not allowed: matching labels must be unique on one side
```

첫째 식은 예상대로 짝이 없어서 검사를 통과합니다. 셋째 식은 짝이 너무 많아 계산 자체가 실패합니다.

같은 PC에서 `match.yml`을 열고 셋째 식의 `on()`을 `on(method)`로 고칩니다. 같은 작업 폴더의 Bash에서 다시 검사합니다. 아래는 공식 문서의 검사 방법과 3.17.0 소스에 따른 성공 출력 형식입니다.

```console
$ check_ratio
Processing test file: /match.yml
  SUCCESS
```

`SUCCESS`가 뜨면 셋째 식의 결과도 네 줄 모두 라벨과 값이 예상과 같다는 뜻입니다. GET의 두 줄은 600으로, POST의 두 줄은 120으로 나눈 결과입니다.
