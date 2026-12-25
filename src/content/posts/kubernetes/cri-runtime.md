---
title: "컨테이너를 다시 띄워도 파드 IP는 왜 그대로일까"
description: "nginx를 다시 띄우기 전후에 crictl로 파드 샌드박스 ID와 컨테이너 ID, IP를 비교합니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "리눅스 노드에서 containerd가 파드 전용 네트워크를 준비하면 IP는 그 네트워크에 붙습니다."
  - "파드 샌드박스와 네트워크가 그대로인 채 앱 컨테이너만 다시 만들면 컨테이너 ID는 바뀌어도 IP는 그대로입니다."
  - "샌드박스까지 새로 만들면 같은 파드라도 IP가 달라질 수 있습니다."
tags: [kubelet, CRI, containerd, runc, crictl, 파드 IP]
needs: [container-is-a-process, pod-unit]
next: [pod-status]
sources:
  - { t: "kind v0.33.0 문서, 클러스터 만들기와 노드 접근", u: "https://github.com/kubernetes-sigs/kind/blob/v0.33.0/site/content/docs/user/quick-start.md" }
  - { t: "cri-tools v1.38.0 소스, crictl pods와 inspectp", u: "https://raw.githubusercontent.com/kubernetes-sigs/cri-tools/v1.38.0/cmd/crictl/sandbox.go" }
  - { t: "쿠버네티스 v1.38.0 CRI, 샌드박스 ID와 네트워크 상태", u: "https://raw.githubusercontent.com/kubernetes/cri-api/kubernetes-1.38.0/pkg/apis/runtime/v1/api.proto" }
  - { t: "containerd v2.4.4, 파드 네트워크와 pause 컨테이너", u: "https://raw.githubusercontent.com/containerd/containerd/v2.4.4/docs/cri/architecture.md" }
  - { t: "containerd v2.4.4, StartContainer 처리 순서", u: "https://raw.githubusercontent.com/containerd/containerd/v2.4.4/internal/cri/server/container_start.go" }
---

웹 서버 nginx가 꺼졌다가 다시 떴습니다. 컨테이너를 새로 만들면서 식별자(ID)도 바뀌었습니다. 그런데 웹 서버가 쓰던 IP 주소는 그대로입니다. 우연히 같은 주소를 다시 받았을까요?

## nginx 하나에 ID가 두 개입니다

쿠버네티스에서 컨테이너를 묶어 실행하는 단위가 파드입니다. 파드를 실행하는 컴퓨터를 노드라고 합니다. 내 PC에서 kind로 실습용 클러스터를 만듭니다. 여기서는 Docker 컨테이너 하나가 노드 역할을 합니다.

Docker를 실행하고 kind와 kubectl을 설치해 둡니다. `cri-lab`은 아직 쓰지 않는 클러스터 이름이어야 합니다. 기존 접속 설정을 건드리지 않도록 새 폴더에 설정을 저장합니다. 내 PC에서 새 터미널을 열고 아래 명령을 한 줄씩 실행합니다. 오류가 나면 거기서 멈추고 다음 줄을 실행하지 않습니다.

```bash
work=$(mktemp -d) && cd "$work" && export KUBECONFIG="$work/config"
KIND_EXPERIMENTAL_PROVIDER=docker kind create cluster --name cri-lab
kubectl --context kind-cri-lab -n default run nginx --image=nginx:1.30.9 --restart=Always
kubectl --context kind-cri-lab -n default wait --for=condition=Ready pod/nginx --timeout=180s
docker exec -it cri-lab-control-plane sh
```

마지막 줄은 리눅스 노드의 root 셸을 엽니다. 여기서 컨테이너를 실행하고 관리하는 프로그램이 컨테이너 런타임입니다. 이 노드에서는 containerd가 그 일을 합니다. `crictl`은 런타임에 직접 요청을 보냅니다.

`crictl pods`로 파드를 찾고 `crictl ps --pod`로 그 파드의 컨테이너만 고릅니다. `-q`는 ID만 보여 줍니다. 노드 셸에서 두 ID와 IP를 한 줄에 찍는 함수를 만듭니다.

