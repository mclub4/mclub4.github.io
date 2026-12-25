---
title: "emptyDir을 메모리로 바꿨더니 왜 OOMKilled가 날까"
description: "메모리 emptyDir에 파일을 쓰면 왜 OOMKilled가 뜨는지, 디스크 emptyDir에 로그를 쌓으면 언제 파드가 축출되는지 설명합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "medium: Memory로 설정하면 앱과 임시 파일이 메모리 한도를 나눠 씁니다. 한도에 이르러 메모리를 더 확보하지 못하면 컨테이너가 OOMKilled로 종료될 수 있습니다."
  - "v1.38에서는 노드의 할당 가능 메모리, 파드 메모리 한도, sizeLimit 중 가장 작은 값으로 tmpfs 크기를 정합니다. sizeLimit을 앱이 쓰고 남는 양보다 작게 잡으면 프로세스가 죽는 대신 쓰기가 실패합니다."
  - "디스크 emptyDir은 임시 저장 공간으로 셉니다. kubelet이 볼륨의 sizeLimit 초과나 파드의 ephemeral-storage 한도 초과를 감지하면 파드를 축출합니다."
tags: [emptyDir, tmpfs, sizeLimit, OOMKilled, ephemeral-storage]
needs: [qos-eviction, cgroup-memory]
next: [local-path-size]
sources:
  - { t: "쿠버네티스 문서, emptyDir 볼륨", u: "https://kubernetes.io/docs/reference/storage/volume-types/#emptydir" }
  - { t: "쿠버네티스 문서, 메모리 emptyDir을 쓸 때 주의할 점", u: "https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#memory-backed-emptydir" }
  - { t: "쿠버네티스 v1.38.0 소스, tmpfs 크기 정하기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/volume/emptydir/empty_dir.go#L128-L153" }
  - { t: "쿠버네티스 v1.38.0 소스, emptyDir과 임시 저장 공간 한도로 내보내기", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/eviction/eviction_manager.go#L519-L599" }
  - { t: "쿠버네티스 문서, Local ephemeral storage", u: "https://kubernetes.io/docs/concepts/storage/ephemeral-storage/" }
---

이미지 변환 앱이 중간 파일을 emptyDir에 씁니다. 디스크가 느려서 `medium: Memory`로 바꾸자 변환이 빨라졌습니다. 그런데 큰 이미지를 몇 장 처리하면 컨테이너가 다시 시작합니다. 앱이 쓰는 메모리는 그대로인데 종료 사유는 `OOMKilled`입니다.

## tmpfs 파일은 어느 컨테이너의 메모리로 셀까

**파일을 쓴 컨테이너의 메모리 사용량이 늘어납니다.** emptyDir은 파드를 노드에 배치할 때 생기는 빈 임시 볼륨입니다. `medium: Memory`를 지정하면 노드에서 파드를 관리하는 kubelet이 tmpfs를 마운트합니다. tmpfs는 파일을 메모리에 저장하는 파일 시스템입니다.

스왑을 끈 리눅스 노드에서 실습합니다. 할당 가능 메모리는 1Gi 이상입니다. 컨테이너 안의 `/sys/fs/cgroup`에 해당 컨테이너의 cgroup v2 통계가 보인다고 가정합니다.

내 PC에서 시험 클러스터와 네임스페이스를 확인합니다. `convert`라는 파드가 없으면 PC에 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

공식 문서의 예시를 아래처럼 바꿔 `convert.yaml`로 저장합니다. 앱 대신 `sleep`만 실행합니다.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: convert
spec:
  containers:
    - name: convert
      image: debian:bookworm-slim
      command: ["sleep", "infinity"]
      resources:
        requests:
          memory: 512Mi
        limits:
          memory: 1Gi
      volumeMounts:
        - name: scratch
          mountPath: /scratch
  volumes:
    - name: scratch
      emptyDir:
        medium: Memory
```

내 PC에서 `kubectl apply -f convert.yaml`로 파드를 만듭니다. 파드가 뜨면 PC에서 아래 명령을 실행합니다. kubelet v1.38.0의 계산식과 GNU `df -h` 형식을 따른 예시입니다.

```console
$ kubectl exec convert -- df -h /scratch
Filesystem      Size  Used Avail Use% Mounted on
tmpfs           1.0G     0  1.0G   0% /scratch
```

볼륨 크기 한도인 `sizeLimit`을 생략해도 `Size`는 1.0G입니다. 파드 메모리 한도인 1Gi와 같습니다.

내 PC에서 다음 명령으로 빈 `/scratch`에 600MiB 파일을 한 번만 씁니다. 이어서 [cgroup의 `memory.stat`](/posts/cgroup-memory/)을 봅니다. 커널 문서에 따르면 `shmem`에는 tmpfs 외에 다른 공유 메모리도 포함됩니다. 이 파일만 있다고 가정해 600 × 1,048,576바이트로 계산한 예시입니다.

```console
$ kubectl exec convert -- dd if=/dev/zero of=/scratch/a bs=1M count=600 status=none
$ kubectl exec convert -- grep '^shmem ' /sys/fs/cgroup/memory.stat
shmem 629145600
```

커널은 파일 내용을 메모리의 페이지 캐시에 둡니다. 디스크에 원본이 있으면 캐시를 비워도 다시 읽을 수 있습니다. tmpfs 파일은 디스크에 원본이 없고 스왑도 꺼져 있어 메모리에 남습니다.

## 앱과 임시 파일이 1Gi를 나눠 씁니다

앱이 400Mi를 쓴다고 가정합니다. 파일 600Mi를 합치면 1,000Mi입니다. `df`에 표시된 용량은 1.0G지만 메모리 한도 1,024Mi까지 24Mi밖에 남지 않습니다.

다음 이미지를 처리하며 앱이 메모리를 100Mi 더 쓰면 합계가 한도를 넘습니다. 커널은 메모리를 충분히 회수하지 못하면 이 cgroup의 프로세스를 종료할 수 있습니다. 이때 컨테이너가 종료되면 사유는 `OOMKilled`(메모리 부족)입니다.

```bars
title: 메모리 한도 1Gi 안에서 차지하는 양
rows:
  - { t: 앱, v: 400, label: 400Mi, tone: blue }
  - { t: tmpfs 파일, v: 600, label: 600Mi, tone: orange }
  - { t: 앱이 더 쓰려는 양, v: 100, label: 100Mi, tone: red }
foot: 셋을 더하면 1,100Mi로 한도 1,024Mi를 넘습니다. tmpfs 자체는 600Mi만 찼습니다.
```

같은 파드에서 컨테이너만 다시 시작하면 emptyDir의 파일은 남습니다. 메모리가 부족해도 쿠버네티스와 커널은 파일을 자동으로 지우지 않습니다. 앱이 지우기 전까지 그 메모리는 돌아오지 않습니다.

노드에 메모리가 부족하면 kubelet이 파드를 내보낼 수 있습니다. 이때 tmpfs 파일도 파드의 메모리 사용량에 들어갑니다. [축출 순서](/posts/qos-eviction/)를 정할 때는 요청량 초과 여부, 파드 우선순위, 초과량을 차례로 봅니다.

## kubelet은 tmpfs 크기를 어떻게 정할까

kubelet v1.38.0은 노드의 할당 가능 메모리, 파드 메모리 한도, `sizeLimit` 중 가장 작은 값을 씁니다.

파드 메모리 한도는 파드 자체나 모든 컨테이너에 한도를 지정해야 적용됩니다. 아래 표는 노드의 할당 가능 메모리가 1Gi보다 크다고 가정합니다.

| 설정 | tmpfs 크기 |
| --- | --- |
| `sizeLimit` 없음, 파드 메모리 한도 1Gi | 1Gi |
| `sizeLimit: 256Mi`, 파드 메모리 한도 1Gi | 256Mi |
| `sizeLimit: 2Gi`, 파드 메모리 한도 1Gi | 1Gi (`sizeLimit`이 더 클 때는 무시) |
| `sizeLimit`과 파드 메모리 한도 모두 없음 | 노드의 할당 가능 메모리 |

`SizeMemoryBackedVolumes`는 이 계산을 켜고 끄는 설정이었습니다. v1.22부터 기본으로 켜졌고 v1.32부터는 끌 수 없었습니다. v1.35에서 설정 항목도 사라졌습니다. 꺼져 있을 때는 리눅스 tmpfs 기본값인 물리 메모리의 절반이 상한이었습니다.

## 앱이 쓸 메모리를 남겨 두고 sizeLimit을 정합니다

앱이 400Mi를 쓰고 tmpfs가 512Mi까지 차면 1Gi 중 112Mi가 남습니다. 앱이 100Mi를 더 쓰면 여유는 12Mi뿐입니다.

`convert.yaml`에서 `emptyDir`만 이렇게 바꿉니다.

```yaml
      emptyDir:
        medium: Memory
        sizeLimit: 512Mi
```

파드를 지우면 emptyDir의 파일도 사라집니다. 내 PC에서 `convert`가 지워도 되는 실습 파드인지 확인합니다. `kubectl delete pod convert`로 지운 뒤 `kubectl apply -f convert.yaml`로 다시 만듭니다.

새 파드가 뜨면 내 PC에서 아래 명령을 한 번씩 실행합니다. `df` 값은 앞처럼 계산했습니다. 오류 한 줄은 리눅스의 공간 부족 오류(`ENOSPC`)와 GNU `dd` 소스를 따른 예시입니다.

```console
$ kubectl exec convert -- df -h /scratch
Filesystem      Size  Used Avail Use% Mounted on
tmpfs           512M     0  512M   0% /scratch
$ kubectl exec convert -- dd if=/dev/zero of=/scratch/a bs=1M count=600 status=none
dd: error writing '/scratch/a': No space left on device
```

이번에는 tmpfs가 먼저 차서 프로세스가 죽지 않고 파일 쓰기만 실패합니다. 일부만 쓴 파일을 닫고 지워도 512Mi 공간에 600MiB 파일은 들어가지 않습니다. 작업을 나누거나 공간을 더 확보해야 합니다.

실패한 `/scratch/a`도 약 512MiB를 차지한 채 메모리 한도를 나눠 씁니다. 내 PC에서 `kubectl exec convert -- rm /scratch/a`로 지웁니다.

앱과 파일이 평소에 900Mi 남짓을 쓴다면 메모리 요청량도 그에 맞춥니다. 스케줄러는 요청량을 보고 파드를 배치합니다. 요청량을 올려도 한도는 그대로입니다. 노드에 메모리가 부족하면 파드가 축출될 수도 있습니다.

## 디스크 emptyDir은 임시 저장 공간으로 셉니다

`medium`을 비워 두면 kubelet의 작업 폴더(기본값 `/var/lib/kubelet`)와 같은 저장 장치를 씁니다. 여기서는 kubelet이 노드 디스크의 임시 저장 공간(`ephemeral-storage`) 사용량을 잰다고 가정합니다. 컨테이너 로그와 파일 변경 내용을 담는 쓰기 계층도 합산합니다.

다음과 같은 `web` 파드가 있다고 해 봅니다. 앱이 emptyDir에 로그를 쓰고 다른 컨테이너가 읽어 전송합니다. 이미지 등 나머지 줄은 뺐습니다.

```yaml
spec:
  containers:
    - name: app
      volumeMounts:
        - {name: logs, mountPath: /var/log/app}
    - name: shipper
      volumeMounts:
        - {name: logs, mountPath: /var/log/app, readOnly: true}
  volumes:
    - name: logs
      emptyDir:
        sizeLimit: 500Mi
```

kubelet은 기본적으로 표준 출력과 표준 오류 로그를 10Mi 기준으로 돌려 씁니다. 컨테이너당 최대 5개를 보관합니다. 앱이 직접 쓴 파일에는 적용되지 않습니다.

이렇게 `logs` 볼륨에 `sizeLimit: 500Mi`를 지정해도 쓰기가 즉시 막히지는 않습니다. kubelet이 주기적으로 사용량을 재다가 한도 초과를 확인하면 파드를 축출합니다.

내 PC에서 파드 기록을 봅니다. kubelet과 kubectl v1.38.0 소스를 따른 예시입니다.

```console
$ kubectl describe pod web
...
Status:   Failed
Reason:   Evicted
Message:  Usage of EmptyDir volume "logs" exceeds the limit "500Mi".
...
```

`Message`에 볼륨 이름과 한도가 나옵니다. `sizeLimit`이 없어도 파드 전체 사용량이 컨테이너별 `ephemeral-storage` 한도의 합을 넘으면 kubelet이 파드를 축출합니다.

노드의 여유 공간(`nodefs.available`)이 축출 기준 아래로 떨어지고 kubelet이 공간을 확보하지 못하면 다른 팀의 파드도 축출될 수 있습니다.

> [!WARNING]
> kubelet이 폴더를 주기적으로 훑어 재는 방식이라면 지웠지만 아직 열려 있는 파일을 세지 못합니다. 이 파일은 계속 디스크 공간을 차지합니다. 로그는 표준 출력으로 보내거나 파일 교체 시 앱이 이전 파일을 닫는지 확인합니다.

실습이 끝나면 내 PC에서 `kubectl delete pod convert`와 `rm -r -- "$work"`로 파드와 작업 폴더를 지웁니다.
