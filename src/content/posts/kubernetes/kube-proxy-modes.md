---
title: "kube-proxy의 세 모드는 Service를 어떻게 찾을까"
description: "쿠버네티스 1.38에서 kube-proxy의 세 모드가 Service를 찾는 방식과 지원 현황을 비교하고, 모드를 바꾼 뒤 어떤 규칙이 남는지 확인합니다."
category: kubernetes
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "iptables 모드는 새 연결의 첫 패킷을 규칙과 차례로 대조합니다. Service가 많을수록 평균 조회 시간이 길어집니다. nftables는 맵에서 한 번에 찾고 IPVS는 해시 표를 씁니다."
  - "쿠버네티스 1.38의 리눅스 기본 모드는 iptables입니다. nftables는 1.33부터 정식 기능(GA)입니다. 1.35에서 지원 중단을 예고한 IPVS 모드는 1.40부터 기본으로 꺼지고 1.43에서 사라질 예정입니다."
  - "nftables로 바꾸면 kube-proxy가 iptables와 IPVS 규칙 정리를 시도합니다. IPVS에서 iptables로 바꿀 때는 IPVS 규칙이 남으므로 노드 재부팅을 권장합니다."
tags: [kube-proxy, iptables, nftables, IPVS, Service]
needs: [cluster-ip]
next: [cilium-kpr, masquerade-snat]
sources:
  - { t: "쿠버네티스 1.38 문서, 가상 IP와 kube-proxy 모드", u: "https://kubernetes.io/docs/reference/networking/virtual-ips/" }
  - { t: "쿠버네티스 블로그, NFTables mode for kube-proxy (2025-02-28)", u: "https://kubernetes.io/blog/2025/02/28/nftables-kube-proxy/" }
  - { t: "쿠버네티스 블로그, kube-proxy IPVS 백엔드 제거 일정 (2026-11-16)", u: "https://kubernetes.io/blog/2026/11/16/ipvs-removal/" }
  - { t: "KEP-5495, kube-proxy의 ipvs 모드 지원 중단", u: "https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-network/5495-deprecate-ipvs-mode-in-kube-proxy/README.md" }
  - { t: "쿠버네티스 v1.38.0 소스, kube-proxy가 시작할 때 지우는 규칙", u: "https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kube-proxy/app/server_linux.go#L268-L291" }
---

클러스터의 Service가 수천 개로 늘자 새 연결을 맺는 데 시간이 더 걸립니다. kube-proxy가 규칙을 갱신할 때 CPU 사용량도 늘었습니다. IPVS 모드로 바꾸면 빨라진다는 얘기를 들었습니다. 그런데 쿠버네티스 문서에는 IPVS 모드 지원을 중단할 예정이라고 적혀 있습니다.

## 지금 어떤 모드를 쓰고 있을까요

kube-proxy는 각 노드에 패킷 전달 규칙을 만듭니다. 커널은 이 규칙에 따라 Service 주소로 온 패킷을 파드로 보냅니다.

