---
title: "공백 하나 때문에 왜 파일이 두 개 열렸을까"
description: "Bash에서 파일 이름을 변수에 담아 넘길 때 따옴표에 따라 인수 개수가 어떻게 달라지는지 확인합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - 'Bash 기본 설정에서 `cat $file`을 쓰면 셸이 변수 값을 공백, 탭, 줄바꿈에서 나눕니다.'
  - '그다음 셸은 `*.log` 같은 패턴에 맞는 파일이 있으면 그 이름들을 각각 인수로 넘깁니다.'
  - '`cat "$file"`처럼 큰따옴표를 쓰면 공백과 별표가 들어 있는 파일 이름도 인수 하나로 전달됩니다.'
tags: [Bash, 셸 스크립트, 큰따옴표, 단어 분리, 파일 이름 확장, 배열]
needs: [first-commands]
next: [pipes-redirect, jq-stream]
sources:
  - { t: "GNU Bash 매뉴얼 3.5.7 Word Splitting", u: "https://www.gnu.org/software/bash/manual/html_node/Word-Splitting.html" }
  - { t: "GNU Bash 매뉴얼 3.5.8 Filename Expansion", u: "https://www.gnu.org/software/bash/manual/html_node/Filename-Expansion.html" }
  - { t: "GNU Bash 매뉴얼 3.4.2 Special Parameters", u: "https://www.gnu.org/software/bash/manual/html_node/Special-Parameters.html" }
  - { t: "GNU Bash 매뉴얼 6.7 Arrays", u: "https://www.gnu.org/software/bash/manual/html_node/Arrays.html" }
  - { t: "bash(1) 매뉴얼, IFS 기본값", u: "https://man7.org/linux/man-pages/man1/bash.1.html" }
---

웹 서버에서 하루 동안 오류가 몇 번 났는지 `web error.log`에 적어 둡니다. 어제는 세 번이라 파일에 숫자 3만 들어 있습니다. 그런데 스크립트로 읽어 보니 12와 5가 한 줄씩 나옵니다. 오류 메시지도 없습니다.

## 12와 5는 어디서 왔을까

내 PC의 리눅스 터미널에서 Bash를 엽니다. Bash는 명령을 읽고 실행하는 셸입니다. 실습용 Bash는 `HISTFILE= bash --norc`로 하나 더 띄웁니다. `--norc`는 개인 설정 파일 `~/.bashrc`를 읽지 않게 합니다. `HISTFILE=`을 붙이면 이 실습 명령이 내 명령 기록 파일을 지우거나 바꾸지 않습니다.

```bash
HISTFILE= bash --norc
```

새로 연 Bash에서 임시 폴더를 만들고 그 안으로 들어갑니다. 여기서 오류가 나면 다음 명령을 실행하지 않고 멈춥니다. 읽고 싶은 파일의 이름은 `file`이라는 변수에 저장합니다. 이 폴더에서 [`>`로 출력을 파일에 보내](/posts/pipes-redirect/) 파일 세 개에 서로 다른 숫자를 적습니다.

```bash
work=$(mktemp -d /tmp/XXXXXXXXXX) && cd "$work" &&
  file='web error.log' &&
  printf '3\n' >"$file" &&
  printf '12\n' >web &&
  printf '5\n' >error.log
```

```console
$ cat $file
12
5
```

`cat`은 넘겨받은 파일을 차례로 읽습니다. 12는 `web`에, 5는 `error.log`에 적은 숫자입니다. 두 파일이 마침 다 있어서 엉뚱한 내용을 읽고도 오류가 나지 않았습니다.

같은 Bash에서 `echo`로 변수 값을 확인해 봅니다.

```console
$ echo $file
web error.log
$ echo "$file"
web error.log
```

명령에 넘기는 값 하나를 **인수**라고 합니다. `echo`는 인수를 여러 개 받으면 사이에 공백을 하나씩 넣어 출력합니다. 화면만 봐서는 파일 이름에 원래 있던 공백인지 `echo`가 넣은 공백인지 알 수 없습니다.

## 인수마다 양쪽에 표시를 붙여 봅니다

인수 개수를 찍고 각 인수를 `<`와 `>`로 감싸는 명령을 `show`라는 이름으로 묶습니다. 이렇게 이름을 붙여 다시 부를 수 있는 명령 묶음을 함수라고 합니다. 같은 Bash에 아래 코드를 붙여 넣습니다.

```bash
show() {
  printf 'count=%s\n' "$#"
  for arg in "$@"; do
    printf '<%s>\n' "$arg"
  done
}
```

`$#`은 함수가 받은 인수 개수입니다. `for arg in "$@"`은 받은 인수를 하나씩 `arg`에 넣습니다. `printf`는 `%s` 자리에 값을 찍고 `\n`에서 줄을 바꿉니다.

같은 임시 폴더에서 `cat` 자리에 `show`를 넣어 봅니다.

```console
$ show $file
count=2
<web>
<error.log>
$ show "$file"
count=1
<web error.log>
```

