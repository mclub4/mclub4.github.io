---
title: "고장 난 sdb는 서버 앞면 몇 번 디스크일까"
description: "리눅스에서 sdb로 보이는 디스크의 일련번호를 RAID 컨트롤러에서 찾아 앞면 슬롯 번호와 대조합니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`sdb`는 리눅스가 붙인 이름이라 앞면 슬롯 번호를 알려 주지 않습니다."
  - "물리 디스크가 하나씩 보이면 알림 당시의 일련번호로 컨트롤러에서 슬롯을 찾고, 장비의 배치도와 대조합니다."
  - "하드웨어 RAID가 논리 디스크만 보여 주면 먼저 컨트롤러의 장애 기록에서 고장 난 물리 디스크를 찾습니다."
tags: [디스크 교체, lsblk, WWN, StorCLI, RAID, SES]
needs: [raid-not-backup, disk-interfaces]
next: [ssd-lifespan, raid-rebuild]
sources:
  - { t: "IBM Storage Scale Erasure Code Edition 5.2.1, 디스크 일련번호와 슬롯 대조", u: "https://www.ibm.com/docs/SS8QUM_5.2.1/pdf/scale_ece.pdf#page=68" }
  - { t: "리눅스 매뉴얼 lsblk(8), 장치 정보와 출력 열 선택", u: "https://man7.org/linux/man-pages/man8/lsblk.8.html" }
  - { t: "Broadcom StorCLI 매뉴얼, 물리 디스크 조회와 위치 표시등", u: "https://docs.broadcom.com/doc/12352476#page=23" }
  - { t: "sg_ses(8) 매뉴얼, SES 슬롯 번호와 SAS 포트 주소", u: "https://manpages.debian.org/bookworm/sg3-utils/sg_ses.8.en.html" }
  - { t: "xFusion MegaRAID 9560-16i 안내서, 장치 순서 설정 전후의 StorCLI 출력", u: "https://www.xfusion.com/wp-content/uploads/2025/11/BROADCOM-MegaRAID-9560-16i-RAID-Controller-Card-User-Guide-.pdf#page=281" }
---

디스크 장애 알림에 `sdb`라고 적혀 있습니다. 새 디스크를 들고 서버 앞에 섰더니 똑같이 생긴 손잡이마다 숫자만 쓰여 있습니다. 알파벳에서 b가 두 번째라고 왼쪽에서 두 번째 디스크를 뽑아도 될까요?

## 6번에는 sdc가 꽂혀 있습니다

그렇게 세면 멀쩡한 디스크를 뽑을 수 있습니다. 디스크를 끼우는 자리를 슬롯이라고 합니다. 리눅스에서 물리 디스크가 하나씩 보이는 서버를 봅니다.

