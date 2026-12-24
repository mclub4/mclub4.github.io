---
title: "쿠버네티스가 하는 일은 결국 하나입니다"
description: "지운 파드가 같은 이름으로 다시 나타났습니다. 누가 무엇을 보고 새 파드를 만들었을까요?"
category: kubernetes
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "쿠버네티스의 컨트롤러는 원하는 상태와 지금 상태를 거듭 견주고, 차이가 나면 그 차이를 줄입니다."
  - "파드를 3개로 유지하라고 적어 두면 하나를 지워도 새 파드가 생깁니다. 2개만 남기려면 원하는 개수를 2로 바꿉니다."
tags: [쿠버네티스, 파드, 컨트롤러, StatefulSet, spec, status]
needs: [container-is-a-process]
next: [etcd-watch, pod-deployment-service, argo-cd-gitops]
sources:
  - { t: "쿠버네티스 공식 실습에서 파드를 지우고 다시 띄우는 과정", u: "https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/" }
  - { t: "쿠버네티스 컨트롤러", u: "https://kubernetes.io/docs/concepts/architecture/controller/" }
  - { t: "쿠버네티스 구성 요소", u: "https://kubernetes.io/docs/concepts/architecture/" }
  - { t: "StatefulSet API의 spec과 status", u: "https://kubernetes.io/docs/reference/kubernetes-api/apps/stateful-set-v1/" }
  - { t: "StatefulSet 컨트롤러가 빠진 번호를 찾는 코드", u: "https://github.com/kubernetes/kubernetes/blob/master/pkg/controller/statefulset/stateful_set_control.go" }
---

웹 서버 세 개가 돌아가고 있습니다. 둘이면 충분해서 하나를 지웁니다. 분명히 지웠다는 답이 왔는데 잠시 뒤 목록을 보니 또 셋입니다. 이름까지 똑같습니다.

## 지웠는데 왜 또 보일까

쿠버네티스는 컨테이너를 하나 이상 묶어서 실행합니다. 이 묶음을 파드라고 합니다. 여기서는 파드 하나에 웹 서버 하나가 들어 있습니다.

쿠버네티스에 명령을 내리는 도구가 `kubectl`입니다. 공식 실습에서 마지막 파드인 `web-2`를 지운 뒤 목록을 지켜보는 대목입니다.

```console
$ kubectl delete pod web-2
pod "web-2" deleted
$ kubectl get pod -l app=nginx --watch
NAME      READY     STATUS              RESTARTS   AGE
web-0     1/1       Running             0          4m
web-1     1/1       Running             0          4m
web-2     0/1       ContainerCreating   0          11s
web-2     1/1       Running             0          18s
```

`-l app=nginx`는 `app=nginx`라는 표시가 붙은 파드만 골라냅니다. `--watch`를 붙이면 상태가 바뀔 때마다 한 줄씩 더 나옵니다. 그래서 `web-2`가 두 줄입니다.

맨 오른쪽 **`AGE`는 파드가 생긴 뒤 흐른 시간**입니다. 앞의 둘은 4분이 지났는데 `web-2`는 이제 11초입니다. 18초째에는 실행 중(`Running`)으로 바뀌었습니다. 예전 파드는 지워졌고 같은 이름의 새 파드가 생겼습니다.

## 파드를 지워도 숫자 3은 남습니다

이 실습에서는 스테이트풀셋(StatefulSet)이 파드를 관리합니다. 파드마다 고정된 번호를 붙여 관리하는 방식입니다. 이름이 `web`이고 개수가 3이면 `web-0`, `web-1`, `web-2`가 있어야 합니다.

유지할 파드 수는 스테이트풀셋 설정에 이렇게 적습니다.

```yaml
spec:
  replicas: 3
```

`spec`에는 원하는 상태를 적습니다. `status`에는 쿠버네티스가 마지막으로 확인한 상태가 담깁니다. 가령 `spec.replicas`가 3이고 `status.replicas`가 2라면, 마지막으로 세어 봤을 때 하나가 모자랐다는 뜻입니다.

그런데 숫자만 봐서는 몇 번이 빠졌는지 모릅니다. 그래서 스테이트풀셋을 맡은 프로그램은 실제 파드 목록을 살핍니다. 이렇게 원하는 상태와 지금 상태를 견주고 차이를 줄이는 프로그램을 **컨트롤러**라고 합니다.

```cycle
title: web-1을 지웠다면 어느 파드가 생길까
center: 목표는 0, 1, 2번
tone: blue
steps:
  - 목록 확인 | 어떤 번호가 남아 있나?
  - 번호 대조 | 0, 2만 있으면 1번이 빠짐
  - 생성 요청 | 빠진 번호가 있으면 새로 만듭니다
  - 변경 감지 | web-1이 목록에 추가됨
```

다시 목록을 봤을 때 세 번호가 다 있으면 더 만들지 않습니다. 그러다 파드가 또 사라지면 같은 일을 되풀이합니다. 이 과정을 조정 루프(reconcile loop)라고 합니다.

## 새 파드는 어디에서 뜰까

새 파드가 목록에 오르면 어느 서버에서 실행할지 골라야 합니다. 쿠버네티스에서는 파드가 올라가는 서버를 노드라고 부릅니다.

쿠버네티스에서는 여러 컨트롤러가 저마다 같은 방식으로 일합니다. 이들을 한데 모아 실행하는 프로그램이 컨트롤러 매니저입니다. 이들이 파드 목록을 읽거나 변경을 요청하는 곳이 API 서버입니다. API 서버는 설정과 상태를 `etcd`라는 저장소에 기록합니다.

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

스케줄러는 아직 노드가 정해지지 않은 파드를 찾아 자리가 있는 노드를 고릅니다. 각 노드에서 도는 프로그램인 `kubelet`은 자기 노드에 배정된 파드를 살핍니다. 거기에 적힌 대로 컨테이너를 띄우고 상태를 알립니다.

그래서 파드가 목록에 보여도 웹 서버는 아직 준비 중일 수 있습니다. 맨 위 출력에서 `web-2`가 처음 보였을 때도 `READY`가 `0/1`이었습니다. 이 파드에 들어갈 컨테이너 하나가 아직 준비 중이라는 뜻입니다.

## 둘만 남기려면 어디를 고칠까

셸 스크립트에 웹 서버를 띄우는 명령을 세 줄 적습니다. 이렇게 할 일을 순서대로 적는 방식을 명령형이라고 합니다. 스크립트는 세 줄을 실행하고 끝납니다. 나중에 웹 서버 하나가 꺼져도 다시 켜 줄 프로그램은 남아 있지 않습니다.

스테이트풀셋에 적어 둔 3은 **앞으로도 유지할 파드 수**입니다. 손으로 파드를 지워도 개수가 원래대로 돌아가는 이유입니다.

실습에서 둘만 남기려면 스테이트풀셋 `web`의 목표를 바꿉니다.

```bash
kubectl scale statefulset/web --replicas=2
```

이제 필요한 번호는 0번과 1번입니다. 이번에는 컨트롤러가 API 서버에 `web-2`를 지워 달라고 요청합니다.
