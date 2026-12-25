---
title: "JSON 로그에서 한 요청의 기록과 실패한 요청만 골라내는 법"
description: "grep에 다른 요청의 줄이 섞이는 이유를 보고, JSON Lines로 남긴 주문 로그에서 한 요청의 기록과 실패한 요청을 파이썬과 jq로 고릅니다."
category: observability
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "요청마다 다른 번호(`request_id`)를 붙이고 한 줄에 JSON 객체 하나씩 기록하면, 항목 순서가 바뀌어도 필드 이름으로 한 요청의 기록을 모두 고를 수 있습니다."
  - "`grep r7`은 `r70`이 든 줄도 찾고 `ERROR`만 찾으면 같은 요청의 `INFO` 줄을 놓치므로, 필드 값이 정확히 같은지 비교합니다."
  - "jq에서 없는 필드는 `null`로 읽혀 `!=` 비교를 통과하므로, 실패한 요청은 `select(.severity == \"ERROR\")`처럼 원하는 값과 같은지 비교해 고릅니다."
tags: [구조화된 로그, JSON Lines, request_id, jq, 파이썬, 로그 검색]
needs: [logs-metrics-traces, shell-words, pipes-redirect]
next: [trace-context, promql-match]
sources:
  - { t: "OpenTelemetry, Logs Data Model", u: "https://opentelemetry.io/docs/specs/otel/logs/data-model/" }
  - { t: "OWASP, Logging Cheat Sheet", u: "https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html" }
  - { t: "JSON Lines 파일 형식", u: "https://jsonlines.org/" }
  - { t: "jq 1.8 매뉴얼, Invoking jq, Basic filters, select와 비교 연산자", u: "https://jqlang.org/manual/v1.8/" }
  - { t: "jq 1.8.2 소스, 입력을 하나씩 읽을 때와 배열에 모을 때", u: "https://github.com/jqlang/jq/blob/jq-1.8.2/src/util.c#L423-L445" }
---

오후 두 시에 주문이 수백 건 몰렸습니다. 주문 서버 로그에 ‘결제 응답 시간 초과’가 찍혔고, 바로 다음 줄에는 ‘주문 완료’라고 적혀 있습니다. 결제 응답이 뒤늦게 도착해 주문이 끝난 걸까요? 수만 줄 가운데 실패한 요청만 따로 뽑아 보고 싶기도 합니다.

## 오류 바로 다음 줄은 다른 요청일 수 있습니다

주문 요청 두 건의 기록만 섞어 봅니다. 주문 서버는 두 요청에 각각 `r7`과 `r70`이라는 번호를 붙였습니다.

파이썬 3이 설치된 리눅스 PC에서 Bash를 엽니다. 빈 작업 폴더를 만들고 그 안에 예시 로그를 저장합니다. 폴더를 만들지 못하면 뒤의 명령은 실행되지 않습니다.

```bash
work=$(mktemp -d /tmp/json-logs.XXXXXXXX) && cd "$work" &&
cat > demo.txt <<'EOF'
14:00:00 INFO order r7 주문 접수
14:00:00 INFO order r70 주문 접수
14:00:00 ERROR order r7 결제 응답 시간 초과
14:00:00 INFO order r70 주문 완료
14:00:00 INFO order r7 주문 보류
EOF
```

같은 작업 폴더에서 `grep -C 1`로 `ERROR`가 든 줄과 그 앞뒤 한 줄을 봅니다.

```console
$ grep -C 1 ERROR demo.txt
14:00:00 INFO order r70 주문 접수
14:00:00 ERROR order r7 결제 응답 시간 초과
14:00:00 INFO order r70 주문 완료
```

시각은 세 줄 모두 같습니다. 그런데 네 번째 칸을 보면 **오류가 난 요청은 `r7`이고, 완료된 요청은 `r70`입니다.**

