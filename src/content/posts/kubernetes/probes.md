---
title: "liveness probe가 멀쩡한 서비스를 죽일 때"
description: "DB가 10초 동안 느려졌을 때 검사 간격에 따라 모든 파드에서 앱이 재시작할 수 있습니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "liveness는 앱을 다시 띄우면 나을 때만 실패해야 합니다. 여기에 DB 조회를 넣으면 DB 하나가 느려져도 모든 파드에서 앱이 재시작할 수 있습니다."
  - "새 요청을 받을 수 있는지는 readiness로 확인합니다. 앱이 처음 켜질 때는 startup이 성공할 때까지 나머지 두 검사를 미룹니다."
tags: [liveness probe, readiness probe, startup probe, kubelet, 컨테이너 재시작]
needs: [pod-status]
next: [graceful-shutdown-502, retry-storm]
sources:
  - { t: "Kubernetes 문서: Liveness, Readiness, and Startup Probes", u: "https://kubernetes.io/docs/concepts/workloads/pods/probes/" }
  - { t: "Kubernetes 실습: Configure Liveness, Readiness and Startup Probes", u: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/" }
  - { t: "kubelet 소스: 검사 간격과 연속 실패 횟수", u: "https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/kubelet/prober/worker.go" }
  - { t: "HubSpot 장애 보고서: 2024년 8월과 9월에 요청이 남은 파드로 몰린 이유", u: "https://hubspot.engineering/blog/hubspot-incident-sept25/" }
---

쇼핑몰에서 상품 설명은 바로 뜨는데 재고만 늦게 보입니다. 재고를 저장한 데이터베이스(DB)가 10초 동안 느려졌습니다. 그런데 DB가 제 속도를 되찾고도 한동안 상품 설명조차 뜨지 않습니다. 쇼핑몰 앱을 여러 곳에 띄워 뒀는데 하나같이 다시 켜지는 중입니다.

## 누가 앱을 껐을까

쿠버네티스에서 파드 안의 컨테이너를 관리하는 프로그램이 kubelet입니다. kubelet이 앱의 상태를 알아보려고 주기적으로 하는 검사를 probe라고 합니다.

재시작 횟수가 늘었다면 파드에 남은 기록부터 봅니다. 쿠버네티스 공식 실습에서 재시작 이유만 골라 보면 이런 문장이 나옵니다.

```console
$ kubectl describe pod liveness-exec | grep -o 'Container .* failed liveness probe.*'
Container liveness failed liveness probe, will be restarted
```

여기서 첫 번째 `liveness`는 실습용 컨테이너의 이름입니다. 눈여겨볼 곳은 **failed liveness probe**입니다. kubelet이 검사 결과를 보고 컨테이너를 다시 띄우기로 했다는 뜻입니다.

## 10초 사이에 몇 번이나 검사했을까

쇼핑몰 앱은 `/healthz`로 요청을 받으면 DB에서 재고를 한 건 읽습니다. 조회가 끝나야 답을 보냅니다. 그런데 이 주소로 liveness probe를 보낸 kubelet은 기본 설정에서 1초만 기다립니다.

검사 한 번에 얼마나 기다릴지는 `timeoutSeconds`로 정합니다. 검사 간격인 `periodSeconds`는 기본 10초입니다. 몇 번 연속 실패해야 재시작을 결정할지 정하는 `failureThreshold`는 기본 3입니다.

쇼핑몰에서는 앱이 멈추면 빨리 알아채려고 검사 간격만 2초로 줄였습니다. 아래 그림에서 0초는 DB가 느려진 뒤 처음으로 검사를 시작한 시점입니다. 직전 검사까지는 정상이었습니다.

```spans
title: DB가 10초 동안 느려지면 검사 몇 번이 실패할까
axis: { from: 0, to: 10, step: 2, unit: 초 }
rows:
  - t: DB 지연
    bars:
      - { from: 0, to: 10, t: 재고 조회에 1초 넘게 걸림, tone: orange }
  - t: 2초 간격
    bars:
      - { from: 0, to: 1, t: "1", tone: red }
      - { from: 2, to: 3, t: "2", tone: red }
      - { from: 4, to: 5, t: "3", tone: red }
  - t: 기본 10초 간격
    bars:
      - { from: 0, to: 1, t: "1", tone: red }
foot: 빨간 막대는 답을 기다리다 시간이 다 된 검사입니다. 숫자는 연속 실패 횟수입니다.
```

2초 간격이면 4초에 시작한 세 번째 검사가 5초에 실패합니다. 파드마다 검사 시작 시각이 조금씩 달라도 10초 안에 모두 세 번씩 실패할 수 있습니다. 어느 파드에서 물어봐도 같은 DB가 답을 늦게 주기 때문입니다.

기본 간격이면 두 번째로 물어볼 때 이미 DB가 정상입니다. 검사에 성공하면 연속 실패 횟수는 0으로 돌아갑니다.

## 다시 띄우면 나아질까

앱 안에서 두 작업이 서로 상대가 끝나기만 기다리면 둘 다 영영 멈출 수 있습니다. 이런 상태를 교착 상태라고 합니다. 이때는 앱을 다시 띄우면 막힌 작업을 풀 수 있습니다. 반면 쇼핑몰 앱을 몇 번 껐다 켜도 재고 DB가 빨라지지는 않습니다.

검사할 항목을 고를 때는 **실패하면 어떤 조치를 할지**부터 정합니다. 아래는 컨테이너가 끝나면 다시 띄우도록 설정한 파드의 예입니다.

| 검사 | 무엇을 확인하나 | 정해진 횟수만큼 연속 실패하면 |
| --- | --- | --- |
| startup | 앱이 초기화를 마쳤나 | 컨테이너를 다시 띄웁니다 |
| readiness | 지금 새 요청을 받을 수 있나 | 서비스가 이 파드로 새 요청을 보내지 않습니다 |
| liveness | 앱이 계속 일을 처리하고 있나 | 컨테이너를 다시 띄웁니다 |

startup을 설정하면 처음 한 번 성공할 때까지 나머지 두 검사는 시작하지 않습니다. 큰 파일을 읽어 들이느라 앱이 늦게 켜진다면 startup에만 시간을 넉넉히 줍니다.

## 검사 주소를 나눕니다

다음은 쇼핑몰 앱의 컨테이너 설정 중 일부입니다. startup은 2초마다 검사하고 30번 연속 실패하면 앱을 다시 띄웁니다. 앱이 켜지면 liveness는 10초마다 검사하고 3번 연속 실패하면 다시 띄웁니다.

```yaml
startupProbe:
  httpGet:
    path: /livez
    port: 8080
  periodSeconds: 2
  failureThreshold: 30
readinessProbe:
  httpGet:
    path: /readyz
    port: 8080
livenessProbe:
  httpGet:
    path: /livez
    port: 8080
  timeoutSeconds: 1
  periodSeconds: 10
  failureThreshold: 3
```

앱 코드도 함께 바꿉니다. 초기화를 마친 앱은 `/livez`로 요청이 오면 DB를 거치지 않고 바로 200을 돌려줍니다.

`/readyz`에서는 상품 설명을 담은 파일을 다 읽었는지 확인합니다. 파일을 다시 읽는 동안 상품을 하나도 보여 줄 수 없다면 그동안은 503을 돌려줍니다. kubelet은 HTTP 응답 코드가 200 이상 400 미만이면 검사에 성공했다고 봅니다.

이 쇼핑몰은 재고를 몰라도 상품 설명을 보여 줄 수 있습니다. 재고 칸에만 ‘잠시 후 다시 확인해 주세요’라고 표시한다면 두 검사에서 모두 재고 조회를 빼도 됩니다.

> [!WARNING]
> DB가 꼭 필요해서 readiness에 넣더라도 모든 파드가 같은 DB를 쓰는지 확인합니다. DB 연결이 끊기면 새 요청을 받을 파드가 하나도 남지 않을 수 있습니다.

## DB를 빼도 바쁠 때는 늦습니다

앱에서 요청을 처리할 자리가 다 찼다면 `/livez`도 차례를 기다립니다. 이때는 답을 만드는 데 걸리는 시간보다 기다리는 시간이 더 길 수 있습니다.

```cycle
title: 초당 요청 600건을 파드 3개가 고르게 나눠 받는다면
center: 초당 600건
tone: red
steps:
  - 검사 응답 지연 | 한 파드에서 연속으로 시간 초과
  - 컨테이너 재시작 | 요청을 받을 파드가 2개로 줄어듭니다
  - 파드마다 300건 | 초당 200건에서 100건씩 늘어납니다
  - 대기 시간 증가 | 남은 파드에서도 검사 요청이 밀립니다
```

이럴 때는 시험 환경에서 요청을 늘려 가며 상품 페이지와 `/livez`의 응답 시간을 함께 잽니다. 요청을 줄였을 때 앱이 재시작 없이 밀린 일을 끝내는지도 봅니다. 앱이 스스로 회복하기 전에 세 번째 검사가 실패한다면 `timeoutSeconds`나 `failureThreshold`를 늘려 다시 시험합니다.
