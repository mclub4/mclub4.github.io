---
title: "채굴기를 잡았는데 지갑 주소가 없는 이유"
description: "채굴 프록시가 지갑 주소를 어디에 두는지, 감염된 서버에 남은 IP 하나로 무엇을 더 찾을 수 있는지 살펴봅니다."
category: security
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "채굴 프록시가 채굴기 대신 풀에 로그인하면 공격자는 보상을 받을 지갑 주소를 프록시에만 적어 둘 수 있습니다."
  - "채굴기가 접속한 IP를 연결 기록에서 찾아 다른 서버도 조사합니다."
  - "같은 IP에 접속했다는 사실만으로 감염을 단정할 수는 없습니다."
tags: [XMRig, 모네로, 채굴 프록시, 채굴 풀, 침해 대응]
needs: [tmp-first]
next: [kubeflow-miner]
sources:
  - { t: "Akamai의 채굴 프록시 분석", u: "https://www.akamai.com/blog/security-research/2025/jun/cryptominers-anatomy-shutting-down-mining-botnets" }
  - { t: "Akamai가 채굴 풀에서 확인한 Mexals의 지급 내역", u: "https://www.akamai.com/blog/security-research/mexals-cryptojacking-malware-resurgence" }
  - { t: "XMRig Proxy의 연결 수와 작업자 수", u: "https://github.com/xmrig/xmrig-proxy/blob/v6.27.0/README.md?plain=1#L9-L11" }
  - { t: "리눅스 매뉴얼 ss(8)의 프로세스 표시와 주소 필터", u: "https://man7.org/linux/man-pages/man8/ss.8.html" }
  - { t: "RFC 1034 5.3.3절의 DNS 캐시 조회 순서", u: "https://www.rfc-editor.org/rfc/rfc1034.html#section-5.3.3" }
---

서버가 느려져서 살펴보니 누군가 몰래 채굴기 `xmrig`를 돌리고 있습니다. 서버에 계산을 시키고 그 대가로 가상 화폐를 받는 프로그램입니다. 누가 돈을 받는지 궁금해서 채굴기 설정 파일을 열어 봅니다. 돈을 받을 지갑 주소는 없고 낯선 IP 주소만 하나 보입니다.

## 지갑 주소는 어디에 쓸까

채굴기 설정에서 흔히 보는 주소는 두 가지입니다. 하나는 일을 받아 올 곳이고, 다른 하나는 보상을 받을 곳입니다.

