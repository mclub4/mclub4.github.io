---
title: "배포할 때마다 502가 몇 개씩 나는 이유"
description: "새 파드가 준비됐는데도 옛 파드로 요청이 가는 이유와 앱을 안전하게 끄는 순서를 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "앱이 먼저 꺼지고 로드밸런서가 뒤늦게 파드를 목록에서 빼면, 그사이에 들어온 요청은 502로 끝날 수 있습니다."
  - "종료 신호를 받기 전까지 앱이 계속 요청을 받는다면 preStop에서 잠깐 기다려 시간을 벌 수 있습니다."
  - "앱이 종료 신호를 받고 남은 요청에 응답한 뒤 꺼지도록 설정하고, 대기와 응답 시간을 모두 종료 유예 시간에 넣습니다."
tags: [롤링 배포, "502", preStop, SIGTERM, keepalive, EndpointSlice]
needs: [probes, signals]
next: [alb-ready, alb-drain, deploy-strategies]
sources:
  - { t: "Kubernetes 파드 종료 순서와 유예 시간", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/" }
  - { t: "Kubernetes 튜토리얼의 종료 중인 파드와 엔드포인트", u: "https://kubernetes.io/docs/tutorials/services/pods-and-endpoint-termination-flow/" }
  - { t: "Kubernetes 기능별 기본값과 버전, PodLifecycleSleepAction", u: "https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/" }
  - { t: "AWS ALB 접근 로그 필드", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-access-logs.html" }
  - { t: "Kubernetes 감사 로그의 요청 시각", u: "https://kubernetes.io/docs/reference/config-api/apiserver-audit.v1/" }
---

새 버전을 배포할 때마다 몇몇 사용자에게는 주문 내역 대신 502 오류가 뜹니다. 새로 고침을 누르면 금세 페이지가 뜹니다. 서비스가 끊기지 않게 서버를 한 대씩 바꿨는데, 왜 이런 일이 생길까요?

## 실패한 요청은 어느 파드로 갔을까

배포할 때 새 파드를 띄우고 옛 파드를 조금씩 줄이는 방식을 롤링 배포라고 합니다. 새 파드가 요청을 받을 준비를 마친 뒤에 옛 파드를 하나 끄는 경우를 보겠습니다.

여기서는 AWS의 로드밸런서(ALB)가 파드 주소로 직접 요청을 보냅니다. [배포 중 502를 조사한 사례](https://www.infraspec.dev/blog/argo-rollout-aws-alb/)에서는 실패한 요청의 목적지가 옛 파드였습니다.

배포 직전에 옛 파드의 이름과 IP를 기록해 둡니다. ALB 접근 로그에서 그 IP로 간 요청을 찾습니다. AWS 문서의 로그 형식에 맞춰 같은 목적지에서 502가 난 두 경우를 비교한 예입니다.

| 목적지 `target:port` | ALB가 보낸 `elb_status_code` | 대상이 보낸 `target_status_code` |
| --- | --- | --- |
| `192.0.2.10:80` | `502` | `-` |
| `192.0.2.10:80` | `502` | `502` |

첫 줄은 ALB가 대상의 상태 코드를 받지 못하고 502를 보낸 경우입니다. [연결을 시도하다 거절당했을 때](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues) 이런 기록이 남을 수 있습니다. `-`만으로 연결 실패를 단정할 수는 없습니다. 둘째 줄은 대상이 직접 502를 보냈으므로 그 파드의 응답 기록부터 봅니다.

## 파드를 지우면 두 일이 나란히 시작됩니다

파드 삭제 요청이 들어오면 노드의 kubelet은 컨테이너를 끄는 절차를 시작합니다. 보통은 컨테이너 실행을 맡은 프로그램이 앱에 종료 신호인 SIGTERM을 보냅니다.

한편 쿠버네티스는 요청을 보낼 주소 목록도 고칩니다. 이때 주소 하나를 엔드포인트라고 하고, 주소와 상태를 묶어 둔 목록을 EndpointSlice라고 합니다.

내 PC에서 `kubectl`의 기본 네임스페이스가 해당 서비스와 같은지 확인합니다. 아래 예시 이름을 서비스의 EndpointSlice 이름으로 바꿔 조회합니다. 쿠버네티스 공식 예제에서 파드를 삭제하는 도중에 나온 출력입니다.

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

종료 절차가 시작됐는데도(`terminating: true`) 주소가 아직 목록에 있습니다. 이 예에서 `ready: false`는 일반 트래픽을 보낼 대상에서 빼라는 뜻입니다. `serving: true`는 종료 중인 파드가 아직 준비 상태라는 뜻입니다.

로드밸런서가 옛 주소로 요청을 그만 보내기까지는 시간이 걸립니다. **kubelet은 그 일이 끝날 때까지 기다리지 않습니다.** 앱이 먼저 꺼지면 다음과 같은 일이 생길 수 있습니다.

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

연결 단계에서 실패했으므로 옛 파드의 앱 로그에는 첫 요청이 남지 않습니다.

## 신호를 보내기 전에 잠깐 기다립니다

`preStop`은 kubelet이 컨테이너에 종료 신호를 보내기 전에 할 일을 적는 자리입니다. 여기서 5초 기다리면 신호가 그만큼 늦게 갑니다. 그동안 앱은 평소처럼 새 요청을 받아야 합니다.

시험용 Deployment의 파드 설정(`spec.template`)을 일부만 옮긴 예입니다. 기존 컨테이너의 이름과 이미지는 그대로 두고 `lifecycle`에 `preStop`을 추가합니다.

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

가령 대기가 끝나기 1초 전에 요청을 받아 처리에 14초가 걸린다고 해 보겠습니다.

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

`terminationGracePeriodSeconds`는 파드가 종료를 마칠 때까지 기다려 주는 시간입니다. 기본값은 30초입니다. **처음에 기다린 5초도 이 안에 듭니다.** 앱이 남은 요청을 마칠 시간은 약 25초입니다. 시간이 다 되면 아직 실행 중인 프로세스는 SIGKILL로 강제 종료될 수 있습니다. 유예 시간이 끝났는데 preStop이 아직 돌고 있으면 [kubelet은 유예 시간을 한 번만 2초 늘립니다](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow). 그러면 앱은 SIGTERM을 받고 거의 곧바로 끝나야 하니, 대기를 길게 잡으려면 유예 시간도 함께 늘립니다.

5초는 예시입니다. 시험 환경에서 ALB 접근 로그와 쿠버네티스 감사 로그가 남는지 먼저 확인합니다. 요청을 계속 보내며 여러 번 배포합니다. 감사 로그에서 옛 파드를 삭제해 달라는 첫 요청(`delete`)을 찾습니다. 파드가 종료되면 kubelet이 [`delete`를 한 번 더 보냅니다](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow). 첫 요청의 `requestReceivedTimestamp`는 API 서버가 그 요청을 받은 시각입니다.

ALB 접근 로그에서는 옛 IP로 간 마지막 요청을 찾습니다. 성공한 요청도 포함합니다. 응답 시각인 `time` 대신 ALB가 요청을 받은 시각인 `request_creation_time`을 봅니다. 이 시각이 삭제 요청보다 4초 늦다면 5초 대기에는 1초의 여유가 있습니다.

ALB가 파드로 요청을 보낸 시각은 이보다 늦을 수 있고 로그도 일부 빠질 수 있습니다. 여러 번 잰 차이 중 가장 긴 값에 여유를 두고 대기 시간을 정합니다. 여기에 오래 걸리는 요청을 끝낼 시간까지 더해 유예 시간을 잡습니다.

## 열어 둔 연결로도 새 요청이 옵니다

앱에도 종료 절차가 필요합니다. SIGTERM을 받으면 우선 새 연결을 받지 않도록 설정합니다. 그런데 로드밸런서와 앱이 HTTP/1.1로 통신하면 이미 열어 둔 연결로도 새 요청이 올 수 있습니다. 이렇게 연결을 다시 쓰는 방식을 keepalive라고 합니다.

그래서 웹 서버의 종료 설정을 볼 때는 기존 연결을 어떻게 닫는지도 확인합니다. 처리 중인 요청에는 끝까지 응답합니다. ALB가 요청을 보내는 중인 연결을 대상이 RST나 FIN으로 닫으면 [이것도 502가 됩니다](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues). 그래서 유휴 연결은 preStop 대기가 끝나 로드밸런서가 새 요청을 멈춘 뒤에 닫습니다.

가능하면 응답에 [`Connection: close`](https://www.rfc-editor.org/rfc/rfc9112.html#section-9.6)를 붙여 로드밸런서가 먼저 연결을 놓게 합니다. HTTP/1.1에서 이 헤더를 받은 로드밸런서는 그 연결로 더 이상 요청을 보내지 않습니다. 평소에도 앱의 keep-alive 시간은 ALB 유휴 시간 제한보다 길게 둡니다.

> [!WARNING]
> 앱에서 SIGTERM을 받는 순간을 로그에 남겨 보세요. 기록이 없다면 먼저 이미지의 `STOPSIGNAL`을 확인합니다. 런타임이 이 설정을 따르면 다른 신호가 올 수 있습니다. 파드에 `lifecycle.stopSignal`을 지정하면 이 값이 이미지의 `STOPSIGNAL`보다 우선합니다. 이 기능은 [쿠버네티스 1.38부터 기본으로 켜져 있습니다](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#defining-custom-stop-signals). 이 필드를 쓰려면 파드의 `spec.os.name`도 지정해야 합니다.
>
> 그다음 컨테이너 안에서 PID 1로 실행 중인 프로그램을 확인합니다. `CMD /app/web`처럼 셸 형식으로 쓰면 셸이 신호를 자식인 앱에 넘기지 않을 수 있습니다. 별도 `ENTRYPOINT`나 실행 명령 재정의가 없다면 [`CMD ["/app/web"]`](https://docs.docker.com/reference/build-checks/json-args-recommended/)으로 앱을 직접 실행합니다.

설정을 바꾼 뒤 같은 조건으로 다시 배포합니다. 앱 로그에서 마지막 요청의 응답을 마쳤는지 봅니다. 위 그림대로라면 5초째에 신호를 받고 18초째에 응답을 마칩니다. 주문 내역을 정상적으로 돌려줬다면 ALB 로그의 두 상태 코드는 모두 `200`입니다. 옛 IP에 `502`와 `-`가 함께 찍힌 줄도 사라졌는지 확인합니다.
