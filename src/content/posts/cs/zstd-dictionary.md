---
title: "1KB짜리 JSON은 왜 따로 압축하면 덜 줄어들까"
description: "온도 기록 100건을 zstd로 한 건씩 압축할 때, 사전을 쓸 때, 한꺼번에 압축할 때의 크기를 재 봅니다."
category: cs
level: 3
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "한 건씩 따로 압축하면 앞서 보낸 기록에서 센서 이름을 복사할 수 없습니다."
  - "비슷한 기록으로 zstd 사전을 만들어 두니 한 건을 압축한 크기가 756바이트에서 136바이트로 줄었습니다."
  - "여러 건을 모아서 압축해도 되지만, 첫 건은 나머지가 올 때까지 기다려야 합니다."
tags: [zstd, 사전 압축, JSON, 압축률, Zstandard]
needs: [compression-tradeoff]
next: [gorilla-tsdb]
sources:
  - { t: "RFC 8878, Zstandard 프레임과 사전 형식", u: "https://www.rfc-editor.org/rfc/rfc8878.html" }
  - { t: "zstd 1.5.5 매뉴얼, 사전 학습과 사용법", u: "https://github.com/meta/zstd/blob/v1.5.5/programs/zstd.1.md" }
  - { t: "zstd 변경 이력, 1.5.4부터 사전 ID 표시", u: "https://github.com/meta/zstd/blob/v1.5.5/CHANGELOG#L18-L40" }
  - { t: "Apache Kafka, 생산자의 묶음 단위 압축", u: "https://kafka.apache.org/41/configuration/producer-configs/" }
  - { t: "sqlite-zstd, SQLite에서 사전으로 행별 압축하기", u: "https://github.com/phiresky/sqlite-zstd" }
---

창고에 온도 센서가 40개 있습니다. 1초마다 센서 이름과 온도를 한 줄짜리 JSON으로 묶어 보냅니다. 매번 바뀌는 건 온도와 일련번호뿐입니다. 길고 복잡한 센서 이름은 압축하면 쏙 빠지지 않을까요?

## 이름만 해도 640바이트입니다

실험용으로 만든 온도 기록을 한 건씩 파일에 담았습니다. 1초 차이로 찍힌 두 줄의 앞부분을 봅니다. 아래 사전 학습 예제에 이 파일을 만드는 코드가 있습니다.

```console
$ cut -c1-64 test/1000.json test/1001.json
{"room":"A","seq":1000,"temperature_c":{"NbrnTP3fAbnFbmOH":18.5,
{"room":"A","seq":1001,"temperature_c":{"NbrnTP3fAbnFbmOH":19.3,
```

첫 번째 센서의 온도가 18.5도에서 19.3도로 바뀌었습니다. 온도 앞에 붙은 `NbrnTP3fAbnFbmOH`가 센서 이름입니다. 하나에 16바이트씩, 이름 40개가 640바이트를 차지합니다.

zstd로 첫 파일을 압축하기 전과 후의 크기를 재 봅니다. 압축 레벨은 3으로 맞췄습니다.

```console
$ wc -c < test/1000.json
1002
$ zstd -3c test/1000.json | wc -c
756
```

1,002바이트에서 246바이트 줄었습니다. 이름만 빼도 절반 아래로 내려갈 텐데, 왜 원본의 4분의 3이나 남았을까요?

## 같은 이름이 어디에 두 번 나올까

zstd는 같은 문자열을 다시 만나면 [복사할 위치와 길이](/posts/compression-tradeoff/)만 적을 수 있습니다.

두 줄을 이어 놓고 둘째 줄의 `"temperature_c"`에서 잠깐 멈춰 봅니다. 거기서 첫 줄 길이인 1,002바이트만큼 거슬러 올라갑니다. 그 자리부터 36바이트를 복사하면 첫 센서의 온도 바로 앞까지 채울 수 있습니다.

```text
"temperature_c":{"NbrnTP3fAbnFbmOH":
```

그런데 첫째 줄만 놓고 보면 첫 센서 이름은 **딱 한 번** 나옵니다. 둘째 줄도 따로 압축하면 사정은 같습니다. 우리가 눈으로 찾은 반복은 두 줄에 걸쳐 있습니다.

