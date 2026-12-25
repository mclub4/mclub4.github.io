---
title: "SATA, SAS, NVMe 디스크는 서버 안에서 어떻게 연결될까"
description: "lsblk의 TRAN 열을 읽고 lspci와 nvme list로 디스크가 어떤 컨트롤러를 거치는지, PCIe에 직접 연결되는지 확인합니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "SATA, SAS, NVMe는 연결 규격이고 2.5인치, M.2, U.2, E3.S는 디스크의 모양을 가리킵니다. 같은 M.2라도 연결 방식은 SATA일 수도, NVMe일 수도 있습니다."
  - "SATA와 SAS 디스크는 컨트롤러를 거칩니다. NVMe 디스크는 보통 CPU의 PCIe 레인 4개에 직접 연결하거나 리타이머를 거쳐 연결합니다. Tri-Mode 컨트롤러를 쓰면 NVMe 디스크도 이 컨트롤러를 거칩니다."
  - "SAS 컨트롤러와 백플레인에는 SATA 디스크도 연결할 수 있습니다. SATA 컨트롤러는 SAS 디스크를 쓰지 못합니다."
tags: [SATA, SAS, NVMe, HBA, 백플레인, lsblk]
needs: [server-anatomy, pcie-lanes]
next: [smart-check, raid-rebuild, disk-slot]
sources:
  - { t: "util-linux 2.42.4 소스, lsblk가 TRAN 값을 정하는 순서", u: "https://github.com/util-linux/util-linux/blob/v2.42.4/misc-utils/lsblk.c#L508-L564" }
  - { t: "Lenovo Press, ThinkSystem SR650 V3 제품 안내서의 NVMe, Tri-Mode, SATA 연결", u: "https://lenovopress.lenovo.com/lp1601-thinksystem-sr650-v3-server" }
  - { t: "T10 SAS-1.1 초안 5.2절, SAS 드라이브 커넥터가 받는 플러그", u: "https://www.t10.org/ftp/t10/document.05/05-190r2.pdf" }
  - { t: "리눅스 6.12 커널 문서, SAS 계층이 SATA 장치를 libata에 등록", u: "https://docs.kernel.org/6.12/scsi/libsas.html" }
  - { t: "nvme-cli 3.3 매뉴얼, nvme-list(1)의 출력 예", u: "https://github.com/linux-nvme/nvme-cli/blob/v3.3/Documentation/nvme-list.txt" }
---

새로 받은 서버에서 디스크 다섯 개가 보입니다. `sda`부터 `sdd`까지 네 개와 `nvme0n1` 하나입니다. 하나는 메인보드의 SATA 포트에, 몇 개는 서버 앞면의 디스크 칸에 꽂혀 있다고 합니다. 고장 난 디스크를 교체하거나 느린 디스크를 찾으려면 먼저 각 디스크가 어디에 연결됐는지 알아야 합니다.

## TRAN 열에 연결 방식이 나옵니다

서버에서 `lsblk`를 실행합니다. `-d`로 디스크만 표시하고 `-o`로 장치 이름(`NAME`), 연결 방식(`TRAN`), 회전 여부(`ROTA`)를 고릅니다. 다음 예시는 lsblk(8)의 열 이름과 util-linux 2.42.4 소스의 판정 기준을 따릅니다.

```console
$ lsblk -d -o NAME,TRAN,ROTA
NAME    TRAN ROTA
sda     sata    1
sdb     sas     1
sdc     sas     0
sdd             1
nvme0n1 nvme    0
```

