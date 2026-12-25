---
title: "설정 파일을 다 쓴 뒤에 앱을 띄우려면"
description: "같은 폴더를 쓰는데도 앱이 설정 파일을 못 찾을 때, 파드 설정 한 줄로 파일 작성과 검사, 앱 실행 순서를 정합니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "설정 파일은 앱과 함께 쓰는 `emptyDir`에 두고, 파일 작성과 검사는 `initContainers`에 적은 일반 초기화 컨테이너 두 개에 맡깁니다."
  - "첫 번째가 성공으로 끝나야 두 번째가 시작하고, 두 번째도 성공으로 끝나야 앱이 뜹니다."
  - "앱이 뜬 뒤에도 설정 변경을 계속 지켜볼 프로그램은 사이드카로 둡니다."
tags: [쿠버네티스, 초기화 컨테이너, initContainers, emptyDir, restartPolicy]
needs: [pod-pair]
next: [native-sidecar, pod-status]
sources:
  - { t: "쿠버네티스 v1.38, 초기화 컨테이너 두 개를 둔 예제와 재실행 조건", u: "https://kubernetes.io/docs/concepts/workloads/pods/init-containers/" }
  - { t: "쿠버네티스 v1.38, 파드와 컨테이너의 재시작 정책", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/" }
  - { t: "kubelet v1.38.0 소스, 다음 초기화 컨테이너를 고르는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kuberuntime/kuberuntime_container.go#L1332-L1359" }
  - { t: "kubelet v1.38.0 소스, 일반 초기화 컨테이너의 종료 코드 확인", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/prober/prober_manager.go#L402-L416" }
  - { t: "kubelet v1.38.0 소스, 파드의 초기화 완료 판정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/status/generate.go#L182-L280" }
---

설정 파일에 `ko`를 적어 두면 한국어로 인사하는 앱이 있습니다. 처음 켜자마자 파일을 찾을 수 없다며 꺼집니다. 그런데 앱이 찾던 폴더를 열어 보면 파일도 있고 `ko`도 적혀 있습니다.

## 앱이 먼저 빈 폴더를 봤습니다

`greeting` 파드에서 `write`가 파일을 쓰고 `check`가 내용을 검사합니다. `app`은 파일을 읽어 인사말을 고릅니다. 세 컨테이너의 `/config`에 [같은 볼륨](/posts/pod-pair/)을 연결했습니다. 빈 폴더로 시작하는 `emptyDir`입니다.

내 PC에서 `-c` 뒤에 컨테이너 이름을 적어 각 프로그램의 기록(로그)을 봅니다. 뒤에 나올 파이썬 코드의 출력을 [`kubectl logs` 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)에 맞춰 쓴 예시입니다.

```console
$ kubectl logs greeting -c app
설정 파일 없음
$ kubectl logs greeting -c write
ko 저장 완료
```

이 예에서는 앱이 꺼진 뒤에야 `write`가 떠서 파일을 썼습니다. 그래서 `설정 파일 없음`과 `저장 완료`가 둘 다 맞습니다.

셋을 파드의 `spec.containers`에 나란히 적으면 앱은 `write`가 끝나기를 기다리지 않습니다. `write`를 목록 맨 위로 옮겨도 마찬가지입니다. 먼저 시작해도 **다 쓰기 전에** 앱이 파일을 열 수 있습니다.

## 두 작업이 성공해야 앱이 뜹니다

앱이 뜨기 전에 작업을 마치고 종료하는 컨테이너를 일반 초기화 컨테이너라고 합니다. [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/)의 공식 예제처럼 `spec.initContainers`에 두 개를 적습니다.

```flow
title: 새 파드에서 일반 초기화 컨테이너 두 개가 성공할 때
steps:
  - t: write
    d: /config/lang에 ko 쓰기
    next: 성공 종료
    tone: blue
  - t: check
    d: ko 또는 en인지 검사
    next: 성공 종료
    tone: blue
  - t: app
    d: ko를 읽고 한국어로 인사
    tone: green
```

프로그램이 끝날 때 결과를 알리는 숫자를 종료 코드라고 합니다. 0이면 성공입니다.

파드를 실행할 서버에서 컨테이너를 띄우는 프로그램이 kubelet입니다. kubelet은 앞 컨테이너가 종료 코드 0으로 끝나야 다음 컨테이너를 띄웁니다.

kubelet은 `lang` 파일을 열어 보지 않습니다. `write`가 빈 파일만 만들고 0으로 끝나도 `check`를 실행합니다. 이때 `check`가 실패를 알려야 앱이 빈 파일을 읽지 않습니다.

`check`가 검사를 마친 뒤에도 파일이 바뀌는지 계속 지켜본다면 앱은 뜨지 못합니다. 변경을 지켜보는 일은 앱과 함께 계속 도는 컨테이너인 사이드카에 맡깁니다.

## 처음에는 셋을 한 목록에 둡니다

리눅스 컨테이너를 띄울 클러스터와 여기에 접속할 `kubectl`이 필요합니다. 내 PC의 새 Bash 창에서 [`kubectl config get-contexts`](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_config/kubectl_config_get-contexts/)를 실행합니다. 별표가 붙은 줄의 클러스터와 네임스페이스가 실습용인지 봅니다. 네임스페이스는 파드 이름을 구분하는 공간입니다.

내 PC의 같은 창에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

[공식 예제](https://kubernetes.io/docs/concepts/workloads/pods/init-containers/#init-containers-in-use)를 응용한 아래 설정을 `greeting.yaml`로 저장합니다. 각 컨테이너에서 [파이썬](https://hub.docker.com/_/python/tags?name=slim)이 `args` 아래 코드를 실행합니다. `# initContainers:`는 주석이라 셋 다 `containers`에 속합니다. 첫 실행만 보려고 `Never`로 자동 재시작을 끕니다.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: greeting
spec:
  restartPolicy: Never
  volumes:
    - name: config
      emptyDir: {}
  containers:
    - name: app
      image: python:3.15.3-slim
      volumeMounts:
        - {name: config, mountPath: /config, readOnly: true}
      command: ["python", "-c"]
      args:
        - |
          import sys
          from pathlib import Path
          try:
              lang = Path("/config/lang").read_text()
          except FileNotFoundError:
              sys.exit("설정 파일 없음")
          print({"ko": "안녕하세요", "en": "Hello"}[lang])
  # initContainers:
    - name: write
      image: python:3.15.3-slim
      volumeMounts:
        - {name: config, mountPath: /config}
      command: ["python", "-c"]
      args:
        - |
          from pathlib import Path
          Path("/config/lang").write_text("ko")
          print("ko 저장 완료")
    - name: check
      image: python:3.15.3-slim
      volumeMounts:
        - {name: config, mountPath: /config, readOnly: true}
      command: ["python", "-c"]
      args:
        - |
          import sys
          from pathlib import Path
          if Path("/config/lang").read_text() not in ("ko", "en"):
              sys.exit("지원하지 않는 언어")
```

내 PC의 작업 폴더에서 [`--dry-run=server`](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/)로 설정만 검사한 뒤 파드를 만듭니다.

```bash
kubectl create --dry-run=server -f greeting.yaml &&
  kubectl create -f greeting.yaml
```

앞 명령에서 오류가 나면 거기서 멈춥니다.

같은 창에서 `kubectl get pod greeting`으로 [파드 상태](/posts/pod-status/)를 봅니다. `STATUS`가 `Error`나 `Completed`로 바뀌면 맨 위의 로그 명령 두 개를 실행합니다. `write`가 먼저 다 썼다면 첫 실행부터 `안녕하세요`가 나올 수도 있습니다. `check`의 기록에는 파일이 없다는 Python 오류가 나올 수 있습니다.

내 PC에서 `greeting.yaml`의 `# initContainers:` 줄을 고칩니다. `#`과 그 뒤 공백 하나를 지워 `containers:`와 들여쓰기를 맞춥니다. 이제 `app`이 위에 적혀 있어도 `write`와 `check`가 먼저 성공해야 합니다.

## 검사에 실패하면 파일도 다시 쓸까

검사만 실패했다면 파일은 그대로 남습니다. 컨테이너별 재시작 규칙이 없으면 파드의 `restartPolicy`가 다음 동작을 정합니다. 지금처럼 `Never`라면 일반 초기화 컨테이너가 실패할 때 파드도 실패로 끝납니다. 앱은 뜨지 않습니다.

`Always`나 `OnFailure`라면 kubelet이 실패한 초기화 컨테이너를 다시 실행합니다. 가령 `write`가 `kr`을 쓰고 성공했는데 `check`가 이 값을 거부했습니다. 이때 **`check`만 다시 실행합니다.** 아무리 검사해도 `kr`은 그대로입니다.

```compare
title: check가 실패했을 때 restartPolicy에 따라
panels:
  - t: Never
    tone: red
    steps:
      - check 실패 | 파드가 실패로 끝납니다
      - app | 뜨지 않습니다
  - t: Always 또는 OnFailure
    tone: orange
    steps:
      - check 실패 | check만 다시 실행합니다
      - write | 다시 실행하지 않아 파일은 그대로입니다
```

`write`가 실패하면 같은 파드의 [`emptyDir`](https://kubernetes.io/docs/reference/storage/volume-types/#emptydir)에 앞서 쓴 글자가 남을 수 있습니다. `k`까지 쓰고 멈춘 파일에 `ko`를 이어 쓰면 `kko`가 됩니다. 그래서 위 코드에서는 [`write_text`](https://docs.python.org/3.15/library/pathlib.html#pathlib.Path.write_text)로 처음부터 다시 씁니다.

## 두 작업의 종료 코드와 인사말을 확인합니다

내 PC의 같은 작업 폴더에서 수정한 설정을 검사합니다. 앞에서 직접 만든 실습 파드만 지우고 새 파드를 만듭니다.

```bash
kubectl create --dry-run=client -f greeting.yaml &&
  kubectl delete pod greeting &&
  kubectl create --dry-run=server -f greeting.yaml &&
  kubectl create -f greeting.yaml
```

여기서도 앞 명령에서 오류가 나면 거기서 멈춥니다.

같은 창에서 `kubectl get pod greeting`에 `Completed`가 뜨면 초기화 기록을 봅니다. [공식 문서의 출력 형식](https://kubernetes.io/docs/tasks/debug/debug-application/debug-init-containers/#getting-details-about-init-containers)에 맞춰 두 작업이 성공한 예를 줄여 썼습니다.

```console
$ kubectl describe pod greeting
...
Init Containers:
  write:
    ...
    State:          Terminated
      Reason:       Completed
      Exit Code:    0
    ...
  check:
    ...
    State:          Terminated
      Reason:       Completed
      Exit Code:    0
    ...
```

`Init Containers` 아래에 두 이름이 있고 `Exit Code`가 둘 다 0입니다. 내 PC에서 처음과 같은 명령으로 로그를 읽습니다. 아래는 위 코드의 출력을 [`kubectl logs` 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/)에 맞춰 쓴 예시입니다.

```console
$ kubectl logs greeting -c app
안녕하세요
$ kubectl logs greeting -c write
ko 저장 완료
```

이번에는 앱이 `ko`를 읽어 한국어 인사말을 골랐습니다. 같은 창에서 `kubectl delete pod greeting`으로 실습 파드를 지웁니다.
