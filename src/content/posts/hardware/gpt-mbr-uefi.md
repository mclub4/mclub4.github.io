---
title: "2TiB가 넘는 디스크는 왜 MBR로 나눌 수 없을까"
description: "3TiB 디스크 이미지에 MBR과 GPT를 차례로 만들어 보고 UEFI 펌웨어가 부트 로더를 어디서 찾는지 확인합니다."
category: hardware
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "MBR은 파티션의 시작 섹터 번호와 섹터 수를 각각 32비트로 기록합니다. 섹터가 512바이트인 디스크에서 fdisk는 2TiB보다 512바이트 작은 2,199,023,255,040바이트까지만 MBR로 나눕니다."
  - "GPT는 섹터 번호를 64비트로 기록하고 디스크 끝에 파티션 테이블 사본을 둡니다. 0번 섹터에 보호용 MBR이 있어 MBR만 읽는 도구도 디스크가 비어 있지 않다고 판단합니다."
  - "UEFI 펌웨어는 FAT로 포맷한 EFI 시스템 파티션에서 부트 로더 파일을 읽습니다. BIOS는 디스크의 0번 섹터에 있는 부팅 코드를 실행합니다."
tags: [MBR, GPT, UEFI, EFI 시스템 파티션, fdisk, efibootmgr]
needs: [disk-filesystem]
next: [lvm-layers, boot-root, grub-ubuntu-fedora]
sources:
  - { t: "util-linux 2.42.4 소스, libfdisk의 MBR(DOS) 크기 경고", u: "https://github.com/util-linux/util-linux/blob/v2.42.4/libfdisk/src/dos.c" }
  - { t: "util-linux 2.42.4 소스, libfdisk의 GPT와 보호용 MBR", u: "https://github.com/util-linux/util-linux/blob/v2.42.4/libfdisk/src/gpt.c" }
  - { t: "EDK II(UEFI 참조 구현), MBR 구조 Mbr.h", u: "https://github.com/tianocore/edk2/blob/edk2-stable202611/MdePkg/Include/IndustryStandard/Mbr.h" }
  - { t: "EDK II(UEFI 참조 구현), GPT 구조 UefiGpt.h", u: "https://github.com/tianocore/edk2/blob/edk2-stable202611/MdePkg/Include/Uefi/UefiGpt.h" }
  - { t: "efibootmgr 18 매뉴얼, 부팅 항목과 BootOrder", u: "https://github.com/rhboot/efibootmgr/blob/18/src/efibootmgr.8.in" }
---

서버에 3TiB짜리 디스크를 새로 달았습니다. `fdisk`로 파티션을 만들려고 하니 낯선 경고가 뜹니다. 그대로 진행해도 파티션 크기는 2TiB 근처에서 더 늘어나지 않습니다.

## 3TiB 이미지 파일로 경고를 재현합니다

디스크 앞부분의 파티션 테이블은 각 파티션의 시작 위치와 크기를 기록한 표입니다. MBR(Master Boot Record)과 그 뒤에 나온 GPT(GUID Partition Table)를 널리 씁니다.

리눅스 PC의 터미널에서 빈 작업 폴더를 만들고 3TiB짜리 이미지를 준비합니다. `truncate`로 크기만 지정하면 디스크 공간은 거의 쓰지 않습니다. 관리자 권한은 필요 없습니다.

```bash
work=$(mktemp -d /tmp/gpt-demo.XXXXXXXX) && cd "$work" &&
export LC_ALL=C &&
truncate -s 3T disk.img
```

`3T`는 1,024를 네 번 곱한 값의 세 배인 3,298,534,883,328바이트입니다.

같은 폴더에서 util-linux의 `fdisk`로 이미지를 엽니다. 파티션 테이블이 없으면 `fdisk`는 먼저 메모리에 MBR을 만듭니다. `q`로 저장하지 않고 종료합니다.

