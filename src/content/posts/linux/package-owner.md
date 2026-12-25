---
title: "이 실행 파일은 어느 패키지에 들어 있을까"
description: "두 경로에서 똑같이 실행되는 ls를 예로 들어, 패키지를 업데이트하면 어느 쪽이 바뀌는지 확인합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "실행 파일의 경로가 어느 패키지에 등록됐는지 찾으려면 Debian에서는 `dpkg-query -S`에, Fedora에서는 `rpm -qf`에 경로를 넘깁니다. Debian 12처럼 `/bin/ls`로 등록한 서버에서는 `/bin` 경로로도 조회합니다."
  - "심볼릭 링크라면 링크 경로와 `readlink -e`로 찾은 대상 경로를 따로 조회합니다."
  - "이 예에서 패키지 업데이트로 원본이 바뀌면 링크로는 새 파일을 실행하지만, 따로 복사해 둔 파일은 그대로입니다."
tags: [패키지, dpkg-query, rpm, readlink, 심볼릭 링크]
needs: [command-path]
next: [patch-backport, dynamic-linking]
sources:
  - { t: "Debian 매뉴얼, dpkg-query(1)의 경로 검색과 출력 형식", u: "https://manpages.debian.org/trixie/dpkg/dpkg-query.1.en.html" }
  - { t: "Debian 13의 coreutils 패키지 파일 목록", u: "https://packages.debian.org/trixie/amd64/coreutils/filelist" }
  - { t: "GNU Coreutils 매뉴얼, readlink(1)의 링크 대상 확인", u: "https://manpages.debian.org/trixie/coreutils/readlink.1.en.html" }
  - { t: "RPM 매뉴얼, rpm(8)의 파일 소유 패키지 조회", u: "https://rpm.org/docs/6.1.x/man/rpm.8" }
  - { t: "RPM 매뉴얼, rpm-queryformat(7)의 패키지 이름 출력", u: "https://rpm.org/docs/6.1.x/man/rpm-queryformat.7" }
---

서버에서 파일 목록을 보여 주는 `ls`를 업데이트하려고 합니다. 그런데 서로 다른 두 폴더에 `ls`가 하나씩 있습니다. 어느 쪽을 실행해도 같은 목록이 나옵니다. 한 번만 업데이트하면 두 곳에서 다 새 버전을 쓸 수 있을까요?

## Debian에서 ls는 coreutils에 들어 있습니다

프로그램을 설치할 때 필요한 파일을 한데 묶어 놓은 게 패키지입니다. 패키지 하나에 여러 명령이 들어가기도 합니다.

실습에는 Docker로 만든 별도의 실행 환경인 컨테이너를 씁니다. 컨테이너 안에는 내 PC와 별개로 패키지 목록이 있습니다. 컨테이너를 시작하는 데 필요한 파일 묶음을 이미지라고 합니다. PC에 해당 이미지가 없으면 Docker가 내려받습니다.

