---
title: "같은 날 넣은 SSD가 같은 날 한꺼번에 멈춘 이유"
description: "전원을 켠 지 32,768시간이 되면 멈추는 SAS SSD 펌웨어 결함을 보고, RAID가 동시 고장을 막지 못하는 이유와 전원 켠 시간을 읽는 법을 정리합니다."
category: hardware
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "HPE는 2019년 11월, 펌웨어가 HPD8보다 이전인 SAS SSD 19개 모델이 전원을 켠 지 32,768시간에 멈춘다고 공지했습니다. 멈춘 SSD와 데이터는 복구할 수 없습니다."
  - "같은 날 사용을 시작한 디스크는 거의 같은 시각에 그 시간에 닿습니다. RAID가 견딜 수 있는 수보다 많이 멈추면 백업에서 되살려야 합니다."
  - "smartctl로 전원 켠 시간과 펌웨어 판을 읽어 제조사 공지와 대조하고, 공지가 권하는 펌웨어로 한 대씩 올린 뒤 판을 다시 확인합니다."
tags: [SSD, 펌웨어, 전원 켠 시간, smartctl, RAID, SAS]
needs: [raid-not-backup]
next: [smart-check, ssd-lifespan, raid-rebuild]
sources:
  - { t: "HPE 고객 공지 a00092491en_us, 32,768시간에 멈추는 SAS SSD와 HPD8 펌웨어", u: "https://support.hpe.com/hpesc/public/docDisplay?docId=a00092491en_us" }
  - { t: "HPE 고객 공지 a00097382en_us, 40,000시간에 멈추는 SAS SSD와 HPD7 펌웨어", u: "https://support.hpe.com/hpesc/public/docDisplay?docId=a00097382en_us" }
  - { t: "smartmontools 7.5 소스, SAS 장치의 전원 켠 시간과 Revision 출력", u: "https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/scsiprint.cpp" }
  - { t: "smartmontools 7.5 매뉴얼 원본, smartctl(8)의 -d cciss,N", u: "https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/smartctl.8.in" }
---

서버 한 대에 SAS SSD 네 개를 RAID 5로 묶어 4년 가까이 썼습니다. 어느 날 몇 분 사이에 SSD 네 개가 모두 응답을 멈춥니다. RAID 컨트롤러는 논리 드라이브 전체를 실패로 표시합니다. 네 개 모두 같은 날 설치한 SSD입니다.

RAID 5는 디스크 하나의 고장까지 견딥니다. RAID 수준별로 견디는 고장 수는 [RAID를 해 뒀는데 왜 백업이 또 필요할까](/posts/raid-not-backup/)에서 다뤘습니다.

## 제조사 공지에 멈추는 시각이 적혀 있습니다

HPE는 2019년 11월 22일 고객 공지를 냈습니다. 펌웨어는 디스크 안에서 도는 프로그램입니다. 공지에 따르면 펌웨어가 HPD8보다 이전인 일부 SAS SSD는 전원을 켠 시간이 32,768시간에 이르면 멈춥니다. 공지 범위에 든 모델 번호는 19개입니다.

32,768시간은 3년 270일 8시간입니다. 공지는 멈춘 뒤에는 SSD도 데이터도 복구할 수 없다고 적었습니다. 같은 시기에 사용을 시작한 SSD는 거의 동시에 멈출 가능성이 높다는 문장도 있습니다. HPE는 SSD 제조사에게서 이 결함을 통보받았다고 밝혔습니다.

2020년 3월 20일에는 다른 모델이 40,000시간에 멈춘다는 공지가 또 나왔습니다. 고칠 펌웨어는 HPD7입니다. HPE는 증상은 비슷하지만 앞의 결함과 관계없다고 했습니다. HPE만의 문제가 아니라 같은 SSD를 산 다른 제조사와 고객에게도 해당할 수 있다고 덧붙였습니다.

## 32,768은 2의 15제곱입니다

공지에는 원인이 적혀 있지 않습니다. 다만 숫자를 보면 짐작할 수 있습니다. 부호 있는 16비트 정수는 맨 왼쪽 비트로 음수와 양수를 나눕니다. 그래서 가장 큰 값이 32,767입니다.

```bits
title: 부호 있는 16비트 정수에 32,768을 넣으면
rows:
  - label: "32,767"
    cells: [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
    groups:
      - { n: 1, t: 부호 0, tone: green }
      - { n: 15, t: 모두 1, tone: green }
  - label: "한 시간 뒤"
    cells: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    groups:
      - { n: 1, t: 부호 1, tone: red }
      - { n: 15, t: 모두 0, tone: red }
foot: 부호 있는 정수로 읽으면 -32,768입니다. 공지가 밝힌 원인은 아닙니다.
```

시간을 세는 칸이 이런 형식이었다면 한 시간 뒤 값이 음수가 됩니다. 이 짐작이 맞는지는 공지로 확인할 수 없습니다. 확실한 것은 멈추는 시각이 전원을 켠 시간으로 정해진다는 점입니다.

## 같은 날 넣으면 같은 날 닿습니다

