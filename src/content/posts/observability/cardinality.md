---
title: "배포 뒤 Prometheus 메모리가 두 배로 늘었다면"
description: "요청 경로를 라벨에 넣으면 시계열이 얼마나 늘어나는지 직접 세고, 배포 전후를 비교해 원인을 찾습니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "요청 수가 같아도 사용자 ID가 든 경로를 라벨로 쓰면 사용자마다 시계열이 따로 생깁니다."
  - "배포 전후 같은 Prometheus의 메모리 사용량과 Head 시계열 수가 함께 늘었는지 봅니다."
  - "사용자별 경로 때문에 시계열이 늘었다면 앱에서 /users/:id로 묶어 셉니다."
tags: [Prometheus, 카디널리티, 시계열, 라벨, PromQL, promtool]
needs: [metric-types]
next: [staleness, promql-match]
sources:
  - { t: "Prometheus 계측 지침과 라벨 비용", u: "https://prometheus.io/docs/practices/instrumentation/" }
  - { t: "Prometheus HTTP API의 TSDB 통계", u: "https://prometheus.io/docs/prometheus/3.17/querying/api/#tsdb-stats" }
  - { t: "PromQL이 조회 시각에 시계열을 선택하는 기준", u: "https://prometheus.io/docs/prometheus/3.17/querying/basics/#staleness" }
  - { t: "promtool의 TSDB 블록 분석 코드", u: "https://github.com/prometheus/prometheus/blob/v3.17.0/cmd/promtool/tsdb.go#L409-L606" }
  - { t: "Prometheus 수집 설정과 라벨 삭제", u: "https://prometheus.io/docs/prometheus/3.17/configuration/configuration/#metric_relabel_configs" }
---

앱을 배포한 뒤 모니터링 서버에서 Prometheus가 쓰는 메모리가 두 배로 늘었다고 해 봅니다. 초당 요청 수는 어제와 비슷합니다. 달라진 점은 오류가 잦은 페이지를 찾으려고 요청 건수를 경로별로 나눠 세기 시작했다는 겁니다.

## 요청 네 건을 몇 줄로 기록할까

사용자 정보를 조회한 요청 네 건을 파일에 적습니다. 왼쪽은 URL 경로, 오른쪽은 HTTP 상태 코드입니다. 내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 같은 줄끼리 모읍니다. 출력은 GNU `uniq -c`의 형식에 맞춰 네 건을 센 예시입니다. 첫 줄이 오류를 내면 다음 줄을 실행하지 않고 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work" &&
  printf '%s\n' '/users/7 200' '/users/8 200' '/users/7 200' '/users/9 404' > requests
```

```console
$ LC_ALL=C sort requests | uniq -c
      2 /users/7 200
      1 /users/8 200
      1 /users/9 404
```

`/users/7`을 두 번 조회했지만 두 번 다 성공해서 한 줄에 들어갔습니다. `/users/8`도 성공했는데 경로가 달라서 한 줄을 더 씁니다.

앱 한 대에서 요청 건수를 `http_requests_total`로 기록합니다. 여기에 경로(`path`)와 상태 코드(`code`)를 라벨로 붙입니다. 다른 라벨이 같다면 위 세 줄이 각각 [시계열](/posts/logs-metrics-traces/) 하나입니다. 이 메트릭의 서로 다른 라벨 조합 수, 즉 카디널리티는 3입니다.

경로 3가지에 상태 코드 2가지를 조합하면 여섯 칸이 나옵니다.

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

Prometheus는 시계열을 데이터베이스(TSDB)에 저장합니다. 그중 새로 들어오는 값을 기록하는 부분을 Head라고 합니다.

Prometheus가 자기 메트릭도 수집한다고 해 봅니다. 여기서는 `job="prometheus"`에 해당하는 서버가 한 대입니다. 내 PC에서 Prometheus 조회 화면의 Graph 탭을 엽니다. 다음 두 식을 각각 실행하고 두 그래프의 시간 범위를 배포 전후로 맞춥니다.

```promql
process_resident_memory_bytes{job="prometheus"}
prometheus_tsdb_head_series{job="prometheus"}
```

첫 그래프는 Prometheus 프로세스가 차지하는 물리 메모리의 크기(바이트)를 보여 줍니다. 두 번째는 Head에 있는 시계열 수입니다. 두 그래프만으로 메모리가 늘어난 원인을 단정할 수는 없습니다. 메모리가 두 배가 되고 시계열도 늘었다면 메트릭별로 증가량을 봅니다.

조회 화면 위쪽의 Status 메뉴에서 TSDB status를 엽니다. 여기서 시계열이 많은 메트릭과 값의 종류가 많은 라벨을 찾습니다. 메트릭은 `http_requests_total`, 라벨은 `path`가 눈에 띈다고 해 봅니다. 라벨 목록은 Head 전체를 집계하므로 다른 메트릭의 `path`가 많을 수도 있습니다.

내 PC에서 조회 화면으로 돌아가 다음 두 쿼리(PromQL)를 각각 표로 봅니다. 배포 직전과 배포 후 첫 수집이 끝난 시각을 비교합니다. 예시에서는 앱 한 대만 `http_requests_total`을 내보냅니다.

```promql
count(count by (path) (http_requests_total{path!=""}))
count(http_requests_total)
```

첫 식은 안쪽 `count`가 경로마다 한 줄씩 만들고 바깥쪽 `count`가 그 줄을 셉니다. 배포 전에 `path`가 없었다면 결과가 비어 있습니다. 둘째 식은 같은 경로라도 200과 404를 따로 셉니다.

두 식은 조회 시각을 기준으로 최근 표본을 찾습니다. 앱이 더는 내보내지 않는 시계열은 Prometheus가 stale로 표시해 조회에서 뺍니다. 이전 경로는 Head에 남아 있을 수 있습니다. 그래서 조회 결과가 줄어도 메모리 사용량은 바로 줄지 않을 수 있습니다.

어느 메트릭부터 볼지 모르겠다면 내 PC의 같은 조회 화면에서 두 시점의 순위를 비교합니다.

```promql
topk(10, count by (__name__)({__name__=~".+"}))
```

`__name__`은 메트릭 이름입니다. 이름별로 시계열을 센 뒤 많은 순서로 열 개만 보여 줍니다. **순위보다 같은 이름 옆의 숫자가 얼마나 늘었는지** 봅니다. 이 계산에는 전체 시계열을 읽어야 합니다. 메모리가 빠듯할 때는 앞의 식처럼 메트릭 하나로 범위를 좁힙니다.

## 디스크에 남은 기록은 어떻게 읽을까

Prometheus는 일정 시간 동안 모은 데이터를 블록 단위로 디스크에 저장합니다. 배포 직후라면 새 경로가 아직 Head에만 있을 수 있습니다.

마지막 블록에서 `http_requests_total`만 골라 봅니다. Prometheus 서버에서 데이터 폴더 `data/`의 상위 폴더로 이동합니다. 거기서 Prometheus와 함께 설치한 `promtool`을 실행합니다. 출력은 앞의 세 조합을 `promtool` 소스 코드의 형식에 맞춰 계산한 예시입니다.

```console
$ promtool tsdb analyze --match='{__name__="http_requests_total"}' data/
...
Highest cardinality labels:
3 path
2 code
...
Highest cardinality metric names:
3 http_requests_total
```

위쪽 숫자는 선택한 시계열에서 라벨마다 값이 몇 가지인지 나타냅니다. 아래쪽 숫자는 메트릭별 시계열 수입니다.

## 경로에서 번호를 빼고 세면 어떨까

내 PC에서 앞서 쓴 작업 폴더로 돌아가 사용자 번호를 `:id`로 바꿔 다시 셉니다. 출력은 GNU `uniq -c`의 형식에 맞춰 같은 네 건을 센 예시입니다.

```console
$ sed -E 's|^/users/[0-9]+ |/users/:id |' requests | LC_ALL=C sort | uniq -c
      3 /users/:id 200
      1 /users/:id 404
