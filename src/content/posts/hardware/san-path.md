---
title: "서버에 꽂지도 않은 디스크가 어떻게 보일까"
description: "디스크 목록의 ‘fc:’ 표시를 단서로 서버 뒷면에서 스위치 너머 저장 장치까지 케이블을 따라갑니다."
category: hardware
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "외부 저장 장치가 FC SAN으로 서버에 내준 공간도 리눅스에서는 디스크로 쓸 수 있습니다."
  - "스위치로 연결한 FC SAN에서는 읽기 명령이 서버의 FC 카드에서 스위치를 거쳐 저장 장치의 타깃 포트로 갑니다."
  - "NetApp ONTAP에서 FC 디스크에 접근할 권한을 줄 때는 서버 쪽 포트 이름(WWPN)을 씁니다."
tags: [SAN, Fibre Channel, HBA, WWPN, LUN, lsscsi]
needs: [server-anatomy]
next: [fc-zoning, lun-masking, san-multipath]
sources:
  - { t: "lsscsi 개발자 문서 4.2절, FC 디스크와 서버 포트 출력", u: "http://sg.danny.cz/scsi/lsscsi.html" }
  - { t: "SNIA 용어 사전, SCSI 논리 장치와 LUN", u: "https://www.snia.org/sites/default/files/snia-dictionary-pdf/SNIADictionary.pdf#page=179" }
  - { t: "NetApp ONTAP, FC 스위치와 서버 연결 구성도", u: "https://docs.netapp.com/us-en/ontap/pdfs/sidebar/FC_configurations.pdf#page=3" }
  - { t: "NetApp ONTAP, FC 포트 이름과 LUN 접근 설정", u: "https://docs.netapp.com/us-en/ontap/san-admin/san-provisioning-fc-concept.html" }
  - { t: "리눅스 커널 문서, SCSI FC 포트의 이름과 주소", u: "https://docs.kernel.org/6.12/scsi/scsi_fc_transport.html" }
---

[서버 앞면](/posts/server-anatomy/)에 디스크가 두 개 꽂혀 있습니다. 안쪽에 따로 달아 둔 디스크도 없습니다. 그런데 리눅스에서 디스크 목록을 보니 세 개가 나옵니다.

## 세 번째 디스크는 어디에 있을까

이 서버는 외부 저장 장치에 데이터를 보관합니다. 흔히 스토리지라고 부르는 장치입니다. 스토리지가 서버에 내준 저장 공간이 리눅스에서 세 번째 디스크로 보입니다.

서버가 디스크에 읽기와 쓰기를 요청하는 명령 체계 중 하나가 SCSI입니다. 리눅스에서 `lsscsi`로 SCSI 장치 목록을 볼 수 있습니다. `-t`를 붙이면 연결 방식이, `--list`까지 붙이면 자세한 정보가 나옵니다.