여러 사람이 계산을 나눠서 하고 기여한 만큼 보상을 나눠 받는 곳을 **채굴 풀**이라고 합니다. 채굴기가 풀에 직접 접속할 때는 흔히 [지갑 주소를 사용자 이름으로 씁니다](https://xmrig.com/docs/miner/config/pool). 풀은 이 주소별로 계산 결과를 모아 얼마를 줄지 정합니다.

풀에 따라서는 지갑 주소만 넣어도 그동안 얼마를 지급했는지 보여 줍니다. 실제로 보안 연구진이 채굴기에서 찾아낸 지갑 주소로 풀의 지급 내역을 조회한 사례가 있습니다. 이때는 같은 주소로 일하는 작업자 목록까지 볼 수 있었습니다. 작업자는 풀이 채굴 실적을 따로 집계하는 단위입니다.

## 풀에 접속하는 쪽이 따로 있습니다

채굴기와 풀 사이에 서버를 한 대 더 두기도 합니다. 이 서버가 풀에서 일을 받아 채굴기에 나눠 주고, 계산 결과를 모아 풀에 보냅니다. 이 일을 맡는 프로그램이 **채굴 프록시**입니다.

```map
title: 프록시가 서버 세 대의 실적을 작업자 하나로 묶는 예
size: [12, 6]
nodes:
  - { id: a, x: 0, y: 0, w: 2.5, h: 1.5, t: web-01 }
  - { id: b, x: 0, y: 2.25, w: 2.5, h: 1.5, t: web-02 }
  - { id: c, x: 0, y: 4.5, w: 2.5, h: 1.5, t: web-03 }
  - { id: proxy, x: 4, y: 2, w: 3.3, h: 2, t: 채굴 프록시, d: 203.0.113.10, tone: blue }
  - { id: pool, x: 9, y: 2, w: 3, h: 2, t: 채굴 풀, d: 작업자 하나, tone: ink }
edges:
  - { from: a, to: proxy }
  - { from: b, to: proxy }
  - { from: c, to: proxy }
  - { from: proxy, to: pool, tone: blue }
foot: 화살표는 계산 결과를 보내는 방향입니다.
```

이제 풀에 로그인하는 쪽은 프록시입니다. 프록시가 공격자의 지갑 주소로 로그인하면 풀은 계산 결과를 그 주소의 실적으로 기록합니다. 그래서 공격자는 프록시에만 지갑 주소를 적어 둘 수 있습니다. 처음에 본 낯선 IP가 이 프록시의 주소일 수 있습니다.

프록시가 풀과 연결을 여러 개 맺을 수도 있습니다. XMRig Proxy 문서의 예를 보면 **채굴기 쪽 작업자 10만 개가 풀에서는 391개**로 보입니다. 풀에 나온 작업자 수만 보고 감염된 서버 대수를 셀 수 없는 이유입니다.

## 왜 모네로를 캘까

모네로(XMR)는 [그래픽 카드보다 CPU로 채굴할 때 효율이 더 좋습니다](https://www.getmonero.org/get-started/mining/). 그래픽 카드가 없는 웹 서버도 채굴에 쓸 수 있습니다.

돈을 받은 뒤에도 흔적을 따라가기 어렵습니다. 모네로는 [보낸 사람과 받은 사람의 주소, 주고받은 금액을 숨깁니다](https://www.getmonero.org/get-started/what-is-monero/). 앞에서 연구진이 본 지급 내역은 풀이 따로 보관한 기록입니다. 그 기록만으로는 받은 돈을 다음에 어디로 보냈는지 알 수 없습니다.

## IP 하나로 다른 서버까지 찾습니다

채굴기가 돌아가는 리눅스 서버 `web-01`에서 `top`을 실행합니다. CPU 사용률(`%CPU`)이 계속 높은 프로세스를 찾습니다. 채굴기가 보이면 그 줄의 프로세스 번호(`PID`)를 적어 두고 `q`로 나옵니다.

같은 서버에서 `sudo ss -ntp`로 TCP 연결과 그 연결을 쓰는 프로세스를 봅니다. 설정 파일에 IP가 있었다면 `dst` 뒤에 그 주소를 적어 해당 연결만 볼 수 있습니다.

`web-01`에서 앞서 확인한 IP를 목적지로 지정해 TCP 연결을 찾습니다. 아래 예시에서는 [Oracle Linux 문서](https://docs.oracle.com/en/operating-systems/oracle-linux/mptcp/mptcp-monitoring_and_troubleshooting.html)에 나온 주소와 프로그램 이름을 바꾸고 [`ss`의 TCP 출력 형식](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/ss.c#L145-L156)에 맞췄습니다.

```console
$ sudo ss -ntp dst 203.0.113.10
State Recv-Q Send-Q Local Address:Port  Peer Address:Port Process
ESTAB 0      0         192.0.2.10:50412 203.0.113.10:80   users:(("xmrig",pid=20748,fd=3))
```

`top`에서 본 PID가 `20748`이라면 오른쪽에서 `pid=20748`을 찾습니다. 같은 줄의 `Peer Address:Port`가 상대편 IP와 포트입니다. 맨 앞의 `ESTAB`은 연결이 맺어진 상태를 뜻합니다. 이 한 줄로는 상대가 채굴 프록시인지, 언제부터 연결돼 있었는지 알 수 없습니다.

이제 같은 시간대의 연결 기록에서 `203.0.113.10`의 TCP 80번 포트로 접속한 내역을 찾습니다. 네트워크 감시 장비가 Zeek을 쓴다면 [`conn.log`](https://docs.zeek.org/en/v9.0.2/reference/logs/conn.html)에 연결마다 한 줄씩 남습니다. 그 장비에서 `zeek-cut -d ts id.orig_h id.resp_h id.resp_p < conn.log | awk '$3=="203.0.113.10" && $4==80'`로 시각, 출발지, 목적지, 포트를 뽑습니다. Zeek이 없다면 방화벽 로그나 흐름 기록(NetFlow)에서 같은 조건으로 찾습니다. 서버별로 출발지 IP가 남아 있다면 `web-01` 외에 어느 서버가 접속했는지 알 수 있습니다. 여기서는 `web-02`도 같은 곳에 접속했습니다.

DNS는 도메인 이름에 해당하는 IP 주소를 알려 줍니다. 두 서버의 연결 기록과 [DNS 조회와 응답 기록](https://docs.zeek.org/en/v9.0.2/reference/logs/dns.html)을 대조하면 다음과 같은 차이가 보일 수 있습니다.

```compare
title: 같은 IP에 접속한 두 서버의 기록
panels:
  - t: web-01
    sub: 접속 직전에 DNS 조회가 보입니다
    tone: blue
    steps:
      - DNS 조회 | example.com
      - DNS 응답 | 203.0.113.10
      - TCP 연결 | 203.0.113.10:80
  - t: web-02
    sub: 접속 직전에 DNS 조회가 보이지 않습니다
    tone: orange
    steps:
      - TCP 연결 | 203.0.113.10:80
```

접속 직전의 DNS 조회 기록만 보면 `web-02`를 놓칩니다. 이 서버에서는 IP를 직접 지정했을 수도 있습니다. 앞서 조회한 주소가 캐시에 남아 있으면 다시 묻지 않고 그 주소를 쓸 수도 있습니다.

**같은 IP에 접속한 서버가 모두 감염됐다고 볼 수는 없습니다.** `web-02`에서 같은 `ss` 명령을 실행합니다. 연결이 남아 있다면 그 줄의 PID로 실행 파일 경로와 인자를 확인합니다. [경로 끝의 `(deleted)`](/posts/tmp-first/)는 실행 파일 이름이 지워졌다는 뜻입니다. 이 표시만으로는 악성 여부를 알 수 없습니다.

## 프록시 주소를 막은 다음에는

무단 채굴을 확인한 서버는 대응 절차에 따라 격리하고 증거를 보존합니다. 프록시 IP 하나만 막으면 공격자가 다른 주소로 옮겼을 때 다시 연결할 수 있습니다. 서버가 업무에 쓰는 외부 목적지를 목록으로 만들고 그곳으로만 연결을 허용합니다.

시험 환경에서 규칙을 먼저 검증합니다. 업무에 필요한 요청은 성공해야 합니다. 차단 기록을 켜고 허용 목록에 없는 시험용 서버로 새 연결을 시도합니다. 방화벽 기록에서 해당 목적지로 가는 요청이 차단됐는지 봅니다.

웹 서버 계정으로 채굴기가 돌았다면 실행 시각 무렵에 어떤 요청이 들어왔는지 웹 서버 로그를 봅니다. 공격자가 이용한 취약점을 고치고 노출된 비밀번호와 API 키도 교체합니다.

복구한 `web-01`에서 같은 명령으로 다시 확인합니다. 해당 IP와 연결이 없을 때의 출력 예시입니다. [`ss` 소스 코드](https://github.com/iproute2/iproute2/blob/v7.4.0/misc/ss.c#L5796-L5803)에 나온 형식을 따랐습니다.

```console
$ sudo ss -ntp dst 203.0.113.10
State Recv-Q Send-Q Local Address:Port Peer Address:Port Process
```

열 이름만 남았습니다. 지금 이 IP와 맺은 연결이 없다는 뜻입니다. 이후에도 방화벽 기록에서 이 주소로 다시 접속을 시도하는지 확인합니다.
