---
title: "서버 다섯 대를 거친 주문 한 건이 왜 트레이스 두 개로 보일까"
description: "주문 서버가 보낸 traceparent와 결제 서버가 받은 값을 대조해 어디서 추적이 끊겼는지 찾습니다."
category: observability
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "결제 서버가 새 trace-id로 추적을 시작하면 주문 한 건이 트레이스 두 개로 보입니다."
  - "같은 트레이스에서 호출마다 스팬을 만들면 trace-id는 유지하고 parent-id는 새 호출 스팬의 ID로 바꿉니다."
  - "게이트웨이가 의도적으로 추적을 다시 시작하는지 확인한 뒤 같은 호출에서 주고받은 traceparent 헤더를 대조합니다."
tags: [traceparent, W3C Trace Context, OpenTelemetry, 분산 추적, Kafka]
needs: [logs-metrics-traces]
next: [tail-sampling]
sources:
  - { t: "W3C 권고안, Trace Context", u: "https://www.w3.org/TR/trace-context/" }
  - { t: "OpenTelemetry Python, 요청 헤더에 컨텍스트를 넣고 꺼내는 예제", u: "https://opentelemetry.io/docs/languages/python/propagation/" }
  - { t: "OpenTelemetry Python, 스팬 ID와 부모 ID를 대조하는 예제", u: "https://opentelemetry.io/docs/languages/python/getting-started/" }
  - { t: "OpenTelemetry 데모, 주문 서버가 Kafka 헤더에 추적 정보를 넣는 코드", u: "https://opentelemetry.io/docs/demo/services/checkout/" }
  - { t: "OpenTelemetry, 메시지를 보낸 스팬과 처리한 스팬의 관계", u: "https://opentelemetry.io/docs/specs/semconv/messaging/messaging-spans/" }
---

주문 버튼을 한 번 눌렀습니다. 웹 서버에서 시작한 요청이 주문, 결제, 카드 승인 서버를 거쳐 한도 조회 서버까지 갔습니다. 그런데 요청의 경로를 기록한 트레이스를 열어 보니 웹과 주문 서버까지만 보입니다. 나머지 세 대의 기록은 결제 서버에서 시작한 다른 트레이스에 있습니다.

## 주문 서버는 결제 서버에 뭘 보낼까

주문 서버는 결제 서버에 HTTP 요청을 보낼 때 `traceparent` 헤더를 붙입니다. 여기에 [로그에서 요청 한 건을 찾을 때 쓴 `trace_id`](/posts/logs-metrics-traces/)가 들어갑니다. 그런데 헤더를 보면 ID가 하나 더 있습니다.

내 PC의 Bash에서 하이픈을 줄바꿈으로 바꿉니다. 아래는 W3C 권고안의 예시를 `tr` 매뉴얼에 따라 네 줄로 나눈 결과입니다.

```console
$ v=00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01
$ printf '%s\n' "$v" | tr '-' '\n'
00
0af7651916cd43dd8448eb211c80319c
b7ad6b7169203331
01
```

버전 `00`에서는 네 칸을 이렇게 읽습니다. 모두 16진수이고 영문자는 소문자로 씁니다.

| 순서 | 이름 | 길이 | 뜻 |
| --- | --- | --- | --- |
| 첫째 | `version` | 2자리 | 헤더 형식의 버전입니다. 여기서는 `00`입니다. |
| 둘째 | `trace-id` | 32자리 | 같은 트레이스에 속한 스팬들이 공유하는 ID입니다. |
| 셋째 | `parent-id` | 16자리 | 요청을 보낸 쪽의 스팬 ID입니다. |
| 넷째 | `trace-flags` | 2자리 | 여기서는 `01`이라 샘플링 표시가 켜져 있습니다. |

마지막 칸을 2진수로 썼을 때 맨 오른쪽 비트가 1이면 샘플링 표시가 켜져 있습니다. 받는 쪽은 이 표시를 참고해 기록을 남길지 정합니다. `01`을 보냈다고 해서 검색 화면에 꼭 뜨는 건 아닙니다.

## 보낸 쪽의 ID를 왜 부모라고 부를까

결제 서버가 주문 서버의 호출 스팬을 부모로 삼기 때문입니다. 셋째 줄의 `b7ad6b7169203331`이 그 호출 스팬의 ID입니다. 결제 서버는 요청을 처리할 새 스팬에 같은 `trace-id`를 씁니다. 자기 스팬 ID는 새로 만들고, 부모 ID에는 헤더의 셋째 칸을 옮겨 적습니다.

