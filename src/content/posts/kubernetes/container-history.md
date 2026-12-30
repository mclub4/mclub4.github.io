---
title: "chroot부터 Docker까지, 컨테이너는 왜 2013년에야 퍼졌을까"
description: "프로세스를 가두는 기술은 1979년부터 있었습니다. 2013년에 새로 생긴 것은 격리가 아니라 이미지를 만들고 주고받는 방법이었습니다."
category: kubernetes
level: 1
date: 2026-12-30
checked: 2026-12-30
tldr:
  - "프로세스가 보는 파일과 프로세스를 좁히는 기술은 1979년 유닉스 7판의 chroot부터 FreeBSD jail, Solaris Zones, 리눅스 namespace와 cgroup까지 이미 있었습니다."
  - "2013년 Docker가 새로 더한 것은 레이어로 된 이미지, 레지스트리에 올리고 받는 push와 pull, Dockerfile 빌드였습니다. 격리는 리눅스 커널 기능을 그대로 썼습니다."
  - "2017년 OCI가 이미지와 런타임 형식을 표준으로 냈습니다. OCI 형식을 따르는 이미지라면 docker build로 만들었어도 쿠버네티스의 다른 런타임에서 다시 만들지 않고 실행합니다."
tags: [컨테이너, Docker, OCI, chroot, namespace, cgroup]
needs: [container-is-a-process]
next: [kubernetes-origin, image-layers, image-digest]
sources:
  - { t: "유닉스 7판 소스의 매뉴얼, chdir(2)와 chroot", u: "https://www.tuhs.org/cgi-bin/utree.pl?file=V7/usr/man/man2/chdir.2" }
  - { t: "LWN, Namespaces in operation part 1 (2013-01)", u: "https://lwn.net/Articles/531114/" }
  - { t: "Docker 변경 기록, 0.1.0부터 1.0.0까지 (v1.0.0 태그)", u: "https://github.com/moby/moby/blob/v1.0.0/CHANGELOG.md" }
  - { t: "OCI 설립 발표문 (2015-06-22)", u: "https://opencontainers.org/posts/announcements/2015-06-20-industry-leaders-unite-to-create-project-for-open-container-standard/" }
  - { t: "쿠버네티스 블로그, Docker로 만든 이미지와 OCI (2020-12-02)", u: "https://kubernetes.io/blog/2020/12/02/dont-panic-kubernetes-and-docker/" }
---

쿠버네티스 노드의 컨테이너 런타임을 Docker Engine에서 containerd로 바꾸자는 안건이 올라왔습니다. 컨테이너 런타임은 노드에서 컨테이너를 만들고 실행하는 프로그램입니다. 팀의 이미지는 모두 `docker build`로 만들었습니다. 런타임을 바꾸면 이미지도 다시 만들어야 할까요?

프로세스를 가두는 기술은 1979년에 이미 있었는데, 컨테이너로 배포하는 방식이 널리 퍼진 것은 2013년 Docker가 나온 뒤입니다. 그 사이를 따라가면 커널이 맡는 격리와 이미지라는 배포 형식을 나눠 볼 수 있고, 위 질문의 답도 나옵니다.

## 가두는 기술은 1979년에 이미 있었습니다

실행 중인 프로그램을 프로세스라고 합니다. 커널은 프로세스에 CPU와 메모리, 파일을 나눠 주는 운영체제의 핵심입니다. 컨테이너는 프로세스가 보는 파일과 다른 프로세스, 쓸 수 있는 자원을 좁혀서 실행하는 방법입니다. [가상 머신과 달리](/posts/container-is-a-process/) 컨테이너는 서버의 커널을 함께 씁니다.

