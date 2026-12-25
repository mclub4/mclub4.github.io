---
title: "컨테이너의 1번 프로세스는 왜 좀비를 남길까"
description: "컨테이너의 PID 1이 부모 잃은 프로세스를 거두지 않고 SIGTERM도 버리는 이유를 확인하고, --init과 tini로 고칩니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "컨테이너에서 부모를 잃은 프로세스는 그 PID namespace의 1번이 맡습니다. 1번이 wait()로 거두지 않으면 좀비가 남습니다."
  - "바깥에서 보낸 SIGKILL과 SIGSTOP을 빼면 1번에는 처리기를 등록한 신호만 전달됩니다. 처리기가 없는 1번은 SIGTERM을 버리므로 docker stop은 기본 10초를 기다린 뒤 SIGKILL로 끝냅니다."
  - "docker run --init이나 이미지에 넣은 tini, dumb-init을 1번으로 두면 좀비를 거두고 SIGTERM을 앱에 넘깁니다."
tags: [PID 1, 좀비 프로세스, SIGTERM, tini, docker stop, 컨테이너]
needs: [signals, container-is-a-process]
next: [graceful-shutdown-502, namespaces]
sources:
  - { t: "Linux 매뉴얼: pid_namespaces(7)의 init 프로세스", u: "https://man7.org/linux/man-pages/man7/pid_namespaces.7.html" }
  - { t: "Linux 매뉴얼: wait(2)의 좀비", u: "https://man7.org/linux/man-pages/man2/wait.2.html" }
  - { t: "Docker 문서: docker container run의 --init", u: "https://docs.docker.com/reference/cli/docker/container/run/#init" }
  - { t: "tini v0.19.0 README", u: "https://github.com/krallin/tini/blob/v0.19.0/README.md" }
  - { t: "쿠버네티스 문서: 파드 안에서 PID namespace 공유", u: "https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/" }
---

컨테이너에서 도는 작업 앱이 하루 종일 외부 명령을 띄웁니다. 며칠 뒤 서버에서 `ps`를 보니 `<defunct>`라고 표시된 줄이 계속 늘어 있습니다. 이 컨테이너는 `docker stop`을 할 때마다 10초씩 걸립니다.

## 1번이 sleep인 컨테이너를 띄워 봅니다

Docker Engine이 서버에서 직접 도는 리눅스 시험 서버를 씁니다. Docker Desktop은 [가상 머신 안에 컨테이너를 띄우므로](/posts/container-is-a-process/) 서버의 `ps`로 볼 수 없습니다. 서버에는 procps의 `ps`가 있어야 합니다.

컨테이너 이름은 `pid1-demo`입니다. 같은 이름이 이미 있으면 `docker run`이 이름 충돌 오류로 끝납니다. 그때는 다른 이름을 정해 뒤의 명령에도 똑같이 씁니다. 서버에서 Docker를 쓸 수 있는 계정으로 실행합니다.

```bash
docker run -d --name pid1-demo debian:bookworm \
  sh -c '(sleep 1 &); exec sleep infinity'
```

괄호 안의 셸은 `sleep 1`을 백그라운드로 띄우고 바로 끝납니다. 그래서 `sleep 1`은 부모를 잃습니다. 바깥 셸은 `exec`로 같은 프로세스에서 `sleep infinity`를 실행합니다. 이제 컨테이너의 1번은 `sleep infinity`입니다.

1초가 지난 뒤 서버에서 1번의 자식을 봅니다. `.State.Pid`는 컨테이너의 1번을 서버에서 본 PID입니다. `ps -o state=,comm=`은 열 제목 없이 상태 한 글자와 이름만 보여 줍니다. 출력은 ps(1)의 형식을 따른 예시입니다.

```console
$ pid=$(docker inspect -f '{{.State.Pid}}' pid1-demo)
$ ps -o state=,comm= --ppid "$pid"
Z sleep
```

`Z`는 이미 끝났지만 부모가 종료 결과를 거두지 않은 [좀비](/posts/signals/)입니다. 끝난 `sleep 1`의 부모가 컨테이너의 1번으로 바뀌어 있습니다.

## 부모를 잃은 프로세스는 1번이 맡습니다

