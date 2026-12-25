---
title: "새 파드는 Ready인데 왜 배포 중 요청이 끊길까"
description: "새 파드의 IP를 ALB 대상 그룹에서 찾아보고, ALB가 정상으로 판정할 때까지 옛 파드를 남겨 두는 방법을 설명합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "새 파드가 Ready여도 AWS 로드밸런서(ALB)는 아직 그 파드의 IP를 등록하거나 검사하는 중일 수 있습니다."
  - "그사이 옛 파드가 모두 빠지면 ALB가 새 요청을 보낼 곳이 없을 수 있습니다."
  - "롤링 배포에서 maxUnavailable이 0이면 새 파드에 ALB의 readiness gate를 넣어 정상 판정까지 옛 파드를 남겨 둘 수 있습니다."
tags: [ALB, readiness gate, AWS Load Balancer Controller, TargetGroupBinding, 롤링 배포]
needs: [probes, deploy-strategies, l4-l7]
next: [slow-start, alb-drain, graceful-shutdown-502]
sources:
  - { t: "Kubernetes, 파드의 Ready 조건과 readiness gate", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-readiness-gate" }
  - { t: "Kubernetes, Deployment의 롤링 배포 설정", u: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment" }
  - { t: "AWS Load Balancer Controller 3.8, readiness gate 주입 조건과 확인 방법", u: "https://kubernetes-sigs.github.io/aws-load-balancer-controller/v3.8/deploy/pod_readiness_gate/" }
  - { t: "AWS Load Balancer Controller 3.8.0 소스, 등록할 파드 주소를 고르는 조건", u: "https://github.com/kubernetes-sigs/aws-load-balancer-controller/blob/v3.8.0/pkg/backend/endpoint_resolver.go#L176-L209" }
  - { t: "AWS, ALB 대상 그룹의 상태 검사와 판정 사유", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html" }
---

주문 내역을 보여 주는 앱을 새 버전으로 바꿉니다. 새 버전이 준비됐다는 표시가 뜨고 나서 옛 버전이 꺼집니다. 그 직후 잠시 주문 내역이 열리지 않습니다. 사용자가 몇 번이나 새로 고침을 눌러도 새 앱에는 주문 내역 요청이 한 건도 오지 않습니다.

## 새 파드의 IP를 두 곳에서 찾습니다

쿠버네티스는 앱을 파드 단위로 띄웁니다. 이 앱은 AWS의 [로드밸런서](/posts/l4-l7/)인 Application Load Balancer(ALB)를 거쳐 요청을 받습니다. ALB가 요청을 보낼 곳을 모아 둔 목록이 대상 그룹입니다. 여기서는 파드 IP와 포트를 대상 그룹에 등록합니다.

이미 이런 구성으로 운영하는 시험용 앱이 있다고 해 봅니다. 쿠버네티스 1.38 클러스터에 연결한 관리 PC에서 배포 중에 새 파드를 조회합니다. `readiness`는 앱을 배포한 네임스페이스 이름으로, `web-new`는 새 파드 이름으로 바꿉니다. 아래 예시는 [kubectl 1.38 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L822-L868)의 출력 형식을 따릅니다.

```console
$ kubectl -n readiness describe pod web-new
...
IP:               192.0.2.11
...
Conditions:
  Type                        Status
  ...
  Ready                       True
  ContainersReady             True
  ...
```

`ContainersReady`가 `True`이므로 파드 안의 컨테이너는 모두 준비됐습니다. 바로 위의 **`Ready`가 `True`**라는 말은 파드도 준비됐다는 뜻입니다. 파드 목록의 [`READY` 열](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/printers/internalversion/printers.go#L1078-L1107)은 준비된 컨테이너 수를 보여 줍니다. 파드와 컨테이너의 준비 상태를 따로 확인하려면 `Conditions`를 봅니다.

같은 PC에서 [AWS EC2 콘솔](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/check-target-health.html)의 ‘대상 그룹’을 엽니다. 주문 내역 요청을 받는 그룹을 고르고 ‘대상’ 탭에서 같은 IP인 `192.0.2.11`을 찾습니다. 상태가 `initial`이면 ALB가 아직 이 IP를 등록하거나 첫 상태 검사를 진행하는 중입니다.

## 쿠버네티스는 왜 벌써 옛 파드를 줄일까

파드를 몇 개 띄우고 언제 교체할지 관리하는 쿠버네티스 자원이 Deployment입니다. 이 앱의 목표 파드 수는 한 개입니다. [롤링 배포](/posts/deploy-strategies/) 중에는 파드를 하나 더 띄울 수 있게 했습니다(`maxSurge: 1`). 그동안에도 적어도 한 개는 쓸 수 있어야 합니다(`maxUnavailable: 0`).

Deployment는 파드가 준비 상태를 일정 시간 유지하면 그 파드를 쓸 수 있다고 봅니다. 이 시간을 정하는 `minReadySeconds`의 기본값은 0초입니다. 기본값이라면 새 파드의 `Ready`가 `True`로 바뀌자마자 쓸 수 있는 파드가 두 개가 됩니다. 옛 파드를 줄여도 한 개가 남습니다.

한편 파드 IP를 대상 그룹에 등록하는 프로그램은 AWS Load Balancer Controller입니다. 파드의 준비 조건에 ALB의 검사 결과를 넣지 않으면 배포가 등록보다 앞서갈 수 있습니다.

```compare
title: 새 파드가 준비된 뒤에도 ALB가 요청을 보내지 못하는 경우
desc: 파드 한 개, maxSurge 1, maxUnavailable 0, minReadySeconds 0초로 배포한 예입니다.
panels:
  - t: Deployment
    tone: blue
    steps:
      - 컨테이너 준비 | 추가 조건이 없어 새 파드도 Ready
      - 옛 파드 종료 | 두 개 중 하나를 줄입니다
      - 새 파드만 남음 | 준비된 파드 한 개
  - t: 컨트롤러와 ALB
    tone: orange
    steps:
      - 등록 요청 | 컨트롤러가 새 파드 IP를 보냅니다
      - initial | 옛 대상은 빠지고 ALB는 새 대상 검사 중
      - healthy | 새 대상이 ALB의 첫 검사를 통과합니다
foot: 가운데 단계에서는 쿠버네티스에 준비된 파드가 한 개 있지만 ALB가 새 요청을 보낼 곳은 없습니다.
```

앱이 [쿠버네티스의 준비 상태 검사](/posts/probes/)를 통과했어도 ALB는 직접 요청을 보내 확인합니다. 새로 등록한 대상은 이 검사에 한 번 성공하면 정상(`healthy`)으로 판정받습니다.

## ALB의 판정을 파드의 준비 조건에 넣습니다

쿠버네티스에서 파드의 준비 여부를 판단할 때 추가로 확인할 조건을 readiness gate라고 합니다. 이 기능은 1.14부터 정식으로 지원합니다.

파드가 돌아가는 서버를 노드라고 합니다. 노드에서 파드를 관리하는 프로그램은 kubelet입니다. 컨테이너가 모두 준비되면 kubelet은 `spec.readinessGates`에 적힌 조건을 확인합니다. 하나라도 `True`가 아니면 파드의 `Ready`는 `False`입니다. 아직 결과가 없는 조건도 마찬가지입니다.

여기서 컨트롤러까지 파드의 `Ready`를 기다리면 ALB는 검사를 시작할 수 없습니다. 그래서 컨트롤러 3.8.0은 **파드의 `Ready`가 `False`여도** 등록할 IP를 찾습니다. 컨테이너와 노드가 모두 준비됐고 파드가 종료 중이 아니면 그 IP를 등록할 수 있습니다. 대상 그룹에서 해당 IP의 상태가 `healthy`로 표시되면 컨트롤러는 [추가 조건을 `True`로 바꿉니다](https://github.com/kubernetes-sigs/aws-load-balancer-controller/blob/v3.8.0/pkg/targetgroupbinding/resource_manager.go#L563-L576).

## 새 파드를 만들기 전에 확인합니다

쿠버네티스의 Service는 레이블로 요청을 받을 파드를 고릅니다. 이 Service와 AWS 대상 그룹을 연결하는 자원이 [TargetGroupBinding](https://kubernetes-sigs.github.io/aws-load-balancer-controller/v3.8/guide/targetgroupbinding/targetgroupbinding/)입니다.

예시 앱의 Service 이름은 `web`입니다. 관리 PC에서 `kubectl -n readiness describe service web`으로 파드를 고르는 조건인 `Selector`를 봅니다. 값이 `app=web`이면 다음 배포 때 만들 파드에도 이 레이블이 있어야 합니다. Deployment 설정의 `spec.template.metadata.labels`에서 확인합니다.

관리 PC에서 앱과 같은 네임스페이스에 있는 TargetGroupBinding을 조회합니다. [컨트롤러가 정의한 출력 열](https://github.com/kubernetes-sigs/aws-load-balancer-controller/blob/v3.8.0/config/crd/bases/elbv2.k8s.aws_targetgroupbindings.yaml#L210-L235) 중에서 TargetGroupBinding 이름과 Service 이름, 대상 유형만 뽑습니다.

```console
$ kubectl -n readiness get targetgroupbindings | awk '{print $1, $2, $4}'
NAME SERVICE-NAME TARGET-TYPE
web-alb web ip
```

`web`을 가리키는 항목이 있고 대상 유형이 `ip`입니다. `instance`라면 ALB에 등록하는 대상이 노드라서 파드에 이 조건을 넣을 수 없습니다.

이제 네임스페이스에 레이블을 붙여 readiness gate 자동 주입을 켭니다. 쿠버네티스가 파드를 만들 때 호출하는 컨트롤러의 웹훅이 새 파드 설정에 조건을 넣습니다. **이미 떠 있는 파드는 바뀌지 않습니다.**

> [!WARNING]
> 같은 네임스페이스에 있는 다른 앱도 위 조건에 맞으면 다음 배포부터 영향을 받습니다. 시험용 앱만 쓰는 네임스페이스에서 진행합니다.

관리 PC에서 `kubectl config current-context`로 시험용 클러스터에 연결했는지 확인합니다. 같은 PC에서 `kubectl describe namespace readiness`로 기존 레이블을 봅니다. 아래 키가 없을 때만 관리 PC에서 레이블을 추가합니다. 출력은 컨트롤러 공식 문서에서 가져왔습니다.

```console
$ kubectl label namespace readiness elbv2.k8s.aws/pod-readiness-gate-inject=enabled
namespace/readiness labeled
```

## 같은 파드에서 Ready가 바뀌는 순간

다음 롤링 배포 때 관리 PC에서 새 파드 이름으로 처음 명령을 다시 실행합니다. 아래는 kubectl 소스와 컨트롤러 문서의 형식을 따른 예시입니다.

```console
$ kubectl -n readiness describe pod web-next
...
IP:               192.0.2.12
...
Readiness Gates:
  Type                                  Status
  target-health.elbv2.k8s.aws/web-alb   False
Conditions:
  Type                                  Status
  ...
  Ready                                 False
  ContainersReady                       True
  ...
```

`Readiness Gates` 아래에 앞서 찾은 `web-alb`가 보입니다. 컨테이너는 준비됐지만 ALB의 첫 검사가 진행 중이라 이번에는 **파드의 `Ready`가 `False`**입니다. 이때는 옛 파드만 쓸 수 있으므로 Deployment가 옛 파드를 그대로 둡니다.

이 조건을 넣는 웹훅의 기본 `failurePolicy`는 v2.11.0보다 새 버전에서 `Ignore`입니다. 파드를 만들 때 컨트롤러가 응답하지 못하면 파드는 오류 없이 만들어지지만 이 조건이 빠집니다. 그래서 배포할 때마다 새 파드의 `Readiness Gates`를 확인합니다. [공식 문서](https://kubernetes-sigs.github.io/aws-load-balancer-controller/v3.8/deploy/pod_readiness_gate/)는 `Fail`과 `objectSelector`를 함께 쓰라고 권합니다.

새 파드에 이 항목이 없다면 컨트롤러의 [자동 주입 설정](https://kubernetes-sigs.github.io/aws-load-balancer-controller/v3.8/deploy/configurations/)이 꺼져 있는지 확인합니다. 웹훅에서 파드를 고르는 조건(`objectSelector`)을 따로 정했다면 새 파드가 그 조건에도 맞아야 합니다.

관리 PC에서 EC2 콘솔을 열고 `192.0.2.12`가 `healthy`로 바뀌면 같은 파드를 다시 조회합니다. 아래는 정상 판정을 반영한 뒤의 예시로, 앞과 같은 kubectl 소스의 출력 형식을 따랐습니다.

```console
$ kubectl -n readiness describe pod web-next
...
Readiness Gates:
  Type                                  Status
  target-health.elbv2.k8s.aws/web-alb   True
Conditions:
  Type                                  Status
  ...
  Ready                                 True
  ContainersReady                       True
  ...
```

두 출력에서 `ContainersReady`는 그대로입니다. 이번에는 ALB의 판정까지 반영한 뒤에야 `Ready`가 `True`로 바뀌었습니다. 이제 Deployment가 옛 파드를 줄여도 ALB에는 새 요청을 보낼 대상이 남습니다.

새 대상이 계속 `unhealthy`이면 배포가 진행되지 않습니다. [`progressDeadlineSeconds`](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#progress-deadline-seconds)(기본 600초)가 지나면 `kubectl rollout status`가 실패로 끝나지만 옛 파드는 그대로 남습니다.