zstd는 데이터를 프레임이라는 단위로 압축합니다. 각 프레임은 앞 프레임을 풀지 않고도 읽을 수 있습니다. 한 줄씩 프레임을 나누면 바로 앞줄에 나온 이름도 가져다 쓸 수 없습니다.

그렇다면 한 줄에서도 어떻게 246바이트나 줄었을까요? 이름 전체가 달라도 따옴표나 숫자처럼 자주 나오는 글자가 있습니다. zstd는 이런 글자에 짧은 부호를 붙여서도 크기를 줄입니다.

## 첫 줄을 압축하기 전에 이름을 알려 주면 어떨까

비슷한 기록을 모아 자주 나오는 문자열을 파일에 담아 둡니다. 이 파일이 **사전**입니다. zstd는 사전의 내용이 첫 줄 바로 앞에 있다고 보고 거기서도 복사할 곳을 찾습니다. 앞서 말한 짧은 부호를 찾는 표도 사전에 들어 있습니다.

실험에 쓴 파일은 빈 디렉터리에서 아래처럼 만들 수 있습니다. 파이썬으로 센서 이름 40개를 한 번만 뽑고 기록마다 온도를 바꿉니다. 앞의 1,000건으로 사전을 만들고, 뒤의 100건은 크기를 잴 때까지 따로 둡니다.

```bash
mkdir train test
python3 - <<'PY'
import json, random, string
from pathlib import Path

rng = random.Random(42)
chars = string.ascii_letters + string.digits
sensors = [''.join(rng.choices(chars, k=16)) for _ in range(40)]
for i in range(1100):
    folder = 'train' if i < 1000 else 'test'
    temps = {s: rng.randint(180, 260) / 10 for s in sensors}
    event = {'room': 'A', 'seq': i, 'temperature_c': temps}
    line = json.dumps(event, separators=(',', ':')) + '\n'
    Path(f'{folder}/{i}.json').write_text(line)
PY
```

zstd 1.5.5에서 `--train`으로 사전을 학습합니다. `--maxdict`로 사전 크기의 상한을 8,192바이트로 정했습니다. 압축할 때는 `-D` 뒤에 사전 파일 이름을 적습니다.

```console
$ zstd -q --train train/*.json --maxdict=8192 -o room.dict
$ wc -c room.dict
8192 room.dict
$ zstd -3c -D room.dict test/1000.json > one.zst
$ wc -c < one.zst
136
```

아까 756바이트였던 한 건이 136바이트가 됐습니다. 원본의 약 14%만 남은 셈입니다. 사전에 있는 이름을 가져다 쓸 수 있으니 다음 측정값이 올 때까지 기다릴 필요가 없습니다.

## 100건을 모아서 보내면 얼마나 줄어들까

이번엔 따로 둔 100건을 세 가지 방법으로 압축합니다. 첫 두 명령은 zstd에 파일 이름을 100개 넘깁니다. 세 번째는 `cat`으로 원본 100개를 먼저 이어 붙입니다. `-lv`로 각 파일에 프레임이 몇 개 들었는지 확인합니다.

```console
$ zstd -3c test/*.json > each.zst
$ zstd -3c -D room.dict test/*.json > dict.zst
$ cat test/*.json | zstd -3c > all.zst
$ zstd -lv each.zst dict.zst all.zst 2>&1 | grep -E 'zst|Frames|Compressed Size'
each.zst
# Zstandard Frames: 100
Compressed Size: 74.0 KiB (75771 B)
dict.zst
# Zstandard Frames: 100
Compressed Size: 13.6 KiB (13939 B)
all.zst
# Zstandard Frames: 1
Compressed Size: 11.2 KiB (11441 B)
```

`Frames` 줄을 보세요. `each.zst`와 `dict.zst`는 파일 하나에 프레임이 100개씩 들었습니다. `all.zst`만 프레임이 하나입니다. **압축하기 전에** 이어 붙여야 둘째 줄부터 앞줄을 가리킬 수 있습니다.

