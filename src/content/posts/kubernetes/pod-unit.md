---
title: "컨테이너 하나만 띄우는데 파드는 왜 필요할까"
description: "nginx 하나를 띄우는 설정에서 파드 이름과 컨테이너 이름을 구분하고, nginx가 다시 떴을 때 같은 파드인지 확인합니다."
category: kubernetes
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "쿠버네티스는 컨테이너가 하나여도 파드 단위로 서버를 배정하고 네트워크를 준비합니다."
  - "컨테이너만 다시 시작하면 파드의 고유 식별자(UID)는 그대로입니다. 파드를 새로 만들면 이름이 같아도 UID가 달라집니다."
tags: [쿠버네티스, 파드, Pod, 컨테이너, UID, kubectl]
needs: [container-is-a-process]
next: [reconcile-loop, pod-pair]
sources:
  - { t: "쿠버네티스 v1.38, 파드와 컨테이너의 네트워크", u: "https://kubernetes.io/docs/concepts/workloads/pods/" }
  - { t: "쿠버네티스 v1.38, 파드의 수명과 컨테이너 재시작", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/" }
  - { t: "쿠버네티스 Pod API, nodeName과 restartCount", u: "https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/" }
  - { t: "쿠버네티스 공식 실습, 실행 중인 nginx 파드의 YAML 출력", u: "https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/" }
  - { t: "KWOK 공식 실습, 모의 노드와 파드 상태", u: "https://kwok.sigs.k8s.io/docs/user/kwok-manage-nodes-and-pods/" }
---

웹 서버 nginx를 컨테이너 하나로 띄우려고 합니다. 쿠버네티스 설정 파일을 열어 보니 `name`이 두 번 나옵니다. 위에는 `web`, 아래에는 `nginx`라고 적혀 있습니다.

## 어느 이름으로 조회할까

파드를 조회할 때는 **`web`**을 씁니다. 파드(Pod)는 쿠버네티스가 컨테이너를 하나 이상 묶어 서버에 배치하는 단위입니다.

YAML은 들여쓰기로 어느 항목이 어디에 속하는지 나타내는 형식입니다. 내 PC의 Bash에서 빈 작업 폴더를 만들고 그 안에 설정을 `pod.yaml`로 저장합니다.

```bash
work=$(mktemp -d /tmp/pod-unit.XXXXXXXX) && cd "$work" &&
cat > pod.yaml <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  containers:
    - name: nginx
      image: nginx:stable
EOF
```

`kind: Pod`는 쿠버네티스에 파드를 만들어 달라는 뜻입니다. 파드를 구별할 정보는 `metadata`에 적습니다. 그 아래의 `name`을 가리킬 때는 점으로 이어서 `metadata.name`이라고 씁니다. 여기서는 `web`입니다.

`spec`에는 이 파드를 어떻게 실행할지 적습니다. 컨테이너 목록인 `spec.containers`에서 `-`로 시작하는 항목은 하나뿐입니다. 그 안의 `name`에는 컨테이너 이름을, `image`에는 실행할 이미지 이름을 적습니다. 여기서는 컨테이너 이름이 `nginx`, 이미지가 `nginx:stable`입니다. 콜론 뒤의 `stable`은 받을 이미지 판을 고르는 태그입니다.

## 설정에 없던 서버 이름이 생깁니다

파드를 실행하는 서버를 노드라고 합니다. 위 파일에는 어느 노드에서 nginx를 띄울지 적지 않았습니다.

쿠버네티스가 관리하는 서버 묶음을 클러스터라고 합니다. 실습에는 노드와 파드의 상태를 흉내 내는 KWOK 모의 클러스터를 씁니다.

내 PC에 모의 클러스터를 관리할 [`kwokctl`](https://kwok.sigs.k8s.io/docs/user/installation/)과 쿠버네티스에 요청을 보낼 `kubectl`을 설치합니다. Docker도 설치하고 켜 둡니다.

앞서 작업 폴더를 만든 터미널에서 [`kwokctl get clusters`](https://kwok.sigs.k8s.io/docs/user/kwokctl-manage-cluster/)로 목록을 봅니다. `pod-unit`이 없을 때만 같은 폴더에서 아래 명령을 실행합니다.

```bash
export KUBECONFIG="$work/config" &&
kwokctl create cluster --name pod-unit --runtime docker \
  --kubeconfig "$KUBECONFIG" --wait 1m &&
kwokctl scale node --name pod-unit --replicas 1 &&
kubectl create -f pod.yaml &&
kubectl wait --for=condition=Ready pod/web
```

`KUBECONFIG`로 실습용 접속 정보를 저장할 파일을 따로 지정했습니다. 모의 노드를 한 대 만들고 `web` 파드를 등록한 뒤 준비가 끝날 때까지 기다립니다.

같은 Bash에서 `-o yaml`을 붙여 명령을 실행합니다. 그러면 파드 정보가 설정 파일과 같은 형식으로 나옵니다. 아래 명령은 KWOK 모의 클러스터(쿠버네티스 v1.38.0)에서 실행했습니다. 출력에서 필요한 줄만 추렸습니다.

```console
$ kubectl get pod web -o yaml
...
metadata:
  ...
  name: web
  ...
  uid: 89932584-0be6-488b-a601-15e28cff5bdd
spec:
  containers:
  - image: nginx:stable
    ...
    name: nginx
    ...
  nodeName: node-000000
  ...
  restartPolicy: Always
  ...
status:
  ...
  containerStatuses:
  - image: nginx:stable
    ...
    name: nginx
    ...
    restartCount: 0
    ...
  phase: Running
  ...
```

`nodeName`은 `image`보다 왼쪽에 있고 `containers`와 들여쓰기가 같습니다. 쿠버네티스는 **파드 전체에 노드 한 대를 배정합니다.** 목록에 컨테이너가 둘 있어도 둘 다 `spec.nodeName`에 적힌 노드에서 실행합니다.

`status`에는 마지막으로 보고받은 상태가 담깁니다. KWOK 실습에서 `phase`에 나온 `Running`은 모의 상태입니다. 실제로 nginx가 떠서 웹 요청을 받지는 않습니다.

## 같은 노드에 있으면 localhost로 통할까

nginx 옆에 웹 페이지가 잘 열리는지 점검하는 프로그램을 다른 컨테이너로 띄웠다고 해 봅니다. `localhost`는 자기 자신을 가리키는 이름이고, 점검 프로그램이 `localhost`로 접속할 때 ‘자기 자신’의 범위는 파드입니다.

```compare
title: 같은 노드에서 localhost로 접속하면
desc: 파드마다 네트워크가 따로 있고 파드 A의 웹 서버는 localhost로 오는 요청을 받습니다.
panels:
  - t: 한 파드에 둘
    tone: blue
    steps:
      - 점검 컨테이너 | 파드 A
      - localhost | 파드 A의 웹 서버에 연결
  - t: 파드마다 하나
    steps:
      - 점검 컨테이너 | 파드 B
      - localhost | 파드 B 안에서만 찾음
    note: 파드 A의 웹 서버에는 닿지 않습니다.
```

쿠버네티스는 두 프로그램이 한 컴퓨터에서처럼 통신할 수 있도록 [파드 단위로 네트워크를 준비합니다](/posts/cri-runtime/). 같은 파드에서는 IP 주소도, 그 주소에서 프로그램을 구분하는 포트 번호도 함께 씁니다. 두 컨테이너를 실제로 띄워 보는 실습은 [파드 안의 두 컨테이너 글](/posts/pod-pair/)에 있습니다.

## nginx가 다시 떴을 때는 UID를 봅니다

처음처럼 nginx 하나만 든 파드로 돌아가 봅니다. nginx가 끝나도 **어디서 무엇을 실행할지**는 파드에 남아 있습니다. `spec.nodeName`과 `spec.containers`입니다.

위 파일에는 재시작 방법을 적지 않아 `spec.restartPolicy`에 기본값 `Always`가 들어갔습니다. 실제 노드가 정상이고 파드를 종료하는 중이 아니라면 nginx가 정상 종료해도 컨테이너를 다시 띄웁니다.

UID는 쿠버네티스가 파드마다 붙이는 고유 식별자입니다. UID가 같으면 같은 파드이고, 달라졌다면 이름이 `web`이어도 새 파드입니다. 한 번 노드에 배정된 파드는 다른 노드로 옮겨 가지 않으므로, 다른 노드에서 실행하려면 새 파드가 필요합니다.

KWOK 클러스터에서도 새 파드의 UID를 볼 수 있습니다. 같은 Bash에서 UID를 출력하고, 파드를 지운 뒤 같은 파일로 다시 만들어 UID를 한 번 더 출력합니다.

```bash
kubectl get pod web -o jsonpath='{.metadata.uid}{"\n"}'
kubectl delete pod web
kubectl create -f pod.yaml
kubectl get pod web -o jsonpath='{.metadata.uid}{"\n"}'
```

두 줄의 UID가 다릅니다. 이름과 설정이 같아도 쿠버네티스에게는 새 파드입니다.

컨테이너만 다시 뜬 경우는 실제 nginx가 도는 클러스터에서 봐야 합니다. UID가 그대로이고 `status.containerStatuses`의 `nginx` 항목에서 0이던 `restartCount`가 늘었다면, 그 파드 안에서 nginx 컨테이너가 다시 시작된 것입니다.

`Always`는 이 파드 안에서 컨테이너를 언제 다시 띄울지 정합니다. 실습처럼 파드만 따로 만들었다면 [파드 수를 유지할 프로그램](/posts/reconcile-loop/)이 없어서 `web`을 지워도 새 파드가 생기지 않습니다.

실습이 끝나면 같은 Bash에서 `kwokctl get clusters`로 방금 만든 이름을 확인하고, 아래 명령으로 실습용 클러스터를 지웁니다.

```bash
kwokctl delete cluster --name pod-unit --kubeconfig "$KUBECONFIG"
```
