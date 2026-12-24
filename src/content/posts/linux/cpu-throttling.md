---
title: "CPU 사용률이 30%인데 왜 응답이 늦을까"
description: "압축 작업이 CPU 시간 50ms를 5ms 만에 다 쓰면 뒤늦게 들어온 파일 목록 요청도 기다립니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "한 컨테이너에서 스레드 열 개가 열 코어를 동시에 쓰면 CPU 시간 50ms를 5ms 만에 다 쓸 수 있습니다."
  - "1초 평균 사용률이 30%여도 100ms 주기 안에서 한도를 다 쓰면 새 요청까지 다음 주기를 기다립니다."
  - "응답이 느려진 시간에 `cpu.stat`의 `nr_throttled`가 얼마나 늘었는지 봅니다."
tags: [CPU throttling, CFS 쿼터, cpu.max, cpu.stat, cgroup v2, p99]
needs: [cgroup-memory, requests-limits]
next: [utilization-latency]
sources:
  - { t: "리눅스 커널 문서, cgroup v2의 cpu.max와 cpu.stat", u: "https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu" }
  - { t: "리눅스 커널 문서, CFS 쿼터 분배와 통계", u: "https://docs.kernel.org/scheduler/sched-bwc.html" }
  - { t: "리눅스 6.12 소스, CPU별로 제한 시간을 더하는 곳", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L6018-L6037" }
  - { t: "Docker 공식 문서, --cpus와 CPU 주기 설정", u: "https://docs.docker.com/engine/containers/resource_constraints/#configure-the-default-cfs-scheduler" }
  - { t: "cAdvisor의 프로메테우스 지표 목록", u: "https://github.com/google/cadvisor/blob/master/docs/storage/prometheus.md" }
---

파일 목록을 새로 고치면 어쩌다 한 번씩 목록이 늦게 뜹니다. 그때마다 다른 사람이 폴더를 통째로 압축해서 내려받고 있습니다. 압축과 목록 조회를 함께 처리하는 컨테이너의 CPU 사용률은 30%에 불과합니다.

목록 조회에 걸린 시간을 짧은 순서로 늘어놓으면 99% 지점의 값이 p99입니다. 응답 시간 그래프를 보니 압축할 때마다 이 p99가 튑니다. 파일 이름만 읽어 오는데 압축이 끝날 때까지 기다리는 걸까요?

## 50ms는 누구 몫일까

이 컨테이너의 [CPU 한도](/posts/requests-limits/)는 `500m`, 즉 0.5코어입니다. [cgroup v2](/posts/cgroup-memory/)를 쓰는 리눅스에서 Docker로 같은 한도를 걸어 봅니다. 컨테이너 안에서 `cpu.max`를 읽으면 두 숫자가 나옵니다.

```console
$ docker run --rm --cpus 0.5 python:3.12-slim cat /sys/fs/cgroup/cpu.max
50000 100000
```

두 숫자는 모두 마이크로초(µs) 단위입니다. 뒤의 `100000`은 한 주기가 100ms라는 뜻입니다. 앞의 `50000`은 한 주기 동안 이 컨테이너가 쓸 수 있는 CPU 시간 50ms입니다. 이 몫을 **CFS 쿼터**라고 합니다. 리눅스 6.6부터 CPU를 쓸 순서를 정하는 기본 방식이 [EEVDF로 바뀌기 시작했습니다](https://docs.kernel.org/scheduler/sched-eevdf.html). CPU 사용 시간을 제한하는 기능은 지금도 CFS bandwidth control이라고 부릅니다. 쿠버네티스 [기본 설정](https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/)에서도 `limits.cpu`를 `500m`으로 정하면 `cpu.max`에 같은 값이 들어갑니다.

프로그램 안에서 따로 실행할 수 있는 작업 단위를 스레드라고 합니다. 같은 컨테이너의 스레드는 모두 이 50ms를 나눠 씁니다. 두 스레드가 서로 다른 코어에서 동시에 1ms씩 일하면 어떻게 될까요? 실제로는 1ms가 지났지만 쿼터에서는 2ms가 빠집니다.

## 11.3ms 동안 CPU를 얼마나 썼을까

파이썬으로 1MiB짜리 데이터를 만들어 여러 번 압축해 봅니다. 아래 내용을 `load.py`로 저장합니다. 명령 끝의 숫자가 압축 횟수입니다. `max_workers=10`은 스레드를 열 개까지 쓰겠다는 뜻입니다.

```python
import sys
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

count = int(sys.argv[1])
data = bytes(1024 * 1024)
start = time.perf_counter()
cpu = time.process_time()
with ThreadPoolExecutor(max_workers=10) as pool:
    list(pool.map(zlib.compress, [data] * count))
elapsed = time.perf_counter() - start
used = time.process_time() - cpu
print(f"elapsed {elapsed * 1000:.1f} ms, CPU {used * 1000:.1f} ms")
```

먼저 Docker 밖에서 열 번 압축합니다.

```console
$ python3 load.py 10
elapsed 11.3 ms, CPU 54.9 ms
```

`elapsed`는 시계로 잰 시간이고 `CPU`는 이 프로그램의 스레드들이 쓴 CPU 시간의 합입니다. 11.3ms가 흐르는 사이에 CPU를 54.9ms나 썼습니다. 앞의 컨테이너라면 한 주기 몫을 다 써도 모자랄 양입니다.

## 압축이 끝나도 목록을 못 보여 줍니다

이제 한도가 있는 컨테이너로 돌아가 봅니다. 계산을 쉽게 하려고 스레드마다 압축에 딱 5ms씩 쓴다고 해 봅니다. 주기가 시작되자마자 스레드 열 개가 코어를 하나씩 맡아 동시에 일합니다. 5ms 뒤에 압축을 마칠 때까지 쓴 CPU 시간은 10 × 5ms, 모두 50ms입니다.

주기가 시작되고 20ms가 지났을 때 목록 요청이 들어옵니다. 압축은 벌써 끝났고 코어도 비어 있습니다. 그런데 같은 컨테이너에서 목록을 만들려니 이번 주기에 쓸 CPU 시간이 남지 않았습니다.

```spans
title: 압축을 마친 지 15ms 뒤에 목록을 요청하면
axis: { from: 0, to: 120, step: 20, unit: ms }
rows:
  - t: 압축 스레드 10개
    bars:
      - { from: 0, to: 5, t: "5", tone: blue }
  - t: 남은 쿼터
    bars:
      - { from: 5, to: 100, t: 0ms, tone: gray }
  - t: 목록 요청
    bars:
      - { from: 20, to: 100, t: 80ms 대기, tone: orange }
      - { from: 100, to: 110, t: "10", tone: green }
foot: 파란 구간에서는 열 코어가 함께 일하고 초록 구간에서는 한 코어만 일합니다.
```

쿼터를 다 쓰면 커널이 그 그룹에 속한 스레드의 실행을 잠시 막습니다. 이게 CPU throttling입니다. 목록을 만드는 데는 10ms면 됩니다. 그런데 다음 주기가 시작될 때까지 80ms를 기다렸으니 응답 시간은 90ms입니다.

## 그래프에는 왜 30%로 보일까

사용률을 볼 때는 먼저 100%가 얼마인지 확인합니다. 여기서는 한 코어를 1초 내내 쓰면 100%입니다. 첫 주기에는 압축에 50ms, 둘째 주기에는 목록에 10ms를 썼습니다. 나머지 여덟 주기에 30ms씩 썼다고 해 봅니다.

```console
$ echo $((50 + 10 + 8 * 30))
300
```

1,000ms 중 300ms를 썼으니 사용률은 30%입니다. 열 주기 내내 30ms씩 고르게 썼어도 그래프에는 똑같이 30%로 나옵니다. 이때는 어느 주기에도 50ms를 다 쓰지 않았으니 쿼터 때문에 기다릴 일이 없습니다.

## 한도에 걸린 주기는 어떻게 셀까

이번에는 압축 횟수를 200번으로 늘립니다. 먼저 Docker 밖에서 걸린 시간을 잽니다.

```console
$ python3 load.py 200
elapsed 149.5 ms, CPU 1197.2 ms
```

CPU 시간 1,197.2ms는 한 주기 몫인 50ms의 약 24배입니다. Docker에서 한도를 걸고 압축 전후에 `cpu.stat`을 읽어 봅니다. `-i`로 앞에서 저장한 파일을 컨테이너 안의 파이썬에 넘깁니다.

```bash
docker run --rm -i --cpus 0.5 python:3.12-slim sh -c '
  stats() {
    grep -E "^(nr_periods|nr_throttled|throttled_usec) " /sys/fs/cgroup/cpu.stat
  }
  stats
  python3 - 200
  stats
' < load.py
```

이번에는 `elapsed`에 다음 주기를 기다린 시간도 들어갑니다. 실제로 한도에 걸렸는지는 압축 결과 위아래에 찍힌 세 줄로 확인합니다. 모두 누적값이니 두 번째로 읽은 값에서 첫 번째 값을 뺍니다.

| 항목 | 두 값의 차이로 알 수 있는 일 |
| --- | --- |
| `nr_periods` | 커널이 한도를 적용한 주기가 몇 번 지났는지 |
| `nr_throttled` | 그중 몇 주기에서 실행이 막혔는지 |
| `throttled_usec` | CPU마다 실행이 막힌 시간을 합치면 몇 µs인지 |

`nr_throttled`의 증가분을 `nr_periods`의 증가분으로 나눕니다. 이렇게 구한 값이 **제한에 걸린 주기의 비율**입니다. 앞의 목록 조회 예에서 열 주기 중 첫 주기에만 걸렸다면 10%입니다. 잠깐 막혀도 한 번, 80ms를 기다려도 한 번입니다. 요청 열 건 중 한 건이 느렸다는 뜻으로 읽으면 안 됩니다.

쿠버네티스에서 컨테이너 통계를 모으는 cAdvisor에도 두 숫자가 있습니다. p99가 튄 시간대에 해당 컨테이너의 지표를 골라 봅니다.

| `cpu.stat` | cAdvisor 지표 |
| --- | --- |
| `nr_throttled` | `container_cpu_cfs_throttled_periods_total` |
| `nr_periods` | `container_cpu_cfs_periods_total` |

> [!WARNING]
> `throttled_usec`를 요청 한 건의 대기 시간으로 읽지 않습니다. 두 코어에서 동시에 20ms씩 실행이 막히면 20ms 동안에도 합계는 40,000µs 늘 수 있습니다.

## 압축 스레드를 줄이면 나아질까

압축 쪽의 [nice 값](/posts/nice-value/)을 올려도 이미 다 쓴 쿼터가 돌아오지는 않습니다. 압축이 조금 늦어도 괜찮다면 동시에 압축하는 스레드 수를 줄여 봅니다.

앞의 예에서 압축을 한 스레드에 맡기면 어떻게 될까요? 목록 요청이 들어온 시점에 압축에 쓴 시간은 20ms뿐입니다. 아직 30ms가 남았으니 다른 코어에서 바로 목록을 만들 수 있습니다. 대신 두 작업을 합쳐 50ms를 다 쓰면 이번에는 압축 쪽이 다음 주기를 기다립니다.

압축도 빨리 끝내야 한다면 CPU 한도를 올려 봅니다. 노드에 남는 CPU를 자유롭게 써도 된다면 한도를 빼고 CPU 요청량(`requests.cpu`)만 남길 수도 있습니다. 같은 양을 압축하면서 같은 간격으로 목록을 요청해 봅니다. 제한에 걸린 주기의 비율과 목록 조회 p99가 함께 낮아졌는지 비교합니다.

한가한 주기와 바쁜 주기가 번갈아 온다면 남은 CPU 시간을 모아 뒀다가 쓸 수도 있습니다. [리눅스 5.14](https://github.com/torvalds/linux/blob/v5.14/kernel/sched/core.c#L10415-L10420)부터 `cpu.max.burst`에 모아 둘 수 있는 최대 시간을 µs 단위로 적습니다. 기본값은 0입니다. `10000`으로 정하고 앞서 10ms를 모아 뒀다면 압축에 50ms를 써도 목록을 만들 10ms가 남습니다.
