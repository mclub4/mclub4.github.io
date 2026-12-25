---
title: "새 디스크는 보이는데 파일은 어디에 쓸까"
description: "디스크와 파티션을 구별하고, ext4에 여섯 바이트짜리 파일을 하나 넣으면 무엇이 달라지는지 확인합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "디스크가 장치 목록에 보여도 그 안에 파일을 저장할 경로가 생긴 건 아닙니다."
  - "빈 디스크에는 ext4 같은 파일 시스템을 바로 만들 수도 있고, 파티션을 나눠 그 안에 만들 수도 있습니다."
  - "이미 ext4가 있다면 그 파일 시스템을 연결한 폴더에서 디스크 안의 파일을 찾습니다."
tags: [디스크, 파티션, 파일 시스템, ext4, inode, mke2fs]
needs: [directories]
next: [mount-path, gpt-mbr-uefi, lvm-layers]
sources:
  - { t: "AWS, 리눅스에서 새 디스크와 파티션을 확인하고 마운트하는 예", u: "https://docs.aws.amazon.com/ebs/latest/userguide/ebs-using-volumes.html" }
  - { t: "리눅스 커널 문서, ext4의 블록과 슈퍼블록, inode와 디렉터리", u: "https://docs.kernel.org/filesystems/ext4/index.html" }
  - { t: "e2fsprogs 매뉴얼, mke2fs(8)", u: "https://man7.org/linux/man-pages/man8/mke2fs.8.html" }
  - { t: "e2fsprogs 매뉴얼, dumpe2fs(8)", u: "https://man7.org/linux/man-pages/man8/dumpe2fs.8.html" }
  - { t: "e2fsprogs 매뉴얼, debugfs(8)", u: "https://man7.org/linux/man-pages/man8/debugfs.8.html" }
---

서버에 디스크를 하나 더 꽂았습니다. 디스크 목록에 이름도 뜨고 용량도 맞습니다. 그런데 `note.txt`를 그 디스크에 복사하려고 보니 어디에 넣어야 할지 알 수 없습니다.

서버에서 `lsblk`로 장치 목록을 열어 맨 오른쪽 칸을 봅니다.

```console
$ lsblk -o NAME,TYPE,FSTYPE,MOUNTPOINT
NAME TYPE FSTYPE MOUNTPOINT
...
sdb  disk ext4
...
```

`sdb` 줄의 `FSTYPE` 칸에 파일 시스템 종류가 나옵니다. 이 디스크에는 파일과 폴더를 관리하는 **ext4 파일 시스템**이 이미 있습니다. 그런데 연결한 폴더를 보여 주는 `MOUNTPOINT`는 비어 있습니다.

[파일 시스템을 폴더에 연결하는 일](/posts/directories/)을 마운트라고 합니다. 이 디스크의 ext4를 `/data`에 마운트하면 그 안에 있는 `note.txt`의 경로는 `/data/note.txt`가 됩니다.

> [!WARNING]
> 파일 시스템을 새로 만드는 일을 포맷이라고 합니다. `MOUNTPOINT`가 비어 있어도 디스크에 파일이 남아 있을 수 있습니다. 빈칸만 보고 포맷하면 그 파일을 잃을 수 있습니다.

## 파티션은 꼭 나눠야 할까

새 디스크가 비어 있다면 디스크 전체에 바로 ext4를 만들 수 있습니다.

리눅스는 디스크를 **블록 장치**로 다룹니다. 블록 장치는 위치를 지정해 일정한 크기 단위로 데이터를 읽고 쓰는 장치입니다.

디스크 하나에 파일 시스템을 두 개 만들고 싶다면 공간을 둘로 나눌 수 있습니다. 이렇게 나눈 구간 하나가 파티션입니다. 리눅스는 파티션도 블록 장치로 다루므로 각 파티션에 따로 파일 시스템을 만들 수 있습니다.

