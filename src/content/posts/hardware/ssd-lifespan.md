---
title: "SSD는 쓸수록 닳습니다"
description: "SSD가 한 페이지를 고치려고 네 페이지를 쓰는 이유와 하루 쓰기량으로 SSD를 고르는 법을 살펴봅니다."
category: hardware
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "SSD는 블록을 지우기 전에 필요한 페이지를 옮겨 쓰느라 컴퓨터가 보낸 양보다 더 많이 쓸 수 있습니다."
  - "서버에 `Read-only file system` 오류가 나면 먼저 백업한 뒤 파일시스템과 NVMe SSD가 각각 읽기 전용인지 확인합니다. SSD가 쓰기를 막았다면 교체를 준비합니다."
  - "SSD를 고를 때는 하루 평균 쓰기량에 예상 증가분을 더하고, 쓰기 패턴과 사용 기간을 고려해 내구성을 비교합니다."
tags: [SSD, NVMe, smartctl, TBW, DWPD, TRIM]
needs: [latency-numbers]
next: [page-cache-fsync, raid-not-backup, smart-check]
sources:
  - { t: "Hetzner 문서의 NVMe smartctl 출력 예시", u: "https://docs.hetzner.com/robot/dedicated-server/maintenance/nvme/" }
  - { t: "NVM Express 기본 규격 2.4, SMART / Health Information", u: "https://nvmexpress.org/wp-content/uploads/NVM-Express-Base-Specification-Revision-2.4-Ratified-2026.07.31.pdf#page=247" }
  - { t: "리눅스 매뉴얼 findmnt(8)", u: "https://man7.org/linux/man-pages/man8/findmnt.8.html" }
  - { t: "Kingston의 SSD 예비 공간과 블록 관리 방식", u: "https://www.kingston.com/en/blog/pc-performance/overprovisioning" }
  - { t: "Kingston DC500R과 DC500M의 용량별 TBW와 DWPD", u: "https://www.kingston.com/datasheets/SEDC500R_en.pdf" }
---

아침까지 잘 돌던 리눅스 서버에서 앱 로그에 `Read-only file system` 오류가 쌓입니다. 앱이 파일을 읽기는 하는데 새로 쓰지 못합니다. 디스크의 남은 공간은 넉넉합니다.

## SSD가 쓰기를 막았을까

먼저 읽을 수 있는 중요한 파일을 다른 디스크에 복사합니다. 복사본이 열리는지도 확인합니다. 이 오류만으로는 SSD가 쓰기를 막았는지 알 수 없습니다.

