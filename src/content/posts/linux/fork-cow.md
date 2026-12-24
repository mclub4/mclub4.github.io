---
title: "Redis가 저장할 때 메모리가 왜 두 배까지 늘어날까"
description: "Redis가 백그라운드에서 저장하는 동안 같은 양을 써도 어느 페이지를 고치느냐에 따라 필요한 메모리가 달라집니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "리눅스에서 Redis가 `BGSAVE`로 자식을 만들면 부모와 자식은 처음에 같은 데이터 페이지를 봅니다."
  - "부모가 자식과 함께 보던 페이지를 처음 고칠 때 커널이 사본을 만듭니다."
  - "자식이 저장을 마치기 전에 데이터 페이지 대부분에 사본이 생기면 원본과 사본이 차지하는 메모리가 평소의 두 배에 가까워집니다."
tags: [Redis, BGSAVE, fork, copy-on-write, Private_Dirty, THP]
needs: [overcommit, rss-pss]
next: [thp]
sources:
  - { t: "Redis 운영 문서, 저장 중에 필요한 메모리", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/admin/" }
  - { t: "리눅스 매뉴얼, fork와 페이지 표 복사", u: "https://man7.org/linux/man-pages/man2/fork.2.html" }
  - { t: "리눅스 커널 문서, smaps의 PSS와 공유 페이지 집계", u: "https://docs.kernel.org/6.12/filesystems/proc.html" }
  - { t: "리눅스 커널 문서, fork 때 매핑별 예약량 계산", u: "https://docs.kernel.org/6.12/mm/overcommit-accounting.html" }
  - { t: "Redis 8.12.2 소스, 자식의 메모리 측정과 로그 출력", u: "https://github.com/redis/redis/blob/8.12.2/src/childinfo.c#L48-L117" }
---

쇼핑몰에서 새 상품을 등록하지 않고 Redis에 있는 재고 수량만 바꾸고 있습니다. 그런데 Redis가 데이터를 디스크에 저장하기 시작하자 메모리 사용량이 가파르게 오릅니다. 저장이 끝나면 다시 내려옵니다. 그동안 메모리에 뭐가 더 들어 있었을까요?

## 저장이 끝날 때 로그에 남는 숫자

Redis는 [`BGSAVE`](https://redis.io/docs/latest/commands/bgsave/)로 저장을 시작하면 파일 쓰기를 자식 프로세스에 맡깁니다. 원래 프로세스인 부모는 계속 새 요청을 받습니다. 자식은 저장을 시작한 시점의 데이터를 파일 하나에 담습니다. 이 파일을 RDB라고 합니다.

[Redis에 보고된 로그](https://github.com/redis/redis/issues/13757)에서 저장 직후에 나온 메시지 한 줄을 봅니다.

```text
Fork CoW for RDB: current 13445 MB, peak 13445 MB, average 8209 MB
```

리눅스는 메모리를 페이지라는 단위로 나눠 관리합니다. Redis는 저장하는 동안 변경 표시가 있는 페이지 중 자식만 쓰는 분량을 여러 번 잽니다. **그중 가장 큰 값이 `peak`입니다.**

로그에는 MB라고 찍히지만 Redis는 바이트 수를 1,048,576(2²⁰)으로 나눈 몫을 적습니다. 여기서 `peak`는 약 13,445MiB입니다.

## 파일에는 10개, 화면에는 9개가 나와야 합니다

저장을 시작할 때 재고가 10개였습니다. 이 상품의 재고를 파일에 적기 전에 하나가 팔렸습니다. 다음 손님에게는 9개가 보여야 합니다. 그런데 파일에 9개를 적으면 저장을 시작한 시점과 맞지 않습니다.

Redis는 `fork()`로 자식 프로세스를 만듭니다. 자식이 파일을 쓰는 동안 부모가 재고를 고칩니다. 둘은 같은 주소에서 어떻게 서로 다른 값을 읽을까요?

리눅스 커널은 프로그램이 쓰는 주소가 실제 메모리의 어느 페이지를 가리키는지 프로세스마다 따로 기록합니다. 이 기록을 페이지 표라고 합니다.

`fork()`를 할 때 커널은 부모의 페이지 표를 자식에게 복사해 줍니다. 재고가 든 페이지는 그대로 하나입니다. 커널은 양쪽 페이지 표에서 그 페이지에 바로 쓸 수 없게 표시합니다.

```map
title: 부모가 재고를 9개로 고치기 전과 후
desc: 자식이 저장을 마치기 전에 부모가 재고를 한 번 고칩니다.
size: [10.4, 5.2]
groups:
  - { t: fork 직후, x: 0, y: 0, w: 5, h: 5.2 }
  - { t: 주문 처리 후, x: 5.4, y: 0, w: 5, h: 5.2 }
nodes:
  - { id: p, x: 0.3, y: 1, w: 2, h: 1.2, t: 부모 }
  - { id: c, x: 2.7, y: 1, w: 2, h: 1.2, t: 자식 }
  - { id: a, x: 1.4, y: 3.3, w: 2.2, h: 1.5, t: 원본, d: 재고 10개, tone: blue }
  - { id: p2, x: 5.7, y: 1, w: 2, h: 1.2, t: 부모 }
  - { id: c2, x: 8.1, y: 1, w: 2, h: 1.2, t: 자식 }
  - { id: b, x: 5.7, y: 3.3, w: 2, h: 1.5, t: 사본, d: 재고 9개, tone: orange }
  - { id: a2, x: 8.1, y: 3.3, w: 2, h: 1.5, t: 원본, d: 재고 10개, tone: blue }
edges:
  - { from: p, to: a }
  - { from: c, to: a }
  - { from: p2, to: b, tone: orange }
  - { from: c2, to: a2, tone: blue }
```

부모가 재고를 고치려 하면 CPU가 쓰기를 잠시 멈추고 커널에 처리를 맡깁니다. 커널은 새 페이지를 구해 원본을 복사합니다. 그리고 부모의 페이지 표만 고쳐 사본에 쓸 수 있게 합니다. 이제 부모가 쓰기를 다시 시도하면 사본에 9가 들어갑니다.

이렇게 쓰는 순간에 복사하는 방식을 **쓰기 시 복사(copy-on-write, CoW)**라고 합니다. 자식이 먼저 쓰면 자식이 사본을 받습니다.

곧바로 하나가 더 팔려서 부모가 같은 자리에 8을 씁니다. 이미 부모 혼자 쓰는 페이지라서 더 복사할 필요가 없습니다. 자식이 저장을 마치고 종료하면 커널은 원본이 차지하던 자리를 회수합니다.

## 부모만 고쳤는데 자식이 혼자 쓰는 메모리가 늘어납니다

파이썬으로 32MiB를 미리 채워 두고 `fork()`를 해 봅니다. 자식은 가만히 기다립니다. 부모는 32MiB를 네 구간으로 나눠 한 번에 한 구간씩 고칩니다. 첫 구간만 두 번 고칩니다.

리눅스 시험 서버에서 기본 페이지 크기를 확인합니다. 한 페이지가 4KiB(4 × 1,024바이트)라면 [`getconf`](https://sourceware.org/git/?p=glibc.git;a=blob;f=posix/getconf.c;hb=refs/tags/glibc-2.44#l723)는 아래와 같이 출력합니다.

```console
$ getconf PAGESIZE
4096
```

한 구간은 8MiB입니다. 각 페이지의 첫 1바이트만 고칩니다. 구간당 쓰기 횟수는 구간 크기를 페이지 크기로 나눈 `part // page`입니다. 기본 페이지가 4KiB라면 8,192KiB ÷ 4KiB = 2,048번, 모두 2,048바이트를 씁니다.

부모와 자식의 `/proc/<PID>/smaps`에서 실험에 쓴 32MiB 영역만 봅니다. `<PID>`는 각 프로세스의 번호입니다. 첫 열은 부모가 `fork()` 뒤에 한 번이라도 고친 페이지의 비율입니다.

가운데 두 열은 자식의 통계입니다. `Dirty`는 커널이 변경됐다고 표시한 페이지를 뜻합니다. 그중 부모와 함께 보는 페이지는 `Shared_Dirty`에, 자식 혼자 보는 페이지는 `Private_Dirty`에 잡힙니다.

마지막 열은 [부모와 자식의 PSS를 더한 값](/posts/rss-pss/)입니다. 둘이 함께 쓰는 페이지는 반씩, 혼자 쓰는 페이지는 한 장씩 셉니다. 용량은 MiB 단위입니다.

뒤에서 소개할 `cow.py`를 시험 서버에서 실행합니다. 아래 예시에서는 원본과 사본이 모두 RAM에 있다고 가정했습니다. 각 값은 [커널의 집계 방식](https://docs.kernel.org/6.12/filesystems/proc.html)에 따라 계산했습니다.

```console
$ python3 cow.py
수정 비율  Shared_Dirty  Private_Dirty  PSS 합계
       0%            32              0        32
      25%            24              8        40
      25%            24              8        40
      50%            16             16        48
      75%             8             24        56
     100%             0             32        64
```

재고가 10개였던 페이지로 돌아가 봅니다. 부모가 사본으로 옮겨 가면 원본은 자식 혼자 봅니다. 자식은 한 글자도 고치지 않았는데 원본이 `Shared_Dirty`에서 `Private_Dirty`로 넘어갑니다.

부모 쪽에서도 사본 한 장만큼 `Private_Dirty`가 늘어납니다. 양쪽의 증가분을 더하면 두 장이지만 실제로 새로 생긴 페이지는 한 장입니다.

## 같은 구간을 다시 고치면 합계가 그대로입니다

첫 구간을 고치면 원본 32MiB 중 24MiB는 계속 함께 씁니다. 나머지 8MiB는 자식이 원본을, 부모가 사본을 봅니다. 각자의 PSS는 24MiB ÷ 2 + 8MiB = 20MiB입니다. 둘을 더하면 40MiB입니다.

25%가 적힌 두 줄을 봅니다. 같은 구간을 다시 고쳐도 합계는 40MiB입니다. 새 구간을 고칠 때마다 사본이 8MiB씩 늘어납니다. 네 구간을 다 고치면 **원본 32MiB와 사본 32MiB를 합쳐 64MiB**입니다.

이 실험의 32MiB는 쓰기 가능한 비공개 매핑입니다. 커널은 `fork()` 때 이 32MiB를 [자식 몫의 예약량](/posts/overcommit/)에 더합니다. 읽기 전용 파일 매핑은 이 계산에서 빠집니다. 사본은 부모가 공유 중인 페이지를 고칠 때 비로소 RAM을 차지합니다.

## 갱신을 마친 뒤에 자식을 만들어 봅니다

파이썬 3.8 이상이 설치된 리눅스 시험 서버를 씁니다. 파이썬이 쓰는 메모리 외에 RAM이 64MiB 더 필요합니다. 부모와 자식의 `smaps`를 읽을 수 있고 [`MADV_NOHUGEPAGE`](https://man7.org/linux/man-pages/man2/madvise.2.html)를 지원해야 합니다. 시험 서버에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
```

이 폴더에 아래 코드를 `cow.py`로 저장합니다. [`mmap`](https://docs.python.org/3/library/mmap.html)에 `MAP_PRIVATE`를 지정하면 한쪽이 고친 내용이 다른 쪽에 보이지 않습니다. `MADV_NOHUGEPAGE`로 이 영역에는 큰 페이지를 쓰지 않도록 합니다.

```python
import ctypes
import mmap
import os
import sys

part = 8 * 1024 * 1024
page = mmap.PAGESIZE
data = mmap.mmap(-1, 4 * part, flags=mmap.MAP_PRIVATE)
data.madvise(mmap.MADV_NOHUGEPAGE)
addr = ctypes.addressof(ctypes.c_char.from_buffer(data))
region = f"{addr:08x}-{addr + len(data):08x} "
for i in range(0, len(data), page):
    data[i] = 1

def stats(pid):
    with open(f"/proc/{pid}/smaps") as f:
        for line in f:
            if line.startswith(region):
                break
        else:
            raise RuntimeError("32MiB 영역을 따로 찾지 못했습니다.")
        values = {}
        for line in f:
            if line.startswith("VmFlags:"):
                break
            if line.startswith(("Pss:", "Shared_Dirty:", "Private_Dirty:")):
                key, value, unit = line.split()
                values[key] = int(value) / 1024
        return values

def show(pid, pct):
    child = stats(pid)
    shared = child["Shared_Dirty:"]
    private = child["Private_Dirty:"]
    total = stats("self")["Pss:"] + child["Pss:"]
    print(f"{pct:8}% {shared:13g} {private:14g} {total:9g}")

def update(block):
    start = block * part
    for i in range(start, start + part, page):
        data[i] += 1

blocks = (0, 0, 1, 2, 3)
if sys.argv[1:] == ["before"]:
    for block in blocks:
        update(block)
    blocks = ()

r, w = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(w)
    os.read(r, 1)
    os._exit(0)

os.close(r)
try:
    print("수정 비율  Shared_Dirty  Private_Dirty  PSS 합계")
    show(pid, 0)
    for block in blocks:
        update(block)
        show(pid, (block + 1) * 25)
finally:
    os.close(w)
    os.waitpid(pid, 0)
```

`ctypes`로 시작 주소를 알아낸 뒤 영역 크기를 더해 끝 주소를 구합니다. 두 주소가 일치하는 영역을 `smaps`에서 찾습니다. `smaps`의 `kB`는 KiB라서 1,024로 나눠 MiB로 바꿉니다. 자식은 `os.read(r, 1)`에서 기다리다가 부모가 측정을 마치고 파이프를 닫으면 종료합니다.

시험 서버의 작업 폴더에서 `python3 cow.py`를 실행해 앞의 여섯 줄과 비교합니다. 이번에는 같은 폴더에서 `before`를 붙여 갱신을 끝낸 뒤에 자식을 만듭니다. 아래는 앞과 같은 커널 집계 방식으로 계산한 예시입니다.

```console
$ python3 cow.py before
수정 비율  Shared_Dirty  Private_Dirty  PSS 합계
       0%            32              0        32
```

부모가 쓴 양은 같습니다. 이번에는 `fork()` 뒤에 고친 페이지가 없어서 사본도 없습니다. **PSS 합계는 64MiB에서 32MiB로 줄었습니다.** 쇼핑몰이라면 파일에는 갱신이 끝난 뒤의 재고가 남습니다.

## 일괄 갱신과 저장 시간이 겹치는지 봅니다

리눅스에서 Redis는 [자식 프로세스의 `Private_Dirty` 값을 모두 더합니다](https://github.com/redis/redis/blob/8.12.2/src/zmalloc.c#L1121-L1158). 이 합계에는 자식이 따로 쓴 메모리도 포함됩니다. 그래서 이 값으로 실제로 복사한 메모리 양을 어림잡습니다.

[Redis 7.0부터](https://github.com/redis/redis/blob/7.0.0/src/childinfo.c#L98-L103) 로그에 마지막 측정값(`current`), 최댓값(`peak`), 평균(`average`)이 나옵니다. Redis 서버에서 [`redis-cli INFO persistence`](https://redis.io/docs/latest/commands/info/)로 최댓값을 확인할 수 있습니다. RDB 저장 중에는 `current_cow_peak`가 그때까지의 최댓값입니다. 저장에 성공하면 `rdb_last_cow_size`에 이번 저장의 최댓값이 남습니다. 두 값 모두 바이트 단위입니다.

인기 상품 몇 개에 주문이 몰린 날과 재고를 일괄 갱신한 날을 비교해 봅니다. 쓰기 요청 수가 같아도 일괄 갱신 때는 더 많은 페이지에 사본이 생길 수 있습니다.

같은 출력에서 저장 시간(초)인 `rdb_last_bgsave_time_sec`도 봅니다. 저장이 길어지면 그만큼 더 많은 페이지를 고칠 수 있습니다.

일괄 갱신과 저장이 겹친 날에만 최댓값이 크다면 시험 서버에서 갱신을 마친 뒤에 저장해 봅니다. 저장 직후 같은 서버에서 `redis-cli INFO persistence`를 다시 실행합니다. 저장 시간은 비슷한데 `rdb_last_cow_size`가 크게 줄었다면 두 작업의 시간을 나눠 잡습니다.

> [!WARNING]
> 큰 페이지를 자동으로 쓰는 기능을 [THP(Transparent Huge Pages)](/posts/thp/)라고 합니다. 부모와 자식이 파일에 연결되지 않은 2MiB짜리 큰 페이지를 공유한다고 해 봅니다. 예전 리눅스에서는 1바이트만 고쳐도 2MiB를 통째로 복사할 수 있었습니다. [리눅스 5.8부터](https://github.com/torvalds/linux/commit/3917c80280c9)는 기본 페이지가 4KiB라면 페이지 표에서 이 영역을 4KiB씩 나눠 가리킵니다. 그중 쓰려는 4KiB만 복사합니다.
