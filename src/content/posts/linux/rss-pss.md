---
title: "프로세스 메모리를 더하면 왜 서버 메모리보다 클까"
description: "파이썬 프로세스 넷이 공유하는 배열을 한 프로세스만 고치면 RSS와 PSS가 얼마나 달라질까요?"
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "RAM에 있는 같은 페이지가 여러 프로세스의 RSS에 통째로 잡히면 합계가 서버 메모리보다 클 수 있습니다."
  - "PSS는 보통 페이지 크기를 매핑 수로 나눠 각자의 몫만 셉니다."
  - "프로그램이 쓰는 RAM을 가늠하려면 그 프로그램에 속한 프로세스의 PSS를 더합니다."
tags: [RSS, PSS, USS, smaps_rollup, fork, ps]
needs: [free-memory]
next: [overcommit, cgroup-memory]
sources:
  - { t: "리눅스 커널 문서, /proc의 메모리 통계와 PSS 계산법", u: "https://docs.kernel.org/filesystems/proc.html" }
  - { t: "리눅스 4.14 커널 문서, smaps_rollup", u: "https://github.com/torvalds/linux/blob/v4.14/Documentation/ABI/testing/procfs-smaps_rollup" }
  - { t: "procps 매뉴얼, ps의 RSS와 VSZ, USS", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "리눅스 매뉴얼, fork와 쓰기 시 복사", u: "https://man7.org/linux/man-pages/man2/fork.2.html" }
  - { t: "리눅스 매뉴얼, 파이프로 신호 주고받기", u: "https://man7.org/linux/man-pages/man7/pipe.7.html" }
---

메모리가 8GiB인 서버에 같은 프로그램의 작업 프로세스를 열 개 띄웠다고 해 봅니다. 서버에서 `ps`로 메모리 사용량(RSS)을 보니 하나당 1GiB꼴입니다. 다 더하면 10GiB인데 나머지 2GiB는 어디서 났을까요?

## 배열은 하나인데 네 줄에 잡힙니다

함께 쓰는 메모리를 여러 번 더했기 때문입니다. 프로세스 수를 줄여서 직접 재 봅니다. 128MiB짜리 배열에 문자 `x`를 채우고 자식 프로세스를 셋 띄웁니다.

파이썬 3과 procps의 `ps`가 있는 리눅스 실습 서버를 씁니다. 나중에 사본을 만들면 배열 두 개에만 256MiB가 필요합니다. 같은 계정으로 서버에 접속한 터미널 두 개를 준비합니다. 첫 번째 터미널에서 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
```

이 폴더에 아래 코드를 `workers.py`로 저장합니다. 부모와 자식은 파이프 두 개로 신호를 주고받습니다. 자식 셋이 첫 번째 파이프로 준비를 마쳤다고 알리면 부모가 프로세스 번호(PID)를 출력합니다. 엔터를 누르면 부모가 두 번째 파이프를 닫고 자식들이 끝납니다.

```python
import os
import sys

data = bytearray(b"x") * (128 * 1024 * 1024)
page = os.sysconf("SC_PAGE_SIZE")
ready, notify = os.pipe()
stop, finish = os.pipe()
children = []
for i in range(3):
    pid = os.fork()
    if pid == 0:
        os.close(ready)
        os.close(finish)
        if i == 0 and sys.argv[1:] == ["write"]:
            for pos in range(0, len(data), page):
                data[pos] = ord("y")
        os.write(notify, b"+")
        os.close(notify)
        os.read(stop, 1)
        os._exit(0)
    children.append(pid)

os.close(notify)
os.close(stop)
for _ in children:
    if os.read(ready, 1) != b"+":
        sys.exit("자식이 준비되기 전에 종료됐습니다.")
os.close(ready)
print(os.getpid(), *children, flush=True)
input()
os.close(finish)
for pid in children:
    os.waitpid(pid, 0)
```

서버의 첫 번째 터미널에서 실행한 뒤 그대로 둡니다. 코드의 `print` 순서대로 부모와 자식 셋의 PID를 적은 예시입니다.

```console
$ python3 workers.py
2314 2315 2316 2317
```

서버의 두 번째 터미널에서 Bash로 `read`를 실행합니다. 첫 번째 터미널에 나온 번호 네 개를 한 줄로 붙여 넣고 `ps`를 실행합니다. 아래는 `ps` 매뉴얼의 형식을 따른 예시입니다.

```console
$ read -r -a ids
2314 2315 2316 2317
$ ps -o pid,ppid,rss,vsz,comm -p "${ids[*]}"
    PID    PPID   RSS    VSZ COMMAND
   2314    2288 142720 147936 python3
   2315    2314 139496 147936 python3
   2316    2314 139496 147936 python3
   2317    2314 139496 147936 python3
