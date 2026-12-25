---
title: "빈 폴더를 연결했더니 원래 파일이 사라졌다"
description: "컨테이너의 /data에서 파일이 가려지는 과정을 따라가고, 새 파일이 어디에 저장되는지 findmnt와 mountinfo로 확인합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "컨테이너의 `/data`에 PC의 빈 폴더를 바인드 마운트하면 원래 파일은 지워지지 않고 가려집니다."
  - "연결한 동안 `/data/new.txt`를 새로 만들면 PC 쪽 폴더에 생깁니다."
  - "컨테이너 안에서 `findmnt -T /data`를 실행하면 지금 `/data`에 무엇을 연결했는지 알 수 있습니다."
tags: [마운트, 바인드 마운트, findmnt, mountinfo, Docker]
needs: [disk-filesystem]
next: [fstab-uuid, fs-grow, namespaces]
sources:
  - { t: "Docker 공식 문서, 기존 파일이 있는 폴더에 바인드 마운트하기", u: "https://docs.docker.com/engine/storage/bind-mounts/" }
  - { t: "util-linux 매뉴얼, mount(8)", u: "https://man7.org/linux/man-pages/man8/mount.8.html" }
  - { t: "Linux 매뉴얼, 경로를 찾는 순서와 마운트 지점", u: "https://man7.org/linux/man-pages/man7/path_resolution.7.html" }
  - { t: "util-linux 매뉴얼, findmnt(8)", u: "https://man7.org/linux/man-pages/man8/findmnt.8.html" }
  - { t: "Linux 매뉴얼, proc_pid_mountinfo(5)", u: "https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html" }
---

파일을 올리는 프로그램을 처음 켜면 `/data` 폴더에 사용법을 적은 `note.txt`가 보입니다. 올린 파일을 내 PC에 보관하려고 빈 폴더를 하나 만들어 `/data`에 연결했습니다. 그런데 다시 열어 보니 `/data`가 텅 비었습니다. 지운 적도 없는 `note.txt`까지 사라졌습니다.

## 같은 이미지로 폴더 목록을 비교합니다

Docker는 프로그램과 실행에 필요한 파일을 이미지로 묶습니다. 이 이미지로 프로그램을 실행할 때 만드는 환경이 컨테이너입니다.

실습에는 Docker Engine이 설치된 리눅스 PC를 씁니다. 이 PC에서 Docker를 쓸 수 있는 계정으로 Bash 터미널을 엽니다. 빈 작업 폴더를 만들고 그 안에 이미지 만드는 방법을 적은 `Dockerfile`을 저장합니다.

```bash
work=$(mktemp -d /tmp/demo.XXXXXXXX) && cd "$work" &&
mkdir uploads &&
cat > Dockerfile <<'EOF' &&
FROM debian:bookworm-slim
RUN mkdir /data /uploads && touch /data/note.txt
EOF
image=$(docker build -q .) &&
bind="type=bind,src=$work/uploads,dst=/data"
```

PC에는 빈 폴더 `uploads`를 만듭니다. 이미지에는 `touch`로 빈 파일 `/data/note.txt`를 만듭니다. 여기서는 이름만 확인하면 됩니다.

`docker build -q .`로 이미지를 만들고 그 이미지를 가리키는 ID를 `image`에 담습니다. `bind`에는 PC 쪽 폴더(`src`)와 컨테이너 안에서 쓸 경로(`dst`)를 적습니다.

`docker run`은 실행할 때마다 새 컨테이너를 만듭니다. `--rm`을 붙이면 명령이 끝날 때 그 컨테이너를 지웁니다. 두 번째 컨테이너에만 `--mount`로 빈 폴더를 연결합니다.