```

두 줄만 봐도 사용자 조회 네 건 중 한 건이 실패했다는 걸 알 수 있습니다. 앱에서는 요청을 처리할 함수를 고를 때 쓴 경로 템플릿(`/users/:id`)으로 건수를 셉니다.

수정 후 내 PC의 조회 화면에서 앞의 두 `count` 식을 다시 실행합니다. 앱 한 대가 같은 네 건에서 나온 조합만 내보낸다면 다음과 같이 계산됩니다. 각 시점에 이전 조합은 조회에서 빠졌다고 봅니다.

| 앱 한 대에서 네 건을 나눈 기준 | 경로 종류(첫 식) | 시계열 수(둘째 식) |
| --- | --- | --- |
| 배포 전, 상태 코드만 | 결과 없음 | 2 |
| 배포 후, 사용자별 경로와 상태 코드 | 3 | 3 |
| 수정 후, 경로 템플릿과 상태 코드 | 1 | 2 |

다른 라벨에도 번호가 숨어 있을 수 있습니다. 오류 메시지 원문이 `user 7 not found`라면 사용자마다 값이 달라집니다. 라벨에는 `user_not_found`처럼 오류 종류만 넣습니다. 요청 ID와 오류 원문은 [로그](/posts/logs-metrics-traces/)에 남깁니다.

## 수집할 때 라벨만 지워도 될까

앱이 시작 시각을 `started_at` 라벨로 붙인다고 해 봅니다. 재시작할 때마다 이 라벨이 붙은 시계열이 바뀝니다. 먼저 이 라벨 없이도 각 시계열을 구별할 수 있는지 확인합니다. 구별할 수 있다면 Prometheus 서버의 `prometheus.yml`에서 `scrape_configs`를 찾습니다. 해당 앱의 `job_name`과 같은 깊이에 다음 규칙을 넣습니다.

```yaml
metric_relabel_configs:
  - action: labeldrop
    regex: started_at
```

Prometheus는 앱에서 수집한 값을 저장하기 직전에 `started_at`을 뺍니다. 이 규칙은 Prometheus가 만드는 `up` 같은 시계열에는 적용되지 않습니다. 서버에서 바꾸기 전 `prometheus.yml`을 다른 이름으로 복사해 두고, `promtool check config prometheus.yml`로 설정을 검사한 뒤 적용합니다. 문제가 생기면 복사본으로 되돌리고 다시 읽힙니다. 다음 수집이 끝나면 내 PC의 조회 화면에서 같은 메트릭을 표로 봅니다. 새 표본에는 `started_at`이 없어야 합니다.

> [!WARNING]
> 처음 예시에서 `path`만 지우면 200으로 끝난 두 줄을 구별할 수 없습니다. `labeldrop`은 두 줄의 2건과 1건을 더해 주지 않습니다. 한 번의 수집에 라벨이 같은 표본이 둘 생기고, Prometheus는 하나만 저장한 뒤 나머지를 중복 표본으로 버립니다. 버린 수는 `prometheus_target_scrapes_sample_duplicate_timestamp_total`에 쌓입니다([v3.17.0 소스](https://github.com/prometheus/prometheus/blob/v3.17.0/scrape/scrape.go#L2821-L2822)). 성공 3건을 기록하려면 앱에서 경로를 묶은 뒤 세어야 합니다.
