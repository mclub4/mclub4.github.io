---
title: "ufw로 막았는데 Docker 컨테이너 포트는 왜 밖에서 열릴까"
description: "ufw가 22번만 허용하는 서버에서 docker run -p로 게시한 포트가 인터넷에 열리는 이유를 iptables 규칙으로 따라가고 막는 법을 씁니다."
category: network
level: 2
date: 2026-12-30
checked: 2026-12-31
tldr:
  - "Docker가 iptables 방식(기본)으로 게시한 포트는 nat 표에서 목적지가 컨테이너 주소로 바뀌어 `FORWARD` 경로를 탑니다. ufw의 일반 허용·차단 규칙은 `INPUT`에 있어 이 패킷을 보지 못합니다."
  - "서버 안에서만 쓸 포트는 `-p 127.0.0.1:8080:80`처럼 주소를 붙여 게시합니다. Docker 28.0 전 판에서는 같은 L2의 이웃이 이 포트에도 닿을 수 있었습니다."
  - "밖에서 받아야 하는 포트는 `DOCKER-USER` 체인 맨 위에서 원래 목적지 포트(`--ctorigdstport`)와 출발지로 거릅니다."
tags: [Docker, ufw, iptables, DOCKER-USER, 포트 게시, bridge]
needs: [namespaces, nat-gateway-inbound, firewall-hooks]
next: [macvlan-host, kube-proxy-modes, coredns-ndots]
sources:
  - { t: "Docker 문서, Packet filtering and firewalls의 Docker and ufw", u: "https://docs.docker.com/engine/network/packet-filtering-firewalls/" }
  - { t: "Docker 문서, Docker with iptables의 체인과 DOCKER-USER", u: "https://docs.docker.com/engine/network/firewall-iptables/" }
  - { t: "Docker 문서, Port publishing and mapping", u: "https://docs.docker.com/engine/network/port-publishing/" }
  - { t: "moby docker-v29.10.2, 포트를 게시한 컨테이너의 iptables 규칙(시험 코드가 만든 문서)", u: "https://github.com/moby/moby/blob/docker-v29.10.2/integration/network/bridge/iptablesdoc/generated/usernet-portmap.md" }
  - { t: "moby 이슈 #4737, docker and ufw serious problems", u: "https://github.com/moby/moby/issues/4737" }
  - { t: "firewalld 문서, firewalld.policies(5)의 Similarity to Zones", u: "https://firewalld.org/documentation/man-pages/firewalld.policies.html" }
---

Ubuntu 서버의 ufw는 22번만 허용하고 나머지 들어오는 연결은 막습니다. 이 서버에서 `docker run -p 8080:80`으로 웹 컨테이너를 띄웠습니다. 그런데 바깥 PC에서 8080번으로 접속하니 응답이 옵니다. 패킷이 ufw를 건너뛰는 자리를 iptables 규칙에서 찾고, 포트를 좁히거나 출발지로 거른 뒤 다시 확인해 봅니다.

## ufw 목록에 없는 8080번이 열립니다

ufw는 Ubuntu에 들어 있는 방화벽 관리 도구입니다. 서버에서 상태를 봅니다. 출력은 ufw 0.36.2 man page의 형식을 따른 예시입니다.

```console
$ sudo ufw status
Status: active

To                         Action      From
--                         ------      ----
22/tcp                     ALLOW       Anywhere
...
```

같은 서버에서 Docker 네트워크를 만들고 nginx 컨테이너를 띄웁니다. 이름과 주소 범위는 moby 프로젝트의 시험 문서와 같습니다. 같은 이름의 네트워크나 컨테이너가 이미 있으면 거기서 멈춥니다.

```bash
docker network create -o com.docker.network.bridge.name=bridge1 \
  --subnet 192.0.2.0/24 --gateway 192.0.2.1 bridge1 &&
docker run -d --network bridge1 -p 8080:80 --name web-demo nginx:1.30.9
```

