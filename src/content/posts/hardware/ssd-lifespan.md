---
title: "SSD는 쓸수록 닳습니다"
description: "SSD가 한 페이지를 고치려고 네 페이지를 쓰는 이유와 하루 쓰기량으로 SSD를 고르는 법을 살펴봅니다."
category: hardware
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "SSD는 여러 페이지를 한꺼번에 지워야 해서 멀쩡한 데이터까지 옮겨 쓰느라 더 닳습니다."
  - "NVMe SSD에서 Percentage Used는 예상 수명을 얼마나 썼는지, Available Spare는 예비 공간이 얼마나 남았는지 알려 줍니다."
  - "Data Units Written이 하루에 얼마나 늘었는지 재면 그만큼 쓰기에 알맞은 SSD를 고를 수 있습니다."
tags: [SSD, NVMe, smartctl, TBW, DWPD, TRIM]
needs: [latency-numbers]
next: [page-cache-fsync, raid-not-backup]
sources:
  - { t: "Hetzner 문서의 NVMe smartctl 출력 예시", u: "https://docs.hetzner.com/robot/dedicated-server/maintenance/nvme/" }
  - { t: "NVM Express 기본 규격 2.0e, SMART / Health Information", u: "https://nvmexpress.org/wp-content/uploads/NVM-Express-Base-Specification-2.0e-2024.07.29-Ratified.pdf#page=202" }
  - { t: "Swissbit의 NAND 종류별 쓰기 수명", u: "https://www.swissbit.com/en/technology/storage-technology" }
  - { t: "Kingston의 SSD 예비 공간과 블록 관리 방식", u: "https://www.kingston.com/en/blog/pc-performance/overprovisioning" }
  - { t: "Kingston DC500R과 DC500M의 용량별 TBW와 DWPD", u: "https://www.kingston.com/datasheets/SEDC500R_en.pdf" }
---

아침까지 잘 쓰던 문서가 열리기는 하는데 저장이 안 됩니다. 다른 이름으로 저장해 봐도 마찬가지입니다. 남은 공간도 넉넉한데 SSD가 갑자기 읽기 전용으로 바뀌었습니다.

## SSD가 쓰기를 막았을까

SSD에는 망가진 자리를 대신할 예비 공간이 있습니다. 이 공간을 다 쓰면 더는 쓰기를 받지 않는 제품이 있습니다. SSD를 제어하는 프로그램인 펌웨어에 문제가 생겨도 같은 증상이 나타날 수 있습니다.

리눅스에서 NVMe 방식의 SSD라면 `smartctl`로 장치가 직접 알려 주는 상태를 볼 수 있습니다. 아래는 비교를 위해 경고가 없는 SSD의 출력을 추린 예입니다.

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

먼저 `Critical Warning`을 봅니다. `0x00`이면 경고가 없습니다. 읽기 전용 경고만 켜지면 `0x08`입니다. 다른 경고도 함께 뜨면 숫자가 달라집니다.

그 아래의 두 비율은 세는 방향이 서로 다릅니다.

- `Available Spare`는 예비 공간이 **남은 비율**입니다. 이 SSD는 10% 아래로 떨어지면 경고를 냅니다.
- `Percentage Used`는 제조사가 예상한 수명 가운데 **이미 쓴 비율**입니다. 100%를 넘을 수도 있습니다. 100%가 되는 순간 쓰기를 막는다는 뜻은 아닙니다.

마지막 줄을 보면 이미 24.9GB를 썼는데도 `Percentage Used`는 0%입니다. 컴퓨터가 쓴 양만으로는 SSD가 얼마나 닳았는지 정확히 알 수 없습니다.

## 한 곳만 고쳐도 다른 곳까지 다시 씁니다

SSD는 낸드 플래시라는 메모리에 데이터를 저장합니다. 이 메모리에서 데이터를 담는 작은 단위가 셀입니다. 셀은 지우고 다시 쓰는 횟수에 한도가 있습니다. 한 셀에 3비트를 담는 방식이 TLC, 4비트를 담는 방식이 QLC입니다. 제조사 한 곳이 공개한 수치를 보면 TLC는 3,000번, QLC는 1,000번입니다. 제품마다 이 횟수는 다릅니다.

