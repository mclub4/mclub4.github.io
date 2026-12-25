---
title: "이미지에서 파일을 지워도 용량이 줄지 않는 이유"
description: "100MB짜리 파일을 언제 지우느냐에 따라 Docker 이미지에 남는 내용이 달라집니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "한 RUN에서 만든 파일을 같은 빌드 단계의 다음 RUN에서 지우면 위층에 삭제 표시가 생기고 아래층에는 원본이 남습니다."
  - "새 임시 파일은 만든 RUN 안에서 지웁니다."
  - "빌드 도구까지 덜어 내려면 실행에 필요한 파일만 새 이미지로 복사합니다."
tags: [Docker, Dockerfile, 이미지 레이어, whiteout, BuildKit]
needs: [container-is-a-process]
next: [image-digest]
sources:
  - { t: "OCI 이미지 표준 1.1.1의 파일 변경과 삭제 표시", u: "https://github.com/opencontainers/image-spec/blob/v1.1.1/layer.md" }
  - { t: "Docker의 이미지 이력과 크기", u: "https://docs.docker.com/reference/cli/docker/image/history/" }
  - { t: "Dockerfile의 COPY와 RUN", u: "https://docs.docker.com/reference/dockerfile/" }
  - { t: "Docker 빌드 캐시를 잘 쓰는 순서", u: "https://docs.docker.com/build/cache/optimize/" }
  - { t: "Docker 이미지와 그 레이어를 tar로 내보내기", u: "https://docs.docker.com/reference/cli/docker/image/save/" }
---

Docker 이미지가 커서 안을 살펴보니 다 쓴 설치 파일이 들어 있습니다. 맨 끝에 `RUN rm /tmp/setup`을 넣고 다시 만듭니다. 컨테이너를 띄워 보면 설치 파일은 사라졌습니다. 그런데 이미지 크기는 거의 그대로입니다.

## 100MB짜리 파일을 만들었다가 지워 봅니다

Docker가 이미지를 만들 때 읽는 작업 지시서가 Dockerfile입니다. 그 안에서 셸 명령을 실행하는 줄이 `RUN`입니다. 이번 실습에는 Linux 컨테이너를 빌드할 수 있는 Docker와 Python 3가 필요합니다.

내 PC의 Bash에서 빈 작업 폴더를 만듭니다. 이후 명령은 같은 터미널에서 실행합니다. 폴더를 만들거나 옮기지 못하면 거기서 멈추고 경로가 찍히지 않습니다.

```bash
work=$(mktemp -d) && cd "$work" && pwd
```

마지막에 나온 경로에 아래 두 파일을 각각 `split`과 `joined`라는 이름으로 저장합니다.

먼저 `split`입니다. `dd`로 무작위 데이터를 100만 바이트씩 100번 씁니다. `iflag=fullblock`은 한 번에 덜 읽어도 한 블록을 채우게 합니다. 다음 `RUN`에서 그 파일을 지웁니다.

```dockerfile
FROM alpine:3.25.1
RUN dd if=/dev/urandom of=/tmp/data iflag=fullblock bs=1000000 count=100
RUN rm /tmp/data
```

`joined`에서는 두 명령을 `&&`로 잇습니다. 파일을 다 쓰면 같은 `RUN` 안에서 바로 지웁니다.

```dockerfile
FROM alpine:3.25.1
RUN dd if=/dev/urandom of=/tmp/data iflag=fullblock bs=1000000 count=100 && rm /tmp/data
```

내 PC의 작업 폴더에서 두 이미지를 만듭니다. `layers:split`과 `layers:joined`는 실습용 태그입니다. 이미 쓰는 태그라면 아래 예시 전체에서 다른 이름으로 바꿉니다. `--load`는 빌드한 이미지를 내 PC의 이미지 목록에 넣으라는 옵션입니다.

```bash
(
  set -e
  docker build --load -f split -t layers:split .
  docker build --load -f joined -t layers:joined .
)
```

내 PC에서 두 이미지의 크기를 비교합니다. Docker의 `Size` 값을 읽어 `split`이 더 클 때만 Bash가 한 줄을 출력하는 예시입니다.

```console
$ split=$(docker image inspect --format '{{.Size}}' layers:split)
$ joined=$(docker image inspect --format '{{.Size}}' layers:joined)
$ [ "$split" -gt "$joined" ] && echo 'split > joined'
split > joined
```

내 PC에서 두 이미지의 작업 이력을 봅니다. Docker 공식 문서의 `CreatedBy` 형식에서 두 명령만 추린 예시입니다.

