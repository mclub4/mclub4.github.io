---
title: "배포 뒤 Prometheus 메모리가 두 배로 늘었다면"
description: "요청 경로를 라벨에 넣으면 시계열이 얼마나 늘어나는지 직접 세고, 배포 전후를 비교해 원인을 찾습니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "요청 수가 같아도 경로에 사용자 ID가 들어가면 Prometheus가 따로 기억할 시계열이 늘어납니다."
  - "배포 전후에 시계열이 늘어난 메트릭을 찾고, 앱에서 사용자별 경로를 /users/:id로 묶어 셉니다."
tags: [Prometheus, 카디널리티, 시계열, 라벨, PromQL, promtool]
needs: [metric-types]
next: [gorilla-tsdb]
sources:
  - { t: "Prometheus 계측 지침과 라벨 비용", u: "https://prometheus.io/docs/practices/instrumentation/" }
  - { t: "Prometheus HTTP API의 TSDB 통계", u: "https://prometheus.io/docs/prometheus/latest/querying/api/#tsdb-stats" }
  - { t: "PromQL 집계 연산자", u: "https://prometheus.io/docs/prometheus/latest/querying/operators/" }
  - { t: "promtool의 TSDB 블록 분석 코드", u: "https://github.com/prometheus/prometheus/blob/main/cmd/promtool/tsdb.go" }
  - { t: "Prometheus 수집 설정과 라벨 삭제", u: "https://prometheus.io/docs/prometheus/latest/configuration/configuration/#metric_relabel_configs" }
---

앱을 배포한 뒤 Prometheus의 메모리 사용량이 두 배로 늘었다고 해 봅니다. 초당 요청 수는 어제와 비슷합니다. 달라진 점은 오류가 잦은 페이지를 찾으려고 요청 건수를 경로별로 나눠 세기 시작했다는 겁니다. 어디서 메모리를 더 쓰게 됐을까요?

## 요청 네 건을 몇 줄로 기록할까

사용자 정보를 조회한 요청 네 건을 파일에 적습니다. 왼쪽은 URL 경로, 오른쪽은 HTTP 상태 코드입니다. 같은 줄끼리 모아 맨 앞에 건수를 붙여 봅니다.

```console
$ printf '%s\n' '/users/7 200' '/users/8 200' '/users/7 200' '/users/9 404' > requests
$ sort requests | uniq -c
      2 /users/7 200
      1 /users/8 200
      1 /users/9 404
```

`/users/7`을 두 번 조회했지만 두 번 다 성공해서 한 줄에 들어갔습니다. `/users/8`도 성공했는데 경로가 달라서 한 줄을 더 씁니다.

앱 한 대에서 요청 건수를 `http_requests_total`로 기록합니다. 여기에 경로(`path`)와 상태 코드(`code`)를 라벨로 붙입니다. 다른 라벨이 같다면 위 세 줄이 각각 [시계열](/posts/logs-metrics-traces/) 하나입니다. 이 메트릭의 서로 다른 라벨 조합 수, 즉 카디널리티는 3입니다.

경로는 3가지, 상태 코드는 2가지입니다. 둘을 곱하면 6인데 왜 시계열은 3개뿐일까요?

```tree
title: 경로와 상태 코드로 만들 수 있는 여섯 조합
root:
  t: 사용자 조회
  children:
    - t: /users/7
      children:
        - { t: "200", tone: blue }
        - { t: "404" }
    - t: /users/8
      children:
        - { t: "200", tone: blue }
        - { t: "404" }
    - t: /users/9
      children:
        - { t: "200" }
        - { t: "404", tone: blue }
foot: 맨 아래 여섯 칸 중 파일에 있는 조합만 파란색으로 표시했습니다.
```

라벨마다 값이 몇 가지인지 세서 곱하면 **가능한 조합의 최댓값**이 나옵니다. Prometheus는 그중 앱이 내보낸 조합만 저장합니다. 이제 `/users/7`에서 처음으로 404가 나오면 시계열이 하나 더 생깁니다.

Prometheus는 최근 값을 메모리에 보관하고, 라벨로 시계열을 찾을 수 있게 색인도 만듭니다. 같은 경로에서 같은 상태 코드가 반복되면 기존 시계열의 건수만 올라갑니다. 처음 보는 경로가 들어올 때마다 새 시계열을 관리할 메모리가 더 듭니다.

## 배포 뒤 어떤 메트릭이 늘었을까

Prometheus 화면에서 TSDB Status를 엽니다. TSDB는 시계열을 저장하는 데이터베이스입니다. 그중 새로 들어오는 값을 기록하는 부분을 Head라고 합니다.

