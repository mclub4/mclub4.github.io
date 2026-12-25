---
title: "카나리에서 오류가 0건이면 배포해도 될까"
description: "새 버전의 저장 오류 그래프가 비었을 때 요청 수와 수집 기록을 확인하고, 판단할 근거가 부족하면 Argo Rollouts가 배포를 멈추게 합니다."
category: kubernetes
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "오류가 0건이어도 지표를 제대로 수집했고 새 버전이 충분한 요청을 처리했는지 확인한 뒤에 배포 범위를 넓힙니다."
  - "Argo Rollouts에서 빈 배열일 때 성공과 실패 조건이 둘 다 거짓이 되도록 설정하면 판정을 보류합니다(`Inconclusive`)."
  - "배포 단계에서 지표 하나를 한 번 검사하고 `inconclusiveLimit: 0`으로 두면 한 번의 판정 보류로 배포가 일시 정지합니다."
tags: [카나리, Argo Rollouts, AnalysisRun, Prometheus, 오류율]
needs: [deploy-strategies, prometheus-rate, staleness]
next: [flag-stickiness]
sources:
  - { t: "Argo Rollouts, 배포 단계에서 분석하기와 빈 배열 판정 예시", u: "https://argo-rollouts.readthedocs.io/en/stable/features/analysis/" }
  - { t: "Argo Rollouts 1.11.0 소스, 성공과 실패 조건을 평가하는 순서", u: "https://github.com/argoproj/argo-rollouts/blob/v1.11.0/utils/evaluate/evaluate.go#L18-L58" }
  - { t: "Argo Rollouts 1.11.0 소스, 측정 횟수와 판정 보류 횟수 비교", u: "https://github.com/argoproj/argo-rollouts/blob/v1.11.0/analysis/analysis.go#L623-L731" }
  - { t: "Prometheus 3.17, 비교 연산자와 and, or의 동작", u: "https://prometheus.io/docs/prometheus/3.17/querying/operators/" }
  - { t: "Google SRE 워크북, 카나리에 보낼 요청의 양과 종류", u: "https://sre.google/workbook/canarying-releases/" }
---

긴 글을 저장하는 코드를 고쳤습니다. [카나리 배포](/posts/deploy-strategies/)로 일부 사용자의 저장 요청만 새 버전에 보냅니다. 새 버전의 저장 오류 그래프에는 점이 하나도 없습니다. 그런데 배포 화면에는 ‘검사 통과’가 뜨고, 곧 더 많은 사람이 새 버전을 쓰게 됩니다.

## 점이 없는데 어떻게 통과했을까

