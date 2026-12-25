---
title: "로그를 압축할 때 gzip, zstd, lz4, xz 중 뭘 쓸까"
description: "같은 로그 50만 줄로 압축한 크기와 압축 속도, 해제 속도를 재고 보관할 때와 자주 읽을 때의 차이를 살펴봅니다."
category: cs
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "이 로그 50만 줄을 스레드 하나로 압축했을 때 xz로 만든 파일이 가장 작았고, lz4가 압축과 해제 모두 가장 빨랐습니다."
  - "새 로그를 보관할 때는 한 번 압축하는 시간에 읽을 때마다 푸는 시간을 더해 비교합니다."
  - "이 로그에서 zstd 레벨 3은 gzip 레벨 6과 파일 크기가 비슷하지만 열 번 풀 때 약 0.75초 덜 걸립니다."
tags: [압축률, gzip, zstd, lz4, xz]
needs: [deflate]
next: [zstd-dictionary, http-compression]
sources:
  - { t: "Bash 매뉴얼, 출력 리다이렉션", u: "https://man7.org/linux/man-pages/man1/bash.1.html#REDIRECTION" }
  - { t: "Python 3.15, 외부 명령 실행과 출력 처리", u: "https://docs.python.org/3.15/library/subprocess.html#subprocess.run" }
  - { t: "Python 3.15, perf_counter로 경과 시간 재기", u: "https://docs.python.org/3.15/library/time.html#time.perf_counter" }
  - { t: "Zstandard 1.5.5 매뉴얼, 압축 레벨과 스레드 옵션", u: "https://github.com/meta/zstd/blob/v1.5.5/programs/zstd.1.md" }
  - { t: "RFC 8878, Zstandard가 압축을 풀 때 복사하는 방법", u: "https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1.4" }
---

어제 하루치 접속 로그를 압축해 뒀습니다. 오래 보관하려면 파일이 작을수록 좋습니다. 그런데 오늘 아침부터 응답이 늦은 요청을 찾느라 같은 파일을 벌써 열 번이나 풀었습니다. 그래도 가장 작게 압축하는 편이 좋을까요?

## 로그 50만 줄을 네 가지로 압축해 봅니다

Python 3.12와 gzip, zstd, lz4, xz가 설치된 리눅스 PC를 씁니다. Bash는 기본 설정에서 `>` 뒤에 적은 파일이 이미 있으면 내용을 비웁니다. 내 PC의 Bash에서 빈 작업 폴더를 만들고 그 안으로 이동합니다.

```bash
work=$(mktemp -d) && cd "$work"
```

요청마다 상품 번호와 응답 시간이 달라지는 로그를 만듭니다. 아래 코드를 작업 폴더에 `make.py`로 저장합니다.

```python
from random import Random

r = Random(42)
for i in range(500000):
    item = r.randrange(10000)
    ms = r.randrange(500)
    print(f"ts={i} method=GET path=/items/{item} status=200 time_ms={ms}")
```

내 PC의 같은 작업 폴더에서 로그를 만들고 크기를 비교합니다. 이 글을 처음 발행할 때 실은 출력에서 파일명만 실습용으로 바꿨습니다.

```console
$ python3 make.py > sample-access.log
$ head -n 2 sample-access.log
ts=0 method=GET path=/items/1824 status=200 time_ms=12
ts=1 method=GET path=/items/4506 status=200 time_ms=125
$ wc -c sample-access.log
30222871 sample-access.log
$ gzip -n -6 -c sample-access.log | wc -c
3997099
$ zstd --single-thread -3 -c sample-access.log | wc -c
4277589
```

`-c`로 압축한 내용을 표준 출력에 보내고 `wc -c`로 바이트 수를 셉니다. gzip 쪽이 약 28만 바이트 작습니다. 이번에는 풀 때 얼마나 걸리는지도 재 봅니다.

아래 코드를 같은 폴더에 `bench.py`로 저장합니다. 해제 시간을 잴 때 쓸 압축 파일은 미리 만들어 둡니다. 시간을 잴 때는 압축(`-c`)과 해제(`-dc`) 모두 결과를 `/dev/null`로 보냅니다.

