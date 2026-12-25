---
title: "페이지 폴트는 오류일까, 정상일까"
description: "페이지 폴트가 초당 수만 번씩 발생해도 대부분 정상인 이유와 메이저 폴트가 늘 때 확인할 지표를 살펴봅니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "페이지 폴트는 대부분 정상입니다. 프로그램이 가상 주소에 처음 접근할 때 커널이 물리 페이지를 연결하면서 발생합니다. 허용되지 않은 주소일 때만 SIGSEGV가 됩니다."
  - "디스크를 읽지 않고 끝나면 마이너 폴트, 파일이나 스왑에서 읽어야 하면 메이저 폴트입니다."
  - "메이저 폴트가 평소보다 늘면 캐시에서 밀려난 파일 페이지를 다시 읽는지(workingset_refault_file), 스왑에서 페이지를 읽는지(pswpin)부터 확인합니다."
tags: [페이지 폴트, 메이저 폴트, 마이너 폴트, mmap, 페이지 캐시]
needs: [free-memory, va-to-pa]
next: [overcommit, thp]
sources:
  - { t: "리눅스 6.12 소스: mm/memory.c, 폴트를 세는 mm_account_fault()", u: "https://github.com/torvalds/linux/blob/v6.12/mm/memory.c#L5927-L5975" }
  - { t: "리눅스 6.12 소스: mm/filemap.c, 파일 페이지 폴트", u: "https://github.com/torvalds/linux/blob/v6.12/mm/filemap.c#L3301-L3345" }
  - { t: "Linux 매뉴얼: proc_pid_stat(5)의 minflt, majflt", u: "https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html" }
  - { t: "GNU time 1.9 소스: -v 출력 형식", u: "https://sources.debian.org/src/time/1.9-0.2/src/time.c/" }
  - { t: "리눅스 6.12 커널 문서: cgroup v2의 memory.stat", u: "https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html" }
---

모니터링 화면을 보니 웹 서버에서 페이지 폴트가 초당 수만 번씩 발생합니다. 이름만 들으면 오류 같은데 서비스는 멀쩡합니다. 그런데 어제 응답이 느렸던 10분 동안은 메이저 폴트 수가 평소의 몇 배로 뛰었습니다.

## 메모리를 처음 쓸 때 왜 페이지 폴트가 날까요?

프로그램은 가상 주소로 메모리를 읽고 씁니다. CPU는 [페이지 표](/posts/va-to-pa/)에서 가상 주소에 해당하는 물리 주소를 찾습니다. 표에 변환이 없거나 권한이 맞지 않으면 CPU가 실행을 멈추고 커널을 부릅니다. 이것이 페이지 폴트입니다.

리눅스는 메모리를 받은 순간이 아니라 처음 만지는 순간에 물리 페이지를 연결합니다. 그래서 폴트는 대부분 커널이 미뤄 둔 일을 하는 자리입니다. 커널은 페이지를 채운 뒤 멈췄던 명령을 다시 실행합니다. 프로그램은 폴트가 난 줄도 모릅니다.

커널은 디스크에서 읽은 파일 내용을 메모리에 보관합니다. 이를 페이지 캐시라고 합니다. 파일을 읽을 때 캐시에 해당 페이지가 있는지에 따라 폴트의 종류가 달라집니다.

| 상황 | 커널이 하는 일 | 종류 |
| --- | --- | --- |
| [새로 받은 메모리에 처음 씀](/posts/overcommit/) | 0으로 채운 페이지를 연결 | 마이너 |
| [`fork()` 뒤 공유 페이지에 씀](/posts/fork-cow/) | 페이지를 복사해 따로 연결 | 마이너 |
| 매핑한 파일 페이지가 페이지 캐시에 있음 | 캐시의 페이지를 연결 | 마이너 |
| 매핑한 파일 페이지가 캐시에 없음 | 디스크에서 읽어 연결 | 메이저 |
| 스왑으로 내보낸 페이지 | 스왑 장치에서 읽어 연결 | 메이저 |
| 접근이 허용되지 않은 주소 | 프로세스에 `SIGSEGV`를 보냄 | 세지 않음 |

