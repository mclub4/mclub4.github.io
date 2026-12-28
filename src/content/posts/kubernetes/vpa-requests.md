---
title: "파드 requests는 몇으로 적어야 할까, VPA 추천값 읽기"
description: "지난 사용량의 높은 백분위로 요청량을 정하는 원리와, VPA를 Off 모드로 두고 추천값을 읽어 Git에 반영하는 순서를 다룹니다."
category: kubernetes
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "요청량은 평균이 아니라 지난 사용량의 높은 백분위로 정합니다. VPA 1.8.1 기본값의 target은 사용량 p90에 15%를 더한 값입니다. 메모리는 하루 최고치들의 p90이라 최고치에 가깝게 잡힙니다."
  - "updateMode를 Off로 적으면 VPA는 파드를 건드리지 않고 추천값만 남깁니다. 적지 않으면 기본값 Recreate라서 파드를 내보내고 다시 만듭니다."
  - "추천값은 사람이 Git의 매니페스트에 반영해 배포하고, 문제가 생기면 그 커밋을 되돌립니다. HPA가 CPU 사용률로 같은 파드를 조절하면 VPA에 CPU를 맡기지 않습니다."
tags: [VPA, requests, 자원 추천, 백분위수, OOMKilled, 쿠버네티스]
needs: [requests-limits, qos-eviction, node-loss-capacity]
next: [node-scale-lag, cpu-throttling]
sources:
  - { t: "쿠버네티스 문서, Vertical Pod Autoscaling", u: "https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/" }
  - { t: "VPA 1.8.1 recommender 플래그와 기본값", u: "https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/flags.md" }
  - { t: "VPA 1.8.1 소스, target과 상하한 계산", u: "https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/pkg/recommender/logic/recommender.go" }
  - { t: "VPA 1.8.1 문서, 제자리 변경(InPlaceOrRecreate)", u: "https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/features.md#in-place-updates-inplaceorrecreate" }
  - { t: "쿠버네티스 문서, 컨테이너 CPU와 메모리 제자리 변경", u: "https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/" }
---

반년 전 `web`을 처음 배포할 때 컨테이너마다 CPU `1`, 메모리 `2Gi`를 어림으로 적었습니다. 지금 노드들은 [요청량](/posts/requests-limits/)으로 꽉 차서 새 파드가 `Pending`으로 기다립니다. 그런데 그래프를 보면 실제 사용량은 요청량의 3분의 1쯤입니다.

이 글을 읽으면 지난 사용량으로 요청량을 정하는 기준을 알 수 있습니다. VPA(Vertical Pod Autoscaler)의 추천값이 그 기준으로 어떻게 계산되는지도 확인합니다. 추천값을 Prometheus와 맞춰 보고 배포하는 순서도 다룹니다.

## 평균이 아니라 높은 백분위를 고릅니다

스케줄러는 실제 사용량이 아니라 요청량으로 [노드의 자리를 셉니다](/posts/node-loss-capacity/). 요청량을 평균에 맞추면 평균보다 바쁜 시간마다 요청량을 넘겨 씁니다. 그래서 사용량을 작은 순서로 줄 세워 90%째 값(p90)처럼 높은 백분위를 고릅니다.

CPU와 메모리는 모자랄 때 결과가 다릅니다. CPU가 모자라면 프로세스는 CPU 시간을 덜 받아 느려집니다. 메모리가 모자라면 커널이 프로세스를 끝내 `OOMKilled`가 되거나, 노드가 [파드를 내보냅니다](/posts/qos-eviction/). 그래서 메모리는 순간의 최고치를 기준으로 잡습니다.

VPA는 이 원리로 추천값을 계산하는 쿠버네티스 추가 기능입니다. 추천값을 계산하는 recommender, 파드를 바꾸는 updater, 새 파드에 값을 넣는 admission controller로 이뤄집니다. recommender가 1분마다(`--recommender-interval`) Metrics API에서 컨테이너 사용량을 받습니다. 같은 대상의 파드들에서 받은 값은 컨테이너 이름별로 한 분포에 모입니다.

