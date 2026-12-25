---
title: "10기가 회선 두 개를 묶어도 왜 파일 복사는 빨라지지 않을까"
description: "같은 두 회선으로 백업하고 복원할 때, 스위치와 리눅스가 각각 어떤 기준으로 회선을 고르는지 확인합니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "10 Gbit/s 링크 두 개를 묶어도 같은 TCP 연결의 데이터를 한 링크로 보내면 그 연결의 한 방향 대역폭은 최대 10 Gbit/s입니다."
  - "여러 연결이 두 링크에 나뉘어 동시에 데이터를 보내면 한 방향으로 최대 20 Gbit/s를 쓸 수 있습니다."
  - "리눅스의 `802.3ad` 모드에서 서버가 보낼 때는 `xmit_hash_policy`를 보고, 서버가 받을 때는 맞은편 스위치의 송신 정책을 봅니다."
tags: [본딩, LACP, xmit_hash_policy, 해시, 대역폭]
needs: [lacp-bond]
next: [nic-rx-path, ecmp-hash]
sources:
  - { t: "리눅스 6.12, Linux Ethernet Bonding Driver HOWTO의 xmit_hash_policy", u: "https://docs.kernel.org/6.12/networking/bonding.html" }
  - { t: "리눅스 6.12 소스, bond_ip_hash와 bond_xmit_hash의 송신 해시 계산", u: "https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_main.c#L4286-L4347" }
  - { t: "IEEE 802.1AX-2020, Link Aggregation", u: "https://standards.ieee.org/ieee/802.1AX/6768/" }
  - { t: "Catalyst 9300 IOS XE 17.18.x, 포트 채널의 송신 정책", u: "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_etherchannels.html" }
  - { t: "Cisco Catalyst 9300 백서, show etherchannel load-balance 출력", u: "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9300-series-switches/white-paper-c11-741468.html" }
---

백업 서버에 초당 10기가비트(10 Gbit/s)짜리 회선 두 개를 묶었습니다. 큰 파일 하나를 백업 서버로 복사해 보니 회선이 하나일 때와 걸리는 시간이 비슷합니다. 그런데 여러 서버가 동시에 파일을 보내자 백업 서버의 수신 속도가 10 Gbit/s를 넘습니다.

## 백업 서버로 들어올 때는 스위치가 고릅니다

백업 서버와 스위치 사이의 회선 한 가닥을 링크라고 부르겠습니다. [LACP로 묶은 두 링크](/posts/lacp-bond/) 모두 데이터를 주고받을 수 있는 상태입니다. 파일을 백업할 때는 **백업 서버 바로 앞의 스위치**가 두 링크 중 하나를 고릅니다.

Cisco Catalyst 9300(IOS XE 17.18.x)의 관리자 콘솔에서 `switch#` 프롬프트 뒤에 입력해 송신 정책을 확인합니다. 아래는 [Cisco 백서](https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9300-series-switches/white-paper-c11-741468.html)에 나온 출력의 일부입니다.

```console
switch# show etherchannel load-balance
EtherChannel Load-Balancing Configuration:
        src-mac
...
```

`src-mac`은 출발지 MAC 주소를 보고 링크를 고른다는 뜻입니다. [Cisco 설정 안내서](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-18/configuration_guide/lyr2/b_1718_lyr2_9300_cg/configuring_etherchannels.html)에 따르면 Catalyst 9300의 기본값입니다. 이더넷에서 데이터를 주고받는 단위를 프레임이라고 합니다. 프레임의 출발지 MAC 주소는 그 구간에서 프레임을 보낸 장치의 주소입니다.

처음에 파일 하나를 보낸 서버는 백업 서버와 같은 망에 있습니다. 이 서버가 TCP 연결 하나로 파일을 보내는 동안 출발지 MAC 주소는 그대로입니다. 파일이 아무리 커도 스위치는 한 링크로만 보냅니다.

여러 대가 서로 다른 MAC 주소로 보내면 스위치가 두 링크를 다 써서 수신 속도가 10 Gbit/s를 넘을 수 있습니다.

다른 망에 있는 서버들이 [게이트웨이](/posts/arp-next-hop/)의 같은 포트를 거쳐 보내면 사정이 달라집니다. 스위치가 보는 출발지 MAC 주소는 전부 그 포트의 주소입니다. 이때는 보내는 서버가 늘어도 `src-mac` 정책을 쓰면 한 링크에 몰립니다.

## 빈 링크로 다음 프레임을 보내면 어떨까