Docker를 쓸 수 있는 리눅스 PC의 터미널에서 [Debian 13](https://hub.docker.com/_/debian) 컨테이너를 엽니다. 출력 언어를 영어로 맞추고 Bash가 실행 파일을 `/usr/bin`에서 찾게 합니다.

```bash
docker run --rm -it -e LC_ALL=C -e PATH=/usr/bin debian:13 bash --norc
```

Debian 컨테이너 안에서 `type -p`로 [Bash가 실행할 파일의 경로](/posts/command-path/)를 확인합니다. 그 경로를 그대로 `dpkg-query -S`에 넘깁니다. 아래는 [Bash 매뉴얼](https://manpages.debian.org/trixie/bash/bash.1.en.html)과 [dpkg-query 매뉴얼](https://manpages.debian.org/trixie/dpkg/dpkg-query.1.en.html)의 출력 형식을 따른 예입니다.

```console
$ type -p ls
/usr/bin/ls
$ dpkg-query -S /usr/bin/ls
coreutils: /usr/bin/ls
```

마지막 줄에서 콜론 왼쪽이 패키지 이름입니다. `coreutils`의 [파일 목록](https://packages.debian.org/trixie/amd64/coreutils/filelist)에는 `ls` 말고도 파일을 복사하는 `cp`와 폴더를 만드는 `mkdir`가 들어 있습니다. 이 패키지를 통째로 지우면 세 명령이 함께 사라집니다.

이 결과는 Debian 13 기준입니다. [Debian 12의 coreutils](https://packages.debian.org/bookworm/amd64/coreutils/filelist)는 같은 파일을 `/bin/ls`로 등록했습니다. 그런 서버에서는 `type -p ls`가 `/usr/bin/ls`를 돌려줘도 `dpkg-query -S /usr/bin/ls`가 `no path found`로 끝납니다. 이때는 `dpkg-query -S /bin/ls`도 조회합니다.

## Fedora에서도 같은 경로를 조회합니다

패키지 목록은 **파일이 있는 환경에서** 조회합니다. 내 PC에서 `/usr/bin/ls`를 조회하면 PC에 설치한 패키지 정보가 나옵니다.

Debian 창은 그대로 두고 PC에서 터미널을 하나 더 엽니다. 새 창에서 다음 명령을 입력하면 [Fedora 45](https://hub.docker.com/_/fedora) 컨테이너 안에서 `rpm -qf`가 실행됩니다. `--queryformat`으로 패키지 이름만 한 줄에 찍습니다.

PC에 Fedora 45 이미지를 미리 받아 둔 경우를 예로 듭니다. [Fedora 45 기본 이미지](https://forge.fedoraproject.org/releng/kiwi-descriptions/src/commit/daf359394913068f4fc18a8b7aafc404caeb8257/teams/cloud/container.xml#L139)에는 [coreutils](https://packages.fedoraproject.org/pkgs/coreutils/coreutils/fedora-45.html)가 들어 있습니다. 아래는 RPM 매뉴얼의 출력 형식을 따른 예입니다.

```console
$ docker run --rm fedora:45 rpm -qf /usr/bin/ls --queryformat '%{NAME}\n'
coreutils
```

Fedora 45에는 여러 명령을 실행 파일 하나에 담은 [coreutils-single](https://packages.fedoraproject.org/pkgs/coreutils/coreutils-single/fedora-45.html)도 있습니다. 그 패키지가 `/usr/bin/ls`를 설치했다면 같은 명령에 `coreutils-single`이 찍힙니다.

## 두 경로 모두 패키지 목록에 없습니다

이제 두 폴더에 `ls`를 하나씩 둡니다. 한쪽에는 `cp`로 실행 파일을 복사합니다. 다른 쪽에는 `ln -s`로 [심볼릭 링크](https://man7.org/linux/man-pages/man7/symlink.7.html)를 만듭니다. 심볼릭 링크는 다른 경로를 가리키는 파일입니다. 여기서는 `/usr/bin/ls`를 가리킵니다.

앞서 열어 둔 Debian 컨테이너에서 `mktemp -d`로 빈 작업 폴더를 만듭니다. 그 경로는 `work`에 담아 둡니다.

```bash
work=$(mktemp -d /tmp/owner.XXXXXX) && cd "$work" &&
mkdir copy link &&
cp /usr/bin/ls copy/ls &&
ln -s /usr/bin/ls link/ls
```

Debian 컨테이너의 작업 폴더에서 양쪽의 `ls`를 실행합니다. [ls 매뉴얼](https://manpages.debian.org/trixie/coreutils/ls.1.en.html)의 `-1` 옵션대로 이름을 한 줄에 하나씩 표시한 예입니다.

```console
$ ./copy/ls -1
copy
link
$ ./link/ls -1
copy
link
```

두 명령 모두 같은 폴더를 읽었으니 목록도 같습니다. 이번에는 같은 작업 폴더에서 `$work`를 붙여 두 파일의 전체 경로를 조회합니다. [dpkg-query 소스](https://github.com/guillemj/dpkg/blob/1.22.22/src/query/main.c#L379)의 메시지 형식을 따랐고, 임시 폴더 이름은 예시로 바꿨습니다.

```console
$ dpkg-query -S "$work/copy/ls"
dpkg-query: no path found matching pattern /tmp/owner.abc123/copy/ls
$ dpkg-query -S "$work/link/ls"
dpkg-query: no path found matching pattern /tmp/owner.abc123/link/ls
```

방금 둘 다 실행했는데도 `no path found`가 나옵니다. `dpkg-query -S`는 **패키지의 파일 목록에서 경로를 찾습니다.** 원본과 내용이 똑같아도 복사본의 경로는 그 목록에 없습니다. 직접 만든 링크의 경로도 마찬가지입니다.

## 링크를 따라가면 원본이 나옵니다

`readlink -e`는 경로 중간에 있는 링크까지 따라가서 마지막 파일의 전체 경로를 출력합니다. 경로에 있는 폴더와 마지막 파일이 모두 있어야 합니다.

Debian 컨테이너의 같은 작업 폴더에서 두 경로를 확인합니다. readlink와 dpkg-query 매뉴얼의 출력 형식을 따른 예입니다.

```console
$ readlink -e copy/ls
/tmp/owner.abc123/copy/ls
$ readlink -e link/ls
/usr/bin/ls
$ dpkg-query -S /usr/bin/ls
coreutils: /usr/bin/ls
```

복사본은 여전히 임시 폴더 안에 있습니다. 링크 쪽에서만 처음에 본 `/usr/bin/ls`가 나옵니다. 그래서 `coreutils`를 업데이트해도 **복사본은 따로 갱신해야 합니다.**

```compare
title: coreutils 업데이트로 /usr/bin/ls가 바뀐 뒤
panels:
  - t: 복사본 실행
    tone: orange
    steps:
      - ./copy/ls | 복사해 둔 파일을 엽니다
      - 이전 버전 | 복사할 때의 내용이 남습니다
  - t: 링크로 실행
    tone: blue
    steps:
      - ./link/ls | /usr/bin/ls를 엽니다
      - 새 버전 | 바뀐 파일을 읽습니다
```

실습을 마치면 Debian 컨테이너에서 `exit`를 입력합니다. `--rm`으로 시작했으므로 컨테이너가 끝나면 작업 폴더도 함께 사라집니다.

> [!WARNING]
> 서버에서 패키지 이름이 나오지 않아도 수동으로 설치한 파일이라고 단정하지 않습니다. Debian에서 패키지 설치 중에 스크립트가 따로 만든 파일도 `dpkg-query -S`에 나오지 않습니다. [`update-alternatives`](https://manpages.debian.org/trixie/dpkg/update-alternatives.1.en.html)가 만든 `/usr/bin/editor` 같은 링크가 대표적입니다. 이런 링크는 `update-alternatives --query editor`로 확인합니다. 지우기 전에 설치 스크립트나 배포 기록에서 그 경로를 찾아봅니다.
