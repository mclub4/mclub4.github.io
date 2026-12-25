---
title: "원본을 지웠는데 왜 한쪽 링크만 열릴까"
description: "원래 파일을 지우고 같은 자리에 새 파일을 두면 하드 링크와 심볼릭 링크로 서로 다른 버전이 열립니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "하드 링크는 같은 파일에 붙인 또 하나의 이름이라서 원래 이름을 지워도 그 파일을 열 수 있습니다."
  - "심볼릭 링크는 경로를 저장하므로 그 경로에 파일이 없으면 링크가 깨집니다."
  - "심볼릭 링크에 적힌 상대 경로는 링크가 있는 폴더를 기준으로 읽습니다."
tags: [하드 링크, 심볼릭 링크, inode, ln, readlink]
needs: [directories]
next: [readonly-overwritten, vfs-lookup, deleted-but-full]
sources:
  - { t: "Linux 매뉴얼: link(2)", u: "https://man7.org/linux/man-pages/man2/link.2.html" }
  - { t: "Linux 매뉴얼: symlink(7)", u: "https://man7.org/linux/man-pages/man7/symlink.7.html" }
  - { t: "Linux 매뉴얼: inode(7)", u: "https://man7.org/linux/man-pages/man7/inode.7.html" }
  - { t: "GNU Coreutils 매뉴얼, ln과 상대 경로", u: "https://www.gnu.org/software/coreutils/manual/html_node/ln-invocation.html" }
  - { t: "GNU Coreutils 매뉴얼, ls의 inode 번호와 링크 수", u: "https://www.gnu.org/software/coreutils/manual/html_node/What-information-is-listed.html" }
---

배포한 파일 하나에 링크를 두 개 걸었습니다. 백업 폴더에는 `app`, 배포 폴더에는 `current`라는 이름을 썼습니다. 원본을 지운 뒤에도 백업 폴더의 `app`은 잘 열립니다. 그런데 `current`를 열면 파일이 없다고 나옵니다.

## 두 링크로 같은 파일을 읽어 봅니다

리눅스 PC의 터미널에서 빈 작업 폴더를 만듭니다. 오류가 나면 거기서 멈춥니다. 그 안에 배포 폴더(`deploy`)와 백업 폴더(`backup`)를 만듭니다. 배포할 파일에는 버전만 한 줄 적어 둡니다.

```bash
work=$(mktemp -d /tmp/links.XXXXXX) && cd "$work" &&
  mkdir deploy backup &&
  echo v1 > deploy/app
```

작업 폴더에서 `ln`으로 하드 링크를, `ln -s`로 심볼릭 링크를 만듭니다. 두 명령 모두 마지막에 새 링크의 이름을 씁니다.

```console
$ ln deploy/app backup/app
$ ln -s app deploy/current
$ cat backup/app
v1
$ cat deploy/current
v1
```

두 번 다 `v1`이 나왔습니다. `ln -s`에 `deploy/app` 대신 `app`만 적었는데도 같은 파일을 찾았습니다.

## 이름은 세 개인데 링크 수는 왜 2일까

같은 작업 폴더에서 `ls -li`로 파일 번호를 비교합니다. 이어서 `readlink`로 심볼릭 링크에 적힌 경로를 읽습니다.

```console
$ ls -li deploy/app backup/app deploy/current
4047241 -rw-rw-r-- 2 ubuntu ubuntu 3 Dec 24 20:04 backup/app
4047241 -rw-rw-r-- 2 ubuntu ubuntu 3 Dec 24 20:04 deploy/app
4047249 lrwxrwxrwx 1 ubuntu ubuntu 3 Dec 24 20:04 deploy/current -> app
$ readlink deploy/current
app
```

맨 앞의 **inode 번호**는 같은 파일 시스템 안에서 파일을 구별하는 번호입니다. 여기서는 `backup/app`과 `deploy/app`이 둘 다 `4047241`입니다. 직접 해 볼 때도 두 번호가 같은지 보세요.

하드 링크를 만들면 한 파일에 이름이 하나 더 붙습니다. 두 이름 중 어느 쪽이 원본인지는 구별할 수 없습니다. `-rw-rw-r--` 뒤의 `2`가 이 파일에 붙은 이름의 수, 곧 하드 링크 수입니다.

