---
title: "CrashLoopBackOff부터 Pending까지, 파드 상태 읽는 법"
description: "파드가 어디까지 갔다가 멈췄는지에 따라 쿠버네티스가 남긴 기록과 프로그램이 남긴 로그 중 무엇부터 볼지 고릅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "프로그램이 시작도 못 했다면 `kubectl describe pod`의 `Events`부터 봅니다."
  - "시작했다가 자꾸 끝나면 `Last State`에서 종료 이유를 보고 `kubectl logs --previous`로 직전 실행의 로그를 읽습니다."
  - "`CrashLoopBackOff`는 다음 재시작을 기다린다는 뜻입니다. 정상적으로 끝난 프로그램도 재시작을 거듭하면 이 표시가 뜹니다."
tags: [kubectl, 파드, CrashLoopBackOff, Pending, OOMKilled, ImagePullBackOff]
needs: [pod-deployment-service]
next: [probes, requests-limits]
sources:
  - { t: "쿠버네티스 문서: 파드의 생명주기와 재시작 간격", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/" }
  - { t: "쿠버네티스 실습: 메모리 한도를 넘긴 컨테이너", u: "https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/" }
  - { t: "쿠버네티스 문서: 파드의 Events 읽기", u: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/" }
  - { t: "Google Kubernetes Engine: CrashLoopBackOff와 정상 종료", u: "https://docs.cloud.google.com/kubernetes-engine/docs/troubleshooting/crashloopbackoff-events" }
  - { t: "쿠버네티스 문서: 파이널라이저", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/" }
---

웹 서버를 띄우고 `kubectl get pods`를 쳤습니다. 늘 `Running`이 뜨던 자리에 처음 보는 말이 있습니다. 무슨 뜻인지 찾아보려고 다시 쳤더니 벌써 `Running`으로 돌아왔습니다. 이제 괜찮은 걸까요?

## Running 옆의 숫자가 달라졌습니다

쿠버네티스 공식 실습에서 같은 파드를 두 번 조회한 화면입니다.

```console
$ kubectl get pod memory-demo-2 --namespace=mem-example
NAME            READY     STATUS      RESTARTS   AGE
memory-demo-2   0/1       OOMKilled   1          37s
$ kubectl get pod memory-demo-2 --namespace=mem-example
NAME            READY     STATUS    RESTARTS   AGE
memory-demo-2   1/1       Running   2          40s
```

오른쪽 `RESTARTS`가 1에서 2로 늘었습니다. 그사이 컨테이너가 한 번 더 시작됐습니다. 그런데 다시 시작한 뒤에는 왜 끝났는지 어디서 볼 수 있을까요?

같은 명령에 `--output=yaml`을 붙이면 지난번 실행 기록까지 나옵니다.

```console
$ kubectl get pod memory-demo-2 --output=yaml --namespace=mem-example
...
lastState:
  terminated:
    ...
    exitCode: 137
    ...
    reason: OOMKilled
    ...
```

`lastState`는 직전 실행이 어떻게 끝났는지 보여 줍니다. `OOMKilled`의 OOM은 Out Of Memory, 메모리가 모자랐다는 뜻입니다. 이 실습에서는 메모리를 100 MiB까지만 쓰도록 정해 놓고 250 MiB를 쓰려고 했습니다. 한도를 넘기자 리눅스 커널이 프로그램을 강제로 끝냈습니다.

그때 남은 종료 코드가 `137`입니다. 프로그램이 스스로 `exit 137`로 끝나도 같은 숫자가 남습니다. 메모리 때문인지는 **`reason`까지 봐야** 알 수 있습니다.

## 프로그램이 한 번이라도 떴을까요?

웹 서버가 뜨려면 먼저 파드를 실행할 컴퓨터가 정해져야 합니다. 이 컴퓨터를 노드라고 합니다. 노드가 정해져도 바로 웹 서버가 뜨지는 않습니다.

노드에서는 볼륨을 연결하고 네트워크를 설정합니다. 볼륨은 컨테이너에 연결해 쓰는 저장 공간입니다. 웹 서버를 실행하는 데 필요한 파일을 묶어 둔 이미지도 준비합니다.

파드 이름이 `web`이라면 `kubectl describe pod web`을 쳐 봅니다. 맨 아래 `Events`에 쿠버네티스가 파드를 띄우면서 한 일이 나옵니다.

```flow
title: 이미지를 새로 받을 때 Events의 Reason 칸에 찍히는 순서
steps:
  - t: Scheduled
    d: 파드를 실행할 노드를 골랐습니다
  - t: Pulling
    d: 이미지를 받기 시작했습니다
    tone: orange
  - t: Pulled
    d: 이미지를 다 받았습니다
    tone: blue
  - t: Created
    d: 컨테이너를 만들었습니다
  - t: Started
    d: 컨테이너를 시작했습니다
    tone: green
```

가령 첫 `Pulling` 다음에 `Pulled` 대신 `Failed`가 찍혔습니다. 웹 서버는 아직 설정 파일을 열어 보지도 못했습니다. 이때는 웹 서버 로그를 찾을 필요가 없습니다. `Failed`와 같은 줄의 `Message`에 이미지를 못 받은 이유가 나옵니다.

| `STATUS`에 보이는 말 | 어디까지 왔나 | 먼저 볼 곳 |
| --- | --- | --- |
| `Pending` | 아직 실행 준비가 안 됨 | `Node`에 노드 이름이 있는지 |
| `ContainerCreating` | 노드에서 컨테이너를 준비하는 중 | `Events`에서 어떤 작업이 반복되는지 |
| `ImagePullBackOff` | 이미지를 못 받아 다시 시도할 때까지 대기 | `Events`에서 이미지를 못 받은 이유 |
| `CrashLoopBackOff` | 재시작을 거듭하다가 잠시 대기 | `Last State`와 직전 로그 |
| `OOMKilled` | 메모리가 모자라 강제 종료됨 | 직전 실행의 메모리 사용량과 한도 |
| `Terminating` | 삭제 요청을 받음 | 종료 유예 시간과 남은 정리 작업 |

`Pending`이 길어지면 `Node`부터 보는 데는 이유가 있습니다. 쿠버네티스는 노드를 찾는 시간도, 노드가 이미지를 받는 시간도 파드의 `Pending` 단계에 넣습니다. `kubectl get pods`의 `STATUS` 칸에는 이보다 구체적인 말이 뜨기도 합니다.

`Node` 칸에 이름이 없고 `Events`에 `FailedScheduling`이 보이면 자리를 못 찾은 겁니다. 가령 파드가 요청한 만큼 메모리를 내줄 노드가 없을 수 있습니다. 이때는 각 노드에서 다른 파드에 배정하고 남은 메모리가 얼마인지 봅니다.

`ContainerCreating`에서 `FailedMount`가 반복된다면 볼륨을 연결하지 못한 겁니다. `Message`에 나온 볼륨 이름을 같은 화면의 `Volumes`에서 찾습니다.

`ImagePullBackOff`라면 `BackOff`가 뜨기 직전의 실패 기록을 봅니다. 이미지 이름이나 버전을 잘못 적었을 때와 이미지를 받을 권한이 없을 때는 고칠 곳이 다릅니다.

## CrashLoopBackOff일 때는 직전 로그를 봅니다

`BackOff`는 다음 시도까지 잠시 기다린다는 뜻입니다. 앞에서는 이미지를 다시 받으려고 기다렸습니다. 이번에는 컨테이너를 다시 시작하려고 기다립니다.

```bars
title: 컨테이너가 뜨자마자 계속 끝날 때의 기본 대기 시간
rows:
  - { t: 첫 대기, v: 10, label: 10초 }
  - { t: 두 번째, v: 20, label: 20초 }
  - { t: 세 번째, v: 40, label: 40초 }
  - { t: 네 번째, v: 80, label: 1분 20초 }
  - { t: 다섯 번째, v: 160, label: 2분 40초 }
  - { t: 여섯 번째부터, v: 300, label: 5분, tone: orange }
```

기본 설정에서는 기다리는 시간이 두 배씩 늘다가 5분에서 멈춥니다. 재시작을 포기한 게 아닙니다. 컨테이너가 10분 동안 문제없이 돌면 대기 시간도 처음으로 돌아갑니다.

`kubectl describe pod web`의 `State`에 지금 기다리는 이유가 나옵니다. 바로 아래 `Last State`에서 지난번에 끝난 이유와 종료 코드를 봅니다. 그때 웹 서버가 남긴 말은 다음 명령으로 읽습니다.

```bash
kubectl logs web --previous
```

`--previous`를 붙이면 지금 실행 중인 웹 서버가 있어도 직전 실행의 로그만 나옵니다. 파드에 컨테이너가 여럿이면 `-c` 뒤에 컨테이너 이름을 적습니다.

그런데 로그에 오류가 없고 종료 코드도 `0`이면 어떨까요? 웹 서버를 켜는 대신 설정 문법만 검사하는 명령을 넣었다고 가정합니다. 문법이 맞으면 검사를 마치고 정상적으로 끝납니다.

디플로이먼트가 만든 파드의 재시작 정책은 `Always`입니다. 성공해도 다시 실행합니다. 매번 검사를 통과하고 곧바로 끝나니 결국 `CrashLoopBackOff`가 뜹니다. 이때는 설정 파일을 고칠 게 없습니다. 컨테이너가 시작할 때 어떤 명령을 실행하는지 봅니다.

## 삭제를 요청했는데 Terminating이 길어진다면

삭제를 요청하면 쿠버네티스는 프로그램이 하던 일을 마칠 시간을 줍니다. 이 유예 시간이 한참 지나도 파드가 남아 있다면 `kubectl get pod web -o yaml`로 `metadata.finalizers`를 봅니다.

파이널라이저(finalizer)는 삭제 전에 끝내야 할 정리 작업을 표시합니다. 작업을 맡은 프로그램이 정리를 마치고 자기 항목을 지웁니다. 항목이 하나라도 남아 있으면 컨테이너가 이미 끝났어도 파드는 지워지지 않습니다. 이때 `STATUS`에는 `Terminating` 대신 `Completed`나 `Error`가 보일 수도 있습니다.

> [!WARNING]
> 파이널라이저 이름만 지우면 정리할 자원이 그대로 남을 수 있습니다. 먼저 그 이름으로 정리를 맡은 프로그램을 찾아 로그를 확인합니다.
