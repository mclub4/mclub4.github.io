---
title: "길이 두 개인데 왜 트래픽은 한쪽으로만 흐를까"
description: "리눅스의 ECMP 해시 정책과 라우터 간 트래픽 쏠림을 살펴보고, 경로 하나가 빠지면 어떤 흐름이 옮겨 가는지 확인합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "해시로 경로를 고르는 ECMP는 같은 흐름의 패킷을 한 경로로 보냅니다. 회선 사용량은 따지지 않아 트래픽이 많은 흐름 몇 개가 한쪽에 몰릴 수 있습니다."
  - "리눅스의 IPv4 기본 정책(`fib_multipath_hash_policy` 0)은 출발지와 목적지 주소만 봅니다. 두 주소가 고정돼 있으면 TCP 연결을 늘려도 한 경로로 갑니다. 정책 1은 포트 번호도 봅니다."
  - "리눅스 기본 설정에서는 경로 하나가 빠지면 다른 경로를 쓰던 흐름도 옮겨 갈 수 있습니다. 리눅스 5.13부터 지원하는 resilient 그룹을 쓰면 이런 이동을 줄일 수 있습니다."
tags: [ECMP, 해시, fib_multipath_hash_policy, resilient hashing, BGP]
needs: [bgp]
next: [bond-hash, metallb-vs-cilium]
sources:
  - { t: "리눅스 6.12 문서, ip-sysctl의 fib_multipath_hash_policy와 seed", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst" }
  - { t: "리눅스 6.12 문서, Resilient Next-hop Groups", u: "https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/nexthop-group-resilient.rst" }
  - { t: "RFC 2992, ECMP 알고리즘 분석", u: "https://www.rfc-editor.org/rfc/rfc2992.html" }
  - { t: "Cisco, CEF polarization 기술 문서", u: "https://www.cisco.com/c/en/us/support/docs/ip/express-forwarding-cef/116376-technote-cef-00.html" }
  - { t: "리눅스 6.12 소스, fib_multipath_hash", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/route.c#L2016-L2070" }
---

리눅스 게이트웨이에서 외부로 나가는 두 회선의 경로 비용을 같게 설정했습니다. 밤마다 원격 서버에 데이터를 백업합니다. 그런데 백업이 시작되면 첫 번째 회선만 가득 차고 두 번째 회선은 거의 비어 있습니다.

## 같은 흐름의 패킷은 왜 한 경로로 보낼까

ECMP(Equal-Cost Multi-Path)는 목적지까지 비용이 같은 경로를 여럿 쓰는 방식입니다. 패킷을 넘겨받을 이웃 라우터를 다음 홉이라고 합니다. [BGP](/posts/bgp/)로 받은 경로라면 라우터가 여러 경로를 함께 쓰도록 설정했는지 확인합니다.

TCP 연결 하나에 속한 패킷들을 한 흐름으로 봅니다. 한 흐름을 두 경로로 나눠 보내면 [링크 묶음 글](/posts/bond-hash/)에서처럼 패킷의 도착 순서가 바뀔 수 있습니다.

라우터는 패킷 헤더의 일부 항목으로 해시 값을 계산해 경로를 고릅니다. 같은 흐름에서는 이 항목들의 값이 같습니다. 해시 설정과 경로 구성이 그대로라면 패킷은 같은 경로로 갑니다.

해시 계산에는 회선 사용량이 들어가지 않습니다. 두 경로를 고를 확률이 반반이고 각 흐름의 선택은 서로 독립이라고 가정합니다. 트래픽이 많은 흐름 두 개가 같은 경로로 갈 확률은 1/2입니다. 네 개가 모두 한쪽에 몰릴 확률은 `2 × (1/2)⁴ = 1/8`입니다.

작은 흐름이 많고 해시 값이 고르게 퍼지면 두 회선의 사용량도 비슷해지는 경향이 있습니다.

## 리눅스의 IPv4 기본 정책은 두 주소만 봅니다

해시 계산에 쓸 값은 `fib_multipath_hash_policy`로 정합니다. [리눅스 6.12 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst)에 따르면 IPv4의 기본값은 0입니다. 이때는 출발지와 목적지 주소만 씁니다. 정책 1은 아래 TCP 예에서 두 주소와 두 포트 번호, 프로토콜까지 다섯 값을 씁니다.

IPv6는 `net.ipv6.fib_multipath_hash_policy`로 따로 설정합니다. 정책 0은 주소와 프로토콜 정보 외에 흐름 레이블(flow label)도 씁니다. IPv6 헤더에서 흐름을 구분하는 값입니다.

백업 예에서는 양쪽 IPv4 주소가 고정돼 있습니다. 기본 정책을 쓰면 TCP 연결을 열 개로 늘려도 모두 같은 회선으로 나갑니다. 반대로 정책 1로 바꿔도 백업 도구가 TCP 연결 하나만 쓰면 한 회선만 씁니다. 백업 도구가 연결을 여러 개 열어야 정책 1의 효과가 납니다.

IPv4 다중 경로를 지원하는 리눅스 실습 서버에 네트워크 네임스페이스를 만듭니다. 장치와 경로를 따로 관리하는 공간입니다. `ecmp-lab`이 이미 있으면 첫 줄에서 멈춥니다. 커널의 [다중 경로 시험 코드](https://github.com/torvalds/linux/blob/v6.12/tools/testing/selftests/net/fib_tests.sh#L2524-L2533)처럼 가상 장치(dummy) 두 개에 다음 홉을 하나씩 지정합니다.

```bash
sudo ip netns add ecmp-lab &&
sudo ip -n ecmp-lab link add d0 up type dummy &&
sudo ip -n ecmp-lab link add d1 up type dummy &&
sudo ip -n ecmp-lab addr add 192.0.2.10/26 dev d0 &&
sudo ip -n ecmp-lab addr add 192.0.2.70/26 dev d1 &&
sudo ip -n ecmp-lab route add 198.51.100.0/24 \
  nexthop via 192.0.2.1 dev d0 nexthop via 192.0.2.65 dev d1
```

`ip route get`은 패킷을 보내지 않고 경로를 조회합니다. [ip-route(8)](https://github.com/iproute2/iproute2/blob/v7.4.0/man/man8/ip-route.8.in)의 `sport`와 `dport`는 각각 출발지와 목적지 포트입니다.

실습 서버에서 출발지 포트만 바꿔 열 번 조회하고 장치별로 횟수를 셉니다. 커널 소스와 `uniq -c`의 출력 형식에 맞춘 예입니다.

```console
$ for port in $(seq 40000 40009); do
>   sudo ip -n ecmp-lab route get 198.51.100.7 ipproto tcp sport "$port" dport 443
> done | grep -o 'dev d[01]' | sort | uniq -c
     10 dev d0
```

열 번 모두 `d0`이거나 모두 `d1`입니다. 정책 0에서는 [두 주소만 해시에 쓰므로](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/route.c#L2016-L2034) 포트 번호를 바꿔도 결과는 한 줄입니다.

정책은 네임스페이스마다 따로 설정합니다. 실습 서버에서 `ecmp-lab`의 정책만 1로 바꿉니다. 출력은 procps의 `sysctl` 소스에 맞춘 예입니다.

```console
$ sudo ip netns exec ecmp-lab sysctl -w net.ipv4.fib_multipath_hash_policy=1
net.ipv4.fib_multipath_hash_policy = 1
```

같은 반복문을 다시 실행해 `dev d0`과 `dev d1`이 모두 나오는지 확인합니다. 서로 다른 해시 값이 같은 경로를 가리키기도 합니다. 그래서 열 번 모두 같은 장치가 나올 수도 있습니다. `ecmp-lab`은 뒤에서 다시 씁니다.

> [!WARNING]
> 운영 게이트웨이에서 정책을 바꾸면 경로를 다시 고를 때 기존 연결도 다른 회선으로 옮겨 갈 수 있습니다.

## 다음 라우터에서 한쪽으로 몰리는 이유

라우터 A는 트래픽을 B1과 B2로 나눠 보냅니다. B1은 C1과 C2 중 하나를 고릅니다. 이때 A와 같은 기준을 쓰면 트래픽이 한쪽에 몰릴 수 있습니다. [Cisco 문서](https://www.cisco.com/c/en/us/support/docs/ip/express-forwarding-cef/116376-technote-cef-00.html)는 이런 쏠림을 polarization이라고 부릅니다.

그림에서 0과 1은 경로 번호입니다. 시드(seed)는 해시 계산에 쓰는 초깃값입니다.

```tree
title: 두 장비가 같은 해시로 길을 고를 때
root:
  t: 라우터 A
  d: 해시가 0쪽인 흐름을 B1로
  tone: ink
  children:
    - t: B1
      d: 해시가 0쪽인 흐름만 받음
      tone: blue
      children:
        - { t: C1, d: 받은 흐름 전부, tone: red }
        - { t: C2, d: 흐름 없음 }
    - t: B2
      d: 해시가 1쪽인 흐름만 받음
      tone: blue
foot: A와 B1이 같은 함수, 같은 입력, 같은 seed로 계산하고 길 수도 같다고 가정했습니다.
```

B1은 A가 0번 경로로 보낸 흐름만 받습니다. 같은 계산을 반복하면 결과는 또 0이므로 패킷이 모두 C1로 갑니다.

Cisco의 패킷 전달 방식인 CEF는 universal 알고리즘으로 쏠림을 줄일 수 있습니다. 부팅할 때 장비마다 무작위로 만든 값(universal ID)을 해시에 섞습니다. 문서에 나온 장비는 하드웨어 제약 때문에 경로 수가 짝수일 때 추가 처리가 필요합니다.

리눅스 6.11부터는 `fib_multipath_hash_seed`로 시드를 정합니다. 기본값 0이면 커널이 무작위로 만든 값을 씁니다. 여러 게이트웨이에 0이 아닌 같은 값을 지정하면 그림처럼 쏠릴 수 있습니다.

## 경로 하나가 빠지면 어떤 흐름이 옮겨 갈까

리눅스는 기본적으로 [RFC 2992](https://www.rfc-editor.org/rfc/rfc2992.html)의 hash-threshold 방식을 씁니다. 해시 값의 범위를 나눠 경로마다 연속된 구간을 하나씩 배정합니다. 경로가 빠지면 남은 구간이 넓어지면서 경계가 바뀝니다.

RFC 2992의 예에서는 해시 값이 고르게 분포하고 다섯 구간의 크기도 같습니다. 3번 경로가 빠지면 그 경로를 쓰던 흐름(전체의 1/5)은 2번과 4번으로 절반씩 나뉩니다.

경계가 바뀌면서 2번 경로를 쓰던 흐름의 1/4은 1번으로, 4번 경로를 쓰던 흐름의 1/4은 5번으로 옮겨 갑니다. 전체 흐름 중 `1/5 × (1/4 + 1/2 + 1/2 + 1/4) = 3/10`이 경로를 바꿉니다.

같은 IP 주소를 알리는 여러 서버에 ECMP로 트래픽을 나눠 보낼 때는 주의해야 합니다. [리눅스 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/nexthop-group-resilient.rst)에 따르면 패킷이 연결 기록이 없는 서버로 가면 TCP 연결이 끊길 수 있습니다.

리눅스 5.13부터 지원하는 resilient 그룹은 경로 변경의 영향을 줄여 줍니다. 해시 값으로 표에서 한 칸을 찾아 거기에 적힌 다음 홉으로 패킷을 보냅니다. 이 칸을 버킷이라고 합니다. 그림에서는 다음 홉 3이 빠져도 네 칸만 바꾸면 됩니다.

```bits
title: 버킷 20칸에서 다음 홉 3이 빠질 때
desc: 리눅스 문서의 그림을 옮겼습니다. 칸의 숫자는 다음 홉 번호입니다.
rows:
  - label: 빠지기 전
    cells: [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5]
    groups:
      - { n: 8, t: 그대로 }
      - { n: 4, t: 다음 홉 3, tone: red }
      - { n: 8, t: 그대로 }
  - label: 빠진 뒤
    cells: [1, 1, 1, 1, 2, 2, 2, 2, 1, 2, 4, 5, 4, 4, 4, 4, 5, 5, 5, 5]
    groups:
      - { n: 8, t: 그대로 }
      - { n: 4, t: 이 칸만 바뀜, tone: green }
      - { n: 8, t: 그대로 }
```

## 가중치를 바꾸면 어떤 버킷이 옮겨 갈까

`ecmp-lab`에서 다음 홉 두 개를 resilient 그룹으로 묶습니다. 배정 결과를 보기 쉽게 리눅스 문서처럼 버킷을 8개만 만듭니다. 앞서 등록한 경로는 그대로 둡니다.

```bash
sudo ip -n ecmp-lab nexthop add id 1 via 192.0.2.1 dev d0
sudo ip -n ecmp-lab nexthop add id 2 via 192.0.2.65 dev d1
sudo ip -n ecmp-lab nexthop add id 10 group 1/2 type resilient \
  buckets 8 idle_timer 60 unbalanced_timer 300
```

`idle_timer 60`이면 60초 동안 패킷이 지나지 않은 버킷을 유휴 상태로 봅니다. 배정한 뒤 한 번도 쓰지 않은 버킷은 곧바로 유휴 상태입니다.

가중치에 따라 다음 홉별 버킷 수가 달라집니다. 가중치를 바꾸면 커널은 유휴 버킷부터 옮깁니다. 여기서는 `unbalanced_timer`를 300초로 정했습니다. 이 시간이 지나도 비율이 맞지 않으면 사용 중인 버킷도 옮깁니다.

실습 서버에서 다음 홉 1의 가중치를 3으로 올립니다. 비율이 3 대 1이 되면 다음 홉 1의 몫은 8칸 중 4칸에서 6칸으로 늘어납니다. 리눅스 문서에 나온 출력의 일부입니다.

```console
$ sudo ip -n ecmp-lab nexthop replace id 10 group 1,3/2 type resilient
$ sudo ip -n ecmp-lab nexthop bucket show id 10
id 10 index 0 idle_time 5.59 nhid 1
id 10 index 1 idle_time 5.59 nhid 1
id 10 index 2 idle_time 8.74 nhid 2
id 10 index 3 idle_time 8.74 nhid 2
id 10 index 4 idle_time 8.74 nhid 1
...
```

문서 예에서는 유휴 시간(`idle_time`)이 짧은 0번과 1번 버킷이 다음 홉 2에서 1로 옮겨 갔습니다. 나머지 버킷을 쓰는 흐름은 경로가 그대로입니다.

마지막으로 실습 서버에서 `sudo ip netns del ecmp-lab`을 실행해 네임스페이스를 지웁니다.