[grep](https://man7.org/linux/man-pages/man1/grep.1.html)은 패턴이 줄 어디에든 있으면 그 줄을 고릅니다. 그래서 `grep r7`은 `r70`이 든 줄까지 다섯 줄을 모두 보여 줍니다. 네 번째 칸만 비교하는 코드를 써도 서버 이름 칸이 추가되면 위치가 밀립니다.

```compare
title: 공백으로 나눈 앞 네 칸
panels:
  - t: 원래 로그
    list:
      - "첫째 14:00:00"
      - "둘째 ERROR"
      - "셋째 order"
      - "넷째 r7"
    tone: green
    note: 네 번째 칸에서 r7을 찾습니다.
  - t: 서버 이름을 추가한 뒤
    list:
      - "첫째 14:00:00"
      - "둘째 web-01"
      - "셋째 ERROR"
      - "넷째 order"
    tone: orange
    note: 요청 번호는 다섯째로 밀렸습니다.
```

두 형식이 한 파일에 섞이면 다섯 번째 칸을 읽도록 고쳐도 예전 기록이 빠집니다. 그래서 로그를 쓸 때부터 값에 이름을 붙입니다.

## 값에 이름을 붙여 한 줄에 하나씩 남깁니다

JSON에서는 `{"request_id": "r7"}`처럼 이름과 값을 짝지어 중괄호로 묶으면 객체 하나가 됩니다. 이름이 붙은 항목을 필드라고 합니다. UTF-8 파일에 한 줄마다 JSON 값 하나를 적는 형식이 JSON Lines입니다.

[OpenTelemetry의 로그 데이터 모델](https://opentelemetry.io/docs/specs/otel/logs/data-model/)은 사건이 일어난 시각과 심각도, 기록을 남긴 주체를 구분합니다. 요청 번호나 오류 종류도 덧붙일 수 있습니다. 이를 참고해 주문 서비스의 필드를 정했습니다.

| 필드 | 뜻 | 오류가 난 줄의 값 |
| --- | --- | --- |
| `timestamp` | 발생 시각 | `2026-12-24T14:00:00+09:00` |
| `service` | 로그를 쓴 서비스 | `order` |
| `severity` | 심각도 | `ERROR` |
| `request_id` | 요청 번호 | `r7` |
| `error_type` | 오류 종류 | `TimeoutError` |
| `message` | 사람이 읽을 설명 | 결제 응답 시간 초과 |

오류 종류를 따로 적으면 설명을 ‘결제 서버 응답 지연’으로 바꿔도 `TimeoutError`로 찾을 수 있습니다.

[OWASP의 로그 작성 지침](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)은 한 요청에서 일어난 일을 같은 번호로 연결하라고 권합니다. `request_id`는 주문 번호와 다릅니다. 같은 주문이라도 고객이 다시 요청하면 새 요청 번호를 붙입니다. 여러 서버에 걸친 기록은 [서버끼리 주고받은 추적 번호](/posts/trace-context/)로 찾습니다.

## 예외 설명이 두 줄이어도 로그는 한 줄입니다

프로그램이 실행 중에 만난 오류를 예외라고 합니다. 예외 설명을 두 줄로 쓰면 한 줄씩 로그를 모으는 프로그램은 둘째 줄을 새 기록으로 봅니다. 그래서 두 줄을 같은 객체의 `detail` 필드에 넣습니다.

[파이썬의 `json.dumps()`](https://docs.python.org/3/library/json.html)는 필드를 JSON 문자열로 바꾸고, `ensure_ascii=False`를 주면 한글을 그대로 씁니다. 같은 작업 폴더에서 앞의 로그 다섯 줄을 JSON Lines로 다시 기록합니다.

```bash
cat > emit.py <<'PY'
import json

def log(rid, message, error=None):
    row = {
        "timestamp": "2026-12-24T14:00:00+09:00",
        "server": "web-01",
        "service": "order",
        "severity": "ERROR" if error else "INFO",
        "request_id": rid,
        "message": message,
    }
    if error:
        row["error_type"] = error
        row["detail"] = "결제 승인 요청\n응답 시간 초과"
    print(json.dumps(row, ensure_ascii=False))

log("r7", "주문 접수")
log("r70", "주문 접수")
log("r7", "결제 응답 시간 초과", "TimeoutError")
log("r70", "주문 완료")
log("r7", "주문 보류")
PY
python3 emit.py > demo.jsonl
```

같은 폴더에서 줄 수를 세고 설명 부분만 꺼냅니다.

```console
$ wc -l < demo.jsonl
5
$ grep -o '"detail": "[^"]*"' demo.jsonl
"detail": "결제 승인 요청\n응답 시간 초과"
```

[RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html#section-7)에 따라 JSON 문자열 안의 줄바꿈은 역슬래시와 `n` 두 글자로 적힙니다. 그래서 오류까지 합쳐 다섯 줄입니다. `json.loads()`로 읽으면 `\n`은 다시 줄바꿈이 됩니다.

> [!WARNING]
> JSON으로 바꿔도 민감한 값은 그대로 남습니다. 요청 본문이나 예외 메시지에 비밀번호나 카드 번호가 들어갈 수 있습니다. 원문을 통째로 넘기지 말고 위 코드처럼 오류 종류와 미리 정한 설명만 골라 기록합니다.

## 요청 번호가 같은 줄을 모두 봅니다

이제 요청 번호가 몇 번째 칸인지 셀 필요가 없습니다. 같은 작업 폴더에 `request_id`를 비교하는 코드를 저장합니다. 찾을 번호는 `sys.argv[1]`로 받습니다.

```bash
cat > pick.py <<'PY'
import json
import sys

for line in sys.stdin:
    row = json.loads(line)
    if row["request_id"] == sys.argv[1]:
        print(row["request_id"], row["severity"], row["message"])
PY
```

같은 폴더에서 오류가 난 요청과 바로 다음 줄의 요청을 차례로 찾습니다.

```console
$ python3 pick.py r7 < demo.jsonl
r7 INFO 주문 접수
r7 ERROR 결제 응답 시간 초과
r7 INFO 주문 보류
$ python3 pick.py r70 < demo.jsonl
r70 INFO 주문 접수
r70 INFO 주문 완료
```

‘주문 완료’는 `r70`에만 나옵니다. `r7`의 마지막 기록은 ‘주문 보류’인데, `INFO`로 남겼기 때문에 `ERROR`만 찾았다면 놓쳤을 줄입니다. 결제 서버에서 실제로 승인이 났는지는 이 로그만으로 알 수 없습니다.

## 실패한 요청은 jq로 같은지 비교해 뽑습니다

수만 줄에서 실패한 요청만 뽑을 때는 `jq`가 편합니다. `jq`에 주는 식을 필터라고 하고, `.error_type`은 지금 읽는 객체의 `error_type` 필드를 꺼냅니다. [jq 1.8.2](https://github.com/jqlang/jq/releases/tag/jq-1.8.2)가 설치돼 있으면 같은 폴더에서 실행합니다. [jq 매뉴얼의 기본 필터](https://jqlang.org/manual/v1.8/#basic-filters) 설명에 맞춰 쓴 출력 예시입니다.

```console
$ jq '.error_type' demo.jsonl
null
null
"TimeoutError"
null
null
```

`null`은 값이 없다는 뜻입니다. `emit.py`가 오류가 난 줄에만 `error_type`을 넣었기 때문입니다. 원래 기록에 `"error_type": null`이 적혀 있어도 출력은 같습니다.

`select(조건)`은 조건이 참이면 입력을 그대로 내보내고, 거짓이면 아무것도 내보내지 않습니다. `-r`은 문자열 결과를 큰따옴표 없이 출력합니다. 시간 초과가 아닌 오류를 찾으려고 `!=`를 써 봅니다. [jq 매뉴얼의 select 예제](https://github.com/jqlang/jq/blob/jq-1.8.2/docs/content/manual/v1.8/manual.yml#L1194-L1210)를 참고해 쓴 출력 예시입니다.

```console
$ jq -r 'select(.error_type != "TimeoutError") | .request_id' demo.jsonl
r7
r70
r70
r7
$ jq -r 'select(.severity == "ERROR") | .request_id' demo.jsonl
r7
```

첫 명령에는 오류가 없는 네 줄이 남습니다. 거기서 읽은 `null`도 `"TimeoutError"`와 다르기 때문입니다. 실패한 요청은 두 번째 명령처럼 원하는 값과 같은지 비교해 고릅니다.

작은따옴표 안의 `|`는 [셸의 파이프](/posts/pipes-redirect/)가 아니라 `jq`가 읽습니다. 왼쪽 필터가 내놓은 값을 오른쪽에 하나씩 넘깁니다. `select`가 넘기는 값은 객체 전체라서 `severity`로 고른 뒤에도 `request_id`를 읽을 수 있습니다.

## 로그가 배열 하나라면 .[]를 붙입니다

`jq`는 공백이나 줄바꿈으로 구분한 JSON 값을 하나씩 읽습니다. 그래서 JSON Lines에는 위 필터를 그대로 씁니다. 객체 여러 개를 대괄호로 감싼 배열은 파일 전체가 값 하나입니다. 이때는 `.[] | .request_id`처럼 `.[]`로 객체를 하나씩 꺼낸 뒤 필드를 읽습니다.

객체 하나에 `.[]`를 쓰면 필드 값이 하나씩 따로 나와서 어느 필드의 값인지 알 수 없습니다.

`-s`는 입력을 배열 하나로 모읍니다. 같은 폴더에서 모은 뒤 `.[]`로 다시 꺼내도 결과는 같습니다. [매뉴얼의 입력과 출력 옵션](https://jqlang.org/manual/v1.8/#invoking-jq)을 따른 예시입니다.

```console
$ jq -s -r '.[] | select(.severity == "ERROR") | .request_id' demo.jsonl
r7
```

> [!WARNING]
> `jq -s`는 입력을 끝까지 읽어 모은 뒤 필터를 실행합니다. 로그가 수만 줄이면 그만큼을 한꺼번에 담을 메모리가 필요합니다. 입력이 처음부터 큰 배열 하나여도 배열을 다 읽은 뒤에야 `.[]`가 실행됩니다. `severity` 비교에는 다른 줄이 필요 없으니, 한 줄에 기록 하나씩 든 파일에서는 `-s`와 `.[]`를 둘 다 뺍니다.
