---
title: "스왑 파티션이 없는데 /dev/zram0은 뭘까"
description: "RAM에 스왑을 만들어도 메모리가 남는 이유를 zramctl의 압축 전 크기와 실제 RAM 사용량으로 살펴봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "zram은 데이터를 압축해 RAM에 보관하는 블록 장치입니다. 이 장치를 스왑으로 쓰면 압축해서 줄어든 만큼 RAM에 여유가 생깁니다."
  - "얼마나 아꼈는지는 zramctl에서 압축 전 크기인 DATA와 실제 메모리 사용량인 TOTAL을 견줘 봅니다."
tags: [zram, zramctl, 스왑, zswap, swappiness, Fedora]
needs: [free-memory, compression-tradeoff]
next: [overcommit]
sources:
  - { t: "Fedora 33의 기본 스왑 설정과 zram-generator", u: "https://fedoraproject.org/wiki/Changes/SwapOnZRAM" }
  - { t: "리눅스 커널 문서, zram 장치와 메모리 통계", u: "https://docs.kernel.org/admin-guide/blockdev/zram.html" }
  - { t: "ArchWiki, zramctl 출력 예시와 각 열의 뜻", u: "https://wiki.archlinux.org/title/Zram#Checking_zram_statistics" }
  - { t: "리눅스 커널 문서, swappiness", u: "https://docs.kernel.org/admin-guide/sysctl/vm.html#swappiness" }
  - { t: "쿠버네티스 1.34의 리눅스 노드 스왑 지원", u: "https://kubernetes.io/blog/2025/08/27/kubernetes-v1-34-release/#linux-node-swap-support" }
---

Fedora를 설치하고 디스크를 살펴보니 스왑용으로 따로 나눈 공간이 없습니다. 그런데 스왑 목록을 열어 보니 8GiB짜리 장치가 하나 나옵니다. 이 공간은 어디서 왔을까요?

```console
$ swapon
NAME       TYPE      SIZE USED PRIO
/dev/zram0 partition   8G   0B  100
```

