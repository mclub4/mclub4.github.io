---
title: "프로세스 메모리를 더하면 왜 서버 메모리보다 클까"
description: "파이썬 프로세스 넷이 공유하는 배열을 한 프로세스만 고치면 RSS와 PSS가 얼마나 달라질까요?"
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "여러 프로세스가 같은 메모리를 함께 쓰면 각자의 RSS에 그 크기가 통째로 들어갑니다."
  - "여럿이 함께 쓰는 부분을 나눠서 계산한 값이 PSS입니다. 프로그램 전체가 차지한 메모리를 가늠하려면 부모와 자식의 PSS를 더합니다."
tags: [RSS, PSS, USS, smaps_rollup, fork, ps]
needs: [free-memory]
next: [overcommit, cgroup-memory]
sources:
  - { t: "리눅스 커널 문서, /proc의 메모리 통계와 PSS 계산법", u: "https://docs.kernel.org/filesystems/proc.html" }
  - { t: "리눅스 4.14 커널 문서, smaps_rollup", u: "https://github.com/torvalds/linux/blob/v4.14/Documentation/ABI/testing/procfs-smaps_rollup" }
  - { t: "procps 매뉴얼, ps의 RSS와 VSZ, USS", u: "https://man7.org/linux/man-pages/man1/ps.1.html" }
  - { t: "리눅스 매뉴얼, fork와 쓰기 시 복사", u: "https://man7.org/linux/man-pages/man2/fork.2.html" }
  - { t: "리눅스 매뉴얼, RSS 통계의 오차와 smaps_rollup", u: "https://man7.org/linux/man-pages/man5/proc_pid_statm.5.html" }
---

메모리가 8GiB인 서버에 같은 프로그램의 작업 프로세스를 열 개 띄웠다고 해 봅니다. `ps`의 메모리 사용량(RSS) 칸에 하나당 1GiB씩 찍힙니다. 다 더하면 10GiB인데 나머지 2GiB는 어디서 났을까요?

## 배열은 하나인데 네 줄에 잡힙니다

프로세스 수를 줄여서 직접 재 봅니다. 파이썬으로 128MiB짜리 배열을 하나 만들고 자식 프로세스를 셋 띄웠습니다. 부모와 자식의 프로세스 번호(PID)를 골라서 봅니다.

```console
$ ids="9 11 12 13"
$ ps -o pid,ppid,rss,vsz,comm -p "$ids"
    PID    PPID   RSS    VSZ COMMAND
      9       2 142720 147936 python3
     11       9 139496 147936 python3
     12       9 139496 147936 python3
     13       9 139496 147936 python3
```

`PPID`는 부모 번호입니다. 아래 세 줄 모두 부모가 9번입니다. `RSS` 열의 단위는 KiB입니다. 1,024로 나누면 부모는 약 139MiB, 자식은 하나에 약 136MiB입니다. 합이 벌써 548MiB입니다.

커널은 메모리를 페이지라는 단위로 나눠 관리합니다. RSS(Resident Set Size)는 프로세스가 쓰는 페이지 가운데 지금 RAM에 있는 페이지의 크기를 더한 값입니다. **다른 프로세스와 함께 쓰는 페이지도 온전히 셉니다.**

여러 프로그램이 같은 기능을 불러 쓰는 파일을 공유 라이브러리라고 합니다. 두 프로그램이 라이브러리의 같은 코드 페이지를 쓰면 RAM에 한 장만 있어도 양쪽 RSS에 다 잡힙니다.

부모가 `fork()`로 자식을 만들 때도 이런 일이 생깁니다. 자식은 부모가 만든 배열을 그대로 읽을 수 있습니다. 리눅스는 이때 배열을 통째로 복사하지 않습니다. 부모와 자식이 같은 페이지를 보게 합니다.

## 한 페이지를 넷이 쓰면 얼마씩 셀까

PSS(Proportional Set Size)는 페이지마다 각자 몫을 계산한 뒤 더합니다. 혼자 쓰는 페이지는 전부, 둘이 쓰는 페이지는 절반만 셉니다. 앞의 배열만 따로 떼어 보면 이렇게 됩니다.

