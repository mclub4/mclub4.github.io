---
title: "LVM으로 디스크 세 개를 어떻게 하나처럼 쓸까"
description: "루프 장치 세 개로 PV, VG, LV를 구성한 뒤 익스텐트 단위로 LV를 늘리고 스냅샷이 가득 차면 어떤 일이 생기는지 확인합니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "LVM은 물리 볼륨(PV)의 공간을 익스텐트 단위로 나눠 볼륨 그룹(VG)에 모읍니다. 익스텐트의 기본 크기는 4MiB입니다. 서로 다른 디스크의 익스텐트를 이어서 논리 볼륨(LV) 하나로 쓸 수 있습니다."
  - "디스크를 추가할 때는 pvcreate와 vgextend를 차례로 실행합니다. 이어서 lvextend -r로 LV와 파일 시스템을 함께 늘립니다."
  - "일반 스냅샷은 각 조각을 처음 덮어쓸 때 기존 내용을 복사하며(COW), 공간이 차면 무효가 됩니다. thin pool이 차면 쓰기 요청은 기본 설정에서 최대 60초 동안 대기합니다. 그 안에 확장하지 못하면 쓰기 오류로 파일 시스템이 손상될 수 있습니다."
tags: [LVM, 익스텐트, vgextend, lvextend, 스냅샷, thin pool]
needs: [disk-filesystem, gpt-mbr-uefi]
next: [fs-grow, raid-rebuild]
sources:
  - { t: "lvm2 2.03.43 매뉴얼 원본, pvcreate(8)의 첫 익스텐트 위치", u: "https://github.com/lvmteam/lvm2/blob/v2_03_43/man/pvcreate.8_des" }
  - { t: "lvm2 2.03.43 소스, 익스텐트 크기 기본값 4096KiB", u: "https://github.com/lvmteam/lvm2/blob/v2_03_43/lib/config/defaults.h" }
  - { t: "lvm2 2.03.43 시험 코드, 4MiB 스냅샷을 채워 무효로 만드는 시험", u: "https://github.com/lvmteam/lvm2/blob/v2_03_43/test/shell/snapshot-raid.sh" }
  - { t: "lvm2 2.03.43 매뉴얼 원본, lvmthin(7)의 thin pool 고갈", u: "https://github.com/lvmteam/lvm2/blob/v2_03_43/man/lvmthin.7_main" }
  - { t: "리눅스 6.12 커널 문서, device-mapper 스냅샷", u: "https://docs.kernel.org/6.12/admin-guide/device-mapper/snapshot.html" }
---

1TiB 디스크 두 개를 쓰는 서버에서 `/data`가 거의 찼습니다. 디스크를 하나 더 달았습니다. 파일 시스템을 새로 만들거나 데이터를 옮기지 않고 `/data`를 늘릴 수 있을까요?

[파일 시스템 늘리기 글](/posts/fs-grow/)에서 본 LVM은 이럴 때 씁니다. LVM에서는 디스크나 파티션을 물리 볼륨(PV)으로 등록하고 여러 PV를 볼륨 그룹(VG)으로 묶습니다. VG에서 필요한 만큼 공간을 할당해 논리 볼륨(LV)을 만들고, 그 위에 파일 시스템을 만듭니다.

## 루프 장치 세 개를 디스크로 씁니다

루프 장치를 쓰면 커널이 일반 파일을 블록 장치로 다룹니다. 실제 디스크를 건드리지 않고 PV를 만들 수 있습니다.

실습은 지워도 되는 시험용 가상 머신에서 진행합니다. `lvm2`와 `e2fsprogs` 패키지, `sudo` 권한이 필요합니다. 이미 `demo`라는 VG가 있다면 아래 명령에서 `demo` 대신 다른 이름을 씁니다.

가상 머신의 셸에서 빈 작업 폴더를 만듭니다. 이 폴더에 1GiB짜리 이미지 파일 세 개를 만들고 각각 루프 장치에 연결합니다.

