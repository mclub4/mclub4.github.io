---
title: "VM 스냅샷을 석 달 두면 무슨 일이 생길까"
description: "오래 둔 VM 스냅샷이 저장소를 채우고 삭제 중에 디스크를 느리게 할 수 있는 이유를 qcow2와 VMware 사례로 살펴봅니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "외부 스냅샷을 찍으면 새로 쓴 데이터가 차이 파일에 쌓입니다. qcow2 기본 설정에서는 처음 쓰는 클러스터마다 64KiB씩 할당합니다."
  - "스냅샷을 지울 때는 그동안 바뀐 데이터를 원본에 합칩니다. 합칠 양이 많거나 작업 중에 쓰기가 잦으면 시간이 더 걸릴 수 있습니다."
  - "차이 파일만으로는 원본을 복구할 수 없어 백업이 따로 필요합니다. 스냅샷을 찍을 때 삭제 기한을 정하고 업데이트를 확인하면 지웁니다."
tags: [스냅샷, qcow2, virsh blockcommit, VMware, 델타 디스크, 백업]
needs: [vm-create-button, backup-restore]
next: [sparse-file]
sources:
  - { t: "QEMU 11.2.0 문서, 디스크 이미지 사슬과 block-commit", u: "https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/interop/live-block-operations.rst" }
  - { t: "libvirt 12.10.0, virsh snapshot-create-as와 blockcommit", u: "https://gitlab.com/libvirt/libvirt/-/blob/v12.10.0/docs/manpages/virsh.rst" }
  - { t: "QEMU 11.2.0 소스, qcow2 기본 클러스터 크기", u: "https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/block/qcow2.h#L130" }
  - { t: "vSphere 9.1, 스냅샷 파일과 제약", u: "https://techdocs.broadcom.com/us/en/vmware-cis/vsphere/vsphere/9-1/vsphere-virtual-machine-administration/managing-virtual-machines/using-snapshots-to-manage-virtual-machines/snapshot-file-names-and-description.html" }
  - { t: "vSphere 9.1, 스냅샷 삭제와 통합", u: "https://techdocs.broadcom.com/us/en/vmware-cis/vsphere/vsphere/9-1/vsphere-virtual-machine-administration/managing-virtual-machines/using-snapshots-to-manage-virtual-machines/managing-existing-snapshots/delete-a-snapshot.html" }
---

9월에 가상 머신(VM) `web-01`의 운영체제를 업데이트하기 전에 스냅샷을 찍었다고 해 봅니다. 업데이트는 잘 끝났지만 스냅샷을 지우는 걸 잊었습니다. 12월에는 저장소의 빈 공간이 얼마 없습니다. 뒤늦게 스냅샷을 지우자 몇 시간 동안 VM의 디스크가 느려졌습니다.

## 외부 스냅샷을 찍으면 파일이 하나 더 생깁니다

외부 스냅샷은 디스크 상태를 그대로 보존하고 이후 변경분을 별도의 차이 파일에 기록합니다.

KVM 호스트에서 VM 관리 도구인 libvirt로 스냅샷을 찍어 봅니다. `web-01`에는 디스크가 하나뿐입니다. VM 안에서는 `vda`로 보이고 호스트에서는 `/var/lib/libvirt/images/web-01.qcow2`입니다. qcow2는 QEMU의 디스크 이미지 형식입니다.

스냅샷 이름은 `before-upgrade`입니다. 설명란에는 삭제 기한을 적습니다. `--disk-only`는 메모리를 빼고 디스크만 저장합니다. `--atomic`을 쓰면 실패해도 변경 사항이 남지 않습니다. `--diskspec`의 `file`은 새 차이 파일의 경로입니다.

호스트에서 실행합니다. 출력은 libvirt 12.10.0 `virsh` 소스의 메시지입니다.

```console
$ sudo virsh snapshot-create-as web-01 before-upgrade '삭제 기한 2026-09-30' \
    --disk-only --atomic \
    --diskspec vda,file=/var/lib/libvirt/images/web-01.overlay1.qcow2
Domain snapshot before-upgrade created
```

호스트에서 이름과 기한을 확인합니다. 출력은 libvirt 소스의 목록과 XML 형식을 따른 예시입니다.

```console
$ sudo virsh snapshot-list web-01 --name
before-upgrade
$ sudo virsh snapshot-dumpxml web-01 before-upgrade | grep '<description>'
  <description>삭제 기한 2026-09-30</description>
```

호스트에서 `--backing-chain`으로 파일 간 연결을 봅니다. `-U`를 붙이면 VM이 쓰는 이미지도 읽기 전용으로 열 수 있습니다. 조회 중에 파일이 바뀌면 결과가 부정확할 수 있습니다.

