---
title: "관리망으로 접속했는데 왜 서비스망으로 답할까"
description: "랜카드가 두 개인 리눅스 서버에서 ip route get에 출발지 주소를 넣고 응답이 어느 경로를 따르는지 확인합니다."
category: network
level: 3
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "리눅스는 응답을 보낼 때 경로를 따로 고르므로 요청을 받은 랜카드와 답을 내보낼 랜카드가 다를 수 있습니다."
  - "출발지별로 라우팅 표를 나눴다면 `ip route get`의 `from`에 응답의 출발지 IP를 넣습니다."
  - "먼저 조회한 표에서 기본 경로를 고르면 뒤에 볼 표에 더 좁은 대역의 경로가 있어도 쓰지 않습니다."
tags: [정책 라우팅, 비대칭 경로, ip rule, ip route get, rp_filter]
needs: [subnet-cidr]
next: [refused-vs-timeout, firewall-hooks]
sources:
  - { t: "ip-rule(8), 규칙의 우선순위와 라우팅 표", u: "https://man7.org/linux/man-pages/man8/ip-rule.8.html" }
  - { t: "ip-route(8), 경로 목록과 출발지를 지정한 조회", u: "https://man7.org/linux/man-pages/man8/ip-route.8.html" }
  - { t: "iproute2 소스, 경로 조회 결과의 출력 순서", u: "https://github.com/iproute2/iproute2/blob/v7.4.0/ip/iproute.c#L842-L976" }
  - { t: "리눅스 6.12 커널 문서, IPv4 역방향 경로 검사", u: "https://docs.kernel.org/6.12/networking/ip-sysctl.html" }
  - { t: "리눅스 6.12 소스, 요청의 두 주소를 바꿔서 경로를 찾는 과정", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/fib_frontend.c#L344-L418" }
---

서버에 랜카드가 두 개 있습니다. 하나는 관리자가 서버를 점검할 때 쓰는 관리망에, 다른 하나는 사용자가 접속하는 서비스망에 연결했습니다. 그런데 관리망으로 들어온 접속 요청에 서버가 서비스망으로 답합니다.

## 출발지를 적으면 랜카드가 바뀝니다

관리자 PC의 주소는 `203.0.113.42`입니다. 이 PC에서 서버의 관리망 주소 `192.0.2.10`으로 원격 접속(SSH)을 시도합니다. 관리망 쪽 랜카드 이름은 `mgmt0`, 서비스망 쪽은 `svc0`입니다.

리눅스 서버에서 `ip` 명령으로 관리자 PC까지의 IPv4 경로를 두 번 조회합니다. 두 번째 조회에서만 `from` 뒤에 서버의 관리망 주소를 적습니다. 아래는 [iproute2 소스](https://github.com/iproute2/iproute2/blob/v7.4.0/ip/iproute.c#L842-L976)의 출력 형식에 맞춘 예시입니다.

```console
$ ip -4 route get 203.0.113.42
203.0.113.42 via 192.0.2.1 dev mgmt0 src 192.0.2.10 ...
$ ip -4 route get 203.0.113.42 from 192.0.2.10
203.0.113.42 from 192.0.2.10 via 198.51.100.1 dev svc0 table 5000 ...
```

커널이 고른 랜카드는 `dev` 뒤에 나옵니다. 첫 줄은 관리망인데 둘째 줄은 서비스망입니다. 두 줄에 똑같이 `192.0.2.10`이 보이는데 왜 결과가 다를까요?

첫 조회에서 커널은 목적지까지 갈 경로를 먼저 찾습니다. 그 경로로 보낼 때 쓸 출발지 주소를 골라 `src`에 표시합니다. 둘째 조회에서는 경로를 찾기 전부터 출발지가 정해져 있습니다.

이 [SSH 접속](https://www.rfc-editor.org/rfc/rfc4253.html#section-4.1)에서는 양쪽이 데이터를 순서대로 주고받는 TCP 연결을 맺습니다. 서버가 [연결 요청에 답할 때](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inet_connection_sock.c#L812-L831)는 요청의 목적지였던 관리망 주소가 출발지입니다. 따라서 서버가 응답을 보낼 경로는 **둘째 줄**에서 확인합니다.

응답의 출발지 주소는 그대로 `192.0.2.10`입니다. 그런데 서버가 응답을 처음 넘겨줄 곳은 `via` 뒤에 적힌 서비스망 게이트웨이 `198.51.100.1`입니다. 이렇게 요청과 응답이 서로 다른 길로 오가는 경우를 비대칭 라우팅이라고 합니다.

## 5000번 표를 먼저 보는 이유

리눅스는 출발지 같은 조건에 따라 어느 라우팅 표에서 경로를 찾을지 정할 수 있습니다. 이를 정책 라우팅이라고 합니다. 둘째 줄의 `table 5000`은 5000번 표에서 경로를 찾았다는 뜻입니다.

같은 서버에서 `ip rule`로 표를 조회하는 규칙을 읽습니다. 아래는 [ip-rule(8)](https://man7.org/linux/man-pages/man8/ip-rule.8.html)이 설명하는 기본 규칙 세 개에 5번 규칙을 더한 예시입니다. 줄의 형식은 [iproute2 v7.4.0의 출력 코드](https://github.com/iproute2/iproute2/blob/v7.4.0/ip/iprule.c#L312-L329)를 따릅니다.

```console
$ ip -4 rule list
0:      from all lookup local
5:      from 192.0.2.0/24 lookup 5000
32766:  from all lookup main
32767:  from all lookup default
```

맨 왼쪽 숫자가 규칙의 우선순위입니다. **작은 번호부터** 조건을 확인합니다. `from all`은 출발지에 제한이 없다는 뜻이고, `lookup` 뒤에는 조회할 표의 이름이나 번호가 옵니다.

0번 규칙에 따라 먼저 서버 자신의 주소가 들어 있는 `local` 표를 봅니다. 관리자 PC로 가는 경로는 여기에 없으니 다음 규칙으로 넘어갑니다. 5번 규칙에선 출발지가 `192.0.2.0/24`에 속할 때만 5000번 표를 봅니다.

같은 서버에서 `match`로 관리자 PC 주소를 포함하는 경로만 추립니다. 아래는 [ip-route(8)](https://man7.org/linux/man-pages/man8/ip-route.8.html)의 명령과 iproute2의 출력 형식을 따른 예시입니다.

```console
$ ip -4 route show table 5000 match 203.0.113.42
default via 198.51.100.1 dev svc0
$ ip -4 route show table main match 203.0.113.42
default via 198.51.100.1 dev svc0
203.0.113.0/24 via 192.0.2.1 dev mgmt0
```

여기서 `default`는 각 표의 기본 경로입니다. 앞서 32767번 규칙에 나온 `default`는 표 이름입니다. `main` 표 안에서는 [더 좁은 대역의 경로](/posts/subnet-cidr/)인 `/24`가 기본 경로보다 앞섭니다. 그런데 응답을 보낼 때는 이 둘을 비교할 기회가 없습니다.

```compare
title: 관리자 PC로 가는 경로를 local 표에서 못 찾은 다음
panels:
  - t: 출발지 생략
    tone: blue
    steps:
      - 5번 규칙 | 출발지 조건이 맞지 않음
      - 32766번 규칙 | main 표 조회
      - mgmt0 | 기본 경로와 /24 중 /24 선택
    note: 경로를 고른 뒤 출발지로 192.0.2.10을 선택합니다.
  - t: 관리망으로 온 요청의 답
    tone: red
    sub: "`from 192.0.2.10`"
    steps:
      - 5번 규칙 | 5000번 표 조회
      - svc0 | 기본 경로 하나만 일치
    note: 여기서 조회가 끝나므로 main 표는 보지 않습니다.
```

응답은 5000번 표의 기본 경로를 따라 서비스망으로 나갑니다. 그 표에서 경로를 찾았으니 `main`의 `/24`와는 비교하지 않습니다. 5000번 표에 기본 경로마저 없었다면 그때는 32766번 규칙으로 넘어갑니다.

## 두 표를 놓고 출발지만 바꿔 봅니다

서버의 서비스망 주소는 `198.51.100.10`입니다. 이번에는 두 주소를 번갈아 출발지로 넣어 봅니다. 관리자 PC로 갈 때 쓰는 규칙 두 개와 앞에서 추린 경로만 있으면 됩니다.

파이썬의 [ipaddress](https://docs.python.org/3/library/ipaddress.html#ipaddress.IPv4Network)에서 `(0, 0)`은 주소 0부터 시작하는 `/0` 대역입니다. 어느 IPv4 주소든 여기에 들어가므로 `from all`과 기본 경로 양쪽에 씁니다. 파이썬 3이 설치된 내 PC의 Bash에서 아래 코드를 실행합니다.

```bash
python3 - <<'PY'
from ipaddress import ip_address, ip_network

pc = ip_address("203.0.113.42")
any_ip = ip_network((0, 0))
admins = ip_network("203.0.113.0/24")
rules = [(5, ip_network("192.0.2.0/24"), "5000"), (32766, any_ip, "main")]
tables = {
    "5000": {any_ip: "svc0"},
    "main": {any_ip: "svc0", admins: "mgmt0"},
}

def lookup(source):
    for priority, subnet, name in sorted(rules):
        if ip_address(source) not in subnet:
            continue
        matches = [net for net in tables[name] if pc in net]
        if matches:
            best = max(matches, key=lambda net: net.prefixlen)
            return priority, name, tables[name][best]

for source in ("192.0.2.10", "198.51.100.10"):
    print(source, *lookup(source))
PY
```

`sorted`는 규칙 번호가 작은 순서로 정렬합니다. `max`는 지금 보는 표 안에서만 `/` 뒤 숫자가 가장 큰 대역을 찾습니다. 왼쪽부터 출발지, 규칙 번호, 표, 랜카드 순으로 출력합니다. 아래는 위 코드의 순서대로 손으로 계산한 결과입니다.

```text
192.0.2.10 5 5000 svc0
198.51.100.10 32766 main mgmt0
```

둘째 줄에서는 서비스망 주소를 **출발지**로 썼으니 5번 규칙을 건너뜁니다. 그러면 `main` 표에서 관리자 PC 대역을 찾아 관리망으로 나갑니다.

## 요청은 보이는데 답이 아예 없다면

관리망 랜카드에서 접속 요청을 봤는데 어느 랜카드에서도 답이 보이지 않을 수 있습니다. 리눅스는 요청을 프로그램에 넘기기 전에 보낸 쪽으로 돌아갈 경로를 검사할 수 있습니다. 이 역방향 경로 검사를 설정하는 값이 `rp_filter`입니다.

요청을 받은 서버에서 전체 설정과 관리망 랜카드의 설정을 함께 읽습니다. 아래는 [커널 문서](https://docs.kernel.org/6.12/networking/ip-sysctl.html)의 설정값을 [sysctl(8)](https://man7.org/linux/man-pages/man8/sysctl.8.html)의 출력 형식에 맞춘 예시입니다.

```console
$ sysctl net.ipv4.conf.all.rp_filter net.ipv4.conf.mgmt0.rp_filter
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.mgmt0.rp_filter = 2
```

커널은 두 값 중 **큰 수**를 씁니다. 둘 다 0이면 역방향 경로 검사를 하지 않습니다. 위 예처럼 2가 적용되면 어느 랜카드로든 관리자 PC까지 갈 경로가 있으면 됩니다. 서비스망으로 돌아갈 길이 있으니 관리망으로 온 요청도 이 검사를 통과합니다.

두 값 중 큰 수가 1이면 검사가 더 엄격합니다. 리눅스 6.12는 [요청의 출발지와 목적지를 맞바꿔](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/fib_frontend.c#L344-L418) 돌아갈 경로를 찾습니다. 이 예에서는 `svc0`으로 나가는 경로만 찾습니다. 요청이 들어온 `mgmt0`과 다르므로 커널이 요청을 버립니다. 이때는 서버가 답을 만들 기회조차 없습니다.

## 관리자 PC 대역을 5000번 표에 넣습니다

관리자 PC가 속한 `203.0.113.0/24`로는 관리망을 거쳐야 한다고 해 봅니다. `main`에는 이미 그 경로가 있습니다. 5번 규칙을 그대로 두고 5000번 표에도 같은 경로를 넣으면 다른 목적지에 쓸 기본 경로는 바뀌지 않습니다.

서버 설정을 건드리지 않고 확인하려면 [`unshare --net`](https://man7.org/linux/man-pages/man1/unshare.1.html)으로 [네트워크 설정을 따로 쓰는 공간](https://man7.org/linux/man-pages/man7/network_namespaces.7.html)을 만듭니다. 그 안에 가상 랜카드 두 개와 앞의 규칙, 경로를 준비합니다. 마지막에는 경로를 한 줄 추가하기 전과 후에 같은 명령으로 조회합니다.

`ip`와 `unshare`가 설치된 리눅스 시험용 PC에서 `sudo` 권한으로 아래 블록 전체를 실행합니다. 이 셸이 끝나면 안에서 만든 랜카드와 경로도 사라집니다.

```bash
sudo unshare --net bash -eu <<'SH'
ip link add mgmt0 type dummy
ip link add svc0 type dummy
ip link set mgmt0 up
ip link set svc0 up
ip addr add 192.0.2.10/24 dev mgmt0
ip addr add 198.51.100.10/24 dev svc0
ip route add default via 198.51.100.1 dev svc0
ip route add 203.0.113.0/24 via 192.0.2.1 dev mgmt0
ip route add table 5000 192.0.2.0/24 dev mgmt0
ip route add table 5000 198.51.100.0/24 dev svc0
ip route add table 5000 default via 198.51.100.1 dev svc0
ip rule add priority 5 from 192.0.2.0/24 lookup 5000

ip -4 route get 203.0.113.42 from 192.0.2.10
ip route add table 5000 203.0.113.0/24 via 192.0.2.1 dev mgmt0
ip -4 route get 203.0.113.42 from 192.0.2.10
SH
```

아래는 두 번의 조회 결과를 [iproute2 소스](https://github.com/iproute2/iproute2/blob/v7.4.0/ip/iproute.c#L842-L976)의 출력 형식에 맞춰 쓴 예시입니다.

```text
203.0.113.42 from 192.0.2.10 via 198.51.100.1 dev svc0 table 5000 ...
203.0.113.42 from 192.0.2.10 via 192.0.2.1 dev mgmt0 table 5000 ...
```

두 줄 모두 `table 5000`입니다. 이번에는 그 표 안에서 `/24`가 기본 경로보다 앞섭니다. 응답이 나갈 랜카드는 `svc0`에서 `mgmt0`으로, 게이트웨이는 관리망의 `192.0.2.1`로 바뀌었습니다.

`ip route get`은 실제로 데이터를 보내지 않습니다. 운영 서버에 경로를 반영했다면 관리자 PC에서 서버의 관리망 주소로 새로 SSH 접속을 시도합니다. 로그인한 뒤 셸이 뜨는지까지 확인합니다.
