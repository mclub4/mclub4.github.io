---
title: "접속 시간 초과, Hubble로 막힌 곳 찾기"
description: "Hubble에서 TCP 연결 요청이 버려진 기록을 찾고, 어느 파드의 정책을 고쳐야 하는지 확인합니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "파드 사이의 TCP 연결이 시간 초과로 끝나면 Hubble의 `DROPPED` 기록에서 연결 요청(`SYN`)을 찾습니다."
  - "`Policy denied`로 버린 SYN이 `egress`에 나오면 보낸 파드의 송신 정책을, `ingress`에 나오면 받는 파드의 수신 정책을 봅니다."
  - "정책을 고친 뒤에는 같은 요청을 다시 보내고, 서버 쪽의 `FORWARDED` 기록과 요청한 앱이 받은 응답을 함께 확인합니다."
tags: [Hubble, Cilium, timeout, DROPPED, 네트워크 정책]
needs: [cilium-identity, refused-vs-timeout]
next: [coredns-ndots, policy-match]
sources:
  - { t: "Cilium 1.20 공식 실습, Hubble로 착륙 요청 추적하기", u: "https://docs.cilium.io/en/v1.20/observability/hubble/hubble-cli/" }
  - { t: "Cilium 1.20 공식 실습, 데모 앱과 HTTP 수신 정책", u: "https://docs.cilium.io/en/v1.20/gettingstarted/demo/" }
  - { t: "Cilium 1.20 공식 문서, Hubble Relay 연결", u: "https://docs.cilium.io/en/v1.20/observability/hubble/setup/" }
  - { t: "Cilium 1.20.6 소스, 흐름을 다시 읽고 방향으로 거르기", u: "https://raw.githubusercontent.com/cilium/cilium/v1.20.6/hubble/cmd/observe/flows.go" }
  - { t: "Cilium 1.20.6 소스, 패킷을 버린 방향 판정", u: "https://raw.githubusercontent.com/cilium/cilium/v1.20.6/pkg/hubble/parser/threefour/parser.go" }
---

한 파드에서 다른 파드의 웹 서버에 접속합니다. 한참 뒤에 `Connection timed out`이 뜹니다. 그 시각에 서버의 접속 로그를 찾아보니 한 줄도 없습니다. 요청이 서버까지 가기는 했을까요?

[거절 응답을 받은 `Connection refused`와 달리](/posts/refused-vs-timeout/) 시간 초과만으로는 어디서 막혔는지 알 수 없습니다. 이번에는 웹 서버가 요청을 받기 전에 남은 기록을 봅니다.

## 연결 요청을 버린 줄을 찾습니다

파드 사이의 통신을 맡은 Cilium은 패킷을 전달하거나 버릴 때 기록을 남깁니다. Hubble에서는 이 기록을 흐름(flow)이라고 부릅니다. 한 줄에 보낸 곳과 받는 곳, 처리 결과가 함께 나옵니다.

파드가 돌아가는 컴퓨터를 노드라고 합니다. Hubble Relay는 여러 노드의 흐름을 모아 보여 줍니다.

Cilium 공식 실습에서는 우주선 `xwing`이 웹 서버 `deathstar`에 착륙을 신청합니다. 내 PC에서 Relay에 연결한 뒤 `--verdict DROPPED`로 버린 기록만 골라 봅니다. 공식 실습 출력에서 한 줄을 골라 두 줄로 나눴습니다.

```console
$ hubble observe --pod deathstar --verdict DROPPED
...
May  4 13:23:47.852: default/xwing:42818 <> default/deathstar-c74d84667-cx5kp:80
  Policy denied DROPPED (TCP Flags: SYN)
...
```

맨 끝의 **`SYN`**부터 봅니다. TCP 연결을 열려고 보낸 첫 패킷입니다. 가운데 `<>`는 Hubble이 요청과 응답을 구분하지 못했다는 표시입니다. 왼쪽은 이 패킷을 보낸 `xwing` 파드입니다. 오른쪽은 목적지인 `deathstar` 파드의 80번 포트입니다. 둘 다 `default` 네임스페이스에 있습니다.

`DROPPED`는 패킷을 버렸다는 뜻입니다. 이유는 바로 앞에 나옵니다. `Policy denied`라면 네트워크 정책에 막혔습니다. 연결을 맺기도 전에 막혔으니 웹 서버에는 기록할 HTTP 요청이 없습니다.

## 실습에서 같은 요청을 보냅니다