QEMU 11.2.0의 `qemu-img info` 출력 예시에서 `grep`으로 두 항목만 골랐습니다.

```console
$ sudo qemu-img info -U --backing-chain \
    /var/lib/libvirt/images/web-01.overlay1.qcow2 | grep -E '^(image|backing file):'
image: /var/lib/libvirt/images/web-01.overlay1.qcow2
backing file: /var/lib/libvirt/images/web-01.qcow2
image: /var/lib/libvirt/images/web-01.qcow2
```

VM은 이제 첫 줄의 `overlay1`에 씁니다. 둘째 줄의 `web-01.qcow2`는 이 차이 파일이 참조하는 아래 파일(backing file)입니다. 이렇게 이어진 파일들을 이미지 사슬이라고 합니다.

스냅샷을 찍은 시점의 데이터는 원본에 남고 `overlay1`에는 이후 변경분이 쌓입니다. QEMU 문서에 따르면 차이 파일 이름에 생성 시각을 쓰면 그 시점의 데이터가 들어 있다고 오해하기 쉽습니다.

## 읽을 때는 맨 위 파일부터 찾습니다

QEMU는 맨 위 파일부터 확인합니다. 읽을 위치에 아직 공간을 할당하지 않았다면 아래 파일에서 읽습니다. 여러 VM의 차이 파일이 원본 하나를 함께 참조할 때도 같습니다.

스냅샷을 한 번 더 찍으면 원본에만 있는 데이터를 읽을 때 차이 파일 두 개를 거칩니다.

```layers
title: 스냅샷을 두 번 찍은 뒤의 이미지 사슬
layers:
  - t: web-01.overlay2.qcow2
    d: 지금 VM이 쓰는 파일. 읽기도 여기서 시작
    tone: blue
  - t: web-01.overlay1.qcow2
    d: 첫 스냅샷부터 둘째 스냅샷까지의 변경
  - t: web-01.qcow2
    d: 첫 스냅샷 시점의 디스크. 더 바뀌지 않음
    tone: ink
```

qcow2는 디스크 공간을 클러스터 단위로 관리합니다. QEMU 11.2.0의 기본값은 65,536바이트(64KiB)입니다. 기본 설정에서는 클러스터를 더 잘게 나눈 서브클러스터(subcluster)를 쓰지 않습니다.

차이 파일에서 아직 한 번도 쓰지 않은 클러스터에 VM이 4KiB를 쓰면 QEMU는 64KiB짜리 클러스터를 새로 잡습니다. 나머지 60KiB는 아래 파일에서 읽어 와 함께 씁니다(`qcow2-cluster.c`의 `perform_cow()`).

```bars
title: 처음 쓰는 클러스터에 4KiB를 쓸 때
desc: qcow2 기본 클러스터 크기 64KiB, subcluster를 쓰지 않는 경우입니다.
rows:
  - { t: VM이 쓴 양, v: 4, label: 4KiB, tone: green }
  - { t: 새로 할당한 데이터 공간, v: 64, label: 64KiB, tone: orange }
```

새 클러스터 1,000개에 4KiB씩 쓰면 VM이 쓴 양은 4,000KiB입니다. 차이 파일에 할당한 데이터 공간은 64KiB × 1,000 = 64,000KiB, 곧 62.5MiB입니다. 클러스터 위치를 기록하는 메타데이터도 공간을 차지합니다.

같은 위치에 덮어쓰면 기존 공간을 다시 씁니다. 디스크 곳곳에 쓰면 차이 파일의 데이터만으로도 가상 디스크 크기만큼 공간을 차지할 수 있습니다.

VMware vSphere의 델타 디스크도 이런 차이 파일입니다. 기본적으로 `-delta.vmdk`나 `-sesparse.vmdk` 파일을 원본과 같은 디렉터리에 둡니다. 스냅샷 보관 기간과 사슬 길이, 데이터 변경량에 따라 VM 성능이 떨어질 수 있습니다.

## 스냅샷을 지울 때 왜 디스크가 느려질까요?

스냅샷을 한 번 찍은 `web-01`로 돌아갑니다. 업데이트한 내용을 남기려면 차이 파일에서 변경분을 읽어 원본에 써야 합니다. QEMU에서는 이를 block commit, VMware에서는 통합(consolidation)이라고 합니다. 이때 읽고 쓰는 양이 많으면 VM의 디스크가 느려질 수 있습니다.

원본에 복사할 데이터가 200GiB라면 100MiB/s로도 204,800 ÷ 100 = 2,048초, 약 34분이 걸립니다. 그사이 VM이 새로 쓴 데이터도 반영하므로 쓰기가 잦으면 더 걸립니다.

