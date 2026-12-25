---
title: "여러 팀이 한 클러스터를 쓸 때 막아야 할 파드 설정"
description: "hostNetwork, hostPID, privileged 설정으로 파드가 노드의 어떤 자원에 접근할 수 있는지 살펴보고 Pod Security Admission 라벨로 막습니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "파드는 hostNetwork를 켜면 노드의 네트워크를 쓰고, hostPID를 켜면 노드의 프로세스 목록을 볼 수 있습니다. privileged 컨테이너는 노드의 장치에도 접근할 수 있습니다. 네임스페이스와 RBAC만으로는 이런 접근을 막을 수 없습니다."
  - "팀 네임스페이스에 `pod-security.kubernetes.io/enforce: baseline` 라벨을 붙이면 세 설정 중 하나라도 켠 파드는 만들 수 없습니다. 라벨이 없고 API 서버가 기본 설정을 쓰면 세 설정을 다 허용합니다."
  - "노드 에이전트는 플랫폼 팀 전용 네임스페이스로 옮기고 그곳에만 예외를 둡니다. 각 팀이 자기 네임스페이스의 라벨을 바꿀 수 없는지도 확인합니다."
tags: [Pod Security Admission, hostNetwork, hostPID, privileged, 멀티테넌시, 쿠버네티스]
needs: [container-is-a-process, capabilities]
next: [quota-limitrange, policy-engine]
sources:
  - { t: "쿠버네티스 v1.38, Pod Security Standards", u: "https://kubernetes.io/docs/concepts/security/pod-security-standards/" }
  - { t: "쿠버네티스 v1.38, Pod Security Admission", u: "https://kubernetes.io/docs/concepts/security/pod-security-admission/" }
  - { t: "쿠버네티스 v1.38, 네임스페이스 라벨로 Pod Security Standards 적용하기", u: "https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-namespace-labels/" }
  - { t: "쿠버네티스 v1.38, NetworkPolicy와 hostNetwork 파드", u: "https://kubernetes.io/docs/concepts/services-networking/network-policies/#networkpolicy-and-hostnetwork-pods" }
  - { t: "쿠버네티스 v1.38.0 소스, PodSecurity 거절 문구", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/pod-security-admission/admission/admission.go#L478-L530" }
---

결제팀과 검색팀이 클러스터 하나를 함께 씁니다. 역할 기반 접근 제어(RBAC)로 각 팀이 자기 네임스페이스만 관리하도록 했습니다.

검색팀이 노드 상태를 수집하는 에이전트에 `hostNetwork: true`와 `hostPID: true`를 설정했습니다. 파드는 경고 없이 떴습니다. 그런데 이 파드에서 같은 노드에 있는 결제팀 컨테이너의 프로세스까지 보입니다.

## 왜 다른 팀의 프로세스가 보일까요?

쿠버네티스 네임스페이스는 API 객체의 이름과 권한을 구분합니다. 같은 노드의 파드를 서로 격리하는 기능은 리눅스 커널의 [namespace](/posts/namespaces/)입니다.

파드는 보통 네트워크 namespace와 프로세스 ID(PID) namespace를 새로 받습니다. 아래 세 설정은 이 분리를 노드 쪽으로 엽니다.

| 파드 설정 | 노드 자원 | 달라지는 점 |
| --- | --- | --- |
| `hostNetwork: true` | 노드의 네트워크 namespace | 파드가 노드의 IP와 포트를 그대로 씁니다 |
| `hostPID: true` | 노드의 PID namespace | 노드의 모든 프로세스가 보입니다 |
| `privileged: true` | 노드의 장치와 커널 기능 | 컨테이너의 보안 제한이 대부분 풀립니다 |

`hostNetwork` 파드는 노드 IP를 씁니다. [NetworkPolicy 문서](https://kubernetes.io/docs/concepts/services-networking/network-policies/#networkpolicy-and-hostnetwork-pods)는 이때의 정책 적용을 정하지 않았고, 가장 흔한 구현은 이 파드를 `podSelector`로 고를 수 없는 노드 트래픽으로 봅니다. 파드와 그 노드 사이의 트래픽은 항상 허용되므로, 결제팀 파드에 정책을 둬도 같은 노드의 `hostNetwork` 파드는 막지 못합니다.

검색팀처럼 `hostPID`를 켜면 파드의 `/proc`에는 노드의 모든 프로세스가 보입니다. 기본 마운트 옵션에서는 [누구나 `/proc/<pid>`를 읽을 수 있어](https://man7.org/linux/man-pages/man5/proc.5.html) 실행 인자로 넘긴 비밀번호도 보입니다.

[사용자 ID(UID)가 같거나 `CAP_KILL` 권한이 있으면](https://man7.org/linux/man-pages/man2/kill.2.html) 다른 프로세스에 시그널을 보낼 수 있습니다. containerd는 [기본 권한(capability)](https://github.com/containerd/containerd/blob/v2.4.4/pkg/oci/spec.go#L125-L140)으로 `CAP_KILL`을 줍니다. 그래서 이 파드의 root 컨테이너는 다른 팀의 프로세스에도 시그널을 보낼 수 있습니다.

[API 설명](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/types.go#L9009-L9014)에 따르면 `privileged` 컨테이너는 노드의 root와 권한이 거의 같습니다. 모든 [capability](/posts/capabilities/)를 받고 seccomp와 AppArmor 제한도 풀리며, [노드의 모든 장치 파일](https://github.com/containerd/containerd/blob/v2.4.4/docs/cri/config.md)에 접근해 노드 디스크에 직접 쓸 수도 있습니다.

## 파드 보안 설정은 어떻게 검사할까요?

API 서버가 요청을 저장하기 전에 검사하는 단계를 어드미션(admission)이라고 합니다. API 서버에 들어 있는 어드미션 컨트롤러인 Pod Security Admission이 이때 파드를 검사합니다. v1.25부터 정식 기능이며 기본으로 켜져 있습니다.

[Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)는 파드의 보안 기준을 세 단계로 나눕니다.

- `privileged`는 어떤 설정도 막지 않습니다.
- `baseline`은 노드 namespace 공유, `privileged`, `hostPath` 볼륨, `hostPort`를 막습니다. 기본 목록에 없는 capability도 추가할 수 없습니다.
- `restricted`에서는 `baseline` 기준을 지키면서 root 이외의 사용자로 컨테이너를 실행해야 합니다. 모든 capability를 버리고 seccomp도 지정해야 합니다.

네임스페이스 라벨로 모드별 기준을 정합니다. 기준을 어기면 `enforce`는 파드 생성을 막고 `audit`는 감사 로그에만 기록합니다. `warn`은 요청자에게 경고만 보여 줍니다.

라벨이 없으면 [API 서버의 기본값](https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-admission-controller/)을 따릅니다. 이 기본값은 세 모드 모두 `privileged`라서, 바꾸지 않았다면 앞의 에이전트도 경고 없이 떴습니다.

## 실행 중인 파드부터 확인합니다

라벨을 바로 붙이면 이미 도는 워크로드의 다음 배포가 막힐 수 있습니다. 내 PC에서 클러스터 관리자 권한으로 kubectl v1.38을 실행합니다. `--dry-run=server`를 쓰면 API 서버는 검사만 하고 저장하지 않습니다.

[Pod Security Admission 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/pod-security-admission/admission/admission.go#L596-L626)의 경고 문구에 예시 이름을 넣고 첫 경고를 두 줄로 나눴습니다.

```console
$ kubectl label --dry-run=server --overwrite ns search \
    pod-security.kubernetes.io/enforce=baseline \
    pod-security.kubernetes.io/enforce-version=v1.38
Warning: existing pods in namespace "search" violate the new PodSecurity
enforce level "baseline:v1.38"
Warning: node-agent: host namespaces
namespace/search labeled (server dry run)
```

두 번째 경고는 `node-agent`가 노드의 namespace를 공유해 `baseline`을 어겼다는 뜻입니다. 먼저 이 파드를 옮길 곳을 정합니다.

## baseline부터 적용합니다

`node-agent`를 아래 ‘예외는 전용 네임스페이스에 둡니다’의 플랫폼 네임스페이스로 옮기고 같은 셸에서 라벨을 붙입니다. [공식 예제](https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-namespace-labels/)처럼 `baseline` 위반은 막습니다. 다음에 적용할 `restricted` 기준의 위반 여부는 경고와 감사 로그로 미리 확인합니다.

```bash
kubectl apply -f - <<'YAML'
apiVersion: v1
kind: Namespace
metadata:
  name: search
  labels:
    pod-security.kubernetes.io/enforce: baseline
    pod-security.kubernetes.io/enforce-version: v1.38
    pod-security.kubernetes.io/audit: restricted
    pod-security.kubernetes.io/audit-version: v1.38
    pod-security.kubernetes.io/warn: restricted
    pod-security.kubernetes.io/warn-version: v1.38
YAML
```

`-version` 라벨로 v1.38을 지정하면 클러스터를 업그레이드해도 검사 기준은 그대로입니다. 생략하면 기본값 `latest`라서 API 서버 버전을 따라갑니다. 새 버전은 `warn` 모드에서 먼저 시험합니다. 문제가 생기면 `kubectl label ns search pod-security.kubernetes.io/enforce-`로 `enforce` 라벨만 지웁니다.

같은 셸에서 `hostNetwork` 파드를 만들어 봅니다. 소스의 거부 문구와 [kubectl 오류 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/cmd/util/helpers.go#L65-L75)을 따른 예시입니다. 긴 줄은 나눴습니다.

```console
$ kubectl apply -n search -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata: {name: net-check}
spec:
  hostNetwork: true
  containers:
    - {name: pause, image: "registry.k8s.io/pause:3.10.2"}
YAML
Error from server (Forbidden): error when creating "STDIN": pods "net-check" is
forbidden: violates PodSecurity "baseline:v1.38": host namespaces (hostNetwork=true)
```

괄호 안에 걸린 필드가 나옵니다.

같은 설정으로 Deployment를 만들면 `kubectl apply`는 성공합니다. `warn`과 `audit`는 Deployment 같은 워크로드에도 적용되지만 `enforce`는 파드에만 적용됩니다.

```flow
title: enforce 네임스페이스에 Deployment를 만들면
steps:
  - t: Deployment 생성
    d: warn 경고만 보이고 저장됩니다
    tone: orange
    next: ReplicaSet
  - t: 파드 생성 요청
    d: ReplicaSet 컨트롤러가 보냅니다
  - t: enforce 검사
    d: baseline 위반이면 거절합니다
    tone: red
  - t: FailedCreate 이벤트
    d: ReplicaSet에 거절 이유가 남습니다
    tone: ink
```

파드는 뜨지 않습니다. 내 PC에서 `kubectl get events -n search --field-selector reason=FailedCreate`로 [컨트롤러](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/controller_utils.go#L605-L612)가 남긴 거부 사유를 확인합니다.

## 예외는 전용 네임스페이스에 둡니다

CNI 플러그인이나 로그 수집기처럼 노드에 닿아야 하는 파드도 있습니다. 이런 파드와 `node-agent`는 플랫폼 팀만 파드를 만들 수 있는 네임스페이스에 모읍니다. 그곳에만 `enforce: privileged` 라벨을 붙입니다.

API 서버의 [예외 목록](https://kubernetes.io/docs/concepts/security/pod-security-admission/#exemptions)에는 사용자, RuntimeClass, 네임스페이스를 넣을 수 있습니다. `replicaset-controller` 같은 컨트롤러 계정을 넣으면 Deployment를 만들 수 있는 누구나 검사를 피합니다.

## 팀이 라벨을 바꿀 수 있을까요?

라벨은 Namespace 객체에 붙습니다. API 서버는 `/api/v1/namespaces/search` 요청을 `search` 네임스페이스 안의 요청으로 봅니다. `search`의 RoleBinding으로 `namespaces`의 `patch` 권한을 주면 팀이 라벨을 `privileged`로 바꿀 수 있습니다.

기본 `admin`과 `edit` 역할로는 [자기 네임스페이스를 읽을 수만 있습니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/plugin/pkg/auth/authorizer/rbac/bootstrappolicy/policy.go#L119-L121). 직접 만든 역할은 [RBAC 규칙](/posts/rbac-scope/)에 `namespaces`가 있는지 봅니다.

내 PC에서 관리자 권한으로 `edit` 역할의 `search-dev` 계정을 대신해 라벨 변경을 시도합니다. [API 서버의 거부 문구](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/apiserver/pkg/endpoints/handlers/responsewriters/errors.go#L60-L80)를 따른 예시입니다. 긴 줄은 나눴습니다.

```console
$ kubectl label --dry-run=server --overwrite ns search --as=search-dev \
    pod-security.kubernetes.io/enforce=privileged
Error from server (Forbidden): namespaces "search" is forbidden: User "search-dev"
cannot patch resource "namespaces" in API group "" in the namespace "search"
```

내 PC에서 [공식 문서의 선택자](https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-namespace-labels/#applying-to-all-namespaces)로 `enforce` 라벨이 없는 네임스페이스를 찾습니다. 팀과 플랫폼 네임스페이스에 모두 라벨을 붙인 kubeadm 클러스터의 예입니다.

```console
$ kubectl get namespaces --selector='!pod-security.kubernetes.io/enforce' -o name
namespace/default
namespace/kube-node-lease
namespace/kube-public
namespace/kube-system
```

`search`는 없습니다. 남은 네 곳 중 팀이 파드를 만들 수 있는 곳에도 라벨을 붙입니다.

> [!WARNING]
> `enforce` 라벨을 붙여도 실행 중인 파드는 멈추지 않습니다. 위반한 파드는 경고로만 알려 주고, 다시 만들어질 때 거절합니다. 노드가 꺼져 파드를 옮길 때 처음 막힐 수 있으니 dry-run 경고의 원인부터 해결합니다.
