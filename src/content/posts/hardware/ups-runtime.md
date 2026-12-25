---
title: "UPS가 100분 버틴다더니 왜 서버는 20분 만에 꺼질까"
description: "부하와 배터리 상태에 따라 UPS 유지 시간이 얼마나 달라지는지 살펴보고, NUT으로 서버 종료 순서와 시점을 설정합니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "이 제품의 그래프에서는 부하가 두 배로 늘면 UPS 유지 시간이 절반보다 짧아집니다. Eaton 5PX1500RTG2의 내장 배터리만 쓸 때 그래프상 유지 시간은 150W에서 98분, 600W에서 20분입니다."
  - "제조사 그래프는 유지 시간의 대표값을 보여 줍니다. 납축전지는 오래 쓸수록 유지 시간이 짧아지고, 더운 곳에서는 수명이 더 빨리 줄어듭니다."
  - "NUT은 배터리 부족 신호를 받으면 다른 서버부터 차례로 종료하고 마지막에 UPS 출력을 끕니다. 전원이 돌아오면 UPS가 출력을 다시 켭니다. 서버가 자동으로 켜질지는 BIOS 전원 설정에 달려 있습니다."
tags: [UPS, 유지 시간, VA, 역률, NUT, upsmon]
needs: [server-anatomy]
next: [bmc-sel, raid-rebuild]
sources:
  - { t: "Eaton, 5PX1500RTG2 부하별 유지 시간 그래프", u: "https://eg.eaton.com/ups-battery-runtime/en-us/5PX1500RTG2" }
  - { t: "Schneider Electric White Paper 1, UPS 방식별 동작과 전환 시간", u: "https://download.se.com/doc/SPD_SADE-5TNM3Y_EN/WP1_V10_EN.pdf" }
  - { t: "APC FAQ FA158934, VRLA 배터리 수명과 온도", u: "https://www.se.com/my/en/faqs/FA158934/" }
  - { t: "NUT 2.8.5 문서, 배터리 부족부터 전원 복구까지의 순서", u: "https://github.com/networkupstools/nut/blob/v2.8.5/docs/config-notes.txt#L518-L607" }
  - { t: "NUT 2.8.5 매뉴얼 upsmon(8), primary와 secondary의 종료 순서", u: "https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/upsmon.txt#L396-L428" }
---

UPS(무정전 전원 장치)에 처음 연결한 서버 한 대는 150W를 썼습니다. 제조사 그래프에 나온 유지 시간은 98분이었습니다. 서버를 세 대 더 연결하니 소비 전력이 600W로 늘었습니다. 오늘 정전이 나고 20분쯤 지나자 서버가 모두 꺼졌습니다.

## 부하가 네 배면 유지 시간은 4분의 1보다 짧습니다

정전 때 UPS가 배터리로 서버를 돌릴 수 있는 시간을 유지 시간(runtime)이라고 합니다. UPS에 연결한 장비가 쓰는 전력이 부하입니다.

