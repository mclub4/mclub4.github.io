---
title: "스위치 사이에 랜선 하나를 더 꽂았더니 왜 통신이 멎을까"
description: "스위치 세 대를 삼각형으로 이으면 브로드캐스트가 몇 번이나 돌아오는지 세고, RSTP가 어느 포트에서 고리를 끊는지 살펴봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "이더넷 프레임에는 전달 횟수 제한이 없어 같은 VLAN의 전달 경로에 고리가 생기면 브로드캐스트가 계속 돌 수 있습니다."
  - "돌아온 사본에 새 브로드캐스트까지 더해지면 회선이 가득 차서 다른 통신도 멎을 수 있습니다."
  - "세 스위치를 삼각형으로 연결해도 RSTP로 경로를 정하면 대체 포트 하나가 데이터 전달을 막아 고리를 끊습니다."
tags: [STP, RSTP, L2 루프, 브로드캐스트, MAC 플래핑, BPDU]
needs: [trunk-port, switch-fdb]
next: [lacp-bond]
sources:
  - { t: "RFC 6325 1절, 이더넷 헤더에 없는 홉 제한", u: "https://www.rfc-editor.org/rfc/rfc6325.html#section-1" }
  - { t: "IEEE 802.1Q-2022, Bridges and Bridged Networks", u: "https://1.ieee802.org/maintenance/p802-1q-rev/" }
  - { t: "Cisco, Understand Rapid Spanning Tree Protocol (802.1w)", u: "https://www.cisco.com/c/en/us/support/docs/lan-switching/spanning-tree-protocol/24062-146.html" }
  - { t: "Cisco, Catalyst 스위치에서 MAC 플래핑과 루프 찾기", u: "https://www.cisco.com/c/en/us/support/docs/lan-switching/spanning-tree-protocol-stp-8021d/221722-troubleshoot-mac-flaps-loop-on-cisco-cat.html" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, show spanning-tree의 포트 역할과 상태", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html" }
---

스위치 B와 C는 둘 다 스위치 A에 연결돼 있습니다. A로 가는 랜선 하나가 끊겨도 통신할 수 있게 B와 C 사이에도 랜선을 꽂았습니다. 그런데 잘 쓰던 서버에 접속하는 데 한참 걸립니다. 잠시 뒤에는 아예 응답이 없습니다.

## 한 번 보낸 프레임이 A로 돌아옵니다

세 스위치를 잇는 [트렁크](/posts/trunk-port/)마다 VLAN 20을 허용했습니다. 그런데 VLAN 20에서는 고리를 막는 스패닝 트리(뒤에서 설명합니다)가 꺼져 있었습니다. 그래서 세 연결 모두 이 VLAN의 데이터를 양방향으로 전달합니다.

