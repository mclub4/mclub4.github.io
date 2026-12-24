---
title: "컨테이너를 다시 띄워도 파드 IP는 왜 그대로일까"
description: "nginx 하나를 띄웠는데 왜 ID가 두 개일까요? 노드에서 crictl로 파드와 컨테이너를 따로 조회해 봅니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "kubelet은 CRI라는 규약에 따라 containerd에 파드의 실행 환경부터 준비해 달라고 요청합니다."
  - "containerd는 파드의 네트워크를 먼저 설정하고, 그 안에서 앱을 실행할 때는 shim을 거쳐 runc를 부릅니다."
  - "같은 파드에서 앱 컨테이너만 다시 만들면 컨테이너 ID는 바뀌어도 파드의 네트워크와 IP는 그대로입니다."
tags: [kubelet, CRI, containerd, runc, crictl, dockershim]
needs: [container-is-a-process]
next: [pod-status]
sources:
  - { t: "쿠버네티스 공식 실습, crictl로 노드 살펴보기", u: "https://kubernetes.io/docs/tasks/debug/debug-cluster/crictl/" }
  - { t: "쿠버네티스, kubelet과 런타임 사이의 CRI", u: "https://kubernetes.io/docs/concepts/containers/cri/" }
  - { t: "containerd 소스 문서, 파드 네트워크와 pause 컨테이너", u: "https://github.com/containerd/containerd/blob/main/docs/cri/architecture.md" }
  - { t: "containerd Runtime V2, shim과 runc가 맡은 일", u: "https://containerd.io/docs/main/runtime-v2/" }
  - { t: "쿠버네티스, dockershim 제거와 기존 이미지", u: "https://kubernetes.io/blog/2022/02/17/dockershim-faq/" }
---

웹 서버 nginx가 꺼졌다가 다시 떴습니다. 컨테이너를 새로 만들면서 식별자(ID)도 바뀌었습니다. 그런데 웹 서버가 쓰던 IP 주소는 그대로입니다. 우연히 같은 주소를 다시 받았을까요?

## nginx 하나에 ID가 두 개입니다

쿠버네티스에서 컨테이너를 묶어 실행하는 단위가 파드입니다. 파드를 실행하는 컴퓨터를 노드라고 합니다. nginx 컨테이너 하나만 든 파드를 노드에서 찾아봅니다.

노드에서 컨테이너를 실행하고 관리하는 프로그램을 컨테이너 런타임이라고 합니다. 런타임에 직접 물어보는 명령이 `crictl`입니다. 쿠버네티스 공식 실습의 출력에서 nginx가 있는 줄의 첫 칸만 골랐습니다.

```console
$ sudo crictl pods | awk '/nginx/ {print $1}'
4dccb216c4adb
$ sudo crictl ps | awk '/nginx/ {print $1}'
87d3992f84f74
```

두 줄 다 ID의 앞부분입니다. 아래쪽 `87d3992f84f74`는 nginx 컨테이너를 가리킵니다. 위쪽 `4dccb216c4adb`는 무엇을 가리킬까요?

파드 안의 컨테이너들이 함께 쓸 실행 환경을 **파드 샌드박스**라고 합니다. 여기에는 파드의 네트워크도 들어갑니다. `crictl pods`의 첫 칸인 `POD ID`가 바로 이 샌드박스의 ID입니다.

## 두 ID는 언제 생길까

노드마다 kubelet이라는 프로그램이 돕니다. 이 노드에 배정된 파드의 설정을 읽고 런타임에 컨테이너를 만들어 달라고 요청합니다. 여기서는 리눅스 노드에서 런타임으로 containerd를 씁니다.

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

파드에 로그를 모으는 컨테이너도 넣으면 어떻게 될까요? kubelet은 같은 샌드박스 ID로 `CreateContainer`를 한 번 더 요청합니다. 로그 수집기에는 nginx와 다른 컨테이너 ID가 생깁니다.

## 파드는 nginx가 뜨기 전에 IP를 받습니다

containerd가 `RunPodSandbox` 요청을 받았을 때로 돌아가 봅니다. 여기서는 노드와 별도로 파드가 자기 IP를 받는 경우를 다룹니다.

containerd는 먼저 파드의 네트워크 네임스페이스를 만듭니다. 리눅스에서 네트워크 장치와 IP 주소, 포트 등을 따로 관리하는 공간입니다. 여기에 네트워크 장치를 연결하고 IP를 붙이는 일은 CNI 플러그인이 맡습니다. CNI는 런타임이 네트워크 설정 프로그램을 부를 때 따르는 규약입니다.

