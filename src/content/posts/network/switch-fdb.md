---
title: "한 대에 보냈는데 스위치는 왜 세 곳으로 보낼까"
description: "답장 한 번에 데이터가 나가는 포트가 세 개에서 하나로 줄어드는 이유를 스위치의 MAC 주소 표에서 찾습니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "스위치는 프레임의 출발지 MAC 주소와 들어온 포트를 짝지어 기억하고, 목적지 MAC 주소로 보낼 포트를 찾습니다."
  - "같은 VLAN의 네 포트가 모두 전달 가능한 상태라면, 표에 없는 유니캐스트 주소로 온 프레임은 보통 들어온 곳을 뺀 세 포트로 나갑니다."
  - "표에서 목적지를 찾으면 그 포트로만 보내고, 들어온 포트와 같으면 전달하지 않습니다."
tags: [스위치, MAC 주소 표, FDB, 유니캐스트, 플러딩, 브로드캐스트]
needs: [arp-next-hop]
next: [lldp-port, vlan-boundary, macvlan-host, stp-loop]
sources:
  - { t: "IEEE 802.1Q-2022, Bridges and Bridged Networks", u: "https://standards.ieee.org/ieee/802.1q/10323/" }
  - { t: "IEEE 802.1Q-2022, 브리지의 필터링 데이터베이스와 aging-time", u: "https://www.ieee802.org/1/files/public/YANGs/ieee802-dot1q-bridge@2022-10-29.yang" }
  - { t: "Cisco, MAC 주소 학습과 포트 선택, 브로드캐스트와 항목 만료", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/c9000/lyr2-fwd/cdp-lldp-mac-udld/cdp-lldp-mac-udld-configuration-guide/configure-mac.html" }
  - { t: "Cisco, Unicast Flooding in Switched Campus Networks", u: "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-6000-series-switches/23563-143.html" }
  - { t: "파이썬 3.15 자습서, 리스트와 딕셔너리의 표기법", u: "https://docs.python.org/3.15/tutorial/datastructures.html#dictionaries" }
---

컴퓨터 네 대를 랜선으로 스위치 한 대에 연결했습니다. A에서 B 한 대에만 데이터를 보냈는데 C와 D 쪽 랜선에도 같은 데이터가 흐릅니다. B가 한 번 답하고 나면 A에서 똑같이 보내도 이번에는 B 쪽 랜선으로만 나갑니다.

## B가 답하기 전에 두 번 보내 봅니다

스위치에서 랜선을 꽂는 자리를 포트라고 합니다. 1번부터 4번까지 차례로 A, B, C, D를 연결합니다. 스위치 한 대에서도 포트를 나눠 여러 네트워크를 만들 수 있습니다. 이렇게 나눈 네트워크 하나를 VLAN이라고 합니다. 여기서는 네 포트가 같은 VLAN에 있고 모두 데이터를 주고받을 수 있습니다.

랜카드를 구분하는 주소를 MAC 주소라고 합니다. A는 [ARP로 알아낸 B의 MAC 주소](/posts/arp-next-hop/)를 아직 기억합니다. 그런데 스위치의 MAC 주소 표는 비어 있습니다. A는 B의 주소를 아는데 스위치는 B가 어느 포트에 있는지 모르는 겁니다.

이더넷에서 주고받는 데이터 한 묶음을 프레임이라고 합니다. 프레임에 적힌 출발지와 목적지 MAC 주소를 컴퓨터 이름으로 줄여 씁니다. `A → B`라면 출발지가 A, 목적지가 B입니다.

파이썬으로 포트가 네 개인 스위치를 만들어 봅니다. `receive(1, "A", "B")`는 A가 B에 보낸 프레임이 1번으로 들어왔다는 뜻입니다. 실제로 데이터를 보내지는 않고 주소 표와 내보낼 포트만 출력합니다.

파이썬 3이 설치된 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 다음 코드를 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > switch.py <<'PY'
ports = [1, 2, 3, 4]
fdb = {}

def receive(port, src, dst):
    fdb[src] = port
    target = fdb.get(dst)
    if dst == "전체" or target is None:
        out = [p for p in ports if p != port]
    elif target == port:
        out = []
    else:
        out = [target]
    print(src, "→", dst, "| 표", fdb, "| 출력", out)

receive(1, "A", "B")
receive(1, "A", "B")
receive(2, "B", "A")
receive(1, "A", "B")
receive(1, "A", "전체")
PY
```

같은 PC의 작업 폴더에서 실행합니다. 아래는 [Cisco의 전달 규칙](https://www.cisco.com/c/en/us/td/docs/switches/lan/c9000/lyr2-fwd/cdp-lldp-mac-udld/cdp-lldp-mac-udld-configuration-guide/configure-mac.html)에 따라 계산한 값을 [파이썬 자습서의 형식](https://docs.python.org/3.15/tutorial/datastructures.html#dictionaries)으로 적은 예시입니다.

```console
$ python3 switch.py
A → B | 표 {'A': 1} | 출력 [2, 3, 4]
A → B | 표 {'A': 1} | 출력 [2, 3, 4]
B → A | 표 {'A': 1, 'B': 2} | 출력 [1]
A → B | 표 {'A': 1, 'B': 2} | 출력 [2]
A → 전체 | 표 {'A': 1, 'B': 2} | 출력 [2, 3, 4]
```

첫 두 줄과 넷째 줄을 비교해 보세요. 셋 다 목적지는 B입니다. 처음 두 번은 1번을 뺀 세 포트로 나갑니다. 셋째 줄에서 표에 `'B': 2`가 생기고 나서야 2번으로만 나갑니다.

## 표에 적을 때는 출발지를 봅니다

첫 프레임에는 A와 B의 주소가 둘 다 적혀 있습니다. 스위치는 A가 보낸 프레임을 1번에서 받았으니 A가 1번 쪽에 있다는 걸 압니다. B의 주소만 보고는 B가 어디에 있는지 알 수 없습니다.

이렇게 **출발지 MAC 주소와 들어온 포트를 짝지어 기록하는 일**을 학습이라고 합니다.

코드에서 `fdb`가 이 주소 표입니다. `fdb[src] = port`로 출발지를 기록하고 `fdb.get(dst)`로 목적지를 찾습니다.

| 받은 프레임 | 출발지로 학습 | 목적지로 조회 | 같은 VLAN에서 전달 가능한 1~4번 중 선택 |
| --- | --- | --- | --- |
| 1번에서 A → B | A는 1번 | B 없음 | 2, 3, 4 |
| 1번에서 다시 A → B | A는 1번 | 여전히 B 없음 | 2, 3, 4 |
| 2번에서 B → A | B는 2번 | A는 1번 | 1 |
| 1번에서 A → B | A는 1번 | B는 2번 | 2 |

B의 답장은 처음부터 1번으로만 나갑니다. 답장의 목적지는 A입니다. 스위치는 첫 프레임을 받을 때 이미 A의 위치를 배웠습니다.

한 포트에 다른 스위치를 연결하면 그 너머에 컴퓨터가 여러 대 있을 수 있습니다. 1번으로 들어온 프레임의 목적지를 표에서 찾았더니 1번이라고 해 봅니다. 목적지가 이미 프레임이 온 쪽에 있으니 이 스위치는 어디로도 내보내지 않습니다. 코드의 `out = []`가 이 경우입니다.

## 세 포트로 나가면 브로드캐스트일까

파이썬 출력에서 첫 줄과 마지막 줄은 둘 다 `[2, 3, 4]`로 끝납니다. 둘을 구별하려면 **프레임의 목적지 주소**를 봅니다.

첫 줄처럼 한 대의 주소를 적어 보내는 방식을 유니캐스트라고 합니다. 목적지 주소가 스위치의 표에 없으면 미학습 유니캐스트입니다.

이때 스위치는 프레임이 들어온 포트를 뺍니다. 같은 VLAN에 남은 포트 중 전달 가능한 곳마다 프레임을 복사해 보냅니다. 이를 플러딩이라고 합니다. C와 D 쪽으로 나간 복사본에도 목적지는 그대로 B입니다.

마지막 줄의 `전체`는 브로드캐스트 주소 `ff:ff:ff:ff:ff:ff`입니다. 처음부터 같은 망의 장비 전체에 보낸 프레임입니다. 그래서 표에 B가 있어도 2번, 3번, 4번으로 나갑니다.

## B로 계속 보내는데도 표에서 B가 사라집니다

앞의 코드에서는 한 번 배운 주소가 표에 계속 남습니다. 실제 스위치는 학습한 항목의 유효 시간이 지나면 그 항목을 지웁니다. 이를 에이징(aging)이라고 합니다.

유효 시간을 [IEEE 802.1Q의 기본값](https://www.ieee802.org/1/files/public/YANGs/ieee802-dot1q-bridge@2022-10-29.yang)인 300초로 설정했다고 해 봅니다. **B가 보낸 프레임**이 스위치에 들어올 때마다 B의 유효 시간은 다시 300초가 됩니다. A가 B로 아무리 자주 보내도 그때마다 갱신되는 항목은 A뿐입니다.

```seq
title: B가 받기만 하면 다시 세 포트로 나갑니다
desc: 같은 VLAN의 네 포트가 모두 전달 가능하고 학습한 주소의 유효 시간은 300초입니다.
actors: [A, 스위치, B, C와 D]
msgs:
  - { note: B를 2번으로 학습, at: 스위치 }
  - { from: A, to: 스위치, t: 목적지 B }
  - { from: 스위치, to: B, t: 2번, tone: green }
  - { gap: B가 마지막으로 보낸 뒤 300초가 지남 }
  - { note: B 항목 삭제, at: 스위치, tone: orange }
  - { from: A, to: 스위치, t: 목적지 B }
  - { from: 스위치, to: B, t: 2번 }
  - { from: 스위치, to: C와 D, t: 3번과 4번, d: 목적지는 B, tone: orange }
```

B로 가는 프레임이 C와 D 쪽에서도 계속 보인다면 스위치에서 MAC 주소 표를 봅니다. Cisco Catalyst라면 관리자 콘솔에서 B의 MAC 주소로 찾습니다. 블록 맨 앞의 `switch#`은 스위치 콘솔의 프롬프트입니다. 아래는 [Cisco 문서의 출력](https://www.cisco.com/c/en/us/support/docs/lan-switching/spanning-tree-protocol-stp-8021d/221722-troubleshoot-mac-flaps-loop-on-cisco-cat.html)에 B의 문서용 MAC 주소와 2번 포트를 넣은 예입니다.

```console
switch# show mac address-table address 0000.5e00.5302
          Mac Address Table
...
Vlan    Mac Address       Type        Ports
...
   1    0000.5e00.5302    DYNAMIC     Gi1/0/2
...
```

`DYNAMIC`은 스위치가 학습한 항목이라는 뜻입니다. 이 줄이 있으면 B를 2번으로 기억하고 있습니다. 리눅스 브리지라면 `bridge fdb show br br0`로 같은 표를 봅니다.

B의 줄이 없다면 B가 보낸 프레임이 이 스위치로 들어오는지 확인합니다. 꼭 A에 보낸 답장일 필요는 없습니다. B가 보낸 브로드캐스트가 2번으로 한 번만 들어와도 표에 다시 `'B': 2`가 생깁니다.
