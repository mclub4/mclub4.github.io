---
title: "AI 에이전트가 터미널을 쓰는 이유"
description: "파일 이름을 잘못 짚은 코딩 에이전트가 오류 문구를 읽고 다음 명령을 고르는 과정을 따라갑니다."
category: ai
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "셸을 쓰면 여러 프로그램을 한 줄로 이어서 오류를 찾고 정렬하고 셀 수 있습니다."
  - "실행 프로그램이 명령의 출력과 오류 문구, 종료 코드를 돌려주면 AI 모델은 그 결과를 보고 다음 명령을 고를 수 있습니다."
tags: [코딩 에이전트, 터미널, 셸, 도구 호출, 프롬프트 인젝션]
needs: []
next: [ai-attack-cost, fake-recruiter]
sources:
  - { t: "Shell 도구 문서, 로컬에서 명령 실행하기", u: "https://developers.openai.com/api/docs/guides/tools-shell" }
  - { t: "Bash 매뉴얼, 파이프라인과 종료 코드", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
  - { t: "GNU grep 매뉴얼, 검색 결과와 종료 코드", u: "https://man7.org/linux/man-pages/man1/grep.1.html" }
  - { t: "GNU uniq 매뉴얼, 연달아 나온 줄 세기", u: "https://man7.org/linux/man-pages/man1/uniq.1.html" }
  - { t: "OWASP AI 에이전트 보안 지침", u: "https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html" }
---

코딩을 돕는 AI에게 “어떤 오류가 제일 많이 났는지 세어 줘”라고 부탁합니다. AI가 오류 기록을 열어 검색 버튼을 누를 줄 알았는데, 화면에 글자만 한 줄씩 뜹니다.

명령을 입력하고 결과를 보는 창이 터미널입니다. 그 안에서 명령을 읽고 프로그램을 실행하는 일을 셸이 맡습니다. Bash가 그런 셸입니다.

내 리눅스 PC에서 새 터미널을 열고 Bash에서 다음 명령을 실행합니다. 예시는 GNU grep과 GNU Coreutils를 씁니다. `mktemp -d`로 빈 임시 폴더를 만들고 그 안으로 이동합니다. `LC_ALL=C`로 오류 문구가 영어로 나오게 하고 `printf`로 오류 기록을 세 줄 씁니다.

```bash
work=$(mktemp -d) && cd "$work" &&
export LC_ALL=C &&
printf '%s\n' 'ERROR timeout' 'ERROR disk full' 'ERROR timeout' > app.log.1
```

내 PC의 같은 터미널에서 파일 이름 끝의 `.1`을 빼고 검색해 봅니다. 아래 예시는 Bash, GNU grep, ls 매뉴얼과 리눅스 오류 문구를 바탕으로 만들었습니다.

```console
$ grep ERROR app.log
grep: app.log: No such file or directory
$ echo $?
2
$ ls
app.log.1
$ grep ERROR app.log.1
ERROR timeout
ERROR disk full
ERROR timeout
$ echo $?
0
```

`grep`은 파일에서 원하는 글자가 든 줄을 찾습니다. 첫 명령은 `app.log`에서 `ERROR`를 찾다가 실패했습니다. `No such file or directory`는 그 이름의 파일이나 폴더가 없다는 뜻입니다.

명령이 끝날 때 결과를 숫자로 알리는 게 **종료 코드**입니다. Bash에서 바로 이어서 `echo $?`를 실행하면 그 숫자가 보입니다. 위처럼 GNU grep을 쓰면 오류가 났을 때는 `2`, 일치하는 줄이 없을 때는 `1`입니다.

`ls`로 지금 폴더를 보니 파일 이름은 `app.log.1`입니다. 끝에 **`.1`**을 붙여 다시 찾으니 오류 기록이 세 줄 나옵니다. 이번에는 일치하는 줄을 찾았으니 종료 코드가 `0`입니다.

## 누가 명령을 실행할까

이 예에서 AI 모델은 명령을 글로 쓰고, 바깥 프로그램이 그 명령을 셸에서 실행합니다. 모델은 사람에게 줄 답을 쓸 수도 있고, 바깥 프로그램에 보낼 요청을 쓸 수도 있습니다.

가령 OpenAI의 `shell` 도구를 로컬 모드로 쓰는 예를 봅니다. 모델이 `shell_call` 요청의 명령 목록에 `ls`를 넣으면 “셸에서 `ls`를 실행해 줘”라는 뜻입니다. 이렇게 모델이 도구를 골라 일을 부탁하는 걸 **도구 호출**이라고 합니다.

실행 프로그램은 요청을 확인하고 허용된 명령을 셸에서 실행합니다. 명령이 끝나면 출력과 오류 문구, 종료 코드를 모델에 돌려줍니다.

```seq
title: 파일이 없다는 오류를 보고 다음 명령을 고르는 과정
actors: [모델, 실행 프로그램]
msgs:
  - { from: 모델, to: 실행 프로그램, t: "grep ERROR app.log" }
  - { from: 실행 프로그램, to: 모델, t: 파일 없음, d: 종료 코드 2, tone: red }
  - { from: 모델, to: 실행 프로그램, t: ls }
  - { from: 실행 프로그램, to: 모델, t: app.log.1 }
  - { from: 모델, to: 실행 프로그램, t: "grep ERROR app.log.1" }
  - { from: 실행 프로그램, to: 모델, t: 오류 기록 세 줄, d: 종료 코드 0, tone: green }
```

종료 코드 `2`만으로는 검색이 왜 실패했는지 모릅니다. 파일이 없다는 문구까지 읽으면 모델은 파일 이름부터 확인할 수 있습니다. 이렇게 도구를 써 가며 맡은 일을 해내는 프로그램을 AI 에이전트라고 합니다.

## 셸 하나로 어디까지 할 수 있을까

오류가 세 줄이면 눈으로 세어도 됩니다. 한 달 치 기록이라도 셸에서는 찾고, 정렬하고, 세는 일을 한 줄로 이어 쓸 수 있습니다.

내 PC의 같은 임시 폴더에서 오류별로 횟수를 세어 봅니다. 아래는 GNU sort 매뉴얼과 GNU uniq의 테스트에 나온 출력 형식을 따른 예시입니다.

```console
$ grep ERROR app.log.1 | sort | uniq -c
      1 ERROR disk full
      2 ERROR timeout
```

세로줄 `|`은 앞 명령의 표준 출력을 뒤 명령의 표준 입력으로 잇습니다. 이렇게 이은 명령을 파이프라인이라고 합니다. `sort`는 줄을 정렬하고 `uniq -c`는 똑같은 줄이 몇 번 **연달아** 나왔는지 셉니다.

```compare
title: 두 timeout 사이에 다른 줄이 끼면 어떻게 될까
panels:
  - t: 바로 세면
    tone: orange
    sub: "`grep ERROR app.log.1 | uniq -c`"
    code: |
      1 ERROR timeout
      1 ERROR disk full
      1 ERROR timeout
    note: timeout이 두 군데로 갈립니다.
  - t: 정렬하고 세면
    tone: green
    sub: "`grep ERROR app.log.1 | sort | uniq -c`"
    code: |
      1 ERROR disk full
      2 ERROR timeout
    note: 같은 두 줄이 붙어서 2로 나옵니다.
```

정해진 시간 안에 작업을 마치지 못했다는 `timeout`이 두 번으로 가장 많습니다. 다만 `uniq`는 줄 전체를 비교합니다. 줄마다 앞에 시각이 찍혀 있다면 시각을 떼고 세어야 합니다.

처음처럼 파일 이름을 잘못 쓰면 `grep`이 표준 오류로 보낸 문구는 `sort`로 넘어가지 않습니다. Bash에서 `pipefail` 옵션이 꺼져 있으면 마지막 명령이 파이프라인의 종료 코드를 결정합니다. 그래서 `grep`이 실패해도 `uniq`가 성공하면 전체 종료 코드는 `0`입니다. 출력이 비었을 때는 오류 문구도 살펴야 합니다.

모델이 쓴 명령도, 돌려받은 결과도 글입니다. 프로그램마다 검색 버튼이 어디 있는지 알 필요가 없습니다. 셸을 실행할 도구 하나만 있으면 작업에 맞춰 여러 프로그램을 골라 이을 수 있습니다.

## 이슈 하나를 읽는 데도 셸이 필요할까

개발자들은 버그 신고나 기능 요청을 이슈라는 글로 남깁니다. 이런 글을 관리하는 서비스는 흔히 API를 제공합니다. API는 프로그램끼리 요청과 응답을 주고받는 규칙입니다. 가령 이슈 번호를 보내면 제목과 본문을 돌려주는 식입니다.

이슈 요약을 맡길 때는 번호만 받아 이 API를 호출하는 전용 도구가 낫습니다. 도구에 읽기 권한만 주면 모델이 엉뚱한 요청을 해도 이슈를 지울 수 없습니다.

> [!WARNING]
> 웹 페이지나 이슈에 숨은 지시를 모델이 따르면 비밀 정보가 샐 수 있습니다. 모델이 읽을 자료에 지시를 끼워 넣어 엉뚱한 일을 시키는 공격을 간접 프롬프트 인젝션(prompt injection)이라고 합니다.

앞의 오류를 세려면 폴더에서 파일 이름을 확인하고 `app.log.1`을 읽을 수 있으면 됩니다. 운영 환경에서는 작업 공간을 따로 만들고 비밀번호와 토큰을 가린 기록만 넣습니다. 읽기만 해도 이런 값이 샐 수 있기 때문입니다.

- 외부 통신은 필요한 곳만 허용합니다. 접속할 때 비밀번호 대신 쓰는 토큰은 금방 만료되게 합니다.
- 파일 삭제가 필요하면 사람이 경로와 파일 이름을 확인하고 승인한 뒤에만 실행합니다.
- 실행 기록에는 누가 어떤 명령을 승인했고 실제로 무엇을 실행했는지 남깁니다. 토큰 값은 기록하기 전에 가립니다.
