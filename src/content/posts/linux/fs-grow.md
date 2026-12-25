---
title: "디스크를 두 배로 늘렸는데 df는 왜 그대로일까"
description: "파티션은 16G인데 df에는 7.7G만 보입니다. 일반 파티션과 LVM에서 새 공간이 어디까지 늘었는지 확인합니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`df`의 `Size`는 해당 경로가 속한 파일 시스템의 크기라서 디스크만 키우면 그대로입니다."
  - "`lsblk`로 디스크와 파티션 크기를 보고, LVM을 쓴다면 `pvs`, `vgs`, `lvs`로 새 공간이 해당 논리 볼륨까지 왔는지 확인합니다."
  - "장치를 키운 뒤 ext4를 확장할 때는 `resize2fs`에 장치 경로를, 마운트한 XFS를 확장할 때는 `xfs_growfs`에 마운트 지점을 줍니다."
tags: [디스크 확장, df, lsblk, LVM, resize2fs, xfs_growfs]
needs: [mount-path, disk-filesystem, lvm-layers]
next: [fs-choice]
sources:
  - { t: "AWS re:Post, 가상 디스크와 ext4 확장 전후의 출력", u: "https://repost.aws/knowledge-center/extend-linux-file-system" }
  - { t: "RHEL 10 논리 볼륨 관리, 선형 논리 볼륨 확장", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-extending_a_linear_logical_volume" }
  - { t: "RHEL 10 파일 시스템 관리, ext4 크기 변경", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-resizing_an_ext4_file_system" }
  - { t: "RHEL 10 파일 시스템 관리, 마운트한 XFS 확장", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-increasing_the_size_of_an_xfs_file_system_with_xfsgrowfs" }
  - { t: "e2fsprogs 1.47.4 소스, resize2fs가 새 블록 수를 정하는 과정", u: "https://github.com/tytso/e2fsprogs/blob/v1.47.4/resize/main.c#L502-L530" }
---

사진을 올리려는데 서버에 빈 공간이 없다는 메시지가 뜹니다. 관리 화면에서 가상 디스크를 8GiB에서 16GiB로 늘리고, 서버에서 파티션도 디스크 끝까지 늘렸습니다. 그런데 서버에서 사진 폴더 경로를 지정해 `df`를 실행해 보니 전체 용량은 여전히 7.7G이고 사용률도 100%입니다.

## 파티션도 16G인데 왜 7.7G만 보일까

디스크를 나눈 구역 하나를 파티션이라고 합니다. 여기서는 파티션 하나에 ext4라는 파일 시스템을 만들고 사진 폴더 `/data`에 [마운트했습니다](/posts/mount-path/).

가상 서버에서 실행합니다. 출력은 [AWS 문서](https://repost.aws/knowledge-center/extend-linux-file-system)의 수치를 [df](https://man7.org/linux/man-pages/man1/df.1.html)와 [lsblk](https://man7.org/linux/man-pages/man8/lsblk.8.html)의 형식에 맞추고 장치 이름과 경로를 바꾼 예시입니다.

```console
$ LC_ALL=C df -hT /data
Filesystem     Type  Size  Used Avail Use% Mounted on
/dev/vdb1      ext4  7.7G  7.7G     0 100% /data
$ lsblk -o NAME,TYPE,SIZE,MOUNTPOINT
NAME   TYPE SIZE MOUNTPOINT
...
vdb    disk  16G
└─vdb1 part  16G /data
```

`df`의 장치 `/dev/vdb1`을 `lsblk`에서 찾으면 파티션(`vdb1`)도 그 위의 디스크(`vdb`)도 16G입니다. **`df`의 `Size`에 나온 7.7G는 파티션 안에 있는 ext4의 크기입니다.**

ext4는 공간을 일정한 크기의 블록으로 나눕니다. 파티션 끝을 뒤로 옮겨도 ext4에 기록된 블록 수는 그대로입니다. 그래서 뒤에 생긴 공간에는 아직 사진을 쓸 수 없습니다.

두 명령에서 `G`는 GiB를 뜻합니다. 파티션이 8GiB였을 때도 `df`에는 7.7G로 표시됐습니다. 기본 설정에서 ext4는 [파일 시스템 관리에 쓰는 공간을 빼고](https://github.com/torvalds/linux/blob/v6.12/fs/ext4/super.c#L6805-L6810) 크기를 계산하기 때문입니다.

## 새 공간은 어디까지 왔을까

먼저 가상 서버에서 `lsblk`의 `disk` 줄을 봅니다. 여전히 8G라면 관리 화면에서 늘린 디스크가 맞는지, 서버가 새 크기를 인식했는지 확인합니다. `disk`는 16G인데 `part`가 여전히 8G라면 새 공간은 아직 파티션 밖에 있습니다. 이때는 [`growpart`](https://github.com/canonical/cloud-utils/blob/0.34/man/growpart.1) 같은 도구로 파티션을 늘려 뒤쪽의 빈 공간까지 포함합니다. `lsblk`로 확인한 디스크와 파티션 번호를 띄어 적습니다. 먼저 `sudo growpart -N /dev/vdb 1`로 무엇이 바뀔지만 보고, 맞으면 `-N` 없이 `sudo growpart /dev/vdb 1`을 실행합니다. 다시 `lsblk`를 실행해 `part`가 16G인지 봅니다.

`part` 아래에 `lvm`이 보이면 LVM이 관리하는 공간의 크기도 확인합니다. LVM은 디스크 공간을 모아서 필요한 만큼 나눠 주는 도구입니다. LVM에 등록한 디스크나 파티션이 물리 볼륨(PV)이고, PV를 묶은 것이 볼륨 그룹(VG)입니다.

그룹에서 공간을 떼어 별도 장치처럼 쓰는 단위가 논리 볼륨(LV)입니다. 여기서는 한 PV에서 필요한 공간을 미리 떼어 놓는 선형 LV를 예로 듭니다.

```compare
title: 파티션에 ext4를 직접 만들 때와 선형 LV에 만들 때
panels:
  - t: 일반 파티션
    tone: blue
    steps:
      - "가상 디스크 | `lsblk`의 disk"
      - "파티션 | `lsblk`의 part"
      - "파일 시스템 | `df`의 Size"
    note: "ext4가 있는 장치는 `/dev/vdb1`입니다."
  - t: 파티션을 LVM에 등록
    tone: brown
    steps:
      - "가상 디스크 | `lsblk`의 disk"
      - "파티션 | `lsblk`의 part"
      - "물리 볼륨 | `sudo pvs`의 PSize"
      - "볼륨 그룹 | `sudo vgs`의 VSize와 VFree"
      - "선형 논리 볼륨 | `sudo lvs`의 LSize"
      - "파일 시스템 | `df`의 Size"
    note: "그룹이 vg이고 LV가 data라면 장치 경로는 `/dev/vg/data`입니다."
```

## 그룹에 남은 공간을 사진용 LV에 나눠 줍니다

이번에는 LVM을 쓰는 다른 서버에서 [세 명령의 출력](https://man7.org/linux/man-pages/man7/lvmreport.7.html)을 비교합니다. `sudo pvs`에서 파티션 이름 옆의 `VG`를 찾습니다. `sudo vgs`에서 같은 그룹을 고르고, `sudo lvs`에서 그 그룹의 사진용 LV를 찾습니다.

파티션은 두 배가 됐는데 `PSize`가 그대로라면 PV는 아직 예전 크기입니다. [`pvresize`](https://man7.org/linux/man-pages/man8/pvresize.8.html)로 그 파티션의 PV를 키운 뒤에는 같은 서버에서 `sudo pvs`와 `sudo vgs`를 다시 봅니다. 이미 그룹에 속한 PV라면 `PSize`와 함께 그룹의 전체 크기(`VSize`)도 늘어납니다.

같은 서버에서 `vg/data`를 앞에서 찾은 그룹 이름과 LV 이름으로 바꿔 실행합니다. [RHEL 10 문서](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-extending_a_linear_logical_volume)의 출력에서 이름만 예시로 바꿨습니다.

```console
$ sudo lvs -o lv_name,lv_size,vg_name,vg_size,vg_free vg/data
  LV   LSize VG VSize  VFree
  data 1.49g vg 30.75g 29.11g
```

소문자 `g`도 GiB입니다. `VFree`의 29.11g는 아직 어느 LV에도 주지 않은 공간입니다. 사진용 LV가 받은 공간은 `LSize`의 1.49g뿐입니다. 그래서 `df`에서 새 사진을 쓸 수 있는 공간(`Avail`)은 0일 수 있습니다.

그룹의 빈 공간을 LV에 더 할당하는 명령이 `lvextend`입니다. RHEL 문서에서는 `--resizefs`를 붙여 파일 시스템 확장도 함께 요청합니다. 늘린 LV를 다시 줄이려면 [오프라인 축소](/posts/fs-choice/)가 필요하므로, 먼저 데이터를 백업하고 `VFree`가 늘릴 양보다 큰지 봅니다. 같은 서버에서 5GiB를 더합니다.

```bash
sudo lvextend --size +5G --resizefs vg/data
```

LVM을 쓰는 서버에서 앞의 명령으로 LV 크기를 다시 확인합니다. RHEL 문서의 확장 후 출력에 맞춰 앞의 두 열만 남겼습니다.

```console
$ sudo lvs -o lv_name,lv_size,vg_name,vg_size,vg_free vg/data
  LV   LSize ...
  data 6.49g ...
```

`LSize`가 1.49g에서 6.49g로 늘었습니다. **이 두 줄만으로는 파일 시스템도 커졌는지 알 수 없습니다.** `df -hT /data`의 `Size`가 예전 값이라면 파일 시스템 확장이 남았습니다.

## 파일 길이와 ext4 블록 수를 따로 재 봅니다

파티션이나 LV 대신 임시 파일 안에 ext4를 만들어 봅니다. 이렇게 디스크처럼 쓰는 파일을 이미지라고 합니다. 이미지 안의 블록 수는 `tune2fs -l`로 읽습니다.

> [!WARNING]
> `mkfs.ext4`는 파일 시스템을 새로 만듭니다. 아래에서 만드는 빈 이미지에만 씁니다. 사진이 든 장치에 실행하면 기존 데이터를 잃을 수 있습니다.

시험 서버에는 ext4 관리 도구 모음인 `e2fsprogs`가 필요합니다. `/tmp`에 128MiB 이상 여유가 있는 [RHEL 10.3](https://access.redhat.com/kb/red-hat-enterprise-linux-release-dates) 서버에서 일반 계정으로 새 Bash를 엽니다. 빈 작업 폴더에 블록 크기 4,096바이트의 이미지를 만듭니다.

```bash
work=$(mktemp -d /tmp/fs-grow.XXXXXXXX) && cd "$work" &&
img=$(mktemp "$work/disk.XXXXXXXX") &&
export LC_ALL=C &&
truncate -s 64M "$img" &&
mkfs.ext4 -q -F -b 4096 "$img"
```

`stat -c %s`는 파일 길이를 바이트로 보여 줍니다. 같은 시험 서버의 작업 폴더에서 `truncate`로 파일 길이만 두 배로 늘려 봅니다. 예시의 값은 계산으로 구했고, 출력 형식은 [stat(1)](https://man7.org/linux/man-pages/man1/stat.1.html)과 [e2fsprogs 소스](https://github.com/tytso/e2fsprogs/blob/v1.47.4/lib/e2p/ls.c#L272-L273)를 따랐습니다.

```console
$ stat -c %s "$img"
67108864
$ tune2fs -l "$img" | grep '^Block count:'
Block count:              16384
$ truncate -s 128M "$img"
$ stat -c %s "$img"
134217728
$ tune2fs -l "$img" | grep '^Block count:'
Block count:              16384
```

처음 이미지 길이는 64 × 1,024 × 1,024 = 67,108,864바이트입니다. 4,096으로 나누면 16,384블록입니다. 파일 길이가 134,217,728바이트로 늘어도 ext4는 여전히 16,384블록만 셉니다.

시험 서버의 같은 셸에서 `e2fsck`로 마운트하지 않은 ext4를 검사합니다. 검사를 통과하면 `resize2fs`로 확장합니다. 크기를 따로 적지 않으면 이미지 끝까지 늘어납니다.

```bash
e2fsck -f "$img" &&
resize2fs "$img"
```

같은 셸에서 앞의 두 값을 다시 읽습니다. 출력은 앞과 같은 형식으로 계산한 예시입니다.

```console
$ stat -c %s "$img"
134217728
$ tune2fs -l "$img" | grep '^Block count:'
Block count:              32768
```

이번에는 파일 길이가 그대로입니다. ext4의 블록 수가 134,217,728 ÷ 4,096 = 32,768개로 늘었습니다. 시험이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.

## 사진 폴더에서 다시 확인합니다

처음의 사진 서버도 파티션은 커졌고 ext4의 블록 수는 그대로입니다.

실제 서버에서는 데이터를 백업하고 `lsblk`와 `df -hT /data`로 장치와 마운트 지점을 다시 확인합니다. 파티션이나 LV가 커졌고 파일 시스템 확장만 남았다면 `Type`을 보고 명령을 고릅니다.

| RHEL 10에서 확인한 종류 | 해당 서버에서 장치 크기까지 늘릴 때 |
| --- | --- |
| `ext4` | `resize2fs`에 ext4가 있는 파티션이나 LV의 장치 경로를 줍니다. 마운트 중에도 가능합니다. |
| `xfs` | XFS를 마운트한 상태에서 `xfs_growfs -d`에 `Mounted on`의 경로를 줍니다. |

사진 서버에서는 `sudo resize2fs /dev/vdb1`로 ext4를 키운 뒤 `df`로 다시 확인합니다. 출력은 [AWS 문서](https://repost.aws/knowledge-center/extend-linux-file-system)의 확장 후 수치를 처음과 같은 형식으로 옮긴 예시입니다.

```console
$ LC_ALL=C df -hT /data
Filesystem     Type  Size  Used Avail Use% Mounted on
/dev/vdb1      ext4   16G  7.7G  8.3G  48% /data
```

사용량(`Used`)은 7.7G 그대로입니다. 전체 크기(`Size`)는 16G가 됐습니다. 새 사진을 저장할 수 있는 공간(`Avail`)도 0에서 8.3G로 늘었습니다.

이 예시의 `Avail`은 `Size`에서 `Used`를 뺀 값(16 − 7.7 = 8.3)과 같습니다. 관리자용 [예약 블록](https://man7.org/linux/man-pages/man8/mke2fs.8.html)이 0일 때 나오는 숫자입니다. `mke2fs`의 기본값대로 전체 블록의 5%를 예약했다면 `Avail`은 약 0.8G 더 작습니다. 예약량은 `sudo tune2fs -l /dev/vdb1 | grep 'Reserved block count'`로 확인합니다.

