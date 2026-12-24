---
title: "배포할 때마다 502가 몇 개씩 나는 이유"
description: "새 파드가 준비됐는데도 옛 파드로 요청이 가는 이유와 앱을 안전하게 끄는 순서를 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "앱이 먼저 꺼지고 로드밸런서가 뒤늦게 파드를 목록에서 빼면, 그사이에 들어온 요청은 502로 끝날 수 있습니다."
  - "preStop에서 잠깐 기다리는 동안에는 새 요청도 받습니다."
  - "SIGTERM을 받은 앱이 새 요청을 그만 받고 이미 받은 요청에 응답한 뒤 종료하도록 설정합니다."
tags: [롤링 배포, "502", preStop, SIGTERM, keepalive, EndpointSlice]
needs: [probes, signals]
next: [deploy-strategies, cluster-ip]
sources:
  - { t: "Kubernetes 파드 종료 순서와 유예 시간", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/" }
  - { t: "Kubernetes 튜토리얼의 종료 중인 파드와 엔드포인트", u: "https://kubernetes.io/docs/tutorials/services/pods-and-endpoint-termination-flow/" }
  - { t: "Kubernetes 기능별 기본값과 버전, PodLifecycleSleepAction", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/" }
  - { t: "Infraspec의 배포 중 AWS ALB 502 원인 조사", u: "https://www.infraspec.dev/blog/argo-rollout-aws-alb/" }
  - { t: "Docker의 CMD와 ENTRYPOINT 형식에 따른 시그널 전달", u: "https://docs.docker.com/reference/build-checks/json-args-recommended/" }
---

새 버전을 배포할 때마다 몇몇 사용자에게는 주문 내역 대신 502 오류가 뜹니다. 새로 고침을 누르면 금세 페이지가 뜹니다. 서비스가 끊기지 않게 서버를 한 대씩 바꿨는데, 왜 이런 일이 생길까요?

## 실패한 요청은 어느 파드로 갔을까

쿠버네티스에서는 앱을 파드 단위로 띄웁니다. 배포할 때 새 파드를 띄우고 옛 파드를 조금씩 줄이는 방식을 롤링 배포라고 합니다. 새 파드가 요청을 받을 준비를 마친 뒤에 옛 파드를 하나 끄는 경우를 보겠습니다.

여러 파드에 요청을 나눠 주는 장치가 로드밸런서입니다. 여기서는 로드밸런서가 파드 주소로 직접 요청을 보냅니다. 이때 502는 로드밸런서가 뒤쪽 서버에서 제대로 된 응답을 받지 못했다는 뜻입니다.

먼저 로드밸런서의 요청 기록에서 502가 찍힌 줄을 찾습니다. 그 줄에 남은 목적지 주소가 **새 파드와 옛 파드 중 어느 쪽인지** 봅니다. 배포 중에 난 502를 조사한 공개 보고서에도 이 단서가 나옵니다. 로드밸런서가 실패한 요청을 옛 파드로 보냈습니다.

## 파드를 지우면 두 일이 나란히 시작됩니다

파드가 도는 컴퓨터를 노드라고 합니다. 노드에서 파드를 관리하는 프로그램이 kubelet입니다. 파드 삭제 요청이 들어오면 kubelet은 컨테이너를 끄는 절차를 시작합니다. 보통은 컨테이너 실행을 맡은 프로그램이 앱에 종료 신호인 SIGTERM을 보냅니다.

한편 쿠버네티스는 요청을 보낼 주소 목록도 고칩니다. 이때 주소 하나를 엔드포인트라고 하고, 주소와 상태를 묶어 둔 목록을 EndpointSlice라고 합니다. 쿠버네티스 공식 예제에서 종료 중인 파드 한 개만 보겠습니다.

```console
$ kubectl get endpointslice -o json nginx-service-6tjbr
...
            "conditions": {
                "ready": false,
                "serving": true,
                "terminating": true
            },
...
```

종료 절차가 시작됐는데도(`terminating: true`) 주소가 아직 목록에 있습니다. `ready: false`는 새 요청을 보낼 때 이 주소를 빼라는 뜻입니다. 그런데 바로 아래는 `serving: true`입니다. 앱은 아직 요청을 처리할 수 있다고 보고한 상태입니다.

쿠버네티스가 목록을 고쳐도 각 노드와 로드밸런서가 그 내용을 반영하기까지는 시간이 걸립니다. **kubelet은 그 일이 끝날 때까지 기다리지 않습니다.** 앱이 먼저 꺼지면 로드밸런서는 한동안 꺼진 앱에 연결을 시도합니다.

```seq
title: 새 파드가 준비됐는데도 첫 요청만 실패하는 경우
actors: [브라우저, 로드밸런서, 옛 파드, 새 파드]
msgs:
  - { note: 앱이 연결을 받지 않음, at: 옛 파드 }
  - { from: 브라우저, to: 로드밸런서, t: 페이지 열기 }
  - { from: 로드밸런서, to: 옛 파드, t: 연결 시도, lost: true, tone: red }
  - { from: 로드밸런서, to: 브라우저, t: 502, tone: red }
  - { note: 옛 주소 제외, at: 로드밸런서 }
  - { from: 브라우저, to: 로드밸런서, t: 새로 고침 }
  - { from: 로드밸런서, to: 새 파드, t: 페이지 요청 }
  - { from: 새 파드, to: 로드밸런서, t: 200 OK, tone: green }
  - { from: 로드밸런서, to: 브라우저, t: 200 OK, tone: green }
```

이 경우에는 옛 파드의 앱 로그를 아무리 찾아도 첫 요청이 없습니다. 연결부터 실패했으니 앱은 요청을 읽을 기회조차 없었습니다.

## 신호를 보내기 전에 잠깐 기다립니다

`preStop`은 kubelet이 컨테이너에 종료 신호를 보내기 전에 할 일을 적는 자리입니다. 파드 설정의 `spec` 아래에 다음과 같이 적으면 신호를 5초 늦춥니다. 이 5초 동안 앱은 평소처럼 새 요청도 받습니다.

```yaml
spec:
  terminationGracePeriodSeconds: 30
  containers:
    - name: web
      image: example.com/web:v2
      lifecycle:
        preStop:
          sleep:
            seconds: 5
```

쿠버네티스 1.30부터 `sleep` 동작이 기본으로 켜졌습니다. kubelet이 기다리므로 컨테이너 안에 `sleep` 명령이 없어도 됩니다.

그런데 5초가 거의 다 지났을 때 오래 걸리는 요청이 하나 들어오면 어떻게 될까요?

```spans
title: 4초째에 받은 요청을 18초째에 끝내는 예
axis: { from: 0, to: 30, step: 5, unit: 초 }
rows:
  - t: 종료 유예 시간
    bars: [{ from: 0, to: 30, t: 30초, tone: blue }]
  - t: preStop
    bars: [{ from: 0, to: 5, t: 대기, tone: orange }]
  - t: 마지막 요청
    bars: [{ from: 4, to: 18, t: 요청 처리, tone: green }]
  - t: 신호를 받은 앱
    bars: [{ from: 5, to: 18, t: 응답을 마치고 종료, tone: ink }]
foot: 5초째에 SIGTERM을 받습니다. 이때 바로 꺼지면 마지막 요청이 끊깁니다.
```

`terminationGracePeriodSeconds`는 파드가 종료를 마칠 때까지 기다려 주는 시간입니다. 기본값은 30초입니다. **처음에 기다린 5초도 이 안에 듭니다.** 앱이 남은 요청을 마칠 시간은 약 25초입니다. 시간이 다 되면 아직 실행 중인 프로세스는 SIGKILL로 강제 종료될 수 있습니다.

5초는 예시입니다. 시험 환경에서 배포를 여러 번 해 보면서 파드 삭제를 요청한 뒤 언제까지 옛 주소로 새 요청이 오는지 잽니다. 그 시간을 보고 `preStop` 대기 시간을 정합니다. 여기에 오래 걸리는 요청 하나를 끝낼 시간까지 더해 유예 시간을 잡습니다.

## 열어 둔 연결로도 새 요청이 옵니다

앱에도 종료 절차가 필요합니다. SIGTERM을 받으면 우선 새 연결을 받지 않도록 설정합니다. 그런데 HTTP/1.1에서는 응답을 보낸 뒤에도 연결을 열어 두고 다음 요청에 다시 씁니다. 이를 keepalive라고 합니다. 로드밸런서가 이미 열어 둔 연결로 요청을 하나 더 보낼 수 있습니다.

그래서 웹 서버의 종료 설정을 볼 때는 기존 연결을 어떻게 닫는지도 확인합니다. 쓰지 않는 연결은 닫고, 처리 중인 요청에는 끝까지 응답합니다. 이때 응답에 `Connection: close`를 붙이면 로드밸런서도 이 연결을 다시 쓰지 않습니다.

> [!WARNING]
> 앱에서 SIGTERM을 받는 순간을 로그에 남겨 보세요. 배포가 끝나도 기록이 없다면 Dockerfile을 봅니다. `CMD /app/web`처럼 셸 형식으로 쓰면 셸이 신호를 받고 자식인 앱에 넘기지 않을 수 있습니다. 별도 `ENTRYPOINT`가 없다면 `CMD ["/app/web"]`으로 앱을 직접 실행합니다. 시작 스크립트가 필요하면 마지막 줄을 `exec /app/web`으로 끝냅니다.
