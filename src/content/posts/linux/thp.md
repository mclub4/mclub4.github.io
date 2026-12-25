---
title: "Redis는 왜 THP를 끄고 MongoDB는 켤까"
description: "같은 서버에서 Redis와 MongoDB가 큰 페이지를 쓰는지 따로 확인하고 두 DB의 권장값이 다른 이유를 짚어 봅니다."
category: linux
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "Redis는 저장 중에 응답이 늦어질 수 있어 THP를 끄라고 권합니다."
  - "MongoDB는 8.0부터 x86_64와 ARM64 리눅스에서 CPU의 주소 변환 부담을 줄이려고 THP를 켜라고 권합니다."
  - "Redis 6.2부터는 시작할 때 상위 `enabled`가 `always`이고 `disable-thp`가 `yes`이면 Redis에서만 THP를 끄려고 시도합니다."
tags: [THP, Transparent Huge Pages, TLB, Redis, MongoDB]
needs: [fork-cow]
next: [numa]
sources:
  - { t: "리눅스 6.12 커널 문서, THP 설정과 사용량 확인", u: "https://docs.kernel.org/6.12/admin-guide/mm/transhuge.html" }
  - { t: "Redis 운영 문서, 응답 지연과 큰 페이지", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/#latency-induced-by-transparent-huge-pages" }
  - { t: "Redis 8.12.2 소스, THP 설정 확인과 프로세스별 비활성화", u: "https://github.com/redis/redis/blob/8.12.2/src/server.c#L7619-L7647" }
  - { t: "MongoDB 8.0 운영 문서, TCMalloc과 THP 설정", u: "https://www.mongodb.com/docs/v8.0/administration/tcmalloc-performance/" }
  - { t: "TCMalloc 설계 문서, 작은 요청을 큰 페이지에 모으는 방법", u: "https://github.com/google/tcmalloc/blob/cdbb11ce374026a5d0d63c5b1c0d018fcf54b32f/docs/temeraire.md#L123-L128" }
---

리눅스 시험 서버 한 대에 Redis와 MongoDB 8.0을 함께 띄우려고 합니다. Redis 운영 문서에는 메모리를 큰 단위로 나눠 주는 기능을 끄라고 적혀 있습니다. MongoDB 문서에는 같은 기능을 켜라고 합니다. 서버는 한 대인데 어느 쪽을 따라야 할까요?

## 켜져 있는데 사용량은 0입니다

리눅스는 메모리를 페이지라는 단위로 나눠 줍니다. THP(Transparent Huge Pages)를 켜면 커널이 처음부터 큰 페이지를 내줄 수 있습니다. 나중에 작은 페이지 여러 장을 한 장으로 합치기도 합니다.

THP를 지원하는 x86_64 리눅스 6.12 시험 서버에서 설정과 사용량을 봅니다. 아래는 [커널 소스](https://github.com/torvalds/linux/blob/v6.12/mm/huge_memory.c#L280-L294)와 `/proc/meminfo` 형식을 따른 예시입니다.

```console
$ cat /sys/kernel/mm/transparent_hugepage/enabled
always [madvise] never
$ cat /sys/kernel/mm/transparent_hugepage/hugepages-2048kB/enabled
always [inherit] madvise never
$ grep '^AnonHugePages:' /proc/meminfo
AnonHugePages:         0 kB
```

대괄호 안이 현재 설정입니다. [리눅스 6.8부터](https://docs.kernel.org/6.8/admin-guide/mm/transhuge.html)는 크기별로도 설정할 수 있습니다. 두 번째 명령의 `inherit`은 2MiB 페이지가 상위 설정을 따른다는 뜻입니다. 상위 설정이 `madvise`이므로 커널은 프로그램이 표시한 영역에만 2MiB 페이지를 내주려고 합니다.

파일에 연결하지 않고 잡은 메모리를 익명 메모리라고 합니다. 이 서버의 `AnonHugePages`는 2MiB짜리 익명 THP의 용량을 서버 전체에서 더한 값입니다. 더 작은 THP는 빠집니다. 2MiB 페이지를 허용했는데도 사용량은 0입니다.

## 1바이트를 쓰면 얼마나 받을까

시험 서버에서 기본 페이지와 큰 페이지의 크기를 바이트로 확인합니다. 리눅스 커널의 x86_64 페이지 크기를 기준으로 한 예시입니다.

```console
$ getconf PAGESIZE
4096
$ cat /sys/kernel/mm/transparent_hugepage/hpage_pmd_size
2097152
```

기본 페이지는 4KiB(4 × 1,024바이트)입니다. `hpage_pmd_size`는 페이지 표의 중간 단계인 PMD에서 한 항목이 가리키는 크기입니다. 여기서는 2MiB(2 × 1,024 × 1,024바이트)입니다.

파이썬의 `mmap`으로 큰 페이지 두 장만큼 주소를 잡고 가운데에 1바이트만 써 봅니다. [`madvise()`에 `MADV_HUGEPAGE`를 넘기면](https://man7.org/linux/man-pages/man2/madvise.2.html) 커널에 큰 페이지를 쓰고 싶은 영역을 표시할 수 있습니다.

[파이썬 3.8 이상](https://docs.python.org/3.15/library/mmap.html)이 있는 시험 서버에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

그 안에 아래 코드를 `thp.py`로 저장합니다.

```python
import mmap

def show():
    with open("/proc/self/smaps_rollup") as f:
        for line in f:
            if line.startswith("AnonHugePages:"):
                print(line.strip())

with open("/sys/kernel/mm/transparent_hugepage/hpage_pmd_size") as f:
    size = int(f.read())
data = mmap.mmap(-1, 2 * size, flags=mmap.MAP_PRIVATE)
data.madvise(mmap.MADV_HUGEPAGE)
show()
data[size] = 1
show()
```

시험 서버의 작업 폴더에서 실행합니다. 아래는 [커널의 `smaps_rollup` 형식](https://docs.kernel.org/6.12/filesystems/proc.html)을 따른 예시입니다.

```console
$ python3 thp.py
AnonHugePages:         0 kB
AnonHugePages:      2048 kB
```

큰 페이지를 요청한 직후에도 0입니다. **1바이트를 쓰고 나서야 2MiB 한 장**이 잡혔습니다. `/proc`의 `kB`는 1,024바이트입니다. 그래서 `2048 kB`는 2,048KiB(2 × 1,024KiB)입니다.

`smaps_rollup`은 파이썬 프로세스 전체의 사용량을 보여 줍니다. 첫 값이 0이 아닐 수도 있으니 두 줄의 차이를 봅니다. 더 작은 페이지를 받으면 값이 그대로일 수 있습니다.

2MiB 페이지의 시작 주소는 2MiB의 배수여야 합니다. 4MiB를 잡으면 첫 주소가 어디든 가운데 바이트를 포함한 2MiB 한 장이 온전히 들어갑니다.

## 2MiB를 다 읽을 때는 무엇이 줄어들까

데이터베이스(DB)가 주문 내역 2MiB를 메모리에 채워 놓고 반복해서 읽는다고 해 봅니다. CPU는 DB가 쓰는 주소가 실제 메모리의 어디를 가리키는지 찾아야 합니다. 그때마다 페이지 표를 뒤지지 않도록 CPU는 최근에 찾은 결과를 보관합니다. 이 공간이 TLB(Translation Lookaside Buffer)입니다.

4KiB 페이지를 처음부터 채우면 512장(2,048KiB ÷ 4KiB)이 필요합니다. 첫 장의 주소를 TLB에서 찾았어도 다음 장을 읽을 때는 그 장의 기록이 따로 필요합니다.

2MiB 한 장에 담으면 첫 주문을 읽을 때 TLB에 넣은 기록 하나로 마지막 주문의 위치까지 알 수 있습니다. 이 기록이 남아 있으면 페이지 표를 다시 볼 필요가 없습니다.

TLB에서 바로 주소를 찾는 비율을 **TLB 적중률**이라고 합니다. 큰 페이지를 써서 적중률이 오르면 CPU가 페이지 표를 읽는 횟수가 줄어듭니다. 그만큼 조회가 빨라질 수 있습니다.

## 빈 메모리가 2MiB인데 왜 기다릴까

큰 페이지 한 장을 받으려면 실제 메모리에서도 2MiB가 연달아 비어 있어야 합니다. 빈자리를 다 더하면 2MiB여도 중간중간 다른 데이터가 끼어 있을 수 있습니다.

```bits
title: A와 B를 오른쪽 빈칸으로 옮기면
desc: 2MiB 경계에서 시작합니다. 한 칸은 512KiB이고 A와 B는 옮길 수 있습니다.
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

커널이 사용 중인 페이지를 옮겨서 빈자리를 한데 모으는 일을 메모리 컴팩션(compaction)이라고 합니다. DB가 새 주문을 기록하려고 메모리를 요청한 순간에 이 일이 시작될 수 있습니다. 빈자리가 생길 때까지 DB가 기다리면 그 주문의 응답이 늦어집니다.

시험 서버에서 컴팩션 설정을 확인합니다. [리눅스 6.12 커널 소스](https://github.com/torvalds/linux/blob/v6.12/mm/huge_memory.c#L354-L375)에 나온 출력입니다.

```console
$ cat /sys/kernel/mm/transparent_hugepage/defrag
always defer defer+madvise [madvise] never
```

앞에서 본 `enabled`는 **어디에 큰 페이지를 쓸지** 정합니다. `defrag`는 당장 자리가 없을 때 **요청한 쪽이 기다릴지** 정합니다. 아래 표는 2MiB 설정이 `inherit`일 때의 자동 할당 기준입니다.

| 값 | `enabled`에서 고르면 | `defrag`에서 고르면 |
| --- | --- | --- |
| `always` | 조건이 맞는 모든 영역에서 시도합니다. | 자리를 마련하는 동안 요청한 쪽이 기다릴 수 있습니다. |
| `madvise` | 프로그램이 표시한 영역에서만 시도합니다. | 표시한 영역에서만 그렇게 기다릴 수 있습니다. |
| `never` | 자동으로 큰 페이지를 만들지 않습니다. | 빈자리를 모으느라 기다리지 않습니다. |

`defrag`에만 있는 `defer`는 빈자리를 모으는 일을 백그라운드에 맡깁니다. DB는 일단 더 작은 페이지를 받아 일을 계속합니다. 나중에 커널의 `khugepaged`가 메모리를 훑다가 조건이 맞는 구간을 찾으면 작은 페이지들을 큰 페이지로 합칩니다.

`defer+madvise`는 두 방식을 섞습니다. 프로그램이 표시한 영역이면 요청한 쪽이 기다릴 수 있고, 나머지는 백그라운드에 맡깁니다.

## Redis와 MongoDB는 어느 쪽을 고를까

Redis 운영 문서는 저장 중에 응답이 늦어지고 메모리 사용량이 늘 수 있어 THP를 끄라고 권합니다. 예전 커널에서는 [저장 중에 `fork()`로 공유한 큰 페이지](/posts/fork-cow/)에 1바이트만 써도 2MiB를 복사할 수 있었습니다. [리눅스 5.8부터](https://github.com/torvalds/linux/commit/3917c80280c9)는 이때 공유한 익명 페이지에서 쓰려는 4KiB만 복사합니다.

새 주문에 쓸 메모리를 받을 때는 지금도 지연이 생길 수 있습니다. 커널이 새 페이지를 0으로 채울 때 2MiB는 4KiB보다 오래 걸립니다. `defrag`가 `always`이고 연속된 빈자리가 부족하면 컴팩션까지 기다릴 수 있습니다. Redis는 명령을 하나씩 처리하므로 다음 주문도 밀립니다.

MongoDB도 7.0까지는 THP를 끄라고 권했습니다. MongoDB는 메모리를 나눠 주는 데 TCMalloc이라는 라이브러리를 씁니다. 8.0부터 x86_64와 ARM64 리눅스에서는 이 라이브러리를 새 버전으로 바꿨습니다.

새 TCMalloc은 작은 요청이 들어오면 이미 쓰던 큰 페이지의 빈 곳부터 채우려고 합니다. 주문을 여러 페이지에 흩어 놓을 때보다 TLB에 필요한 기록이 줄어듭니다. 그래서 이 두 환경에서는 THP를 켜라고 권합니다. 예전 TCMalloc을 쓰는 PPC64LE와 s390x에서는 끄라고 권합니다.

## Redis와 MongoDB를 한 서버에 띄운다면

처음에 본 시험 서버에서 두 DB를 시작하기 전에 [MongoDB 8.0의 설정 예시](https://www.mongodb.com/docs/v8.0/administration/tcmalloc-performance/)를 따릅니다. 상위 `enabled`는 `always`, `defrag`는 `defer+madvise`, `khugepaged/max_ptes_none`은 0으로 바꿉니다. 2MiB 설정은 `inherit`으로 둡니다.

`khugepaged/max_ptes_none`은 작은 페이지들을 합칠 때 빈 페이지를 몇 장까지 허용할지 정합니다. 권장값인 0으로 두면 `khugepaged`는 빈 곳까지 채워서 큰 페이지를 만들지 않습니다.

> [!WARNING]
> 이 세 값은 서버 전체 설정이라 모든 프로세스에 적용됩니다. `madvise`일 때 큰 페이지를 받지 않던 다른 프로그램도 받게 됩니다. 운영 서버라면 한 대에서 먼저 바꿔 응답 시간을 비교합니다.

시험 서버의 같은 Bash에서 원래 값(대괄호 안)을 작업 폴더에 저장한 뒤 바꿉니다.

```bash
d=/sys/kernel/mm/transparent_hugepage
cd "${work:?}" &&
for f in enabled defrag khugepaged/max_ptes_none; do
  printf '%s %s\n' "$f" "$(sed 's/.*\[\(.*\)\].*/\1/' "$d/$f")"
done > "$work/thp.before" &&
echo always | sudo tee "$d/enabled" > /dev/null &&
echo defer+madvise | sudo tee "$d/defrag" > /dev/null &&
echo 0 | sudo tee "$d/khugepaged/max_ptes_none" > /dev/null
```

시험 서버에서 앞의 설정을 다시 읽습니다. MongoDB 권장값을 리눅스 6.12 커널 소스의 출력 형식에 맞춘 예시입니다.

```console
$ cat /sys/kernel/mm/transparent_hugepage/enabled
[always] madvise never
$ cat /sys/kernel/mm/transparent_hugepage/hugepages-2048kB/enabled
always [inherit] madvise never
$ cat /sys/kernel/mm/transparent_hugepage/defrag
always defer [defer+madvise] madvise never
$ cat /sys/kernel/mm/transparent_hugepage/khugepaged/max_ptes_none
0
```

[Redis 6.2부터](https://raw.githubusercontent.com/redis/redis/6.2.0/redis.conf) `redis.conf`의 `disable-thp` 기본값은 `yes`입니다. 이대로 시작하면 Redis는 상위 설정에서 `[always]`를 보고 **자기 프로세스에서만** THP를 끄려고 시도합니다.

시험 서버에 `redis-server`와 `mongod`를 하나씩 띄웁니다. 같은 서버의 Bash에서 `pgrep`으로 프로세스 번호를 찾아 두 항목을 읽습니다. [커널의 `/proc` 문서](https://docs.kernel.org/6.12/filesystems/proc.html) 형식을 따라 Redis는 0장, MongoDB는 2MiB 한 장을 쓰는 경우를 예로 들었습니다.

```console
$ pid=$(pgrep -x redis-server)
$ sudo grep -hE '^(THP_enabled|AnonHugePages):' /proc/"$pid"/{status,smaps_rollup}
THP_enabled:    0
AnonHugePages:         0 kB
$ pid=$(pgrep -x mongod)
$ sudo grep -hE '^(THP_enabled|AnonHugePages):' /proc/"$pid"/{status,smaps_rollup}
THP_enabled:    1
AnonHugePages:      2048 kB
```

`status`의 `THP_enabled`가 0이면 Redis에서 THP를 껐다는 뜻입니다. MongoDB 쪽의 1은 THP를 허용한다는 뜻입니다. 실제 사용량은 `smaps_rollup`의 `AnonHugePages`에서 봅니다. 이 값이 0이면 허용은 했어도 지금 쓰는 2MiB짜리 익명 THP는 없습니다.

> [!WARNING]
> `enabled`를 바꿔도 이미 받은 큰 페이지가 곧바로 사라지지는 않습니다. 설정을 바꿔 비교할 때는 시험 서버에서 두 DB를 다시 시작하고 위 명령으로 다시 확인합니다. 같은 주문을 같은 속도로 넣고 평균 응답 시간과 목표 시간을 넘긴 주문 수를 비교합니다.

`/sys`에 쓴 값은 재부팅하면 기본값으로 돌아갑니다. 유지하려면 MongoDB 문서의 `Type=oneshot` 유닛을 `sudo systemctl enable`로 등록합니다. 이 유닛은 `vm.overcommit_memory`도 1로 바꾸니 필요 없으면 뺍니다.

되돌릴 때는 같은 Bash에서 저장한 값을 다시 씁니다. 유닛을 등록했다면 끄고 지운 뒤 재부팅해야 유닛이 바꾼 `vm.overcommit_memory`까지 돌아옵니다.

```bash
while read -r f v; do
  echo "$v" | sudo tee "$d/$f" > /dev/null || break
done < "$work/thp.before"
```

끝나면 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.
