---
title: "컨테이너는 작은 가상 머신이 아닙니다"
description: "컨테이너 안에서 띄운 nginx가 바깥에서도 보이는 이유를 프로세스 번호로 확인합니다."
category: kubernetes
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "리눅스 컨테이너 안에서 실행한 프로그램도 호스트 커널이 관리하는 프로세스입니다."
  - "nginx의 첫 프로세스가 컨테이너 안에서는 PID 1로, 호스트에서는 다른 번호로 보입니다."
  - "가상 머신은 각자 커널을 부팅하지만 컨테이너는 호스트 커널을 함께 씁니다."
tags: [Docker, 컨테이너, PID, namespace, cgroup, 가상 머신]
needs: [first-commands]
next: [namespaces, image-layers, pod-deployment-service]
sources:
  - { t: "Google Cloud: 호스트에서 본 nginx의 ps 출력", u: "https://docs.cloud.google.com/kubernetes-engine/docs/troubleshooting/connectivity-issues-in-cluster" }
  - { t: "Linux 매뉴얼: pid_namespaces(7)", u: "https://man7.org/linux/man-pages/man7/pid_namespaces.7.html" }
  - { t: "Linux 매뉴얼: proc_pid_status(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_status.5.html" }
  - { t: "Docker: CPU와 메모리 사용량 제한", u: "https://docs.docker.com/engine/containers/resource_constraints/" }
  - { t: "Docker: 컨테이너와 가상 머신, 이미지", u: "https://docs.docker.com/learn/content/what-is-a-container/" }
---

웹 서버 프로그램인 nginx를 Docker로 띄웠습니다. 리눅스 서버에 직접 설치하지 않고 컨테이너 안에서만 실행했습니다. 그런데 서버에서 실행 중인 프로그램 목록을 열어 보니 nginx가 두 줄이나 나옵니다. 바깥에서도 누가 띄운 걸까요?

## 두 줄은 무슨 관계일까

컨테이너를 돌리는 컴퓨터를 호스트라고 합니다. 리눅스 호스트에서 터미널을 두 개 엽니다. 한쪽에서 `docker run --rm --name web nginx`를 실행합니다. `web`은 컨테이너 이름이고, `--rm`은 실행이 끝나면 컨테이너를 지우라는 뜻입니다.

실행 중인 프로그램을 프로세스라고 합니다. 다른 쪽 터미널에서 `ps -C nginx`로 이름이 nginx인 프로세스만 골라 봅니다. 아래 두 줄은 Google Cloud 문서에 실린 호스트의 실제 출력에서 세 열만 추렸습니다. 번호는 실행할 때마다 달라질 수 있습니다.

```console
$ ps -C nginx -o pid=,ppid=,args=
1283263 1283244 nginx: master process nginx -g daemon off;
1283282 1283263 nginx: worker process
```

첫 번째 숫자(PID)는 자기 번호입니다. 두 번째 숫자(PPID)는 자기를 띄운 부모 프로세스의 번호입니다. 둘째 줄의 부모 번호를 첫째 줄에서 찾아보세요. **1283263**이 두 번 나옵니다.

첫째 줄의 `master`가 설정을 읽고 둘째 줄의 `worker`를 띄웠습니다. 웹 요청은 이 worker가 처리합니다.

공식 nginx 이미지를 기본 설정으로 실행하면 CPU 코어 수에 맞춰 worker가 뜹니다. 그래서 실제로는 `worker`가 적힌 줄이 위 예시보다 더 많을 수 있습니다. 컨테이너 하나를 띄워도 그 안에서 프로세스가 여럿 돌 수 있습니다.

## 안에서는 몇 번일까

리눅스 커널은 프로세스에 번호를 붙이고 CPU와 메모리를 나눠 주는 운영체제의 핵심입니다. 컨테이너 안의 nginx도 호스트 커널이 직접 관리합니다. 그래서 호스트의 `ps`에도 나옵니다.