```compare
title: 빈 데이터 디스크에 ext4를 만드는 두 가지 예
panels:
  - t: 파티션을 나눌 때
    tone: blue
    steps:
      - 디스크 | `sdb`
      - 첫 번째 파티션 | `sdb1`
      - ext4 | 첫 번째 파티션 안에 만듭니다
  - t: 통째로 쓸 때
    tone: blue
    steps:
      - 디스크 | `sdb`
      - ext4 | 디스크에 바로 만듭니다
```

첫 번째 파티션에 ext4를 만들었다면 `lsblk` 출력에서 `sdb1` 줄을 봅니다. `FSTYPE` 칸에 `ext4`가 나옵니다. 이때 `TYPE`은 파티션을 뜻하는 `part`입니다. 앞에서 본 출력은 `disk`와 `ext4`가 한 줄에 있으니 디스크를 통째로 쓴 경우입니다.

## 빈 공간에 ext4를 만들면 무엇이 생길까

실습에서는 일반 파일 하나를 디스크 대신 씁니다. 이 파일을 디스크 이미지라고 합니다. 리눅스 PC에 `e2fsprogs` 패키지가 있으면 관리자 권한 없이 따라 할 수 있습니다. Debian처럼 일반 사용자의 명령 검색 경로(`PATH`)에 `/usr/sbin`이 없는 환경도 있습니다. 이때는 `/usr/sbin/mke2fs`처럼 명령의 전체 경로를 입력합니다.

PC 터미널에서 빈 작업 폴더를 만들고 `truncate`로 이미지 크기를 64MiB로 잡습니다. 출력은 영어로 맞춥니다.

```bash
work=$(mktemp -d /tmp/disk-fs.XXXXXXXX) && cd "$work" &&
export LC_ALL=C &&
truncate -s 64M disk.img
```

슈퍼블록(superblock)은 파일 시스템 전체의 정보를 담는 곳입니다. 같은 터미널에서 `dumpe2fs -h`로 이미지의 슈퍼블록을 읽어 봅니다. 이 글의 출력은 e2fsprogs 1.47.0이 든 리눅스 PC에서 직접 실행한 결과입니다. 다른 판에서는 첫 줄의 판 번호와 날짜가 다르고, 빈 블록과 inode 수는 배포판의 `/etc/mke2fs.conf` 기본값에 따라 달라질 수 있습니다.

```console
$ dumpe2fs -h disk.img
dumpe2fs 1.47.0 (5-Feb-2023)
dumpe2fs: Bad magic number in super-block while trying to open disk.img
Couldn't find valid filesystem superblock.
```

마지막 줄에 슈퍼블록을 찾지 못했다고 나옵니다. 아직은 크기만 정해 둔 파일입니다.

ext4가 공간을 나눠 주는 단위를 블록이라고 합니다. `-b 4096`으로 블록 하나의 크기를 4,096바이트로 정합니다. `-q`는 진행 메시지를 생략하는 옵션입니다. 같은 작업 폴더에서 `mke2fs`로 ext4를 만들고 슈퍼블록을 다시 읽습니다.

```console
$ mke2fs -q -t ext4 -b 4096 disk.img
$ dumpe2fs -h disk.img
...
Free blocks:              14319
Free inodes:              16373
First block:              0
Block size:               4096
...
```

이번에는 지정한 크기가 `Block size`에 나옵니다. 빈 블록(`Free blocks`)은 14,319개이고 빈 inode(`Free inodes`)는 16,373개입니다.

inode(아이노드)는 파일 하나의 정보를 기록하는 자리입니다. 파일 크기와 권한, 파일 내용을 찾는 데 필요한 위치 정보가 여기에 들어갑니다. 처음에 빈 블록과 inode가 몇 개씩 있는지는 포맷할 때의 설정에 따라 달라집니다.

## 여섯 바이트를 쓰면 두 숫자가 어떻게 바뀔까

