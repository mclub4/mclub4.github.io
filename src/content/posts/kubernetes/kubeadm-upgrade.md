---
title: "쿠버네티스 버전은 왜 한 단계씩만 올릴까"
description: "kubeadm으로 만든 클러스터를 v1.36에서 v1.38로 바로 올릴 수 없는 이유와 v1.37에서 v1.38로 올리는 순서를 설명합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "kube-apiserver는 업그레이드할 때 minor 버전을 건너뛸 수 없습니다. kubeadm도 한 번에 minor 하나만 올립니다."
  - "업그레이드 전에 etcd 스냅샷을 저장하고, 지원이 끝날 API를 쓰는지 API 서버 지표로 확인합니다."
  - "kubelet은 kube-apiserver보다 새로우면 안 됩니다. 그래서 컨트롤 플레인 노드를 한 대씩 먼저 올리고 워커를 나중에 올립니다. kubelet은 어느 노드든 drain한 뒤 올립니다."
tags: [kubeadm, 업그레이드, 버전 차이 정책, kubelet, kube-apiserver, etcd 백업]
needs: [drain-pdb, etcd-quorum]
next: [drain-pdb]
sources:
  - { t: "Kubernetes 문서, Version Skew Policy", u: "https://kubernetes.io/releases/version-skew-policy/" }
  - { t: "Kubernetes 문서, Upgrading kubeadm clusters", u: "https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/" }
  - { t: "Kubernetes v1.38.0 소스, kubeadm의 버전 차이 검사", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/phases/upgrade/policy.go" }
  - { t: "Kubernetes 문서, PKI certificates and requirements", u: "https://kubernetes.io/docs/setup/best-practices/certificates/" }
  - { t: "Kubernetes 블로그, 지원이 끝날 API 경고와 지표", u: "https://kubernetes.io/blog/2020/09/03/warnings/" }
---

클러스터는 아직 v1.36인데 벌써 v1.38이 나왔습니다. 한 번에 올리려고 kubeadm v1.38.0을 설치합니다. 그런데 `kubeadm upgrade apply v1.38.0`은 버전 검사에서 멈춥니다.

## kubeadm은 minor 버전을 하나씩만 올립니다

`v1.38.0`에서 1은 major, 38은 minor, 0은 patch 번호입니다. v1.36과 v1.38은 minor 두 단계 차이입니다.

API 서버처럼 클러스터를 관리하는 구성 요소를 통틀어 컨트롤 플레인이라고 합니다. kubeadm v1.38.0은 클러스터 설정에서 읽은 컨트롤 플레인 버전이 v1.37.0보다 낮으면 멈춥니다.

현재 버전이 이 기준을 충족하면 목표 버전을 검사합니다. 한 번에 minor 두 단계 이상 올리려 하면 오류가 납니다. 목표가 시험판일 때만 `--force`로 이 오류를 무시할 수 있습니다.

쿠버네티스 [버전 차이 정책](https://kubernetes.io/releases/version-skew-policy/)에 따르면 API 서버(kube-apiserver)가 한 대뿐이어도 minor 버전을 건너뛸 수 없습니다. 근거는 API 지원 중단 정책과 API 변경 지침입니다.

객체를 etcd에 저장할 때 쓰는 API 버전을 저장 버전(storage version)이라고 합니다. [API 변경 지침](https://github.com/kubernetes/community/blob/fe52063599ddeecef8f13aaa405d5d382e87ba49/contributors/devel/sig-architecture/api_changes.md)에 따르면 기존 리소스에 새 API 버전을 추가해도 같은 릴리스에서 저장 버전으로 쓰면 안 됩니다. API 서버를 한 단계 되돌리면 새 형식을 읽지 못할 수 있기 때문입니다.

## 구성 요소마다 허용하는 버전 차이가 다릅니다

API 서버 간 minor 버전 차이는 최대 한 단계입니다. 아래 표는 각 구성 요소가 어느 API 서버에나 연결할 수 있을 때의 기준입니다.

| 구성 요소 | API 서버 기준 minor 버전 | API 서버가 모두 v1.38 | v1.38과 v1.37이 섞임 |
| --- | --- | --- | --- |
| controller-manager, scheduler | 같거나 한 단계 낮음 | v1.38, v1.37 | v1.37 |
| kubelet, kube-proxy | 같거나 최대 세 단계 낮음 | v1.38 ~ v1.35 | v1.37 ~ v1.35 |
| kubectl | 같거나 위아래 한 단계 | v1.39 ~ v1.37 | v1.38, v1.37 |

kubelet은 각 노드에서 컨테이너를 관리합니다. kubelet의 minor 버전은 연결할 API 서버보다 높으면 안 됩니다. 그래서 컨트롤 플레인부터 올립니다.

```compare
title: 어느 쪽을 먼저 올릴까
desc: 지금 클러스터는 모두 v1.37입니다.
panels:
  - t: kubelet 먼저
    tone: red
    steps:
      - "워커 kubelet v1.38 | API 서버는 아직 v1.37"
      - 지원하지 않는 조합 | kubelet이 API 서버보다 새로움
  - t: 컨트롤 플레인 먼저
    tone: green
    steps:
      - "API 서버 v1.38 | kubelet은 v1.37"
      - 지원하는 조합 | kubelet이 하나 아래
    note: kubelet은 나중에 한 대씩 올립니다.
```

## etcd를 백업하고 지원이 끝날 API를 찾습니다

v1.37.4에서 v1.38.0으로 올리는 예입니다. 컨트롤 플레인 노드 세 대와 워커 모두 Ubuntu에서 `pkgs.k8s.io` 패키지를 씁니다.

이 예에서는 kubeadm 기본 설정대로 컨트롤 플레인 노드마다 etcd를 실행합니다. 첫 노드 `cp-01`에 `etcdctl`이 없으면 etcd 릴리스에서 받습니다. 접속할 때는 [PKI 문서](https://kubernetes.io/docs/setup/best-practices/certificates/)에 나온 `healthcheck-client` 인증서를 씁니다.

`cp-01`에서 새 폴더에 etcd 스냅샷을 저장합니다. 성공 메시지는 etcdctl v3.7.5 소스에서 발췌했습니다.

```console
$ work=$(mktemp -d "$HOME/etcd-backup.XXXXXXXX") || exit 1
$ cd "$work" || exit 1
$ sudo etcdctl --endpoints=https://127.0.0.1:2379 \
    --cacert=/etc/kubernetes/pki/etcd/ca.crt \
    --cert=/etc/kubernetes/pki/etcd/healthcheck-client.crt \
    --key=/etc/kubernetes/pki/etcd/healthcheck-client.key \
    snapshot save snapshot.db
...
Snapshot saved at snapshot.db
...
```

스냅샷은 [암호화해 보관합니다](/posts/etcd-quorum/).

지원 중단을 예고한 API로 요청이 오면 API 서버는 `apiserver_requested_deprecated_apis` 값을 1로 설정합니다. 관리 PC에서 `/metrics` 조회 권한이 있는 계정으로 확인합니다.

```console
$ kubectl get --raw /metrics | grep '^apiserver_requested_deprecated_apis'
```

`group`, `version`, `resource`, `subresource` 레이블을 보면 어떤 API인지 알 수 있습니다. `removed_release`는 이 API 버전을 제거할 릴리스입니다. 제거 시점이 정해지지 않았다면 빈 값입니다.

이 명령은 API 서버 한 대의 지표만 보여 줍니다. Prometheus로 서버마다 지표를 모아도 수집 전에 서버가 재시작하면 기록을 놓칠 수 있습니다.

지표에는 호출자가 나오지 않습니다. 감사 로그가 있다면 거기서 호출자를 찾습니다. [API 이전 안내](https://kubernetes.io/docs/reference/using-api/deprecation-guide/)에 따라 매니페스트와 도구의 API 버전을 바꿉니다.

## 첫 노드에서 계획을 확인하고 적용합니다

`/etc/kubernetes/admin.conf`가 있는 `cp-01`부터 시작합니다. minor 버전마다 저장소가 다릅니다. 설정 파일과 주소를 확인한 뒤 `v1.37`을 `v1.38`로 바꿉니다. 출력은 공식 문서에서 주소만 뽑은 예입니다.

```console
$ sudo sed -i 's#/core:/stable:/v1.37/#/core:/stable:/v1.38/#' \
    /etc/apt/sources.list.d/kubernetes.list
$ grep -o 'https://[^ ]*' /etc/apt/sources.list.d/kubernetes.list
https://pkgs.k8s.io/core:/stable:/v1.38/deb/
```

같은 노드에서 kubeadm만 올리고 계획을 확인합니다. 출력 예시는 kubeadm v1.38.0 소스와 테스트 코드에 맞췄습니다.

```console
$ sudo apt-mark unhold kubeadm && sudo apt-get update
$ sudo apt-get install -y kubeadm='1.38.0-*' && sudo apt-mark hold kubeadm
$ sudo kubeadm upgrade plan
...
Upgrade to the latest stable version:

COMPONENT                 NODE      CURRENT   TARGET
kube-apiserver            cp-01     v1.37.4   v1.38.0
kube-apiserver            cp-02     v1.37.4   v1.38.0
kube-apiserver            cp-03     v1.37.4   v1.38.0
...

You can now apply the upgrade by executing the following command:

	kubeadm upgrade apply v1.38.0
...
```

> [!WARNING]
> etcd도 함께 올리면 새 etcd 파드가 뜰 때까지 해당 노드에서 처리 중이던 API 요청이 멈춥니다. 공식 문서는 작업 직전에 kube-apiserver에 SIGTERM을 보내는 방법을 소개합니다. 이렇게 하면 진행 중인 요청을 마치고 연결을 닫을 수 있습니다.

세 노드의 `TARGET`이 모두 v1.38.0이면 `cp-01`에서 계획을 적용합니다. 아래는 kubeadm v1.38.0 소스에 나온 성공 메시지입니다.

```console
$ sudo kubeadm upgrade apply v1.38.0
...
[upgrade] SUCCESS! A control plane node of your cluster was upgraded to "v1.38.0".
...
```

파드 네트워크를 담당하는 CNI 플러그인도 필요하면 플러그인 문서에 따라 직접 올립니다.

`cp-02`와 `cp-03`도 한 대씩 저장소를 바꾸고 kubeadm을 올립니다. 두 노드에서는 `apply` 대신 `sudo kubeadm upgrade node`를 실행합니다. v1.28부터 kubeadm은 기본적으로 컨트롤 플레인을 모두 올린 뒤 CoreDNS와 kube-proxy를 올립니다.

## kubelet을 올리기 전에 노드를 비웁니다

kubelet의 minor 버전을 올리려면 먼저 [drain](/posts/drain-pdb/)으로 파드를 내보내야 합니다. 관리 PC에서 컨트롤 플레인 노드를 한 대씩 비웁니다. `kubectl drain`에 노드 이름과 `--ignore-daemonsets`를 지정합니다.

drain이 끝나면 해당 노드에서 `kubelet`과 `kubectl`을 1.38.0으로 올립니다. `sudo systemctl daemon-reload`와 `sudo systemctl restart kubelet`을 차례로 실행합니다. 관리 PC에서 `kubectl uncordon`으로 새 파드 배치를 다시 허용합니다.

## 워커는 한 대씩 비우고 올립니다

워커에서는 저장소 주소를 바꾼 뒤 `kubeadm`과 `kubectl`을 함께 올립니다. 이어서 `sudo kubeadm upgrade node`로 kubelet 설정을 갱신합니다.

관리 PC에서 워커를 비웁니다. 워커에서 kubelet을 올리고 다시 시작한 뒤 관리 PC에서 `kubectl uncordon`을 실행합니다. 여러 대를 함께 비울 때는 남은 노드의 여유 용량을 확인합니다. 파드 중단 예산(PDB)을 보고 파드를 몇 개까지 내보낼 수 있는지도 확인합니다.

```flow
title: 워커 한 대를 올리는 순서
steps:
  - kubeadm 올리기 | 워커에서 kubeadm upgrade node
  - { t: drain, d: 관리 PC에서 파드를 내보냄, tone: orange }
  - { t: kubelet 올리기, d: 워커에서 설치 후 다시 시작, tone: blue }
  - { t: uncordon, d: 워커에 새 파드 배치 허용, tone: green }
```

관리 PC에서 노드별 kubelet 버전을 확인합니다. 아래는 `kubectl`의 `custom-columns` 출력 예시입니다.

```console
$ cols=NAME:.metadata.name,VERSION:.status.nodeInfo.kubeletVersion
$ kubectl get nodes -o custom-columns="$cols"
NAME        VERSION
cp-01       v1.38.0
cp-02       v1.38.0
cp-03       v1.38.0
worker-01   v1.38.0
```

같은 PC에서 `kubectl get nodes`를 실행해 모든 노드의 `STATUS`가 `Ready`인지도 봅니다.

v1.36에서 시작한다면 v1.37용 저장소와 kubeadm으로 먼저 한 단계 올립니다. 각 노드의 버전과 상태를 확인한 뒤 v1.38로 올립니다.
