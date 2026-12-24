---
title: "이미지에서 파일을 지워도 용량이 줄지 않는 이유"
description: "100MB짜리 파일을 언제 지우느냐에 따라 Docker 이미지에 남는 내용이 달라집니다."
category: kubernetes
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "Docker 이미지는 파일의 변경 내역을 층층이 쌓습니다. 다음 RUN에서 파일을 지우면 위층에 삭제 표시가 생기고 아래층에는 원본이 남습니다."
  - "임시 파일은 만든 RUN 안에서 지웁니다. 빌드 도구까지 덜어 내려면 실행에 필요한 파일만 새 이미지로 복사합니다."
tags: [Docker, Dockerfile, 이미지 레이어, whiteout, BuildKit]
needs: [container-is-a-process]
next: [k8s-2027-stack, npm-whitespace]
sources:
  - { t: "OCI 이미지 표준의 파일 변경과 삭제 표시", u: "https://github.com/opencontainers/image-spec/blob/main/layer.md" }
  - { t: "Docker의 이미지 이력과 크기", u: "https://docs.docker.com/reference/cli/docker/image/history/" }
  - { t: "Dockerfile의 COPY와 RUN", u: "https://docs.docker.com/reference/dockerfile/" }
  - { t: "Docker 빌드 캐시를 잘 쓰는 순서", u: "https://docs.docker.com/build/cache/optimize/" }
  - { t: "Distroless 이미지에 들어 있는 프로그램", u: "https://github.com/GoogleContainerTools/distroless" }
---

Docker 이미지가 1.2GB나 돼서 열어 보니 다 쓴 설치 파일이 들어 있습니다. 맨 끝에 `RUN rm /tmp/setup`을 넣고 다시 만듭니다. 컨테이너를 띄워 보면 설치 파일은 사라졌습니다. 그런데 이미지 크기는 여전히 1.2GB입니다.

## 100MB짜리 파일을 만들었다가 지워 봅니다

Docker가 이미지를 만들 때 읽는 작업 지시서가 Dockerfile입니다. 그 안에서 셸 명령을 실행하는 줄이 `RUN`입니다. 아래 두 파일을 빈 폴더에 각각 `split`과 `joined`라는 이름으로 저장합니다.

먼저 `split`입니다. `dd`로 무작위 데이터를 100만 바이트씩 100번 씁니다. 다음 `RUN`에서 그 파일을 지웁니다.

```dockerfile
FROM alpine
RUN dd if=/dev/urandom of=/tmp/data bs=1000000 count=100
RUN rm /tmp/data
```

`joined`에서는 두 명령을 `&&`로 잇습니다. 파일을 다 쓰면 같은 `RUN` 안에서 바로 지웁니다.

```dockerfile
FROM alpine
RUN dd if=/dev/urandom of=/tmp/data bs=1000000 count=100 && rm /tmp/data
```

두 이미지를 만들고 크기와 작업 이력을 차례로 봅니다.

```bash
docker build -f split -t layers:split .
docker build -f joined -t layers:joined .
docker image ls --format '{{.Tag}}  {{.Size}}' layers
docker history --format '{{.Size}}  {{.CreatedBy}}' layers:split
docker history --format '{{.Size}}  {{.CreatedBy}}' layers:joined
```

`docker history`는 나중에 한 일을 위에 보여 줍니다. `split`에서는 `rm` 바로 아래의 `dd` 줄을 보세요. `joined`에서는 맨 위의 `dd` 줄을 봅니다. 같은 100MB를 썼는데 그만큼 용량이 늘어나는 쪽은 `split`뿐입니다.

## 아래층에 있는 파일은 그대로 둡니다

Docker는 `RUN`이 끝나면 실행 전과 비교해 어떤 파일이 바뀌었는지 기록합니다. 이렇게 변경 내역을 담은 층을 **레이어**라고 합니다. 이미 만든 레이어는 고칠 수 없습니다.

그럼 아래층의 파일을 어떻게 지울까요? 위층의 같은 폴더에 빈 파일을 하나 넣습니다. 이름은 원래 파일 이름 앞에 `.wh.`를 붙여 짓습니다. 이 삭제 표시를 **whiteout**이라고 합니다.

