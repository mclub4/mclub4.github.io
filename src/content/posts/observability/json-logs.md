---
title: "오류 로그 한 줄로 주문 요청의 처리 결과를 찾는 법"
description: "여러 주문의 로그가 뒤섞였을 때 JSON Lines로 남긴 기록에서 요청 번호가 같은 줄만 파이썬으로 찾습니다."
category: observability
level: 1
date: 2026-12-25
checked: 2026-12-24
tldr:
  - "주문 서비스에서 요청마다 다른 번호(`request_id`)를 붙이고 접수부터 처리 결과까지 같은 번호를 기록합니다."
  - "오류 로그에서 이 번호를 읽고, 심각도와 관계없이 번호가 정확히 같은 줄만 고르면 한 요청의 처리 과정이 보입니다."
  - "한 줄에 JSON 객체 하나씩 기록하면 항목 순서가 바뀌어도 `request_id`라는 이름으로 요청 번호를 찾을 수 있습니다."
tags: [구조화된 로그, JSON Lines, request_id, 파이썬, OpenTelemetry]
needs: [logs-metrics-traces]
next: [trace-context, jq-stream]
sources:
  - { t: "OpenTelemetry, Logs Data Model", u: "https://opentelemetry.io/docs/specs/otel/logs/data-model/" }
  - { t: "OWASP, Logging Cheat Sheet", u: "https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html" }
  - { t: "JSON Lines 파일 형식", u: "https://jsonlines.org/" }
  - { t: "파이썬 표준 라이브러리, json", u: "https://docs.python.org/3/library/json.html" }
  - { t: "RFC 8259, JSON 문자열", u: "https://www.rfc-editor.org/rfc/rfc8259.html#section-7" }
---

오후 두 시에 주문이 수백 건 몰렸습니다. 주문 서버 로그에 ‘결제 응답 시간 초과’가 찍혔습니다. 바로 다음 줄에는 ‘주문 완료’라고 적혀 있습니다. 결제 응답이 뒤늦게 도착해 주문이 끝난 걸까요?

## 오류 앞뒤로 한 줄씩 봅니다

주문 요청 두 건의 기록만 섞어 봅니다. 주문 서버는 두 요청을 구별하려고 각각 `r7`과 `r70`이라는 번호를 붙였습니다.

파이썬 3이 설치된 리눅스 PC에서 Bash를 엽니다. 빈 작업 폴더를 만들고 그 안에 예시 로그를 저장합니다.

```bash
work=$(mktemp -d /tmp/json-logs.XXXXXXXX) || exit 1
cd "$work" || exit 1
cat > demo.txt <<'EOF'
14:00:00 INFO order r7 주문 접수
14:00:00 INFO order r70 주문 접수
14:00:00 ERROR order r7 결제 응답 시간 초과
14:00:00 INFO order r70 주문 완료
14:00:00 INFO order r7 주문 보류
EOF
```

`grep`의 `-C 1` 옵션은 찾은 줄의 앞뒤로 한 줄씩 더 보여 줍니다. 방금 만든 작업 폴더에서 오류를 뜻하는 `ERROR`를 찾습니다.

```console
$ grep -C 1 ERROR demo.txt
14:00:00 INFO order r70 주문 접수
14:00:00 ERROR order r7 결제 응답 시간 초과
14:00:00 INFO order r70 주문 완료
```

시각은 세 줄 모두 같습니다. 그런데 네 번째 칸을 보면 **오류가 난 요청은 `r7`이고, 완료된 요청은 `r70`입니다.** 바로 위의 접수 기록도 `r70`입니다.

## 네 번째 칸이 r7인 줄만 고릅니다

`grep r7`으로 찾으면 `r70`에도 `r7`이 들어 있어 다섯 줄이 다 나옵니다. 파이썬의 `split()`으로 한 줄을 공백 단위로 나눕니다. 첫 칸이 0번이라 네 번째 칸은 `[3]`입니다.

파일 이름 뒤에 적은 요청 번호를 `sys.argv[1]`로 읽습니다. 같은 작업 폴더에 검색 코드를 저장합니다.

```bash
cat > plain.py <<'PY'
import sys

for line in sys.stdin:
    if line.split()[3] == sys.argv[1]:
        print(line, end="")
PY
```

같은 폴더에서 `<`로 로그 파일을 파이썬의 표준 입력(`sys.stdin`)에 연결합니다.

```console
$ python3 plain.py r7 < demo.txt
14:00:00 INFO order r7 주문 접수
14:00:00 ERROR order r7 결제 응답 시간 초과
14:00:00 INFO order r7 주문 보류
```

주문 서버는 `r7`의 처리를 보류했습니다. **`ERROR`만 찾으면 이 마지막 줄을 놓칩니다.** 접수와 보류는 둘 다 진행 상황을 알리는 `INFO`로 기록했기 때문입니다.

## 칸이 하나 늘면 검색도 바뀝니다

