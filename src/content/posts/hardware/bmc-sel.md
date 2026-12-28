---
title: "새벽에 서버가 재부팅된 이유를 BMC 기록에서 찾는 법"
description: "ipmitool과 Redfish로 BMC의 시계와 SEL의 남은 공간을 확인하고, 운영체제 로그가 끊긴 뒤 SEL에 남은 전원, 온도, 전압, watchdog 기록을 읽습니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "운영체제가 멈추면 저널도 끊깁니다. 관리용 컴퓨터에서 `ipmitool ... -Z sel elist`로 BMC 기록을 UTC 기준으로 읽고 저널과 대조합니다."
  - "`Watchdog2 ... Hard reset`은 운영체제가 watchdog 타이머를 제때 되돌리지 못해 BMC가 서버를 리셋했다는 뜻입니다."
  - "기록 공간이 가득 차면 새 기록을 버리는 장비도 있습니다. `sel info`의 `Overflow`와 Redfish의 `OverWritePolicy`를 확인하고 SEL을 지우기 전에 기록을 파일로 저장합니다."
tags: [BMC, SEL, ipmitool, Redfish, watchdog, 재부팅]
needs: [bmc]
next: [ecc-events, ups-runtime, kdump-crash]
sources:
  - { t: "ipmitool 1.8.19 소스, sel elist 한 줄의 출력 형식", u: "https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_sel.c#L1769-L2012" }
  - { t: "ipmitool 1.8.19 소스, ipmievd의 SEL 사용률과 overflow 경고", u: "https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/src/ipmievd.c#L576-L620" }
  - { t: "Linux v6.12 문서, IPMI 드라이버의 panic_op와 watchdog", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/ipmi.rst" }
  - { t: "DMTF Redfish 2026.2 예제 데이터, SEL LogService와 기록", u: "https://github.com/DMTF/Redfish-Publications/blob/2026.2/mockups/public-catfish/Systems/1/LogServices/SEL/index.json" }
  - { t: "systemd 매뉴얼 systemd-system.conf(5), RuntimeWatchdogSec", u: "https://www.freedesktop.org/software/systemd/man/latest/systemd-system.conf.html" }
---

새벽 3시 14분에 서버가 다시 켜졌다는 알림이 옵니다. 서버에서 [이전 부팅의 저널](/posts/journal-boots/)을 열어 보니 3시 11분 58초에 기록이 끊겼습니다. 종료 기록도 없습니다.

운영체제가 멈추면 저널도 끊깁니다. 이때는 메인보드에 달린 작은 컴퓨터인 [BMC](/posts/bmc/)가 따로 남긴 시스템 이벤트 로그(SEL, System Event Log)를 봅니다.

## 시간대부터 맞춥니다

SEL의 시각은 1970년부터 지난 시간을 초로 나타낸 값입니다. ipmitool은 이 값을 [UTC로 보고](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_sel.c#L2750-L2786) 관리용 컴퓨터의 시간대로 바꿔 보여 줍니다. 저널과 대조할 때는 `-Z`로 시간대를 UTC(협정 세계시)로 고정합니다.

관리용 컴퓨터에서 최근 기록 두 개를 읽습니다. ipmitool 1.8.19 형식에 맞춘 예시로, 센서 이름은 장비마다 다릅니다.

```console
$ LC_ALL=C ipmitool -I lanplus -H 192.0.2.10 -U app -Z sel elist last 2
  39 | 12/02/26 | 07:30:15 GMT | Power Supply PSU2 | Presence detected | Asserted
  3a | 12/24/26 | 18:12:07 GMT | Watchdog2 OS Watchdog | Hard reset | Asserted
```

`LC_ALL=C`는 날짜를 월/일/연도 순으로 표시합니다. `-Z`를 쓰면 [glibc](https://sourceware.org/git/?p=glibc.git;a=blob;f=time/tzset.c;hb=glibc-2.43#l599)가 UTC에 붙이는 이름인 `GMT`가 나옵니다.

UTC에 9시간을 더하면 12월 24일 18시 12분 7초는 한국 시각으로 12월 25일 3시 12분 7초입니다. 저널이 끊긴 지 9초 뒤입니다.

```timeline
title: 같은 새벽을 두 시계로 본 순서
events:
  - at: "03:11:58 KST (18:11:58 UTC)"
    t: 저널의 마지막 기록
    d: 종료 기록 없이 끊깁니다
  - at: "03:12:07 KST (18:12:07 UTC)"
    t: SEL에 Watchdog2 Hard reset
    tone: red
  - at: "03:14 KST"
    t: 다시 켜졌다는 알림
    tone: green
```

BMC 시계가 틀리면 이 계산도 소용없습니다. 관리용 컴퓨터에서 `-Z sel time get`과 `date -u`를 연달아 실행해 두 시계의 차이를 확인합니다.

시각 대신 `Pre-Init`이 나오기도 합니다.

```text
  3b |  Pre-Init  |0000000012| Watchdog2 OS Watchdog | Hard reset | Asserted
```

ipmitool은 시각 값이 0x20000000(536,870,912초, 약 17년)보다 작으면 이렇게 표시합니다. 옆의 숫자는 BMC가 켜진 뒤 경과한 초를 뜻합니다. 이때는 앞뒤 기록으로 시점을 짐작합니다.

## 센서와 설명 문구로 원인을 좁힙니다

설명 문구는 [ipmitool의 이벤트 설명 표](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/include/ipmitool/ipmi_sel.h#L149-L475)에 있는 그대로입니다. 재부팅 원인을 찾을 때 자주 보는 것만 골랐습니다.

| 설명 문구 | 센서 종류 | 뜻 | 이어서 볼 곳 |
|---|---|---|---|
| `Power Supply AC lost` | Power Supply | 전원 공급 장치의 교류 입력이 끊김 | [무정전 전원 장치(UPS)](/posts/ups-runtime/)와 전원 분배 장치(PDU) 기록 |
| `AC lost`, `Power off/down` | Power Unit | 서버 전체의 전원이 끊기거나 꺼짐 | 같은 시각의 UPS 기록 |
| `Upper Critical going high` | Temperature | 온도가 위험 기준을 넘음 | 팬 기록, 주변 온도 |
| `Lower Critical going low` | Voltage | 전압이 위험 기준 아래로 내려감 | 전원 공급 장치 |
| `Hard reset`, `Power cycle` | Watchdog2 | watchdog 만료로 BMC가 조치함 | 다음 절 |
| `Run-time critical stop` | OS Critical Stop | 커널 패닉 기록 | 다음 절의 `panic_op` |
| `Log full` | Event Logging Disabled | 기록 공간이 가득 참 | `sel info` |

온도와 전압처럼 기준값이 있는 기록은 끝에 `Reading 96 > Threshold 95 degrees C` 같은 측정값이 붙습니다. `Asserted`는 해당 상태의 시작을, `Deasserted`는 끝을 뜻합니다. 메모리 오류는 [ECC 오류 글](/posts/ecc-events/)에서 다룹니다.

운영체제가 `reboot` 명령으로 스스로 재시작했다면 SEL에 아무 줄도 없을 수 있습니다. 그때는 저널에 종료 기록이 남아 있을 것입니다.

## watchdog은 언제 서버를 리셋할까요?

BMC의 watchdog 타이머는 설정한 시간부터 0까지 거꾸로 셉니다. 운영체제는 주기적으로 신호를 보내 타이머를 처음 값으로 되돌립니다. 신호가 끊겨 0이 되면 BMC가 미리 정한 조치를 취합니다.

```seq
title: watchdog이 서버를 리셋하기까지
actors: [커널, BMC 타이머, 서버 본체]
msgs:
  - { from: 커널, to: BMC 타이머, t: 타이머 되돌리기, d: 10초에서 다시 셉니다 }
  - { from: 커널, to: BMC 타이머, t: 타이머 되돌리기 }
  - { note: 커널이 멈춤, at: 커널, tone: red }
  - { gap: 10초 동안 신호 없음 }
  - { note: 0에 닿음. SEL에 Hard reset 기록, at: BMC 타이머, tone: orange }
  - { from: BMC 타이머, to: 서버 본체, t: 리셋 신호, tone: red }
  - { note: 다시 부팅, at: 서버 본체, tone: green }
```

Linux의 [ipmi_watchdog 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/char/ipmi/ipmi_watchdog.c#L132-L144)를 기본 설정으로 쓰면 신호가 끊긴 지 10초 뒤에 BMC가 서버를 리셋합니다.

systemd도 `RuntimeWatchdogSec=`를 설정하면 watchdog 장치(기본 `/dev/watchdog0`)를 켭니다. 매뉴얼에 따르면 systemd는 설정한 시간의 절반 안에 한 번 이상 신호를 보냅니다. 그래서 커널이 살아 있어도 systemd가 멈추면 리셋이 일어납니다. 이 장치가 IPMI watchdog이면 SEL에 같은 `Watchdog2` 기록이 남고, 칩셋 watchdog 같은 다른 드라이버라면 남지 않을 수 있습니다.

관리용 컴퓨터에서 현재 설정을 확인합니다. [ipmitool 출력 코드](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_mc.c#L973-L998)에 맞춘 예시입니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app mc watchdog get
Watchdog Timer Use:     SMS/OS (0x44)
Watchdog Timer Is:      Started/Running
Watchdog Timer Logging: On
Watchdog Timer Action:  Hard Reset (0x01)
...
Initial Countdown:      10.0 sec
Present Countdown:      7.3 sec
```

`SMS/OS`는 운영체제가 쓰는 타이머를, `Present Countdown`은 남은 시간을 뜻합니다. `Watchdog Timer Logging`이 `Off`이면 타이머가 만료돼도 SEL에 기록이 남지 않을 수 있습니다.

커널이 치명적인 오류로 멈추면(커널 패닉) 디스크의 저널에 패닉 메시지가 남지 않는 경우가 많습니다. Linux IPMI 드라이버는 이때 BMC에 기록을 보낼 수 있습니다. 서버에서 `panic_op` 값을 확인합니다. 아래는 `none`인 예시입니다.

```console
$ sudo cat /sys/module/ipmi_msghandler/parameters/panic_op
none
```

`none`이면 기록을 보내지 않습니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/ipmi.rst#L80-L86)에 따르면 `event`는 패닉이 일어날 때 기록 하나를 남기고, `string`은 패닉 메시지까지 남깁니다.

서버에서 `echo event | sudo tee /sys/module/ipmi_msghandler/parameters/panic_op`로 값을 바꿉니다. 재부팅 후에도 유지하려면 커널 명령줄에 `ipmi_msghandler.panic_op=event`를 넣습니다.

## SEL이 가득 차면 어떻게 될까요?

BMC의 SEL 저장 공간은 작습니다. 관리용 컴퓨터에서 `sel info`로 남은 공간을 확인합니다. 다른 서버(192.0.2.11)의 SEL이 가득 찬 예시를 [출력 코드](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_sel.c#L1539-L1595)에 맞춰 만들었습니다.

```console
$ LC_ALL=C ipmitool -I lanplus -H 192.0.2.11 -U app -Z sel info
SEL Information
Version          : 1.5 (v1.5, v2 compliant)
Entries          : 512
Free Space       : 0 bytes
Percent Used     : 100%
Last Add Time    : 11/30/26 21:40:12 GMT
...
Overflow         : true
...
```

ipmitool은 기록당 16바이트로 사용률을 계산합니다. 512개가 8,192바이트를 차지하고 남은 공간이 0이라 100%입니다. 마지막 기록은 11월 30일입니다.

`Overflow`가 `true`이면 공간이 부족해 BMC가 기록을 버렸다는 뜻입니다. 이때 ipmitool의 감시 프로그램 ipmievd는 SEL을 비울 때까지 새 기록이 남지 않는다고 경고합니다.

어떤 기록을 버릴지는 장비마다 다릅니다. 서버 관리 API인 Redfish를 지원하면 관리용 컴퓨터에서 SEL의 LogService 리소스를 조회해 정책을 봅니다. `bmc-ca.pem`은 BMC 인증서에 서명한 인증 기관(CA)의 인증서 파일입니다. 출력은 DMTF의 Redfish 2026.2 예제 데이터입니다.

```console
$ BMC=https://192.0.2.10/redfish/v1
$ curl -s --cacert bmc-ca.pem -u app "$BMC/Systems/1/LogServices/SEL" \
    | jq '{MaxNumberOfRecords, OverWritePolicy, DateTime, DateTimeLocalOffset}'
{
  "MaxNumberOfRecords": 1000,
  "OverWritePolicy": "WrapsWhenFull",
  "DateTime": "2015-03-13T04:14:33+06:00",
  "DateTimeLocalOffset": "+06:00"
}
```

[LogService 스키마](https://github.com/DMTF/Redfish-Publications/blob/2026.2/json-schema/LogService.v1_9_0.json#L626-L640)에 따르면 SEL이 가득 차면 `WrapsWhenFull`은 가장 오래된 기록을 덮어쓰고 `NeverOverWrites`는 새 기록을 버립니다. `DateTime`은 BMC의 현재 시각입니다.

```compare
title: 기록 공간이 가득 찬 뒤에 오늘 장애가 나면
panels:
  - t: NeverOverWrites
    tone: red
    list:
      - 새 기록을 버립니다
      - 오늘 장애의 기록이 없습니다
      - "ipmitool은 `Overflow : true`를 보여 줍니다"
  - t: WrapsWhenFull
    tone: orange
    list:
      - 가장 오래된 기록을 덮어씁니다
      - 오늘 장애의 기록은 남습니다
      - 지난달의 경고는 사라질 수 있습니다
```

## 지우기 전에 파일로 남깁니다

> [!WARNING]
> ipmitool 매뉴얼에 따르면 `sel clear`로 지운 기록은 복구할 수 없습니다. 원인을 다시 확인하려면 지우기 전에 기록을 보관해야 합니다.

관리용 컴퓨터에서 새 작업 폴더를 만들고 두 형식으로 저장합니다. 앞 명령이 실패하면 다음 명령은 실행하지 않습니다.

```bash
work=$(mktemp -d) && cd "$work" &&
  ipmitool -I lanplus -H 192.0.2.11 -U app sel writeraw sel.raw &&
  LC_ALL=C ipmitool -I lanplus -H 192.0.2.11 -U app -Z sel elist > sel-elist.txt
```

`writeraw`는 BMC에서 받은 기록을 바이너리 그대로 저장하고, 나중에 `sel readraw sel.raw`로 다시 읽습니다. 텍스트 파일에는 시각과 센서 이름이 남습니다.

두 파일을 장애 기록 보관소로 옮긴 뒤 관리용 컴퓨터에서 SEL을 비웁니다. 몇 초 뒤 `sel info`를 다시 봅니다. 출력은 앞과 같은 [출력 코드](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_sel.c#L1539-L1595)에 맞춘 예시입니다.

```console
$ ipmitool -I lanplus -H 192.0.2.11 -U app sel clear
Clearing SEL.  Please allow a few seconds to erase.
$ LC_ALL=C ipmitool -I lanplus -H 192.0.2.11 -U app -Z sel info
SEL Information
...
Entries          : 0
Free Space       : 8192 bytes
Percent Used     : 0%
...
Overflow         : false
...
```

`Entries`가 0으로 줄고 `Overflow`가 `false`로 바뀌었습니다. BMC에 따라 비웠다는 기록([`Log area reset/cleared`](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/include/ipmitool/ipmi_sel.h#L366))이 남아 `Entries`가 1일 수도 있습니다. 이후에는 `Percent Used`를 모니터링해 ipmievd처럼 80%에서 알림을 받습니다.
