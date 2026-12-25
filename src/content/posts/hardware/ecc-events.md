---
title: "메모리 오류가 교정됐다는데 교체해야 할까"
description: "리눅스에서 메모리 교정 오류가 얼마나 자주 나는지 확인하고, 서버 관리 기록에서 점검할 슬롯과 메모리를 찾습니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "교정 오류(CE)의 누적 횟수만으로는 메모리 교체를 결정할 수 없습니다."
  - "같은 메모리에서 CE가 계속 늘면 시간당 증가량을 기록하고, 서버 관리 기록과 해당 모델의 슬롯 표로 위치를 확인합니다."
  - "제조사 지침에 따라 자리를 바꿔 점검했을 때 같은 메모리에서 오류가 재발하면 그 부품을 교체할 근거가 됩니다."
tags: [ECC, EDAC, DIMM, 메모리 오류, CE, UE]
needs: [server-anatomy, bmc, bmc-sel]
next: [numa]
sources:
  - { t: "리눅스 6.12 RAS 문서, 메모리 오류의 종류와 EDAC 파일", u: "https://docs.kernel.org/6.12/admin-guide/RAS/main.html" }
  - { t: "리눅스 6.12 소스, DIMM 위치와 오류 집계", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc.c" }
  - { t: "리눅스 6.12 소스, EDAC 파일의 출력과 카운터 초기화", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc_sysfs.c" }
  - { t: "Lenovo ThinkSystem SR650 V2 슬롯 번호와 채널 표", u: "https://pubs.lenovo.com/sr650-v2/dimm_installation_rules" }
  - { t: "Lenovo ThinkSystem SR650 V2 고장 예측 경고 FQXSFMA0012L과 점검 순서", u: "https://pubs.lenovo.com/sr650-v2/FQXSFMA0012L" }
---

서버에서 메모리 오류를 고쳤다는 알림이 왔습니다. 웹사이트는 평소처럼 잘 열립니다. 그런데 한 시간 뒤에 다시 보니 메모리 하나에서만 오류 횟수가 늘었습니다.

## 무엇을 고쳤을까

메모리에 데이터를 쓰고 읽는 장치가 메모리 컨트롤러입니다. [ECC 메모리](/posts/server-anatomy/)에 데이터를 쓸 때 컨트롤러는 오류를 검사할 정보도 함께 저장합니다. 읽을 때는 이 정보로 잘못된 부분을 찾아 고칠 수 있습니다.

이렇게 **읽은 데이터를 고친 경우**가 교정 오류(Corrected Error, CE)입니다. 프로그램은 원래 값을 받아 계속 일할 수 있습니다. 메모리 부품까지 수리했다는 뜻은 아닙니다.

오류를 찾았지만 고치지 못한 경우는 미교정 오류(Uncorrected Error, UE)입니다. 아직 쓰지 않는 메모리에서 UE가 나면 서버가 계속 돌 수도 있습니다. 반면 커널이 쓰는 데이터가 손상되면 서버가 멈출 수 있습니다.

> [!WARNING]
> UE가 기록됐다면 CE가 더 쌓일 때까지 기다리지 않습니다. 해당 시각에 프로그램이 종료되거나 서버가 재시작됐는지 확인하고, 서버 모델에 맞는 메모리 오류 대응 절차를 따릅니다.

## 메모리별로 한 시간 동안 늘어난 횟수를 봅니다

서버에 꽂는 메모리 모듈 한 개를 DIMM이라고 합니다. 리눅스에서 하드웨어 오류를 수집하는 기능이 EDAC입니다. EDAC 드라이버가 DIMM을 구분할 수 있으면 모듈별로 오류 횟수를 볼 수 있습니다.

집계를 시작한 뒤 CE가 한 번 발생하고 UE는 없었다고 해 봅니다. 리눅스 물리 서버에서 오류 횟수를 확인합니다. 이 서버에서는 EDAC가 모듈마다 `dimm0` 같은 폴더를 만듭니다. 아래는 [리눅스 6.12 문서의 경로](https://docs.kernel.org/6.12/admin-guide/RAS/main.html)와 [커널 소스의 출력 형식](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc_sysfs.c#L576-L592)을 따른 예입니다.

```console
$ grep -H . /sys/devices/system/edac/mc/mc*/dimm*/dimm_[cu]e_count
/sys/devices/system/edac/mc/mc0/dimm0/dimm_ce_count:1
/sys/devices/system/edac/mc/mc0/dimm0/dimm_ue_count:0
/sys/devices/system/edac/mc/mc1/dimm0/dimm_ce_count:0
/sys/devices/system/edac/mc/mc1/dimm0/dimm_ue_count:0
```

`grep -H`는 값 앞에 파일 이름을 붙입니다. `dimm_ce_count`는 CE, `dimm_ue_count`는 UE의 누적 횟수입니다. 두 곳 모두 `dimm0`이지만 컨트롤러가 `mc0`과 `mc1`로 다릅니다. CE 한 건은 **`mc0/dimm0`**에 기록됐습니다.

해당 파일이 없는 서버에서는 이 방법으로 횟수를 알 수 없습니다. 이때는 서버 관리 화면에서 메모리 경고를 찾습니다.

[커널이 CE 두 건을 한꺼번에 보고받으면](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc.c#L804-L848) 로그는 한 줄이어도 누적 횟수는 2건 늘어납니다.

같은 서버에서 위 명령을 한 시간 간격으로 두 번 더 실행합니다. 이번에도 `mc0/dimm0`에서만 CE가 늘었다고 해 봅니다. 처음 한 시간에 한 건, 그다음 한 시간에 두 건이 더 생겼습니다.

| mc0/dimm0을 읽은 시점 | 초기화 없이 누적한 CE | 직전 한 시간의 CE |
| --- | --- | --- |
| 처음 | 1건 | 이전 기록이 없어 알 수 없음 |
| 한 시간 뒤 | 1 + 1 = 2건 | 2 − 1 = 1건 |
| 두 시간 뒤 | 2 + 2 = 4건 | 4 − 2 = 2건 |

누적 횟수는 4건이지만 최근 한 시간에 새로 생긴 오류는 2건입니다. 측정 간격이 다르면 늘어난 횟수를 경과 시간으로 나눠 비교합니다. 이렇게 구한 시간당 건수로 오류가 잦아지는지 알 수 있습니다. 교체 여부는 해당 모델의 정비 지침을 보고 판단합니다.

서버를 재시작하거나 EDAC 집계를 초기화했다면 그 시점부터 다시 측정합니다. 같은 서버에서 `mc0` 폴더의 [`seconds_since_reset`](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc_sysfs.c#L800-L807)도 함께 읽어 둡니다. 집계를 시작한 지 몇 초가 지났는지 알려 주는 파일입니다.

## dimm0은 메인보드의 몇 번 슬롯일까

`dimm0`은 컨트롤러 안에서 EDAC가 붙인 번호입니다. 메모리를 꽂는 자리인 슬롯을 찾으려면 컨트롤러가 쓰는 위치와 메인보드에 인쇄된 번호를 맞춰 봐야 합니다.

컨트롤러와 메모리 사이에서 데이터가 오가는 통로를 채널이라고 합니다. 같은 리눅스 서버에서 CE가 늘어난 DIMM의 이름표와 위치를 읽습니다. 아래는 커널 소스의 [기본 이름표](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc.c#L286-L301)와 [위치 출력 형식](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc.c#L61-L78)을 따른 예입니다.

```console
$ grep -H . /sys/devices/system/edac/mc/mc0/dimm0/dimm_l*
/sys/devices/system/edac/mc/mc0/dimm0/dimm_label:mc#0channel#0slot#0
/sys/devices/system/edac/mc/mc0/dimm0/dimm_location:channel 0 slot 0
```

여기서 `slot 0`은 0번 채널 안의 위치입니다. 이 예에서는 이름표인 `dimm_label`에도 같은 정보만 들어 있습니다.

이번에는 Lenovo ThinkSystem SR650 V2의 [슬롯 표](https://pubs.lenovo.com/sr650-v2/dimm_installation_rules)를 봅니다. `A0` 열을 따라가면 3번과 19번이 나옵니다. [CPU가 두 개일 때](https://pubs.lenovo.com/sr650-v2/dimm_installation_dram_independent_mode) CPU 1 쪽은 3번, CPU 2 쪽은 19번입니다. 앞의 `channel 0 slot 0`만으로는 이 표의 A0에 해당하는지도 알 수 없습니다.

관리용 컴퓨터에서 해당 서버의 [BMC](/posts/bmc/)인 XClarity Controller에 접속합니다. 서버와 관리 화면의 시각에 차이가 있는지 확인합니다. [이벤트 기록](https://pubs.lenovo.com/sr650-v2/event_logs)에서 CE가 늘어난 시간대의 메모리 경고를 찾습니다.

예를 들어 `FQXSFMA0012L`은 메모리 고장 예측 기준을 넘었다는 경고입니다. [메시지 설명](https://pubs.lenovo.com/sr650-v2/FQXSFMA0012L)에서 `[arg2]`는 보드에 인쇄된 슬롯 번호입니다. `[arg4]`에는 DIMM 일련번호가 들어 있습니다.

슬롯 번호가 3이면 이 경고가 가리키는 곳은 CPU 1 쪽 A0입니다. 다만 경고 시각이 비슷하다는 이유만으로 `mc0/dimm0`이 3번 슬롯이라고 단정할 수는 없습니다. 두 기록이 같은 부품을 가리키는지 불분명하면 제조사에 위치 확인을 요청합니다.

## 오류가 메모리를 따라갈까

3번 슬롯에서 경고가 반복돼도 메모리 자체가 문제인지 슬롯이 문제인지는 아직 모릅니다. 둘을 구분하려고 앞에서 슬롯 번호와 함께 DIMM 일련번호를 확인했습니다.

Lenovo는 `FQXSFMA0012L` 경고가 뜨면 먼저 해당 DIMM을 다시 꽂도록 안내합니다. 이어서 관련 공지와 펌웨어 업데이트를 확인합니다. 그다음에는 정상으로 확인한 다른 슬롯의 DIMM과 자리를 바꿔 봅니다.

> [!WARNING]
> 작업 전에 서비스 중단에 대비하고 백업 상태를 확인합니다. [SR650 V2 정비 지침](https://pubs.lenovo.com/sr650-v2/remove_a_memory_module)에 따라 서버 전원을 끄고 전원 코드를 모두 뽑은 뒤에만 메모리를 분리합니다. 자리를 바꿀 때도 모델의 장착 규칙을 지킵니다.

3번 슬롯의 모듈을 X, 7번 슬롯의 모듈을 Y라고 해 봅니다. 두 모듈의 일련번호를 적어 두고 점검 후 새로 뜬 경고와 대조합니다.

```compare
title: SR650 V2에서 같은 규격의 DIMM 두 개를 맞바꾼 뒤
desc: 처음에는 3번 슬롯의 X에서만 경고가 났고, 7번 슬롯의 Y는 정상이었습니다.
panels:
  - t: 7번에서 재발
    tone: orange
    list:
      - 3번 슬롯 · Y
      - 7번 슬롯 · **X에 새 경고**
    note: 슬롯이 달라도 일련번호가 같습니다.
  - t: 3번에서 재발
    tone: blue
    list:
      - 3번 슬롯 · **Y에 새 경고**
      - 7번 슬롯 · X
    note: 일련번호가 달라도 슬롯이 같습니다.
```

자리를 바꾼 뒤에도 **같은 일련번호**로 경고가 나면 모듈 X를 교체할 근거가 생깁니다. 반대로 Y를 꽂아도 3번에서 같은 경고가 나면 슬롯과 메인보드를 점검할 차례입니다. 문제가 계속되면 Lenovo 지원팀에 서비스 로그를 보냅니다. 자리를 바꾸기 전후의 슬롯 번호와 일련번호도 함께 전달합니다.

## 정비 후에도 새 오류가 생기는지 봅니다

정비 전에는 시간당 1~2건이 났으므로 한 시간 동안 0건이어도 우연일 수 있습니다. 처음에 살펴본 리눅스 서버에서 재부팅 직후부터 같은 명령을 한 시간 간격으로 하루 이상 실행합니다. 두 DIMM 모두 오류 횟수가 0건에서 시작해 하루 내내 그대로였다고 해 봅니다. 아래는 [리눅스 6.12 커널 소스의 형식](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/edac_mc_sysfs.c#L576-L592)에 맞춘 출력 예시입니다.

```console
$ grep -H . /sys/devices/system/edac/mc/mc*/dimm*/dimm_[cu]e_count
/sys/devices/system/edac/mc/mc0/dimm0/dimm_ce_count:0
/sys/devices/system/edac/mc/mc0/dimm0/dimm_ue_count:0
/sys/devices/system/edac/mc/mc1/dimm0/dimm_ce_count:0
/sys/devices/system/edac/mc/mc1/dimm0/dimm_ue_count:0
```

재부팅 직후에는 집계를 새로 시작하니 0만 보고 문제가 해결됐다고 판단하기 어렵습니다. 이 예에서는 하루 뒤에도 네 값이 그대로입니다. BMC에도 새 경고가 없다면, 정비 전이라면 수십 건이 났을 시간 동안 두 곳 모두 새 오류가 없었다는 뜻입니다. 그 뒤에도 같은 간격으로 계속 기록해 둡니다.