`debugfs`로는 마운트하지 않고도 이미지 속 ext4를 열 수 있습니다. `-w`로 쓰기를 허용하고 `-R` 뒤에 실행할 명령을 적습니다.

같은 작업 폴더에서 `hello` 다섯 글자에 줄바꿈 하나를 붙여 저장합니다. 이 파일을 이미지 안으로 복사하고 빈자리가 얼마나 남았는지 다시 봅니다.

```console
$ printf 'hello\n' > note.txt
$ debugfs -w -R 'write note.txt /note.txt' disk.img
debugfs 1.47.0 (5-Feb-2023)
Allocated inode: 12
$ dumpe2fs -h disk.img
...
Free blocks:              14318
Free inodes:              16372
...
```

`write` 뒤의 `note.txt`는 작업 폴더에 있는 원본입니다. `/note.txt`는 이미지 안의 맨 위 폴더에 생긴 복사본입니다. 복사본이 12번 inode를 받으면서 빈 inode가 하나 줄었습니다.

**빈 블록도 하나 줄었습니다.** 이 이미지에서는 여섯 바이트를 담는 데 블록 하나를 썼습니다. 이렇게 파일 내용을 담는 블록이 데이터 블록입니다.

파일 이름은 어디에 적어 둘까요? ext4는 폴더에 파일 이름과 inode 번호를 짝지어 둡니다. 이미지의 맨 위 폴더에서 `note.txt`를 찾으면 12번 inode가 가리키는 데이터 블록까지 따라갈 수 있습니다.

같은 작업 폴더에서 이미지 안의 `/note.txt`가 쓰는 블록 번호를 확인합니다.

```console
$ debugfs -R 'blocks /note.txt' disk.img
debugfs 1.47.0 (5-Feb-2023)
2065
```

```flow
title: 이 이미지에서 /note.txt를 읽는 순서
steps:
  - t: 맨 위 폴더
    d: "`note.txt` → 12번 inode"
  - t: 12번 inode
    d: 6바이트, 2065번 블록
    tone: blue
  - t: 2065번 블록
    d: "`hello`와 줄바꿈"
    tone: green
```

이 이미지를 `/data`에 마운트했다면 복사본의 경로는 `/data/note.txt`입니다. 지금은 마운트하지 않았으니 같은 터미널에서 `debugfs`로 이미지 안의 `/note.txt`를 읽어 봅니다.

```console
$ debugfs -R 'cat /note.txt' disk.img
debugfs 1.47.0 (5-Feb-2023)
hello
```

## 이미지를 폴더에 연결해 봅니다

관리자 권한을 쓸 수 있는 PC라면 같은 작업 폴더에서 이미지를 실제로 마운트해 봅니다. `-o loop`는 일반 파일을 블록 장치처럼 연결하는 옵션입니다. 이 절의 출력은 직접 실행한 것이 아니라 앞에서 만든 이미지의 내용대로 적은 예시입니다. `lost+found`는 `mke2fs`가 만들어 둔 폴더입니다.

```console
$ mkdir mnt
$ sudo mount -o loop disk.img mnt
$ ls mnt
lost+found  note.txt
$ cat mnt/note.txt
hello
$ sudo umount mnt
```

마운트한 동안에는 `mnt/note.txt`라는 평범한 경로로 이미지 속 파일을 읽었습니다. 실제 디스크도 같습니다. `lsblk -f`로 대상 장치와 파일 시스템을 먼저 확인한 뒤 빈 폴더에 마운트합니다. 재부팅한 뒤에도 연결하는 방법은 [마운트 글](/posts/mount-path/)에 있습니다.

실습이 끝나면 같은 터미널에서 정리합니다. `rmdir`은 아직 마운트된 폴더를 지우지 못하고 멈추므로 이미지 속 파일을 지울 일이 없습니다. 마운트 실습을 건너뛰었다면 첫 줄은 빼고 실행합니다.

```bash
rmdir mnt &&
  rm disk.img note.txt && cd / && rmdir "$work"
```
