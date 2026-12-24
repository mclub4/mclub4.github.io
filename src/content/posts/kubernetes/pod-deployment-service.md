---
title: "Pod, Deployment, Service는 왜 따로 있을까"
description: "웹 서버를 새 버전으로 바꿔도 다른 프로그램이 같은 주소로 접속할 수 있는 이유를 파드 두 개로 살펴봅니다."
category: kubernetes
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Pod는 컨테이너를 묶어 실행하는 단위입니다."
  - "Deployment는 ReplicaSet을 만들어 파드 수를 맞추고 새 버전으로 교체합니다."
  - "Service는 파드가 바뀌어도 같은 이름과 주소로 접속할 수 있게 합니다."
tags: [Pod, Deployment, ReplicaSet, Service, 레이블, 셀렉터]
needs: [reconcile-loop]
next: [pod-status, probes, cluster-ip]
sources:
  - { t: "쿠버네티스 실습: Service로 애플리케이션 연결하기", u: "https://kubernetes.io/docs/tutorials/services/connect-applications-service/" }
  - { t: "쿠버네티스 문서: 파드의 수명", u: "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/" }
  - { t: "쿠버네티스 문서: Deployment", u: "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/" }
  - { t: "쿠버네티스 문서: 워크로드 종류", u: "https://kubernetes.io/docs/concepts/workloads/" }
  - { t: "쿠버네티스 소스: Service의 셀렉터로 파드를 찾는 부분", u: "https://github.com/kubernetes/kubernetes/blob/master/pkg/controller/endpointslice/endpointslice_controller.go" }
---

웹 서버 하나를 띄우려고 예제를 열었더니 설정 파일이 세 개나 있습니다. `pod.yaml`, `deployment.yaml`, `service.yaml`입니다. 셋 다 같은 웹 서버 얘기인데 왜 따로 적을까요?

파일이 세 개일 필요는 없습니다. 웹 서버를 몇 개 띄울지 적는 `deployment.yaml`에 실행 방법도 함께 적습니다. 그러면 `pod.yaml`은 따로 쓸 일이 없습니다.

## 웹 서버 주소가 두 개입니다

컨테이너에는 프로그램과 실행에 필요한 파일이 들어 있습니다. 쿠버네티스는 컨테이너를 하나 이상 묶어 파드(Pod) 단위로 띄웁니다. 파드 하나에 컨테이너가 여럿이면 같은 서버에서 IP 주소를 함께 씁니다. 그중 하나가 멈추면 그 컨테이너만 다시 시작할 수도 있습니다.

쿠버네티스에 명령을 보내는 도구가 `kubectl`입니다. 공식 실습에서 웹 서버 Nginx를 파드 두 개에 하나씩 띄운 뒤 주소를 조회한 결과입니다.

```console
$ kubectl get pods -l run=my-nginx -o wide
NAME                        READY   STATUS    RESTARTS   AGE   IP           NODE
my-nginx-3800858182-jr4a2   1/1     Running   0          13s   192.0.2.4    web-01
my-nginx-3800858182-kna2y   1/1     Running   0          13s   192.0.2.5    web-02
```

`-o wide`를 붙이면 오른쪽에 파드 주소(`IP`)와 파드가 뜬 서버(`NODE`)까지 나옵니다. 첫 번째 파드가 사라지면 누가 새로 띄워 줄까요? 그동안 `192.0.2.4`로 접속하던 프로그램은 이제 어디로 접속해야 할까요?

## 파드 두 개를 계속 띄워 두려면

Deployment에 원하는 파드 수를 `replicas: 2`로 적습니다. 그러면 Deployment가 ReplicaSet을 만듭니다. ReplicaSet은 파드 수를 세다가 하나가 사라지면 새로 하나를 만들어 채웁니다.

웹 서버를 새 버전으로 바꿀 때도 Deployment를 고칩니다. 파드를 만들 때 쓸 설정을 템플릿이라고 합니다. 여기서 실행할 프로그램을 담은 이미지의 버전을 바꾸면 새 ReplicaSet이 생깁니다.

```tree
title: 새 버전의 첫 파드가 뜨는 동안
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

파드를 새로 만들면 IP가 달라질 수 있습니다. 그래서 다른 프로그램이 접속할 이름과 주소를 Service에 따로 둡니다.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: my-nginx
spec:
  selector:
    run: my-nginx
  ports:
    - port: 80
```

```console
$ kubectl get svc my-nginx
NAME       TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)   AGE
my-nginx   ClusterIP   192.0.2.20   <none>        80/TCP    21s
```

`CLUSTER-IP`는 쿠버네티스 안에서 쓰는 Service의 주소입니다. 파드를 모두 교체해도 Service를 그대로 두면 이 주소는 바뀌지 않습니다. 새로 접속하면 요청을 받을 준비가 된 파드 중 하나로 연결됩니다. 같은 네임스페이스에 있는 파드는 `http://my-nginx`로 접속하면 됩니다. 네임스페이스는 쿠버네티스에서 이름을 구분하는 공간입니다.

## 파드가 둘 다 떠 있는데 연결이 안 된다면

맨 처음 명령에 붙인 `-l run=my-nginx`를 다시 봅니다. 파드에 붙이는 표시를 레이블(label)이라고 합니다. 여기서는 `run=my-nginx`입니다. `-l`은 이 표시가 붙은 파드만 골라 보여 달라는 뜻입니다.

Service도 같은 식으로 파드를 고릅니다. 고르는 조건을 셀렉터(selector)라고 합니다. 위 YAML에서 `name`과 `run`에 똑같이 `my-nginx`가 들어가서 헷갈리기 쉽습니다.

```compare
title: 파드에 run=my-nginx가 붙어 있을 때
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

왼쪽 예에서 Service의 `spec.selector`는 `app: my-nginx`입니다. 명령에서는 `kubectl get pods -l app=my-nginx`처럼 등호로 잇습니다. 파드가 하나도 안 나오면 Deployment의 **파드 템플릿**을 펼쳐 봅니다. 맨 위 `metadata.labels`는 Deployment 자체에 붙는 표시입니다. 파드에 붙는 표시는 `spec.template.metadata.labels`에 있습니다.

Deployment의 `spec.selector.matchLabels`도 이 템플릿의 레이블과 맞아야 합니다. 파드에 이미 `run=my-nginx`가 붙어 있다면 Service 쪽 조건을 `run: my-nginx`로 고칩니다.

## 파드를 서로 바꿔도 될까

웹 서버처럼 어느 파드가 요청을 받아도 된다면 Deployment가 잘 맞습니다. 파드를 어디에 띄울지, 언제 끝낼지에 따라 다른 방법도 있습니다.

| 종류 | 언제 쓰나 |
| --- | --- |
| StatefulSet | 파드를 교체해도 각자 쓰던 이름과 저장 공간을 이어 써야 할 때 |
| DaemonSet | 로그 수집기처럼 대상 서버마다 하나씩 띄울 때 |
| Job | 파일 변환처럼 작업을 마치면 끝낼 때 |