[util-linux 2.42.4 소스](https://github.com/util-linux/util-linux/blob/v2.42.4/libfdisk/src/dos.c)의 경고 문구에 이 이미지의 크기를 넣었습니다. 한 줄로 나오는 경고를 나눠 적었습니다.

```console
$ printf 'q\n' | fdisk disk.img
...
Device does not contain a recognized partition table.
The size of this disk is 3 TiB (3298534883328 bytes). DOS partition
table format cannot be used on drives for volumes larger than
2199023255040 bytes for 512-byte sectors. Use GUID partition table
format (GPT).
...
```

경고에 나온 `DOS partition table`은 MBR의 다른 이름입니다. **2,199,023,255,040바이트**보다 큰 디스크에는 MBR을 쓸 수 없으니 GPT를 쓰라는 경고입니다.

## MBR은 섹터 수를 4바이트에 적습니다

디스크는 일정한 크기의 섹터 단위로 읽고 씁니다. 여기서는 한 섹터가 512바이트입니다. 각 섹터에 0부터 차례로 매긴 번호를 LBA(Logical Block Address)라고 합니다.

MBR은 디스크의 0번 섹터에 있습니다. 첫 440바이트에는 부팅 코드가 들어갑니다. 앞에서 446바이트를 건너뛰면 16바이트짜리 파티션 항목 네 개가 이어집니다.

```bits
title: MBR 파티션 항목 하나(16바이트)
rows:
  - cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
    groups:
      - { n: 8, t: "부팅 표시, 종류, 옛 주소" }
      - { n: 4, t: 시작 LBA, tone: blue }
      - { n: 4, t: 섹터 수, tone: orange }
```

시작 LBA와 섹터 수는 각각 4바이트(32비트)입니다. 32비트로 표현할 수 있는 가장 큰 수는 2³²−1, 즉 4,294,967,295입니다. 여기에 섹터 크기인 512바이트를 곱하면 경고에 나온 2,199,023,255,040바이트가 됩니다. 2TiB(2⁴¹바이트)보다 512바이트 작은 값으로, 약 2.2TB입니다.

`fdisk`로 MBR 파티션을 만들면 마지막 섹터 번호도 4,294,967,294를 넘을 수 없습니다. 3TiB 디스크라면 뒤쪽 약 1TiB를 쓸 수 없습니다.

`parted`로 나눌 때는 파티션이 2TiB 안쪽에서 시작하면 끝은 2TiB를 넘어도 됩니다. 그래도 파티션 하나는 2TiB를 넘을 수 없어 더 큰 디스크에는 GPT를 씁니다.

## GPT는 디스크 앞뒤에 파티션 테이블을 하나씩 둡니다

GPT는 파티션의 시작 LBA와 끝 LBA를 각각 8바이트(64비트)로 기록합니다.

GPT 헤더에는 파티션 항목의 위치가 적혀 있습니다. 손상 여부를 확인하는 검사 값(CRC32)도 들어 있습니다. 디스크 끝에는 헤더와 파티션 항목의 사본을 둡니다. 앞쪽 테이블이 손상되면 이 사본으로 복구할 수 있습니다.

```layers
title: util-linux fdisk가 만드는 GPT (512바이트 섹터)
layers:
  - t: 0번 섹터, 보호용 MBR
    d: 디스크 전체를 종류 0xEE 파티션 하나로 적습니다
  - t: 1번 섹터, GPT 헤더
    d: "`EFI PART`로 시작합니다"
    tone: blue
  - t: 2~33번 섹터, 파티션 항목
    d: 128바이트짜리 항목 128개
    tone: blue
  - t: 파티션
    d: 첫 파티션은 기본으로 2048번 섹터부터
    tone: green
  - t: 끝의 33개 섹터, 백업
    d: 파티션 항목 32개 섹터와 마지막 섹터의 헤더
    tone: orange
```

0번 섹터의 보호용 MBR에는 디스크 전체를 차지하는 파티션 하나만 기록합니다. 종류 번호 `0xEE`는 GPT 디스크라는 뜻입니다. 디스크가 2TiB보다 크면 섹터 수는 4바이트로 표시할 수 있는 최댓값을 씁니다. 덕분에 MBR만 읽는 도구도 이미 파티션이 있는 디스크로 인식합니다.

## 같은 이미지에 GPT를 만들어 봅니다

같은 폴더에서 `fdisk`를 실행합니다. `--noauto-pt` 옵션을 주면 MBR을 자동으로 만들지 않습니다. `g`는 새 GPT를 만들고 `w`는 그 내용을 이미지에 저장합니다. 아래는 util-linux 소스의 메시지 형식에 맞춘 출력 예시입니다.

```console
$ printf 'g\nw\n' | fdisk --noauto-pt disk.img
...
Created a new GPT disklabel (GUID: ...).
...
The partition table has been altered.
...
```

같은 폴더에서 `fdisk -l`로 이미지를 다시 읽습니다. util-linux 시험 코드의 GPT 출력 예시에서 크기만 이 이미지에 맞췄습니다.

```console
$ fdisk -l disk.img
Disk disk.img: 3 TiB, 3298534883328 bytes, 6442450944 sectors
Units: sectors of 1 * 512 = 512 bytes
Sector size (logical/physical): 512 bytes / 512 bytes
...
Disklabel type: gpt
Disk identifier: ...
```

`Disklabel type`이 `gpt`로 바뀌었고 경고도 사라졌습니다. 마지막 섹터 번호인 6,442,450,943은 32비트로 표현할 수 없지만 GPT의 64비트 칸에는 들어갑니다.

## UEFI는 파일을, BIOS는 첫 섹터의 코드를 실행합니다

전원을 켜면 메인보드에 저장된 펌웨어가 가장 먼저 실행됩니다. 펌웨어는 운영체제 커널을 불러올 부트 로더를 찾습니다. BIOS와 UEFI는 이 프로그램을 찾는 방식이 다릅니다.

```compare
title: 펌웨어가 부트 로더를 찾는 방법
panels:
  - t: BIOS
    tone: gray
    steps:
      - 0번 섹터 읽기 | 부팅 코드 440바이트를 실행합니다
      - 다음 단계 | 이 코드가 부트 로더의 나머지를 읽습니다
  - t: UEFI
    tone: blue
    steps:
      - 부팅 항목 | BootOrder 순서대로 항목을 고릅니다
      - EFI 시스템 파티션 | FAT 파일 시스템을 직접 엽니다
      - .efi 파일 | 항목에 적힌 경로의 파일을 실행합니다
```

EFI 시스템 파티션(ESP)은 FAT 파일 시스템을 씁니다. GPT에서 이 파티션의 종류는 `EFI System`입니다. Windows에서는 ESP를 [FAT32로 포맷해야 합니다](https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/configure-uefigpt-based-hard-drive-partitions).

펌웨어의 부팅 항목에는 ESP와 부트 로더 파일 경로가 기록돼 있습니다. USB 메모리 같은 이동식 장치의 부팅 항목이 없으면 x86-64 펌웨어는 `\EFI\BOOT\BOOTX64.EFI`를 찾습니다.

## 서버가 어느 방식으로 부팅했는지 확인합니다

서버에서 `lsblk`로 부팅 디스크의 파티션 종류를 확인합니다. 예시에서는 lsblk(8)의 열 이름과 util-linux의 GPT 파티션 종류 이름을 썼습니다.

```console
$ lsblk -o NAME,PTTYPE,PARTTYPENAME,FSTYPE,MOUNTPOINT /dev/sda
NAME   PTTYPE PARTTYPENAME     FSTYPE MOUNTPOINT
sda    gpt
├─sda1 gpt    EFI System       vfat   /boot/efi
└─sda2 gpt    Linux filesystem ext4   /
```

`PTTYPE`은 `gpt`입니다. `EFI System`으로 표시된 `sda1`이 ESP입니다. 리눅스에서는 FAT 파일 시스템을 `vfat`이라고 부릅니다.

같은 서버에서 `efibootmgr`로 펌웨어의 부팅 항목을 읽습니다. 출력은 [efibootmgr 매뉴얼](https://github.com/rhboot/efibootmgr/blob/18/src/efibootmgr.8.in)의 예와 [efivar 소스](https://github.com/rhboot/efivar/blob/39/src/dp-media.c)의 경로 표시 형식을 따랐습니다. 도구 버전에 따라 경로가 `File(...)` 안에 나오기도 합니다.

```console
$ sudo efibootmgr
BootCurrent: 0004
...
BootOrder: 0004,0000,0001,0002,0003
...
Boot0004* Linux	HD(1,GPT,...)/\EFI\...\shimx64.efi
```

`BootOrder`는 부팅 순서이고 `BootCurrent`는 이번에 쓴 항목 번호입니다. 여기서는 `Boot0004` 줄을 봅니다. 이 항목은 GPT 디스크의 1번 파티션에 있는 `.efi` 파일을 가리킵니다. `shimx64.efi`는 Secure Boot를 켠 PC에서 GRUB보다 먼저 실행되는 부트 로더입니다.

BIOS로 부팅한 서버에서 같은 명령을 실행하면 `EFI variables are not supported on this system.` 오류가 뜹니다.

실습을 마쳤으면 이미지를 만든 터미널에서 작업 폴더를 지웁니다.

```bash
cd / && rm -r "$work"
```
