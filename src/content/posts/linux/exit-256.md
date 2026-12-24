---
title: "exit 256인데 왜 종료 코드가 0일까"
description: "Bash에서 오류 개수를 종료 코드로 쓰면 오류가 256개일 때 성공으로 기록되는 이유를 확인합니다."
category: linux
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Bash는 `exit 256`을 처리할 때 256의 아래 8비트만 남깁니다. 여덟 자리가 모두 0이라 종료 코드도 성공을 뜻하는 0입니다."
  - "점검 결과를 성공과 실패로만 나눈다면 오류 개수는 로그에 남기고, 오류가 하나라도 있으면 `exit 1`로 끝냅니다."
tags: [종료 코드, exit, "$?", 셸 스크립트, "137"]
next: [signals]
sources:
  - { t: "Bash 소스: exit 명령 (GitHub 미러)", u: "https://github.com/gnu-mirror-unofficial/bash/blob/master/builtins/exit.def" }
  - { t: "Bash 소스: get_exitstat() (GitHub 미러)", u: "https://github.com/gnu-mirror-unofficial/bash/blob/master/builtins/common.c" }
  - { t: "리눅스 6.12 소스: 프로세스 종료", u: "https://github.com/torvalds/linux/blob/v6.12/kernel/exit.c" }
  - { t: "Linux 매뉴얼: wait(2)", u: "https://man7.org/linux/man-pages/man2/wait.2.html" }
  - { t: "Bash 매뉴얼: 종료 상태", u: "https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS" }
---

밤마다 서버를 점검하는 Bash 스크립트가 있습니다. 문제가 있는 서버를 한 대 찾을 때마다 `errors`를 1씩 올리고, 마지막에 `exit "$errors"`로 끝냅니다.

어느 날 서버 256대에서 한꺼번에 문제가 생겼습니다. 그런데 점검을 예약해 둔 스케줄러 화면에는 **성공**이라고 떠 있습니다.

## 직접 해 보면 바로 보입니다

프로그램이 끝나면서 결과를 알리는 숫자를 종료 코드라고 합니다. 스크립트의 마지막 줄만 떼어 내서 종료 코드를 확인해 봅니다.

`bash -c`는 새 Bash를 띄워 따옴표 안의 명령을 실행합니다. `exit`를 만나면 새로 띄운 Bash만 끝납니다. 내 리눅스 PC의 터미널에서 Bash를 열고 다음 명령을 실행합니다.

```console
$ bash -c 'exit 3'; echo $?
3
$ bash -c 'exit 255'; echo $?
255
$ bash -c 'exit 256'; echo $?
0
$ bash -c 'exit 257'; echo $?
1
```

터미널의 Bash는 새 Bash가 끝날 때까지 기다립니다. 그다음 `echo $?`로 바로 앞 명령의 종료 코드를 출력합니다. 3과 255는 그대로인데 256은 0, 257은 1이 됐습니다. 256으로 나눈 나머지만 남은 셈입니다.

## 종료 코드 자리는 8칸뿐입니다

새 Bash는 `exit`에 넘긴 숫자를 읽을 때 **아래 8비트만** 남깁니다. 2진수에서 0이나 1을 적는 한 칸이 1비트입니다. 아래 8비트는 맨 오른쪽부터 여덟 칸을 가리킵니다. 이 여덟 칸으로 0부터 255까지 나타낼 수 있습니다.

256을 2진수로 쓰면 `1 0000 0000`입니다. 맨 앞의 1은 오른쪽에서 아홉 번째 칸에 있습니다.

```bits
title: "Bash가 exit 256을 처리할 때"
rows:
  - cells: [1, 0, 0, 0, 0, 0, 0, 0, 0]
    groups:
      - { n: 1, t: 버려짐, tone: red }
      - { n: 8, t: Bash가 남긴 값은 0, tone: green }
```

실행 중인 프로그램을 프로세스라고 합니다. 여기서 터미널의 Bash는 부모 프로세스이고, 새로 띄운 Bash는 자식 프로세스입니다.

리눅스 커널은 프로세스의 실행과 종료를 관리합니다. 자식 Bash는 `exit 256`으로 끝날 때 커널에 0을 넘깁니다. 커널도 Bash에서 받은 값의 아래 8비트만 종료 코드로 남깁니다. 그래서 부모 Bash가 읽는 종료 코드도 0입니다.

```widget
title: 255와 256을 차례로 넣어 보세요
desc: "왼쪽은 Bash의 `exit`에 넘긴 수이고 오른쪽은 종료 코드입니다."
name: exitcode
value: 256
```

## 0은 성공, 나머지는 실패입니다

Bash는 종료 코드가 0이면 성공, 0이 아니면 실패로 봅니다. 예를 들어 두 명령을 `&&`로 이으면 앞 명령이 성공할 때만 뒤 명령을 실행합니다. 점검에서 문제를 256개 찾아도 `exit 256`으로 끝내면 뒤 명령이 실행됩니다.

프로세스에 보내는 신호를 시그널이라고 합니다. 명령이 시그널 때문에 끝나면 Bash는 `128 + 시그널 번호`를 `$?`에 담습니다.

| Bash에서 본 `$?` | 이 값이 나오는 예 |
| --- | --- |
| `0` | 성공 |
| `1` | 스크립트가 `exit 1`로 실패를 알림 |
| `126` | Bash가 파일을 찾았지만 실행 권한이 없어 실행하지 못함 |
| `127` | Bash가 명령을 찾지 못함 |
| `137` | 9번 시그널(`SIGKILL`)로 끝난 경우 128 + 9 |
| `143` | 15번 시그널(`SIGTERM`)로 끝난 경우 128 + 15 |

같은 PC의 Bash에서 이번에는 시그널을 보내지 않고 137을 직접 지정합니다.

```console
$ bash -c 'exit 137'; echo $?
137
```

부모는 커널이 준 종료 정보로 자식이 시그널 때문에 끝났는지 알 수 있습니다. 하지만 **`$?`에 남은 137만으로는 `exit 137`과 `SIGKILL`을 구별할 수 없습니다.**

## 오류 개수는 로그에 남깁니다

이 점검에서는 성공과 실패만 구분하면 됩니다. 스케줄러가 스크립트 출력을 로그에 남긴다면 문제 개수는 `echo`로 출력합니다. 문제가 하나라도 있으면 `exit 1`로 끝냅니다.

서버를 점검하는 대신 문제 개수를 직접 넣어 봅니다. `$1`은 스크립트 이름 뒤에 적은 첫 번째 값입니다. 같은 PC의 Bash에서 빈 작업 폴더를 만들고 그 안에 `check.sh`를 저장합니다.

```bash
work=$(mktemp -d /tmp/exit-demo.XXXXXXXX) || exit 1
cd "$work" || exit 1
cat > check.sh <<'EOF'
errors=$1
echo "문제 ${errors}개"

if [ "$errors" -eq 0 ]; then
  exit 0
fi
exit 1
EOF
```

`-eq 0`은 값이 0인지 비교합니다. 같은 PC의 작업 폴더에서 스크립트를 실행하고 앞에서처럼 `echo $?`로 확인합니다.

```console
$ bash check.sh 256; echo $?
문제 256개
1
$ bash check.sh 0; echo $?
문제 0개
0
```

첫 줄에는 `문제 256개`가 그대로 찍힙니다. 앞서 `exit 256`을 썼을 때는 종료 코드가 0이었습니다. 이번에는 둘째 줄에 종료 코드 1이 찍힙니다.