[1979년 1월 판 유닉스 7판 매뉴얼](https://www.tuhs.org/cgi-bin/utree.pl?file=V7/usr/man/man0/title)에는 chroot 시스템 콜이 있습니다. 시스템 콜은 프로그램이 커널에 일을 부탁하는 함수입니다. chroot는 `/`로 시작하는 경로를 찾기 시작할 폴더를 바꿉니다. [리눅스 매뉴얼](https://man7.org/linux/man-pages/man2/chroot.2.html)은 chroot가 이것 하나만 바꾸고 보안 장치가 아니라고 적습니다.

2000년 3월 FreeBSD 4.0에는 [jail](https://man.freebsd.org/cgi/man.cgi?query=jail&sektion=2)이 들어갔습니다. [jail 논문](https://docs-archive.freebsd.org/44doc/papers/jail/jail.html)은 안쪽 root가 할 수 있는 일을 그 jail 안으로 한정한다고 설명합니다. 2004년 Sun의 [Solaris Zones 논문](https://www.usenix.org/legacy/event/lisa04/tech/full_papers/price/price_html/index.html)은 zone끼리 서로의 프로세스를 찾지 못한다고 적습니다.

리눅스는 이 기능을 나눠서 들였습니다. [namespace](/posts/namespaces/)는 프로세스에게 보이는 범위를 나눕니다. 2002년 리눅스 2.4.19의 mount namespace가 처음이고, user namespace가 3.8에서 완성됐습니다. 프로세스 묶음의 CPU와 메모리 사용량을 세고 제한하는 [cgroup](/posts/cgroup-memory/)은 [2007년 10월 2.6.24에 병합](https://lwn.net/Articles/255327/)됐습니다. 2.6.24는 2008년 1월에 나왔습니다.

```timeline
title: 프로세스를 가두는 기술과 배포 형식
events:
  - at: 1979년 1월
    t: 유닉스 7판의 chroot
    d: 경로를 찾기 시작하는 폴더만 바꿉니다
  - at: 2000년 3월
    t: FreeBSD 4.0의 jail
  - at: 2002년
    t: 리눅스 2.4.19의 mount namespace
  - at: 2004년 11월
    t: Solaris Zones 논문 발표
  - at: 2007년 10월
    t: 리눅스 2.6.24에 cgroup 병합
  - at: 2013년 3월
    t: Docker 첫 공개
    d: 이미지, 레지스트리, push와 pull
    tone: blue
  - at: 2015년 6월
    t: OCI 설립 발표
  - at: 2017년 7월
    t: OCI 이미지와 런타임 표준 1.0
    tone: green
```

여기까지는 커널이 프로세스를 가두는 기능입니다. 안에서 쓸 파일을 묶어 여러 서버에 나눠 주는 형식은 들어 있지 않습니다.

## 2013년에 새로 생긴 것은 이미지였습니다

dotCloud의 Solomon Hykes는 2013년 3월 15일 PyCon US의 [짧은 발표](https://pyvideo.org/pycon-us-2013/the-future-of-linux-containers.html)에서 Docker를 소개했습니다. 3월 23일에 나온 첫 공개판 0.1.0의 [README](https://github.com/moby/moby/blob/v0.1.0/README.md)는 Docker가 LXC에 쓰기 쉬운 API를 더한다고 적습니다. LXC는 namespace와 cgroup을 묶어 컨테이너를 만드는 리눅스 도구입니다. 격리는 이미 있던 기능을 그대로 썼습니다.

이미지는 프로그램과 그 프로그램이 쓰는 파일을 한 덩어리로 묶은 것입니다. 레지스트리는 이미지를 올려 두는 서버입니다. 0.1.0 변경 기록에는 레지스트리에 이미지를 올리고(push) 받는(pull) 기능이 있습니다. Dockerfile은 이미지를 만드는 순서를 적은 파일로, 순서마다 [레이어](/posts/image-layers/)가 쌓입니다. 변경 기록에는 0.2.1(2013-05-01)에 처음 나오고, 0.3.1(2013-05-08)부터 Docker 명령 안의 빌더가 이 파일을 읽습니다.

한 PC에서 올린 이미지를 다른 서버가 `docker pull`로 받아 `docker run` 한 줄로 실행합니다. 형식을 따르는 런타임이면 어디서든 실행하는 것이 README에 적힌 목표였습니다.

## Docker도 실행 부품을 한 번 바꿨습니다

[Docker 0.9(2014-03-10)](https://www.docker.com/blog/docker-0-9-introducing-execution-drivers-and-libcontainer/)는 기본 실행 방식을 LXC에서 커널 기능을 직접 다루는 libcontainer로 바꿨습니다. LXC의 판과 배포판마다 다른 동작에서 벗어나려는 변경이었습니다. LXC 방식도 데몬을 `-e lxc` 옵션으로 띄우면 계속 쓸 수 있었습니다.

## 한 프로젝트의 형식이 표준이 됐습니다

그래도 형식은 Docker 프로젝트 하나가 정했습니다. 2015년 6월 22일 Docker와 Google 등 21곳이 [Open Container Project](https://opencontainers.org/posts/announcements/2015-06-20-industry-leaders-unite-to-create-project-for-open-container-standard/)를 세운다고 발표했습니다. 지금의 OCI입니다. 표준이 특정 회사나 프로젝트에 묶이지 않게 한다는 원칙이었습니다. Docker는 이미지와 런타임의 명세 초안과 코드를 내놓았고, 발표문은 새 이미지 형식을 기존 Docker 이미지 형식과 호환되게 만든다고 적었습니다. 2017년 7월 19일 [런타임과 이미지 명세 1.0](https://opencontainers.org/release-notices/v1-0-0)이 나왔습니다.

| 단계 | 쉬워진 것 | 아직 어려웠던 것 |
| --- | --- | --- |
| chroot (1979) | 프로세스가 보는 `/` 바꾸기 | 다른 것은 나누지 않음. 보안 장치가 아님 |
| jail, Zones (2000, 2004) | 안쪽 root를 그 안으로 한정 | FreeBSD와 Solaris에서만 씀 |
| namespace, cgroup (2002~) | 리눅스에서 보이는 범위와 자원을 나눔 | LXC 같은 도구로 묶어야 씀 |
| Docker (2013) | 이미지, push와 pull, Dockerfile | 형식을 한 프로젝트가 정함 |
| OCI 1.0 (2017) | 이미지와 런타임 형식이 공동 표준이 됨 | |

## 런타임을 바꿔도 이미지는 다시 만들지 않습니다

CRI는 쿠버네티스가 런타임에 컨테이너를 만들어 달라고 요청할 때 쓰는 규약입니다. 쿠버네티스는 1.24에서 Docker Engine을 직접 부르던 dockershim을 뺐고, [1.38](https://kubernetes.io/docs/setup/production-environment/container-runtimes/)은 CRI를 따르는 런타임을 요구합니다. containerd와 CRI-O가 그렇습니다.

[쿠버네티스 블로그](https://kubernetes.io/blog/2020/12/02/dont-panic-kubernetes-and-docker/)는 Docker로 만든 이미지도 OCI 이미지라고 설명합니다. OCI 형식이면 어떤 도구로 만들었든 쿠버네티스에 똑같이 보입니다. 그래서 containerd로 바꿔도 팀의 이미지는 그대로 씁니다.

런타임을 고를 때는 격리와 배포 형식을 따로 봅니다. 이미지가 OCI 형식이면 배포 형식은 견주지 않아도 됩니다. 남는 것은 CRI를 지원하는지, 노드에서 [컨테이너를 어떤 부품으로 띄우는지](/posts/cri-runtime/)입니다.
