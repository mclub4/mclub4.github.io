---
title: "RAID 5 재구성 중 읽기 오류 한 번으로 무엇을 잃을까"
description: "RAID 5 재구성 중 읽기 오류가 날 확률을 제조사가 제시한 최대 오류율로 계산하고, 위험을 줄이는 방법을 비교합니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "RAID 5를 재구성할 때는 남은 디스크의 데이터 영역을 처음부터 끝까지 읽습니다. 이때 한 곳이라도 읽지 못하면 그 줄의 데이터는 되살릴 수 없습니다. md의 1.x 메타데이터 배열은 그 주소를 bad block list에 적고 재구성을 끝냅니다."
  - "4TB 디스크 네 개를 RAID 5로 묶고 한 개를 교체하면 총 12TB를 읽습니다. 오류가 제조사 최대치인 10¹⁴비트당 1회꼴로 독립적으로 발생한다고 가정하면 한 번 이상 오류가 날 확률은 약 62%입니다."
  - "RAID 6은 재구성 중 읽기 오류를 패리티로 메우고, RAID 10은 읽을 양을 줄이며, 정기 점검은 묵은 오류를 재구성 전에 고칩니다. 핫 스페어는 재구성을 빨리 시작하게 할 뿐 읽을 양은 그대로입니다."
