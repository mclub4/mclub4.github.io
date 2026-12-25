---
title: "꺼진 서버를 원격으로 켤 수 있는 이유"
description: "서버 전원을 꺼도 메인보드의 BMC는 어떻게 명령을 받고, 고장 기록과 부팅 화면을 보여 줄까요?"
category: hardware
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "서버 본체를 꺼도 대기 전력이 공급되면 메인보드의 관리용 컴퓨터인 BMC는 계속 동작합니다."
  - "관리망에서 전원 제어 권한이 있는 계정으로 BMC에 접속하면 서버를 켤 수 있습니다."
  - "부팅 화면을 보려면 모델과 라이선스가 원격 콘솔을 지원하고 계정에 콘솔 접근 권한이 있어야 합니다."
tags: [BMC, IPMI, ipmitool, Redfish, 원격 관리]
needs: [server-anatomy]
next: [hypervisor-attack, bmc-sel]
sources:
  - { t: "Lenovo ThinkSystem SR665의 대기 전력과 원격 전원 제어", u: "https://pubs.lenovo.com/sr665/power_off_the_server" }
  - { t: "Lenovo XClarity Controller 3의 IPMI 네트워크 접근 설정", u: "https://pubs.lenovo.com/xcc3/nn1ia_c_configuringipmi" }
  - { t: "Lenovo XClarity Controller의 원격 콘솔 등급과 권한", u: "https://pubs.lenovo.com/xcc/NN1ia_c_manageremotecontrol" }
  - { t: "Oracle ILOM 매뉴얼 5장, IPMItool 명령과 출력", u: "https://docs.oracle.com/en/servers/management/ilom/5.1.x/protocol-guide/oracle-ilom-protocol-management-reference-snmp-and-ipmi-firmware-release-5.1-x.pdf" }
  - { t: "ipmitool 매뉴얼의 접속 옵션과 SEL 시계 조회", u: "https://manpages.debian.org/bookworm/ipmitool/ipmitool.1.en.html" }
---

새벽에 서버가 멈췄다는 알림이 옵니다. 집에서 관리 화면을 열어 보니 서버 전원이 꺼져 있습니다. 화면에서 전원 버튼을 누르자 부팅 화면이 뜨고 잠시 뒤 사이트도 다시 열립니다. 데이터센터에 가지 않고도 꺼진 서버를 어떻게 켰을까요?

## 꺼져 있다고 누가 대답했을까

전원을 켜기 직전으로 돌아가 봅니다. 서버 메인보드에는 전원과 부품 상태를 관리하는 작은 컴퓨터가 하나 더 있습니다. BMC(Baseboard Management Controller)입니다.

관리용 컴퓨터에 `ipmitool`을 설치합니다. 서버 관리 규격인 IPMI에 맞춰 BMC에 명령을 보내는 도구입니다.

먼저 관리망에서 BMC에 접속할 권한이 있는지 확인합니다. 웹 화면이 열려도 IPMI 명령은 통하지 않을 수 있습니다. BMC가 `IPMI over LAN`을 지원하고 이 기능이 켜져 있어야 합니다. 레노버 XClarity Controller 3에서는 기본적으로 꺼져 있습니다. 계정에도 IPMI 접속을 허용해야 합니다.

