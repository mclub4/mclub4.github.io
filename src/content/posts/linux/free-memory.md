---
title: "free 메모리가 0에 가까운데 멀쩡한 이유"
description: "큰 파일을 읽기 전후로 free와 available이 얼마나 줄어드는지 재고, 메모리가 모자라 작업이 늦어질 때 나타나는 신호를 살펴봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "리눅스는 빈 메모리에 파일 내용을 보관합니다. 다른 프로그램이 메모리를 요청하면 이 자리를 내줄 수 있습니다."
  - "새 프로그램을 띄울 여유가 얼마나 있는지는 `free -h`의 `available` 칸을 봅니다."
tags: [free, available, 페이지 캐시, swap, PSI, OOM killer]
needs: [first-commands]
next: [rss-pss, page-cache-fsync, requests-limits]
sources:
  - { t: "procps 매뉴얼: free(1)", u: "https://man7.org/linux/man-pages/man1/free.1.html" }
  - { t: "리눅스 커널 문서: 페이지 캐시와 메모리 회수", u: "https://docs.kernel.org/admin-guide/mm/concepts.html" }
  - { t: "procps 매뉴얼: vmstat(8)", u: "https://man7.org/linux/man-pages/man8/vmstat.8.html" }
  - { t: "리눅스 커널 문서: PSI", u: "https://docs.kernel.org/accounting/psi.html" }
  - { t: "리눅스 커널 소스: OOM 대상 선정과 종료 기록", u: "https://github.com/torvalds/linux/blob/master/mm/oom_kill.c" }
---

서버에서 큰 로그 파일을 열어 본 뒤 메모리를 확인합니다. `free` 칸에 겨우 300MB가 남았습니다. 그런데 웹 페이지는 여전히 금방 뜹니다. 메모리가 500MB 필요한 프로그램을 하나 더 띄워도 될까요?

## 같은 줄 맨 오른쪽을 봅니다

300MB라는 숫자만으로는 알 수 없습니다. `free -h`를 실행한 예를 하나 더 보겠습니다.

```console
$ free -h
               total        used        free      shared  buff/cache   available
Mem:            31Gi       9.9Gi       6.8Gi       185Mi        15Gi        21Gi
Swap:          8.0Gi       1.3Gi       6.7Gi
```

`Mem:` 줄에서 지금 비어 있는 메모리(`free`)는 6.8GiB입니다. 맨 오른쪽 **`available`은 21GiB**입니다. 이 정도면 500MB를 더 쓸 여유가 충분합니다. 그런데 빈 메모리가 6.8GiB인데 어떻게 21GiB까지 쓸 수 있을까요?

## 파일을 닫아도 읽은 내용은 남습니다

로그에서 오류를 찾다가 같은 파일을 다시 열 때가 있습니다. 처음에는 날짜로 찾고, 다음에는 주문 번호로 찾습니다. 두 번 다 디스크에서 처음부터 끝까지 읽어야 할까요?

운영체제에서 메모리를 관리하는 부분을 커널이라고 합니다. 리눅스 커널은 파일에서 읽은 내용을 메모리에 보관합니다. 이 자리를 페이지 캐시(page cache)라고 합니다. 두 번째 검색 때 내용이 그대로 남아 있으면 메모리에서 바로 읽습니다.

```seq
title: 같은 로그를 두 번 검색할 때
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

두 검색 사이에 다른 프로그램이 메모리를 요청하면 어떻게 될까요? 디스크에 같은 내용이 있으니 커널은 메모리 쪽 사본을 버려도 됩니다. 그 자리를 새 프로그램에 내줍니다. 다만 파일을 고치고 아직 디스크에 쓰지 않은 부분은 먼저 저장해야 합니다.

프로그램이 메모리에만 적어 둔 데이터는 그냥 버릴 수 없습니다. 커널은 이런 데이터를 스왑(swap)이라는 별도 저장 공간에 잠시 옮기기도 합니다. `available`은 **스왑으로 더 내보내지 않고** 새 프로그램에 얼마나 내줄 수 있을지 추정한 값입니다. 여기에는 캐시에서 돌려받을 수 있는 자리도 들어갑니다.

## 256MiB를 읽으면 얼마나 줄어들까

디스크에 새 폴더를 만들고 그 안에서 실험합니다. `sample`이라는 파일에 1MiB씩 256번 씁니다. 파일은 쓸 때도 캐시에 들어갑니다. 그래서 처음 파일을 만들 때만 GNU `dd`에 `oflag=direct`를 붙여 캐시를 건너뜁니다.

```console
$ dd if=/dev/zero of=sample bs=1M count=256 oflag=direct status=none
$ free -m
               total        used        free      shared  buff/cache   available
