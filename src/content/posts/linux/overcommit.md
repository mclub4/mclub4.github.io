---
title: "malloc은 성공했는데 왜 나중에 OOM으로 죽을까"
description: "같은 16KiB를 써도 위치에 따라 메모리 사용량이 64MiB나 늘어나는 이유를 ps로 확인합니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "리눅스에서 `malloc`으로 큰 공간을 새로 잡으면 우선 가상 주소를 받습니다."
  - "커널은 보통 각 페이지에 처음 쓸 때 그 자리에 RAM을 연결합니다."
  - "예약한 공간을 채우다가 메모리가 모자라면 OOM killer가 프로세스를 끝낼 수 있습니다."
tags: [malloc, 오버커밋, RSS, 페이지 폴트, OOM killer, Redis]
needs: [free-memory]
next: [fork-cow]
sources:
  - { t: "리눅스 매뉴얼, malloc과 OOM killer", u: "https://man7.org/linux/man-pages/man3/malloc.3.html" }
  - { t: "리눅스 커널 문서, 가상 주소와 익명 메모리", u: "https://docs.kernel.org/admin-guide/mm/concepts.html" }
  - { t: "리눅스 커널 문서, 오버커밋 모드와 fork 때의 계산", u: "https://docs.kernel.org/mm/overcommit-accounting.html" }
  - { t: "리눅스 5.2에서 모드 0의 검사 기준을 바꾼 커밋", u: "https://github.com/torvalds/linux/commit/8c7829b04c523cdc732cb77f59f03320e09f3386" }
  - { t: "Redis 운영 문서, 오버커밋 설정과 저장 중의 메모리 사용량", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/admin/" }
---

메모리가 16GB인 서버에서 프로그램이 32GB를 요청합니다. 리눅스 설정에 따라 이 요청이 성공할 수도 있습니다. 그런데 그 공간에 데이터를 채우던 중에 메모리가 모자라 프로그램이 갑자기 끝납니다. 처음에 받았다는 32GB는 어디로 갔을까요?

## 16KiB를 두 가지 방법으로 써 봅니다

C에서 메모리를 요청하는 함수가 `malloc`입니다. 파이썬에서 이 함수를 불러 64MiB를 요청해 봅니다. 먼저 받은 공간의 맨 앞부터 16KiB를 연달아 씁니다. 다시 맨 앞으로 돌아가 4KiB 간격으로 1바이트씩, 모두 16KiB를 씁니다.

매번 [`ps`](https://man7.org/linux/man-pages/man1/ps.1.html)로 파이썬 프로세스의 메모리를 쟀습니다. 두 열 다 단위는 KiB입니다.

```console
$ python3 measure.py
   VSZ   RSS
 18292 12800 요청 전
 83832 12800 예약 직후
 83832 12800 연달아 쓴 뒤
 83832 78240 페이지마다 쓴 뒤
```

왼쪽 **VSZ**는 프로세스가 잡아 둔 가상 주소 공간의 크기입니다. 가상 주소는 프로그램이 메모리의 위치를 가리킬 때 쓰는 번호입니다. `malloc`은 새로 잡은 공간의 시작 주소를 돌려줍니다. 요청 직후 VSZ가 18,292에서 83,832로 약 64MiB 늘었습니다.

오른쪽 **RSS**는 그중 지금 물리 메모리(RAM)에 올라와 있는 양입니다. 세 번째 줄까지 12,800으로 똑같습니다. 마지막에야 65,440KiB, 약 64MiB가 늘었습니다. 같은 양을 썼는데 쓰는 위치에 따라 왜 이렇게 차이가 날까요?

## 1바이트를 써도 한 페이지가 필요합니다

커널은 메모리를 페이지라는 단위로 나눠 관리합니다. 한 페이지가 몇 바이트인지는 `getconf`로 확인합니다.

```console
$ getconf PAGESIZE
4096
```

여기서는 한 페이지가 4,096바이트(4KiB)입니다. 커널은 64MiB의 가상 주소 공간을 잡을 때 RAM까지 한꺼번에 준비하지는 않습니다.

프로그램이 아직 RAM과 연결되지 않은 주소에 1바이트를 쓰려고 하면 어떻게 될까요? CPU가 그 주소에 바로 쓸 수 없어 실행을 잠시 멈추고 커널에 처리를 맡깁니다. 이때 페이지 폴트(page fault)가 났다고 합니다.

커널은 쓰기가 허용된 주소인지 확인한 뒤 RAM에서 빈 페이지를 구해 연결합니다. 그러면 CPU가 방금 멈춘 쓰기를 다시 시도합니다. 같은 페이지 안에서 바로 다음 바이트에 쓸 때는 새 페이지가 필요 없습니다.

```bits
title: 페이지 경계에서 시작해 8바이트를 쓰면
desc: 한 칸이 한 페이지입니다. 숫자는 그 페이지에 쓴 바이트 수입니다.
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

커널이 [RSS 통계](https://docs.kernel.org/filesystems/proc.html)에 페이지 수를 반영하기까지는 시차가 있습니다. 그래서 페이지 수가 조금 늘어도 `ps`에는 바로 보이지 않을 수 있습니다.

큰 페이지를 자동으로 쓰는 기능인 [THP](/posts/thp/)를 `always`로 설정한 서버에서는 결과가 달라질 수 있습니다. 데이터를 처음 쓸 때 커널이 2MiB를 한꺼번에 할당할 수 있기 때문입니다. 그러면 16KiB를 연달아 쓰기만 해도 셋째 줄에 나온 RSS가 늘 수 있습니다.

## 쓰는 간격만 바꿔서 직접 재 봅니다

앞에서 실행한 `measure.py`입니다. 파이썬에서 C 함수를 부를 때 쓰는 모듈이 `ctypes`입니다. `p[i]`는 받은 공간의 맨 앞에서 `i`바이트만큼 떨어진 자리입니다.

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

첫 반복문은 `i`가 0, 1, 2 순서로 늘어납니다. 둘째 반복문은 0, 4096, 8192 순서로 늘어납니다. 페이지 크기가 다른 환경에서는 쓰는 간격과 횟수도 달라집니다.

## 16GB 서버에서 32GB를 예약할 수 있을까

프로그램이 요청한 공간을 항상 끝까지 쓰지는 않습니다. 그래서 리눅스는 RAM과 스왑을 합친 양보다 더 많이 예약해 주기도 합니다. 이를 오버커밋(overcommit)이라고 합니다.

어디까지 허용할지는 `vm.overcommit_memory`가 정합니다. 현재 값은 `cat /proc/sys/vm/overcommit_memory`로 확인합니다.

| 값 | 커널이 새 요청을 검사하는 방법 |
| --- | --- |
| `0` (기본값) | 한 번에 요청한 양이 RAM과 스왑의 총합을 넘으면 거절합니다. |
| `1` | 오버커밋 검사에서는 항상 허용합니다. |
| `2` | 이미 예약한 양에 새 요청까지 더해 시스템 전체 한도를 검사합니다. |

모드 0에서는 요청이 너무 큰지 어림잡아 판단합니다. 리눅스 5.2부터는 **한 번에 요청한 크기**를 기준으로 삼습니다. 스왑이 없는 16GB 서버라면 32GB를 한 번에 요청할 때 이 검사에 걸립니다. 그런데 8GB씩 네 번 요청하면 매번 16GB보다 작으니 네 번 다 이 검사를 통과합니다.

처음 장면은 모드 1로 설정한 64비트 서버입니다. 프로세스별 주소 공간 제한에 걸리지 않으면 한 번에 32GB도 받을 수 있습니다.

문제는 나중에 그 공간을 채울 때입니다. 앞의 코드라면 `malloc`은 이미 끝났고 `p[i] = 2`를 실행하다가 페이지 폴트가 납니다. 이때 커널이 더는 메모리를 구하지 못하면 [OOM killer가 프로세스를 끝낼 수 있습니다](/posts/free-memory/).

## 예약에 한도를 두면 어디서 실패할까

모드 2에서는 서버 전체가 얼마나 예약했는지도 따집니다. `/proc/meminfo`에서 두 줄을 골라 봅니다.

```console
$ grep -E '^(CommitLimit|Committed_AS):' /proc/meminfo
CommitLimit:    24741456 kB
Committed_AS:   24869620 kB
```

`CommitLimit`은 모드 2에서 쓰는 예약 한도입니다. `Committed_AS`는 커널이 집계한 현재 예약량의 합입니다. 앞의 실험에서는 `malloc`이 성공한 순간부터 64MiB가 이 합계에 들어갑니다. RSS가 그대로였던 두 번째 줄에서 말입니다.

그런데 아래 숫자가 위보다 큽니다. 모드 0과 1에서도 두 값은 보이지만 이 한도로 요청을 막지는 않기 때문입니다. `Committed_AS`가 더 크다고 지금 당장 RAM이 모자란다는 뜻은 아닙니다.

모드 2에서 새 요청으로 한도를 넘기면 커널이 그 요청을 거절합니다. 이때는 `malloc`이 주소 대신 실패를 뜻하는 `NULL`을 돌려줍니다. 프로그램은 데이터를 쓰기 전에 요청 크기를 줄여 다시 시도할 수 있습니다.

## Redis는 왜 모드 1을 권할까

모드 2에서는 `malloc`을 부르지 않아도 예약 한도에 걸릴 수 있습니다. Redis가 백그라운드에서 데이터를 저장할 때가 한 예입니다. Redis는 `fork`로 자식 프로세스를 만들어 디스크에 저장하는 일을 맡깁니다. 부모는 계속 새 요청을 받습니다.

처음에는 부모와 자식이 같은 데이터 페이지를 공유합니다. 부모가 데이터를 고쳐도 자식은 저장을 시작할 때의 내용을 읽어야 합니다. 그래서 커널은 부모가 공유 중인 페이지에 쓰려고 할 때 그 페이지를 복사합니다. 이 방식을 [쓰기 시 복사(copy-on-write)](/posts/fork-cow/)라고 합니다.

커널은 저장이 끝날 때까지 몇 페이지가 바뀔지 모릅니다. 그래서 `fork`를 할 때 부모와 자식이 따로 쓸 수 있는 공간을 자식 몫으로 한 번 더 셉니다.

예약 한도가 8GB인 서버에서 Redis가 데이터용으로 5GB를 예약했다고 해 봅니다. 자식 몫으로 5GB를 더하면 Redis만으로도 10GB입니다. 모드 2라면 **저장을 시작하기도 전에 `fork`가 실패합니다.**

Redis가 `vm.overcommit_memory=1`을 권하는 이유가 여기에 있습니다. 이 검사 때문에 자식 프로세스를 못 만드는 일을 피할 수 있습니다.

> [!WARNING]
> 모드 1로 바꿔도 저장 중에 쓸 RAM이 늘지는 않습니다. 시험 환경에서 쓰기 요청이 몰릴 때 백그라운드 저장을 실행해 봅니다. 저장이 끝날 때까지 `free -h`의 `available`이 얼마나 줄어드는지 확인합니다.