`lsscsi`가 설치된 리눅스 서버에서 실행합니다. [개발자 문서 4.2절](http://sg.danny.cz/scsi/lsscsi.html)에 나온 출력에서 디스크 한 개의 정보만 추렸습니다.

```console
$ lsscsi -t --list
...
[3:0:2:0] disk fc:0x21000004cf97e385,0x0b10a3 /dev/sde
 transport=fc
 node_name=0x20000004cf97e385
 port_name=0x21000004cf97e385
 port_id=0x0b10a3
 port_state=Online
 roles=FCP Target
...
```

`/dev/sde`가 적힌 줄에서 `disk` 바로 옆에 **`fc:`**가 보입니다. 리눅스가 이 디스크에 [SCSI 명령을 보낼 때](https://docs.kernel.org/6.12/driver-api/scsi.html) 파이버 채널(Fibre Channel, FC)이라는 통신 방식을 쓴다는 뜻입니다.

## 서버 뒷면에서 케이블을 따라갑니다

저장 장치와 데이터를 주고받기 위한 네트워크를 SAN(Storage Area Network)이라고 합니다. 그중 FC로 통신하는 망이 FC SAN입니다.

서버를 이 망에 연결하는 카드가 FC HBA입니다. 서버 뒷면에서 이 카드의 포트에 꽂힌 케이블을 따라가면 FC 스위치가 나옵니다. 스위치에서 스토리지까지는 또 다른 케이블이 이어집니다. 이렇게 스위치 하나 이상으로 연결한 FC 망을 패브릭이라고 합니다.

서버가 SCSI 명령을 보내면 스위치가 스토리지에 전달합니다. 명령을 보내는 서버 쪽을 이니시에이터(initiator), 받는 스토리지 쪽을 타깃(target)이라고 합니다.

```map
title: FC 스위치 하나를 거쳐 디스크를 읽는 경로
desc: 실선은 케이블이고 점선은 스토리지 안에서 요청이 가는 길입니다.
size: [10, 5.4]
groups:
  - { t: 서버, x: 0, y: 0, w: 3, h: 5.4, tone: blue }
  - { t: 스토리지, x: 7, y: 0, w: 3, h: 5.4, tone: green }
nodes:
  - { id: local, x: 0.25, y: 1, w: 2.5, h: 1.6, t: 내부 디스크, d: 두 개 }
  - { id: hba, x: 0.25, y: 3.4, w: 2.5, h: 1.6, t: FC HBA 포트, d: 명령을 보냄, tone: blue }
  - { id: sw, x: 4, y: 3.4, w: 2, h: 1.6, t: FC 스위치, tone: ink }
  - { id: target, x: 7.25, y: 3.4, w: 2.5, h: 1.6, t: 타깃 포트, d: 명령을 받음, tone: green }
  - { id: lu, x: 7.25, y: 1, w: 2.5, h: 1.6, t: 논리 장치, d: 서버에 내준 공간, tone: green }
edges:
  - { from: hba, to: sw, tone: blue }
  - { from: sw, to: target, tone: blue }
  - { from: target, to: lu, dash: true, tone: green }
foot: 화살표는 읽기 명령이 가는 방향입니다. 읽은 데이터는 반대로 돌아옵니다.
```

케이블은 스토리지의 타깃 포트에서 끝납니다. 그림에서 점선을 따라 올라가면 서버가 세 번째 디스크로 쓰는 공간이 있습니다. 이 공간이 SCSI에서 말하는 논리 장치입니다.

## 같은 포트로 디스크를 여러 개 쓸 수 있습니다

스토리지에서 이 서버에 디스크를 하나 더 내준다고 해 봅니다. 같은 타깃 포트로 두 디스크를 모두 쓸 수 있다면 케이블은 더 꽂을 필요가 없습니다. 대신 서버가 읽기 명령을 보낼 때 둘 중 어느 쪽에서 읽을지 알려 줘야 합니다.

한 타깃 안에서 논리 장치를 구별하는 번호가 **LUN(Logical Unit Number)**입니다. 앞서 본 `[3:0:2:0]`에서 맨 끝의 `0`이 이 번호입니다. 다른 타깃에도 0번이 있을 수 있습니다.

LUN이 0인 디스크에 저장한 사진 한 장을 읽어 봅니다. 디스크의 저장 공간을 일정한 크기로 나눈 단위를 블록이라고 합니다. 사진이 어느 블록에 들어 있는지 찾는 일은 서버가 맡습니다. 스토리지에는 몇 번째 블록부터 몇 개를 읽을지 알려 줍니다.

네트워크로 파일을 공유하는 저장 장치를 [NAS](https://www.snia.org/education/online-dictionary/term/network-attached-storage)라고 합니다. NAS의 공유 폴더에서 같은 사진을 읽을 때는 서버가 사진 파일을 지정합니다. 파일이 들어 있는 블록은 NAS가 찾습니다.

## 서버 쪽 포트 이름은 어디에 나올까

앞서 본 `port_name`은 스토리지 쪽 포트 이름입니다. 같은 출력의 `roles=FCP Target`이 이 포트가 명령을 받는 타깃이라는 표시입니다. FC 망에서 통신에 참여하는 장치를 노드라고 합니다. 노드 하나에 포트가 여러 개 있을 수 있어서 이름을 따로 붙입니다.

| 첫 출력의 항목 | 가리키는 대상 |
| --- | --- |
| `node_name` | 타깃 노드의 이름(WWNN) |
| `port_name` | 그 노드에 속한 타깃 포트의 이름(WWPN) |
| `port_id` | 그 포트가 FC 망에서 쓰는 주소 |

서버 쪽 포트를 찾을 때는 `[3:0:2:0]`에서 **맨 앞의 `3`**을 봅니다. 리눅스가 SCSI 명령을 내보내는 쪽에 붙인 호스트 번호입니다. 이 예에서 호스트 3은 서버의 FC HBA 포트 하나에 해당합니다.

같은 리눅스 서버에서 호스트를 보여 주는 `-H`를 붙이고 끝에 방금 찾은 번호를 넣습니다. 아래는 같은 개발자 문서에 나온 호스트 3의 출력입니다.

```console
$ lsscsi -H -t --list 3
[3] qla2xxx fc:0x50060b00741cc28e,0x0b1900
 transport=fc
 node_name=0x50060b00741cc28f
 port_name=0x50060b00741cc28e
...
```

이번에는 `port_name`이 `0x50060b00741cc28e`입니다. 첫 출력의 `0x21000004cf97e385`와 다릅니다. 같은 경로를 두고 처음에는 명령을 받는 포트, 이번에는 보내는 포트를 본 셈입니다.

## 같은 포트로 연결했는데 새 디스크만 안 보인다면

스토리지에서 새 디스크를 어느 서버에 내줬는지 확인합니다. 케이블은 그대로여도 디스크마다 접근 권한이 다를 수 있습니다.

예를 들어 NetApp의 스토리지 운영체제인 ONTAP에서는 논리 장치 자체도 LUN이라고 부릅니다. 관리자는 서버 쪽 포트 이름을 모아 이니시에이터 그룹(`igroup`)을 만듭니다. 이 그룹에 LUN을 연결하면 그룹에 속한 포트로 그 LUN에 접근할 권한이 생깁니다.

새 LUN에 연결한 그룹에서 찾을 값은 **서버 쪽 WWPN**입니다. 앞의 출력이라면 `0x50060b00741cc28e`입니다. 새 LUN에 연결한 그룹 어디에도 이 값이 없으면 기존 디스크를 읽던 포트로는 새 디스크를 쓸 수 없습니다.

그룹에 서버 쪽 WWPN을 넣었다고 디스크가 바로 나타나지는 않습니다. 서버가 SCSI 장치를 다시 검색해야 새 LUN이 목록에 나옵니다. 검색 방법은 [LUN 마스킹 글](/posts/lun-masking/)에 있습니다. 새 LUN이 기존 디스크와 다른 타깃 포트에 있다면 스위치가 두 포트의 통신을 막고 있을 수도 있습니다. 이때는 [FC 스위치의 zoning](/posts/fc-zoning/)에 두 WWPN이 같은 zone으로 묶였는지 확인합니다.