그런데 컨테이너 안에서 보면 master의 번호는 **1**입니다. 리눅스는 프로세스 목록을 따로 나누고, 목록마다 번호를 새로 붙일 수 있습니다. 이때 번호를 매기는 범위를 PID namespace라고 합니다. Docker는 기본 설정에서 컨테이너마다 PID namespace를 따로 만듭니다. 새 범위에서 처음 실행한 프로세스가 1번을 받습니다.

호스트에서 두 번호를 한 줄로 확인할 수 있습니다. 먼저 `docker inspect`로 호스트에서 본 `web`의 첫 프로세스 번호를 찾습니다. 커널은 이 번호에 해당하는 프로세스 정보를 `/proc/번호/status`에 보여 줍니다.

```bash
pid=$(docker inspect -f '{{.State.Pid}}' web)
grep '^NStgid:' "/proc/$pid/status"
```

리눅스 4.1부터는 `NStgid` 줄에 바깥쪽부터 차례로 PID가 나옵니다. 맨 끝의 1이 컨테이너 안에서 본 번호입니다. 첫 숫자는 호스트의 `ps` 출력에서 찾아보세요. nginx가 여러 개 떠 있어도 어느 줄이 `web`의 master인지 알 수 있습니다.

## 번호 말고 무엇을 나눌까

namespace는 프로세스에 무엇이 보일지 정합니다. 호스트의 `ps`에는 컨테이너 안의 nginx까지 나옵니다. 반대로 컨테이너 안에서 프로세스 목록을 보면 바깥 터미널에서 명령을 받는 프로그램인 셸은 보이지 않습니다.

얼마나 쓸 수 있는지는 cgroup으로 정합니다. cgroup은 프로세스를 묶어서 자원 사용량을 세고 제한하는 리눅스 기능입니다. master와 worker를 묶으면 둘이 쓰는 메모리의 합에 한도를 걸 수 있습니다. 앞의 명령처럼 한도를 지정하지 않으면 Docker는 메모리 상한을 따로 두지 않습니다.

nginx 실행 파일은 어디서 왔을까요? Docker는 프로그램과 설정 파일 등을 묶어 둔 이미지로 컨테이너의 루트 파일 시스템을 만듭니다. 컨테이너 안에서 최상위 폴더 `/`를 열면 이 파일 시스템의 내용이 보입니다.

```layers
title: 컨테이너 안에서 nginx 설정 파일을 고치면
layers:
  - t: nginx가 읽는 파일
    d: /etc/nginx/nginx.conf
    tone: ink
  - t: web 전용 쓰기 층
    d: 고친 파일이 여기에 남습니다
    tone: blue
  - t: nginx 이미지
    d: 처음 받은 설정 파일은 그대로입니다
foot: 같은 이미지로 새 컨테이너를 띄우면 처음 설정으로 시작합니다.
```

## 가상 머신 안에 띄우면 어디서 보일까

가상 머신(VM)은 한 컴퓨터 안에서 운영체제를 따로 부팅해 쓰는 가상의 컴퓨터입니다. nginx가 파일을 열어 달라고 요청할 때 어느 커널이 받는지 따라가 봅니다.

```compare
title: 한 서버에서 nginx 두 개가 설정 파일을 열 때
panels:
  - t: 컨테이너 두 개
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

컨테이너를 띄울 때는 커널이 이미 돌고 있습니다. 운영체제를 새로 부팅할 필요가 없어 보통 가상 머신보다 빨리 시작합니다.

맥과 윈도우에서 Docker Desktop으로 리눅스 컨테이너를 띄우면 두 방식이 겹칩니다. Docker Desktop이 리눅스 가상 머신을 띄우고 그 안에서 컨테이너를 돌립니다. 이때 앞에서 말한 호스트는 그 리눅스 가상 머신입니다.

> [!WARNING]
> 컨테이너끼리 서로 접근하지 못하게 막는 일도 호스트 커널이 맡습니다. 공격자가 커널의 보안 결함을 이용하면 컨테이너 밖의 파일까지 읽을 수 있습니다. nginx 이미지를 새로 받아도 호스트 커널은 바뀌지 않습니다. 커널 보안 업데이트는 호스트에 따로 적용합니다.
