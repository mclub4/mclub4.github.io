---
title: "PVC를 지웠는데 디스크의 데이터는 어디로 갈까"
description: "PVC를 지울 때 실제 볼륨도 지워지는 조건과 Released 상태로 남은 PV를 다시 쓰는 방법을 설명합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "PVC를 지운 뒤 볼륨을 보관할지는 PV의 회수 정책에 달려 있습니다. 동적으로 만든 PV는 스토리지 클래스의 정책을 따르며 기본값은 Delete입니다."
  - "Retain이면 데이터가 남고 PV는 Released 상태가 됩니다. claimRef에 이전 PVC의 UID가 남아 있어 같은 이름의 새 PVC와도 짝을 짓지 않습니다."
  - "같은 네임스페이스에 같은 이름의 PVC를 만들기 전에 claimRef의 uid를 지워 PV를 예약합니다. 새 PVC의 volumeName에는 그 PV 이름을 적습니다."
tags: [쿠버네티스, PV, PVC, reclaimPolicy, Retain, claimRef]
needs: [pvc-binding, stateful-claim]
next: [finalizer-stuck]
sources:
  - { t: "쿠버네티스 공식 문서, PV 회수 정책과 사용 중 보호", u: "https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reclaiming" }
  - { t: "쿠버네티스 공식 문서, PV의 회수 정책 바꾸기", u: "https://kubernetes.io/docs/tasks/administer-cluster/change-pv-reclaim-policy/" }
  - { t: "쿠버네티스 v1.38.0 소스, PV 컨트롤러가 claimRef를 보고 상태를 정하는 과정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/volume/persistentvolume/pv_controller.go#L569-L660" }
  - { t: "쿠버네티스 v1.38.0 소스, PVC 보호 컨트롤러가 사용 중인 파드를 찾는 조건", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/volume/pvcprotection/pvc_protection_controller.go#L461-L475" }
  - { t: "쿠버네티스 v1.38.0 API, 회수 정책의 기본값", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/types.go#L444-L446" }
---

시험용 주문 DB를 정리하면서 `orders-data`라는 PVC를 지웠습니다. 몇 분 뒤 DB를 다시 띄우려고 같은 이름으로 PVC를 만들었습니다. 새로 연결한 디스크는 비어 있고 어제 입력한 주문도 보이지 않습니다.

## PVC를 지우기 전에 무엇을 확인할까

PVC는 저장 공간을 요청하는 객체이고 PV는 실제 볼륨의 정보를 담은 객체입니다. 둘을 연결하는 과정을 [바인딩](/posts/pvc-binding/)이라고 합니다.

PVC를 지운 뒤 볼륨을 보관할지는 PV의 회수 정책(`spec.persistentVolumeReclaimPolicy`)에 달려 있습니다.

PVC를 지우기 전, 내 PC에서 `kubectl`로 시험용 클러스터와 네임스페이스를 선택합니다. `orders-data`에 연결된 PV 이름부터 확인합니다. 예시의 PV 이름은 [StatefulSet 공식 실습](https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/)에서 가져왔습니다.

```console
$ kubectl get pvc orders-data -o jsonpath='{.spec.volumeName}{"\n"}'
pvc-15c268c7-b507-11e6-932f-42010a800002
```

같은 PC에서 PV의 정책과 상태를 봅니다. 출력은 `kubectl get`의 `custom-columns` 형식에 맞춘 예시입니다.

```console
$ pv=pvc-15c268c7-b507-11e6-932f-42010a800002
$ cols=POLICY:.spec.persistentVolumeReclaimPolicy,STATUS:.status.phase
$ cols="$cols",CLAIM:.spec.claimRef.name
$ kubectl get pv "$pv" -o custom-columns="$cols"
POLICY   STATUS   CLAIM
Delete   Bound    orders-data
```

`Bound`는 PV가 `orders-data`에 연결됐다는 뜻입니다. `POLICY`는 **`Delete`**입니다. 드라이버가 삭제를 지원하면 PVC를 지운 뒤 실제 볼륨도 지워집니다.

## 회수 정책의 기본값은 무엇일까

관리자가 직접 만든 PV의 [기본 정책](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/core/v1/types.go#L444-L446)은 `Retain`입니다. PVC 요청에 맞춰 볼륨을 자동으로 만드는 방식을 동적 프로비저닝이라고 합니다. 이때 PV는 [스토리지 클래스](/posts/pvc-binding/)의 `reclaimPolicy`를 따릅니다. 이 값을 생략하면 `Delete`입니다.

스토리지 클래스를 만든 뒤에는 `reclaimPolicy`를 바꿀 수 없습니다. 이미 만든 PV에도 영향을 주지 않습니다. 기존 PV의 정책은 PV에서 직접 바꿉니다.

두 정책을 모두 지원하는 드라이버를 예로 들겠습니다.

| PVC를 지운 뒤 | `Delete` | `Retain` |
| --- | --- | --- |
| PV 객체 | 지워짐 | `Released`로 남음 |
| 실제 볼륨과 데이터 | 지워짐 | 남음 |
| 다음 할 일 | 없음 | 관리자가 다시 쓰거나 지움 |

세 번째 정책인 `Recycle`은 더 이상 권장하지 않습니다. v1.38에서는 `nfs`와 `hostPath`만 이 정책을 지원합니다.

finalizer는 작업이 끝날 때까지 객체 삭제를 미루는 표시입니다. `Delete` 정책인 PV에 삭제 보호용 finalizer가 있으면 PV 삭제를 먼저 요청해도 실제 볼륨을 지운 뒤에야 PV가 사라집니다. `Retain`에는 해당하지 않는 이야기입니다.

이 기능은 v1.33에서 안정화됐습니다. 스토리지 드라이버의 표준 인터페이스인 CSI 볼륨에서는 [`external-provisioner` v5.0.1 이상](https://kubernetes.io/blog/2025/05/05/kubernetes-v1-33-prevent-persistentvolume-leaks-when-deleting-out-of-order-graduate-to-ga/)이 PV에 `external-provisioner.volume.kubernetes.io/finalizer`를 붙입니다.

## 데이터를 남기려면 먼저 Retain으로 바꿉니다

내 PC에서 [공식 문서의 명령](https://kubernetes.io/docs/tasks/administer-cluster/change-pv-reclaim-policy/)으로 정책을 바꾸고 `POLICY`를 다시 확인합니다. `kubectl patch`와 `get`의 출력 예시입니다.

```console
$ kubectl patch pv "$pv" -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
persistentvolume/pvc-15c268c7-b507-11e6-932f-42010a800002 patched
$ kubectl get pv "$pv" -o custom-columns="$cols"
POLICY   STATUS   CLAIM
Retain   Bound    orders-data
```

## 파드가 쓰는 PVC는 바로 지워지지 않습니다

기본 설정에서는 [StatefulSet](/posts/stateful-claim/)의 파드 수를 줄이거나 StatefulSet을 지워도 PVC가 남습니다.

정책을 바꿨으면 PVC를 지웁니다. PVC 삭제를 요청해도 파드가 쓰는 동안은 `kubernetes.io/pvc-protection`이 삭제를 미룹니다. finalizer가 삭제를 늦추는 원리는 [Terminating 글](/posts/finalizer-stuck/)에 있습니다.

내 PC에서 `Status`와 `Finalizers`를 확인합니다. [공식 문서](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#storage-object-in-use-protection)의 `hostpath` 예시를 줄였습니다.

```console
$ kubectl describe pvc hostpath
Name:          hostpath
...
Status:        Terminating
...
Finalizers:    [kubernetes.io/pvc-protection]
...
```

`kubectl` v1.38.0은 `Terminating` 옆에 삭제를 요청한 뒤 얼마나 지났는지도 표시합니다.

[PVC 보호 컨트롤러](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/volume/pvcprotection/pvc_protection_controller.go#L461-L475)는 같은 네임스페이스에서 노드에 배정된 파드를 찾습니다. `claimName`이 이 PVC의 이름과 같으면 파드의 실행 단계와 관계없이 사용 중으로 봅니다. Job이 끝나도 이런 파드 객체가 남아 있으면 PVC 삭제가 보류됩니다.

```flow
title: Retain인 PV의 PVC를 지울 때
steps:
  - t: PVC 삭제 요청
    d: deletionTimestamp가 적힘
    tone: blue
  - t: 보호 대기
    d: 노드에 배정돼 PVC를 쓰는 파드가 없어질 때까지
    tone: orange
  - t: PVC 삭제
    d: finalizer가 빠지면 사라짐
  - t: PV는 Released
    d: 데이터와 claimRef가 남음
    tone: green
```

## 이름이 같은데 왜 이전 PV에 연결되지 않을까

PVC가 사라지면 내 PC에서 PV의 `claimRef`를 확인합니다. 이 필드에는 이전 PVC의 이름과 고유 식별자(UID)가 남습니다. 아래는 `custom-columns` 출력 예시입니다. UID 자리에는 설명을 적었습니다.

```console
$ cols="$cols",UID:.spec.claimRef.uid
$ kubectl get pv "$pv" -o custom-columns="$cols"
POLICY   STATUS     CLAIM         UID
Retain   Released   orders-data   <지운 PVC의 UID>
```

`Released`는 이전 PVC가 사라졌지만 볼륨 회수가 끝나지 않은 상태입니다. 이전 데이터가 남아 있어 다른 PVC가 바로 쓸 수 없습니다.

[PV 컨트롤러](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/volume/persistentvolume/pv_controller.go#L569-L660)는 `claimRef`를 보고 PV의 상태를 정합니다.

- `claimRef`가 없으면 `Available`입니다. 조건에 맞는 PVC가 쓸 수 있습니다.
- 네임스페이스와 이름이 있고 UID가 비어 있어도 `Available`입니다. 이때는 두 값이 모두 일치하는 PVC만 쓸 수 있습니다.
- UID가 남아 있는데 해당 PVC가 없거나 UID가 다르면 이전 PVC가 삭제됐다고 봅니다. `Retain`이면 PV는 `Released`로 남습니다.

같은 이름으로 PVC를 다시 만들어도 UID는 달라집니다. 조건에 맞는 다른 PV가 없으면 동적 프로비저닝으로 새 디스크를 받을 수 있습니다. **새 디스크가 비어 있어도 이전 볼륨은 남아 있을 수 있습니다.**

## 같은 앱에서 쓸 PV를 미리 예약합니다

새 PVC를 만들기 전에 PV가 `Released`인지 확인합니다. `claimRef`에서 `uid`와 버전 정보인 `resourceVersion`만 지웁니다. 이름과 네임스페이스를 남겨야 원래 네임스페이스의 `orders-data`만 이 PV를 쓸 수 있습니다.

내 PC에서 실행하는 `kubectl patch` 명령과 출력 예시입니다.

```console
$ kubectl patch pv "$pv" --type merge \
    -p '{"spec":{"claimRef":{"uid":null,"resourceVersion":null}}}'
persistentvolume/pvc-15c268c7-b507-11e6-932f-42010a800002 patched
```

> [!WARNING]
> `claimRef`를 통째로 지우면 조건이 맞는 다른 PVC가 연결될 수 있습니다. 볼륨을 다른 사람에게 넘기기 전에 데이터를 지웁니다.

같은 PC에서 PV의 클래스와 용량을 확인합니다. `standard`는 예시이고 `1Gi`는 StatefulSet 공식 실습에서 가져왔습니다.

```console
$ kubectl get pv "$pv" \
    -o jsonpath='{.spec.storageClassName} {.spec.capacity.storage}{"\n"}'
standard 1Gi
```

새 PVC에는 같은 클래스를 적고 PV 용량을 넘지 않게 요청합니다. 접근 모드와 볼륨 모드도 PV에 맞춥니다. 여기서는 한 노드에서 읽고 쓸 수 있는 `ReadWriteOnce`를 지정합니다. 볼륨 모드는 기본값인 `Filesystem`이라 생략합니다.

[공식 예제](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reserving-a-persistentvolume)처럼 `volumeName`을 지정하면 해당 PV에만 연결을 시도합니다. PV가 없거나 다른 PVC에 예약돼 있으면 새 볼륨을 만들지 않고 `Pending` 상태로 기다립니다.

내 PC의 Bash에서 원래 네임스페이스에 PVC를 만듭니다.

```bash
kubectl create -f - <<'YAML'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: orders-data
spec:
  storageClassName: standard
  volumeName: pvc-15c268c7-b507-11e6-932f-42010a800002
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
YAML
```

잠시 뒤 같은 PC에서 PV와 PVC를 다시 조회합니다. 앞과 같은 형식의 출력 예시입니다.

```console
$ kubectl get pv "$pv" -o custom-columns="$cols"
POLICY   STATUS   CLAIM         UID
Retain   Bound    orders-data   <새 PVC의 UID>
$ kubectl get pvc orders-data -o jsonpath='{.status.phase} {.spec.volumeName}{"\n"}'
Bound pvc-15c268c7-b507-11e6-932f-42010a800002
```

PV와 PVC가 모두 `Bound`이고 `claimRef`에 새 PVC의 UID가 보입니다. `volumeName`도 처음 확인한 PV 이름과 같습니다. 여기까지는 바인딩만 확인했습니다. DB 파드에 `orders-data`를 연결하고 어제 입력한 주문이 조회되는지 확인합니다.

정책은 여전히 `Retain`입니다. 데이터가 더는 필요 없으면 파드가 볼륨을 쓰지 않는지 확인하고 PVC를 지웁니다. 그 뒤 관리자가 PV와 실제 볼륨을 직접 지웁니다.
