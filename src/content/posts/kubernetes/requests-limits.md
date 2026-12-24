---
title: "requests와 limits는 쓰이는 곳이 다릅니다"
description: "CPU 사용률이 30%인데도 응답이 늦어질 때, 500m이라는 값이 어디에 적혀 있는지부터 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "스케줄러는 requests만큼 자리가 남은 노드를 찾고, 커널은 CPU가 모자랄 때 CPU 요청량에 비례해 시간을 나눕니다."
  - "커널은 limits로 사용량을 제한합니다. CPU 시간을 다 쓰면 다음 주기까지 기다리고, 메모리가 한도에 이르면 프로세스가 강제 종료될 수 있습니다."
tags: [requests, limits, CPU throttling, OOMKilled, QoS, VPA]
needs: [pod-deployment-service, nice-value]
next: [cpu-throttling, probes, gpu-sharing]
sources:
  - { t: "Kubernetes 파드와 컨테이너의 자원 관리", u: "https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/" }
  - { t: "kubelet 소스 코드의 CPUCFSQuotaPeriod 기본값", u: "https://github.com/kubernetes/kubernetes/blob/master/pkg/kubelet/apis/config/types.go" }
  - { t: "리눅스 커널의 CPU 시간 제한과 통계", u: "https://docs.kernel.org/scheduler/sched-bwc.html" }
  - { t: "Kubernetes 파드의 QoS 등급", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/" }
  - { t: "Kubernetes의 Vertical Pod Autoscaler", u: "https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/" }
---

검색 버튼을 누르면 0.06초(60ms) 만에 결과가 뜨던 사이트가 있습니다. 어느 날부터 똑같은 검색에 0.11초(110ms)가 걸립니다. CPU 사용률은 평균 30%밖에 안 됩니다. 나머지 50ms 동안 서버는 뭘 했을까요?

## CPU를 0.5로 정하면 어떻게 보일까

웹 서버 컨테이너가 하나 들어 있는 파드 설정 파일을 `pod.yaml`이라고 하겠습니다. 여기에 CPU 요청량을 0.25, 한도를 0.5로 적어 봅니다. `--local`을 붙이면 서버에 보내지 않고 결과만 볼 수 있습니다.

```console
$ kubectl set resources --local -f pod.yaml --requests=cpu=0.25 --limits=cpu=0.5 -o yaml
...
    resources:
      limits:
        cpu: 500m
      requests:
        cpu: 250m
...
```

0.5가 `500m`으로 바뀌었습니다. 여기서 `m`은 1,000분의 1을 뜻합니다. CPU 한 코어가 `1000m`이니 `500m`은 0.5코어입니다.

두 숫자 가운데 검색을 멈춰 세울 수 있는 쪽은 **limits에 적힌 500m**입니다.

## 60ms짜리 일이 110ms 걸립니다

리눅스 커널은 컨테이너가 CPU를 쓸 수 있는 시간을 주기마다 정해 줍니다. 쿠버네티스의 기본 주기는 100ms입니다. 한도가 `500m`이면 100ms마다 CPU 시간 50ms를 쓸 수 있습니다.

마침 주기가 시작될 때 검색 요청이 하나 들어왔습니다. 한 코어에서 60ms 동안 계산하면 답이 나옵니다. 다른 일은 없고 코어도 비어 있습니다.

```spans
title: 같은 검색 요청을 한 코어에서 처리할 때
axis: { from: 0, to: 120, step: 20, unit: ms }
rows:
  - t: 한도 없음
    bars:
      - { from: 0, to: 60, t: 계산, tone: green }
  - t: 한도 500m
    bars:
      - { from: 0, to: 50, t: 계산, tone: green }
      - { from: 50, to: 100, t: 대기, tone: orange }
      - { from: 100, to: 110, t: "10", tone: green }
foot: 맨 오른쪽의 짧은 초록색 구간에서 남은 10ms만큼 계산합니다.
```

계산을 시작한 지 50ms 만에 이번 주기의 몫을 다 썼습니다. 커널은 다음 주기가 시작될 때까지 실행을 막습니다. 이렇게 CPU 사용 시간을 제한하는 일을 **CPU throttling**이라고 합니다.

이런 요청이 200ms마다 하나씩 온다면 어떨까요? 한 코어를 기준으로 200ms 중 60ms만 일하니 사용률은 30%입니다. 기다린 50ms는 응답 시간에는 들어가지만 CPU 사용 시간에는 들어가지 않습니다.

실제로 이 때문에 느려졌는지 보려면 컨테이너의 `cpu.stat`에서 `nr_throttled`를 봅니다. 커널이 CPU 사용을 제한한 횟수입니다. 응답이 늦어진 시간대에 이 값도 함께 늘었는지 확인합니다.

## requests의 250m은 어디에 쓸까

스케줄러는 새 파드를 어느 노드에 올릴지 고르는 프로그램입니다. 이때 쓰는 예약 값이 `requests`입니다. 노드마다 파드에 줄 수 있는 CPU 총량이 정해져 있습니다. 여기서 이미 배치한 파드들의 요청량을 빼면 새 파드에 줄 수 있는 양이 나옵니다.

```bars
title: CPU 250m을 요청한 파드를 어디에 놓을 수 있을까
rows:
  - { t: 새 파드 요청량, v: 250, label: 250m, tone: ink }
  - { t: 노드 A의 남은 양, v: 200, label: 200m, tone: orange }
  - { t: 노드 B의 남은 양, v: 400, label: 400m, tone: green }
foot: 두 노드 모두 메모리는 충분하다고 가정합니다.
```

A의 CPU가 지금 놀고 있어도 예약할 자리는 `200m`뿐입니다. B에는 `400m`이 남아 있어 이 파드를 올릴 수 있습니다. 한도인 `500m`까지 확보할 필요는 없습니다.

파드가 뜬 뒤에도 CPU 요청량은 쓰입니다. 요청량이 각각 `250m`, `500m`인 파드 둘이 한 코어를 두고 계속 경쟁합니다. 둘 다 CPU 한도가 없다면 커널은 대략 1 대 2로 시간을 나눕니다. 한쪽이 쉬면 다른 쪽이 한 코어를 다 써도 됩니다.

## 메모리도 다음 주기까지 기다릴까

계산을 잠깐 멈춰도 프로그램이 쓰던 메모리는 그대로 남습니다. 메모리가 한도에 이르면 커널은 먼저 비울 수 있는 메모리를 회수합니다. 그래도 부족하면 프로세스를 강제로 끝낼 수 있습니다. 이때 컨테이너가 종료되면 파드 상태의 종료 사유에 `OOMKilled`가 보입니다.

쿠버네티스는 CPU와 메모리 설정에 따라 파드에 QoS 등급을 붙입니다. 노드에 자원이 모자라 파드를 내보낼 때 이 등급이 영향을 줍니다. 컨테이너별로만 자원을 설정할 때 기준은 다음과 같습니다.

| 등급 | 파드 안의 컨테이너 설정 |
| --- | --- |
| Guaranteed | 모든 컨테이너에 CPU와 메모리 한도가 있고, 자원마다 요청량과 한도가 같음 |
| BestEffort | 모든 컨테이너에서 CPU와 메모리 요청량 및 한도를 생략함 |
| Burstable | 위 두 조건에 들지 않는 경우 (앞의 웹 서버) |

## CPU 한도를 둘까, 뺄까

여러 팀이 노드를 함께 쓰고 한 작업이 CPU를 얼마나 쓸지 미리 정해야 한다면 한도를 둡니다. 예를 들어 통계 프로그램이 끝없이 계산을 반복해도 다른 파드가 쓸 CPU를 남겨 둘 수 있습니다.

검색처럼 응답 시간이 중요한 서비스라면 CPU 요청량만 두고 한도를 빼기도 합니다. 잠깐 일이 몰렸을 때 남는 CPU로 계산을 끝낼 수 있기 때문입니다. 시험 환경에서 같은 요청을 보내면서 한도를 풀었을 때 대기 시간이 줄어드는지 봅니다.

## 처음에는 얼마로 잡을까

바쁜 시간대를 포함해 일정한 간격으로 컨테이너의 CPU 사용량을 잽니다. 측정값 100개를 작은 순서로 늘어놓고 95번째 값을 봅니다. 이 값이 95백분위수(p95)입니다. 우선 CPU 요청량을 p95로 잡고 부하를 주면서 응답 시간을 확인합니다.

VPA(Vertical Pod Autoscaler)는 사용 기록을 보고 컨테이너별 요청량을 추천해 줍니다. VPA를 설치했다면 자동 조정을 끄고 추천값만 받아 비교해도 됩니다.

실행 중인 파드를 다시 만들지 않고 CPU와 메모리 설정을 바꾸는 in-place resize는 쿠버네티스 1.35에서 정식 기능이 됐습니다.

> [!WARNING]
> 이미 CPU 제한에 자주 걸린다면 사용량 그래프에는 기다리는 동안 필요했던 CPU가 빠져 있습니다. 그때 잰 p95를 그대로 한도로 쓰면 같은 지연이 반복될 수 있습니다.
