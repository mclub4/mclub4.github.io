---
title: "malloc은 성공했는데 왜 나중에 OOM으로 죽을까"
description: "malloc이 성공해도 RAM은 처음 쓸 때 잡히는 이유를 ps로 보고, 오버커밋 모드별 한도를 확인합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "리눅스는 오버커밋 설정에 따라 RAM과 스왑을 합친 양보다 큰 `malloc` 요청도 허용할 수 있습니다."
  - "프로그램은 가상 주소를 먼저 받고, 커널은 보통 새 페이지에 처음 쓸 때 RAM을 연결합니다."
  - "그때 커널이 메모리를 확보하지 못하면 OOM killer가 프로세스를 끝낼 수 있습니다."
tags: [malloc, 오버커밋, RSS, 페이지 폴트, OOM killer, Redis]
needs: [free-memory, page-fault]
next: [fork-cow]
sources:
  - { t: "리눅스 매뉴얼(man-pages 6.9.1), malloc과 OOM killer", u: "https://manpages.debian.org/trixie/manpages-dev/malloc.3.en.html" }
  - { t: "리눅스 6.12 커널 문서, 가상 주소와 익명 메모리", u: "https://www.kernel.org/doc/html/v6.12/admin-guide/mm/concepts.html" }
  - { t: "리눅스 6.12 커널 문서, 오버커밋 모드와 fork 때의 계산", u: "https://www.kernel.org/doc/html/v6.12/mm/overcommit-accounting.html" }
  - { t: "리눅스 6.12 커널 소스, 예약 한도 계산과 요청 검사", u: "https://github.com/torvalds/linux/blob/v6.12/mm/util.c#L904-L1076" }
  - { t: "리눅스 6.12 커널 문서, cgroup v2의 메모리 사용량과 한도", u: "https://www.kernel.org/doc/html/v6.12/admin-guide/cgroup-v2.html#memory-interface-files" }
---

메모리가 16GiB인 리눅스 서버에서 프로그램이 32GiB를 요청합니다. 서버 설정에 따라 이 요청이 성공할 수도 있습니다. 그런데 그 공간에 데이터를 채우던 중에 메모리가 모자라 프로그램이 갑자기 끝납니다. 처음에 받았다는 32GiB는 어디로 갔을까요?

## 16KiB를 두 가지 방법으로 써 봅니다

C에서 메모리를 요청하는 함수가 `malloc`입니다. 파이썬에서 이 함수를 불러 64MiB를 요청해 봅니다. 먼저 받은 공간의 맨 앞부터 16KiB를 연달아 씁니다. 다시 맨 앞으로 돌아가 4KiB 간격으로 1바이트씩, 모두 16KiB를 씁니다.