```python
from pathlib import Path
from statistics import median
from subprocess import DEVNULL, run
from tempfile import NamedTemporaryFile
from time import perf_counter

log = Path("sample-access.log")
mb = log.stat().st_size / 1_000_000

def speed(cmd):
    run(cmd, stdout=DEVNULL, check=True)
    times = []
    for _ in range(3):
        start = perf_counter()
        run(cmd, stdout=DEVNULL, check=True)
        times.append(perf_counter() - start)
    return mb / median(times)

for options, suffix in [
    ("gzip -n -6", ".gz"),
    ("zstd --single-thread -3", ".zst"),
    ("lz4 -1", ".lz4"),
    ("xz -T1 -6", ".xz"),
    ("zstd --single-thread -1", ".zst"),
    ("zstd --single-thread -15", ".zst"),
    ("zstd -T0 -3", ".zst"),
]:
    pack = [*options.split(), "-c", log]
    with NamedTemporaryFile(dir=".", suffix=suffix) as tmp:
        run(pack, stdout=tmp, check=True)
        size = Path(tmp.name).stat().st_size / 1_000_000
        unpack = [pack[0], "-dc", tmp.name]
        print(options, f"{size:.2f} MB", f"{size / mb:.1%}",
              f"{speed(pack):.1f} MB/s", f"{speed(unpack):.1f} MB/s")
```

내 PC의 같은 폴더에서 `python3 bench.py`를 실행합니다. 스크립트는 각 명령을 한 번 미리 실행한 뒤 시간을 세 번 잽니다. 명령을 시작하는 시간도 포함합니다. 한 줄에 압축 명령, 파일 크기, 압축률, 압축 속도, 해제 속도가 차례로 나옵니다.

1MB는 100만 바이트입니다. 압축률은 **압축한 크기를 원본 크기로 나눈 비율**입니다. 작을수록 잘 줄인 셈입니다. 압축과 해제 속도는 모두 원본 크기(MB)를 세 번 잰 시간의 가운뎃값(초)으로 나눕니다.

아래 표는 처음 발행할 때 실은 측정값입니다. 스레드 하나로 압축하고 각 명령의 실행 시간을 세 번 이상 재서 가운뎃값을 썼습니다. 스크립트가 마지막에 출력하는 zstd 설정 세 가지는 뒤에서 비교합니다.

| 압축 명령 | 크기 | 압축률 | 압축(MB/s) | 해제(MB/s) |
| --- | ---: | ---: | ---: | ---: |
| `gzip -n -6` | 4.00MB | 13.2% | 86 | 312 |
| `zstd --single-thread -3` | 4.28MB | 14.2% | 434 | 1,354 |
| `lz4 -1` | 6.84MB | 22.6% | 707 | 1,649 |
| `xz -T1 -6` | 2.49MB | 8.3% | 1.2 | 189 |

