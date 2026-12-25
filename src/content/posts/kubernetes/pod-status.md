---
title: "CrashLoopBackOff부터 Pending까지, 파드 상태 읽는 법"
description: "파드가 어디까지 갔다가 멈췄는지에 따라 쿠버네티스가 남긴 기록과 프로그램이 남긴 로그 중 무엇부터 볼지 고릅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "프로그램이 시작도 못 했다면 `kubectl describe pod`에서 `Events`와 컨테이너의 `State`를 봅니다."
  - "시작했다가 자꾸 끝나면 `Last State`에서 종료 이유를 보고 `kubectl logs --previous`로 직전 실행의 로그가 남아 있는지 확인합니다."
  - "`CrashLoopBackOff`는 다음 재시작을 기다린다는 뜻으로, 재시작 정책이 `Always`이면 정상 종료가 빠르게 반복돼도 뜰 수 있습니다."
tags: [kubectl, 파드, CrashLoopBackOff, Pending, OOMKilled, ImagePullBackOff]
needs: [pod-deployment-service]
next: [probes, requests-limits, cri-runtime]
sources:
  - { t: "쿠버네티스 문서: 파드의 생명주기와 재시작 간격", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/" }
  - { t: "쿠버네티스 실습: 메모리 한도를 넘긴 컨테이너", u: "https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/" }
  - { t: "쿠버네티스 문서: 파드의 Events 읽기", u: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/" }
  - { t: "쿠버네티스 소스: Event의 보존 기간과 한계", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/types.go#L8308-L8313" }
  - { t: "NGINX 소스: 설정 검사 결과와 종료 코드", u: "https://github.com/nginx/nginx/blob/release-1.30.9/src/core/nginx.c#L293-L326" }
---

웹 서버를 띄우고 내 PC에서 `kubectl get pods`로 파드 목록을 봤습니다. 늘 `Running`이 뜨던 자리에 처음 보는 말이 있습니다. 무슨 뜻인지 찾아보려고 다시 조회했더니 벌써 `Running`으로 돌아왔습니다. 이제 괜찮은 걸까요?

## Running 옆의 숫자가 달라졌습니다

내 PC에서 `kubectl`로 같은 파드를 두 번 조회합니다. 파드 이름과 네임스페이스는 내 클러스터에 맞게 바꿉니다. 아래는 쿠버네티스 공식 메모리 실습에 나온 출력입니다.

```console
$ kubectl get pod memory-demo-2 --namespace=mem-example
NAME            READY     STATUS      RESTARTS   AGE
memory-demo-2   0/1       OOMKilled   1          37s
$ kubectl get pod memory-demo-2 --namespace=mem-example
NAME            READY     STATUS    RESTARTS   AGE
memory-demo-2   1/1       Running   2          40s
```

오른쪽 `RESTARTS`가 1에서 2로 늘었습니다. 그사이 컨테이너가 한 번 더 시작됐습니다. 재시작 전의 종료 이유는 `lastState`에 남습니다.

내 PC에서 같은 명령에 `--output=yaml`을 붙입니다. 공식 실습 출력에서 종료 코드와 이유만 남겼습니다.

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

`OOMKilled`의 OOM은 Out Of Memory, 메모리가 모자랐다는 뜻입니다. 이 실습에서는 메모리를 100 MiB까지만 쓰도록 정해 놓고 250 MiB를 쓰려고 했습니다. 한도를 넘기자 리눅스 커널이 프로그램을 강제로 끝냈습니다.

그때 남은 종료 코드가 `137`입니다. 프로그램이 스스로 `exit 137`로 끝나도 같은 숫자가 남습니다. 메모리 때문인지는 **`reason`까지 봐야** 알 수 있습니다.

## 프로그램이 한 번이라도 떴을까요?

웹 서버가 뜨려면 먼저 파드를 실행할 컴퓨터가 정해져야 합니다. 이 컴퓨터를 노드라고 합니다.

노드에서는 볼륨을 연결하고 네트워크를 설정합니다. 볼륨은 컨테이너에 연결해 쓰는 저장 공간입니다. 웹 서버를 실행하는 데 필요한 파일을 묶어 둔 이미지도 준비합니다.

내 PC에서 `kubectl describe pod web`을 실행합니다. `web`은 현재 네임스페이스에 있는 내 파드 이름으로 바꿉니다. 맨 아래 `Events`에서 파드를 띄울 때 남긴 기록을 봅니다.

```flow
title: 이미지를 새로 받아 정상적으로 시작한 예
desc: 쿠버네티스 공식 문서의 Events에서 Reason을 읽은 순서입니다.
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

예를 들어 이미지를 받지 못하면 `Pulling` 다음에 `Failed`가 찍힙니다. 웹 서버는 아직 설정 파일을 열어 보지도 못했습니다. 이때는 웹 서버 로그보다 `Failed`와 같은 줄의 `Message`를 먼저 봅니다.

이벤트는 보관 기간이 정해져 있고 일부가 빠질 수 있습니다. `Events`가 비어 있으면 같은 화면에 컨테이너의 `State`나 `Last State`가 있는지 봅니다.

**`STATUS`는 파드 단계와 컨테이너 상태 등을 종합한 표시**입니다. 파드의 단계(`status.phase`)는 노드를 고를 때도 처음 이미지를 받을 때도 `Pending`입니다.

예를 들어 파드에 하나뿐인 컨테이너가 이미지를 못 받아 재시도를 기다리면 컨테이너의 대기 이유(`state.waiting.reason`)는 `ImagePullBackOff`입니다. 이때 `STATUS`에는 `Pending` 대신 `ImagePullBackOff`가 보입니다.

| `STATUS`에 보이는 말 | 어디까지 왔나 | 먼저 볼 곳 |
| --- | --- | --- |
| `Pending` | 아직 실행 준비가 안 됨 | `Node`에 노드 이름이 있는지 |
| `ContainerCreating` | 노드에서 컨테이너를 준비하는 중 | `Events`에서 어떤 작업이 반복되는지 |
| `ImagePullBackOff` | 이미지를 못 받아 다시 시도할 때까지 대기 | `Events`에서 이미지를 못 받은 이유 |
| `CrashLoopBackOff` | 재시작을 거듭하다가 잠시 대기 | `Last State`와 직전 로그 |
| `OOMKilled` | 메모리가 모자라 강제 종료됨 | 직전 실행의 메모리 사용량과 한도 |
| `Terminating` | 삭제 요청을 받음 | 종료 유예 시간과 남은 정리 작업 |

`Pending`이 길어지면 `Node` 칸에 이름이 있는지 봅니다. 이름이 없고 `Events`에 `FailedScheduling`이 보이면 자리를 못 찾은 겁니다. 메시지가 `Insufficient memory`라면 각 노드의 할당 가능 메모리에서 기존 파드의 메모리 요청량을 빼 봅니다. 계산 방법은 [노드 장애와 여유 용량 글](/posts/node-loss-capacity/)에 있습니다.

`ContainerCreating`에서 `FailedMount`가 반복된다면 볼륨을 연결하지 못한 겁니다. `Message`에 나온 볼륨 이름을 같은 화면의 `Volumes`에서 찾습니다.

`ImagePullBackOff`라면 이미지 다운로드 실패 기록을 찾습니다. 이미지 이름이나 버전을 잘못 적었을 때와 이미지를 받을 권한이 없을 때는 고칠 곳이 다릅니다.

## CrashLoopBackOff일 때는 직전 로그를 봅니다

`BackOff`는 다음 시도까지 잠시 기다린다는 뜻입니다. 이번에는 컨테이너를 다시 시작하려고 기다립니다.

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

기본 설정에서는 대기 시간이 두 배씩 늘다가 5분에 이릅니다. 그 뒤로도 5분씩 기다렸다가 다시 시도합니다. 컨테이너가 10분 동안 문제없이 돌면 대기 시간도 처음으로 돌아갑니다. 쿠버네티스 1.35부터는 노드마다 kubelet 설정 파일의 [`crashLoopBackOff.maxContainerRestartPeriod`](https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/)로 최대 대기 시간을 1초에서 5분 사이로 줄일 수 있습니다.

웹 서버 파드에 NGINX 컨테이너 하나만 있다고 해 봅니다. 컨테이너의 시작 명령은 설정을 검사하는 `nginx -t -c /etc/nginx/web.conf`입니다.

내 PC에서 파드 상태를 먼저 확인한 뒤 컨테이너가 직전에 남긴 로그를 봅니다. 아래는 [kubectl의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L2100-L2127)과 [NGINX 소스의 오류 문구](https://github.com/nginx/nginx/blob/release-1.30.9/src/core/ngx_conf_file.c#L182-L186)를 바탕으로 만든 출력 예시입니다.

```console
$ kubectl describe pod web
...
    State:          Waiting
      Reason:       CrashLoopBackOff
    Last State:     Terminated
      Reason:       Error
      Exit Code:    1
...
$ kubectl logs web --previous
... open() "/etc/nginx/web.conf" failed (2: No such file or directory)
nginx: configuration file /etc/nginx/web.conf test failed
```

`State` 아래의 `CrashLoopBackOff`는 지금 재시작을 기다린다는 뜻입니다. `Last State`의 `Error`와 종료 코드 `1`만으로는 어디서 실패했는지 모릅니다. 직전 로그의 `test failed` 바로 위에 `No such file or directory`가 보입니다. NGINX가 지정한 경로에서 설정 파일을 찾지 못해 검사가 실패했습니다.

[`--previous`](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)는 직전 실행의 로그가 남아 있을 때 그 로그만 보여 줍니다. 파드에 컨테이너가 여럿이면 `-c` 뒤에 `Last State`를 확인한 컨테이너 이름을 적습니다.

그런데 `nginx -t`는 검사를 통과해도 웹 서버를 띄우지 않고 종료 코드 `0`으로 끝납니다. 디플로이먼트가 만든 파드의 재시작 정책은 `Always`입니다. 컨테이너가 이 정책을 따르면 성공해도 다시 실행합니다. 검사가 매번 곧바로 끝나면 `CrashLoopBackOff`가 뜰 수 있습니다. 이때는 시작 명령이 검사만 하도록 돼 있는지 봅니다.

## 삭제를 요청했는데 Terminating이 길어진다면

보통 삭제를 요청하면 쿠버네티스는 프로그램이 하던 일을 마칠 시간을 줍니다. 이 유예 시간이 한참 지나도 파드가 남아 있다면 먼저 노드를 봅니다. 내 PC에서 `kubectl get pod web -o wide`로 파드가 있는 노드를 찾고, `kubectl get node <노드 이름>`에서 그 노드가 `NotReady`인지 확인합니다. 노드가 꺼지거나 연결이 끊기면 kubelet이 컨테이너 종료를 알리지 못해 파드가 `Terminating`에 머뭅니다.

노드가 정상이면 `kubectl get pod web -o yaml`에서 `metadata.finalizers`에 남은 항목이 있는지 봅니다.

[파이널라이저](https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/)는 삭제 전에 끝내야 할 정리 작업을 표시합니다. 작업을 맡은 프로그램이 정리를 마치고 자기 항목을 지웁니다. 항목이 하나라도 남아 있으면 컨테이너가 이미 끝났어도 파드는 지워지지 않습니다. 파드 단계가 `Succeeded`나 `Failed`라면 `STATUS`에 `Completed`나 `Error`가 보일 수도 있습니다.

> [!WARNING]
> 파이널라이저 이름만 지우면 정리할 자원이 그대로 남을 수 있습니다. 먼저 그 이름으로 정리를 맡은 프로그램을 찾아 로그를 확인합니다. 찾는 순서는 [파이널라이저 글](/posts/finalizer-stuck/)에서 다룹니다.
