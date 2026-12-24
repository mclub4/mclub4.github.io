---
title: "hostUsers: false일 때 파드 안의 root는 노드에서 누구일까"
description: "파드에 user namespace를 쓰면 노드에서 root와 볼륨 파일 소유자의 UID가 어떻게 보이는지, Pod Security Standards는 어떻게 적용되는지 살펴봅니다."
category: security
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "파드에 `hostUsers: false`를 적으면 kubelet이 파드마다 겹치지 않는 UID를 기본 65536개씩 노드에서 골라 줍니다. 컨테이너 안의 root(UID 0)는 노드에서 UID가 65536 이상인 일반 사용자로 실행됩니다."
  - "런타임이 볼륨에 idmap 마운트를 사용하므로 파일 소유자는 user namespace를 쓰지 않을 때와 같습니다. 기본 설정에서는 `hostUsers: false`와 함께 hostNetwork, hostPID, hostIPC를 켤 수 없습니다."
  - "노드에는 리눅스 6.3 이상, containerd 2.0 이상(또는 CRI-O 1.25 이상), runc 1.2 이상(또는 crun 1.9 이상)이 필요합니다."
  - "v1.36부터 정식 기능이지만 `hostUsers`의 기본값은 true입니다. 정책 버전 v1.35부터 `hostUsers: false`인 파드는 runAsNonRoot와 runAsUser 검사를 건너뜁니다. hostPath 금지 등 다른 기준은 그대로입니다."