```

`PPID`는 부모 프로세스의 번호입니다. 마지막 세 줄의 `PPID`는 모두 2314입니다. `RSS` 열의 단위는 KiB입니다. 네 값을 더해 1,024로 나누면 벌써 약 548MiB입니다.

커널은 메모리를 페이지라는 단위로 나눠 관리합니다. RSS(Resident Set Size)는 프로세스가 쓰는 페이지 가운데 지금 RAM에 있는 페이지의 크기를 더한 값입니다. **다른 프로세스와 함께 쓰는 페이지도 온전히 셉니다.**

부모가 `fork()`로 자식을 만들 때 리눅스는 배열을 통째로 복사하지 않습니다. 부모와 자식이 같은 페이지를 보게 합니다. 그래서 배열은 하나인데 네 프로세스의 RSS에 다 잡힙니다.

여러 프로그램이 함께 불러 쓰는 공유 라이브러리도 마찬가지입니다. 같은 코드 페이지가 RAM에 한 장만 있어도 각 프로그램의 RSS에 잡힙니다.

## 한 페이지를 넷이 쓰면 얼마씩 셀까

프로세스의 주소 공간에 페이지를 연결하는 일을 매핑이라고 합니다. PSS(Proportional Set Size)는 각 페이지에서 해당 프로세스가 차지하는 몫을 더한 값입니다. [커널](https://github.com/torvalds/linux/blob/v6.12/fs/proc/task_mmu.c#L745-L762)은 보통 페이지 크기를 매핑 수로 나눕니다. 한 프로세스가 같은 페이지를 두 번 매핑하면 두 몫을 받습니다.

앞의 배열이 전부 RAM에 있고 네 프로세스가 각 페이지를 한 번씩 매핑했다고 해 봅니다. 128MiB를 넷으로 나누면 한 프로세스의 몫은 32MiB입니다.

```compare
title: 부모와 자식 셋이 128MiB 배열을 함께 쓸 때
desc: 배열 전체가 RAM에 있고 각 프로세스가 한 번씩 매핑한 경우입니다.
panels:
  - t: RSS
    tone: orange
    list: [부모 128MiB, 자식 A 128MiB, 자식 B 128MiB, 자식 C 128MiB]
    note: 합계 512MiB
  - t: PSS
    tone: green
    list: [부모 32MiB, 자식 A 32MiB, 자식 B 32MiB, 자식 C 32MiB]
    note: 합계 128MiB
```

프로세스들의 PSS를 다 더해도 커널이 따로 쓰는 메모리까지 포함한 서버 전체 사용량과는 차이가 납니다.

## 자식 하나를 끝내면 얼마나 돌아올까

첫째 자식이 끝나도 나머지 셋은 배열을 계속 씁니다. 첫째 자식만 쓰는 메모리를 찾아봅니다.

리눅스 4.14부터는 `smaps_rollup`에서 프로세스별 메모리 통계를 볼 수 있습니다. 서버의 두 번째 터미널에서 첫째 자식(`${ids[1]}`)의 통계를 봅니다. 아래는 커널 문서의 형식을 따른 예시입니다.

```console
$ grep -E '^(Rss|Pss|(Shared|Private)_(Clean|Dirty)):' /proc/"${ids[1]}"/smaps_rollup
Rss:              139668 kB
Pss:               35108 kB
Shared_Clean:       3532 kB
Shared_Dirty:     135584 kB
Private_Clean:         0 kB
Private_Dirty:       552 kB
```

여기서 `kB`는 1,024바이트입니다. `Rss`는 약 136MiB, `Pss`는 약 34MiB입니다. 128MiB 배열 가운데 이 자식의 PSS로 잡힌 몫은 32MiB입니다. 파이썬 자체도 메모리를 씁니다.

여기서 `Rss`는 앞서 `ps`로 확인한 RSS보다 172KiB 큽니다. 두 값을 측정한 시점이 다릅니다. `ps`가 읽는 RSS 통계에도 [오차가 있을 수 있습니다](https://man7.org/linux/man-pages/man5/proc_pid_statm.5.html). 더 정확히 재려면 커널이 페이지별로 집계하는 `smaps_rollup`을 봅니다.

`Shared_Clean`부터 네 줄은 `Rss`를 두 기준으로 나눈 값입니다. 보통 매핑이 하나면 `Private`, 둘 이상이면 `Shared`입니다. 한 프로세스가 같은 페이지를 여러 번 매핑해도 `Shared`로 분류합니다. [리눅스 6.15부터는](https://github.com/torvalds/linux/blob/v6.15/Documentation/filesystems/proc.rst?plain=1#L520-L533) 커널 설정에 따라 큰 페이지의 분류가 달라질 수 있습니다.

커널이 페이지에 변경 표시를 해 두면 `Dirty`, 표시가 없으면 `Clean`입니다.

| 항목 | 일반 페이지의 예 |
| --- | --- |
| `Shared_Clean` | 여러 번 매핑한 읽기 전용 라이브러리 코드 |
| `Shared_Dirty` | 부모가 값을 채운 뒤 자식과 함께 매핑한 배열 |
| `Private_Clean` | 한 번만 매핑한 읽기 전용 파일 페이지 |
| `Private_Dirty` | 한 번만 매핑하고 값을 바꾼 배열 페이지 |

2315번 프로세스가 종료되면 남은 세 프로세스가 128MiB를 나눠 갖습니다. 한 프로세스의 몫이 32MiB에서 약 42.7MiB로 늘어납니다. 새로 메모리를 요청하지 않아도 **남은 프로세스의 PSS가 올라갑니다.**

이때 돌아올 양을 가늠하려면 그 프로세스만 쓰는 페이지의 합인 USS(Unique Set Size)를 봅니다. 여기서는 `Private_Clean`과 `Private_Dirty`를 더한 **552KiB**입니다. 다만 프로세스가 끝난 뒤에도 파일 내용이 [페이지 캐시](/posts/free-memory/)에 남으면 그만큼은 바로 비지 않습니다.

## 자식 하나가 배열을 고치면 어떻게 될까

먼저 넷이 배열을 함께 쓸 때의 합계를 구합니다. 서버의 두 번째 터미널에서 `Rss`와 `Pss`를 각각 더합니다. 커널 문서의 `smaps_rollup` 형식에 따라 KiB 단위로 더한 예시입니다.

```console
$ memory_totals() {
    local pid files=()
    for pid in "${ids[@]}"; do
      files+=("/proc/$pid/smaps_rollup")
    done
    awk '/^Pss:/ {p += $2}
         /^Rss:/ {r += $2}
         END {print "Pss:", p; print "Rss:", r}' "${files[@]}"
  }
