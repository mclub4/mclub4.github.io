---
title: "1KB짜리 JSON은 왜 따로 압축하면 덜 줄어들까"
description: "온도 기록 100건을 zstd로 한 건씩 압축할 때, 사전을 쓸 때, 한꺼번에 압축할 때의 크기를 재 봅니다."
category: cs
level: 3
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "한 건씩 따로 압축하면 센서 이름이 매번 같아도 앞 기록에서 복사할 수 없습니다."
  - "같은 센서의 기록으로 만든 사전을 양쪽이 미리 공유하니 첫 건이 756바이트에서 136바이트로 줄었습니다."
  - "이 기록은 100건을 한꺼번에 압축할 때 가장 작지만, 1초에 한 건씩 모으면 첫 건은 99초를 기다립니다."
tags: [zstd, 사전 압축, JSON, 압축률, Zstandard]
needs: [compression-tradeoff, deflate]
next: [gorilla-tsdb]
sources:
  - { t: "RFC 8878, Zstandard 프레임과 사전 형식", u: "https://www.rfc-editor.org/rfc/rfc8878.html#section-5" }
  - { t: "zstd 1.6.0 매뉴얼, 사전 학습과 사용법", u: "https://github.com/meta/zstd/blob/v1.6.0/programs/zstd.1.md" }
  - { t: "zstd 변경 이력, 1.5.4부터 사전 ID 표시", u: "https://github.com/meta/zstd/blob/v1.5.5/CHANGELOG#L18-L40" }
  - { t: "zstd 1.6.0 소스, 프레임 정보 출력", u: "https://github.com/meta/zstd/blob/v1.6.0/programs/fileio.c#L3807-L3836" }
  - { t: "zstd 1.6.0 소스, 복사 거리와 길이에 쓸 부호표 선택", u: "https://github.com/meta/zstd/blob/v1.6.0/lib/compress/zstd_compress_sequences.c#L157-L236" }
---

창고에 온도 센서가 40개 있습니다. 1초마다 센서 이름과 온도를 짝지어 한 줄짜리 JSON으로 보냅니다. 매번 바뀌는 건 온도와 일련번호뿐입니다. 길고 복잡한 센서 이름은 압축하면 거의 사라지지 않을까요?

## 이름만 해도 640바이트입니다

센서 이름 40개를 한 번만 뽑고 기록마다 온도를 바꿉니다. 앞의 1,000건으로 압축에 쓸 사전을 만듭니다. 뒤의 100건은 크기를 잴 때까지 따로 둡니다.

