---
title: "데이터 디스크에 ext4와 XFS 중 뭘 쓸까"
description: "다음 달에 디스크 일부를 다른 서비스에 돌려줘야 한다면, 포맷하기 전에 무엇부터 확인할지 짚어 봅니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "RHEL 10에서 나중에 파일 시스템을 줄여야 한다면 마운트를 해제할 시간을 확보하고 ext4를 고릅니다."
  - "RHEL 10은 XFS 축소를 지원하지 않으므로 돌려줄 공간을 처음부터 별도 볼륨에 두는 방법도 있습니다."
  - "줄일 일이 없고 파일 수를 예측하기 어렵다면 빈 공간과 설정한 한도 안에서 inode를 늘릴 수 있는 XFS가 편합니다."
tags: [ext4, XFS, 파일 시스템, LVM, inode, RHEL]
needs: [disk-filesystem]
next: [ext4-journal]
sources:
  - { t: "RHEL 10 파일 시스템 관리, XFS와 ext4 비교", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-comparison_of_xfs_and_ext4" }
  - { t: "RHEL 10 파일 시스템 관리, ext4와 XFS의 작업별 도구", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-comparison_of_tools_used_with_ext4_and_xfs" }
  - { t: "e2fsprogs 매뉴얼, resize2fs(8)", u: "https://man7.org/linux/man-pages/man8/resize2fs.8.html" }
  - { t: "xfsprogs 매뉴얼, xfs_growfs(8)", u: "https://man7.org/linux/man-pages/man8/xfs_growfs.8.html" }
  - { t: "e2fsprogs 매뉴얼, mke2fs(8)의 inode 할당 비율", u: "https://man7.org/linux/man-pages/man8/mke2fs.8.html" }
---

“사진 원본을 이번 달까지만 보관하려고 합니다. 다음 달에 원본을 지우면 그만큼 디스크 공간을 다른 서비스에 돌려줄 수 있을까요?”

새 서버에 사진을 저장할 공간을 마련하는 중입니다. 기존 서버와 똑같이 포맷해도 될지 먼저 확인해 봅니다.

## 기존 서버는 사진을 어디에 저장할까

두 서버 모두 [Red Hat Enterprise Linux(RHEL) 10.3](https://access.redhat.com/kb/red-hat-enterprise-linux-release-dates)을 씁니다. 디스크 공간은 LVM이라는 도구로 나눠 씁니다. LVM에서 한데 모은 공간을 볼륨 그룹이라고 합니다. 여기서 서비스마다 필요한 만큼 미리 떼어 둔 공간이 [논리 볼륨](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-creating_a_linear_thick_logical_volume)입니다.

기존 서버에서 아래 명령을 실행합니다. `/data` 자리에는 사진 폴더 경로를 넣습니다. 출력 예시는 [GNU df 소스](https://github.com/coreutils/coreutils/blob/v9.13/src/df.c#L177-L210)에 나온 형식을 따릅니다.

```console
$ LC_ALL=C df --output=source,fstype,target /data
Filesystem          Type Mounted on
/dev/mapper/vg-data xfs  /data
```

`Type`을 보니 RHEL 10의 기본 파일 시스템인 XFS를 씁니다. `vg` 그룹의 `data` 볼륨에 XFS를 만들고 `/data` 폴더에 연결한 예입니다. 파일 시스템을 폴더에 연결하는 일을 [마운트](/posts/disk-filesystem/)라고 합니다.

원본을 지워서 빈자리가 생기면 거기에 새 사진을 쓸 수 있습니다. 그런데 그 자리는 여전히 `data` 볼륨 안에 있습니다. 다른 서비스가 그 공간을 쓰려면 **사진 쪽 볼륨을 줄여서 공간을 볼륨 그룹에 돌려줘야 합니다.**

## 볼륨 끝에 사진이 남아 있으면 어떻게 될까

볼륨 끝을 그대로 잘라 내면 거기 있던 사진을 잃습니다. 먼저 파일 시스템이 쓰는 범위를 줄여야 합니다.

XFS 확장 도구인 `xfs_growfs`의 매뉴얼에는 마지막 구역의 일부를 줄이는 설명도 있습니다. 하지만 [RHEL 10은 XFS 축소를 지원하지 않습니다](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-comparison_of_xfs_and_ext4). 볼륨 전체에 XFS를 만들었다면 남길 사진을 옮겨 담을 작은 볼륨이 따로 필요합니다.

새 서버에서 ext4를 고르면 마운트를 해제한 뒤 같은 볼륨 안에서 파일 시스템을 줄일 수 있습니다. 그림에서 A부터 D는 남길 사진 데이터이고 점은 빈자리입니다. 여덟 칸 중 네 칸이 비었지만 돌려줄 오른쪽 두 칸에 D가 걸려 있습니다.

```bits
title: RHEL 10에서 마운트를 해제한 ext4를 줄이는 예
desc: 각 칸의 크기는 같습니다. 파일 시스템 관리 정보는 생략했습니다.
rows:
  - label: 원본을 지운 뒤
    cells: [A, "·", B, "·", C, "·", "·", D]
    groups:
      - { n: 6, t: 남길 구간 }
      - { n: 2, t: D가 있음, tone: orange }
  - label: ext4를 줄이면서 D를 앞쪽 빈자리로 옮긴 뒤
    cells: [A, D, B, "·", C, "·", "·", "·"]
    groups:
      - { n: 6, t: 줄어든 ext4, tone: blue }
      - { n: 2, t: 볼륨 안 }
  - label: 논리 볼륨까지 줄인 뒤
    cells: [A, D, B, "·", C, "·", "·", "·"]
    groups:
      - { n: 6, t: 사진 서비스의 볼륨, tone: blue }
      - { n: 2, t: 반환, tone: green }
```

`resize2fs`는 ext4의 크기를 바꾸는 도구입니다. 크기를 줄일 때는 그림의 D처럼 뒤쪽에 남은 데이터를 [앞쪽으로 옮기고 위치 정보도 고칩니다](https://github.com/tytso/e2fsprogs/blob/v1.47.4/resize/resize2fs.c#L15-L34).

마운트를 해제한 뒤 파일 시스템 크기를 줄이는 작업을 오프라인 축소라고 합니다. 그동안에는 사진을 읽거나 새로 올릴 수 없습니다. 남길 사진과 파일 시스템 관리 정보가 줄인 뒤의 공간에 다 들어가야 축소도 가능합니다.

> [!WARNING]
> [논리 볼륨을 줄이기 전](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-shrinking_logical_volumes)에 데이터를 백업합니다. 볼륨부터 줄이면 끝에 있던 데이터를 잃을 수 있습니다. 파일 시스템을 먼저 줄이고, 그 크기보다 볼륨이 작아지지 않게 합니다.
>
> [lvreduce(8)](https://man7.org/linux/man-pages/man8/lvreduce.8.html)의 `--resizefs`를 붙이면 이 순서를 LVM이 지킵니다. 새 서버에서 `vg` 그룹의 `data` 볼륨에 ext4를 만들었다면 `sudo lvreduce --resizefs -L 40G vg/data`가 `resize2fs`로 파일 시스템을 먼저 줄인 뒤 볼륨을 40GiB로 줄입니다. 이때 필요하면 마운트를 해제하고 `fsck`도 실행합니다.

## 키울 때는 볼륨이 먼저입니다

사진이 예상보다 많이 들어와서 공간을 더 받는다면 순서가 반대입니다. 논리 볼륨을 먼저 키워야 그 안의 파일 시스템이 새 공간까지 쓸 수 있습니다. 이때는 ext4와 XFS 모두 사진을 계속 받으면서 확장할 수 있습니다.

| RHEL 10에서 할 일 | ext4 | XFS |
| --- | --- | --- |
| 논리 볼륨을 키운 뒤 확장 | `resize2fs`로 마운트 중에도 가능 | `xfs_growfs`로 마운트한 상태에서만 가능 |
| 파일 시스템 축소 | 마운트 해제 후 `resize2fs` | 지원하지 않음 |
| 마운트 해제 후 구조 검사와 수리 | `e2fsck` | `xfs_repair` |

표에서 XFS 검사 도구는 `xfs_repair`입니다. 부팅 기록에 `fsck.xfs`가 성공했다고 나와도 XFS 검사를 마쳤다는 뜻은 아닙니다. [기본 설정에서 `fsck.xfs`](https://man7.org/linux/man-pages/man8/fsck.xfs.8.html)는 검사 없이 성공을 알리고 끝납니다.

## 작은 파일이 많으면 inode도 따져 봅니다

사진 한 장마다 미리 보기 파일을 두 개씩 만든다고 해 봅니다. 미리 보기는 원본보다 훨씬 작아도 파일 정보를 기록하는 [inode](/posts/disk-filesystem/)는 하나씩 씁니다. 원본까지 합치면 사진 한 장에 inode가 세 개 필요합니다.

ext4는 포맷할 때 몇 바이트마다 inode를 하나씩 둘지 정합니다. 나중에 이 비율을 바꿀 수는 없습니다. 파일 시스템을 키우면 그 비율에 맞춰 inode도 늘어납니다.

이번에는 사진을 ext4에 저장하는 서버에서 아래 명령을 실행합니다. `/data` 자리에는 사진 폴더 경로를 넣습니다. 출력 예시는 [GNU df 소스](https://github.com/coreutils/coreutils/blob/v9.13/src/df.c#L177-L210)에 나온 형식을 따릅니다.

```console
$ LC_ALL=C df --output=fstype,iavail,target /data
Type IFree Mounted on
ext4     0 /data
```

`IFree`는 빈 inode 수입니다. 이 값이 0이면 사진을 담을 공간이 남아도 새 파일을 만들 수 없습니다. 그래서 ext4로 포맷하기 전에는 원본과 미리 보기를 함께 보관할 때 파일이 최대 몇 개까지 쌓일지 따져 봅니다.

XFS는 필요할 때 빈 공간에서 inode를 더 할당합니다. 다만 inode에 쓸 수 있는 공간에도 한도가 있습니다. XFS는 그 한도를 파일 시스템 전체 크기의 일정 비율로 정합니다.

## 다음 달에 돌려줄 공간은 따로 둡니다

원본은 다음 달에 지우고 미리 보기만 계속 쓴다면 처음부터 둘을 다른 볼륨에 저장할 수 있습니다. 원본 볼륨에 더 보관할 파일이 없는지 확인한 뒤 그 볼륨만 통째로 반납합니다. 미리 보기 쪽은 마운트를 해제할 일도, 파일 시스템을 줄일 일도 없습니다.

이렇게 나누면 파일 수를 예측하기 어려운 미리 보기 볼륨에는 XFS가 편합니다. 원본과 미리 보기를 한 볼륨에 두고 나중에 그 자리에서 줄여야 한다면 ext4를 고릅니다. 이때는 다음 달에 사진 서비스가 잠시 멈춰도 되는 시간까지 정해 둡니다.