이번에는 결제 서버가 카드 승인을 요청합니다. 결제 서버가 요청을 받는 일과 보내는 일을 각각 기록하면 스팬이 두 개 생깁니다. 둘 중 어느 ID를 다음 헤더에 넣을까요?

```tree
title: 요청 처리와 다음 서버 호출을 따로 기록한 경우
root:
  t: 주문 → 결제 호출
  d: 자신 b7ad… / 부모 5c2b…
  tone: blue
  children:
    - t: 결제 요청 처리
      d: 자신 b9c7… / 부모 b7ad…
      children:
        - t: 결제 → 승인 호출
          d: 자신 00f0… / 부모 b9c7…
          tone: green
          children:
            - t: 승인 요청 처리
              d: 자신 6233… / 부모 00f0…
foot: W3C와 OpenTelemetry 예시의 ID를 앞 네 자리만 따서 배치했습니다. 맨 위 스팬의 부모는 그림 밖에 있습니다.
```

**카드 승인 서버를 호출하는 스팬의 ID**를 넣습니다. 이 예에서 둘째 칸은 여전히 `0af7`로 시작합니다. 셋째 칸만 `00f067aa0ba902b7`로 바뀝니다.

결제 서버가 받은 헤더를 그대로 복사해도 트레이스는 하나로 보입니다. 하지만 승인 요청을 처리하는 스팬의 부모 ID가 `00f0` 대신 `b7ad`로 시작합니다. 결제 요청 처리와 승인 요청 처리가 같은 부모 아래 나란히 놓입니다.

## 두 조각으로 갈라진 곳을 찾습니다

처음 장면에서는 결제 서버부터 `trace-id`가 달라졌습니다. 위 그림에는 없지만 결제 서버 앞에 외부 요청도 받는 게이트웨이를 두는 구성이 있습니다. 그런 구성이라면 게이트웨이 설정부터 확인합니다. 게이트웨이가 외부에서 받은 ID를 신뢰하지 않으면 내부에서 새 트레이스를 시작할 수 있습니다. 이때는 게이트웨이가 새로 만든 ID부터 따라갑니다.

주문 서버와 결제 서버 사이에서 추적을 이어 가야 한다면 같은 호출의 양쪽 로그를 대조합니다. 시험 환경에서 한 번에 한 건씩 주문을 보냅니다. 주문 서버에서는 HTTP 클라이언트가 헤더를 채운 직후에 `traceparent`를 기록합니다. 결제 서버에서는 요청을 받아 추적 정보를 읽기 직전에 같은 헤더를 기록합니다.

