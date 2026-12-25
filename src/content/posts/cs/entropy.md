---
title: "압축한 파일은 왜 다시 줄지 않을까"
description: "같은 로그를 두 번 압축하고, 바이트별 빈도로 계산한 엔트로피가 8비트여도 파일이 줄어드는 이유를 살펴봅니다."
category: cs
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "gzip이 반복되는 구간과 자주 나오는 값을 짧게 적고 나면 대개 더 줄일 부분이 얼마 남지 않습니다."
  - "두 번째 압축에서 아낀 공간보다 파일 앞뒤에 새로 붙는 정보가 더 크면 파일이 커집니다."
  - "첫 압축 뒤에도 반복되는 구간이 많이 남으면 두 번째에도 줄어들 수 있습니다."
tags: [gzip, 엔트로피, 무손실 압축, 비둘기집 원리]
needs: []
next: [deflate]
sources:
  - { t: "Bash 매뉴얼, 입력과 출력 리다이렉션", u: "https://man7.org/linux/man-pages/man1/bash.1.html#REDIRECTION" }
  - { t: "GNU gzip 매뉴얼, 표준 입출력과 -n 옵션", u: "https://manpages.debian.org/trixie/gzip/gzip.1.en.html" }
  - { t: "RFC 1951, DEFLATE의 압축 원리와 한계", u: "https://www.rfc-editor.org/rfc/rfc1951.txt" }
  - { t: "RFC 1952, gzip 파일 구조", u: "https://www.rfc-editor.org/rfc/rfc1952.txt" }
  - { t: "SciPy 문서, 섀넌 엔트로피 계산법", u: "https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.entropy.html" }
---

어제 쌓인 접속 로그를 백업하려고 gzip으로 압축했다고 해 봅니다. 파일 크기가 10분의 1로 줄었습니다. 한 번 더 압축하면 처음의 100분의 1까지 줄어들까요?

## 같은 로그를 두 번 압축해 봅니다

서버가 잘 응답하는지 주기적으로 확인하면 접속 로그에 비슷한 줄이 쌓입니다. 시각은 빼고 같은 요청과 응답 코드만 25번 적어 봅니다.

