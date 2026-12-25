---
title: "TCP는 중간에 빠진 데이터를 어떻게 알아낼까"
description: "세 번째 조각까지 왔는데도 ACK가 그대로인 이유와 서버가 두 번째 조각을 다시 보내는 시점을 살펴봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "TCP의 누적 ACK는 빈틈없이 받은 마지막 바이트의 다음 번호를 알립니다."
  - "SACK을 쓰면 빈 구간 뒤에 도착한 바이트의 범위도 알릴 수 있습니다."
  - "보낸 쪽은 중복 ACK나 전송 시각을 근거로 손실을 판단하면 타이머가 만료되기 전에도 다시 보냅니다."
tags: [TCP, 누적 ACK, SACK, 재전송, RACK, RTO]
needs: [tcp-handshake]
next: [mtu-black-hole, nic-rx-path, nagle-delayed-ack]
sources:
  - { t: "RFC 9293 §3.4, 바이트의 순서 번호와 누적 ACK", u: "https://www.rfc-editor.org/rfc/rfc9293.html#section-3.4" }
  - { t: "RFC 2018, SACK 블록의 양 끝과 수신자의 응답", u: "https://www.rfc-editor.org/rfc/rfc2018.html" }
  - { t: "RFC 5681 §2와 §3.2, 중복 ACK와 빠른 재전송", u: "https://www.rfc-editor.org/rfc/rfc5681.html" }
  - { t: "RFC 8985, RACK의 손실 판정과 TLP", u: "https://www.rfc-editor.org/rfc/rfc8985.html" }
  - { t: "RFC 6298, 재전송 타이머의 계산과 만료", u: "https://www.rfc-editor.org/rfc/rfc6298.html" }
---

파일을 내려받다가 진행률이 잠깐 멈춥니다. 그동안에도 내 컴퓨터에는 파일의 뒷부분이 계속 도착합니다. 그런데 다운로드 프로그램은 중간에 빠진 몇 바이트를 기다리느라 그 뒷부분을 읽지 못합니다.

## 첫 번째와 세 번째 조각만 받아 봅니다

서버가 `ABCD`, `EFGH`, `IJKL`을 차례로 보냅니다. 가운데 `EFGH`가 도중에 사라졌다고 해 봅니다.

[연결을 맺을 때 정한 시작 번호](/posts/tcp-handshake/)를 0으로 놓으면 첫 데이터는 1번부터 시작합니다. 여기서는 알파벳 한 글자가 1바이트입니다. TCP가 조각에 적는 시퀀스 번호(`seq`)는 그 조각의 첫 바이트 번호입니다. 네 글자씩 보내니 각 조각의 번호는 1, 5, 9입니다.

내 컴퓨터가 서버에 보낼 답을 파이썬으로 계산해 봅니다. 실제 패킷은 보내지 않습니다. 이 모형에서는 가운데 한 구간만 빠질 수 있고, 조각이 올 때마다 한 번씩 답합니다.

내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 모형을 저장합니다.

```bash
work=$(mktemp -d /tmp/tcp-loss.XXXXXXXX) && cd "$work" &&
cat > ack.py <<'PY'
import sys

data = "ABCDEFGHIJKLMNOPQRST"
waiting = {}
ack = 1
ready = ""

for seq in map(int, sys.argv[1:]):
    for i in range(seq, seq + 4):
        waiting[i] = data[i - 1]
    while ack in waiting:
        ready += waiting.pop(ack)
        ack += 1

    sack = f"[{min(waiting)},{max(waiting) + 1})" if waiting else "-"
    print(f"seq={seq}  ACK={ack}  SACK={sack}  읽기 가능={ready}")
PY
```

`waiting`에는 도착한 글자를 번호별로 넣습니다. 다음에 읽을 번호(`ack`)가 있으면 그 글자를 `ready`로 옮깁니다. 빈 번호를 만나면 거기서 멈춥니다.

도착한 순서대로 각 조각의 첫 번호를 적습니다. 같은 PC의 작업 폴더에서 파이썬 3으로 실행합니다.

```console
$ python3 ack.py 1 9
seq=1  ACK=5  SACK=-  읽기 가능=ABCD
seq=9  ACK=5  SACK=[9,13)  읽기 가능=ABCD
```