```console
$ pattern='dd .*count=100( && rm /tmp/data)?|rm /tmp/data'
$ docker history --no-trunc --format '{{.CreatedBy}}' layers:split | grep -oE "$pattern"
rm /tmp/data
dd if=/dev/urandom of=/tmp/data iflag=fullblock bs=1000000 count=100
$ docker history --no-trunc --format '{{.CreatedBy}}' layers:joined | grep -oE "$pattern"
dd if=/dev/urandom of=/tmp/data iflag=fullblock bs=1000000 count=100 && rm /tmp/data
```

`docker history`는 나중에 한 일을 위에 보여 줍니다. `split`에서는 `rm` 바로 아래에 `dd`가 있습니다. `joined`에서는 두 명령이 한 줄에 나옵니다.

## 아래층에 있는 파일은 그대로 둡니다

Docker는 `RUN`이 끝나면 실행 전과 비교해 어떤 파일이 바뀌었는지 기록합니다. 이렇게 변경 내역을 담은 층을 **레이어**라고 합니다. 이미 만든 레이어는 고칠 수 없습니다.

여러 파일을 하나로 묶는 형식을 tar라고 합니다. OCI 이미지 표준은 레이어를 tar로 묶을 때 삭제를 어떻게 표시할지 정합니다. 아래층의 파일 하나를 지웠다면 위층의 같은 폴더에 빈 파일을 넣습니다. 이름은 원래 파일 이름 앞에 `.wh.`를 붙여 짓습니다. 이 삭제 표시를 **whiteout**이라고 합니다.

```layers
title: split의 레이어별 tar에 담긴 tmp 디렉터리
layers:
  - t: 두 번째 RUN
    d: 삭제 표시
    items: [".wh.data"]
    tone: orange
  - t: 첫 번째 RUN
    d: 파일 본문
    items: ["data · 100MB"]
    tone: blue
  - t: FROM alpine
    d: 두 이미지가 함께 쓰는 층
foot: 층을 합쳐서 보면 /tmp에 data도 .wh.data도 보이지 않습니다.
```

`split`에서 `rm`을 실행해도 아래층의 100MB는 그대로입니다. 반면 `joined`는 `RUN`을 시작할 때도 끝낼 때도 `/tmp/data`가 없습니다. 파일 본문도 삭제 표시도 남길 일이 없습니다.

## 지운 파일을 다시 읽을 수 있을까

