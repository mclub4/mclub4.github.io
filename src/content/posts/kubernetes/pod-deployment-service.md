---
title: "Pod, Deployment, Service는 왜 따로 있을까"
description: "웹 서버를 새 버전으로 바꿔도 다른 프로그램이 같은 주소로 접속할 수 있는 이유를 파드 두 개로 살펴봅니다."
category: kubernetes
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Pod는 컨테이너를 묶어 실행하는 단위입니다."
  - "Deployment는 ReplicaSet을 만들어 파드 수를 맞추고 새 버전으로 교체합니다."
  - "기본 유형인 ClusterIP Service를 그대로 두면 파드가 바뀌어도 클러스터 안에서 같은 이름과 IP를 씁니다."
tags: [Pod, Deployment, ReplicaSet, Service, 레이블, 셀렉터]
needs: [reconcile-loop]
next: [label-selector, pod-status, probes, cluster-ip]
sources:
  - { t: "쿠버네티스 실습: Service로 애플리케이션 연결하기", u: "https://kubernetes.io/docs/tutorials/services/connect-applications-service/" }
  - { t: "쿠버네티스 문서: Deployment", u: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/" }
  - { t: "쿠버네티스 문서: Service", u: "https://kubernetes.io/docs/concepts/services-networking/service/" }
  - { t: "kubectl 문서: 조회할 열 지정하기", u: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_get/" }
  - { t: "kubectl 문서: 파드에서 명령 실행하기", u: "https://kubernetes.io/docs/reference/kubectl/generated/kubectl_exec/" }
---

웹 서버 하나를 띄우려고 예제를 열었더니 설정 파일이 세 개나 있습니다. `pod.yaml`, `deployment.yaml`, `service.yaml`입니다. 셋 다 같은 웹 서버 얘기인데 왜 따로 적을까요?

파일이 세 개일 필요는 없습니다. 웹 서버를 몇 개 띄울지 적는 Deployment에 실행 방법도 함께 적습니다. 그러면 `pod.yaml`은 따로 쓸 일이 없습니다.

## 웹 서버 주소가 두 개입니다

쿠버네티스는 컨테이너를 하나 이상 묶어 파드(Pod) 단위로 띄웁니다. 컨테이너에는 프로그램과 실행에 필요한 파일이 들어 있습니다. 한 파드 안의 컨테이너는 같은 서버에서 IP 주소를 함께 씁니다.

웹 서버 Nginx를 파드 두 개에 하나씩 띄워 봅니다. 파드를 만들 때 쓸 설정을 **파드 템플릿**이라고 합니다. 아래 Deployment에서 `template`이 그 부분입니다. `containers`에는 실행할 프로그램을 담은 이미지와 컨테이너 이름을 적습니다.

실습에는 이름을 IP로 바꿔 주는 DNS가 동작하는 리눅스 클러스터를 씁니다. 네임스페이스는 클러스터 안에서 자원 이름을 구분하는 공간입니다. 내 PC에서 쿠버네티스에 명령을 보내는 도구인 `kubectl`로 접속 대상을 확인합니다.

```bash
kubectl config get-contexts
kubectl get deploy,svc,pod
```

첫 명령의 출력에서 별표가 붙은 줄을 찾습니다. 클러스터와 네임스페이스가 실습용인지 확인합니다. 두 번째 명령 결과에 `my-nginx`가 들어간 이름이 보이면 실습을 멈춥니다. `default` 네임스페이스에서는 API 서버용 `kubernetes` Service가 보이는 게 정상입니다.

파드에 붙이는 표시를 레이블이라고 합니다. 그 표시로 파드를 고르는 조건이 셀렉터입니다. 아래에서 `run: my-nginx`가 나오는 세 곳을 봅니다.

내 PC에서 Deployment와 접속 주소를 제공할 Service를 한 번에 만듭니다. `---`가 두 설정을 나눕니다.

```bash
kubectl create -f - <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-nginx
spec:
  replicas: 2
  selector:
    matchLabels:
      run: my-nginx      # Deployment가 관리할 파드의 조건
  template:
    metadata:
      labels:
        run: my-nginx    # 파드에 붙일 레이블
    spec:
      containers:
        - name: nginx
          image: nginx:stable
---
apiVersion: v1
kind: Service
metadata:
  name: my-nginx
spec:
  selector:
    run: my-nginx        # Service가 연결할 파드의 조건
  ports:
    - port: 80
YAML
```

내 PC에서 배포가 끝날 때까지 기다린 뒤 파드 주소를 봅니다. 공식 실습과 Deployment 문서의 출력에서 일부 열을 생략했습니다. IP와 노드 이름은 예시용으로, Deployment 이름은 실습에 맞게 바꿨습니다.

```console
$ kubectl rollout status deployment/my-nginx
...
deployment "my-nginx" successfully rolled out
$ kubectl get pods -l run=my-nginx -o wide
NAME                        READY   STATUS    RESTARTS   AGE   IP           NODE     ...
my-nginx-3800858182-jr4a2   1/1     Running   0          13s   192.0.2.4    web-01   ...
my-nginx-3800858182-kna2y   1/1     Running   0          13s   192.0.2.5    web-02   ...
```

`-l run=my-nginx`는 이 레이블이 붙은 파드만 고릅니다. `-o wide`를 붙이면 파드 주소(`IP`)와 파드가 뜬 서버(`NODE`)도 나옵니다. 첫 번째 파드가 사라지면 `192.0.2.4`로 접속하던 프로그램은 어디로 접속해야 할까요?

## 파드 두 개를 계속 띄워 두려면

Deployment에 원하는 파드 수를 `replicas: 2`로 적었습니다. 그러면 Deployment가 ReplicaSet을 만듭니다. ReplicaSet은 파드 수를 세다가 하나가 사라지면 새로 하나를 만들어 채웁니다.

웹 서버를 새 버전으로 바꿀 때도 Deployment를 고칩니다. 파드 템플릿에서 이미지 버전을 바꾸면 새 ReplicaSet이 생깁니다.

```tree
title: 기본 교체 방식으로 새 버전의 첫 파드가 뜨는 동안
root:
  t: Deployment
  d: 목표 2개
  tone: ink
  children:
    - t: ReplicaSet
      d: 이전 버전
      children:
        - { t: 파드, d: 192.0.2.4 }
        - { t: 파드, d: 192.0.2.5 }
    - t: ReplicaSet
      d: 새 버전
      tone: blue
      children:
        - { t: 파드, d: 192.0.2.7, tone: blue }
```

파드 수를 두 개로 적었는데 그림에는 세 개가 있습니다. 기본 교체 방식에서는 새 파드가 준비될 때까지 이전 파드를 잠시 더 둘 수 있습니다. Deployment가 새 ReplicaSet의 파드 수를 늘리고 이전 쪽은 차츰 줄입니다.

## 접속할 주소는 그대로 둡니다

새 파드의 IP는 이전과 다를 수 있습니다. 기본 유형인 ClusterIP를 쓰면 Service에 클러스터 내부용 IP가 생깁니다. Service를 그대로 두면 파드를 모두 교체해도 이 IP는 바뀌지 않습니다.

같은 네임스페이스에서는 DNS가 Service 이름을 이 IP로 바꿔 줍니다. 새 연결은 요청을 받을 준비가 된 파드 중 하나로 갑니다.

내 PC에서 Service 주소를 조회합니다. 이어서 내 PC에서 `kubectl exec`로 웹 서버 파드 하나에 명령을 보냅니다. 파드 안의 `curl`은 웹 페이지를 요청하고, 내 PC의 `grep`은 제목 줄만 골라냅니다. 공식 실습의 IP를 문서용으로 바꾸고 Nginx 응답에서 제목만 남긴 예시입니다.

```console
$ kubectl get svc my-nginx -o custom-columns=CLUSTER-IP:.spec.clusterIP
CLUSTER-IP
198.51.100.20
$ kubectl exec deploy/my-nginx -- curl -sS http://my-nginx | grep '<title>'
<title>Welcome to nginx!</title>
```

내 PC에서 앞서 확인한 실습용 Deployment의 이미지를 `stable`에서 `mainline`으로 바꿉니다. 두 파드의 교체가 끝날 때까지 기다립니다.

```bash
kubectl set image deployment/my-nginx nginx=nginx:mainline &&
  kubectl rollout status deployment/my-nginx
```

이전 파드가 종료된 뒤 내 PC에서 두 종류의 주소를 다시 봅니다. 이번에도 `curl`은 웹 서버 파드 안에서 실행합니다. 공식 실습의 파드 교체 예와 Nginx 응답을 `kubectl` 출력 형식에 맞췄습니다. IP는 문서용 주소입니다.

```console
$ kubectl get pods -l run=my-nginx -o custom-columns=IP:.status.podIP
IP
192.0.2.7
192.0.2.8
$ kubectl get svc my-nginx -o custom-columns=CLUSTER-IP:.spec.clusterIP
CLUSTER-IP
198.51.100.20
$ kubectl exec deploy/my-nginx -- curl -sS http://my-nginx | grep '<title>'
<title>Welcome to nginx!</title>
```

이 예에서 파드 주소는 둘 다 바뀌었습니다. Service 주소는 여전히 `198.51.100.20`입니다. 파드 주소와 Service 주소는 서로 다른 대역에서 나옵니다. 같은 이름으로 다시 접속하니 새 파드에서도 Nginx가 답합니다.

## 파드가 둘 다 떠 있는데 연결이 안 된다면

Service의 셀렉터와 파드 템플릿의 레이블을 나란히 봅니다. 위 설정에서는 Service 이름과 `run` 값이 모두 `my-nginx`라서 헷갈리기 쉽습니다.

```compare
title: 파드에 run=my-nginx가 있고 app 레이블은 없을 때
panels:
  - t: 이름만 같을 때
    tone: red
    list:
      - "Service 이름은 `my-nginx`"
      - "셀렉터는 `app=my-nginx`"
    note: 파드에 app 레이블이 없어 둘 다 빠집니다.
  - t: 조건이 맞을 때
    tone: green
    list:
      - "Service 이름은 `web`"
      - "셀렉터는 `run=my-nginx`"
    note: 이름이 달라도 두 파드가 모두 조건에 맞습니다.
```

Deployment 맨 위의 `metadata.labels`는 Deployment 자체에 붙는 표시입니다. 파드에 붙는 표시는 `spec.template.metadata.labels`에 있습니다.

내 PC에서 실습용 Service의 조건을 봅니다. 위 실습대로 만들었다면 `run=my-nginx`가 나옵니다. 아래는 셀렉터를 `app=my-nginx`로 잘못 적었을 때(그림의 왼쪽)의 화면을 공식 실습의 출력 형식으로 나타낸 것입니다.

```console
$ kubectl describe svc my-nginx | grep '^Selector:'
Selector:            app=my-nginx
```

위처럼 `app=my-nginx`만 있을 때 내 PC에서 셀렉터를 바꿉니다.

```bash
kubectl set selector service my-nginx run=my-nginx
```

내 PC에서 조건을 다시 보고 파드 안에서 같은 이름으로 접속합니다. 공식 실습에서 셀렉터와 응답 제목만 뽑은 예시입니다.

```console
$ kubectl describe svc my-nginx | grep '^Selector:'
Selector:            run=my-nginx
$ kubectl exec deploy/my-nginx -- curl -sS http://my-nginx | grep '<title>'
<title>Welcome to nginx!</title>
```

실습을 마치면 내 PC에서 `kubectl delete deployment,service my-nginx`로 만든 두 자원을 지웁니다. 파드는 Deployment와 함께 지워집니다.