PC의 같은 터미널에서 두 컨테이너의 `/data`를 차례로 봅니다. 출력은 Docker 공식 문서의 설명과 [ls(1)](https://man7.org/linux/man-pages/man1/ls.1.html)의 형식을 따른 예시입니다.

```console
$ docker run --rm "$image" ls -a1 /data
.
..
note.txt
$ docker run --rm --mount "$bind" "$image" ls -a1 /data
.
..
```

`ls -a1`은 숨긴 이름까지 한 줄에 하나씩 보여 줍니다. 두 번째 목록에는 현재 폴더를 뜻하는 `.`과 상위 폴더를 뜻하는 `..`만 남았습니다.

## /data에서 파일을 찾는 곳이 바뀝니다

[디스크의 파일 시스템을 연결한 폴더](/posts/disk-filesystem/)를 마운트 지점이라고 합니다. 이미 있는 폴더를 다른 경로에서도 열 수 있게 연결하는 방식이 **바인드 마운트**입니다. 여기서는 컨테이너의 `/data`가 마운트 지점입니다.

프로그램이 파일을 열 때 경로를 따라가는 일은 리눅스의 핵심 부분인 커널이 맡습니다. 커널은 경로를 왼쪽부터 한 단계씩 읽다가 마운트 지점에 이르면 거기에 연결한 폴더로 넘어갑니다.

```compare
title: 컨테이너에서 /data/note.txt를 열 때
panels:
  - t: 연결 전
    tone: blue
    steps:
      - "맨 위 폴더 | `/`에서 `data`를 찾습니다"
      - "/data | 이미지에 있던 폴더로 들어갑니다"
      - "note.txt | 파일을 찾습니다"
  - t: 빈 폴더를 연결한 뒤
    tone: orange
    steps:
      - "맨 위 폴더 | `/`에서 `data`를 찾습니다"
      - "/data | PC의 `uploads`로 넘어갑니다"
      - "note.txt | 빈 폴더라서 찾지 못합니다"
```

원래 `note.txt`는 이미지에 그대로 있습니다. 다만 커널은 `uploads`에 파일이 없다고 해서 원래 폴더로 돌아가 다시 찾지는 않습니다. `uploads`에 같은 이름의 파일이 있다면 그 파일이 열립니다.

## 새 파일은 어디에 생길까

새 파일을 만들기 전에는 `findmnt -T` 뒤에 저장할 폴더의 경로를 넣습니다. 그 폴더가 어느 파일 시스템에 속하는지 알려 줍니다. [마운트 목록은 컨테이너 안팎에서 다를 수 있습니다](/posts/namespaces/). 파일을 쓸 곳이 컨테이너 안이라면 거기서 확인합니다.

여기서는 PC의 `/`에 `/dev/sda2`를 마운트했다고 가정합니다. `/tmp`도 `/`와 같은 ext4 파일 시스템에 있습니다. 작업 폴더 이름은 `/tmp/demo`로 줄여 씁니다.

PC의 같은 터미널에서 컨테이너를 띄워 `findmnt`를 실행합니다. 출력은 findmnt(8)의 형식을 따른 예시입니다.

```console
$ docker run --rm --mount "$bind" "$image" findmnt -T /data -o TARGET,SOURCE
TARGET SOURCE
/data  /dev/sda2[/tmp/demo/uploads]
```

`TARGET`은 마운트 지점이고 `SOURCE`는 원본입니다. `SOURCE`에서 장치 이름 `/dev/sda2` 뒤의 대괄호 안에 원본 폴더 경로가 나옵니다.

이 경로는 **해당 파일 시스템의 맨 위 폴더**에서 시작합니다. 예를 들어 다른 디스크의 ext4를 통째로 PC의 `/tmp`에 마운트했다면 그 파일 시스템은 `/tmp`부터 시작합니다. 이때 대괄호 안에는 `/demo/uploads`만 나옵니다. [Debian 13부터 기본값](https://www.debian.org/releases/trixie/release-notes/issues.en.html)인 tmpfs `/tmp`도 이 경우입니다. 그런 PC에서는 `SOURCE`가 `tmpfs[/demo/uploads]`로 나오고, 아래 `mountinfo`의 `-` 뒤에도 `tmpfs`가 나옵니다.

`/proc/self/mountinfo`에는 이 파일을 읽는 프로그램이 볼 수 있는 마운트 목록이 나옵니다. 같은 PC 터미널에서 컨테이너 안의 `grep`으로 `/data`가 있는 줄을 고릅니다. 출력은 proc_pid_mountinfo(5)의 형식에 맞춰 일부를 `...`로 줄인 예시입니다.

```console
$ docker run --rm --mount "$bind" "$image" grep ' /data ' /proc/self/mountinfo
... /tmp/demo/uploads /data ... - ext4 /dev/sda2 ...
```

맨 앞 세 칸을 건너뛰면 넷째 칸에 원본 폴더 `/tmp/demo/uploads`가 나옵니다. 다섯째 칸이 마운트 지점 `/data`입니다. `-` 뒤에는 파일 시스템 종류(`ext4`)와 장치 이름(`/dev/sda2`)이 차례로 나옵니다. `findmnt`는 이 장치 이름에 넷째 칸의 경로를 붙여 보여 줍니다.

같은 터미널에서 컨테이너 안에 파일을 하나 만들고 PC의 작업 폴더에서 목록을 봅니다. Docker의 바인드 마운트 설명과 ls(1)의 형식을 따른 예시입니다.

```console
$ docker run --rm --mount "$bind" "$image" touch /data/new.txt
$ ls -1 uploads
new.txt
```

컨테이너가 끝난 뒤에도 PC의 `uploads`에 `new.txt`가 남아 있습니다.

## 두 파일을 함께 보려면 경로를 나눕니다

안내 파일을 계속 `/data/note.txt`로 열려면 PC 쪽 폴더를 다른 곳에 연결합니다. 프로그램에서 파일을 올릴 경로도 새 마운트 지점인 `/uploads`로 맞춥니다.

`findmnt -T`에는 폴더 대신 이미 있는 파일의 경로를 넣어도 됩니다. PC의 같은 터미널에서 `dst`만 바꿔 두 폴더의 목록과 `new.txt`가 속한 마운트 지점을 확인합니다. 출력은 Docker 공식 문서의 설명과 ls(1), findmnt(8)의 형식을 따른 예시입니다.

```console
$ bind="type=bind,src=$work/uploads,dst=/uploads"
$ docker run --rm --mount "$bind" "$image" ls -a1 /data
.
..
note.txt
$ docker run --rm --mount "$bind" "$image" ls -1 /uploads
new.txt
$ docker run --rm --mount "$bind" "$image" findmnt -T /uploads/new.txt -o TARGET,SOURCE
TARGET   SOURCE
/uploads /dev/sda2[/tmp/demo/uploads]
```

`/data`에 `note.txt`가 다시 보입니다. `new.txt`는 옮기지 않았는데도 이제 `/uploads`에서 열립니다. `TARGET`만 바뀌고 `SOURCE`는 그대로이기 때문입니다.

실습을 마치면 PC의 같은 터미널에서 만든 이미지와 작업 폴더를 지웁니다. `debian:bookworm-slim` 이미지는 다른 곳에서 쓸 수도 있으니 남겨 둡니다.

```bash
cd ~ && docker rmi "$image" && rm -r "$work"
```
