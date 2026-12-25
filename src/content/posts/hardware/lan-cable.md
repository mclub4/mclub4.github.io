---
title: "랜선 속에는 왜 구리선이 여덟 가닥일까"
description: "랜선에서 갈색 선 한 가닥만 끊어지면 왜 1Gbps는 안 돼도 100Mbps로는 연결될 수 있을까요?"
category: hardware
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "받는 쪽은 두 가닥의 전압 차이로 신호를 읽어 양쪽에 똑같이 섞인 잡음을 지웁니다."
  - "1Gbps로 통신하는 1000BASE-T는 이런 쌍을 네 개 쓰니 구리선이 여덟 가닥 필요합니다."
  - "8번 선만 끊어지면 1000BASE-T는 쓸 수 없지만, 장비에 따라 두 쌍만 쓰는 100BASE-TX로 100Mbps 연결은 가능합니다."
tags: [랜선, T568B, 차동 신호, 1000BASE-T, ethtool]
needs: []
next: [server-anatomy, nic-rx-path, sfp-dac-optics]
sources:
  - { t: "Leviton 커넥터 배선표, T568B와 T568A", u: "https://leviton.com/content/dam/leviton/network-solutions/product_documents/instruction_sheet/Leviton_IST_47613-EZx_EZRJ45_Connectors.pdf#page=2" }
  - { t: "Fluke Networks, 구리선을 두 가닥씩 꼬는 이유", u: "https://www.flukenetworks.com/blog/cabling-chronicles/physics-twisted-pair-cabling" }
  - { t: "Microchip KSZ9131MNX, 1000BASE-T의 송수신과 에코 제거", u: "https://ww1.microchip.com/downloads/aemDocuments/documents/UNG/ProductDocuments/DataSheets/00002840C.pdf#page=21" }
  - { t: "리눅스 커널 문서, 랜선과 연결 상태 점검", u: "https://docs.kernel.org/6.13/networking/diagnostic/twisted_pair_layer1_diagnostics.html" }
  - { t: "Fluke Networks, 10GBASE-T 배선 거리와 시험 조건", u: "https://www.flukenetworks.com/knowledge-base/applicationstandards-articles-copper/10gbase-t-field-testing-requirements" }
---

랜선 끝에 달린 투명한 커넥터를 들여다봅니다. 금색 접점 아래로 가느다란 선이 여덟 가닥 나란히 보입니다.

맨 왼쪽은 흰 바탕에 주황색 줄이 있는 선이고 그 옆은 주황색입니다. 세 번째는 흰 바탕에 초록색 줄이 있습니다. 그런데 네 번째는 파란색입니다. 초록색 선은 어디에 있을까요?