A에 연결된 PC가 VLAN 20 안의 장비 모두에게 이더넷 프레임 하나를 보냅니다. 이런 전송을 브로드캐스트라고 합니다. 스위치는 [같은 VLAN에서 데이터를 전달하는 포트](https://www.cisco.com/en/US/docs/internetworking/troubleshooting/guide/tr1923.html)마다 한 부씩 내보냅니다. 방금 프레임을 받은 포트는 뺍니다.

```map
title: VLAN 20에서 세 연결이 모두 열려 있을 때
desc: 실선은 원래 있던 랜선이고 점선은 새로 꽂은 랜선입니다.
size: [9, 5.5]
nodes:
  - { id: pc, x: 0, y: 0, w: 2, h: 1.5, t: PC }
  - { id: a, x: 3.5, y: 0, w: 2, h: 1.5, t: 스위치 A, tone: ink }
  - { id: b, x: 0.5, y: 4, w: 2, h: 1.5, t: 스위치 B, tone: blue }
  - { id: c, x: 6.5, y: 4, w: 2, h: 1.5, t: 스위치 C, tone: blue }
edges:
  - { from: pc, to: a, both: true }
  - { from: a, to: b, both: true, tone: blue }
  - { from: a, to: c, both: true, tone: blue }
  - { from: b, to: c, both: true, dash: true, tone: red }
foot: 한 부는 A → B → C → A, 다른 한 부는 A → C → B → A 순서로 돕니다.
```

B에서 온 사본을 받은 A는 B 쪽 포트만 빼고 C와 PC로 보냅니다. C에서 온 사본은 B와 PC로 보냅니다. 이렇게 이더넷 프레임이 스위치를 거쳐 제자리로 돌아오는 고리를 **L2 루프**라고 합니다.

라우터는 IPv4 패킷을 전달할 때마다 [TTL](https://www.rfc-editor.org/info/rfc1812/)을 줄이고 0이 되면 버립니다. [이더넷 헤더에는 이런 칸이 없고](https://www.rfc-editor.org/rfc/rfc6325.html#section-1), 스위치는 프레임 안의 TTL도 줄이지 않습니다.

## 스위치 사이를 몇 번 건널까

> [!WARNING]
> 실제 스위치에 랜선을 더 꽂아 시험하면 같은 VLAN을 쓰는 다른 장비도 통신이 끊길 수 있습니다. 여기서는 네트워크로 아무것도 보내지 않는 모형을 씁니다.

`PA`는 PC에서 A로 들어온 프레임입니다. `AB`는 A에서 B로 갈 사본입니다. **스위치 사이를 건넌 횟수만** 셉니다. 한 단계에 선 하나를 건너니 세 단계면 한 바퀴이고, 그다음을 보려고 네 단계까지 셉니다.

`frames`에는 방금 받은 프레임을, `sent`에는 이번 단계에 보낼 사본을 담습니다. `block`일 때만 C에서 B와 연결된 포트를 막습니다. 내 PC에서 새 Bash를 열고 아래 함수를 붙여 넣습니다.

```bash
count_frames() {
  local mode=$1 step pair from here to total=0 back=0
  local -a frames sent
  frames=(PA)
  for step in 1 2 3 4; do
    sent=()
    for pair in "${frames[@]}"; do
      from=${pair:0:1}
      here=${pair:1:1}
      [[ $mode == block && $pair == BC ]] && continue
      for to in A B C; do
        [[ $to == "$here" || $to == "$from" ]] && continue
        [[ $mode == block && $here$to == CB ]] && continue
        sent+=("$here$to")
        if [[ $to == A ]]; then
          back=$((back + 1))
        fi
      done
    done
    (( ${#sent[@]} == 0 )) && break
    printf '%d단계  %s\n' "$step" "${sent[*]}"
    total=$((total + ${#sent[@]}))
    frames=("${sent[@]}")
  done
  printf '전송 %d회, A로 복귀 %d회\n' "$total" "$back"
}
```

같은 PC의 Bash에서 먼저 세 연결이 다 열린 모형을 실행합니다. 아래는 [Bash 매뉴얼](https://man7.org/linux/man-pages/man1/bash.1.html)의 배열과 `printf` 규칙에 따라 계산한 출력 예시입니다.

```console
$ count_frames open
1단계  AB AC
2단계  BC CB
3단계  CA BA
4단계  AB AC
전송 8회, A로 복귀 2회
```

3단계에서 C와 B가 한 부씩 A로 보냈습니다. **4단계가 1단계와 똑같습니다.** 모형의 네 단계 제한을 풀면 PC가 더 보내지 않아도 다음 줄에는 다시 `BC CB`가 나옵니다.

이 삼각형에서는 단계마다 두 부씩, 네 단계 동안 `2 × 4 = 8`번 보냅니다. 한 바퀴 돌 때마다 사본 수가 두 배로 늘지는 않습니다. 문제는 앞서 보낸 사본이 도는 동안 새 브로드캐스트까지 들어온다는 점입니다. 이렇게 쌓인 프레임이 회선을 가득 채우면 서버의 응답도 제때 지나가지 못합니다.

## PC는 그대로인데 MAC 주소가 옮겨 다닙니다

스위치는 프레임의 출발지 MAC 주소와 들어온 포트를 짝지어 [MAC 주소 표](/posts/switch-fdb/)에 적고, 그 주소로 보낼 때 표에서 포트를 찾습니다. A는 처음에 PC의 MAC 주소 옆에 PC 쪽 포트를 적습니다. 그런데 3단계에 돌아온 두 사본에도 출발지 MAC 주소는 그대로입니다.

```seq
title: VLAN 20에서 CA가 BA보다 먼저 도착한 경우
actors: [PC, 스위치 A, 스위치 B, 스위치 C]
msgs:
  - { from: PC, to: 스위치 A, t: 최초 전송 }
  - { note: PC 주소 → PC 쪽 포트, at: 스위치 A, tone: green }
  - { gap: 세 연결이 모두 열린 상태에서 3단계에 도착한 두 사본 }
  - { from: 스위치 C, to: 스위치 A, t: CA }
  - { note: PC 주소 → C 쪽 포트, at: 스위치 A, tone: red }
  - { from: 스위치 B, to: 스위치 A, t: BA }
  - { note: PC 주소 → B 쪽 포트, at: 스위치 A, tone: red }
```

이때 PC로 가는 답이 C에서 A로 들어오면 어떻게 될까요? A는 표에 마지막으로 적은 대로 답을 B 쪽으로 보냅니다. 회선에 여유가 있어도 답이 엉뚱한 곳으로 갑니다.

같은 VLAN에서 한 MAC 주소가 서로 다른 포트에 번갈아 기록되는 현상을 [MAC 플래핑](https://www.cisco.com/c/en/us/support/docs/lan-switching/spanning-tree-protocol-stp-8021d/221722-troubleshoot-mac-flaps-loop-on-cisco-cat.html)이라고 합니다. 두 장비가 같은 MAC 주소를 써도 이렇게 기록됩니다. 랜선을 꽂은 직후 여러 주소가 같은 두 포트 사이를 오간다면 그 두 포트에서 배선을 따라가 봅니다.

## RSTP는 어느 쪽 포트를 막을까

랜선은 그대로 두고 데이터가 다니는 경로에서만 고리를 끊을 수 있습니다. 스위치끼리 이런 경로를 정하는 규약이 스패닝 트리 프로토콜(STP)입니다. 여기서는 연결이 바뀔 때 새 경로를 빠르게 정하는 [RSTP](https://www.cisco.com/c/en/us/support/docs/lan-switching/spanning-tree-protocol/24062-146.html)를 씁니다.

경로를 정할 때 기준으로 삼는 스위치를 루트라고 합니다. 세 스위치는 어느 스위치를 루트로 보는지, 자기 ID와 루트까지의 경로 비용을 BPDU라는 제어 프레임에 담아 알립니다.

브리지 ID가 `A < B < C`라면 가장 작은 A가 루트입니다. 나머지는 거치는 연결의 비용을 더한 경로 비용이 가장 적은 길을 찾습니다. 세 연결의 비용이 같다면 C는 한 구간인 A 직결 포트를 루트 포트로 고릅니다. B도 마찬가지입니다.

이제 B와 C를 잇는 선이 남습니다. 양쪽이 알린 루트와 경로 비용이 같으니 BPDU를 보낸 스위치의 ID를 비교합니다. ID가 더 작은 B 쪽 포트가 이 구간에서 데이터를 전달할 지정 포트가 됩니다. C 쪽은 **대체 포트**가 됩니다.

경로가 정해지면 대체 포트는 [`discarding` 상태](https://www.cisco.com/c/en/us/support/docs/lan-switching/spanning-tree-protocol/24062-146.html)에 머뭅니다. BPDU는 계속 받지만 일반 데이터는 전달하지 않고 출발지 MAC 주소도 배우지 않습니다.

## C 쪽만 막아도 A로 돌아오지 않습니다

함수에 `block`을 주면 C는 B로 사본을 보내지 않습니다. B에서 온 사본도 C가 버립니다. 내 PC의 같은 Bash에서 이 조건으로 다시 셉니다. 아래도 같은 Bash 매뉴얼의 규칙으로 계산한 출력 예시입니다.

```console
$ count_frames block
1단계  AB AC
2단계  BC
전송 3회, A로 복귀 0회
```

2단계에 `CB`는 사라졌는데 `BC`는 남았습니다. B의 지정 포트에서 보낸 사본은 선을 건넌 뒤 C의 대체 포트에서 버려집니다. 그래서 전송은 `2 + 1 = 3`회로 끝납니다. 3단계에 A로 돌아올 사본이 없습니다.

## A와 C 사이가 끊기면 어느 포트를 쓸까

C에는 B를 거쳐 A로 가는 길이 남아 있습니다. C에서 대체 포트가 루트 포트로 바뀌는지 확인해 봅니다.

세 스위치는 Cisco Catalyst 9300(IOS XE 17.18.x)입니다. [STP 설정 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_spanning_tree_protocol.html)에 따르면 기본 모드는 VLAN마다 RSTP를 실행하는 Rapid PVST+입니다. 도입부의 고리는 누군가 `no spanning-tree vlan 20`으로 이 VLAN의 STP를 꺼 둔 탓입니다. C의 `Gi1/0/1`은 A에, `Gi1/0/18`은 B에 연결돼 있습니다.

먼저 B와 C 사이의 랜선을 뽑아 고리를 끊습니다. 그다음 세 스위치에서 `show running-config | include spanning-tree`를 보고, `no spanning-tree vlan 20`이 있으면 아래처럼 다시 켭니다. `C#`은 스위치 C 콘솔의 프롬프트입니다. 둘째 줄은 모드가 `rapid-pvst`가 아닐 때만 넣습니다. 모드를 바꾸면 모든 VLAN의 경로를 다시 정하므로 점검 시간에 합니다.

```console
C# configure terminal
C(config)# spanning-tree mode rapid-pvst
C(config)# spanning-tree vlan 20
C(config)# end
```

세 스위치에서 STP를 켠 뒤 랜선을 다시 꽂고 C에서 VLAN 20을 조회합니다. 아래는 [Cisco 명령 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/command_reference/b_1718_9300_cr/layer_2_3_commands.html)의 출력 형식에 맞춰 역할과 상태까지만 남긴 예시입니다.

```console
C# show spanning-tree vlan 20
...
Interface           Role Sts ...
------------------- ---- --- ...
Gi1/0/1             Root FWD ...
Gi1/0/18            Altn BLK ...
```

`Root FWD`는 루트 포트로 데이터를 전달한다는 뜻입니다. C에서 B와 연결된 `Gi1/0/18`은 역할(`Role`)이 대체 포트(`Altn`)입니다. 이 포트의 상태(`Sts`)에 찍힌 `BLK`가 앞서 본 `discarding`에 해당합니다. 확인되면 세 스위치에서 `copy running-config startup-config`로 저장합니다.

서버나 PC 한 대만 꽂는 포트에는 `spanning-tree portfast`와 BPDU guard(`spanning-tree bpduguard enable`)를 켜 둘 수 있습니다. [안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_optional_spanning_tree_features.html)에 따르면 BPDU guard는 BPDU가 들어온 포트를 error-disabled 상태로 끕니다. 그 자리에 스위치를 꽂아도 포트가 닫힙니다.

A와 C 사이만 끊기고 경로가 다시 정해지면 C의 관리자 콘솔에서 같은 명령으로 확인합니다. 같은 안내서의 형식을 따른 출력 예시입니다.

```console
C# show spanning-tree vlan 20
...
Interface           Role Sts ...
------------------- ---- --- ...
Gi1/0/18            Root FWD ...
```

`Gi1/0/18`이 `Altn BLK`에서 `Root FWD`로 바뀌었습니다. 이제 VLAN 20에서 C는 새로 꽂아 둔 랜선으로 B를 거쳐 A에 닿습니다.
