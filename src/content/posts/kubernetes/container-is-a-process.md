---
title: "컨테이너는 작은 가상 머신이 아닙니다"
description: "컨테이너 안에서 띄운 nginx가 바깥에서도 보이는 이유를 프로세스 번호로 확인합니다."
category: kubernetes
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "리눅스 서버에서 Docker Engine으로 직접 띄운 nginx는 서버의 프로세스 목록에도 나옵니다."
  - "기본 설정으로 공식 nginx 이미지를 실행하면 master의 프로세스 번호(PID)는 컨테이너 안에서 1이고 서버에서는 다른 번호입니다."
  - "가상 머신은 각자 커널을 부팅하지만 이 컨테이너는 서버의 리눅스 커널을 함께 씁니다."
tags: [Docker, 컨테이너, PID, namespace, cgroup, 가상 머신]
needs: [first-commands]
next: [pod-unit, container-pid1, namespaces, image-layers, container-history]
sources:
  - { t: "Google Cloud: 호스트에서 본 nginx의 ps 출력", u: "https://docs.cloud.google.com/kubernetes-engine/docs/troubleshooting/connectivity-issues-in-cluster" }
  - { t: "Linux 매뉴얼: pid_namespaces(7)", u: "https://man7.org/linux/man-pages/man7/pid_namespaces.7.html" }
  - { t: "Linux 매뉴얼: proc_pid_status(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_status.5.html" }
  - { t: "Docker: 리눅스용 Docker Desktop과 가상 머신", u: "https://docs.docker.com/desktop/setup/install/linux/" }
  - { t: "Docker: 컨테이너와 가상 머신, 이미지", u: "https://docs.docker.com/learn/content/what-is-a-container/" }
---

웹 서버 프로그램인 nginx를 Docker로 띄웠습니다. 리눅스 서버에 직접 설치하지 않고 컨테이너 안에서만 실행했습니다. 그런데 서버에서 실행 중인 프로그램 목록을 열어 보니 nginx가 여러 줄 나옵니다. 바깥에서도 누가 띄운 걸까요?

## 여러 줄은 무슨 관계일까

모든 줄이 같은 컨테이너에서 실행 중인 nginx입니다. 실행 중인 프로그램을 프로세스라고 합니다. 커널은 프로세스에 번호를 붙이고 CPU와 메모리를 나눠 주는 운영체제의 핵심입니다.

컨테이너를 돌리는 컴퓨터를 호스트라고 합니다. 실습에는 리눅스 커널 4.1 이상인 서버를 씁니다. Docker 명령은 이 서버에서 직접 돌아가는 Docker Engine에 연결해야 합니다. Docker Desktop은 리눅스에서도 가상 머신 안에 컨테이너를 띄웁니다. 이때 nginx가 보이는 호스트는 그 가상 머신입니다.

컨테이너 이름은 `web`으로 정합니다. 이미 쓰는 이름이면 아래 명령과 뒤의 `docker inspect`에서 같은 새 이름을 씁니다. 호스트에서 Docker를 쓸 수 있는 계정으로 터미널을 두 개 엽니다. 첫 번째 터미널에서 아래 명령을 실행하고 그대로 둡니다.

```bash
docker run --rm --name web nginx:1.30.9
```

`nginx`는 프로그램과 설정 파일을 묶어 둔 공식 이미지의 이름이고, `1.30.9`는 판을 고정하는 태그입니다. `--rm`은 실행이 끝나면 컨테이너를 지우라는 뜻입니다.

호스트의 두 번째 터미널에서 `ps -C nginx`로 이름이 nginx인 프로세스만 골라 봅니다. 아래는 Google Cloud 문서에 실린 호스트의 출력에서 세 열만 추린 예시입니다.

```console
$ ps -C nginx -o pid=,ppid=,args=
1283263 1283244 nginx: master process nginx -g daemon off;
1283282 1283263 nginx: worker process
```

첫 번째 숫자(PID)는 자기 번호입니다. 두 번째 숫자(PPID)는 자기를 띄운 부모 프로세스의 번호입니다. 둘째 줄의 부모 번호를 첫째 줄에서 찾아보세요. **1283263**이 두 번 나옵니다.

첫째 줄의 `master`가 설정을 읽고 둘째 줄의 `worker`를 띄웠습니다. 웹 요청은 이 worker가 처리합니다.

