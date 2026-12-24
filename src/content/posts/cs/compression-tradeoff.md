---
title: "로그를 압축할 때 gzip, zstd, lz4, xz 중 뭘 쓸까"
description: "같은 로그 50만 줄로 압축한 크기와 압축 속도, 해제 속도를 재고 보관할 때와 자주 읽을 때의 차이를 살펴봅니다."
category: cs
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "이 로그는 xz로 압축했을 때 가장 작았고, lz4로 압축하고 풀 때 가장 빨랐습니다."
  - "같은 파일을 여러 번 읽는다면 압축 속도보다 해제 속도를 먼저 봅니다."
  - "파일을 받을 쪽에 어떤 도구가 있는지 모르면 널리 쓰이는 gzip이 무난합니다."
tags: [압축률, gzip, zstd, lz4, xz]
needs: [deflate]
next: [zstd-dictionary, http-compression]
sources:
  - { t: "Zstandard 1.5.5 매뉴얼, 압축 레벨과 스레드 옵션", u: "https://github.com/facebook/zstd/blob/v1.5.5/programs/zstd.1.md" }
  - { t: "RFC 8878, Zstandard의 복사 위치와 길이", u: "https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1.3.2" }
  - { t: "Apache Kafka, 메시지 묶음과 압축 방식", u: "https://kafka.apache.org/40/configuration/producer-configs/" }
  - { t: "OpenZFS, 파일 시스템 압축 단위와 방식", u: "https://openzfs.github.io/openzfs-docs/Basic%20Concepts/Data%20Storage/Compression.html" }
  - { t: "RFC 9110, Accept-Encoding으로 응답 형식 고르기", u: "https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.3" }
---

어제 쌓인 접속 로그를 압축해 둡니다. 오래 보관하려면 파일이 작을수록 좋습니다. 그런데 오늘 아침부터 응답이 늦은 요청을 찾느라 같은 파일을 벌써 열 번이나 풀었습니다. 그래도 가장 작게 압축하는 편이 좋을까요?

## 로그 50만 줄을 네 가지로 압축해 봅니다

요청마다 상품 번호와 응답 시간이 달라지는 로그를 만듭니다. 아래 코드를 `make.py`로 저장합니다.

```python
from random import Random

r = Random(42)
for i in range(500000):
    item = r.randrange(10000)
    ms = r.randrange(500)
    print(f"ts={i} method=GET path=/items/{item} status=200 time_ms={ms}")
```

```console
$ python3 make.py > access.log
$ head -2 access.log
ts=0 method=GET path=/items/1824 status=200 time_ms=12
ts=1 method=GET path=/items/4506 status=200 time_ms=125
$ wc -c access.log
30222871 access.log
$ gzip -n -6 -c access.log | wc -c
3997099
$ zstd --single-thread -3 -c access.log | wc -c
4277589
```

`-c`로 압축한 내용을 표준 출력에 보내고 `wc -c`로 바이트 수를 셌습니다. gzip 쪽이 약 28만 바이트 작습니다. 이번에는 풀 때 얼마나 걸리는지도 재 봅니다.

1MB는 100만 바이트로 잡았습니다. 표의 압축률은 **압축한 크기를 원본 크기로 나눈 비율**입니다. 작을수록 잘 줄인 셈입니다. 두 속도 모두 원본 크기인 30.22MB를 작업에 걸린 초로 나눠 구했습니다.

| 압축 명령 | 크기 | 압축률 | 압축(MB/s) | 해제(MB/s) |
| --- | ---: | ---: | ---: | ---: |
| `gzip -n -6` | 4.00MB | 13.2% | 86 | 312 |
| `zstd --single-thread -3` | 4.28MB | 14.2% | 434 | 1,354 |
| `lz4 -1` | 6.84MB | 22.6% | 707 | 1,649 |
| `xz -T1 -6` | 2.49MB | 8.3% | 1.2 | 189 |

Intel Core i7-12700H에서 Linux x86_64와 Python 3.12.3으로 쟀습니다. 도구는 gzip 1.12, zstd 1.5.5, lz4 1.9.4, xz 5.4.5입니다. 압축에는 스레드를 하나씩 썼습니다.

표의 명령에 `-c`를 붙여 결과를 `/dev/null`로 보냈습니다. 미리 압축해 둔 파일을 `-dc`로 풀 때도 결과를 같은 곳에 보냈습니다. 각 명령을 한 번씩 미리 실행했습니다. 그 뒤로는 실행 시간을 세 번 이상 재서 가운뎃값을 썼습니다. 명령을 시작하는 데 걸린 시간도 포함했습니다. 로그 내용과 기계에 따라 크기와 속도는 달라집니다. 같은 컴퓨터에서도 다른 작업을 함께 실행하면 속도가 크게 달라질 수 있습니다.

## 가장 빨리 압축한 파일이 가장 큽니다

```bars
title: 로그 50만 줄을 압축한 크기
rows:
  - { t: gzip, v: 4.00, label: 4.00MB }
  - { t: zstd, v: 4.28, label: 4.28MB, tone: blue }
  - { t: lz4, v: 6.84, label: 6.84MB, tone: green }
  - { t: xz, v: 2.49, label: 2.49MB, tone: orange }
```

