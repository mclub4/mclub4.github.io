---
title: "zoning은 맞는데 왜 새 LUN만 안 보일까"
description: "기존 디스크는 보이는데 새 디스크만 빠졌을 때, ONTAP에서 서버의 포트 이름과 LUN 매핑을 대조합니다."
category: hardware
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "FC zoning은 어느 포트끼리 통신할 수 있는지, LUN 마스킹은 어느 서버에 어떤 논리 장치를 보여 줄지 정합니다."
  - "ONTAP에서 서버의 FC 포트 이름(WWPN)을 등록한 그룹(igroup) 중 하나에 새 LUN을 매핑해야 그 서버가 LUN에 접근할 수 있습니다."
  - "한 서버에만 내줄 LUN이라면 매핑을 고친 뒤 그 서버에서만 새 디스크가 보이는지 확인합니다."
tags: [LUN masking, LUN 매핑, igroup, WWPN, ONTAP, FC]
needs: [fc-zoning]
next: [san-multipath]
sources:
  - { t: "NetApp ONTAP, FC 포트 이름과 LUN 접근 권한", u: "https://docs.netapp.com/us-en/ontap/san-admin/san-provisioning-fc-concept.html" }
  - { t: "NetApp ONTAP, 공용 igroup과 전용 igroup을 함께 쓰는 예", u: "https://docs.netapp.com/us-en/ontap/san-admin/igroups-concept.html" }
  - { t: "ONTAP 9.19.1 명령 참조, lun mapping show", u: "https://docs.netapp.com/us-en/ontap-cli/lun-mapping-show.html" }
  - { t: "ONTAP 9.19.1 명령 참조, lun igroup show", u: "https://docs.netapp.com/us-en/ontap-cli/lun-igroup-show.html" }
  - { t: "NetApp Linux Host Utilities, sanlun으로 LUN 경로 확인하기", u: "https://docs.netapp.com/us-en/ontap-sanhost/hu-luhu-sanlun-utility.html" }
---

웹 서버에 로그를 저장할 디스크를 하나 더 요청했습니다. 스토리지 관리 화면에는 새 디스크가 보입니다. 웹 서버에서도 스토리지 쪽 접속 포트가 보이고 기존 디스크도 잘 읽힙니다. 그런데 서버의 디스크 목록에는 새 디스크만 빠져 있습니다.

## 서버가 찾은 디스크부터 봅니다

NetApp의 스토리지 운영체제인 ONTAP에서는 [서버에 디스크로 내주는 논리 장치](/posts/san-path/)를 LUN이라고 부릅니다. 기존 LUN의 이름은 `data`, 새 LUN의 이름은 `logs`입니다. 둘 다 `demo`라는 스토리지 VM에 있습니다. 스토리지 VM은 ONTAP 안에서 서버에 저장 공간을 제공하는 단위입니다.

