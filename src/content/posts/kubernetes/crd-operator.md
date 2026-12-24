---
title: "CRD 하나와 컨트롤러 하나가 Operator가 되기까지"
description: "kubebuilder의 Memcached 예제로 CRD에 스키마와 status를 정의하고 Deployment가 어떻게 생기고 사라지는지 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "CRD를 등록하면 API 서버가 새 리소스의 API 경로를 열고 OpenAPI 스키마에 따라 값을 검사합니다. status 서브리소스를 켜면 spec과 status를 따로 갱신할 수 있습니다."
  - "컨트롤러는 네임스페이스와 이름으로 Memcached와 Deployment를 조회합니다. Deployment의 spec.replicas를 Memcached의 spec.size에 맞추고 결과를 status에 기록합니다."
  - "Memcached를 지우면 가비지 컬렉터가 ownerReferences를 보고 Deployment를 정리합니다. 외부 자원까지 관리한다면 컨트롤러가 직접 정리한 뒤 finalizer를 제거합니다."
tags: [쿠버네티스, CRD, Operator, controller-runtime, kubebuilder, ownerReferences]
needs: [reconcile-loop, finalizer-stuck]
next: [lease-election, etcd-watch]
sources:
  - { t: "쿠버네티스 공식 문서, CRD 만들기와 status 서브리소스", u: "https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/" }
  - { t: "쿠버네티스 공식 문서, CRD 버전 추가와 변환", u: "https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/" }
  - { t: "kubebuilder v4.16.0, Memcached 예제의 컨트롤러", u: "https://github.com/kubernetes-sigs/kubebuilder/blob/v4.16.0/docs/book/src/getting-started/testdata/project/internal/controller/memcached_controller.go" }
  - { t: "kubebuilder v4.16.0, finalizer 예제", u: "https://github.com/kubernetes-sigs/kubebuilder/blob/v4.16.0/docs/book/src/cronjob-tutorial/testdata/finalizer_example.go" }
  - { t: "controller-runtime v0.25.3, Reconcile 요청에 담기는 정보", u: "https://github.com/kubernetes-sigs/controller-runtime/blob/v0.25.3/pkg/reconcile/reconcile.go#L62-L106" }
---

여러 팀에서 시험용 Memcached를 띄워 달라고 합니다. 매번 Deployment YAML을 복사해 이름과 파드 수를 바꿉니다. 각 팀이 두 값만 적으면 나머지는 자동으로 처리할 수 있을까요?

