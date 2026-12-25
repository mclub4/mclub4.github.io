---
title: "출발지 포트가 같은 SYN 하나가 왜 멀쩡한 연결을 끊을까"
description: "클라이언트 IP를 보존하는 L4 로드밸런서 뒤에서 두 연결이 같은 4-튜플이 되면, 새 SYN이 옛 연결을 조용히 끊고 프록시는 시간 제한까지 기다립니다."
category: network
level: 3
date: 2026-12-26
checked: 2026-12-26
tldr:
  - "리눅스는 목적지가 다르면 이미 쓰는 출발지 포트를 다른 연결에 다시 줄 수 있습니다. 클라이언트 IP와 포트를 보존하는 대상 그룹 두 개가 같은 대상의 같은 포트를 가리키면, 프록시에서 따로였던 두 연결이 대상에서는 같은 4-튜플이 됩니다."
  - "연결된 소켓이 같은 4-튜플의 SYN을 받으면 RFC 5961대로 challenge ACK를 보냅니다. 새 연결 쪽이 그 번호로 RST를 보내면 대상은 옛 연결을 닫고, 옛 연결의 주인은 아무 패킷도 받지 못해 응답을 기다리다 시간 제한에 걸립니다."
  - "대상 서버의 네트워크 네임스페이스에서 nstat의 TcpExtTCPSYNChallenge가 504와 같은 때 늘면 의심합니다. 교차 영역 부하 분산이 꺼져 있다면, 같은 대상 포트를 가리키는 그룹 가운데 하나만 IP 보존을 켜 두어 막습니다."
