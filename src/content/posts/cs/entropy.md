---
title: "압축한 파일은 왜 다시 줄지 않을까"
description: "같은 로그를 두 번 압축하고, 엔트로피가 8비트인 파일도 gzip으로 줄어드는 이유를 살펴봅니다."
category: cs
level: 1
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "gzip은 되풀이되는 문장이나 유독 자주 나오는 값을 짧게 적습니다."
  - "한 번 압축하고 나면 대개 줄일 부분이 얼마 남지 않습니다. 새로 붙는 헤더와 트레일러 때문에 오히려 커지기도 합니다."
tags: [gzip, 엔트로피, 무손실 압축, 비둘기집 원리]
needs: []
next: [deflate]
sources:
  - { t: "RFC 1951, DEFLATE의 압축 원리와 한계", u: "https://www.rfc-editor.org/rfc/rfc1951" }
  - { t: "RFC 1952, gzip 파일 구조", u: "https://www.rfc-editor.org/rfc/rfc1952" }
  - { t: "SciPy 문서, 섀넌 엔트로피 계산법", u: "https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.entropy.html" }
  - { t: "RFC 3173, 암호화 전에 압축하는 이유", u: "https://www.rfc-editor.org/rfc/rfc3173" }
  - { t: "RFC 7457 2.6절, 압축과 정보 노출", u: "https://www.rfc-editor.org/rfc/rfc7457#section-2.6" }
---

어제 쌓인 접속 로그를 백업하려고 gzip으로 압축했다고 해 봅니다. 파일 크기가 10분의 1로 줄었습니다. 한 번 더 압축하면 처음의 100분의 1까지 줄어들까요?

## 같은 로그를 두 번 압축해 봅니다

서버가 잘 응답하는지 주기적으로 확인하면 접속 로그에 같은 줄이 쌓입니다. 시간은 빼고 요청과 응답 코드만 25번 적어 봅니다.

```console
$ python3 -c 'print("GET /health 200\n" * 25, end="")' > access.log
$ gzip -n < access.log > access.gz
$ gzip -n < access.gz > twice.gz
$ wc -c access.log access.gz twice.gz
400 access.log
 41 access.gz
 58 twice.gz
499 total
```

`-n`은 원래 파일 이름과 수정 시각을 저장하지 않는 옵션입니다. `wc -c`는 파일 크기를 바이트 단위로 보여 줍니다. 두 번째 압축에서 **41바이트가 58바이트로** 늘었습니다.

처음부터 아무 규칙 없이 값을 채우면 어떨까요? 리눅스에서 무작위로 뽑은 바이트를 읽을 수 있는 곳이 `/dev/urandom`입니다.

```console
$ head -c 65536 /dev/urandom > random.bin
$ gzip -n < random.bin > random.gz
$ wc -c random.bin random.gz
 65536 random.bin
 65564 random.gz
131100 total
```

이번에는 첫 압축부터 28바이트가 늘었습니다.

## gzip은 어디서 자리를 아낄까

로그 한 줄은 줄바꿈까지 16바이트입니다. 두 번째 줄을 쓸 때는 이미 바로 앞에 똑같은 내용이 있습니다. 그래서 줄 전체를 다시 쓰는 대신 ‘16바이트 앞에서부터 16바이트를 복사하라’고 짧게 적을 수 있습니다.

값이 한쪽으로 치우쳐 있어도 자리를 아낄 수 있습니다. 예를 들어 로그에 공백은 많고 물음표는 드물다고 해 봅니다. 공백에 짧은 코드를 주면 물음표에 조금 긴 코드를 줘도 전체 길이는 줄어듭니다.

무작위로 뽑은 값에서는 길게 되풀이되는 구간을 찾기 어렵습니다. 어느 한 값이 유독 자주 나오지도 않습니다. 한 번 압축한 파일도 대개 이와 비슷합니다.

그런데 gzip 파일 앞에는 어떤 방식으로 압축했는지 적은 헤더가 붙습니다. 뒤에는 원래 크기와 파일이 손상됐는지 확인할 값을 담은 트레일러가 붙습니다. 압축으로 아낀 자리보다 이 둘이 차지하는 자리가 크면 파일이 커집니다.