`<web>`과 `<error.log>`가 따로 찍혔습니다. `cat`이 파일을 열기도 전에 Bash가 이미 이름을 둘로 나눴습니다.

처음에 `file='web error.log'`라고 쓸 때 작은따옴표는 값에 들어가지 않습니다. 나중에 `cat $file`을 실행하면 Bash는 먼저 `$file` 자리에 변수 값을 넣습니다. 이 과정을 변수 확장이라고 합니다.

이때 `$file`을 큰따옴표로 감싸지 않으면 Bash는 그 값을 나눕니다. 어디서 나눌지는 `IFS`라는 변수가 정합니다. 기본값은 공백, 탭, 줄바꿈입니다. 이렇게 값을 나누는 일을 **단어 분리**라고 합니다.

큰따옴표 안에서는 변수 값을 꺼내되 단어 분리는 건너뜁니다. 같은 임시 폴더에서 `cat`으로 다시 읽어 봅니다.

```console
$ cat "$file"
3
```

작은따옴표 안에서는 `$`도 글자 그대로 읽습니다. 같은 Bash에서 작은따옴표로 바꿔 보면 변수 이름이 그대로 보입니다.

```console
$ show '$file'
count=1
<$file>
```

## 별표가 있으면 폴더 안의 이름도 봅니다

Bash는 기본 설정에서 단어를 나눈 다음 따옴표 밖에 `*` 같은 문자가 있는지 봅니다. `*.log`처럼 파일 이름을 찾는 규칙을 패턴이라고 합니다. 이 폴더에서 `*.log`에 맞는 이름은 `error.log`와 `web error.log`입니다. 별표 자리에 `error`도, 공백이 든 `web error`도 올 수 있습니다.

패턴을 그에 맞는 파일 이름으로 바꾸는 일을 파일 이름 확장이라고 합니다. 변수 `names`에 `web *.log`를 담고 `show $names`를 실행하면 두 번째 단어만 바뀝니다.

```tree
title: "Bash 기본 설정에서 `show $names`가 인수 세 개를 받는 과정"
desc: "현재 폴더에는 `web`, `error.log`, `web error.log`가 있습니다."
root:
  t: 변수 확장
  d: "`web *.log`"
  children:
    - t: "`web`"
      d: 단어 분리
      tone: blue
      children:
        - { t: "`web`", tone: green }
    - t: "`*.log`"
      d: 단어 분리
      tone: blue
      children:
        - { t: "`error.log`", tone: green }
        - { t: "`web error.log`", tone: green }
foot: "아래 세 칸은 파일 이름 확장이 끝난 뒤의 인수입니다."
```

같은 임시 폴더에서 `show`로 결과를 확인합니다.

```console
$ names='web *.log'
$ show $names
count=3
<web>
<error.log>
<web error.log>
$ show "$names"
count=1
<web *.log>
```

첫 출력의 마지막 줄은 `<web error.log>`입니다. 처음엔 둘로 갈라졌던 이름이 이번에는 인수 하나로 남았습니다. 파일 이름을 찾았을 때는 이미 단어 분리가 끝났기 때문입니다. 큰따옴표로 감싼 두 번째 명령에서는 별표까지 그대로 남았습니다.

## 빈 값도 인수 하나로 셀까

같은 Bash에서 글자가 하나도 없는 빈 문자열을 넘겨 봅니다.

```console
$ empty=''
$ show $empty
count=0
$ show "$empty"
count=1
<>
```

`$empty`만 쓰면 인수가 사라집니다. `"$empty"`로 쓰면 빈 인수 하나가 남습니다. 예를 들어 첫 인수로 검색어를, 둘째 인수로 파일 이름을 받는 함수가 있다고 해 봅니다. 빈 검색어를 따옴표 없이 넘기면 파일 이름이 검색어 자리에 들어갑니다.

## 파일 두 개를 따로 넘기려면

파일 이름을 공백으로 이어 붙이면 어느 공백이 이름의 일부인지 구별하기 어렵습니다. Bash에는 여러 값을 따로 보관하는 배열이 있습니다. 괄호 안에 파일 이름을 하나씩 적으면 됩니다.

같은 임시 폴더에서 `web error.log`와 `error.log`를 배열에 담아 읽습니다.

```console
$ files=("$file" error.log)
$ show "${files[@]}"
count=2
<web error.log>
<error.log>
$ cat "${files[@]}"
3
5
```

`"${files[@]}"`는 배열에 담아 둔 값을 하나씩 인수로 넘깁니다. 앞서 `show` 안에 쓴 `"$@"`은 함수가 받은 인수를 하나씩 꺼냅니다. 첫 번째 이름은 공백까지 포함해 `web error.log`입니다. 그래서 `cat`도 이 파일에 적힌 3을 먼저 읽고 `error.log`에 적힌 5를 읽습니다.

실습을 마치면 같은 Bash에서 `cd ~ && rm -r -- "$work"`로 작업 폴더를 지우고 `exit`로 실습용 Bash를 닫습니다.