CRD(CustomResourceDefinition)로 쿠버네티스에 `Memcached`라는 리소스 종류를 등록합니다. 이 정의에 따라 만든 객체를 커스텀 리소스라고 합니다. 커스텀 리소스를 읽고 실제 자원을 맞추는 컨트롤러까지 함께 있으면 [Operator](https://kubernetes.io/docs/concepts/extend-kubernetes/operator/)라고 합니다.

kubebuilder는 controller-runtime 라이브러리로 컨트롤러의 기본 코드를 만듭니다. v4.16.0의 [Memcached 예제](https://github.com/kubernetes-sigs/kubebuilder/blob/v4.16.0/docs/book/src/getting-started.md)를 따라갑니다.

## CRD를 등록하면 새 API 경로가 생깁니다

내 PC의 빈 폴더에서 예제와 같은 명령으로 프로젝트와 API 뼈대를 만듭니다. 리소스와 컨트롤러를 만들지 물으면 모두 `y`로 답합니다.

```bash
work=$(mktemp -d "$HOME/memcached-operator-XXXXXX") || exit 1
cd "$work" || exit 1
kubebuilder init --domain=example.com --repo=example.com/memcached
kubebuilder create api --group cache --version v1alpha1 --kind Memcached
```

`api/v1alpha1`의 [`memcached_types.go`](https://github.com/kubernetes-sigs/kubebuilder/blob/v4.16.0/docs/book/src/getting-started/testdata/project/api/v1alpha1/memcached_types.go)를 예제와 같이 수정합니다. `spec.size`는 원하는 파드 수, `status.conditions`는 컨트롤러가 확인한 상태입니다.

프로젝트 폴더에서 `make generate`로 객체 복사 코드를 만듭니다. `make manifests`는 Go 주석을 읽어 CRD YAML을 만듭니다. 설명과 `conditions` 세부 항목 등은 생략했습니다.

```yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: memcacheds.cache.example.com
spec:
  group: cache.example.com
  names:
    kind: Memcached
    plural: memcacheds
  scope: Namespaced
  versions:
  - name: v1alpha1
    served: true
    storage: true
    schema:
      openAPIV3Schema:
        type: object
        required: [spec]
        properties:
          spec:
            type: object
            properties:
              size:
                type: integer
                format: int32
                minimum: 1
                maximum: 3
          status:
            type: object
            properties:
              conditions:
                type: array
                ...
    subresources:
      status: {}
```

kubectl이 시험용 클러스터를 가리키는지 확인합니다. 같은 폴더에서 `make install`로 CRD를 등록합니다. 새 경로 `/apis/cache.example.com/v1alpha1/namespaces/*/memcacheds`에서 `*`는 네임스페이스 이름입니다.

`openAPIV3Schema`를 보면 `spec`은 필수입니다. `size`는 생략할 수 있지만, 쓴다면 1부터 3까지의 정수만 허용합니다. 같은 폴더에서 `size`를 5로 지정해 봅니다.

```bash
cat > too-big.yaml <<'EOF'
apiVersion: cache.example.com/v1alpha1
kind: Memcached
metadata:
  name: too-big
spec:
  size: 5
EOF
```

이 파일을 적용하면 API 서버가 저장을 거부합니다. [공식 문서](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#validation)와 kubectl v1.38.0 소스를 참고해 오류 메시지 끝부분만 적었습니다.

```console
$ kubectl apply -f too-big.yaml
... spec.size in body should be less than or equal to 3
```

## 원하는 상태와 처리 결과를 따로 씁니다

사용자는 `spec`에 원하는 상태를 적고 컨트롤러는 `status`에 결과를 씁니다.

`subresources.status`를 켜면 [상태 전용 경로](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#status-subresource)가 생깁니다. 기본 경로로는 `status`를 바꿀 수 없습니다. `/status`로는 `status`만 바꿀 수 있습니다.

이 예제에서 `metadata.generation`은 `spec`이 바뀔 때만 증가합니다. 이전 값과 비교하면 변경 여부를 알 수 있습니다.

## 저장 버전은 하나만 지정합니다

`served: true`인 버전으로 API를 호출할 수 있습니다. `storage: true`는 한 버전에만 지정합니다. API 서버는 객체를 만들거나 갱신할 때 이 버전으로 etcd에 저장합니다.

`v1`을 추가한 예시입니다. 스키마를 생략했으므로 실습에 적용하지 않습니다.

```yaml
  versions:
  - name: v1alpha1
    served: true
    storage: false
  - name: v1
    served: true
    storage: true
  conversion:
    strategy: None
```

[변환 방식](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/)이 `None`이면 API 서버는 `apiVersion`을 바꾸되 필드 이름은 유지합니다. 설정에 따라 스키마에 없는 필드는 사라질 수 있습니다. 값을 다른 필드로 옮기려면 API 서버가 호출하는 변환 프로그램인 웹훅이 필요합니다.

저장 버전을 바꿔도 기존 객체는 그대로입니다. 수동으로 옮길 때는 모든 객체를 다시 저장한 뒤 CRD의 `status.storedVersions`에서 이전 버전을 뺍니다.

모든 클라이언트가 `v1`을 쓰면 `v1alpha1`의 `served`를 `false`로 바꿉니다. 저장 버전 목록에서 `v1alpha1`이 빠졌는지 확인한 뒤 `spec.versions`에서도 지웁니다.

## 컨트롤러는 무엇을 다시 읽을까요?

controller-runtime의 [Reconcile 요청](https://github.com/kubernetes-sigs/controller-runtime/blob/v0.25.3/pkg/reconcile/reconcile.go#L62-L106)에는 조정할 객체의 네임스페이스와 이름만 있습니다. 생성과 삭제를 구분하지 않습니다. 컨트롤러는 Memcached를 다시 읽고 같은 이름의 Deployment를 [원하는 상태에 맞춥니다](/posts/reconcile-loop/).

예제의 `internal/controller`에서 `memcached_controller.go`와 `conditions.go`를 가져옵니다. 아래는 로그 등을 생략한 설명용 코드로, 따로 컴파일하지 않았습니다.

```go
func (r *MemcachedReconciler) Reconcile(ctx context.Context,
	req ctrl.Request) (ctrl.Result, error) {
	memcached := &cachev1alpha1.Memcached{}
	if err := r.Get(ctx, req.NamespacedName, memcached); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err) // 이미 지워졌으면 끝
	}

	found := &appsv1.Deployment{}
	err := r.Get(ctx, req.NamespacedName, found)
	if apierrors.IsNotFound(err) {
		dep, err := r.deploymentForMemcached(memcached) // ownerReferences를 붙임
		if err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, dep); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{RequeueAfter: time.Minute}, nil
	} else if err != nil {
		return ctrl.Result{}, err
	}

	var desired int32 = 0
	if memcached.Spec.Size != nil {
		desired = *memcached.Spec.Size
	}
	if found.Spec.Replicas == nil || *found.Spec.Replicas != desired {
		found.Spec.Replicas = &desired
		if err := r.Update(ctx, found); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{RequeueAfter: time.Minute}, nil
	}

	meta.SetStatusCondition(&memcached.Status.Conditions, metav1.Condition{
		Type: "Available", Status: metav1.ConditionTrue, Reason: "Reconciling",
		Message: fmt.Sprintf("Deployment for custom resource (%s) "+
			"with %d replicas created successfully", memcached.Name, desired),
	})
	return ctrl.Result{}, r.Status().Update(ctx, memcached)
}

func (r *MemcachedReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&cachev1alpha1.Memcached{}).
		Owns(&appsv1.Deployment{}).
		Complete(r)
}
```

`For`는 Memcached를, `Owns`는 Memcached가 소유한 Deployment를 감시합니다. 어느 쪽이 바뀌어도 같은 Memcached를 다시 조정합니다.

`deploymentForMemcached`는 `ctrl.SetControllerReference`를 호출합니다. 이 함수는 Deployment의 `metadata.ownerReferences`에 Memcached를 `controller: true`로 등록합니다.

```seq
title: Memcached 하나를 만들었을 때
actors: [사용자, API 서버, 컨트롤러]
msgs:
  - { from: 사용자, to: API 서버, t: Memcached 생성, d: size 1 }
  - { from: API 서버, to: 컨트롤러, t: 변경 알림, d: 네임스페이스와 이름으로 요청, dash: true }
  - { from: 컨트롤러, to: API 서버, t: Deployment 생성, d: ownerReferences 포함, tone: blue }
  - { from: API 서버, to: 컨트롤러, t: Deployment 변경 알림, d: 소유자 Memcached 조정 요청, dash: true }
  - { note: spec.replicas와 size 비교, at: 컨트롤러 }
  - { from: 컨트롤러, to: API 서버, t: /status 갱신, d: Available True, tone: green }
```

이 예제에서 **`Available True`는 두 설정값이 같다는 뜻입니다.** 컨트롤러는 `spec.replicas`와 `spec.size`를 비교합니다. 파드가 준비됐는지는 확인하지 않습니다.

`make manifests`는 함수 위의 권한 주석을 읽어 `ClusterRole`을 만듭니다. `memcacheds/status`와 `memcacheds/finalizers`를 갱신할 권한도 포함합니다.

내 PC에서 `make run`으로 컨트롤러를 띄웁니다. 새 터미널에서 같은 폴더로 갑니다. 네임스페이스는 `default`로 가정합니다.

샘플 파일의 `spec` 아래에 `size: 1`을 적습니다. `kubectl apply -f config/samples/cache_v1alpha1_memcached.yaml`로 적용합니다.

상태가 바뀌면 같은 터미널에서 상태와 소유자를 확인합니다. 예제 코드와 kubectl의 JSONPath 형식에 맞춘 출력 예시입니다.

```console
$ kubectl get memcached memcached-sample \
    -o jsonpath='{.status.conditions[0].type} {.status.conditions[0].status}{"\n"}'
Available True
$ kubectl get deployment memcached-sample \
    -o jsonpath='{range .metadata.ownerReferences[*]}{.kind} {.controller}{"\n"}{end}'
Memcached true
```

## 삭제할 때는 누가 정리할까요?

Deployment의 유일한 소유자인 Memcached를 지우면 [가비지 컬렉터](https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/)가 `ownerReferences`를 보고 Deployment도 지웁니다. 소유자는 같은 네임스페이스에 있거나 클러스터 범위의 객체여야 합니다.

같은 터미널에서 Memcached를 지웁니다. 기본 설정에서는 가비지 컬렉터가 백그라운드에서 작업합니다. Deployment가 보이면 잠시 뒤 다시 조회합니다. kubectl v1.38.0 소스에 맞춘 예시입니다.

```console
$ kubectl delete memcached memcached-sample
memcached.cache.example.com "memcached-sample" deleted from default namespace
$ kubectl get deployment memcached-sample
Error from server (NotFound): deployments.apps "memcached-sample" not found
```

클러스터 밖의 저장소 버킷 같은 자원은 가비지 컬렉터가 모릅니다. 정리가 끝날 때까지 Memcached 삭제를 보류하는 키가 finalizer입니다.

[kubebuilder의 예제](https://github.com/kubernetes-sigs/kubebuilder/blob/v4.16.0/docs/book/src/cronjob-tutorial/testdata/finalizer_example.go)를 Memcached에 맞게 줄였습니다. `Reconcile`에서 Memcached를 읽은 직후에 넣습니다. `deleteExternalResources`는 직접 구현합니다.

```go
const finalizer = "cache.example.com/finalizer"

if memcached.DeletionTimestamp.IsZero() {
	if controllerutil.AddFinalizer(memcached, finalizer) { // 없을 때만 넣고 true
		return ctrl.Result{}, r.Update(ctx, memcached)
	}
} else {
	if controllerutil.ContainsFinalizer(memcached, finalizer) {
		if err := r.deleteExternalResources(ctx, memcached); err != nil {
			return ctrl.Result{}, err // 실패하면 다시 시도
		}
		controllerutil.RemoveFinalizer(memcached, finalizer)
		return ctrl.Result{}, r.Update(ctx, memcached)
	}
	return ctrl.Result{}, nil
}
```

삭제 요청이 오면 API 서버가 `deletionTimestamp`에 시각을 기록합니다. 컨트롤러는 이 값을 보고 외부 자원을 지운 뒤 finalizer를 제거합니다.

두 작업 사이에 컨트롤러가 멈추면 재시작 후 삭제를 다시 시도합니다. `deleteExternalResources`는 여러 번 호출해도 결과가 같아야 합니다.

> [!WARNING]
> 컨트롤러를 먼저 내리면 finalizer가 남아 [네임스페이스 삭제가 멈출 수 있습니다](/posts/finalizer-stuck/). 커스텀 리소스를 모두 지운 뒤 컨트롤러를 내리고 마지막에 CRD를 지우는 편이 안전합니다.