```bash
work=$(mktemp -d /var/tmp/lvm-demo.XXXXXXXX) && cd "$work" &&
export LC_ALL=C &&
truncate -s 1G disk1.img disk2.img disk3.img &&
d1=$(sudo losetup --find --show "$work/disk1.img") &&
d2=$(sudo losetup --find --show "$work/disk2.img") &&
d3=$(sudo losetup --find --show "$work/disk3.img")
```

`losetup --find --show`는 사용하지 않는 루프 장치를 찾아 파일에 연결하고 장치 이름을 출력합니다. 아래 예시에서는 장치 이름이 `/dev/loop0`부터 차례로 붙었다고 가정합니다.

같은 셸에서 처음 두 장치만 PV로 등록하고 VG `demo`로 묶습니다. VG의 빈 공간을 모두 써서 LV `data`를 만듭니다. 여기에 ext4 파일 시스템을 만들고 마운트합니다.

```bash
sudo pvcreate "$d1" "$d2" &&
sudo vgcreate demo "$d1" "$d2" &&
sudo lvcreate -l 100%FREE -n data demo &&
sudo mkfs.ext4 -q /dev/demo/data &&
mkdir "$work/mnt" && sudo mount /dev/demo/data "$work/mnt"
```

## LVM은 익스텐트 단위로 공간을 할당합니다

LVM은 PV의 공간을 같은 크기로 나눕니다. 이 단위를 물리 익스텐트(PE)라고 합니다. LV 쪽에서 본 같은 조각은 논리 익스텐트(LE)입니다. 익스텐트 크기는 VG를 만들 때 정하며 기본값은 4MiB입니다.

같은 셸에서 LV의 각 구간이 어느 PV에 있는지 확인합니다. 아래 예시는 lvm2 2.03.43 소스의 출력 형식에 실습 조건으로 계산한 숫자를 넣었습니다.

```console
$ sudo lvs --segments -o lv_name,seg_size_pe,devices demo/data
  LV   SSize Devices
  data   255 /dev/loop0(0)
  data   255 /dev/loop1(0)
```

`SSize`는 각 구간의 PE 개수로, 두 구간 모두 255개입니다. `Devices` 열의 `/dev/loop0(0)`은 첫 구간이 loop0의 0번 PE에서 시작한다는 뜻입니다. LV `data`의 LE 510개 중 앞쪽 255개는 loop0에, 뒤쪽 255개는 loop1에 있습니다.

