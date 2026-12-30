---
title: "쿠버네티스는 왜 명령 대신 원하는 상태를 받을까"
description: "docker run으로 띄운 컨테이너는 서버가 꺼지면 누가 다시 띄울까요. Borg와 Omega에서 온 쿠버네티스의 설계를 따라갑니다."
category: kubernetes
level: 1
date: 2026-12-30
checked: 2026-12-30
tldr:
  - "docker run은 실행한 순간 한 서버에 컨테이너를 띄우는 명령입니다. 쿠버네티스는 replicas: 3 같은 원하는 상태를 API 서버에 저장하고, 컨트롤러가 지금 상태와의 차이를 계속 줄입니다."
  - "이 구조는 Google의 Borg와 Omega에서 왔습니다. 쿠버네티스는 저장소에 닿는 길을 API 서버로 모으고, 번호 대신 라벨로 묶고, 파드마다 IP를 주도록 바꿨습니다."
  - "서버 몇 대에서 사람이 다시 띄워도 되는 서비스라면 스크립트로도 충분할 수 있습니다. 노드가 꺼져도 자동으로 옮겨야 하면 이 구조가 값어치를 합니다. 파드에 따로 정하지 않으면 노드 문제가 감지되고 5분 뒤에야 그 노드의 파드를 내보내고 새로 만듭니다."
tags: [쿠버네티스, Borg, Omega, 원하는 상태, 컨트롤러, 선언형]
needs: [container-history, reconcile-loop]
next: [pod-deployment-service, crd-operator, etcd-watch]
sources:
  - { t: "Verma 외, Large-scale cluster management at Google with Borg (EuroSys 2015)", u: "https://research.google/pubs/pub43438/" }
  - { t: "Schwarzkopf 외, Omega (EuroSys 2013)", u: "https://research.google/pubs/omega-flexible-scalable-schedulers-for-large-compute-clusters/" }
  - { t: "Burns 외, Borg, Omega, and Kubernetes (ACM Queue 2016)", u: "https://queue.acm.org/detail.cfm?id=2898444" }
  - { t: "쿠버네티스 블로그, 10 Years of Kubernetes (2024-06-06)", u: "https://kubernetes.io/blog/2024/06/06/10-years-of-kubernetes/" }
  - { t: "쿠버네티스 문서, 객체의 spec과 status", u: "https://kubernetes.io/docs/concepts/overview/working-with-objects/" }
---

서버 세 대에 `docker run`으로 컨테이너를 띄워 쓰는 팀이 있습니다. 새벽에 `web-02`가 꺼졌습니다. 그 서버에서 무엇이 몇 개 돌고 있었는지, 어디에 다시 띄워야 하는지는 명령을 친 사람의 기억에만 있습니다.

쿠버네티스는 이런 명령 대신 `replicas: 3` 같은 원하는 상태를 받습니다. 그 설계가 어디서 왔는지 따라가면, 언제 스크립트로 충분하고 언제 쿠버네티스가 값어치를 하는지 판단할 수 있습니다.

## 명령은 실행한 그 순간만 맞습니다

`docker run`은 지금 이 서버에 컨테이너 하나를 띄우라는 명령입니다. 실행이 끝나면 할 일을 다 했습니다. 나중에 서버가 꺼져도 명령이 다시 실행되지는 않습니다. 웹 서버가 늘 세 개 있어야 한다는 뜻은 어디에도 적혀 있지 않습니다.