tags: [RAID 5, 재구성, mdadm, URE, 스크러빙, patrol read]
needs: [raid-not-backup, smart-check]
next: [backup-restore]
sources:
  - { t: "리눅스 매뉴얼 md(4), 복구·스크러빙·bad block list·재구성 속도", u: "https://man7.org/linux/man-pages/man4/md.4.html" }
  - { t: "리눅스 6.12 소스, /proc/mdstat의 재구성 진행 줄", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/md/md.c#L8176-L8311" }
  - { t: "mdadm 4.6 소스, --detail 출력 형식", u: "https://github.com/md-raid-utilities/mdadm/blob/mdadm-4.6/Detail.c#L496-L616" }
  - { t: "Seagate IronWolf 데이터시트, 용량별 읽기 오류율", u: "https://www.seagate.com/content/dam/seagate/en/content-fragments/products/datasheets/ironwolf-12tb/ironwolf-16tb-DS1904-22-2404US-en_US.pdf#page=4" }
  - { t: "Cisco, 하드웨어 RAID의 patrol read와 재구성 중 매체 오류", u: "https://www.cisco.com/c/en/us/support/docs/servers-unified-computing/ucs-c-series-rack-servers/213800-managing-and-monitoring-hdd-medium-error.html" }
---

파일 서버에 4TB 디스크 네 개를 RAID 5로 묶었습니다. 고장 난 네 번째 디스크를 교체하자 재구성이 시작됐습니다. 몇 시간 뒤, 멀쩡하던 두 번째 디스크에서 읽기 오류가 났다는 알림이 옵니다.

RAID 5와 패리티, 재구성은 [RAID를 해 뒀는데 왜 백업이 또 필요할까](/posts/raid-not-backup/)에서 설명합니다.

## 디스크 하나를 교체하면 얼마나 읽을까

리눅스 소프트웨어 RAID인 md로 묶은 `md0`을 예로 들겠습니다. 계산하기 쉽게 디스크마다 데이터 영역은 4TB(4×10¹² 바이트)로 잡습니다.

서버에서 재구성 진행률을 확인합니다. 두 출력은 [리눅스 6.12 소스](https://github.com/torvalds/linux/blob/v6.12/drivers/md/md.c#L8176-L8311)의 형식에 숫자를 넣은 예시입니다.

```console
$ grep -A1 '^md0' /proc/mdstat
md0 : active raid5 sdd1[4] sdc1[2] sdb1[1] sda1[0]
      11718750000 blocks super 1.2 level 5, 512k chunk, algorithm 2 [4/3] [UUU_]
$ grep -o 'recovery = .*' /proc/mdstat
recovery = 24.9% (976562500/3906250000) finish=325.5min speed=150000K/sec
```

`[4/3]`은 네 디스크 중 세 개에만 최신 데이터가 있다는 뜻입니다. 새 디스크 `sdd1`은 아직 채우는 중이라 `[UUU_]`의 넷째 칸이 `_`입니다.

`recovery` 옆 괄호에는 채운 양과 전체 용량이 1KiB 단위로 나옵니다. 3,906,250,000은 4×10¹² 바이트를 1,024로 나눈 값입니다.

같은 서버에서 `mdadm`으로도 확인합니다. [mdadm 4.6 소스](https://github.com/md-raid-utilities/mdadm/blob/mdadm-4.6/Detail.c#L496-L616)의 형식을 따른 예시입니다.

```console
$ sudo mdadm --detail /dev/md0
/dev/md0:
...
             State : clean, degraded, recovering
...
    Rebuild Status : 24% complete
...
    Number   Major   Minor   RaidDevice State
       0       8        1        0      active sync   /dev/sda1
       1       8       17        1      active sync   /dev/sdb1
       2       8       33        2      active sync   /dev/sdc1
       4       8       49        3      spare rebuilding   /dev/sdd1
```

`degraded`는 여유분 없이 돌고 있다는 뜻입니다. 여기서 `sda1`, `sdb1`, `sdc1` 중 하나만 더 빠져도 RAID 5는 데이터를 복구할 수 없습니다.

새 디스크의 한 조각을 채우려면 같은 줄의 나머지 세 조각을 모두 읽어 XOR 계산을 합니다. 그래서 남은 세 디스크에서 4TB씩 총 12TB를 읽고, 150,000KiB/s로 일정해도 약 7.2시간이 걸립니다.

서비스 요청이 몰리면 md는 재구성 속도를 낮춥니다. [md(4)](https://man7.org/linux/man-pages/man4/md.4.html)에 따르면 이때 최소 목표 속도는 장치당 1,000KiB/s입니다.

## 읽기 오류 한 번이 왜 문제일까

디스크가 섹터를 읽을 때 스스로 고치지 못하는 오류를 URE(unrecoverable read error)라고 합니다.

정상인 RAID 5에서는 URE가 나도 나머지 조각으로 값을 계산해 다시 씁니다. 재구성 중에는 이미 한 조각이 비어 있습니다.

```compare
title: 재구성 중 sdb1의 한 섹터를 읽지 못하면
panels:
  - t: RAID 5
    tone: red
    sub: 한 줄에 패리티 하나
    list:
      - sdd1 조각은 채우는 중
      - sdb1 조각을 읽지 못함
      - 모르는 조각 두 개, 식은 하나
    note: 그 줄의 두 조각을 되살릴 수 없습니다.
  - t: RAID 6
    tone: green
    sub: 한 줄에 패리티 둘
    list:
      - sdd1 조각은 채우는 중
      - sdb1 조각을 읽지 못함
      - 모르는 조각 두 개, 식도 둘
    note: 두 조각을 모두 계산합니다.
```

이후 동작은 구현마다 다릅니다. md의 bad block list는 장치마다 읽지 못한 블록의 주소를 적어 두는 4KiB짜리 목록입니다. [mdadm 매뉴얼](https://github.com/md-raid-utilities/mdadm/blob/mdadm-4.6/mdadm.8.in#L2104-L2107)에 따르면 1.x 메타데이터로 배열을 만들면 이 목록의 공간이 기본으로 잡힙니다. 위 예시의 `super 1.2`가 그 경우입니다.

md(4)에 따르면 이때 md는 복구하지 못한 블록의 주소를 목록에 적고 재구성을 끝냅니다. 그 블록의 데이터는 잃었고, 나중에 그 자리를 읽으면 오류가 납니다. 서버에서 `sudo mdadm --examine-badblocks /dev/sdb1`로 기록된 블록을 보고, 그 자리에 있던 파일은 백업에서 되살립니다.

목록이 없거나 주소를 적지 못하면 md는 **두 번째 디스크 전체를 고장으로 표시합니다**. 네 개 중 두 개가 빠지면 RAID 5는 멈춥니다.

[Cisco 문서](https://www.cisco.com/c/en/us/support/docs/servers-unified-computing/ucs-c-series-rack-servers/213800-managing-and-monitoring-hdd-medium-error.html)에 따르면 하드웨어 RAID 컨트롤러도 해당 줄의 데이터를 새 디스크에 복구하지 못합니다.

## 읽기 오류가 날 확률은 얼마일까

[Seagate IronWolf 데이터시트](https://www.seagate.com/content/dam/seagate/en/content-fragments/products/datasheets/ironwolf-12tb/ironwolf-16tb-DS1904-22-2404US-en_US.pdf#page=4)를 보면 4TB 모델의 `Nonrecoverable Read Errors Rate, Max`가 `1 per 10E14`입니다. 10¹⁴비트를 읽을 때 읽기 오류가 최대 한 번 난다는 뜻입니다. 같은 제품군의 8TB 7200RPM 모델과 그보다 용량이 큰 모델은 `1 per 10E15`입니다.

재구성 중에 읽는 12TB는 12×10¹² 바이트에 8을 곱한 9.6×10¹³비트입니다.

10¹⁴비트당 1회꼴이면 12TB를 읽을 때 평균 0.96회 오류가 납니다. 오류가 드물고 서로 독립적으로 발생한다고 가정합니다. 한 번도 오류가 나지 않을 확률은 e⁻⁰·⁹⁶, 약 0.38입니다. 따라서 한 번 이상 날 확률은 약 62%입니다.

10¹⁵비트당 1회라면 평균 오류 횟수는 0.096회이고, 한 번 이상 날 확률은 약 9%입니다.

같은 디스크 네 개를 RAID 10으로 묶으면 교체할 때 짝 디스크 하나에서 4TB만 복사합니다. 4TB는 3.2×10¹³비트입니다. 10¹⁴비트당 1회라면 평균 오류 횟수는 0.32회이고, 한 번 이상 날 확률은 약 27%입니다.

```bars
title: 4TB 디스크 하나를 바꿀 때 URE를 한 번 이상 만날 확률
desc: 데이터시트의 최대 오류율대로 오류가 난다고 가정한 계산입니다
rows:
  - { t: "RAID 5, 10¹⁴", v: 62, label: 약 62%, tone: red }
  - { t: "RAID 10, 10¹⁴", v: 27, label: 약 27%, tone: orange }
  - { t: "RAID 5, 10¹⁵", v: 9, label: 약 9%, tone: green }
```

`Max`는 제조사가 제시한 최대치라 실제 오류율과 다를 수 있습니다.

## 재구성 중 위험을 어떻게 줄일까

아래 표는 디스크 한 개가 이미 빠져 재구성하는 상황을 기준으로 씁니다.

| 방법 | 효과 | 한계 |
| --- | --- | --- |
| RAID 6 | 재구성 중 URE가 나도 두 번째 패리티로 복구 가능 | 남은 디스크를 모두 읽어야 함 |
| RAID 10 | 짝 디스크 하나만 읽으면 됨 | 짝 디스크에서 URE가 나면 해당 블록을 잃음 |
| 핫 스페어 | 새 디스크를 기다릴 필요가 없음 | 읽을 양과 재구성 중 URE가 날 가능성은 그대로임 |
| 정기 점검 | 디스크가 모두 정상일 때 기존 URE를 찾아 고침 | 재구성 중 새로 생기는 URE는 막을 수 없음 |

핫 스페어는 미리 꽂아 둔 빈 디스크입니다. md(4)에 따르면 디스크가 고장 나면 md는 즉시 핫 스페어에 재구성을 시작합니다.

```spans
title: 디스크가 고장 난 뒤 여유분 없이 도는 시간
desc: 새 디스크가 24시간 뒤 도착하고 재구성은 7.2시간 걸린다고 둔 예입니다
axis: { from: 0, to: 36, step: 6, unit: 시간 }
rows:
  - t: 스페어 없음
    bars:
      - { from: 0, to: 24, t: 새 디스크를 기다림, tone: orange }
      - { from: 24, to: 31.2, t: 재구성, tone: red }
  - t: 핫 스페어
    bars: [{ from: 0, to: 7.2, t: 재구성, tone: red }]
```

## 정기 점검으로 오류를 미리 찾습니다

오래 읽지 않은 섹터의 URE는 재구성할 때 처음 드러날 수 있습니다. 이때는 복구가 어려우므로 디스크가 모두 정상일 때 정기적으로 모든 블록을 읽어 봅니다. 이를 스크러빙(scrubbing)이라고 합니다.

md에서는 `sync_action`에 `check`를 쓰면 점검이 시작됩니다. 한가한 시간에 서버에서 `md0`이 정상(`[4/4]`)인지 확인한 뒤 실행합니다.

```console
$ echo check | sudo tee /sys/block/md0/md/sync_action
check
$ cat /sys/block/md0/md/sync_action
check
```

점검 중 URE가 나면 md는 나머지 조각으로 값을 계산해 다시 씁니다.

몇 시간 뒤 같은 서버에서 다시 확인합니다. md(4)의 설명을 따른 예시입니다.

```console
$ cat /sys/block/md0/md/sync_action
idle
$ cat /sys/block/md0/md/mismatch_cnt
0
```

`idle`이면 점검이 끝난 상태입니다. `mismatch_cnt`는 데이터와 패리티가 일치하지 않는 영역의 섹터 수입니다. md(4)는 RAID 5와 RAID 6에서 이 값이 0이 아니면 하드웨어 문제를 의심하라고 합니다. 읽기 오류를 고쳤는지는 커널 로그와 각 디스크의 [SMART 기록](/posts/smart-check/)에서 따로 확인합니다.

mdadm 4.6 소스에는 매달 첫째 일요일 0시 45분에 점검을 시작하는 `mdcheck_start.timer`가 들어 있습니다. 기본 설정은 배포판마다 다르니 서버에서 `systemctl list-timers 'mdcheck*'`로 타이머 상태를 봅니다. 하드웨어 RAID 컨트롤러에는 같은 일을 하는 patrol read와 consistency check가 있습니다.

> [!WARNING]
> 재구성 전에는 [백업](/posts/backup-restore/)으로 복구할 수 있는지 먼저 확인합니다.
>
> 아래 절차는 배열이 `[4/4]`로 정상일 때 SMART 경고가 늘어난 디스크를 미리 바꾸는 방법입니다. 이미 재구성 중이라면 재구성이 끝난 뒤에 합니다. 재구성 중에 `--add`로 넣은 스페어는 빠진 자리를 채우는 데 먼저 쓰일 수 있어서 `--replace`가 바로 시작되지 않습니다.
>
> SMART 경고가 늘어나도 디스크에서 데이터를 읽을 수 있다면 바로 빼지 않습니다. 새 파티션이 `/dev/sde1`이라면 서버에서 `lsblk -o NAME,SIZE,SERIAL`로 새 디스크의 일련번호를 대조합니다. `sudo mdadm --examine /dev/sde1`로 다른 RAID의 파티션이 아닌지도 확인합니다.
>
> 먼저 `sudo mdadm /dev/md0 --add /dev/sde1`로 새 디스크를 스페어로 추가합니다. `sudo mdadm /dev/md0 --replace /dev/sdb1 --with /dev/sde1`로 교체합니다. [mdadm 매뉴얼](https://github.com/md-raid-utilities/mdadm/blob/mdadm-4.6/mdadm.8.in#L1424-L1441)에 따르면 복사가 끝날 때까지 기존 디스크가 RAID에 남습니다. 그동안 다른 디스크에서 URE가 나도 읽지 못한 데이터를 복구할 수 있습니다.
