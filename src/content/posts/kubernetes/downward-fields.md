---
title: "앱은 자기 파드 이름과 메모리 한도를 어떻게 알까"
description: "파드 UID를 로그에 남기고, 메모리 한도를 두 배로 늘린 뒤 환경 변수와 파일에서 읽은 값이 왜 달라지는지 확인합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Downward API는 앱에 파드 조회 권한을 주지 않고도 파드 정보를 전달합니다."
  - "파드 이름과 UID는 `fieldRef`로, 컨테이너의 메모리 한도는 `resourceFieldRef`로 고릅니다."
  - "컨테이너 재시작 없이 한도를 바꾸면 환경 변수는 그대로지만 폴더째 연결한 `downwardAPI` 볼륨의 파일은 갱신됩니다."
tags: [쿠버네티스, Downward API, fieldRef, resourceFieldRef, 환경 변수, 파드 UID]
needs: [pod-unit]
next: [configmap-reload, requests-limits]
sources:
  - { t: "쿠버네티스 v1.38, Downward API가 지원하는 필드와 갱신 조건", u: "https://kubernetes.io/docs/concepts/workloads/pods/downward-api/" }
  - { t: "쿠버네티스 공식 실습, 환경 변수로 파드 정보 읽기", u: "https://kubernetes.io/docs/tasks/inject-data-application/environment-variable-expose-pod-information/" }
  - { t: "쿠버네티스 공식 실습, 볼륨 파일로 파드 정보 읽기", u: "https://kubernetes.io/docs/tasks/inject-data-application/downward-api-volume-expose-pod-information/" }
  - { t: "쿠버네티스 v1.38.0 소스, 메모리 단위 변환과 올림", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/api/v1/resource/helpers.go#L160-L165" }
  - { t: "쿠버네티스 공식 실습, 실행 중인 컨테이너의 CPU와 메모리 변경", u: "https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/" }
---

웹 서버를 새로 띄웠는데 예전 로그에도 새 로그에도 서버 이름이 `web`으로 찍힙니다. 어느 쪽에서 오류가 났는지 구분하려고 이름 옆에 파드의 고유 식별자(UID)를 붙이기로 합니다. 그때 웹 서버에 정해 둔 메모리 한도도 같은 줄에 남기고 싶습니다.

## 로그 한 줄에 한도가 두 번 나옵니다

쿠버네티스는 파드 정보를 골라서 앱에 환경 변수나 파일로 건네줄 수 있습니다. 이 기능을 **Downward API**라고 합니다. 앱은 API 서버에 직접 요청할 일이 없으니 파드 조회 권한도 필요 없습니다.

잠시 뒤에 만들 파드의 로그를 먼저 봅니다. 내 PC에서 `kubectl`로 마지막 한 줄을 읽습니다. 아래는 공식 실습의 [환경 변수](https://kubernetes.io/docs/tasks/inject-data-application/environment-variable-expose-pod-information/)와 [볼륨 파일](https://kubernetes.io/docs/tasks/inject-data-application/downward-api-volume-expose-pod-information/) 예제를 같은 단위로 맞춰 쓴 출력 예시입니다. UID는 [공식 문서의 파드](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)에서 가져왔습니다.

```console
$ kubectl logs --tail=1 web
server=web/a6501da1-0447-4262-98eb-c03d4002222e env_MiB=64 file_MiB=64
```

`web/` 뒤가 UID입니다. [이름이 같아도 파드를 새로 만들면 UID가 달라집니다](/posts/pod-unit/). 뒤의 두 숫자는 같은 컨테이너의 메모리 한도입니다. 왼쪽은 환경 변수에서, 오른쪽은 파일에서 읽었습니다. 지금은 둘 다 64MiB입니다.

## 파드에서 고를 값과 컨테이너에서 고를 값

같은 파드 안에서는 어느 컨테이너에서 읽어도 파드 이름과 UID가 같습니다. `fieldRef` 아래의 `fieldPath`에 읽을 항목의 경로를 적습니다. 이름은 `metadata.name`, UID는 `metadata.uid`입니다.

메모리 한도는 컨테이너마다 다를 수 있습니다. `resourceFieldRef`에서는 컨테이너 이름과 읽을 항목을 고릅니다. [요청량과 한도](/posts/requests-limits/) 중 한도를 읽으려면 `resource`에 `limits.memory`를 적습니다. 컨테이너에 메모리 한도를 정하지 않으면 노드에서 파드를 관리하는 kubelet은 그 자리에 [노드의 할당 가능량](https://kubernetes.io/docs/concepts/workloads/pods/downward-api/#fallback-information-for-resource-limits)을 넣습니다. 이 값으로 힙 크기를 정하는 앱은 노드 메모리 전체를 쓰려 할 수 있으니 한도도 함께 정합니다.

실습에는 리눅스 노드가 있는 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/) 시험 클러스터를 씁니다. 내 PC의 `kubectl`도 같은 버전으로 준비하고 실습용 네임스페이스에 연결합니다. `kubectl`을 쓰는 계정에는 그곳에서 파드를 만들고 조회하고 지울 권한이 필요합니다. 파드 로그를 읽고 자원을 변경할 권한도 필요합니다.

내 PC의 Bash에서 `kubectl config view --minify`로 접속할 클러스터와 네임스페이스를 확인합니다. 같은 터미널에서 `kubectl get pods`로 목록을 봅니다. 실습 환경이 맞고 `web`이 없을 때만 진행합니다.

컨테이너 안에서는 `args`에 적은 셸 스크립트가 5초마다 로그를 남깁니다. 내 PC의 같은 터미널에서 파드를 만듭니다. `-f -`는 아래 설정을 파일로 저장하지 않고 바로 읽으라는 뜻입니다.

```bash
kubectl create -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  automountServiceAccountToken: false
  containers:
    - name: app
      image: busybox:1.38.0
      command: ["sh", "-c"]
      args:
        - |
          while true; do
            limit=$(cat /etc/podinfo/mem_limit)
            echo "server=$POD_NAME/$POD_UID env_MiB=$MEM_MIB file_MiB=$limit"
            sleep 5
          done
      resources:
        requests:
          memory: 32Mi
        limits:
          memory: 64Mi
      env:
        - name: POD_NAME
          valueFrom:
            fieldRef:
              fieldPath: metadata.name
        - name: POD_UID
          valueFrom:
            fieldRef:
              fieldPath: metadata.uid
        - name: MEM_MIB
          valueFrom:
            resourceFieldRef:
              resource: limits.memory
              divisor: 1Mi
      volumeMounts:
        - name: podinfo
          mountPath: /etc/podinfo
          readOnly: true
  volumes:
    - name: podinfo
      downwardAPI:
        items:
          - path: mem_limit
            resourceFieldRef:
              containerName: app
              resource: limits.memory
              divisor: 1Mi
YAML
```

`automountServiceAccountToken: false`로 [API 인증용 토큰을 자동으로 넣지 않게](https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/) 했습니다. 파드가 뜨면 내 PC에서 `kubectl logs --tail=1 web`을 실행합니다. 로그에 나온 UID를 적어 두고 두 숫자가 모두 64인지 봅니다.

## 볼륨에서는 컨테이너 이름을 꼭 적습니다

`env`에서 `containerName`을 생략하면 [이 환경 변수를 받는 컨테이너](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kubelet_pods.go#L1096-L1102)인 `app`의 메모리 한도를 씁니다.

볼륨은 컨테이너에 폴더로 연결해서 쓰는 저장 공간입니다. 파드 안의 여러 컨테이너가 한 볼륨을 함께 쓸 수 있습니다. 그래서 볼륨의 `resourceFieldRef`에는 [컨테이너 이름이 필요합니다](https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/). 여기서는 `containerName`에 `app`을 적습니다.

```compare
title: app의 메모리 한도 64Mi를 읽는 두 경로
desc: 양쪽 모두 limits.memory를 고르고 divisor에 1Mi를 적었습니다.
panels:
  - t: 환경 변수
    tone: blue
    steps:
      - app의 env | 컨테이너 이름 생략
      - name | MEM_MIB
      - 셸에서 읽는 법 | $MEM_MIB
  - t: 볼륨 파일
    tone: green
    steps:
      - 파드의 volumes | containerName에 app 지정
      - path | mem_limit
      - mountPath와 합친 경로 | /etc/podinfo/mem_limit
```

## divisor를 빼면 67108864가 찍힙니다

[공식 환경 변수 예제](https://kubernetes.io/docs/tasks/inject-data-application/environment-variable-expose-pod-information/)는 한도가 `64Mi`인 컨테이너에서 `divisor` 없이 메모리 한도를 읽습니다.

```yaml
        - name: MY_MEM_LIMIT
          valueFrom:
            resourceFieldRef:
              containerName: test-container
              resource: limits.memory
```

예제의 `printenv`가 찍는 마지막 값은 `67108864`입니다. 설정에 적은 `64Mi`는 64MiB입니다. 1MiB가 1,048,576바이트이므로 64 × 1,048,576 = 67,108,864바이트입니다.

한도를 얼마로 나눌지 정하는 항목이 `divisor`입니다. 메모리에서 생략하면 기본값은 1바이트입니다. 앞의 `web` 파드에서는 양쪽 다 `1Mi`로 나눴습니다. 그래서 단위 없이 `64`만 나옵니다.

나누어떨어지지 않으면 올림합니다. 가령 `1Gi`는 1,024MiB입니다. `64Mi`를 `1Gi`로 나누면 64 ÷ 1,024 = 0.0625인데 앱은 `1`을 받습니다. 이때도 실제 한도는 64MiB 그대로입니다.

## 노드 이름과 레이블은 어디서 읽을까

로그에 노드 이름도 넣고 싶다면 환경 변수로 받습니다. 파드를 분류할 때는 `app=web` 같은 레이블을 붙입니다. `app`의 값인 `web`만 읽을 때는 두 방법 다 쓸 수 있습니다. 레이블 전체를 한꺼번에 받으려면 파일이 필요합니다.

| v1.38에서 고른 항목 | 환경 변수 | 볼륨 파일 |
| --- | --- | --- |
| 파드 이름 `metadata.name`, UID `metadata.uid` | 가능 | 가능 |
| 노드 이름 `spec.nodeName`, 파드 IP `status.podIP` | 가능 | 불가 |
| 레이블 하나 `metadata.labels['app']` | 가능 | 가능 |
| 레이블 전체 `metadata.labels` | 불가 | 한 줄에 하나씩 |
| 컨테이너의 `limits.memory` | 자기 한도라면 이름 생략 가능 | 컨테이너 이름 필수 |

## 한도를 두 배로 늘리면 어느 숫자가 바뀔까

파드를 새로 만들지 않고 컨테이너의 CPU나 메모리 설정을 바꾸는 기능은 v1.35에서 안정화됐습니다. 위처럼 `resizePolicy`를 생략하면 메모리 변경 시 재시작 정책은 기본값인 `NotRequired`입니다. 한도를 늘릴 때 컨테이너를 재시작할 필요가 없다는 뜻입니다.

내 PC에서 `kubectl get pod web -o yaml`을 실행합니다. `metadata.uid`가 로그에 나온 UID와 같은지 봅니다. `status.containerStatuses`에서 `app`의 재시작 횟수(`restartCount`)도 적어 둡니다. UID가 일치하면 같은 터미널에서 메모리 한도만 64MiB의 두 배인 128MiB로 올립니다.

```bash
kubectl patch pod web --subresource resize --patch \
  '{"spec":{"containers":[{"name":"app","resources":{"limits":{"memory":"128Mi"}}}]}}'
```

같은 터미널에서 `kubectl get pod web -o yaml`을 다시 실행합니다. `spec`에 나온 한도는 변경을 요청한 값입니다. 실제로 적용됐는지 보려면 `status.containerStatuses`에서 실행 중인 `app`을 찾습니다. 그 아래 `resources.limits.memory`가 `128Mi`인지 확인합니다.

한도가 바뀌고 재시작 횟수가 그대로라면 내 PC에서 다시 로그를 봅니다. 아래는 [공식 문서](https://kubernetes.io/docs/concepts/workloads/pods/downward-api/)가 설명한 대로 파일이 갱신된 뒤의 로그 예시입니다.

```console
$ kubectl logs --tail=1 web
server=web/a6501da1-0447-4262-98eb-c03d4002222e env_MiB=64 file_MiB=128
```

환경 변수는 컨테이너를 시작할 때 정해져서 **다시 읽어도 64**입니다. kubelet은 새 파일을 만들고 기존 경로가 그 파일을 가리키게 바꿉니다. 스크립트가 다음번에 `cat`으로 그 경로를 열면 128을 읽습니다.

> [!WARNING]
> 볼륨에서 파일 하나만 골라 `subPath`로 연결하면 갱신을 받지 못합니다([ConfigMap 글](/posts/configmap-reload/)에서 같은 동작을 확인합니다). 실행 중에 새 한도가 필요하면 예제처럼 폴더째 연결하고 앱에서 파일을 다시 엽니다.

실습을 마치면 내 PC의 같은 터미널에서 `kubectl get pod web -o yaml`로 UID를 확인합니다. 실습 때 기록한 UID와 같을 때만 같은 터미널에서 `kubectl delete pod web`으로 지웁니다.