[pvcreate(8)](https://github.com/lvmteam/lvm2/blob/v2_03_43/man/pvcreate.8_des)에 따르면 기본 설정에서는 장치 시작점에서 1MiB 떨어진 곳에 첫 PE가 있습니다. 그 앞은 LVM 라벨과 VG 정보를 적는 메타데이터 영역입니다.

1,024MiB에서 1MiB를 뺀 1,023MiB를 4MiB씩 나누면 PE가 255개 나오고 3MiB가 남습니다.

```layers
title: 이 실습의 LVM 세 층
layers:
  - t: ext4
    d: LV 위에 만든 파일 시스템
  - t: "LV `data`"
    d: LE 0~254, LE 255~509를 이어서 한 장치로
    tone: blue
  - t: "VG `demo`"
    d: 4MiB PE 510개를 한 곳에 모음
    tone: ink
  - t: PV 두 개
    d: loop0, loop1에 PE 255개씩
    tone: green
```

파일 시스템은 LE가 어느 디스크에 있는지 모르고, 커널의 device-mapper가 요청을 해당 PV의 PE로 전달합니다.

## 세 번째 디스크를 VG에 넣고 LV를 늘립니다

같은 셸에서 세 번째 장치를 PV로 등록하고 VG `demo`에 추가하고 `vgs`로 VG의 익스텐트 수를 확인합니다.

```console
$ sudo pvcreate "$d3"
...
$ sudo vgextend demo "$d3"
...
$ sudo vgs -o vg_name,pv_count,vg_extent_size,vg_extent_count,vg_free_count demo
  VG   #PV Ext   #Ext Free
  demo   3 4.00m  765  255
```

전체 PE 수(`#Ext`)는 765개이고, 새로 추가한 255개는 모두 비어 있습니다(`Free`). LV와 ext4의 크기는 그대로입니다.

같은 셸에서 ext4를 마운트한 채 LV를 1,000MiB(PE 250개) 늘립니다. `-r`(`--resizefs`)을 붙이면 ext4라면 `resize2fs`까지 이어서 실행합니다.

```bash
sudo lvextend -r -L +1000m demo/data
```

같은 셸에서 LV의 구간과 ext4 블록 수를 확인합니다. 아래 출력도 계산값을 넣은 예시입니다.

```console
$ sudo lvs --segments -o lv_name,seg_size_pe,devices demo/data
  LV   SSize Devices
  data   255 /dev/loop0(0)
  data   255 /dev/loop1(0)
  data   250 /dev/loop2(0)
$ sudo tune2fs -l /dev/demo/data | grep '^Block count:'
Block count:              778240
```

`lvs`의 마지막 줄을 보면 LV 끝에 loop2의 PE 250개가 붙었습니다. VG에는 빈 PE가 5개 남았습니다.

ext4 블록 하나가 4,096바이트라 4MiB짜리 PE 하나에 블록 1,024개가 들어갑니다. PE가 510개에서 760개로 늘면서 블록 수도 522,240개에서 778,240개로 늘었습니다.

## 스냅샷은 바뀐 만큼 공간을 씁니다

스냅샷은 특정 시점의 원본 내용을 그대로 보여 주는 LV입니다. 남은 PE로 `data`의 스냅샷을 만듭니다.

LVM의 일반 스냅샷은 쓰기 시 복사(COW, copy-on-write) 방식을 씁니다. 원본의 한 조각을 처음 덮어쓸 때만 기존 내용을 COW 영역에 복사합니다.

```seq
title: 스냅샷이 있는 원본 LV에 쓸 때
actors: [프로그램, 원본 LV, 스냅샷 COW 영역]
msgs:
  - { from: 프로그램, to: 원본 LV, t: 한 조각에 쓰기 }
  - { from: 원본 LV, to: 스냅샷 COW 영역, t: 옛 내용을 먼저 복사, tone: orange }
  - { note: 처음 바뀌는 조각만 복사, at: 스냅샷 COW 영역 }
  - { from: 원본 LV, to: 프로그램, t: 새 내용 기록 완료, tone: green }
```

[커널 문서](https://docs.kernel.org/6.12/admin-guide/device-mapper/snapshot.html)에 따르면 COW 영역이 가득 차면 스냅샷은 쓸 수 없게 되고 오류를 돌려줍니다. 원본은 계속 쓸 수 있습니다.

같은 셸에서 lvm2 시험 코드 `snapshot-raid.sh`처럼 4MiB짜리 스냅샷을 만듭니다. 원본에는 1MiB씩 다섯 번 씁니다. `oflag=direct`는 페이지 캐시(파일 데이터를 잠시 담아 두는 메모리)를 거치지 않고 바로 씁니다.

```bash
sudo lvcreate -s -L 4m -n snap demo/data &&
for n in 1 2 3 4 5; do
  sudo dd if=/dev/zero of="$work/mnt/fill$n" bs=1M count=1 oflag=direct || break
done
```

같은 셸에서 `lvs`로 스냅샷 상태를 확인합니다. 스냅샷을 만든 직후 `Attr` 값은 `swi-a-s---`였습니다. 아래는 원본에 데이터를 쓴 뒤 시험 코드에서 확인하는 값입니다.

```console
$ sudo lvs -o lv_name,lv_attr,data_percent demo/snap
  LV   Attr       Data%
  snap swi-I-s--- 100.00
```

`Attr`의 다섯 번째 글자가 `a`(active)에서 `I`(invalid snapshot)로 바뀌었습니다. `Data%`는 100입니다. 이 스냅샷으로는 이제 이전 내용을 못 읽습니다.

백업용 스냅샷의 공간은 백업을 마칠 때까지 원본에서 바뀔 데이터 양보다 넉넉하게 잡습니다. `dmeventd`가 스냅샷을 감시하면 사용률이 80%를 넘을 때부터 syslog에 경고를 남깁니다.

## thin pool이 가득 차면 원본 쓰기도 멈춥니다

thin pool은 데이터를 쓸 때 필요한 블록을 할당하는 LV입니다. 여기서 블록을 받아 쓰는 논리 볼륨을 thin LV라고 합니다. thin LV의 가상 크기는 thin pool의 실제 크기보다 크게 잡을 수 있습니다. thin pool이 가득 차면 thin LV의 쓰기 요청도 대기합니다.

```compare
title: 공간이 가득 찼을 때
panels:
  - t: 일반 스냅샷
    tone: orange
    list:
      - 스냅샷만 무효가 됩니다
      - 원본 LV는 계속 씁니다
  - t: thin pool (기본 queue)
    tone: red
    list:
      - thin LV 쓰기가 최대 60초 대기
      - 늘리지 못하면 쓰기 오류
      - 파일 시스템 복구가 필요할 수 있음
```

기본 설정에서는 쓰기 요청이 최대 60초 동안 대기합니다. 그 안에 thin pool을 늘리지 못하면 쓰기 오류가 나고 파일 시스템이 손상될 수 있습니다. [lvmthin(7)](https://github.com/lvmteam/lvm2/blob/v2_03_43/man/lvmthin.7_main)에 따르면 커널 모듈 `dm_thin_pool`의 `no_space_timeout`으로 대기 시간을 바꿀 수 있습니다.

thin pool을 쓰는 서버에서는 `lvs`로 데이터 공간 사용률(`Data%`)과 메타데이터 공간 사용률(`Meta%`)을 감시합니다. 자동 확장을 시작할 사용률은 `activation/thin_pool_autoextend_threshold`로 정합니다. 기본값인 100에서는 자동 확장이 꺼져 있습니다. 이 값을 70처럼 낮게 정하고, 한 번에 늘릴 양은 `thin_pool_autoextend_percent`로 정합니다. [lvmthin(7)](https://github.com/lvmteam/lvm2/blob/v2_03_43/man/lvmthin.7_main#L222-L248)에 따르면 자동 확장은 dmeventd가 그 thin pool을 감시하고 VG에 빈 공간이 있어야 동작합니다. 감시 여부는 `lvs -o+seg_monitor`로 봅니다.

> [!WARNING]
> 실습을 마치면 같은 셸에서 다음 순서로 정리합니다.
>
> 1. `sudo umount "$work/mnt"`로 마운트를 해제합니다.
> 2. `sudo vgremove demo`로 VG를 삭제합니다. LV를 지울지 묻는 확인 질문에 `y`로 답합니다.
> 3. `sudo pvremove "$d1" "$d2" "$d3"`로 PV 등록을 해제합니다.
> 4. LVM이 쓸 장치 목록을 적어 두는 파일(devices file)을 쓰는 시스템에서는 `sudo lvmdevices`로 목록을 확인합니다. `pvcreate`가 추가한 루프 장치는 `pvremove`를 실행해도 목록에 남습니다. `sudo lvmdevices --deldev "$d1"`처럼 실습에 쓴 장치를 하나씩 목록에서 지웁니다.
> 5. `sudo losetup -d "$d1" "$d2" "$d3"`로 루프 장치 연결을 해제합니다.
> 6. `cd / && rm -r "$work"`로 이미지 파일과 작업 폴더를 지웁니다. 1번에서 마운트를 해제하지 못했다면 이 단계를 하지 않습니다.