$ memory_totals
Pss: 142318
Rss: 562040
```

서버의 첫 번째 터미널에서 엔터를 눌러 네 프로세스를 끝냅니다. 같은 터미널에서 이번에는 `write`를 붙여 다시 실행합니다.

```bash
python3 workers.py write
```

첫째 자식만 배열의 첫 바이트부터 페이지 크기만큼 건너뛰며 `y`를 씁니다. 이 작업이 끝나야 첫째 자식이 파이프에 `+`를 보냅니다. 그래서 새 PID가 보이면 바로 측정할 수 있습니다.

서버의 두 번째 터미널에서 `read -r -a ids`를 다시 실행하고 새 번호 네 개를 붙여 넣습니다. 같은 터미널에서 `memory_totals`로 합계를 구합니다. 아래는 앞과 같은 방식으로 두 실행의 합계를 비교한 예시입니다.

```bars
title: 첫째 자식만 배열을 고쳤을 때 네 프로세스의 메모리 합계
rows:
  - { t: 처음 RSS, v: 549, label: 549MiB, tone: orange }
  - { t: 수정 후 RSS, v: 549, label: 549MiB, tone: orange }
  - { t: 처음 PSS, v: 139, label: 139MiB, tone: blue }
  - { t: 수정 후 PSS, v: 267, label: 267MiB, tone: blue }
foot: 파이썬 자체가 쓰는 메모리까지 포함한 합계를 MiB로 반올림했습니다.
```

RSS 합계는 그대로인데 PSS 합계는 약 128MiB 늘었습니다. 첫째 자식의 사본 128MiB가 새로 생기고, 원래 배열 128MiB는 남은 셋이 나눠 갖기 때문입니다. 첫째 자식이 값을 바꿔도 부모와 다른 자식에게는 원래 값이 보여야 합니다. 그래서 커널은 쓰려는 페이지를 복사하고 첫째 자식이 사본에 쓰게 합니다. 이 방식을 쓰기 시 복사(copy-on-write)라고 합니다.

서버의 두 번째 터미널에서 첫째 자식의 `Private_Dirty`를 다시 확인합니다. 앞과 같은 커널 문서 형식의 예시입니다.

```console
$ grep '^Private_Dirty:' /proc/"${ids[1]}"/smaps_rollup
Private_Dirty:    131676 kB
```

552KiB에서 131,676KiB로 늘었습니다. 증가분은 131,124KiB로 배열 크기인 128MiB와 거의 같습니다. 그런데 이 자식이 보는 배열은 여전히 하나입니다. RSS 합계만 보면 이 차이를 놓칩니다. 확인을 마치면 서버의 첫 번째 터미널에서 엔터를 누릅니다. 같은 터미널에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지웁니다.

> [!WARNING]
> `ps`에서 RSS 옆에 나온 `VSZ`는 프로세스의 가상 주소 공간 크기입니다. 미리 잡아 두고 아직 RAM을 쓰지 않는 영역도 들어갑니다. 실제 메모리보다 큰 공간을 요청할 수 있는 이유는 [오버커밋](/posts/overcommit/)에서 다룹니다.