Python 3.5 이상과 GNU gzip이 있는 내 리눅스 PC에서 Bash를 엽니다. `>`는 같은 이름의 파일이 있으면 내용을 비웁니다. 먼저 [`mktemp -d`](https://man7.org/linux/man-pages/man1/mktemp.1.html)로 빈 폴더를 만듭니다. 폴더를 만들거나 그 안으로 이동하지 못하면 실습을 멈춥니다.

```bash
work=$(mktemp -d) && cd "$work"
```

`< demo.log`로 원본을 읽고 `> demo.gz`로 결과를 따로 저장하니 원본이 남습니다. `gzip -n`은 원래 파일 이름과 수정 시각을 저장하지 않습니다.

내 PC에서 방금 만든 폴더에 예제 로그를 저장합니다. 로그를 두 번 연달아 압축한 뒤 [`wc -c`](https://man7.org/linux/man-pages/man1/wc.1.html)로 각 파일의 바이트 수를 셉니다. 이 글에 나온 출력은 모두 GNU gzip 1.12가 설치된 PC에서 명령을 실행해 얻었습니다.

```console
$ python3 -c 'print("GET /health 200\n" * 25, end="")' > demo.log
$ gzip -n < demo.log > demo.gz
$ gzip -n < demo.gz > demo-twice.gz
$ wc -c demo.log demo.gz demo-twice.gz
400 demo.log
 41 demo.gz
 58 demo-twice.gz
499 total
```

줄바꿈까지 한 줄에 16바이트씩 25줄이면 400바이트입니다. 처음에는 41바이트로 줄었는데 두 번째에는 **58바이트로 늘었습니다.**

이번에는 무작위로 뽑은 바이트를 압축합니다. 내 PC의 같은 폴더에서 `head -c`로 `/dev/urandom`을 65,536바이트만 읽습니다.

```console
$ head -c 65536 /dev/urandom > random.bin
$ gzip -n < random.bin > random.gz
$ wc -c random.bin random.gz
 65536 random.bin
 65564 random.gz
131100 total
```

이 예에서는 첫 압축부터 28바이트가 늘었습니다.

## gzip은 어디서 자리를 아낄까

로그의 두 번째 줄은 첫 줄과 똑같습니다. ‘16바이트 앞에서부터 16바이트를 복사하라’고 짧게 적을 수 있습니다.

특정 값이 자주 나올 때도 자리를 아낄 수 있습니다. 로그에 공백은 많고 물음표는 드물다고 해 봅니다. 공백을 짧게 적으면 물음표를 조금 길게 적어도 전체 길이는 줄어듭니다.

무작위로 뽑은 값에서는 긴 반복 구간도, 유독 자주 나오는 값도 찾기 어렵습니다. 한 번 압축한 파일도 대개 이와 비슷합니다.

이 예에서 gzip은 앞에 압축 방식 등을 적은 헤더 10바이트를 붙입니다. 뒤에는 원래 크기와 손상 여부를 확인할 값을 담은 트레일러 8바이트를 붙입니다.

`demo-twice.gz`의 58바이트에서 앞뒤 18바이트를 빼면 40바이트입니다. 41바이트에서 1바이트를 아꼈지만 18바이트가 새로 붙었습니다.

## 바이트가 골고루 나오면 줄지 않을까

바이트가 골고루 나와도 같은 순서가 되풀이되면 줄어들 수 있습니다. 먼저 "골고루"를 숫자로 재는 법을 봅니다.

0이나 1을 적는 한 자리가 1비트입니다. 1바이트는 8비트라서 0부터 255까지 256가지 값을 담을 수 있습니다.

여기서 **엔트로피**는 각 값이 나온 횟수만 보고 계산한 바이트당 평균 정보량입니다. 전부 공백이면 값이 뻔하니 0비트입니다.

`A`와 `B`가 절반씩 나오면 0과 1로 둘을 구별할 수 있습니다. 각각 1비트씩이니 평균은 `1/2 × 1 + 1/2 × 1 = 1`비트입니다. 256가지 값이 같은 횟수로 나오면 8비트로 가장 높습니다.

내 PC의 같은 폴더에서 0부터 255까지 차례로 적고 이 순서를 256번 되풀이합니다. `256 × 256 = 65,536`바이트로 `random.bin`과 크기가 같습니다.

```bash
python3 -c 'import sys; sys.stdout.buffer.write(bytes(range(256)) * 256)' > order.bin
```

`Counter`로 각 값이 나온 횟수를 세고 전체 바이트 수로 나누면 그 값의 비율 `p`가 나옵니다. `log2`는 2를 몇 제곱하면 주어진 수가 되는지 구합니다. 앞의 `A`는 `p`가 1/2이므로 정보량은 `log2(1 / p) = log2(2) = 1`비트입니다. 각 값의 정보량에 비율을 곱해 더하면 평균이 나옵니다.

아래 코드를 내 PC의 같은 폴더에 `entropy.py`로 저장합니다.

```python
from collections import Counter
from math import log2
from pathlib import Path

for name in ["demo.log", "random.bin", "order.bin"]:
    data = Path(name).read_bytes()
    freq = Counter(data)
    ratios = [n / len(data) for n in freq.values()]
    h = sum(p * log2(1 / p) for p in ratios)
    print(name, round(h, 3))
```

내 PC의 같은 폴더에서 엔트로피를 구하고 `order.bin`을 압축합니다.

```console
$ python3 entropy.py
demo.log 3.625
random.bin 7.997
order.bin 8.0
$ gzip -n < order.bin > order.gz
$ wc -c order.gz
597 order.gz
```

`random.bin`은 만들 때마다 엔트로피와 압축한 크기가 달라질 수 있습니다.

```bars
title: 65,536바이트를 gzip으로 한 번 압축한 결과
desc: 위 예시에서 두 파일의 바이트당 엔트로피는 각각 7.997비트와 8비트입니다.
rows:
  - { t: 무작위, v: 65564, label: "65,564바이트", tone: gray }
  - { t: 순서대로 반복, v: 597, label: "597바이트", tone: blue }
```

두 파일의 엔트로피는 거의 같습니다. 그런데 `order.bin`에서는 256바이트마다 같은 순서가 반복됩니다. **횟수만 세면 순서가 보이지 않습니다.** gzip은 그 순서까지 이용합니다.

내 PC의 같은 폴더에서 `order.gz`를 한 번 더 압축합니다. `|`로 결과를 `wc -c`에 넘깁니다.

```console
$ gzip -n < order.gz | wc -c
386
```

이번에는 597바이트에서 386바이트로 더 줄었습니다. 첫 압축 뒤에도 gzip이 짧게 적을 수 있는 규칙이 남은 덕분입니다.

## 어떤 파일이든 줄일 수 있을까

gzip처럼 원본을 그대로 되살리는 방식을 무손실 압축이라고 합니다. 서로 다른 두 파일을 압축한 결과가 같으면 풀 때 원본을 구별할 수 없습니다.

1바이트짜리 파일은 256가지인데 이보다 짧은 파일은 빈 파일 하나뿐입니다. 256개를 모두 줄이면 전부 같은 빈 파일이 됩니다. 이렇게 물건보다 칸이 적으면 한 칸에 둘 이상이 들어갑니다. 이를 비둘기집 원리라고 합니다. 그래서 무손실 압축으로 모든 파일을 줄일 수는 없습니다.

## 백업 파일을 암호화할 때는 먼저 압축합니다

암호화한 파일은 [무작위로 뽑은 바이트처럼 보입니다](https://www.rfc-editor.org/rfc/rfc3173.txt). `random.bin`처럼 압축해도 거의 줄지 않습니다. 그래서 백업은 압축한 다음 암호화합니다.

> [!WARNING]
> 웹 응답에서 사용자 입력과 비밀값을 함께 압축할 때는 주의해야 합니다. 공격자가 입력을 바꿔 가며 응답 길이를 관찰할 수 있으면 [비밀값의 일부를 짐작할 수 있습니다](https://www.rfc-editor.org/rfc/rfc7457.txt). 예방법은 [HTTP 압축](/posts/http-compression/)에서 다룹니다.
