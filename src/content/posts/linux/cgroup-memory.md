---
title: "컨테이너의 메모리 한도는 어디에 적혀 있을까"
description: "Docker에 지정한 256m을 cgroup v2에서 찾고, 파일을 쓸 때 어느 항목이 얼마나 늘어나는지 재 봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "cgroup v2에서 컨테이너의 메모리 한도는 해당 그룹의 `memory.max`에, 사용량은 `memory.current`에 나옵니다."
  - "`memory.max`가 `max`여도 상위 그룹에 한도가 있으면 그 한도는 적용됩니다."
  - "페이지 캐시를 포함한 사용량이 한도에 닿으면 커널은 메모리를 회수하고, 그래도 모자라면 프로세스를 끝낼 수 있습니다."
tags: [cgroup v2, memory.max, OOMKilled, Docker, 페이지 캐시]
needs: [container-is-a-process, free-memory]
next: [cpu-throttling, overcommit, qos-eviction]
sources:
  - { t: "리눅스 커널 문서, cgroup v2의 메모리 한도와 통계", u: "https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files" }
  - { t: "Docker, cgroup 버전과 컨테이너별 경로", u: "https://docs.docker.com/engine/containers/runmetrics/" }
  - { t: "Docker, 메모리와 스왑 한도", u: "https://docs.docker.com/engine/containers/resource_constraints/" }
  - { t: "Docker Engine API, 컨테이너 상태와 OOMKilled", u: "https://docs.docker.com/reference/api/engine/version/v1.57/schemas/ContainerState/" }
---

`docker run -m 256m`으로 띄운 컨테이너가 있습니다. 컨테이너 안에서 `free -h`로 확인하니 메모리가 몇 기가바이트나 남아 있습니다. 그런데 큰 파일을 처리하던 프로그램이 갑자기 끝났습니다. Docker의 종료 기록에는 메모리가 부족했다고 나옵니다.

## 256m은 어디서 찾을까

