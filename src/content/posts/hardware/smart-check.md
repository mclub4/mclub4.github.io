---
title: "SMART가 PASSED인 디스크도 곧 고장 날 수 있을까"
description: "smartctl -H 결과가 PASSED여도 재할당 섹터나 대기 섹터, 읽지 못한 섹터가 늘면 교체를 준비합니다. HDD와 NVMe에서 확인할 항목을 짚어 봅니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "ATA 디스크에서 smartctl -H는 디스크가 계산한 정규화 값이 기준선 이하로 떨어졌는지만 확인합니다. 결과가 PASSED여도 5번, 197번, 198번 속성의 원값이 늘고 있으면 교체를 준비하고, 0보다 크면 더 자주 지켜봅니다."
  - "NVMe에는 속성 표가 없습니다. -H는 Critical Warning만 확인하므로 Media and Data Integrity Errors는 따로 확인합니다."
  - "대규모 운영 통계를 보면 고장 난 HDD의 23~36%는 조사한 SMART 값이 모두 0이었습니다. SMART는 백업과 RAID를 대신할 수 없습니다."
tags: [SMART, smartctl, smartd, 재할당 섹터, NVMe, 자가 시험]
needs: [disk-interfaces, ssd-lifespan]
next: [raid-rebuild, ssd-firmware-hours]
sources:
  - { t: "smartmontools 7.5 매뉴얼 원본, smartctl(8)의 -H, -A, -t", u: "https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/smartctl.8.in" }
  - { t: "smartmontools 7.5 매뉴얼 원본, smartd.conf(5)의 대기 섹터와 오프라인 불량 섹터", u: "https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/smartd.conf.5.in" }
  - { t: "smartmontools Bad block HOWTO (2007년 판, Debian smartmontools 7.5-2 패키지에 든 사본)", u: "https://salsa.debian.org/debian/smartmontools/-/blob/debian/7.5-2/debian/badblockhowto.html" }
  - { t: "Google, Failure Trends in a Large Disk Drive Population (FAST '07)", u: "https://www.usenix.org/legacy/events/fast07/tech/full_papers/pinheiro/pinheiro.pdf" }
  - { t: "Backblaze, What S.M.A.R.T. Hard Drive Errors Actually Tell Us About Failures", u: "https://www.backblaze.com/blog/what-smart-stats-indicate-hard-drive-failures/" }
---

새벽에 `smartd`가 보낸 메일에 `Device: /dev/sda [SAT], Self-Test Log error count increased from 0 to 1`이라고 적혀 있습니다. 디스크의 자가 시험 기록에 오류가 하나 늘었다는 뜻입니다. 그런데 동료는 `smartctl -H` 결과가 PASSED라며 그냥 두자고 합니다.

SMART는 디스크가 스스로 상태를 기록하고 알려 주는 기능입니다. smartmontools의 `smartctl`로 이 기록을 읽습니다. `smartd`는 기록을 주기적으로 확인해 변화를 알립니다.

메일의 `[SAT]`는 리눅스가 SCSI 장치로 보여 주는 SATA 디스크에 ATA 명령을 감싸 보냈다는 표시입니다. 이 글은 SATA와 NVMe만 다룹니다.

## 자가 시험 기록에 읽기 실패가 남았습니다

