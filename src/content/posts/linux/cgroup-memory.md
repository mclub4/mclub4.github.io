---
title: "컨테이너의 메모리 한도는 어디에 적혀 있을까"
description: "Docker에 지정한 256m을 cgroup v2에서 찾고, 파일을 쓸 때 어느 항목이 얼마나 늘어나는지 재 봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "cgroup v2에서 메모리 한도는 `memory.max`에, 지금 쓰는 양은 `memory.current`에 바이트 단위로 나옵니다."
  - "페이지 캐시도 한도에 들어갑니다. 한도에 닿았을 때 커널이 메모리를 충분히 회수하지 못하면 프로세스를 강제로 끝낼 수 있습니다."
tags: [cgroup v2, memory.max, OOMKilled, Docker, 페이지 캐시]
needs: [container-is-a-process, free-memory]
next: [cpu-throttling, overcommit]
sources:
  - { t: "리눅스 커널 문서, cgroup v2의 메모리 제어와 경로", u: "https://docs.kernel.org/admin-guide/cgroup-v2.html" }
  - { t: "Docker, cgroup 버전과 컨테이너별 경로", u: "https://docs.docker.com/engine/containers/runmetrics/" }
  - { t: "Docker Engine API, 컨테이너 상태와 OOMKilled", u: "https://docs.docker.com/reference/api/engine/version/v1.57/schemas/ContainerState/" }
  - { t: "리눅스 매뉴얼, free가 읽는 /proc/meminfo", u: "https://man7.org/linux/man-pages/man5/proc_meminfo.5.html" }
  - { t: "쿠버네티스, cgroup v2에서 컨테이너 한도 확인하기", u: "https://kubernetes.io/blog/2026/10/06/kubernetes-cgroups-v2-shift/" }
---

컨테이너 안에서 `free -h`로 확인하니 메모리가 몇 기가바이트나 남아 있습니다. 그런데 큰 파일을 처리하던 프로그램이 갑자기 끝났습니다. Docker의 종료 기록에는 메모리가 부족했다고 나옵니다. 남아 있던 메모리는 다 어디로 갔을까요?

## 256m은 어디서 찾을까