컨테이너 안에서도 [`free`](https://man7.org/linux/man-pages/man1/free.1.html)는 보통 `/proc/meminfo`에서 호스트 전체의 메모리 정보를 읽습니다. 서버에 여유가 있어도 이 컨테이너에 따로 정한 한도는 256MiB입니다.

같은 한도로 실습용 컨테이너를 하나 띄워 봅니다. cgroup v2의 메모리 제어 기능을 켠 리눅스 호스트에서 Docker 20.10 이상으로 실행합니다.

```bash
docker run --rm -it -m 256m --cgroupns=private debian:bookworm-slim sh
```

한도는 [프로세스가 속한 그룹(cgroup)](/posts/container-is-a-process/)마다 따로 적혀 있습니다. 호스트에서 [`/proc/self/cgroup`](https://man7.org/linux/man-pages/man5/proc_self.5.html)을 읽으면 컨테이너가 아니라 그 파일을 읽은 호스트 셸의 그룹이 나옵니다. 호스트에서 컨테이너의 그룹을 찾으려면 컨테이너 프로세스의 PID로 `/proc/<PID>/cgroup`을 읽어야 합니다. 여기서는 더 간단하게 컨테이너 안에서 읽습니다.

`--cgroupns=private`을 쓰면 컨테이너 안에서 `/sys/fs/cgroup`이 자기 그룹을 가리킵니다. cgroup v2에서 Docker의 기본값은 `--cgroupns=private`입니다. 기본값을 바꾼 서버에서도 같은 결과가 나오도록 명령에 적었습니다.

이 글의 출력에서 `268435456`과 `33554432`는 설정한 한도와 쓴 파일 크기로 정해지는 값입니다. `memory.current`와 `anon` 같은 나머지 숫자는 실행할 때마다 달라지는 예시입니다. 방금 열린 컨테이너 셸에서 한도를 읽습니다.

```console
$ cat /sys/fs/cgroup/memory.max
268435456
```

커널 문서에 따르면 `memory.max`의 숫자는 바이트 단위입니다. Docker에 적은 `256m`이 **268435456바이트**로 나옵니다. 256에 1MiB(1,048,576바이트)를 곱한 값입니다.

숫자 대신 `max`가 나오면 이 그룹에 한도를 따로 두지 않았다는 뜻입니다. 상위 그룹에 한도가 있다면 그 한도는 그대로 적용됩니다.

스왑 한도는 별도입니다. 호스트에 스왑이 있고 위처럼 `--memory-swap`을 생략하면 [스왑도 최대 256MiB까지](https://docs.docker.com/engine/containers/resource_constraints/#--memory-swap-details) 더 쓸 수 있습니다.

## 파일을 쓰면 어느 숫자가 늘어날까

`memory.current`는 이 그룹과 그 아래 그룹들이 지금 쓰는 메모리의 합입니다. 어디에 얼마나 쓰는지는 `memory.stat`에 나옵니다. 같은 컨테이너 셸에서 전체 사용량과 두 항목을 골라 봅니다.

```console
$ cg=/sys/fs/cgroup
$ cat "$cg/memory.current"
1781760
$ grep -E '^(anon|file) ' "$cg/memory.stat"
anon 258048
file 0
```

`anon`은 프로그램이 계산 결과를 담아 두는 공간처럼 파일과 연결되지 않은 메모리입니다. `file`에는 [페이지 캐시](/posts/free-memory/)와 메모리에 만든 파일 시스템(tmpfs)의 데이터가 들어갑니다. 커널이 쓰는 메모리도 있어서 두 줄을 더해도 전체 사용량과는 차이가 납니다.

여기서 본 `memory.current`, `anon`, `file`의 단위는 바이트입니다. `memory.stat`에는 페이지 폴트가 몇 번 났는지 세는 `pgfault` 같은 항목도 있습니다.

같은 컨테이너 셸에서 빈 폴더를 만들고 `dd`로 1MiB씩 32번 씁니다. 파일을 쓰기 전과 후의 `file` 값이 얼마나 차이 나는지 봅니다. 한 줄이라도 오류가 나면 다음 줄로 넘어가지 말고 거기서 멈춥니다.

```console
$ work=$(mktemp -d /tmp/XXXXXXXXXX)
$ cd "$work"
$ before=$(awk '$1 == "file" {print $2}' "$cg/memory.stat")
$ dd if=/dev/zero of=data bs=1M count=32 conv=excl status=none
$ after=$(awk '$1 == "file" {print $2}' "$cg/memory.stat")
$ echo "$((after - before))"
33554432
```

마지막 줄을 보면 `file` 값이 파일 크기인 32MiB(33,554,432바이트)만큼 늘었습니다. `dd`가 끝난 뒤에도 파일 내용은 캐시에 남아 있습니다. 그사이 같은 그룹의 다른 프로그램이 파일을 읽고 쓰거나 커널이 캐시를 비우면 증가량은 파일 크기와 달라집니다.

실습용 컨테이너에서 새 파일을 쓸 때 생긴 **페이지 캐시**도 256MiB 안에 들어갑니다. 한도까지 32MiB가 채 남지 않았어도 커널이 자리를 내주면 파일을 끝까지 쓸 수 있습니다.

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

커널은 디스크에 저장을 마친 캐시를 비워 자리를 낼 수 있습니다. 다만 `file` 전체가 당장 비울 수 있는 양은 아닙니다. 방금 쓴 내용이 아직 디스크에 없다면 먼저 저장해야 합니다.

## 느려졌을 때와 끝났을 때는 다른 줄을 봅니다

`memory.high`를 `memory.max`보다 낮게 설정해 두면 한도에 닿기 전에도 응답이 늦어질 수 있습니다. 사용량이 `memory.high`를 넘으면 메모리를 요청한 프로세스가 직접 회수 작업을 맡습니다. 이 기준을 넘었다는 이유만으로 커널이 프로세스를 끝내지는 않습니다.

같은 컨테이너 셸에서 `memory.high`를 읽고 `memory.events`에서 네 줄을 골라 봅니다.

```console
$ cat "$cg/memory.high"
max
$ grep -E '^(high|max|oom|oom_kill) ' "$cg/memory.events"
high 0
max 0
oom 0
oom_kill 0
```

첫 줄의 `max`는 이 그룹에 `memory.high`를 따로 설정하지 않았다는 뜻입니다. `memory.events`에서 `max`는 사용량이 `memory.max`를 넘으려 한 횟수입니다. 지금은 네 항목 모두 0입니다.

| 항목 | 누적값의 뜻 |
| --- | --- |
| `high` | `memory.high`를 넘어 프로세스가 직접 메모리를 회수하느라 지연된 횟수 |
| `max` | 사용량이 `memory.max`를 넘으려 한 횟수 |
| `oom` | 한도에 닿아 커널이 메모리 부족(OOM)으로 프로세스 종료를 고려한 횟수 |
| `oom_kill` | 메모리 부족으로 커널이 강제 종료한 프로세스 수 |

네 값은 기본적으로 하위 그룹의 기록까지 합산합니다. 이 그룹에서 일어난 일만 보려면 `memory.events.local`을 읽습니다.

문제가 생긴 시간에 어느 값이 얼마나 늘었는지 봅니다. 커널이 메모리를 충분히 회수했다면 `max`만 늘고 `oom`은 그대로일 수 있습니다. `oom`이 늘어도 실제로 프로세스가 끝났는지는 `oom_kill`을 봐야 합니다.

실습용 컨테이너 셸에서 `exit`를 입력합니다. 앞에서 `--rm`을 붙였으므로 컨테이너와 실습 파일이 함께 지워집니다.

처음 문제가 된 컨테이너의 이름이 `web`이고 아직 지워지지 않았다면 호스트에서 종료 기록을 봅니다.

```bash
docker inspect -f '{{.State.OOMKilled}}' web
```

`true`면 메모리 부족으로 커널이 컨테이너 안의 프로세스를 끝냈다는 뜻입니다. 호스트 전체의 메모리가 부족해도 이런 일이 생기고 `oom_kill`도 올라갑니다. 그룹 한도 때문에 끝났다면 [호스트 커널 로그의 `oom_memcg`](/posts/free-memory/)에서 어느 그룹인지 확인합니다.

컨테이너가 새로 뜨면서 그룹도 바뀌면 예전 기록은 새 그룹에 남지 않습니다. 반복해서 종료된다면 실행 중에 네 값을 주기적으로 기록해 둡니다.