따라 할 때는 Cilium과 Hubble Relay가 켜진 빈 실습 클러스터를 씁니다. 내 PC에 `kubectl`과 Cilium CLI, Hubble CLI를 준비합니다. [공식 설치 안내](https://docs.cilium.io/en/v1.20/observability/hubble/setup/)에 따라 내 PC의 첫 터미널에서 Relay 연결을 열어 둡니다.

```bash
cilium hubble port-forward
```

내 PC의 둘째 터미널에서 `kubectl`의 현재 컨텍스트와 Relay 연결 상태를 확인합니다. 실습 클러스터를 가리키고 `Healthcheck`가 `Ok`일 때만 계속합니다.

```bash
kubectl config current-context
hubble status
```

같은 터미널에서 [공식 데모](https://docs.cilium.io/en/v1.20/gettingstarted/demo/)의 앱과 HTTP 정책을 만듭니다. 같은 이름의 자원이 이미 있으면 거기서 멈춥니다. 마지막 명령의 `READY` 열에서 데모 파드가 모두 준비됐는지 확인합니다.

```bash
base=https://raw.githubusercontent.com/cilium/cilium/v1.20.6/examples/minikube
(
  set -e
  kubectl -n default create -f "$base/http-sw-app.yaml"
  kubectl -n default create -f "$base/sw_l3_l4_l7_policy.yaml"
  kubectl -n default get pods
)
```

내 PC의 둘째 터미널에서 `kubectl exec`로 `xwing` 안의 `curl`을 실행합니다. 같은 네임스페이스라 서버 이름은 `deathstar`로 줄였습니다. `--connect-timeout 5`로 연결을 5초만 기다립니다. 시간 초과로 끝난 아래 출력은 [Hubble 공식 실습](https://docs.cilium.io/en/v1.20/observability/hubble/hubble-cli/)에서 가져왔고, 명령에는 이 옵션을 더했습니다.

```console
$ kubectl -n default exec xwing -- \
    curl -s --connect-timeout 5 -XPOST deathstar/v1/request-landing
command terminated with exit code 28
```

[28](https://curl.se/docs/manpage.html#EXIT)은 curl이 정한 시간 안에 끝내지 못했다는 종료 코드입니다.

## 어느 파드의 정책을 볼까요?

첫 출력의 `<>`로는 어느 쪽에서 버렸는지 알 수 없습니다.

내 PC의 둘째 터미널에서 최근 10분 동안 `xwing`이 보낸 패킷 중 버려진 기록을 변수에 담습니다. 이렇게 하면 두 방향을 조회하는 사이에 시간 범위가 달라지지 않습니다.

```bash
drops=$(hubble observe --since 10m --from-pod default/xwing --verdict DROPPED -o jsonpb)
```

같은 터미널에서 `--input-file -`로 변수 내용을 다시 읽습니다. 아래는 공식 실습의 SYN이 수신 정책에 막혔을 때의 예시입니다. [Hubble의 필터 동작](https://raw.githubusercontent.com/cilium/cilium/v1.20.6/hubble/cmd/observe/io_reader_observer.go)에 맞춰 두 명령의 결과를 나눴습니다.

```console
$ printf '%s\n' "$drops" | hubble observe --input-file - --all --traffic-direction egress
$ printf '%s\n' "$drops" | hubble observe --input-file - --all --traffic-direction ingress
May  4 13:23:47.852: default/xwing:42818 <> default/deathstar-c74d84667-cx5kp:80
  Policy denied DROPPED (TCP Flags: SYN)
...
```

첫 명령은 아무 줄도 출력하지 않습니다. `13:23:47.852`에 42818번에서 80번으로 보낸 SYN은 `ingress`에만 나옵니다. **이 SYN을 버린 곳은 받는 쪽인 `deathstar`입니다.** 직접 보낸 요청은 그때 찍힌 시각과 양쪽 파드 이름, 포트로 대조합니다. 새 연결에서는 출발지 포트가 달라질 수 있습니다.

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

두 방향 모두에서 찾지 못했다면 방향 조건을 빼고 원래 기록을 봅니다. Hubble이 방향을 판별하지 못한 기록도 있습니다.

[Cilium 1.20.6의 출력](https://raw.githubusercontent.com/cilium/cilium/v1.20.6/hubble/pkg/printer/printer.go)에서는 포트 옆에 `(ID:숫자)`도 보입니다. 이 숫자는 Cilium이 라벨 묶음에 붙인 [identity](/posts/cilium-identity/)입니다.

내 PC에서 양쪽 파드의 라벨과 `default`의 정책을 확인합니다.

```bash
kubectl -n default get pods -L org,class
kubectl -n default get networkpolicy,ciliumnetworkpolicy -o yaml
```

데모에는 수신 정책 `rule1`이 있습니다. `endpointSelector`는 `org=empire`와 `class=deathstar`가 모두 붙은 서버를 고릅니다. `ingress`의 `fromEndpoints`는 이 서버에 접속할 파드를 고릅니다. 여기에는 `org=empire`가 필요합니다. `xwing`의 라벨은 `org=alliance`, `class=xwing`이라 이 조건에 맞지 않습니다.

## 서버로 보낸 SYN이 안 보인다면

서버 이름으로 접속했다면 먼저 이름을 IP로 바꾸는 DNS 조회가 성공했는지 봅니다. 목적지를 `deathstar`로 한정하면 DNS 서버에 물어본 기록이 빠집니다. 내 PC에서 최근 10분간의 흐름을 조회합니다.

```bash
hubble observe --since 10m --namespace default
hubble observe --since 10m --pod default/xwing --protocol dns
```

첫 줄은 보내거나 받는 쪽이 `default` 네임스페이스인 흐름을 보여 줍니다. 파드가 새로 떠서 이름이 달라졌을 때 여기서 찾습니다. `--pod default/deathstar`로 좁히면 이름이 `deathstar`로 시작하는 파드의 흐름만 남습니다.

둘째 줄은 Hubble이 [DNS 메시지로 기록한 흐름](https://raw.githubusercontent.com/cilium/cilium/v1.20.6/pkg/hubble/filters/protocol.go)만 보여 줍니다. 흐름에 출발지와 목적지, 포트만 기록됐다면 이 조건에 걸리지 않습니다. 아무 줄도 안 나오면 `--protocol dns`를 빼고 DNS 서버로 보낸 패킷부터 찾습니다.

## 정책을 고친 뒤에는 양쪽을 봅니다

이제 `xwing`의 착륙 신청도 받기로 했다고 해 봅니다. 내 PC에서 앞서 조회한 `rule1`의 첫 수신 규칙을 확인합니다. TCP 80번 포트에서 `POST /v1/request-landing`만 허용하는 데모 규칙일 때만 아래 명령을 실행합니다.

```bash
kubectl -n default patch ciliumnetworkpolicy rule1 --type=json -p='[
  {"op":"add","path":"/spec/ingress/0/fromEndpoints/-",
   "value":{"matchLabels":{"org":"alliance","class":"xwing"}}}
]'
```

`fromEndpoints` 목록 끝에 조건을 하나 더했습니다. 기존의 `org=empire` 파드도, 새 조건의 두 라벨이 모두 붙은 파드도 같은 경로로 착륙을 신청할 수 있습니다.

내 PC의 둘째 터미널에서 서버로 들어오는 흐름을 계속 봅니다. 이번에는 `--verdict DROPPED`를 뺍니다.

```bash
hubble observe --from-pod default/xwing --to-pod default/deathstar \
  --traffic-direction ingress --follow
```

내 PC의 셋째 터미널에서 같은 요청을 다시 보냅니다. 성공 응답은 공식 데모에서 정책을 적용하기 전에 `xwing`이 받은 예입니다.

```console
$ kubectl -n default exec xwing -- \
    curl -s --connect-timeout 5 -XPOST deathstar/v1/request-landing
Ship landed
```

둘째 터미널에서 새 요청의 `FORWARDED`를 찾습니다. 이 표시는 패킷이 그 지점을 통과했다는 뜻입니다. 보내는 쪽을 통과해도 받는 쪽에서 막힐 수 있어 서버 쪽을 봅니다. 셋째 터미널에 **`Ship landed`**까지 나오면 `xwing`이 착륙 성공 응답을 받은 겁니다.

> [!WARNING]
> Hubble은 노드마다 최근 기록을 [링 버퍼](https://docs.cilium.io/en/v1.20/internals/hubble/)에 둡니다. 자리가 차면 가장 오래된 기록부터 덮어씁니다. `--since 10m`을 붙여도 이미 덮어쓴 기록은 나오지 않습니다.

확인이 끝나면 둘째 터미널의 `--follow`를 `Ctrl+C`로 멈춥니다. 같은 터미널에서 실습 클러스터인지 다시 확인한 뒤 데모 정책과 앱을 지웁니다.

```bash
kubectl -n default delete -f "$base/sw_l3_l4_l7_policy.yaml"
kubectl -n default delete -f "$base/http-sw-app.yaml"
```
