---
title: "공인 IP 하나로 수백 대가 인터넷을 쓰는 방법"
description: "두 기기가 같은 포트로 같은 웹 서버에 접속해도 공유기가 어느 기기에 답을 보낼지 어떻게 알아내는지 살펴봅니다."
category: network
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "공유기는 출발지 IP를 하나의 공인 IPv4 주소로 바꾸고, 같은 IP와 포트로 동시에 가는 TCP 연결을 출발지 포트로 구분합니다."
  - "답이 오면 연결 추적 표에서 원래 기기의 주소와 포트를 찾습니다."
  - "수백 대가 함께 쓰려면 목적지별로 쓸 수 있는 포트와 표 전체의 빈자리가 모두 충분해야 합니다."
tags: [NAT, conntrack, 포트 포워딩, CGNAT, keepalive]
needs: [subnet-cidr]
next: [time-wait, masquerade-snat, nat-gateway-inbound, middlebox-idle-timeout]
sources:
  - { t: "RFC 3022, 주소와 포트를 함께 변환하는 NAPT", u: "https://www.rfc-editor.org/rfc/rfc3022.html" }
  - { t: "Netfilter conntrack-tools 매뉴얼, 연결 목록 읽기", u: "https://conntrack-tools.netfilter.org/manual.html" }
  - { t: "리눅스 커널 문서, conntrack 항목 수와 상한", u: "https://docs.kernel.org/networking/nf_conntrack-sysctl.html" }
  - { t: "리눅스 커널 소스, 표가 가득 찼을 때의 처리", u: "https://github.com/torvalds/linux/blob/v6.12/net/netfilter/nf_conntrack_core.c#L1663-L1671" }
  - { t: "AWS VPC, NAT 게이트웨이의 유휴 연결과 TCP keepalive", u: "https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html" }
---

집에서 와이파이에 연결한 기기를 세어 보니 휴대폰에 노트북, TV까지 열 대입니다. 공유기 화면을 보면 기기마다 IP 주소가 다릅니다. 그런데 웹 서버에서 보면 열 대 모두 같은 주소를 씁니다. 이 집이 인터넷에서 쓰는 공인 IPv4 주소입니다.

휴대폰과 노트북에서 동시에 같은 사이트를 엽니다. 사이트는 한 주소로 답을 보내는데, 공유기는 어느 쪽이 휴대폰 몫인지 어떻게 알까요?

## 서버에는 IP 옆에 숫자가 하나 더 보입니다

휴대폰과 노트북이 웹 서버에 각각 TCP 연결을 하나씩 엽니다. TCP는 데이터를 순서대로 주고받는 통신 방식입니다. 각 기기는 IP 주소에 포트 번호를 붙여서 연결을 구분합니다. `192.0.2.10:51000`에서 콜론 뒤의 `51000`이 포트 번호입니다.

두 기기가 우연히 출발지 포트로 똑같이 `51000`을 고른 예입니다. 집 안에서는 IP가 다르니 문제가 없습니다. 표의 주소는 모두 문서용이고, 실제 집 안 주소는 보통 `192.168.0.0/16` 같은 사설 대역입니다.

| 기기 | 집 안에서 본 출발지 | 웹 서버가 본 출발지 | TCP 목적지 |
| --- | --- | --- | --- |
| 휴대폰 | `192.0.2.10:51000` | `203.0.113.7:51000` | `198.51.100.8:443` |
| 노트북 | `192.0.2.11:51000` | `203.0.113.7:51001` | `198.51.100.8:443` |

웹 서버가 본 출발지를 보세요. IP는 둘 다 공유기의 공인 IPv4 주소인 `203.0.113.7`입니다. 노트북 쪽 포트만 **51001**로 바뀌었습니다.

인터넷에서 데이터를 주고받는 단위를 패킷이라고 합니다. 공유기는 나가는 패킷의 출발지 IP를 공인 IP로 바꿉니다. 이렇게 패킷의 IP 주소를 바꾸는 일을 NAT라고 합니다. 주소와 포트를 함께 변환하는 방식은 NAPT라고 합니다.

휴대폰이 먼저 접속할 때는 포트를 그대로 뒀습니다. 노트북까지 그대로 두면 서버에서 두 연결을 구분할 수 없습니다. 그래서 공유기가 노트북 쪽만 포트를 바꿨습니다.

## 답이 오면 표를 거꾸로 읽습니다

리눅스에서 연결마다 오가는 패킷을 추적하는 기능을 conntrack이라고 합니다. 공유기는 첫 패킷을 보낼 때 어떤 주소와 포트를 쓸지 정합니다. 이때 conntrack 표에 양방향의 주소와 포트를 기록합니다.