공식 이미지의 설정은 [`worker_processes auto;`](https://github.com/nginx/pkg-oss/blob/1.30.9-1/debian/debian/nginx.conf#L3)라서 worker가 CPU 코어 수만큼 생깁니다. 위 출력은 worker가 하나인 예입니다. 컨테이너 하나를 띄워도 그 안에서 프로세스가 여럿 돌 수 있습니다.

## 안에서는 몇 번일까

컨테이너 안의 nginx도 호스트 커널이 직접 관리합니다. 그래서 호스트의 `ps`에도 나옵니다.

그런데 컨테이너 안에서 보면 master의 번호는 **1**입니다. 리눅스는 프로세스 목록을 따로 나누고, 목록마다 번호를 새로 붙일 수 있습니다. 이때 번호를 매기는 범위를 PID namespace라고 합니다. Docker는 기본 설정에서 컨테이너마다 PID namespace를 따로 만듭니다. 새 범위에서 처음 실행한 프로세스가 1번을 받습니다.

공식 nginx 이미지에서는 준비 작업을 맡은 스크립트가 먼저 실행됩니다. 준비가 끝나면 같은 프로세스에서 스크립트 대신 nginx가 실행됩니다. 그래서 master가 1번을 그대로 씁니다.

호스트의 두 번째 터미널에서 `docker inspect`로 `web`의 정보를 봅니다. `-f '{{.State.Pid}}'`는 호스트에서 본 첫 프로세스의 PID만 출력합니다. 아래는 Docker 문서의 출력 형식에 앞의 master 번호를 넣은 예시입니다.

```console
$ docker inspect -f '{{.State.Pid}}' web
1283263
```

커널은 프로세스 정보를 `/proc/번호/status`에 보여 줍니다. 호스트의 같은 터미널에서 `1283263`을 방금 나온 PID로 바꿔 실행합니다. 출력은 리눅스 매뉴얼의 `NStgid` 형식에 앞의 master 번호를 넣은 예시입니다.

```console
$ grep '^NStgid:' /proc/1283263/status
NStgid:	1283263	1
```

리눅스 4.1부터 `NStgid` 줄에 바깥쪽부터 차례로 PID가 나옵니다. **1283263과 1은 같은 master의 번호입니다.** 왼쪽은 호스트의 `ps`에서 본 번호이고, 오른쪽은 컨테이너 안에서 본 번호입니다.

확인이 끝나면 호스트의 첫 번째 터미널에서 `Ctrl+C`를 눌러 nginx를 종료합니다.

## 번호 말고 무엇을 나눌까

namespace는 프로세스에 무엇이 보일지 정합니다. 호스트의 `ps`에는 컨테이너 안의 nginx까지 나옵니다. 반대로 [컨테이너 안의 프로세스에게는](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html) 바깥 터미널의 셸 같은 호스트의 다른 프로세스가 보이지 않습니다.

얼마나 쓸 수 있는지는 cgroup으로 정합니다. cgroup은 프로세스를 묶어서 자원 사용량을 세고 제한하는 리눅스 기능입니다. master와 worker를 묶으면 두 프로세스의 전체 메모리 사용량을 제한할 수 있습니다. 앞의 명령처럼 한도를 지정하지 않으면 [Docker는 메모리 상한을 따로 두지 않습니다](https://docs.docker.com/engine/containers/resource_constraints/).

## 가상 머신 안에 띄우면 어디서 보일까

가상 머신(VM)은 한 컴퓨터 안에서 운영체제를 따로 부팅해 쓰는 가상의 컴퓨터입니다. nginx가 파일을 열어 달라고 요청할 때 어느 커널이 받는지 따라가 봅니다.

```compare
title: 한 서버에서 nginx 두 개가 설정 파일을 열 때
panels:
  - t: 리눅스 컨테이너 두 개
    sub: 서버에서 Docker Engine을 직접 실행
    tone: blue
    steps:
      - 컨테이너 A와 B | 각각 파일 열기 요청
      - 호스트 커널 | 두 nginx의 요청을 모두 처리
    note: 호스트의 ps에 두 nginx가 보입니다.
  - t: 가상 머신 두 대
    tone: gray
    steps:
      - 가상 머신 A와 B | 각각 파일 열기 요청
      - 커널 A와 커널 B | A의 요청은 A가, B의 요청은 B가 처리
    note: 각 가상 머신에 들어가서 ps를 실행합니다.
```

가상 머신 안에 띄운 nginx는 그 안의 커널이 관리합니다. 그래서 바깥 서버의 `ps`에는 nginx가 별도 프로세스로 나오지 않습니다.

> [!WARNING]
> 컨테이너끼리 서로 접근하지 못하게 막는 일도 호스트 커널이 맡습니다. 공격자가 커널의 보안 결함을 이용하면 컨테이너 밖의 파일까지 읽을 수 있습니다. nginx 이미지를 새로 받아도 호스트 커널은 바뀌지 않습니다. 커널 보안 업데이트는 호스트에 따로 적용합니다.
