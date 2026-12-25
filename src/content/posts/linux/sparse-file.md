---
title: "같은 파일인데 ls와 du가 보여 주는 크기가 왜 다를까"
description: "희소 파일의 빈 구간을 직접 읽어 보고, 복사할 때 디스크 공간이 얼마나 더 필요한지 계산합니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "일반 파일에서 `ls -l`은 파일 길이를, 기본 `du`는 파일 시스템이 그 파일에 할당한 공간을 보여 줍니다."
  - "희소 파일에는 데이터 블록을 할당하지 않아도 읽으면 0이 나오는 구간이 있습니다."
  - "복사할 때 그 구간까지 0으로 써 넣으면 원본의 `du` 값보다 더 많은 공간이 필요할 수 있습니다."
tags: [희소 파일, sparse file, du, stat, cp, 가상 디스크]
needs: [disk-filesystem]
next: [deleted-but-full]
sources:
  - { t: "GNU Coreutils 9.13 매뉴얼 원문, truncate와 du, stat, od, cp", u: "https://github.com/coreutils/coreutils/blob/v9.13/doc/coreutils.texi" }
  - { t: "Linux 매뉴얼, stat(3type)의 st_size와 st_blocks", u: "https://man7.org/linux/man-pages/man3/stat.3type.html" }
  - { t: "Linux 매뉴얼, lseek(2)의 SEEK_HOLE과 SEEK_DATA", u: "https://man7.org/linux/man-pages/man2/lseek.2.html" }
  - { t: "리눅스 커널 문서, ext4의 블록 크기", u: "https://docs.kernel.org/filesystems/ext4/blocks.html" }
  - { t: "GNU Coreutils 9.13 소스, cp가 홀을 찾고 복사하는 과정", u: "https://github.com/coreutils/coreutils/blob/v9.13/src/copy-file-data.c" }
---

가상 머신의 디스크를 담은 파일을 다른 서버로 복사하려고 합니다. `ls -l`로 본 크기만큼 공간이 필요하다면 옮길 곳에 자리가 모자랍니다. 그런데 같은 파일을 `du`로 보면 넉넉히 들어갈 것 같습니다.

## 한 바이트만 쓴 파일을 두 번 재 봅니다

