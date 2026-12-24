---
title: "꺼진 서버를 원격으로 켤 수 있는 이유"
description: "서버 전원을 꺼도 메인보드의 BMC는 어떻게 명령을 받고, 고장 기록과 부팅 화면을 보여 줄까요?"
category: hardware
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "서버를 꺼도 전원 공급 장치에서 대기 전력이 나옵니다. 메인보드에 달린 작은 컴퓨터인 BMC는 이 전력으로 계속 돌아갑니다."
  - "BMC에 접속하면 서버 전원을 켜거나 끌 수 있고 부팅 화면도 볼 수 있습니다. 서버의 운영체제가 뜨기 전부터 쓸 수 있는 만큼 관리망을 따로 둡니다."
tags: [BMC, IPMI, ipmitool, Redfish, 원격 관리]
needs: [server-anatomy]
next: [hypervisor-attack]
sources:
  - { t: "Lenovo ThinkSystem SR665의 대기 전력과 원격 전원 제어", u: "https://pubs.lenovo.com/sr665/power_off_the_server" }
  - { t: "Supermicro BMC의 프로세서와 메모리", u: "https://www.supermicro.com/en/solutions/management-software/bmc-resources" }
  - { t: "Oracle ILOM 매뉴얼 5장, IPMItool 명령과 출력", u: "https://docs.oracle.com/en/servers/management/ilom/5.1.x/protocol-guide/oracle-ilom-protocol-management-reference-snmp-and-ipmi-firmware-release-5.1-x.pdf" }
  - { t: "NSA와 CISA의 BMC 보안 지침", u: "https://media.defense.gov/2023/Jun/14/2003241405/-1/-1/0/CSI_HARDEN_BMCS.PDF" }
  - { t: "NIST NVD의 CVE-2024-54085 설명과 CISA 등재일", u: "https://nvd.nist.gov/vuln/detail/cve-2024-54085" }
---

새벽에 서버가 멈췄다는 알림이 옵니다. 집에서 관리 화면을 열어 보니 서버 전원이 꺼져 있습니다. 화면에서 전원 버튼을 누르자 부팅 화면이 뜨고 잠시 뒤 사이트도 다시 열립니다. 데이터센터에 가지 않고도 꺼진 서버를 어떻게 켰을까요?

## 꺼져 있다고 누가 대답했을까

전원을 켜기 직전으로 돌아가 봅니다. 관리용 컴퓨터에서 서버 전원 상태를 물으면 이런 답이 옵니다. `ipmitool`은 서버 관리 규격인 IPMI에 맞춰 명령을 보내는 도구입니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app power status
Password:
Chassis Power is off
```

마지막 줄에 `off`라고 나옵니다. 서버에서 돌던 리눅스도 꺼진 상태입니다. 그런데 **꺼져 있다고 답을 보낸 컴퓨터**는 켜져 있습니다.

서버 메인보드에는 전원과 부품 상태를 관리하는 작은 컴퓨터가 하나 더 있습니다. BMC(Baseboard Management Controller)입니다. 위 명령에서 `-I lanplus`는 네트워크로 접속할 때 쓰는 옵션입니다. `-H` 뒤에는 BMC의 주소를 적습니다. `-U` 뒤에는 BMC에 등록한 계정 이름을 씁니다.

```map
title: 서버 전원을 끈 뒤에도 전기가 흐르는 곳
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

서버 앞면의 전원 버튼으로 서버를 꺼도 전원 공급 장치는 대기 전력을 보냅니다. BMC는 이 전력으로 돌아갑니다. 가령 슈퍼마이크로 서버에는 ARM 칩과 전용 메모리를 갖춘 BMC가 달린 모델이 있습니다. BMC용 리눅스도 있습니다. OpenBMC가 그중 하나입니다.

관리 화면에서 전원을 켜면 BMC가 메인보드에 신호를 보내 주 전원을 켭니다. 전원 코드를 모두 뽑으면 대기 전력까지 끊겨서 BMC도 대답할 수 없습니다.

## 켜기 전에 고장 기록부터 봅니다