```bash
show_nginx() {
  pod=$(crictl pods -q --state Ready --namespace '^default$' --name '^nginx$') || return
  [ -n "$pod" ] || return 1
  app=$(crictl ps -q --pod "$pod" --name '^nginx$') || return
  ip=$(crictl inspectp -o go-template --template '{{.status.network.ip}}' "$pod") || return
  printf '%s %s %s\n' "$pod" "$app" "$ip"
}
```

같은 노드 셸에서 함수를 실행합니다. 긴 ID 대신 예시 이름을, IP 대신 문서용 주소를 썼습니다. 아래는 CRI 명세와 위 함수의 출력 형식을 따른 예시입니다.

```console
$ show_nginx
sandbox-a nginx-a 192.0.2.10
```

첫 칸은 `crictl pods`의 `POD ID`입니다. 파드 안의 컨테이너들이 함께 쓸 실행 환경을 **파드 샌드박스**라고 합니다. `sandbox-a`는 이 샌드박스의 ID입니다.

둘째 칸의 `nginx-a`는 실행 중인 nginx 컨테이너의 ID입니다. 마지막 칸은 `inspectp`로 읽은 샌드박스의 IP입니다.

## 두 ID는 언제 생길까

노드마다 kubelet이라는 프로그램이 돕니다. 이 노드에 배정된 파드의 설정을 읽고 런타임에 컨테이너를 만들어 달라고 요청합니다.

kubelet과 런타임이 어떤 요청과 응답을 주고받을지 정한 규약이 CRI(Container Runtime Interface)입니다. 두 프로그램은 gRPC로 통신합니다. gRPC는 다른 프로그램의 함수를 호출하고 결과를 받는 방식입니다.

```seq
title: nginx를 처음 띄울 때 오가는 ID
actors: [kubelet, containerd]
msgs:
  - { from: kubelet, to: containerd, t: RunPodSandbox }
  - { note: 샌드박스 준비, at: containerd }
  - { from: containerd, to: kubelet, t: 샌드박스 ID, dash: true, tone: blue }
  - { gap: nginx 이미지 준비 }
  - { from: kubelet, to: containerd, t: CreateContainer, d: 샌드박스 ID를 보냅니다 }
  - { from: containerd, to: kubelet, t: 컨테이너 ID, dash: true, tone: green }
  - { from: kubelet, to: containerd, t: StartContainer, d: 컨테이너 ID를 보냅니다 }
```

`CreateContainer`를 요청할 때는 **어느 샌드박스에** nginx를 넣을지 알려 줍니다. 이때 받은 컨테이너 ID로 `StartContainer`를 요청해야 비로소 nginx가 실행됩니다.

파드에 로그를 모으는 컨테이너도 넣는다고 해 봅니다. kubelet은 같은 샌드박스 ID로 `CreateContainer`를 한 번 더 요청합니다. 로그 수집기에는 nginx와 다른 컨테이너 ID가 생깁니다.

## 파드는 nginx가 뜨기 전에 IP를 받습니다

containerd가 `RunPodSandbox` 요청을 받았을 때로 돌아가 봅니다. 여기서는 `hostNetwork: true`를 쓰지 않아 파드가 노드와 다른 자기 IP를 받는 경우를 다룹니다.

containerd는 먼저 파드의 네트워크 네임스페이스를 만듭니다. 리눅스에서 네트워크 장치와 IP 주소, 포트 등을 따로 관리하는 공간입니다. 여기에 네트워크 장치를 연결하고 IP를 붙이는 일은 CNI 플러그인이 맡습니다. CNI는 런타임이 네트워크 설정 프로그램을 부를 때 따르는 규약입니다.

이제 containerd가 이 네임스페이스 안에 `pause`라는 작은 컨테이너를 띄웁니다. 그 안의 프로세스는 거의 아무 일도 하지 않고 기다립니다. 나중에 들어온 nginx가 끝나도 `pause`는 계속 이 네임스페이스를 쓰고 있습니다.

