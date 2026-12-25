---
title: "서버만 바꿨는데 옛 앱은 왜 새 책을 다 읽었다고 할까"
description: "옛 앱이 책의 전체 쪽수를 마지막으로 읽은 쪽으로 표시하는 원인을 proto3 응답의 세 바이트에서 찾습니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "proto3 바이너리에서 같은 메시지의 `int32` 필드 번호를 다른 `int32` 필드에 쓰면 옛 앱은 새 값을 예전 뜻으로 읽습니다."
  - "삭제한 번호는 `reserved`로 예약하고 새 필드에는 그 메시지에서 쓴 적 없는 번호를 줍니다."
  - "`int32`를 `int64`로 바꿔도 옛 앱이나 롤백할 서버가 이 값을 읽는다면 `int32` 범위의 값만 씁니다."
tags: [Protobuf, proto3, 필드 번호, 호환성, 롤백]
needs: [deploy-strategies]
next: [session-rollout, grpc-http2]
sources:
  - { t: "Protocol Buffers, proto3 필드 번호와 메시지 호환성", u: "https://protobuf.dev/programming-guides/proto3/" }
  - { t: "Protocol Buffers, 바이너리 인코딩과 정수 150의 예", u: "https://protobuf.dev/programming-guides/encoding/" }
  - { t: "Protocol Buffers, 필드를 삭제하거나 타입을 바꿀 때 주의할 점", u: "https://protobuf.dev/best-practices/dos-donts/" }
  - { t: "Protobuf 37.1 소스, 필드 이름과 알 수 없는 번호 출력", u: "https://github.com/protocolbuffers/protobuf/blob/v37.1/src/google/protobuf/text_format.cc" }
  - { t: "AWS Builders’ Library, 롤백을 고려한 읽기와 쓰기 배포 순서", u: "https://aws.amazon.com/builders-library/ensuring-rollback-safety-during-deployments/" }
---

방금 산 전자책에 벌써 ‘150쪽까지 읽음’이라고 뜹니다. 한 번도 펼치지 않았는데 마지막 쪽까지 읽었다는 표시입니다. 서버가 책의 전체 쪽수를 보내기 시작한 뒤부터 옛 앱에서만 이런 일이 생깁니다.

## 전체 쪽수를 보냈는데 읽은 위치가 나옵니다

이 앱과 서버는 책 정보를 프로토콜 버퍼(Protobuf)로 주고받습니다. Protobuf는 약속한 형식에 맞춰 데이터를 바이트로 바꿉니다. 한 번에 주고받는 책 정보가 메시지이고, 그 안에 담는 항목 하나가 필드입니다.

예전에는 서버가 마지막으로 읽은 쪽(`last_page`)을 보냈습니다. 그러다 읽은 위치를 앱에만 저장하기로 해서 서버에서 이 필드를 지웠습니다. 이번에 전체 쪽수(`pages`)를 추가하면서 비어 있던 **1번**을 다시 썼습니다.

메시지 형식을 적는 파일이 `.proto`입니다. 여기서는 `proto3` 문법을 씁니다. `int32`는 부호가 있는 32비트 정수입니다. `= 1`의 1은 필드 번호입니다.

