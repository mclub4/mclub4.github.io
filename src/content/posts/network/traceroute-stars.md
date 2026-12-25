---
title: "traceroute에 별표 세 개가 나오면 장애일까"
description: "traceroute에서 별표가 중간에만 나올 때와 끝까지 이어질 때 각각 어디를 확인해야 하는지 살펴봅니다."
category: network
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "traceroute는 패킷을 보낼 때 TTL을 1부터 하나씩 늘립니다. TTL이 0이 되면 라우터가 보내는 ICMP Time Exceeded 메시지로 각 홉의 주소를 알아냅니다."
  - "별표는 정해진 시간 안에 응답이 오지 않았다는 뜻입니다. 이후 홉과 목적지에서 응답이 왔다면 패킷은 별표가 찍힌 라우터를 통과했습니다."
  - "별표가 끝까지 이어지면 방화벽이 탐색 패킷만 막는지 확인합니다. 리눅스에서는 서비스가 쓰는 포트로 TCP 패킷을 보내 경로를 다시 확인합니다."
tags: [traceroute, tracert, mtr, TTL, ICMP, 별표]
needs: [arp-next-hop]
next: [tcpdump-read, mtu-black-hole]
sources:
  - { t: "Microsoft, tracert 명령 설명과 출력 예시", u: "https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/tracert" }
  - { t: "traceroute 2.1.6 매뉴얼(Debian 13), 방식과 동시 탐색", u: "https://manpages.debian.org/trixie/traceroute/traceroute.1.en.html" }
  - { t: "RFC 1812 §4.3.2.8, 라우터의 ICMP 오류 속도 제한", u: "https://www.rfc-editor.org/rfc/rfc1812.html#section-4.3.2.8" }
  - { t: "리눅스 6.12 문서, icmp_ratelimit과 icmp_ratemask", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst" }
  - { t: "mtr 0.97 매뉴얼, 보고 모드와 Loss%", u: "https://github.com/traviscross/mtr/blob/v0.97/man/mtr.8.in" }
---

웹 서비스가 느리다는 연락을 받았습니다. 내 Windows PC에서 서버까지 경로를 확인해 보니 중간에 세 줄 연속으로 별표만 찍혔습니다. 그 구간의 라우터가 고장 난 걸까요?

## 17번 홉에서 응답이 왔습니다

Windows PC의 명령 프롬프트에서 `tracert`를 실행합니다. 아래 블록 맨 앞의 `C:\>`는 리눅스의 `$` 대신 명령 프롬프트가 띄우는 입력 표시입니다. `/d`를 붙이면 이름을 조회하지 않고 IP 주소만 표시합니다.

아래는 Microsoft 공식 문서의 출력 예시입니다. 원문은 `/d` 없이 실행한 결과라 각 홉의 이름을 뺐습니다. 대상 이름과 주소는 문서용으로 바꾸고 4~11번째 줄은 생략했습니다.

```console
C:\> tracert /d www.example.com
Tracing route to www.example.com [203.0.113.114]
over a maximum of 30 hops:

 1     1 ms     1 ms    <1 ms  192.0.2.1
 2    11 ms    13 ms     6 ms  192.0.2.20
 3    20 ms    11 ms    18 ms  198.51.100.1
...
12    49 ms    67 ms    46 ms  198.51.100.122
13    67 ms   287 ms     *     198.51.100.21
14     *        *        *     Request timed out.
15     *        *        *     Request timed out.
16     *        *        *     Request timed out.
17   204 ms    58 ms    51 ms  203.0.113.114

Trace complete.
```

맨 앞 숫자는 홉 번호입니다. 패킷이 라우터 한 대를 거치면 한 홉입니다. `tracert`는 경로를 확인하려고 홉마다 탐색 패킷을 세 번 보냅니다. 가운데 세 칸은 각 패킷을 보내고 응답을 받기까지 걸린 왕복 시간입니다. 맨 오른쪽은 응답한 장비의 IP 주소입니다.

14~16번 홉에서는 세 번 모두 응답이 없었습니다. 그런데 17번 홉인 목적지 `203.0.113.114`에서는 세 번 다 응답이 왔습니다.

## TTL을 하나씩 늘려 라우터를 찾습니다

IP 헤더에는 TTL이라는 칸이 있습니다. 라우터는 패킷을 [다음 홉](/posts/arp-next-hop/)으로 넘길 때마다 TTL을 1씩 줄입니다. TTL이 0이 되면 라우터는 패킷을 버리고 보낸 쪽에 ICMP Time Exceeded 메시지를 보냅니다. ICMP는 네트워크 오류나 상태를 알리는 메시지입니다.

`tracert`는 먼저 TTL을 1로 설정한 패킷을 보냅니다. 이때 돌아온 Time Exceeded 메시지의 출발지 주소가 1번 홉의 주소입니다.

응답이 오거나 대기 시간이 지나면 TTL을 1 늘려 다음 홉을 찾습니다. 마지막에는 패킷을 받은 목적지가 직접 응답합니다.

```seq
title: TTL을 1, 2, 3으로 늘려 보낼 때
actors: [내 PC, 1번 라우터, 2번 라우터, 목적지]
msgs:
  - { from: 내 PC, to: 1번 라우터, t: TTL 1 }
  - { from: 1번 라우터, to: 내 PC, t: Time Exceeded, d: 1번 홉의 주소를 알려 줌, dash: true, tone: blue }
  - { from: 내 PC, to: 2번 라우터, t: TTL 2, d: 1번 라우터를 지나며 1로 줄어듦 }
  - { from: 2번 라우터, to: 내 PC, t: Time Exceeded, dash: true, tone: blue }
  - { from: 내 PC, to: 목적지, t: TTL 3 }
  - { from: 목적지, to: 내 PC, t: 목적지의 답, d: "tracert는 Echo Reply", dash: true, tone: green }
```

## 응답이 늦어도 별표가 찍힙니다

Windows `tracert`의 기본 대기 시간은 패킷 하나당 4초입니다. 그 안에 응답이 오지 않으면 해당 칸에 `*`를 표시합니다. 리눅스 `traceroute`는 최대 5초 기다립니다.

Microsoft 문서에 따르면 일부 라우터는 TTL이 0이 돼도 Time Exceeded 메시지를 보내지 않습니다. [RFC 1812](https://www.rfc-editor.org/rfc/rfc1812.html#section-4.3.2.8)는 라우터에 ICMP 오류 메시지의 전송 빈도를 제한하는 기능을 두도록 권합니다.

리눅스 커널에서는 `icmp_ratelimit`으로 같은 상대에게 보내는 Time Exceeded 메시지의 최소 간격을 정합니다. 커널 문서에 나온 기본값은 1,000ms입니다. 다만 한동안 메시지를 보내지 않았다면 커널은 여섯 개까지 연달아 보낸 뒤 이 간격을 지킵니다([inetpeer.c](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inetpeer.c)).

17번째 홉에 닿으려면 패킷이 14~16번 라우터를 지나야 합니다. 목적지가 답했으니 **그 라우터들은 패킷을 넘겼고, Time Exceeded만 오지 않은 것**입니다. 13번 홉에 별표가 하나 찍힌 이유도 비슷할 수 있습니다. 중간 홉의 별표만으로는 라우터 고장이라고 단정할 수 없습니다.

30번째 줄까지 별표가 이어지고 서비스도 안 된다면 별표가 시작된 홉 근처부터 살펴봅니다. 다만 목적지 앞의 방화벽이 탐색 패킷만 막아도 별표가 끝까지 이어집니다.

## 리눅스에서는 TCP로도 확인합니다

Microsoft 문서와 traceroute 2.1.6 매뉴얼에 나온 기본값을 표로 정리했습니다.

| 도구와 옵션 | 보내는 패킷 | 목적지의 답 |
| --- | --- | --- |
| Windows `tracert` | ICMP Echo Request | ICMP Echo Reply |
| 리눅스 `traceroute` | UDP, 포트 번호를 33434번부터 1씩 늘림 | ICMP Port Unreachable |
| `traceroute -I` | ICMP Echo Request | ICMP Echo Reply |
| `sudo traceroute -T` | TCP SYN, 기본 80번 포트 | SYN-ACK 또는 RST |

목적지 앞의 방화벽은 쓰지 않는 UDP 포트를 막는 경우가 많습니다. 그러면 웹 서비스가 정상이어도 리눅스 `traceroute`에 끝까지 별표가 찍힙니다.

이때는 서비스 포트로 TCP 패킷을 보내 봅니다. TCP 방식에서는 프로그램이 패킷 헤더를 직접 만들 수 있는 원시 소켓(raw socket)을 씁니다. 그래서 `sudo`가 필요합니다.

리눅스 서버에서 `sudo traceroute -n -T -p 443 203.0.113.114`를 실행합니다. `-n`은 이름 대신 IP 주소를 표시합니다. 출력의 모양은 앞의 `tracert`와 같아서 줄마다 홉 번호, 주소, 시간이 나옵니다. 마지막 줄에 `203.0.113.114`와 시간이 찍히면 443번 포트까지 TCP 패킷이 닿은 것입니다.

리눅스 `traceroute`는 탐색 시간을 줄이려고 기본 설정에서 패킷을 16개까지 한꺼번에 보냅니다. 매뉴얼에 따르면 라우터가 ICMP 응답 빈도를 제한할 때는 일부 응답을 받지 못할 수 있습니다. 별표가 불규칙하게 나타나면 `-N 1`을 붙여 패킷을 하나씩 보냅니다.

## mtr의 Loss%도 마지막 줄부터 봅니다

`mtr`은 같은 경로로 1초마다 탐색 패킷을 보냅니다. 각 홉에서 응답을 받지 못한 비율이 `Loss%`입니다.

리눅스 서버에서 `mtr -n -r -c 10 203.0.113.114`를 실행하면 10번 탐색한 뒤 결과를 표로 보여 줍니다. `Snt`는 각 홉에 보낸 패킷 수입니다. 10번 중 6번만 응답이 왔다면 그 홉의 `Loss%`는 40%입니다.

```compare
title: 3번 홉의 Loss%가 40%일 때
panels:
  - t: 응답 제한일 수 있음
    tone: green
    list:
      - "3번 홉 | Loss% 40"
      - "4번 홉 | Loss% 0"
      - "목적지 | Loss% 0"
    note: 뒤 홉이 모두 답하므로 패킷은 3번을 지나갑니다.
  - t: 그 구간부터 의심
    tone: red
    list:
      - "3번 홉 | Loss% 40"
      - "4번 홉 | Loss% 40"
      - "목적지 | Loss% 40"
    note: 손실이 목적지까지 이어집니다.
foot: 같은 경로를 10번씩 물었다고 가정한 예시입니다.
```

목적지까지 손실이 이어지면 처음 손실이 나타난 홉 근처부터 살펴봅니다. 중간 홉의 `Loss%`만 높고 목적지는 0이라면 해당 라우터가 ICMP 응답을 적게 보냈을 수 있습니다.