Eaton이 공개한 [5PX1500RTG2의 부하별 유지 시간 그래프](https://eg.eaton.com/ups-battery-runtime/en-us/5PX1500RTG2)에서 내장 배터리만 쓸 때의 값을 골랐습니다. Eaton은 실제 시간이 이 대표값에서 ±15%쯤 달라질 수 있다고 적었습니다.

| 부하 | 그래프의 유지 시간 | 150W 기준으로 반비례 계산한 시간 | UPS가 공급한 에너지 |
| --- | --- | --- | --- |
| 150W | 98분 | 98분 | 150 × 98 ÷ 60 = 245Wh |
| 300W | 45분 | 49분 | 225Wh |
| 600W | 20분 | 24.5분 | 200Wh |
| 1000W | 9분 | 14.7분 | 150Wh |

부하에 반비례한다면 600W에서 유지 시간은 98분의 4분의 1인 24.5분입니다. 그래프에서는 20분입니다.

마지막 열은 부하(W)와 유지 시간(h)을 곱한 에너지(Wh)입니다. 같은 배터리라도 빨리 방전할수록 쓸 수 있는 에너지가 줄어듭니다.

```bars
title: Eaton 5PX1500RTG2에서 꺼낸 에너지
desc: 내장 배터리만 쓸 때 그래프의 유지 시간 × 부하로 계산했습니다
rows:
  - { t: 150W로 98분, v: 245, label: 245Wh, tone: green }
  - { t: 300W로 45분, v: 225, label: 225Wh }
  - { t: 600W로 20분, v: 200, label: 200Wh, tone: orange }
  - { t: 1000W로 9분, v: 150, label: 150Wh, tone: red }
```

서버를 늘렸다면 현재 부하로 그래프를 다시 읽습니다.

## UPS 용량은 W로 비교합니다

UPS 사양서에는 정격 용량이 두 단위로 나옵니다. 전압과 전류를 곱한 값은 VA(볼트암페어)로, 실제로 쓰는 전력은 W(와트)로 나타냅니다. 둘의 비율이 역률(power factor)이며, W = VA × 역률입니다.

[Eaton 사양서](https://www.farnell.com/datasheets/3686299.pdf)를 보면 5PX1500RTG2는 1440VA/1440W입니다. APC의 [SMT1500RM2UC](https://www.se.com/us/en/product/SMT1500RM2UC/apc-smartups-line-interactive-ups-1500va-rackmount-2u-120v-6x-nema-515r-outlets-smartconnect-port-smartslot-avr-lcd/)는 1440VA/1000W입니다. 서버 부하는 W로 재고 VA와 W 한도를 모두 확인합니다.

## 오래된 배터리는 유지 시간이 짧습니다

5PX G2는 납축전지(VRLA)를 씁니다. [APC FAQ](https://www.se.com/my/en/faqs/FA158934/)에 따르면 APC 배터리 수명은 보통 3~5년입니다. 온도가 8°C 오를 때마다 수명이 절반으로 줄어듭니다. 25°C에서 4년 쓸 배터리를 33°C에서는 약 2년 씁니다.

같은 부하에서도 배터리가 오래되면 유지 시간이 줄어듭니다. 몇 년 쓴 UPS라면 그래프 대신 UPS가 계산한 남은 시간을 봅니다.

5PX G2는 [Schneider Electric White Paper 1](https://download.se.com/doc/SPD_SADE-5TNM3Y_EN/WP1_V10_EN.pdf)이 말하는 라인 인터랙티브 방식입니다. 정전 때 10ms 미만 동안 공급이 끊겼다가 배터리로 넘어갑니다.

## NUT은 어떤 순서로 서버를 끌까

NUT(Network UPS Tools)은 UPS 상태를 살피다가 배터리가 부족하면 서버를 종료합니다. UPS와 USB로 연결한 서버가 `primary`입니다. `secondary`는 같은 UPS에서 전력을 공급받고 네트워크로 UPS 상태를 전달받습니다.

primary 서버에서 UPS 상태를 봅니다. 아래는 [NUT 2.8.5 문서](https://github.com/networkupstools/nut/blob/v2.8.5/docs/config-notes.txt#L437-L487)에 실린 Eaton Ellipse MAX 1100의 출력 일부입니다.

```console
$ upsc myupsname@localhost
battery.charge: 100
battery.charge.low: 20
battery.runtime: 2525
...
ups.delay.shutdown: 20
ups.delay.start: 30
ups.load: 0
...
ups.status: OL CHRG
```

`ups.status`의 `OL`은 콘센트 전원 사용을, `CHRG`는 충전 중임을 뜻합니다. `battery.runtime`은 UPS가 계산한 남은 시간(초)입니다.

정전으로 배터리를 쓰면 `OB`, 배터리까지 부족하면 `OB LB`가 표시됩니다. `LB`를 보낼 시점은 UPS가 정합니다. NUT 문서에 따르면 잔량 기준 `battery.charge.low`나 시간 기준 `battery.runtime.low`와 관련이 있습니다.

```seq
title: NUT이 UPS 하나로 서버 두 대를 끄는 순서
actors: [UPS, primary, secondary]
msgs:
  - { from: UPS, to: primary, t: OB LB, tone: red }
  - { from: primary, to: secondary, t: FSD, d: 곧 전원을 끕니다 }
  - { note: 5초 뒤 종료, at: secondary }
  - { from: secondary, to: primary, t: 연결 끊김, dash: true }
  - { note: 최대 15초 기다리고 5초 뒤 종료, at: primary }
  - { from: primary, to: UPS, t: 출력 끄기, d: 20초 뒤 끔, tone: orange }
  - { gap: 전원이 돌아옴 }
  - { from: UPS, to: primary, t: 출력 켜기, d: 끄기 명령 30초 뒤부터 켬, tone: green }
```

[upsmon(8)](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/upsmon.txt#L396-L428)에 따르면 primary의 감시 프로그램 `upsmon`은 강제 종료 신호 FSD(forced shutdown)를 보냅니다. primary는 secondary가 연결을 끊을 때까지 기다립니다. 최대 대기 시간(`HOSTSYNC`)은 기본 15초입니다.

[upsmon.conf(5)](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/upsmon.conf.txt#L69-L86)에 따르면 각 서버는 종료 명령을 실행하기 전에 기본 5초(`FINALDELAY`)를 기다립니다. primary는 `POWERDOWNFLAG` 파일을 남깁니다. 종료 직전에 스크립트가 이 파일을 확인하고 UPS에 출력 중단 명령을 보냅니다.

그림의 20초와 30초는 각각 `ups.delay.shutdown`과 `ups.delay.start` 값입니다. [usbhid-ups 드라이버](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/usbhid-ups.txt#L88-L111)의 `offdelay`, `ondelay` 기본값과 같습니다.

명령을 받고 기다리는 사이에 전원이 돌아와도 UPS는 출력을 한 번 끕니다. 명령 후 `ondelay`가 지나고 전원이 들어와 있으면 출력을 다시 켭니다. 그래야 종료한 서버가 모두 다시 켜집니다.

## 종료 시간을 재고 배터리 부족 기준을 정합니다

기본 설정에서는 secondary가 종료를 시작하자마자 연결을 끊고 primary도 종료 절차를 이어갑니다. 그러면 오래 걸리는 secondary가 다 꺼지기 전에 UPS가 출력을 끊을 수 있습니다.

[upsmon.conf(5)](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/upsmon.conf.txt#L554-L582)의 안내대로 secondary의 `SHUTDOWNEXIT`로 연결을 끊는 시점을 늦추고 primary의 `HOSTSYNC`로 기다리는 시간을 늘립니다. 다만 [2.8.5 릴리스 노트](https://github.com/networkupstools/nut/blob/v2.8.5/NEWS.adoc#L373-L375)에 따르면 `SHUTDOWNEXIT`는 2.8.4까지 제대로 동작하지 않았습니다. 서버에서 `upsmon -V`로 버전을 확인합니다.

잔량 20%로 몇 분을 버틸지는 부하와 배터리 상태에 따라 다릅니다. 서버 종료 시간은 직접 잴 수 있으므로 남은 시간을 기준으로 삼으면 계산이 쉽습니다.

secondary의 최장 종료 시간이 120초라면 `HOSTSYNC`를 130초로 늘려 봅니다. primary의 `FINALDELAY` 5초와 종료 시간 30초를 더합니다. UPS가 출력을 끄기 전까지 20초를 더하면 총 185초입니다.

각 서버에서 `sudo cp -n /etc/nut/upsmon.conf /etc/nut/upsmon.conf.orig`로 원래 파일을 남긴 뒤 `/etc/nut/upsmon.conf`를 고칩니다. 아래 줄을 넣고, 같은 이름의 줄이 이미 있으면 값만 바꿉니다. 숫자로 쓴 `SHUTDOWNEXIT`는 `SHUTDOWNCMD`를 실행한 뒤 `upsmon`이 끝나기까지 기다리는 초입니다.

```ini
# secondary
SHUTDOWNEXIT 120
# primary
HOSTSYNC 130
```

고친 서버에서 `sudo upsmon -c reload`로 [설정을 다시 읽게](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/upsmon.txt#L41-L42) 합니다. 안 되면 매뉴얼의 RELOADING NUANCES 절을 봅니다. 되돌릴 때는 `.orig` 파일로 덮어쓰고 같은 명령을 실행합니다.

배터리 노화를 고려해 기준을 300초로 잡습니다. primary 서버의 `/etc/nut/ups.conf`에서 그 UPS 항목에 마지막 두 줄을 추가합니다. [ups.conf(5)](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/ups.conf.txt#L305-L324)의 `ignorelb` 설명을 따른 예입니다.

```ini
[myupsname]
    driver = usbhid-ups
    port = auto
    ignorelb
    override.battery.runtime.low = 300
```

`ignorelb`를 쓰면 NUT은 UPS의 `LB` 신호를 무시합니다. 남은 시간이 `battery.runtime.low`보다 짧으면 배터리가 부족하다고 판단합니다. 잔량이 `battery.charge.low`보다 낮아도 마찬가지입니다. 따라서 UPS가 남은 시간을 정확히 알려 줘야 합니다.

콘센트 전원을 쓸 때 primary 서버에서 드라이버를 재시작하고 설정값을 확인합니다. 아래는 [upsc(8)](https://github.com/networkupstools/nut/blob/v2.8.5/docs/man/upsc.txt#L62-L67)의 설명대로 값 하나만 조회한 예입니다.

```console
$ sudo upsdrvsvcctl stop myupsname
$ sudo upsdrvsvcctl start myupsname
$ upsc myupsname@localhost battery.runtime.low
300
```

[NUT FAQ](https://github.com/networkupstools/nut/blob/v2.8.5/docs/FAQ.txt#L360-L405)에 따르면 BIOS가 마지막 전원 상태를 기억하면 정상 종료한 서버는 꺼진 채로 남습니다. 전원이 돌아오면 항상 켜지도록 BIOS나 서버 관리 컨트롤러(BMC)를 설정합니다.

> [!WARNING]
> `upsmon -c fsd`와 `upsdrvctl shutdown`은 실제로 서버를 종료하고 UPS 출력을 끕니다. 먼저 `upsdrvctl -t shutdown`으로 실행할 순서만 확인합니다. 실제 종료 시험은 서비스를 옮겨 둔 점검 시간에 합니다.
