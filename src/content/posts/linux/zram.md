---
title: "스왑 파티션이 없는데 /dev/zram0은 뭘까"
description: "RAM에 스왑을 두고도 메모리를 아낄 수 있는 이유를 zramctl의 DATA와 TOTAL로 살펴봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "/dev/zram0은 데이터를 압축해 RAM에 보관하는 블록 장치로, 스왑으로 쓸 수 있습니다."
  - "압축으로 줄인 공간이 zram을 관리하는 데 드는 공간보다 크면 RAM에 여유가 생깁니다."
  - "zram이 데이터를 RAM에만 보관할 때는 zramctl의 DATA에서 TOTAL을 빼서 절약량을 어림합니다(페이지 관리 표 등 별도 비용 제외)."
tags: [zram, zramctl, 스왑, zswap, swappiness, Fedora]
needs: [free-memory, compression-tradeoff]
next: [overcommit, page-fault]
sources:
  - { t: "리눅스 커널 문서, zram의 메모리 통계와 디스크 쓰기", u: "https://docs.kernel.org/admin-guide/blockdev/zram.html" }
  - { t: "리눅스 6.12 소스, zram의 메모리 집계(mm_stat)", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/block/zram/zram_drv.c#L1216-L1250" }
  - { t: "util-linux 매뉴얼, zramctl(8)의 출력 옵션", u: "https://man7.org/linux/man-pages/man8/zramctl.8.html" }
  - { t: "리눅스 커널 문서, zswap의 동작과 실행 중 비활성화", u: "https://docs.kernel.org/admin-guide/mm/zswap.html" }
  - { t: "리눅스 커널 문서, swappiness", u: "https://docs.kernel.org/admin-guide/sysctl/vm.html#swappiness" }
---

Fedora를 설치하고 디스크를 살펴보니 스왑 파티션이 없습니다. 스왑은 메모리가 모자랄 때 당장 쓰지 않는 데이터를 잠시 옮겨 두는 공간입니다. 그런데 스왑 목록에는 8GiB짜리 장치가 하나 나옵니다. 이 공간은 어디서 왔을까요?

Fedora를 설치한 PC에서 `swapon`으로 목록을 확인합니다. [Fedora Magazine의 Workstation 36 예시](https://fedoramagazine.org/hibernation-in-fedora-36-workstation/)입니다.

```console
$ swapon
NAME       TYPE      SIZE USED PRIO
/dev/zram0 partition   8G   0B  100
```

`TYPE`에는 `partition`이라고 나오지만, 왼쪽의 **장치 이름은 `/dev/zram0`**입니다. 이 장치는 RAM에 있습니다. [Fedora Workstation 33부터](https://fedoraproject.org/wiki/Changes/SwapOnZRAM) 부팅할 때 `zram-generator`로 이 장치를 만들어 스왑으로 쓰는 게 기본입니다.

## RAM이 모자라서 스왑을 쓰는데 왜 RAM에 둘까

문서 편집기에서 문서를 여러 개 열어 뒀다고 해 봅니다. 아침에 고치다 만 문서는 몇 시간째 손도 대지 않았습니다. 새 문서를 열 자리가 모자라면 커널은 아침에 편집하던 내용을 스왑으로 옮길 수 있습니다.

커널이 메모리를 나눠 관리하는 단위를 페이지라고 합니다. zram은 디스크처럼 일정한 크기의 블록 단위로 데이터를 읽고 쓰는 장치입니다. 리눅스는 zram처럼 [스왑으로 쓰는 블록 장치](https://github.com/torvalds/linux/blob/v6.12/mm/swapfile.c#L2982-L3007)를 `partition`으로 표시합니다.

zram에 페이지를 쓰면 내용을 압축해서 RAM에 보관합니다. 원래 페이지를 비우고 나면 압축으로 아낀 자리에 새 문서를 담을 수 있습니다.

위의 `SIZE`는 **압축하기 전 크기로 얼마까지 스왑에 담을 수 있는지** 보여 줍니다. 처음부터 RAM을 8GiB 떼어 두지는 않습니다. 데이터를 보관할 메모리는 실제로 쓸 때 할당합니다. `USED`가 0B인 지금은 스왑으로 옮긴 데이터가 없습니다.

## 얼마나 아꼈는지는 DATA와 TOTAL을 봅니다

내 PC에서 스왑 사용량이 늘면 `zramctl`로 `/dev/zram0`을 확인합니다. 아래는 32GiB짜리 장치를 쓰는 다른 PC의 출력입니다. [ArchWiki의 예시](https://wiki.archlinux.org/title/Zram)에서 여섯 열만 골랐습니다.

```console
$ zramctl --output NAME,ALGORITHM,DISKSIZE,DATA,COMPR,TOTAL /dev/zram0
NAME       ALGORITHM DISKSIZE  DATA  COMPR  TOTAL
/dev/zram0 zstd           32G  1.9G 318.6M 424.9M
```

장치 크기(`DISKSIZE`)는 32GiB입니다. 지금 담긴 데이터의 원래 크기(`DATA`)는 1.9GiB입니다. 압축 알고리즘(`ALGORITHM`)은 `zstd`를 썼습니다. 압축한 결과(`COMPR`)는 318.6MiB입니다.

그런데 zram이 데이터를 담으려고 확보한 RAM은 424.9MiB입니다. 이렇게 데이터를 모아 두는 공간을 메모리 풀이라고 합니다. **`TOTAL`은 이 풀의 크기**입니다.

```bars
title: 압축 전후의 데이터 크기와 메모리 풀 사용량
desc: 위 예시에서 1.9GiB를 1.9 × 1,024MiB로 환산했습니다.
rows:
  - { t: DATA, v: 1945.6, label: 1.9GiB, tone: gray }
  - { t: COMPR, v: 318.6, label: 318.6MiB, tone: blue }
  - { t: TOTAL, v: 424.9, label: 424.9MiB, tone: green }
foot: TOTAL에는 풀 안의 빈틈도 들어갑니다. 별도로 할당한 페이지 관리 표는 빠집니다.
```

페이지마다 압축한 뒤의 길이가 다릅니다. 메모리를 나눠 쓰다 보면 빈틈이 남아도 다음 데이터를 넣기엔 작을 수 있습니다. 이런 빈틈도 `TOTAL`에 들어갑니다. 위 예시에서 `TOTAL`과 `COMPR`의 차이는 106.3MiB입니다.

리눅스 6.12에서 zram은 각 페이지를 어디에 뒀는지 [표](https://github.com/torvalds/linux/blob/v6.12/drivers/block/zram/zram_drv.c#L1310-L1331)에 기록합니다. zram은 장치 크기에 맞춰 이 표를 따로 만듭니다. 그래서 스왑이 비어 있어도 표를 저장할 RAM이 필요합니다. 이 메모리는 `TOTAL`에 잡히지 않습니다.

zram이 데이터를 RAM에만 보관한다면 `DATA - TOTAL`로 절약량을 어림합니다. 위에 표시된 값으로 계산하면 `1.9 × 1,024 - 424.9 = 1,520.7`MiB로 약 1.5GiB입니다. 실제로 아낀 양은 페이지 관리 표 등에 따로 쓴 메모리만큼 더 적습니다.

처음에 본 8GiB 장치도 스왑을 쓰기 시작하면 같은 방법으로 계산합니다. 내 PC에서 `zramctl --bytes --output DATA,TOTAL /dev/zram0`을 실행합니다. 두 값이 바이트로 나옵니다. 첫째 값에서 둘째 값을 빼고 `1,024 × 1,024`로 나누면 MiB가 됩니다.

> [!NOTE]
> zram은 일부 페이지를 디스크로 옮기도록 설정할 수도 있습니다. [옮긴 페이지도 `DATA`에 남으므로](https://github.com/torvalds/linux/blob/v6.12/drivers/block/zram/zram_drv.c#L737-L742) `DATA`와 `TOTAL`의 차이를 모두 압축으로 아낀 메모리로 볼 수는 없습니다. 내 PC에 `/sys/block/zram0/backing_dev` 파일이 있으면 그 안의 값을 확인합니다. `none`이면 연결한 디스크가 없습니다.

[압축하면 얼마나 줄어드는지](/posts/compression-tradeoff/)는 페이지에 담긴 내용에 따라 다릅니다. 같은 문구가 반복되는 텍스트는 잘 줄어듭니다. 이미 압축한 이미지 파일은 더 줄이기 어렵습니다. `TOTAL`이 `DATA`와 비슷하다면 스왑으로 많이 옮겨도 RAM에 생기는 여유는 적습니다.

## 아침에 쓰던 문서로 돌아가면

편집기가 zram에 압축해 둔 페이지를 다시 읽으려면 CPU가 압축을 풀어야 합니다. 디스크에서 읽어 오는 시간은 아낄 수 있습니다. 다만 페이지가 스왑을 자주 오가면 CPU도 그만큼 자주 압축하고 풀어야 합니다.

디스크에 스왑이 있어도 압축을 쓸 수 있습니다. [zswap](https://docs.kernel.org/admin-guide/mm/zswap.html)은 디스크 스왑에 쓸 페이지를 먼저 압축해서 RAM에 잠시 보관하는 캐시입니다.

```compare
title: 압축한 페이지를 어디에 둘까
panels:
  - t: zram만 쓸 때
    tone: blue
    steps:
      - 커널 | 스왑 장치에 페이지를 씁니다
      - /dev/zram0 | RAM에 압축해 보관합니다
    note: 디스크에 따로 스왑을 만들 필요가 없습니다.
  - t: 디스크 스왑과 zswap
    tone: green
    steps:
      - 커널 | 스왑으로 페이지를 보냅니다
      - zswap | 압축해 캐시에 넣을 수 있으면 RAM에 둡니다
      - 디스크 스왑 | 캐시가 차면 오래 안 쓴 페이지를 옮깁니다
```

`swapon` 목록에는 zram이 스왑 장치로 나오지만 캐시인 zswap은 따로 나오지 않습니다. 두 기능을 함께 쓰면 zswap이 페이지를 먼저 압축해 둘 수 있습니다. 이렇게 zram에 도달하지 않은 페이지는 `zramctl`의 `DATA`에 잡히지 않습니다.

내 PC에서 `/sys/module/zswap/parameters/enabled` 파일이 있으면 값을 확인합니다. `N`이면 zswap이 새 페이지를 받지 않습니다. 실행 중에 껐다면 앞서 압축해 둔 페이지는 캐시에 남아 있을 수 있습니다.

## 스왑을 조금 쓰면 설정을 바꿔야 할까

아침에 쓰던 문서를 저녁까지 열어 보지 않는다면 그동안 압축을 풀 일도 없습니다. 그 덕에 자주 읽는 파일을 메모리에 더 오래 두면 디스크를 덜 읽어도 됩니다. 스왑 사용량이 조금 늘었을 때는 [지금도 페이지가 자주 오가는지](/posts/free-memory/)부터 확인합니다.

커널은 메모리를 확보할 때 파일 캐시를 줄일 수도 있고, 페이지를 스왑으로 보낼 수도 있습니다. 이때 각 방식의 비용을 어떻게 볼지 정하는 값이 `vm.swappiness`입니다.

내 PC에서 현재 값을 확인합니다. [커널 기본값](https://docs.kernel.org/admin-guide/sysctl/vm.html#swappiness)을 [sysctl의 출력 형식](https://gitlab.com/procps-ng/procps/-/blob/v4.0.8/src/sysctl.c#L424-427)에 맞춰 쓴 예시입니다.

```console
$ sysctl vm.swappiness
vm.swappiness = 60
```

60은 RAM을 60% 쓰면 스왑을 시작한다는 뜻이 아닙니다. 100이면 커널은 스왑과 파일 시스템의 읽기·쓰기 비용이 같다고 봅니다. 60이면 스왑 쪽이 더 비싸다고 봅니다.

zram을 쓰면 디스크에서 파일을 다시 읽는 쪽이 더 느릴 수 있습니다. 그럴 때는 100보다 큰 값도 시험해 볼 만합니다. [리눅스 5.8부터는 200까지](https://github.com/torvalds/linux/commit/c843966c556d7370bb32e7319a6d164cb8c70ae2) 설정할 수 있습니다. 같은 작업을 반복하면서 CPU 사용률과 작업이 끝날 때까지 걸린 시간을 함께 비교합니다.