커널이 디스크 읽기를 기다려야 했다면 메이저 폴트로 셉니다. 기다릴 필요가 없었다면 마이너 폴트로 셉니다. 이 기준은 [`mm_account_fault()`](https://github.com/torvalds/linux/blob/v6.12/mm/memory.c#L5927-L5975)에서 확인할 수 있습니다. 처리에 실패한 폴트는 프로세스의 두 집계에서 모두 빠집니다.

스왑 장치의 종류는 상관없습니다. zram처럼 메모리에 만든 스왑 장치에서 읽어도 [`do_swap_page()`](https://github.com/torvalds/linux/blob/v6.12/mm/memory.c#L4342-L4343)는 메이저 폴트로 셉니다. 반면 스왑으로 내보낸 페이지가 메모리의 스왑 캐시에 남아 있으면 마이너 폴트입니다.

## 같은 파일을 두 번 매핑해 봅니다

`mmap`으로 파일을 매핑하면 파일 내용을 메모리처럼 읽을 수 있습니다. 처음에는 이 파일의 캐시를 비우고 읽습니다. 두 번째는 캐시를 그대로 두고 읽어 폴트 수를 비교합니다.

실습에는 파이썬 3.8 이상을 설치한 리눅스 6.12 시험 서버를 씁니다. 기본 페이지 크기는 4KiB로 가정합니다. 많은 배포판에서 `/tmp`는 메모리에 만든 파일 시스템(tmpfs)입니다. 그래서 이 서버에서는 디스크에 있는 `/var/tmp` 아래에 작업 폴더를 만듭니다. 시험 서버의 Bash에서 다음 명령으로 64MiB 파일을 만들고 디스크에 기록합니다.

```bash
work=$(mktemp -d /var/tmp/fault.XXXXXXXX) && cd "$work" &&
head -c 64M /dev/urandom > data.bin &&
sync data.bin
```

같은 폴더에 아래 코드를 `fault.py`로 저장합니다. 실행할 때 `cold`를 인자로 넘기면 [`posix_fadvise`](https://man7.org/linux/man-pages/man2/posix_fadvise.2.html)로 이 파일의 캐시만 비웁니다. `MADV_RANDOM`은 주변 페이지를 미리 읽어 오는 기능(readahead)을 끕니다. 덕분에 캐시를 비운 뒤 4KiB마다 1바이트씩 읽을 때 페이지마다 폴트가 납니다.

```python
import mmap
import os
import resource
import sys

path, mode = sys.argv[1], sys.argv[2]
with open(path, "rb") as f:
    if mode == "cold":
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)
    with mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
        m.madvise(mmap.MADV_RANDOM)
        before = resource.getrusage(resource.RUSAGE_SELF)
        total = 0
        for i in range(0, len(m), mmap.PAGESIZE):
            total += m[i]
        after = resource.getrusage(resource.RUSAGE_SELF)

print(mode, "major", after.ru_majflt - before.ru_majflt,
      "minor", after.ru_minflt - before.ru_minflt)
```

시험 서버의 같은 폴더에서 차례로 실행합니다. 아래 출력은 리눅스 6.12의 [파일 페이지 폴트 처리](https://github.com/torvalds/linux/blob/v6.12/mm/filemap.c#L3301-L3345) 방식과 실습 파일 크기를 바탕으로 계산한 예시입니다. 계산할 수 없는 값은 `...`로 표시했습니다.

```console
$ python3 fault.py data.bin cold
cold major 16384 minor ...
$ python3 fault.py data.bin warm
warm major 0 minor ...
```

64MiB 파일을 4KiB씩 나누면 페이지가 16,384개입니다. 처음에는 각 페이지를 디스크에서 읽어 오므로 메이저 폴트가 16,384번 납니다. 두 번째는 모든 페이지가 캐시에 있어 메이저 폴트가 0번입니다.

```bars
title: 64MiB 파일을 4KiB마다 1바이트씩 읽을 때 센 폴트
desc: 리눅스 6.12, MADV_RANDOM, 기본 fault_around_bytes 65536일 때입니다.
rows:
  - { t: "캐시를 비운 뒤 메이저", v: 16384, label: "16,384", tone: red }
  - { t: "캐시에 있을 때 마이너", v: 1024, label: "약 1,024", tone: green }
  - { t: "캐시에 있을 때 메이저", v: 0, label: "0" }
```

페이지는 16,384개인데 두 번째 실행에서 마이너 폴트는 1,024번 안팎입니다. 캐시에 있는 파일 페이지에 접근하다가 폴트가 나면 커널은 [주변 페이지도 함께 연결](https://github.com/torvalds/linux/blob/v6.12/mm/memory.c#L5171-L5172)합니다. 한 번에 연결하는 범위가 기본 64KiB이므로 `64MiB ÷ 64KiB = 1,024`번이면 됩니다. 실제 횟수는 매핑 시작 위치와 파이썬 자체의 메모리 사용량에 따라 조금 달라질 수 있습니다.

## 실행 중인 프로세스의 폴트 수는 어떻게 확인할까요?

서버에서 `ps -o pid,min_flt,maj_flt,comm -p PID`를 실행하면 해당 프로세스의 누적 폴트 수가 나옵니다. 몇 초 간격으로 두 번 실행합니다. 항목별로 나중 값에서 처음 값을 빼면 그동안 발생한 폴트 수를 알 수 있습니다.

앞서 파이썬 코드에서 `getrusage()`로 읽은 누적값은 [`/proc/PID/stat`](https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html)에서도 확인할 수 있습니다. 10번째 칸(`minflt`)은 마이너 폴트 수이고 12번째 칸(`majflt`)은 메이저 폴트 수입니다.

명령 하나를 실행하는 동안 발생한 폴트를 모두 세려면 GNU time을 씁니다. 셸에 내장된 `time`과는 다른 프로그램입니다. 시험 서버의 같은 작업 폴더에서 `/usr/bin/time -v`로 스크립트를 실행합니다. 출력 형식은 [GNU time 1.9 소스](https://sources.debian.org/src/time/1.9-0.2/src/time.c/)를 따랐습니다.

```console
$ /usr/bin/time -v python3 fault.py data.bin warm 2>&1 |
  grep -E '^warm|page faults'
warm major 0 minor ...
	Major (requiring I/O) page faults: ...
	Minor (reclaiming a frame) page faults: ...
```

스크립트는 파일을 읽는 동안 발생한 폴트만 셉니다. GNU time은 파이썬이 시작할 때부터 끝날 때까지 모두 셉니다. 그래서 두 항목 모두 GNU time의 값이 스크립트의 값과 같거나 더 큽니다. 실습을 마치면 같은 셸에서 `cd ~ && rm -r -- "$work"`로 64MiB 파일과 작업 폴더를 지웁니다.

`perf stat -e minor-faults,major-faults -- 명령`으로도 두 종류의 폴트를 셀 수 있습니다. 커널은 같은 함수에서 프로세스의 폴트 수와 perf 이벤트 수를 함께 늘립니다.

## 메이저 폴트가 늘면 무엇을 읽는지 봅니다

배포나 재시작 직후에는 실행 파일과 라이브러리, 데이터 파일이 아직 캐시에 없을 수 있습니다. 이때 메이저 폴트가 늘었다가 잠시 뒤 줄어들면 정상입니다.

메이저 폴트가 계속 많다면 커널이 캐시에서 밀어낸 파일 페이지를 다시 읽고 있을 수 있습니다. 메모리가 부족하면 커널은 [다시 읽을 수 있는 캐시부터 비웁니다](/posts/free-memory/). 캐시에서 밀려난 파일 페이지를 디스크에서 다시 읽으면 메이저 폴트가 납니다. 스왑 장치에서 페이지를 다시 읽을 때도 마찬가지입니다.

두 경우를 구분하려면 서버의 Bash에서 다음 명령을 실행합니다. `/proc/vmstat`의 세 지표가 10초 동안 각각 얼마나 늘었는지 보여 줍니다.

```bash
keys='^(pgmajfault|pswpin|workingset_refault_file) '
a=$(grep -E "$keys" /proc/vmstat)
sleep 10
b=$(grep -E "$keys" /proc/vmstat)
paste <(echo "$a") <(echo "$b") | awk '{print $1, $4 - $2}'
```

`pgmajfault`는 서버 전체의 메이저 폴트 수입니다. 이 값과 함께 어떤 지표가 늘었는지 확인합니다.

- `workingset_refault_file`은 캐시에서 밀려난 파일 페이지를 다시 읽은 횟수입니다. 이 값이 함께 늘면 페이지 캐시가 작업 집합보다 작을 가능성이 큽니다. 작업 집합은 프로그램이 한동안 되풀이해 읽는 페이지 묶음입니다.
- `pswpin`은 스왑에서 읽어 온 페이지 수입니다. 이 값이 함께 늘면 커널이 스왑에서 페이지를 읽고 있습니다.

서버에 메모리가 남아 있어도 컨테이너가 속한 그룹(cgroup)은 메모리 한도에 먼저 도달할 수 있습니다. cgroup v2라면 그 그룹 폴더의 `memory.stat`에도 [`pgmajfault`와 `workingset_refault_file`](https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html)이 있습니다. 서버 메모리에는 여유가 있는데 이 두 값이 오르면 그룹의 메모리 한도인 `memory.max`부터 확인합니다.

> [!WARNING]
> 메이저 폴트를 줄이려고 `drop_caches`로 캐시를 비우면 반대로 됩니다. `drop_caches`는 서버 전체의 페이지 캐시에 영향을 줍니다. 매핑되지 않았고 디스크에 쓸 변경 사항도 없는 파일 페이지를 캐시에서 제거합니다. 이후 해당 파일을 다시 읽으려면 디스크에서 데이터를 가져와야 합니다. `mmap`으로 매핑한 뒤 해당 페이지에 접근하면 메이저 폴트가 발생합니다.