노드에서 `/proxyMode`로 현재 모드를 확인합니다. kube-proxy의 IPv4 기본 조회 주소는 `127.0.0.1:10249`입니다. [v1.38.0 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kube-proxy/app/server.go#L474-L478)에 따른 응답 예시입니다.

```console
$ curl -s http://127.0.0.1:10249/proxyMode; echo
iptables
```

`iptables`는 쿠버네티스 1.38의 리눅스 기본 모드입니다. [공식 문서](https://kubernetes.io/docs/reference/networking/virtual-ips/)에 따르면 기본값은 앞으로 nftables로 바뀔 예정입니다. 업그레이드해도 같은 모드를 쓰려면 설정에 모드를 명시합니다.

## iptables는 규칙을 차례로 대조합니다

[ClusterIP 글](/posts/cluster-ip/)에서 본 `KUBE-SERVICES` 체인은 Service 규칙 목록입니다. 연결할 파드가 있으면 Service 주소와 프로토콜, 포트 조합마다 규칙이 한 줄씩 생깁니다.

커널은 새 연결의 첫 패킷에 맞는 규칙을 위에서부터 찾습니다. 규칙이 뒤에 있을수록 오래 걸립니다. [쿠버네티스 블로그](https://kubernetes.io/blog/2025/02/28/nftables-kube-proxy/)에 따르면 평균 조회 시간은 Service 수 n에 비례합니다. 이를 O(n)으로 씁니다.

Service가 늘면 규칙을 갱신하는 데도 시간이 걸립니다. 1.28부터 kube-proxy는 부분 갱신 때 바뀌지 않은 Service의 개별 체인을 건너뜁니다. 그래도 공통 체인인 `KUBE-SERVICES`는 다시 씁니다. Service 하나만 바뀌어도 `iptables-restore`에 보내는 규칙의 양은 전체 Service 수에 비례합니다.

`minSyncPeriod`는 규칙을 갱신하는 최소 간격입니다. 기본값은 1초입니다. 그사이에 바뀐 내용은 모아서 한 번에 반영합니다.

## nftables 모드는 맵에서 한 번에 찾습니다

nftables는 iptables를 잇는 커널의 패킷 필터 API입니다. 이 모드에서 kube-proxy는 `service-ips`라는 맵을 만듭니다. 맵은 키와 값을 짝지어 저장하는 표입니다. 여기서 키는 Service 주소와 프로토콜, 포트의 조합입니다.

nftables 모드인 노드에서 `sudo nft list table ip kube-proxy`로 IPv4 규칙을 봅니다. 쿠버네티스 블로그의 예시를 줄이고 주소만 바꿨습니다.

```text
map service-ips {
    type ipv4_addr . inet_proto . inet_service : verdict
    elements = { 10.96.0.41 . tcp . 80 : goto service-ULMVA6XW-namespace1/service1/tcp/p80,
                 10.96.0.42 . tcp . 443 : goto service-42NFTM6N-namespace2/service2/tcp/p443,
                 ... }
}
chain services {
    ip daddr . meta l4proto . th dport vmap @service-ips
}
```

`vmap @service-ips`는 맵에서 키에 맞는 동작을 찾습니다. 목적지가 `10.96.0.41`의 TCP 80번 포트라면 첫 항목과 일치합니다. 커널은 그 항목의 `goto`가 가리키는 체인으로 이동합니다. Service가 늘어도 체인을 찾는 규칙은 이 한 줄입니다.

부분 갱신 때 보내는 데이터의 양은 바뀐 Service와 엔드포인트 수에 비례합니다. 여기서 엔드포인트는 연결을 받을 파드의 IP 주소와 포트입니다.

## IPVS는 해시 표에서 Service를 찾습니다

IPVS는 리눅스 커널의 전송 계층(L4) 부하 분산 기능입니다. 해시 표에서 Service를 찾으면 스케줄러가 파드를 고릅니다. `rr`은 파드를 차례로 고르고 `lc`는 활성 연결이 적은 파드를 고릅니다.

노드끼리는 스케줄러 상태를 공유하지 않습니다. [쿠버네티스 블로그](https://kubernetes.io/blog/2026/11/16/ipvs-removal/)에 따르면 이 때문에 대개 파드를 무작위로 고를 때보다 부하를 더 고르게 나누기 어렵습니다. 일부 기능은 iptables에 의존해 클러스터가 커지면 비슷한 성능 문제가 생길 수 있습니다.

```compare
title: 쿠버네티스 1.38에서 리눅스 노드의 세 모드
panels:
  - t: iptables
    list:
      - Service 규칙을 차례로 대조
      - 설정이 없을 때의 기본값
      - 오래 지원할 예정
  - t: nftables
    tone: green
    list:
      - 맵에서 한 번에 찾음
      - 커널 5.13 이상 필요
      - 1.33부터 GA
  - t: IPVS
    tone: orange
    list:
      - 해시 표와 스케줄러
      - 1.35부터 지원 중단 예정
      - 1.40부터 기본으로 꺼질 예정
```

쿠버네티스는 1.35에서 IPVS 모드 지원 중단을 예고했습니다. 1.38 문서와 개선 제안서 [KEP-5495](https://github.com/kubernetes/enhancements/blob/f14d7a29aef265cbe175e3fc7108366015163004/keps/sig-network/5495-deprecate-ipvs-mode-in-kube-proxy/README.md)에 따르면 1.40부터는 IPVS 모드가 기본으로 꺼질 예정입니다. 이때는 `KubeProxyIPVS` 기능 게이트를 켜야 IPVS 모드를 쓸 수 있습니다. 1.43에서는 이 모드를 제거할 계획입니다.

새로 고른다면 nftables를 권합니다. 커널이 5.13 미만이면 iptables를 씁니다.

## nftables로 바꾸기 전에 확인할 사항

노드의 `nft` 버전이 1.0.0 미만이면 nftables 모드를 피합니다. 파드 네트워크를 구성하는 CNI 플러그인과 통신 정책(NetworkPolicy)을 적용하는 도구가 이 모드를 지원하는지도 확인합니다.

NodePort는 노드의 포트로 Service에 접속하는 기능입니다. 기본 설정에서 iptables 모드는 노드의 모든 로컬 IP로 접속을 받습니다. nftables 모드는 기본 IP로만 접속을 받습니다. 이 범위는 `nodePortAddresses`로 바꿀 수 있습니다.

nftables 모드에서는 kube-proxy가 NodePort 허용 규칙을 추가하지 않습니다. 노드 방화벽에서 필요한 포트를 허용했는지 확인합니다.

## 모드를 바꾸면 옛 규칙이 남을 수 있습니다

[v1.38.0 소스](https://github.com/kubernetes/kubernetes/blob/v1.38.0/cmd/kube-proxy/app/server_linux.go#L268-L291)를 보면 nftables 모드로 시작할 때는 iptables 규칙과 IPVS 규칙을 정리합니다. iptables나 IPVS 모드에서는 kube-proxy의 nftables 규칙만 정리합니다. 정리에 실패해도 kube-proxy는 시작할 수 있습니다.

iptables와 IPVS는 서로의 규칙을 지우지 않습니다. 그래서 쿠버네티스는 IPVS에서 iptables로 설정을 바꾼 뒤 각 노드를 재부팅하라고 권합니다.

> [!WARNING]
> kube-proxy는 IPVS 규칙을 정리할 때 [같은 네트워크 네임스페이스의 IPVS 가상 서버를 모두 지웁니다](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/ipvs/cleanup.go#L90-L100). 노드의 네트워크를 공유하는 다른 프로그램의 가상 서버도 삭제 대상입니다. keepalived 등에서 IPVS를 쓴다면 전환 전에 설정을 따로 옮깁니다.

## kubeadm 클러스터에서 nftables로 바꿉니다

[kubeadm 문서](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-reconfigure/)에 따르면 모든 노드의 kube-proxy가 설정을 담은 ConfigMap을 공유합니다. 먼저 `kubectl`이 어느 클러스터를 가리키는지 확인하고 기존 설정을 백업합니다.

내 PC에서 `kubectl edit cm -n kube-system kube-proxy`를 실행합니다. `data` 아래 `config.conf`에서 `mode:` 값을 `nftables`로 바꾸고 저장합니다.

같은 PC에서 아래 명령으로 kube-proxy 파드를 모두 삭제합니다. 노드별로 파드를 관리하는 DaemonSet이 새 설정으로 파드를 다시 만듭니다.

```console
$ kubectl delete po -n kube-system -l k8s-app=kube-proxy
```

새 파드가 뜨면 각 노드에서 모드를 확인하고 `grep -c`로 `KUBE-SERVICES`가 든 줄을 셉니다. v1.38.0의 `/proxyMode` 응답과 [iptables 정리 코드](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/proxy/iptables/cleanup.go)에 따른 예상 출력입니다.

```console
$ curl -s http://127.0.0.1:10249/proxyMode; echo
nftables
$ sudo iptables-save -t nat | grep -c KUBE-SERVICES
0
```

`iptables-save`가 성공했다면 `0`은 IPv4 `nat` 테이블에 `KUBE-SERVICES`가 든 줄이 없다는 뜻입니다. 다른 규칙까지 지웠는지는 알 수 없습니다. 파드에서 Service 주소로 새 연결을 맺을 수 있는지도 확인합니다.