둘째 줄에서 9번부터 네 글자를 더 받았는데도 `ACK=5`입니다. 맨 오른쪽에 나온 글자도 여전히 `ABCD`뿐입니다. TCP는 프로그램에 데이터를 순서대로 건네므로 `EFGH`를 건너뛰고 `IJKL`부터 줄 수는 없습니다.

## ACK는 왜 5에 멈췄을까

TCP는 **앞에서부터 빈틈없이 받은 구간**을 한 번에 확인해 줍니다. 이를 누적 ACK라고 합니다. 4번까지 이어졌으니 다음에 받을 5번을 답에 적습니다.

그런데 서버가 `ACK=5`만 보면 9번부터 보낸 데이터가 도착했는지 알 수 없습니다. 이때 쓰는 TCP 옵션이 선택적 확인 응답(SACK)입니다. 연결을 맺을 때 서버가 SACK을 허용했다고 해 봅니다. 그러면 내 컴퓨터는 ACK에 따로 받은 구간도 적어 보낼 수 있습니다.

```bits
title: 세 번째 조각을 받은 직후
desc: 한 칸이 1바이트이고 숫자는 각 바이트의 번호입니다.
rows:
  - cells: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    groups:
      - { n: 4, t: ABCD 수신, tone: green }
      - { n: 4, t: EFGH 미도착, tone: red }
      - { n: 4, t: IJKL 보관, tone: blue }
foot: "SACK을 쓰는 이 예에서 보낸 답은 `ACK=5`, `SACK=[9,13)`입니다."
```

`[9,13)`처럼 SACK에 적는 한 구간을 블록이라고 합니다. 왼쪽은 첫 번호이고 오른쪽은 마지막 번호의 다음 값입니다. 9번부터 12번까지 **이미 받았다**는 뜻입니다.

서버는 ACK의 5와 SACK 블록의 왼쪽 끝인 9를 비교합니다. 내 컴퓨터가 5번을 기다리는데 9번부터는 벌써 받았습니다. 그 사이에 빠진 데이터는 5~8번입니다.

## 서버는 언제 다시 보낼까

두 번째 조각이 잠시 늦어져서 도착 순서만 바뀌어도 답은 똑같습니다. 서버가 곧장 5~8번을 다시 보내면 같은 데이터가 두 번 도착할 수 있습니다.

이번에는 5~8번이 비어 있는 동안 네 번째와 다섯 번째 조각까지 도착합니다. 같은 PC의 작업 폴더에서 두 조각의 시작 번호를 더 넣어 봅니다.

```console
$ python3 ack.py 1 9 13 17
seq=1  ACK=5  SACK=-  읽기 가능=ABCD
seq=9  ACK=5  SACK=[9,13)  읽기 가능=ABCD
seq=13  ACK=5  SACK=[9,17)  읽기 가능=ABCD
seq=17  ACK=5  SACK=[9,21)  읽기 가능=ABCD
```

맨 위의 `ACK=5`는 4번까지 받았다고 처음 알리는 답입니다. 다음 세 줄에서는 ACK 번호가 그대로인데 SACK 블록은 네 바이트씩 길어집니다. 여기서는 같은 ACK 번호로 새 구간의 도착을 알리는 답을 중복 ACK로 셉니다. `ACK=5`가 네 번 왔으니 **중복은 세 번**입니다.

