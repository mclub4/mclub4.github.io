---
title: "liveness probe가 멀쩡한 서비스를 죽일 때"
description: "재고 DB가 10초 동안 느려졌을 때 liveness 검사 세 번이 어떻게 쇼핑몰 앱의 재시작으로 이어지는지 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "liveness에는 앱을 다시 띄우면 해결될 문제만 넣습니다."
  - "여러 파드가 liveness에서 같은 DB를 조회하다 연속 실패 기준에 이르면 재시작 정책에 따라 앱이 한꺼번에 다시 뜰 수 있습니다."
  - "startup을 설정하면 처음 성공할 때까지 liveness와 readiness 검사를 미룹니다."
tags: [liveness probe, readiness probe, startup probe, kubelet, 컨테이너 재시작]
needs: [pod-status]
next: [graceful-shutdown-502, retry-storm, health-check-fail-open]
sources:
  - { t: "Kubernetes 문서: Liveness, Readiness, and Startup Probes", u: "https://kubernetes.io/docs/concepts/workloads/pods/probes/" }
  - { t: "Kubernetes 실습: Configure Liveness, Readiness and Startup Probes", u: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/" }
  - { t: "kubelet 소스: 검사 간격과 연속 실패 횟수", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/prober/worker.go" }
  - { t: "Kubernetes 문서: EndpointSlice의 준비 상태", u: "https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/" }
  - { t: "Kubernetes 블로그: TCP 연결 단위로 부하를 나누는 방식", u: "https://kubernetes.io/blog/2018/11/07/grpc-load-balancing-on-kubernetes-without-tears/" }
---

쇼핑몰에서 상품 설명은 바로 뜨는데 재고만 늦게 보입니다. 재고를 저장한 데이터베이스(DB)가 10초 동안 느려졌습니다. 그런데 DB가 제 속도를 되찾고도 한동안 상품 설명조차 뜨지 않습니다. 쇼핑몰 앱을 여러 곳에 띄워 뒀는데 하나같이 다시 켜지는 중입니다.

## 누가 앱을 껐을까

쿠버네티스에서 파드 안의 컨테이너를 관리하는 프로그램이 kubelet입니다. kubelet이 앱 상태를 주기적으로 확인하는 검사를 probe라고 합니다. 그중 liveness probe는 앱을 다시 띄워야 할지 판단하는 검사입니다.

재시작 횟수가 늘었다면 파드에 남은 기록부터 봅니다. 쿠버네티스 공식 실습에서는 파일을 읽을 수 있는지 검사합니다. 컨테이너 안에서 30초 뒤에 파일을 지우면 검사가 실패합니다.

내 PC에서 `kubectl config get-contexts`로 현재 클러스터와 네임스페이스를 확인합니다. 실습용으로 비워 둔 곳에서만 진행합니다. 내 PC의 빈 폴더에 [공식 실습 파일](https://raw.githubusercontent.com/kubernetes/website/main/content/en/examples/pods/probe/exec-liveness.yaml)을 `exec-liveness.yaml`로 저장합니다. 그 폴더에서 `kubectl create -f exec-liveness.yaml`로 파드를 만듭니다.

내 PC에서 `kubectl get pod liveness-exec`로 `RESTARTS`를 봅니다. 횟수가 늘면 같은 PC에서 이유를 확인합니다. 공식 실습 출력에서 재시작 메시지만 골랐습니다.

```console
$ kubectl describe pod liveness-exec | grep -o 'Container .* failed liveness probe.*'
Container liveness failed liveness probe, will be restarted
```

첫 번째 `liveness`는 컨테이너 이름입니다. **failed liveness probe** 뒤에 `will be restarted`가 보입니다. kubelet이 검사 실패로 재시작을 결정했다는 뜻입니다.

직접 만든 실습 파드라면 확인을 마친 뒤 내 PC에서 `kubectl delete pod liveness-exec`로 지웁니다.

## 10초 사이에 몇 번이나 검사했을까

쇼핑몰 앱은 `/healthz`로 요청을 받으면 DB에서 재고를 한 건 읽고 나서 답합니다. 그런데 이 주소로 liveness probe를 보낸 kubelet은 기본 설정에서 1초만 기다립니다.

검사 한 번에 기다릴 시간은 `timeoutSeconds`로 정합니다. 검사 간격인 `periodSeconds`는 기본 10초입니다. 재시작을 결정할 연속 실패 횟수인 `failureThreshold`는 기본 3입니다.

쇼핑몰에서는 앱이 멈추면 빨리 알아채려고 검사 간격만 2초로 줄였습니다. 아래 그림에서 0초는 DB가 느려진 순간이자 검사를 시작한 시점입니다. 직전 검사는 성공했습니다.

```spans
title: 재고 DB가 10초 동안 느려졌을 때의 liveness 검사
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
foot: 빨간 막대는 1초 안에 답이 오지 않은 검사입니다. 세 번 연속 실패하면 재시작을 결정합니다.
```

2초 간격이면 4초에 시작한 세 번째 검사가 5초에 실패합니다. 이때 kubelet이 재시작을 결정합니다. 같은 DB를 쓰는 파드들은 검사 시각이 조금씩 달라도 10초 안에 모두 세 번씩 실패할 수 있습니다.

기본 간격이면 두 번째 검사는 DB가 제 속도를 되찾은 10초에 시작합니다. 이때 1초 안에 답이 오면 연속 실패 횟수는 0으로 돌아갑니다.

## 다시 띄우면 나아질까

앱 안에서 두 작업이 서로 상대가 끝나기만 기다리다 멈추는 경우가 있습니다. 이런 교착 상태는 앱을 다시 띄우면 풀릴 수 있습니다. 반면 쇼핑몰 앱을 몇 번 껐다 켜도 재고 DB가 빨라지지는 않습니다.

검사할 항목을 고를 때는 **실패하면 어떤 조치를 할지**부터 정합니다. 아래는 컨테이너가 끝나면 다시 띄우도록 설정한 파드의 예입니다.

| 검사 | 무엇을 확인하나 | 정해진 횟수만큼 연속 실패하면 |
| --- | --- | --- |
| startup | 앱이 초기화를 마쳤나 | 컨테이너를 다시 띄웁니다 |
| readiness | 지금 요청을 받을 준비가 됐나 | 컨테이너는 계속 돌고 파드의 `Ready`는 `False`가 됩니다 |
| liveness | 앱이 계속 일을 처리하고 있나 | 컨테이너를 다시 띄웁니다 |

startup을 설정하면 처음 한 번 성공할 때까지 나머지 두 검사는 시작하지 않습니다. 큰 파일을 읽어 들이느라 앱이 늦게 켜진다면 startup에만 시간을 넉넉히 줍니다.

쿠버네티스 서비스(Service)는 기본적으로 준비된 파드 중에서 새 TCP 연결을 받을 파드를 고릅니다. `Ready`가 `False`로 바뀐 파드는 그 결과가 반영되면 **새 연결** 대상에서 빠집니다. 이미 열어 둔 연결로는 새 HTTP 요청이 더 올 수 있습니다.

## 검사 주소를 나눕니다

다음은 8080번 포트에서 요청을 받는 쇼핑몰 앱의 설정 예입니다. 파드의 `spec.containers` 아래에서 `image`와 같은 깊이에 둡니다.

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
  periodSeconds: 10
  failureThreshold: 3
livenessProbe:
  httpGet:
    path: /livez
    port: 8080
  timeoutSeconds: 1
  periodSeconds: 10
  failureThreshold: 3
```

앱 코드도 함께 바꿉니다. 초기화를 마치면 `/livez`는 재고를 조회하지 않고 200을 돌려줍니다.

검사 주소만 바꾼 효과는 두 파드를 견주면 보입니다. 두 파드 모두 liveness 간격을 그림과 같은 2초로 두고, 하나는 `/healthz`를, 하나는 `/livez`를 검사합니다. DB가 10초 동안 느려지면 `/healthz` 파드는 그림처럼 5초에 재시작이 결정됩니다. `/livez`는 DB를 조회하지 않아 매번 1초 안에 답하므로 이 파드에는 재시작 기록이 남지 않습니다.

검사 전용 스레드를 따로 두면 상품 스레드가 모두 교착 상태에 빠져도 검사는 성공합니다. 그래서 이 앱은 상품 요청을 처리하는 스레드가 `/livez`에도 답하게 합니다. 이 스레드들이 모두 멈추면 `/livez`도 1초 안에 답하지 못합니다.

`/readyz`는 상품 설명을 보여 줄 수 있으면 200을 돌려줍니다. 파일을 다시 읽느라 상품을 하나도 보여 줄 수 없으면 503을 돌려줍니다. kubelet은 HTTP 응답 코드가 200 이상 400 미만이면 검사가 성공했다고 봅니다.

위 설정은 readiness의 기본값인 10초 간격과 연속 실패 3회를 그대로 씁니다. 준비된 파드가 0초에 503을 보내도 파일을 5초 만에 다 읽으면 10초에는 200을 보냅니다. 파드는 계속 준비 상태입니다. 0초, 10초, 20초에 연달아 503을 보내면 세 번째에 `Ready`가 `False`로 바뀝니다.

재고를 모를 때는 재고 칸에만 ‘잠시 후 다시 확인해 주세요’라고 표시합니다. 그러면 `/readyz`에서도 재고 조회를 뺄 수 있습니다.

> [!WARNING]
> 여러 파드가 readiness에서 같은 DB를 조회하면 DB 장애 때 한꺼번에 검사에 실패할 수 있습니다. 기본 설정의 Service에 모든 파드의 준비 상태가 `False`로 반영되면 새 연결을 받을 파드가 남지 않습니다.

## 요청이 몰리면 검사 응답도 늦어집니다

상품 요청이 몰려 스레드가 모두 바쁘면 `/livez`도 차례를 기다립니다. 이때는 답을 만드는 시간보다 기다리는 시간이 더 길 수 있습니다.

```cycle
title: 초당 요청 600건을 파드 3개가 고르게 나눠 받는다면
center: 초당 600건
tone: red
steps:
  - 검사 응답 지연 | 한 파드에서 liveness가 3번 연속 시간 초과
  - 컨테이너 재시작 | 요청을 받을 파드가 2개로 줄어듭니다
  - 한 파드에 초당 300건 | 초당 200건에서 100건씩 늘어납니다
  - 대기 시간 증가 | 남은 파드에서도 검사 요청이 밀립니다
```

시험 환경에서 요청을 늘렸다 줄이면서 상품 페이지와 `/livez`의 응답 시간을 함께 잽니다. 앱이 회복하기 전에 세 번째 검사가 실패하면 `timeoutSeconds`나 `failureThreshold`를 늘려 봅니다. 같은 부하로 다시 시험합니다. 앱이 재시작 없이 밀린 일을 끝내는지, 응답 시간이 평소 수준으로 돌아오는지 봅니다.
