---
title: "Redis는 왜 THP를 끄고 MongoDB는 켤까"
description: "같은 서버에서 Redis와 MongoDB가 큰 페이지를 쓰는지 따로 확인하고 두 DB의 권장값이 다른 이유를 짚어 봅니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "큰 페이지를 쓰면 CPU가 페이지 표를 덜 읽어도 되지만, 커널이 큰 페이지를 마련하는 동안 요청이 늦어질 수 있습니다."
  - "Redis는 THP를 끄라고 권하고, MongoDB는 x86_64와 ARM64에서 8.0부터 켜라고 권합니다."
  - "두 DB가 한 서버에 있어도 Redis 6.2부터는 Redis 프로세스에서만 THP를 끌 수 있습니다."
tags: [THP, Transparent Huge Pages, TLB, Redis, MongoDB, PostgreSQL]
needs: [fork-cow]
next: [numa]
sources:
  - { t: "리눅스 커널 문서, THP 설정과 사용량 확인", u: "https://docs.kernel.org/admin-guide/mm/transhuge.html" }
  - { t: "Redis 운영 문서, 응답 지연과 큰 페이지", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/#latency-induced-by-transparent-huge-pages" }
  - { t: "MongoDB 운영 문서, TCMalloc과 THP 설정", u: "https://www.mongodb.com/docs/manual/administration/tcmalloc-performance/" }
  - { t: "OSDI 2021, TCMalloc이 큰 페이지에 메모리를 배치하는 방법", u: "https://www.usenix.org/conference/osdi21/presentation/hunter" }
  - { t: "PostgreSQL 문서, huge_pages와 THP의 차이", u: "https://www.postgresql.org/docs/current/runtime-config-resource.html#GUC-HUGE-PAGES" }
---

시험 서버 한 대에 Redis와 MongoDB 8.0을 함께 띄우려고 합니다. Redis 운영 문서에는 리눅스에서 THP라는 기능을 끄라고 적혀 있습니다. MongoDB 문서에는 같은 기능을 켜라고 합니다. 서버는 한 대인데 어느 쪽을 따라야 할까요?

## 켜져 있는데 사용량은 0입니다

리눅스는 메모리를 페이지라는 단위로 나눠 줍니다. THP(Transparent Huge Pages)를 켜면 커널이 필요에 따라 작은 페이지 여러 장을 큰 페이지 한 장으로 묶어 줍니다.

```console
$ cat /sys/kernel/mm/transparent_hugepage/enabled
always [madvise] never
$ grep '^AnonHugePages:' /proc/meminfo
AnonHugePages:         0 kB
```

대괄호 안이 현재 설정입니다. `madvise`일 때는 프로그램이 큰 페이지를 쓰고 싶은 영역을 표시합니다. 커널은 그 영역에만 큰 페이지를 내주려고 합니다.

파일에 연결하지 않고 잡은 메모리를 익명 메모리라고 합니다. `AnonHugePages`는 그중 큰 페이지가 차지하는 용량을 서버 전체에서 더한 값입니다. 커널이 큰 페이지를 허용했는데도 지금 사용량은 0입니다.

## 1바이트를 쓰면 얼마나 받을까

먼저 페이지 크기를 바이트로 확인합니다.

```console
$ getconf PAGESIZE
4096
$ cat /sys/kernel/mm/transparent_hugepage/hpage_pmd_size
2097152
```

기본 페이지는 4KiB, 큰 페이지는 2MiB입니다. 흔히 4KB, 2MB라고 부르는 크기입니다. 여기서 `AnonHugePages`에는 2MiB짜리만 잡힙니다. 리눅스 6.8부터 지원하는 중간 크기의 THP는 빠집니다.

파이썬의 `mmap`으로 4MiB를 잡고 가운데에 1바이트만 써 봅니다. `madvise()`는 메모리를 어떻게 쓸지 커널에 알려 주는 함수입니다. 여기에 `MADV_HUGEPAGE`를 넘겨 큰 페이지를 요청합니다.

아래 코드를 `thp.py`로 저장합니다. 리눅스 4.14 이상에서 파이썬 3.8 이상으로 실행합니다. `/proc/self/smaps_rollup`을 읽으면 이 파이썬 프로세스가 쓰는 양만 볼 수 있습니다.

```python
import mmap

def show():
    with open("/proc/self/smaps_rollup") as f:
        for line in f:
            if line.startswith("AnonHugePages:"):
                print(line.strip())

size = 2 * 1024 * 1024
data = mmap.mmap(-1, 2 * size, flags=mmap.MAP_PRIVATE)
data.madvise(mmap.MADV_HUGEPAGE)
show()
data[size] = 1
show()
```

```console
$ python3 thp.py
AnonHugePages:         0 kB
AnonHugePages:      2048 kB
```

큰 페이지를 요청한 직후에도 0입니다. **1바이트를 쓰고 나서야 2MiB 한 장**이 잡혔습니다. 큰 페이지를 구하지 못하면 기본 페이지를 받아 두 번째 줄에도 0이 나올 수 있습니다.

그런데 왜 처음부터 2MiB만 잡지 않았을까요? 큰 페이지는 시작 주소가 2MiB의 배수여야 합니다. 4MiB를 잡으면 첫 주소가 어디든 가운데 바이트를 포함한 2MiB 한 장이 온전히 들어갑니다.

## 2MiB를 다 읽을 때는 무엇이 줄어들까

데이터베이스(DB)가 주문 내역 2MiB를 메모리에 채워 놓고 반복해서 읽는다고 해 봅니다. CPU는 DB가 쓰는 주소가 실제 메모리의 어디를 가리키는지 찾아야 합니다. 그때마다 페이지 표를 뒤지지 않도록 CPU는 최근에 찾은 결과를 보관합니다. 이 공간이 TLB(Translation Lookaside Buffer)입니다.

4KiB씩 나누면 주문 내역은 512장에 걸쳐 있습니다. 첫 장의 주소를 TLB에서 찾았어도 다음 장을 읽을 때는 그 장의 기록이 따로 필요합니다.

2MiB 한 장에 담으면 어떨까요? 첫 주문을 읽을 때 TLB에 넣은 기록 하나로 마지막 주문의 위치까지 알 수 있습니다. 그 사이에 어느 주문을 읽든 이 기록이 남아 있으면 페이지 표를 다시 볼 필요가 없습니다.

TLB에서 바로 주소를 찾는 비율을 **TLB 적중률**이라고 합니다. 큰 페이지를 써서 적중률이 오르면 CPU가 페이지 표를 읽는 횟수가 줄어듭니다. 그만큼 조회가 빨라질 수 있습니다.

## 빈 메모리가 2MiB인데 왜 기다릴까

큰 페이지 한 장을 받으려면 실제 메모리에서도 2MiB가 연달아 비어 있어야 합니다. 빈자리를 다 더하면 2MiB여도 중간중간 다른 데이터가 끼어 있을 수 있습니다.

```bits
title: A와 B를 오른쪽 빈칸으로 옮기면
desc: 한 칸은 512KiB입니다. A부터 D까지는 사용 중인 메모리입니다.
rows:
  - label: 옮기기 전
    cells: [A, 빈칸, B, 빈칸, C, 빈칸, D, 빈칸]
    groups:
      - { n: 4, t: 빈자리 1MiB, tone: orange }
      - { n: 4, t: 빈자리 1MiB, tone: orange }
  - label: 옮긴 뒤
    cells: [빈칸, 빈칸, 빈칸, 빈칸, C, A, D, B]
    groups:
      - { n: 4, t: 연속된 2MiB, tone: green }
      - { n: 4, t: 사용 중, tone: gray }
```

커널이 사용 중인 페이지를 옮겨서 빈자리를 한데 모으는 일을 메모리 컴팩션(compaction)이라고 합니다. DB가 새 주문을 기록하려고 메모리를 요청한 순간에 이 일이 시작될 수 있습니다. 다 옮길 때까지 DB가 기다리면 그 주문의 응답이 늦어집니다.

```console
$ cat /sys/kernel/mm/transparent_hugepage/defrag
always defer defer+madvise [madvise] never
```

앞에서 본 `enabled`는 **어디에 큰 페이지를 쓸지** 정합니다. `defrag`는 당장 자리가 없을 때 **요청한 쪽이 기다릴지** 정합니다. 두 파일에 같은 이름이 나와도 뜻이 다릅니다.

| 값 | `enabled`에서 고르면 | `defrag`에서 고르면 |
| --- | --- | --- |
| `always` | 조건이 맞는 모든 영역에서 시도합니다. | 자리를 마련하는 동안 요청한 쪽이 기다릴 수 있습니다. |
| `madvise` | 프로그램이 표시한 영역에서만 시도합니다. | 표시한 영역에서만 그렇게 기다릴 수 있습니다. |
| `never` | 자동으로 큰 페이지를 만들지 않습니다. | 빈자리를 모으느라 기다리지 않습니다. |

예를 들어 `enabled`가 `always`이고 `defrag`가 `never`라고 해 봅니다. 마침 2MiB짜리 빈자리가 있으면 큰 페이지를 받을 수 있습니다. 없으면 기본 페이지를 씁니다.

`defrag`에만 있는 `defer`는 빈자리를 모으는 일을 백그라운드에 맡깁니다. DB는 일단 기본 페이지를 받아 일을 계속합니다. 나중에 커널의 `khugepaged`가 메모리를 훑다가 조건이 맞는 구간을 찾으면 작은 페이지들을 큰 페이지로 합칩니다.

`defer+madvise`는 두 방식을 섞습니다. 프로그램이 표시한 영역이면 요청한 쪽이 기다릴 수 있고, 나머지는 백그라운드에 맡깁니다.

## Redis와 MongoDB는 어느 쪽을 고를까

Redis는 메모리 사용량과 응답 시간이 갑자기 늘지 않도록 `enabled`를 `never`로 두라고 권합니다. 예전 커널에서는 [저장 중에 `fork()`로 공유한 큰 페이지](/posts/fork-cow/)에 1바이트만 써도 2MiB를 복사할 수 있었습니다. [리눅스 5.8부터](https://github.com/torvalds/linux/commit/3917c80280c9)는 이런 익명 페이지에서 그 1바이트가 든 4KiB만 복사합니다.

MongoDB도 7.0까지는 THP를 끄라고 권했습니다. MongoDB는 메모리를 나눠 주는 데 TCMalloc이라는 라이브러리를 씁니다. 8.0부터 x86_64와 ARM64에서는 이 라이브러리를 새 버전으로 바꿨습니다.

새 TCMalloc은 작은 메모리 요청이 들어오면 이미 쓰던 큰 페이지의 빈 곳부터 채우려고 합니다. 주문을 여러 페이지에 흩어 놓을 때보다 TLB에 필요한 기록이 줄어듭니다.

이 두 환경에서는 MongoDB를 시작하기 전에 THP를 켜라고 권합니다. MongoDB는 `enabled`를 `always`로, `defrag`를 `defer+madvise`로 설정하라고 권합니다. 같은 디렉터리에 있는 `khugepaged/max_ptes_none`의 권장값은 0입니다. [PPC64LE와 s390x](https://www.mongodb.com/docs/manual/administration/production-notes/)에서는 예전 TCMalloc을 쓰므로 MongoDB 버전과 관계없이 THP를 끄라고 권합니다.

## PostgreSQL의 huge_pages도 꺼야 할까

PostgreSQL은 THP 사용을 권하지 않습니다. 그래도 여러 프로세스가 함께 쓰는 주 공유 메모리에는 큰 페이지를 쓸 수 있습니다. 관리자가 리눅스의 `vm.nr_hugepages`로 [큰 페이지를 따로 예약](https://www.postgresql.org/docs/current/kernel-resources.html#LINUX-HUGE-PAGES)해 둡니다. PostgreSQL은 시작할 때 이 중에서 필요한 만큼 요청합니다.

요청할지 말지는 `huge_pages`로 정합니다. 기본값인 `try`에서는 큰 페이지를 못 받아도 일반 메모리로 시작합니다. `on`으로 두면 큰 페이지가 부족할 때 시작에 실패합니다. [PostgreSQL 17부터](https://www.postgresql.org/docs/17/release-17.html)는 접속한 뒤 `SHOW huge_pages_status;`로 실제로 받았는지 확인할 수 있습니다.

## Redis와 MongoDB를 한 서버에 띄운다면

`enabled`의 기본값은 배포판마다 다릅니다. [Oracle Linux 8](https://docs.oracle.com/en/operating-systems/oracle-linux/8/hugepages/hugepage-ParametersUsedToConfigureTransparentHugePages.html)은 `always`이고 Ubuntu 24.04의 generic 커널은 `madvise`입니다. 부팅 옵션에 따라 이 값이 달라질 수 있습니다. 글 맨 앞에 나온 명령을 실행해 대괄호 안의 값을 확인합니다.

[리눅스 6.8부터](https://docs.kernel.org/6.8/admin-guide/mm/transhuge.html)는 크기별 설정도 봅니다. 같은 디렉터리 아래 `hugepages-2048kB/enabled`가 `inherit`이면 2MiB 페이지도 상위 설정을 따릅니다. 다른 값이면 그 값을 씁니다.

처음에 본 시험 서버가 x86_64라면 우선 MongoDB 8.0의 권장값으로 맞춰 봅니다. [Redis 6.2부터](https://github.com/redis/redis/blob/6.2.0/redis.conf#L1196-L1208) `disable-thp`의 기본값은 `yes`입니다. `enabled`가 `always`이면 Redis는 시작할 때 **자기 프로세스에서만** THP를 끄려고 시도합니다.

두 DB에 데이터를 채운 뒤 아래 두 파일을 읽습니다. `<PID>`에는 각 DB의 프로세스 번호를 넣습니다.

| 확인할 파일 | 어디를 볼까 |
| --- | --- |
| `/proc/<PID>/status` | 리눅스 5.0부터 [`THP_enabled`](https://docs.kernel.org/filesystems/proc.html)가 나옵니다. Redis가 THP를 끄는 데 성공했다면 0입니다. |
| `/proc/<PID>/smaps_rollup` | `AnonHugePages`에 이 프로세스가 쓰는 2MiB짜리 익명 페이지의 총용량이 나옵니다. |

MongoDB 쪽에서 `THP_enabled`가 1이고 `AnonHugePages`가 0이라면 어떨까요? 프로세스가 THP를 막지는 않았지만 지금 쓰는 2MiB짜리 익명 페이지는 한 장도 없다는 뜻입니다.

> [!WARNING]
> `enabled`를 바꿔도 이미 받은 큰 페이지가 곧바로 사라지지는 않습니다. 시험 서버에서 설정을 바꿀 때마다 DB를 다시 시작합니다. 같은 주문을 같은 속도로 넣어 봅니다. 평균 응답 시간과 함께 목표 시간을 넘긴 주문이 몇 건인지도 비교합니다.