쿠버네티스에서 [Argo Rollouts 1.11.0](https://github.com/argoproj/argo-rollouts/releases/tag/v1.11.0)으로 배포 단계를 관리합니다. 새 버전으로 보내는 요청 비율을 늘리기 직전에 검사 단계를 넣었습니다. 검사 한 번의 설정과 결과를 담은 쿠버네티스 자원이 `AnalysisRun`입니다.

여기서는 프로메테우스에서 지표 하나를 한 번만 조회합니다. 내 PC의 `kubectl`은 시험용 클러스터와 배포가 있는 네임스페이스를 가리키도록 설정합니다. `AnalysisRun`을 읽을 권한이 필요합니다. `save-before`는 배포 화면에서 찾은 분석 이름으로 바꿉니다.

내 PC의 Bash에서 측정값과 분석 결과를 차례로 꺼냅니다. [공식 문서의 빈 배열 예시](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/#empty-array)를 [kubectl의 JSONPath 형식](https://kubernetes.io/docs/reference/kubectl/jsonpath/)으로 출력한 예입니다.

```console
$ kubectl get analysisrun save-before \
    -o jsonpath='{.status.metricResults[0].measurements[0].value} {.status.phase}{"\n"}'
[] Successful
```

왼쪽 `[]`는 **조회 결과가 한 줄도 없었다**는 뜻입니다. 오류 수가 0인 줄이 하나 있었다면 `[0]`입니다. 오른쪽 `Successful`은 배포 도구가 내린 판정입니다.

이 분석은 저장 오류 수를 조회한 뒤 성공 조건(`successCondition`) 하나만 검사합니다. 공식 문서의 예시를 저장 오류 수에 맞춰 바꿨습니다.

```yaml
successCondition: len(result) == 0 || result[0] == 0
```

`result`는 [프로메테우스가 돌려준 각 행의 값](https://argo-rollouts.readthedocs.io/en/stable/analysis/prometheus/)을 모은 배열입니다. `len(result)`는 값이 몇 개인지 세고, `result[0]`은 첫 값을 읽습니다. `||`는 둘 중 하나만 참이어도 됩니다. 빈 배열은 왼쪽에서 이미 통과합니다.

## 새 버전에 긴 글이 몇 건 왔을까

저장 요청을 나눠 주는 서버 한 대에서 **이번 배포의 새 버전으로 보낸 긴 글**만 따로 셉니다. 저장 결과가 나오면 `save_requests_total`을 1 올립니다. 실패했다면 `save_errors_total`도 1 올립니다. 정해 둔 시간 안에 답을 받지 못한 요청도 실패로 셉니다.

이렇게 횟수를 쌓는 두 [카운터](/posts/prometheus-rate/)는 배포를 시작할 때 0으로 맞춥니다. 검사할 때까지 두 값을 초기화하지 않습니다. 첫 오류가 나기 전에도 [오류 수를 0으로 내보냅니다](https://prometheus.io/docs/practices/instrumentation/#avoid-missing-metrics). 첫 오류가 나야 지표를 만든다면, 아직 오류가 없는 경우와 지표가 빠진 경우가 똑같이 보입니다.

프로메테우스는 15초마다 이 서버에서 두 값을 같이 읽습니다. 이번 배포 전용 수집 작업의 이름은 `save-canary`입니다. 내 PC에서 프로메테우스 조회 화면을 열고 분석 시각에 맞춥니다. 아래 식을 한 줄씩 넣습니다.

```promql
up{job="save-canary"}
time() - timestamp(up{job="save-canary"})
save_requests_total{job="save-canary"}
save_errors_total{job="save-canary"}
```

[`up`은 수집에 성공하면 1, 실패하면 0입니다](/posts/staleness/). 둘째 식은 [분석 시각에서 마지막 수집 시각을 뺀 값](https://prometheus.io/docs/prometheus/3.17/querying/functions/#timestamp)입니다. 이 예에서는 수집 간격 두 번인 `15 × 2 = 30`초가 지났다면 이전 값으로 판정하지 않습니다.

아래는 마지막으로 수집을 시도한 지 30초가 안 됐을 때입니다. ‘없음’은 그 시각에 조회한 행이 없다는 뜻입니다.

| 최근 수집 결과(`up`) | 처리한 긴 글 | 저장 오류 | 알 수 있는 일 |
| --- | ---: | ---: | --- |
| 1 | 0건 | 0건 | 아직 결과가 나온 요청이 없습니다. |
| 1 | 1건 | 0건 | 한 건을 받아 저장에 성공했습니다. |
| 1 | 1건 | 없음 | 수집은 성공했지만 오류 수를 모릅니다. |
| 0 | 없음 | 없음 | 수집에 실패해 처리 건수도 모릅니다. |

처음처럼 오류 그래프가 빈 경우는 표의 셋째·넷째 줄입니다. 셋째 줄이면 서버가 내보낸 지표에 `save_errors_total`이 있는지 봅니다. 넷째 줄이면 프로메테우스에서 이 서버의 수집 실패 원인부터 찾습니다. 어느 쪽이든 오류 수가 다시 보일 때까지 배포 범위를 넓히지 않습니다.

표의 첫째·둘째 줄은 오류가 0건입니다. 첫 줄은 0을 0으로 나누게 되니 오류율을 구할 수 없습니다. 둘째 줄은 0을 1로 나눌 수 있으니 오류율이 0%입니다. 다만 긴 글 한 건을 저장해 본 게 전부입니다.

## 몇 건을 저장해 봐야 할까

긴 글을 저장할 때마다 5% 확률로 실패하는 결함을 찾고 싶다고 해 봅니다. 요청마다 실패 확률이 같고, 한 요청의 결과가 다른 요청에 영향을 주지 않는다고 가정합니다.

한 건이 성공할 확률은 95%입니다. 두 건 모두 성공할 확률은 `0.95 × 0.95 = 0.9025`입니다. 이렇게 [요청 수만큼 0.95를 곱하면](https://www.itl.nist.gov/div898/handbook/eda/section3/eda366i.htm) 결함이 있어도 오류를 한 번도 못 볼 확률이 나옵니다.

```bars
title: 결함이 있는데도 저장 오류가 0건일 확률
desc: 긴 글 한 건마다 독립적으로 5% 확률로 실패하고, 결과를 빠짐없이 기록할 때입니다.
rows:
  - { t: 1건, v: 95, label: "95%", tone: red }
  - { t: 10건, v: 59.87, label: "59.87%", tone: orange }
  - { t: 58건, v: 5.10, label: "5.10%", tone: blue }
  - { t: 59건, v: 4.85, label: "4.85%", tone: green }
foot: 가로축은 결함을 놓칠 확률입니다. 백분율은 소수 둘째 자리까지 반올림했습니다.
```

이 예에서는 놓칠 확률을 5% 아래로 낮추기로 합니다. `0.95^58`은 약 0.0510이고 `0.95^59`는 약 0.0485입니다. 그래서 오류가 없을 때 통과시키는 기준을 **긴 글 59건 이상**으로 잡습니다.

같은 글을 자동으로 59번 저장했다면 이 계산을 그대로 쓰기 어렵습니다. 특정한 글자 조합에서만 실패하는 결함이라면 같은 본문으로는 매번 같은 결과가 나올 수 있습니다.

## 빈 배열이면 판정을 보류합니다

성공 조건만 `len(result) == 1 && result[0] == 0`으로 바꾸면 빈 배열은 실패합니다. 성공 조건만 있으면 Argo Rollouts가 그 조건을 만족하지 못한 측정을 실패로 보기 때문입니다.

판정을 보류하려면 실패 조건(`failureCondition`)도 적습니다. 두 조건에 모두 `len(result) == 1`을 먼저 넣습니다. `&&` 왼쪽이 거짓이면 오른쪽의 `result[0]`을 읽지 않습니다. 빈 배열이 오면 두 조건이 다 거짓이라서 측정 결과가 `Inconclusive`가 됩니다.

> [!WARNING]
> 프로메테우스에 접속하지 못하면 빈 배열이 아니라 [`Error`](https://github.com/argoproj/argo-rollouts/blob/v1.11.0/metricproviders/prometheus/prometheus.go#L88-L100)가 기록됩니다. `Error`는 `inconclusiveLimit`이 아니라 [`consecutiveErrorLimit`(기본 4)](https://github.com/argoproj/argo-rollouts/blob/v1.11.0/utils/defaults/defaults.go#L35-L37)으로 따로 셉니다. 그래서 접속 오류가 이어질 때는 이 글의 판정 보류 설정이 아니라 이 한도가 결과를 정합니다.

검사할 지표와 판정 조건을 담은 설정이 `AnalysisTemplate`입니다. 아래는 [공식 문서의 분석 설정](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/#inline-analysis)에 저장 검사 조건을 넣은 예입니다. `address`는 Argo Rollouts에서 접속할 수 있는 프로메테우스 주소로 바꿉니다.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata:
  name: check-save
spec:
  metrics:
    - name: save-errors
      count: 1
      failureLimit: 0
      inconclusiveLimit: 0
      successCondition: len(result) == 1 && result[0] == 0
      failureCondition: len(result) == 1 && result[0] > 0
      provider:
        prometheus:
          address: https://prometheus.example.com
          query: |
            save_errors_total{job="save-canary"}
            and (
              save_requests_total{job="save-canary"} >= 59
              or save_errors_total{job="save-canary"} > 0
            )
            and (up{job="save-canary"} == 1)
            and (time() - timestamp(up{job="save-canary"}) < 30)
```

위 쿼리는 오류 수를 첫 줄에 놓고, 그 값을 판정에 쓸 수 있을 때만 남깁니다. 두 카운터와 `up`에는 [같은 라벨](/posts/promql-match/)이 붙습니다. `and`는 오른쪽에 짝이 있는 왼쪽 행만 남깁니다.

마지막 수집이 실패했거나 수집한 지 30초가 지났다면 맨 아래 두 조건 중 하나에서 행이 빠집니다. 오류 수가 0일 때는 긴 글도 59건 이상이어야 행이 남습니다.

첫 요청부터 저장에 실패했고 방금 수집에 성공했다고 해 봅니다. 이때는 `or` 뒤의 조건이 맞아 오류 수 1이 남습니다. Argo Rollouts는 `[1]`을 받아 실패(`Failed`)로 판정하고 배포를 중단합니다.

`count: 1`은 **측정 한 번**을 뜻합니다. 실패와 판정 보류를 허용하는 횟수는 각각 0회입니다. 한 번만 보류해도 허용 횟수를 넘으므로 분석도 `Inconclusive`로 끝납니다.

## 같은 빈 배열을 다시 확인합니다

시험 환경에서 기존 배포와 같은 네임스페이스에 `check-save`를 등록합니다. 배포 설정을 담은 `Rollout`에서 `spec.strategy.canary.steps`를 찾습니다. 요청 비율을 올리기 직전의 검사 단계를 다음과 같이 바꿉니다.

```yaml
- analysis:
    templates:
      - templateName: check-save
```

새 검사에서 긴 글 58건이 모두 성공했다고 해 봅니다. 수집은 정상입니다. 오류 수는 0이지만 쿼리에서 59건 조건을 통과하지 못해 행이 남지 않습니다.

내 PC의 같은 Bash에서 분석 이름만 바꿔 처음과 같은 명령을 실행합니다. 아래는 [Argo Rollouts의 측정값 표기](https://github.com/argoproj/argo-rollouts/blob/v1.11.0/metricproviders/prometheus/prometheus.go#L151-L187)와 [판정 코드](https://github.com/argoproj/argo-rollouts/blob/v1.11.0/utils/evaluate/evaluate.go#L18-L58)를 바탕으로 만든 출력 예시입니다.

```console
$ kubectl get analysisrun save-empty \
    -o jsonpath='{.status.metricResults[0].measurements[0].value} {.status.phase}{"\n"}'
[] Inconclusive
```

처음과 달리 [배포가 검사 단계에서 일시 정지합니다](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/#inconclusive-runs). 59번째 요청이 들어와도 이미 끝난 분석 결과는 바뀌지 않습니다.

59번째 저장까지 성공했고 프로메테우스가 그 결과를 읽었습니다. 배포는 멈춰 둔 채 [같은 설정으로 분석만 따로 실행합니다](https://argo-rollouts.readthedocs.io/en/stable/generated/kubectl-argo-rollouts/kubectl-argo-rollouts_create_analysisrun/). 내 PC에는 Argo Rollouts 1.11.0용 `kubectl` 플러그인이 있어야 합니다. 시험 환경에서 `AnalysisTemplate`을 읽고 `AnalysisRun`을 만들 권한도 필요합니다.

내 PC의 같은 Bash에서 새 분석을 만듭니다. 아직 쓰지 않은 이름을 붙입니다. 아래는 [플러그인 소스의 출력 형식](https://github.com/argoproj/argo-rollouts/blob/v1.11.0/pkg/kubectl-argo-rollouts/cmd/create/create.go#L285-L316)에 맞춘 예시입니다.

```console
$ kubectl argo rollouts create analysisrun --from check-save --name save-ok
analysisrun.argoproj.io/save-ok created
```

분석이 끝나면 내 PC의 같은 Bash에서 결과를 다시 조회합니다. 아래는 앞서 본 [측정값 형식](https://github.com/argoproj/argo-rollouts/blob/v1.11.0/metricproviders/prometheus/prometheus.go#L151-L187)에 맞춘 출력 예시입니다.

```console
$ kubectl get analysisrun save-ok \
    -o jsonpath='{.status.metricResults[0].measurements[0].value} {.status.phase}{"\n"}'
[0] Successful
```

이번에는 대괄호 안에 0이 있습니다. 긴 글 59건을 처리하는 동안 저장 오류가 한 건도 없었습니다. 별도로 실행한 분석이 성공해도 멈춰 둔 배포는 [담당자가 재개하거나 중단할 때까지](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/#inconclusive-runs) 기다립니다.