측정 환경은 Intel Core i7-12700H, Linux x86_64, Python 3.12.3입니다. 도구는 gzip 1.12, zstd 1.5.5, lz4 1.9.4, xz 5.4.5입니다. 로그 내용에 따라 크기와 속도가 달라집니다. 같은 컴퓨터에서도 다른 작업을 함께 실행하면 속도가 달라질 수 있습니다. [zstd 변경 이력](https://github.com/meta/zstd/blob/v1.6.0/CHANGELOG#L63-L75)에 따르면 1.5.7부터 레벨 3의 압축률과 명령줄 도구의 기본 스레드 설정이 바뀌어 새 버전에서는 숫자가 다를 수 있습니다.

## 같은 로그를 열 번 풀면 얼마나 걸릴까

어제 압축을 마쳤다면 오늘 아침에는 푸는 시간만 비교합니다. gzip으로 압축한 로그를 끝까지 열 번 풀면 약 969ms가 걸립니다. 원본 약 30.22MB를 해제 속도 312MB/s로 나누면 약 0.097초이고, 열 번이면 약 0.969초입니다.

```bars
title: 이미 압축한 로그 50만 줄을 열 번 푸는 시간
rows:
  - { t: gzip, v: 969, label: 969ms }
  - { t: zstd, v: 223, label: 223ms, tone: blue }
  - { t: lz4, v: 183, label: 183ms, tone: green }
  - { t: xz, v: 1599, label: "1,599ms", tone: orange }
foot: 위 표의 해제 속도로 계산한 예상 시간입니다. 검색 시간은 뺐습니다.
```

xz로 압축한 파일은 lz4로 압축한 파일보다 4.35MB 작습니다. 대신 열 번 풀 때 약 1.4초가 더 걸립니다.

새 로그를 보관할 방식을 고를 때는 처음 압축하는 시간도 더합니다. gzip은 압축에 약 351ms가 걸립니다. 열 번 푸는 시간까지 합치면 약 1,320ms입니다. 아래 표도 앞의 속도로 계산한 예상 시간입니다.

| 압축 설정 | 압축 한 번(ms) | 압축 한 번과 해제 열 번(ms) |
| --- | ---: | ---: |
| `gzip -n -6` | 351 | 1,320 |
| `zstd --single-thread -3` | 70 | 293 |
| `lz4 -1` | 43 | 226 |
| `xz -T1 -6` | 25,186 | 26,785 |

한 번 압축하고 열 번 풀면 zstd가 lz4보다 약 67ms 더 걸립니다. 대신 파일 하나에 2.56MB를 아낍니다.

## zstd 레벨을 올리면 풀 때도 느려질까

이 로그에서는 레벨을 1에서 15로 올려도 푸는 시간은 비슷했습니다. 압축 레벨은 속도와 크기 중 어디에 더 무게를 둘지 정하는 값입니다. zstd 1.5.5에서는 보통 1부터 19까지 고릅니다. 더 빠르게 압축하려면 `--fast`를 쓰고, 20부터 22까지 쓰려면 `--ultra`를 붙입니다.

| zstd 레벨(`--single-thread`) | 크기 | 압축(MB/s) | 해제(MB/s) |
| --- | ---: | ---: | ---: |
| 1 | 4.09MB | 560 | 1,316 |
| 3 | 4.28MB | 434 | 1,354 |
| 15 | 3.55MB | 3.6 | 1,227 |

레벨 1이 3보다 빠른데 파일도 더 작습니다. 레벨을 올릴 때마다 파일이 꼭 줄어들지는 않습니다. 레벨 15에서는 파일이 3.55MB로 줄었지만 압축 시간은 레벨 1의 약 156배입니다.

[gzip이 반복을 줄이는 과정](/posts/deflate/)에서처럼 zstd도 앞에서 복사해 올 부분을 찾습니다. 압축할 때는 어디서 얼마나 복사하면 더 짧게 적을 수 있을지 따져 봅니다. 풀 때는 파일에 적힌 위치와 길이를 따라가면 됩니다. **복사할 곳을 다시 찾을 필요가 없습니다.**

여러 CPU 코어에 일을 나눠 줄 수도 있습니다. 멀티스레드를 지원하는 zstd 1.5.5에서 `-T0`은 기본적으로 물리 코어 수에 맞춰 압축 스레드 수를 정합니다. 이 로그는 레벨 3에서 `--single-thread` 대신 `-T0`을 쓰니 압축 속도가 434MB/s에서 876MB/s로 올랐습니다. 파일 크기도 4.28MB에서 4.19MB로 줄었습니다.

## 어디서 기다리는지부터 봅니다

**오래 보관하고 좀처럼 열지 않는 로그**라면 xz로 압축해도 백업을 제때 마칠 수 있는지 봅니다. 시간이 빠듯하다면 zstd 레벨 1을 시험합니다. 이 로그 50만 줄을 압축하는 데 xz는 약 25초, zstd 레벨 1은 약 54ms가 걸립니다.

아침마다 여러 번 풀어 읽는 로그라면 lz4를 먼저 시험합니다. 보관할 파일이 많아 공간도 아껴야 한다면 zstd와 비교합니다. 열 번 대신 실제로 파일을 푸는 횟수를 넣어 계산합니다.

다른 사람에게 파일을 건넬 때는 받는 쪽에서 어떤 형식을 풀 수 있는지 먼저 확인합니다. 예를 들어 받는 쪽에 gzip만 있다면 이 로그는 4.00MB짜리 gzip 파일로 보냅니다.
