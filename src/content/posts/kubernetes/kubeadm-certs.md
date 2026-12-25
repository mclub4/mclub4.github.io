---
title: "kubeadm 클러스터가 1년 뒤 갑자기 멈추는 이유"
description: "업그레이드 없이 1년이 지난 kubeadm 클러스터에서 kubectl이 인증서 만료로 접속하지 못할 때 갱신하고 확인하는 순서를 봅니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "kubeadm이 만드는 CA는 기본 10년, 그 밖의 인증서와 kubeconfig 안의 인증서는 기본 1년 동안 유효합니다."
  - "kubeadm upgrade apply와 upgrade node는 그 노드의 인증서를 함께 갱신합니다. 업그레이드 간격이 1년을 넘으면 만료됩니다."
  - "kubeadm certs renew로 파일을 갱신한 뒤에는 정적 파드를 다시 띄워야 새 인증서를 확실히 씁니다. kubelet의 클라이언트 인증서는 kubelet이 따로 교체합니다."
tags: [kubeadm, 인증서 만료, kubeadm certs renew, check-expiration, 정적 파드, kubelet 인증서]
needs: [kubeadm-upgrade, certificate-chain]
next: [cert-lifetime, etcd-quorum]
sources:
  - { t: "쿠버네티스 문서, kubeadm 인증서 관리", u: "https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/" }
  - { t: "쿠버네티스 v1.38.0 소스, kubeadm certs 명령과 출력 형식", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/cmd/certs.go" }
  - { t: "쿠버네티스 v1.38.0 소스, kubeadm 인증서 유효기간 기본값", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kubeadm/app/constants/constants.go#L45-L50" }
  - { t: "쿠버네티스 문서, kubelet 인증서 자동 교체", u: "https://kubernetes.io/docs/tasks/tls/certificate-rotation/" }
  - { t: "쿠버네티스 문서, PKI 인증서와 요구 사항", u: "https://kubernetes.io/docs/setup/best-practices/certificates/" }
---

작년 12월 20일 09:00(UTC)에 kubeadm v1.35.0으로 컨트롤 플레인 한 대짜리 시험 클러스터를 만들었습니다. 그 뒤로 업그레이드는 하지 않았습니다. 오늘 컨트롤 플레인 노드 `cp-01`에서 `kubectl get nodes`를 실행하니 접속이 되지 않습니다.

## 만료된 인증서는 남은 시간이 invalid입니다

`cp-01`의 화면입니다. Go와 kubectl 소스의 오류 문구를 따른 예시이고, 긴 줄을 나눴습니다.

```console
$ kubectl get nodes
...
Unable to connect to the server: tls: failed to verify certificate:
x509: certificate has expired or is not yet valid:
current time 2026-12-25T01:00:00Z is after 2026-12-20T09:00:00Z
```

API 서버의 인증서가 클러스터를 만든 지 정확히 1년 뒤에 만료됐습니다.

`cp-01`에서 kubeadm이 관리하는 인증서의 만료일을 봅니다. 표가 넓어서 `cut -c1-68`로 앞의 세 칸만 남겼습니다. kubeadm v1.35.0과 v1.38.0 소스의 출력 형식이 같고, 날짜는 예시입니다.

```console
$ sudo kubeadm certs check-expiration | cut -c1-68
...
CERTIFICATE                EXPIRES                  RESIDUAL TIME
admin.conf                 Dec 20, 2026 09:00 UTC   <invalid>
apiserver                  Dec 20, 2026 09:00 UTC   <invalid>
apiserver-etcd-client      Dec 20, 2026 09:00 UTC   <invalid>
...
super-admin.conf           Dec 20, 2026 09:00 UTC   <invalid>
...
```

`RESIDUAL TIME`은 남은 시간이고, 이미 지났으면 `<invalid>`가 나옵니다. 맨 위의 `...`는 클러스터 설정을 읽지 못해 기본 설정을 쓴다는 줄입니다. 잘라 낸 오른쪽 칸에는 서명한 CA와, kubeadm이 갱신하지 못하는 외부 관리 인증서인지(`EXTERNALLY MANAGED`)가 있습니다.

## CA는 10년, 나머지는 1년입니다

CA는 다른 인증서에 서명하는 인증서입니다. kubeadm은 CA 세 개를 만들고 나머지 인증서에 서명합니다.

```tree
title: kubeadm이 만드는 CA와 인증서
desc: 기본 유효기간은 CA가 10년, 나머지가 1년입니다.
root:
  t: /etc/kubernetes
  tone: ink
  children:
    - t: ca
      d: 10년
      tone: blue
      children:
        - { t: apiserver, d: API 서버의 서버 인증서 }
        - { t: apiserver-kubelet-client, d: API 서버가 kubelet에 접속 }
        - { t: kubeconfig 4개, d: "admin.conf, scheduler.conf 등" }
    - t: etcd-ca
      d: 10년
      tone: blue
      children:
        - { t: etcd 인증서 3개, d: "서버, 멤버 간, 상태 검사" }
        - { t: apiserver-etcd-client, d: API 서버가 etcd에 접속 }
    - t: front-proxy-ca
      d: 10년
      tone: blue
      children:
        - { t: front-proxy-client, d: 확장 API 서버로 전달 }
```

kubeconfig 4개는 `admin.conf`, `super-admin.conf`, `controller-manager.conf`, `scheduler.conf`입니다. 파일 안의 인증서도 만료되면 관리자, 컨트롤러 매니저, 스케줄러가 모두 API 서버에 접속하지 못합니다.

같은 출력의 아래쪽 CA 표에서 `ca`의 만료일은 Dec 18, 2035입니다. 기본값 87,600시간은 3,650일이라 윤일 이틀만큼 달력의 10년보다 짧습니다.

v1.31부터는 kubeadm 설정 `v1beta4`의 `ClusterConfiguration`에서 두 기간을 바꿀 수 있습니다. `certificateValidityPeriod`(기본 `8760h`)와 `caCertificateValidityPeriod`(기본 `87600h`)입니다.

## 업그레이드할 때 함께 갱신됩니다

`kubeadm upgrade apply`와 `kubeadm upgrade node`는 그 노드에서 kubeadm이 관리하는 인증서를 모두 새로 발급합니다. 공식 문서는 업그레이드 간격이 1년보다 짧으면 인증서를 kubeadm에 맡겨도 된다고 설명합니다. `--certificate-renewal=false`를 붙이면 이 갱신을 건너뜁니다.

업그레이드는 API 서버에 접속해야 하므로 이미 만료됐다면 손으로 먼저 갱신합니다.

## 파일을 갱신한 뒤 정적 파드를 다시 띄웁니다

`cp-01`에서 `/etc/kubernetes` 전체를 root만 읽는 새 폴더에 복사합니다. 개인 키가 들어 있으니 이 폴더를 다른 곳에 옮기지 않습니다. 출력은 폴더 경로의 예시입니다.

```console
$ backup=$(sudo mktemp -d /root/kubeadm-certs.XXXXXXXX) &&
    sudo cp -a /etc/kubernetes "$backup/" && echo "$backup"
/root/kubeadm-certs.Xa81kQ2m
```

같은 셸에서 인증서를 갱신합니다. kubeadm 소스의 메시지에서 줄을 고르고 마지막 줄을 나눴습니다.

```console
$ sudo kubeadm certs renew all
...
certificate for serving the Kubernetes API renewed
...
Done renewing certificates. You must restart the kube-apiserver,
kube-controller-manager, kube-scheduler and etcd, so that they can use the new
certificates.
```

`renew`는 `/etc/kubernetes/pki`의 CA로 서명하고, 이름과 주소 같은 속성은 기존 인증서에서 가져옵니다. CA 자체는 갱신하지 않습니다. 클러스터에서 설정을 읽지 못하면 기본 설정을 쓰므로, 인증서 폴더나 유효기간을 바꿔 두었다면 그 설정 파일을 `--config`로 넘깁니다.

```compare
title: renew 뒤에 파드를 다시 띄우는 이유
panels:
  - t: renew만 실행
    tone: red
    steps:
      - 파일 교체 | 디스크의 인증서는 1년짜리 새것
      - 파드는 그대로 | 시작할 때 읽은 인증서를 쓸 수 있음
  - t: renew 뒤 정적 파드 재시작
    tone: green
    steps:
      - 파일 교체 | 디스크의 인증서는 새것
      - 매니페스트를 잠시 옮김 | kubelet이 파드를 멈춤
      - 되돌려 놓음 | 새 파드가 새 인증서를 읽음
```

정적 파드는 API 서버가 아니라 노드의 kubelet이 `/etc/kubernetes/manifests`의 파일을 읽어 띄우는 파드입니다. 그래서 kubectl로 지워 다시 띄울 수 없습니다. kubelet은 기본 20초마다 이 폴더를 확인합니다.

`cp-01`에서 다음 스크립트를 실행합니다. 매니페스트를 옮겨 컨테이너가 사라지면 되돌리고, 새 컨테이너가 뜰 때까지 기다립니다. 몇 분이 지나도 끝나지 않으면 Ctrl+C로 멈추고, 처음에 출력된 폴더에 남은 파일을 `/etc/kubernetes/manifests/`로 옮깁니다.

```bash
(
  set -e
  park=$(sudo mktemp -d /root/static-pods.XXXXXXXX)
  echo "매니페스트를 잠시 둘 곳: $park"
  for c in etcd kube-apiserver kube-controller-manager kube-scheduler; do
    sudo mv "/etc/kubernetes/manifests/$c.yaml" "$park/"
    while [ -n "$(sudo crictl ps -q --name "^$c\$")" ]; do sleep 5; done
    sudo mv "$park/$c.yaml" /etc/kubernetes/manifests/
    until [ -n "$(sudo crictl ps -q --name "^$c\$")" ]; do sleep 5; done
    echo "$c 다시 시작함"
  done
  sudo rmdir "$park"
)
```

`cp-01`에서 만료일을 봅니다. 01:20(UTC)에 갱신했다고 가정한 예시입니다. 이 표는 디스크의 파일을 읽은 값이라, 실행 중인 API 서버가 새 인증서를 쓰는지는 아래 `kubectl get nodes`로 확인합니다.

```console
$ sudo kubeadm certs check-expiration | cut -c1-68
...
CERTIFICATE                EXPIRES                  RESIDUAL TIME
admin.conf                 Dec 25, 2027 01:20 UTC   364d
apiserver                  Dec 25, 2027 01:20 UTC   364d
...
```

`~/.kube/config`는 옛 `admin.conf`의 사본이라 새 파일로 바꿉니다. 다른 클러스터 정보도 들어 있다면 먼저 따로 저장합니다. `cp-01`에서 공식 문서의 명령으로 바꾸고 노드를 조회합니다. 출력은 kubectl 형식의 예시입니다.

```console
$ sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
$ sudo chown $(id -u):$(id -g) $HOME/.kube/config
$ kubectl get nodes
NAME    STATUS   ROLES           AGE    VERSION
cp-01   Ready    control-plane   369d   v1.35.0
```

다른 PC에 복사해 둔 옛 `admin.conf`는 원래 만료일이 지나면 `error: You must be logged in to the server (Unauthorized)`를 냅니다. 새 파일에 문제가 있으면 `sudo cp -a "$backup/kubernetes/." /etc/kubernetes/`로 되돌리고 같은 방법으로 파드를 다시 띄웁니다. 며칠 문제가 없으면 개인 키가 든 백업 폴더를 지웁니다. 컨트롤 플레인이 여러 대라면 모든 컨트롤 플레인 노드에서 한 대씩 같은 순서로 합니다.

> [!WARNING]
> `super-admin.conf`의 인증서는 권한 검사를 건너뛰는 `system:masters` 그룹입니다. 갱신한 뒤에도 비상용으로만 두고 나눠 주지 않습니다.

## kubelet 인증서는 kubelet이 교체합니다

표에 `kubelet.conf`는 없습니다. kubelet이 API 서버에 접속할 때 쓰는 클라이언트 인증서는 `/var/lib/kubelet/pki`에 있고 kubelet이 스스로 교체합니다. 남은 기간이 30%에서 10% 사이일 때 인증서 서명 요청(CSR)을 보내고, kube-controller-manager가 자동으로 승인해 서명합니다. 서명 기간의 기본값은 1년입니다.

metrics-server 등이 kubelet에 접속할 때 보는 kubelet의 서버 인증서는 다릅니다. kubeadm 기본 설정에서는 kubelet이 스스로 서명합니다. `serverTLSBootstrap: true`를 `kube-system`의 `kubelet-config` ConfigMap과 각 노드의 `/var/lib/kubelet/config.yaml`에 넣습니다. kubelet을 다시 시작하면 CA 서명을 CSR로 요청하는데, 이 CSR은 자동으로 승인되지 않습니다. `kubectl get csr`에서 `Pending`인 요청의 노드 이름과 주소를 확인하고 `kubectl certificate approve <이름>`으로 승인합니다. 교체할 때마다 새 CSR이 생기므로 승인도 다시 해야 합니다.

## 30일 전에 알림을 받습니다

`-o json` 출력의 `residualTime`은 남은 시간(초)입니다. 30일은 2,592,000초입니다. jq가 설치된 컨트롤 플레인 노드에서 30일 안에 만료되는 인증서 이름만 뽑습니다.

```bash
sudo kubeadm certs check-expiration -o json |
  jq -r '(.certificates + .certificateAuthorities)[]
    | select((.missing | not) and .residualTime < 2592000) | .name'
```

출력이 비면 30일 안에 만료되는 인증서가 없습니다. 컨트롤 플레인 노드마다 이 명령을 하루 한 번 실행하고, 이름이 하나라도 나오면 알림을 보내게 합니다.
