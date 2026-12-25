---
title: "2027년에는 쿠버네티스 위에 무엇을 얹을까"
description: "사진을 올리면 작은 미리보기를 만들어 주는 앱 하나로, 첫 배포부터 자동 확장까지 어떤 도구가 언제 필요한지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "외부에 공개하기 전에 클러스터에서 쓸 Gateway API 컨트롤러와 인증서 발급 방법(클라우드 기능이나 cert-manager)을 정합니다."
  - "첫 배포부터 Prometheus·Grafana로 오류와 응답 시간을 기록하고, 배포가 잦아지면 Argo CD를 씁니다."
  - "작업이 밀리면 파드와 노드 중 어느 쪽이 부족한지 먼저 봅니다. 파드는 KEDA로, 노드는 지원하는 클라우드에서 Karpenter로 늘립니다."
tags: [쿠버네티스, Gateway API, Argo CD, Prometheus, KEDA, Karpenter]
needs: [reconcile-loop]
next: [argo-cd-gitops, gateway-api, hpa-algorithm, scheduler-filter-score]
sources:
  - { t: "쿠버네티스의 ingress-nginx 지원 종료 공지", u: "https://kubernetes.io/blog/2026/01/29/ingress-nginx-statement/" }
  - { t: "쿠버네티스 공식 문서, 파드 IP와 서비스 연결 확인", u: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/" }
  - { t: "Argo CD 자동 동기화 정책", u: "https://argo-cd.readthedocs.io/en/release-3.6/user-guide/auto_sync/" }
  - { t: "KEDA의 RabbitMQ 대기열 길이와 파드 수", u: "https://keda.sh/docs/2.21/scalers/rabbitmq-queue/" }
  - { t: "Karpenter가 노드를 추가하는 조건", u: "https://karpenter.sh/v1.15/concepts/" }
---

사진을 올리면 작은 미리보기를 만들어 주는 웹 앱을 만들었습니다. 쿠버네티스를 설치하고 앱도 띄웠습니다. 친구가 한번 써 보겠다며 주소를 보내 달라고 합니다. 그런데 보낼 주소가 없습니다.

## 앱은 떴는데 어디로 접속할까

쿠버네티스가 관리하는 서버 묶음을 클러스터라고 합니다. 앱을 실행하는 단위는 파드입니다. 파드는 새로 뜰 때 IP가 바뀔 수 있습니다. 그래서 파드가 바뀌어도 같은 주소로 접속할 수 있게 서비스(Service)를 만듭니다.

내 PC에서 쿠버네티스 명령줄 도구인 `kubectl`로 내부용 서비스 설정을 뽑아 봅니다. `--dry-run=client`를 붙이면 서비스를 만들지 않습니다. [kubectl 소스 코드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/create/create_service.go#L172-L195)를 참고해 출력 예시에서 필요한 부분만 추렸습니다.

```console
$ kubectl create service clusterip web --tcp=80 --dry-run=client -o yaml
...
  selector:
    app: web
  type: ClusterIP
...
```

이 설정으로 서비스를 만들면 같은 네임스페이스에서 `app: web` 표시가 붙은 파드를 찾습니다. 네임스페이스는 클러스터 안에서 자원을 구분하는 공간입니다. 서비스 종류의 기본값인 **`ClusterIP`**는 클러스터 안에서 쓰는 주소를 제공합니다. 친구에게 보낼 외부 주소는 아직 없습니다.

## 친구가 보낸 요청은 어디를 거칠까

친구의 요청을 받아 내부 서비스로 보낼 게이트웨이를 둡니다. 경로별 규칙을 읽고 게이트웨이를 구성하는 프로그램이 컨트롤러입니다.

2026년 3월에 Ingress 컨트롤러 중 하나인 ingress-nginx의 지원이 끝났습니다. Ingress 규칙은 다른 컨트롤러로 계속 쓸 수 있습니다. 다만 [쿠버네티스의 공지](https://kubernetes.io/blog/2026/01/29/ingress-nginx-statement/)는 그대로 바꿔 끼울 수 있는 대안이 없다고 말합니다. 옮기려면 계획과 작업 시간을 따로 잡아야 합니다. 2027년에 새로 시작한다면 클라우드에서 제공하는 [Gateway API](/posts/gateway-api/) 컨트롤러가 있는지 먼저 봅니다. 직접 운영하는 클러스터라면 Gateway API를 지원하는 컨트롤러를 따로 설치합니다.

여기서는 게이트웨이가 `example.com`으로 들어온 HTTPS 요청을 받습니다. 첫 화면은 웹 앱이 보여 주고, 사진은 별도 프로그램이 받습니다.

```layers
title: 같은 도메인으로 들어온 두 요청
layers:
  - t: 브라우저
    items: ["GET /", "POST /photos"]
  - t: 게이트웨이
    d: example.com에서 HTTPS 요청을 받습니다
    tone: blue
  - t: 경로별 규칙
    items: ["/ → web", "/photos → upload"]
    tone: orange
  - t: 내부 서비스
    items: [web, upload]
  - t: 파드
    items: [첫 화면을 보여 주는 파드, 사진을 받는 파드]
    tone: ink
foot: 두 서비스 모두 ClusterIP로 둬도 됩니다.
```

Gateway API는 이런 규칙을 쿠버네티스에 적는 표준입니다. `Gateway`에 요청을 받을 포트와 인증서를 지정합니다. `HTTPRoute`에는 어느 경로를 어느 서비스로 보낼지 적습니다.

## 처음 배포할 때는 어디까지 준비할까

**이미 갖춘 기능부터 확인합니다.** 파드가 올라가는 서버를 노드라고 합니다. 앱과 라이브러리를 묶은 컨테이너 이미지를 어느 노드에서든 내려받을 수 있다면 쓰던 이미지 저장소를 그대로 씁니다.

사진을 받는 파드와 웹 파드가 서로 다른 노드에 뜰 수 있습니다. 두 파드가 통신할 수 있는지 먼저 확인합니다. 아래는 이미 앱이 떠 있는 시험용 클러스터에서 확인하는 예입니다. 내 PC의 `kubectl`이 이 클러스터와 앱의 네임스페이스를 가리키도록 설정해 둡니다.

아래에서 `po`는 `pods`의 줄임말입니다. 내 PC에서 파드 이름과 노드 이름, 파드 IP를 봅니다. [kubectl get 문서](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/)의 출력 형식에 예시 이름과 주소를 넣었습니다.

```console
$ kubectl get po -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName,IP:.status.podIP
POD      NODE     IP
upload   web-02   192.0.2.12
web      web-01   192.0.2.11
```

`NODE`가 다른 두 파드를 고릅니다. 여기서는 `web` 파드에 curl이 있고 `upload` 파드는 HTTP 80번 포트에서 상태 확인 요청을 받습니다. 서비스 주소로 요청하면 같은 노드에 있는 다른 파드가 답할 수 있어 파드 IP를 직접 씁니다.

내 PC에서 아래 명령의 `web`과 IP를 조회한 값으로 바꿉니다. `kubectl exec`로 `web` 파드 안에서 curl을 실행합니다. 응답은 [쿠버네티스 상태 확인 예제](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)의 `/healthz`가 정상일 때 보내는 본문입니다.

```console
$ kubectl exec web -- curl -fsS --noproxy '*' http://192.0.2.12:80/healthz
ok
```

`ok`가 오면 두 노드 사이에서 이 요청이 오갔다는 뜻입니다. 실제 앱에서는 상태 확인 경로와 포트, 정상 응답을 앱에 맞춥니다. 응답이 없으면 앱이 해당 포트에서 요청을 받는지, 네트워크 정책이 통신을 허용하는지 봅니다.

**외부에 공개하기 전에 인증서와 비밀번호를 챙깁니다.** 클라우드에서 HTTPS 인증서를 발급하고 갱신해 준다면 그 기능을 씁니다. 직접 관리할 때는 cert-manager에 발급과 갱신을 맡길 수 있습니다.

사진 저장소의 비밀번호는 배포 설정에 그대로 적지 않습니다. 쿠버네티스에서 민감한 값을 담는 자원이 `Secret`입니다. 다만 [기본 설정](https://kubernetes.io/docs/concepts/configuration/secret/)에서는 암호화하지 않고 base64로만 저장하니 [저장소 암호화](/posts/secret-encryption/)도 확인합니다. 비밀번호를 읽을 권한은 사진을 저장하는 앱 등 필요한 곳에만 줍니다.

게이트웨이에 외부 주소가 생기면 [도메인 설정을 바꾸기 전에](/posts/gateway-api/) 새 주소로 첫 화면과 사진 업로드를 시험합니다. 첫 화면은 `web`이, 사진은 `upload`가 받는지 확인합니다.

## 새 버전을 올린 뒤 사진이 늦게 뜬다면

평소에 얼마나 걸렸는지 알아야 이번 배포 뒤에 느려졌는지도 알 수 있습니다. 첫 배포부터 앱이 요청 수와 오류 수, 응답 시간을 기록하게 합니다. Prometheus로 이 숫자를 모으고 Grafana로 그래프를 그립니다.

사진을 받는 데 걸린 시간과 저장소에 쓰는 시간을 따로 보면 느려진 구간을 찾기 쉽습니다. 한 요청이 거친 단계와 각 단계에 걸린 시간을 연결한 기록을 트레이스라고 합니다. 여러 프로그램에 걸친 요청은 OpenTelemetry로 이런 기록을 남길 수 있습니다.

배포가 잦아지면 지난번과 무엇이 달라졌는지도 찾아야 합니다. 배포 설정을 Git에 보관하면 변경 이력이 남습니다. Argo CD에서 자동 동기화를 켜면 Git에 새로 반영한 이미지 버전이 클러스터와 다를 때 적용을 시도합니다. 수동 변경을 되돌리거나 Git에서 빠진 자원을 지울지는 [별도 설정](/posts/argo-cd-gitops/)에 달려 있습니다.

## 미리보기가 밀리면 무엇을 늘릴까

요청 기록을 보니 사진을 저장하기까지 걸린 시간은 그대로입니다. 그런데 미리보기가 한참 뒤에야 뜹니다. 이 앱은 사진을 저장하면 대기열에 작업을 하나씩 넣습니다. 미리보기를 만드는 파드가 작업을 꺼내 갑니다.

작업이 쌓이면 KEDA로 대기열 길이에 맞춰 **파드 수**를 조절할 수 있습니다. KEDA는 대기열 길이를 [HPA](/posts/hpa-algorithm/)에 넘겨 파드 수를 정합니다. KEDA 문서의 RabbitMQ 예처럼 파드 하나당 목표를 10건으로 잡습니다. 작업이 30건이면 목표는 30을 10으로 나눈 3개입니다. 이미 하나가 일하고 있으니 두 개를 더 띄워야 합니다.

```compare
title: 대기열에 사진이 쌓인 두 경우
panels:
  - t: 노드에 여유가 있습니다
    tone: blue
    steps:
      - 작업 30건 | 파드 1개가 처리 중입니다
      - 파드 2개 추가 | 두 파드 모두 배치됩니다
      - 실행 3개 | 세 파드가 일을 나눠 맡습니다
  - t: 노드에 자리가 없습니다
    tone: orange
    steps:
      - 작업 30건 | 파드 1개가 처리 중입니다
      - 파드 2개 추가 | 둘 다 배치를 기다립니다
      - 실행 1개 | 여전히 한 파드가 처리합니다
foot: 파드 하나당 10건을 목표로 잡아 파드 수를 1개에서 3개로 늘린 예입니다.
```

내 PC에서 `kubectl get pods`로 새 파드가 떴는지 봅니다. `STATUS`가 `Pending`이면 아직 노드를 배정받지 못한 경우가 많습니다. 이미지를 받는 중이면 `ContainerCreating`으로 보입니다.

내 PC에서 `kubectl describe pod 파드이름`의 `파드이름`을 방금 찾은 이름으로 바꿔 실행합니다. [쿠버네티스 공식 예제](https://kubernetes.io/docs/tasks/configure-pod-container/assign-cpu-resource/)의 `Events`에는 `FailedScheduling`과 `Insufficient cpu`가 함께 나옵니다. CPU가 부족해 [스케줄러](/posts/scheduler-filter-score/)가 파드를 배치할 노드를 고르지 못했다는 뜻입니다. 노드별로 이미 배치한 파드와 새 파드의 CPU 요청량을 더해 할당 가능한 양과 비교합니다.

CPU 요청량이 적절해도 기존 노드의 여유가 부족하면 **노드**를 늘릴 차례입니다. Karpenter는 설정한 범위 안에서 파드의 조건에 맞는 노드를 클라우드에 요청합니다. 그래서 [Karpenter는 지원하는 클라우드에서 씁니다](https://karpenter.sh/v1.15/concepts/).

노드가 추가되면 내 PC에서 `kubectl get pods`로 다시 확인합니다. 그림의 왼쪽처럼 미리보기 파드 세 개가 모두 `Running`이어도 일이 밀릴 수 있습니다. 대기열에 남은 작업 수가 줄어드는지도 봅니다.