주문 서버가 여러 대로 늘어 시각 뒤에 서버 이름을 넣기로 했습니다. 이제 네 번째 칸에는 서비스 이름인 `order`가 들어갑니다.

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

두 형식이 한 파일에 섞이면 다섯 번째 칸을 읽도록 고쳐도 예전 기록이 빠집니다. 로그를 쓸 때부터 `"request_id": "r7"`처럼 값에 이름을 붙여 봅니다. 이렇게 이름을 붙인 항목을 필드라고 합니다.

## 어떤 값을 따로 적어 둘까

[OpenTelemetry의 로그 데이터 모델](https://opentelemetry.io/docs/specs/otel/logs/data-model/)은 사건이 일어난 시각과 심각도, 기록을 남긴 주체를 구분합니다. 요청 번호나 오류 종류도 덧붙일 수 있습니다. 이를 참고해 주문 서비스에서 쓸 필드 이름을 정했습니다.

| 필드 | 뜻 | 오류가 난 줄의 값 |
| --- | --- | --- |
| `timestamp` | 발생 시각 | `2026-12-24T14:00:00+09:00` |
| `service` | 로그를 쓴 서비스 | `order` |
| `severity` | 심각도 | `ERROR` |
| `request_id` | 요청 번호 | `r7` |
| `error_type` | 오류 종류 | `TimeoutError` |
| `message` | 사람이 읽을 설명 | 결제 응답 시간 초과 |

오류 종류를 따로 적으면 설명을 ‘결제 서버 응답 지연’으로 바꿔도 `TimeoutError`로 찾을 수 있습니다.

[OWASP의 로그 작성 지침](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)은 한 요청에서 일어난 일을 같은 번호로 연결하라고 권합니다. 여기서 `request_id`는 주문 번호와 쓰임이 다릅니다. 같은 주문이라도 고객이 다시 요청하면 새 요청 번호를 붙입니다. 여러 서버에 걸친 기록을 찾을 때는 [서버끼리 주고받은 추적 번호](/posts/trace-context/)를 씁니다.

## 예외 설명이 두 줄이어도 로그는 한 줄입니다

JSON에서는 `{"request_id": "r7"}`처럼 이름과 값을 짝지어 중괄호로 묶으면 객체 하나가 됩니다. UTF-8로 저장한 파일에 한 줄마다 JSON 값 하나를 적는 형식을 JSON Lines라고 합니다.

프로그램이 실행 중에 만난 오류를 예외라고 합니다. 예외 설명을 두 줄로 쓰면 한 줄씩 로그를 모으는 프로그램은 둘째 줄을 새 기록으로 봅니다. 두 줄을 같은 객체의 `detail` 필드에 넣어 봅니다.

`json.dumps()`는 필드를 묶어 JSON 문자열로 바꿉니다. `ensure_ascii=False`로 한글을 그대로 표시합니다. 같은 작업 폴더에서 앞의 로그 다섯 줄을 JSON Lines로 다시 기록합니다.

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

같은 폴더에서 `wc -l`로 줄 수를 세고 `grep -o`로 설명 부분만 꺼냅니다.

```console
$ wc -l < demo.jsonl
5
$ grep -o '"detail": "[^"]*"' demo.jsonl
"detail": "결제 승인 요청\n응답 시간 초과"
```

파일에는 줄바꿈 자리에 역슬래시와 `n` 두 글자가 들어갔습니다. 그래서 오류까지 합쳐 다섯 줄입니다. 파이썬이 `json.loads()`로 한 줄을 읽으면 설명 안의 `\n`은 다시 줄바꿈이 됩니다.

> [!WARNING]
> JSON으로 바꿔도 민감한 값은 그대로 남습니다. 요청 본문이나 예외 메시지에 비밀번호나 카드 번호가 들어갈 수 있습니다. 원문을 통째로 넘기지 말고 위 코드처럼 오류 종류와 미리 정한 설명만 골라 기록합니다.

## 요청 번호로 처리 결과를 확인합니다

새 로그에는 시각 뒤에 서버 이름(`server`)도 들어 있습니다. 요청 번호가 몇 번째인지 셀 필요는 없습니다. 같은 작업 폴더에서 `request_id`로 값을 꺼내 비교하는 코드를 저장합니다.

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

같은 폴더에서 오류가 난 요청과 바로 다음 줄에 있던 요청을 차례로 찾습니다.

```console
$ python3 pick.py r7 < demo.jsonl
r7 INFO 주문 접수
r7 ERROR 결제 응답 시간 초과
r7 INFO 주문 보류
$ python3 pick.py r70 < demo.jsonl
r70 INFO 주문 접수
r70 INFO 주문 완료
```

‘주문 완료’는 `r70`에만 나옵니다. `r7`의 마지막 기록은 여전히 ‘주문 보류’입니다. 결제 서버에서 실제로 승인이 났는지는 이 로그만으로 알 수 없습니다.