Protobuf 컴파일러 [protoc](https://protobuf.dev/installation/)를 쓰면 앱 없이도 두 형식을 비교할 수 있습니다. 이 예에서는 `protoc` 37.1을 씁니다. `set -C`는 `>`로 기존 파일을 덮어쓰는 실수를 막습니다. 이 설정은 그 셸에 계속 남으므로, 실습을 처음부터 다시 할 때는 새 작업 폴더에서 시작합니다. 내 리눅스 PC의 새 Bash 셸에서 빈 작업 폴더를 만들고 두 파일을 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
set -C &&
cat > old.proto <<'EOF' &&
syntax = "proto3";
message Book {
  int32 last_page = 1;
}
EOF
cat > bad.proto <<'EOF'
syntax = "proto3";
message Book {
  int32 pages = 1;
}
EOF
```

`--encode`는 `<<<` 뒤에 적은 값을 바이너리로 바꿉니다. 파이프(`|`) 오른쪽의 `--decode`는 그 바이트를 받아 다시 글자로 보여 줍니다.

같은 PC의 작업 폴더에서 옛 앱이 쓰는 형식으로 새 서버의 응답을 읽어 봅니다. 아래는 [protoc 37.1 소스](https://github.com/protocolbuffers/protobuf/blob/v37.1/src/google/protobuf/compiler/command_line_interface.cc#L3514-L3581)의 출력 형식을 따른 예입니다.

```console
$ protoc --encode=Book bad.proto <<< 'pages: 150' | protoc --decode=Book old.proto
last_page: 150
```

입력은 `pages`인데 출력은 `last_page`입니다. 옛 앱은 `last_page`가 0보다 크면 읽은 위치를 표시합니다. 그래서 새 책에도 ‘150쪽까지 읽음’이 뜹니다.

## 바이트에는 필드 이름이 없습니다

1번 `int32` 필드에 150을 담으면 딱 세 바이트가 됩니다. 아래는 Protobuf [인코딩 문서](https://protobuf.dev/programming-guides/encoding/)에 나온 16진수 표기입니다.

```text
08 96 01
```

앞의 `08`은 필드 번호와 값의 저장 방식을 묶은 **태그**입니다. 뒤의 `96 01`이 150입니다. 태그 한 바이트를 2진수로 펼쳐 봅니다.

```bits
title: 1번 int32 필드의 태그 08
rows:
  - cells: [0, 0, 0, 0, 1, 0, 0, 0]
    groups:
      - { n: 1, t: 끝, tone: gray }
      - { n: 4, t: 필드 번호 1, tone: blue }
      - { n: 3, t: 저장 방식 0, tone: green }
foot: 맨 왼쪽이 0이면 이 바이트에서 태그가 끝납니다.
```

오른쪽 세 칸의 `000`은 값에 따라 바이트 수가 달라지는 정수 표현 방식(varint)을 뜻합니다. 가운데 네 칸은 `0001`입니다. 옛 앱은 자기 `Book` 정의에서 1번을 찾습니다. 1번에 적힌 이름이 `last_page`라서 150을 읽은 위치로 해석합니다.

반대 방향도 마찬가지입니다. 예전 서버가 ‘150쪽까지 읽음’으로 저장해 둔 세 바이트를 새 서버가 읽으면 ‘총 150쪽’이 됩니다.

## 지운 번호를 예약하고 새 번호로 필드를 추가합니다

옛 앱이 쓰는 번호는 지금 서버의 파일만 봐서는 알 수 없습니다. 배포했던 `Book` 정의를 거슬러 올라가 한 번이라도 쓴 번호를 찾습니다. 이 예에서 쓴 번호는 1번뿐입니다.

같은 PC의 작업 폴더에서 1번을 예약하고 전체 쪽수에 2번을 줍니다. 번호와 이름을 함께 예약할 때는 `reserved`를 두 줄로 나눠 씁니다.

```bash
cat > new.proto <<'EOF'
syntax = "proto3";
message Book {
  reserved 1;
  reserved "last_page";
  int32 pages = 2;
}
EOF
```

이제 `Book`에 1번 필드를 선언하면 `protoc`가 오류를 냅니다. 이미 설치된 옛 앱은 이 예약을 모릅니다. 다만 서버가 전체 쪽수를 **2번**으로 보내니 옛 앱의 1번과 겹치지 않습니다.

같은 PC의 작업 폴더에서 서버 파일만 바꿔 다시 확인합니다. 이어서 새 앱이 쓰는 형식으로 예전 서버의 응답을 읽어 봅니다. 아래는 [protoc 37.1의 텍스트 출력 형식](https://github.com/protocolbuffers/protobuf/blob/v37.1/src/google/protobuf/text_format.cc#L3074-L3095)을 따른 예입니다.

```console
$ protoc --encode=Book new.proto <<< 'pages: 150' | protoc --decode=Book old.proto
2: 150
$ protoc --encode=Book old.proto <<< 'last_page: 150' | protoc --decode=Book new.proto
1: 150
```

이름 자리에 번호가 찍히면 읽는 쪽의 정의에 없는 필드입니다. `protoc`가 쓰는 C++ 구현은 [3.5.0부터](https://github.com/protocolbuffers/protobuf/releases/tag/v3.5.0) proto3에서 모르는 필드도 기본으로 보관합니다. 옛 앱이 다른 언어의 런타임을 쓴다면 보관을 시작한 버전이 다를 수 있으니 그 런타임의 릴리스 노트를 확인합니다.

출력에 150이 남아 있어도 앱에서 꺼내는 값은 다릅니다. 두 앱의 정수 필드에는 `optional`이 없습니다. 필드가 빠져도, 보낸 쪽이 0을 넣어도 앱은 0을 읽습니다.

| 보낸 쪽 → 읽는 쪽 | 앱이 모르는 필드 | 앱이 읽는 값 (proto3, `optional` 없는 `int32`) |
| --- | --- | --- |
| 새 서버 → 옛 앱 | 2번 전체 쪽수 | `last_page`는 기본값 0 |
| 예전 서버 → 새 앱 | 1번 읽은 위치 | `pages`는 기본값 0 |

옛 앱은 이제 새 책에 읽은 위치를 표시하지 않습니다. 새 앱에서도 `pages`가 0이면 전체 쪽수를 숨깁니다. 그래야 예전 서버가 보낸 책 정보에 ‘총 0쪽’이라고 뜨지 않습니다.

0과 값이 없는 경우를 구별해야 한다면 처음부터 양쪽에 `optional int32 pages = 2;`로 선언합니다. [protoc 3.15.0부터](https://protobuf.dev/programming-guides/field_presence/)는 실험용 옵션 없이 proto3에서 `optional`을 쓸 수 있습니다.

> [!WARNING]
> 이미 1번에 두 가지 뜻으로 값을 저장했다면 번호를 예약해도 예전 기록은 그대로입니다. `08 96 01`만으로는 어느 뜻인지 가릴 수 없습니다. 기록을 쓴 서버의 버전처럼 두 경우를 구분할 근거가 필요합니다.

## 정수의 범위를 넓힐 때는 읽는 쪽부터 바꿉니다

이번에는 `File` 메시지로 전자책 파일 크기를 바이트 단위로 주고받습니다. 필드 번호와 뜻은 그대로 두고 타입만 `int32`에서 64비트 정수인 `int64`로 바꿉니다. 두 타입 모두 앞에서 본 varint 방식으로 값을 보냅니다.

`int32`에서 양수를 나타내는 데 쓸 수 있는 자리는 31비트입니다. 최댓값은 2³¹ − 1 = 2,147,483,647입니다. 같은 PC의 작업 폴더에서 두 버전의 파일을 만듭니다.

```bash
cat > v1.proto <<'EOF'
syntax = "proto3";
message File { int32 size = 1; }
EOF
cat > v2.proto <<'EOF'
syntax = "proto3";
message File { int64 size = 1; }
EOF
```

같은 PC의 작업 폴더에서 옛 버전으로 최댓값을 보냅니다. 반대 방향으로는 2³² + 1 = 4,294,967,297을 보냅니다. 마지막에는 보내는 쪽과 읽는 쪽 모두 새 버전을 씁니다. 아래는 [proto3 정수 변환 규칙](https://protobuf.dev/programming-guides/proto3/#conditionally-safe-changes)과 `protoc` 37.1의 출력 형식을 따른 예입니다.

```console
$ protoc --encode=File v1.proto <<< 'size: 2147483647' | protoc --decode=File v2.proto
size: 2147483647
$ protoc --encode=File v2.proto <<< 'size: 4294967297' | protoc --decode=File v1.proto
size: 1
$ protoc --encode=File v2.proto <<< 'size: 4294967297' | protoc --decode=File v2.proto
size: 4294967297
```

옛 버전이 쓴 값은 새 버전이 그대로 읽습니다. 반대로 옛 버전이 `int64` 값을 읽으면 아래 32비트만 남깁니다. 2³²은 오른쪽에서 33번째 비트가 1인 수입니다. 그 자리가 잘리면서 더해 둔 1만 남아 파일 크기가 1바이트로 보입니다.

[롤링 배포나 롤백](/posts/deploy-strategies/) 중에는 옛 버전도 새 서버가 저장한 값을 읽을 수 있습니다. 먼저 `int64`를 읽는 버전을 배포하고 쓰는 값은 `int32` 범위로 제한합니다. 시험 환경에서 앱과 롤백할 서버로도 마지막 예시의 파일 크기를 읽어 봅니다. 어느 쪽에서든 1바이트로 보인다면 아직 제한을 풀 수 없습니다.