libvirt 9.0.0부터는 `virsh snapshot-delete`로 QEMU의 외부 스냅샷을 지울 수 있고, 이때 libvirt가 block commit을 실행합니다.

합치는 과정을 보려고 여기서는 `snapshot-delete` 대신 `virsh blockcommit`을 씁니다. `--active`로 맨 위 파일까지 합치고 `--pivot`으로 VM이 다시 원본에 쓰도록 전환합니다. `--bandwidth`로 복사 속도를 제한합니다. 단위는 MiB/s입니다.

> [!WARNING]
> 아래 명령은 사슬 전체를 합칩니다. 차이 파일이 하나뿐인지, 원본을 다른 VM이나 이미지와 공유하지 않는지 확인합니다. 원본도 커질 수 있으니 여유 공간을 확보합니다. VM이 쓰는 파일을 `rm`으로 지우거나 `qemu-img commit`으로 합치면 데이터를 잃을 수 있습니다.

`--active` commit이 원본을 바꾸므로, 원본을 backing file로 쓰는 다른 이미지는 깨집니다. 호스트에서 이미지마다 backing file을 봅니다. `grep -H --label`은 찾은 줄 앞에 파일 이름을 붙입니다.

```console
$ cd /var/lib/libvirt/images
$ for f in *.qcow2; do
>   sudo qemu-img info -U "$f" | grep -H --label="$f" '^backing file:'
> done
web-01.overlay1.qcow2:backing file: /var/lib/libvirt/images/web-01.qcow2
```

`qemu-img info` 형식을 따른 예시입니다. `overlay1` 말고도 `web-01.qcow2`를 가리키는 파일이 있으면 합치지 않습니다. 다른 폴더에 있는 VM 디스크는 `virsh domblklist <VM 이름>`으로 찾아 같은 방법으로 봅니다.

호스트에서 실행합니다. 마지막 진행률과 성공 메시지는 libvirt 12.10.0 `virsh` 소스를 따른 예시입니다.

```console
$ sudo virsh blockcommit web-01 vda --active --pivot --verbose --bandwidth 100
Block commit: [100.00 %]
Successfully pivoted
```

호스트에서 `virsh domblklist web-01`로 `vda`가 `web-01.qcow2`를 가리키는지 확인합니다. `qemu-img info`만으로는 VM이 어느 파일을 쓰는지 알 수 없습니다. 아래는 libvirt 12.10.0 `vsh-table.c`의 표 형식을 따른 예시입니다.

```console
$ sudo virsh domblklist web-01
 Target   Source
------------------------------------------------
 vda      /var/lib/libvirt/images/web-01.qcow2
```

호스트에서 사슬도 봅니다. 이번 QEMU 출력 예시에는 `backing file` 줄이 없습니다.

```console
$ sudo qemu-img info -U --backing-chain \
    /var/lib/libvirt/images/web-01.qcow2 | grep -E '^(image|backing file):'
image: /var/lib/libvirt/images/web-01.qcow2
```

`blockcommit`에 `--delete`를 붙이지 않아 `overlay1`은 남지만 복구에 쓸 수 없습니다. 다른 VM이나 이미지가 참조하지 않는지 확인한 뒤 지웁니다. 호스트에서 `virsh snapshot-delete web-01 before-upgrade --metadata`로 libvirt에 남은 스냅샷 정보만 정리합니다.

## 스냅샷은 언제 지워야 할까요?

업데이트를 확인할 때까지만 보관합니다. 원본이 깨지면 차이 파일만으로는 복구할 수 없습니다. 같은 저장소에 두면 장애로 두 파일을 함께 잃을 수도 있습니다. vSphere 문서도 장기 백업용으로는 스냅샷을 권하지 않습니다. [백업](/posts/backup-restore/) 사본은 다른 저장소에 둡니다.

QEMU의 기본 쓰기 오류 정책은 `werror=enospc`입니다. 호스트에 공간이 부족해 쓰기에 실패하면 QEMU가 VM을 일시 정지합니다.

여유 공간이 500GiB이고 차이 파일만 하루에 20GiB씩 공간을 더 쓰면 25일 뒤에 저장소가 가득 찹니다.

합칠 데이터도 하루에 20GiB씩 늘면 100MiB/s로 복사할 때 하루치마다 약 3.4분이 더 걸립니다. 원본이 커질 공간과 작업 시간을 고려해 삭제 기한을 정하고 스냅샷 설명에 적습니다. 기한이 되면 업데이트 확인을 마쳤는지 살펴보고 스냅샷을 지웁니다.
