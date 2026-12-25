---
title: "스위치도 IP 대역도 같은데 왜 통신이 안 될까"
description: "같은 IP 대역의 서버를 찾는 ARP 요청이 엉뚱한 서버에만 닿는 이유를 스위치의 VLAN 설정에서 찾습니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "같은 스위치에 연결한 두 서버가 같은 IP 대역을 써도 두 포트의 VLAN이 다르면 서로의 ARP 브로드캐스트를 받지 못합니다."
  - "스위치는 브로드캐스트를 받은 포트를 빼고 같은 VLAN에서 전달 가능한 포트로만 요청을 보냅니다."
  - "두 서버가 직접 통신해야 한다면 서버의 IP 대역과 스위치 양쪽 포트의 VLAN을 따로 확인합니다."
tags: [VLAN, 스위치, ARP, 브로드캐스트, 서브넷, 802.1Q]
needs: [switch-fdb]
next: [access-port, dhcp-relay]
sources:
  - { t: "IEEE 802.1Q-2022, Bridges and Bridged Networks", u: "https://1.ieee802.org/maintenance/p802-1q-rev/" }
  - { t: "Cisco Catalyst 9300 VLAN Configuration Guide, VLAN 안에서의 전달 범위", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlans.html" }
  - { t: "Cisco Catalyst 9000, show vlan brief 출력 예시", u: "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-switch/221717-troubleshoot-dhcp-on-catalyst-9000-switc.html" }
  - { t: "RFC 826, 이더넷에서 ARP 요청을 받고 응답하는 과정", u: "https://www.rfc-editor.org/rfc/rfc826.html" }
  - { t: "Bash 매뉴얼, 배열과 printf의 출력 형식", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
---

서버 A와 B가 스위치 한 대에 연결돼 있습니다. B의 랜선을 A 옆 빈자리에 옮겨 꽂자 연결 표시등이 다시 켜졌습니다. 두 서버의 IP 주소도 그대로인데 이제 A에서 B로 파일을 보낼 수 없습니다.

## 두 포트가 어느 VLAN에 속하는지 봅니다

스위치에서 랜선을 꽂는 자리를 포트라고 합니다. 지금은 1번부터 4번까지 차례로 A, B, C, D가 연결돼 있습니다. 한 스위치에서도 포트를 여러 묶음으로 나눠 서로 다른 망을 만들 수 있습니다. 이렇게 만든 가상 망 하나가 VLAN입니다.

여기서는 포트마다 VLAN을 하나씩 지정했습니다. Cisco Catalyst 9300의 관리 콘솔에서 `show vlan brief`를 입력합니다. 블록 맨 앞의 `switch#`은 리눅스 셸이 아니라 스위치 콘솔의 프롬프트입니다. 아래는 [Cisco 문서의 출력](https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-switch/221717-troubleshoot-dhcp-on-catalyst-9000-switc.html)에서 VLAN 번호와 이름, 포트 목록을 예시에 맞게 바꾼 화면입니다.

```console
switch# show vlan brief
VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
...
10   blue                             active    Gi1/0/1, Gi1/0/3
20   green                            active    Gi1/0/2, Gi1/0/4
...
```

`Ports` 열에서 각 이름의 마지막 숫자가 포트 번호입니다. A의 `Gi1/0/1`은 VLAN 10에 있습니다. 바로 옆에 꽂은 B의 `Gi1/0/2`는 한 줄 아래 VLAN 20에 있습니다.

## B를 찾는 요청을 C가 받습니다

A의 주소는 `192.0.2.73/24`, B의 주소는 `192.0.2.74/24`입니다. 두 주소는 [같은 IP 대역(서브넷)](/posts/subnet-cidr/)에 속합니다. 이 대역은 `192.0.2.0/24`입니다. A는 이 대역을 직접 연결된 네트워크로 판단하고 [B에게 데이터를 바로 보내기로 합니다](https://www.rfc-editor.org/rfc/rfc1122.html#page-47).

이더넷은 랜선으로 데이터를 주고받는 방식입니다. 이더넷에서는 MAC 주소로 랜카드를 구분합니다. A는 B의 MAC 주소를 몰라서 [ARP 요청](/posts/arp-next-hop/)을 보냅니다. “`192.0.2.74`를 쓰는 장비는 MAC 주소를 알려 주세요”라는 뜻입니다. 이 요청을 같은 망의 장비 전체에 한꺼번에 보내는 방식을 브로드캐스트라고 합니다.

C와 D에는 `198.51.100.0/24` 대역의 주소를 줬습니다. 네 포트 모두 정상이고 브로드캐스트를 막는 설정은 없습니다.

```compare
title: 같은 서버 네 대를 두 가지 기준으로 묶으면
desc: A가 B의 MAC 주소를 묻습니다. 네 포트 모두 각자 속한 VLAN에서 브로드캐스트를 전달할 수 있습니다.
panels:
  - t: IP 대역별로
    tone: gray
    list:
      - "A와 B · `192.0.2.0/24`"
      - "C와 D · `198.51.100.0/24`"
    note: A가 직접 보내려는 상대는 B입니다.
  - t: VLAN별로
    tone: blue
    list:
      - "A와 C · VLAN 10 (1번, 3번)"
      - "B와 D · VLAN 20 (2번, 4번)"
    note: A의 브로드캐스트는 C만 받습니다.
```

A는 IP 설정을 보고 **누구의 MAC 주소를 물을지** 정합니다. 스위치는 VLAN 설정을 보고 **어느 포트로 요청을 내보낼지** 정합니다.

[IEEE 802.1Q](https://1.ieee802.org/maintenance/p802-1q-rev/)는 이더넷 망을 VLAN으로 나누는 방식을 정합니다. [Catalyst의 VLAN 설정 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlans.html)에 따르면 스위치는 브로드캐스트를 같은 VLAN 안에서만 전달합니다.

스위치는 1번에서 받은 요청을 VLAN 10의 다른 포트인 3번으로 내보냅니다. 3번에 연결된 C는 요청을 받고 나서야 `192.0.2.74`가 자기 주소인지 확인합니다. 주소가 다르니 답하지 않습니다. 정작 그 주소를 쓰는 B에는 요청이 닿지 않습니다. 여기서는 B 대신 답해 주는 장비도 없습니다.

## 요청이 나가는 포트를 세어 봅니다

실제 스위치 없이도 Bash에서 같은 배치를 만들어 볼 수 있습니다. `vlan[2]=20`은 2번 포트가 VLAN 20에 속한다는 뜻입니다. `out`에는 1번으로 들어온 요청을 내보낼 포트만 모읍니다.

[스위치의 MAC 주소 표](/posts/switch-fdb/)를 `fdb`라고 쓰고 MAC 주소는 A와 B로 줄입니다. [Catalyst처럼 VLAN마다 주소를 따로 기억](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/int_hw/b_1718_int_and_hw_9300_cg/configuring_interface_characteristics.html)하려고 VLAN 번호와 MAC 주소를 짝지어 적습니다. 예를 들어 `10,A`에 1을 적으면 VLAN 10에서 A로 보낼 때 1번을 씁니다.

`ask_b`는 A가 B를 한 번 찾는 과정을 계산하는 함수입니다. 실제로 요청을 보내지는 않습니다. 내 리눅스 PC에서 Bash 4 이상을 새로 열고 다음 코드를 붙여 넣습니다.

```bash
vlan=([1]=10 [2]=20 [3]=10 [4]=20)

ask_b() {
    local v=${vlan[1]} p
    local -A fdb=()
    local -a out=()
    fdb["$v,A"]=1

    for p in 2 3 4; do
        if [[ ${vlan[p]} == "$v" ]]; then
            out+=("$p")
        fi
    done
    printf '요청이 나간 포트 %d개 [%s]\n' "${#out[@]}" "${out[*]}"

    for p in "${out[@]}"; do
        if [[ $p == 2 ]]; then
            fdb["$v,B"]=$p
            printf 'B의 응답은 %s번으로 들어와 %s번으로 나감\n' \
                "${fdb[$v,B]}" "${fdb[$v,A]}"
            return
        fi
    done
    printf 'B의 응답 없음\n'
}
```

첫 번째 `for`문은 2번부터 4번까지 돌면서 1번과 VLAN이 같은 포트를 `out`에 넣습니다. `${#out[@]}`는 그 개수입니다. 두 번째 `for`문은 목록에 B가 연결된 2번이 있을 때만 응답을 돌려보냅니다.

같은 PC의 Bash에서 `ask_b`를 실행합니다. [Bash 매뉴얼](https://man7.org/linux/man-pages/man1/bash.1.html)의 배열과 `printf` 설명에 따라 모형의 출력을 계산한 예시입니다.

```console
$ ask_b
요청이 나간 포트 1개 [3]
B의 응답 없음
```

VLAN 10의 두 포트에서 1번을 빼니 3번 하나만 남습니다. B에서 A를 찾아도 마찬가지입니다. VLAN 20의 2번과 4번 중 2번을 빼면 4번의 D만 요청을 받습니다.

## B가 꽂힌 2번만 VLAN 10으로 옮깁니다

먼저 배선 기록에서 B가 써야 할 VLAN을 확인합니다. 그 번호를 앞의 `show vlan brief`에서 B가 꽂힌 포트의 VLAN 번호와 비교합니다. 여기서는 기록에 VLAN 10이라고 적혀 있는데 새로 꽂은 2번은 VLAN 20입니다.

B의 랜선을 원래 포트로 되돌려도 됩니다. 2번 포트를 그대로 쓰려면 스위치 콘솔에서 그 포트 하나만 VLAN 10으로 옮깁니다. 바꾸기 전에 `show running-config interface gigabitethernet1/0/2`로 지금 설정을 적어 둡니다. 명령 순서는 [Catalyst의 VLAN 설정 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/vlan/b_1718_vlan_9300_cg/configuring_vlans.html)의 정적 접근 포트 절차를 따랐습니다.

```console
switch# configure terminal
switch(config)# interface gigabitethernet1/0/2
switch(config-if)# switchport mode access
switch(config-if)# switchport access vlan 10
switch(config-if)# end
switch# show vlan brief
...
10   blue                             active    Gi1/0/1, Gi1/0/2, Gi1/0/3
20   green                            active    Gi1/0/4
...
```

`Gi1/0/2`가 VLAN 10 줄로 옮겨 갔습니다. 이제 A에서 B로 `ping`을 보냅니다. iputils ping 소스의 출력 형식에 맞춘 예시이며 시간은 줄였습니다.

```console
$ ping -c 1 192.0.2.74
...
64 bytes from 192.0.2.74: icmp_seq=1 ttl=64 time=... ms
...
1 packets transmitted, 1 received, 0% packet loss, time ...
```

응답이 오면 `copy running-config startup-config`로 설정을 저장합니다. 저장하지 않으면 스위치를 다시 켤 때 2번 포트가 VLAN 20으로 돌아갑니다. 되돌릴 때는 같은 순서에서 `switchport access vlan 20`을 입력합니다.

같은 PC의 Bash에서 모형의 2번 포트도 바꾸고 `ask_b`를 다시 실행합니다. 아래도 [Bash 매뉴얼](https://man7.org/linux/man-pages/man1/bash.1.html)의 형식에 따라 계산한 출력 예시입니다.

```console
$ vlan[2]=10
$ ask_b
요청이 나간 포트 2개 [2 3]
B의 응답은 2번으로 들어와 1번으로 나감
```

IP 주소는 그대로입니다. 이번에는 VLAN 10의 세 포트 중 1번을 뺀 **2번과 3번**으로 요청이 나갑니다. B의 응답은 스위치가 A의 주소를 기억해 둔 1번으로만 돌아갑니다.
