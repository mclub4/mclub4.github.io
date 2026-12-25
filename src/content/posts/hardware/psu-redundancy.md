---
title: "전원을 두 개 꽂았는데 왜 한쪽 정전에 서버가 꺼질까"
description: "A와 B 두 PDU의 전류를 더해 한쪽 계통이 끊겨도 버티는지 계산하고, BMC의 Redfish로 전원 장치 상태와 중복 모드를 읽습니다."
category: hardware
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "전원 장치 두 개가 부하를 나누다가 한쪽 계통이 끊기면 남은 쪽이 부하를 전부 받습니다. 그래서 평소 A와 B 전류를 더한 값이 한쪽 회로의 한도 이하여야 합니다."
  - "북미 NEC처럼 3시간 이상 이어지는 부하를 차단기 정격의 80%까지만 쓰는 곳에서는 30A 회로의 한도가 24A입니다. A와 B가 고르게 나눈다면 한쪽은 12A, 정격의 40% 이하로 씁니다."
  - "Redfish의 PowerSubsystem에서 중복 상태와 전원 장치별 출력, 용량을 읽습니다. Health가 OK여도 State가 UnavailableOffline이면 지금은 이중화를 쓸 수 없습니다."
tags: [전원 이중화, PSU, PDU, A/B 전원, Redfish, BMC]
needs: [server-anatomy]
next: [ups-runtime, bmc-sel]
sources:
  - { t: "DMTF Redfish 2026.2 예제 데이터, 전원 장치 두 개인 서버의 PowerSubsystem", u: "https://github.com/DMTF/Redfish-Publications/blob/2026.2/mockups/public-tower/Chassis/Tower/PowerSubsystem/index.json" }
  - { t: "DMTF Redfish 2026.2 스키마, Redundancy의 RedundancyType과 MinNeededInGroup", u: "https://github.com/DMTF/Redfish-Publications/blob/2026.2/json-schema/Redundancy.v1_7_1.json" }
  - { t: "IAEI Magazine, NEC 2014의 연속 부하 정의와 210.20(A) 125% 규칙", u: "https://iaeimagazine.org/magazine/2016/07/19/100-vs-80-choosing-the-right-ocpd-solution/" }
  - { t: "Raritan, 랙 PDU의 최대 전류와 80%로 낮춘 정격 전류", u: "https://www.raritan.com/blog/detail/rack-pdu-power-rating-vs.-load-capacity" }
  - { t: "Lenovo XClarity Controller, 전원 중복 모드와 Zero Output Mode", u: "https://pubs.lenovo.com/xcc/nn1ik_c_powerredundancy" }
---

랙 하나에 서버 열 대가 있습니다. 서버마다 전원 장치 두 개를 A쪽 PDU와 B쪽 PDU에 하나씩 꽂았습니다. PDU 화면에는 A와 B 모두 16A가 떠 있습니다. A 계통을 점검하려고 끊자 B쪽 PDU가 32A를 가리키더니 얼마 뒤 B쪽 차단기까지 내려갔습니다.

PDU(전원 분배 장치)는 랙 안의 여러 장비에 전기를 나눠 주는 긴 콘센트입니다. 계통은 전기가 들어오는 한 줄의 경로입니다. 전원 장치를 두 계통에 나눠 꽂는 이유는 [서버 뚜껑을 열면 보이는 것들](/posts/server-anatomy/)에서 다뤘습니다.

## 한쪽이 끊기면 남은 쪽이 전부 받습니다

평소에는 두 전원 장치가 부하를 나눠 받습니다. A 계통이 끊기면 그 몫이 B로 넘어갑니다. 그래서 B쪽 PDU에는 평소 A와 B 전류를 더한 값이 흐릅니다. 차단기는 정격을 조금 넘었다고 바로 내려가지는 않습니다. 언제 내려가는지는 넘은 전류의 크기와 차단기 종류에 따라 다릅니다.

```bars
title: 같은 랙의 PDU 전류
rows:
  - { t: 평소 A쪽, v: 16, label: 16A }
  - { t: 평소 B쪽, v: 16, label: 16A }
  - { t: A가 끊긴 뒤 B쪽, v: 32, label: 32A, tone: red }
  - { t: 차단기 정격, v: 30, label: 30A, tone: ink }
  - { t: 연속 부하 한도, v: 24, label: "24A(정격의 80%)", tone: green }
foot: 80%는 북미 NEC처럼 연속 부하에 이 규칙을 쓰는 곳의 값입니다.
```

미국 전기 규정 NEC는 최대 전류가 3시간 이상 이어지는 부하를 연속 부하로 봅니다. 연속 부하에는 차단기 정격이 부하의 125% 이상이어야 합니다. 이를 뒤집으면 차단기 정격의 80%까지만 쓴다는 뜻입니다. 차단기를 포함한 설비가 100% 정격으로 인증받았다면 예외입니다. 서버는 밤낮없이 켜져 있으니 연속 부하로 계산합니다.

30A 회로라면 `30 × 0.8 = 24A`가 한도입니다. A와 B를 더한 값이 24A 이하여야 합니다. 고르게 나눈다면 한쪽은 12A, 곧 정격의 40% 이하입니다. 위 랙은 합이 32A라서 서버 몇 대를 다른 랙으로 옮겨야 합니다. 옮긴 뒤 A와 B 전류를 다시 읽어 합이 24A 이하인지 확인합니다.

다른 나라의 규정과 PDU마다 표시된 정격은 다를 수 있습니다. PDU 사양서의 정격 전류를 먼저 봅니다. PDU 안의 콘센트 묶음에 따로 차단기가 있으면 묶음마다 같은 계산을 합니다. PDU 화면의 지금 값보다 기록에 남은 가장 높은 값으로 계산합니다.