`-I lanplus`는 IPMI 2.0으로 네트워크에 접속할 때 씁니다. `-H` 뒤의 예시 주소는 BMC 주소로, `-U` 뒤의 `app`은 BMC 계정 이름으로 바꿉니다. 아래 명령은 기본으로 관리자 권한을 요청합니다. 조회만 할 때는 [`-L USER`](https://manpages.debian.org/bookworm/ipmitool/ipmitool.1.en.html)를 붙여 낮은 권한으로 접속해도 됩니다.

관리용 컴퓨터에서 전원 상태를 조회합니다. 아래 예시는 [ipmitool 소스 코드](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_chassis.c#L198-L209)의 출력 형식을 따릅니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app power status
Password:
Chassis Power is off
```

마지막 줄의 `off`는 서버 본체의 전원이 꺼졌다는 뜻입니다. 서버에서 돌던 리눅스도 멈췄습니다. **꺼져 있다고 답한 쪽은 BMC입니다.**

```map
title: 대기 전력이 공급될 때 서버 본체를 끄면
size: [11, 7]
groups:
  - { t: 서버 메인보드, x: 5.5, y: 0, w: 5.5, h: 7, tone: blue }
nodes:
  - { id: main, x: 0, y: 1.2, w: 3, h: 2, t: 주 전원, d: 공급 중단 }
  - { id: standby, x: 0, y: 4.3, w: 3, h: 2, t: 대기 전원, d: 공급 중, tone: green }
  - { id: host, x: 6.1, y: 1.2, w: 4.3, h: 2, t: 서버 CPU와 메모리, d: 운영체제 정지 }
  - { id: bmc, x: 6.1, y: 4.3, w: 4.3, h: 2, t: BMC, d: 관리 명령을 기다림, tone: green }
edges:
  - { from: main, to: host, dash: true, plain: true, t: 끊김 }
  - { from: standby, to: bmc, tone: green, t: 전력 공급 }
```

전원 공급 장치에 전기가 들어오면 앞면 버튼으로 서버를 꺼도 대기 전력이 나옵니다. BMC는 이 전력으로 돌아갑니다.

관리 화면에서 서버를 켜려면 전원 제어 권한이 필요합니다. 화면에서 전원 버튼을 누르면 BMC가 메인보드에 신호를 보내 주 전원을 켭니다. 전원 코드를 모두 뽑으면 대기 전력까지 끊겨서 BMC도 대답할 수 없습니다.

## 켜기 전에 고장 기록부터 봅니다

서버가 왜 꺼졌는지 궁금해도 당장은 리눅스에 접속할 수 없습니다. 이럴 때는 BMC가 따로 남긴 하드웨어 기록을 봅니다. 이 기록을 SEL(System Event Log)이라고 합니다.

관리용 컴퓨터에서 SEL을 읽습니다. 오라클 ILOM 매뉴얼의 출력에서 경고 한 줄을 골랐습니다. 매뉴얼 예시라 날짜가 2007년입니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app sel list
...
 900 | 04/05/2007 | 12:03:26 | Power Supply #0xa2 | Predictive Failure Asserted
...
```

`Power Supply`는 전원 공급 장치입니다. `Predictive Failure`는 고장 징후를 감지했다는 뜻이고, `Asserted`는 그 경고가 발생했다는 뜻입니다. 이 한 줄만으로 전원 공급 장치 때문에 서버가 꺼졌다고 단정할 수는 없습니다.

경고 시각을 서버가 멈춘 시각과 견주기 전에 `sel time get`으로 SEL 시계가 맞는지 봅니다. 시계를 비교하는 순서는 [재부팅 원인을 SEL에서 찾는 글](/posts/bmc-sel/)에 있습니다.

지금 온도는 관리용 컴퓨터에서 `sdr list`로 확인합니다. 오라클 ILOM 매뉴얼의 센서 목록에서 온도 한 줄만 남겼습니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app sdr list
...
/SYS/T_AMB       | 24 degrees C      | ok
...
```

관리용 컴퓨터에서 `sensor get` 뒤에 목록의 센서 이름을 붙여 경고 기준도 봅니다. 같은 매뉴얼에 나온 출력입니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app sensor get /SYS/T_AMB
...
 Sensor Reading        : 24 (+/- 0) degrees C
 Status                : ok
...
 Upper Non-Critical    : 35.000
 Upper Critical        : 40.000
...
```

이 예에서 주변 온도는 24°C입니다. 경고 기준인 35°C보다 낮고 상태도 `ok`입니다. 센서 이름과 기준값은 장비마다 다릅니다. 꺼지기 직전에 온도가 치솟았는지 궁금하다면 SEL에서 그 시각에 온도 경고가 있었는지 찾아봅니다.

기록을 다 봤으면 서버를 켭니다. 계정에 전원 제어 권한이 있어야 하므로 `-L USER`는 빼고 실행합니다. 관리용 컴퓨터에서 켠 뒤 같은 `power status`로 다시 확인합니다. 두 출력 모두 [ipmitool 소스 코드](https://codeberg.org/IPMITool/ipmitool/src/tag/IPMITOOL_1_8_19/lib/ipmi_chassis.c#L212-L239)의 형식을 따릅니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app power on
Password:
Chassis Power Control: Up/On
$ ipmitool -I lanplus -H 192.0.2.10 -U app power status
Password:
Chassis Power is on
```

`Up/On`은 BMC가 켜기 명령을 받았다는 뜻입니다. 운영체제가 다 떴는지는 알려 주지 않으므로 부팅 과정은 아래의 원격 콘솔로 봅니다.

## 부팅 화면은 어디서 볼까

관리 화면에서 원격 콘솔을 열면 서버에 모니터와 키보드를 연결한 것처럼 화면을 보고 키를 누를 수 있습니다. 먼저 서버 모델과 라이선스가 원격 콘솔을 지원하는지 확인합니다.

예를 들어 레노버 XClarity Controller에서는 Advanced나 Enterprise 등급이 필요합니다. [XClarity Controller 3](https://pubs.lenovo.com/xcc3/nn1ia_c_manageremotecontrol)에서는 Premier 등급이 필요합니다. 계정에도 `Supervisor` 또는 `Remote Console Access` 권한이 있어야 합니다. 전원 제어 권한도 있다면 콘솔을 먼저 열고 서버를 켜서 부팅 과정을 지켜볼 수 있습니다.

```seq
title: 원격 콘솔과 전원 제어를 모두 쓸 수 있을 때
actors: [관리자, BMC, 서버 본체]
msgs:
  - { from: 관리자, to: BMC, t: 원격 콘솔 열기 }
  - { from: 관리자, to: BMC, t: 전원 켜기 }
  - { from: BMC, to: 서버 본체, t: 전원 켜기 신호, tone: green }
  - { note: 부팅 디스크를 찾지 못함, at: 서버 본체, tone: red }
  - { from: 서버 본체, to: BMC, t: 오류 화면 }
  - { from: BMC, to: 관리자, t: 화면 전송, tone: blue }
  - { from: 관리자, to: BMC, t: 키 입력 }
  - { from: BMC, to: 서버 본체, t: 키 입력 전달 }
```

부팅 디스크를 찾지 못해 부팅이 멈추면 리눅스에 SSH로 접속할 수 없습니다. 원격 콘솔에서는 이때 뜬 오류 메시지를 읽을 수 있습니다. 가상 미디어 기능을 쓸 권한이 있으면 노트북에 있는 설치 디스크 파일(ISO)도 연결할 수 있습니다. 이 가상 DVD를 부팅 장치로 고르면 설치 프로그램이 뜹니다.

## 관리 화면은 인터넷에 열지 않습니다

설치 디스크로 부팅할 수 있는 사람은 기존 리눅스에 로그인하지 않고도 운영체제를 다시 깔 수 있습니다. BMC를 장악한 공격자도 마찬가지입니다. 서버의 방화벽으로 SSH 접속을 막아도 BMC로 오는 명령은 리눅스를 거치지 않습니다.

Redfish도 IPMI처럼 BMC에 직접 관리 명령을 보내는 표준입니다. 접속한 사람이 누구인지 확인하는 일도 펌웨어가 맡습니다. 펌웨어는 BMC에서 실행되는 소프트웨어입니다.

AMI의 BMC 펌웨어인 MegaRAC SPx 일부 버전에는 [인증 결함(CVE-2024-54085)](https://www.cve.org/CVERecord?id=CVE-2024-54085)이 있었습니다. 이 결함 때문에 Redfish 호스트 인터페이스에서 인증을 건너뛸 수 있었습니다. 미국 사이버보안·인프라보안국(CISA)은 2025년 6월 25일 이 결함을 실제 공격에 쓰인 취약점 목록에 올렸습니다.

> [!WARNING]
> BMC는 [서비스망과 분리한 관리망](https://docs.oracle.com/en/servers/management/ilom/5.1.x/sec-guide/securing-physical-management-connection.html)에 두고 관리용 컴퓨터에서만 접속을 허용합니다. 출고 때 설정된 암호는 처음 접속할 때 바꿉니다. 서버의 리눅스를 업데이트해도 BMC 펌웨어는 그대로일 수 있습니다. 관리 화면에 표시된 버전과 서버 제조사의 보안 공지에 나온 수정 버전을 비교합니다. 업데이트가 필요하면 제조사 절차를 따릅니다. 작업 뒤에는 관리 화면에서 수정 버전이 적용됐는지 다시 확인합니다.