```compare
title: 파드 전용 네트워크를 그대로 쓰고 nginx만 교체할 때
panels:
  - t: 교체 전
    sub: sandbox-a
    list:
      - 네트워크 네임스페이스 A
      - "IP 192.0.2.10"
      - pause 실행 중
      - nginx-a 실행 중
  - t: 교체 후
    tone: blue
    sub: sandbox-a
    list:
      - 네트워크 네임스페이스 A
      - "IP 192.0.2.10"
      - pause 실행 중
      - nginx-b 실행 중
```

새 nginx도 같은 네트워크 네임스페이스에 들어갑니다. IP는 이미 그 안의 네트워크 장치에 붙어 있습니다. **그래서 nginx를 다시 띄워도 IP를 새로 받을 필요가 없습니다.**

[샌드박스가 준비 상태가 아니거나 IP가 비어 있으면](https://github.com/kubernetes/kubernetes/blob/v1.38.0/pkg/kubelet/kuberuntime/util/util.go#L31-L69) kubelet은 샌드박스를 새로 만듭니다. 이때 샌드박스 안의 컨테이너도 모두 다시 만듭니다. IP는 달라질 수 있습니다.

## nginx가 떠 있는데 runc는 왜 안 보일까

[컨테이너 안에서 도는 nginx도 리눅스 프로세스입니다.](/posts/container-is-a-process/) 이 프로세스를 시작하는 프로그램이 runc입니다. 그런데 nginx가 잘 돌고 있을 때 노드에서 프로세스 목록을 보면 runc는 좀처럼 보이지 않습니다.

containerd는 샌드박스를 만들 때 shim이라는 관리 프로세스를 띄웁니다. containerd의 `io.containerd.runc.v2` 방식에서는 같은 파드의 컨테이너들을 한 shim이 맡습니다.

shim은 nginx를 시작할 때 runc를 부릅니다. 네트워크 네임스페이스는 앞서 containerd가 준비해 뒀습니다. runc는 nginx가 이 네임스페이스를 쓰도록 설정합니다. runc는 nginx를 시작한 뒤 종료하지만 shim은 계속 실행됩니다.

이름이 비슷해도 CRI의 `CreateContainer` 단계에서는 아직 `runc create`를 실행하지 않습니다. 이때 containerd는 컨테이너 설정과 파일 시스템을 준비해 둡니다. `runc create`와 `runc start`는 둘 다 그다음 `StartContainer` 요청을 처리할 때 실행합니다.

## nginx만 다시 띄워 두 ID와 IP를 비교합니다

앞에서 지정한 `--restart=Always` 덕분에 nginx가 정상 종료해도 kubelet은 컨테이너를 다시 띄웁니다. 파드를 지우지 않고 nginx만 종료해 봅니다.

> [!WARNING]
> 실습용 노드에서만 실행합니다. 앞의 출력에 두 ID와 IP가 모두 있는지 확인합니다. 아래 명령은 그때 `app`에 저장한 ID로 nginx 컨테이너 안에서 종료 신호를 보냅니다.

같은 노드 셸에서 실행합니다.

```bash
crictl exec "$app" nginx -s quit
```

잠시 뒤 같은 노드 셸에서 다시 조회합니다. 앞과 같이 CRI 명세와 함수의 출력 형식을 따른 예시입니다.

```console
$ show_nginx
sandbox-a nginx-b 192.0.2.10
```

`crictl ps`는 기본으로 실행 중인 컨테이너만 보여 줍니다. 둘째 칸이 비었으면 잠시 기다렸다가 다시 조회합니다. [컨테이너가 계속 종료되면 직전 로그를 확인합니다.](/posts/pod-status/)

둘째 칸만 `nginx-a`에서 `nginx-b`로 바뀌었습니다. 첫 칸이 여전히 `sandbox-a`이므로 새 nginx도 같은 샌드박스에서 실행 중입니다. 마지막 칸의 IP도 `192.0.2.10` 그대로입니다.

실습이 끝나면 노드 셸에서 `exit`로 나옵니다. 처음 연 터미널에서 `kind delete cluster --name cri-lab`을 실행해 노드 컨테이너와 접속 설정을 지웁니다.
