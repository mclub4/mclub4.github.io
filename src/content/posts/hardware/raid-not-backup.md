---
title: "RAID를 해 뒀는데 왜 백업이 또 필요할까"
description: "디스크 두 개에 똑같이 저장한 사진이 왜 한 번에 사라지는지, RAID 1의 상태 표시부터 읽어 봅니다."
category: hardware
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "RAID 1은 디스크 하나가 고장 나도 다른 하나에서 파일을 읽을 수 있게 해 줍니다."
  - "폴더를 지우면 두 디스크에서 함께 사라집니다."
  - "지우기 전으로 돌아가려면 다른 장소에 백업을 남기고 복구 연습도 해 둡니다."
tags: [RAID, 백업, 복구, 패리티, mdadm]
needs: []
next: [backup-restore, ssd-lifespan]
sources:
  - { t: "Red Hat, /proc/mdstat 출력 읽기", u: "https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/4/html/introduction_to_system_administration/s2-storage-raid-day2day" }
  - { t: "Synology, RAID별 용량과 견딜 수 있는 디스크 고장 수", u: "https://kb.synology.com/en-ro/DSM/help/DSM/StorageManager/storage_pool_what_is_raid?version=7" }
  - { t: "Dell, RAID 5의 XOR 연산과 재구성", u: "https://i.dell.com/sites/doccontent/business/solutions/whitepapers/en/Documents/tradeoffs-raid-5-raid-10.pdf#page=5" }
  - { t: "IBM, 디스크 용량과 재구성 시간", u: "https://www.redbooks.ibm.com/redbooks/pdfs/sg248543.pdf#page=243" }
  - { t: "CISA, 랜섬웨어에 대비한 백업과 복구 연습", u: "https://www.cisa.gov/sites/default/files/2025-03/StopRansomware-Guide%20508.pdf#page=5" }
---

여행 사진을 정리하다가 실수로 원본 폴더를 지웠습니다. 다행히 디스크 두 개에 사진을 똑같이 저장해 뒀습니다. 다른 쪽에서 꺼내 오면 되겠죠. 그런데 그쪽에서도 폴더가 사라졌습니다.

## 두 디스크 모두 정상입니다

RAID는 여러 디스크를 묶어 하나처럼 쓰는 방식입니다. 그중 RAID 1은 같은 내용을 양쪽에 씁니다. 이렇게 똑같이 쓰는 방식을 미러링이라고 합니다.

리눅스에서 RAID를 관리하는 도구가 `mdadm`입니다. 이 도구로 묶은 디스크의 상태는 `/proc/mdstat`에서 볼 수 있습니다. Red Hat 문서의 예시에서 한 묶음만 골라 봅니다.

```console
$ cat /proc/mdstat
...
md1 : active raid1 hda3[0] hdc3[1]
      522048 blocks [2/2] [UU]
...
```

끝에 붙은 `[2/2]`는 디스크 두 개 중 두 개가 작동 중이라는 뜻입니다. `[UU]`의 `U` 하나가 디스크 한쪽을 가리킵니다. 한쪽이 빠지면 그 자리에 `_`가 찍힙니다.

사진 폴더를 지워도 **표시는 그대로 `[UU]`입니다.** 폴더를 지울 때도 디스크에 쓸 일이 생깁니다. 폴더 목록에서 그 이름을 빼고 바뀐 목록을 저장해야 합니다. RAID 1은 이때도 양쪽에 똑같이 씁니다.

```compare
title: 아침에 사진을 저장하고 낮에 폴더를 지웠다면
panels:
  - t: RAID 1
    tone: blue
    sub: 낮에 두 디스크를 확인하면
    code: |
      디스크 A   여행 폴더 없음
      디스크 B   여행 폴더 없음
  - t: 아침 백업을 남긴 경우
    tone: green
    sub: 낮에 두 시점을 비교하면
    code: |
      현재       여행 폴더 없음
      아침 백업  여행 폴더 있음
```

## 디스크 몇 개까지 고장 나도 될까

디스크 하나가 고장 나면 얘기가 달라집니다. RAID 1은 남은 쪽에서 사진을 그대로 읽습니다. 대신 1TB짜리 두 개를 사도 사진을 담을 공간은 1TB뿐입니다.

