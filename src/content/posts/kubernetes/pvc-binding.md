---
title: "파드가 있는데도 PVC는 왜 Pending일까"
description: "PVC에 파드 이름이 보이는데도 첫 사용자를 기다린다는 메시지가 뜰 때, 스토리지 클래스와 파드 설정을 어디서 확인하는지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "저장 공간 요청(PVC)이 `Pending`이면 아직 볼륨(PV)과 짝을 짓지 못한 상태입니다."
  - "`WaitForFirstConsumer` 방식으로 새 볼륨을 만들 때는 스케줄러가 파드를 놓을 노드를 먼저 골라야 합니다."
  - "처음부터 `nodeName`을 적으면 스케줄러가 그 파드를 건너뛰므로 `nodeSelector`로 노드에 조건을 줍니다."
tags: [쿠버네티스, PVC, PV, StorageClass, WaitForFirstConsumer, nodeName]
needs: [pod-unit, mount-path]
next: [stateful-claim, scheduler-filter-score, pv-reclaim]
sources:
  - { t: "쿠버네티스 v1.38, PV와 PVC의 수명과 바인딩", u: "https://kubernetes.io/docs/concepts/storage/persistent-volumes/" }
  - { t: "쿠버네티스 v1.38, 스토리지 클래스의 바인딩 시점과 nodeName 주의 사항", u: "https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode" }
  - { t: "쿠버네티스 공식 실습, 3Gi를 요청한 PVC에 10Gi PV 할당하기", u: "https://kubernetes.io/docs/tutorials/configuration/configure-persistent-volume-storage/" }
  - { t: "쿠버네티스 v1.38.0 소스, PV 컨트롤러가 대기 사유를 고르는 과정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/volume/persistentvolume/pv_controller.go#L306-L384" }
  - { t: "쿠버네티스 v1.38.0 소스, 스케줄러가 볼륨과 파드를 배정하는 순서", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/scheduler/framework/plugins/volumebinding/binder.go#L127-L152" }
---

웹 서버를 새로 띄워도 올려 둔 사진은 남아 있어야 합니다. 그래서 사진을 보관할 공간을 따로 신청하고 웹 서버를 띄울 파드도 만들었습니다. 그런데 파드는 저장 공간을 기다립니다. 신청 내역을 보니 저장 공간 쪽에서도 파드를 기다린다고 나옵니다.

## 이미 파드 이름이 보입니다

쿠버네티스에 저장 공간을 요청할 때 만드는 자원이 PVC(PersistentVolumeClaim)입니다. 여기서는 `web` 파드가 `uploads`라는 PVC를 씁니다.

아래 명령은 [쿠버네티스 v1.38.0](https://kubernetes.io/releases/1.38/) 클러스터에서 이미 만든 자원만 조회합니다. 내 PC의 `kubectl`에서 파드와 PVC가 있는 네임스페이스를 선택합니다. 예시 이름은 조회할 대상에 맞게 바꿉니다.

내 PC에서 파드의 [현재 단계](/posts/pod-status/)와 PVC의 상세 정보를 봅니다. 아래는 [kubectl 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L1669-L1759)와 PV 컨트롤러의 메시지를 바탕으로 만든 출력 예시입니다.

```console
$ kubectl get pod web -o jsonpath='{.status.phase}{"\n"}'
Pending
$ kubectl describe pvc uploads
...
StorageClass:  zonal
Status:        Pending
Volume:
...
Used By:       web
Events:
  ...
  Normal WaitForFirstConsumer ... waiting for first consumer to be created before binding
```

`Used By`에는 `web`이 있는데 마지막 줄에는 첫 사용자(`first consumer`)를 기다린다고 나옵니다. 여기서 사용자란 이 PVC를 쓰는 파드입니다. `Used By`에는 파드 설정의 `claimName`에 `uploads`라고 적혀 있기만 해도 이름이 나옵니다.

실제 저장 공간인 볼륨을 쿠버네티스에 등록한 자원이 PV(PersistentVolume)입니다. PVC 하나와 PV 하나를 짝짓는 일을 **바인딩**이라고 합니다. 위에서는 `Volume`이 비어 있습니다. 아직 짝이 없어 파드도 볼륨을 연결할 수 없습니다.

## 어떤 PV를 쓸 수 있을까

먼저 관리자가 미리 만들어 둔 PV가 있는 경우를 봅니다. 내 PC에서 PVC의 요청 내용을 읽습니다. [공식 실습](https://kubernetes.io/docs/tutorials/configuration/configure-persistent-volume-storage/)의 PVC에서 이름과 스토리지 클래스를 바꾼 출력 예시입니다.

```console
$ kubectl get pvc uploads -o yaml
...
spec:
  accessModes:
  - ReadWriteOnce
  resources:
    requests:
      storage: 3Gi
  storageClassName: zonal
  ...
```

`3Gi`는 최소 3GiB를 달라는 뜻입니다. 접근 모드인 `ReadWriteOnce`는 한 번에 노드 한 대에서 읽고 쓰도록 볼륨을 연결하는 방식입니다. 같은 노드의 파드 여럿이 함께 쓸 수도 있습니다.

내 PC에서 `kubectl get pv`로 PV 목록을 봅니다. 미리 짝을 지정하지 않았다면 `STATUS`가 `Available`인 PV 중에서 [조건이 맞는 PV](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/component-helpers/storage/volume/pv_helpers.go#L186-L327)를 찾습니다. PV와 PVC가 모두 파일 시스템을 쓰도록 설정돼 있다면 다음 세 칸부터 비교합니다.

| PVC의 요청 | PV 목록에서 확인할 조건 |
| --- | --- |
| `storage: 3Gi` | `CAPACITY`가 3Gi 이상 |
| `accessModes: [ReadWriteOnce]` | `ACCESS MODES`에 요청한 모드가 모두 있음. 여기서는 `RWO` |
| `storageClassName: zonal` | `STORAGECLASS`도 `zonal` |

공식 실습에서는 3Gi를 요청한 PVC의 용량에 바인딩 뒤 `10Gi`가 찍힙니다. 10Gi짜리 PV를 통째로 배정했기 때문이며, 남은 7Gi를 다른 PVC에 나눠 줄 수는 없습니다.

## 볼륨을 만들기 전에 노드를 고르는 이유

이제 `uploads`에 맞는 PV가 없다고 해 봅니다. 요청에 맞춰 새 볼륨을 만드는 일을 동적 프로비저닝이라고 합니다. 어떤 드라이버로 언제 만들지는 스토리지 클래스(StorageClass)에 적혀 있습니다.

내 PC에서 앞서 본 클래스 이름으로 설정을 조회합니다. [공식 문서의 형식](https://kubernetes.io/docs/concepts/storage/storage-classes/)을 따른 예시입니다.

```console
$ kubectl get storageclass zonal -o yaml
...
provisioner: disk.example.com
...
volumeBindingMode: WaitForFirstConsumer
```

이 볼륨은 같은 구역의 노드에만 연결할 수 있다고 해 봅니다. A 구역에 볼륨을 먼저 만들었는데 파드를 놓을 자리는 B 구역에만 있다면 파드가 뜰 수 없습니다.

`volumeBindingMode`를 생략하면 기본값은 `Immediate`입니다. PVC가 생기면 파드를 기다리지 않고 PV를 찾거나 새 볼륨을 만들기 시작합니다.

위의 `WaitForFirstConsumer`는 [스케줄러가 파드를 놓을 노드를 고를 때](/posts/scheduler-filter-score/)까지 기다립니다. 그래야 그 노드에서 쓸 수 있는 PV를 고르거나 같은 구역에 볼륨을 만들 수 있습니다.

여기서는 `provisioner`에 적힌 CSI 드라이버가 이 방식을 지원합니다. CSI는 쿠버네티스가 드라이버에 볼륨 생성이나 연결을 요청할 때 쓰는 규격입니다. 드라이버에 새 볼륨을 요청하고 PV를 등록하는 프로그램을 [프로비저너](https://kubernetes-csi.github.io/docs/external-provisioner.html)라고 합니다.

```flow
title: WaitForFirstConsumer로 새 볼륨을 만드는 순서
desc: 미리 만든 PV 중에 맞는 것이 없고 노드에 디스크를 연결해야 하는 예입니다.
steps:
  - t: PVC 생성
    d: uploads에 zonal 클래스 지정
    tone: orange
    next: web 파드 생성
  - t: 스케줄러
    d: web을 놓을 노드를 골라 PVC에 표시
    tone: blue
  - t: 프로비저너
    d: CSI 드라이버가 볼륨을 만들면 PV 등록
  - t: PV 컨트롤러
    d: uploads와 새 PV를 바인딩
    tone: green
  - t: 스케줄러
    d: 골라 둔 노드에 web 배정
  - t: CSI 드라이버
    d: 디스크를 노드에 연결하고 마운트
    tone: blue
```

스케줄러는 바인딩이 끝날 때까지 파드 배정을 보류합니다. PVC가 `Bound`로 바뀐 뒤에도 [노드에 디스크를 연결](https://kubernetes-csi.github.io/docs/external-attacher.html)하고 컨테이너의 [경로에 마운트하는 일](/posts/mount-path/)이 남습니다.

## 파드가 있는데 첫 사용자를 기다리는 이유

`web`을 만들 때 쓴 원본 설정에서 `spec` 아래를 봅니다. 여기에는 `nodeName: web-01`이 있습니다. 노드를 직접 지정하면 스케줄러는 이 파드를 건너뜁니다. 그러면 앞 그림에서 **PVC에 노드를 표시하는 단계**도 빠집니다.

첫 화면의 메시지를 남긴 [PV 컨트롤러](/posts/reconcile-loop/)는 이 PVC를 쓰는 파드 중 [`nodeName`이 빈 파드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/volume/persistentvolume/pv_controller.go#L1450-L1467)를 찾습니다. 여기서 이 PVC를 쓰는 파드는 `web`뿐입니다. 이 파드에는 이미 노드 이름이 지정돼 있습니다. 그래서 `Used By`에 파드가 보여도 첫 사용자를 기다린다고 나옵니다.

스케줄러가 파드를 배정해도 [`nodeName`이 채워집니다](/posts/pod-unit/). 지금 조회한 파드에 노드 이름이 있다는 사실만으로는 누가 지정했는지 알 수 없습니다.

## nodeSelector로 노드에 조건을 겁니다

`web-01`에서만 실행해야 한다면 `nodeSelector`로 노드의 라벨을 지정합니다. 라벨은 노드에 붙인 이름과 값의 쌍입니다. [호스트 이름 라벨은 노드 이름과 다를 수 있습니다](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#built-in-node-labels).

내 PC에서 해당 노드의 호스트 이름 라벨 값을 확인합니다. [kubectl의 JSONPath 형식](https://kubernetes.io/docs/reference/kubectl/jsonpath/)을 따른 예시입니다.

```console
$ kubectl get node web-01 -o jsonpath='{.metadata.labels.kubernetes\.io/hostname}{"\n"}'
web-01
```

이 라벨 값을 가진 노드가 `web-01` 한 대뿐이라고 해 봅니다. `nodeSelector`를 쓰면 후보가 한 대여도 스케줄러가 직접 고릅니다. 이제 PVC에도 선택한 노드를 표시할 수 있습니다.

이미 만든 파드에서 [`nodeName`을 지우고 `nodeSelector`를 추가할 수는 없습니다](https://kubernetes.io/docs/concepts/workloads/pods/#pod-update-and-replacement). 여기서는 따로 만든 `web` 파드만 교체하고 `uploads`는 그대로 둡니다. 내 PC의 Bash에서 작업 폴더를 만들고 지금 파드 설정을 저장해 둡니다.

```bash
work=$(mktemp -d) && cd "$work" &&
kubectl get pod web -o yaml > web-pod.before.yaml
```

> [!WARNING]
> PV의 회수 정책이 `Delete`라면 바인딩된 PVC를 지울 때 실제 볼륨과 그 안의 파일도 지워질 수 있습니다. 파드를 교체하는 동안에는 웹 서비스가 멈춥니다.

다음은 [공식 문서의 파드 예제](https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode)를 바탕으로 쓴 새 파드 설정입니다. 원본의 `nodeName: web-01` 한 줄을 `nodeSelector`와 그 아래 라벨로 바꿨습니다. 같은 폴더에 `web-pod.yaml`로 저장합니다.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  nodeSelector:
    kubernetes.io/hostname: web-01
  volumes:
    - name: files
      persistentVolumeClaim:
        claimName: uploads
  containers:
    - name: web
      image: nginx:1.30.9
      volumeMounts:
        - name: files
          mountPath: /usr/share/nginx/html/uploads
```

같은 셸에서 기존 파드를 지우고 새 설정으로 만듭니다.

```bash
kubectl delete pod web
kubectl create -f web-pod.yaml
```

되돌릴 때는 새 파드를 지우고, 저장한 `web-pod.before.yaml`에서 `resourceVersion` 줄을 지운 뒤 `kubectl create -f web-pod.before.yaml`로 원래 파드를 만듭니다.

파드는 자기 네임스페이스에서 `claimName`으로 PVC를 찾습니다. 한 번 바인딩이 끝나면 파드만 교체해도 PVC와 PV의 짝은 그대로 남습니다. 새 파드에 같은 PVC의 볼륨을 마운트하면 그동안 저장한 사진을 다시 읽을 수 있습니다.

해당 노드에 파드를 배치할 수 있고 볼륨 생성과 연결도 끝났다고 해 봅니다. 내 PC에서 처음과 같은 명령으로 확인합니다. [kubectl 출력 형식](https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/kubectl/pkg/describe/describe.go#L1716-L1759)을 따른 예시입니다. PV 이름은 [StatefulSet 공식 실습](https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/)의 출력 예시에서 가져왔습니다.

```console
$ kubectl get pod web -o jsonpath='{.status.phase}{"\n"}'
Running
$ kubectl describe pvc uploads
...
StorageClass:  zonal
Status:        Bound
Volume:        pvc-15c268c7-b507-11e6-932f-42010a800002
...
Used By:       web
...
```

`Used By`는 여전히 `web`입니다. 처음에 비어 있던 `Volume`에 새 PV 이름이 보입니다. 프로비저너는 기본 설정에서 [`pvc-` 뒤에 PVC의 고유 번호(UID)를 붙여](https://github.com/kubernetes-csi/external-provisioner/blob/v6.4.1/pkg/controller/controller.go#L483-L498) PV 이름을 짓습니다. PVC는 이 PV와 짝을 이뤘습니다. 파드 상태도 `Running`으로 바뀌었습니다.
