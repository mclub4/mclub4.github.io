---
title: "etcd 스냅샷으로 되돌렸는데 왜 컨트롤러가 엉뚱하게 움직일까"
description: "kubeadm 클러스터를 어제 받은 etcd 스냅샷으로 복원할 때 revision을 앞으로 밀어 컨트롤러가 옛 캐시를 버리게 하는 순서를 봅니다."
category: kubernetes
level: 2
date: 2026-12-28
checked: 2026-12-28
tldr:
  - "스냅샷으로 복원하면 etcd의 revision이 스냅샷 시점으로 돌아갑니다. 컨트롤러의 informer는 이미 본 번호와 겹치는 새 변경을 놓치거나 사라진 객체를 캐시에 남길 수 있습니다."
  - "etcd 3.7의 `etcdutl snapshot restore`에 `--bump-revision`과 `--mark-compacted`를 함께 주면 revision이 앞으로 가고, 옛 번호로 이어 보던 watch는 410 Gone을 받아 목록을 새로 받습니다."
  - "kubeadm에서는 API 서버부터 멈추고, 원래 데이터 폴더는 이름만 바꿔 남긴 채 멤버마다 같은 스냅샷으로 복원합니다."
tags: [etcd, 스냅샷 복원, etcdutl, revision, informer, kubeadm]
needs: [etcd-quorum, etcd-watch]
next: [kubeadm-certs, dr-tiers]
sources:
  - { t: "etcd 3.7, 재해 복구와 revision bump", u: "https://etcd.io/docs/v3.7/op-guide/recovery/" }
  - { t: "쿠버네티스 문서, etcd 클러스터 복원 순서", u: "https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/#restoring-an-etcd-cluster" }
  - { t: "etcdutl v3.7.5 소스, restore 옵션과 함께 써야 하는 조건", u: "https://github.com/etcd-io/etcd/blob/v3.7.5/etcdutl/etcdutl/snapshot_command.go#L70-L136" }
  - { t: "etcdutl v3.7.5 소스, 복원과 revision 올리기", u: "https://github.com/etcd-io/etcd/blob/v3.7.5/etcdutl/snapshot/v3_snapshot.go#L257-L420" }
  - { t: "kubeadm v1.38.0 소스, etcd 정적 파드의 인자", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/phases/etcd/local.go#L242-L284" }
---

오후에 실수로 네임스페이스 `shop`을 지웠습니다. 컨트롤 플레인이 한 대인 kubeadm 클러스터를 어제 받은 etcd 스냅샷으로 복원하자 `shop`이 돌아왔습니다. 그런데 컨트롤러가 오늘 아침에 만든 Deployment를 아직 있는 것처럼 다루거나, 방금 고친 설정을 알아채지 못할 수 있습니다. etcd 공식 문서가 경고하는 증상입니다.

원인은 revision 되감기입니다. 이 글을 따라가면 복원 뒤 revision이 앞으로 갔는지와 API 서버가 준비됐는지 확인할 수 있습니다.

> [!WARNING]
> 스냅샷 복원은 네임스페이스 하나가 아니라 클러스터 전체를 스냅샷 시점으로 돌립니다. 그 뒤에 한 배포, 대수 변경, Secret 교체도 모두 사라집니다.

## 복원하면 revision이 뒤로 갑니다

etcd는 쓰기가 한 번 일어날 때마다 revision을 1씩 올립니다([etcd MVCC 글](/posts/etcd-mvcc/)). 쿠버네티스 객체의 `resourceVersion`이 이 값이고, informer는 마지막으로 본 값 이후의 변경을 watch로 이어 받습니다([watch 글](/posts/etcd-watch/)). informer는 컨트롤러가 객체 목록을 메모리에 두고 변경을 반영하는 부분입니다.

[etcd 쿼럼 글](/posts/etcd-quorum/)처럼 받아 둔 스냅샷을 컨트롤 플레인 노드 `cp-01`에 복사하고 경로를 셸 변수 `snap`에 넣습니다. `cp-01`에서 스냅샷의 revision을 봅니다. etcd 공식 문서에 나온 출력입니다.

```console
$ sudo etcdutl snapshot status "${snap:?}" -w table
+---------+----------+------------+------------+
|  HASH   | REVISION | TOTAL KEYS | TOTAL SIZE |
+---------+----------+------------+------------+
| 7ef846e |   485261 |      11642 |      94 MB |
+---------+----------+------------+------------+
```

스냅샷을 받은 뒤 쓰기가 5,000번 더 있었다면 지금 revision은 490261입니다. 컨트롤러가 마지막으로 본 값도 그 근처입니다. 그냥 복원하면 다음 쓰기는 485262번이 됩니다.

```compare
title: 복원 뒤 첫 쓰기가 받는 번호
panels:
  - t: 그냥 복원
    tone: red
    steps:
      - 스냅샷 485261 | 어제 받은 시점
      - 복원 뒤 쓰기 485262 | 이미 본 490261보다 작음
      - informer 재연결 | 이미 본 번호와 겹침
  - t: "--bump-revision 1000000000"
    tone: green
    steps:
      - 복원 뒤 1000485261 | 이미 본 번호보다 큼
      - 그 아래는 compact됨 | 옛 번호의 watch는 끊김
      - 410 Gone | 목록을 새로 받음
```

왼쪽에서는 485262부터 490261까지의 번호가 다른 변경에 다시 쓰여 컨트롤러가 새 변경을 놓칠 수 있습니다.

## revision을 10억 올리고 compact로 표시합니다

`--bump-revision`은 스냅샷의 revision에 더할 값입니다. etcd 문서는 초당 쓰기가 1,500번보다 적다면 1,000,000,000으로 일주일 된 스냅샷까지 덮을 수 있다고 합니다. 1,500 × 604,800초(7일)는 907,200,000이라 10억보다 작습니다.

`--mark-compacted`는 올린 번호까지를 compaction이 끝난 것으로 표시합니다. 옛 번호로 watch를 열면 API 서버가 `410 Gone`으로 거절합니다. informer는 지금 상태로 목록을 새로 받습니다. etcdutl v3.7.5는 두 옵션 중 하나만 주면 복원을 시작하지 않습니다.

이번 예에서 복원 뒤 revision은 485,261 + 1,000,000,000 = 1,000,485,261입니다.

## kubeadm 한 대짜리 클러스터를 복원합니다

kubeadm v1.38.0이 [기본으로 쓰는 etcd](https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/constants/constants.go#L329-L330)는 3.7.3입니다. `cp-01`에 etcd 릴리스 묶음에 든 3.7 판 `etcdutl`과 `etcdctl`을 설치해 둡니다. patch 판은 달라도 복원할 수 있습니다.

```flow
title: 복원 순서
steps:
  - API 서버 멈춤 | 컨트롤러와 스케줄러도 함께
  - etcd 멈춤 | 정적 파드 매니페스트를 옮김
  - 데이터 폴더 옮김 | 지우지 않고 남김
  - 스냅샷 복원 | revision을 앞으로 밂
  - t: etcd 시작
    d: revision 확인 후 되돌릴지 결정
    tone: orange
  - t: API 서버 시작
    d: kubelet도 다시 시작
    tone: green
```

`cp-01`에서 매니페스트에 적힌 etcd 인자를 봅니다. kubeadm v1.38.0 소스가 만드는 인자 형식을 따른 예시이고, 주소는 문서용 대역입니다.

```console
$ sudo grep -E -- '--(data-dir|initial-advertise-peer-urls|initial-cluster|name)=' \
    /etc/kubernetes/manifests/etcd.yaml
    - --data-dir=/var/lib/etcd
    - --initial-advertise-peer-urls=https://192.0.2.10:2380
    - --initial-cluster=cp-01=https://192.0.2.10:2380
    - --name=cp-01
```

같은 셸에서 revision과 멤버 ID를 보는 함수를 만듭니다. 인증서 경로는 쿠버네티스 문서의 예를 따랐습니다.

```bash
etcd_status() {
  sudo etcdctl --endpoints=https://127.0.0.1:2379 \
    --cacert=/etc/kubernetes/pki/etcd/ca.crt \
    --cert=/etc/kubernetes/pki/etcd/server.crt \
    --key=/etc/kubernetes/pki/etcd/server.key \
    endpoint status -w fields --hex | grep -E '"(MemberID|Revision)"'
}
```

`etcd_status`를 실행해 복원 전 값을 적어 둡니다. etcdctl 소스의 `fields` 형식에 앞의 예시 값을 넣었고, ID는 etcdctl 문서의 예입니다.

```console
$ etcd_status
"MemberID" : 8211f1d0f64f3269
"Revision" : 490261
```

정적 파드는 매니페스트 파일을 옮기면 멈춥니다([kubeadm 인증서 글](/posts/kubeadm-certs/)). 같은 셸에서 매니페스트를 둘 폴더를 만듭니다.

```bash
park=$(sudo mktemp -d /root/restore-manifests.XXXXXXXX) && echo "$park"
```

이어서 API 서버, 컨트롤러 매니저, 스케줄러, etcd 순서로 멈춥니다. 하나라도 실패하면 하위 셸이 거기서 멈춥니다.

```bash
(
  set -e
  for c in kube-apiserver kube-controller-manager kube-scheduler etcd; do
    sudo mv "/etc/kubernetes/manifests/$c.yaml" "${park:?}/"
    while [ -n "$(sudo crictl ps -q --name "^$c\$")" ]; do sleep 5; done
    echo "$c 멈춤"
  done
)
```

원래 데이터 폴더는 새 폴더 안으로 옮겨 남깁니다. `etcdutl`은 대상 폴더가 비어 있지 않으면 복원을 거부합니다.

```bash
old=$(sudo mktemp -d /var/lib/etcd-before-restore.XXXXXXXX) &&
  sudo mv /var/lib/etcd "$old/" && echo "$old"
```

앞에서 본 인자로 복원합니다. kubeadm은 `--initial-cluster-token`을 따로 주지 않고, etcd와 etcdutl의 기본값은 둘 다 `etcd-cluster`입니다. 매니페스트에 이 인자가 있다면 같은 값을 넘깁니다.

```bash
sudo etcdutl snapshot restore "${snap:?}" \
  --name cp-01 \
  --initial-cluster cp-01=https://192.0.2.10:2380 \
  --initial-advertise-peer-urls https://192.0.2.10:2380 \
  --data-dir /var/lib/etcd \
  --bump-revision 1000000000 --mark-compacted
```

로그의 `bumping latest revision` 줄에 원래 번호와 새 번호가 찍힙니다. 이제 etcd만 다시 띄웁니다.

```bash
sudo mv "${park:?}/etcd.yaml" /etc/kubernetes/manifests/ &&
  until [ -n "$(sudo crictl ps -q --name '^etcd$')" ]; do sleep 5; done
```

몇 초 뒤 다시 확인합니다. 같은 형식에 앞에서 계산한 값을 넣은 예시입니다.

```console
$ etcd_status
"MemberID" : 8211f1d0f64f3269
"Revision" : 1000485261
```

revision이 복원 전의 490261보다 커졌습니다. 멤버 ID가 그대로인 것은 복원이 ID를 [peer 주소와 토큰으로 다시 계산](https://github.com/etcd-io/etcd/blob/v3.7.5/server/etcdserver/api/membership/member.go#L51-L75)하기 때문입니다. kubeadm init도 처음 etcd를 만들 때 같은 주소와 토큰으로 계산했습니다.

> [!WARNING]
> 되돌릴지는 지금 정합니다. 복원한 데이터로 API 서버를 띄운 뒤 옛 폴더로 돌아가면, 이번에는 revision이 10억 넘게 뒤로 갑니다.

되돌리려면 `etcd.yaml`을 다시 `$park`로 옮겨 etcd를 멈춥니다. `sudo mv /var/lib/etcd "$old/etcd-restored"`로 복원한 폴더를 비키고 `sudo mv "$old/etcd" /var/lib/etcd`를 실행한 뒤 `etcd.yaml`부터 다시 옮겨 놓습니다.

문제가 없으면 나머지 매니페스트도 되돌려 놓습니다.

```bash
(
  set -e
  for c in kube-apiserver kube-controller-manager kube-scheduler; do
    sudo mv "${park:?}/$c.yaml" /etc/kubernetes/manifests/
    until [ -n "$(sudo crictl ps -q --name "^$c\$")" ]; do sleep 5; done
    echo "$c 시작함"
  done
  sudo rmdir "$park"
)
```

쿠버네티스 문서는 옛 데이터에 기대지 않도록 kubelet도 다시 시작하라고 권합니다. 모든 노드에서 한 대씩 `sudo systemctl restart kubelet`을 실행합니다. 그다음 `cp-01`에서 API 서버의 상태와 지웠던 네임스페이스를 봅니다. 첫 명령의 출력은 쿠버네티스 문서에서 앞부분만 골랐습니다.

```console
$ kubectl get --raw='/readyz?verbose'
[+]ping ok
[+]log ok
[+]etcd ok
...
$ kubectl get namespace shop -o name
namespace/shop
```

며칠 문제가 없으면 Secret이 든 옛 데이터 폴더를 지웁니다. `cp-01`에서 `echo "$old"`로 경로를 확인한 뒤 `sudo rm -r -- "${old:?}"`를 실행합니다.

## 멤버가 세 대라면 모두 같은 스냅샷으로

모든 컨트롤 플레인 노드에서 API 서버를 먼저 멈추고 etcd를 멈춥니다. 같은 스냅샷을 세 노드에 복사해 노드마다 복원합니다. 첫 노드의 매니페스트에는 자기만 적혀 있으니, 노드마다 `--name`과 peer 주소를 읽어 세 멤버의 목록을 직접 만듭니다. `cp-02`에서는 이렇게 복원합니다.

```bash
members=cp-01=https://192.0.2.10:2380,cp-02=https://192.0.2.11:2380
members=$members,cp-03=https://192.0.2.12:2380
sudo etcdutl snapshot restore "${snap:?}" \
  --name cp-02 --initial-cluster "$members" \
  --initial-advertise-peer-urls https://192.0.2.11:2380 \
  --data-dir /var/lib/etcd \
  --bump-revision 1000000000 --mark-compacted
```

데이터 폴더에 WAL이 있으면 etcd는 매니페스트의 `--initial-cluster` 대신 폴더의 멤버 정보로 시작합니다. 나중에 합류한 멤버의 ID는 합류 시각까지 넣어 계산했으므로 복원 뒤 바뀝니다. 멤버 ID로 계산하는 클러스터 ID도 바뀌어, 멈추지 않은 옛 멤버의 연결은 거절됩니다. 세 노드의 etcd를 띄워 리더가 뽑힌 뒤 API 서버를 띄웁니다.

## 스냅샷에 없는 것도 챙깁니다

스냅샷에는 Secret이 들어 있습니다. 하지만 Secret을 암호화하는 키가 든 EncryptionConfiguration 파일은 노드 디스크에 있습니다([Secret 암호화 글](/posts/secret-encryption/)). `/etc/kubernetes/pki`의 인증서와 개인 키도 etcd 밖에 있습니다. 새 노드에 복원할 때는 이 파일들을 함께 옮겨야 API 서버가 뜨고 Secret을 읽을 수 있습니다.