두 서버 사이에 nginx 프록시가 있다면 접근 로그에도 이 헤더를 남깁니다. [nginx 문서](https://nginx.org/en/docs/http/ngx_http_core_module.html#var_http_)에 따르면 요청 헤더는 `$http_` 뒤에 소문자 헤더 이름을 붙인 변수로 읽습니다. 프록시 설정의 `http` 블록에 다음 두 줄을 넣습니다. 같은 단계에 [`access_log`를 여러 개 둘 수 있으므로](https://nginx.org/en/docs/http/ngx_http_log_module.html#access_log) 기존 접근 로그는 그대로 두고 새 파일에 따로 남깁니다.

```nginx
log_format trace '$remote_addr "$request" $status tp="$http_traceparent"';
access_log /var/log/nginx/traceparent.log trace;
```

해당 `server` 블록에 `access_log`가 따로 있으면 `http` 블록의 값을 물려받지 않으니 둘째 줄은 그 블록에 넣습니다. 설정 파일을 복사해 둔 뒤 `nginx -t`로 검사하고, 프록시 한 대에서 먼저 `nginx -s reload`로 다시 읽힙니다. `traceparent.log`의 시험 주문 줄에 `tp=`가 찍히는지 봅니다. 되돌릴 때는 복사본을 되살리고 같은 순서로 다시 읽힌 뒤 `traceparent.log`를 지웁니다.

앞에서 쓴 `v`는 헤더를 읽는 연습에만 씁니다. 같은 ID를 다시 보내면 서로 다른 주문이 한 트레이스에 섞일 수 있습니다. 시험 주문마다 새 `trace-id`로 시작합니다.

## 헤더가 빠지면 두 로그는 어떻게 달라질까

두 서버 사이에서 요청을 중계하는 프록시가 허용 목록에 있는 헤더만 넘긴다고 해 봅니다. OpenTelemetry의 Python 예제를 줄여 이 과정을 메모리 안에서 재현합니다. 실제 주문은 보내지 않습니다.

Python 3.10 이상과 `venv`가 필요합니다. 내 리눅스 PC의 Bash에서 새 가상 환경을 만들고 OpenTelemetry를 설치합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
python3 -m venv env &&
env/bin/python -m pip install opentelemetry-sdk
```

`inject`는 추적 정보를 헤더에 넣고 `extract`는 받은 헤더에서 꺼냅니다. `check`를 부를 때마다 주문 스팬이 새 트레이스를 시작합니다. 내 PC의 같은 셸에서 허용 목록을 비웠을 때와 `traceparent`를 넣었을 때를 차례로 확인합니다.

```bash
env/bin/python - <<'PY'
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.trace import format_trace_id
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

tracer = TracerProvider().get_tracer("orders")
prop = TraceContextTextMapPropagator()

def ids(headers):
    value = headers.get("traceparent")
    return " ".join(value.split("-")[1:3]) if value else "없음"

def check(allowed):
    sent = {}
    with tracer.start_as_current_span("order"):
        prop.inject(sent)
        print("주문 송신", ids(sent))

    received = {k: v for k, v in sent.items() if k in allowed}
    print("결제 수신", ids(received))
    ctx = prop.extract(received)
    with tracer.start_as_current_span("payment", context=ctx) as span:
        print("결제 처리", format_trace_id(span.get_span_context().trace_id))

check(set())
print()
check({"traceparent"})
PY
```

송신과 수신 줄에는 `trace-id`와 `parent-id`가 차례로 나옵니다. 결제 처리 줄에는 결제 스팬의 `trace-id`만 나옵니다. 실행할 때마다 ID는 달라집니다. 아래는 W3C와 OpenTelemetry 문서의 ID를 넣어 만든 출력 예시입니다.

```text
주문 송신 0af7651916cd43dd8448eb211c80319c b7ad6b7169203331
결제 수신 없음
결제 처리 db1fc322141e64eb84f5bd8a8b1c6d1f

주문 송신 4bf92f3577b34da6a3ce929d0e0e4736 00f067aa0ba902b7
결제 수신 4bf92f3577b34da6a3ce929d0e0e4736 00f067aa0ba902b7
결제 처리 4bf92f3577b34da6a3ce929d0e0e4736
```

첫 요청의 결제 수신 줄에는 **없음**이 찍혔습니다. 헤더를 받지 못한 결제 서버가 새 트레이스를 시작했습니다. 주문과 결제의 `trace-id`는 앞 네 자리부터 `0af7`과 `db1f`로 다릅니다.

두 번째 요청에서는 프록시의 허용 목록에 `traceparent`를 넣었습니다. 송신과 수신 줄의 두 ID가 각각 일치합니다. `4bf9`로 시작하는 32자리가 결제 처리 줄에도 그대로 남습니다.

시험 환경에서도 보낼 때만 헤더가 있다면 프록시의 허용 목록을 봅니다. 보낼 때부터 없다면 주문 서버가 결제 요청에 헤더를 넣는지 확인합니다.

헤더가 도착했는데도 트레이스가 갈라지면 형식부터 확인합니다. 두 ID 중 하나라도 전부 0이면 받는 쪽은 헤더를 무시합니다. 형식이 맞다면 결제 서버가 헤더에서 꺼낸 추적 정보를 첫 스팬에 넘기는지 봅니다.

주문 서버가 받은 `trace-id`와 보낸 값이 다르면 결제 호출을 다른 스레드에 맡겼는지 봅니다. OpenTelemetry는 현재 스팬을 비롯한 추적 정보를 컨텍스트에 담습니다. 작업을 받은 스레드가 이 컨텍스트를 복원하기 전에 호출 스팬을 만들면 새 트레이스가 생길 수 있습니다.

## Kafka를 거치면 어디를 볼까

주문 서버가 결제 요청을 Kafka에 메시지로 남기고 결제 서버가 나중에 꺼내 간다고 해 봅니다. 위와 같은 형식으로 추적 정보를 넘긴다면 메시지 헤더의 `traceparent`를 대조합니다.

OpenTelemetry 메시징 규약에서는 **메시지 한 건도 링크로 연결하는 게 기본**입니다. 링크에는 메시지를 만들 때의 트레이스 ID와 스팬 ID가 들어갑니다. 여러 건을 함께 처리하면 처리 스팬에 메시지마다 링크를 하나씩 남깁니다.

한 건만 처리할 때는 추적 도구에 따라 메시지를 만들 때의 스팬을 부모로 삼기도 합니다. 링크로 연결하면 주문과 결제가 서로 다른 트레이스에 있을 수 있습니다. 이때는 결제 처리 스팬의 링크에서 주문 서버가 메시지에 넣은 두 ID를 찾아봅니다.