[Fedora Workstation 36의 예시](https://fedoramagazine.org/hibernation-in-fedora-36-workstation/)입니다. `TYPE`에는 `partition`이라고 나오지만, 왼쪽의 **장치 이름이 `/dev/zram0`**입니다. 이 장치는 RAM에 있습니다. Fedora Workstation 33부터는 부팅할 때 `zram-generator`로 이 장치를 만들어 스왑으로 쓰는 게 기본입니다.

## RAM이 모자라서 스왑을 쓰는데 왜 RAM에 둘까

문서 편집기에서 문서를 여러 개 열어 뒀다고 해 봅니다. 아침에 고치다 만 문서는 몇 시간째 손도 대지 않았습니다. 새 문서를 열 자리가 모자라면 커널은 아침에 편집하던 내용을 스왑으로 옮길 수 있습니다.

커널이 메모리를 나눠 관리하는 단위를 페이지라고 합니다. zram은 디스크처럼 일정한 크기로 끊어서 읽고 쓸 수 있는 블록 장치입니다. 여기에 페이지를 쓰면 zram이 내용을 압축해서 RAM에 보관합니다. 원래 페이지가 차지하던 자리는 다른 데 쓸 수 있습니다.

처음부터 RAM을 8GiB 떼어 뒀다면 오히려 새 문서를 열 자리가 줄었겠죠. 위의 `SIZE`는 **압축하기 전 크기로 얼마까지 담을 수 있는지** 보여 줍니다. 압축한 데이터를 보관할 메모리는 실제로 쓸 때 할당합니다. 여기서 `USED`가 0B라는 말은 지금 스왑에 담긴 데이터가 없다는 뜻입니다.

## 얼마나 아꼈는지는 DATA와 TOTAL을 봅니다

이번에는 스왑을 쓰고 있는 다른 컴퓨터를 보겠습니다. [ArchWiki의 예시](https://wiki.archlinux.org/title/Zram#Checking_zram_statistics)에서 크기와 압축 방식을 보여 주는 열만 골랐습니다.

```console
$ zramctl --output NAME,ALGORITHM,DISKSIZE,DATA,COMPR,TOTAL
NAME       ALGORITHM DISKSIZE  DATA  COMPR  TOTAL
/dev/zram0 zstd           32G  1.9G 318.6M 424.9M
```

`DISKSIZE`는 장치 크기인 32GiB입니다. 이 장치에 담긴 데이터의 원래 크기(`DATA`)는 1.9GiB입니다. 압축 알고리즘(`ALGORITHM`)은 `zstd`를 썼습니다. 압축한 결과(`COMPR`)는 318.6MiB입니다.

그런데 실제로 쓴 메모리(`TOTAL`)는 424.9MiB입니다. 106.3MiB는 어디에 더 썼을까요?

```bars
title: 같은 데이터를 보관하는 데 드는 공간
desc: 막대 길이는 모두 MiB로 환산해 그렸습니다.
rows:
  - { t: DATA, v: 1945.6, label: 1.9GiB, tone: gray }
  - { t: COMPR, v: 318.6, label: 318.6MiB, tone: blue }
  - { t: TOTAL, v: 424.9, label: 424.9MiB, tone: green }
```

페이지마다 압축한 뒤의 길이가 다릅니다. 메모리를 나눠 쓰다 보면 빈틈이 남아도 다음 데이터를 넣기엔 작을 수 있습니다. 어느 자리에 무엇을 넣었는지 관리하는 데도 공간이 듭니다. `TOTAL`에는 이런 비용까지 들어갑니다.

그래서 아낀 공간을 어림잡을 때는 `DATA`에서 `TOTAL`을 뺍니다. 이 예에서는 약 1.5GiB입니다. 다른 프로그램도 이만큼 아낄 수 있을까요?

[압축하면 얼마나 줄어드는지](/posts/compression-tradeoff/)는 페이지에 담긴 내용에 따라 다릅니다. 같은 문구가 반복되는 텍스트는 잘 줄어듭니다. 이미 압축한 이미지 파일은 더 줄이기 어렵습니다. `TOTAL`이 `DATA`와 비슷하다면 스왑으로 많이 옮겨도 RAM에 생기는 여유는 적습니다.

## 아침에 쓰던 문서로 돌아가면

편집기가 다시 그 페이지를 읽으려면 CPU가 압축을 풀어야 합니다. 대개 디스크에서 읽어 오는 것보다 빠릅니다. 다만 페이지가 스왑을 자주 오가면 CPU도 그만큼 자주 압축하고 풀어야 합니다.

디스크에 스왑이 있어도 압축을 쓸 수 있습니다. [zswap](https://docs.kernel.org/admin-guide/mm/zswap.html)은 디스크 스왑에 쓸 페이지를 먼저 압축해서 RAM에 잠시 보관하는 캐시입니다.

```compare
title: 압축한 페이지를 어디에 둘까
panels:
  - t: zram만 스왑으로 쓸 때
    tone: blue
    steps:
      - 커널 | 스왑 장치에 페이지를 씁니다
      - /dev/zram0 | RAM에 압축해 보관합니다
    note: 디스크에 따로 스왑을 만들 필요가 없습니다.
  - t: 디스크 스왑과 zswap
    tone: green
    steps:
      - 커널 | 스왑으로 페이지를 보냅니다
      - zswap | RAM에 압축해 둡니다
      - 디스크 스왑 | 캐시가 차면 오래 안 쓴 페이지를 옮깁니다
```

두 기능을 함께 켜면 zswap이 zram으로 보낼 페이지를 먼저 압축해 보관합니다. 그래서 zram을 제대로 활용하기 어렵습니다. zram만 쓰려면 `/sys/module/zswap/parameters/enabled`가 `N`인지 확인합니다.

`swapon` 목록에는 zram이 스왑 장치로 나오지만 zswap은 따로 나오지 않습니다. zswap을 쓸 때 목록에 나오는 장치는 그 뒤에 있는 스왑 장치입니다.

## 스왑을 조금 쓰면 설정을 바꿔야 할까

아침에 쓰던 문서를 저녁까지 열어 보지 않는다면 그동안 압축을 풀 일도 없습니다. 그 덕에 자주 읽는 파일을 메모리에 더 오래 두면 디스크를 덜 읽어도 됩니다. 스왑 사용량이 조금 늘었을 때는 [지금도 페이지가 자주 오가는지](/posts/free-memory/)부터 확인합니다.

커널은 메모리를 확보할 때 파일 캐시를 줄일 수도 있고, 페이지를 스왑으로 보낼 수도 있습니다. 이때 각 방식의 비용을 어떻게 볼지 정하는 값이 `vm.swappiness`입니다.

```console
$ sysctl vm.swappiness
vm.swappiness = 60
```

리눅스 커널 기본값은 60입니다. RAM을 60% 쓰면 스왑을 시작한다는 뜻은 아닙니다. 100이면 커널은 스왑과 파일 시스템의 읽기·쓰기 비용이 같다고 봅니다. 60이면 스왑 쪽이 더 비싸다고 봅니다.

zram을 쓰면 디스크에서 파일을 다시 읽는 쪽이 더 느릴 수 있습니다. 그럴 때는 100보다 큰 값도 시험해 볼 만합니다. [리눅스 5.8](https://github.com/torvalds/linux/blob/v5.8/kernel/sysctl.c#L2759-L2767)부터는 200까지 설정할 수 있습니다. 같은 작업을 반복하면서 CPU 사용률과 작업이 끝날 때까지 걸린 시간을 함께 비교합니다.

> [!NOTE]
> 쿠버네티스는 1.34부터 리눅스 노드의 스왑을 정식으로 지원합니다. 다만 기본 설정(`NoSwap`)에서는 파드가 스왑을 쓸 수 없습니다. kubelet은 기본 설정(`failSwapOn: true`)을 그대로 쓰면 스왑이 켜진 노드에서 시작하지 않습니다.
