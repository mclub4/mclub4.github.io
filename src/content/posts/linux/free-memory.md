---
title: "free 메모리가 적은데 서버가 멀쩡한 이유"
description: "큰 파일을 읽기 전후로 free와 available이 얼마나 줄어드는지 재고, 메모리가 모자라 작업이 늦어질 때 나타나는 신호를 살펴봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`free`가 작아도 리눅스는 디스크에서 다시 읽을 수 있는 파일의 사본을 메모리에서 지워 자리를 낼 수 있습니다."
  - "`free -h`의 `available`은 서버 전체에서 스왑을 더 쓰지 않고 새 프로그램에 내줄 수 있는 메모리의 추정치입니다."
  - "프로그램이 속한 그룹에 메모리 한도가 있으면 그 한도도 확인합니다."
tags: [free, available, 페이지 캐시, swap, PSI, OOM killer]
needs: [first-commands]
next: [rss-pss, page-cache-fsync, requests-limits, zram]
sources:
  - { t: "procps 매뉴얼: free(1)", u: "https://man7.org/linux/man-pages/man1/free.1.html" }
  - { t: "리눅스 커널 문서: 페이지 캐시와 메모리 회수", u: "https://docs.kernel.org/admin-guide/mm/concepts.html" }
  - { t: "procps 매뉴얼: vmstat(8)", u: "https://man7.org/linux/man-pages/man8/vmstat.8.html" }
  - { t: "리눅스 6.12 커널 소스: CPU별 PSI 집계 방식", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/sched/psi.c#L59-L137" }
  - { t: "리눅스 6.12 커널 소스: OOM 대상 선정과 종료 기록", u: "https://github.com/torvalds/linux/blob/v6.12/mm/oom_kill.c" }
---

서버에서 큰 로그 파일을 열어 본 뒤 메모리를 확인합니다. 빈 메모리는 3.8GiB인데 웹 페이지는 여전히 금방 뜹니다. 메모리가 8GiB 필요한 프로그램을 하나 더 띄워도 될까요?

## 같은 줄 맨 오른쪽을 봅니다

빈 메모리만으로는 알 수 없습니다. 서버에서 `free -h`를 실행해 `Mem:` 줄의 두 칸을 비교합니다.

```console
$ free -h
               total        used        free      shared  buff/cache   available
Mem:            31Gi        10Gi       3.8Gi        73Mi        17Gi        20Gi
Swap:          8.0Gi       1.1Gi       6.9Gi
```

지금 비어 있는 메모리(`free`)는 3.8GiB입니다. 맨 오른쪽 **`available`은 20GiB**입니다. 여기에 필요할 때 돌려받을 수 있는 메모리도 들어갑니다. 서버 전체로 보면 지금은 8GiB를 더 쓸 여유가 있어 보입니다. 프로그램이 속한 그룹에 별도 한도가 있다면 그 안에서도 8GiB가 남는지 확인합니다.

## 파일을 닫아도 읽은 내용이 남을 수 있습니다

로그에서 오류를 찾다가 같은 파일을 다시 열 때가 있습니다. 처음에는 날짜로 찾고, 다음에는 주문 번호로 찾습니다.

운영체제의 핵심인 커널은 메모리 관리도 맡습니다. 리눅스 커널은 보통 파일에서 읽은 내용을 메모리에 보관합니다. 이 자리를 페이지 캐시(page cache)라고 합니다. 두 번째 검색 때 내용이 그대로 남아 있으면 메모리에서 바로 읽습니다.

```seq
title: 두 번째 검색까지 로그가 캐시에 남아 있을 때
actors: [검색 프로그램, 커널, 디스크]
msgs:
  - { from: 검색 프로그램, to: 커널, t: 날짜로 검색, d: 파일 읽기 요청 }
  - { from: 커널, to: 디스크, t: 캐시에 없는 부분 읽기 }
  - { from: 디스크, to: 커널, t: 파일 내용, dash: true }
  - { note: 페이지 캐시에 보관, at: 커널, tone: blue }
  - { from: 커널, to: 검색 프로그램, t: 파일 내용, dash: true }
  - { gap: 첫 검색이 끝나고 파일을 닫음 }
  - { from: 검색 프로그램, to: 커널, t: 주문 번호로 검색, d: 파일 읽기 요청 }
  - { from: 커널, to: 검색 프로그램, t: 캐시에 남은 내용, tone: green }
```

두 검색 사이에 다른 프로그램이 메모리를 요청할 수도 있습니다. 디스크에 같은 내용이 있으면 커널은 메모리 쪽 사본을 버리고 그 자리를 내줄 수 있습니다. 다만 파일을 고치고 아직 디스크에 쓰지 않은 부분은 먼저 저장해야 합니다.

프로그램이 메모리에만 적어 둔 데이터는 그냥 버릴 수 없습니다. 커널은 이런 데이터를 스왑(swap)이라는 별도 저장 공간에 잠시 옮기기도 합니다. `available`은 **스왑으로 더 내보내지 않고** 새 프로그램에 얼마나 내줄 수 있을지 추정한 값입니다. 여기에는 캐시에서 돌려받을 수 있는 자리도 들어갑니다.

## 256MiB를 읽으면 얼마나 줄어들까

파일은 쓸 때도 캐시에 들어갑니다. 읽을 때 생기는 변화만 보려고 파일을 만들 때는 GNU `dd`에 `oflag=direct`를 붙입니다. 페이지 캐시를 거치지 않고 디스크에 직접 쓰는 옵션입니다.

일부 배포판은 `/tmp`에 `tmpfs`를 씁니다. `tmpfs`는 파일을 메모리에 저장합니다. 그래서 이번 실습에서는 보통 디스크에 있는 `/var/tmp`를 씁니다. `/var/tmp`는 직접 입출력을 지원하는 로컬 파일 시스템에 있어야 합니다. 디스크에 256MiB 이상 여유가 있는지도 확인합니다. 서버에서 빈 작업 폴더를 만들고 그 안에서 `sample`에 1MiB씩 256번 씁니다. 폴더를 만들거나 들어가다가 오류가 나면 거기서 멈춥니다.

```bash
work=$(mktemp -d /var/tmp/XXXXXXXXXX) && cd "$work" &&
  dd if=/dev/zero of=sample bs=1M count=256 oflag=direct status=none
```

`Invalid argument`가 나오면 해당 파일 시스템이 직접 입출력을 지원하는지 확인합니다. 한 번에 쓰는 크기에도 제약이 있을 수 있습니다.

아래는 앞의 `free -h`와 다른 시각에 잰 값입니다. 차이가 잘 보이도록 `free -m`으로 MiB 단위까지 표시합니다. 실습 서버의 같은 폴더에서 `cat`으로 파일을 읽기 전후에 메모리를 확인합니다.

```console
$ free -m
               total        used        free      shared  buff/cache   available
Mem:           31939        5645        8826          73       17918       26293
...
$ cat sample > /dev/null
$ free -m
               total        used        free      shared  buff/cache   available
Mem:           31939        5668        8547          73       18173       26270
...
```

`cat`은 파일을 끝까지 읽습니다. `> /dev/null`은 화면에 찍힐 내용을 버립니다.

```bars
title: 이번 실험에서 256MiB 파일을 한 번 읽고 나서 줄어든 양
rows:
  - { t: free, v: 279, label: 279MiB, tone: orange }
  - { t: available, v: 23, label: 23MiB, tone: green }
foot: 그사이 buff/cache는 17,918MiB에서 18,173MiB로 늘었습니다.
```

`buff/cache`에는 페이지 캐시와 커널이 쓰는 다른 캐시가 함께 잡힙니다. 이번에는 파일 크기와 비슷한 255MiB가 늘었습니다. 캐시가 차지한 자리는 `free`에서 빠집니다. 그중 다시 내줄 수 있는 만큼은 `available`에 들어갑니다. 서버 전체를 재는 동안 다른 프로그램도 메모리를 쓰고 돌려줍니다. 다시 해 보면 숫자는 달라질 수 있습니다.

서버를 재부팅해도 `/var/tmp`에 둔 파일은 보통 그대로 남습니다. 실습이 끝나면 같은 셸에서 `cd / && rm "$work/sample" && rmdir "$work"`로 파일과 폴더를 지웁니다.

> [!WARNING]
> `free`를 늘리려고 `drop_caches`로 캐시를 주기적으로 비우지 마세요. 캐시에서 사라진 로그는 다시 검색할 때 디스크에서 읽어야 합니다.

## 메모리가 모자라서 느린 걸까

`available`이 계속 줄고 응답도 늦어지면 스왑부터 봅니다. 앞에서 `Swap:` 줄의 `used`가 1.1GiB였습니다. 예전에 옮긴 데이터가 그대로 남아 있을 수도 있습니다.

서버에서 `vmstat -S K`로 지금 스왑을 오가는 데이터의 양을 초당 KiB(KiB/s)로 봅니다.

```console
$ vmstat -S K 1 4 | awk 'NR>1 {print $7,$8}'
si so
18 45
0 0
0 0
0 0
```

`si`는 스왑에서 읽어 온 양, `so`는 스왑으로 내보낸 양입니다. 첫 줄의 `18 45`는 부팅 이후 평균으로 초당 18KiB를 읽고 45KiB를 내보냈다는 뜻입니다. 그 아래 세 줄은 1초 간격으로 잰 값입니다. 이 3초 동안은 두 값 모두 0KiB/s입니다. 두 값이 평소보다 계속 높다면 스왑에 데이터를 읽고 쓰느라 작업이 늦어질 수 있습니다.

스왑을 쓰지 않아도 커널이 메모리를 확보하는 동안 작업이 멈출 수 있습니다. PSI(Pressure Stall Information)는 자원이 모자라 작업이 얼마나 늦어지는지 보여 주는 지표입니다. 서버에서 메모리 관련 PSI 값을 확인합니다. `/proc/pressure/memory` 파일이 없으면 커널에서 PSI가 꺼져 있습니다.

```console
$ cat /proc/pressure/memory
some avg10=0.00 avg60=0.00 avg300=0.02 total=66881874
full avg10=0.00 avg60=0.00 avg300=0.00 total=43616883
```

`some` 줄의 평균값은 메모리 부족으로 작업이 지연된 시간의 비율입니다. 커널은 CPU마다 작업이 하나라도 메모리를 기다린 시간을 잽니다. 여러 CPU의 평균을 낼 때는 각 CPU가 한가하지 않았던 시간에 비례해 가중치를 줍니다.

`some`의 10초 평균(`avg10`)은 0.00%, 300초 평균(`avg300`)은 0.02%입니다. 응답이 느려진 시각에 `avg10`도 평소보다 올랐는지 봅니다.

## 프로그램이 갑자기 끝났다면

커널이 메모리를 더 확보하지 못하면 프로세스를 강제로 끝내기도 합니다. 이때 종료할 대상을 고르는 기능이 OOM killer입니다. OOM은 Out of Memory의 약자입니다.

서버에서 `sudo dmesg`나 `sudo journalctl -k`로 커널 로그를 엽니다. **`Out of memory: Killed process`** 뒤에 종료된 프로세스 번호와 이름이 나옵니다.

`Memory cgroup out of memory`가 보이면 프로세스를 묶어 자원 사용량을 제한하는 그룹(cgroup)을 확인합니다. 서버 전체에 여유가 있어도 해당 그룹이나 상위 그룹이 한도에 닿을 수 있습니다. 같은 시각의 커널 로그에서 `oom_memcg=` 뒤에 나온 그룹을 봅니다.

로그에 이름이 남은 프로그램이 메모리 부족을 일으켰다고 단정하기는 어렵습니다. 커널은 보통 후보 가운데 점수가 높은 프로세스를 고릅니다. 메모리와 스왑을 많이 쓸수록 점수가 올라가고, `oom_score_adj`로 점수를 조정할 수 있습니다. 실행 중인 프로세스의 현재 점수는 `/proc/프로세스번호/oom_score`에서 봅니다.