```compare
title: VPA 1.8.1 기본값에서 사용량을 모으는 방식
panels:
  - t: CPU
    steps:
      - 표본 | 1분마다 받은 사용량 하나하나
      - 가중치 | 24시간마다 절반으로 줄어듭니다
  - t: 메모리
    tone: blue
    steps:
      - 표본 | 24시간마다 그동안의 최고치 하나
      - 기간 | 기본 8개 구간, 곧 8일을 한 기간으로 봅니다
      - 가중치 | 24시간마다 절반으로 줄어듭니다
foot: 메모리 값은 Metrics API가 주는 working set입니다.
```

오래된 표본일수록 가중치를 줄이니 최근 사용량이 추천값을 더 많이 움직입니다.

| 추천값 | 계산 (VPA 1.8.1 기본값) |
| --- | --- |
| `target` | p90 × 1.15 |
| `lowerBound` | p50 × 1.15, 기록이 짧으면 더 작게 |
| `upperBound` | p95 × 1.15, 기록이 하루면 2배, 일주일이면 약 1.14배 |

1.15는 `--recommendation-margin-fraction`의 여유 0.15입니다. 분포는 5%씩 커지는 칸에 담기고 칸의 위쪽 끝을 답으로 씁니다. 그래서 결과가 계산보다 최대 5%쯤 클 수 있습니다. 파드 하나의 추천값은 CPU 25m, 메모리 250 × 1024 × 1024바이트보다 작아지지 않습니다. 컨테이너가 여럿이면 이 최솟값을 컨테이너 수로 나눠 씁니다.

## Off로 만들어 추천값만 읽습니다

VPA 1.8.1의 recommender, updater, admission controller와 Metrics Server가 설치된 클러스터라고 해 봅니다. 내 PC에서 빈 작업 폴더를 만들고 들어갑니다.

```bash
work=$(mktemp -d) && cd "$work"
```

작업 폴더에 `web-vpa.yaml`로 저장합니다. `shop` 네임스페이스의 Deployment `web`을 가리킵니다.

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: web-vpa
  namespace: shop
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web
  updatePolicy:
    updateMode: "Off"
```

> [!WARNING]
> `updatePolicy`를 빼면 VPA 1.8.1은 기본값 `Recreate`로 동작합니다. 추천값과 많이 다른 파드를 내보내고 새 요청량으로 다시 만듭니다. 읽기만 하려면 `Off`를 꼭 적습니다.

같은 폴더에서 `kubectl create -f web-vpa.yaml`로 만듭니다. 같은 이름이 이미 있으면 실패하고 멈춥니다. 며칠 뒤 같은 PC에서 `kubectl get vpa web-vpa -n shop -o yaml`로 `status.recommendation`을 봅니다. 아래는 [GKE 문서](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/vertical-pod-autoscaling)에 실린 출력으로, 이 글의 `web`과는 다른 컨테이너입니다.

```yaml
  recommendation:
    containerRecommendations:
    - containerName: my-container
      lowerBound:
        cpu: 536m
        memory: 262144k
      target:
        cpu: 587m
        memory: 262144k
      upperBound:
        cpu: 27854m
        memory: "545693548"
```

배포할 요청량으로 읽을 값은 `target`입니다. 메모리 `262144k`는 262,144,000바이트로, 앞의 최솟값 250 × 1,048,576바이트와 같습니다. GKE도 같은 최솟값을 쓴다면 이 컨테이너는 그보다 메모리를 적게 쓴다고 볼 수 있습니다. `upperBound`의 CPU가 `target`의 40배를 넘는 것은 기록이 짧을수록 상한을 크게 잡는 계산 때문으로 볼 수 있습니다. updater는 요청량이 하한과 상한 사이를 벗어난 파드를 바꿉니다. 범위 안이어도 12시간 넘게 뜬 파드는 차이가 크면 바꿀 수 있습니다.

## Prometheus로 같은 기간을 맞춰 봅니다

내 PC에서 Prometheus 조회 화면을 열고 `web` 컨테이너의 지난 8일을 구합니다. 첫 쿼리는 CPU의 p90을, 둘째 쿼리는 메모리 하루 최고치들의 p90을 구합니다.

```promql
quantile_over_time(0.9,
  rate(container_cpu_usage_seconds_total{namespace="shop", container="web"}[5m])[8d:1m])
