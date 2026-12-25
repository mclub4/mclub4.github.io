---
title: "한 팀이 클러스터 자원을 다 쓰지 못하게 하려면"
description: "ResourceQuota로 네임스페이스별 자원 요청량의 합계를 제한하고 LimitRange로 컨테이너의 요청량과 한도에 기본값을 지정합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "ResourceQuota는 네임스페이스별로 요청량(requests)의 합계, 한도(limits)의 합계, 개체 수를 제한합니다."
  - "API 서버는 LimitRange의 기본값을 적용한 뒤 쿼터를 검사합니다. 쿼터에서 요구하는 CPU나 메모리 값이 없거나 상한을 넘으면 파드 생성 요청을 HTTP 403으로 거절합니다."
  - "쿼터로 팀마다 노드를 따로 배정할 수는 없어서, 같은 노드에서 일어나는 메모리 경쟁은 쿼터가 막지 못합니다."
tags: [ResourceQuota, LimitRange, 네임스페이스, requests, 시끄러운 이웃]
needs: [requests-limits, psa-multitenant]
next: [priority-preemption, qos-eviction]
sources:
  - { t: "쿠버네티스 문서, Resource Quotas", u: "https://kubernetes.io/docs/concepts/policy/resource-quotas/" }
  - { t: "쿠버네티스 문서, Limit Ranges", u: "https://kubernetes.io/docs/concepts/policy/limit-range/" }
  - { t: "쿠버네티스 v1.38.0 소스, 쿼터가 CPU와 메모리 값을 요구하는 곳", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/quota/v1/evaluator/core/pods.go#L100-L171" }
  - { t: "쿠버네티스 v1.38.0 소스, LimitRange의 빈 기본값 채우기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/apis/core/v1/defaults.go#L408-L438" }
  - { t: "쿠버네티스 실습, 네임스페이스에 메모리와 CPU 쿼터 걸기", u: "https://kubernetes.io/docs/tasks/administer-cluster/manage-resources/quota-memory-cpu-namespace/" }
---

여러 팀이 노드 열 대를 함께 씁니다. A팀이 배치 작업 설정을 잘못 입력해 파드를 수백 개 띄웠습니다. 노드마다 CPU 요청량이 꽉 차자 B팀의 새 웹 서비스 파드는 노드를 배정받지 못하고 `Pending` 상태에 머물렀습니다. 한 팀이 공용 자원을 독차지해 다른 팀까지 피해를 보는 상황을 시끄러운 이웃(noisy neighbor) 문제라고 합니다.

## 네임스페이스마다 요청량을 제한합니다

스케줄러는 [요청량 합계](/posts/requests-limits/)로 노드의 남은 자리를 셉니다. 팀마다 네임스페이스를 나누고 ResourceQuota로 요청량을 제한하면 A팀의 독점을 막을 수 있습니다. [네임스페이스를 나누고 위험한 파드 설정을 막는 방법](/posts/psa-multitenant/)은 다른 글에서 다룹니다.

쿠버네티스 v1.38.0에서는 API 서버의 `LimitRanger`와 `ResourceQuota` 플러그인이 기본으로 켜져 있습니다.

내 PC의 `kubectl`은 시험 클러스터의 관리자 계정으로 설정해 둡니다. A팀 네임스페이스 대신 실습용 `quota-lab`을 만들고 내 PC에 빈 작업 폴더를 만듭니다. 같은 이름이 이미 있으면 첫 줄이 실패하고 다음 줄을 실행하지 않으므로 실습을 멈춥니다.

```bash
kubectl create namespace quota-lab &&
work=$(mktemp -d) && cd "$work"
```

작업 폴더에 `quota.yaml`을 저장합니다.

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: lab-quota
  namespace: quota-lab
spec:
  hard:
    requests.cpu: "4"
    requests.memory: 8Gi
    limits.memory: 16Gi
    pods: "20"
```

아직 끝나지 않은 파드만 셉니다. `requests.cpu`는 이 파드들의 CPU 요청량 합계를, `pods`는 파드 수를 제한합니다.

`limits.cpu`를 지정하면 파드 전체나 각 컨테이너에 CPU 한도를 설정해야 합니다. CPU 한도는 [응답을 늦출 수 있어](/posts/cpu-throttling/) 여기서는 뺐습니다.

내 PC의 작업 폴더에서 쿼터를 만들고 확인합니다. 출력은 공식 문서의 형식에 실습 값을 넣은 예시입니다.

```console
$ kubectl apply -f quota.yaml
resourcequota/lab-quota created
$ kubectl describe quota lab-quota -n quota-lab
Name:            lab-quota
Namespace:       quota-lab
Resource         Used  Hard
--------         ----  ----
limits.memory    0     16Gi
pods             0     20
requests.cpu     0     4
requests.memory  0     8Gi
```

`Hard`는 상한입니다. `Used`는 설정한 요청량과 한도의 합계, 파드 수를 보여 줍니다. 실제 사용량과는 다릅니다. 아직 파드가 없어 `Used`는 모두 0입니다. 표가 비어 있으면 잠시 뒤 다시 조회합니다.

## 왜 파드 생성에 실패할까요?

내 PC에서 요청량과 한도를 생략하고 `web` 파드를 만들어 봅니다. v1.38.0 소스의 오류 메시지 형식에 맞춘 예시입니다. 긴 줄은 둘로 나눴습니다.

```console
$ kubectl run web --image=nginx -n quota-lab
Error from server (Forbidden): pods "web" is forbidden: failed quota: lab-quota:
must specify limits.memory for: web; requests.cpu for: web; requests.memory for: web
```

`must specify` 뒤에 `web` 컨테이너에서 빠진 세 항목이 나옵니다. 메모리 한도와 CPU·메모리 요청량입니다.

API 서버는 파드를 저장하기 전에 플러그인으로 설정을 보완하고 검사합니다. 이 과정을 승인 제어(admission control)라고 합니다. `ResourceQuota` 플러그인은 필수 항목부터 확인합니다. 그다음 항목별로 새 파드의 값을 `Used`에 더해 `Hard`와 비교합니다.

쿼터가 요구하는 CPU·메모리 값은 컨테이너마다 있어야 합니다. 앱보다 먼저 시작하는 초기화(init) 컨테이너도 마찬가지입니다. 다만 v1.38.0에서는 파드의 `spec.resources`에 지정한 값을 각 컨테이너에 다시 적을 필요가 없습니다.

소스 주석에는 서비스 품질(QoS) 등급을 도입하기 전에 값 검사와 합산을 묶은 게 실수였다고 적혀 있습니다. 이 규칙은 CPU와 메모리에만 남아 있습니다. 임시 저장 공간(`ephemeral-storage`) 값을 생략하면 해당 쿼터는 그 파드를 합산에서 제외합니다. 값이 빠졌다는 이유로 파드 생성을 막지는 않습니다.

## LimitRange로 기본값을 정합니다

매번 세 항목을 다 적을 필요는 없습니다. LimitRange를 쓰면 네임스페이스 안에서 컨테이너별로 기본값과 최솟값, 최댓값을 정할 수 있습니다. 작업 폴더에 `limits.yaml`을 저장합니다.

```yaml
apiVersion: v1
kind: LimitRange
metadata:
  name: lab-defaults
  namespace: quota-lab
spec:
  limits:
    - type: Container
      defaultRequest:
        cpu: 250m
        memory: 256Mi
      default:
        memory: 512Mi
      max:
        memory: 2Gi
```

한도만 적으면 API 서버가 그 값을 요청량에 먼저 복사합니다. `LimitRanger`는 그 뒤에도 빠진 값만 채웁니다. 요청량에는 `defaultRequest`를, 한도에는 `default`를 씁니다. 컨테이너의 요청량이나 한도가 `max`를 넘으면 API 서버가 파드 생성을 거절합니다.

```flow
title: 파드 생성 요청이 저장되기까지
steps:
  - t: 기본값 채우기
    d: 한도만 있으면 요청량에 복사
  - t: LimitRanger
    d: 빈칸에 기본값, 최댓값 검사
    tone: blue
  - t: ResourceQuota
    d: 값이 있는지, 합계가 넘는지
    tone: blue
  - t: 저장
    d: 거절되지 않은 파드만
    tone: green
foot: 쿠버네티스 v1.38.0에서 기본값 처리 뒤 승인 플러그인이 도는 순서입니다. 웹훅 같은 다른 단계는 뺐습니다.
```

내 PC에서 LimitRange를 만들고 `web` 파드 생성을 다시 시도합니다. 공식 실습 문서의 출력 형식에 맞춘 예시입니다.

```console
$ kubectl apply -f limits.yaml
limitrange/lab-defaults created
$ kubectl run web --image=nginx -n quota-lab
pod/web created
$ kubectl get pod web -n quota-lab -o yaml
...
    resources:
      limits:
        memory: 512Mi
      requests:
        cpu: 250m
        memory: 256Mi
...
```

세 항목에 모두 기본값이 들어갔습니다. 내 PC에서 쿼터를 다시 확인합니다. 공식 문서의 출력 형식에 `web`의 값을 넣은 예시입니다.

```console
$ kubectl describe quota lab-quota -n quota-lab
...
Resource         Used   Hard
--------         ----   ----
limits.memory    512Mi  16Gi
pods             1      20
requests.cpu     250m   4
requests.memory  256Mi  8Gi
```

LimitRange를 바꿔도 기존 파드는 그대로입니다. 새 파드에 기본값을 넣을 때는 직접 적은 값과 맞는지 확인하지 않습니다. 메모리 요청량만 `1Gi`로 적으면 기본 한도 `512Mi`를 넘습니다. 이때 API 서버는 파드 생성을 거절합니다.

> [!WARNING]
> 어떤 자원의 `max`를 정하고 `default`를 생략하면 쿠버네티스가 그 자원의 최댓값을 기본 한도로 씁니다. `default`가 있는데 `defaultRequest`가 없으면 요청량에도 같은 기본값을 씁니다. 내 PC에서 `kubectl get limitrange -n quota-lab -o yaml`로 저장된 값을 확인합니다.

## 작업 파드 16개 중 15개만 생기는 이유

A팀이 Deployment로 작업 파드 16개를 만들려고 합니다. `web`의 CPU 요청량은 `250m`(0.25코어)입니다. 남은 CPU 쿼터는 4 − 0.25 = 3.75코어입니다. 작업 파드도 각각 `250m`을 요청하므로 15개까지 만들 수 있습니다. 메모리와 파드 수에는 여유가 있습니다.

Deployment가 만든 ReplicaSet은 지정한 수만큼 파드를 유지합니다. 내 PC에서 Deployment를 만들고 ReplicaSet의 이벤트를 봅니다. 공식 문서와 v1.38.0 소스를 따른 예시입니다. 긴 메시지는 줄을 나눴습니다.

```console
$ kubectl create deployment worker --image=nginx --replicas=16 -n quota-lab
deployment.apps/worker created
$ kubectl describe replicaset -n quota-lab -l app=worker
...
  Warning  FailedCreate  ...  replicaset-controller  Error creating: pods "worker-..."
  is forbidden: exceeded quota: lab-quota, requested: requests.cpu=250m,
  used: requests.cpu=4, limited: requests.cpu=4
```

Deployment는 생겼지만 작업 파드는 15개뿐입니다. `FailedCreate`를 보면 CPU 요청량 합계가 이미 상한인 4코어입니다. 앞서 B팀의 파드는 생성 후 `Pending` 상태로 노드 배정을 기다렸습니다. 여기서는 API 서버가 16번째 작업 파드의 생성 요청부터 거절했습니다.

ReplicaSet 컨트롤러는 파드 생성을 계속 시도합니다. `web`을 지워 쿼터에 여유가 생기면 나머지 한 개도 만들 수 있습니다. A팀이 파드를 수백 개 요청해도 이 네임스페이스의 CPU 요청량 합계는 4코어를 넘지 않습니다.

## 쿼터가 막지 못하는 것

A팀과 B팀의 파드는 여전히 같은 노드에서 실행될 수 있습니다. 가용 메모리가 기준치 아래로 떨어지면 노드를 관리하는 kubelet이 파드를 내보냅니다. 이때 QoS 등급으로 순서를 정하지는 않습니다. 자세한 기준은 [QoS와 축출 글](/posts/qos-eviction/)에서 다룹니다.

팀별 쿼터의 합이 클러스터 용량보다 크면 쿼터가 남아도 파드를 배치할 노드가 없을 수 있습니다. 노드를 늘려도 쿼터는 저절로 늘지 않습니다. 쿼터를 줄여도 기존 파드는 그대로 남습니다.

팀이 직접 상한을 바꾸지 못하도록 ResourceQuota와 LimitRange의 쓰기 권한은 클러스터 관리자에게만 줍니다. 쿼터를 지켜도 우선순위가 높은 파드는 다른 팀의 파드를 밀어낼 수 있습니다. 이를 [선점](/posts/priority-preemption/)이라고 합니다.

실습을 마치면 내 PC에서 네임스페이스를 지웁니다. 그 안의 쿼터와 LimitRange, 파드도 함께 지워집니다. 먼저 네임스페이스 안에 무엇이 있는지 봅니다.

```bash
kubectl get deployment,pod -n quota-lab
```

결과에 이번 실습의 `worker`와 `web`만 있을 때 네임스페이스를 지웁니다.

```bash
kubectl delete namespace quota-lab
```