pid_namespaces(7) 매뉴얼에 따르면 부모를 잃은 프로세스는 그 PID namespace의 1번이 새 부모로 맡습니다. 1번을 init 프로세스라고 부르는 이유입니다. 조상 가운데 `PR_SET_CHILD_SUBREAPER`로 이 일을 맡겠다고 표시한 프로세스가 있으면 그쪽이 먼저 맡습니다. 서버 전체에서는 systemd 같은 init이 맡은 자식을 `wait()`로 거둡니다.

`sleep`에는 자식을 기다리는 코드가 없습니다. 그래서 `sleep 1`은 좀비로 남습니다. wait(2) 매뉴얼은 좀비도 커널의 프로세스 표에서 한 칸을 차지한다고 설명합니다. 이 표가 차면 새 프로세스를 만들 수 없습니다.

```seq
title: sleep 1이 좀비로 남는 순서
actors: [괄호 셸, sleep 1, 커널, 1번]
msgs:
  - { from: 괄호 셸, to: sleep 1, t: fork }
  - { note: 괄호 셸 종료, at: 괄호 셸 }
  - { from: 커널, to: sleep 1, t: 새 부모는 1번, tone: blue }
  - { gap: 1초 }
  - { from: sleep 1, to: 커널, t: 종료 }
  - { from: 커널, to: 1번, t: SIGCHLD, dash: true }
  - { note: "wait()를 부르지 않음", at: 1번, tone: red }
  - { note: Z로 남음, at: sleep 1, tone: red }
```

## 1번은 처리기가 없는 SIGTERM을 버립니다

서버에서 같은 컨테이너를 멈추고 종료 코드를 봅니다. `docker stop`은 컨테이너가 멈추면 이름을 출력합니다. 이번에는 이름이 나오기까지 10초쯤 걸립니다. 출력은 Docker 문서의 동작을 따른 예시입니다.

```console
$ docker stop pid1-demo
pid1-demo
$ docker inspect -f '{{.State.ExitCode}}' pid1-demo
137
```

