---
title: "접속 시간 초과, Hubble로 막힌 곳 찾기"
description: "Hubble에서 TCP 연결 요청이 버려진 기록을 찾고, 어느 파드의 정책을 고쳐야 하는지 확인합니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`hubble observe --verdict DROPPED`에서 보낸 파드와 받는 파드, 목적지 포트를 찾습니다."
  - "`Policy denied`가 보이면 방향을 확인합니다. `egress`면 보낸 파드에서 나가는 규칙을, `ingress`면 받는 파드로 들어오는 규칙을 봅니다."
  - "정책을 고친 뒤에는 받는 쪽에 `FORWARDED`가 찍히는지 보고, 요청한 앱에서 응답까지 확인합니다."
tags: [Hubble, Cilium, timeout, DROPPED, 네트워크 정책]
needs: [cilium-identity, refused-vs-timeout]
next: [coredns-ndots]
sources:
  - { t: "Cilium 공식 실습, Hubble로 착륙 요청 추적하기", u: "https://docs.cilium.io/en/stable/observability/hubble/hubble-cli/" }
  - { t: "Cilium 1.20.6 소스, Hubble의 파드와 방향 필터", u: "https://github.com/cilium/cilium/blob/v1.20.6/hubble/cmd/observe/flows.go" }
  - { t: "Cilium 공식 문서, Hubble의 링 버퍼와 Relay", u: "https://docs.cilium.io/en/stable/internals/hubble/" }
  - { t: "Cilium 1.20.6 명령 참조, hubble-event-buffer-capacity 기본값", u: "https://docs.cilium.io/en/stable/cmdref/cilium-agent/" }
  - { t: "Cilium 공식 문서, Hubble Exporter로 흐름 기록하기", u: "https://docs.cilium.io/en/stable/observability/hubble/configuration/export/" }
---

한 파드에서 다른 파드의 웹 서버에 접속합니다. 한참 뒤에 `Connection timed out`이 뜹니다. 그 시각에 서버의 접속 로그를 찾아보니 한 줄도 없습니다. 요청이 서버까지 가기는 했을까요?

[거절 응답을 받은 `Connection refused`와 달리](/posts/refused-vs-timeout/) 시간 초과만으로는 어디서 막혔는지 알 수 없습니다. 이번에는 웹 서버가 요청을 받기 전에 남은 기록을 봅니다.

## 연결 요청을 버린 줄을 찾습니다

파드 사이의 통신을 맡은 Cilium은 패킷을 전달하거나 버릴 때 기록을 남깁니다. Hubble에서는 이 기록을 흐름(flow)이라고 부릅니다. 한 줄에 보낸 곳과 받는 곳, 처리 결과가 함께 나옵니다.

파드가 돌아가는 컴퓨터를 노드라고 합니다. 여기서는 여러 노드의 흐름을 모아 보여 주는 Hubble Relay에 연결해 뒀습니다.

`--verdict DROPPED`로 패킷을 버린 기록만 골라 봅니다. Cilium 공식 실습에서는 우주선이 웹 서버에 착륙을 신청합니다. 아래는 그때의 출력에서 시각과 파드 이름 뒷부분을 생략한 한 줄입니다.

```console
$ hubble observe --verdict DROPPED
... default/xwing:42818 <> default/deathstar...:80 Policy denied DROPPED (TCP Flags: SYN)
...
```

옵션 없이 실행하면 최근 흐름 20개만 보여 줍니다. Relay에 연결했다면 노드마다 20개입니다. 더 앞의 기록은 `--since 10m`이나 `--last 1000`을 붙여 찾습니다.

맨 끝의 **`SYN`**부터 봅니다. TCP 연결을 열려고 보낸 첫 패킷입니다. 왼쪽은 이 패킷을 보낸 `xwing` 파드입니다. 오른쪽은 목적지인 `deathstar` 파드의 80번 포트입니다. 둘 다 `default` 네임스페이스에 있습니다.

`DROPPED`는 패킷을 버렸다는 뜻입니다. 이유는 바로 앞에 나옵니다. `Policy denied`라면 네트워크 정책에 막혔습니다. 연결을 맺기도 전에 막혔으니 웹 서버에는 기록할 HTTP 요청이 없습니다.

## 어느 파드의 정책을 볼까요?

가운데 `<>`는 이 패킷이 원래 요청인지 응답인지 Hubble이 구분하지 못했다는 표시입니다. 이 기호로는 어느 쪽에서 버렸는지 알 수 없습니다. 같은 기록에 방향 조건을 붙여 봅니다.

```bash
hubble observe --verdict DROPPED --pod default/xwing --traffic-direction ingress
hubble observe --verdict DROPPED --pod default/xwing --traffic-direction egress
```