먼저 Head에서 시계열 수가 많은 메트릭을 찾습니다. 그다음 서로 다른 값이 많은 라벨을 봅니다. 두 목록에서 각각 `http_requests_total`과 `path`가 눈에 띈다고 해 봅니다. 그런데 라벨 목록은 모든 메트릭을 합쳐서 만듭니다. 다른 메트릭에 붙은 `path` 때문에 순위가 높을 수도 있습니다.

Prometheus의 쿼리 언어인 PromQL로 두 항목을 함께 확인합니다. 조회 화면에서 다음 식을 표로 보고, 조회 시각을 배포 직전과 직후로 바꿔 봅니다.

```promql
count(count by (path) (http_requests_total{path!=""}))
```

안쪽 `count`가 경로마다 한 줄씩 만들고 바깥쪽 `count`가 그 줄을 셉니다. 같은 경로에 200과 404가 모두 있어도 한 번만 셉니다. 배포 전에 경로 라벨이 없었다면 결과가 비어 있습니다.

배포 전에 이미 시계열이 많았던 메트릭도 있습니다. 어느 메트릭부터 볼지 모르겠다면 아래 식으로 두 시점의 순위를 비교합니다.

```promql
topk(10, count by (__name__)({__name__=~".+"}))
```

`__name__`은 메트릭 이름입니다. 이름별로 시계열을 센 뒤 많은 순서로 열 개만 보여 줍니다. **순위보다 같은 이름 옆의 숫자가 얼마나 늘었는지** 봅니다. 이 계산에는 전체 시계열을 읽어야 합니다. 메모리가 빠듯할 때는 앞의 식처럼 메트릭 하나로 범위를 좁힙니다.

## 디스크에 남은 기록은 어떻게 읽을까

Prometheus는 일정 시간 동안 모은 데이터를 블록 단위로 디스크에 저장합니다. 데이터 디렉터리가 `data/`라면 `promtool tsdb analyze data/`로 마지막 블록을 분석합니다. 배포 직후라면 새 경로가 아직 Head에만 있을 수 있습니다.

출력에서 다음 두 항목을 찾습니다. 각 줄에서 이름 앞에 붙은 숫자의 뜻이 다릅니다.

| 출력 항목 | 숫자가 뜻하는 값 |
| --- | --- |
| `Highest cardinality metric names` | 해당 메트릭의 시계열 수 |
| `Highest cardinality labels` | 해당 라벨에 들어간 서로 다른 값의 수 |

## 경로에서 번호를 빼고 세면 어떨까

처음 만든 파일에서 사용자 번호를 모두 `:id`로 바꾼 뒤 다시 셉니다.

```console
$ sed -E 's|^/users/[0-9]+ |/users/:id |' requests | sort | uniq -c
      3 /users/:id 200
      1 /users/:id 404
```

두 줄만 봐도 사용자 조회 네 건 중 한 건이 실패했다는 걸 알 수 있습니다. 앱에서는 요청을 처리할 함수를 고를 때 쓴 경로 템플릿(`/users/:id`)으로 건수를 셉니다. 수정한 뒤에는 새 사용자 몇 명을 더 조회하고 앱의 `/metrics`에서 `path` 값을 확인합니다. 사용자 수가 늘어도 이 기능의 경로는 한 가지여야 합니다.

다른 라벨에도 번호가 숨어 있을 수 있습니다. 오류 메시지 원문이 `user 7 not found`라면 사용자마다 값이 달라집니다. 라벨에는 `user_not_found`처럼 오류 종류만 넣습니다. 요청 ID와 오류 원문은 [로그](/posts/logs-metrics-traces/)에 남깁니다.

[클래식 히스토그램](/posts/metric-types/)의 `_bucket`이 상위에 있다면 버킷 경계도 살펴봅니다. 경계를 하나 빼면 나머지 라벨 조합마다 시계열이 하나씩 줄어듭니다. 응답이 0.5초 안에 끝난 비율로 알림을 보낸다면 0.5초 경계는 남겨 둡니다.

## 수집할 때 라벨만 지워도 될까

앱이 매번 시작 시각을 `started_at` 라벨로 붙인다고 해 봅니다. 한 번 실행하는 동안에는 값이 하나지만 재시작할 때마다 모든 시계열이 바뀝니다. 이 라벨 없이도 각 시계열을 구별할 수 있다면 해당 앱의 수집 설정에 다음 규칙을 넣습니다.

```yaml
metric_relabel_configs:
  - action: labeldrop
    regex: started_at
```

Prometheus가 수집한 값을 저장하기 직전에 `started_at`을 뺍니다. 이 규칙은 해당 설정으로 수집하는 모든 메트릭에 적용됩니다.

> [!WARNING]
> 처음 예시에서 `path`만 지우면 200으로 끝난 두 줄을 구별할 수 없습니다. `labeldrop`은 두 줄의 2건과 1건을 더해 주지 않습니다. 성공 3건을 기록하려면 앱에서 경로를 묶은 뒤 세어야 합니다.