서버에서 앱이 쓰려던 폴더로 이동합니다. 그 폴더에서 다음 명령으로 장치 이름과 마운트 옵션을 봅니다. [findmnt 매뉴얼](https://man7.org/linux/man-pages/man8/findmnt.8.html)의 형식을 따른 예시입니다.

```console
$ findmnt -n -o SOURCE,OPTIONS -T .
/dev/nvme0n1p1 ro,...
```

`ro`는 이 경로가 읽기 전용이라는 뜻입니다. `rw`는 읽기와 쓰기를 허용하는 설정입니다. [ext4 파일시스템](https://docs.kernel.org/6.12/admin-guide/ext4.html)은 `errors=remount-ro`로 설정하면 오류가 났을 때 읽기 전용으로 바뀝니다.

위 예에서 `p1`은 첫 번째 파티션을 뜻합니다. SSD 상태를 볼 때는 파티션 번호를 뺀 `/dev/nvme0n1`을 씁니다. 같은 서버에서 `smartmontools` 패키지의 `smartctl`로 해당 SSD의 상태를 봅니다. 아래는 Hetzner 문서에서 경고가 없는 장치의 출력을 추린 예입니다.

```console
$ sudo smartctl -a /dev/nvme0n1
...
Critical Warning:                   0x00
Temperature:                        29 Celsius
Available Spare:                    100%
Available Spare Threshold:          10%
Percentage Used:                    0%
Data Units Read:                    113,446 [58.0 GB]
Data Units Written:                 48,760 [24.9 GB]
...
```

`Critical Warning`이 `0x00`이면 현재 이 항목에 경고가 없습니다. 위처럼 마운트 옵션이 `ro`라면 파일시스템 오류가 있었는지 커널 로그도 살펴봅니다.

경고 값을 이진수로 바꿔 오른쪽 끝부터 0번으로 셉니다. 3번 비트가 1이면 읽기 전용 경고입니다. 이 경고만 켜지면 `0x08`입니다. 예를 들어 `0x09`는 이진수로 `00001001`입니다. 읽기 전용(`0x08`)과 예비 공간 부족(`0x01`) 경고가 함께 켜졌습니다. [NVMe 2.4 규격](https://nvmexpress.org/wp-content/uploads/NVM-Express-Base-Specification-Revision-2.4-Ratified-2026.07.31.pdf#page=247)은 이 비트를 저장 매체 전체가 읽기 전용 모드가 됐다는 표시로 정의합니다.

3번 비트가 켜졌다면 SSD가 스스로 쓰기를 막은 것입니다. 읽을 수 있을 때 데이터를 다른 디스크로 옮기고 SSD 교체를 준비합니다. 3번 비트가 0이라면 앞에서 말한 대로 커널 로그에서 파일시스템 오류를 찾습니다.

출력에 나온 두 비율은 세는 방향이 서로 다릅니다.

- `Available Spare`는 예비 공간이 **남은 비율**입니다. 예비 공간은 망가진 자리를 대신합니다. 이 예에서는 `Available Spare Threshold`인 10% 아래로 떨어지면 경고를 냅니다.
- `Percentage Used`는 제조사가 예상한 수명 가운데 **이미 쓴 비율**입니다. 100%를 넘을 수도 있습니다. 100%가 되는 순간 쓰기를 막는다는 뜻은 아닙니다.

마지막 줄을 보면 24.9GB를 썼는데도 `Percentage Used`는 0%입니다. 이 칸은 1% 단위로 올라가는 정수라서, 예상 수명에 비해 조금 쓴 동안에는 0%로 남습니다. 또 컴퓨터가 보낸 양과 SSD가 안에서 실제로 쓴 양은 다릅니다.

## 한 곳만 고쳐도 다른 곳까지 다시 씁니다

SSD는 낸드 플래시라는 메모리에 데이터를 저장합니다. 이 메모리에서 데이터를 담는 작은 단위가 셀입니다. 셀은 지우고 다시 쓰는 횟수에 한도가 있습니다. 한 셀에 3비트를 담는 방식이 TLC, 4비트를 담는 방식이 QLC입니다. [Swissbit의 예시](https://www.swissbit.com/en/technology/storage-technology)에서 3D TLC는 3,000번, 3D QLC는 1,000번입니다. 제품마다 이 횟수는 다릅니다.

지우는 횟수가 3,000번인 SSD라도 용량 1TB에 그 횟수를 곱해서는 실제로 쓸 수 있는 양은 알 수 없습니다. 이 계산에는 SSD가 데이터를 옮기느라 다시 쓰는 양이 빠져 있습니다.

셀을 모은 단위가 페이지이고, 여러 페이지가 한 블록을 이룹니다. SSD는 **한 페이지씩 쓰지만 지울 때는 블록째 지웁니다.** 네 페이지가 한 블록이라고 해 보겠습니다. A만 고치면 새 내용 A′는 빈자리에 쓰고 원래 A는 더 이상 쓰지 않습니다.

```bits
title: A를 고친 뒤 원래 블록을 비우는 과정
desc: 왼쪽 네 칸과 오른쪽 네 칸이 각각 한 블록입니다.
rows:
  - label: 고치기 전
    cells: [A, B, C, D, "·", "·", "·", "·"]
    groups:
      - { n: 4, t: 원래 블록 }
      - { n: 4, t: 빈 블록, tone: green }
  - label: 새 내용을 한 페이지 씁니다
    cells: [A, B, C, D, A′, "·", "·", "·"]
    groups:
      - { n: 1, t: 옛값, tone: red }
      - { n: 3, t: 아직 필요함 }
      - { n: 1, t: 새값, tone: blue }
      - { n: 3, t: 빈자리, tone: green }
  - label: 나중에 B, C, D를 옮기고 왼쪽 블록을 지웁니다
    cells: ["·", "·", "·", "·", A′, B, C, D]
    groups:
      - { n: 4, t: 다시 쓸 수 있는 블록, tone: green }
      - { n: 1, t: 새값, tone: blue }
      - { n: 3, t: 옮겨 쓴 세 페이지, tone: orange }
```

컴퓨터는 한 페이지를 썼는데 SSD 안에서는 네 페이지를 썼습니다. 이렇게 내부 쓰기량이 늘어나는 현상을 쓰기 증폭(write amplification)이라고 합니다.

블록을 지우기 전에 B와 C가 든 파일을 지웠다고 해 보겠습니다. 운영체제가 그 자리를 더는 쓰지 않는다고 SSD에 알려 주면 D만 옮겨도 됩니다. SATA SSD에서는 이때 TRIM 명령을 씁니다. NVMe SSD에서는 [리눅스 6.12](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/core.c#L816-L878)가 같은 요청을 Dataset Management 명령의 Deallocate로 보냅니다.

한 블록만 자꾸 지우면 다른 블록이 멀쩡해도 그 블록부터 닳습니다. 그래서 SSD는 블록마다 지운 횟수를 따져 가며 쓸 자리를 고릅니다. 이걸 웨어 레벨링(wear leveling)이라고 합니다.

## 하루에 얼마나 쓰는지 재 봅니다

`smartctl` 출력의 `Data Units Written`은 컴퓨터가 NVMe SSD에 쓴 데이터의 누적량입니다. NVMe 명령에서 데이터와 따로 구분하는 메타데이터는 제외합니다. 값이 0이면 장치가 쓰기량을 보고하지 않은 겁니다. SSD가 B, C, D를 옮겨 쓴 양은 여기에 들어가지 않습니다. NVMe는 512바이트씩 1,000개를 묶어 1로 세고 나머지는 올립니다. 그래서 1단위가 512,000바이트입니다.

하루 뒤 같은 서버에서 앞의 `smartctl` 명령으로 같은 SSD를 다시 확인합니다. 이 값이 937,500만큼 늘었다고 해 보겠습니다. `937,500 × 512,000`은 4,800억 바이트입니다. 1GB는 10억 바이트이므로 하루에 약 480GB를 쓴 셈입니다.

## 960GB짜리 SSD에 매일 480GB를 써도 될까

5년 동안 매일 480GB를 쓰면 총 876TB입니다. 1년을 365일로 잡으면 하루 480GB씩 1,825일 동안 876,000GB를 씁니다. 1TB는 1,000GB입니다. **TBW**는 제조사가 정한 시험 조건에서 평가한 총 쓰기량을 TB로 나타낸 값입니다.

Kingston의 960GB 제품 두 개로 쓰기 내구성을 비교해 보겠습니다. 둘 다 SATA 방식이라 앞의 NVMe SSD와 연결 방식이 다릅니다. 상태를 확인할 때도 앞의 NVMe 항목을 그대로 적용할 수 없습니다.

두 제품의 TBW는 JEDEC의 서버용 시험 부하(JESD219A)를 기준으로 합니다. DC500R은 876TBW, DC500M은 2,278TBW입니다. **DWPD**는 정해진 기간에 하루 평균 SSD 용량의 몇 배를 쓸 수 있는지 나타냅니다. DC500R은 5년 기준으로 하루 480GB를 용량 960GB로 나눈 0.5 DWPD입니다.

```bars
title: 서버의 하루 쓰기량과 960GB SSD 두 제품의 내구성
desc: 제품별 하루 쓰기량은 960GB에 사양표의 5년 기준 DWPD를 곱했습니다.
rows:
  - { t: 예시 서버, v: 480, label: 약 480GB, tone: ink }
  - { t: DC500R, v: 480, label: 480GB, tone: blue }
  - { t: DC500M, v: 1248, label: "1,248GB", tone: green }
foot: JEDEC 서버용 시험 부하에서 DC500R은 0.5 DWPD, DC500M은 1.3 DWPD입니다.
```

매주 일요일에 큰 파일을 몰아서 쓴다면 평일 하루만 재서는 그 양이 빠집니다. 이럴 때는 일주일 동안 늘어난 쓰기량을 7로 나눕니다.

하루 평균 쓰기량이 480GB라면 DC500R의 5년 기준에 딱 맞아 여유가 없습니다. 실제 서버의 쓰기 패턴이 시험 때와 다르면 쓰기 증폭도 달라집니다. 이 서버에서 데이터를 25% 더 쓰면 하루 평균 쓰기량은 `480GB × 1.25 = 600GB`입니다. 두 제품 모두 이 서버에 장착할 수 있다면 내구성에 여유가 있는 DC500M을 고릅니다.