리눅스 시험 서버에서 뒤에 나오는 `measure.py`를 실행합니다. 아래는 이 스크립트가 [`ps`](https://manpages.debian.org/trixie/procps/ps.1.en.html)로 파이썬 프로세스의 메모리를 잰 예입니다.

```console
$ python3 measure.py
   VSZ   RSS
 18292 12800 요청 전
 83832 12800 예약 직후
 83832 12800 연달아 쓴 뒤
 83832 78240 페이지마다 쓴 뒤
```

두 열 다 단위는 KiB입니다. 왼쪽 **VSZ**는 프로세스가 잡아 둔 가상 주소 공간의 크기입니다. 가상 주소는 프로그램이 메모리의 위치를 가리킬 때 쓰는 번호입니다. `malloc`은 새로 잡은 공간의 시작 주소를 돌려줍니다. 요청 직후 VSZ가 18,292에서 83,832로 약 64MiB 늘었습니다.

오른쪽 **RSS**는 그중 지금 물리 메모리(RAM)에 올라와 있는 양입니다. 세 번째 줄까지 12,800으로 똑같습니다. 마지막에야 65,440KiB, 약 64MiB가 늘었습니다.

## 1바이트를 써도 한 페이지가 필요합니다

커널은 메모리를 페이지라는 단위로 나눠 관리합니다. 시험 서버에서 기본 페이지 크기를 확인합니다. 아래는 한 페이지가 4KiB일 때 [`getconf`의 출력 형식](https://sourceware.org/git/?p=glibc.git;a=blob;f=posix/getconf.c;hb=glibc-2.43)을 따른 예입니다.

```console
$ getconf PAGESIZE
4096
```

한 페이지가 4 × 1,024 = 4,096바이트입니다. 커널은 보통 가상 주소 공간 64MiB에 쓸 RAM을 한꺼번에 준비하지 않습니다.

프로그램이 아직 RAM과 연결되지 않은 주소에 1바이트를 쓰려고 합니다. CPU는 실행을 잠시 멈추고 커널에 처리를 맡깁니다. 이때 페이지 폴트(page fault)가 났다고 합니다.

커널은 쓰기가 허용된 주소인지 확인한 뒤 RAM에서 빈 페이지를 구해 연결합니다. 그러면 CPU가 방금 멈춘 쓰기를 다시 시도합니다. 같은 페이지 안에서 바로 다음 바이트에 쓸 때는 새 페이지가 필요 없습니다.

```bits
title: 페이지 경계에서 시작해 8바이트를 쓰면
desc: 한 칸은 4KiB 페이지 한 장입니다. 숫자는 그 페이지에 쓴 바이트 수입니다.
rows:
  - label: 연달아 쓰기
    cells: [8, 0, 0, 0, 0, 0, 0, 0]
    groups:
      - { n: 1, t: 4KiB, tone: blue }
      - { n: 7, t: 아직 쓰지 않은 페이지 }
  - label: 4KiB 간격으로 쓰기
    cells: [1, 1, 1, 1, 1, 1, 1, 1]
    groups:
      - { n: 8, t: 32KiB, tone: blue }
```

앞에서 쓴 16KiB는 16,384바이트입니다. 연달아 쓰면 시작 위치에 따라 네다섯 페이지에 걸칩니다. 4KiB 간격으로 쓰면 16,384바이트가 전부 다른 페이지에 들어갑니다. **4KiB짜리 페이지 16,384개가 64MiB**입니다.

그런데 두 번째 쓰기도 같은 공간의 맨 앞에서 시작합니다. 처음에 쓴 네다섯 페이지가 RAM에 그대로 있으면 그만큼은 다시 할당하지 않습니다. 그래서 마지막 두 줄의 RSS 차이는 64MiB보다 작을 수 있습니다.

커널이 [RSS 통계](https://www.kernel.org/doc/html/v6.12/filesystems/proc.html)를 갱신하기까지 시차도 있습니다. 처음 몇 페이지를 쓴 뒤에는 `ps`에 변화가 안 보일 수 있습니다.

큰 페이지를 자동으로 쓰는 [THP](/posts/thp/)가 이 영역에 적용되면 결과가 달라질 수 있습니다. `cat /sys/kernel/mm/transparent_hugepage/enabled`에서 대괄호가 `[always]`에 있는 서버가 그렇습니다. 처음 쓸 때 커널이 2MiB짜리 페이지를 내주면 16KiB만 연달아 써도 첫 반복문 뒤에 RSS가 2MiB 가까이 늘 수 있습니다.

## 쓰는 간격만 바꿔서 직접 재 봅니다

파이썬이 쓸 메모리 외에 64MiB를 더 쓸 여유가 있어야 합니다. 파이썬 3과 procps의 `ps`가 설치된 리눅스 시험 서버에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `measure.py`로 저장합니다. 파이썬에서 C 함수를 부를 때 쓰는 모듈이 `ctypes`입니다. `p[i]`는 받은 공간의 맨 앞에서 `i`바이트만큼 떨어진 자리입니다.

```python
import ctypes as c
import os
import subprocess

def show(stage):
    cmd = ["ps", "-p", str(os.getpid()), "-o", "vsz=,rss="]
    print(subprocess.check_output(cmd).decode().rstrip(), stage)

libc = c.CDLL(None)
libc.malloc.argtypes = [c.c_size_t]
libc.malloc.restype = c.POINTER(c.c_ubyte)
libc.free.argtypes = [c.c_void_p]
libc.free.restype = None
size = 64 * 1024 * 1024
page = os.sysconf("SC_PAGE_SIZE")

print("   VSZ   RSS")
show("요청 전")
p = libc.malloc(size)
if not p:
    raise MemoryError
show("예약 직후")
for i in range(size // page):
    p[i] = 1
show("연달아 쓴 뒤")
for i in range(0, size, page):
    p[i] = 2
show("페이지마다 쓴 뒤")
libc.free(p)
```

시험 서버의 같은 폴더에서 `python3 measure.py`를 실행해 앞의 네 줄과 비교합니다. 첫 반복문에서 `i`는 0, 1, 2 순서로 늘어납니다. 기본 페이지가 4KiB라면 둘째 반복문에서는 0, 4096, 8192 순서입니다. 페이지 크기가 다르면 쓰는 간격과 횟수도 달라집니다. 측정을 마치면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 16GiB 서버에서 32GiB를 예약할 수 있을까

처음 장면에서 프로그램이 받은 32GiB는 가상 주소 공간입니다. 프로그램이 이 공간을 끝까지 쓰지 않을 수도 있습니다. 그래서 리눅스는 RAM과 스왑을 합친 양보다 더 많이 예약해 주기도 합니다. 이를 오버커밋(overcommit)이라고 합니다.

어디까지 허용할지는 `vm.overcommit_memory`가 정합니다. 서버에서 `cat /proc/sys/vm/overcommit_memory`로 현재 값을 확인합니다.

| 값 | 커널이 오버커밋을 검사하는 방법 |
| --- | --- |
| `0` (커널 기본값) | [리눅스 5.2부터](https://github.com/torvalds/linux/commit/8c7829b04c523cdc732cb77f59f03320e09f3386) 한 번에 요청한 양이 RAM과 스왑의 총합을 넘으면 거절합니다. |
| `1` | 요청 크기나 예약 총량을 이유로 거절하지 않습니다. |
| `2` | 새 요청을 포함한 예약 총량이 여유분을 뺀 한도보다 작아야 합니다. |

스왑이 없는 16GiB 서버가 모드 0이라고 해 봅니다. 32GiB를 **한 번에** 요청하면 이 검사에 걸립니다. 8GiB씩 나눠 요청하면 매번 16GiB보다 작으니 네 번 다 통과합니다.

모드 1에서는 32GiB를 한 번에 요청해도 이 검사를 통과합니다. 처음 장면처럼 32GiB를 받으려면 64비트 프로세스의 주소 공간에도 그만큼 여유가 있어야 합니다.

문제는 나중에 그 공간을 채울 때입니다. 앞의 코드에서는 `malloc`이 끝난 뒤 `p[i] = 2`로 새 페이지에 쓸 때 페이지 폴트가 납니다. 이때 커널이 메모리를 구하지 못하면 [OOM killer가 프로세스를 끝낼 수 있습니다](/posts/free-memory/). 메모리를 요청한 프로세스와 종료되는 프로세스가 다를 수도 있습니다.

## 예약에 한도를 두면 어디서 실패할까

모드 2에서는 데이터를 쓰기 전에 `malloc`부터 실패할 수 있습니다. 서버에서 예약 한도와 현재 예약량을 확인합니다. 아래는 [커널이 `/proc/meminfo`에 표시하는 형식](https://raw.githubusercontent.com/torvalds/linux/v6.12/fs/proc/meminfo.c)을 따른 예입니다.

```console
$ grep -E '^(CommitLimit|Committed_AS):' /proc/meminfo
CommitLimit:    24741456 kB
Committed_AS:   24869620 kB
```

`CommitLimit`은 모드 2에서 쓰는 예약 한도입니다. `Committed_AS`는 서버 전체의 현재 예약량입니다. 둘 다 `kB`로 표시하지만 단위는 KiB입니다. 앞의 실험처럼 `malloc`이 새로 공간을 잡으면 아직 쓰지 않은 부분도 예약량에 들어갑니다.

위 예시에서는 예약량이 한도보다 큽니다. 모드 0과 1에서도 두 값은 보이지만 이 한도로 요청을 막지는 않습니다. `Committed_AS`가 더 크다고 지금 당장 RAM이 모자란다는 뜻은 아닙니다.

비율로 한도를 계산할 때는 RAM에서 큰 페이지용으로 따로 확보한 공간(HugeTLB)을 뺍니다. 남은 양에 `vm.overcommit_ratio`로 정한 비율을 적용하고 스왑 전체를 더합니다. 기본 비율은 50%입니다. `vm.overcommit_kbytes`가 0보다 크면 비율을 쓰지 않고 이 설정값에 스왑을 더합니다.

예를 들어 RAM이 16GiB이고 스왑이 8GiB인 서버가 있습니다. HugeTLB로 잡은 공간이 없고 기본 비율을 쓴다면 한도는 **16GiB × 50% + 8GiB = 16GiB**입니다.

커널은 요청을 검사할 때 사용자가 복구 명령을 실행할 여유분을 한도에서 뺍니다. 관리자 권한(`CAP_SYS_ADMIN`)이 없는 프로세스라면 관리자 몫도 뺍니다. 그래서 예약량이 `CommitLimit`에 못 미쳐도 요청이 거절될 수 있습니다. 이때 `malloc`은 주소 대신 `NULL`을 돌려줍니다.

## 저장 전에는 예약량을, 저장 중에는 사용량을 봅니다

Redis는 백그라운드에서 데이터를 저장할 때 `fork`로 자식 프로세스를 만듭니다. 자식이 디스크에 데이터를 쓰는 동안 부모는 계속 새 요청을 받습니다.

부모와 자식은 처음에 데이터 페이지를 공유합니다. 부모가 그 페이지를 고칠 때 [쓰기 시 복사(copy-on-write)](/posts/fork-cow/)로 사본이 생깁니다.

커널은 저장이 끝날 때까지 몇 페이지가 바뀔지 모릅니다. 그래서 `fork`를 할 때 부모와 자식이 따로 쓸 수 있는 공간을 자식 몫으로 한 번 더 셉니다.

예약 한도가 8GiB인 서버에서 Redis가 데이터용으로 5GiB를 예약했다고 해 봅니다. 자식 몫으로 5GiB를 더하면 Redis만으로도 10GiB입니다. 모드 2라면 **저장을 시작하기도 전에 `fork`가 실패합니다.**

[Redis가 `vm.overcommit_memory=1`을 권하는 이유](https://github.com/redis/redis/blob/8.12.2/src/syscheck.c#L117-L144)가 여기에 있습니다. 모드 1에서는 예약 한도 때문에 `fork`가 실패하지 않습니다.

> [!WARNING]
> 모드 1에서도 저장 중에 사본이 늘면 메모리가 모자랄 수 있습니다. 저장하는 동안 서버에서 `free -h`의 `available`이 얼마나 줄어드는지 봅니다.
>
> 컨테이너에서는 서버에 여유가 있어도 그룹 한도에 먼저 닿을 수 있습니다. 호스트에서 cgroup v2를 `/sys/fs/cgroup`에 마운트했다면 그 아래에서 Redis의 그룹을 찾습니다. 그룹 경로는 호스트의 `/proc/<PID>/cgroup`에서 `0::` 뒤에 나옵니다. `<PID>`는 호스트에서 본 Redis의 프로세스 번호입니다.
>
> 저장 중에 해당 그룹과 상위 그룹에서 `memory.current`(사용량)와 `memory.max`(한도)를 비교합니다. 숫자는 바이트 단위입니다. 한도가 `max`이면 그 그룹에는 별도 한도가 없습니다.
