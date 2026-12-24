---
title: "Redis가 저장할 때 메모리가 왜 두 배까지 늘어날까"
description: "Redis가 백그라운드에서 저장하는 동안 같은 양을 써도 어느 페이지를 고치느냐에 따라 필요한 메모리가 달라집니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Redis가 `BGSAVE`로 저장을 시작하면 부모와 자식은 같은 데이터 페이지를 봅니다."
  - "한쪽이 공유 중인 페이지를 고칠 때 커널이 그 페이지를 복사합니다."
  - "저장이 끝나기 전에 거의 모든 페이지를 고치면 데이터가 차지하는 메모리가 평소의 두 배에 가까워집니다."
tags: [Redis, BGSAVE, fork, copy-on-write, Private_Dirty, THP]
needs: [overcommit, rss-pss]
next: [thp]
sources:
  - { t: "Redis 운영 문서, 저장 중에 필요한 메모리", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/admin/" }
  - { t: "리눅스 매뉴얼, fork와 페이지 표 복사", u: "https://man7.org/linux/man-pages/man2/fork.2.html" }
  - { t: "리눅스 커널 문서, smaps와 smaps_rollup", u: "https://docs.kernel.org/filesystems/proc.html" }
  - { t: "Redis 7.0 소스, 자식의 메모리 측정과 로그 출력", u: "https://github.com/redis/redis/blob/7.0.0/src/childinfo.c#L65-L124" }
  - { t: "리눅스 5.8에서 큰 페이지를 복사하는 방식을 바꾼 커밋", u: "https://github.com/torvalds/linux/commit/3917c80280c9" }
---

쇼핑몰에서 새 상품을 등록하지 않고 기존 상품의 재고만 바꾸고 있습니다. 그런데 Redis가 데이터를 디스크에 저장하기 시작하자 메모리 사용량이 가파르게 오릅니다. 저장이 끝나면 다시 내려옵니다. 그동안 메모리에 뭐가 더 들어 있었을까요?

## 저장이 끝날 때 로그에 남는 숫자

Redis에 [`BGSAVE`](https://redis.io/docs/latest/commands/bgsave/) 명령을 보내면 새 요청을 계속 받으면서 데이터를 디스크에 저장합니다. 저장을 시작한 시점의 데이터를 파일 하나에 담습니다. 이 파일을 RDB라고 합니다.

[Redis에 보고된 로그](https://github.com/redis/redis/issues/13757)에서 저장 직후에 나온 메시지 한 줄을 봅니다.

```text
Fork CoW for RDB: current 13445 MB, peak 13445 MB, average 8209 MB
```

`peak` 옆에 13,445MB라고 적혀 있습니다. 이 숫자는 저장 도중에 잰 **메모리** 크기입니다. 파일을 쓰는 데 왜 이렇게 많은 메모리가 들까요?

## 파일에는 10개, 화면에는 9개가 나와야 합니다

저장을 시작할 때 재고가 10개였습니다. 이 상품의 재고를 파일에 적기 전에 하나가 팔렸습니다. 다음 손님에게는 9개가 보여야 합니다. 그런데 파일에 9개를 적으면 저장을 시작한 시점과 맞지 않습니다.

Redis는 `fork()`로 자식 프로세스를 만듭니다. 자식이 파일을 쓰는 동안 원래 프로세스인 부모가 재고를 고칩니다. 둘은 같은 주소에서 어떻게 서로 다른 값을 읽을까요?

리눅스 커널은 메모리를 페이지라는 단위로 나눠 관리합니다. 프로그램이 쓰는 주소가 실제 메모리의 어느 페이지를 가리키는지 프로세스마다 따로 기록합니다. 이 기록을 페이지 표라고 합니다.

`fork()`를 할 때 커널은 부모의 페이지 표를 자식에게 복사해 줍니다. 재고가 든 페이지는 그대로 하나입니다. 커널은 양쪽 페이지 표에서 그 페이지에 바로 쓸 수 없게 표시합니다.

```map
title: 부모가 재고를 9개로 고치기 전과 후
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

곧바로 하나가 더 팔려서 부모가 같은 자리에 8을 쓰면 어떨까요? 이미 부모 혼자 쓰는 페이지라서 더 복사할 필요가 없습니다. 자식이 저장을 마치고 종료하면 커널은 원본이 차지하던 자리를 회수합니다.

## 부모만 고쳤는데 자식이 혼자 쓰는 메모리가 늘어납니다

파이썬으로 32MiB를 미리 채워 두고 `fork()`를 해 봅니다. 자식은 가만히 기다립니다. 부모는 32MiB를 네 구간으로 나눠 한 번에 한 구간씩 고칩니다. 첫 구간만 두 번 고칩니다.

아래는 **자식**의 `/proc/<PID>/smaps_rollup`에서 읽은 값입니다. `<PID>` 자리에는 자식의 프로세스 번호가 들어갑니다. 첫 열은 부모가 `fork()` 이후 한 번이라도 고친 페이지의 비율입니다. 나머지 두 열의 단위는 KiB입니다.

```console
$ python3 cow.py
수정 비율  Shared_Dirty  Private_Dirty
       0%         37292            640
      25%         29008           8924
      25%         29000           8932
      50%         20800          17132
      75%         12608          25324
     100%          4416          33516
```

여기서 `Dirty`는 이미 값을 써 둔 페이지를 가리킵니다. 그중 자식이 부모와 함께 쓰는 페이지의 크기를 더한 값이 `Shared_Dirty`입니다. 자식 혼자 쓰는 페이지를 더한 값은 `Private_Dirty`입니다.

재고가 10개였던 페이지로 돌아가 봅니다. 부모가 사본으로 옮겨 가면 원본은 자식 혼자 봅니다. 자식은 한 글자도 고치지 않았는데 원본이 `Shared_Dirty`에서 `Private_Dirty`로 넘어갑니다.

부모 쪽에서도 사본 한 장만큼 `Private_Dirty`가 늘어납니다. 양쪽의 증가분을 더하면 두 장이지만 실제로 새로 생긴 페이지는 한 장입니다. 두 프로세스가 합쳐서 얼마나 차지하는지 보려면 [각자의 PSS를 더합니다](/posts/rss-pss/).

## 똑같이 2,048바이트씩 고쳤습니다

한 구간은 8MiB입니다. 4KiB짜리 페이지가 2,048개 들어갑니다. 각 페이지의 첫 1바이트만 고쳤으니 한 번에 쓴 양은 2,048바이트입니다.

25%가 두 번 나온 줄을 봅니다. 같은 구간을 다시 고치자 `Private_Dirty`가 8,924KiB에서 8,932KiB로 8KiB 늘었습니다. 다음 구간으로 옮겨 가니 이번에는 8,200KiB가 늘었습니다. 파이썬 자체가 쓰는 메모리도 함께 잡혀서 실행할 때마다 조금씩 달라집니다.

처음부터 끝까지 `Private_Dirty`는 32,876KiB 늘었습니다. 처음에 채워 둔 32MiB와 거의 같습니다. 커널은 `fork()`를 할 때 [자식 몫의 메모리까지 예약합니다](/posts/overcommit/). 실제로 사본은 부모가 새 구간을 고칠 때마다 8MiB씩 늘었습니다.

아래 코드를 `cow.py`로 저장하면 직접 재 볼 수 있습니다. 리눅스 4.14 이상에서 파이썬 3.8 이상으로 실행합니다. `mmap`으로 메모리를 잡을 때 `MAP_PRIVATE`를 지정합니다. 그래야 한쪽이 고친 내용이 다른 쪽에 보이지 않습니다. `MADV_NOHUGEPAGE`로 이 영역에는 큰 페이지를 쓰지 않도록 했습니다.

```python
import mmap
import os

def show(pid, pct):
    with open(f"/proc/{pid}/smaps_rollup") as f:
        for line in f:
            if line.startswith("Shared_Dirty:"):
                shared = int(line.split()[1])
            if line.startswith("Private_Dirty:"):
                private = int(line.split()[1])
    print(f"{pct:8}% {shared:13} {private:14}")

part = 8 * 1024 * 1024
page = mmap.PAGESIZE
data = mmap.mmap(-1, 4 * part, flags=mmap.MAP_PRIVATE)
data.madvise(mmap.MADV_NOHUGEPAGE)
for i in range(0, len(data), page):
    data[i] = 1

r, w = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(w)
    os.read(r, 1)
    os._exit(0)

os.close(r)
try:
    print("수정 비율  Shared_Dirty  Private_Dirty")
    show(pid, 0)
    for block in (0, 0, 1, 2, 3):
        start = block * part
        for i in range(start, start + part, page):
            data[i] += 1
        show(pid, (block + 1) * 25)
finally:
    os.close(w)
    os.waitpid(pid, 0)
```

`os.pipe()`는 부모와 자식이 데이터를 주고받을 통로를 만듭니다. 자식은 `os.read(r, 1)`에서 한 바이트가 오기를 기다립니다. 부모가 측정을 마치고 `os.close(w)`로 통로를 닫으면 자식도 종료합니다.

## 일괄 갱신과 저장 시간이 겹치는지 봅니다

맨 앞의 로그도 같은 원리로 읽을 수 있습니다. 리눅스에서 Redis는 [자식의 `Private_Dirty`를 잽니다](https://github.com/redis/redis/blob/7.0.0/src/zmalloc.c). 자식이 따로 쓴 메모리도 포함하므로 복사한 양을 어림잡는 데 씁니다.

Redis 7.0부터는 마지막 측정값(`current`), 최댓값(`peak`), 평균(`average`)을 로그에 남깁니다. 로그에는 MB라고 찍히지만 Redis는 바이트 수를 1,048,576으로 나눈 몫을 적습니다. 앞의 `peak`는 약 13,445MiB입니다.

같은 최댓값을 [`redis-cli INFO persistence`](https://redis.io/docs/latest/commands/info/)에서도 확인할 수 있습니다. 저장 중에는 `current_cow_peak`, 끝난 뒤에는 `rdb_last_cow_size`를 봅니다. 두 값 모두 바이트 단위입니다.

저장이 오래 걸리면 그 사이에 더 많은 페이지를 고칠 수 있습니다. 인기 상품 몇 개에 주문이 몰린 날과 모든 상품의 재고를 일괄 갱신한 날을 비교해 봅니다. 쓰기 요청 수가 같아도 일괄 갱신 때는 거의 모든 데이터 페이지에 사본이 생길 수 있습니다. 이때 데이터가 차지하는 메모리가 평소의 두 배에 가까워집니다.

시험 환경에서 일괄 갱신과 저장을 동시에 시작해 봅니다. 저장이 끝나면 `rdb_last_cow_size`를 기록합니다. `rdb_last_bgsave_time_sec`로 저장에 몇 초가 걸렸는지도 확인합니다. 이번에는 일괄 갱신이 끝난 뒤에 저장해 봅니다. 저장에 걸린 시간은 비슷한데 복사한 양이 크게 줄었다면 두 작업의 시간을 나눠 잡습니다.

> [!WARNING]
> 큰 페이지를 자동으로 쓰는 기능을 [THP(Transparent Huge Pages)](/posts/thp/)라고 합니다. 예전 리눅스에서는 부모와 자식이 2MiB짜리 페이지를 공유할 때 1바이트만 고쳐도 2MiB를 통째로 복사할 수 있었습니다. 리눅스 5.8부터는 파일에 연결되지 않은 메모리에서 이 동작이 바뀌었습니다. 기본 페이지가 4KiB라면 커널은 페이지 표에서 2MiB 영역을 4KiB씩 나눠 가리킵니다. 그중 쓰려는 4KiB만 복사합니다.