웹 서버 `web-01`과 `web-02`는 Red Hat Enterprise Linux를 씁니다. 두 서버에 설치한 [NetApp Linux Host Utilities 8.0](https://docs.netapp.com/us-en/ontap-sanhost/hu-luhu-80.html)의 `sanlun`으로 리눅스가 찾은 LUN을 봅니다.

`awk`로 첫 칸이 `demo`인 줄에서 둘째 칸인 LUN 경로만 뽑습니다. 같은 LUN이 여러 줄에 나오면 `sort -u`로 중복을 뺍니다. `demo`는 실제 스토리지 VM 이름으로 바꿉니다.

새 디스크를 쓸 `web-02`의 셸에서 실행합니다. 아래는 NetApp의 `sanlun` 출력 형식에 맞춰 이름과 경로를 바꾼 예입니다.

```console
$ sudo sanlun lun show all | awk '$1 == "demo" {print $2}' | sort -u
/vol/app/data
```

`/vol/app/data`는 스토리지 안에서 LUN을 찾는 경로입니다. 같은 위치에 만든 `/vol/app/logs`는 목록에 없습니다.

## 스토리지가 어느 그룹에 LUN을 내줬을까

서버의 요청을 받는 스토리지 쪽 포트가 타깃 포트입니다. [FC 스위치의 zoning](/posts/fc-zoning/)은 어느 서버 포트가 어느 타깃 포트와 통신할 수 있는지 정합니다. 같은 타깃 포트에 접속해도 서버마다 보이는 LUN은 다를 수 있습니다. 스토리지가 이렇게 LUN별로 접근을 제한하는 일을 **LUN 마스킹**이라고 합니다.

FC에서 요청을 보내는 서버 쪽 포트를 이니시에이터라고 합니다. 관리자는 ONTAP에 이니시에이터 그룹(`igroup`)을 만들고 이 포트의 이름(WWPN)을 등록합니다. LUN을 그룹에 연결하는 일을 매핑이라고 합니다.

조회 권한이 있는 계정으로 ONTAP 9.19.1의 관리 명령줄에 접속합니다. `-vserver` 뒤에는 앞에서 확인한 스토리지 VM 이름을 넣습니다. ONTAP의 프롬프트 `cluster1::>` 뒤의 명령으로 매핑을 봅니다. 리눅스 셸이 아니라 스토리지의 관리 명령줄입니다. 아래는 NetApp 명령 참조의 출력 형식을 따른 예로, 오른쪽 열은 생략했습니다.

```console
cluster1::> lun mapping show -vserver demo
Vserver    Path                                      Igroup   ...
---------- ----------------------------------------  -------  ...
demo       /vol/app/data                             pair     ...
```

`Path`에서 `/vol/app/data`를 찾아 오른쪽으로 따라가면 `Igroup`에 `pair`가 나옵니다. **`/vol/app/logs`는 줄 자체가 없습니다.** 스토리지에 LUN은 만들었지만 아직 어느 그룹에도 내주지 않은 상태입니다.

반대로 `logs`가 목록에 있다면 그 경로가 나온 줄마다 그룹 이름을 적어 둡니다. 그중 어느 그룹에도 `web-02`의 WWPN이 없다면 매핑이 있어도 이 서버에는 디스크가 보이지 않습니다.

## 기존 디스크와 같은 그룹에 연결해도 될까

`data`는 웹 서버 두 대가 번갈아 쓰는 디스크입니다. 한 대가 멈추면 다른 한 대가 이어서 쓸 수 있도록 두 서버의 포트를 모두 `pair`에 등록했습니다. 이번에 요청한 `logs`는 `web-02` 혼자 씁니다.

NetApp의 igroup 예제를 웹 서버 두 대에 맞춰 그렸습니다. `web-02`의 포트 이름은 공용 그룹 `pair`와 전용 그룹 `only02` 양쪽에 들어 있습니다.

```map
title: web-02에만 logs를 내주려면
desc: 위쪽 선은 WWPN 등록, 아래쪽 선은 LUN 매핑을 나타냅니다.
size: [5.4, 8]
nodes:
  - { id: a, x: 0, y: 0, w: 2, h: 1.6, t: web-01, d: 포트 이름 }
  - { id: b, x: 2.4, y: 0, w: 3, h: 1.6, t: web-02, d: 포트 이름, tone: blue }
  - { id: pair, x: 0, y: 3.2, w: 3, h: 1.6, t: pair, d: 공용 그룹 }
  - { id: solo, x: 3.4, y: 3.2, w: 2, h: 1.6, t: only02, d: 전용 그룹, tone: blue }
  - { id: data, x: 0, y: 6.4, w: 3, h: 1.6, t: data, d: 기존 LUN }
  - { id: logs, x: 3.4, y: 6.4, w: 2, h: 1.6, t: logs, d: 새 LUN, tone: green }
edges:
  - { from: a, to: pair }
  - { from: b, to: pair, tone: blue }
  - { from: b, to: solo, tone: blue }
  - { from: pair, to: data }
  - { from: solo, to: logs, tone: green, dash: true }
foot: 실선은 현재 설정입니다. 점선이 새로 추가할 매핑입니다.
```

두 서버가 같은 타깃에 접속해 있습니다. `data`의 매핑은 그대로 두고 `logs`를 어느 그룹에 연결하느냐에 따라 접근 권한이 달라집니다.

| `logs`의 매핑 대상 | `web-01`에 허용한 LUN | `web-02`에 허용한 LUN |
| --- | --- | --- |
| 없음(현재) | `data` | `data` |
| `pair` | `data`, `logs` | `data`, `logs` |
| `only02` | `data` | `data`, `logs` |

`web-02` 열만 보면 어느 그룹을 골라도 결과가 같습니다. 차이는 **`web-01` 열**에 있습니다. 기존 디스크처럼 `logs`도 `pair`에 매핑하면 `web-01`까지 로그 디스크에 접근할 수 있습니다.

> [!WARNING]
> [ext4나 XFS](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes-multi.html) 같은 일반 파일시스템은 서버 간에 쓰기 작업을 조율하지 않습니다. 같은 LUN의 파일시스템을 두 서버에서 동시에 읽기·쓰기로 마운트하면 데이터가 손상될 수 있습니다. 다른 서버가 디스크를 넘겨받기 전에 기존 서버의 쓰기를 차단합니다.

## 전용 그룹에 등록한 포트를 확인합니다

`web-02`에서 [FC 카드의 포트 이름](/posts/san-path/)을 확인해 둡니다. 여기서는 두 포트의 이름이 각각 `51:2c`와 `47:a2`로 끝납니다. 글에서는 가운데를 가렸지만 실제로는 전체 이름을 대조합니다.

ONTAP 관리 명령줄에서 `-igroup` 뒤에 확인할 그룹 이름을 넣습니다. 아래 예시는 NetApp의 [FC 그룹 출력 형식](https://kb.netapp.com/on-prem/ontap/OHW/OHW-KBs/Initiator_status_not_logged_in_over_one_redundant_fabric)을 따릅니다. 포트 이름은 igroup 문서에서 가져왔습니다.

```console
cluster1::> lun igroup show -vserver demo -igroup only02 -instance
          Vserver Name: demo
           Igroup Name: only02
...
            Initiators: 10:00:xx:xx:xx:xx:51:2c (logged in)
                        10:00:xx:xx:xx:xx:47:a2 (logged in)
...
```

`Initiators`에 `web-02`의 포트 두 개만 있습니다. 두 줄 모두 `logged in`이니 두 포트가 이미 스토리지에 로그인했습니다. 이 상태에서 빠진 건 그림의 점선 하나입니다.

## 매핑을 추가한 뒤 양쪽에서 확인합니다

스토리지 관리자는 요청서와 대조해 새 LUN의 경로와 서버를 확인합니다. 변경 권한이 있는 계정으로 ONTAP 관리 명령줄에서 [매핑을 추가합니다](https://docs.netapp.com/us-en/ontap-cli/lun-mapping-create.html). 스토리지 VM은 `demo`, 경로는 `/vol/app/logs`, 그룹은 `only02`입니다.

```console
cluster1::> lun mapping create -vserver demo -path /vol/app/logs -igroup only02
```

잘못 매핑했다면 같은 세 값으로 [`lun mapping delete`](https://docs.netapp.com/us-en/ontap-cli/lun-mapping-delete.html)를 실행해 되돌립니다. 같은 명령줄에서 매핑을 다시 봅니다. 아래는 NetApp 명령 참조의 출력 형식에 맞춘 변경 후 예시입니다.

```console
cluster1::> lun mapping show -vserver demo
Vserver    Path                                      Igroup   ...
---------- ----------------------------------------  -------  ...
demo       /vol/app/data                             pair     ...
demo       /vol/app/logs                             only02   ...
2 entries were displayed.
```

`logs` 옆에 `only02`가 생겼습니다. 여기까지는 스토리지에서 접근을 허용한 상태입니다. 리눅스가 새 디스크를 찾았는지는 서버에서 확인합니다.

[NetApp의 장치 검색 절차](https://docs.netapp.com/us-en/ontap-system-manager-classic/fc-config-rhel/task_discovering_new_scsi_devices_dm_multipath_devices.html)에서는 `sg3_utils` 패키지에 든 스크립트를 씁니다. 두 웹 서버에 이 패키지가 설치돼 있는지 확인합니다. 각 서버의 셸에서 `sudo /usr/bin/rescan-scsi-bus.sh`로 새 디스크를 검색합니다.

`web-02`의 셸에서 처음 명령을 다시 실행합니다. 아래는 NetApp의 `sanlun` 출력 형식에 맞춘 예입니다.

```console
$ sudo sanlun lun show all | awk '$1 == "demo" {print $2}' | sort -u
/vol/app/data
/vol/app/logs
```

이제 `web-02`에도 `/vol/app/logs`가 보입니다. 스토리지에서 `only02`에 매핑한 경로와 같습니다.

마지막으로 `web-01`의 셸에서 같은 명령을 실행합니다. 아래도 NetApp의 `sanlun` 출력 형식을 따른 예입니다.

```console
$ sudo sanlun lun show all | awk '$1 == "demo" {print $2}' | sort -u
/vol/app/data
```

`web-01`에는 전과 같이 `data`만 보입니다.