스위치의 포트 A에는 보낼 데이터가 쌓여 있고 포트 B는 비어 있습니다. 같은 TCP 연결에서 온 프레임 두 개를 A와 B에 차례로 맡겨 봅니다.

```seq
title: 같은 TCP 연결의 프레임을 번갈아 보냈다면
actors: [스위치, 포트 A, 포트 B, 백업 서버]
msgs:
  - { from: 스위치, to: 포트 A, t: 첫 번째 }
  - { note: 앞선 전송이 끝나기를 기다림, at: 포트 A, tone: orange }
  - { from: 스위치, to: 포트 B, t: 두 번째 }
  - { from: 포트 B, to: 백업 서버, t: 두 번째 도착, tone: blue }
  - { from: 포트 A, to: 백업 서버, t: 첫 번째 도착, tone: orange }
foot: 두 포트의 속도가 같아도 기다리는 시간이 다르면 순서가 바뀔 수 있습니다.
```

첫 번째 프레임이 A에서 기다리는 사이 두 번째가 먼저 도착했습니다. 링크를 묶는 표준인 [IEEE 802.1AX의 공개 초안](https://1.ieee802.org/wp-content/uploads/2019/03/802-1AX-Rev-d1-0.pdf#page=37)은 이런 역전을 막는 방법을 설명합니다. 순서를 지켜야 하는 프레임끼리 한 링크로 보내는 방식입니다.

여기서는 TCP 연결 하나에서 한쪽으로 가는 데이터를 한 흐름이라고 하겠습니다. 파일 열 개를 같은 TCP 연결로 보내도 한 흐름입니다. 반대로 복사 프로그램이 파일 하나를 나눠 TCP 연결 여러 개로 보내면 흐름도 여러 개입니다.

다만 앞의 스위치는 출발지 MAC 주소가 같으면 이 흐름들을 구별하지 못합니다. 두 서버 사이에서 연결을 더 열어 두 링크를 다 쓰려면 연결마다 달라지는 정보가 필요합니다.

## 복원할 때는 백업 서버가 고릅니다

이제 백업 서버가 원래 서버로 파일을 돌려보냅니다. 데이터가 반대 방향으로 흐르니 이번에는 백업 서버의 리눅스가 링크를 고릅니다.

리눅스 6.12에서 `802.3ad`로 묶은 장치 이름이 `bond0`이라고 하겠습니다. 백업 서버에서 `xmit_hash_policy`를 읽어 송신 정책을 확인합니다. 아래는 [커널 소스의 출력 형식](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_sysfs.c#L209-L220)을 따른 예시입니다.

```console
$ cat /sys/class/net/bond0/bonding/xmit_hash_policy
layer3+4 1
```

앞의 `layer3+4`는 정책 이름이고 뒤의 [1은 그 정책의 번호](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/if_bonding.h#L92-L97)입니다. 리눅스 본딩 드라이버의 기본값은 `layer2`입니다. 양쪽 MAC 주소의 마지막 한 바이트와 프레임에 실린 프로토콜의 종류를 봅니다. 이 값들이 같으면 TCP 연결을 더 열어도 같은 링크로 갑니다.

예시 서버는 `layer3+4`를 씁니다. 조각나지 않은 IPv4 패킷으로 TCP 데이터를 보낼 때는 양쪽 IP 주소와 TCP 포트 번호를 봅니다. 같은 두 서버 사이에서도 새 TCP 연결을 열면 포트 번호가 달라질 수 있습니다.

이 네 값을 섞어 만든 숫자가 **해시**입니다. 커널은 [해시를 송신 가능한 링크 수로 나눈 나머지](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_main.c#L5267-L5282)로 링크를 고릅니다. 링크가 둘이면 나머지는 0이나 1입니다. 지금 어느 링크가 더 한가한지는 계산에 들어가지 않습니다.

> [!WARNING]
> IP 패킷이 여러 조각으로 나뉘면 `layer3+4`는 해시 계산에서 포트 번호를 뺍니다. 한 흐름에 조각난 패킷과 온전한 패킷이 섞이면 서로 다른 링크로 나가 순서가 바뀔 수 있습니다.

## 포트 번호를 하나 바꾸면 링크도 바뀔까

백업 서버 `192.0.2.20`의 TCP 포트 443에서 `192.0.2.10`으로 파일을 보냅니다. 받는 쪽 포트만 바꿔 봅니다. 두 링크의 순서는 그대로이고 IPv4 패킷은 조각나지 않습니다.

커널이 숫자를 섞을 때 쓰는 연산이 XOR(`^`)입니다. 두 수를 2진수로 썼을 때 같은 자리의 숫자가 다르면 1, 같으면 0을 남깁니다.

커널은 두 포트 번호를 이어 붙인 32비트 값에 양쪽 IP 주소를 차례로 XOR합니다. 이 값을 `h`라고 하면 다음 계산은 `h ^ (h >> 16)`입니다. 원래 값과 오른쪽으로 16비트 옮긴 값을 섞습니다. 그 결과를 새 `h`로 삼아 `h ^ (h >> 8)`을 계산합니다. 그러면 맨 아래 한 바이트에 주소와 포트의 각 바이트를 모두 XOR한 값이 남습니다.

마지막으로 맨 오른쪽 비트를 버리고 링크 수로 나눈 나머지를 구합니다. 링크가 둘이면 끝에서 두 번째 비트가 곧 링크 번호입니다. 그래서 아래 코드는 그 비트가 들어 있는 맨 아래 한 바이트만 계산합니다.

두 주소의 앞 세 바이트 `192.0.2`는 서로 같아서 XOR하면 0입니다. 주소에서는 20과 10만 남습니다. 포트 번호는 256으로 나눈 몫과 나머지로 두 바이트를 구합니다. 예를 들어 443은 `1 × 256 + 187`입니다.

본딩 장치 없이 숫자만 계산해 봅니다. 내 PC의 Bash에서 `bash`부터 마지막 `BASH`까지 실행합니다. 아래는 [리눅스 6.12의 계산식](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_main.c#L4286-L4299)을 [Bash 산술식](https://man7.org/linux/man-pages/man1/bash.1.html#ARITHMETIC_EVALUATION)으로 옮겨 얻은 출력 예시입니다.

```console
$ bash <<'BASH'
for port in 49152 49152 49153 49154; do
  byte=$((20 ^ 10 ^ (443 / 256) ^ (443 % 256) ^ (port / 256) ^ (port % 256)))
  link=$(( (byte >> 1) % 2 ))
  printf '포트 %d  아래 한 바이트 %d  링크 %d\n' "$port" "$byte" "$link"
done
BASH
포트 49152  아래 한 바이트 100  링크 0
포트 49152  아래 한 바이트 100  링크 0
포트 49153  아래 한 바이트 101  링크 0
포트 49154  아래 한 바이트 102  링크 1
```

첫 두 줄은 한 흐름에서 연달아 보낼 두 프레임을 가정했습니다. 49152는 `192 × 256 + 0`입니다. 여섯 수를 XOR하면 `20 ^ 10 ^ 1 ^ 187 ^ 192 ^ 0 = 100`입니다. `100 >> 1`은 100을 2로 나눈 몫인 50입니다. `50 % 2`는 50을 2로 나눈 나머지인 0입니다.

셋째 줄은 다른 연결인데도 링크 0입니다. 101도 2로 나눈 몫이 50이기 때문입니다. 마지막 줄에서야 몫이 51이 되고 나머지가 1이 됩니다.

```compare
title: 같은 두 IP 사이에서 TCP 연결 두 개로 동시에 복원할 때
desc: "리눅스 `layer3+4`에서 192.0.2.20의 443번 포트가 192.0.2.10으로 보냅니다."
panels:
  - t: 한 링크에 모인 경우
    list:
      - 링크 0으로 49152와 49153에 전송
      - 링크 1에는 복원 데이터 없음
    note: 두 연결을 합쳐 최대 10 Gbit/s
  - t: 두 링크로 나뉜 경우
    tone: blue
    list:
      - 링크 0으로 49152에 전송
      - 링크 1로 49154에 전송
    note: 두 연결을 합쳐 최대 20 Gbit/s
foot: 각 링크는 10 Gbit/s입니다. IPv4 패킷이 조각나지 않을 때 서버에서 스위치로 나가는 대역폭을 비교했습니다.
```

두 연결이 서로 다른 링크를 쓰면 이 구간에서 한 방향으로 쓸 수 있는 대역폭은 `10 + 10 = 20 Gbit/s`입니다. [RFC 6349 4.1.1절](https://www.rfc-editor.org/rfc/rfc6349.html#section-4.1.1)의 계산에는 각 프레임의 헤더와 프레임 사이의 간격도 들어갑니다. 그래서 파일 내용만 따지면 전송 속도는 이보다 낮습니다.

MTU(최대 전송 단위)가 1,500바이트라고 해 봅니다. 프레임 사이의 간격까지 합치면 프레임 하나가 회선에서 차지하는 크기는 1,538바이트입니다. IP 헤더와 TCP 헤더가 각각 20바이트라면 이 중 TCP 데이터는 1,460바이트입니다. 따라서 두 링크를 합쳐도 TCP 데이터 전송 속도는 최대 약 19 Gbit/s(`20 × 1,460 ÷ 1,538`)입니다. 받는 서버에 10 Gbit/s 회선이 하나뿐이라면 두 연결을 합쳐도 그 한도를 넘지 못합니다.

## 두 링크를 다 썼는지 확인합니다

백업 서버에서 `bond0`에 속한 물리 포트별로 [누적 송신 바이트 수](https://docs.kernel.org/6.12/networking/statistics.html)를 봅니다. 두 포트 이름이 `eth0`과 `eth1`이라고 해 봅니다. 복원 중에 백업 서버에서 아래 명령을 실행하면 두 포트의 값을 10초 간격으로 두 번 찍습니다.

```bash
for i in 1 2; do cat /sys/class/net/eth{0,1}/statistics/tx_bytes; sleep 10; done
```

셋째 줄에서 첫째 줄을 빼면 `eth0`, 넷째 줄에서 둘째 줄을 빼면 `eth1`이 10초 동안 보낸 바이트 수입니다. 다른 통신이 거의 없는데 한쪽만 크게 늘면 복원 데이터가 그쪽에 몰린 것입니다.

처음처럼 여러 서버가 백업 파일을 보낼 때는 같은 명령에서 `tx_bytes`를 수신량인 `rx_bytes`로 바꿔 비교합니다. 한쪽만 크게 늘었다면 스위치의 `src-mac`부터 확인합니다. 백업 서버에서 `xmit_hash_policy`를 바꿔도 스위치가 보내는 링크는 바뀌지 않습니다.

## 고르는 기준을 바꿉니다

들어오는 방향은 스위치에서 바꿉니다. 같은 망의 두 서버 사이에서도 연결마다 링크가 달라지려면 IP 주소와 TCP 포트를 함께 보는 `src-dst-mixed-ip-port`가 맞습니다.

> [!WARNING]
> Catalyst 9300의 `port-channel load-balance`는 전역 설정입니다. 이 스위치의 모든 포트 채널에 한꺼번에 적용되므로 다른 포트 채널의 흐름도 링크가 바뀔 수 있습니다. 작업 시간에 바꾸고, 바꾸기 전 `show etherchannel load-balance` 출력을 기록해 둡니다.

스위치 콘솔에서 아래 줄을 차례로 입력합니다.

```text
configure terminal
port-channel load-balance src-dst-mixed-ip-port
end
```

`switch# show etherchannel load-balance`를 다시 실행해 `src-mac` 자리에 `src-dst-mixed-ip-port`가 나오는지 봅니다. 되돌릴 때는 같은 방법으로 `port-channel load-balance src-mac`을 입력합니다. 재부팅 뒤에도 남기려면 `copy running-config startup-config`로 저장합니다.

나가는 방향은 백업 서버에서 바꿉니다. 앞의 `cat` 명령에 기본값 `layer2 0`이 나왔다면 지금 값을 기록해 두고 `layer3+4`로 바꿉니다. 리눅스 6.12 소스에서 이 옵션은 [본딩 장치를 내리지 않고 바꿀 수 있는](https://github.com/torvalds/linux/blob/v6.12/drivers/net/bonding/bond_options.c#L260-L266) 항목입니다.

```console
$ sudo ip link set bond0 type bond xmit_hash_policy layer3+4
$ cat /sys/class/net/bond0/bonding/xmit_hash_policy
layer3+4 1
```

되돌릴 때는 같은 명령에서 `layer3+4`를 `layer2`로 바꿉니다. 이 값은 재부팅하면 사라집니다. 남기려면 [netplan](https://netplan.readthedocs.io/en/stable/netplan-yaml/)의 `bond0` 아래 `parameters`에 `transmit-hash-policy: layer3+4`를 적고 `sudo netplan try`로 적용합니다. 확인하지 않으면 120초 뒤에 이전 설정으로 돌아갑니다.

바꾼 뒤 TCP 연결 여러 개로 복원하면서 위의 `for` 명령을 다시 실행합니다. 두 포트가 모두 크게 늘면 두 링크를 함께 쓰는 것입니다. 연결이 하나뿐이면 정책을 바꿔도 한 링크만 씁니다.