`sda`는 `sata`, `sdb`와 `sdc`는 `sas`로 나옵니다. 그런데 `sdc`는 SATA SSD입니다. [lsblk 소스](https://github.com/util-linux/util-linux/blob/v2.42.4/misc-utils/lsblk.c#L508-L564)는 이 값을 정해진 순서로 판단합니다. 디스크를 맡은 드라이버가 SAS 방식으로 등록했으면 SATA 디스크라도 `sas`가 먼저 나옵니다.

메인보드의 AHCI 드라이버가 관리하는 디스크는 `sata`로 나옵니다. AHCI는 SATA 컨트롤러를 제어하는 표준 방식입니다.

`sdd`처럼 `TRAN` 열이 비어 있으면 `lsblk`가 연결 방식을 판별하지 못했다는 뜻입니다. `megaraid_sas` 드라이버를 쓰는 RAID 컨트롤러가 여러 디스크를 묶어 내놓은 논리 디스크가 그렇습니다. 이 드라이버는 SAS 방식으로 등록하지 않아 `TRAN`이 비어 보입니다. `hpsa`, `smartpqi`처럼 SAS 방식으로 등록하는 RAID 드라이버의 논리 디스크는 `sas`로 나옵니다.

`ROTA` 값은 보통 회전하는 HDD면 1, SSD면 0입니다. 다만 SSD가 비회전 장치임을 알리지 않으면 커널은 이 값을 1로 둡니다.

## CPU와 디스크를 연결하는 세 가지 방식

세 경로 모두 앞 글에서 살펴본 [PCIe 레인](/posts/pcie-lanes/)에서 시작합니다.

```tree
title: 이 서버에서 디스크가 붙는 길
root:
  t: CPU
  d: PCIe 레인
  tone: ink
  children:
    - t: 메인보드 SATA 컨트롤러
      d: "AHCI, `sata`"
      children: [{ t: sda, d: SATA HDD }]
    - t: SAS HBA
      d: PCIe 카드
      tone: blue
      children:
        - t: 백플레인
          d: 앞면 디스크 칸
          children: [{ t: sdb, d: SAS HDD }, { t: sdc, d: SATA SSD }]
    - t: RAID 컨트롤러
      d: "`megaraid_sas`"
      tone: orange
      children: [{ t: sdd, d: 디스크 여러 개를 묶은 논리 디스크 }]
    - t: nvme0n1
      d: PCIe x4로 바로
      tone: green
```

서버 앞면의 디스크 칸 뒤에는 백플레인이라는 기판이 있습니다. `sdb`와 `sdc`는 이 기판에 꽂혀 있습니다. 이 기판과 SAS HBA 또는 RAID 컨트롤러를 케이블로 연결합니다. `sdd`는 따로 꽂은 RAID 컨트롤러가 내놓은 논리 디스크라서, 그 뒤의 실제 디스크는 운영체제에 보이지 않습니다.

HBA(Host Bus Adapter)는 서버와 디스크 사이에서 명령을 전달하는 카드입니다. HBA를 쓰면 운영체제에서 디스크가 하나씩 따로 보입니다. RAID 컨트롤러로 여러 디스크를 묶으면 논리 디스크 하나가 보입니다.

`nvme0n1` 같은 NVMe SSD는 PCIe 장치라서 별도 컨트롤러가 필요 없습니다. [Lenovo SR650 V3 안내서](https://lenovopress.lenovo.com/lp1601-thinksystem-sr650-v3-server)에 따르면 NVMe 디스크 하나에 CPU의 PCIe 레인 4개를 씁니다. CPU에 직접 연결하거나 리타이머 카드를 거칩니다. 리타이머는 전송 거리가 길 때 PCIe 신호를 다시 만들어 보내는 부품입니다.

같은 서버에서 Tri-Mode RAID 컨트롤러를 쓰면 한 칸에 SAS, SATA, NVMe 디스크 중 어느 것이든 꽂을 수 있습니다. 이 구성에서는 NVMe 디스크 하나와 컨트롤러를 PCIe 레인 1개로 연결합니다.

## 모양과 연결 규격은 따로 봅니다

디스크 모양을 보면 어느 칸이나 슬롯에 맞는지 알 수 있습니다. 어떤 컨트롤러와 통신할 수 있는지는 연결 규격에 달려 있습니다.

| 모양 | 주로 쓰는 연결 | 확인할 점 |
| --- | --- | --- |
| 2.5인치 | SATA, SAS | 백플레인이 SAS·SATA용인지 확인합니다 |
| U.2, U.3 | NVMe(2.5인치 모양) | Lenovo SR650 V3의 Tri-Mode 컨트롤러에는 U.3만 연결할 수 있습니다 |
| M.2 | SATA 또는 NVMe | 슬롯에 따라 [둘 중 하나만](/posts/pcie-lanes/) 지원하기도 합니다 |
| E3.S | NVMe | SNIA SFF-TA-1008이 정한 EDSFF 모양입니다 |

같은 2.5인치 칸이라도 백플레인에 따라 NVMe를 지원하지 않을 수 있습니다. SR650 V3에서는 SAS·SATA용, NVMe용, 세 규격을 모두 지원하는 AnyBay 백플레인을 조합할 수 있습니다. 디스크를 주문하기 전에 서버 안내서에서 해당 칸이 어떤 규격을 지원하는지 확인합니다.

링크 속도는 연결 규격에 따라 다릅니다. 아래는 Lenovo 안내서에 나온 속도입니다. PCIe 4.0 x4는 레인 네 개의 속도를 합한 값입니다.

```bars
title: 디스크 하나의 링크 속도(Lenovo SR650 V3 안내서)
rows:
  - { t: SATA SSD, v: 6, label: 6Gb/s }
  - { t: SAS SSD, v: 12, label: 12Gb/s, tone: blue }
  - { t: NVMe(Tri-Mode, PCIe 4.0 x1), v: 16, label: 16Gb/s, tone: orange }
  - { t: NVMe(PCIe 4.0 x4), v: 64, label: 64Gb/s, tone: green }
foot: 인코딩과 명령 처리에 쓰는 몫을 빼기 전의 값입니다.
```

## SAS 칸에는 SATA 디스크가 들어갑니다

[T10 SAS-1.1 초안](https://www.t10.org/ftp/t10/document.05/05-190r2.pdf) 5.2.3.2.1.3절에는 SAS 백플레인 소켓에 꽂을 수 있는 플러그가 나옵니다. SAS 디스크와 SATA 디스크의 플러그가 모두 이 소켓에 맞습니다. SATA 디스크는 이때 전원 핀과 첫 번째 링크 하나만 씁니다. SAS 디스크는 두 번째 링크까지 쓸 수 있지만 SATA 디스크의 링크는 하나뿐입니다.

SAS 컨트롤러는 두 종류의 디스크에 모두 명령을 보낼 수 있습니다. SCSI 명령은 SSP로, SATA 명령은 STP로 전달합니다. SSP와 STP는 SAS 규격에서 정한 통신 방식입니다.

리눅스의 [SAS 계층](https://docs.kernel.org/6.12/scsi/libsas.html)인 libsas를 쓰는 드라이버는 SAS 디스크를 SCSI 계층에 등록합니다. SATA 디스크는 ATA 장치를 관리하는 libata에 등록합니다. `mpt3sas`처럼 카드 펌웨어가 SCSI 명령을 ATA 명령으로 바꿔 주는 드라이버는 libata를 쓰지 않습니다. 어느 쪽이든 SAS 방식으로 등록하므로, 앞 절의 `sdc`처럼 SAS HBA 뒤의 SATA SSD도 `TRAN`이 `sas`로 나옵니다.

```compare
title: 디스크와 컨트롤러를 바꿔 꽂으면
panels:
  - t: SATA 디스크, SAS 컨트롤러
    tone: green
    steps:
      - 백플레인 소켓 | SATA 플러그도 받습니다
      - SAS 컨트롤러 | SATA 명령으로 대화합니다
  - t: SAS 디스크, SATA 컨트롤러
    tone: red
    steps:
      - 소켓 | 표준의 짝 목록에 없습니다
      - SATA 컨트롤러 | ATA 명령만 보낼 줄 압니다
```

같은 초안의 표 22를 보면 SAS 디스크 플러그에 맞는 소켓은 SAS용뿐입니다. 메인보드의 AHCI 컨트롤러는 ATA 명령만 보냅니다. 케이블로 연결해도 SAS 디스크와 통신할 수 없습니다.

## 디스크가 어느 컨트롤러에 연결됐는지 확인합니다

`TRAN` 열의 `sas`만으로는 HBA와 RAID 컨트롤러를 구분할 수 없습니다. 리눅스에서는 장치의 연결 순서가 디렉터리 경로에 나타납니다. 서버에서 `readlink -f`로 `/sys/block/sdb`가 가리키는 경로를 확인합니다. 다음 예시는 커널의 SAS 전송 계층이 쓰는 디렉터리 이름을 따릅니다.

```console
$ readlink -f /sys/block/sdb
/sys/devices/pci0000:00/0000:00:01.0/0000:01:00.0/host0/port-0:0/end_device-0:0/...
```

경로에서 `host0` 바로 앞에 있는 `0000:01:00.0`이 `sdb`를 관리하는 PCIe 장치의 주소입니다. 같은 서버에서 `lspci -s`로 이 주소의 장치 종류를 확인합니다. 장치 종류는 pciutils의 `pci.ids`를 따랐습니다. 제조사와 모델명은 생략했습니다.

```console
$ lspci -s 01:00.0
01:00.0 Serial Attached SCSI controller: ...
```

`Serial Attached SCSI controller`는 SAS 카드를 뜻합니다. RAID 컨트롤러는 `RAID bus controller`로 표시되는 제품이 많습니다. SATA 컨트롤러는 `SATA controller`로, NVMe SSD는 `Non-Volatile memory controller`로 표시됩니다.

NVMe SSD의 PCI 주소는 nvme-cli로 확인합니다. 서버에서 `nvme list -v`를 실행합니다. 아래는 [nvme-list(1)](https://github.com/linux-nvme/nvme-cli/blob/v3.3/Documentation/nvme-list.txt)에 나온 장치 표에서 일부 열만 추린 예시입니다.

```console
$ sudo nvme list -v
...
Device           ... TxPort Address        ...
---------------- ... ------ -------------- ...
nvme0            ... pcie   0000:0d:00.0   ...
```

`TxPort` 값이 `pcie`이므로 `nvme0` 컨트롤러는 PCIe로 연결돼 있습니다. 같은 서버에서 `Address` 열의 `0d:00.0`을 `lspci -s`에 지정하면 `Non-Volatile memory controller`가 나옵니다. SAS 카드를 거치지 않고 SSD 자체가 PCIe 장치로 연결됐다는 뜻입니다.