누적 ACK 번호가 바뀌지 않은 채 중복 ACK가 세 번 오면 서버는 5번부터 다시 보냅니다. 재전송 타이머가 만료될 때까지 기다리지 않습니다. 이게 RFC 5681에서 정한 빠른 재전송 방식입니다. 리눅스는 [`tcp_recovery` 기본값 1](https://docs.kernel.org/6.12/networking/ip-sysctl.html)로 아래의 RACK을 켜 두므로, 실제 서버에서는 시간 기준 판정이 먼저 일어날 수 있습니다.

## 세 번째 조각이 끝이라면

처음처럼 세 조각만 보냈다면 중복 ACK는 한 번뿐입니다. 그래도 서버는 SACK 덕분에 나중에 보낸 세 번째 조각이 먼저 도착한 걸 압니다.

RACK은 이때 **두 번째 조각을 보낸 뒤 흐른 시간**으로 손실을 판단하는 방식입니다. 서버는 조각마다 보낸 시각을 기록해 둡니다. 세 번째 조각을 보내고 SACK을 받기까지 걸린 시간이 왕복 시간(RTT)입니다. 여기에 도착 순서가 뒤바뀔 때를 대비해 여유 시간을 더합니다.

계산하기 쉽게 왕복 시간을 20ms로 잡습니다. 여유 시간은 [RFC 8985](https://www.rfc-editor.org/rfc/rfc8985.html)의 기본값대로 최소 RTT의 4분의 1인 5ms입니다. 두 번째 조각을 보낸 시각이 0ms입니다.

```spans
title: RACK이 두 번째 조각의 손실을 판단하는 예
axis: { from: 0, to: 25, step: 5, unit: ms }
rows:
  - t: 두 번째 조각
    bars:
      - { from: 0, to: 20, t: 왕복 시간만큼 대기, tone: gray }
      - { from: 20, to: 25, t: 여유 5ms, tone: orange }
  - t: 세 번째 조각
    bars:
      - { from: 2, to: 22, t: 전송부터 SACK 도착까지, tone: blue }
foot: 세 번째 조각의 SACK이 22ms에 오고 두 번째 조각의 수신 확인은 오지 않는 경우입니다.
```

서버는 2ms에 세 번째 조각을 보냈고 22ms에 그 답을 받았습니다. 두 번째 조각을 보낸 지 이미 22ms가 지났으니 25ms까지는 3ms만 남았습니다. 그때까지도 5~8번을 받았다는 답이 없으면 서버는 이 구간을 손실로 판단합니다.

## 마지막 조각이 사라지면

이번에는 두 번째까지 도착하고 세 번째가 사라집니다. 네 번째 조각이 없으니 뒤에 보낸 데이터가 먼저 도착했다는 단서도 없습니다. 이때 서버는 답을 유도하려고 마지막 조각을 한 번 더 보낼 수 있습니다. 이를 TLP(Tail Loss Probe)라고 합니다.

답이 더 오지 않아도 재전송 타이머는 작동합니다. 서버는 측정한 왕복 시간과 그 변동 폭으로 타이머의 대기 시간(RTO)을 정합니다. 타이머가 만료되면 아직 확인받지 못한 맨 앞 구간부터 다시 보냅니다.

## 빠진 네 글자가 오면 여덟 글자를 더 읽습니다

처음처럼 가운데 `EFGH`만 빠진 경우로 돌아가 봅니다. 서버가 다시 보낸 `EFGH`가 도착합니다. 같은 PC의 작업 폴더에서 도착 순서 맨 끝에 5를 붙여 실행합니다.

```console
$ python3 ack.py 1 9 5
seq=1  ACK=5  SACK=-  읽기 가능=ABCD
seq=9  ACK=5  SACK=[9,13)  읽기 가능=ABCD
seq=5  ACK=13  SACK=-  읽기 가능=ABCDEFGHIJKL
```

마지막 줄에서 ACK가 5에서 13으로 건너뜁니다. 보관해 둔 `IJKL`까지 앞과 이어져서 다운로드 프로그램은 `EFGHIJKL`을 마저 읽을 수 있습니다.

서버에서 기록한 패킷을 볼 때는 먼저 TCP 연결 하나를 고릅니다. 그 안에서 5~8번을 처음 보낸 시각과 다시 보낸 시각을 찾습니다. 두 시각의 차이가 재전송까지 걸린 시간입니다. 그 뒤에 돌아온 `ACK=13`은 내 컴퓨터가 12번까지 빠짐없이 받았다는 뜻입니다.

패킷을 기록하지 않았다면 서버에서 연결별 통계부터 봅니다. 내 컴퓨터의 주소가 `192.0.2.10`이라면 `ss -ti dst 192.0.2.10`은 그 주소로 가는 연결마다 TCP 내부 값을 한 줄 더 찍습니다. [ss 소스](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/ss.c#L2713-L2720)에 따르면 재전송이 있었던 연결에는 `retrans:지금/누적`이, SACK으로 확인된 조각이 있으면 `sacked:`가 붙습니다. 서버 전체의 재전송 수는 `nstat -az TcpRetransSegs`로 봅니다. 같은 명령을 시간을 두고 두 번 실행해 값이 얼마나 늘었는지 비교합니다.