`--pod`는 출발지나 목적지가 해당 파드인 흐름을 고릅니다. 그래서 `xwing`이 보낸 패킷도 받는 쪽에서 막혔다면 첫 번째 명령에 나옵니다. **방향은 정책을 적용한 파드를 기준으로 읽습니다.**

```compare
title: xwing이 보낸 SYN이 막힐 수 있는 두 곳
panels:
  - t: egress
    steps:
      - xwing | SYN을 보냅니다
      - { t: xwing 출구, d: 나가는 규칙에서 버림, tone: red }
      - deathstar 입구 | 패킷이 오지 않음
  - t: ingress
    steps:
      - xwing | SYN을 보냅니다
      - { t: xwing 출구, d: 통과, tone: green }
      - { t: deathstar 입구, d: 들어오는 규칙에서 버림, tone: red }
```

처음 찾은 줄과 비교할 때는 시각과 양쪽 포트를 봅니다. 여기서 42818은 `xwing`이 이번 연결에 쓴 포트입니다. 같은 서버에 다시 접속하면 이 번호는 달라질 수 있습니다.

실습에서 막힌 곳은 `deathstar`의 `ingress`입니다. 서버가 허용한 파드와 `xwing`은 무엇이 다를까요?

[Cilium 1.20.6의 출력 형식](https://github.com/cilium/cilium/blob/v1.20.6/hubble/pkg/printer/printer.go#L376-L404)에서는 양쪽 포트 옆에 `(ID:숫자)`도 붙습니다. 이 숫자가 Cilium이 라벨 묶음에 붙인 [identity](/posts/cilium-identity/)입니다. Cilium 파드에서 `cilium-dbg identity list`를 실행해 왼쪽 번호를 찾습니다. 서버가 요구하는 `org=empire` 라벨이 `xwing`에는 없습니다.

## 서버로 보낸 SYN이 안 보인다면

서버 이름으로 접속했다면 먼저 어떤 IP를 받았는지 봅니다. 이때 목적지를 `deathstar`로 한정하면 이름을 물어본 기록까지 빠집니다. 이름에 맞는 IP를 물어볼 때 패킷의 목적지는 DNS 서버입니다.

```bash
hubble observe --namespace default
hubble observe --pod default/xwing --protocol dns
```

첫 줄은 보내거나 받는 쪽이 `default` 네임스페이스인 흐름을 보여 줍니다. 파드가 새로 떠서 이름이 달라졌을 때 여기서 찾습니다. `--pod default/deathstar`로 좁히면 이름이 `deathstar`로 시작하는 파드가 모두 나옵니다.

둘째 줄은 Hubble이 [DNS 메시지로 기록한 흐름](https://github.com/cilium/cilium/blob/v1.20.6/pkg/hubble/filters/protocol.go#L67-L70)만 보여 줍니다. 흐름에 출발지와 목적지, 포트만 기록됐다면 이 조건에 걸리지 않습니다. 아무 줄도 안 나오면 `--protocol dns`를 빼고 DNS 서버로 보낸 패킷부터 찾습니다.

## 정책을 고친 뒤에는 양쪽을 봅니다

이제 `xwing`의 착륙 신청도 받기로 했다고 해 봅니다. 서버의 수신 정책에 `class=xwing`인 파드를 위한 규칙을 추가합니다. TCP 80번 포트에서 착륙 신청인 `POST /v1/request-landing`만 허용합니다. 기존에 다른 파드가 쓰던 허용 조건은 그대로 둡니다.

이번에는 `--verdict DROPPED`를 빼고 `--follow`를 붙입니다. 새 흐름이 화면에 이어서 찍힙니다. 다른 터미널에서 같은 요청을 다시 보냅니다.

```bash
hubble observe --pod default/xwing --follow
```

`FORWARDED`는 그 지점에서 패킷을 통과시켰다는 뜻입니다. 앞의 `ingress` 예처럼 보내는 쪽을 통과하고도 받는 쪽에서 막힐 수 있습니다. 새로 보낸 SYN이 서버 쪽에서도 `FORWARDED`로 찍히는지 봅니다. 이때는 앞의 명령에 `--traffic-direction ingress`를 붙이면 됩니다. 마지막으로 `xwing`에서 착륙 신청에 성공했다는 응답까지 확인합니다.

> [!WARNING]
> Hubble은 노드마다 최근 기록을 정해진 개수만큼 메모리에 둡니다. Cilium 1.20.6에서 `--hubble-event-buffer-capacity`의 기본값은 4,095개입니다. 자리가 차면 가장 오래된 기록부터 덮어씁니다. 다른 파드의 통신이 많아도 방금 찾던 줄이 사라질 수 있습니다. 나중에 조사할 기록은 Hubble Exporter로 미리 파일에 내보내고 별도 저장소에 보관합니다.