노트북이 보낸 패킷과 그 답을 따라가 봅니다. 갈 때는 출발지에, 올 때는 목적지에 적힌 번호를 보세요.

```seq
title: 같은 웹 서버의 TCP 443번 포트에 노트북이 두 번째로 접속한 예
actors: [노트북, 공유기, 웹 서버]
msgs:
  - { from: 노트북, to: 공유기, t: 출발지 51000, d: 192.0.2.11 }
  - { from: 공유기, to: 웹 서버, t: 출발지 51001, d: 203.0.113.7, tone: blue }
  - { from: 웹 서버, to: 공유기, t: 목적지 51001, d: 203.0.113.7, tone: blue, dash: true }
  - { from: 공유기, to: 노트북, t: 목적지 51000, d: 192.0.2.11, tone: green, dash: true }
```

공유기는 답을 보낸 서버의 주소와 포트도 함께 봅니다. `198.51.100.8:443`에서 `203.0.113.7:51001`로 온 TCP 패킷은 표의 노트북 항목과 일치합니다. 목적지를 `192.0.2.11:51000`으로 되돌리면 노트북이 받습니다.

`conntrack` 도구가 설치된 리눅스 공유기에서 웹 접속 중에 연결 목록을 봅니다. 아래는 conntrack-tools 매뉴얼 형식에 위 표의 값을 넣은 예입니다. 노트북 항목에서 필요한 부분만 두 줄로 나눴습니다.

```console
$ sudo conntrack -L -p tcp --dport 443
... ESTABLISHED src=192.0.2.11 dst=198.51.100.8 sport=51000 dport=443 ...
    src=198.51.100.8 dst=203.0.113.7 sport=443 dport=51001 ...
```

첫 줄은 노트북이 보낸 방향입니다. 출발지(`src`)는 노트북이고 출발지 포트(`sport`)는 `51000`입니다. 둘째 줄은 서버가 답하는 방향입니다. 목적지(`dst`)는 공유기이고 목적지 포트(`dport`)는 `51001`입니다.

## 수백 대가 동시에 접속하면

표에는 **연결 하나**마다 한 자리가 필요합니다. 기기 300대가 같은 서버의 TCP 443번 포트에 연결을 10개씩 열면 총 3,000개입니다. 목적지 IP도 같고 공인 IP도 하나라면 서로 다른 출발지 포트가 3,000개 필요합니다.

이 서버에 쓸 포트를 다 쓰면 표에 자리가 남아도 같은 IP의 443번 포트에 새로 접속할 수 없습니다. 목적지 IP가 다르면 같은 출발지 포트를 다시 쓸 수 있습니다. 반면 표가 꽉 차면 다른 서버로 가는 새 연결도 실패할 수 있습니다.

## 새로 접속할 때만 실패한다면

SSH로 서버에 접속해 둔 터미널에서는 명령이 잘 돌아갑니다. 그런데 같은 노트북에서 창을 하나 더 열고 같은 서버에 접속하면 한참을 기다려도 답이 없습니다.

NAT를 맡은 리눅스 공유기에서 systemd를 쓴다면 이번 부팅 후 쌓인 커널 로그를 검색합니다. 리눅스 6.12 커널 소스의 경고 문구로 아래 예를 만들었습니다. 커널이 모듈 이름을 앞에 붙여 `nf_conntrack:`이 두 번 나옵니다. 앞의 시각과 장비 이름은 생략했습니다.

```console
$ sudo journalctl -k | grep -F 'nf_conntrack: table full'
... nf_conntrack: nf_conntrack: table full, dropping packet
```

표가 꽉 차면 커널은 먼저 지울 수 있는 항목을 찾아봅니다. 자리를 못 만들면 새 연결의 첫 패킷을 버립니다. 이미 표에 남아 있는 연결은 새 자리가 필요 없으니 계속 쓸 수 있습니다.

같은 공유기에서 현재 항목 수(`count`)와 상한(`max`)을 확인합니다. 상한은 장비마다 다릅니다. 커널 문서와 `sysctl` 매뉴얼 형식에 맞춰 앞의 3,000개만 추적하는 예를 들었습니다.

```console
$ sysctl net.netfilter.nf_conntrack_count net.netfilter.nf_conntrack_max
net.netfilter.nf_conntrack_count = 3000
net.netfilter.nf_conntrack_max = 262144
```

지금은 여유가 있어도 접속이 실패했을 때는 달랐을 수 있습니다. 두 값을 주기적으로 기록해 두고 SSH 접속을 시도한 시각과 대조합니다. 그때 `count`가 `max`에 이르렀고 같은 시각에 위 경고도 찍혔다면 표가 차서 패킷을 버린 겁니다.

