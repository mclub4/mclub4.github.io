---
title: "리눅스 6.6부터 CPU를 나눠 주는 방식이 바뀌었다"
description: "커널을 업그레이드한 뒤 스케줄러 설정 파일이 사라진 이유를 CFS와 EEVDF의 차이로 설명합니다."
category: linux
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스 6.6부터는 EEVDF가 일반 작업의 실행 순서를 정합니다. 자기 몫을 넘기지 않은 작업(lag가 0 이상) 중 가상 마감 시각이 가장 이른 작업이 다음 차례입니다."
  - "nice 값에 따른 가중치가 CPU 몫을 정합니다. EEVDF에서 한 번에 받는 시간 조각은 nice와 상관없이 같습니다. CPU가 8개 이상이면 기본값은 3ms이고 6.15부터는 2.8ms입니다."
  - "6.12부터는 sched_setattr()로 작업마다 시간 조각을 따로 정할 수 있습니다. sched_ext로 BPF 스케줄러를 실행할 수도 있습니다."
tags: [EEVDF, CFS, 스케줄러, nice, lag, sched_ext]
needs: [nice-value, cpu-throttling]
next: [load-average]
sources:
  - { t: "리눅스 6.12 커널 문서: EEVDF Scheduler", u: "https://docs.kernel.org/6.12/scheduler/sched-eevdf.html" }
  - { t: "커밋 147f3efaa241: sched/fair: Implement an EEVDF-like scheduling policy", u: "https://github.com/torvalds/linux/commit/147f3efaa24182a21706bca15eab2f3f4630b5fe" }
  - { t: "리눅스 6.12 소스: kernel/sched/fair.c, lag와 가상 마감 시각", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L702-L746" }
  - { t: "리눅스 6.5 소스: kernel/sched/fair.c, CFS의 sched_slice()", u: "https://github.com/torvalds/linux/blob/v6.5/kernel/sched/fair.c#L725-L780" }
  - { t: "리눅스 6.12 커널 문서: Extensible Scheduler Class", u: "https://docs.kernel.org/6.12/scheduler/sched-ext.html" }
---

서버 커널을 6.5에서 6.12로 올리자 부팅 때마다 실행하던 튜닝 스크립트가 실패합니다. 오류 메시지는 다음과 같습니다.

`cat: /sys/kernel/debug/sched/min_granularity_ns: No such file or directory`

스크립트는 값을 바꾸기 전에 지금 값을 `cat`으로 읽어 두는데, 그 줄에서 멈췄습니다. 이 파일로 작업이 한 번에 쓸 수 있는 최소 CPU 시간을 정했습니다. 리눅스 6.6에서 일반 작업에 CPU 시간을 나눠 주는 방식이 바뀌면서 이 파일이 사라졌습니다.

## 시간 설정이 base_slice_ns로 바뀌었습니다

스케줄러는 실행 준비를 마친 작업 중 다음에 CPU를 쓸 작업을 고르는 커널 코드입니다.

커널은 스케줄러 설정 일부를 디버깅용 파일 시스템인 debugfs에 파일로 보여 줍니다. 보통 `/sys/kernel/debug`에 마운트합니다.

리눅스 [6.5의 `debug.c`](https://github.com/torvalds/linux/blob/v6.5/kernel/sched/debug.c#L350-L353)에서 만들던 시간 설정 파일은 네 개였습니다. `latency_ns`, `min_granularity_ns`, `idle_min_granularity_ns`, `wakeup_granularity_ns`입니다. [6.6부터](https://github.com/torvalds/linux/blob/v6.6/kernel/sched/debug.c#L350)는 이 네 파일 대신 `base_slice_ns` 하나만 만듭니다.

논리 CPU가 8개 이상인 리눅스 6.12 서버에서 확인합니다. debugfs는 root만 읽을 수 있어 `sudo`를 씁니다. 아래는 [6.12 `debug.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/debug.c#L498-L515)의 파일 목록과 [기본값 계산](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L188-L220) 방식을 따른 예시입니다.

```console
$ sudo ls /sys/kernel/debug/sched | grep '_ns$'
base_slice_ns
migration_cost_ns
$ sudo cat /sys/kernel/debug/sched/base_slice_ns
3000000
```

`base_slice_ns`는 3000000나노초, 즉 3ms입니다. `migration_cost_ns`는 작업을 다른 CPU로 옮길지 판단할 때 쓰는 값으로 6.5에도 있었습니다.

6.12에서 `base_slice_ns`의 기본값은 0.75ms에 `1 + log2(CPU 수)`를 곱해 구합니다. 이때 `log2`의 소수점 이하는 버립니다. 켜져 있는 CPU가 8개를 넘어도 8개로 계산합니다. 그래서 CPU가 8개 이상이면 `0.75 × (1 + 3) = 3`ms입니다. CPU가 4개면 2.25ms, 1개면 0.75ms입니다.

[6.15부터는](https://github.com/torvalds/linux/commit/2ae891b826958b60919ea21c727f77bcd6ffcc2c) 0.75ms 대신 0.7ms를 곱합니다. 따라서 CPU가 8개 이상이면 기본값은 2.8ms입니다.

도입의 튜닝 스크립트에서는 `min_granularity_ns`를 읽고 쓰는 줄을 지웁니다. 비슷한 조정이 꼭 필요하면 `base_slice_ns`로 바꾸되, debugfs의 파일 이름은 다음 버전에서 또 바뀔 수 있습니다. 그래서 `[ -e 파일 ]`로 파일이 있는지 먼저 검사하고 없으면 건너뛰게 씁니다.

## CFS는 nice 값에 따라 시간 조각의 길이를 달리했습니다

작업이 한 번에 쓸 수 있는 CPU 시간을 시간 조각이라고 합니다. 리눅스 6.5까지 쓰던 CFS(Completely Fair Scheduler)는 [nice 값](/posts/nice-value/)에 따라 작업마다 가중치를 정했습니다.

CFS는 각 작업이 CPU를 쓴 시간에 `1024 ÷ 가중치`를 곱해 누적했습니다. 이 값이 가상 실행 시간(`vruntime`)입니다. CFS는 가상 실행 시간이 가장 짧은 작업을 다음에 실행했습니다.

시간 조각은 [`sched_slice()`](https://github.com/torvalds/linux/blob/v6.5/kernel/sched/fair.c#L741-L780)가 정했습니다. 기준 주기(`latency_ns`)를 각 작업의 가중치에 비례해 나눴습니다. 계산 결과가 `min_granularity_ns`보다 작으면 이 최솟값을 적용했습니다.

리눅스 6.5에서 CPU가 8개 이상이면 기준 주기는 `6ms × 4 = 24ms`입니다. 시간 조각의 최솟값은 `0.75ms × 4 = 3ms`입니다.

한 CPU에서 nice 0인 작업(가중치 1024)과 nice 10인 작업(가중치 110)이 경쟁한다고 가정합니다. nice 0인 작업의 시간 조각은 `24 × 1024 ÷ 1134 ≈ 21.7ms`입니다. nice 10인 작업은 `24 × 110 ÷ 1134 ≈ 2.3ms`로 최솟값에 못 미쳐 3ms를 받습니다.

```compare
title: CPU 8개 이상, nice 0과 nice 10이 한 CPU에서 경쟁할 때
panels:
  - t: CFS (6.5까지)
    steps:
      - 고르는 기준 | vruntime이 가장 작은 작업
      - nice 0의 조각 | 약 21.7ms
      - nice 10의 조각 | 3ms (최솟값)
  - t: EEVDF (6.6~6.14)
    tone: blue
    steps:
      - 고르는 기준 | lag 0 이상 중 가상 마감이 가장 이른 작업
      - nice 0의 조각 | 3ms
      - nice 10의 조각 | 3ms
```

CFS에서 실행 차례를 앞당기려면 사실상 nice 값을 낮춰야 했습니다. 그러면 그 작업의 CPU 몫도 함께 커졌습니다.

## EEVDF는 다음 작업을 어떻게 고를까

EEVDF(Earliest Eligible Virtual Deadline First)는 1995년 논문에서 나온 방식입니다. Peter Zijlstra가 2023년에 공개한 [구현](https://github.com/torvalds/linux/commit/147f3efaa24182a21706bca15eab2f3f4630b5fe)을 리눅스 6.6에 적용했습니다. 이 버전은 2023년 10월 30일에 나왔습니다.

EEVDF도 작업마다 `vruntime`을 계산합니다. 실행 중인 작업을 포함해 대기열 전체의 `vruntime`을 가중 평균한 값이 V입니다.

각 작업의 CPU 몫과 실제 사용 시간의 차이를 나타내는 값이 [lag](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L702-L746)입니다. 계산식은 `가중치 × (V − 내 vruntime)`입니다. lag가 양수면 자기 몫보다 적게 썼고, 음수면 더 많이 썼습니다. **lag가 0 이상인 작업만 다음 실행 후보가 됩니다.**

후보 중에서는 가상 마감 시각이 가장 이른 작업을 고릅니다. 가상 마감 시각은 작업이 새 시간 조각을 다 썼을 때의 가상 실행 시간입니다. [`update_deadline()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L1007-L1029)은 시간 조각을 새로 배정할 때마다 `vruntime + 조각 × 1024 ÷ 가중치`로 이 시각을 계산합니다. 트리에서 해당 작업을 찾는 과정은 [red-black tree 글](/posts/red-black-tree/)에서 설명했습니다.

```bars
title: 시간 조각을 새로 받을 때 가상 마감 시각이 얼마나 뒤에 놓일까
desc: 리눅스 6.12, CPU 8개 이상에서 vruntime에 더하는 값입니다.
rows:
  - { t: "nice 0, 조각 1ms", v: 1, label: 1ms, tone: green }
  - { t: "nice 0, 기본 조각 3ms", v: 3, label: 3ms, tone: blue }
  - { t: "nice 10, 기본 조각 3ms", v: 27.9, label: 약 27.9ms, tone: orange }
```

기본 설정에서는 두 작업 모두 한 번에 3ms를 받습니다. 다만 nice 10인 작업은 가상 마감 시각을 구할 때 `vruntime`에 `3 × 1024 ÷ 110 ≈ 27.9`ms를 더합니다. 그래서 nice 0인 작업보다 실행 차례가 덜 자주 돌아옵니다. 장기적으로는 CFS 때처럼 가중치 비율인 1024 대 110으로 CPU 시간을 나눠 씁니다.

반대로 nice 0인 작업의 시간 조각을 3ms에서 1ms로 줄이면 가상 마감 시각이 앞당겨집니다. 그만큼 실행 후보에 들었을 때 먼저 뽑힐 가능성이 커집니다. EEVDF에서는 **nice가 몫을 정하고 조각 길이가 차례를 정합니다.** CFS에서 하나로 묶여 있던 두 손잡이가 나뉘었습니다.

## 6.12부터는 작업마다 시간 조각을 따로 정할 수 있습니다

아래 날짜는 각 커널 버전에 태그를 붙인 날입니다.

```timeline
title: EEVDF가 들어온 뒤의 주요 변화
events:
  - at: 2023년 10월 30일
    t: 6.6, EEVDF로 전환
    d: latency_ns 등이 사라지고 base_slice_ns가 생김
  - at: 2024년 11월 17일
    t: 6.12, 남은 기능을 채움
    d: 작업별 조각, 짧은 조각의 선점, 잠든 작업 늦게 빼기, sched_ext
    tone: blue
```

리눅스 6.12부터는 일반 작업이 [`sched_setattr()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/syscalls.c#L304-L315)를 호출할 때 `sched_runtime`으로 시간 조각의 길이를 지정할 수 있습니다. 범위는 0.1ms부터 100ms까지입니다.

[커밋 85e511df3cec](https://github.com/torvalds/linux/commit/85e511df3cec46021024176672a748008ed135bf)부터는 깨어난 작업의 조각이 더 짧으면 지금 실행 중인 작업을 밀어낼 수 있습니다. 이처럼 스케줄러가 실행 중인 작업을 멈추고 다른 작업에 CPU를 넘기는 일을 선점이라고 합니다.

[커밋 152e11f6df29](https://github.com/torvalds/linux/commit/152e11f6df293e816a6a37c69757033cdc72667d)에서는 작업이 잠들 때 대기열에서 빼는 시점도 바꿨습니다. lag가 음수인 작업이 잠들면 스케줄러는 lag가 0이 될 때까지 그 작업을 대기열에 둡니다. 그래야 작업이 잠깐 잠들었다 깨도 자기 몫보다 CPU를 더 쓴 기록이 사라지지 않습니다.

util-linux 2.41부터는 [`chrt`](https://github.com/util-linux/util-linux/blob/v2.42.4/schedutils/chrt.1.adoc)로 시간 조각의 길이를 지정할 수 있습니다. 리눅스 6.12 서버의 Bash에서 `sleep`의 시간 조각을 1ms로 바꿔 봅니다. 아래 예시는 [chrt 소스](https://github.com/util-linux/util-linux/blob/v2.42.4/schedutils/chrt.c#L165-L262)의 출력 형식을 따랐습니다. 프로세스 ID(PID)는 `...`로 줄였습니다.

```console
$ ( sleep 60 & pid=$!
    trap 'kill "$pid"' EXIT
    chrt --pid "$pid"
    sudo chrt --pid -o -T 1000000 0 "$pid"
    chrt --pid "$pid" )
pid ...'s current scheduling policy: SCHED_OTHER
pid ...'s current scheduling priority: 0
pid ...'s current runtime parameter: 3000000
pid ...'s current scheduling policy: SCHED_OTHER
pid ...'s current scheduling priority: 0
pid ...'s current runtime parameter: 1000000
```

변경 전후의 `current runtime parameter` 값을 비교합니다. 첫 값인 3000000ns는 CPU 8개 이상일 때의 기본값입니다. 리눅스 6.12의 [`sched_getattr()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/syscalls.c#L945-L955)는 시간 조각을 따로 지정하지 않아도 현재 조각의 길이를 반환합니다.

`-o`는 일반 작업에 쓰는 스케줄링 정책(SCHED_OTHER)을 지정합니다. 명령에서 PID 바로 앞의 0은 이 정책에서 쓰는 우선순위입니다. `-T 1000000`으로 시간 조각을 바꾸고 나면 출력에도 1000000ns, 즉 1ms가 표시됩니다.

응답이 급한 서비스에 이 값을 주면 CPU 몫은 그대로 두고 차례를 앞당깁니다. 다만 작업이 한 번에 실제로 쓰는 CPU 시간보다 조각을 짧게 잡으면 선점이 잦아집니다.

같은 서버에서 앞의 두 커밋이 넣은 `PREEMPT_SHORT`, `DELAY_DEQUEUE`와 6.6부터 있던 `RUN_TO_PARITY`가 켜져 있는지도 봅니다. `RUN_TO_PARITY`는 실행 중인 작업이 조각을 다 쓰거나 lag가 음수가 되기 전에는 깨어난 작업이 밀어내지 못하게 합니다.

아래 예시는 [6.12 `features.h`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/features.h)의 기본값과 [`sched_feat_show()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/debug.c#L56-L68)의 출력 형식을 따랐습니다. 꺼진 기능은 이름 앞에 `NO_`가 붙습니다.

```console
$ sudo cat /sys/kernel/debug/sched/features | tr ' ' '\n' |
  grep -E '^(NO_)?(RUN_TO_PARITY|PREEMPT_SHORT|DELAY_DEQUEUE)$'
RUN_TO_PARITY
PREEMPT_SHORT
DELAY_DEQUEUE
```

## sched_ext로 BPF 스케줄러를 실행할 수 있습니다

리눅스 6.12에는 [sched_ext](https://docs.kernel.org/6.12/scheduler/sched-ext.html)라는 스케줄러 클래스도 추가됐습니다. BPF 프로그램으로 스케줄링 방식을 정합니다. 커널은 이 작은 프로그램을 검증한 뒤 실행합니다.

기본적으로 BPF 스케줄러는 일반 작업을 모두 맡습니다. 일부 작업만 맡으려면 `SCX_OPS_SWITCH_PARTIAL`을 지정합니다. 오류가 나거나 실행할 수 있는 작업이 오랫동안 멈춰 있으면 커널은 기본 스케줄러로 돌아갑니다. BPF 스케줄러가 실행 중이면 `/sys/kernel/sched_ext/state`에 `enabled`가 표시됩니다.

> [!WARNING]
> `base_slice_ns`와 `features`는 debugfs에서 제공하는 디버깅용 설정입니다. 커널 버전이 바뀌면 이번처럼 설정 이름이 달라지거나 파일이 사라질 수 있습니다. 한 서비스에서만 응답이 느리다면 서버 전체 설정을 바꾸기 전에 `chrt -T`로 해당 작업의 시간 조각부터 조절합니다.