```layers
title: split 이미지 안의 /tmp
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

`docker history`의 크기 칸에는 그 층에 새로 담은 양이 나옵니다. 그래서 `rm` 줄에 100MB를 뺐다는 뜻으로 음수가 찍히지는 않습니다. 반면 `joined`는 `RUN`을 시작할 때도 끝낼 때도 `/tmp/data`가 없습니다. 파일 본문도 삭제 표시도 남길 일이 없습니다.

## 지운 파일을 다시 읽을 수 있을까

이미지의 각 층은 여러 파일을 하나로 묶는 tar 형식으로 표현할 수 있습니다. 이미지 형식을 정한 OCI 표준에 맞춰 두 층을 손으로 만들어 봅니다. 빈 폴더에서 시작합니다.

```bash
mkdir -p tmp
dd if=/dev/urandom of=tmp/data bs=1000000 count=100
tar -cf lower.tar tmp/data
rm tmp/data
touch tmp/.wh.data
tar -cf upper.tar tmp/.wh.data
```

위층은 파일 목록만 봅니다. 아래층은 `-O`로 파일 내용을 꺼내서 `wc -c`로 바이트 수를 셉니다.

```console
$ tar -tf upper.tar
tmp/.wh.data
$ tar -xOf lower.tar tmp/data | wc -c
100000000
```

작업 폴더에서는 지웠는데 아래층에서 1억 바이트를 고스란히 읽었습니다.

> [!WARNING]
> 비밀번호가 든 파일을 `COPY`로 넣고 다음 줄에서 지우면 이미지를 받은 누구나 아래층에서 읽을 수 있습니다. 이미 배포했다면 비밀번호부터 바꿉니다.

빌드할 때만 필요한 비밀번호는 Docker의 빌드 도구인 BuildKit에 secret으로 넘깁니다. 예를 들어 `docker build --secret id=auth,src=../auth .`로 파일을 건넵니다. Dockerfile에는 `RUN --mount=type=secret,id=auth` 뒤에 명령을 적습니다. 그 명령이 실행되는 동안만 `/run/secrets/auth`에 파일이 보입니다. 명령이 내용을 다른 파일에 쓰면 그 복사본은 남습니다.

## 소유자만 바꿨는데 왜 또 커질까

리눅스 이미지에 `COPY`로 파일을 넣으면 기본 소유자는 root입니다. 그래서 복사한 다음 `RUN chown -R app:app /app`으로 폴더 안의 파일을 한꺼번에 app 계정에 넘기기도 합니다.

이미지에 파일 변경 내역을 담을 때는 소유자만 바뀌어도 파일 내용을 통째로 넣습니다. 아래층에 root 소유로 한 벌, 위층에 app 소유로 한 벌이 생깁니다. 이미지에 app 계정과 그룹이 있다면 복사할 때 소유자를 정하면 됩니다.

```dockerfile
COPY --chown=app:app . /app/
```

## RUN을 전부 합치면 더 좋을까

이미지를 다시 만들 때 Docker는 앞서 만든 층을 재사용합니다. 이걸 빌드 캐시라고 합니다. 그런데 `COPY`로 가져온 파일 하나가 바뀌면 그 뒤의 작업도 다시 합니다. 예를 들어 Node.js 앱은 `npm ci`로 필요한 패키지를 설치합니다. 화면에서 문구 하나 고칠 때마다 패키지까지 다시 깔아야 할까요?

```compare
title: 소스 파일 하나만 고치고 다시 빌드하면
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

패키지 목록인 `package.json`과 버전을 고정한 `package-lock.json`부터 복사합니다. 그러면 앱 소스만 고쳤을 때 설치를 건너뜁니다. 설치할 때 앱 소스도 읽는다면 그 파일까지 먼저 복사해야 합니다.

## 빌드 도구는 어디서 지울까

컴파일러처럼 프로그램을 만들 때만 쓰는 도구는 지울 필요가 없습니다. Dockerfile에 `FROM`을 한 번 더 써서 새 이미지에서 시작합니다. 이렇게 빌드를 여러 단계로 나누는 방식을 멀티 스테이지 빌드라고 합니다.

첫 단계의 `FROM` 줄 끝에 `AS build`를 붙여 이름을 짓습니다. 다음 단계에서 `COPY --from=build /out/app /app`으로 실행 파일만 가져옵니다. 컴파일러를 설치한 층은 첫 단계에 남습니다.

실행 파일이 쓰는 라이브러리는 새 이미지에도 있어야 합니다. 필요한 라이브러리가 들어 있다면 빌드 도구와 패키지 관리자를 뺀 distroless 이미지도 쓸 수 있습니다. 일반 distroless 이미지에는 셸이 없습니다. `sh`를 거치지 않고 바로 실행하도록 `ENTRYPOINT ["/app"]`처럼 적습니다.
