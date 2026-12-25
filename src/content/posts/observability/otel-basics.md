---
title: "OpenTelemetry의 SDK와 수집기는 각각 무엇을 할까"
description: "span을 만드는 API, 모아서 보내는 SDK, 받아서 저장소로 넘기는 Collector를 작은 Python 예제로 나눠 봅니다."
category: observability
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "앱 코드는 API로 span을 만들고, SDK는 그 span을 모아 OTLP 형식으로 내보냅니다. SDK를 설정하지 않으면 API 호출은 아무것도 남기지 않습니다."
  - "Collector는 receiver로 받고 processor로 고친 뒤 exporter로 저장소에 보냅니다. 앱이 Collector로만 보내면 저장소를 바꿀 때 앱 대신 Collector 설정을 고칩니다."
  - "명세 v1.64.0에서 트레이스는 API와 SDK가 Stable, 지표 SDK는 Mixed입니다. 언어별 SDK 상태는 따로 확인합니다(Python 로그는 2026-12-25 기준 Development)."
tags: [OpenTelemetry, OTLP, Collector, SDK, 자동 계측]
needs: [logs-metrics-traces]
next: [trace-context, collector-queue]
sources:
  - { t: "OpenTelemetry, 구성 요소(API, SDK, Collector)", u: "https://opentelemetry.io/docs/concepts/components/" }
  - { t: "OpenTelemetry 명세 v1.64.0, SDK가 없을 때 API의 동작", u: "https://github.com/open-telemetry/opentelemetry-specification/blob/v1.64.0/specification/library-guidelines.md" }
  - { t: "OpenTelemetry, Python 자동 계측", u: "https://opentelemetry.io/docs/zero-code/python/" }
  - { t: "OpenTelemetry, Collector 게이트웨이 배치와 장단점", u: "https://opentelemetry.io/docs/collector/deploy/gateway/" }
  - { t: "OpenTelemetry, 구성 요소별 상태", u: "https://opentelemetry.io/status/" }
---

주문 서비스에 OpenTelemetry를 붙이기로 했습니다. 설치 안내를 열자 API, SDK, 자동 계측, Collector, OTLP가 한꺼번에 나옵니다. 앱 코드에 무엇을 넣고, 무엇을 앱 밖에 두는지부터 나눠 봅니다.

## 앱 코드에는 API만 들어갑니다

OpenTelemetry API는 span과 지표를 만드는 함수 모음입니다. span은 요청 한 건 안에서 [시작과 끝이 있는 작업 한 구간](/posts/logs-metrics-traces/)을 기록한 것입니다.

내 리눅스 PC에 Docker와 Python 3.10 이상, `venv` 모듈이 있어야 합니다. 새 Bash에서 빈 작업 폴더를 만들고 이후 명령도 모두 이 셸에서 실행합니다. 패키지는 2026-12-25의 최신판으로 고정합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
python3 -m venv env &&
env/bin/pip install opentelemetry-distro==0.67b2 \
  opentelemetry-sdk==1.46.2 opentelemetry-exporter-otlp==1.46.2 &&
cat > app.py <<'EOF'
from opentelemetry import trace

tracer = trace.get_tracer("orders")
with tracer.start_as_current_span("charge"):
    pass
print("주문 처리 끝")
EOF
```

`app.py`는 `opentelemetry` API만 불러 결제 작업 하나를 `charge`라는 span으로 감쌉니다. 같은 셸에서 그냥 실행합니다. 출력은 코드의 `print`가 찍는 한 줄입니다.

```console
$ env/bin/python app.py
주문 처리 끝
```

span은 어디에도 남지 않았습니다. SDK를 설치만 하고 설정하지 않았기 때문입니다. [명세](https://github.com/open-telemetry/opentelemetry-specification/blob/v1.64.0/specification/library-guidelines.md)는 SDK가 없으면 API 호출이 아무 일도 하지 않게(no-op) 정합니다. Python API는 SDK가 설치돼 있어도 전역 TracerProvider를 정하지 않으면 같은 no-op 트레이서를 씁니다. 그래서 라이브러리가 API를 불러도 SDK를 켜지 않은 앱에는 부담이 거의 없습니다.

## SDK가 span을 모아 OTLP로 보냅니다

SDK는 API의 실제 구현입니다. 만든 span을 메모리에 모았다가 묶음으로 내보냅니다. 내보낼 때 쓰는 규약이 OTLP이고, 기본 포트는 HTTP가 4318번, gRPC가 4317번입니다.

받는 쪽으로 Collector를 띄웁니다. Collector는 앱 밖에서 따로 도는 수집 프로그램입니다. 같은 셸에서 설정을 `collector.yaml`로 저장하고 [Collector v0.167.0](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.167.0) 컨테이너를 띄웁니다. 내 PC의 빈 포트는 Docker가 고릅니다.

```bash
cat > collector.yaml <<'EOF'
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  debug:
    verbosity: basic
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [debug]
EOF
col=$(docker run -d --rm -p 127.0.0.1::4318 -e "CONF=$(cat collector.yaml)" \
  otel/opentelemetry-collector:0.167.0 --config=env:CONF) &&