보통 디스크는 저마다 다른 때에 고장 납니다. 이 결함은 그렇지 않습니다. 같은 날 설치해 계속 켜 둔 디스크는 전원 켠 시간이 거의 같습니다. 그래서 거의 같은 시각에 함께 멈춥니다.

```spans
title: 두 개짜리 RAID 1에서 SSD가 멈추는 시각
axis: { from: 0, to: 45000, step: 15000 }
rows:
  - t: A(같은 날)
    bars: [{ from: 0, to: 32768, t: "32,768시간에 멈춤", tone: red }]
  - t: B(같은 날)
    bars: [{ from: 0, to: 32768, t: 같은 시각에 멈춤, tone: red }]
  - t: C(1년 뒤)
    bars: [{ from: 8760, to: 41528, t: "41,528시간까지 돎", tone: green }]
foot: 가로축은 전원 켠 시간입니다. 계속 켜 둔 경우이고, 1년은 8,760시간으로 셌습니다.
```

A와 B로 묶었다면 RAID 1도 데이터를 잃습니다. A와 C로 묶었다면 A가 멈춘 뒤 C로 계속 읽습니다. C는 `8,760 + 32,768 = 41,528`시간에 닿으니 그 전에 고칠 시간이 있습니다. HPE 공지도 RAID가 견디는 수보다 많이 멈추면 백업에서 되살려야 한다고 적었습니다.

그래서 한 RAID 묶음에 설치 시기나 펌웨어가 다른 디스크를 섞기도 합니다. 섞을 때는 컨트롤러가 그 조합을 지원하는지 먼저 확인합니다. 섞는다고 결함이 고쳐지지는 않습니다.

## 전원 켠 시간은 smartctl로 읽습니다

smartctl은 디스크가 스스로 기록한 상태를 읽는 도구입니다. 서버에서 SAS SSD의 전원 켠 시간을 봅니다. smartmontools 7.5 소스의 출력 형식에 맞춘 예시이고 숫자는 예로 넣었습니다.

```console
$ sudo smartctl -A /dev/sda | grep 'power on time'
Accumulated power on time, hours:minutes 30000:00
```

`32,768 - 30,000 = 2,768`시간이 남았습니다. 24로 나누면 약 115일입니다. SAS 장치는 이 값을 담은 로그 페이지를 지원할 때만 이 줄이 나옵니다. 안 나오면 제조사 도구로 봅니다. HPE 공지는 Smart Storage Administrator를 안내합니다.

디스크가 HPE Smart Array 컨트롤러 뒤에 있으면 장치 이름만으로는 읽지 못할 수 있습니다. 리눅스 hpsa 드라이버라면 [smartctl(8)](https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/smartctl.8.in)대로 `-d cciss,0 /dev/sg2`처럼 디스크 번호를 붙입니다.

디스크가 여러 개면 서버에서 JSON으로 한꺼번에 봅니다. smartmontools 소스에서 시간은 SATA, SAS, NVMe 모두 `power_on_time.hours`에 들어갑니다. 펌웨어 판은 SATA와 NVMe가 `firmware_version`, SAS가 `scsi_revision`에 씁니다. 장치 이름은 자기 서버에 맞게 바꿉니다.

```bash
for dev in /dev/sda /dev/sdb /dev/sdc /dev/sdd; do
  sudo smartctl -j -i -A "$dev" |
    jq -r --arg d "$dev" \
      '[$d, .model_name, (.firmware_version // .scsi_revision), .power_on_time.hours] | @tsv'
done
```

한 줄에 장치, 모델, 펌웨어 판, 시간이 나옵니다. 모델과 판을 제조사 공지의 표와 대조합니다. 외장 저장 장치의 디스크는 따로 확인하라고 공지에 적혀 있습니다.

## 공지가 권하는 펌웨어로 올립니다

HPE 공지의 해결책은 HPD8로 올리는 것입니다. Gen9와 Gen10 서버는 입출력이 적을 때 켠 채로 올리기를 권하고, 대부분 재부팅이 필요 없습니다. Gen8 서버는 재부팅해야 합니다. Smart Array 컨트롤러가 HBA 모드나 Zero Memory 모드이면 서버를 켠 채로는 올릴 수 없습니다.

> [!WARNING]
> 올리기 전에 백업을 확인하고 RAID가 정상인지 봅니다. 위 반복문의 출력도 저장해 두고 올린 뒤의 판과 대조합니다. 디스크 하나나 서버 한 대에 먼저 올리고 확인한 뒤 다음으로 넘어갑니다. 한꺼번에 올리다 문제가 생기면 묶음 전체가 위험합니다.

하나를 올린 뒤 서버에서 펌웨어 판을 다시 읽습니다. 출력 형식은 smartmontools 7.5 소스를 따랐고, 판 이름은 공지에 나온 값입니다.

```console
$ sudo smartctl -i /dev/sda | grep '^Revision'
Revision:             HPD8
```

공지를 놓치지 않으려면 쓰고 있는 디스크의 모델과 펌웨어 판 목록을 두고 제조사 공지와 정기적으로 대조합니다. HPE 공지에는 InfoSight for Servers가 해당 고객에게 경고를 보내는 기능이 있다고 적혀 있습니다.