tags: [user namespace, hostUsers, idmap 마운트, uid_map, 컨테이너 탈출, Pod Security Standards]
needs: [namespaces, psa-multitenant]
next: [confidential-computing]
sources:
  - { t: "쿠버네티스 v1.38 문서, User Namespaces", u: "https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/" }
  - { t: "쿠버네티스 v1.38 문서, 파드에서 user namespace 쓰기", u: "https://kubernetes.io/docs/tasks/configure-pod-container/user-namespaces/" }
  - { t: "쿠버네티스 v1.38.0 소스, hostUsers와 함께 쓸 수 없는 설정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/apis/core/validation/validation.go#L4064-L4118" }
  - { t: "리눅스 6.12 문서, ID 매핑과 idmap 마운트", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/idmappings.rst" }
  - { t: "KEP-127, user namespace로 완화되는 취약점", u: "https://github.com/kubernetes/enhancements/tree/217d790720c5aef09b8bd4d6ca96284a0affe6c2/keps/sig-node/127-user-namespaces#motivation" }
---

컨테이너 안의 프로세스가 노드의 파일을 수정할 수 있는 컨테이너 런타임 탈출 취약점이 발표됐습니다. 클러스터의 파드는 대부분 이미지 기본값대로 root로 실행됩니다. 공지에는 user namespace를 쓰는 파드는 영향을 덜 받는다고 적혀 있습니다.

## 파드 안에서 UID가 0이면 노드에서는 몇 번일까

리눅스의 [user namespace](/posts/namespaces/)는 사용자 번호(UID)와 그룹 번호(GID)를 안팎에서 따로 매깁니다. `hostUsers: false`를 지정하면 kubelet과 컨테이너 런타임이 파드마다 user namespace를 만듭니다.

쿠버네티스 v1.38 클러스터를 준비합니다. 노드 조건은 뒤에서 설명합니다. 내 PC에서 kubectl v1.38로 [공식 문서의 예제 파드](https://kubernetes.io/docs/tasks/configure-pod-container/user-namespaces/)를 이미지 태그만 고정해 만듭니다.

```console
$ kubectl apply -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: userns
spec:
  hostUsers: false
  containers:
  - name: shell
    command: ["sleep", "infinity"]
    image: debian:bookworm
YAML
pod/userns created
```

내 PC에서 `kubectl exec`로 파드 안의 UID와 매핑을 읽습니다. `uid_map` 줄은 공식 문서에 나온 출력입니다.

```console
$ kubectl exec userns -- id -u
0
$ kubectl exec userns -- cat /proc/self/uid_map
         0  833617920      65536
```

`uid_map`의 세 칸은 차례로 파드의 시작 UID, 노드의 시작 UID, UID 개수입니다. 파드의 UID 0~65535가 노드의 833617920부터 차례로 대응하므로, 파드 안의 root는 노드에서 **UID 833617920**으로 보입니다.

파드가 실행 중인 노드에 SSH로 접속해 `pgrep`으로 컨테이너의 `sleep` 프로세스를 찾고 `ps`로 UID를 봅니다. 아래는 공식 문서의 `uid_map` 값을 넣은 예시입니다. 마지막 줄은 [`user_namespaces(7)`](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)에 나온 출력입니다.

```console
$ pid=$(pgrep -nxf 'sleep infinity')
$ ps -o uid=,args= -p "$pid"
833617920 sleep infinity
$ cat "/proc/$pid/uid_map"
         0  833617920      65536
$ cat /proc/self/uid_map
         0          0 4294967295
```

다른 user namespace의 `uid_map`을 읽으면 둘째 칸은 읽는 쪽의 UID라서, 노드에서도 파드 안과 같은 값이 나옵니다. 마지막 줄은 `hostUsers`를 생략한 파드가 쓰는 노드 기본 user namespace의 매핑입니다.

```compare
title: 컨테이너 안의 root가 노드에서 받는 번호
panels:
  - t: hostUsers를 적지 않음
    tone: red
    sub: 기본값 true
    steps:
      - 파드 안 | UID 0
      - 노드에서 | UID 0
      - 탈출하면 | 노드의 root 권한
  - t: "hostUsers: false"
    tone: green
    sub: 파드마다 새 user namespace
    steps:
      - 파드 안 | UID 0
      - 노드에서 | UID 833617920 (문서 예시)
      - 탈출하면 | 권한 없는 사용자
foot: 노드의 번호는 kubelet이 파드마다 고릅니다.
```

## kubelet은 65536개씩 겹치지 않게 나눠 줍니다

833617920은 65536 × 12720입니다. 기본 설정에서 kubelet은 [65536 이상 2³² − 65536 미만](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kubelet_pods.go#L128-L144)의 UID를 65536개씩 묶어 65534묶음으로 나눕니다. 파드마다 빈 묶음 중 하나를 [무작위로 고릅니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/userns/userns_manager.go#L233-L246).

노드의 파일과 프로세스는 보통 UID 0~65535를 쓰므로 파드에 할당한 범위와 겹치지 않습니다. 같은 노드의 파드끼리도 UID 범위가 겹치지 않습니다.

범위를 바꾸려면 노드에 `kubelet` 사용자를 만들고 `/etc/subuid`와 `/etc/subgid`에 같은 범위를 적습니다. kubelet은 `getent`로 이 사용자를 찾고 `getsubids`로 범위를 읽습니다. v1.33부터는 kubelet 설정의 `userNamespaces.idsPerPod`로 파드당 UID 개수를 65536의 배수로 늘릴 수 있습니다.

리눅스가 root 권한을 나눈 단위인 [capability](/posts/capabilities/)는 파드에 부여해도 그 user namespace에 속한 자원에만 효력이 있습니다. 공식 문서의 예처럼 `CAP_SYS_MODULE`을 부여해도 커널 모듈을 불러올 수 없습니다.

## 파드를 다시 만들어도 볼륨 파일의 소유자가 같은 이유

파드를 다시 만들면 UID 범위가 달라질 수 있습니다. 볼륨에 노드의 UID 833617920으로 파일을 기록했다면, 다른 범위를 받은 새 파드의 root는 그 파일의 소유자가 아닙니다.

리눅스 5.12부터 [`mount_setattr(2)`](https://man7.org/linux/man-pages/man2/mount_setattr.2.html)의 `MOUNT_ATTR_IDMAP`으로 마운트마다 ID 매핑을 지정할 수 있습니다. 커널은 그 마운트로 접근할 때만 소유자 번호를 변환합니다. 이런 마운트를 idmap 마운트라고 합니다.

```flow
title: 파드 안 root가 볼륨에 파일을 만들 때
steps:
  - t: 파드 안 root
    d: UID 0으로 파일을 만듭니다
    tone: blue
    next: uid_map
  - t: 커널이 보는 번호
    d: 833617920 (문서 예시)
    next: idmap 마운트
  - t: 마운트의 매핑
    d: 파드의 매핑을 거꾸로 적용합니다
    tone: orange
  - t: 디스크의 소유자
    d: UID 0으로 기록됩니다
    tone: green
```

컨테이너 런타임은 볼륨을 파드와 같은 ID 매핑으로 idmap 마운트합니다. 그래서 [공식 문서](https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/)의 설명처럼 디스크에 기록되는 파일 소유자는 user namespace를 쓰지 않을 때와 같습니다.

내 PC에서 `emptyDir` 볼륨을 붙인 파드를 만들고, 파드 안의 root로 파일을 만들어 `stat`으로 소유자 UID를 봅니다.

```console
$ kubectl apply -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata: {name: userns-vol}
spec:
  hostUsers: false
  volumes: [{name: data, emptyDir: {}}]
  containers:
  - name: shell
    image: debian:bookworm
    command: ["sleep", "infinity"]
    volumeMounts: [{name: data, mountPath: /data}]
YAML
pod/userns-vol created
$ kubectl exec userns-vol -- sh -c 'touch /data/hello && stat -c %u /data/hello'
0
```

파드가 실행 중인 노드에서 kubelet 디렉터리 아래의 같은 파일을 찾아 소유자 UID를 출력합니다. 공식 문서의 설명에 맞춘 예시입니다.

```console
$ sudo find /var/lib/kubelet/pods \
    -path '*/kubernetes.io~empty-dir/data/hello' -printf '%U\n'
0
```

볼륨 파일의 소유자 UID가 0~65535 밖이면 파드 안에서는 보통 65534로 보이고 수정할 수 없습니다.

idmap 마운트를 지원하지 않는 NFS 볼륨은 연결할 수 없고, `volumeDevices`로 블록 장치를 직접 연결하는 방식(raw block)도 쓸 수 없습니다.

## 노드에서 커널과 런타임 버전을 확인합니다

공식 문서의 노드 조건입니다. Secret과 서비스 계정 토큰을 담는 메모리 기반 파일 시스템(tmpfs)도 idmap 마운트를 지원해야 합니다.

| 항목 | 필요한 조건 |
| --- | --- |
| 리눅스 커널 | 6.3 이상. 이 버전부터 tmpfs가 idmap 마운트를 지원합니다 |
| CRI 런타임 | containerd 2.0 이상 또는 CRI-O 1.25 이상 |
| OCI 런타임 | runc 1.2 이상 또는 crun 1.9 이상(1.13 이상 권장) |
| 파일 시스템 | `/var/lib/kubelet/pods`와 모든 볼륨이 idmap 마운트 지원 |

노드의 런타임은 지원 여부를 Node 객체의 [`status.runtimeHandlers[].features.userNamespaces`](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/types.go#L7321-L7329)에 알립니다. 내 PC에서 이 값을 봅니다. API 필드 설명과 [containerd 소스](https://github.com/containerd/containerd/blob/v2.4.4/internal/cri/server/service.go#L419-L453)를 따른 예시입니다. containerd는 이름이 빈 기본 핸들러와 `runc` 핸들러를 따로 알리므로 `USERNS` 열에 값이 쉼표로 이어져 두 개 나옵니다.

```console
$ kubectl get nodes -o custom-columns=\
'NAME:.metadata.name,USERNS:.status.runtimeHandlers[*].features.userNamespaces'
NAME      USERNS
node-01   true,true
node-02   false,false
```

노드 라벨과 `nodeSelector`로 `USERNS` 값이 `true`인 노드에만 이런 파드를 배치합니다. 각 노드에서 `uname -r`로 커널 버전도 확인합니다.

## 기능이 켜져 있어도 파드마다 설정해야 합니다

```timeline
title: user namespace 기능의 단계
events:
  - at: v1.25
    t: 알파
    d: 기본 꺼짐
  - at: v1.30
    t: 베타
    d: 기본 꺼짐
  - at: v1.33
    t: 베타
    d: 기본 켜짐
    tone: blue
  - at: v1.36
    t: 정식
    d: 켜진 채로 고정
    tone: green
foot: "단계와 관계없이 hostUsers의 기본값은 true입니다."
```

[기능 게이트 정의](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/features/kube_features.go#L2244-L2249)를 보면 v1.38에서는 이 기능을 끌 수 없습니다.

그래도 [`hostUsers`](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/types.go#L4816-L4825)를 생략하면 파드는 노드의 user namespace를 쓰므로, 따로 쓰려면 파드마다 `hostUsers: false`를 지정해야 합니다.

## 노드 namespace를 같이 쓰는 파드는 거절됩니다

`hostUsers: false`인 파드는 기본적으로 `hostNetwork`, `hostPID`, `hostIPC`를 쓸 수 없습니다. API 서버가 파드를 저장하기 전에 검증에서 거절합니다. `hostNetwork`는 v1.35에 알파로 들어온 `UserNamespacesHostNetworkSupport` 게이트를 켜야 허용되며, 기본은 꺼져 있습니다.

내 PC에서 `hostPID`를 함께 켠 파드를 API 서버에서 검증만 받습니다. 아래는 검증 코드의 거부 메시지와 kubectl 출력 형식에 맞춘 예시입니다.

```console
$ kubectl apply --dry-run=server -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata: {name: userns-pid}
spec:
  hostUsers: false
  hostPID: true
  containers:
  - {name: shell, image: "debian:bookworm", command: ["sleep", "infinity"]}
YAML
The Pod "userns-pid" is invalid: spec.HostPID: Forbidden: when `hostUsers` is false
```

노드 namespace를 꼭 공유해야 해서 `hostUsers: false`를 쓸 수 없는 노드 에이전트는 [플랫폼 팀 전용 네임스페이스](/posts/psa-multitenant/)에 둡니다.

## `restricted`에서도 root 실행을 허용하는 조건

Pod Security Standards의 어느 단계도 `hostUsers: false`를 요구하지 않습니다. 대신 [PodSecurity 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/pod-security-admission/policy/check_runAsNonRoot.go#L50-L76)를 보면 정책 버전 v1.35부터 이런 파드에는 root 관련 검사 두 가지(`runAsNonRoot`, `runAsUser`)를 하지 않습니다. 안쪽 root가 노드의 root와 이어지지 않기 때문입니다.

같은 정책 버전부터 `baseline`은 `/proc`의 일부 경로를 숨기는 마스킹을 끄는 [`procMount: Unmasked`도 허용](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/pod-security-admission/policy/check_procMount_baseline.go#L43-L63)합니다. `restricted`는 여전히 허용하지 않습니다. 네임스페이스의 `enforce-version`을 v1.34 이하로 고정했다면 두 정책 모두 기존 기준을 적용합니다.

`restricted`의 나머지 기준은 그대로입니다. capability를 모두 버리고, `allowPrivilegeEscalation: false`를 설정하고, 시스템 호출을 제한하는 seccomp 프로필을 지정해야 합니다.

`web` 네임스페이스에 `enforce: restricted`와 `enforce-version: v1.38` 라벨이 붙어 있다고 가정합니다. 내 PC에서 빈 작업 폴더를 만들고 root로 실행할 파드 설정을 저장합니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
cat > root-app.yaml <<'YAML'
apiVersion: v1
kind: Pod
metadata: {name: root-app}
spec:
  hostUsers: false
  securityContext: {seccompProfile: {type: RuntimeDefault}}
  containers:
  - name: app
    image: debian:bookworm
    command: ["sleep", "infinity"]
    securityContext:
      allowPrivilegeEscalation: false
      capabilities: {drop: [ALL]}
YAML
```

같은 작업 폴더에서 `hostUsers` 줄을 뺀 설정과 원래 설정을 차례로 검증합니다. PodSecurity 소스의 거부 메시지를 따른 예시이며, 긴 줄은 나눴습니다.

```console
$ grep -v hostUsers root-app.yaml | kubectl apply --dry-run=server -n web -f -
Error from server (Forbidden): error when creating "STDIN": pods "root-app" is
forbidden: violates PodSecurity "restricted:v1.38": runAsNonRoot != true (pod or
container "app" must set securityContext.runAsNonRoot=true)
$ kubectl apply --dry-run=server -n web -f root-app.yaml
pod/root-app created (server dry run)
```

`hostUsers: false`를 지정하면 같은 이미지를 root로 실행해도 `restricted` 검사를 통과합니다. 다만 capability를 모두 버렸으므로 파드 안에서도 root가 할 수 있는 일은 제한적입니다.

## 프로세스가 컨테이너를 탈출하면 어떤 권한을 가질까

앞의 예에서 프로세스가 컨테이너를 탈출해도 노드에서는 UID가 833617920이고 capability도 없습니다. 노드의 root가 소유한 파일에는 다른 사용자에게 허용된 범위에서만 접근할 수 있습니다.

[KEP-127](https://github.com/kubernetes/enhancements/tree/217d790720c5aef09b8bd4d6ca96284a0affe6c2/keps/sig-node/127-user-namespaces#motivation)은 user namespace로 완화되는 취약점을 나열합니다. 그중 컨테이너에서 노드의 runc 실행 파일을 덮어쓸 수 있던 CVE-2019-5736은 user namespace로 완전히 막을 수 있다고 적혀 있습니다.

> [!WARNING]
> 파드와 노드는 같은 커널을 씁니다. 프로세스가 커널 자체의 결함을 이용해 커널 권한을 얻으면 UID 매핑으로는 막을 수 없습니다.
>
> 볼륨에서는 파일 소유자가 그대로 유지됩니다. 따라서 `hostPath`를 허용하면 파드 안의 root가 노드 경로에 root 소유의 파일을 쓸 수 있습니다. 파드가 원래 읽을 수 있던 Secret과 서비스 계정 토큰도 여전히 읽을 수 있습니다. 네트워크 접근 권한도 그대로입니다.
>
> `hostUsers: false`를 설정해도 Pod Security Standards는 `baseline` 이상으로 유지합니다.