이 컨테이너는 `docker run -m 256m`으로 [메모리 한도](https://docs.docker.com/engine/containers/resource_constraints/)를 256MiB로 정해 띄웠습니다. 종료 기록은 `docker inspect`로 봅니다. `State.OOMKilled`가 `true`면 메모리 부족으로 커널이 그 안의 프로세스를 끝냈다는 뜻입니다.

보통 `free`는 컨테이너 안에서도 `/proc/meminfo`에 나온 **호스트 전체**의 메모리를 보여 줍니다. 서버에 메모리가 몇 기가바이트 남아 있어도 이 컨테이너의 메모리 한도는 256MiB입니다. 호스트에 스왑이 있고 `-m`만 지정했다면 [스왑도 256MiB까지](https://docs.docker.com/engine/containers/resource_constraints/#--memory-swap-details) 더 쓸 수 있습니다.

한도는 [프로세스가 속한 그룹(cgroup)](/posts/container-is-a-process/)마다 따로 적혀 있습니다. 여기서는 Docker가 20.10부터 지원하는 cgroup v2를 씁니다. 먼저 컨테이너 밖의 리눅스 셸에서 그룹 경로를 찾아봅니다.

```console
$ cat /proc/self/cgroup
0::/app.slice/web.service
```

`self`는 이 파일을 읽는 프로세스를 가리킵니다. `0::` 뒤가 그 프로세스의 그룹 경로입니다. 앞에 `/sys/fs/cgroup`을 붙이면 한도와 사용량이 적힌 파일을 찾을 수 있습니다.

```console
$ group=$(awk -F: '$1 == "0" {print $3}' /proc/self/cgroup)
$ cg=/sys/fs/cgroup$group
$ cat "$cg/memory.max" "$cg/memory.high"
max
max
```

첫 줄은 메모리 한도(`memory.max`)입니다. 둘째 줄은 메모리 회수로 프로그램이 느려지기 시작하는 기준(`memory.high`)입니다. 두 줄 다 `max`이니 이 그룹에는 어느 쪽도 따로 설정하지 않았습니다. 상위 그룹에 한도가 있다면 그 한도는 그대로 적용됩니다.

같은 설정으로 컨테이너를 다시 띄우고 안에서 `cat /proc/self/cgroup`을 실행해 봅니다. 이번에는 `0::/`만 나올 수 있습니다. Docker는 cgroup v2에서 기본적으로 컨테이너의 그룹을 맨 위 폴더로 보여 줍니다. 이때는 `/sys/fs/cgroup/memory.max`를 바로 읽으면 됩니다.

```console
$ echo $((256 * 1024 * 1024))
268435456
```

256MiB를 바이트로 바꾼 값입니다. 앞의 컨테이너라면 `memory.max`에서 **268435456**을 찾으면 됩니다. 쿠버네티스에서 [컨테이너의 메모리 한도](/posts/requests-limits/)를 `resources.limits.memory`에 `256Mi`로 적어도 같은 파일에 같은 값이 들어갑니다.

## 파일을 쓰면 어느 숫자가 늘어날까

한도를 따로 두지 않은 앞의 셸에서 사용량을 재 봅니다. `memory.current`는 이 그룹과 그 아래 그룹들이 지금 쓰는 메모리의 합입니다. 어디에 얼마나 쓰는지는 `memory.stat`에 나옵니다. 단위는 모두 바이트입니다.

```console
$ cat "$cg/memory.current"
18770386944
$ grep -E '^(anon|file) ' "$cg/memory.stat"
anon 5384118272
file 11218067456
```

`anon`은 프로그램이 계산 결과를 담아 두는 공간처럼 파일과 연결되지 않은 메모리입니다. `file`에는 [페이지 캐시](/posts/free-memory/)와 메모리에 만든 파일 시스템(tmpfs)의 데이터가 들어갑니다. 커널이 쓰는 메모리도 있어서 두 줄을 더해도 전체 사용량과는 차이가 납니다.

빈 폴더에서 `dd`로 1MiB씩 32번 써서 파일을 하나 만듭니다.

```console
$ dd if=/dev/zero of=data bs=1M count=32 status=none
$ grep -E '^(anon|file) ' "$cg/memory.stat"
anon 5390094336
file 11251621888
$ echo $(((11251621888 - 11218067456) / 1024 / 1024))
32
```

`dd`는 이미 끝났습니다. 그런데 `file`은 파일 크기만큼 딱 32MiB 늘었습니다. 같은 그룹에서 다른 프로그램도 파일을 읽고 쓰면 차이는 달라집니다.

앞의 컨테이너로 돌아가 봅니다. **페이지 캐시도 256MiB 안에 들어갑니다.** 그렇다면 한도까지 32MiB도 남지 않았을 때 이 파일을 쓰면 프로그램이 끝날까요?

```compare
title: 한도에 닿은 뒤 새로 메모리가 필요할 때
panels:
  - t: 회수할 수 있는 경우
    tone: green
    steps:
      - 오래된 캐시 | 디스크에 같은 내용이 있음
      - 커널이 캐시를 비움 | 필요한 만큼 자리를 확보
      - 프로그램이 계속 실행됨
  - t: 회수해도 모자란 경우
    tone: orange
    steps:
      - 계산 중인 데이터 | 버릴 수 없고 스왑도 못 쓰는 상황
      - 커널이 캐시를 비움 | 필요한 양에 못 미침
      - 프로세스가 종료될 수 있음
```

디스크에 저장을 마친 캐시부터 비워 자리를 낼 수 있습니다. 다만 `file` 전체가 당장 비울 수 있는 양은 아닙니다. 방금 쓴 내용이 아직 디스크에 없다면 먼저 저장해야 합니다.

## 느려졌을 때와 끝났을 때는 다른 줄을 봅니다

`memory.high`를 `memory.max`보다 낮게 설정해 두면 한도에 닿기 전에도 응답이 늦어질 수 있습니다. 사용량이 `memory.high`를 넘으면 메모리를 요청한 프로세스가 직접 회수 작업을 맡습니다. 이 기준을 넘었다는 이유만으로 커널이 프로세스를 끝내지는 않습니다.

지연과 강제 종료 기록을 보려면 `memory.events`에서 두 줄을 골라 봅니다.

```console
$ grep -E '^(high|oom_kill) ' "$cg/memory.events"
high 0
oom_kill 0
```

`high`는 기준을 넘어 프로세스가 메모리를 직접 회수하느라 지연된 횟수입니다. `oom_kill`은 메모리 부족으로 커널이 강제 종료한 프로세스 수입니다. 두 값은 누적되므로 문제가 생긴 시간에 얼마나 늘었는지 봅니다.

`oom_kill`은 호스트 전체의 메모리가 부족해 이 그룹의 프로세스가 끝나도 올라갑니다. 어느 그룹이 한도에 닿았는지는 [커널 로그의 `oom_memcg`](/posts/free-memory/)에서 확인합니다.

컨테이너가 새로 뜨면서 그룹도 바뀌면 예전 기록은 새 그룹에 남지 않습니다. 반복해서 종료된다면 실행 중에 두 값을 주기적으로 기록해 둡니다.

> [!WARNING]
> 언어 런타임이 호스트 메모리를 기준으로 프로그램에 쓸 메모리를 정할 수도 있습니다. 예를 들어 [OpenJDK 17](https://developers.redhat.com/articles/2022/04/19/java-17-whats-new-openjdks-container-awareness)이라면 컨테이너 안에서 `java -XshowSettings:system -version`을 실행합니다. 자바가 읽은 `Memory Limit`이 `memory.max`와 같은 크기인지 확인합니다.