tags: [TCP, challenge ACK, RFC 5961, 4-튜플, NLB, 클라이언트 IP 보존]
needs: [tcp-handshake, nat-conntrack, tcpdump-read]
next: [external-traffic-policy, middlebox-idle-timeout]
sources:
  - { t: "당근 기술 블로그, 당근의 Inbound Traffic 안정성 향상기", u: "https://medium.com/daangn/%EB%8B%B9%EA%B7%BC%EC%9D%98-inbound-traffic-%EC%95%88%EC%A0%95%EC%84%B1-%ED%96%A5%EC%83%81%EA%B8%B0-haproxy-nlb-istio-ingress-gateway-%EA%B5%AC%EA%B0%84%EC%9D%98-%ED%83%80%EC%9E%84%EC%95%84%EC%9B%83-%ED%8A%B8%EB%9F%AC%EB%B8%94%EC%8A%88%ED%8C%85-ca60c01af1f1" }
  - { t: "RFC 5961 §3.2와 §4.2, RST와 SYN에 대한 challenge ACK", u: "https://www.rfc-editor.org/rfc/rfc5961.html#section-4.2" }
  - { t: "AWS 문서: NLB 대상 그룹의 클라이언트 IP 보존", u: "https://docs.aws.amazon.com/elasticloadbalancing/latest/network/edit-target-group-attributes.html#client-ip-preservation" }
  - { t: "리눅스 6.12 소스: tcp_validate_incoming()의 SYN 처리", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_input.c#L6036-L6050" }
  - { t: "리눅스 6.12 소스: __inet_hash_connect()의 출발지 포트 선택", u: "https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inet_hashtables.c#L1040-L1066" }
---

HAProxy 같은 프록시가 AWS NLB를 거쳐 백엔드로 요청을 보냅니다. 대부분은 멀쩡한데 가끔 한 요청이 60초를 기다리다 504로 끝납니다. 그런데 백엔드 로그에는 같은 요청의 연결이 약 1.5초 만에 상대 쪽에서 끊겼다고 남아 있습니다.

어느 회사의 사고 보고서([당근](https://medium.com/daangn/%EB%8B%B9%EA%B7%BC%EC%9D%98-inbound-traffic-%EC%95%88%EC%A0%95%EC%84%B1-%ED%96%A5%EC%83%81%EA%B8%B0-haproxy-nlb-istio-ingress-gateway-%EA%B5%AC%EA%B0%84%EC%9D%98-%ED%83%80%EC%9E%84%EC%95%84%EC%9B%83-%ED%8A%B8%EB%9F%AC%EB%B8%94%EC%8A%88%ED%8C%85-ca60c01af1f1))가 이 장면을 끝까지 추적했습니다. 프록시는 끊은 적이 없는데, 그 사이에 있는 장비는 NLB뿐이었습니다.

이 글을 읽으면 두 연결이 대상 서버에서 하나로 겹치는 조건을 알고, 그 충돌을 카운터와 패킷으로 확인해 막을 수 있습니다.

## 프록시에서는 서로 다른 두 연결입니다

TCP 연결은 출발지 IP와 포트, 목적지 IP와 포트 네 값(4-튜플)으로 구분합니다.

프로그램이 출발지 포트를 정하지 않고 `connect()`를 부르면 커널이 [임시 포트](/posts/time-wait/)를 고릅니다. 리눅스 6.12의 [`__inet_hash_connect()`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/inet_hashtables.c#L1040-L1066)는 이미 쓰는 포트라도 4-튜플이 겹치지 않으면 다시 줍니다.

프록시가 NLB 두 개에 연결을 하나씩 열었다고 해 봅니다. 하나는 gRPC용 NLB의 80번, 다른 하나는 HTTP용 NLB의 443번입니다. 목적지가 다르므로 커널은 두 연결에 같은 출발지 포트 40112를 줄 수 있습니다.

| 어디서 본 연결 | 출발지 | 목적지 |
| --- | --- | --- |
| 프록시, gRPC 연결 | `192.0.2.10:40112` | `198.51.100.10:80` |
| 프록시, HTTP 연결 | `192.0.2.10:40112` | `198.51.100.20:443` |
| 대상 파드, 두 연결 모두 | `192.0.2.10:40112` | `10.0.1.25:8080` |

## NLB를 지나면 같은 연결이 됩니다

NLB의 대상 그룹에는 클라이언트 IP 보존(`preserve_client_ip.enabled`) 속성이 있습니다. 켜면 대상은 NLB 주소가 아니라 클라이언트 주소에서 온 패킷을 받습니다. [AWS 문서](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/edit-target-group-attributes.html#client-ip-preservation)를 보면 인스턴스 대상 그룹은 기본으로 켜져 있습니다. IP 대상의 TCP·TLS 그룹은 기본으로 꺼져 있습니다.

보고서의 구성에서는 두 NLB의 리스너 네 개가 대상 그룹 네 개로 이어졌습니다. 네 그룹은 모두 같은 파드의 8080번을 가리켰고 IP 보존이 켜져 있었습니다. 보고서는 이때 출발지 포트도 그대로 전달됐다고 적습니다. AWS [문제 해결 문서](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/load-balancer-troubleshooting.html#intermittent-connection-failure)도 대상이 같은 클라이언트 IP와 포트의 중복 연결을 본다고 설명합니다. TLS 리스너는 NLB가 TLS를 끝내고 대상과 따로 연결을 맺는데, 보고서의 재현에서는 여기에도 클라이언트의 IP와 포트가 쓰였습니다.

```map
title: 프록시에서 갈라진 두 연결이 같은 파드 포트에서 만납니다
size: [14, 6]
nodes:
  - { id: px, x: 0, y: 2, w: 3, h: 2, t: 프록시, d: "192.0.2.10:40112", tone: ink }
  - { id: a, x: 5.5, y: 0.4, w: 3, h: 1.8, t: gRPC용 NLB, d: ":80, IP 보존 켬", tone: blue }
  - { id: b, x: 5.5, y: 3.8, w: 3, h: 1.8, t: HTTP용 NLB, d: ":443, IP 보존 켬", tone: blue }
  - { id: pod, x: 11, y: 2, w: 3, h: 2, t: 파드, d: "10.0.1.25:8080", tone: red }
edges:
  - { from: px, to: a }
  - { from: px, to: b }
  - { from: a, to: pod }
  - { from: b, to: pod, tone: red }
```

두 연결이 같은 파드에 닿으면, 먼저 맺은 연결이 있는 파드에 같은 4-튜플의 SYN이 도착합니다.

## 연결된 소켓은 SYN에 challenge ACK로 답합니다

연결된 소켓에 온 SYN은 재시작한 상대의 새 연결일 수도, 주소를 위조해 연결을 끊으려는 공격일 수도 있습니다.

[RFC 5961 §4.2](https://www.rfc-editor.org/rfc/rfc5961.html#section-4.2)는 이때 SYN의 순서 번호와 상관없이 ACK를 보내고 SYN을 버리라고 정합니다. 이 ACK를 challenge ACK라고 합니다. 여기에는 기존 연결의 다음 순서 번호(`RCV.NXT`)가 ACK 번호로 들어갑니다. 리눅스 6.12의 `tcp_validate_incoming()`도 이렇게 처리하고 `TCPSYNChallenge` 카운터를 1 올립니다.

새 연결을 연 쪽은 SYN만 보낸 상태(`SYN-SENT`)입니다. 자기 SYN과 맞지 않는 ACK 번호를 받으면 [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.10.7.3)대로 그 ACK 번호를 순서 번호로 담아 RST를 보냅니다. 리눅스는 이때 첫 재전송 대기 1초를 기다리지 않고 커널 타이머 두 틱 뒤에 SYN을 다시 보냅니다.

파드의 옛 연결은 순서 번호가 `RCV.NXT`와 정확히 같은 RST를 받습니다. [RFC 5961 §3.2](https://www.rfc-editor.org/rfc/rfc5961.html#section-3.2)에 따라 이 RST는 유효하므로 파드는 옛 연결을 닫습니다. 그다음 다시 온 SYN으로 새 연결이 정상으로 맺어집니다.

```seq
title: 같은 4-튜플의 SYN이 옛 연결을 닫는 순서
actors: [새 연결 쪽, 파드, 옛 연결 쪽]
msgs:
  - { from: 새 연결 쪽, to: 파드, t: SYN, d: 옛 연결과 같은 4-튜플 }
  - { from: 파드, to: 새 연결 쪽, t: challenge ACK, d: 옛 연결의 RCV.NXT }
  - { from: 새 연결 쪽, to: 파드, t: RST, d: 받은 ACK 번호 그대로, tone: red }
  - { note: 옛 연결을 닫음, at: 파드, tone: red }
  - { from: 새 연결 쪽, to: 파드, t: SYN 다시 보냄, tone: green }
  - { gap: 옛 연결 쪽에는 패킷이 오지 않음 }
  - { note: 60초 뒤 504, at: 옛 연결 쪽, tone: orange }
```

RST를 보내는 쪽은 파드와 직접 연결을 맺은 쪽입니다. TCP 리스너에서는 프록시 서버의 커널이, TLS 리스너에서는 NLB가 보냅니다. 그래서 TLS 리스너의 충돌은 프록시 서버에서 패킷을 떠도 보이지 않습니다.

프록시는 옛 연결이 살아 있다고 압니다. 응답을 기다리는 중이라 보낼 데이터가 없으니 파드의 RST를 받을 일도 없습니다. 결국 HAProxy는 `timeout server` 60초가 지난 뒤 504를 돌려줍니다.

끊기는 쪽은 늘 먼저 있던 연결입니다. HTTP/2 연결 몇 개를 오래 쓰는 gRPC는 새 연결을 계속 만드는 HTTP/1.1 쪽과 만날 기회가 많습니다.

## 프록시에서 겹치는 포트를 셉니다

프록시 서버에서 NLB 주소들로 맺은 연결의 출발지 포트를 뽑아 두 번 이상 나온 것만 남깁니다. NLB 주소가 영역마다 있으면 모두 넣습니다. `ss`에 상태를 하나만 지정하면 상태 칸이 빠지므로 세 번째 칸이 출발지입니다. 출력은 본문 예시의 포트입니다.

```console
$ ss -Htn state established '( dst 198.51.100.10 or dst 198.51.100.20 )' |
  awk '{n = split($3, a, ":"); print a[n]}' | sort | uniq -d
40112
```

보고서는 프록시 서버에서 이 확인을 0.25초 간격으로 120번 했습니다. 한 서버에서는 120번 중 21번 겹친 포트가 있었고, 다른 서버들은 2번과 0번이었습니다. 두 연결이 같은 파드에 닿아야 충돌하므로 504는 이보다 드뭅니다.

## 대상 서버에서 카운터와 패킷을 봅니다

카운터는 네트워크 네임스페이스마다 따로 셉니다. 대상이 파드라면 `kubectl debug`로 붙인 임시 컨테이너처럼 파드의 네트워크 네임스페이스 안에서 실행합니다.

대상 서버에서 `nstat -n`으로 기준점을 저장해 둡니다. 504가 난 뒤 같은 곳에서 두 카운터의 증가분을 봅니다. 아래는 nstat 소스의 출력 형식에 충돌 한 번의 증가분을 넣은 예시입니다.

```console
$ nstat -n
$ nstat TcpExtTCPSYNChallenge TcpExtTCPChallengeACK
#kernel
TcpExtTCPChallengeACK           1                  0.0
TcpExtTCPSYNChallenge           1                  0.0
```

`TcpExtTCPSYNChallenge`는 연결된 소켓이 SYN을 받은 횟수입니다. `TcpExtTCPChallengeACK`는 보낸 challenge ACK 수이고, 소켓마다 0.5초에 한 번을 넘어 건너뛴 것은 `TcpExtTCPACKSkippedChallenge`에 쌓입니다. 클라이언트가 재시작해 다시 접속해도 늘어나므로, 504가 난 시각과 함께 늘었는지 봅니다.

패킷은 대상 서버에서 프록시 주소와 대상 포트만 파일로 받습니다. tcpdump는 빌드에 따라 권한을 낮춘 계정으로 파일을 만드므로 `-Z root`로 내 작업 폴더에 쓰게 합니다. 504가 난 뒤 `Ctrl+C`로 멈추고 의심 가는 포트만 읽습니다. `-S`는 순서 번호를 [상대 번호](/posts/tcpdump-read/)가 아닌 원래 값으로 보여 줍니다.

```bash
work=$(mktemp -d /tmp/synreuse.XXXXXXXX) && cd "$work" &&
sudo tcpdump -Z root -nn -i eth0 -w "$work/syn.pcap" 'tcp port 8080 and host 192.0.2.10'
```

아래 출력은 보고서가 개발 환경의 클라이언트 쪽에서 캡처한 순서 번호를 tcpdump 형식으로 옮긴 예시입니다. TCP 리스너라 대상 쪽에도 같은 번호가 보인다고 놓았습니다. 주소는 본문 예시로 바꿨고, 옛 연결의 데이터 패킷과 옵션 칸은 줄였습니다.

```console
$ tcpdump -nn -S -t -r "$work/syn.pcap" 'port 40112'
...
IP 192.0.2.10.40112 > 10.0.1.25.8080: Flags [S], seq 1762414959, ..., length 0
IP 10.0.1.25.8080 > 192.0.2.10.40112: Flags [.], ack 3284485800, ..., length 0
IP 192.0.2.10.40112 > 10.0.1.25.8080: Flags [R], seq 3284485800, ..., length 0
IP 192.0.2.10.40112 > 10.0.1.25.8080: Flags [S], seq 1762414959, ..., length 0
...
```

SYN의 순서 번호에 1을 더한 1762414960이 둘째 줄에 와야 정상 SYN-ACK입니다. 그런데 둘째 줄은 SYN 플래그 없이 전혀 다른 번호 3284485800을 ACK합니다. 같은 4-튜플에 먼저 있던 연결의 번호라는 뜻입니다. 보고서의 재현에서는 이 ACK가 0.2ms 뒤에, 다시 보낸 SYN이 3ms 뒤에 나갔습니다.

## 같은 대상 포트에는 IP 보존을 하나만 켭니다

막는 길은 둘입니다. 대상 그룹마다 대상 포트를 다르게 하거나, IP 보존을 한 그룹에만 남기는 것입니다. 보고서는 새 연결이 가장 많은 그룹 하나에만 켜 두고 나머지 세 그룹에서 껐습니다.

한 그룹 안에서는 같은 NLB 주소로 가는 연결끼리 포트가 겹치지 않습니다. 다만 교차 영역 부하 분산(cross-zone)이 꺼져 있어야 합니다. 켜면 다른 영역의 NLB 주소로 들어온 연결이 같은 파드에 닿아 다시 겹칠 수 있습니다.

IP 보존을 끄면 대상은 NLB의 사설 IP를 출발지로 보고, 클라이언트 IP가 필요하면 Proxy Protocol v2로 받아야 합니다. AWS 문서는 끈 그룹에서 대상(IP와 포트)마다 동시 연결 55,000개, 또는 분당 새 연결 약 55,000개를 지원한다고 적습니다. 넘으면 포트 할당 오류(`PortAllocationErrorCount`)가 나기 쉽고 새 연결이 실패합니다. 보고서도 새 연결이 이 한도의 두 배쯤 몰리는 그룹은 끄지 못했습니다.

내 PC의 AWS CLI로 예시 그룹 `grpc-80`부터 바꿉니다. Terraform이나 쿠버네티스 컨트롤러가 이 그룹을 관리한다면 그쪽 설정에서 바꿔야 되돌려지지 않습니다.

```console
$ work=$(mktemp -d) && cd "$work"
$ tg=$(aws elbv2 describe-target-groups --names grpc-80 \
    --query 'TargetGroups[0].TargetGroupArn' --output text)
$ aws elbv2 describe-target-group-attributes --target-group-arn "$tg" \
    --query 'Attributes[?Key==`preserve_client_ip.enabled`].Value' --output text |
  tee "$work/preserve.orig"
true
$ aws elbv2 modify-target-group-attributes --target-group-arn "$tg" \
    --attributes Key=preserve_client_ip.enabled,Value=false \
    --query 'Attributes[?Key==`preserve_client_ip.enabled`].Value' --output text
false
```

바뀐 값은 새 TCP 연결부터 적용됩니다. 이미 맺은 오래 사는 연결은 프록시가 다시 맺을 때까지 예전 4-튜플을 씁니다. 그 뒤로는 대상 서버에서 같은 `nstat` 명령에 `TcpExtTCPSYNChallenge` 줄이 나오지 않아야 합니다. 증가분이 0인 카운터는 출력하지 않습니다.

```console
$ nstat TcpExtTCPSYNChallenge
#kernel
```

보고서에서는 세 그룹의 IP 보존을 끈 뒤 gRPC 경로에서 HAProxy가 돌려준 5xx가 약 99% 줄었고, `PortAllocationErrorCount`는 그대로였습니다.

되돌릴 때는 내 PC의 같은 셸에서 저장한 값을 다시 넣습니다. 대상 서버에서 받은 캡처 폴더는 그 서버에서 `cd / && sudo rm -r -- "$work"`로 지웁니다.

```console
$ aws elbv2 modify-target-group-attributes --target-group-arn "$tg" \
    --attributes Key=preserve_client_ip.enabled,Value="$(cat "$work/preserve.orig")" \
    --query 'Attributes[?Key==`preserve_client_ip.enabled`].Value' --output text
true
$ cd / && rm -r -- "$work"
```
