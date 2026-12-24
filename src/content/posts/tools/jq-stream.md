---
title: "JSON 로그 수만 줄에서 실패한 요청만 어떻게 뽑을까"
description: "검색어가 ‘오류’인 요청과 처리 결과가 ‘오류’인 요청을 jq로 구별하고, 실패한 요청의 ID만 뽑습니다."
category: tools
level: 1
date: 2026-12-25
checked: 2026-12-24
tldr:
  - '요청 한 건이 JSON 객체 하나이고 실패를 `"result":"오류"`로 기록한다면, `select(.result == "오류")`로 실패한 요청만 남깁니다.'
  - '객체가 한 줄에 하나씩 오면 그대로 비교합니다. 요청 객체들이 배열 하나에 들어 있으면 `.[] |`를 앞에 붙입니다.'
tags: [jq, JSON, JSON Lines, select, 로그 검색]
needs: [shell-words, pipes-redirect]
next: [json-logs, promql-match]
sources:
  - { t: "jq 1.8.2 배포 공지", u: "https://github.com/jqlang/jq/releases/tag/jq-1.8.2" }
  - { t: "jq 1.8 매뉴얼, Invoking jq, Basic filters, select와 비교 연산자", u: "https://jqlang.org/manual/v1.8/" }
  - { t: "jq 1.8.2 소스, 입력을 하나씩 읽을 때와 배열에 모을 때", u: "https://github.com/jqlang/jq/blob/jq-1.8.2/src/util.c#L423-L445" }
  - { t: "JSON Lines 형식", u: "https://jsonlines.org/" }
  - { t: "grep(1) 매뉴얼, 패턴에 맞는 줄 출력", u: "https://man7.org/linux/man-pages/man1/grep.1.html" }
---

쇼핑몰에서 가끔 도움말 검색이 안 된다고 합니다. 실패한 요청을 추리려고 검색 기록 수만 줄에서 ‘오류’를 찾습니다. 그런데 검색창에 ‘오류’라고 입력한 사람의 요청도 나옵니다. 이 사람은 검색 결과를 제대로 받았습니다.

## ‘오류’가 어느 자리에 있을까

검색 서버가 남기는 기록을 로그라고 합니다. 예시 로그에서 `id`는 요청을 구별하는 이름이고 `query`는 사용자가 입력한 검색어입니다. 서버는 검색에 성공하면 `result`에 `"성공"`을, 실패하면 `"오류"`를 적습니다.

