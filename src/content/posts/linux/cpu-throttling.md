---
title: "CPU 사용률이 30%인데 왜 응답이 늦을까"
description: "압축 작업이 한 주기의 CPU 시간을 다 쓰면 같은 컨테이너의 파일 목록 요청도 기다릴 수 있습니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "한 컨테이너에서 스레드 열 개가 열 코어를 동시에 쓰면 CPU 시간 50ms를 5ms 만에 다 쓸 수 있습니다."
  - "한 코어 기준 1초 평균이 30%여도 100ms 주기의 한도를 다 쓰면 같은 컨테이너의 목록 요청이 다음 주기까지 기다릴 수 있습니다."
  - "응답이 느려진 시간에 컨테이너와 상위 그룹의 `cpu.stat`에서 `nr_throttled`가 늘었는지 봅니다."
tags: [CPU throttling, CFS 쿼터, cpu.max, cpu.stat, cgroup v2, p99]
needs: [cgroup-memory, requests-limits]
next: [utilization-latency, eevdf-scheduler]
sources:
  - { t: "리눅스 커널 문서, cgroup v2의 cpu.max와 cpu.stat", u: "https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu" }
  - { t: "리눅스 커널 문서, CFS 쿼터 분배와 통계", u: "https://docs.kernel.org/scheduler/sched-bwc.html" }
  - { t: "리눅스 6.12 소스, CPU별로 제한 시간을 더하는 곳", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L6018-L6037" }
  - { t: "Docker 공식 문서, --cpus와 CPU 주기 설정", u: "https://docs.docker.com/engine/containers/resource_constraints/#configure-the-default-cfs-scheduler" }
  - { t: "CPython 3.12.3 소스, 압축 중에 GIL을 푸는 곳", u: "https://github.com/python/cpython/blob/v3.12.3/Modules/zlibmodule.c#L376-L378" }
---

파일 목록을 새로 고치면 어쩌다 한 번씩 목록이 늦게 뜹니다. 그때마다 다른 사람이 폴더를 통째로 압축해서 내려받고 있습니다. 두 작업을 함께 처리하는 컨테이너의 CPU 사용률은 1초 평균 30%에 불과합니다.

목록 조회에 걸린 시간을 짧은 순서로 늘어놓으면 99% 지점의 값이 p99입니다. 응답 시간 그래프를 보니 압축할 때마다 이 p99가 튑니다. 압축이 끝난 뒤에 들어온 요청도 늦습니다.

## 50ms는 누구 몫일까

이 컨테이너의 [CPU 한도](/posts/requests-limits/)는 0.5코어입니다. 쿠버네티스의 `limits.cpu: 500m`, Docker의 `--cpus 0.5`와 같은 한도입니다. [cgroup v2](/posts/cgroup-memory/)의 CPU 제어 기능을 켠 리눅스 서버에서 실습합니다. 서버에는 파이썬(CPython 3.12)과 Docker가 필요합니다. 실습 계정으로 Docker를 실행할 수 있어야 합니다.

서버에서 Docker로 같은 한도를 걸고 컨테이너 안의 `cpu.max`를 읽습니다. 아래는 Docker의 설정 예를 커널 문서의 출력 형식에 맞춰 적은 값입니다.

```console
$ docker run --rm --cpus 0.5 python:3.12-slim cat /sys/fs/cgroup/cpu.max
50000 100000
```

두 숫자는 모두 마이크로초(µs) 단위입니다. 뒤의 `100000`은 한 주기가 100ms라는 뜻입니다. 앞의 `50000`은 한 주기 동안 이 컨테이너가 쓸 수 있는 CPU 시간 50ms입니다. 이 몫을 **CFS 쿼터**라고 합니다.

프로그램 안에서 따로 실행할 수 있는 작업 단위를 스레드라고 합니다. 같은 컨테이너의 스레드들이 이 50ms를 나눠 씁니다. 두 스레드가 서로 다른 코어에서 동시에 1ms씩 일한다고 해 봅니다. 실제로는 1ms가 지났지만 CPU 시간은 2ms를 썼습니다.

## 11.7ms 동안 CPU를 얼마나 썼을까

서버에서 Bash로 빈 작업 폴더를 만듭니다. 뒤의 명령도 이 셸에서 실행합니다.

```bash
work=$(mktemp -d /tmp/cpu-test.XXXXXXXX) && cd "$work"
```

서버의 작업 폴더에 아래 내용을 `load.py`로 저장합니다. 2MiB짜리 데이터를 명령 끝에 적은 횟수만큼 압축합니다. `max_workers=10`은 스레드를 열 개까지 쓰겠다는 뜻입니다.

```python
import sys
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

count = int(sys.argv[1])
data = bytes(2 * 1024 * 1024)
start = time.perf_counter()
cpu = time.process_time()
with ThreadPoolExecutor(max_workers=10) as pool:
    list(pool.map(zlib.compress, [data] * count))
elapsed = time.perf_counter() - start
used = time.process_time() - cpu
print(f"elapsed {elapsed * 1000:.1f} ms, CPU {used * 1000:.1f} ms")
```

CPython 3.12에는 한 번에 한 스레드만 파이썬 코드를 실행하게 하는 잠금(GIL)이 있습니다. `zlib.compress`는 실제 압축을 하는 동안 이 잠금을 풉니다. 그래서 여러 코어에서 동시에 압축할 수 있습니다. 파이썬 반복문으로만 계산하면 같은 효과를 기대하기 어렵습니다.

먼저 서버에서 컨테이너를 띄우지 않고 열 번 압축합니다. 이 글의 `elapsed`, `CPU`, `p99` 출력은 논리 CPU가 20개인 리눅스 컴퓨터에서 CPython 3.12.3으로 직접 잰 값입니다. 논리 CPU가 열 개보다 적으면 열 스레드가 동시에 돌지 못해 `elapsed`가 더 깁니다.

```console
$ python3 load.py 10
elapsed 11.7 ms, CPU 59.3 ms
```

`elapsed`는 시계로 잰 시간이고 `CPU`는 이 프로그램의 스레드들이 쓴 CPU 시간의 합입니다. 11.7ms가 흐르는 사이에 CPU를 59.3ms나 썼습니다. 앞의 컨테이너라면 한 주기 몫인 50ms를 넘는 양입니다.

## 압축이 끝나도 목록을 못 보여 줍니다

이제 한도가 있는 컨테이너로 돌아가 봅니다. 계산을 쉽게 하려고 이전 주기에서 남은 시간은 없다고 가정합니다. 주기가 시작되자마자 스레드 열 개가 코어를 하나씩 맡아 동시에 압축합니다. 각자 5ms씩 일하면 5ms 뒤에 압축이 끝납니다. 쓴 CPU 시간은 10 × 5ms, 모두 50ms입니다.

주기가 시작되고 20ms가 지났을 때 목록 요청이 들어옵니다. 압축은 벌써 끝났고 코어도 비어 있습니다. 그런데 같은 컨테이너에서 목록을 만들려니 이번 주기에 쓸 CPU 시간이 남지 않았습니다.

```spans
title: 100ms 주기에 쿼터가 50ms일 때 목록 요청이 기다리는 시간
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
foot: 이전 주기에서 남은 시간은 없습니다. 열 코어가 5ms씩 압축하고 다음 주기에 한 코어가 10ms 동안 목록을 만듭니다.
```

쿼터를 다 써서 커널이 스레드의 실행을 잠시 막는 일을 CPU throttling이라고 합니다. 목록을 만드는 데는 10ms면 됩니다. 그런데 다음 주기가 시작될 때까지 80ms를 기다렸으니 응답 시간은 90ms입니다.

커널은 필요할 때마다 쿼터를 각 CPU에 나눠 줍니다. 기본 단위는 5ms입니다. 한 CPU가 쓰고 남긴 시간 일부는 다음 주기에도 그 CPU에서 쓸 수 있습니다. 그래서 실제로 실행이 막히는 시점은 그림과 조금 다를 수 있습니다.

## 그래프에는 왜 30%로 보일까

사용률을 볼 때는 먼저 100%가 얼마인지 확인합니다. 여기서는 한 코어를 1초 내내 쓰면 100%입니다. 첫 주기에는 압축에 50ms, 둘째 주기에는 목록에 10ms를 썼습니다. 나머지 여덟 주기에 30ms씩 썼다고 해 봅니다. 서버의 셸에서 1초 동안 쓴 CPU 시간을 ms 단위로 더합니다.

```console
$ echo $((50 + 10 + 8 * 30))
300
```

1,000ms 중 300ms를 썼으니 사용률은 30%입니다. 열 주기 내내 30ms씩 고르게 썼어도 그래프에는 똑같이 30%로 나옵니다. 이때는 어느 주기도 50ms를 다 쓰지 않습니다.

## 한도에 걸린 주기는 어떻게 셀까

이번에는 서버에서 컨테이너를 띄우지 않고 200번 압축합니다.

```console
$ python3 load.py 200
elapsed 140.3 ms, CPU 1356.6 ms
```

CPU 시간 1,356.6ms는 한 주기 몫인 50ms의 약 27배입니다.

서버의 작업 폴더에 아래 내용을 `measure.py`로 저장합니다. 컨테이너 안에서 압축 전후에 `cpu.stat`을 읽습니다. 압축 시간 아래에 항목 이름, 실행 전 값, 실행 후 값을 차례로 찍습니다.

```python
import subprocess
import sys

def stats():
    with open("/sys/fs/cgroup/cpu.stat") as f:
        return {k: int(v) for k, v in (line.split() for line in f)}

before = stats()
subprocess.run([sys.executable, *sys.argv[1:]], check=True)
after = stats()
for key in ("nr_periods", "nr_throttled", "throttled_usec"):
    print(key, before[key], after[key])
periods = after["nr_periods"] - before["nr_periods"]
blocked = after["nr_throttled"] - before["nr_throttled"]
if periods:
    print(f"{blocked}/{periods} = {blocked / periods:.1%}")
```

같은 이미지로 두 번 실행합니다. 처음에는 한도를 따로 걸지 않고 두 번째에는 0.5코어로 제한합니다. 서버에서 아래 함수를 실행하면 작업 폴더가 컨테이너에 읽기 전용으로 연결됩니다.

```bash
run_cpu_test() {
  local script=$1 count=$2
  shift 2
  docker run --rm --mount type=bind,src="$PWD",dst=/work,readonly \
    -w /work "$@" python:3.12-slim python3 measure.py "$script" "$count"
}
run_cpu_test load.py 200
run_cpu_test load.py 200 --cpus 0.5
```

한도를 건 실행의 출력은 싣지 않고, 앞에서 잰 CPU 시간으로 기대값만 계산합니다. 100ms마다 50ms씩만 쓸 수 있으므로 27주기 동안 1,350ms를 쓰고, 남은 6.6ms는 28번째 주기 초반에 씁니다. 그래서 `elapsed`는 약 2.7초입니다. 열 스레드가 매 주기 초반에 쿼터를 다 쓰므로 `nr_throttled`도 27 안팎으로 늘어야 합니다.

두 번의 `CPU`를 먼저 비교합니다. 쓴 CPU 시간은 비슷한데 한도를 걸었을 때 `elapsed`가 길어졌다면 그 아래 세 줄을 봅니다. 커널 문서에 나온 세 항목은 모두 누적값이라 실행 전후의 차이를 봅니다.

| 항목 | 두 값의 차이로 알 수 있는 일 |
| --- | --- |
| `nr_periods` | 커널이 한도를 적용한 주기가 몇 번 지났는지 |
| `nr_throttled` | 그중 이 그룹의 한도로 실행이 막힌 주기가 몇 번인지 |
| `throttled_usec` | CPU마다 실행이 막힌 시간을 합치면 몇 µs인지 |

`nr_throttled`의 증가분을 `nr_periods`의 증가분으로 나누면 **제한에 걸린 주기의 비율**입니다. 스크립트는 분모가 0보다 클 때만 마지막 줄에 이 비율을 찍습니다. 앞의 목록 조회 예에서 열 주기 중 첫 주기에만 걸렸다면 1 ÷ 10 = 10%입니다. 요청 열 건 중 한 건이 느렸다는 뜻으로 읽으면 안 됩니다.

컨테이너에 쿼터가 남아 있어도 상위 그룹이 쿼터를 다 쓰면 실행이 막힙니다. 이때는 컨테이너의 `nr_throttled`만 봐서는 원인을 놓칠 수 있습니다.

쿠버네티스 노드에서 앱의 프로세스 번호(PID)로 `/proc/<PID>/cgroup`을 읽습니다. PID는 노드에서 보이는 번호를 씁니다. `0::` 뒤의 경로를 `/sys/fs/cgroup`에 붙이면 앱이 속한 그룹의 폴더입니다. 여기서 파드와 그 위의 그룹까지 한 단계씩 올라갑니다. 각 그룹의 `cpu.max`와 p99가 튄 구간의 `cpu.stat` 증가분을 함께 봅니다. `cpu.max`의 첫 값이 `max`면 그 그룹 자체에는 한도가 없습니다.

> [!WARNING]
> `throttled_usec`를 요청 한 건의 대기 시간으로 읽지 않습니다. 두 코어에서 동시에 20ms씩 실행이 막히면 20ms 동안에도 합계는 40,000µs 늘 수 있습니다.

## 압축 스레드를 줄이면 나아질까

압축 쪽의 [nice 값](/posts/nice-value/)을 올려도 이미 다 쓴 쿼터가 돌아오지는 않습니다. 압축이 조금 늦어도 괜찮다면 동시에 압축하는 스레드 수를 줄여 봅니다.

앞의 계산에서 압축 스레드를 하나로 줄이면 20ms째에 쿼터가 30ms 남습니다. 다른 코어에서 바로 목록을 만들면 30ms째에 끝납니다. 목록 응답 시간은 90ms에서 10ms로 줄어듭니다. 대신 40ms째에 압축 40ms와 목록 조회 10ms로 쿼터를 다 씁니다. 압축은 다음 주기에 10ms를 더 써서 110ms째에 끝납니다.

서버의 작업 폴더에 아래 내용을 `probe.py`로 저장합니다. 200ms마다 압축 열 건을 맡기고 20ms마다 `os.listdir`로 폴더 목록을 읽습니다. 스레드가 늦게 깨어난 시간까지 세려고 조회 예정 시각부터 목록을 다 읽을 때까지 잽니다. 200건을 짧은 순서로 정렬해 198번째 값을 p99로 씁니다.

```python
import os
import sys
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

workers = int(sys.argv[1])
data = bytes(2 * 1024 * 1024)
delays = []
jobs = []
with ThreadPoolExecutor(max_workers=workers) as pool:
    start = time.perf_counter()
    for i in range(200):
        if i % 10 == 0:
            for _ in range(10):
                jobs.append(pool.submit(zlib.compress, data))
        due = start + (i + 1) * 0.020
        time.sleep(max(0, due - time.perf_counter()))
        os.listdir(".")
        delays.append((time.perf_counter() - due) * 1000)
    for job in jobs:
        job.result()
print(f"workers {workers}, p99 {sorted(delays)[197]:.2f} ms")
```

먼저 서버에서 컨테이너를 띄우지 않고 압축 스레드 수만 바꿔 봅니다.

```console
$ python3 probe.py 10
workers 10, p99 0.35 ms
$ python3 probe.py 1
workers 1, p99 0.38 ms
```

이 두 번의 측정에서는 p99가 줄지 않았습니다. 이번에는 앞의 함수로 두 경우 모두 0.5코어 한도를 걸고 비교합니다.

```bash
run_cpu_test probe.py 10 --cpus 0.5
run_cpu_test probe.py 1 --cpus 0.5
```

이 출력도 계산한 기대값만 적습니다. 200ms마다 맡기는 압축 열 건은 앞에서 잰 대로 CPU 시간이 약 59ms라 한 주기의 쿼터 50ms를 넘습니다. 스레드가 열 개면 주기 초반에 쿼터가 바닥나 그 주기의 목록 조회가 최대 80ms쯤 기다립니다. 한 개면 50ms째 무렵에 바닥나 최대 40ms쯤 기다립니다. 실제 값은 논리 CPU 수와 5ms 단위 배분에 따라 달라집니다.

같은 실험을 여러 번 반복합니다. 압축 스레드를 줄였을 때 한도에 걸린 주기의 비율과 목록 조회 p99가 함께 낮아지는지 봅니다. 비율만 낮아졌다면 느린 목록 요청이 빨라졌다고 판단하기 어렵습니다.

압축도 빨리 끝내야 한다면 CPU 한도를 올립니다. 노드의 남는 CPU를 써도 된다면 한도를 없애고 CPU 요청량(`requests.cpu`)만 남길 수도 있습니다.

한가한 주기와 바쁜 주기가 번갈아 온다면 한가할 때 남은 CPU 시간을 모아 뒀다가 바쁠 때 쓸 수 있습니다. [리눅스 5.14](https://github.com/torvalds/linux/blob/v5.14/kernel/sched/core.c#L10415-L10420)부터는 `cpu.max.burst`에 모아 둘 수 있는 최대 시간을 마이크로초(µs) 단위로 지정합니다(기본값 0).

실습이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