port=$(docker port "$col" 4318/tcp)
```

`opentelemetry-instrument`가 자동 계측 도구입니다. 앱을 띄우기 전에 SDK를 설정하고, 설치된 계측 라이브러리를 붙입니다. 계측 라이브러리는 웹 프레임워크 같은 라이브러리의 함수를 감싸 코드 수정 없이 span을 만듭니다. Python [distro](https://github.com/open-telemetry/opentelemetry-python-contrib/blob/v0.67b2/opentelemetry-distro/src/opentelemetry/distro/__init__.py)의 기본 전송 방식은 gRPC라서 HTTP를 직접 지정합니다. 이 예제는 트레이스만 보내므로 지표와 로그 내보내기는 끕니다.

같은 셸에서 `app.py`는 그대로 두고 실행 방법만 바꿉니다. 몇 초 뒤 Collector 로그에서 받은 개수를 찾습니다. 아래는 [debug 익스포터 README](https://github.com/open-telemetry/opentelemetry-collector/blob/v0.167.0/exporter/debugexporter/README.md#basic-verbosity)의 한 줄 요약 형식에서 개수만 남긴 예시입니다.

```console
$ OTEL_SERVICE_NAME=orders OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
  OTEL_EXPORTER_OTLP_ENDPOINT="http://$port" \
  OTEL_METRICS_EXPORTER=none OTEL_LOGS_EXPORTER=none \
  env/bin/opentelemetry-instrument env/bin/python app.py
주문 처리 끝
$ docker logs "$col" 2>&1 | grep -o '"resource spans": [0-9]*, "spans": [0-9]*'
"resource spans": 1, "spans": 1
```

`charge` span 하나가 Collector에 도착했습니다. 앱 코드는 한 글자도 바꾸지 않았습니다.

## Collector는 받고, 고치고, 보냅니다

Collector 안에서 데이터를 받는 부분이 receiver, 고치는 부분이 processor, 내보내는 부분이 exporter입니다. 설정에 정의한 부품은 `service.pipelines`에 적어야 동작합니다. processor는 선택이라 위 설정에서는 뺐습니다. 묶음을 언제 보내는지는 [전송 큐 글](/posts/collector-queue/)에서 다룹니다.

```flow
title: span 하나가 저장소에 닿기까지
steps:
  - t: 앱 코드
    d: API로 span을 만듭니다
    next: 호출
  - t: SDK
    d: 모아서 묶음으로 내보냅니다
    tone: blue
    next: OTLP
  - t: Collector
    d: receiver → processor → exporter
    tone: ink
    next: 저장소 형식
  - t: 저장소
    d: 트레이스를 보관하고 검색합니다
    tone: green
```

앱은 Collector의 OTLP 주소만 압니다. 트레이스 저장소를 바꿀 때는 Collector의 `exporters`를 새 저장소용으로 바꿉니다. 모든 앱이 이 Collector로 보낸다면 앱이 수십 개여도 다시 배포할 것은 Collector 설정뿐입니다. 앱이 저장소로 바로 보내면 저장소를 바꿀 때 앱마다 주소를 고쳐야 합니다. 새 저장소가 OTLP를 받지 않으면 익스포터 패키지도 바꿔야 합니다.

## Collector를 어디에 둘까

[앱 옆에 두는 방식](https://opentelemetry.io/docs/collector/deploy/agent/)을 에이전트, 따로 모아 두는 방식을 게이트웨이라고 부릅니다. 공식 문서가 꼽는 장단점은 아래와 같습니다.

```compare
title: 에이전트와 게이트웨이
panels:
  - t: 에이전트
    sub: 같은 호스트나 사이드카, DaemonSet
    tone: blue
    list:
      - 시작하기 쉽습니다
      - 앱과 Collector가 일대일로 짝을 짓습니다
      - 팀과 자원이 늘면 확장하기 어렵습니다
  - t: 게이트웨이
    sub: 클러스터나 지역마다 OTLP 주소 하나
    tone: green
    list:
      - 저장소 인증 정보를 한곳에서 관리합니다
      - 필터링과 샘플링 규칙을 한곳에 둡니다
      - 관리할 것이 늘고 거칠 때마다 지연이 붙습니다
```

에이전트가 받은 데이터를 다시 게이트웨이로 보내는 구성도 씁니다. 트레이스 하나의 span을 모두 모아 고르는 [테일 샘플링](/posts/tail-sampling/)은 그 span들이 한 Collector에 모여야 합니다. 공식 문서는 게이트웨이를 두 층으로 놓는 구성의 예로 이 경우를 듭니다.

## 신호마다 안정 단계가 다릅니다

트레이스, 지표, 로그를 OpenTelemetry에서는 신호라고 부릅니다. 명세는 v1.64.0, OTLP는 v1.12.0 기준입니다. 언어별 칸은 2026-12-25에 [상태 표](https://opentelemetry.io/status/)에서 읽었습니다.

| 신호 | 명세 API | 명세 SDK | OTLP | Python | Java | Go | JavaScript |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 트레이스 | Stable | Stable | Stable | Stable | Stable | Stable | Stable |
| 지표 | Stable | Mixed | Stable | Stable | Stable | Stable | Stable |
| 로그 | Stable | Stable | Stable | Development | Stable | Stable | Development |

Mixed는 문서 안에 Stable과 Development 부분이 섞여 있다는 뜻입니다. 로그 API는 주로 기존 로그 라이브러리를 OpenTelemetry에 잇는 어펜더(appender)를 만들 때 씁니다. 예전 이름은 Bridge API였고, 명세 v1.64.0은 계측 라이브러리나 앱이 직접 불러도 된다고 적습니다.

실습이 끝나면 같은 셸에서 Collector 컨테이너와 작업 폴더를 지웁니다. `--rm`으로 띄웠으므로 멈추면 컨테이너도 사라집니다. 두 명령 모두 성공하면 아무것도 찍지 않습니다.

```bash
docker stop "$col" >/dev/null
cd / && rm -rf "$work"
```
