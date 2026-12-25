---
title: "네임스페이스 삭제가 Terminating에서 멈추는 이유"
description: "네임스페이스가 몇 시간째 Terminating 상태라면 status.conditions와 finalizer에서 삭제가 멈춘 원인을 찾습니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "finalizer가 있는 객체의 삭제를 요청하면 API 서버는 deletionTimestamp를 기록하고 finalizer가 모두 빠질 때까지 객체를 남겨 둡니다."
  - "네임스페이스 컨트롤러는 API 목록을 가져오지 못하거나 지울 리소스가 남아 있으면 kubernetes finalizer를 유지합니다."
  - "status.conditions에서 True인 조건을 먼저 확인합니다. 정리를 마치기 전에 finalizer를 지우면 클러스터 밖에 자원이 남을 수 있습니다."
tags: [쿠버네티스, finalizer, 네임스페이스, Terminating, deletionTimestamp, APIService]
needs: [reconcile-loop]
next: [crd-operator, pv-reclaim]
sources:
  - { t: "쿠버네티스 공식 문서, finalizer가 삭제를 늦추는 방식", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/" }
  - { t: "쿠버네티스 공식 문서, 커스텀 리소스의 finalizer와 강제 삭제", u: "https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#finalizers" }
  - { t: "쿠버네티스 블로그, finalizer 제거와 네임스페이스 finalize", u: "https://kubernetes.io/blog/2021/05/14/using-finalizers-to-control-deletion/" }
  - { t: "쿠버네티스 v1.38.0 소스, 네임스페이스 안의 리소스를 지우는 순서", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/namespace/deletion/namespaced_resources_deleter.go#L96-L153" }
  - { t: "쿠버네티스 v1.38.0 소스, 네임스페이스 삭제 조건의 이름과 메시지", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/namespace/deletion/status_condition_utils.go" }
---

시험용 클러스터에서 실습을 마치고 `lab` 네임스페이스를 지웠습니다. `kubectl delete`가 끝나지 않아 `Ctrl+C`로 중단했습니다. 한 시간 뒤에도 `lab`은 `Terminating` 상태입니다.

## 삭제가 시작됐는지 확인합니다

`kubectl delete`는 기본적으로 객체가 사라질 때까지 기다립니다(`--wait=true`). 그래서 명령이 돌아오지 않았습니다.

내 PC에서 시험용 클러스터가 맞는지 확인하고 `lab`을 조회합니다. 출력은 `kubectl` 형식을 따랐습니다.

```console
$ kubectl get namespace lab
NAME   STATUS        AGE
lab    Terminating   ...
```

같은 PC에서 YAML을 봅니다. [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/) API의 삭제 관련 필드만 담은 예시입니다.

```console
$ kubectl get namespace lab -o yaml
...
metadata:
  deletionTimestamp: "..."
  name: lab
  ...
spec:
  finalizers:
  - kubernetes
status:
  ...
  phase: Terminating
```

`metadata.deletionTimestamp`는 API 서버가 `lab`의 삭제를 시작한 시각입니다. **`spec.finalizers`에 `kubernetes`가 남아 있어** 아직 삭제 중입니다.

## finalizer가 남으면 어떻게 될까

finalizer는 삭제 전에 마쳐야 할 정리 작업의 이름입니다. 보통 `metadata.finalizers`에 적습니다. 네임스페이스는 `spec.finalizers`도 씁니다.

[공식 문서](https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/)에는 삭제 요청의 응답으로 `202 Accepted`가 나옵니다. 응답 코드만 보고 삭제가 끝났다고 판단하지 않습니다.

다음은 삭제 유예 시간(`gracePeriodSeconds`, 객체가 스스로 정리하도록 기다려 주는 초)이 없는 경우입니다.

```flow
title: finalizer가 있는 객체를 지울 때
steps:
  - t: 삭제 요청
    d: API 서버가 deletionTimestamp를 적음
    tone: blue
    next: 변경 감지
  - t: 컨트롤러
    d: 맡은 정리 작업을 실행
  - t: finalizer 제거
    d: 끝낸 이름을 목록에서 뺌
  - t: 객체 삭제
    d: 목록이 비면 API 서버가 지움
    tone: green
```

[컨트롤러](/posts/reconcile-loop/)가 정리를 마치면 해당 finalizer를 뺍니다. 컨트롤러가 없거나 정리에 계속 실패하면 객체가 남습니다.

삭제가 시작되면 `metadata.finalizers`에 새 항목을 넣을 수 없습니다. `deletionTimestamp`를 지워 삭제를 취소할 수도 없습니다. 사용자가 정의한 [커스텀 리소스](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#finalizers)에 finalizer가 남아 있으면 `kubectl delete --force`로도 지울 수 없습니다.

## 파드부터 지웁니다

`kube-controller-manager`의 네임스페이스 컨트롤러가 `kubernetes` finalizer를 맡습니다. 먼저 API 서버에서 그룹과 버전별로 리소스 종류를 조회합니다. 이 목록을 discovery 정보라고 합니다.

목록이 불완전해도 오류를 기록하고 삭제를 진행합니다. 다만 오류가 남아 있으면 finalizer는 빼지 않습니다. 파드가 남아 있으면 [다른 리소스의 삭제를 미룹니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/namespace/deletion/namespaced_resources_deleter.go#L501-L604). 지울 리소스와 오류가 없어야 `spec.finalizers`에서 `kubernetes`를 뺍니다.

`status.conditions`의 다섯 조건 중 `status`가 `True`인 항목부터 봅니다.

| 조건 이름(`type`) | `True`일 때 뜻 |
| --- | --- |
| `NamespaceDeletionDiscoveryFailure` | 일부 API의 리소스 목록을 받지 못함 |
| `NamespaceDeletionGroupVersionParsingFailure` | API 그룹과 버전을 해석하지 못함 |
| `NamespaceDeletionContentFailure` | 리소스 삭제 중 오류가 발생함 |
| `NamespaceContentRemaining` | 삭제 요청 후에도 리소스가 남아 있음 |
| `NamespaceFinalizersRemaining` | 남은 리소스에 finalizer가 붙어 있음 |

파드를 기다리는 동안에는 남은 리소스 수가 조건에 반영되지 않을 수 있습니다. 모두 `False`여도 네임스페이스가 비었다는 뜻은 아닙니다.

## API 목록을 가져오지 못한 경우

`APIService` 객체를 등록하면 쿠버네티스가 해당 경로의 요청을 다른 API 서버로 보냅니다. 이렇게 연결한 API를 aggregated API라고 합니다. metrics-server의 `metrics.k8s.io`가 한 예입니다.

metrics-server가 멈추면 discovery 정보를 모을 때 그 그룹만 실패합니다. 네임스페이스 컨트롤러는 그 그룹에 지울 리소스가 남았는지 알 수 없습니다. 그래서 다른 리소스를 다 지워도 `kubernetes` finalizer를 빼지 않습니다.

내 PC에서 `True`인 조건만 봅니다. `fold`는 72칸 안에서 공백을 기준으로 줄을 나눕니다. [컨트롤러 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/namespace/deletion/status_condition_utils.go#L83-L99)의 메시지 형식을 따른 예시입니다.

```console
$ cond='{range .status.conditions[?(@.status=="True")]}{.type}{"\n"}{.message}{"\n"}{end}'
$ kubectl get namespace lab -o jsonpath="$cond" | fold -s -w 72
NamespaceDeletionDiscoveryFailure
Discovery failed for some groups, 1 failing: unable to retrieve the
complete list of server APIs: metrics.k8s.io/v1beta1: stale
GroupVersion discovery: metrics.k8s.io/v1beta1
```

`stale`은 `metrics.k8s.io/v1beta1`의 정보를 갱신하지 못했다는 뜻입니다. 같은 PC에서 `APIService`를 조회합니다. metrics-server 기본 설정과 [kube-aggregator 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kube-aggregator/pkg/controllers/status/remote/remote_available_controller.go#L255-L262)를 따른 예시입니다.

```console
$ kubectl get apiservice v1beta1.metrics.k8s.io
NAME                     SERVICE                      AVAILABLE                  AGE
v1beta1.metrics.k8s.io   kube-system/metrics-server   False (MissingEndpoints)   ...
```

`MissingEndpoints`는 지정한 포트 이름으로 연결할 수 있는 대상이 없다는 뜻입니다.

내 PC에서 metrics-server 파드가 준비됐는지 확인합니다. [metrics-server v0.9.2 배포 파일](https://github.com/kubernetes-sigs/metrics-server/blob/v0.9.2/manifests/base/kustomization.yaml)은 `k8s-app: metrics-server` 레이블을 붙입니다.

```bash
kubectl -n kube-system get pods -l k8s-app=metrics-server
```

`READY`가 `1/1`이 아니면 `kubectl -n kube-system rollout restart deployment/metrics-server`로 다시 띄웁니다. 그래도 안 되면 Service의 선택 조건과 포트를 봅니다. 고친 뒤 `APIService`를 다시 조회합니다. [표 출력 코드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kube-aggregator/pkg/registry/apiservice/etcd/etcd.go#L97-L115)는 정상이면 사유 없이 `True`만 찍습니다.

```console
$ kubectl get apiservice v1beta1.metrics.k8s.io
NAME                     SERVICE                      AVAILABLE   AGE
v1beta1.metrics.k8s.io   kube-system/metrics-server   True        ...
```

폐기한 확장이라면 이 API를 쓰는 곳이 없는지 확인한 뒤 `kubectl delete apiservice v1beta1.metrics.k8s.io`로 지웁니다. 다시 쓰려면 metrics-server 배포 파일을 다시 적용합니다. 이 API가 없으면 `kubectl top`도 쓸 수 없습니다.

잠시 뒤 같은 `$cond`로 다시 조회해 이 조건이 사라졌는지 확인합니다.

## 백업 컨트롤러를 먼저 지운 경우

이번에는 `lab`에 CRD로 정의한 `Backup` 객체 `nightly`가 있습니다. 백업 컨트롤러가 여기에 `example.com/cleanup` finalizer를 붙였는데, `lab`보다 컨트롤러를 먼저 지웠습니다.

네임스페이스 컨트롤러가 삭제를 요청해도 `nightly`는 남습니다. `deletionTimestamp`를 보고 정리할 컨트롤러가 없기 때문입니다.

내 PC에서 같은 `$cond`로 조회합니다. 출력은 앞과 같은 컨트롤러 소스의 메시지 형식을 따랐습니다.

```console
$ kubectl get namespace lab -o jsonpath="$cond" | fold -s -w 72
NamespaceContentRemaining
Some resources are remaining: backups.example.com has 1 resource
instances
NamespaceFinalizersRemaining
Some content in the namespace has finalizers remaining:
example.com/cleanup in 1 resource instances
```

우선 백업 컨트롤러를 다시 설치합니다. 컨트롤러가 정리를 마치면 finalizer를 뺍니다. [CRD와 컨트롤러 글](/posts/crd-operator/)에 예제 코드가 있습니다.

## finalizer를 직접 빼기 전에 확인할 일

컨트롤러를 복구할 수 없을 때만 직접 뺍니다. 먼저 문서에서 컨트롤러가 정리할 자원을 확인합니다.

> [!WARNING]
> 정리를 건너뛰면 버킷의 백업 파일, 클라우드 로드밸런서, DNS 레코드 등이 남을 수 있습니다. 비용이 계속 들거나 접근 권한이 남을 수도 있습니다. 무엇을 정리할지 모르면 finalizer를 빼지 않습니다.

외부 자원을 직접 정리한 뒤 내 PC에서 삭제 중인 `nightly`의 finalizer를 확인합니다. 패치는 **목록 전체를 지우므로** `example.com/cleanup` 하나만 있을 때 실행합니다. 확인과 패치 사이에 목록이 바뀔 수 있어 앞에 `test` 연산을 넣었습니다. 목록이 다르면 패치 전체가 실패합니다. [쿠버네티스 블로그](https://kubernetes.io/blog/2021/05/14/using-finalizers-to-control-deletion/)의 패치 예시와 `kubectl`의 출력 형식을 따랐습니다.

```console
$ kubectl -n lab get backups.example.com nightly \
    -o jsonpath='{.metadata.finalizers}{"\n"}'
["example.com/cleanup"]
$ kubectl -n lab patch backups.example.com nightly --type json \
    --patch='[{"op":"test","path":"/metadata/finalizers","value":["example.com/cleanup"]},
              {"op":"remove","path":"/metadata/finalizers"}]'
backup.example.com/nightly patched
```

같은 글은 네임스페이스의 `finalize` 하위 리소스로 `spec.finalizers`를 비우는 방법도 소개합니다. 남은 리소스가 없는지 따로 확인한 뒤에만 고려합니다. 안에 리소스가 남은 채로 이렇게 하면 네임스페이스만 사라지고 객체는 쿠버네티스 저장소인 etcd에 남을 수 있습니다. 같은 이름으로 네임스페이스를 만들면 그 객체가 다시 보일 수 있습니다.

네임스페이스 컨트롤러가 삭제를 재시도한 뒤 내 PC에서 `lab`을 조회합니다. `kubectl`의 `NotFound` 오류 예시입니다.

```console
$ kubectl get namespace lab
Error from server (NotFound): namespaces "lab" not found
```