내 리눅스 PC의 Bash에서 빈 작업 폴더를 만들고 로그 세 줄을 저장합니다. 폴더를 만들지 못하거나 그 안으로 이동하지 못하면 `exit 1`로 멈춥니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
cat > requests.jsonl <<'EOF'
{"id":"A","query":"오류","result":"성공"}
{"id":"B","query":"배송","result":"오류"}
{"id":"C","query":"환불"}
EOF
```

같은 작업 폴더에서 `grep`으로 ‘오류’를 찾습니다. [grep 매뉴얼](https://man7.org/linux/man-pages/man1/grep.1.html)의 출력 형식을 따른 예시입니다.

```console
$ grep '오류' requests.jsonl
{"id":"A","query":"오류","result":"성공"}
{"id":"B","query":"배송","result":"오류"}
```

A에서는 검색어가 ‘오류’이고 B에서는 처리 결과가 ‘오류’입니다. `grep`은 줄 어디에든 ‘오류’가 있으면 그 줄을 보여 줍니다. 두 줄 가운데 다시 살펴볼 요청은 B뿐입니다.

## 결과가 빠진 요청은 어떻게 보일까

JSON은 데이터를 글자로 표현하는 형식입니다. 위 예시처럼 이름과 값을 짝지어 중괄호로 묶으면 JSON 객체 하나가 됩니다. 객체 안에서 `"query":"배송"`처럼 이름이 붙은 항목을 필드라고 합니다. 여기서 값은 `"배송"`입니다. 이렇게 큰따옴표로 감싼 글자를 문자열이라고 합니다.

JSON에서 원하는 값을 골라내는 명령이 `jq`입니다. `jq`가 입력을 어떻게 처리할지 정하는 식을 필터라고 합니다. 필터에서 점 하나는 지금 읽고 있는 값을 가리킵니다. 뒤에 필드 이름을 붙여 `.result`라고 쓰면 지금 읽는 객체에서 처리 결과만 꺼냅니다.

내 PC에 [jq 1.8.2](https://jqlang.org/download/)가 설치돼 있으면 같은 작업 폴더에서 처리 결과를 읽어 봅니다. [jq 매뉴얼의 기본 필터](https://jqlang.org/manual/v1.8/#basic-filters) 설명에 맞춰 쓴 예시입니다.

```console
$ jq '.result' requests.jsonl
"성공"
"오류"
null
```

셋째 줄의 `null`은 JSON에서 값이 없음을 나타냅니다. C에는 `result` 필드가 없어서 `jq`가 `null`을 내놓았습니다. 원래 기록에 `"result":null`이라고 적혀 있어도 출력은 같습니다.

이 기록만으로는 C가 성공했는지 실패했는지 알 수 없습니다.

## 실패한 요청을 고른 뒤 ID를 꺼냅니다

`select(조건)`은 조건이 참이면 입력을 그대로 내보냅니다. 거짓이면 아무것도 내보내지 않습니다. `!=`는 양쪽 값이 다를 때, `==`는 같을 때 참입니다.

같은 작업 폴더에서 성공한 요청을 제외할 때와 오류가 난 요청만 고를 때 어떤 ID가 남는지 비교합니다. [jq 매뉴얼의 select 예제](https://github.com/jqlang/jq/blob/jq-1.8.2/docs/content/manual/v1.8/manual.yml#L1194-L1210)를 참고해 작성한 출력 예시입니다.

```console
$ jq 'select(.result != "성공") | .id' requests.jsonl
"B"
"C"
$ jq 'select(.result == "오류") | .id' requests.jsonl
"B"
```

첫 명령에서는 C도 남습니다. C에서 읽은 `null`이 `"성공"`과 다르기 때문입니다. 두 번째 명령에서는 `result`가 정확히 `"오류"`인 B만 남습니다.

작은따옴표 안의 `|`는 [셸의 파이프](/posts/pipes-redirect/)와 달리 `jq`가 읽습니다. 왼쪽 필터가 내놓은 값을 오른쪽 필터에 하나씩 넘깁니다. 두 번째 명령에서 `select`가 넘긴 값은 **B의 요청 기록 전체**입니다. 그래서 `result`로 요청을 고른 뒤에도 `.id`로 같은 요청의 ID를 읽을 수 있습니다.

## 배열일 때만 한 단계 더 거칩니다

예시 파일처럼 한 줄에 JSON 값 하나를 적는 형식을 JSON Lines라고 합니다. `jq`는 기본적으로 공백이나 줄바꿈으로 구분한 JSON 값을 하나씩 읽습니다. 요청 객체가 한 개든 여러 개가 이어지든 같은 필터를 쓰면 됩니다.

여러 값을 쉼표로 나누고 대괄호로 감싸면 배열이 됩니다. 배열 전체가 JSON 값 하나입니다. 이때는 `.[]`로 배열에서 요청을 하나씩 꺼낸 뒤 필드를 읽습니다.

```compare
title: 같은 요청 두 건에서 ID 읽기
desc: 검색어와 처리 결과는 생략했습니다.
panels:
  - t: 객체가 한 줄에 하나씩
    tone: blue
    code: |
      {"id":"A"}
      {"id":"B"}
    note: "`.id`로 각 객체의 ID를 읽습니다."
  - t: 객체 두 개가 든 배열
    tone: green
    code: |
      [
        {"id":"A"},
        {"id":"B"}
      ]
    note: "`.[] | .id`로 각 객체의 ID를 읽습니다."
```

원래 파일의 첫 줄처럼 객체 하나에 `.[]`를 쓰면 필드 값이 하나씩 나옵니다. `"A"`, `"오류"`, `"성공"`이 따로 나오는 셈입니다. 이제 `"오류"`만 보고는 어느 필드에서 나왔는지 알 수 없습니다.

예시 파일의 세 요청을 배열로 묶어 보려면 `-s`를 씁니다. ID를 다른 곳에 복사해 쓰기 좋게 `-r`도 붙입니다. `-r`은 결과가 문자열이면 양쪽 큰따옴표 없이 출력합니다.

같은 작업 폴더에서 세 요청을 배열로 묶은 다음 `.[]`로 하나씩 꺼내 봅니다. [jq 매뉴얼의 입력과 출력 옵션](https://jqlang.org/manual/v1.8/#invoking-jq)을 따른 예시입니다.

```console
$ jq -s -r '.[] | select(.result == "오류") | .id' requests.jsonl
B
```

> [!WARNING]
> `jq -s`는 JSON 입력을 끝까지 읽어 배열 하나로 모은 뒤 필터를 실행합니다. 로그가 수만 줄이면 그만큼의 요청을 한꺼번에 담을 메모리가 필요합니다. 입력이 처음부터 큰 배열 하나라면 `jq`는 기본 설정에서도 배열을 다 읽은 뒤에야 `.[]`를 실행합니다.

`result`가 `"오류"`인지 비교하는 데 다른 요청까지 필요하지는 않습니다. 한 줄에 요청 한 건씩 들어 있는 파일이라면 배열로 모으는 `-s`와 다시 풀어 주는 `.[]`를 둘 다 뺍니다.

같은 작업 폴더에서 두 가지를 빼고도 같은 ID가 나오는지 확인합니다. [jq 매뉴얼의 출력 형식](https://jqlang.org/manual/v1.8/#invoking-jq)을 따른 예시입니다.

```console
$ jq -r 'select(.result == "오류") | .id' requests.jsonl
B
```
