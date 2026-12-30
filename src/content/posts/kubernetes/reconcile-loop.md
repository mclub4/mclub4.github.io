---
title: "쿠버네티스에서 지운 파드가 다시 생기는 이유"
description: "파드를 지워도 같은 이름으로 새 파드가 생기는 이유를 스테이트풀셋의 동작에서 찾습니다."
category: kubernetes
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "스테이트풀셋의 목표가 3개라면 파드 하나를 지워도 컨트롤러가 같은 번호로 새 파드를 만들도록 요청합니다."
  - "2개만 남기려면 스테이트풀셋의 spec.replicas를 2로 바꿉니다."
tags: [쿠버네티스, 파드, 컨트롤러, StatefulSet, spec, status]
needs: [container-is-a-process]
next: [etcd-watch, pod-deployment-service, argo-cd-gitops, kubernetes-origin]
sources:
  - { t: "쿠버네티스 공식 실습에서 파드를 지우고 다시 띄우는 과정", u: "https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/" }
  - { t: "쿠버네티스 컨트롤러", u: "https://kubernetes.io/docs/concepts/architecture/controller/" }
  - { t: "쿠버네티스 구성 요소", u: "https://kubernetes.io/docs/concepts/architecture/" }
  - { t: "StatefulSet API의 spec과 status", u: "https://kubernetes.io/docs/reference/kubernetes-api/apps/stateful-set-v1/" }
  - { t: "쿠버네티스 객체의 이름과 UID", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/names/" }
---

웹 서버 세 개가 돌아가고 있습니다. 둘이면 충분해서 하나를 지웁니다. 분명히 지웠다는 답이 왔는데 잠시 뒤 목록을 보니 또 셋입니다. 이름까지 똑같습니다.

## 지웠는데 왜 또 보일까

쿠버네티스는 컨테이너를 하나 이상 묶어서 실행합니다. 이 묶음을 파드라고 합니다. 여기서는 파드 하나에 웹 서버 하나가 들어 있습니다.

쿠버네티스에 명령을 내리는 도구가 `kubectl`입니다. 실습용 클러스터에 연결할 수 있도록 `kubectl`을 설정한 내 PC에서 시작합니다. 현재 연결 설정의 이름을 확인합니다. 출력은 공식 명령 문서의 형식에 맞춘 예시입니다.

```console
$ kubectl config current-context
practice
```

> [!WARNING]
> `practice`는 예시 이름입니다. 내 실습용 클러스터를 가리키는지 모르면 여기서 멈춥니다.

클러스터 안에서 자원을 구분하는 공간을 네임스페이스라고 합니다. 내 PC에서 실습용으로 새 공간을 만듭니다. 출력은 `kubectl create` 형식을 따른 예시입니다.

```console
$ kubectl create namespace loop-lab
namespace/loop-lab created
```

이미 있는 이름이거나 생성에 실패하면 여기서 멈춥니다. `-n loop-lab`은 방금 만든 공간을 지정합니다.

[공식 실습의 설정](https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/#creating-a-statefulset)에서 저장 공간 설정은 빼고 파드 수를 3으로 바꿨습니다. 내 PC의 Bash에서 아래 블록 전체를 실행합니다.

```bash
kubectl -n loop-lab create -f - <<'YAML'
apiVersion: v1
kind: Service
metadata:
  name: nginx
spec:
  clusterIP: None
  selector: {app: nginx}
  ports:
    - port: 80
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: web
spec:
  serviceName: nginx
  replicas: 3
  selector:
    matchLabels: {app: nginx}
  template:
    metadata:
      labels: {app: nginx}
    spec:
      containers:
        - name: nginx
          image: registry.k8s.io/nginx-slim:0.21
YAML
```

파드를 관리하는 스테이트풀셋(StatefulSet)의 이름은 `web`입니다. 생성에 성공하면 내 PC에서 `web`과 파드 목록을 확인합니다. 출력은 `kubectl get` 문서의 형식을 따랐습니다. 파드의 고유 식별자(UID)는 실제 값 대신 설명을 적었습니다.

```console
$ kubectl -n loop-lab get statefulset web
NAME   READY   AGE
web    3/3     ...
$ kubectl -n loop-lab get pods -l app=nginx -o name
pod/web-0
pod/web-1
pod/web-2
$ kubectl -n loop-lab get pod web-2 -o custom-columns=UID:.metadata.uid
UID
<삭제 전 UID>
```

`READY`가 `3/3`이 될 때까지 조회를 반복합니다. 세 파드가 모두 준비되고 이름이 위 목록과 일치하면 `web-2`의 UID를 적어 둡니다.

내 PC에서 마지막 파드인 `web-2`를 지운 뒤 목록을 지켜봅니다. 아래 파드 목록은 공식 실습에 나온 출력입니다. kubectl 1.34부터는 삭제 메시지 끝에 네임스페이스 이름도 나옵니다.

```console
$ kubectl -n loop-lab delete pod web-2
pod "web-2" deleted from loop-lab namespace
$ kubectl -n loop-lab get pod -l app=nginx --watch
NAME      READY     STATUS              RESTARTS   AGE
web-0     1/1       Running             0          4m
web-1     1/1       Running             0          4m
web-2     0/1       ContainerCreating   0          11s
web-2     1/1       Running             0          18s
```

`-l app=nginx`는 `app=nginx`라는 표시가 붙은 파드만 골라냅니다. `--watch`를 붙이면 상태가 바뀔 때마다 한 줄씩 더 나옵니다. 그래서 `web-2`가 두 줄입니다.

맨 오른쪽 **`AGE`는 파드가 생긴 뒤 흐른 시간**입니다. 앞의 둘은 4분이 지났는데 `web-2`는 이제 11초입니다. 18초째에는 실행 중(`Running`)으로 바뀌었습니다. 걸리는 시간은 환경마다 다릅니다.

`web-2`가 `1/1`이 되면 `Ctrl+C`로 감시를 끝냅니다. 내 PC에서 UID를 다시 확인합니다. 앞과 같은 `kubectl get` 문서 형식의 예시입니다.

```console
$ kubectl -n loop-lab get pod web-2 -o custom-columns=UID:.metadata.uid
UID
<삭제 후 UID>
```

쿠버네티스는 파드를 만들 때마다 고유한 UID를 붙입니다. 앞서 적어 둔 값과 다르면 이름만 같은 새 파드입니다. 디플로이먼트(Deployment)가 관리하는 파드는 이름 끝이 바뀐 새 파드로 다시 생깁니다.

## 파드를 지워도 숫자 3은 남습니다

스테이트풀셋은 파드마다 고정된 번호를 붙여 관리합니다. 기본값으로는 0번부터 시작합니다. 이름이 `web`이고 개수가 3이면 `web-0`, `web-1`, `web-2`가 있어야 합니다.

유지할 파드 수는 스테이트풀셋 설정에 이렇게 적습니다.

```yaml
spec:
  replicas: 3
```

`spec`에는 원하는 상태를 적습니다. `status`에는 쿠버네티스가 마지막으로 확인한 상태가 담깁니다. 가령 `spec.replicas`가 3이고 `status.replicas`가 2라면, 마지막으로 세어 봤을 때 하나가 모자랐다는 뜻입니다.

그런데 숫자만 봐서는 몇 번이 빠졌는지 모릅니다. 그래서 스테이트풀셋을 맡은 프로그램은 실제 파드 목록을 살핍니다. 이렇게 원하는 상태와 지금 상태를 견주고 차이를 줄이는 프로그램을 **컨트롤러**라고 합니다.

```cycle
title: web-2를 지운 뒤의 조정 과정
center: 목표는 0, 1, 2번
tone: blue
steps:
  - 목록 확인 | web-0과 web-1이 남음
  - 번호 대조 | 목표 중 2번이 빠짐
  - 생성 요청 | web-2를 만들어 달라고 요청
  - 변경 감지 | 생성되면 목록에 web-2가 보임
```

다시 목록을 봤을 때 세 번호가 다 있으면 더 만들지 않습니다. 그러다 파드가 또 사라지면 같은 일을 되풀이합니다. 이 과정을 조정 루프(reconcile loop)라고 합니다.

## 새 파드는 어디에서 뜰까

새 파드가 목록에 오르면 어느 서버에서 실행할지 골라야 합니다. 쿠버네티스에서는 파드가 올라가는 서버를 노드라고 부릅니다.

여러 기본 컨트롤러를 한데 모아 실행하는 프로그램이 컨트롤러 매니저입니다. 이들이 파드 목록을 읽거나 변경을 요청하는 곳이 API 서버입니다.

```seq
title: web-2가 생겨서 실행되기까지
actors: [컨트롤러, API 서버, 스케줄러, kubelet]
msgs:
  - { from: 컨트롤러, to: API 서버, t: web-2 생성 요청 }
  - { from: API 서버, to: 스케줄러, t: 노드 미정, dash: true }
  - { from: 스케줄러, to: API 서버, t: 노드 지정 요청, tone: blue }
  - { from: API 서버, to: kubelet, t: 이 노드에 배정된 파드, dash: true }
  - { note: 컨테이너 실행, at: kubelet }
  - { from: kubelet, to: API 서버, t: 실행 상태 보고, tone: green }
```

스케줄러는 아직 노드가 정해지지 않은 파드를 찾아 실행 조건에 맞는 노드를 고릅니다. 각 노드에서 도는 프로그램인 `kubelet`은 자기 노드에 배정된 파드를 살핍니다. 거기에 적힌 대로 컨테이너를 띄우고 상태를 알립니다.

그래서 파드가 목록에 보여도 웹 서버는 아직 준비 중일 수 있습니다. 앞서 `--watch` 출력에 `web-2`가 처음 보였을 때도 `READY`가 `0/1`이었습니다. 이 파드에 들어갈 컨테이너 하나가 아직 준비 중이라는 뜻입니다.

## 둘만 남기려면 어디를 고칠까

스테이트풀셋에 적어 둔 3은 **앞으로도 유지할 파드 수**입니다. 둘만 남기려면 `web`의 `spec.replicas`를 2로 바꿉니다.

내 PC에서 `loop-lab`의 `web`이 다시 `3/3`인지 확인합니다. 출력은 `kubectl get` 문서의 형식에 맞춘 예시입니다.

```console
$ kubectl -n loop-lab get statefulset web
NAME   READY   AGE
web    3/3     ...
```

내 PC에서 현재 목표가 3일 때만 2로 줄입니다. 다음은 공식 실습에 나온 응답입니다.

```console
$ kubectl -n loop-lab scale statefulset/web --current-replicas=3 --replicas=2
statefulset.apps/web scaled
```

이제 필요한 번호는 0번과 1번입니다. 이번에는 컨트롤러가 API 서버에 `web-2`를 지워 달라고 요청합니다.

내 PC에서 잠시 뒤 같은 명령으로 확인합니다. 다음은 조정이 끝난 뒤의 예시로, `kubectl get` 문서의 형식을 따랐습니다.

```console
$ kubectl -n loop-lab get statefulset web
NAME   READY   AGE
web    2/2     ...
$ kubectl -n loop-lab get pods -l app=nginx -o name
pod/web-0
pod/web-1
```

실습을 마치면 내 PC에서 `kubectl -n loop-lab get all`로 이번에 만든 `web`만 있는지 확인합니다. 그다음 `kubectl delete namespace loop-lab`으로 실습 공간을 지웁니다.
