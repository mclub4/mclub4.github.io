---
title: "디스크 하나를 받았는데 왜 네 개가 보일까"
description: "리눅스의 multipath -ll 출력에서 같은 저장 공간으로 가는 네 경로를 찾고, 어느 장치에 파일시스템을 만들지 구별합니다."
category: hardware
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버의 두 FC 포트가 각각 스토리지의 두 포트로 같은 논리 장치에 접근하면 리눅스에 SCSI 장치가 네 개 보입니다."
  - "DM Multipath는 관리 대상 경로를 논리 장치의 식별자(WWID)로 구분해 같은 값끼리 한 장치로 묶습니다."
  - "전용으로 받은 빈 디스크 전체에 파일시스템을 만들 때는 WWID를 대조한 뒤 `/dev/mapper/` 아래의 멀티패스 장치를 씁니다. 개별 경로는 포맷하지 않습니다."
tags: [SAN, DM Multipath, multipath -ll, WWID, ALUA, LUN]
needs: [lun-masking]
next: [disk-filesystem, disk-await]
sources:
  - { t: "Red Hat Enterprise Linux 10, 멀티패스 장치 이름과 WWID", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-multipath_device_identifiers" }
  - { t: "multipath(8), 경로를 묶는 기준과 -ll 옵션", u: "https://manpages.debian.org/trixie/multipath-tools/multipath.8.en.html" }
  - { t: "NetApp, RHEL 10에서 ONTAP LUN의 경로 그룹과 우선순위 확인하기", u: "https://docs.netapp.com/us-en/ontap-sanhost/hu-rhel-10x.html" }
  - { t: "리눅스 6.12 소스, 경로 그룹과 그룹 안의 경로 선택", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/md/dm-mpath.c#L377-L469" }
  - { t: "Red Hat Enterprise Linux 10, 여러 SCSI 장치에서 같은 데이터가 보이는 이유", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-troubleshooting_duplicate_physical_volume_warnings_for_multipathed_lvm_devices#root-cause-of-duplicate-pv-warnings" }
---

서버에 로그를 저장할 디스크를 하나 요청했습니다. 연결을 마쳤다는 연락을 받고 리눅스에서 디스크 목록을 열어 봅니다. 크기가 똑같은 디스크가 네 개나 늘었습니다. 하나에 로그를 저장하고 다른 하나는 백업용으로 써도 될까요?

## 장치 이름 네 개를 따라 올라갑니다

리눅스는 같은 디스크로 가는 경로에도 저마다 다른 장치 이름을 붙입니다. 이 경로들을 한 장치로 묶어 주는 기능이 DM Multipath입니다.

[Red Hat Enterprise Linux(RHEL) 10.3](https://access.redhat.com/kb/red-hat-enterprise-linux-release-dates)을 기준으로 봅니다. 서버에는 `device-mapper-multipath` 패키지가 설치돼 있습니다. 새 디스크에 DM Multipath를 설정했고 경로를 감시하는 서비스 `multipathd`도 실행 중입니다.

[`multipath -ll`](https://manpages.debian.org/trixie/multipath-tools/multipath.8.en.html)은 장치별로 경로 목록과 상태를 보여 줍니다. 디스크를 받은 서버의 셸에서 실행합니다. [NetApp의 RHEL 10 문서](https://docs.netapp.com/us-en/ontap-sanhost/hu-rhel-10x.html)에 나온 AFF·FAS 스토리지의 출력 예에서 필요한 부분만 추렸습니다.

```console
$ sudo multipath -ll
3600a098...57516273 dm-0 ...
size=150G ... hwhandler='1 alua' ...
|-+- ... prio=50 status=active
| |- 16:0:3:0  sdcg ... active ready running
| `- 10:0:0:0  sdb  ... active ready running
`-+- ... prio=10 status=enabled
  |- 10:0:1:0  sdc  ... active ready running
  `- 16:0:2:0  sdcf ... active ready running
```

맨 아래 두 줄에서 `sdcf`와 `sdc`를 찾습니다. 왼쪽 선을 따라 올라가면 둘 다 `prio=10`에서 만납니다. 이렇게 함께 쓸 경로를 모아 놓은 묶음이 **경로 그룹**입니다. 그 위의 `sdb`와 `sdcg`는 `prio=50` 그룹에 속합니다.

두 그룹 위에는 `dm-0`이 하나 있습니다. 리눅스 커널이 멀티패스 장치에 붙인 이름입니다. 용량을 나타내는 `size=150G`도 이 장치에 한 번만 나옵니다. `sdb`로 읽은 로그는 `sdc`로도 그대로 보입니다. 두 이름이 가리키는 저장 공간이 같으니 한쪽을 따로 백업용으로 쓸 수 없습니다.

## 포트가 양쪽에 두 개씩 있습니다

네 경로가 생기는 구성을 하나 그려 봅니다. [파이버 채널(FC) 스위치](/posts/san-path/) 한 대에 서버와 외부 저장 장치인 스토리지를 연결합니다. 서버는 FC 카드(HBA)의 포트 A와 B로 요청을 보냅니다. 스토리지는 타깃 포트 X와 Y로 요청을 받습니다.

스토리지가 서버에 디스크 하나로 내준 저장 공간을 논리 장치라고 합니다. 여기서는 [앞 글](/posts/lun-masking/)과 같이 이 장치를 LUN이라고 부릅니다.

```map
title: 스위치 한 대를 거쳐 같은 LUN으로 가는 네 경로
desc: A와 B에서 각각 X와 Y에 접속할 수 있고 네 조합에서 같은 LUN이 보입니다.
size: [5.4, 10]
nodes:
  - { id: a, x: 0, y: 0, w: 2.4, h: 1.5, t: HBA 포트 A, tone: blue }
  - { id: b, x: 3, y: 0, w: 2.4, h: 1.5, t: HBA 포트 B, tone: blue }
  - { id: sw, x: 0, y: 2.8, w: 5.4, h: 1.5, t: FC 스위치, tone: ink }
  - { id: x, x: 0, y: 5.6, w: 2.4, h: 1.5, t: 타깃 포트 X, tone: green }
  - { id: y, x: 3, y: 5.6, w: 2.4, h: 1.5, t: 타깃 포트 Y, tone: green }
  - { id: lun, x: 0, y: 8.4, w: 5.4, h: 1.6, t: LUN 하나, tone: green }
edges:
  - { from: a, to: sw, tone: blue }
  - { from: b, to: sw, tone: blue }
  - { from: sw, to: x }
  - { from: sw, to: y }
  - { from: x, to: lun, tone: green, dash: true }
  - { from: y, to: lun, tone: green, dash: true }
foot: 실선은 케이블, 점선은 스토리지 안에서 요청이 가는 길입니다.
```

그림에서 A가 보낸 요청은 스위치를 거쳐 X에도, Y에도 갈 수 있습니다. A에서 두 경로, B에서 두 경로가 생겨 모두 네 개입니다. 리눅스는 경로마다 SCSI 장치를 하나씩 등록합니다. SCSI는 서버가 디스크에 읽기와 쓰기를 요청할 때 쓰는 명령 체계입니다.

포트 수만 세면 틀릴 때도 있습니다. [스위치의 조닝](/posts/fc-zoning/)으로 A는 X에만, B는 Y에만 접속할 수 있게 했다면 같은 LUN으로 가는 경로는 두 개입니다.

## 같은 디스크인 줄 어떻게 알까

첫 출력에서 `3600a098`로 시작하는 값이 WWID(World Wide Identifier)입니다. 논리 장치마다 고유한 값입니다. 글에서는 가운데를 줄였습니다.

`sdb` 왼쪽의 `10:0:0:0`은 리눅스가 이 경로에 붙인 SCSI 주소입니다. 맨 앞의 `10`은 호스트 번호이고 맨 끝의 `0`은 해당 타깃에서 쓰는 논리 장치 번호입니다. `sdc`의 주소도 `0`으로 끝납니다. 서로 다른 타깃에서 같은 번호를 쓸 수 있으니 끝자리만으로는 같은 장치인지 모릅니다.

같은 논리 장치라면 어느 경로로 조회해도 WWID가 같습니다. DM Multipath는 관리할 경로마다 WWID를 읽고 값이 같은 경로를 한데 묶습니다. 그래서 출력에서도 WWID가 장치 맨 윗줄에 한 번 나옵니다.

## 네 줄 다 active인데 어느 쪽으로 쓸까

지금 쓰는 그룹은 `status=active`가 붙은 위쪽 그룹입니다. 아래쪽 그룹의 `status=enabled`는 필요하면 이쪽으로 전환할 수 있다는 뜻입니다.

개별 경로에 붙은 `active ready running`은 다르게 읽습니다. `active`는 커널이 이 경로를 쓸 수 있다고 본다는 뜻입니다. `ready`는 경로 검사 결과가 정상이고, `running`은 장치가 온라인이라는 뜻입니다. 아래쪽 그룹의 `sdc`에도 세 단어가 다 붙습니다.

스토리지 안에서 읽기와 쓰기를 처리하는 장치를 컨트롤러라고 합니다. 앞의 NetApp 예에서는 한쪽 컨트롤러가 이 LUN의 저장 공간을 맡고 있습니다. 그쪽으로 바로 가는 경로가 최적 경로입니다. 다른 컨트롤러를 거쳐도 읽고 쓸 수 있습니다.

이렇게 스토리지가 LUN마다 어느 경로가 최적인지 서버에 알려 주는 방식이 ALUA입니다. 둘째 줄의 `hwhandler='1 alua'`는 커널이 이 장치에 ALUA를 쓴다는 표시입니다.

이 예에서 DM Multipath는 ALUA 정보로 경로에 우선순위를 매깁니다. 우선순위가 같은 경로끼리 묶으면 최적 경로 두 개가 `prio=50` 그룹에 들어갑니다. 나머지 두 개는 `prio=10` 그룹에 들어갑니다. 여기서 숫자가 클수록 먼저 씁니다.

## 두 경로가 끊기면 어느 그룹이 남을까

멀티패스 장치에 쓰기 요청이 들어오면 [리눅스 커널](https://github.com/torvalds/linux/blob/v6.12/drivers/md/dm-mpath.c#L377-L469)은 현재 그룹에서 경로 하나를 고릅니다. 쓸 수 있는 경로가 하나도 남지 않으면 다른 그룹을 찾습니다.

첫 출력에서 호스트 번호가 `10`인 두 줄만 가려 봅니다. 위쪽에서 `sdb`가, 아래쪽에서 `sdc`가 빠집니다. 위쪽 그룹에 `sdcg`가 남으니 그룹을 바꿀 필요가 없습니다.

이번에는 `prio=50` 아래의 두 줄만 가려 봅니다. 끊긴 경로 수는 같아도 위쪽 그룹에 남은 경로가 없어 아래쪽 그룹으로 전환해야 합니다.

| 처음 출력에서 끊긴 경로 | 나머지 두 경로가 정상일 때 쓸 경로 |
| --- | --- |
| `sdb`, `sdc` | 위쪽 그룹의 `sdcg` |
| `sdb`, `sdcg` | 아래쪽 그룹의 `sdc` 또는 `sdcf` |

그림에서는 네 경로가 스위치 한 대를 거칩니다. 이 스위치가 멈추면 스토리지가 정상이어도 네 경로가 함께 끊깁니다.

케이블과 스위치가 다 멀쩡해도 네 경로로 읽을 수 없는 경우가 있습니다. 디스크와 컨트롤러를 갖춘 저장 장치 전체를 스토리지 배열이라고 합니다. 이 배열이 통째로 멈추면 경로를 바꿔도 소용이 없습니다. 네 경로의 목적지가 모두 그 배열에 있는 LUN 하나이기 때문입니다.

## 파일시스템은 어느 장치에 만들까

디스크에 파일과 폴더를 저장하고 찾을 수 있게 해 주는 구조가 파일시스템입니다. 파일시스템을 만들기 전에 스토리지 관리자에게 새 LUN의 WWID를 받습니다. 출력에서 그 값이 끝까지 일치하는 장치를 찾습니다.

앞의 예처럼 WWID가 첫 칸에 나오면 멀티패스 장치 이름은 `/dev/mapper/` 뒤에 WWID 전체를 붙인 형태입니다.

서버에 따라 첫 칸에 짧은 별칭이 나올 수도 있습니다. DM Multipath가 별칭을 쓰는 다른 서버의 셸에서 같은 명령으로 확인합니다. 아래는 [Red Hat의 출력 예](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-displaying_multipath_topology)에서 장치 식별자 일부를 가린 모습입니다.

```console
$ sudo multipath -ll
mpatha (3600d023...d5f89300) dm-4 ...
size=233G ...
`-+- policy='service-time 0' prio=1 status=active
  `- 6:0:0:0 sdf 8:80 active ready running
```

여기서는 **괄호 안이 WWID**입니다. 다른 서버의 `mpatha`가 같은 디스크를 가리킨다는 보장은 없습니다. 이 서버에서 `/dev/mapper/mpatha`가 멀티패스 장치이고 `/dev/sdf`는 그 아래에 있는 경로입니다. `dm-4`는 커널이 내부에서 쓰는 이름입니다.

출력에 찾는 WWID가 없다면 크기가 같은 디스크가 보여도 작업을 멈춥니다. WWID가 맞더라도 그 디스크가 비어 있는지는 따로 확인합니다. 서버에서 확인한 멀티패스 장치로 `sudo wipefs --no-act`를 실행합니다. 장치는 앞의 첫 예라면 `/dev/mapper/` 뒤에 WWID 전체를 붙인 이름이고, 별칭을 쓰는 서버라면 `/dev/mapper/mpatha` 같은 별칭입니다. [wipefs(8)](https://man7.org/linux/man-pages/man8/wipefs.8.html)는 `-a` 없이 실행하면 장치를 바꾸지 않고 찾은 파일시스템과 파티션 표시만 나열하고, `--no-act`는 쓰기를 한 번 더 막습니다. 아무 줄도 나오지 않으면 그런 표시가 없는 것입니다.

나중에 이 디스크를 LVM에 넣을 때도 멀티패스 장치를 씁니다. LVM이 개별 경로까지 읽으면 디스크 하나가 물리 볼륨(PV) 여러 개로 보여 [중복 PV 경고](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/storage-troubleshooting_duplicate_physical_volume_warnings_for_multipathed_lvm_devices#root-cause-of-duplicate-pv-warnings)가 납니다.

> [!WARNING]
> 이 서버 전용으로 받은 빈 LUN 전체에 파일시스템을 만들 때는 확인한 멀티패스 장치를 씁니다. **개별 경로는 직접 포맷하지 않습니다.** 첫 예에서 `/dev/sdc`를 포맷하면 같은 LUN에 새 파일시스템을 씁니다. 그 과정에서 `/dev/sdb`로 읽던 로그까지 잃을 수 있습니다.
