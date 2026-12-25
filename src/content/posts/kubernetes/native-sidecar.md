---
title: "로그 수집기 때문에 끝나지 않는 Job을 어떻게 고칠까"
description: "배치 프로그램이 성공해도 로그 수집기가 계속 돌면 Job이 끝나지 않습니다. 수집기를 네이티브 사이드카로 옮겨 같은 작업의 완료 여부를 비교합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "배치와 로그 수집기를 둘 다 `containers`에 두면 수집기가 계속 도는 동안 파드가 성공으로 끝나지 않습니다."
  - "수집기를 `initContainers`로 옮기고 그 항목에 `restartPolicy: Always`를 적으면 앱 컨테이너가 모두 끝난 뒤 쿠버네티스가 수집기를 끕니다."
  - "파드 하나가 성공하면 되는 이 Job은 배치가 성공하고 수집기까지 꺼지면 `Complete`가 됩니다."
tags: [쿠버네티스, Job, 네이티브 사이드카, initContainers, restartPolicy, startupProbe]
needs: [init-order]
next: [mesh-sidecar, job-retry]
sources:
  - { t: "쿠버네티스 v1.38, 사이드카의 시작 조건과 Job 예제", u: "https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/" }
  - { t: "KEP-753, 사이드카의 재시작과 파드 종료 조건", u: "https://github.com/kubernetes/enhancements/blob/2a8c6cb81e744ed3d85b6a651ed9d099a5bf86c1/keps/sig-node/753-sidecar-containers/README.md" }
  - { t: "쿠버네티스 v1.38, Job의 성공 횟수와 완료 시점", u: "https://kubernetes.io/docs/concepts/workloads/controllers/job/" }
  - { t: "쿠버네티스 v1.38.0 노드 테스트, 시작 검사를 둔 사이드카 두 개", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/test/e2e_node/container_lifecycle_test.go#L4170-L4248" }
  - { t: "kubelet v1.38.0 테스트, 사이드카 종료 순서와 유예 시간", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kuberuntime/kuberuntime_termination_order_test.go#L36-L301" }
---

매일 아침 전날 주문을 모아 보고서를 만드는 프로그램이 있습니다. 보고서도 나왔고 프로그램도 오류 없이 끝났습니다. 그런데 보고서를 메일로 보내는 작업은 여전히 앞 작업이 끝나기를 기다립니다.

## 배치는 끝났는데 성공한 파드는 0개입니다

주문을 한꺼번에 처리하는 이런 작업을 배치라고 합니다. 쿠버네티스의 Job은 파드를 띄워 배치를 실행하고 성공한 파드 수를 셉니다. 여기서는 `report`라는 Job이 파드 하나를 띄웁니다. 그 안에서 `batch`가 보고서를 만들고 `collector`가 작업 기록(로그)을 읽습니다.

내 PC에서 실습용 클러스터에 연결한 `kubectl`로 Job 목록의 앞 세 칸을 봅니다. 아래는 [쿠버네티스 v1.38.0의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/printers/internalversion/printers.go#L1285-L1335)을 따른 예시입니다.

```console
$ kubectl get jobs | awk '{print $1, $2, $3}'
NAME STATUS COMPLETIONS
report Running 0/1
```

`COMPLETIONS`의 `0/1`에서 오른쪽 1은 필요한 성공 횟수입니다. 왼쪽 0은 **성공으로 끝난 파드가 아직 없다**는 뜻입니다.

같은 PC에서 `-l`로 `report`가 만든 파드만 골라 [컨테이너 상태](/posts/pod-status/)를 봅니다. [kubectl의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L2100-L2127)에 맞춰 필요한 줄만 남긴 예시입니다.

```console
$ kubectl describe pods -l batch.kubernetes.io/job-name=report
...
Containers:
  batch:
    ...
    State:          Terminated
      Reason:       Completed
      Exit Code:    0
    ...
  collector:
    ...
    State:          Running
    ...
```

`batch`의 종료 코드는 성공을 뜻하는 0입니다. 그 아래 `collector`는 파일 끝까지 읽고도 새 줄이 생기기를 기다립니다. 두 이름이 모두 `Containers` 아래에 있습니다. 쿠버네티스는 둘 다 일을 마쳐야 할 앱으로 봅니다.

## 수집기를 어디에 적을까

같은 파드에서 앱을 돕는 컨테이너를 사이드카라고 합니다. 수집기가 그 역할을 하지만 지금 설정만 보면 어느 쪽이 사이드카인지 알 수 없습니다.

수집기를 `initContainers`로 옮기고 **수집기 항목에 `restartPolicy: Always`를 붙입니다.** 이렇게 지정하면 쿠버네티스가 수집기를 네이티브 사이드카로 관리합니다. 이 기능은 v1.29부터 기본으로 켜졌고 v1.33에서 안정화됐습니다.

파드가 도는 서버에서 컨테이너를 관리하는 프로그램이 kubelet입니다. 파드에는 `restartPolicy: Never`를 그대로 둡니다. 배치가 끝나면 같은 파드에서 다시 실행하지 않겠다는 뜻입니다.

수집기에는 따로 적은 `Always`가 적용됩니다. 배치가 일하는 동안 수집기가 꺼지면 kubelet이 수집기를 다시 띄웁니다. 앱 컨테이너가 모두 끝나면 kubelet이 수집기를 끕니다. 여기서는 배치 하나만 끝나면 됩니다.

## 처음에는 둘 다 앱으로 띄웁니다

리눅스 파드를 띄울 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/) 클러스터를 준비합니다. 내 PC의 새 Bash 창에서 `kubectl config get-contexts`를 실행합니다. 별표가 붙은 줄에서 클러스터와 네임스페이스가 맞는지 봅니다. 네임스페이스는 실습용으로 비워 둔 곳을 씁니다.

내 PC의 같은 창에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 내용을 `report.yaml`로 저장합니다. [공식 Job 예제](https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/#jobs-with-sidecar-containers)처럼 배치는 로그 한 줄만 쓰고 끝납니다. `#`으로 시작하는 두 줄은 주석입니다. 지금은 `batch`와 `collector`가 모두 `containers`에 속합니다.

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: report
spec:
  completions: 1
  template:
    spec:
      restartPolicy: Never
      volumes:
        - name: logs
          emptyDir: {}
      containers:
        - name: batch
          image: alpine:3.25.1
          command: ["sh", "-c", "echo done | tee -a /opt/batch.log"]
          volumeMounts:
            - {name: logs, mountPath: /opt}
      # initContainers:
        - name: collector
          image: alpine:3.25.1
          # restartPolicy: Always
          command: ["sh", "-c", "touch /opt/batch.log && exec tail -f /opt/batch.log"]
          startupProbe:
            exec:
              command: ["test", "-f", "/opt/batch.log"]
          volumeMounts:
            - {name: logs, mountPath: /opt}
```

두 컨테이너는 `emptyDir`로 만든 빈 폴더를 `/opt`에 연결해 함께 씁니다. 배치 안의 `tee -a`는 파일에 `done`을 한 줄 덧붙입니다. 수집기 안의 `touch`는 파일이 없으면 만듭니다. 이어서 [`tail -f`](https://busybox.net/downloads/BusyBox.html)가 새 줄을 읽을 때마다 표준 출력에 씁니다.

내 PC의 작업 폴더에서 [서버에 설정 검사를 요청](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/)한 뒤 Job을 만듭니다.

```bash
kubectl create --dry-run=server -f report.yaml &&
kubectl create -f report.yaml
```

같은 창에서 맨 위의 두 조회 명령을 실행합니다. `batch`가 0으로 끝났는데도 `collector`가 계속 돌면 앞에서 본 `0/1`이 그대로 남습니다.

## 수집기가 파일을 만들면 배치가 뜹니다

내 PC에서 `report.yaml`을 열고 주석 두 줄에서 각각 `#`과 그 뒤 공백 하나를 지웁니다. `initContainers`는 `containers`와, `Always`를 적은 줄은 수집기의 `image`와 들여쓰기를 맞춥니다. 두 결과를 함께 보려고 `metadata.name`은 `report-fixed`로 바꿉니다. 고친 뒤의 수집기 부분은 다음과 같습니다.

```yaml
      initContainers:
        - name: collector
          image: alpine:3.25.1
          restartPolicy: Always
          command: ["sh", "-c", "touch /opt/batch.log && exec tail -f /opt/batch.log"]
```

[일반 초기화 컨테이너](/posts/init-order/)라면 kubelet은 그 컨테이너가 성공으로 끝날 때까지 기다립니다. 네이티브 사이드카는 **시작에 성공하면** 충분합니다. kubelet은 사이드카를 그대로 두고 다음 컨테이너를 띄웁니다.

사이드카에는 [시작 검사](/posts/probes/)인 `startupProbe`를 둘 수 있습니다. [일반 초기화 컨테이너에는 쓸 수 없는 설정입니다.](https://kubernetes.io/docs/concepts/workloads/pods/init-containers/) 위 예제에서 kubelet은 수집기 안에서 `test -f /opt/batch.log`를 실행합니다. 이 검사가 성공하면 배치를 띄웁니다. 검사를 생략하면 수집기 프로세스가 실행 중인지만 봅니다.

여기서 `test -f`는 빈 파일도 통과시킵니다. 배치가 첫 줄을 써야 검사를 통과하도록 바꾸면 배치는 시작조차 못 합니다. 첫 줄을 쓸 프로그램이 검사 결과를 기다리고 있기 때문입니다.

## 먼저 뜬 사이드카가 나중에 꺼집니다

수집기가 읽은 로그를 외부로 보내는 전달기도 필요하다고 해 봅니다. 두 사이드카를 `initContainers`에 전달기, 수집기 순으로 적습니다. 둘 다 시작 검사를 둡니다.

```seq
title: 사이드카 두 개가 시작 검사를 통과하고 유예 시간 안에 끝날 때
actors: [kubelet, 전달기, 수집기, 배치]
msgs:
  - { from: kubelet, to: 전달기, t: 시작 }
  - { from: 전달기, to: kubelet, t: 시작 검사 성공, dash: true, tone: blue }
  - { from: kubelet, to: 수집기, t: 시작 }
  - { from: 수집기, to: kubelet, t: 시작 검사 성공, dash: true, tone: blue }
  - { from: kubelet, to: 배치, t: 시작 }
  - { gap: 배치가 일하는 동안 셋 다 실행 중 }
  - { note: 성공 종료, at: 배치, tone: green }
  - { from: kubelet, to: 수집기, t: 종료 요청 }
  - { note: 종료, at: 수집기 }
  - { from: kubelet, to: 전달기, t: 종료 요청 }
  - { note: 종료, at: 전달기 }
```

배치가 끝나면 kubelet은 `initContainers`에 적은 역순으로 사이드카를 끕니다. 수집기가 종료 직전에 로그를 보낼 때도 전달기는 아직 떠 있습니다.

> [!WARNING]
> 파드의 [종료 유예 시간](/posts/graceful-shutdown-502/)이 다 되면 남은 사이드카가 강제로 꺼질 수 있습니다. Job이 성공해도 마지막 로그가 도착했는지는 로그를 받는 쪽에서 따로 확인합니다.

## 두 Job의 완료 횟수를 비교합니다

수집기 하나만 둔 예제로 돌아옵니다. 내 PC의 같은 작업 폴더에서 수정한 파일을 검사하고 새 Job을 만듭니다.

```bash
kubectl create --dry-run=server -f report.yaml &&
kubectl create -f report.yaml
```

v1.31부터 기본 설정에서는 Job에 속한 파드가 모두 종료된 뒤에야 `Complete`가 붙습니다. 이 예제에서는 아래에서 설명하는 이유로 약 30초 뒤에 `Complete`가 됩니다. 내 PC에서 새 파드의 상태를 봅니다. 아래는 두 컨테이너가 모두 끝난 경우의 예시입니다. [kubectl의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L836-L839)에 맞춰 필요한 줄만 남겼습니다.

```console
$ kubectl describe pods -l batch.kubernetes.io/job-name=report-fixed
...
Init Containers:
  collector:
    ...
    State:          Terminated
    ...
Containers:
  batch:
    ...
    State:          Terminated
      Reason:       Completed
      Exit Code:    0
    ...
```

`collector`가 `Init Containers` 아래로 옮겨 갔고 상태도 `Terminated`로 바뀌었습니다.

예시에서 `exec`로 실행한 `tail`은 컨테이너의 PID 1로서 [처리기를 둔 신호만 받으므로](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html) SIGTERM으로는 끝나지 않습니다. 그래서 [유예 시간(기본 30초)](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/)이 지나면 수집기가 SIGKILL로 종료되고, `Complete`도 그만큼 늦게 붙습니다. 실제 수집기는 SIGTERM을 받으면 남은 로그를 보내고 스스로 종료해야 합니다.

종료 신호를 받은 수집기의 종료 코드는 0이 아닐 수도 있습니다. [kubelet의 테스트](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kubelet_pods_test.go#L3079-L3095)에서는 수집기가 이렇게 끝나도 앱 컨테이너가 모두 성공하면 파드를 성공으로 봅니다.

내 PC의 같은 창에서 처음 쓴 명령을 다시 실행해 두 Job의 상태를 봅니다. 새 파드가 성공했을 때의 출력 예시입니다. [v1.38.0의 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/printers/internalversion/printers.go#L1285-L1335)을 따랐습니다.

```console
$ kubectl get jobs | awk '{print $1, $2, $3}'
NAME STATUS COMPLETIONS
report Running 0/1
report-fixed Complete 1/1
```

같은 배치를 돌렸는데 수집기를 사이드카로 둔 `report-fixed`만 `1/1`입니다. 내 PC의 같은 창에서 `kubectl delete job report report-fixed`로 직접 만든 두 Job을 지웁니다.
