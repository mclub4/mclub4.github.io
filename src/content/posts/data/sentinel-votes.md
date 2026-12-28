---
title: "Redis Sentinel은 장애를 확인하고도 왜 기다릴까"
description: "Sentinel 다섯 대 중 두 대가 주 서버의 장애를 확인했을 때, 복제본을 승격하려면 누구의 표가 더 필요한지 짚어 봅니다."
category: data
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "주 서버 장애를 감지한 Sentinel은 자신과 최근에 같은 장애를 보고한 Sentinel을 합쳐 `quorum`을 채우면 객관적 장애로 판정합니다."
  - "자동 장애 조치를 맡으려면 같은 선거에서 자신을 포함한 전체 Sentinel의 과반수와 `quorum` 중 더 큰 수만큼 표를 받아야 합니다."
  - "다섯 대가 서로를 알고 `quorum`이 2라면 장애 판정에는 두 대로 충분하지만 복제본을 승격할 권한을 얻으려면 세 표가 필요합니다."
tags: [Redis, Sentinel, quorum, SDOWN, ODOWN, 장애 조치]
needs: [redis-failover, etcd-quorum]
next: [redis-slots, split-brain-fencing]
sources:
  - { t: "Redis 운영 문서, Sentinel의 장애 판정과 장애 조치 승인", u: "https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/" }
  - { t: "Redis 8.12.2 소스, 장애 판정과 리더 선출", u: "https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4777-L5108" }
  - { t: "Redis 8.12.2 소스, 주 서버의 상태와 리더 투표를 따로 처리하는 코드", u: "https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4160-L4213" }
  - { t: "Redis 8.12.2 소스, CKQUORUM이 세는 Sentinel 수", u: "https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4050-L4073" }
  - { t: "Redis 명령줄 도구, 접속 옵션과 출력 형식", u: "https://redis.io/docs/latest/develop/tools/cli/" }
---

Redis 주 서버에 접속할 수 없다는 알림이 왔습니다. 그런데 앱은 여전히 그 서버에 주문을 저장하고 있습니다. 주 서버를 감시하는 프로그램을 Sentinel이라고 합니다. 알림을 보낸 곳은 Sentinel 다섯 대 중 한 대뿐입니다.

## 같은 주 서버를 보고도 답이 다릅니다

다섯 대를 A, B, C, D, E라고 부르겠습니다. A만 주 서버에 접속하지 못하고 나머지 네 대는 주 서버에서 답을 받습니다. Sentinel끼리는 서로 통신할 수 있습니다.