서버가 왜 꺼졌는지 궁금해도 당장은 리눅스에 접속할 수 없습니다. 이럴 때는 BMC가 따로 남긴 하드웨어 기록을 봅니다. 이 기록을 SEL(System Event Log)이라고 합니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app sel list
...
 900 | 04/05/2007 | 12:03:26 | Power Supply #0xa2 | Predictive Failure Asserted
...
```

오라클 매뉴얼에 나온 예입니다. `Power Supply`는 전원 공급 장치입니다. `Predictive Failure`는 고장 징후를 감지했다는 뜻이고, `Asserted`는 그 경고가 발생했다는 뜻입니다. 이 한 줄만으로 전원 공급 장치 때문에 서버가 꺼졌다고 단정할 수는 없습니다. 서버가 멈춘 시각과 경고가 찍힌 시각부터 맞춰 봅니다.

지금 상태가 궁금하면 `sensor`로 센서 목록을 봅니다. 그중 하나를 골라 `sensor get` 뒤에 이름을 붙이면 측정값과 경고 기준이 함께 나옵니다.

```console
$ ipmitool -I lanplus -H 192.0.2.10 -U app sensor get /SYS/T_AMB
...
  Sensor Reading      : 24 (+/- 0) degrees C
  Status              : ok
...
  Upper Non-Critical  : 35.000
  Upper Critical      : 40.000
...
```

이 장비의 주변 온도는 24도입니다. 경고 기준인 35도보다 낮고 상태도 `ok`입니다. 센서 이름과 기준값은 장비마다 다릅니다. 꺼지기 직전에 온도가 치솟았는지 궁금하다면 SEL에서 그 시각에 온도 경고가 있었는지 찾아봅니다.

## 부팅 화면은 어디서 볼까

델은 BMC를 iDRAC, HPE는 iLO, 레노버는 XClarity Controller라고 부릅니다. 관리 화면에서 원격 콘솔을 열면 서버에 모니터와 키보드를 연결한 것처럼 화면을 보고 키를 누를 수 있습니다.

```seq
title: 부팅 도중 멈춘 위치를 확인하는 방법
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

부팅 디스크를 찾지 못했다면 아무리 기다려도 SSH 접속은 안 됩니다. 원격 콘솔에서는 어디서 멈췄는지 바로 보입니다. 가상 미디어 기능이 있으면 노트북에 있는 설치 디스크 파일(ISO)도 연결할 수 있습니다. 이 가상 DVD를 부팅 장치로 고르면 설치 프로그램이 뜹니다.

## 관리 화면은 인터넷에 열지 않습니다

설치 디스크로 부팅할 수 있는 사람은 기존 리눅스에 로그인하지 않고도 운영체제를 다시 깔 수 있습니다. BMC를 장악한 공격자도 마찬가지입니다. 서버의 방화벽으로 SSH 접속을 막아도 BMC로 오는 명령은 리눅스를 거치지 않습니다.

Redfish도 IPMI처럼 서버를 관리하는 표준입니다. HTTPS로 요청을 보내고 JSON으로 상태를 읽을 수 있습니다.

BMC에서 돌아가는 소프트웨어를 BMC 펌웨어라고 합니다. AMI의 펌웨어 MegaRAC SPx에는 Redfish 요청을 보낸 사람의 신원을 제대로 확인하지 않는 결함이 있었습니다. 미국 사이버보안·인프라보안국(CISA)은 2025년 6월 25일 이 결함을 실제 공격에 쓰인 취약점 목록에 올렸습니다. 식별 번호는 `CVE-2024-54085`입니다.

> [!WARNING]
> BMC는 서비스망과 분리한 관리망에 두고 관리용 컴퓨터에서만 접속을 허용합니다. 출고 때 설정된 암호는 처음 접속할 때 바꿉니다. 서버의 리눅스를 업데이트해도 BMC 펌웨어는 그대로일 수 있습니다. 서버 제조사의 보안 공지에서 해당 모델의 BMC 펌웨어 버전을 확인하고 따로 업데이트합니다.
