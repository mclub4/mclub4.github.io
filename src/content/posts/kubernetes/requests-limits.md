---
title: "requests와 limits는 쓰이는 곳이 다릅니다"
description: "한 코어 기준 평균 CPU 사용률이 30%인데도 응답이 늦어질 때, 500m이라는 값이 어디에 적혀 있는지부터 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "스케줄러는 요청량(requests)을 기준으로 파드를 배치하고, 리눅스 커널은 CPU가 부족할 때 CPU 요청량에 따라 시간을 나눕니다."
  - "한도(limits)만 적고 별도 기본 요청량이 적용되지 않으면 쿠버네티스는 한도를 요청량으로 씁니다."
  - "CPU 한도에 걸리면 다음 주기까지 기다릴 수 있고, 메모리 한도에 걸려 공간을 확보하지 못하면 커널이 프로세스를 종료할 수 있습니다."
tags: [requests, limits, CPU throttling, OOMKilled, QoS]
needs: [pod-deployment-service, nice-value]
next: [cpu-throttling, qos-eviction, quota-limitrange, scheduler-filter-score]
sources:
  - { t: "Kubernetes 파드와 컨테이너의 자원 관리", u: "https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/" }
  - { t: "Kubernetes 노드의 자원이 부족할 때 파드를 내보내는 순서", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/" }
  - { t: "Kubernetes kubectl set resources 사용법", u: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_set/kubectl_set_resources/" }
  - { t: "리눅스 커널의 CPU 시간 제한과 통계", u: "https://docs.kernel.org/scheduler/sched-bwc.html" }
  - { t: "리눅스 커널의 cgroup v2 자원 제어와 통계", u: "https://docs.kernel.org/admin-guide/cgroup-v2.html" }
---

검색 버튼을 누르면 0.06초(60ms) 만에 결과가 뜨던 사이트가 있습니다. 어느 날부터 똑같은 검색에 0.11초(110ms)가 걸립니다. 한 코어를 기준으로 CPU 사용률은 평균 30%밖에 안 됩니다. 나머지 50ms 동안 서버는 뭘 했을까요?

## CPU를 0.5로 정하면 어떻게 보일까

`kubectl`이 설치된 내 PC에서 Bash로 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 웹 서버 파드 설정을 `pod.yaml`로 저장합니다.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  containers:
    - name: web
      image: nginx
```

내 PC의 같은 폴더에서 CPU 요청량을 0.25, 한도를 0.5로 지정합니다. `--local`을 붙이면 파일을 고치거나 파드를 띄우지 않고 바뀐 설정만 보여 줍니다. 아래는 쿠버네티스 공식 문서의 형식을 따른 예시입니다.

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

`m`은 1,000분의 1입니다. 한 코어가 `1000m`이니 0.25코어는 `250m`, 0.5코어는 `500m`입니다.

두 숫자 가운데 검색을 멈춰 세울 수 있는 쪽은 **limits에 적힌 500m**입니다.

## 60ms짜리 일이 110ms 걸립니다

리눅스에서 쿠버네티스가 CPU 한도를 적용하는 기본 주기는 100ms입니다. 한도가 `500m`이면 한 주기에 100ms × 0.5 = 50ms를 쓸 수 있습니다.

주기가 시작될 때 검색 요청이 하나 들어옵니다. 한 코어에서 다른 일 없이 60ms 동안 계산하면 답이 나옵니다.

```spans
title: 100ms 주기가 시작될 때 한 코어에서 처리하는 검색 한 건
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
foot: 다른 작업이나 이전 주기에서 넘어온 CPU 시간은 없습니다. 한도가 있으면 남은 10ms는 다음 주기에 계산합니다.
```

한도를 둔 쪽은 50ms 만에 이번 주기의 몫을 다 썼습니다. 커널이 다음 주기까지 실행을 막습니다. 이를 **CPU throttling**이라고 합니다.

검색이 200ms마다 한 건씩 들어오면 CPU 사용률은 60 ÷ 200 = 30%입니다. 기다린 50ms는 응답 시간에만 들어갑니다.

## CPU 한도에 걸렸는지 어떻게 알까

리눅스에서 프로세스를 묶어 자원을 관리하는 단위가 cgroup입니다. cgroup v2에서 CPU 제어 기능을 켜면 `cpu.stat`의 `nr_throttled`에 제한 횟수가 쌓입니다.

여기서는 이미 실행 중인 검색 컨테이너가 필요합니다. `grep`을 쓸 수 있고 컨테이너의 cgroup이 `/sys/fs/cgroup`에 보이는 환경입니다.

내 PC에서 `kubectl exec -it <파드 이름> -- sh`로 컨테이너 안에 들어가, 검색 한 건을 처리하기 전과 후에 한 번씩 읽습니다. 그림의 검색 한 건을 커널 문서의 출력 형식에 맞춰 적은 예시입니다.

```console
$ grep '^nr_throttled ' /sys/fs/cgroup/cpu.stat
nr_throttled 0
$ grep '^nr_throttled ' /sys/fs/cgroup/cpu.stat
nr_throttled 1
```

0에서 1로 늘었으니 이 구간에 한 번 제한을 받았습니다. 여러 요청이 겹치면 이 값만으로 어느 요청이 기다렸는지 알 수 없습니다. 상위 그룹의 한도에 걸리면 컨테이너의 값은 그대로일 수도 있습니다.

## requests의 250m은 어디에 쓸까

새 파드를 올릴 노드를 고르는 프로그램이 스케줄러입니다. 노드가 파드에 줄 수 있는 CPU 총량에서 이미 배치한 파드들의 요청량(`requests`)을 뺍니다.

```bars
title: CPU 250m을 요청한 파드를 어디에 놓을 수 있을까
rows:
  - { t: 새 파드 요청량, v: 250, label: 250m, tone: ink }
  - { t: 노드 A의 남은 양, v: 200, label: 200m, tone: orange }
  - { t: 노드 B의 남은 양, v: 400, label: 400m, tone: green }
foot: 이미 배치한 파드의 요청량을 뺀 값입니다. 두 노드 모두 다른 배치 조건을 충족합니다.
```

A의 CPU가 지금 놀고 있어도 예약할 자리는 `200m`뿐입니다. B에는 `400m`이 남아 있어 `250m`을 요청한 파드를 올릴 수 있습니다. 한도인 `500m`까지 확보할 필요는 없습니다.

한도만 적고 별도 기본 요청량이 적용되지 않으면 쿠버네티스는 한도를 요청량으로 복사합니다. 이때는 B에도 자리가 모자랍니다.

| `requests.cpu` | `limits.cpu` | 스케줄러가 보는 요청량 | 위 두 노드 중 배치할 곳 |
| --- | --- | --- | --- |
| `250m` | `500m` | `250m` | B |
| 생략 (별도 기본값 없음) | `500m` | `500m` | 없음 |

파드가 뜬 뒤에도 CPU 요청량은 쓰입니다. 같은 상위 cgroup에 속한 두 파드만 한 코어를 두고 계속 경쟁한다고 해 봅니다. 한도가 없고 요청량이 `250m`, `500m`이면 요청량이 큰 쪽이 CPU 시간을 더 받습니다. cgroup v2에서는 런타임이 요청량을 `cpu.weight`로 바꿉니다. 예전 변환식으로는 10과 20이지만, [runc 1.3.2·crun 1.23부터 쓰는 새 변환식](https://kubernetes.io/blog/2026/01/30/new-cgroup-v1-to-v2-cpu-conversion-formula/)으로는 35와 59(약 1 대 1.7)입니다. 한쪽이 쉬면 다른 쪽이 한 코어를 다 쓸 수 있습니다.

## 메모리도 다음 주기까지 기다릴까

계산을 잠깐 멈춰도 프로그램이 쓰던 메모리는 그대로 남습니다. 메모리가 한도에 이르면 커널은 먼저 비울 수 있는 메모리를 회수합니다. 그래도 부족하면 프로세스를 강제로 끝낼 수 있습니다. 이때 컨테이너가 멈추면 종료 사유에 `OOMKilled`가 보일 수 있습니다.

노드 전체에 메모리가 부족하면 파드를 관리하는 kubelet이 파드를 내보낼 수 있습니다. 이를 퇴거라고 합니다. kubelet은 메모리 요청량을 넘긴 파드를 먼저 고릅니다. 그중 우선순위가 낮은 파드부터 내보냅니다. 우선순위까지 같으면 사용량에서 요청량을 뺀 값이 큰 쪽이 먼저입니다.

쿠버네티스는 CPU와 메모리 설정에 따라 파드에 QoS 등급을 붙입니다. 이 등급으로 퇴거 순서를 짐작할 수는 있습니다. kubelet은 등급순으로 파드를 내보내지 않습니다.

| 등급 | 컨테이너별로만 자원을 설정했을 때의 기준 |
| --- | --- |
| Guaranteed | 모든 컨테이너에서 CPU와 메모리 한도가 각각 0보다 크고 요청량과 같음 |
| BestEffort | 모든 컨테이너에서 CPU와 메모리 요청량과 한도가 모두 없거나 0임 |
| Burstable | 나머지 경우 (앞의 웹 서버) |

## CPU 한도를 둘까, 뺄까

여러 팀이 노드를 함께 쓴다면 통계 작업처럼 오래 계산하는 프로그램에 CPU 한도를 둘 수 있습니다. 검색처럼 응답 시간이 중요한 서비스라면 요청량만 두기도 합니다. 잠깐 일이 몰릴 때 남는 CPU로 계산을 끝낼 수 있기 때문입니다.

내 PC의 같은 폴더에서 원래 `pod.yaml`에 요청량만 지정해 봅니다. 쿠버네티스 공식 문서의 형식을 따른 예시입니다.

```console
$ kubectl set resources --local -f pod.yaml --requests=cpu=0.25 -o yaml
...
    resources:
      requests:
        cpu: 250m
...
```

`limits`가 빠졌습니다. `--local`로 확인했으니 실행 중인 파드는 그대로입니다.

이 확인에는 요청량만 둔 설정으로 시험 환경에 따로 띄운 다른 검색 파드를 씁니다. 상위 그룹까지 CPU 한도가 없어야 합니다. 앞과 같이 컨테이너 안에 들어가 같은 검색을 처리하기 전과 후에 다시 읽습니다. 아래는 커널 문서의 형식을 따른 예시입니다.

```console
$ grep '^nr_throttled ' /sys/fs/cgroup/cpu.stat
nr_throttled 0
$ grep '^nr_throttled ' /sys/fs/cgroup/cpu.stat
nr_throttled 0
```

제한 횟수가 늘지 않았습니다. 앞의 그림처럼 코어가 비어 있다면 50ms를 기다릴 필요가 없습니다. 응답 시간은 110ms에서 60ms로 줄어듭니다.

## 처음에는 얼마로 잡을까

바쁜 시간대를 포함해 일정한 간격으로 평균 CPU 사용량을 잽니다. 여기서는 측정값 100개를 작은 순서로 늘어놓고 95번째 값을 95백분위수(p95)로 씁니다. 가장 바쁜 다섯 구간을 빼고 나머지 구간의 사용량에 맞추려면 p95를 요청량 후보로 삼습니다.

한도가 없을 때 검색이 200ms마다 한 건씩 들어옵니다. 200ms씩 재면 매번 60ms를 쓰니 p95는 `300m`입니다. 검색 시작에 맞춰 100ms씩 재면 `600m`과 `0m`이 번갈아 나와 p95는 `600m`입니다. 같은 일을 두 구간에 30ms씩 고르게 나눠 하면 100ms씩 재도 p95는 `300m`입니다.

시험 환경에서 요청량을 바꿔 가며 다른 파드와 CPU를 두고 경쟁할 때도 목표 응답 시간을 지키는지 봅니다. 다음에는 요청량을 고정하고 한도만 바꿉니다. 검색이 몰릴 때 제한 횟수와 응답 시간이 함께 늘어나는지 봅니다.

> [!WARNING]
> 이미 CPU 한도에 자주 걸린다면 사용량 그래프에는 기다리는 동안 필요했던 CPU가 빠집니다. 이때 잰 p95로는 필요한 요청량을 낮게 잡을 수 있습니다.