[`docker stop`](https://docs.docker.com/reference/cli/docker/container/stop/)은 1번에 SIGTERM을 보냅니다. 리눅스 컨테이너는 기본 10초 안에 끝나지 않으면 SIGKILL을 받습니다.

pid_namespaces(7)에 따르면 1번에는 처리기를 등록한 신호만 전달됩니다. 처리기는 신호를 받았을 때 실행할 함수입니다. 보통 프로세스는 처리기가 없으면 SIGTERM의 기본 동작으로 끝납니다. 처리기가 없는 1번에는 이 신호가 아예 닿지 않습니다. 바깥 namespace에서 보낸 SIGKILL과 SIGSTOP만 예외로 전달됩니다.

137은 [128 + 9(SIGKILL)](/posts/exit-256/)입니다. [containerd](https://github.com/containerd/containerd/blob/v2.4.4/pkg/sys/reaper/reaper_unix.go)도 신호로 끝난 프로세스의 종료 코드를 이렇게 계산합니다. 쿠버네티스도 파드를 지울 때 SIGTERM을 보내고, 유예 시간(기본 30초)이 지나면 SIGKILL을 보냅니다.

## --init을 붙이면 docker-init이 1번이 됩니다

`docker run --init`은 컨테이너의 1번으로 `docker-init`을 띄우고, 그 자식으로 원래 명령을 실행합니다. Docker 문서에 따르면 `docker-init`은 tini를 바탕으로 만든 프로그램입니다. 서버에서 같은 명령에 `--init`만 붙여 실행합니다.

```bash
docker run -d --init --name pid1-init debian:bookworm \
  sh -c '(sleep 1 &); exec sleep infinity'
```

1초가 지난 뒤 서버에서 앞과 같은 순서로 확인합니다. `/proc/1/comm`은 컨테이너 안에서 1번의 이름입니다. 출력은 ps(1), proc_pid_comm(5), tini 소스의 동작을 따른 예시입니다.

```console
$ pid=$(docker inspect -f '{{.State.Pid}}' pid1-init)
$ ps -o state=,comm= --ppid "$pid"
S sleep
$ docker exec pid1-init cat /proc/1/comm
docker-init
$ docker stop pid1-init
pid1-init
$ docker inspect -f '{{.State.ExitCode}}' pid1-init
143
```

1번의 자식은 잠든 상태(`S`)의 `sleep infinity` 하나뿐입니다. `docker-init`이 `sleep 1`을 거뒀기 때문입니다. `docker stop`도 바로 끝납니다. `docker-init`이 받은 SIGTERM을 자식에게 넘겼고, 1번이 아닌 `sleep`은 기본 동작대로 끝났습니다. tini는 자식이 신호로 끝나면 128 + 신호 번호로 종료하므로 SIGTERM(15)의 143이 남습니다.

```compare
title: 같은 명령을 --init 없이, 붙여서 실행하면
panels:
  - t: --init 없음
    tone: red
    list:
      - "1번: sleep infinity"
      - "sleep 1: 좀비로 남음"
      - "docker stop: 10초 뒤 SIGKILL, 137"
  - t: --init
    tone: green
    list:
      - "1번: docker-init"
      - "sleep 1: docker-init이 거둠"
      - "docker stop: 바로 끝남, 143"
```

서버에서 실습한 두 컨테이너를 지웁니다.

```console
$ docker rm pid1-demo pid1-init
pid1-demo
pid1-init
```

## 이미지에 init을 넣을 수도 있습니다

`--init`은 `docker run`의 옵션이라 쿠버네티스 파드에는 쓸 수 없습니다. [파드 명세](https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/)에도 이에 해당하는 필드가 없습니다. `initContainers`는 앱보다 먼저 실행되고 끝나는 컨테이너라 1번 init과 다릅니다. 그럴 때는 이미지 안에서 init을 1번으로 실행합니다. Debian의 tini 패키지는 `/usr/bin/tini`를 설치합니다. tini README의 방식대로 Dockerfile을 씁니다. `/app/web`은 이미지에 넣은 앱의 경로입니다.

```dockerfile
FROM debian:bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*
COPY web /app/web
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/web"]
```

tini는 기본적으로 바로 아래 자식에게만 신호를 넘깁니다. `-g`를 붙이면 자식의 프로세스 그룹 전체에 넘깁니다. [dumb-init](https://github.com/Yelp/dumb-init/blob/v1.2.5/README.md)은 기본적으로 자식을 새 세션으로 띄우고 그 그룹 전체에 신호를 넘깁니다. 앱이 셸 스크립트이고 자식을 여럿 띄운다면 이 차이를 봅니다.

`ENTRYPOINT /app/web`이나 `CMD /app/web`처럼 쓰는 셸 형식은 `/bin/sh -c`로 실행됩니다. Docker 문서는 셸 형식 ENTRYPOINT에서 `sh`가 신호를 넘기지 않아 앱이 1번이 되지 못한다고 적습니다. 다만 Debian bookworm의 `/bin/sh`는 dash 0.5.12입니다. dash는 `sh -c` 문자열의 마지막 명령이 외부 프로그램이고 trap이 없으면 [fork 없이 exec합니다](https://git.kernel.org/pub/scm/utils/dash/dash.git/tree/src/eval.c?h=v0.5.12#n900). 0.5.7(2011년)부터 있는 동작입니다. 그래서 ENTRYPOINT 없이 `CMD /app/web`만 쓰면 앱이 1번이 됩니다. `/app/web | tee web.log`처럼 셸이 기다릴 일이 남으면 `sh`가 1번입니다. 셸 형식이라면 실행 중인 컨테이너에서 `cat /proc/1/comm`으로 1번을 확인합니다.

## 파드에서는 pause가 1번을 맡을 수도 있습니다

파드 명세에 `shareProcessNamespace: true`를 쓰면 파드의 컨테이너들이 PID namespace 하나를 함께 씁니다. 이때 1번은 파드 샌드박스의 프로세스이고, 쿠버네티스 문서의 `ps` 출력에서는 `/pause`입니다. [pause](https://github.com/kubernetes/kubernetes/blob/v1.38.0/build/pause/linux/pause.c)는 SIGCHLD 처리기에서 `waitpid()`로 좀비를 거둡니다. 앱은 1번이 아니므로 SIGTERM의 기본 동작이 적용됩니다.

대신 같은 파드의 다른 컨테이너가 `/proc`으로 앱의 명령줄, 환경 변수, 파일 시스템을 볼 수 있습니다. 이 정보를 막는 것은 보통의 Unix 파일 권한뿐입니다. 비밀번호를 환경 변수로 넘기는 앱이라면 이미지에 init을 넣는 쪽이 낫습니다.