다른 방식도 1TB짜리 디스크로 비교해 봅니다. 관리용으로 쓰는 공간은 계산에서 뺐습니다.

| 방식 | 디스크 수 | 쓸 수 있는 용량 | 견디는 고장 수 |
| --- | --- | --- | --- |
| RAID 0 | 4개 | 4TB | 0개 |
| RAID 1 | 2개 | 1TB | 1개 |
| RAID 5 | 4개 | 3TB | 1개 |
| RAID 6 | 4개 | 2TB | 2개 |
| RAID 10 | 4개 | 2TB | 쌍마다 1개씩 |

RAID 0은 데이터를 나눠 쓰기만 합니다. 하나만 고장 나도 그 디스크에 쓴 부분을 되살릴 수 없습니다.

RAID 10은 디스크를 두 개씩 짝지어 두 쌍에 데이터를 나눠 씁니다. 한 쌍 안에서는 양쪽에 똑같이 씁니다. 두 개가 고장 나도 서로 다른 쌍이면 괜찮습니다. 같은 쌍에서 둘 다 고장 나면 그 쌍에 저장한 데이터를 잃습니다.

## RAID 5는 한 벌 더 쓰지 않고 어떻게 복구할까

RAID 5는 디스크 고장에 대비해 **패리티**를 함께 저장합니다. 패리티는 데이터 일부가 빠졌을 때 원래 내용을 구할 수 있도록 미리 계산해 둔 값입니다.

디스크 세 개로 예를 들어 봅니다. A에 6을, B에 3을 쓰면 C에는 패리티 5를 씁니다. 패리티를 저장할 디스크는 데이터 묶음마다 바뀝니다.

6과 3에서 어떻게 5가 나올까요? RAID 5는 XOR이라는 계산을 합니다. 두 수를 2진수로 쓰고 같은 자리끼리 비교해 다르면 1, 같으면 0을 적습니다.

```bits
title: 6 XOR 3은 5입니다
rows:
  - label: 디스크 A에 쓸 6
    cells: [1, 1, 0]
    groups:
      - { n: 3, t: 데이터, tone: blue }
  - label: 디스크 B에 쓸 3
    cells: [0, 1, 1]
    groups:
      - { n: 3, t: 데이터, tone: blue }
  - label: 디스크 C에 쓸 패리티 5
    cells: [1, 0, 1]
    groups:
      - { n: 1, t: 다름, tone: green }
      - { n: 1, t: 같음, tone: gray }
      - { n: 1, t: 다름, tone: green }
```

이제 A가 고장 났다고 해 봅니다. 그림에서 첫 줄을 가리고 아래 두 줄에 같은 계산을 해 보세요. `101`과 `011`은 왼쪽 두 자리만 다릅니다. 결과는 `110`, 처음 A에 썼던 6입니다.

이렇게 빠진 내용을 계산해서 새 디스크에 채우는 일을 재구성이라고 합니다. 같은 속도로 채운다면 디스크 용량이 클수록 오래 걸립니다.

> [!WARNING]
> RAID 5는 재구성이 끝나기 전에 디스크가 하나 더 고장 나면 전체 데이터를 복구할 수 없습니다. RAID 6은 패리티를 두 종류로 계산해 디스크 두 개가 고장 나도 견딥니다.

## 아침 백업에서 사진을 꺼내 봅니다

파일을 암호화해 열지 못하게 하는 랜섬웨어도 RAID로 막을 수 없습니다. RAID 1은 암호화한 사진도 양쪽에 똑같이 씁니다. 원본과 백업을 같은 건물에 두면 화재로 백업까지 함께 잃을 수 있습니다.

백업은 다른 장소에 두고, 원본을 쓰는 컴퓨터에서 지울 수 없도록 한 벌은 연결을 끊어 둡니다. 실수로 폴더를 지운 사실을 며칠 뒤에야 알아챌 수도 있습니다. 그때를 대비해 날짜별로 여러 벌을 남깁니다.

복구 연습은 여행 폴더 하나로도 할 수 있습니다. 낮에 폴더를 지웠다면 아침 백업을 골라 **빈 폴더에** 풀어 봅니다. 사진 몇 장을 직접 열어 보고, 폴더를 다 꺼내는 데 걸린 시간도 적어 둡니다.