실습에는 Bash와 [GNU Coreutils 9.13](https://github.com/coreutils/coreutils/blob/v9.13/NEWS#L3), 두 파일을 비교할 GNU Diffutils의 `cmp`를 씁니다.

리눅스 시험 서버에서 파일을 만들 수 있는 ext4 폴더를 고릅니다. 그곳에서 새 Bash를 열고 빈 작업 폴더를 만듭니다. 폴더를 만들거나 들어가는 데 실패하면 여기서 멈춥니다.

```bash
work=$(mktemp -d ./sparse.XXXXXXXX) && cd "$work" &&
truncate -s 12K disk.img &&
printf '\x01' >> disk.img &&
sync disk.img
```

`truncate`로 새 파일의 길이를 12KiB로 정했습니다. `printf`는 값이 1인 바이트 하나를 출력합니다. `>>`로 그 바이트를 파일 끝에 붙이고 `sync`로 기록이 끝날 때까지 기다립니다.

아래 숫자는 [ext4의 데이터 블록](/posts/disk-filesystem/) 크기가 4KiB이고 파일에 한 블록만 할당된 경우입니다. 파일 시스템이나 설정에 따라 할당량은 달라질 수 있습니다.

시험 서버의 작업 폴더에서 두 명령의 단위를 바이트로 맞춥니다. `ls`에서는 크기와 이름만 남겼습니다. 두 출력은 GNU 매뉴얼의 형식에 맞춰 계산한 예시입니다.

```console
$ ls -l --block-size=1 disk.img
... 12289 ... disk.img
$ du -B1 disk.img
4096	disk.img
```

`ls -l`이 보여 주는 값은 **파일을 처음부터 끝까지 읽을 때 나오는 바이트 수**입니다. 1KiB는 1,024바이트이니 길이는 `12 × 1,024 + 1 = 12,289`바이트입니다.

`du`가 센 공간은 `4 × 1,024 = 4,096`바이트입니다. 맨 끝에 붙인 한 바이트를 담는 데 블록 하나를 썼습니다. 앞쪽 12KiB에는 데이터 블록을 하나도 쓰지 않았습니다.

## 비워 둔 12KiB를 읽으면 뭐가 나올까

앞쪽 12KiB를 읽으면 값이 0인 바이트가 12,288개 나옵니다. 이렇게 파일 안에 데이터 블록을 할당하지 않고 비워 둔 구간을 **홀(hole)**이라고 합니다. 홀이 있는 파일이 희소 파일(sparse file)입니다.

파일 끝까지 네 바이트가 남은 위치에서 여덟 바이트를 요청해 봅니다. 파일 처음부터 `12,289 - 4 = 12,285`바이트를 건너뛰면 됩니다.

`od`는 파일 내용을 숫자로 보여 줍니다. `-An`으로 위치 표시를 숨기고 `-tx1`로 한 바이트씩 16진수로 표시합니다. 시험 서버의 같은 작업 폴더에서 `-j`로 건너뛸 양을, `-N`으로 읽을 최대 바이트 수를 지정합니다. [od 매뉴얼](https://man7.org/linux/man-pages/man1/od.1.html)의 출력 형식을 따른 예시입니다.

```console
$ od -An -tx1 -j 12285 -N 8 disk.img
 00 00 00 01
```

앞의 `00` 세 개는 홀에서 읽었습니다. 마지막 `01`이 아까 `printf`로 쓴 값입니다. 그 뒤에는 `00`조차 나오지 않습니다. 홀에서는 값이 0인 바이트를 읽지만 [파일 끝에 닿으면](https://man7.org/linux/man-pages/man2/read.2.html) 더 읽을 바이트가 없습니다.

## stat에는 왜 블록이 8개로 나올까

리눅스는 파일에 할당한 공간을 512바이트 단위로 셉니다. [stat(2)](https://man7.org/linux/man-pages/man2/stat.2.html)로 파일 정보를 요청하면 이 숫자가 `st_blocks`에 담겨 옵니다. 파일 길이는 `st_size`에 바이트 단위로 들어 있습니다.

시험 서버의 같은 작업 폴더에서 `stat`으로 파일 길이(`%s`)부터 봅니다. 그 뒤에 블록 수(`%b`)와 블록을 셀 때 쓴 단위(`%B`)를 출력합니다. [stat 매뉴얼](https://man7.org/linux/man-pages/man1/stat.1.html)의 형식에 맞춰 계산한 예시입니다.

```console
$ stat -c '%s %b %B' disk.img
12289 8 512
```

ext4 블록 하나를 512바이트씩 나누면 `4,096 ÷ 512 = 8`입니다. 첫 숫자 12,289는 `ls -l`에서 본 길이입니다. 뒤의 두 수를 곱하면 `du -B1`에서 본 4,096이 나옵니다.

## 복사할 곳에는 몇 블록이 필요할까

복사 프로그램이 홀에서 읽은 0까지 그대로 써 넣는다면 파일 길이를 기준으로 계산합니다. 이 예에서 세 블록에 담을 수 있는 양은 `3 × 4,096 = 12,288`바이트입니다. **마지막 한 바이트 때문에 네 번째 블록이 필요합니다.**

GNU `cp`의 기본값은 `--sparse=auto`입니다. 원본이 희소 파일로 보이면 복사본에도 홀을 만들려고 합니다. 먼저 `--sparse=never`로 홀을 만들지 않고 복사해 봅니다. 두 파일이 데이터 블록을 공유하지 않도록 `--reflink=never`도 붙입니다.

시험 서버의 같은 작업 폴더에서 복사한 뒤 [cmp](https://man7.org/linux/man-pages/man1/cmp.1.html)로 두 파일을 한 바이트씩 비교합니다. 내용이 같을 때만 `&&` 뒤의 `echo`가 `same`을 출력합니다. 아래는 `cmp`와 GNU `du` 매뉴얼을 바탕으로 계산한 예시입니다.

```console
$ cp --reflink=never --sparse=never disk.img full.img
$ sync full.img
$ cmp disk.img full.img && echo same
same
$ du -B1 disk.img full.img
4096	disk.img
16384	full.img
```

```bits
title: 두 파일의 마지막 네 바이트
desc: 4KiB 블록을 쓰는 ext4에서 앞쪽 12KiB가 홀인 파일을 복사한 예입니다.
rows:
  - label: 원본 disk.img
    cells: ["00", "00", "00", "01"]
    groups:
      - { n: 3, t: 홀, tone: gray }
      - { n: 1, t: 저장, tone: blue }
  - label: 홀 없이 복사한 full.img
    cells: ["00", "00", "00", "01"]
    groups:
      - { n: 4, t: 네 바이트 모두 블록에 저장, tone: blue }
foot: 한 칸은 한 바이트입니다. 마지막 01부터 네 번째 블록이 시작됩니다.
```

내용이 같은데도 복사본은 `4 × 4,096 = 16,384`바이트를 차지합니다. 읽은 값이 0이라는 사실만으로는 그 자리가 홀인지 알 수 없습니다.

## 빈 구간을 건너뛰고 복사합니다

복사 프로그램은 리눅스의 `lseek`로 다음에 읽을 위치를 옮길 수 있습니다. `SEEK_HOLE`은 지정한 위치부터 홀을 찾고, `SEEK_DATA`는 데이터가 있는 곳을 찾습니다. ext4는 리눅스 3.8부터 둘 다 지원합니다.

예를 들어 원본의 맨 앞에서 `SEEK_DATA`로 찾은 첫 데이터가 12,288바이트 뒤에 있다고 해 봅니다. 복사본에서도 그만큼 건너뛴 뒤 `01`만 쓰면 됩니다. 다만 파일 시스템에 따라 일부 홀을 알려 주지 않을 수 있습니다.

가상 디스크나 데이터베이스 파일을 옮길 때는 복사 방식과 대상 파일 시스템이 홀을 지원하는지 먼저 봅니다. 확실하지 않다면 홀 없이 복사할 때를 기준으로 공간을 준비합니다. 파일 길이를 대상 블록 크기의 배수로 올려 잡고 파일 관리에 쓸 공간도 남겨 둡니다.

처음 장면처럼 다른 서버로 보낼 때도 같습니다. `read()`로 파일을 처음부터 읽어 보내는 도구는 홀도 0으로 읽어 보냅니다. 받는 쪽이 그 0을 그대로 쓰면 홀 없이 복사한 것과 같습니다. [rsync](https://github.com/RsyncProject/rsync/blob/v3.5.2/rsync.1.md)라면 `--sparse`(`-S`)를 붙여 받는 쪽에서 0 구간을 홀로 다시 만들게 합니다. 대상 파일 시스템이 홀을 지원해야 합니다. `--inplace`와 함께 쓰면 `--whole-file`이 없는 한 홀이 생기지 않을 수 있습니다. 옮긴 뒤에는 받는 서버에서 `du -B1`로 차지한 크기를 다시 봅니다.

GNU `cp`에 `--sparse=always`를 주면 0이 길게 이어지는 구간에 홀을 만들려고 합니다. 원본에서 실제로 0을 써 둔 곳도 대상입니다.

시험 서버의 같은 작업 폴더에서 원본을 새 이름으로 다시 복사합니다. 아래는 앞쪽 12KiB가 홀로 남았을 때의 예시로, `cmp`와 GNU `du` 매뉴얼의 형식을 따랐습니다.

```console
$ cp --reflink=never --sparse=always disk.img sparse.img
$ sync sparse.img
$ cmp disk.img sparse.img && echo same
same
$ du -B1 disk.img sparse.img
4096	disk.img
4096	sparse.img
```

`same`이 찍히고 `du`의 두 줄에도 똑같이 4,096이 나옵니다. 내용은 그대로인데 복사본에 필요한 공간은 네 블록에서 한 블록으로 줄었습니다.

실습을 마치면 같은 Bash에서 `cd .. && rm -r -- "$work"`로 작업 폴더를 지웁니다.