## 바이트가 골고루 나오면 줄지 않을까

0이나 1을 하나 적을 수 있는 자리가 1비트입니다. 8비트가 모이면 1바이트입니다. 그래서 0부터 255까지 256가지 값을 담을 수 있습니다.

여기서 **엔트로피**는 바이트 하나에 담긴 평균 정보량입니다. 각 값이 나온 횟수만 가지고 계산해 봅니다. 파일이 전부 공백이라면 어느 자리를 골라도 값이 뻔하니 0비트입니다. 256가지 값이 똑같이 자주 나오면 가장 높은 8비트입니다.

그렇다면 0부터 255까지 차례로 적고 이 순서를 256번 되풀이한 파일은 어떨까요?

```console
$ python3 -c 'import sys; sys.stdout.buffer.write(bytes(range(256)) * 256)' > order.bin
```

아래 코드를 `entropy.py`로 저장합니다. `Counter`로 각 값이 나온 횟수를 세고 파일 크기로 나누면 그 값의 비율 `p`가 나옵니다. 비트 단위로 계산하려고 밑이 2인 로그 함수 `log2`를 씁니다.

```python
from collections import Counter
from math import log2
from pathlib import Path

for name in ["access.log", "random.bin", "order.bin"]:
    data = Path(name).read_bytes()
    freq = Counter(data)
    ratios = [n / len(data) for n in freq.values()]
    h = -sum(p * log2(p) for p in ratios)
    print(name, round(h, 3))
```

```console
$ python3 entropy.py
access.log 3.625
random.bin 7.997
order.bin 8.0
$ gzip -n < order.bin > order.gz
$ wc -c order.gz
597 order.gz
```

`random.bin`은 만들 때마다 값이 조금씩 달라집니다. `random.bin`과 `order.bin`은 엔트로피가 거의 같지만 압축한 크기는 크게 다릅니다.

```bars
title: 똑같이 65,536바이트에서 시작한 두 파일
rows:
  - { t: 무작위, v: 65564, label: "65,564바이트", tone: gray }
  - { t: 순서대로 반복, v: 597, label: "597바이트", tone: blue }
```

`order.bin`에서 0 다음에는 어김없이 1이 나옵니다. 256바이트만 지나면 처음과 똑같은 순서로 이어집니다. **횟수만 세면 순서가 보이지 않습니다.** gzip은 그 순서까지 이용합니다.

그럼 이 파일도 한 번 더 압축해 봅니다.

```console
$ gzip -n < order.gz | wc -c
386
```

이번에는 597바이트에서 386바이트로 더 줄었습니다. 첫 압축 뒤에도 gzip이 짧게 적을 수 있는 규칙이 남아 있으면 이렇게 두 번째에도 줄어듭니다.

## 어떤 파일이든 줄일 수 있을까

gzip처럼 압축을 풀면 원본을 그대로 되살릴 수 있는 방식을 무손실 압축이라고 합니다. 서로 다른 두 파일을 압축한 결과가 같으면 풀 때 어느 쪽이 원본인지 알 길이 없습니다.

길이가 1바이트인 파일은 256가지입니다. 이보다 짧은 파일은 빈 파일 하나뿐입니다. 256개를 모두 줄이면 전부 같은 빈 파일이 됩니다. 이렇게 넣을 물건보다 칸이 적으면 적어도 한 칸에는 둘 이상이 들어갑니다. 이를 비둘기집 원리라고 합니다. 아무리 압축 방식을 바꿔도 모든 파일을 원본보다 짧게 만들면서 원본을 그대로 되살릴 수는 없습니다.

## 백업할 때는 압축부터 합니다

백업 파일을 암호화하면 내용이 무작위로 뽑은 바이트처럼 보입니다. 앞에서 본 `random.bin`처럼 압축해도 거의 줄지 않습니다. 용량도 줄이고 내용도 보호하려면 먼저 압축한 뒤 암호화합니다.

> [!WARNING]
> 웹 응답에서는 사용자 입력과 비밀값을 함께 압축할 때 주의해야 합니다. 입력에 따라 응답 길이가 달라지면 비밀값의 일부를 짐작할 수 있습니다. 이때 주의할 점은 [HTTP 압축](/posts/http-compression/)에서 다룹니다.