```bars
title: 온도 기록 100건의 크기
rows:
  - { t: 원본, v: 100200, label: "100,200 B" }
  - { t: 한 건씩, v: 75771, label: "75,771 B", tone: orange }
  - { t: 한 건씩 사전 사용, v: 13939, label: "13,939 B", tone: blue }
  - { t: 100건 한꺼번에, v: 11441, label: "11,441 B", tone: green }
foot: 받는 쪽에 사전이 이미 있을 때의 크기입니다.
```

사전도 한 번 보내야 한다면 몇 건부터 이득일까요? 한 건씩 압축한 두 경우를 놓고 사전을 쓴 쪽에만 8,192바이트를 더해 봅니다.

| 보낸 건수 | 사전 없이 | 사전 파일 포함 |
| --- | ---: | ---: |
| 13건 | 9,810바이트 | 10,000바이트 |
| 14건 | 10,569바이트 | 10,136바이트 |
| 100건 | 75,771바이트 | 22,131바이트 |

이 실험에선 **14건째부터** 사전을 쓴 쪽이 더 작습니다.

크기만 보면 한꺼번에 압축한 쪽이 가장 작습니다. 다만 1초에 한 건씩 100건을 모아 보내면 첫 건은 99초를 기다립니다. 창고 온도가 갑자기 올랐을 때 바로 경보를 울려야 한다면 한 건씩 보내는 편이 낫습니다.

Kafka처럼 메시지를 묶어서 압축하는 큐에서는 첫 메시지가 얼마나 기다리는지도 잽니다. SQLite 확장인 `sqlite-zstd`는 사전을 공유하면서 데이터베이스의 각 행을 따로 압축합니다.

## 풀 때는 어느 사전을 쓸까

처음 압축한 `one.zst`를 풀어 봅니다. zstd 1.5.4부터 `-lv`로 프레임에 적힌 사전 번호(`DictID`)를 볼 수 있습니다.

```console
$ zstd -lv one.zst 2>&1 | grep DictID
DictID: 1094353236
$ zstd -dc one.zst > /dev/null
one.zst : Decoding error (36) : Dictionary mismatch
$ zstd -dc -D room.dict one.zst | cmp - test/1000.json && echo OK
OK
```

프레임에 적힌 번호는 사전 파일을 고르는 데 씁니다. 번호만으로는 사전 내용을 알 수 없습니다. 그래서 사전 없이 풀면 `Dictionary mismatch`가 뜹니다.

이번에는 압축할 때 쓴 `room.dict`를 주고 풀었습니다. `cmp`로 원본과 비교했더니 `OK`가 찍혔습니다. 한 바이트도 다르지 않다는 뜻입니다.

## 센서 이름을 바꾸면 어떻게 될까

측정용 100건에서 센서 이름의 대소문자만 바꿔 봅니다. 위 코드의 `for i in range(1100):` 바로 아래에 두 줄을 넣고 파이썬 부분만 다시 실행합니다.

```python
    if i == 1000:
        sensors = [s.swapcase() for s in sensors]
```

온도와 이름 길이, JSON 형식은 그대로입니다. 처음에 만든 사전이 여전히 도움이 될까요?

```console
$ zstd -3c test/*.json | wc -c
75823
$ zstd -3c -D room.dict test/*.json | wc -c
84627
```

예전 사전을 쓰자 오히려 8,804바이트 늘었습니다. 첫 센서 이름부터 `Nbrn`이 `nBRN`으로 바뀌었습니다. 사람은 같은 센서인 줄 알아도 zstd는 바이트가 일치해야 복사할 수 있습니다.

센서가 바뀌면 최근 기록으로 사전을 새로 학습해 봅니다. 학습에 쓰지 않은 기록을 골라 옛 사전과 새 사전으로 각각 압축합니다. 이때 사전 없이 압축한 크기도 함께 재야 사전을 계속 쓸지 판단할 수 있습니다.

> [!WARNING]
> 사전 파일을 잃으면 그 사전으로 압축한 기록을 풀 수 없습니다. 사전은 버전마다 다른 번호를 붙여 따로 보관합니다. 받는 쪽에 새 사전을 먼저 배포한 뒤 보내는 쪽을 바꿉니다. 백업에 그 번호를 쓰는 기록이 남아 있다면 옛 사전도 함께 보관합니다.