심볼릭 링크인 `deploy/current`는 별도 파일입니다. inode 번호도 `4047249`로 다릅니다. 이 파일에는 화살표 오른쪽에 보이는 경로 `app`이 들어 있습니다. `current`는 `4047249`에 붙은 이름이라서 `4047241`의 링크 수에 들어가지 않습니다.

배포 폴더와 백업 폴더가 [서로 다른 파일 시스템에 있으면](/posts/directories/) 둘 사이에 하드 링크를 만들 수 없습니다. 양쪽에 `4047241`번 파일이 따로 있을 수 있어 번호만으로는 파일을 구별할 수 없기 때문입니다. 리눅스는 같은 파일 시스템을 두 곳에 따로 마운트한 경우에도 두 곳 사이의 하드 링크를 허용하지 않습니다. 심볼릭 링크는 경로를 따라가므로 다른 파일 시스템에 있는 파일도 가리킬 수 있습니다.

> [!WARNING]
> `backup/app`과 `deploy/app`은 한 파일을 공유합니다. `deploy/app`에 한 줄을 덧붙이면 `backup/app`에서도 그 줄이 보입니다. 수정 전 내용을 보관하려면 별도 파일에 복사해 둡니다.

## 원래 이름을 지워도 화살표는 남습니다

작업 폴더에서 처음 만든 `deploy/app`만 지우고 두 링크를 다시 읽습니다.

```console
$ rm deploy/app
$ cat backup/app
v1
$ cat deploy/current
cat: deploy/current: No such file or directory
$ ls -li backup/app deploy/current
4047241 -rw-rw-r-- 1 ubuntu ubuntu 3 Dec 24 20:04 backup/app
4047249 lrwxrwxrwx 1 ubuntu ubuntu 3 Dec 24 20:04 deploy/current -> app
$ readlink deploy/current
app
```

`4047241`의 링크 수가 2에서 1로 줄었습니다. 남은 이름이 `backup/app`입니다. 이 이름으로 파일을 열 때는 `deploy/app`을 거칠 일이 없습니다.

`readlink`는 여전히 `app`을 출력합니다. 링크에 적힌 글자만 읽으면 되기 때문입니다. `cat`은 그 경로를 따라가서 파일까지 열어야 합니다. 이렇게 링크만 남고 가리키는 파일이 없을 때 심볼릭 링크가 깨졌다고 합니다.

## 어느 폴더에 app을 두면 다시 열릴까

작업 폴더에 새 버전을 `app`이라는 이름으로 준비합니다.

```console
$ echo v2 > app
$ cat app
v2
$ cat deploy/current
cat: deploy/current: No such file or directory
```

`app`처럼 맨 앞에 `/`가 없는 경로를 상대 경로라고 합니다. 심볼릭 링크에 적힌 상대 경로의 출발점은 **링크가 있는 폴더**입니다.

```dirs
title: 새 버전을 옮기기 전
items:
  - t: 작업 폴더
    d: 명령을 실행한 곳
    children:
      - app | 새로 만든 v2
      - t: deploy
        tone: blue
        children:
          - current → app | 이 폴더에서 app을 찾습니다
          - { t: app, d: 지워서 없음, tone: red }
      - t: backup
        children:
          - app | 그대로 남은 v1
```

배포 경로를 점검할 때는 `readlink`가 출력한 상대 경로 앞에 링크가 있는 폴더를 붙여 봅니다. 여기서는 `deploy/`에 `app`을 붙인 `deploy/app`입니다. 작업 폴더에 새로 만든 `app`도, 백업 폴더에 남은 `backup/app`도 이 경로와 다릅니다.

작업 폴더에서 새 파일을 `deploy/app`으로 옮긴 뒤 같은 명령으로 확인합니다.

```console
$ mv app deploy/app
$ readlink deploy/current
app
$ cat deploy/current
v2
$ cat backup/app
v1
$ ls -li deploy/app backup/app deploy/current
4047241 -rw-rw-r-- 1 ubuntu ubuntu 3 Dec 24 20:04 backup/app
4047259 -rw-rw-r-- 1 ubuntu ubuntu 3 Dec 24 20:04 deploy/app
4047249 lrwxrwxrwx 1 ubuntu ubuntu 3 Dec 24 20:04 deploy/current -> app
```

`current`는 손대지 않았는데 이번에는 `v2`가 나옵니다. `deploy/app` 자리에 새 파일 `4047259`가 들어왔기 때문입니다. `backup/app`으로는 여전히 처음 파일 `4047241`을 읽습니다.

실습이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