이제 containerd가 이 네임스페이스 안에 `pause`라는 작은 컨테이너를 띄웁니다. 그 안의 프로세스는 거의 아무 일도 하지 않고 기다립니다. 나중에 들어온 nginx가 끝나도 `pause`는 계속 이 네임스페이스를 쓰고 있습니다.

샌드박스를 그대로 두고 nginx 컨테이너만 새로 만들 수 있습니다. 새 nginx도 같은 네트워크 네임스페이스에 들어갑니다. **IP를 다시 받을 일이 없습니다.** 샌드박스까지 새로 만들면 그때는 IP가 달라질 수 있습니다.

## nginx가 떠 있는데 runc는 왜 안 보일까

[컨테이너 안에서 도는 nginx도 리눅스 프로세스입니다.](/posts/container-is-a-process/) 이 프로세스를 시작하는 프로그램이 runc입니다. 그런데 nginx가 잘 돌고 있을 때 노드에서 프로세스 목록을 보면 runc는 좀처럼 보이지 않습니다.

containerd는 샌드박스를 만들 때 shim이라는 관리 프로세스를 띄웁니다. containerd의 `io.containerd.runc.v2` 방식에서는 같은 파드의 컨테이너들을 한 shim이 맡습니다.

nginx를 시작해 달라는 요청이 오면 shim이 runc를 부릅니다. runc는 설정에 따라 새 네임스페이스를 만들거나 앞서 준비한 네임스페이스에 들어갑니다. CPU와 메모리 한도를 적용할 cgroup도 설정합니다.

```compare
title: nginx를 시작한 뒤에도 남는 프로세스
panels:
  - t: runc
    sub: 실행 준비와 시작을 따로 요청합니다
    steps:
      - runc create | 실행 환경을 준비하고 종료
      - runc start | nginx 실행을 허용하고 종료
  - t: shim
    tone: blue
    sub: nginx가 실행되는 동안에도 남습니다
    steps:
      - 실행 중 | 표준 출력과 표준 오류를 관리
      - 종료 시 | 종료 코드를 containerd에 전달
```

그럼 kubelet이 `CreateContainer`를 요청할 때 `runc create`가 실행될까요? 이때 containerd는 컨테이너 설정과 파일 시스템을 준비해 둡니다. `runc create`와 `runc start`는 둘 다 그다음 `StartContainer` 요청을 처리할 때 실행합니다.

## 노드에서 두 ID를 짝지어 봅니다

앞에서는 이름에 nginx가 들어간 줄을 골랐습니다. 같은 노드에 nginx 파드가 여럿이면 이름만 보고 두 줄을 짝짓기 어렵습니다. 이때는 `crictl ps`의 `--pod` 뒤에 샌드박스 ID를 넣습니다. 아래 두 ID는 각자 노드에서 찾은 값으로 바꿉니다.

```bash
sudo crictl ps -a --pod 4dccb216c4adb
sudo crictl inspect 87d3992f84f74
```

`ps`는 실행 중인 컨테이너를 보여 줍니다. `-a`를 붙이면 이미 끝났어도 아직 지우지 않은 컨테이너까지 나옵니다. 같은 이름으로 여러 줄이 나오면 `ATTEMPT`가 몇 번째 시도인지 알려 줍니다. 첫 시도는 0입니다.

`inspect`에는 그중 살펴볼 행의 `CONTAINER ID`를 넣습니다. 종료한 컨테이너라면 `status.startedAt`과 `status.finishedAt`을 비교해 봅니다. 두 시각의 차이가 그때 nginx가 돌았던 시간입니다. [종료 이유와 직전 로그를 확인하는 법](/posts/pod-status/)은 파드 상태를 다룬 글에 있습니다.

## Docker로 만든 이미지도 쓸 수 있을까

Docker로 쿠버네티스 노드를 띄우는 실습 도구가 kind입니다. 노드 이름이 `kind-control-plane`이라면 `docker exec -it kind-control-plane sh`로 들어갑니다. 노드 안의 root 셸에서는 위 명령을 `sudo` 없이 실행합니다.

바깥에서 Docker가 띄운 컨테이너는 노드입니다. 그 안에서 nginx를 띄우는 일은 containerd가 맡습니다. 그래서 바깥의 `docker ps`에는 노드가 보이고, 안쪽의 `crictl ps`에는 nginx가 보입니다.

예전에는 kubelet이 Docker Engine에 컨테이너 실행을 맡길 수도 있었습니다. Docker Engine은 CRI를 지원하지 않아 kubelet 안의 dockershim이 요청을 바꿔 전달했습니다. 쿠버네티스 **1.24부터** 이 내장 dockershim이 빠졌습니다.

containerd를 쓰는 노드에서는 kubelet이 곧바로 containerd에 요청합니다. `docker build`로 만든 이미지는 containerd에서도 그대로 쓸 수 있습니다.