```compare
title: 128MiB 배열 하나를 부모와 자식 셋이 함께 쓸 때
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

그래서 서버의 모든 프로세스가 쓰는 RAM을 가늠하려면 PSS를 더합니다. 커널이 따로 쓰는 메모리까지 더한 서버 전체 사용량과는 차이가 납니다.

여기서는 각 프로세스가 같은 페이지를 한 번씩만 자기 주소 공간에 연결했습니다. 이 연결을 매핑이라고 합니다. 커널은 보통 매핑 수로 나누므로 한 프로세스가 같은 페이지를 두 번 매핑하면 두 몫을 받습니다.

## 자식 하나를 끝내면 얼마나 돌아올까

리눅스 4.14부터는 `/proc/<PID>/smaps_rollup`에서 프로세스 하나의 메모리 통계를 모아 볼 수 있습니다. 첫째 자식인 11번을 봅니다.

```console
$ grep -E '^(Rss|Pss|Shared_|Private_)' /proc/11/smaps_rollup
Rss:              139668 kB
Pss:               35108 kB
...
Shared_Clean:       3532 kB
Shared_Dirty:     135584 kB
Private_Clean:         0 kB
Private_Dirty:       552 kB
...
```

여기서 `kB`는 1,024바이트입니다. `Rss`는 약 136MiB, `Pss`는 약 34MiB입니다. 배열이 32MiB를 차지하고 파이썬 자체도 메모리를 씁니다.

앞에서 `ps`로 봤을 때보다 `Rss`가 172KiB 큽니다. `ps`가 읽는 RSS 통계에는 오차가 있을 수 있습니다. 더 정확히 재려면 커널이 페이지를 하나씩 확인해 집계하는 `smaps_rollup`을 봅니다.

`Shared_Clean`부터 네 줄은 `Rss`를 두 기준으로 나눈 값입니다. 앞말은 누가 쓰는지, 뒷말은 페이지에 변경 사항이 있는지를 나타냅니다.

| 항목 | 어떤 페이지가 들어갈까 |
| --- | --- |
| `Shared_Clean` | 여러 프로세스가 읽기만 하는 라이브러리 코드 등 |
| `Shared_Dirty` | 부모가 값을 채운 뒤 자식과 함께 쓰는 배열 등 |
| `Private_Clean` | 이 프로세스만 쓰고 수정하지 않은 파일 내용 등 |
| `Private_Dirty` | 이 프로세스가 혼자 쓰고 값을 바꾼 데이터 등 |

11번이 끝나도 나머지 셋은 배열을 계속 씁니다. 11번 몫으로 잡힌 32MiB도 셋이 나눠 갖습니다. 아무도 새로 메모리를 요청하지 않았는데 **남은 프로세스의 PSS가 올라갑니다.**

이때 돌아올 양을 가늠하려면 그 프로세스만 쓰는 페이지의 합인 USS(Unique Set Size)를 봅니다. 여기서는 `Private_Clean`과 `Private_Dirty`를 더한 **552KiB**입니다. 다만 프로세스가 끝난 뒤에도 파일 내용이 [페이지 캐시](/posts/free-memory/)에 남으면 그만큼은 바로 비지 않습니다.

여러 프로세스의 USS와 PSS를 나란히 보려면 `smem`을 쓰면 됩니다.

## 자식 하나가 배열을 고치면 어떻게 될까

앞의 실험을 재현하려면 아래 코드를 `workers.py`로 저장합니다. 배열에 미리 문자 `x`를 채워 둡니다. 자식 셋은 60초 동안 기다리고 부모는 자식이 모두 끝날 때까지 기다립니다.

```python
import os
import time

data = bytearray(b"x") * (128 * 1024 * 1024)
children = []
for i in range(3):
    pid = os.fork()
    if pid == 0:
        # 두 번째 실험에서 여기에 두 줄을 넣습니다.
        time.sleep(60)
        os._exit(0)
    children.append(pid)

print(os.getpid(), *children, flush=True)
for pid in children:
    os.waitpid(pid, 0)
```

```console
$ python3 workers.py
9 11 12 13
```

다른 터미널에서 Bash를 열고 `ids`에 방금 나온 번호 네 개를 넣습니다. 프로세스마다 `Rss:`와 `Pss:` 줄을 골라 항목별로 더합니다.

```console
$ ids="9 11 12 13"
$ for pid in $ids; do
    awk '/^(Rss|Pss):/ {print $1, $2}' /proc/$pid/smaps_rollup
  done | awk '{sum[$1]+=$2} END {for (k in sum) print k, sum[k]}'
Pss: 142318
Rss: 562040
```

이번에는 주석 자리에 아래 두 줄을 넣고 다시 실행합니다. 첫째 자식만 배열의 첫 바이트부터 4,096바이트 간격으로 `y`를 씁니다. 새 번호로 바꿔서 다시 더합니다.

```python
        if i == 0:
            data[::4096] = b"y" * (len(data) // 4096)
```

```bars
title: 네 프로세스의 메모리 합계
rows:
  - { t: 처음 RSS, v: 549, label: 549MiB, tone: orange }
  - { t: 수정 후 RSS, v: 549, label: 549MiB, tone: orange }
  - { t: 처음 PSS, v: 139, label: 139MiB, tone: blue }
  - { t: 수정 후 PSS, v: 265, label: 265MiB, tone: blue }
foot: smaps_rollup에서 더한 값을 MiB로 반올림했습니다.
```

첫째 자식이 값을 바꾸면 부모와 다른 자식에게는 원래 값이 보여야 합니다. 그래서 커널은 쓰려는 페이지를 복사하고 첫째 자식이 사본에 쓰게 합니다. 이 방식을 쓰기 시 복사(copy-on-write)라고 합니다.

첫째 자식의 `Private_Dirty`가 552KiB에서 131,676KiB로 늘었습니다. 증가분이 배열 크기인 128MiB와 거의 같습니다. 그런데 이 자식이 보는 배열은 여전히 하나입니다. RSS 합계만 보면 이 차이를 놓칩니다.

> [!WARNING]
> `ps`에서 RSS 옆에 나온 `VSZ`는 프로세스의 가상 주소 공간 크기입니다. 미리 잡아 두고 아직 RAM을 쓰지 않는 영역도 들어갑니다. 실제 메모리보다 큰 공간을 요청할 수 있는 이유는 [오버커밋](/posts/overcommit/)에서 다룹니다.
