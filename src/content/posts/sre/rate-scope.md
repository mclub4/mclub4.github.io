---
title: "초당 100건으로 제한했는데 왜 300건이 통과할까"
description: "같은 가격 조회 300건이라도 Envoy가 어디서 요청 수를 세느냐에 따라 통과하는 건수가 달라집니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "Envoy 프로세스 세 개가 각각 초당 100건씩 허용하면 한 사람의 요청이 고르게 나뉠 때 초당 300건이 통과할 수 있습니다."
  - "요청마다 토큰을 하나씩 쓰면 초당 100개씩 채워도 용량이 20개인 버킷 하나로는 한꺼번에 최대 20건만 통과합니다."
  - "세 대를 합쳐 한 사람당 한도를 하나만 두려면 전역 제한 서비스에서 같은 사용자 ID의 요청을 함께 셉니다."
tags: [Envoy, 요청 수 제한, rate limit, 토큰 버킷, 전역 제한]
needs: [l4-l7]
next: [overload-shed, breaker-window]
sources:
  - { t: "Envoy 1.40.2, HTTP 로컬 제한 필터의 설정과 통계", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/configuration/http/http_filters/local_rate_limit_filter" }
  - { t: "Envoy 1.40.2, 프로세스별 제한과 연결별 제한", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/extensions/filters/http/local_ratelimit/v3/local_rate_limit.proto" }
  - { t: "Envoy 1.40.2, 토큰 버킷의 초기값과 용량", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/type/v3/token_bucket.proto" }
  - { t: "Envoy 1.40.2, 전역 제한 서비스에 판정을 요청하는 방식", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/intro/arch_overview/other_features/global_rate_limiting" }
  - { t: "Envoy 1.40.2, HTTP 전역 제한 필터의 응답과 통계", u: "https://www.envoyproxy.io/docs/envoy/v1.40.2/configuration/http/http_filters/rate_limit_filter" }
---

한 사람이 1초에 상품 가격을 100번까지만 조회할 수 있게 하려고 합니다. 요청을 받아 가격 조회 서버로 넘기는 [프록시](/posts/l4-l7/)에 초당 100건으로 제한을 걸었습니다. 프록시를 한 대에서 세 대로 늘리자 같은 사용자의 요청이 초당 300건씩 서버에 들어옵니다.

## 세 대가 따로 셉니다

프록시로 Envoy 1.40.2를 씁니다. 세 대에 Envoy를 하나씩 띄우고 A, B, C라고 부르겠습니다. 각 프록시가 HTTP 요청을 받을 때마다 직접 통과 여부를 정합니다. 이 일을 맡는 기능이 로컬 요청 제한 필터입니다.

이 필터는 기본적으로 **Envoy 프로세스마다** 한도를 따로 둡니다. 세 대에 한도를 나눠 주는 옵션(`local_cluster_rate_limit`)은 꺼 둡니다. 여기서는 가격 조회 요청을 전부 검사하고 한도를 넘으면 거절합니다. 사용자별로 구분하지 않으니 같은 프록시로 들어온 요청은 누가 보냈든 함께 셉니다.

한 사람만 300건을 한꺼번에 보낸다고 해 봅니다. A, B, C가 각각 100건씩 받을 수 있을 때 세 가지 경우를 비교합니다. 괄호 안의 세 수는 차례로 A, B, C에 도착한 건수입니다.

한 대에 50건이 오면 50건이 다 통과하고, 200건이 와도 100건만 통과합니다. 파이썬의 `min`으로 도착한 건수와 100 중 작은 값을 고릅니다. `sum`으로 세 대의 값을 더하면 전체 통과 건수가 나옵니다.

파이썬 3이 설치된 내 PC의 Bash에서 `python3`부터 마지막 `PY`까지 실행합니다. 아래 출력은 식을 계산한 결과입니다.

```console
$ python3 - <<'PY'
for arrivals in [(300, 0, 0), (200, 50, 50), (100, 100, 100)]:
    passed = sum(min(n, 100) for n in arrivals)
    print(passed, sum(arrivals) - passed)
PY
100 200
200 100
300 0
```

왼쪽은 통과한 건수, 오른쪽은 거절한 건수입니다. 첫 줄처럼 A에만 보내면 100건이 통과합니다. 마지막 줄처럼 고르게 나누면 `100 × 3 = 300`건이 다 통과합니다.

```tree
title: A에 200건이 몰리면 B와 C에 여유가 남습니다
root:
  t: 한 사용자
  d: 동시에 300건
  children:
    - t: A에 200건
      d: 100건 통과
      children:
        - { t: 100건 거절, tone: red }
    - t: B에 50건
      d: 50건 통과
      children:
        - { t: 50건 여유, tone: blue }
    - t: C에 50건
      d: 50건 통과
      children:
        - { t: 50건 여유, tone: blue }
foot: 세 프로세스가 각각 100건씩 받을 수 있는 순간에 도착한 요청입니다.
```

출력 둘째 줄에서 통과한 요청은 `100 + 50 + 50 = 200`건입니다. A는 자기 몫을 다 써도 B와 C에 남은 몫을 가져올 수 없습니다. 나머지 100건은 A가 거절합니다. 이때 기본 응답 코드는 HTTP `429`(요청이 너무 많음)입니다.

## 반 초 뒤에는 몇 건을 받을까

A가 100건을 한꺼번에 통과시킬 수 있었던 건 토큰이 100개 있었기 때문입니다. 토큰은 요청 한 건을 허용할 때 하나씩 차감하는 단위입니다. 시간이 지나면 토큰이 다시 쌓입니다. 쌓아 둘 수 있는 개수에 상한을 둔 이 방식을 토큰 버킷이라고 합니다.

앞의 세 프록시는 [`token_bucket`](https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/type/v3/token_bucket.proto)을 다음과 같이 설정했다고 가정합니다.

| 설정 항목 | 예시 값 | 뜻 |
| --- | --- | --- |
| `max_tokens` | `100` | 처음 들어 있는 토큰 수이자 버킷의 최대 용량 |
| `tokens_per_fill` | `100` | `fill_interval` 동안 채울 토큰 수 |
| `fill_interval` | `1s` | 채우는 속도를 계산할 때 쓰는 시간 |

각 프록시의 `http_filters` 목록에 넣는 필터 설정은 다음과 같습니다. [Envoy 1.40.2 문서의 예](https://www.envoyproxy.io/docs/envoy/v1.40.2/configuration/http/http_filters/local_rate_limit_filter)에서 값만 바꿨습니다.

```yaml
- name: envoy.filters.http.local_ratelimit
  typed_config:
    "@type": type.googleapis.com/envoy.extensions.filters.http.local_ratelimit.v3.LocalRateLimit
    stat_prefix: price_limit
    token_bucket: { max_tokens: 100, tokens_per_fill: 100, fill_interval: 1s }
    filter_enabled:
      default_value: { numerator: 100, denominator: HUNDRED }
    filter_enforced:
      default_value: { numerator: 100, denominator: HUNDRED }
```

`filter_enabled`는 버킷을 확인할 요청의 비율이고, `filter_enforced`는 그중 토큰이 없을 때 실제로 거절할 비율입니다. 첫 절의 "전부 검사하고 한도를 넘으면 거절"이 두 값을 100%로 둔 것입니다. [둘 다 기본값이 0%](https://github.com/envoyproxy/envoy/blob/v1.40.2/api/envoy/extensions/filters/http/local_ratelimit/v3/local_rate_limit.proto#L58-L68)라서, 빼면 `token_bucket`만 있어도 요청을 하나도 거절하지 않습니다.

운영 프록시에 처음 넣을 때는 `filter_enforced`를 0으로 두고 한 대에만 적용합니다. 그러면 거절하지 않고 `price_limit.http_local_rate_limit.rate_limited` 통계만 늘어납니다. 이 값으로 거절될 요청 수를 확인한 뒤 100으로 올립니다. 문제가 생기면 0으로 되돌립니다.

토큰을 채우는 속도는 [토큰 수를 시간(초)으로 나눠서](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/extensions/filters/common/local_ratelimit/local_ratelimit_impl.cc#L81-L87) 구합니다. 위 설정에서는 `100개 ÷ 1초 = 초당 100개`입니다. Envoy [1.31.0부터](https://www.envoyproxy.io/docs/envoy/v1.40.2/version_history/v1.31/v1.31.0) 로컬 필터는 버킷을 확인할 때마다 [직전 확인 때부터 지난 시간에 비례해](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/common/common/token_bucket_impl.h#L56-L81) 토큰을 채웁니다. 타이머로 `fill_interval`마다 토큰을 채우던 방식은 [1.34.0에서](https://www.envoyproxy.io/docs/envoy/v1.40.2/version_history/v1.34/v1.34.0) 없어졌습니다.

처음에 A가 요청 100건을 한꺼번에 받아 토큰을 모두 썼습니다. 다음 요청이 0.5초 뒤에 도착하면 토큰이 `100 × 0.5 = 50`개 생깁니다. 이때 50건이 더 통과하면 첫 1초 안에 벌써 150건입니다. 초당 100개는 토큰이 다시 차는 속도입니다. 1초 동안 통과한 요청 수에는 처음에 쌓여 있던 토큰으로 받은 몫도 들어갑니다.

이번에는 A, B, C에 1초 간격으로 100건씩 보냅니다. 매번 다음 100건이 도착할 때쯤 버킷이 다시 가득 찹니다. 세 대를 합쳐 매초 300건씩 계속 통과할 수 있는 이유입니다.

한꺼번에 받을 양을 줄이려면 버킷 크기를 봅니다. 가령 `max_tokens`만 20으로 줄이면 빈 버킷이 `20 ÷ 100 = 0.2`초 만에 찹니다. 아무리 오래 기다렸다가 보내도 한순간에 통과할 수 있는 양은 한 대에 20건입니다.

## 한 대에 연결이 두 개라면

버킷 크기가 100인 앞 그림으로 돌아가 봅니다. 같은 사용자가 A에 연결을 두 개 맺고 각각 100건씩 동시에 보냅니다. `local_rate_limit_per_downstream_connection`의 기본값은 `false`입니다. 이때 두 연결은 A의 버킷 하나를 같이 씁니다.

Envoy [1.19.0부터](https://www.envoyproxy.io/docs/envoy/v1.40.2/version_history/v1.19/v1.19.0) 이 값을 `true`로 두면 클라이언트가 Envoy에 맺은 연결마다 버킷이 생깁니다. 두 버킷이 가득 찼다면 A에서만 `100 + 100 = 200`건이 통과합니다. 한 사람이 연결을 두 개 쓰면 한도도 두 몫입니다.

## 사용자 한 명의 요청을 세 대가 함께 세려면

이번에는 세 프록시가 가격 조회 요청을 받을 때마다 같은 외부 서비스에 허용 여부를 묻습니다. Envoy가 지원하는 전역 제한 방식 중 하나입니다.

세 대 모두 [판정 요청](https://www.envoyproxy.io/docs/envoy/v1.40.2/api-v3/service/ratelimit/v3/rls.proto)에 가격 조회라는 작업 이름과 인증으로 확인한 사용자 ID를 담습니다. 요청 수를 세는 방법은 서비스가 정합니다. 여기서는 직접 만든 서비스가 **사용자 ID마다 버킷 하나**를 두고 토큰을 초당 100개씩 최대 100개까지 채운다고 가정합니다.

널리 쓰는 참고 구현 [envoyproxy/ratelimit](https://github.com/envoyproxy/ratelimit)는 토큰 버킷이 아닙니다. 초, 분, 시, 일 같은 단위 시간이 [시작될 때마다](https://github.com/envoyproxy/ratelimit/blob/f69b44cd18133df11624d453f0020ee1f4b5a3e3/src/limiter/cache_key.go#L109-L110) 새로 개수를 셉니다. 이 서비스를 쓰면 아래의 10밀리초 계산 대신 300건이 같은 1초 단위 안에 들어왔는지가 결과를 정합니다.

```seq
title: 같은 사용자의 토큰이 하나 남았을 때
actors: [프록시 A, 프록시 B, 전역 제한 서비스]
msgs:
  - { from: 프록시 A, to: 전역 제한 서비스, t: 가격 조회, d: 사용자 app }
  - { note: 마지막 토큰 사용, at: 전역 제한 서비스, tone: blue }
  - { from: 전역 제한 서비스, to: 프록시 A, t: 허용, tone: green }
  - { from: 프록시 B, to: 전역 제한 서비스, t: 가격 조회, d: 사용자 app }
  - { from: 전역 제한 서비스, to: 프록시 B, t: 한도 초과, tone: red }
foot: 다음 토큰이 하나 채워지기 전에 서비스가 두 요청을 차례로 판정한 경우입니다.
```

앞에서처럼 한 사람이 보낸 300건이 동시에 도착하고 버킷은 가득 차 있다고 해 봅니다. 이번에는 세 대에 도착한 건수를 먼저 더한 뒤 100과 비교합니다.

같은 PC의 Bash에서 `python3`부터 마지막 `PY`까지 실행합니다.

```console
$ python3 - <<'PY'
for arrivals in [(300, 0, 0), (200, 50, 50), (100, 100, 100)]:
    passed = min(sum(arrivals), 100)
    print(passed, sum(arrivals) - passed)
PY
100 200
100 200
100 200
```

마지막 줄이 `300 0`에서 `100 200`으로 바뀌었습니다. 한 사람의 요청을 세 대에 고르게 나눠도 이제 100건만 통과합니다.

시험 환경에서는 다른 요청이 섞이지 않는 시간에 한 계정으로 조회합니다. 세 대의 [전역 제한 필터 통계](https://www.envoyproxy.io/docs/envoy/v1.40.2/configuration/http/http_filters/rate_limit_filter#statistics)에서 시험 전후의 차이를 항목별로 더합니다. `ok`는 서비스가 허용한 건수이고 `over_limit`은 한도 초과로 판정한 건수입니다.

초당 100개면 토큰 하나가 차는 데 `1초 ÷ 100 = 10`밀리초가 걸립니다. 버킷이 가득 찬 상태에서 첫 판정부터 마지막 판정까지 10밀리초가 채 안 걸렸다고 해 봅니다. 서비스가 300건에 모두 답했다면 `ok`는 100건, `over_limit`은 200건 늘어납니다. 판정에 더 오래 걸렸다면 그동안 채운 토큰으로 몇 건이 더 통과할 수 있습니다.