## 한참 뒤에 다시 쓰면 끊기는 이유

반대로 새로 접속하면 잘되는데 점심 전에 열어 둔 창만 먹통일 때도 있습니다. 패킷이 오가지 않는 시간이 NAT 장비의 제한을 넘으면 장비가 표에서 그 연결을 지웁니다.

얼마나 기다리는지는 장비마다 다릅니다. 리눅스 커널의 conntrack은 연결이 맺어진 TCP 항목을 [기본 432,000초(5일)](https://docs.kernel.org/6.12/networking/nf_conntrack-sysctl.html) 동안 둡니다(`nf_conntrack_tcp_timeout_established`). 공유기 제품은 이 값을 줄이기도 합니다([OpenWrt 25.12](https://github.com/openwrt/openwrt/blob/v25.12.7/package/kernel/linux/files/sysctl-nf-conntrack.conf)는 7,440초). AWS NAT 게이트웨이에서는 TCP 패킷이 350초 동안 오가지 않으면 항목이 만료됩니다. 그 뒤 안쪽 기기가 데이터를 보내면 게이트웨이가 연결을 끊으라는 신호(RST)를 돌려보냅니다.

TCP keepalive를 켜면 보낼 데이터가 없을 때도 상대가 응답하는지 확인하는 패킷을 보냅니다. 아래 두 연결 중 하나만 300초 뒤에 이 패킷을 보냅니다.

```spans
title: AWS NAT 게이트웨이에서 TCP 연결을 400초 뒤에 다시 쓰면
axis: { from: 0, to: 400, step: 50, unit: 초 }
rows:
  - t: 아무것도 안 보냄
    bars:
      - { from: 0, to: 350, t: 표에 남아 있음, tone: blue }
      - { from: 350, to: 400, t: 만료, tone: red }
  - t: 300초에 응답 받음
    bars:
      - { from: 0, to: 300, t: 표에 남아 있음, tone: blue }
      - { from: 300, to: 400, t: 유지, tone: green }
foot: 아래쪽은 400초에 다시 쓸 때 마지막 패킷이 오간 지 100초밖에 안 됐습니다.
```

이 예에서는 첫 확인 패킷을 350초 전에 보내야 합니다. 리눅스의 `tcp_keepalive_time` 기본값은 2시간(7,200초)이라 그대로 쓰면 그 전에 항목이 만료됩니다.

[tcp(7)](https://man7.org/linux/man-pages/man7/tcp.7.html)에 따르면 keepalive는 앱이 소켓에 `SO_KEEPALIVE`를 켠 연결에서만 나갑니다. 시작 시간은 소켓마다 `TCP_KEEPIDLE`로 정하거나, 서버 전체의 기본값 `tcp_keepalive_time`을 따릅니다. 앱이 keepalive를 켠다면 NAT 안쪽의 리눅스 서버에서 지금 값을 확인하고 300초로 줄입니다.

```console
$ sysctl net.ipv4.tcp_keepalive_time
net.ipv4.tcp_keepalive_time = 7200
$ sudo sysctl -w net.ipv4.tcp_keepalive_time=300
net.ipv4.tcp_keepalive_time = 300
```

같은 서버에서 `ss -tno dst 198.51.100.8`을 실행해 그 연결 줄에 `timer:(keepalive,...)`가 보이는지 확인합니다. 없으면 앱이 keepalive를 켜지 않은 것이니 앱 설정부터 봅니다. `sysctl -w`로 바꾼 값은 재부팅하면 원래대로 돌아가고, 지금 되돌릴 때는 처음 확인한 값(여기서는 7200)을 넣습니다. 계속 쓰려면 `/etc/sysctl.d/` 아래 파일에 적습니다.

## 밖에서 먼저 집으로 접속하려면

밖에서 처음 들어오는 연결은 표에 기록이 없어 받을 기기를 미리 정하는 포트 포워딩(DNAT)이 필요합니다. 방법과 확인은 [밖에서 사내 서버에 접속하는 글](/posts/nat-gateway-inbound/)에서 다룹니다. 공유기의 인터넷 쪽 주소가 [RFC 6598](https://www.rfc-editor.org/rfc/rfc6598.html)의 `100.64.0.0/10`에 속하면 통신사도 NAT(CGNAT)를 씁니다. 이때는 집 공유기의 포트 포워딩만으로 접속되지 않습니다.

> [!WARNING]
> NAT는 방화벽이 아닙니다. 포트 포워딩으로 받을 기기를 정했다면 누가 접속해도 되는지는 방화벽 규칙에서 따로 확인합니다.