파이썬 3.12와 zstd 1.6.0이 설치된 리눅스 PC를 씁니다. 글에 실린 크기와 사전 번호는 처음 발행할 때 zstd 1.5.5로 잰 값입니다. 이후 [레벨 3 압축 방식과 사전 학습 방식이 바뀌어](https://github.com/meta/zstd/blob/v1.6.0/CHANGELOG#L50-L73) 1.6.0에서는 결과가 다를 수 있습니다. 내 PC의 Bash에서 빈 작업 폴더를 만들고 기록을 한 건씩 별도 파일로 저장합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
set -o noclobber &&
set -o pipefail &&
mkdir train test &&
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
    with Path(f'{folder}/{i}.json').open('x') as f:
        f.write(line)
PY
```

`set -o noclobber`는 `>`가 이미 있는 파일을 덮어쓰지 못하게 하고, `set -o pipefail`은 파이프 중간 명령의 실패도 결과에 반영합니다. 두 설정은 이 Bash 창을 닫을 때까지 남으므로 실습이 끝나면 `set +o noclobber +o pipefail`로 되돌립니다.

내 PC의 같은 폴더에서 1초 차이로 찍힌 두 줄의 앞부분을 봅니다. 아래는 이 글을 처음 발행할 때 실은 출력입니다.

```console
$ cut -c1-64 test/1000.json test/1001.json
{"room":"A","seq":1000,"temperature_c":{"NbrnTP3fAbnFbmOH":18.5,
{"room":"A","seq":1001,"temperature_c":{"NbrnTP3fAbnFbmOH":19.3,
```

첫 번째 센서의 온도가 18.5도에서 19.3도로 바뀌었습니다. 온도 앞에 붙은 `NbrnTP3fAbnFbmOH`가 센서 이름입니다. 하나에 16바이트씩, 이름 40개가 640바이트를 차지합니다.

내 PC에서 zstd 레벨 3으로 첫 파일을 압축합니다. `-c`로 압축한 내용을 표준 출력에 보내고 `wc -c`로 바이트 수를 셉니다. 원문에 실린 압축 전후의 크기입니다.

```console
$ wc -c < test/1000.json
1002
$ zstd -3c test/1000.json | wc -c
756
```

줄바꿈까지 1,002바이트로 약 1KB입니다. 압축해도 246바이트만 줄고 원본의 4분의 3이나 남았습니다.

## 같은 이름이 어디에 두 번 나올까

zstd는 같은 문자열을 다시 만나면 [복사할 위치와 길이](/posts/deflate/)만 적을 수 있습니다.

두 줄을 이어 놓고 둘째 줄의 `"temperature_c"`에서 잠깐 멈춰 봅니다. 거기서 첫 줄 길이인 1,002바이트만큼 거슬러 올라갑니다. 그 자리부터 36바이트를 복사하면 첫 센서의 온도 바로 앞까지 채울 수 있습니다.

```text
"temperature_c":{"NbrnTP3fAbnFbmOH":
```

그런데 첫째 줄만 놓고 보면 첫 센서 이름은 **딱 한 번** 나옵니다. 둘째 줄도 따로 압축하면 사정은 같습니다. 우리가 눈으로 찾은 반복은 두 줄에 걸쳐 있습니다.

zstd는 데이터를 프레임이라는 단위로 압축합니다. 각 프레임은 앞 프레임을 풀지 않고도 읽을 수 있습니다. 한 줄씩 프레임을 나누면 바로 앞줄에 나온 이름도 가져다 쓸 수 없습니다.

한 줄 안에서도 따옴표나 숫자처럼 자주 나오는 글자가 있습니다. zstd는 이런 글자에 짧은 부호를 붙여서도 크기를 줄일 수 있습니다.

## 첫 줄을 압축하기 전에 이름을 알려 주면 어떨까

비슷한 기록을 모아 자주 나오는 문자열을 파일에 담아 둡니다. 이 파일이 **사전**입니다. zstd는 사전의 내용이 첫 줄 바로 앞에 있다고 보고 거기서도 복사할 곳을 찾습니다. `--train`으로 만든 사전에는 글자와 복사 거리, 길이를 부호로 바꾸는 표도 들어 있습니다.

`--maxdict`로 사전 크기의 상한을 8,192바이트로 정합니다. 압축할 때는 `-D` 뒤에 사전 파일 이름을 적습니다. 내 PC의 작업 폴더에서 사전을 만들고 첫 파일을 다시 압축합니다. 아래는 원문에 실린 사전과 압축 파일의 크기입니다.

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

이번엔 따로 둔 100건을 세 가지 방법으로 압축합니다. 첫 두 명령은 zstd에 파일 이름을 100개 넘깁니다. 세 번째는 `cat`으로 원본 100개를 먼저 이어 붙입니다. 내 PC의 작업 폴더에서 압축한 뒤 `-lv`로 프레임 수를 확인합니다. 아래는 처음 발행할 때 실은 출력입니다.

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
title: 같은 센서의 온도 기록 100건을 zstd 1.5.5 레벨 3으로 압축한 크기
rows:
  - { t: 원본, v: 100200, label: "100,200 B" }
  - { t: 한 건씩, v: 75771, label: "75,771 B", tone: orange }
  - { t: 한 건씩 사전 사용, v: 13939, label: "13,939 B", tone: blue }
  - { t: 100건 한꺼번에, v: 11441, label: "11,441 B", tone: green }
foot: 사전은 받는 쪽에 이미 있어 전송 크기에서 뺐습니다.
```

사전도 한 번 보내야 한다면 몇 건부터 이득일까요? 사전 없이 보낼 때는 0바이트부터, 사전을 보낼 때는 사전 파일 크기부터 셉니다. 내 PC의 같은 폴더에서 첫 건부터 한 건씩 압축한 크기를 더합니다.

```bash
python3 - <<'PY'
from pathlib import Path
from subprocess import check_output

plain = 0
shared = Path('room.dict').stat().st_size
for n, path in enumerate(sorted(Path('test').glob('*.json')), 1):
    plain += len(check_output(['zstd', '-3c', path]))
    shared += len(check_output(['zstd', '-3c', '-D', 'room.dict', path]))
    print(n, plain, shared)
PY
```

왼쪽부터 건수, 사전 없이 보낸 바이트 수, 사전까지 보낸 바이트 수입니다. 아래 표는 처음 발행할 때 실은 측정값입니다. 두 경우 모두 한 건씩 압축했고 사전 크기 8,192바이트는 한 번만 더했습니다.

| 보낸 건수 | 사전 없이 | 사전 한 번 전송 |
| --- | ---: | ---: |
| 13건 | 9,810바이트 | 10,000바이트 |
| 14건 | 10,569바이트 | 10,136바이트 |
| 100건 | 75,771바이트 | 22,131바이트 |

13건을 보내면 사전을 쓴 쪽이 190바이트 더 큽니다. 이 실험에선 **14건째에** 처음으로 사전을 쓴 쪽이 더 작아집니다. 10,569바이트에서 10,136바이트를 빼면 433바이트를 아낀 셈입니다.

크기만 보면 한꺼번에 압축한 쪽이 가장 작습니다. 다만 1초에 한 건씩 100건을 모아 보내면 첫 건은 99초를 기다립니다. 창고 온도가 갑자기 올랐을 때 바로 경보를 울려야 한다면 한 건씩 보내는 편이 낫습니다.

## 풀 때는 어느 사전을 쓸까

zstd 1.5.4부터 `-lv`로 프레임에 적힌 사전 번호(`DictID`)를 볼 수 있습니다. 내 PC의 작업 폴더에서 번호를 확인하고 사전 없이 한 번, 사전을 주고 한 번 풀어 봅니다. 사전 번호와 해제 결과는 원문에 실린 값입니다.

```console
$ zstd -lv one.zst 2>&1 | grep DictID
DictID: 1094353236
$ zstd -dc one.zst > /dev/null
one.zst : Decoding error (36) : Dictionary mismatch
$ zstd -dc -D room.dict one.zst | cmp - test/1000.json && echo OK
OK
```

프레임에 적힌 번호는 사전 파일을 고르는 데 씁니다. 번호만으로는 사전 내용을 알 수 없습니다. 그래서 사전 없이 풀면 `Dictionary mismatch`가 뜹니다.

압축할 때 쓴 `room.dict`를 주고 풀면 `cmp`가 원본과 한 바이트씩 비교합니다. 두 파일이 같으면 뒤의 `echo`가 `OK`를 찍습니다.

## 센서 이름을 바꾸면 어떻게 될까

측정용 100건에서 센서 이름의 대소문자만 바꿉니다. 온도와 이름 길이, JSON 형식은 그대로입니다. 내 PC의 작업 폴더에서 원본은 남겨 두고 바꾼 기록을 `test-changed`에 따로 씁니다.

```bash
python3 - <<'PY'
import json
from pathlib import Path

out = Path('test-changed')
out.mkdir()
for path in Path('test').glob('*.json'):
    event = json.loads(path.read_text())
    temps = event['temperature_c']
    event['temperature_c'] = {s.swapcase(): t for s, t in temps.items()}
    with (out / path.name).open('x') as f:
        f.write(json.dumps(event, separators=(',', ':')) + '\n')
PY
```

내 PC의 같은 폴더에서 옛 사전을 쓸 때와 뺄 때의 크기를 잽니다. 처음 발행할 때 실은 출력에서 폴더 이름과 비교 순서만 바꿨습니다.

```console
$ zstd -3c -D room.dict test-changed/*.json | wc -c
84627
$ zstd -3c test-changed/*.json | wc -c
75823
```

옛 사전을 빼니 100건이 **8,804바이트** 줄었습니다. 첫 센서 이름부터 `Nbrn`이 `nBRN`으로 바뀌었습니다. 바이트가 달라서 옛 이름을 통째로 복사할 수 없습니다.

앞에서 본 사전 번호는 65,535보다 커서 [프레임마다 4바이트](https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1.1.3)를 차지합니다. 100건에 400바이트이니 번호만으로는 차이를 설명할 수 없습니다.

옛 사전의 부호표를 다시 쓰면 새 이름에 자주 나오는 글자에 긴 부호가 붙을 수 있습니다. 짧은 부분만 여러 번 복사하면 매번 거리와 길이를 적는 데도 비트가 듭니다. 어느 쪽이 얼마나 영향을 줬는지는 전체 크기만으로 알 수 없습니다. 프레임마다 어떤 부호표를 썼는지, 복사 거리와 길이에 몇 비트를 썼는지 따로 재야 합니다.

새 사전을 쓸지 정할 때도 학습에 쓰지 않은 기록을 따로 둡니다. 같은 기록을 새 사전으로 압축한 크기와 사전 없이 압축한 크기를 비교합니다.

> [!WARNING]
> 사전 파일을 잃으면 그 사전으로 압축한 기록을 풀 수 없습니다. 사전은 버전마다 다른 번호를 붙여 따로 보관합니다. 받는 쪽에 새 사전을 먼저 배포한 뒤 보내는 쪽을 바꿉니다. 백업에 그 번호를 쓰는 기록이 남아 있다면 옛 사전도 함께 보관합니다.