그럼 1TB짜리 SSD에 3,000번을 곱해서 3,000TB를 쓸 수 있다고 보면 될까요? 이 계산에는 SSD가 데이터를 옮기느라 다시 쓰는 양이 빠져 있습니다.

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

그사이에 B와 C가 든 파일을 지웠다면 어떨까요? SSD도 그 사실을 알아야 D만 옮기고 끝낼 수 있습니다. 운영체제가 이제 쓰지 않는 자리를 SSD에 알려 주는 명령이 TRIM입니다. 리눅스에서는 `systemctl status fstrim.timer`로 주기적으로 TRIM을 실행하는 타이머가 켜져 있는지 봅니다.

한 블록만 자꾸 지우면 다른 블록이 멀쩡해도 그 블록부터 닳습니다. 그래서 SSD는 블록마다 지운 횟수를 따져 가며 쓸 자리를 고릅니다. 이걸 웨어 레벨링(wear leveling)이라고 합니다.

## 하루에 얼마나 쓰는지 재 봅니다

맨 위의 `Data Units Written`은 컴퓨터가 SSD에 보낸 누적 쓰기량입니다. SSD가 B, C, D를 옮겨 쓴 양은 여기에 들어가지 않습니다. NVMe는 512바이트씩 1,000개를 묶어 1로 세고 나머지는 올립니다. 그래서 1단위가 512,000바이트입니다.

하루 간격으로 이 값을 두 번 읽었더니 937,500만큼 늘었다고 해 보겠습니다. `937,500 × 512,000`은 4,800억 바이트입니다. 하루에 480GB를 쓴 셈입니다.

## 960GB짜리 SSD에 매일 480GB를 써도 될까

이제 제품 사양표와 견줄 수 있습니다. **TBW**는 제조사가 정한 시험 조건에서 SSD에 쓸 수 있는 총량을 TB로 표시한 값입니다. 960GB짜리 SSD가 876TBW라면 5년 동안 하루에 얼마나 쓸 수 있을까요?

876TB를 5년 치인 1,825일로 나누면 하루 480GB입니다. 960GB의 절반입니다. **DWPD**는 하루에 SSD 전체 용량을 몇 번씩 쓸 수 있는지 나타냅니다. 이 제품은 5년 기준으로 0.5 DWPD입니다.

```bars
title: 용량은 똑같이 960GB인데 하루 쓰기량은 다릅니다
desc: 두 서버용 SSD의 TBW를 5년으로 나눠 비교했습니다.
rows:
  - { t: 예시 서버, v: 480, label: 480GB, tone: ink }
  - { t: DC500R, v: 480, label: 480GB, tone: blue }
  - { t: DC500M, v: 1248, label: "1,248GB", tone: green }
foot: DC500R은 0.5 DWPD, DC500M은 1.3 DWPD입니다.
```

하루 480GB라면 DC500R의 수치와 딱 맞습니다. 그런데 매주 일요일에만 큰 파일을 몰아서 쓴다면 평일 하루만 재서는 그 양이 빠집니다. 이럴 때는 일주일 동안 늘어난 값을 7로 나눕니다.

큰 파일을 복사하다가 중간에 속도가 뚝 떨어진다면 수명보다 먼저 살펴볼 게 있습니다. 일부 제품은 셀 하나에 1비트씩만 써서 데이터를 빠르게 받아 둡니다. 이 공간을 SLC 캐시라고 합니다. 캐시가 꽉 차면 쓰기 속도가 떨어질 수 있습니다.

소비자용과 서버용을 견줄 때는 정전 보호 기능도 봅니다. 그림의 두 서버용 제품에는 전기를 잠깐 저장해 두는 콘덴서가 있습니다. 전원이 끊겨도 SSD가 이미 받아 둔 데이터를 낸드 플래시에 마저 쓸 수 있습니다.

> [!WARNING]
> 같은 날 같은 모델 두 개를 달고 양쪽에 똑같은 데이터를 쓰면 비슷한 시기에 닳을 수 있습니다. 한쪽에 수명 경고가 뜨면 다른 쪽의 `Percentage Used`와 `Available Spare`도 함께 확인합니다.
