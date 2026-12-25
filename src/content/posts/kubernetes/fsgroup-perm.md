---
title: "PVC를 붙였더니 root가 아닌 앱이 파일을 못 쓴다"
description: "root 권한 없이 실행한 앱이 새 볼륨에 파일을 쓰지 못할 때 fsGroup으로 해결하는 방법과 kubelet이 권한을 바꾸지 않는 경우를 살펴봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "fsGroup을 지정하면 앱이 해당 그룹에 속합니다. 쓰기 가능한 볼륨의 권한을 kubelet이 관리한다면 파일의 그룹도 바꾸고 그룹에 쓰기 권한을 줍니다."
  - "fsGroupChangePolicy를 OnRootMismatch로 설정하면 맨 위 폴더의 그룹과 권한이 맞을 때 하위 파일을 건너뜁니다. 파일이 많으면 파드 시작 시간을 줄일 수 있습니다."
  - "내장 NFS 볼륨이나 fsGroupPolicy가 None인 CSI 볼륨에서는 kubelet이 파일의 그룹을 바꾸지 않습니다. NFS 서버에서 폴더의 그룹을 맞추고 그룹에 쓰기·실행 권한을 준 뒤 파드에 그 그룹을 추가합니다."
tags: [쿠버네티스, fsGroup, securityContext, PVC, 파일 권한, NFS]
needs: [permissions, pvc-binding]
next: [init-order, pv-reclaim]
sources:
  - { t: "쿠버네티스 공식 문서, 파드의 securityContext와 fsGroupChangePolicy", u: "https://kubernetes.io/docs/tasks/configure-pod-container/security-context/" }
  - { t: "쿠버네티스 v1.38.0 소스, kubelet이 볼륨의 그룹과 권한을 바꾸는 코드", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/volume_linux.go#L148-L230" }
  - { t: "쿠버네티스 v1.38.0 API, CSI 드라이버의 fsGroupPolicy", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/staging/src/k8s.io/api/storage/v1/types.go#L517-L547" }
  - { t: "Linux 매뉴얼: exports(5)의 root_squash", u: "https://man7.org/linux/man-pages/man5/exports.5.html" }
  - { t: "쿠버네티스 공식 문서, Pod Security Standards의 restricted 정책", u: "https://kubernetes.io/docs/concepts/security/pod-security-standards/" }
---

보안 점검에서 컨테이너를 root로 실행하지 말라는 지적이 나왔습니다. 앱을 UID 1000으로 실행하도록 설정하고 데이터 폴더에 PVC를 붙였습니다. 파드는 떴지만 앱은 첫 파일을 만들다가 `Permission denied` 오류로 멈춥니다.

## /data에 파일을 만들 수 없는 이유

리눅스에서 [파일 권한](/posts/permissions/)은 소유자, 그룹, 나머지 사용자에 따라 다릅니다.

시험용 클러스터의 `practice` 네임스페이스에서 실습합니다. PVC `app-data`는 빈 PV와 [바인딩](/posts/pvc-binding/)된 상태(`Bound`)라고 가정합니다.

CSI는 쿠버네티스와 스토리지 드라이버가 통신하는 규격입니다. 블록 장치를 ext4로 포맷한 CSI 볼륨을 씁니다. 볼륨 모드는 `Filesystem`, 접근 모드는 `ReadWriteOnce`입니다.

`runAsUser`는 컨테이너 프로세스의 사용자 ID(UID)를, `runAsGroup`은 기본 그룹 ID(GID)를 정합니다. 두 값은 [공식 예제](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-the-security-context-for-a-pod)와 같습니다. 내 PC의 Bash에서 파드를 만듭니다.

```bash
kubectl -n practice create -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: perm-demo
spec:
  securityContext:
    runAsUser: 1000
    runAsGroup: 3000
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: app-data
  containers:
    - name: app
      image: debian:trixie-slim
      command: ["sleep", "infinity"]
      volumeMounts:
        - name: data
          mountPath: /data
YAML
```

`/data`의 소유자와 권한은 드라이버와 포맷 방식에 따라 다릅니다. 여기서는 소유자가 root이고 권한은 755라고 가정합니다.

파드가 `Running` 상태가 되면 내 PC에서 확인합니다. 출력은 GNU coreutils와 kubectl v1.38.0 소스에 맞춘 예시입니다.

```console
$ kubectl -n practice exec perm-demo -- id
uid=1000 gid=3000 groups=3000
$ kubectl -n practice exec perm-demo -- stat -c '%u:%g %a' /data
0:0 755
$ kubectl -n practice exec perm-demo -- touch /data/probe
touch: cannot touch '/data/probe': Permission denied
command terminated with exit code 1
```

`stat`의 `0:0`은 UID와 GID가 모두 0이라는 뜻입니다. `id`를 보면 앱의 UID는 1000이고 그룹은 3000뿐입니다. 앱은 나머지 사용자에 해당하므로 755의 마지막 숫자 5(`r-x`)가 적용됩니다. 쓰기 권한(`w`)이 없어 `touch`가 실패합니다.

## fsGroup으로 앱과 볼륨의 그룹을 맞춥니다

실행 중인 파드에는 `fsGroup`을 추가할 수 없습니다. 내 PC에서 실습용 파드를 먼저 지웁니다. 아래는 kubectl 1.34부터 쓰는 삭제 메시지 형식입니다.

```console
$ kubectl -n practice delete pod perm-demo
pod "perm-demo" deleted from practice namespace
```

처음 쓴 YAML의 `securityContext`에 `fsGroup: 2000`을 추가합니다. 내 PC에서 수정한 Bash 코드를 다시 실행합니다.

```yaml
  securityContext:
    runAsUser: 1000
    runAsGroup: 3000
    fsGroup: 2000
```

kubelet은 노드에서 파드를 실행합니다. 여기서는 kubelet이 [볼륨을 붙일 때](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/volume_linux.go#L148-L181) 파일과 폴더의 그룹을 2000으로 바꿉니다. 맨 위 폴더는 마지막에 처리합니다. 소유자 UID는 그대로 둡니다. 이 동작은 드라이버 설정에 따라 다릅니다. 그룹이 바뀌지 않으면 아래 'kubelet이 그룹을 바꾸지 않는 경우'를 먼저 봅니다.

기존 권한에 소유자와 그룹의 읽기·쓰기 권한(0660)을 더합니다. 폴더에는 실행 권한(0110)과 setgid도 더합니다. 심볼릭 링크의 권한은 바꾸지 않습니다.

setgid를 켜면 새 파일이 폴더의 그룹을 물려받습니다. `/data`의 권한은 755에서 2775로 바뀝니다.

```bits
title: fsGroup을 적용한 뒤 /data의 권한 2775
rows:
  - cells: [0, 1, 0, r, w, x, r, w, x, r, "-", x]
    groups:
      - { n: 3, t: 특수 2 setgid, tone: orange }
      - { n: 3, t: 소유자 7, tone: blue }
      - { n: 3, t: 그룹 7, tone: green }
      - { n: 3, t: 나머지 5 }
```

kubelet은 앱에 보조 그룹 2000도 추가합니다. 내 PC에서 다시 확인합니다. 앞과 같은 형식의 예시입니다.

```console
$ kubectl -n practice exec perm-demo -- id
uid=1000 gid=3000 groups=3000,2000
$ kubectl -n practice exec perm-demo -- stat -c '%u:%g %a' /data
0:2000 2775
$ kubectl -n practice exec perm-demo -- touch /data/probe
$ kubectl -n practice exec perm-demo -- stat -c '%u:%g %a' /data/probe
1000:2000 644
```

기본 그룹은 여전히 3000이지만 `groups`에 2000이 추가됐습니다. 그룹 2000에는 쓰기(`w`)와 실행(`x`) 권한이 있어 `/data`에 파일을 만들 수 있습니다. 새 파일의 GID도 setgid 덕분에 2000입니다.

`umask`는 새 파일에서 뺄 권한을 정합니다. 마지막 줄의 644는 `umask`가 022이고 `/data`에 기본 접근 제어 목록(ACL)이 없을 때의 값입니다.

## OnRootMismatch로 순회를 줄입니다

`fsGroupChangePolicy`의 기본값은 `Always`입니다. kubelet은 파드가 시작해 볼륨을 마운트할 때마다 모든 파일의 그룹과 권한을 다시 설정합니다. 파일이 수백만 개면 파드가 늦게 뜰 수 있습니다. 작업이 30초를 넘기면 파드에 `VolumePermissionChangeInProgress` 경고 이벤트를 남깁니다.

`OnRootMismatch`를 지정하면 kubelet이 [맨 위 폴더부터 확인합니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/volume_linux.go#L183-L230). 이 예시에서는 세 조건이 모두 맞으면 하위 파일을 건너뜁니다.

- 폴더의 GID가 `fsGroup`과 같습니다.
- 소유자와 그룹 모두에게 읽기·쓰기·실행 권한이 있습니다.
- setgid가 켜져 있습니다.

```yaml
  securityContext:
    runAsUser: 1000
    runAsGroup: 3000
    fsGroup: 2000
    fsGroupChangePolicy: OnRootMismatch
```

> [!WARNING]
> 맨 위 폴더가 조건에 맞으면 하위 파일의 그룹이 달라도 그대로 둡니다. 백업에서 복원한 파일의 GID가 다르면 한 번은 `fsGroupChangePolicy`를 빼고 파드를 다시 만듭니다.

## kubelet이 그룹을 바꾸지 않는 경우

쿠버네티스 v1.38.0의 내장(in-tree) NFS 플러그인은 [볼륨 권한을 관리하지 않습니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/nfs/nfs.go#L213-L219).

CSI 볼륨은 드라이버에 따라 다릅니다. `VOLUME_MOUNT_GROUP`을 지원하면 드라이버가 직접 `fsGroup`에 맞춰 마운트합니다. 이때 `fsGroupChangePolicy`는 효과가 없습니다.

그렇지 않으면 kubelet은 `CSIDriver`의 `spec.fsGroupPolicy`를 따릅니다. 표는 `fsGroup`을 지정하고 쓰기 가능한 파일 시스템 볼륨을 붙일 때의 기준입니다.

| `fsGroupPolicy` | kubelet이 그룹과 권한을 바꾸는 조건 |
| --- | --- |
| `ReadWriteOnceWithFSType` (기본값) | `fsType`이 있고 PV의 접근 모드 목록에 `ReadWriteOnce`나 `ReadWriteOncePod`가 있을 때 |
| `File` | 파일 시스템 종류와 접근 모드에 상관없이 변경 |
| `None` | 변경하지 않음 |

기본 정책에서는 접근 모드가 `ReadWriteMany`뿐인 PV의 그룹을 바꾸지 않습니다. 드라이버 이름은 PV의 `spec.csi.driver`에 있습니다. 내 PC에서 `kubectl get csidriver <이름> -o yaml`로 `spec.fsGroupPolicy`를 확인합니다.

파일의 그룹을 그대로 둬도 앱은 `fsGroup`으로 지정한 그룹에 속합니다. NFS라면 서버에서 쓰기를 허용한 공유 폴더의 GID를 2000으로 정합니다. 그룹에 쓰기·실행 권한을 주고 setgid를 켭니다. 파드에는 `fsGroup: 2000`이나 `supplementalGroups: [2000]`을 지정합니다.

## init 컨테이너에서 chown을 쓸 때의 제약

앱보다 먼저 뜨는 [init 컨테이너](/posts/init-order/)에서 `chown -R 1000:3000 /data`를 실행할 수도 있습니다. 세 가지 제약이 있습니다.

첫째, 파일 소유자를 바꾸려면 `CAP_CHOWN` 권한이 필요합니다. [restricted 정책](https://kubernetes.io/docs/concepts/security/pod-security-standards/)에 따라 init 컨테이너도 리눅스 특수 권한(capability)을 모두 버려야 합니다. 다시 추가할 수 있는 권한은 `NET_BIND_SERVICE`뿐입니다. 별도 사용자 네임스페이스를 쓰지 않으면 `runAsUser: 0`도 금지합니다. 이 정책을 `enforce` 모드로 적용하면 쿠버네티스가 `CAP_CHOWN`을 요청한 파드를 거부합니다. baseline 정책은 `CHOWN` 추가를 허용하지만 restricted 정책은 허용하지 않습니다.

둘째, 리눅스 NFS 서버는 기본 설정인 `root_squash`에 따라 UID 0과 GID 0을 익명 UID와 GID로 바꿉니다. [exports(5)](https://man7.org/linux/man-pages/man5/exports.5.html)에 따르면 기본값은 둘 다 65534입니다. 그래서 컨테이너 안의 root도 NFS 파일 소유자를 바꿀 수 없습니다.

셋째, init 컨테이너가 실행될 때마다 `Always`처럼 하위 파일을 모두 확인합니다. 파일이 많으면 오래 걸릴 수 있습니다. `OnRootMismatch`처럼 작업을 건너뛰려면 조건을 직접 구현해야 합니다.

실습을 마치면 내 PC에서 `kubectl -n practice delete pod perm-demo`로 파드를 지웁니다. PVC `app-data`에는 `/data/probe`와 바뀐 그룹이 남으니, 실습용으로 만든 PVC라면 함께 지웁니다.