쿠버네티스에서는 그 뜻을 API 서버에 적습니다. API 서버는 클러스터의 설정과 상태를 읽고 쓰는 창구입니다. [공식 문서](https://kubernetes.io/docs/concepts/overview/working-with-objects/)는 쿠버네티스 객체를 "의도의 기록"이라고 부릅니다. `spec`에는 원하는 상태를, `status`에는 지금 상태를 담습니다. Deployment의 `spec`에 복제본 3개를 적었는데 하나가 실패했다고 해 봅니다. 쿠버네티스는 `spec`과 `status`의 차이를 보고 새 것을 띄웁니다.

이 차이를 계속 줄이는 프로그램을 컨트롤러라고 합니다. 지운 파드가 다시 생기는 과정은 [조정 루프 글](/posts/reconcile-loop/)에서 직접 볼 수 있습니다.

```compare
title: 서버 web-02가 꺼진 뒤
panels:
  - t: 명령으로 띄웠을 때
    tone: red
    sub: "`docker run`을 세 번"
    steps:
      - web-02 꺼짐 | 컨테이너 하나가 사라집니다
      - 아무 일도 없음 | 명령은 이미 끝났습니다
      - 사람이 다시 실행 | 무엇을 어디에 띄울지 찾습니다
  - t: 원하는 상태를 적었을 때
    tone: green
    sub: "`replicas: 3`"
    steps:
      - web-02 꺼짐 | 5분 뒤 그 파드를 내보냅니다
      - 컨트롤러가 셈 | 3이어야 하는데 2입니다
      - 새 파드 생성 | 다른 노드에 배정됩니다
    note: 5분은 파드에 따로 정하지 않았을 때의 기본값입니다.
```

파드에 따로 정하지 않았다면 [기본값](https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/)으로 노드 문제가 감지된 뒤 5분 동안 파드가 그 노드에 묶여 있습니다. 그 뒤 파드가 노드에서 쫓겨나면 컨트롤러가 다른 노드에 새 파드를 만듭니다.

## 뿌리는 Google의 Borg와 Omega입니다

Borg는 Google 안에서 쓰는 클러스터 관리 시스템입니다. [EuroSys 2015 논문](https://research.google/pubs/pub43438/)에 따르면 Borg는 수십만 개의 작업을 돌리고, 클러스터 하나가 많게는 수만 대입니다. 사용자는 선언형 명세 언어로 작업을 적습니다. 선언형은 거쳐 갈 순서 대신 도달할 결과를 적는 방식입니다.

[Omega](https://research.google/pubs/omega-flexible-scalable-schedulers-for-large-compute-clusters/)는 Borg 뒤에 만든 시스템으로, 2013년에 논문이 나왔습니다. 스케줄러는 컨테이너를 놓을 서버를 고르는 프로그램입니다. Omega에서는 스케줄러 여럿이 클러스터 상태를 함께 보고 동시에 고칩니다. 미리 잠그지 않고 고친 뒤 부딪히면 그때 처리하는 방식을 낙관적 동시성 제어라고 합니다.

Borg, Omega, 쿠버네티스를 만든 Google 엔지니어들이 쓴 [ACM Queue 글(2016)](https://queue.acm.org/detail.cfm?id=2898444)은 세 시스템이 조정 루프를 함께 쓴다고 적습니다. 원하는 상태와 관찰한 상태를 견주고 둘을 맞추는 쪽으로 움직이는 방식입니다. 동작이 관찰에 근거하므로 컨트롤러가 죽었다 다시 떠도 하던 일을 이어 갑니다.

## 쿠버네티스가 바꾼 것

같은 글은 쿠버네티스가 앞의 두 시스템과 다르게 만든 점도 적습니다.

| 무엇을 | Borg나 Omega | 쿠버네티스 |
| --- | --- | --- |
| 상태를 읽고 쓰는 길 | Omega는 구성 요소가 저장소를 직접 읽고 씀 | 모두 API 서버를 거침. 서버가 검사와 기본값, 판 관리를 맡음 |
| 같은 일을 하는 컨테이너 묶기 | Borg의 job은 0번부터 번호가 붙은 task 목록 | 키와 값으로 된 라벨로 고름 |
| 네트워크 | Borg는 호스트 IP를 함께 쓰고 포트를 나눠 줌 | 파드마다 IP |

파드마다 IP가 있으니 앱은 HTTP의 80처럼 잘 알려진 포트를 그대로 씁니다. Borg와 Omega는 Google 안에서만 쓰는 시스템이었고, 쿠버네티스는 오픈 소스입니다. 파드와 라벨이 어떻게 이어지는지는 [Pod, Deployment, Service 글](/posts/pod-deployment-service/)에 있습니다.

## 2014년에 공개됐습니다

Borg와 Omega를 알던 Google 엔지니어들은 Docker로 컨테이너가 퍼지는 것을 봤습니다. [쿠버네티스 블로그](https://kubernetes.io/blog/2024/06/06/10-years-of-kubernetes/)는 그들이 오픈 소스 오케스트레이션 시스템이 필요하다고 봤다고 적습니다. 오케스트레이션은 여러 서버에 컨테이너를 배치하고 다시 띄우는 일입니다. Docker가 무엇을 바꿨는지는 [컨테이너 배경 글](/posts/container-history/)에 있습니다.

```timeline
title: 쿠버네티스가 나오고 자리 잡기까지
events:
  - at: 2014년 6월 6일
    t: 첫 커밋
  - at: 2014년 6월 10일
    t: Eric Brewer가 DockerCon 기조연설에서 공개
  - at: 2015년 7월 21일
    t: 1.0, CNCF에 넘긴다고 발표
    tone: blue
  - at: 2016년 3월 10일
    t: CNCF에 정식 합류
  - at: 2016년 7월 14일
    t: Docker 1.12에 swarm 모드
  - at: 2017년 10월 17일
    t: Docker가 자기 제품에 쿠버네티스를 넣기로 발표
    tone: green
```

CNCF는 Linux Foundation 아래의 재단입니다. 합류 날짜는 [CNCF 블로그](https://www.cncf.io/blog/2024/06/07/kubernetes-is-ten-years-old/)에 있습니다. Docker는 따로 설치하는 도구인 Swarm의 [1.0을 2015년 10월](https://github.com/docker-archive/classicswarm/blob/master/CHANGELOG.md)에 냈고, [1.12](https://github.com/moby/moby/blob/v1.12.0/CHANGELOG.md)에서 swarm 모드를 Docker 엔진에 넣었습니다. Docker는 [2017년 발표](https://prnewswire.com/news-releases/docker-announces-enhancements-to-the-docker-platform-to-simplify-and-advance-the-management-of-kubernetes-for-enterprise-it-300537683.html)에서 쿠버네티스를 Swarm과 나란히 고를 수 있게 한다고 밝혔습니다. UC 버클리 연구진이 [NSDI 2011 논문](https://www.usenix.org/conference/nsdi11/mesos-platform-fine-grained-resource-sharing-data-center)으로 발표한 Apache Mesos는 2025년 8월 은퇴가 결정됐습니다. 지금은 은퇴한 프로젝트를 보관하는 [Apache Attic](https://attic.apache.org/projects/mesos.html)에 있습니다. 쿠버네티스가 남은 이유는 출처마다 설명이 달라서 여기서는 사실만 적습니다.

## 스크립트로 충분할 때도 있습니다

아래는 앞의 사실에서 이끈 판단입니다. 원하는 상태를 적는 구조는 서버가 꺼졌을 때 다시 띄우는 일을 사람 대신 컨트롤러에 맡깁니다. 대신 API 서버와 etcd, 컨트롤러 같은 [구성 요소](https://kubernetes.io/docs/concepts/architecture/)를 함께 운영해야 합니다.

서버가 한두 대이고 꺼졌을 때 사람이 다시 띄워도 되는 서비스라면 `docker run` 스크립트로 충분합니다. 노드가 꺼져도 다른 노드로 자동으로 옮겨야 하거나, 여러 팀이 같은 서버들에 배포한다면 원하는 상태를 API에 적는 구조가 값어치를 합니다. 내가 정한 상태를 맞추는 컨트롤러를 직접 만드는 법은 [CRD와 Operator 글](/posts/crd-operator/)에서 이어집니다.
