---
title: "CPU 목표는 50%인데 왜 파드가 늘지 않을까"
description: "CPU 목표가 50%일 때 사용률이 54%, 60%, 20%로 바뀌어도 파드가 7개로 유지될 수 있는 이유를 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "CPU 사용률만 기준으로 삼고 목표가 50%라면 54%는 기본 허용 범위(45~55%) 안이라 파드가 늘지 않습니다."
  - "화면에 60%가 떠도 준비 중인 파드의 사용량을 0으로 놓고 다시 계산하면 허용 범위에 들 수 있습니다."
  - "기본 설정에서는 줄일 때 최근 5분간 가장 큰 권장값을 쓰므로 20%로 떨어져도 바로 줄지 않을 수 있습니다."
tags: [HPA, HorizontalPodAutoscaler, CPU 사용률, requests, 자동 확장]
needs: [requests-limits]
next: [cpu-throttling]
sources:
  - { t: "쿠버네티스 HPA 계산식과 기본 설정", u: "https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/" }
  - { t: "쿠버네티스 HPA 실습, 웹 서버에 부하 주기", u: "https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale-walkthrough/" }
  - { t: "쿠버네티스 1.38 소스 코드, CPU 사용률 계산", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/podautoscaler/metrics/utilization.go" }
  - { t: "쿠버네티스 1.38 소스 코드, 준비 중인 파드와 누락된 측정값 처리", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/podautoscaler/replica_calculator.go" }
  - { t: "쿠버네티스 1.38 소스 코드, 권장값 기록과 파드 수 조정 한도", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/podautoscaler/horizontal.go" }
---

웹 서버가 바빠지면 쿠버네티스가 알아서 파드를 늘리도록 설정했습니다. CPU 사용률을 평균 50%로 맞춰 달라고 했습니다. 그런데 54%가 한참 이어져도 파드는 7개 그대로입니다. 요청이 뜸해져 20%까지 떨어졌는데도 당장은 하나도 줄지 않습니다.

## 처음엔 왜 7개를 권했을까

사용량을 보고 파드 수를 조절하는 기능이 HPA(HorizontalPodAutoscaler)입니다. [쿠버네티스 공식 실습](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale-walkthrough/)에서는 CPU 사용률만 보고 파드를 1개에서 10개 사이로 조절합니다.

쿠버네티스 1.38에서 따라 하려면 CPU 사용량을 수집하는 Metrics Server가 필요합니다. 내 PC에서 `kubectl`이 시험용 클러스터의 빈 네임스페이스를 가리키는지 먼저 확인합니다. 빈 작업 폴더에 공식 실습의 [php-apache.yaml](https://raw.githubusercontent.com/kubernetes/website/main/content/en/examples/application/php-apache.yaml)을 저장합니다.

내 PC의 작업 폴더에서 웹 서버를 띄우고 HPA를 만듭니다. 아래는 공식 실습에 나온 출력입니다.

```console
$ kubectl apply -f php-apache.yaml
deployment.apps/php-apache created
service/php-apache created
$ kubectl autoscale deployment php-apache --cpu=50% --min=1 --max=10
horizontalpodautoscaler.autoscaling/php-apache autoscaled
```

내 PC에서 터미널을 하나 더 엽니다. 공식 실습처럼 요청을 계속 보내는 파드를 띄웁니다. 요청을 멈추려면 `Ctrl+C`를 누릅니다.

```bash
kubectl run -i --tty load-generator --rm --image=busybox:1.38.0 --restart=Never \
  -- /bin/sh -c "while sleep 0.01; do wget -q -O- http://php-apache; done"
```

내 PC의 첫 터미널에서 HPA를 계속 조회합니다. `Ctrl+C`로 조회를 멈춥니다. 아래는 공식 문서에서 요청이 몰렸을 때의 예로 든 출력입니다.

```console
$ kubectl get hpa php-apache --watch
NAME         REFERENCE                     TARGET      MINPODS   MAXPODS   REPLICAS   AGE
php-apache   Deployment/php-apache/scale   305% / 50%  1         10        1          3m
```

`REPLICAS`를 보면 아직 파드가 하나입니다. `TARGET`에서 `/` 왼쪽은 현재 CPU 사용률, 오른쪽은 목표 사용률입니다. 쿠버네티스 1.38에서는 열 이름이 `TARGETS`입니다. 값 앞에는 `cpu:`가 붙습니다.

[CPU 요청량](/posts/requests-limits/)만큼 쓰면 사용률이 100%입니다. 실습 파일의 요청량은 `200m`입니다. 305%라면 파드 하나가 `200m × 3.05 = 610m`을 쓰는 셈입니다. 목표가 50%니까 파드 하나당 `100m`씩 쓰면 딱 맞습니다. `610m`을 여섯 파드에 고르게 나누면 하나에 `100m`이 조금 넘습니다.

```text
desiredReplicas = ceil(currentReplicas × currentMetricValue / desiredMetricValue)
               = ceil(1 × 305 / 50)
               = ceil(6.1)
               = 7
```

현재 사용률을 목표 사용률로 나누고 지금 파드 수를 곱합니다. `ceil`은 소수점 아래를 올려 정수로 만드는 함수입니다. 이렇게 나온 7개는 권장값입니다. 한 번에 몇 개까지 늘릴지는 따로 정합니다.

공식 문서의 305%는 계산을 보여 주려는 값입니다. 실습 파일의 [CPU 한도](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#requests-and-limits) `500m`에서는 250%가 최대이고 권장값은 5개입니다.

## 54%라면 하나 더 늘어야 하지 않을까

파드가 여럿이면 HPA는 **CPU 사용량 합계를 요청량 합계로 나눕니다**. 두 파드의 요청량이 `100m`과 `300m`이라고 해 봅니다. `90m`씩 쓰면 사용률은 각각 90%와 30%입니다. HPA가 계산한 사용률은 `180m ÷ 400m × 100 = 45%`입니다.

이제 일곱 파드가 모두 요청을 받고 측정값도 다 들어왔습니다. 평균 사용률이 54%라면 `7 × 54 / 50 = 7.56`입니다. 올리면 8개입니다.

그런데 HPA는 올림을 하기 전에 **현재 사용률이 목표에서 얼마나 벗어났는지** 봅니다. 기본 허용 범위는 목표의 위아래 10%입니다. 목표가 50%면 그 10%는 5%포인트입니다. 그래서 45%부터 55%까지는 파드 수를 바꾸지 않습니다. 1.35부터 기본으로 켜진 기능([1.37에서 GA](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/features/kube_features.go#L1689-L1693))으로 `behavior`의 `scaleUp.tolerance`나 `scaleDown.tolerance`를 적으면 HPA마다 이 범위를 바꿀 수 있습니다. 적지 않으면 10%입니다.

반대로 허용 범위를 벗어나도 올림 때문에 그대로일 때가 있습니다. 40%라면 `7 × 40 / 50 = 5.6`이니 6개로 줄일 수 있습니다. 그런데 파드가 2개뿐이라면 같은 40%에서도 `2 × 40 / 50 = 1.6`입니다. 올리면 다시 2개입니다.

## 화면에 60%가 떠도 그대로일 수 있습니다

일곱 파드의 CPU 요청량이 모두 같다고 해 봅니다. 여섯 파드의 평균 사용률은 60%입니다. 마지막 하나는 막 뜬 참이라 아직 요청을 받을 준비가 안 됐습니다.

HPA는 새 파드가 준비를 마치기 전에 잰 CPU 사용량을 일단 빼고 계산합니다. 프로그램이 시작할 때만 CPU를 많이 쓸 수도 있기 때문입니다. 이때 파드를 늘려야 한다는 결과가 나오면 준비 중인 파드의 사용량을 0으로 놓고 다시 계산합니다.

```bars
title: CPU 요청량이 같은 파드 7개 중 하나가 준비 중일 때
rows:
  - { t: 화면에 표시, v: 60, label: "60%", tone: orange }
  - { t: 다시 계산, v: 51, label: "51%", tone: blue }
  - { t: 목표, v: 50, label: "50%", tone: ink }
foot: 늘릴지 판단할 때 일곱 번째 파드의 사용량을 0으로 놓고 요청량만 더합니다.
```

`60 × 6 ÷ 7`은 약 51.43입니다. 쿠버네티스 1.38은 사용률의 소수점 아래를 버려 51%로 판단합니다. 기본 허용 범위 안이니 더 늘리지 않습니다. 화면에는 여섯 파드로 계산한 **60%**가 남습니다.

준비가 끝난 파드 중에도 측정값이 빠진 파드가 있을 수 있습니다. 쿠버네티스 1.38에서 CPU 목표가 50%라면 늘릴 때는 빠진 값을 0으로 잡습니다. 줄일 때는 그 파드가 요청량의 100%를 쓴다고 봅니다. 다시 계산한 뒤 증감 방향이 바뀌면 파드 수를 그대로 둡니다.

## 20%로 떨어졌는데 왜 바로 줄지 않을까

일곱 파드의 측정값이 다 들어왔고 평균이 20%로 떨어졌습니다. 계산하면 `7 × 20 / 50 = 2.8`이니 3개면 됩니다.

기본 설정에서 HPA는 15초마다 파드 수를 계산해 기록합니다. 줄일 때는 **최근 5분 동안 나온 값 중 가장 큰 수**를 고릅니다. 이렇게 지난 기록을 돌아보는 시간을 안정화 구간(stabilization window)이라고 합니다.

```timeline
title: 줄일 때 최근 5분간 가장 큰 권장값을 고르는 예
events:
  - at: 12시 00분
    t: 권장 7개
  - at: 12시 01분
    t: 권장 3개, 유지 7개
    d: 기록에 7개가 남아 있습니다
    tone: orange
  - at: 12시 04분
    t: 권장 5개, 유지 7개
    d: 이 한 번만 5개이고, 그 뒤로는 3개입니다
  - at: 12시 06분
    t: 권장 3개, 현재 5개
    d: 최근 5분의 최댓값은 5개입니다
    tone: blue
  - at: 12시 09분 이후
    t: 권장 3개, 현재 3개
    d: 5개도 구간 밖으로 빠졌습니다
    tone: green
```

처음 3개가 나온 뒤 5분이 지나도 중간에 나온 5개가 남아 있습니다. 그래서 사용률이 떨어진 시각만 가지고는 언제 3개가 될지 알 수 없습니다.

## 한 번에 몇 개까지 바꿀까

늘릴 때는 기본 안정화 구간이 0초입니다. 바로 늘릴 수 있지만 한 번에 늘리는 수에는 제한이 있습니다.

앞에서 파드가 1개일 때 HPA가 7개를 권했습니다. 최대 파드 수는 실습과 같은 10개입니다.

| HPA 설정 (1.38, 최근 15초간 변동 없음) | 현재 | 추가 가능 | 조정 후 최대 |
| --- | ---: | ---: | ---: |
| `spec.behavior` 생략 | 1개 | 3개 | 4개 |
| `spec.behavior` 설정, `scaleUp` 생략 | 1개 | 4개 | 5개 |

`behavior`를 생략하면 현재 수의 2배와 4개 중 큰 값이 **총수**의 상한입니다. `behavior`에 `scaleDown`만 적으면 `scaleUp`에는 [기본 정책](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/apis/autoscaling/v2/defaults.go)이 들어갑니다. 이 정책은 최근 15초 동안 **추가**할 수 있는 수를 제한합니다. 4개와 15초 전 파드 수의 100% 중 큰 값을 씁니다.

아래는 `autoscaling/v2` HPA의 `spec`에서 줄이는 속도만 정한 예입니다. 이 기능은 쿠버네티스 1.23부터 정식으로 지원합니다.

```yaml
behavior:
  scaleDown:
    policies:
    - type: Percent
      value: 10
      periodSeconds: 60
```

이 정책은 60초 전 파드 수의 10%를 올림해 줄일 수 있는 개수를 정합니다. 최근 5분간 가장 큰 권장값이 3개이고 현재 파드는 7개라고 해 봅니다. 최근 60초 내내 7개였다면 `7 × 0.1 = 0.7`을 올려 1개만 줄일 수 있습니다. 그래서 처음에는 6개가 남습니다.

> [!WARNING]
> 사용률이 아예 안 나오면 `kubectl describe hpa php-apache`의 `Events`를 봅니다. 파드에 로그 수집용 컨테이너 `log`를 더하고 그 요청량을 빠뜨렸다면 `FailedGetResourceMetric`과 함께 [`missing request for cpu in container log of Pod ...`](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/podautoscaler/replica_calculator.go#L530) 형식의 오류가 남습니다. 컨테이너 하나라도 `resources.requests.cpu`가 빠지면 파드의 CPU 사용률을 구할 수 없습니다.

실습을 마치면 부하를 보내던 터미널에서 `Ctrl+C`를 누릅니다. 내 PC의 작업 폴더에서 `kubectl delete hpa php-apache`와 `kubectl delete -f php-apache.yaml`로 지웁니다.