어느 리눅스 서버에서나 `lsblk`로 장치 이름, 일련번호, WWN을 볼 수 있습니다. 아래는 다음 출력에 나오는 IBM 안내서의 값을 [lsblk(8)](https://man7.org/linux/man-pages/man8/lsblk.8.html)의 열 형식에 넣은 예시입니다.

```console
$ lsblk -d -o NAME,SERIAL,WWN
NAME SERIAL               WWN
sda  WFJ0GBST0000E843NRY0 0x5000c500b8620ccf
sdb  WFJ0GVQA0000E8447RZ5 0x5000c500b8632787
sdc  WFJ0GWSD0000J746RSZ9 0x5000c500b862fafb
```

여기에는 슬롯 번호가 없습니다. 장치가 알려 주지 않는 값은 빈칸으로 남기도 합니다.

슬롯 번호까지 등록해 둔 서버의 예를 봅니다. 이 서버에는 IBM Storage Scale Erasure Code Edition이 설치돼 있고, 앞면의 슬롯 번호도 미리 등록해 뒀습니다. 서버에서 `tslsenclslot`으로 슬롯 목록을 조회한 뒤 `mmyfields`로 필요한 열만 고릅니다. 아래는 IBM 안내서에 나온 출력입니다.

```console
$ sudo tslsenclslot -ad | mmyfields LocationCode Devices LogicalUnits DiskSerial
J1005749-5 /dev/sda naa.5000C500B8620CCF WFJ0GBST0000E843NRY0
J1005749-6 /dev/sdc naa.5000C500B862FAFB WFJ0GWSD0000J746RSZ9
J1005749-7 /dev/sdb naa.5000C500B8632787 WFJ0GVQA0000E8447RZ5
```

첫 칸 맨 끝의 숫자가 앞면 번호입니다. 5번부터 차례로 읽으면 `sda`, `sdc`, `sdb` 순입니다. 이 서버에서 **`sdb`는 7번**입니다. 알파벳 순서대로 짚었다면 6번의 `sdc`를 골랐을 겁니다.

그런데 이 목록은 지금 꽂힌 디스크를 보여 줍니다. 알림이 온 뒤 서버를 재부팅했다면 [리눅스 커널이 붙인 장치 이름](/posts/server-anatomy/)이 바뀌었을 수 있습니다. 알림이 왔을 때도 7번이 `sdb`였는지 확인할 단서가 오른쪽 두 칸에 있습니다.

## 일련번호로 같은 디스크를 찾습니다

마지막 칸은 제조사가 디스크에 붙인 일련번호입니다. 그 앞의 `naa.`로 시작하는 값은 WWN(World Wide Name)입니다. 리눅스가 읽고 쓰는 저장 장치를 구별하는 고유 번호입니다. `lsblk`는 같은 값을 `0x`로 시작해 보여 줍니다.

평소에 서버마다 `lsblk` 목록과 조회 시각을 함께 기록해 둡니다. 알림에 `sdb`만 적혀 있어도 장애 직전 목록에서 `sdb`의 일련번호를 찾을 수 있습니다. 지금 목록에서는 **같은 일련번호**를 찾습니다. 양쪽에 WWN도 있다면 그 값까지 대조합니다.

## 일련번호 위에 슬롯 번호가 있습니다

디스크를 관리하는 장치를 컨트롤러라고 합니다. 앞의 서버에서는 StorCLI로 컨트롤러에 연결된 물리 디스크를 조회합니다. `storcli64`는 설치 경로에 맞춰 씁니다. 아래는 IBM 안내서의 출력에서 `sdb`의 일련번호가 나온 부분입니다.

```console
$ sudo storcli64 /call/eall/sall show all j | grep -E 'SN|Detailed Information'
...
"Drive /c0/e134/s7 - Detailed Information" : {
        "SN" : "WFJ0GVQA0000E8447RZ5"
```

`j`를 붙여 JSON 형식으로 받은 결과에서 `grep`으로 위치와 일련번호(`SN`)를 골랐습니다. `SN`이 `tslsenclslot` 출력의 `/dev/sdb` 줄 끝에 적힌 `WFJ0GVQA0000E8447RZ5`와 일치합니다.

바로 윗줄의 `/c0/e134/s7`을 왼쪽부터 읽습니다. 컨트롤러 0번에 연결된 인클로저 134번의 7번 슬롯입니다. 인클로저(enclosure)는 여러 디스크를 꽂는 장치입니다. 인클로저가 둘이면 양쪽에 7번이 있을 수 있어 세 번호를 함께 적습니다.

> [!NOTE]
> 인클로저의 상태를 읽고 표시등을 제어하는 표준이 SES(SCSI Enclosure Services)입니다. SAS 방식으로 디스크를 연결한 인클로저 중에는 SES로 슬롯 번호와 SAS 주소를 함께 알려 주는 제품이 있습니다. 이때 SAS 주소는 디스크의 연결 단자(포트)를 가리킵니다. 그래서 `lsblk`에 나온 저장 장치의 WWN과 다를 수 있습니다.

## sdb 하나에 디스크가 여러 개라면

하드웨어 [RAID](/posts/raid-not-backup/)에서는 컨트롤러가 여러 디스크를 묶어 리눅스에 하나로 보여 줄 수 있습니다. 이때 리눅스가 보는 장치를 논리 디스크라고 합니다. `sdb`가 논리 디스크라면 그 WWN으로는 묶음 안에서 어느 디스크가 고장 났는지 알 수 없습니다.

이번에는 MegaRAID 9560-16i를 쓰는 다른 서버입니다. 이 서버에서 `sudo storcli64 /c0/vall show all`로 컨트롤러 0번의 논리 디스크를 조회합니다. xFusion 안내서에 나온 두 번의 조회 결과에서 238번만 골랐습니다.

```compare
title: 같은 논리 디스크의 이름이 바뀌었습니다
desc: MegaRAID 9560-16i에서 장치 순서 설정(`deviceorderbyfirmware`)을 바꾼 예입니다.
foot: xFusion 안내서는 이 설정을 쓰려면 펌웨어와 드라이버가 MR720 이상이어야 한다고 적습니다.
panels:
  - t: 설정을 켰을 때
    tone: blue
    sub: 리눅스에서 `/dev/sdb`
    list:
      - 논리 디스크 238번
      - 인클로저 252번의 슬롯 4번
  - t: 끄고 재부팅한 뒤
    tone: orange
    sub: 리눅스에서 `/dev/sdd`
    list:
      - 논리 디스크 238번
      - 인클로저 252번의 슬롯 4번
```

설정을 켰을 때의 출력에서 238번 부분만 남겼습니다. xFusion 안내서 281쪽에 나온 출력입니다.

```console
$ sudo storcli64 /c0/vall show all
...
/c0/v238 :
...
PDs for VD 238 :
==============
...
EID:Slt DID State DG     Size Intf Med SED PI SeSz Model                      Sp Type
...
252:4    57 Onln   1 1.745 TB SATA SSD Y   N  512B SAMSUNG MZ7L31T9HBLT-00B7C U  -
...
OS Drive Name = /dev/sdb
...
```

두 번 다 물리 디스크는 같은 자리에 있습니다. 그런데 리눅스 장치 이름을 보여 주는 `OS Drive Name`은 끄고 재부팅한 뒤의 출력(283~285쪽)에서 `/dev/sdd`로 바뀌었습니다.

StorCLI에서 논리 디스크는 VD, 물리 디스크는 PD로 줄여 씁니다. `PDs for VD 238` 아래를 보면 이 예에서는 물리 디스크가 한 줄뿐입니다. `EID:Slt` 열의 `252:4`가 인클로저와 슬롯 번호입니다. 여러 줄이 나오면 컨트롤러의 장애 기록과 대조해 그중 어느 슬롯에 문제가 생겼는지 확인합니다.

## 앞면의 7번이 맞는지 확인합니다

처음에 본 IBM 안내서에는 컨트롤러의 슬롯 번호와 앞면 번호를 짝지어 놓은 표가 있습니다. 이 서버에서는 7번이 앞면에서도 7번입니다. 장비에 따라 두 번호가 다를 수 있어 해당 모델의 슬롯 배치도에서 앞면 번호를 확인합니다.

위치 표시등을 지원한다면 일련번호가 일치한 슬롯에 불을 켜 봅니다. 첫 번째 서버에서 확인한 위치는 `/c0/e134/s7`입니다. 이 서버에서 `sudo storcli64 /c0/e134/s7 start locate`를 실행합니다. 앞면 7번에 불이 들어오는지 봅니다. 같은 서버에서 `sudo storcli64 /c0/e134/s7 stop locate`를 실행해 그 자리의 불이 꺼지는지도 봅니다.

> [!WARNING]
> 정상 디스크를 지정해도 위치 표시등은 켜집니다. 장애 당시의 `sdb`가 어느 디스크였는지 확인할 수 없거나 예상과 다른 자리에 불이 들어오면 손잡이를 당기지 않습니다.
>
> 하드웨어 RAID가 이미 디스크 하나를 잃은 상태에서 같은 묶음의 다른 디스크를 뽑으면 묶음 전체를 잃을 수 있습니다. 뽑기 전에 `sudo storcli64 /c0/vall show all`로 논리 디스크의 `State`(성능이 떨어진 상태면 `Dgrd`)와 `PDs for VD` 아래 다른 디스크가 `Onln`인지 확인합니다. 교체 뒤의 재구성은 [RAID 재구성 글](/posts/raid-rebuild/)에서 다룹니다.
