---
title: "한동안 조용하던 연결은 왜 다음 요청에서 끊길까"
description: "커넥션 풀에서 오래 쉰 연결이 부하 분산기나 NAT 장비의 유휴 시간 제한을 넘기면 RST를 받거나 15분 넘게 멈추는 이유와 막는 설정을 다룹니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "부하 분산기, NAT 장비, 방화벽은 일정 시간 패킷이 없는 연결을 표에서 지웁니다. 그 뒤 풀에서 꺼낸 연결로 요청을 보내면 장비에 따라 RST를 받거나 답 없이 재전송만 하게 됩니다."
  - "답이 없으면 리눅스 6.12 기본값(tcp_retries2=15)에서는 앱에 시간 제한이 없을 때 약 924.6초 뒤에야 ETIMEDOUT이 납니다."
  - "리눅스 keepalive의 기본 시작 시간 7,200초는 클라우드 장비의 기본 제한(4분, 350초 등)보다 훨씬 깁니다. 소켓의 TCP_KEEPIDLE이나 풀의 연결 확인 주기를 경로에서 가장 짧은 제한보다 짧게 잡습니다."
tags: [유휴 시간 제한, idle timeout, TCP keepalive, 커넥션 풀, HikariCP, RST]
needs: [nat-conntrack, time-wait]
next: [proxy-status, retry-storm]
sources:
  - { t: "리눅스 6.12 커널 문서, tcp_keepalive_time과 tcp_retries2", u: "https://docs.kernel.org/6.12/networking/ip-sysctl.html" }
  - { t: "Linux 매뉴얼: tcp(7)의 TCP_KEEPIDLE, TCP_KEEPINTVL, TCP_KEEPCNT", u: "https://man7.org/linux/man-pages/man7/tcp.7.html" }
  - { t: "AWS, Network Load Balancer의 연결 유휴 시간 제한과 RST", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/network/network-load-balancers.html#connection-idle-timeout" }
  - { t: "Azure Load Balancer, 유휴 시간 제한과 TCP reset", u: "https://learn.microsoft.com/en-us/azure/load-balancer/load-balancer-tcp-reset" }
  - { t: "HikariCP 7.1.0, keepaliveTime, idleTimeout, maxLifetime", u: "https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/README.md" }
---

앱 서버가 커넥션 풀로 다른 망의 DB에 연결해 둡니다. 밤사이 요청이 없다가 아침 첫 요청 몇 개만 실패합니다. 어떤 환경에서는 곧바로 `ECONNRESET`이 나고, 다른 환경에서는 15분 넘게 멈춘 뒤 `ETIMEDOUT`이 납니다. 그 뒤의 요청은 모두 정상입니다.

## 멈춘 요청은 재전송만 하고 있습니다

요청이 멈춘 동안 앱 서버에서 DB로 가는 연결을 봅니다. `ss -o`는 연결마다 돌고 있는 타이머를 `timer:(종류,남은 시간,횟수)`로 보여 줍니다.

아래는 [iproute2 v7.4.0 소스](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/ss.c#L2750-L2766)의 출력 형식에 계산한 값을 넣은 예시입니다. 쿼리를 보내고 30초가 지났고, 첫 재전송 대기 시간(RTO)이 약 200ms인 경우로 계산했습니다.

```console
$ ss -tnoH dst 198.51.100.20:5432
ESTAB 0 ... 192.0.2.10:41000 198.51.100.20:5432 timer:(on,21sec,7)
```

`on`은 재전송 타이머입니다. 리눅스는 답이 없으면 RTO를 두 배씩 늘려 가며 같은 데이터를 다시 보냅니다. 0.2초, 0.6초, 1.4초, 3.0초 식으로 25.4초까지 7번 보냈고, 8번째는 51.0초에 나갑니다. 그래서 남은 시간이 21초입니다.

[커널 문서](https://docs.kernel.org/6.12/networking/ip-sysctl.html)는 `tcp_retries2` 기본값 15일 때 이 과정이 적어도 924.6초 걸린다고 적습니다. 0.2초부터 두 배씩 열 번이면 204.6초입니다. 그 뒤로는 RTO가 최댓값 120초에 묶여 여섯 번 더 기다립니다. `204.6 + 120 × 6 = 924.6`초, 약 15분 25초입니다. 앱에 따로 시간 제한이 없으면 그제야 [`ETIMEDOUT`](https://man7.org/linux/man-pages/man7/tcp.7.html)을 받습니다. 소켓에 `TCP_USER_TIMEOUT`(밀리초)을 주면 확인받지 못한 데이터를 기다리는 시간을 그 값으로 줄일 수 있습니다.

## 중간 장비가 연결을 표에서 지웠습니다

부하 분산기, NAT 장비, 방화벽은 지나가는 TCP 연결을 [연결 추적 표](/posts/nat-conntrack/)에 적어 둡니다. 일정 시간 패킷이 오가지 않으면 그 항목을 지웁니다. 이 시간을 유휴 시간 제한(idle timeout)이라고 합니다.

양 끝의 앱 서버와 DB는 이 사실을 모릅니다. 두 쪽 커널에는 연결이 여전히 `ESTAB`으로 남아 있습니다. 풀은 이 연결을 쉬는 연결로 두었다가 다음 요청에 꺼내 줍니다. 그 뒤는 표에 없는 연결의 패킷을 장비가 어떻게 다루느냐에 따라 갈립니다.

```compare
title: 표에서 지운 연결로 쿼리를 보내면
panels:
  - t: RST를 돌려주는 장비
    tone: orange
    sub: AWS NAT 게이트웨이, NLB
    steps:
      - 앱이 쿼리 전송 | 장비의 표에 없는 연결
      - 장비가 RST | 앱 서버 쪽으로 돌려보냄
      - 앱 오류 | 곧바로 ECONNRESET
  - t: 조용히 버리는 장비
    tone: red
    sub: Azure Load Balancer 기본값
    steps:
      - 앱이 쿼리 전송 | 답이 오지 않음
      - 커널이 재전송 | RTO를 두 배씩 늘림
      - 앱 오류 | 시간 제한이 없으면 약 924.6초 뒤 ETIMEDOUT
```

RST를 받으면 리눅스 6.12의 [`tcp_reset()`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_input.c#L4524-L4547)이 연결된 소켓에 `ECONNRESET`을 남깁니다. 앱은 오래 기다리지 않지만 그 요청은 실패합니다.

기본 제한은 장비마다 다릅니다. 아래는 2026년 12월 25일에 각 공식 문서에서 확인한 값입니다.

| 장비 | 기본 유휴 시간 제한 | 제한이 지난 뒤 |
| --- | --- | --- |
| [AWS NAT 게이트웨이](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html#nat-gateway-troubleshooting-timeout) | 350초 | 연결을 이어 쓰려는 쪽에 RST |
| AWS NLB의 TCP 리스너 | 350초, 60~6,000초로 변경 가능 | 데이터를 보내면 RST |
| Azure Load Balancer(Standard) | 4분, 규칙에 따라 4~100분 | 기본은 조용히 버림, TCP reset을 켜면 RST |
| [GCP Cloud NAT](https://docs.cloud.google.com/nat/docs/tune-nat-configuration) | 1,200초 | 주소 변환 기록을 지움(그 뒤의 처리는 문서에 없음) |

## keepalive의 기본 시작 시간은 2시간입니다

TCP keepalive는 데이터가 없는 동안 확인용 패킷을 보내 상대가 살아 있는지 봅니다. 이 패킷도 중간 장비를 지나가므로 유휴 시간을 다시 0부터 세게 합니다. AWS와 Azure 문서도 제한보다 짧은 간격의 keepalive를 권합니다.

문제는 시작 시간입니다. 리눅스의 `tcp_keepalive_time` 기본값은 7,200초입니다. [RFC 1122](https://www.rfc-editor.org/rfc/rfc1122.html#page-101)가 keepalive를 기본으로 끄고, 켜더라도 연결이 기본 2시간 이상 조용할 때만 보내도록 정했기 때문입니다. tcp(7)도 연결 추적 장치의 제한이 이보다 훨씬 짧을 수 있다고 적습니다.

```bars
title: 쉬는 연결에서 먼저 움직이는 쪽
scale: log
rows:
  - { t: 리눅스 keepalive 기본, v: 7200, label: 7,200초, tone: red }
  - { t: GCP Cloud NAT, v: 1200, label: 1,200초 }
  - { t: AWS NAT·NLB, v: 350, label: 350초 }
  - { t: Azure Load Balancer, v: 240, label: 240초(4분) }
  - { t: HikariCP keepaliveTime 기본, v: 120, label: 120초, tone: green }
  - { t: TCP_KEEPIDLE 60, v: 60, label: 60초, tone: green }
foot: TCP_KEEPIDLE 60은 아래 실습에서 정하는 값이고 나머지는 기본값입니다. 장비 쪽 값은 바꿀 수 있으니 실제 설정을 확인합니다.
```

드라이버의 "TCP keepalive 켜기" 옵션이 `SO_KEEPALIVE`만 켜고 시작 시간을 정하지 않으면 이 7,200초를 따릅니다. 서버 전체 기본값은 `net.ipv4.tcp_keepalive_time`이지만, 바꾸면 그 서버에서 keepalive를 켠 다른 프로그램도 영향을 받습니다. 여기서는 다른 프로그램에 영향이 없도록 소켓마다 정합니다.

파이썬 3과 `ss`가 있는 리눅스 시험 서버에서 Bash를 열고 빈 작업 폴더에 확인용 코드를 저장합니다. 이 코드는 127.0.0.1로 연결 하나를 만들고 `SO_KEEPALIVE`를 켭니다. `idle60`을 넘기면 [tcp(7)](https://man7.org/linux/man-pages/man7/tcp.7.html)의 세 옵션도 정합니다.

```bash
work=$(mktemp -d /tmp/keepalive.XXXXXXXX) && cd "$work" &&
cat > ka.py <<'PY'
import socket
import subprocess
import sys
import time

server = socket.create_server(("127.0.0.1", 0))
client = socket.socket()
client.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
if "idle60" in sys.argv:
    client.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPIDLE, 60)
    client.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPINTVL, 10)
    client.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPCNT, 3)
client.connect(server.getsockname())
time.sleep(0.1)
ip, port = client.getsockname()
cmd = ["ss", "-tnoH", "src", f"{ip}:{port}"]
print(subprocess.check_output(cmd, text=True), end="")
PY
```

시험 서버의 같은 작업 폴더에서 인수 없이, 그리고 `idle60`을 넘겨 실행합니다. 아래 출력은 시스템 값이 기본값 7,200초일 때 ss 소스의 시간 표기 규칙으로 계산한 예시입니다.

```console
$ python3 ka.py
ESTAB 0 0 127.0.0.1:... 127.0.0.1:... timer:(keepalive,119min,0)
$ python3 ka.py idle60
ESTAB 0 0 127.0.0.1:... 127.0.0.1:... timer:(keepalive,59sec,0)
```

`SO_KEEPALIVE`만 켜면 첫 확인 패킷은 약 2시간 뒤에 나갑니다. `TCP_KEEPIDLE`을 60으로 주면 60초 뒤입니다. 답이 없으면 10초 간격으로 다시 보내고, 확인 패킷 세 개에 모두 답이 없으면 연결을 끊습니다. 쉬는 동안 경로가 끊겼더라도 커널이 늦어도 `60 + 10 × 3 = 90`초 뒤에는 그 연결을 닫습니다.

## 풀의 연결 확인 주기도 제한보다 짧게 잡습니다

TCP keepalive를 설정할 수 없는 드라이버라면 풀이 쉬는 연결을 직접 깨워야 합니다. [HikariCP 7.1.0](https://github.com/brettwooldridge/HikariCP/blob/HikariCP-7.1.0/README.md)에서는 `keepaliveTime`(기본 2분)이 그 일을 합니다. 쉬는 연결을 풀에서 잠시 꺼내 JDBC의 `isValid()`나 `connectionTestQuery`로 확인하고 돌려놓습니다. 기본값 그대로면 위 표의 어느 제한보다도 짧습니다. 경로에서 가장 짧은 제한보다 길게 늘려 두지 않았는지 설정 파일에서 확인합니다.

`idleTimeout`(기본 10분)은 쉬는 연결을 닫는 시간입니다. 하지만 `minimumIdle`이 `maximumPoolSize`보다 작을 때만 적용됩니다. 둘을 같게 두는 [기본 설정](/posts/pool-budget/)에서는 쉬는 연결을 닫지 않습니다. 연결의 최대 수명인 `maxLifetime`(기본 30분)은 경로 어딘가에 연결 시간 상한이 있다면 그보다 몇 초 짧게 잡으라고 문서가 권합니다.

> [!WARNING]
> 중간에 TCP 연결을 끊고 새로 맺는 프록시가 있으면 TCP keepalive는 앱과 프록시 사이만 깨웁니다. 프록시와 DB 사이의 연결은 따로 쉬게 됩니다. 이때는 Azure 문서의 권고처럼 확인 쿼리 같은 앱 수준의 keepalive를 씁니다.

확인이 끝나면 시험 서버의 같은 셸에서 작업 폴더를 지웁니다. `ka.py`는 실행이 끝나면 연결을 닫으므로 남는 프로세스는 없습니다.

```bash
cd / && rm -r "$work"
```
