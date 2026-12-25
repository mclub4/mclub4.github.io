---
title: "다른 노드에 다시 뜬 DB 파드는 어떻게 자기 디스크를 찾을까"
description: "새 파드에 적힌 PVC 이름을 따라가며 파드를 교체할 때와 복제 수를 줄였다가 늘릴 때 어떤 데이터가 남는지 짚어 봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "StatefulSet 컨트롤러는 PVC 양식 이름과 StatefulSet 이름, 파드 번호를 이어 새 파드에 쓸 PVC 이름을 정합니다."
  - "파드만 교체할 때는 기존 PVC가 남으므로 새 노드에 그 볼륨을 연결할 수 있다면 이전 데이터를 그대로 읽을 수 있습니다."
  - "복제 수를 줄이거나 StatefulSet을 지워도 기본 설정에서는 PVC가 남고, PVC를 지워야 PV의 회수 정책이 적용됩니다."
tags: [StatefulSet, PVC, volumeClaimTemplates, ordinal, Retain, 쿠버네티스]
needs: [pvc-binding, reconcile-loop, headless-service]
next: [backup-restore, pitr-window, pv-reclaim]
sources:
  - { t: "쿠버네티스 v1.38, StatefulSet의 파드 번호와 PVC 보존 정책", u: "https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/" }
  - { t: "쿠버네티스 v1.38.0 소스, PVC 이름을 정하고 파드에 넣는 과정", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/statefulset/stateful_set_utils.go" }
  - { t: "쿠버네티스 v1.38.0 소스, 파드를 만들기 전에 기존 PVC 조회하기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/statefulset/stateful_pod_control.go#L377-L405" }
  - { t: "쿠버네티스 공식 문서, PVC를 삭제한 뒤 PV와 볼륨의 처리", u: "https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reclaiming" }
  - { t: "KWOK v0.8.0 문서, Docker로 시험용 클러스터 만들기", u: "https://github.com/kubernetes-sigs/kwok/blob/v0.8.0/site/content/en/docs/generated/kwokctl_create_cluster.md" }
---

주문 내역을 저장하는 데이터베이스(DB)가 `db-1`이라는 파드에서 돌아갑니다. 서버 점검으로 이 파드가 사라졌다가 다른 서버에 같은 이름으로 다시 떴습니다. 새 서버에 파일을 복사한 적이 없는데 어제 받은 주문이 그대로 보입니다.

## 새 파드의 claimName을 봅니다

쿠버네티스에서 파드가 뜨는 서버를 노드라고 합니다. 여기서는 `db-1`이 원래 `node-a`에 있었습니다. 주문 파일은 노드 밖에 따로 둔 디스크에 저장했습니다.

내 PC의 `kubectl`에서 주문 DB가 있는 클러스터와 네임스페이스를 선택합니다. 같은 PC에서 예시 이름 `db-1`을 조회할 파드 이름으로 바꿔 실행합니다. [kubectl의 YAML 출력 형식](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/)에 맞춰 필요한 줄만 추린 예시입니다.

```console
$ kubectl get pod db-1 -o yaml
...
spec:
  ...
  nodeName: node-b
  ...
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: data-db-1
  ...
```

`nodeName`은 `node-b`로 바뀌었지만 **`claimName`은 전과 똑같이 `data-db-1`**입니다. 이 이름은 저장 공간을 요청할 때 만든 PVC를 가리킵니다. 실제 저장 공간인 볼륨을 쿠버네티스에 등록한 자원이 PV입니다. 쿠버네티스는 [이 PVC와 짝을 이룬 PV](/posts/pvc-binding/)를 보고 어느 볼륨을 연결할지 압니다.

## data-db-1은 누가 적었을까

파드마다 번호를 붙여 관리하는 자원이 스테이트풀셋(StatefulSet)입니다. 이름이 `db`이고 파드를 두 개로 유지하면 기본 번호는 0과 1입니다. 파드 이름 끝에 붙는 이 번호를 ordinal이라고 합니다.

StatefulSet의 `volumeClaimTemplates`에는 파드마다 만들 PVC의 양식을 적습니다. 여기서 양식 이름은 `data`입니다. 컨트롤러는 [양식 이름 뒤에 파드 이름을 붙여](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/statefulset/stateful_set_utils.go#L124-L129) PVC 이름을 정합니다. `db-0`은 `data-db-0`을 쓰고 `db-1`은 `data-db-1`을 씁니다.

[1번 파드를 다시 만들 때도](/posts/reconcile-loop/) 이름을 정하는 규칙은 같습니다. 컨트롤러는 새 파드의 [`claimName`에 `data-db-1`을 씁니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/controller/statefulset/stateful_set_utils.go#L420-L444). 파드를 만들기 전에 같은 네임스페이스에 `data-db-1`이라는 PVC가 있는지 확인합니다. 파드만 사라졌다면 PVC는 남아 있으니 그대로 씁니다.

```map
title: 파드만 교체하면 PVC와 PV의 짝은 그대로입니다
desc: 점선은 이전 파드가, 파란 선은 새 파드가 어느 PVC를 쓰는지 보여 줍니다.
size: [10, 4.6]
nodes:
  - { id: old, x: 0, y: 0.2, w: 2.5, h: 1.7, t: 이전 db-1, d: node-a }
  - { id: new, x: 0, y: 2.7, w: 2.5, h: 1.7, t: 새 db-1, d: node-b, tone: blue }
  - { id: pvc, x: 3.8, y: 1.45, w: 2.5, h: 1.7, t: PVC, d: data-db-1, tone: ink }
  - { id: pv, x: 7.5, y: 1.45, w: 2.5, h: 1.7, t: PV, d: pv-orders, tone: green }
edges:
  - { from: old, to: pvc, dash: true }
  - { from: new, to: pvc, tone: blue }
  - { from: pvc, to: pv, both: true, tone: green }
```

PVC 이름을 정할 때 노드 이름은 쓰지 않습니다. 다만 새 노드에서도 그 볼륨을 연결할 수 있어야 합니다. 이전 노드에만 달린 로컬 디스크라면 `claimName`이 같아도 다른 노드에서 그 디스크를 쓸 수 없습니다. 이런 `local` PV에는 [`nodeAffinity`](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#node-affinity)가 있어 스케줄러가 파드를 그 노드에만 배치합니다.

## 이름이 같으면 같은 PVC일까

기존 PVC도 사라졌다면 컨트롤러는 같은 이름으로 PVC를 새로 만듭니다. 둘을 구별하려면 쿠버네티스가 자원을 만들 때마다 새로 붙이는 [고유 식별자(UID)](https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#uids)를 비교합니다.

KWOK으로 시험용 클러스터를 만들고 파드 하나만 교체해 봅니다. [KWOK](https://github.com/kubernetes-sigs/kwok/blob/v0.8.0/README.md)은 kubelet 없이 노드와 파드의 상태만 시뮬레이션합니다. 실제로 컨테이너를 실행하거나 디스크를 연결하지는 않습니다. 여기서는 노드와 PV도 만들지 않습니다.

Docker를 켠 리눅스 PC에 [kwokctl v0.8.0](https://github.com/kubernetes-sigs/kwok/releases/tag/v0.8.0)과 [kubectl v1.38.0](https://kubernetes.io/releases/1.38/)을 준비합니다. 내 PC에서 Bash를 새로 엽니다. 접속 설정은 빈 폴더에 따로 두고 [쿠버네티스 버전](https://github.com/kubernetes-sigs/kwok/blob/v0.8.0/pkg/config/vars.go#L150-L153)을 지정합니다.

```bash
work=$(mktemp -d /tmp/claim-XXXXXXXXXX) && cd "$work" &&
lab=${work##*/} &&
lab=${lab,,} &&
export KUBECONFIG="$work/config" KWOK_WORKDIR="$work/kwok" &&
export KWOK_KUBE_VERSION=v1.38.0 &&
kwokctl create cluster --name="$lab" --runtime=docker \
  --kubeconfig="$KUBECONFIG" --wait=1m &&
trap 'kwokctl delete cluster --name="$lab" --kubeconfig="$KUBECONFIG"' EXIT
lab_kubectl() {
  kubectl --kubeconfig="$work/config" "$@"
}
```

클러스터 이름은 폴더 이름을 소문자로 바꾼 값입니다. `lab_kubectl`은 이 폴더의 접속 설정만 쓰는 함수입니다. 셸을 닫으면 `trap`이 [실습용 클러스터를 지웁니다](https://github.com/kubernetes-sigs/kwok/blob/v0.8.0/site/content/en/docs/generated/kwokctl_delete_cluster.md).

기본 설정에서는 `db-0`이 준비돼야 `db-1`을 만듭니다. 실습에는 노드가 없어 `db-0`을 띄울 곳이 없습니다. 그래서 앞 파드를 기다리지 않도록 `podManagementPolicy`를 `Parallel`로 둡니다.

파드의 네트워크 이름에 쓸 [헤드리스 Service](/posts/headless-service/)는 `db-net`입니다. 컨테이너 이미지는 [공식 예제](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#components)의 nginx를 그대로 씁니다. 내 PC의 같은 Bash에서 아래 설정으로 Service와 StatefulSet을 만듭니다.

```bash
lab_kubectl create -f - <<'YAML'
apiVersion: v1
kind: Service
metadata:
  name: db-net
spec:
  clusterIP: None
  selector: {app: db}
  ports:
    - port: 80
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db-net
  replicas: 2
  podManagementPolicy: Parallel
  selector:
    matchLabels: {app: db}
  template:
    metadata:
      labels: {app: db}
    spec:
      containers:
        - name: nginx
          image: registry.k8s.io/nginx-slim:0.24
          volumeMounts:
            - name: data
              mountPath: /data
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: [ReadWriteOnce]
        storageClassName: ""
        resources:
          requests:
            storage: 1Gi
YAML
```

`storageClassName: ""`는 [클래스가 없는 PV만 찾으라는 뜻](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#dynamic)이라 기본 StorageClass가 볼륨을 새로 만들지 않고, PVC는 `Pending`으로 남습니다. `volumeMounts`의 `data`가 아래쪽 PVC 양식의 이름과 같습니다. 두 파드의 컨테이너 안에서 볼륨을 붙일 경로는 모두 `/data`입니다. 그런데 설정 어디에도 `data-db-1`은 없습니다.

`show_claim`은 파드 설정에서 이름이 `data`인 볼륨의 `claimName`을 읽습니다. 내 PC의 같은 Bash에서 [파드가 생길 때까지 기다린 뒤](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_wait/) 파드 이름과 PVC 이름을 나란히 출력합니다.

```bash
show_claim() {
  local field='{.spec.volumes[?(@.name=="data")].persistentVolumeClaim.claimName}'
  lab_kubectl get pod "$1" -o jsonpath="{.metadata.name} $field" && echo
}
for pod in db-0 db-1; do
  lab_kubectl wait --for=create "pod/$pod" && show_claim "$pod" || break
done
```

[kubectl의 JSONPath 형식](https://kubernetes.io/docs/reference/kubectl/jsonpath/)과 컨트롤러의 이름 규칙을 따른 출력 예시입니다.

```console
...
db-0 data-db-0
...
db-1 data-db-1
```

이제 `db-1`과 `data-db-1`의 UID를 따로 저장합니다. 내 PC의 같은 Bash에서 실습용 파드 `db-1`만 지우고 새 파드가 생기면 같은 명령으로 확인합니다.

```bash
get_uid() {
  lab_kubectl get "$1" -o jsonpath='{.metadata.uid}'
}
old_pod=$(get_uid pod/db-1) &&
old_pvc=$(get_uid pvc/data-db-1) &&
lab_kubectl delete pod db-1 &&
lab_kubectl wait --for=create pod/db-1 &&
show_claim db-1 &&
new_pod=$(get_uid pod/db-1) &&
new_pvc=$(get_uid pvc/data-db-1) && {
  [[ "$old_pod" != "$new_pod" ]] && echo '파드 UID가 바뀌었습니다.'
  [[ "$old_pvc" == "$new_pvc" ]] && echo 'PVC UID는 같습니다.'
}
```

[공식 실습의 파드 교체 과정](https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/#writing-to-stable-storage)을 따른 출력 예시입니다. 마지막 두 줄은 위 스크립트가 UID를 비교한 뒤 찍는 문구입니다.

```console
...
db-1 data-db-1
파드 UID가 바뀌었습니다.
PVC UID는 같습니다.
```

`db-1`만 새로 생겼고 `data-db-1`은 처음 만든 PVC입니다.

## 파드 수를 줄이면 무엇이 남을까

복제 수(`replicas`)를 2에서 1로 줄여도 `db-1`이 사라집니다. 이번에는 0번만 필요하니 1번을 다시 만들지 않습니다. 이때 PVC까지 지울지는 StatefulSet의 `spec.persistentVolumeClaimRetentionPolicy`에서 정합니다. 이 기능은 쿠버네티스 v1.32에서 안정화됐습니다.

| 파드가 사라진 이유 | 확인할 설정 | 기본값 `Retain`일 때 | 해당 값이 `Delete`일 때 |
| --- | --- | --- | --- |
| 복제 수를 유지하고 `db-1`만 교체 | 두 설정 모두 적용 안 함 | PVC 유지 | PVC 유지 |
| 복제 수를 2에서 1로 축소 | `whenScaled` | 둘 다 유지 | `db-1` 종료 후 `data-db-1`만 삭제 |
| 파드가 둘인 상태에서 StatefulSet 삭제 | `whenDeleted` | 둘 다 유지 | 파드 종료 후 양식으로 만든 PVC 둘 다 삭제 |

`whenScaled`가 기본값인 `Retain`이면 다시 두 개로 늘릴 때 새 `db-1`이 남겨 둔 `data-db-1`을 씁니다.

## 디스크까지 지워지는지 확인합니다

실습용 셸을 닫고 처음 주문 DB를 조회한 내 PC의 터미널로 돌아갑니다. 여기서는 `data-db-1`이 이미 PV와 짝을 이뤘습니다. 마지막 명령에는 바로 앞에서 나온 PV 이름을 넣습니다.

복제 수를 줄이기 전에 이 터미널에서 StatefulSet, PVC, PV 순으로 조회합니다. [공식 문서의 보존 정책 예제](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention)와 [PV 회수 정책](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reclaiming)을 따른 출력 예시입니다.

```console
$ kubectl get statefulset db -o yaml
...
spec:
  ...
  persistentVolumeClaimRetentionPolicy:
    whenDeleted: Retain
    whenScaled: Delete
  ...
$ kubectl get pvc data-db-1 -o jsonpath='{.spec.volumeName}{"\n"}'
pv-orders
$ kubectl get pv pv-orders -o jsonpath='{.spec.persistentVolumeReclaimPolicy}{"\n"}'
Delete
```

이 설정으로 StatefulSet을 바로 지우면 `whenDeleted: Retain`이라 PVC가 남습니다. 그런데 먼저 파드를 하나로 줄이면 **`whenScaled: Delete`**가 적용됩니다. `data-db-1`이 지워진 뒤 볼륨을 어떻게 처리할지는 `pv-orders`의 회수 정책에 달려 있습니다.

> [!WARNING]
> 위처럼 PV도 `Delete`이고 스토리지 드라이버가 삭제를 지원하면 실제 볼륨과 그 안의 주문도 지워집니다. 다시 두 개로 늘려도 새 PVC에 `data-db-1`이라는 이름이 붙을 뿐입니다. 막으려면 복제 수를 줄이기 전에 [PV 회수 정책을 `Retain`으로 바꿉니다](/posts/pv-reclaim/).

PV의 회수 정책이 `Retain`이면 볼륨에 주문이 남습니다. 그래도 기존 PVC가 지워지면 PV는 관리자가 회수할 때까지 `Released` 상태로 남습니다. 같은 이름의 새 PVC가 이 PV를 자동으로 이어받지는 못합니다.
