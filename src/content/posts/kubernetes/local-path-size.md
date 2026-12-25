---
title: "PVC에 10Gi를 적었는데 왜 노드 디스크가 찼을까"
description: "local-path-provisioner가 PVC 요청량을 넘어도 쓰기를 허용하는 이유와 볼륨 하나가 노드 디스크를 채울 때 kubelet이 파드를 내보내는 과정을 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "기본 설정에서 local-path-provisioner v0.0.39는 PVC의 storage 값을 PV에 옮겨 적기만 합니다. 노드의 디렉터리를 볼륨으로 쓰므로 파일 시스템이 찰 때까지 데이터를 쓸 수 있습니다."
  - "볼륨과 /var/lib/kubelet이 같은 파일 시스템을 쓰면 남은 공간이 기본 기준인 10% 미만일 때 노드가 DiskPressure 상태가 됩니다. 이때 다른 파드도 축출될 수 있습니다."
  - "kubelet은 ephemeral-storage 한도를 확인하거나 파드 축출 순서를 정할 때 PVC 볼륨 사용량을 제외합니다. 볼륨별로 용량을 제한하려면 XFS 프로젝트 쿼터나 LVM 기반 CSI 드라이버를 씁니다."
tags: [local-path-provisioner, PVC, DiskPressure, ephemeral-storage, XFS 쿼터, 쿠버네티스]
needs: [pvc-binding]
next: [pv-reclaim, emptydir-memory, qos-eviction]
sources:
  - { t: "local-path-provisioner v0.0.39 README, 크기 제한을 지원하지 않음", u: "https://github.com/rancher/local-path-provisioner/blob/v0.0.39/README.md" }
  - { t: "local-path-provisioner v0.0.39 소스, PV의 경로와 용량을 정하는 부분", u: "https://github.com/rancher/local-path-provisioner/blob/v0.0.39/provisioner.go#L567-L578" }
  - { t: "쿠버네티스 공식 문서, 노드 압박 축출의 기준값과 순서", u: "https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/" }
  - { t: "쿠버네티스 공식 문서, 로컬 임시 저장 공간이 세는 대상", u: "https://kubernetes.io/docs/concepts/storage/ephemeral-storage/" }
  - { t: "쿠버네티스 v1.38.0 소스, 축출 순서를 정할 때 세는 볼륨", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/eviction/helpers.go#L535-L544" }
---

로그 DB용 PVC에 `local-path` 스토리지 클래스와 `storage: 10Gi`를 지정했습니다. 몇 주 뒤 DB가 돌던 노드 `web-01`의 디스크가 가득 찼습니다. 같은 노드의 다른 파드들은 `Evicted` 상태로 종료됐지만 PVC 용량은 여전히 `10Gi`입니다.

## 요청한 용량의 두 배를 써 봅니다

[local-path-provisioner](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/README.md)는 노드의 디렉터리를 PV로 내주는 프로비저너입니다. 프로비저너는 [PVC의 요청](/posts/pvc-binding/)에 맞춰 볼륨을 만들고 PV로 등록하는 프로그램입니다.

시험 클러스터에 v0.0.39를 README대로 설치했다고 해 봅니다. 요청은 128Mi로 잡고 그 두 배인 256MiB를 써 봅니다. 프로젝트의 [PVC 예제](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/examples/pvc/pvc.yaml)와 [파드 예제](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/examples/pod/pod.yaml)에서 이름과 이미지(GNU `dd`가 있는 Debian)를 바꿨습니다.

내 PC에서 빈 작업 폴더를 만들고 그 안에 `logs.yaml`을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > logs.yaml <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: logs
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: local-path
  resources:
    requests:
      storage: 128Mi
---
apiVersion: v1
kind: Pod
metadata:
  name: volume-test
spec:
  containers:
    - name: volume-test
      image: debian:13
      command: ["sleep", "infinity"]
      volumeMounts:
        - name: volv
          mountPath: /data
  volumes:
    - name: volv
      persistentVolumeClaim:
        claimName: logs
EOF
```

같은 폴더에서 `kubectl apply -f logs.yaml`을 실행합니다. 파드가 `Running`이 되면 PV 용량과 경로를 봅니다. [프로비저너 소스](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/provisioner.go#L417-L418)를 참고한 예시이고 PV 이름은 README의 것입니다.

```console
$ pv=$(kubectl get pvc logs -o jsonpath='{.spec.volumeName}')
$ kubectl get pv "$pv" \
    -o jsonpath='{.spec.capacity.storage}{"\n"}{.spec.hostPath.path}{"\n"}'
128Mi
/opt/local-path-provisioner/pvc-bc3117d9-c6d3-11e8-b36d-7a42907dda78_default_logs
```

PV 용량은 PVC 요청량과 같습니다. 볼륨은 `hostPath`, 곧 노드의 `/opt/local-path-provisioner` 아래 `PV 이름_네임스페이스_PVC 이름` 디렉터리입니다.

내 PC에서 `kubectl exec`로 파드 안의 `/data/fill`에 256MiB를 씁니다. [POSIX 형식](https://pubs.opengroup.org/onlinepubs/9799919799/utilities/dd.html)에 맞춘 `dd` 출력 예시에서 앞 두 줄만 남겼습니다.

```console
$ kubectl exec volume-test -- dd if=/dev/zero of=/data/fill bs=1048576 count=256
256+0 records in
256+0 records out
...
$ kubectl exec volume-test -- wc -c /data/fill
268435456 /data/fill
```

파일 크기 268,435,456바이트는 요청한 128Mi(134,217,728바이트)의 두 배입니다. README도 단점으로 볼륨 크기 제한을 지원하지 않는다고 적었습니다.

## 그 디렉터리는 노드 디스크를 나눠 씁니다

PV의 128Mi는 API 객체에 적힌 값일 뿐이고 커널은 이 값을 모르므로 파일 시스템에 남은 공간만큼 쓸 수 있습니다.

노드 `web-01`에서 두 경로의 파일 시스템을 봅니다. 루트 파일 시스템만 쓴다면 둘 다 `/`입니다.

```console
$ df --output=target /opt/local-path-provisioner /var/lib/kubelet
Mounted on
/
/
```

kubelet은 `/var/lib/kubelet`이 있는 파일 시스템을 `nodefs`라고 부릅니다. 여기서는 컨테이너 이미지, 쓰기 계층, `/var/log/pods`의 로그, 디스크 emptyDir, 다른 `local-path` 볼륨이 이 공간을 함께 씁니다. 한 볼륨이 다 쓰면 다른 파드도 로그나 이미지를 쓰지 못합니다.

## kubelet은 다른 파드부터 내보낼 수 있습니다

[노드 압박 축출 문서](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/)에 따르면 리눅스 노드의 기본 하드 축출 기준 중 하나는 `nodefs.available<10%`입니다. 100GiB 디스크라면 남은 공간이 10GiB 미만일 때입니다.

```flow
title: 볼륨 하나가 nodefs를 채울 때
desc: local-path 디렉터리와 /var/lib/kubelet이 같은 파일 시스템이고 축출 기준이 기본값인 경우입니다.
steps:
  - t: PV에 계속 쓰기
    d: PVC에 적은 크기를 넘어도 막지 않습니다
    tone: orange
  - t: 기준 아래로
    d: "남은 공간이 10% 미만"
    tone: red
  - t: DiskPressure
    d: 노드에 disk-pressure taint가 붙습니다
    tone: red
  - t: 노드 자원 회수
    d: 끝난 컨테이너와 안 쓰는 이미지를 지웁니다
  - t: 파드 축출
    d: 디스크 사용량을 셀 때 PVC 볼륨은 빠집니다
    tone: red
```

`DiskPressure`가 되면 노드에 파드 배치를 제한하는 표시인 `node.kubernetes.io/disk-pressure` taint가 붙고, 이를 허용한 새 파드만 배치됩니다.

회수로 모자라면 kubelet이 내보낼 파드를 고릅니다. 디스크 사용량이 요청량을 넘었는지, 파드 우선순위, 초과 사용량을 차례로 봅니다. 이미지용 파일 시스템이 따로 없으면 로컬 볼륨, 로그, 쓰기 계층의 사용량을 합산합니다.

kubelet v1.38.0이 넣는 로컬 볼륨은 디스크 기반 `emptyDir`, `configMap`, 파드에 직접 적은 `hostPath`입니다. `hostPath`는 [사용량을 재지 않아](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/server/stats/volume_stat_calculator.go#L193-L198) 0으로 셉니다.

PVC로 연결한 볼륨은 PV가 `hostPath`여도 [계산 대상에서 빠집니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/util/util.go#L513-L517). 그래서 디스크를 채운 DB 파드보다 로그를 많이 쓴 다른 파드가 먼저 축출될 수 있고, DB 파드를 내보내도 PVC의 파일은 남습니다.

[로컬 임시 저장 공간](https://kubernetes.io/docs/concepts/storage/ephemeral-storage/)(`ephemeral-storage`) 한도도 PV에는 적용되지 않습니다. 이 한도는 디스크 `emptyDir`, 노드 수준 로그, 쓰기 계층만 셉니다.

## 노드에서 볼륨별 사용량을 봅니다

kubelet의 `hostPath` 플러그인은 [사용량을 재지 않으므로](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/hostpath/host_path.go#L209-L215) `kubelet_volume_stats_used_bytes` 같은 지표로는 알아챌 수 없습니다.

내 PC에서 노드의 `DiskPressure`를 확인합니다. 노드 상태 값의 형식을 따른 예시이며, 압박이 없으면 `False`입니다.

```console
$ kubectl get node web-01 \
    -o jsonpath='{.status.conditions[?(@.type=="DiskPressure")].status}{"\n"}'
True
```

노드 `web-01`에서 `df`로 남은 공간을, `du`로 가장 큰 볼륨 디렉터리를 찾습니다.

```bash
df -h /var/lib/kubelet
sudo du -sh /opt/local-path-provisioner/*
```

> [!WARNING]
> 노드에서 볼륨 디렉터리의 파일을 직접 지우면 DB가 쓰던 데이터가 사라집니다. 앱에서 오래된 데이터를 지우거나 다른 곳으로 옮긴 뒤 PVC를 정리합니다. 회수 정책이 `Delete`라면 PVC를 지울 때 [디렉터리도 함께 지워집니다](/posts/pv-reclaim/).

## 볼륨마다 용량을 제한합니다

`local-path`를 계속 쓴다면 [XFS 쿼터 예제](https://github.com/rancher/local-path-provisioner/tree/v0.0.39/examples/quota)를 씁니다. XFS 프로젝트 쿼터는 디렉터리별로 디스크 블록 수를 제한합니다. 예제의 `setup` 스크립트가 PVC 요청량을 하드 한도로 겁니다.

```bash
xfs_quota -x -c "limit -p bhard=${VOL_SIZE_BYTES} ${pvcName}" ${xfsPath}
```

먼저 노드마다 볼륨을 둘 경로(이 글은 `/mnt/disk`)를 `prjquota` 옵션으로 마운트한 XFS로 준비합니다.

> [!WARNING]
> XFS로 포맷하면 그 장치의 데이터가 모두 지워집니다. 빈 새 디스크나 시험용 VM에서만 하고, `lsblk`로 대상 장치를 먼저 확인합니다.

노드 `web-01`에서 마운트 옵션을 확인합니다. 쿼터를 강제하면 커널이 [`prjquota`를 표시합니다](https://github.com/torvalds/linux/blob/v6.12/fs/xfs/xfs_super.c#L219-L222). 출력 예시입니다.

```console
$ findmnt -no FSTYPE,OPTIONS /mnt/disk
xfs    rw,relatime,...,prjquota
```

이제 내 PC에서 프로비저너 설정을 바꿉니다. 먼저 지금 ConfigMap을 작업 폴더에 둡니다.

```bash
kubectl -n local-path-storage get cm local-path-config -o yaml \
  > local-path-config.before.yaml
```

예제의 Dockerfile로 `xfsprogs`가 든 helper 이미지를 만들어 올리고 `helperPod.yaml`의 이미지 이름을 바꿉니다. 예제의 kustomization이 `helperPod.yaml`, `setup`, `teardown`을 `local-path-config`에 합칩니다. 같은 ConfigMap의 `config.json`에서 `nodePathMap` 경로를 `/mnt/disk`로 바꿉니다. helper 파드가 특권 모드이므로 프로비저너에 `ALLOW_UNSAFE_HELPER_POD_TEMPLATE=true`도 줍니다. 이때 프로비저너가 다시 떠서 새 설정을 읽습니다.

```bash
kubectl -n local-path-storage set env deploy/local-path-provisioner \
  ALLOW_UNSAFE_HELPER_POD_TEMPLATE=true
```

이 `helperPod.yaml`은 파일 하나를 가리키는 `hostPath`에 `subPath`를 써서 helper 파드가 뜨지 않는다는 [보고](https://github.com/rancher/local-path-provisioner/issues/288)가 있어 시험 환경에서 먼저 봅니다. 되돌릴 때는 저장한 파일의 `resourceVersion` 줄을 지우고 `kubectl replace -f local-path-config.before.yaml`을 실행합니다. 변수는 같은 `set env`에 `ALLOW_UNSAFE_HELPER_POD_TEMPLATE-`를 주어 지웁니다.

쿼터는 볼륨을 만들 때 걸리므로 기존 PVC에는 걸리지 않습니다. 작업 폴더에서 `kubectl delete -f logs.yaml`로 시험용 PVC와 파드를 지우고, 같은 파일로 다시 만듭니다.

내 PC에서 같은 `dd` 명령을 실행합니다. 쓰기 요청이 프로젝트 쿼터를 넘으면 XFS는 [EDQUOT 대신 ENOSPC를 반환합니다](https://github.com/torvalds/linux/blob/v6.12/fs/xfs/xfs_trans_dquot.c#L868-L872). GNU `dd`의 [오류 형식](https://github.com/coreutils/coreutils/blob/v9.13/src/dd.c#L2290)에 맞춘 출력 예시입니다.

```console
$ kubectl exec volume-test -- dd if=/dev/zero of=/data/fill bs=1048576 count=256
dd: error writing '/data/fill': No space left on device
...
```

이번에는 한도인 128Mi 근처에서 쓰기가 멈춥니다. 실습을 마치면 작업 폴더에서 `kubectl delete -f logs.yaml`을 실행합니다. 회수 정책이 `Delete`라서 노드의 볼륨 디렉터리도 지워집니다.

새 스토리지로는 LVM 기반 CSI 드라이버(쿠버네티스와 스토리지를 잇는 플러그인)도 있습니다. [TopoLVM](https://github.com/topolvm/topolvm/blob/v0.43.0/docs/design.md)은 PVC마다 요청한 용량에 맞춰 LVM 논리 볼륨을 만듭니다. 기본값인 thick 볼륨은 크기가 고정돼 있어 다 차면 그 볼륨에 쓰는 작업만 실패합니다. v0.43.0 README에 나온 지원 버전은 쿠버네티스 1.34~1.36이고 1.38은 목록에 없습니다.