```

```promql
quantile_over_time(0.9,
  max_over_time(
    container_memory_working_set_bytes{namespace="shop", container="web"}[1d]
  )[8d:1d])
```

결과는 파드마다 한 줄씩 나옵니다. VPA는 모든 파드를 한 분포에 모으므로 값이 정확히 같지는 않습니다. 가장 큰 줄을 보면 조금 크게 어림하게 됩니다. 그 값에 1.15를 곱해 `target` 근처면 VPA가 같은 사용량을 보고 있는 것입니다. 5분 `rate`는 1분 표본보다 순간 최고치를 덜 보여 줘서 CPU는 조금 낮게 나올 수 있습니다.

예를 들어 CPU p90이 `300m`이면 `target`은 300 × 1.15 = `345m` 근처입니다. 하루 최고치의 p90이 `600Mi`면 메모리는 600 × 1.15 = `690Mi` 근처입니다. 요청량 CPU `1`, 메모리 `2Gi`의 3분의 1쯤입니다.

## 추천값은 Git에 적어 배포합니다

`Off`는 바꿀지를 사람이 정하는 모드입니다. Git의 `web` 매니페스트에서 `resources.requests`를 `target`보다 조금 넉넉하게, 예를 들어 CPU `350m`, 메모리 `700Mi`로 고쳐 배포합니다. 배포가 끝나면 내 PC에서 새 파드의 요청량을 확인합니다. `kubectl` 형식을 따른 출력입니다.

```console
$ r='.spec.containers[0].resources.requests'
$ kubectl get pods -n shop -l app=web \
    -o custom-columns="NAME:.metadata.name,CPU:$r.cpu,MEM:$r.memory"
NAME                  CPU    MEM
web-5f8c7d9b6-2xkqp   350m   700Mi
...
```

응답이 느려지거나 `OOMKilled`가 나면 그 커밋을 `git revert`로 되돌려 다시 배포합니다. VPA도 OOM을 기록합니다. 그때의 요청량과 최근 최고치 중 큰 값에 1.2를 곱합니다. 늘어난 양이 100Mi보다 작으면 100Mi를 더합니다. 이 값을 메모리 표본 하나로 넣으므로 다음 추천값이 커집니다.

VPA에 바꾸는 일까지 맡기면 updater가 파드를 바꿉니다. `Recreate`는 파드를 내보내고 다시 만들며, 기본 설정에서는 레플리카가 2개 이상일 때만 내보냅니다. `InPlaceOrRecreate`는 파드를 다시 만들지 않고 [제자리에서 요청량을 바꾸고](https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/), 안 되면 내보냅니다. 이 모드는 VPA 1.6.0에서 GA가 됐고, 쿠버네티스의 제자리 변경은 1.35에서 GA가 됐습니다. 어느 쪽이든 VPA는 Deployment가 아니라 파드의 요청량을 바꾸므로 Git의 값과 실제 값이 달라집니다.

> [!WARNING]
> HPA가 CPU 사용률로 `web`을 조절한다면 VPA에 CPU를 맡기지 않습니다. 사용률은 사용량을 요청량으로 나눈 값입니다. VPA가 요청량을 올리면 사용률이 내려가 HPA가 파드를 줄이고, 파드마다 사용량이 늘어 VPA가 다시 요청량을 올립니다. [VPA 문서](https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/known-limitations.md)도 같은 자원 지표로 둘을 함께 쓰지 말라고 합니다.

확인이 끝나 VPA가 필요 없으면 내 PC에서 `kubectl delete vpa web-vpa -n shop`으로 지우고, 작업 폴더는 `cd / && rm -r -- "$work"`로 지웁니다.