Mem:           31939       10118        6565         189       15822       21820
...
$ cat sample > /dev/null
$ free -m
               total        used        free      shared  buff/cache   available
Mem:           31939       10137        6290         189       16078       21801
...
```

`cat`은 파일을 끝까지 읽습니다. `> /dev/null`은 화면에 찍힐 내용을 버립니다. 읽기 전후의 차이가 잘 보이도록 `free -m`으로 MiB 단위까지 표시했습니다.

```bars
title: 파일을 한 번 읽고 나서 줄어든 양
rows:
  - { t: free, v: 275, label: 275MiB, tone: orange }
  - { t: available, v: 19, label: 19MiB, tone: green }
foot: 그사이 buff/cache는 15,822MiB에서 16,078MiB로 늘었습니다.
```

`buff/cache`에는 페이지 캐시와 커널이 쓰는 다른 캐시가 함께 잡힙니다. 이번에는 파일 크기만큼 딱 256MiB 늘었습니다. 서버 전체를 재는 동안 다른 프로그램도 메모리를 쓰고 돌려줍니다. 다시 해 보면 숫자는 조금씩 달라집니다.

> [!WARNING]
> `free`를 늘리려고 `drop_caches`로 캐시를 주기적으로 비우지 마세요. 방금 읽은 로그를 다시 검색할 때도 디스크에서 읽어야 합니다.

## 메모리가 모자라서 느린 걸까

`available`이 계속 줄고 응답도 늦어지면 스왑부터 봅니다. 앞에서 `Swap:` 줄의 `used`가 1.3GiB였습니다. 예전에 옮긴 데이터가 그대로 남아 있을 수도 있습니다. 지금도 오가는지는 `vmstat`의 두 칸을 골라 보면 됩니다.

```console
$ vmstat 1 4 | awk 'NR>1 {print $7,$8}'
si so
18 48
8 0
0 0
8 0
```

첫 숫자 줄은 부팅 이후 평균이라 건너뜁니다. 그 아래부터 1초마다 스왑에서 읽어 온 양(`si`)과 스왑으로 내보낸 양(`so`)이 나옵니다. 여기서는 세 번 모두 내보낸 양이 0입니다. 두 값이 평소보다 계속 높다면 스왑에 데이터를 읽고 쓰느라 작업이 늦어질 수 있습니다.

스왑을 쓰지 않아도 커널이 메모리를 확보하는 동안 작업이 멈출 수 있습니다. 자원이 모자라 작업이 멈춘 시간의 비율을 보여 주는 지표가 PSI(Pressure Stall Information)입니다.

```console
$ cat /proc/pressure/memory
some avg10=0.66 avg60=0.25 avg300=0.11 total=31257893
full avg10=0.16 avg60=0.05 avg300=0.01 total=21122389
```

`some`은 작업이 하나라도 메모리 때문에 기다린 시간입니다. `avg10=0.66`은 최근 10초 평균으로 그 비율이 0.66%라는 뜻입니다. 응답이 느려진 시각에 이 비율도 평소보다 올랐는지 봅니다.

`/proc/pressure/memory` 파일이 없으면 커널에서 PSI가 꺼져 있습니다. RHEL 9와 10처럼 기본 설정에서 PSI가 꺼져 있는 배포판도 있습니다. 이런 배포판에서는 커널 옵션에 `psi=1`을 넣고 다시 부팅해야 파일이 보입니다.

## 프로그램이 갑자기 끝났다면

커널이 메모리를 더 확보하지 못하면 프로세스를 강제로 끝내기도 합니다. 이때 종료할 대상을 고르는 기능이 OOM killer입니다. OOM은 Out of Memory의 약자입니다.

`sudo dmesg`나 `sudo journalctl -k`로 커널 로그를 엽니다. **`Out of memory: Killed process`** 뒤에 종료된 프로세스 번호와 이름이 나옵니다.

로그가 `Memory cgroup out of memory`로 시작하면 그룹별 메모리 한도를 확인합니다. 종료된 프로세스가 속한 그룹이나 그 상위 그룹이 한도에 닿았을 수 있습니다. 한도에 닿은 그룹은 같은 로그의 `oom_memcg=` 뒤에 나옵니다. 서버 전체에 여유가 있어도 그룹은 한도에 닿을 수 있습니다.

로그에 이름이 남은 프로그램이 메모리 부족을 일으켰다고 단정하기는 어렵습니다. 커널은 보통 후보 가운데 점수가 높은 프로세스를 고릅니다. 메모리와 스왑을 많이 쓸수록 점수가 올라가고, `oom_score_adj`로 점수를 조정할 수 있습니다. 실행 중인 프로세스의 현재 점수는 `/proc/프로세스번호/oom_score`에서 봅니다.