![겉껍질을 벗긴 랜선에서 흰주황, 주황, 흰초록, 파랑, 흰파랑, 초록, 흰갈색, 갈색 선을 차례로 펼친 모습](/img/lan-cable-wires.webp)
*겉껍질을 벗기고 커넥터에 꽂을 순서대로 펼친 선입니다. 사진: [Giacomo Alessandroni](https://commons.wikimedia.org/wiki/File:Assemblaggio_cavo_RJ45_passo_9.jpg), CC BY-SA 4.0, 일부를 잘라 썼습니다.*

## 3번과 6번은 한 쌍입니다

금색 접점이 위로 보이게 커넥터를 놓습니다. 랜선이 몸 쪽으로 오면 맨 왼쪽이 1번입니다. 접점마다 어떤 색 선을 물릴지 정한 두 가지 규칙이 T568B와 T568A입니다.

```bits
title: 금색 접점 1번부터 8번까지
rows:
  - label: T568B
    cells: [1, 2, 3, 4, 5, 6, 7, 8]
    groups:
      - { n: 1, t: 흰 주황, tone: orange }
      - { n: 1, t: 주황, tone: orange }
      - { n: 1, t: 흰 초록, tone: green }
      - { n: 1, t: 파랑, tone: blue }
      - { n: 1, t: 흰 파랑, tone: blue }
      - { n: 1, t: 초록, tone: green }
      - { n: 1, t: 흰 갈색, tone: brown }
      - { n: 1, t: 갈색, tone: brown }
  - label: T568A
    cells: [1, 2, 3, 4, 5, 6, 7, 8]
    groups:
      - { n: 1, t: 흰 초록, tone: green }
      - { n: 1, t: 초록, tone: green }
      - { n: 1, t: 흰 주황, tone: orange }
      - { n: 1, t: 파랑, tone: blue }
      - { n: 1, t: 흰 파랑, tone: blue }
      - { n: 1, t: 주황, tone: orange }
      - { n: 1, t: 흰 갈색, tone: brown }
      - { n: 1, t: 갈색, tone: brown }
```

주황색 쌍과 초록색 쌍만 자리를 바꿉니다. 어느 쪽이든 가운데 4번과 5번은 파란색 쌍입니다. 그 양옆인 3번과 6번이 한 쌍입니다.

T568B의 3번과 6번을 랜선 안쪽으로 따라가 봅니다. 흰초록과 초록이 서로 꼬여 있습니다. 나머지 여섯 가닥도 같은 색끼리 두 가닥씩 꼬여 있습니다.

## 신호 하나에 왜 두 가닥을 쓸까

보내는 쪽에서 한 가닥의 전압을 올릴 때 다른 가닥은 그만큼 내립니다. 받는 쪽은 **두 가닥의 전압 차이**를 읽습니다. 이런 신호를 차동 신호라고 합니다.

옆 전선의 영향으로 전압이 달라지면 원래 신호에 잡음이 섞입니다. 계산하기 쉽게 전압을 상대적인 크기로만 표시해 봅니다.

```compare
title: 두 가닥에 잡음이 3씩 더해지면
panels:
  - t: 보내는 쪽
    tone: blue
    list:
      - "흰초록　+2"
      - "초록　　−2"
    note: "차이　2 − (−2) = 4"
  - t: 받는 쪽
    tone: green
    list:
      - "흰초록　+2 + 3 = 5"
      - "초록　　−2 + 3 = 1"
    note: "차이　5 − 1 = 4"
```

두 전압을 빼면 양쪽에 똑같이 섞인 잡음이 사라져 차이는 그대로 4입니다.

문제는 한 가닥이 옆 전선에 더 가까울 때입니다. 그쪽에 잡음이 더 크게 섞이면 뺄셈을 해도 일부가 남습니다. 두 가닥을 꼬면 옆 전선에 가까운 쪽이 번갈아 바뀝니다. 랜선 전체로 보면 두 가닥에 비슷한 크기의 잡음이 섞입니다.

같은 길이 안에서도 쌍마다 꼬인 횟수가 다릅니다. 모두 같은 간격으로 꼬면 흰초록이 흰주황 옆에 줄곧 붙어 갈 수도 있습니다. 꼬는 간격을 달리하면 옆 쌍의 신호가 섞이는 일도 줄어듭니다.

## 8번 선이 끊어져도 인터넷이 될까

8번 선만 끊어졌다면 100Mbps로는 연결될 수 있습니다. 100Mbps는 1초에 1억 비트를 보내는 속도입니다. 비트는 0이나 1을 나타내는 정보의 단위입니다.

100Mbps 규격인 100BASE-TX는 1번과 2번, 3번과 6번만 씁니다. 한 쌍으로 보내고 다른 한 쌍으로 받습니다. 8번은 이 두 쌍에 들어가지 않습니다.

그보다 열 배 빠른 1Gbps 규격인 1000BASE-T는 데이터를 네 쌍에 나눠 보냅니다. 게다가 **각 쌍에서 동시에 보내고 받습니다.** 랜카드는 자신이 보낸 신호가 수신 신호에 섞인 만큼을 빼서 상대편 신호를 읽습니다.

8번 선이 끊어지면 갈색 쌍을 쓸 수 없어 1Gbps로 연결하지 못합니다. 이때 장비에 따라 100Mbps로 다시 연결을 시도하기도 합니다. 이렇게 낮은 속도로 내려가 연결하는 것을 다운시프트(downshift)라고 합니다. 아예 연결이 안 될 수도 있습니다.

## 지금 몇 Mbps로 연결됐을까

랜카드와 반대편 장비 사이의 연결을 링크라고 합니다. 링크 속도를 보려면 리눅스 PC에 `iproute2`와 `ethtool`이 필요합니다.

내 PC에서 랜카드 이름을 찾습니다. 아래 예시는 [iproute2](https://github.com/iproute2/iproute2/blob/v7.4.0/ip/ipaddress.c#L851-L880)의 출력 형식에 맞춰 작성했습니다.

```console
$ ip -br link
lo               UNKNOWN        ...
eth1             UP             ...
```

`lo`는 PC 내부 통신용이고 이 예의 유선 랜카드는 `eth1`입니다. 헷갈리면 PC의 유선 네트워크 설정에서 이름을 확인합니다.

내 PC에서 `eth1` 자리에 찾은 이름을 넣습니다. `-I`를 붙이면 링크가 끊긴 횟수 같은 통계도 함께 나옵니다. 아래는 리눅스 커널 문서의 출력입니다.

```console
$ ethtool -I eth1
Settings for eth1:
...
        Supported link modes:   10baseT/Half 10baseT/Full
                                100baseT/Half 100baseT/Full
...
        Link partner advertised link modes:  10baseT/Half 10baseT/Full
                                             100baseT/Half 100baseT/Full
...
        Speed: 100Mb/s
...
        Link detected: yes
...
```

`Link detected: yes`는 연결됐다는 뜻입니다. `Speed: 100Mb/s`는 링크 속도가 100Mbps라는 뜻입니다. 인터넷 다운로드 속도와는 다릅니다.

속도만으로는 선이 끊어졌는지 알 수 없습니다. `Supported link modes`는 내 랜카드가 지원하는 방식입니다. `Link partner advertised link modes`는 상대 장비가 쓸 수 있다고 알린 방식입니다. 둘 다 100Mbps까지만 나옵니다. 내 랜카드가 1Gbps를 지원하지 않으니 랜선만 바꿔서는 속도가 오르지 않습니다.

랜선이 의심되는 경우는 두 목록에 모두 `1000baseT/Full`이 있는데 `Speed`가 `100Mb/s`일 때입니다. 다운시프트를 알려 주는 드라이버라면 커널 로그에 그 표시가 남습니다. 내 PC에서 확인합니다. 아래는 [커널 문서](https://docs.kernel.org/6.13/networking/diagnostic/twisted_pair_layer1_diagnostics.html)의 예시에서 이름만 `eth1`로 바꿨습니다.

```console
$ sudo dmesg | grep 'Link is Up'
eth1: Link is Up - 100Mbps/Full (downshifted) - flow control rx/tx
```

이때는 같은 단자에 정상인 랜선을 꽂고 내 PC에서 다시 확인합니다. 아래는 커널 문서에 나온 또 다른 출력 예시입니다.

```console
$ ethtool eth1
...
        Speed: 1000Mb/s
...
        Link detected: yes
...
```

이렇게 `Speed`가 `1000Mb/s`로 바뀌면 원래 쓰던 랜선과 양쪽 커넥터부터 살펴봅니다.

## 새로 살 때는 겉껍질을 봅니다

랜선 겉면에 적힌 Cat5e, Cat6, Cat6A는 케이블의 성능 등급입니다. 같은 등급이라도 필요한 속도에 따라 쓸 수 있는 거리가 달라집니다.

| 등급 | 1Gbps | 10Gbps |
| --- | --- | --- |
| Cat5e | 100m | 표준에서 보장하지 않음 |
| Cat6 | 100m | 간섭에 따라 최대 거리 37~55m 예상, 시험 필요 |
| Cat6A | 100m | 100m |

거리는 벽 속 배선과 양쪽 장비에 꽂는 랜선을 더한 길이입니다. Fluke Networks의 시험에서는 30m에서도 간섭 기준을 넘은 사례가 있습니다. 기존 Cat6로 10Gbps를 쓰려면 배선 성능과 옆 랜선의 간섭을 함께 시험합니다. 100m 구간에 10Gbps 배선을 새로 깐다면 Cat6A를 고릅니다.