사무실 PC(`198.51.100.7`)에서 서버의 공인 주소 `203.0.113.10`으로 요청합니다. curl 매뉴얼의 `-w` 형식에 맞춘 예시입니다.

```console
$ curl -sS -o /dev/null -w '%{http_code}\n' http://203.0.113.10:8080/
200
```

2014년 3월에 열린 [moby 이슈 #4737](https://github.com/moby/moby/issues/4737)도 같은 증상입니다. 이슈는 2018년에 닫혔지만 [Docker 문서](https://docs.docker.com/engine/network/packet-filtering-firewalls/)는 지금도 Docker와 ufw가 서로 맞지 않는다고 적습니다.

## 컨테이너는 브리지에 꽂힌 veth로 이어집니다

veth는 두 끝이 한 쌍으로 이어진 가상 인터페이스입니다. 한쪽은 컨테이너의 [network namespace](/posts/namespaces/)에서 `eth0`이 되고, 다른 쪽은 서버의 브리지 `bridge1`에 꽂힙니다. 기본 `bridge` 네트워크는 브리지 이름이 `docker0`입니다.

서버에서 두 끝을 확인합니다. iproute2 7.4.0 소스의 출력 형식을 따른 예시이며 번호와 이름은 서버마다 다릅니다.

```console
$ bridge link show master bridge1
7: veth1a2b3c4@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master bridge1 ...
$ docker exec web-demo cat /sys/class/net/eth0/ifindex /sys/class/net/eth0/iflink
6
7
```

`@if6`은 짝이 다른 namespace의 6번이라는 뜻이고, 컨테이너의 `eth0`이 그 6번입니다.

[Docker 문서](https://docs.docker.com/engine/network/)에 따르면 사용자 정의 네트워크에서는 내장 DNS 서버 `127.0.0.11`이 컨테이너 이름에 답합니다. 기본 `bridge`에서는 옛 기능인 `--link`를 쓰지 않으면 컨테이너끼리 IP 주소로만 닿습니다.

## 목적지가 바뀐 패킷은 INPUT을 지나지 않습니다

서버에서 규칙을 봅니다. 아래 줄은 moby docker-v29.10.2의 [시험 문서](https://github.com/moby/moby/blob/docker-v29.10.2/integration/network/bridge/iptablesdoc/generated/usernet-portmap.md)에 나온 그대로입니다.

```console
$ sudo iptables -t nat -S PREROUTING
-P PREROUTING ACCEPT
-A PREROUTING -m addrtype --dst-type LOCAL -j DOCKER
$ sudo iptables -t nat -S DOCKER
-N DOCKER
-A DOCKER ! -i bridge1 -p tcp -m tcp --dport 8080 -j DNAT --to-destination 192.0.2.2:80
$ sudo iptables -S DOCKER
-N DOCKER
-A DOCKER -d 192.0.2.2/32 ! -i bridge1 -o bridge1 -p tcp -m tcp --dport 80 -j ACCEPT
...
```

서버 주소로 온 패킷은 nat 표의 `DOCKER` 체인에서 목적지가 `192.0.2.2:80`으로 바뀝니다. 목적지 주소를 바꾸는 이 NAT를 [DNAT](/posts/nat-gateway-inbound/)라고 합니다.

이제 목적지가 서버 자신이 아니므로 패킷은 [forward 경로](/posts/firewall-hooks/)로 갑니다. Docker는 filter 표의 `FORWARD` 맨 앞에 자기 체인으로 가는 규칙을 넣습니다. 패킷은 `DOCKER-USER`, `DOCKER-FORWARD`, `DOCKER-BRIDGE`를 거쳐 `DOCKER` 체인에 닿고, 여기서 `ACCEPT`됩니다.

```compare
title: 서버의 8080번으로 온 두 패킷
panels:
  - t: 게시하지 않은 포트
    tone: green
    steps:
      - nat PREROUTING | 바뀌는 것 없음
      - INPUT | ufw 규칙이 검사합니다
      - 결과 | 기본 정책 deny로 버립니다
  - t: "-p 8080:80으로 게시한 포트"
    tone: red
    steps:
      - nat PREROUTING | 목적지를 192.0.2.2:80으로
      - FORWARD | DOCKER 체인이 ACCEPT
      - 결과 | ufw 규칙을 지나지 않습니다
foot: Docker의 iptables 방식(기본)이고, ufw allow·deny처럼 route가 붙지 않은 규칙의 경우입니다.
```

`ACCEPT` 규칙이 보는 포트도 바뀐 뒤의 80입니다. 밖에서 쓴 8080은 이 단계의 패킷에 남아 있지 않습니다.

nftables로 직접 만든 규칙도 input 훅에만 있다면 같습니다. firewalld의 zone에 연 포트와 서비스는 서버로 들어오는 연결만 거릅니다. firewalld가 켜져 있으면 기본 설정(`iptables` 옵션이 true)의 Docker가 `docker` zone을 만듭니다. 그리고 모든 zone에서 이 zone으로 가는 전달을 허용하는 policy도 만듭니다.

## 서버 안에서만 쓸 포트는 127.0.0.1에 게시합니다

서버에서 주소를 붙여 다시 띄우고 게시한 주소를 봅니다. Docker CLI 문서의 형식을 따른 예시입니다.

```console
$ docker rm -f web-demo
web-demo
$ docker run -d --network bridge1 -p 127.0.0.1:8080:80 --name web-demo nginx:1.30.9
...
$ docker port web-demo
80/tcp -> 127.0.0.1:8080
```

[moby 시험 문서](https://github.com/moby/moby/blob/docker-v29.10.2/integration/network/bridge/iptablesdoc/generated/usernet-portmap-lo.md)를 보면 이때 DNAT 규칙에 `-d 127.0.0.1/32`가 붙습니다. 공인 주소로 온 패킷은 그대로 INPUT으로 가서 ufw에 막힙니다.

사무실 PC에서 다시 요청합니다. [curl 매뉴얼](https://curl.se/docs/manpage.html)에서 종료 코드 28은 시간 초과입니다.

```console
$ curl -s --connect-timeout 5 http://203.0.113.10:8080/; echo $?
28
```

서버 안에서 `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/`을 실행하면 `200`이 나옵니다.

[Docker 문서](https://docs.docker.com/engine/network/port-publishing/)는 28.0.0 전 판에서 같은 스위치의 이웃이 127.0.0.1에 게시한 포트에도 닿을 수 있었다고 경고합니다([moby #45610](https://github.com/moby/moby/issues/45610)). 29.10.2에서는 raw 표의 규칙이 `lo`가 아닌 곳에서 온 이런 패킷을 버립니다. 서버에서 `docker version --format '{{.Server.Version}}'`으로 판을 확인합니다.

`daemon.json`의 `"ip": "127.0.0.1"`로 기본 게시 주소를 바꿀 수도 있지만 기본 `bridge` 네트워크에만 적용됩니다. Compose가 만드는 것 같은 사용자 정의 네트워크는 네트워크를 만들 때 준 `com.docker.network.bridge.host_binding_ipv4` 옵션이 정합니다. 데몬 설정 `default-network-opts`에 이 옵션을 넣으면 그 뒤에 새로 만드는 네트워크에만 적용되고, 이미 있는 네트워크는 바뀌지 않습니다. `daemon.json`을 고친 뒤에는 데몬을 다시 시작해야 하고, live restore가 꺼져 있으면 실행 중인 컨테이너도 멈춥니다.

## 밖에서 받을 포트는 DOCKER-USER에서 거릅니다

`DOCKER-USER`는 사용자 규칙을 넣으라고 Docker가 마련한 체인이고, 데몬은 이 체인의 규칙을 지우지 않습니다. 여기 오는 패킷은 이미 DNAT를 거쳐 `--dport 8080`으로는 고를 수 없습니다. 그래서 conntrack이 기억하는 원래 목적지 포트를 `--ctorigdstport`로 봅니다.

사무실 대역 `198.51.100.0/24`만 들여보내 봅니다. `eth0`은 서버의 바깥쪽 인터페이스 이름으로 바꿉니다. 서버에서 컨테이너를 `-p 8080:80`으로 다시 띄우고, 지금 규칙을 작업 폴더에 저장한 뒤 한 줄을 맨 위에 넣습니다.

```bash
docker rm -f web-demo &&
docker run -d --network bridge1 -p 8080:80 --name web-demo nginx:1.30.9 &&
work=$(mktemp -d) &&
sudo iptables-save > "$work/before.rules" &&
sudo iptables -I DOCKER-USER -i eth0 ! -s 198.51.100.0/24 -p tcp \
  -m conntrack --ctstate NEW --ctorigdstport 8080 -j DROP
```

`--ctstate NEW`는 아직 응답을 받지 않은 새 연결의 패킷만 고릅니다. 컨테이너가 바깥의 8080번에 연결했을 때 돌아오는 응답은 건드리지 않습니다. 넣은 규칙은 iptables 1.8.13 소스의 출력 순서대로 이렇게 보입니다.

```console
$ sudo iptables -S DOCKER-USER
-N DOCKER-USER
-A DOCKER-USER ! -s 198.51.100.0/24 -i eth0 -p tcp -m conntrack --ctstate NEW ...
```

사무실 PC에서는 앞과 같이 `200`이 나옵니다. 다른 곳의 PC(`203.0.113.50`)에서 앞의 `curl -s` 명령을 보내면 `28`이 나옵니다. 이 규칙은 IPv4에만 걸립니다. IPv6를 켠 네트워크라면 `ip6tables`의 `DOCKER-USER`에도 같은 뜻의 규칙이 필요합니다.

되돌릴 때는 서버에서 넣은 규칙만 지웁니다. `-I`를 `-D`로 바꾼 같은 명령입니다.

```bash
sudo iptables -D DOCKER-USER -i eth0 ! -s 198.51.100.0/24 -p tcp \
  -m conntrack --ctstate NEW --ctorigdstport 8080 -j DROP
```

`before.rules`는 비교할 때만 봅니다. `iptables-restore`로 통째로 덮으면 그 사이에 Docker가 바꾼 규칙까지 되돌아갑니다. `-I`로 넣은 규칙은 재부팅하면 사라지니, 계속 쓸 규칙은 부팅 때 다시 넣게 등록합니다.

> [!WARNING]
> Docker 문서는 Docker가 만든 `DOCKER`, `DOCKER-FORWARD` 같은 체인을 고치지 말라고 합니다. 29.0.0에 들어온 nftables 방식은 29.10.2가 나온 지금도 문서에 실험 기능으로 적혀 있고, `DOCKER-USER` 체인이 없습니다.

## 드라이버마다 방화벽이 닿는 자리가 다릅니다

[Docker 문서](https://docs.docker.com/engine/network/packet-filtering-firewalls/)에 따르면 Docker는 bridge 네트워크에만 방화벽 규칙을 만듭니다.

| 드라이버 | 컨테이너의 네트워크 | 서버의 ufw 규칙 |
| --- | --- | --- |
| `bridge` | 브리지와 veth, `-p`는 DNAT | 게시한 포트에는 닿지 않음 |
| `host` | 서버의 namespace를 함께 씀, `-p`는 무시 | 서버 프로그램처럼 INPUT에서 검사 |
| `none` | 루프백 `lo`만 있음 | 밖에서 들어올 길이 없음 |
| `macvlan` | 랜에 자기 MAC·IP로 보임 | 서버의 IP 처리를 거치지 않음([macvlan 글](/posts/macvlan-host/)) |

실습이 끝나면 서버에서 `docker rm -f web-demo && docker network rm bridge1`로 컨테이너와 네트워크를, `rm -r -- "$work"`로 작업 폴더를 지웁니다.