## 두 코드가 같은 곳에서 오면 이중화가 아닙니다

두 전원 장치를 같은 PDU에 꽂으면 PDU 하나가 꺼질 때 둘 다 꺼집니다. A와 B PDU를 나눠도 둘이 같은 UPS(무정전 전원 장치)에서 전기를 받으면 같은 문제가 생깁니다.

```compare
title: A와 B PDU의 위쪽까지 따라가 보면
panels:
  - t: 같은 UPS
    tone: red
    list:
      - UPS → A쪽 PDU
      - UPS → B쪽 PDU
    note: UPS를 점검하거나 UPS가 고장 나면 둘 다 꺼집니다.
  - t: 서로 다른 전원
    tone: green
    list:
      - UPS 1 → A쪽 PDU
      - UPS 2 → B쪽 PDU
    note: 한쪽이 멈춰도 다른 쪽이 서버에 전기를 줍니다.
```

UPS가 얼마나 버티는지는 [UPS 유지 시간 글](/posts/ups-runtime/)에서 계산합니다.

## 남은 전원 장치 하나의 용량도 봅니다

PDU가 버텨도 남은 전원 장치 하나의 용량이 모자라면 서버가 꺼질 수 있습니다. 서버 관리 장치인 [BMC](/posts/bmc/)가 Redfish API를 지원하면 이 값을 읽을 수 있습니다.

관리용 PC에서 BMC 주소를 정하고 섀시(서버 본체) 목록을 봅니다. `bmc-ca.pem`은 BMC 인증서에 서명한 인증 기관의 인증서입니다. 비밀번호를 물으면 입력합니다. 이 글의 출력은 모두 DMTF가 공개한 Redfish 2026.2 예제 데이터입니다.

```console
$ BMC=https://192.0.2.10/redfish/v1
$ curl -s --cacert bmc-ca.pem -u app "$BMC/Chassis" | jq -r '.Members[]."@odata.id"'
/redfish/v1/Chassis/Tower
```

같은 PC에서 중복 상태를 읽습니다.

```console
$ CH="$BMC/Chassis/Tower/PowerSubsystem"
$ curl -s --cacert bmc-ca.pem -u app "$CH" |
    jq -c '.PowerSupplyRedundancy[] | {RedundancyType, MinNeededInGroup, Status}'
{"RedundancyType":"NPlusM","MinNeededInGroup":1,"Status":{"State":"Enabled","Health":"OK"}}
```

Redfish 스키마에서 `NPlusM`은 모든 전원 장치가 평소 함께 일하고 일부가 고장 나도 계속 도는 방식입니다. `MinNeededInGroup`은 계속 돌려면 남아 있어야 하는 장치 수입니다. 여기서는 하나만 남아도 됩니다.

같은 PC에서 두 전원 장치의 용량과 지금 출력을 한 번에 읽어 계산합니다. `jq -s`는 네 응답을 배열 하나로 묶습니다. 0번과 2번은 전원 장치 정보이고, 1번과 3번은 측정값입니다.

```console
$ P="$CH/PowerSupplies"
$ curl -s --cacert bmc-ca.pem -u app \
    "$P/Bay1" "$P/Bay1/Metrics" "$P/Bay2" "$P/Bay2/Metrics" |
    jq -s '{capacity: ([.[0,2].PowerCapacityWatts] | min),
            output: ([.[1,3].OutputPowerWatts.Reading] | add)}'
{
  "capacity": 1100,
  "output": 926.1
}
```

두 장치의 출력은 463.1W와 463W입니다. 하나가 꺼지면 남은 장치가 926.1W를 냅니다. 용량 1,100W의 84%라서 감당합니다. 같은 장치도 입력 전압이 낮으면 용량이 줄 수 있습니다. 다른 예제의 장치는 200~240V에서 400W, 120V에서 350W입니다. `InputRanges`에서 실제 전압의 값을 봅니다.

Lenovo 서버의 Zero Output Mode처럼 부하가 가벼울 때 일부 장치를 대기시키는 설정도 있습니다. 이때는 A와 B 전류가 고르지 않습니다. 그래도 둘을 더해 계산하는 방법은 같습니다.

## Health만 보면 놓칩니다

DMTF 예제 가운데 전원 장치를 하나만 꽂은 서버가 있습니다. 같은 PC에서 `BMC`를 그 서버의 BMC 주소로 바꾼 뒤 중복 상태와 두 번째 칸의 상태를 읽습니다. `//`는 앞이 비었을 때 뒤의 값을 쓰라는 jq 문법입니다.

```console
$ BMC=https://192.0.2.11/redfish/v1
$ CH="$BMC/Chassis/1U/PowerSubsystem"
$ curl -s --cacert bmc-ca.pem -u app "$CH" "$CH/PowerSupplies/Bay2" |
    jq -c '.PowerSupplyRedundancy[0].Status // .Status'
{"State":"UnavailableOffline","Health":"OK"}
{"State":"Absent"}
```

두 번째 칸은 `Absent`, 장치가 없습니다. 중복 상태의 `Health`는 OK입니다. 하지만 `State`의 `UnavailableOffline`은 기능이 있지만 쓸 수 없다는 뜻입니다. 감시할 때는 `State`가 `Enabled`인지도 확인합니다.

오래된 BMC는 `PowerSubsystem` 없이 `Chassis/<id>/Power`만 줄 수 있습니다. Power 스키마는 v1.7.0부터 PowerSubsystem으로 대체됐다고 표시돼 있습니다. 이런 BMC에서는 그 안의 `PowerSupplies`와 `Redundancy` 배열을 봅니다.