이미 Sentinel이 동작 중인 [Redis 8.12.2](https://github.com/redis/redis/releases/tag/8.12.2) 실습 환경에서 A와 B의 판단을 비교해 봅니다. 각 서버에 명령줄 도구 `redis-cli`가 설치돼 있고 로컬 접속에는 별도 인증이 필요 없다고 가정합니다. `26379`는 Sentinel의 기본 포트입니다. `mymaster`는 Sentinel에 등록한 주 서버 이름으로 바꿉니다.

`SENTINEL MASTER`는 명령을 받은 Sentinel이 본 주 서버 상태를 보여 줍니다. `-3 --raw`를 함께 쓰면 항목 이름과 값이 한 줄에 나옵니다. 먼저 A의 터미널에서 조회합니다. 아래는 [Sentinel 소스의 응답](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L3610-L3805)을 [redis-cli 출력 형식](https://github.com/redis/redis/blob/8.12.2/src/redis-cli.c#L2140-L2152)에 맞춰 줄인 예시입니다.

```console
$ redis-cli -p 26379 -3 --raw SENTINEL MASTER mymaster
...
flags s_down,master,disconnected
...
down-after-milliseconds 30000
...
num-other-sentinels 4
quorum 2
...
```

B의 터미널에서 같은 명령을 실행합니다. 아래는 [Redis 소스의 형식](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L3633-L3654)을 따라 상태를 나타내는 `flags`만 남긴 예시입니다.

```console
$ redis-cli -p 26379 -3 --raw SENTINEL MASTER mymaster
...
flags master
...
```

두 곳 모두 `master`라고 나옵니다. 감시 대상의 역할이 주 서버라는 뜻입니다. A에는 연결이 끊겼다는 `disconnected`와 함께 `s_down`이 붙었습니다. A가 혼자 내린 이런 장애 판정을 **주관적 장애(SDOWN)**라고 합니다.

Sentinel은 주 서버에 주기적으로 `PING`을 보내 응답을 확인합니다. `down-after-milliseconds`로 응답을 얼마나 기다릴지 정합니다. 여기서는 다섯 대 모두 [기본값인 30,000밀리초](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L73)(30초)를 씁니다. A는 30초가 넘도록 답을 한 번도 받지 못해 주 서버에 `s_down`을 표시했습니다.

주 서버가 30초 안에 `PONG`으로 답하면 그 기다림은 끝납니다. A는 다음 `PING`을 보낸 순간부터 다시 30초를 잽니다.

## A가 먼저 객관적 장애로 판정합니다

A는 다른 Sentinel에 주 서버의 상태를 묻습니다. 자기처럼 주 서버를 `s_down`으로 본 Sentinel이 몇 대인지 셉니다. 자기 자신과 최근에 장애를 보고한 Sentinel을 합쳐 `quorum`을 채우면 **객관적 장애(ODOWN)**로 판정합니다. 여기서는 다섯 대 모두 `quorum`이 2입니다.

처음에는 B부터 E까지 네 대 모두 주 서버가 정상이라고 답합니다. 이대로라면 아무리 오래 기다려도 A는 두 대를 채울 수 없습니다.

이번에는 주 서버가 실제로 멈췄습니다. 마침 C, D, E도 꺼져 있어 A와 B만 서로 연락할 수 있습니다. B도 30초 넘게 주 서버에서 답을 받지 못해 `s_down`을 표시합니다.

```compare
title: quorum이 2이고 B의 장애 보고만 먼저 도착한 순간
panels:
  - t: A가 본 주 서버
    tone: red
    steps:
      - 직접 확인 | 응답이 없어 SDOWN
      - B의 답을 받음 | B도 SDOWN
      - 두 대 충족 | ODOWN 표시
  - t: B가 본 주 서버
    tone: orange
    steps:
      - 직접 확인 | 응답이 없어 SDOWN
      - A의 답을 기다림 | 아직 한 대뿐
      - 한 대 부족 | SDOWN만 표시
foot: C, D, E는 꺼져 있습니다. A와 B는 자기 판단에 각자 받은 장애 보고를 더합니다.
```

B가 A의 질문에 답했다고 해서 B도 A의 장애 보고를 받은 셈은 아닙니다. Sentinel은 자기가 주 서버를 `s_down`으로 볼 때만 다른 Sentinel에 상태를 묻고, 같은 상대에게는 [1초 간격](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4949-L4958)으로 묻습니다. 그래서 잠시 동안 A의 `flags`에만 `o_down`이 보일 수 있습니다. B도 다음 질문에서 A의 장애 보고를 받으면 두 대를 채웁니다.

## 장애 판정은 두 대로 충분한데 왜 세 표가 필요할까

주 서버의 데이터를 복사해 둔 복제본이 한 대 살아 있습니다. 복제본을 새 주 서버로 바꾸는 일을 [장애 조치](/posts/redis-failover/)라고 합니다. 먼저 이 일을 맡을 리더를 뽑습니다. **표를 받는 후보는 A나 B 같은 Sentinel입니다.** 뽑힌 리더가 복제본을 승격할 수 있는지 따집니다.

A의 첫 출력에서 `num-other-sentinels`는 4였습니다. A가 이 주 서버를 감시하는 다른 Sentinel 네 대를 알고 있다는 뜻입니다. 세 대가 꺼져도 A의 목록에서 사라지지 않습니다. 자신까지 더하면 다섯 대이고, [과반수](/posts/etcd-quorum/)는 세 대입니다.

자동 장애 조치에서 리더가 되려면 과반수와 `quorum` 중 **더 큰 수만큼** 표를 받아야 합니다. 지금은 3과 2 중 큰 쪽인 세 표가 필요합니다. A가 자신에게 한 표를 주고 B의 표까지 받아도 두 표입니다. 여기서 `quorum`을 1로 낮춰도 과반수는 그대로 세 표입니다. [공식 문서](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/)는 Sentinel을 세 대 이상, 따로 고장 나는 서버나 가상 머신에 두라고 권합니다. 다섯 대 중 세 대가 한 곳에 있으면 그곳이 꺼질 때 과반수를 잃습니다.

반대로 다섯 대의 `quorum`이 4라면 장애 판정부터 네 대가 필요합니다. 그 뒤 리더 선거에서도 세 표로는 부족합니다. 같은 선거에서 한 후보가 네 표를 받아야 합니다.

## 세 번째 표를 받을 수 있는지 확인합니다

`SENTINEL CKQUORUM`은 현재 몇 대가 투표에 참여할 수 있을지 추산합니다. A는 자신을 한 대로 세고, 나머지 네 대 중 장애가 없다고 보는 Sentinel만 더합니다. 이 수를 `quorum`과 과반수에 각각 견줍니다.

앞의 `quorum`이 2인 예로 돌아갑니다. A가 C, D, E의 장애까지 감지했다면 A와 B 두 대만 남습니다. A의 터미널에서 확인합니다. 아래는 [Redis 소스의 오류 메시지](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4320-L4337)에서 중간을 줄인 예시입니다.

```console
$ redis-cli -p 26379 --raw SENTINEL CKQUORUM mymaster
NOQUORUM 2 usable Sentinels. ... majority and authorize a failover
```

`NOQUORUM` 뒤에 있는 `majority`를 봅니다. 두 대면 `quorum`은 채울 수 있지만 과반수에는 한 대가 모자랍니다. 이때는 주 서버의 응답을 기다리는 시간을 줄여도 표가 늘지 않습니다. 꺼진 세 대 중 한 대와 다시 통신할 수 있어야 합니다.

C가 다시 실행되고 A와 B가 C의 응답을 받기 시작했습니다. A의 터미널에서 같은 명령으로 다시 확인합니다. 아래는 [같은 소스의 성공 응답](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4321-L4324)을 따른 예시입니다.

```console
$ redis-cli -p 26379 --raw SENTINEL CKQUORUM mymaster
OK 3 usable Sentinels. Quorum and failover authorization can be reached
```

`3 usable Sentinels`는 A가 자신과 B, C를 셌다는 뜻입니다. 세 대면 두 조건을 모두 채울 수 있어 `OK`가 나옵니다. 실제로 A가 세 표를 받았는지는 선거 결과를 봐야 합니다.

## C는 장애 판정 전에도 투표할 수 있습니다

C가 감시를 재개한 지 30초가 지나기 전에 A가 선거를 시작했다고 해 봅니다. C의 `flags`에는 아직 `s_down`이 없습니다.

앞서 A가 주 서버 상태를 물을 때 쓴 명령은 `SENTINEL IS-MASTER-DOWN-BY-ADDR`입니다. A는 같은 명령에 자신의 ID를 넣어 투표를 요청합니다. C는 [응답의 첫 칸](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L4193-L4213)에 주 서버에 장애가 생겼다고 판단했는지 표시합니다. 둘째 칸에는 자신이 뽑은 후보의 ID를, 셋째 칸에는 선거 번호를 넣습니다.

```seq
title: 다섯 대 중 A와 B만 주 서버를 장애로 보고 A가 세 표를 받는 경우
actors: [A, B, C]
msgs:
  - { note: quorum 2 충족, at: A, tone: orange }
  - { from: A, to: B, t: A에게 투표 요청 }
  - { from: A, to: C, t: A에게 투표 요청 }
  - { note: 자신에게 한 표, at: A }
  - { from: B, to: A, t: 장애 맞음, d: A에게 한 표, dash: true }
  - { from: C, to: A, t: 아직 장애 아님, d: A에게 한 표, dash: true }
  - { note: 세 표로 리더 당선, at: A, tone: green }
foot: 세 표는 같은 주 서버를 두고 같은 선거에서 A에게 준 표입니다.
```

C의 답에서 첫 칸은 ‘아직 장애 아님’이지만 둘째 칸에는 A의 ID가 들어 있습니다. A는 이 답을 장애 보고로는 세지 않고 자신을 뽑은 한 표로 셉니다.

셋째 칸의 선거 번호를 에포크(epoch)라고 합니다. 같은 주 서버를 두고 치르는 선거에서 Sentinel 한 대는 한 에포크에 한 후보만 뽑습니다. 앞선 선거에서 B가 A에게 준 표를 이번 선거에 더할 수는 없습니다.

이제 A의 로그에서 [선거 결과](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L5348-L5379)를 봅니다. A가 [기본 10초](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L78) 안에 리더로 뽑히지 못하면 장애 조치를 중단합니다. 이때 로그에 `-failover-abort-not-elected`가 찍힙니다.

A는 이번 선거를 시작한 시점부터 [`failover-timeout`의 두 배](https://github.com/redis/redis/blob/8.12.2/sentinel.conf#L210-L233)가 지나야 같은 주 서버를 두고 다시 선거를 열 수 있습니다. 기본 설정에서는 6분입니다. A에게 표를 준 B도 투표한 시점부터 같은 시간만큼 기다려야 선거를 시작할 수 있습니다.

그림처럼 세 표를 받아 리더가 되면 `+elected-leader`가 찍힙니다.

이때도 A가 복제본에 접속할 수 없으면 그 복제본을 승격할 수 없습니다. A가 승격을 요청하고 복제본이 새 주 서버가 된 것을 확인해야 로그에 [`+promoted-slave`](https://github.com/redis/redis/blob/8.12.2/src/sentinel.c#L2856-L2882)가 남습니다.
