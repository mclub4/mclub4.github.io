---
title: "10G 포트에 꽂을 모듈과 케이블은 어떻게 고를까"
description: "SFP+, SFP28, QSFP28 포트의 속도와 케이블 종류별 연결 거리를 비교하고 ethtool -m으로 광 세기와 온도가 경고 기준에 가까운지 확인합니다."
category: hardware
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "SFP+는 10G, SFP28은 25G, QSFP28은 25G 레인 네 개를 묶은 100G 포트입니다. 랜선 대신 모듈이나 모듈 일체형 케이블을 꽂습니다."
  - "같은 랙 안에서는 구리 케이블인 DAC를 씁니다. 10G 기준으로 수백 미터까지는 SR 모듈과 멀티모드 광케이블을 쓰고, 25G에서는 거리가 더 짧아집니다. 거리가 킬로미터 단위라면 LR 모듈과 싱글모드 광케이블을 씁니다."
  - "디지털 진단 기능이 있는 광 모듈이라면 서버에서 `sudo ethtool -m`으로 송수신 광 세기와 온도를 읽고 모듈에 저장된 경고 기준과 비교합니다."
tags: [SFP+, SFP28, QSFP28, DAC, 광 모듈, ethtool]
needs: [lan-cable]
next: [lacp-bond, lldp-port]
sources:
  - { t: "Cisco 10GBASE SFP+ 모듈 데이터시트, 모듈별 거리와 DAC, AOC 길이", u: "https://www.cisco.com/c/en/us/products/collateral/interfaces-modules/transceiver-modules/data_sheet_c78-455693.html" }
  - { t: "Cisco 25GBASE SFP28 모듈 데이터시트", u: "https://www.cisco.com/c/en/us/products/collateral/interfaces-modules/transceiver-modules/datasheet-c78-736950.html" }
  - { t: "Cisco 100GBASE QSFP-100G 모듈 데이터시트", u: "https://www.cisco.com/c/en/us/products/collateral/interfaces-modules/transceiver-modules/datasheet-c78-736282.html" }
  - { t: "NVIDIA Cumulus Linux 5.19 문서, ethtool -m 출력 예", u: "https://docs.nvidia.com/networking-ethernet-software/cumulus-linux-519/Monitoring-and-Troubleshooting/Troubleshooting-Network-Interfaces/Monitoring-Interfaces-and-Transceivers-with-ethtool/" }
  - { t: "Linux v6.12 문서, ixgbe 드라이버의 allow_unsupported_sfp", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/device_drivers/ethernet/intel/ixgbe.rst#L260-L266" }
---

새 서버의 10G 네트워크 카드에는 랜선을 꽂을 곳이 없습니다. 대신 네모난 슬롯이 두 개 보입니다. 스위치에도 같은 모양의 슬롯이 줄지어 있습니다. 쇼핑몰에서 "10G 케이블"을 검색하면 DAC, AOC, SR, LR이 나오는데, 어느 걸 사야 할까요?

## 포트 규격을 보면 속도를 알 수 있습니다

네모난 슬롯은 모듈을 꽂는 포트입니다. 모듈은 전기 신호를 케이블에 맞는 신호로 바꾸는 작은 부품입니다.

SFP+, SFP28, QSFP28은 포트의 모양과 속도를 정하는 규격입니다. 신호를 보내는 경로와 받는 경로를 한 쌍으로 묶어 레인(lane)이라고 합니다.

| 포트 | 속도 | 레인 구성 |
|---|---|---|
| SFP+ | 10Gb/s | 10G 한 개 |
| SFP28 | 25Gb/s | 25G 한 개 |
| QSFP28 | 100Gb/s | 25G 네 개 |

QSFP28 포트 하나에는 25G 레인이 네 개 있습니다. 그래서 [Cisco 100G 데이터시트](https://www.cisco.com/c/en/us/products/collateral/interfaces-modules/transceiver-modules/datasheet-c78-736282.html)에는 100G 포트 하나를 25G 포트 네 개에 잇는 갈래 케이블도 있습니다.

## 두 장비 사이의 거리에 맞춰 케이블을 고릅니다

같은 랙 안에서 서버와 스위치를 연결할 때는 **DAC**(Direct Attach Copper)로 충분합니다. DAC는 양쪽 끝에 모듈 모양의 커넥터가 달린 구리 케이블입니다. 전기 신호를 그대로 보냅니다.

서로 다른 랙에 있는 장비를 연결할 때는 **AOC**(Active Optical Cable)를 쓸 수 있습니다. AOC는 양 끝 머리 안에서 전기를 빛으로 바꾸는 광케이블 일체형입니다. DAC보다 멀리 갑니다.

광 모듈과 광케이블을 따로 살 때는 거리에 따라 조합을 고릅니다. 아래 거리는 10G 기준입니다.

- 랙 사이 거리가 수백 미터 이내라면 SR 모듈과 멀티모드 광케이블을 씁니다. OM3와 OM4는 멀티모드 광케이블의 등급입니다.
- 건물 사이의 거리가 킬로미터 단위라면 LR 모듈과 싱글모드 광케이블을 씁니다.

아래 그림은 [Cisco 10G SFP+ 데이터시트](https://www.cisco.com/c/en/us/products/collateral/interfaces-modules/transceiver-modules/data_sheet_c78-455693.html)에 나온 최대 연결 거리를 종류별로 보여 줍니다.

```bars
title: 10G SFP+에서 종류별 최대 거리
scale: log
rows:
  - { t: 수동 DAC, v: 5, label: 5m, tone: brown }
  - { t: AOC, v: 10, label: 10m, tone: orange }
  - { t: SR + OM3, v: 300, label: 300m, tone: blue }
  - { t: SR + OM4, v: 400, label: 400m, tone: blue }
  - { t: LR + 싱글모드, v: 10000, label: 10km, tone: green }
```

같은 광케이블이라도 속도가 높아지면 최대 연결 거리가 짧아집니다. OM4에 10G SR 모듈을 쓰면 최대 400m, [25G SR 모듈](https://www.cisco.com/c/en/us/products/collateral/interfaces-modules/transceiver-modules/datasheet-c78-736950.html)을 쓰면 최대 100m까지 연결할 수 있습니다.

양쪽 장비에는 같은 종류의 광 모듈을 꽂습니다. Cisco 문서에 따르면 SR은 파장이 850nm인 빛을, LR은 1310nm인 빛을 씁니다. 광케이블 종류도 달라서 한쪽에 SR을, 다른 쪽에 LR을 꽂아 연결할 수 없습니다.

## 광 세기와 온도를 경고 기준과 비교합니다

디지털 진단 기능(DDM 또는 DOM)이 있는 광 모듈은 보내고 받는 빛의 세기와 모듈 온도를 스스로 잽니다. 서버에서 관리자 권한으로 `ethtool -m`을 실행하면 측정값을 볼 수 있습니다. [ethtool v7.2 소스](https://git.kernel.org/pub/scm/network/ethtool/ethtool.git/tree/sfpid.c?h=v7.2#n575)는 모듈이 진단 기능을 알리지 않으면 측정값을 읽지 않습니다. 이때 출력에는 모듈 정보만 있고 광 세기와 온도 줄이 없습니다.

아래는 [NVIDIA 문서](https://docs.nvidia.com/networking-ethernet-software/cumulus-linux-519/Monitoring-and-Troubleshooting/Troubleshooting-Network-Interfaces/Monitoring-Interfaces-and-Transceivers-with-ethtool/)에 나온 1G 모듈의 출력 중 일부입니다. SFP+ 모듈도 출력 형식은 같습니다.

```console
$ sudo ethtool -m eth2
        Identifier                                : 0x03 (SFP)
        Transceiver type                          : Ethernet: 1000BASE-SX
...
        Laser output power                        : 0.3186 mW / -4.97 dBm
        Receiver signal average optical power     : 0.3195 mW / -4.96 dBm
        Module temperature                        : 41.70 degrees C / 107.05 degrees F
...
        Laser rx power low warning                : Off
...
        Module temperature high warning threshold : 85.00 degrees C / 185.00 degrees F
...
        Laser rx power low warning threshold      : 0.0200 mW / -16.99 dBm
```

`Laser output power`는 보내는 빛의 세기입니다. `Receiver signal average optical power`는 받는 빛의 평균 세기입니다. DAC는 빛을 쓰지 않으므로 보통 이 두 항목이 없습니다.

빛의 세기는 mW와 dBm 두 단위로 표시합니다. dBm은 1mW를 0dBm으로 놓은 로그 눈금입니다. ethtool은 10 × log10(mW)로 dBm 값을 구합니다. 위 예에서 받는 빛의 세기는 0.3195mW입니다. dBm으로 바꾸면 10 × log10(0.3195) = -4.96dBm입니다.

모듈에는 경고 기준값(`threshold`)도 저장돼 있습니다. 이 모듈의 수신 광 세기 경고 기준은 -16.99dBm입니다. 현재 값은 -4.96dBm이므로 경고 기준까지 약 12dB의 여유가 있습니다. 수신 광 세기 경고(`Laser rx power low warning`)도 `Off`입니다.

dB는 두 세기의 비율을 로그 눈금으로 나타낸 단위입니다. 빛의 세기가 절반으로 줄면 10 × log10(0.5) = -3.01이므로 약 3dB 낮아집니다.

모듈 온도는 41.70°C로 고온 경고 기준인 85°C보다 낮습니다.

받는 빛의 세기가 경고 기준에 가까우면 반대편 장비에서 보내는 빛의 세기를 확인합니다. 보내는 쪽이 정상이면 커넥터를 청소하거나 케이블을 바꿉니다. 그런 다음 서버에서 같은 명령으로 다시 잽니다.

## 모듈을 사기 전에 호환 목록을 확인합니다

> [!WARNING]
> 인증된 모듈만 지원하는 장비도 있습니다. 맞지 않는 모듈을 꽂으면 링크가 올라오지 않거나 드라이버가 포트를 쓰지 않습니다.

Linux의 Intel ixgbe 드라이버가 한 예입니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/device_drivers/ethernet/intel/ixgbe.rst#L35-L43)에 따르면 일부 82599 카드는 호환 목록에 있는 Intel 모듈과 DAC만 지원합니다.

목록에 없는 모듈을 꽂으면 커널 로그에 `unsupported SFP+`가 들어간 오류가 남습니다. 서버에서 `sudo dmesg | grep -i sfp`를 실행해 이 문구를 찾습니다.

목록에 없어도 드라이버가 인식하는 종류의 모듈이라면 `allow_unsupported_sfp=1` 옵션으로 사용할 수 있습니다. 대신 드라이버가 [시험하지 않은 모듈](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/ixgbe/ixgbe_phy.c#L1792-L1794)이라 동작이 불안정하거나 모듈과 카드가 손상될 수 있다고 경고합니다. 모듈을 살 때는 카드 제조사와 스위치 제조사의 호환 목록을 모두 확인하는 편이 안전합니다.