```bars
title: 1초에 압축하는 원본 크기
scale: log
rows:
  - { t: gzip, v: 86, label: 86MB/s }
  - { t: zstd, v: 434, label: 434MB/s, tone: blue }
  - { t: lz4, v: 707, label: 707MB/s, tone: green }
  - { t: xz, v: 1.2, label: 1.2MB/s, tone: orange }
foot: 속도 차이가 커서 같은 간격마다 값이 같은 배수로 늘어나는 로그 눈금을 썼습니다.
```

lz4의 압축 속도는 707MB/s로 가장 빨랐습니다. 대신 lz4로 압축한 파일이 네 가지 중 가장 컸습니다. 아침에 같은 로그를 열 번 풀어 읽는다면 어떨까요?

```bars
title: 같은 로그를 열 번 풀 때의 예상 시간
rows:
  - { t: gzip, v: 969, label: 969ms }
  - { t: zstd, v: 223, label: 223ms, tone: blue }
  - { t: lz4, v: 183, label: 183ms, tone: green }
  - { t: xz, v: 1598, label: "1,598ms", tone: orange }
foot: 한 번 푸는 시간의 가운뎃값에 10을 곱했습니다. 검색 시간은 뺐습니다.
```

xz로 압축한 파일은 lz4로 압축한 파일보다 4.35MB 작습니다. 대신 열 번 풀 때 약 1.4초가 더 걸립니다. gzip과 zstd로 압축한 파일은 크기가 비슷합니다. 그래도 열 번 풀 때는 gzip이 zstd보다 0.7초 넘게 더 걸립니다.

## zstd 레벨을 올리면 풀 때도 느려질까

압축 레벨은 속도와 크기 중 어디에 더 무게를 둘지 정하는 값입니다. zstd는 보통 1부터 19까지 고를 수 있습니다. 더 빠르게 압축하려면 `--fast`를 쓰고, 20부터 22까지 쓰려면 `--ultra`를 붙입니다.

| zstd 레벨 | 크기 | 압축(MB/s) | 해제(MB/s) |
| --- | ---: | ---: | ---: |
| 1 | 4.09MB | 560 | 1,316 |
| 3 | 4.28MB | 434 | 1,354 |
| 15 | 3.55MB | 3.6 | 1,227 |

눈에 띄는 곳이 두 군데입니다. 먼저 레벨 1이 3보다 빠른데 파일도 더 작습니다. 레벨을 한 칸 올릴 때마다 파일이 꼭 줄어들지는 않습니다.

다음은 레벨 15입니다. 레벨을 1에서 15로 올리니 압축 시간이 약 150배로 늘었습니다. 그런데 두 레벨 모두 압축을 푸는 데 걸린 시간은 비슷했습니다.

[gzip이 반복을 줄이는 과정](/posts/deflate/)에서처럼 zstd도 앞에서 복사해 올 부분을 찾습니다. 압축할 때는 어디서 얼마나 복사하면 더 짧게 적을 수 있을지 따져 봅니다. 풀 때는 파일에 적힌 위치와 길이를 따라가면 됩니다. **복사할 곳을 다시 찾을 필요가 없습니다.**

압축 시간을 줄이려면 여러 CPU 코어에 일을 나눠 줄 수도 있습니다. zstd 1.5.5에서 `-T0`은 물리 코어 수를 감지해 압축 스레드 수를 정합니다. 레벨 3에서 `--single-thread`를 `-T0`으로 바꿔 봤습니다. 압축 속도가 434MB/s에서 876MB/s로 올랐습니다. 파일 크기도 4.28MB에서 4.19MB로 줄었습니다.

## 어디서 기다리는지부터 봅니다

**백업을 오래 보관할 때**는 xz로 압축해도 정해진 시간 안에 백업을 마칠 수 있는지 봅니다. 이 로그를 xz로 압축하는 데만 약 25초가 걸렸습니다. 백업이 끝나기 전에 다음 작업이 시작된다면 zstd로 바꿔 봅니다. 압축 레벨을 낮춰 가며 압축 시간을 잽니다. 다른 사람에게 파일을 건넬 때는 받는 쪽에서 쉽게 풀 수 있는 gzip이 무난합니다.

실시간으로 로그를 보낼 때는 압축과 전송 중 어디서 밀리는지 봅니다. 압축이 늦어 로그가 쌓이면 lz4를 먼저 시험합니다. 회선이 꽉 찼다면 전송량을 더 줄이는 zstd가 유리할 수 있습니다.

메시지 큐에서는 같은 내용을 몇 군데서 읽는지도 셉니다. 예를 들어 Kafka에 한 번 보낸 로그를 검색 서비스와 통계 서비스가 각각 풀어 읽습니다. 이때는 양쪽에서 드는 해제 시간을 합쳐 봅니다. Kafka는 메시지를 묶어서 압축하니 실제로 보내는 묶음 크기로 비교합니다.

파일 시스템도 압축 단위가 다릅니다. OpenZFS는 파일을 레코드라는 단위로 나눠 압축합니다. 자주 읽는 파일이라면 lz4와 zstd로 각각 저장해 봅니다. 디스크에서 읽는 시간까지 합쳐야 어느 쪽이 빨리 열리는지 알 수 있습니다.

웹 응답을 압축할 때는 먼저 요청의 `Accept-Encoding`을 봅니다. 클라이언트가 받을 수 있는 압축 방식을 적는 헤더입니다. `Accept-Encoding: gzip, zstd`라면 둘 다 쓸 수 있습니다. `gzip;q=0`처럼 선호도가 0인 방식은 빼고 고릅니다.