서버에서 자가 시험 기록을 봅니다. 아래는 smartmontools 문서 [Bad block HOWTO](https://salsa.debian.org/debian/smartmontools/-/blob/debian/7.5-2/debian/badblockhowto.html)에 나온 출력입니다. 장치 이름은 `/dev/hda`에서 `/dev/sda`로 바꿨습니다. 원문에 16진수로 적힌 섹터의 논리 주소(LBA) `0x016561e9`는 smartctl 7.5처럼 10진수로 표시했습니다.

```console
$ sudo smartctl -l selftest /dev/sda
...
Num  Test_Description    Status                  Remaining  LifeTime(hours)  LBA_of_first_error
# 1  Extended offline    Completed: read failure       90%       217         23421417
```

긴 시험(`Extended offline`)에서 처음 읽지 못한 섹터는 23,421,417번입니다. 남은 비율(`Remaining`)이 90%이므로 시험을 10%쯤 진행하다가 멈췄습니다.

같은 서버에서 SMART 속성 표를 봅니다. 같은 문서의 `smartctl -A` 출력에서 필요한 행과 열만 추렸습니다.

```console
$ sudo smartctl -A /dev/sda |
  awk '$1=="ID#" || $1==5 || $1==197 || $1==198 {print $1,$2,$4,$6,$10}' | column -t
ID#  ATTRIBUTE_NAME          VALUE  THRESH  RAW_VALUE
5    Reallocated_Sector_Ct   100    005     0
197  Current_Pending_Sector  100    000     1
198  Offline_Uncorrectable   100    000     1
```

세 속성의 원값(`RAW_VALUE`)은 디스크가 센 섹터 수입니다. 제조사 펌웨어가 원값을 1~254 사이로 환산한 값이 정규화 값(`VALUE`)입니다. `THRESH`는 고장을 판단하는 기준선입니다.

## 읽기 오류가 있는데도 왜 PASSED가 나올까요?

[smartctl(8)](https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/smartctl.8.in)에 따르면 ATA 디스크의 `-H`는 SMART RETURN STATUS 명령의 결과를 보여 줍니다. 디스크는 자체 기준에 따라 성공 또는 실패로 답합니다.

매뉴얼은 `Pre-fail` 속성의 `VALUE`가 `THRESH` 이하로 떨어지면 고장이 임박했다고 설명합니다. 디스크가 실패로 답하면 `smartctl`은 24시간 안에 고장 날 수 있다고 경고합니다.

표에서 세 속성의 `VALUE`는 모두 100으로 기준선보다 높습니다. 그래서 PASSED가 나올 수 있습니다. **하지만 197번과 198번의 원값은 1입니다.** 디스크가 읽지 못한 섹터가 하나 있습니다.

디스크는 섹터마다 데이터와 함께 오류 정정 부호(ECC)를 저장합니다. 읽을 때는 ECC로 오류를 찾고 일부는 고칩니다.

섹터 하나를 읽지 못하면 먼저 197번 원값이 늘고, 5번은 그 자리에 쓰기가 들어와야 바뀝니다. [smartd.conf(5)](https://github.com/smartmontools/smartmontools/blob/RELEASE_7_5/smartmontools/smartd.conf.5.in)의 설명을 그림으로 옮겼습니다.

```flow
title: 섹터 하나를 읽지 못했을 때
steps:
  - t: 읽기 실패
    d: 저장된 데이터의 ECC가 맞지 않습니다
    tone: red
  - t: 197 대기 섹터
    d: 원값이 1 늘고 다음 쓰기를 기다립니다
    tone: orange
    next: 같은 자리에 쓰기
  - t: 5 재할당
    d: 예비 섹터로 바꾸면 1 늘고 197은 줄어듭니다
    tone: blue
```

디스크가 불량으로 표시한 뒤 재할당을 기다리는 섹터가 대기 섹터(197번)입니다. 이곳에 데이터를 새로 쓰면 디스크가 불량 섹터를 예비 섹터로 교체합니다. 이를 재할당이라고 합니다. 다시 읽는 데 성공하면 재할당 없이 대기 목록에서 빠지기도 합니다.

HOWTO에서 이 섹터에 0을 쓴 뒤의 표를 보면 5번은 1로 늘고 197번은 0으로 줄어듭니다.

198번은 디스크가 오프라인 검사나 자가 시험에서 읽지 못한 섹터 수입니다. HOWTO의 예에서 이 값은 다음 긴 시험을 통과한 뒤에야 0으로 줄어듭니다.

> [!WARNING]
> 섹터를 다시 쓰면 그 자리의 데이터가 사라집니다. 백업이 있고 그 섹터가 어느 파일에 속하는지 확인한 경우가 아니라면 디스크를 직접 고치지 말고 교체를 준비합니다.

## 원값이 늘면 교체를 준비합니다

원값이 0보다 크다고 곧바로 고장 나지는 않지만 고장 위험은 높아집니다.

Google은 소비자용 ATA HDD 10만 대 이상을 분석했습니다. 처음 섹터를 재할당한 디스크는 그렇지 않은 디스크보다 60일 안에 고장 날 확률이 14배 넘게 높았습니다.

Backblaze는 HDD 67,814대에서 5번, 187번, 188번, 197번, 198번 속성을 조사했습니다.

```bars
title: 다섯 속성 중 하나라도 원값이 0보다 큰 HDD의 비율
rows:
  - { t: 고장 난 디스크, v: 76.7, label: 76.7%, tone: red }
  - { t: 돌고 있는 디스크, v: 4.2, label: 4.2%, tone: green }
foot: Backblaze 자료, 속성 5, 187, 188, 197, 198 기준
```

Backblaze 조사에서 고장 난 디스크의 23.3%는 다섯 원값이 모두 0이었습니다. Google 조사에서는 고장 난 디스크 중 온도를 뺀 모든 SMART 값이 0인 비율이 36%를 넘었습니다.

원값이 늘면 교체를 준비하고, 0보다 크면 더 자주 지켜봅니다. 모두 0이어도 고장 날 수 있으므로 백업을 미루지 않습니다.

## NVMe에서는 경고와 오류 횟수를 따로 확인합니다

NVMe SSD에는 HDD와 같은 속성 표가 없습니다. 대신 SMART / Health Information 기록에 정해진 항목이 있습니다. smartctl(8)에 따르면 NVMe에서 `-H`는 이 중 `Critical Warning` 바이트만 읽습니다.

NVMe SSD가 달린 서버에서 건강 기록을 봅니다. 아래는 [Hetzner 문서](https://docs.hetzner.com/robot/dedicated-server/maintenance/nvme/)의 출력에서 세 줄만 추린 예입니다.

```console
$ sudo smartctl -a /dev/nvme0n1
...
SMART overall-health self-assessment test result: PASSED
...
Critical Warning:                   0x00
...
Media and Data Integrity Errors:    0
...
```

`Critical Warning`의 비트별 뜻은 [SSD 수명 글](/posts/ssd-lifespan/)에서 다뤘습니다.

[NVMe 2.4 규격](https://nvmexpress.org/wp-content/uploads/NVM-Express-Base-Specification-Revision-2.4-Ratified-2026.07.31.pdf#page=249)에 따르면 `Media and Data Integrity Errors`는 컨트롤러가 복구하지 못한 데이터 무결성 오류의 횟수입니다. ECC로 바로잡을 수 없는 오류, 데이터 손상 여부를 확인하는 CRC 검사 실패, LBA 태그 불일치가 여기에 해당합니다.

`Critical Warning`이 0이라 PASSED가 나와도 이 횟수가 늘면 HDD의 198번과 마찬가지로 교체를 준비합니다.

## 짧은 시험은 매일, 긴 시험은 매주 돌립니다

자가 시험은 디스크가 전기적·기계적 이상이 있는지, 데이터를 제대로 읽을 수 있는지 스스로 점검하는 기능입니다. ATA 디스크에서 짧은 시험은 보통 10분 안에 끝납니다. 긴 시험은 수십 분에서 몇 시간까지 걸립니다.

NVMe 규격은 짧은 시험을 2분 안에 마치도록 권장합니다. 긴 시험에 걸리는 시간은 NVMe 장치마다 따로 알려 줍니다.

Ubuntu 26.04 서버에서 `sudo cp -n /etc/smartd.conf /etc/smartd.conf.orig`로 원래 파일을 남기고 `sudoedit /etc/smartd.conf`로 엽니다. Debian과 Ubuntu 패키지의 `DEVICESCAN` 줄에는 기본으로 `-d removable -n standby -m root -M exec /usr/share/smartmontools/smartd-runner`가 들어 있습니다. 기존 옵션은 그대로 두고 `-n standby`와 `-m root` 사이에 감시 옵션을 추가합니다. 줄 끝의 `\`는 다음 줄까지 한 줄로 읽으라는 표시입니다.

```text
DEVICESCAN -d removable -n standby \
  -a -R 5! -C 197+ -U 198+ -s (S/../.././02|L/../../6/03) \
  -m root -M exec /usr/share/smartmontools/smartd-runner
```

`smartd`는 매일 새벽 2~3시 사이에 짧은 시험을, 토요일 새벽 3~4시 사이에 긴 시험을 실행합니다.

`-R 5!`는 5번 원값이 바뀌면 심각한 경고를 기록합니다. `-C 197+`와 `-U 198+`의 `+`는 지난번 확인 때보다 원값이 늘어야 알린다는 뜻입니다.

이 조건에 걸리면 `smartd`가 root에게 메일을 보냅니다. 서버에 메일 전송 설정이 있어야 합니다.

같은 서버에서 `smartd -q onecheck`를 실행합니다. 설정 오류를 알려 주고 디스크를 한 번만 검사한 뒤 끝납니다. 감시할 장치 수가 나오고 오류가 없으면 서비스가 설정을 다시 읽도록 합니다.

아래는 smartd 7.5 소스의 메시지 형식에 맞춰 작성한 예시입니다. 앞서 본 디스크 두 개를 감시하는 경우입니다.

```console
$ sudo smartd -q onecheck
...
Monitoring 1 ATA/SATA, 0 SCSI/SAS and 1 NVMe devices
...
$ sudo systemctl reload smartmontools
```

Debian과 Ubuntu 패키지에서 서비스 이름은 `smartmontools`이고 별칭은 `smartd`입니다. 되돌릴 때는 `sudo cp /etc/smartd.conf.orig /etc/smartd.conf`로 원래 파일을 덮어쓰고 같은 명령으로 다시 읽게 합니다.