`docker save`로 이미지를 내보내면 각 레이어를 따로 열어 볼 수 있습니다. 내보낸 tar 파일에서 [`manifest.json`](https://github.com/moby/docker-image-spec/blob/v1.3.1/spec.md#combined-image-json--filesystem-changeset-format)을 열면 각 레이어의 파일 경로가 아래층부터 차례로 나옵니다.

같은 작업 폴더에 아래 코드를 `check.py`로 저장합니다. 두 이미지에서 각각 `tmp/data`와 삭제 표시를 찾습니다. 일치하는 파일은 내용을 직접 읽어 바이트 수를 셉니다. 같은 레이어에서 찾은 파일은 한 줄에 모아 표시합니다.

```python
import json
import tarfile

for tag in ("split", "joined"):
    print(tag)
    with tarfile.open(tag + ".tar") as image:
        manifest = json.load(image.extractfile("manifest.json"))
        for path in manifest[0]["Layers"]:
            with tarfile.open(fileobj=image.extractfile(path)) as layer:
                found = []
                for entry in layer:
                    name = entry.name.lstrip("./")
                    if name in ("tmp/data", "tmp/.wh.data"):
                        size = len(layer.extractfile(entry).read())
                        found.extend([name, size])
                if found:
                    print("  레이어", *found)
```

내 PC의 작업 폴더에서 실행합니다. 아래는 OCI의 삭제 표시 규칙과 위 코드의 출력 형식을 따른 예시입니다.

```console
$ docker save -o split.tar layers:split
$ docker save -o joined.tar layers:joined
$ python3 check.py
split
  레이어 tmp/data 100000000
  레이어 tmp/.wh.data 0
joined
```

`split`의 아래층에서 읽은 양은 100만 바이트에 100을 곱한 1억 바이트(100MB)입니다. 위층의 삭제 표시는 빈 파일이라 0바이트입니다. `joined` 아래에는 두 이름 모두 나오지 않습니다.

실습이 끝나면 같은 터미널에서 실습 이미지와 100MB가 넘는 tar 파일을 지웁니다.

```bash
docker image rm layers:split layers:joined
rm "$work/split.tar" "$work/joined.tar"
```

> [!WARNING]
> 비밀번호가 든 파일을 `COPY`로 넣고 다음 줄에서 지우면 이미지를 받은 누구나 아래층에서 읽을 수 있습니다. 이미 배포했다면 비밀번호부터 바꿉니다.

빌드할 때만 필요한 비밀번호는 Docker의 빌드 도구인 BuildKit에 secret으로 넘깁니다. `auth`라는 secret을 파일로 연결하면 기본 경로는 `/run/secrets/auth`입니다. 해당 `RUN`을 실행하는 동안만 파일이 보입니다. 명령이 내용을 다른 파일에 쓰면 그 복사본은 남습니다. [Docker 문서](https://docs.docker.com/build/building/secrets/)의 형식으로 쓰면 Dockerfile과 빌드 명령은 다음과 같습니다.

```dockerfile
RUN --mount=type=secret,id=auth cat /run/secrets/auth > /dev/null
```

```bash
docker build --secret id=auth,src=<파일 경로> .
```

## 소유자만 바꿨는데 왜 또 커질까

리눅스 이미지에 `COPY`로 파일을 넣으면 기본 소유자는 root입니다. 그래서 복사한 다음 `RUN chown -R app:app /app`으로 폴더 안의 파일을 한꺼번에 app 계정에 넘기기도 합니다.

OCI 레이어에 일반 파일의 변경 내역을 담을 때는 소유자만 바뀌어도 파일 내용을 통째로 넣습니다. 아래층에 root 소유로 한 벌, 위층에 app 소유로 한 벌이 생깁니다. 이미지에 app 계정과 그룹이 있다면 복사할 때 소유자를 정하면 됩니다.

```dockerfile
COPY --chown=app:app . /app/
```

## RUN을 전부 합치면 더 좋을까

함께 지울 임시 파일이 없다면 다시 쓸 수 있는 작업은 따로 두는 편이 좋습니다. Docker는 앞서 만든 결과를 빌드 캐시에 보관합니다. 같은 단계에서 `COPY`로 가져온 파일이 바뀌면 그 뒤의 작업도 다시 합니다. 예를 들어 Node.js 앱은 `npm ci`로 필요한 패키지를 설치합니다. 설치 결과를 재사용하려면 복사 순서가 중요합니다.

```compare
title: 설치 캐시가 남아 있을 때 앱 소스만 고치면
desc: 패키지 설치에 앱 소스가 필요 없는 경우입니다.
panels:
  - t: 전부 먼저 복사
    tone: orange
    steps:
      - "COPY . . | 소스가 바뀜"
      - "RUN npm ci | 패키지를 다시 설치"
      - "RUN npm run build | 다시 빌드"
  - t: 목록부터 복사
    tone: green
    steps:
      - "COPY package*.json . | 목록은 그대로"
      - "RUN npm ci | 지난번 설치 결과를 재사용"
      - "COPY . . | 소스가 바뀜"
      - "RUN npm run build | 다시 빌드"
```

두 경우 모두 내 PC의 프로젝트 폴더에서 빌드한다고 가정합니다. 이 폴더의 `.dockerignore`에 `node_modules`를 한 줄로 적습니다. 그래야 `COPY . .`가 내 PC에 설치한 패키지까지 복사하지 않습니다.

패키지 목록인 `package.json`과 버전을 고정한 `package-lock.json`부터 복사합니다. 설치 캐시가 남아 있다면 앱 소스만 고쳤을 때 패키지 설치를 건너뜁니다. 설치할 때 앱 소스도 읽는다면 그 파일까지 먼저 복사해야 합니다.

## 빌드 도구는 어디서 지울까

컴파일러처럼 프로그램을 만들 때만 쓰는 도구는 지울 필요가 없습니다. Dockerfile에 `FROM`을 한 번 더 써서 새 이미지에서 시작합니다. 이렇게 빌드를 여러 단계로 나누는 방식을 멀티 스테이지 빌드라고 합니다.

첫 단계의 `FROM` 줄 끝에 `AS build`를 붙여 이름을 짓습니다. 다음 단계에서 `COPY --from=build /out/app /app`으로 실행 파일만 가져옵니다. Go 앱이라면 이렇게 씁니다.

```dockerfile
FROM golang:1.27.5 AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /out/app .
FROM alpine:3.25.1
COPY --from=build /out/app /app
ENTRYPOINT ["/app"]
```

실행에 필요한 라이브러리는 새 이미지에도 있어야 합니다. 컴파일러를 설치한 층은 첫 단계에만 남습니다.
