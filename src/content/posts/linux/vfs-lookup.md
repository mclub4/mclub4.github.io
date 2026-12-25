---
title: "없는 파일을 열어도 왜 권한이 없다고 할까"
description: "커널이 어느 폴더에서 멈췄는지 namei로 찾고, 없는 이름도 메모리에 남겨 두는 이유를 짚어 봅니다."
category: linux
level: 3
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스는 경로를 따라가다가 검색 권한이 없는 폴더를 만나면 그 안에 다음 이름이 있는지 확인하기 전에 `EACCES`로 멈춥니다."
  - "파일까지 찾았어도 읽기 권한이 없으면 읽기 전용으로 열 때 같은 `EACCES`가 납니다."
  - "커널은 ‘이 폴더에 이 이름은 없다’는 기록이 유효한 동안 디스크를 다시 읽지 않고도 이름이 없다고 답할 수 있습니다."
tags: [VFS, namei, dentry, inode, 경로 탐색, EACCES]
needs: [file-links, permissions]
next: [strace, everything-is-a-file]
sources:
  - { t: "리눅스 커널 문서, Pathname lookup", u: "https://docs.kernel.org/filesystems/path-lookup.html" }
  - { t: "리눅스 커널 문서, VFS와 dentry", u: "https://docs.kernel.org/filesystems/vfs.html" }
  - { t: "Linux 매뉴얼, path_resolution(7)", u: "https://man7.org/linux/man-pages/man7/path_resolution.7.html" }
  - { t: "Linux 매뉴얼, open(2)의 EACCES와 ENOENT", u: "https://man7.org/linux/man-pages/man2/open.2.html" }
  - { t: "util-linux 2.42.4 소스, namei의 경로와 권한 출력", u: "https://raw.githubusercontent.com/util-linux/util-linux/v2.42.4/misc-utils/namei.c" }
---

방금 만든 설정 파일 `app.conf`를 열었더니 권한이 없다고 나옵니다. 이번에는 같은 폴더에서 `extra.conf`를 열어 봅니다. 그런 파일은 만든 적도 없는데 또 권한이 없다고 나옵니다.

## 오류가 찍힌 줄 바로 위를 봅니다

리눅스 PC에서 Python 3과 util-linux의 `namei`를 씁니다. root는 폴더의 권한 검사를 건너뛸 수 있습니다. 일반 계정으로 새 Bash를 열고 빈 작업 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
mkdir release &&
touch release/app.conf release/locked.conf &&
chmod u=r,go= release/app.conf &&
chmod a= release/locked.conf &&
ln -s release current &&
chmod u=rw,go= release
```

`touch`로 빈 파일을 두 개 만들었습니다. `app.conf`에는 소유자의 읽기 권한만 남기고 `locked.conf`에서는 권한을 다 뺐습니다. 마지막 줄은 두 파일이 든 `release` 폴더에 소유자의 읽기와 쓰기 권한만 남깁니다.

`namei -l`은 경로에 나온 이름마다 권한과 소유자, 그룹을 보여 줍니다. `LC_ALL=C`는 오류 문구를 영어로 보려고 붙였습니다.

같은 PC의 작업 폴더에서 링크를 거쳐 `app.conf`를 찾아봅니다. 아래는 계정과 그룹 이름을 `app`으로 바꾸고 [namei 소스](https://raw.githubusercontent.com/util-linux/util-linux/v2.42.4/misc-utils/namei.c)의 출력 형식에 맞춘 예시입니다.

```console
$ LC_ALL=C namei -l current/app.conf
f: current/app.conf
lrwxrwxrwx app app current -> release
drw------- app app   release
                    app.conf - Permission denied
```

`current`는 `release`를 가리키는 [심볼릭 링크](/posts/file-links/)입니다. 명령에 적지 않은 `release`가 한 줄 더 나오는 이유입니다.

마지막 줄에는 `app.conf`의 권한이 통째로 비어 있습니다. 그 위의 `drw-------`를 보세요. **`release`에 검색 권한(`x`)이 빠졌습니다.** [폴더의 검색 권한](/posts/permissions/)이 있어야 그 안에서 이름으로 파일을 찾을 수 있습니다.

## 있는 파일과 없는 파일에서 같은 오류가 납니다

이번에는 파이썬으로 세 경로를 차례로 열어 봅니다. 모두 읽기 전용(`O_RDONLY`)으로 열고, 없는 파일은 새로 만들지 않습니다. 같은 PC의 작업 폴더에 다음 스크립트를 저장합니다.

```bash
cat > check.py <<'PY'
import errno
import os

for name in ("app.conf", "locked.conf", "extra.conf"):
    path = "current/" + name
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError as error:
        print(path, errno.errorcode[error.errno])
    else:
        os.close(fd)
        print(path, "열림")
PY
```

[os.open](https://docs.python.org/3.15/library/os.html#os.open)이 성공하면 열린 파일을 가리키는 번호인 [파일 디스크립터](/posts/everything-is-a-file/)를 받습니다. 스크립트는 이 번호(`fd`)로 파일을 바로 닫고 `열림`을 찍습니다. 열지 못하면 [errno.errorcode](https://docs.python.org/3.15/library/errno.html#errno.errorcode)로 오류 번호를 이름으로 바꿔 찍습니다.

같은 작업 폴더에서 실행합니다. 아래는 [open(2) 매뉴얼](https://man7.org/linux/man-pages/man2/open.2.html#ERRORS)의 오류 조건을 적용한 예시입니다.

```console
$ python3 check.py
current/app.conf EACCES
current/locked.conf EACCES
current/extra.conf EACCES
```

`EACCES`는 접근할 권한이 없다는 뜻입니다. 세 번 다 커널은 작업 폴더에서 `current`를 찾고, 링크에 적힌 `release`까지 찾았습니다. 여기까지 필요한 건 **작업 폴더의 검색 권한**입니다.

그다음 이름을 찾으려면 `release`의 검색 권한이 필요합니다. 세 번 다 여기서 막혔습니다. `app.conf`에 읽기 권한이 있는지, `extra.conf`라는 파일이 있기는 한지 확인하기도 전입니다.

## 커널은 지금 어느 폴더에 있는지 어떻게 알까

리눅스 커널에서 경로를 따라가는 일은 가상 파일 시스템(VFS)이 맡습니다. 여러 종류의 파일 시스템을 같은 방식으로 다룰 수 있게 해 주는 부분입니다.

VFS는 이름을 찾은 결과를 메모리에 담아 둡니다. 이 항목 하나를 **dentry**라고 합니다. `release`의 dentry에는 이름 `release`가 적혀 있고, 부모인 작업 폴더의 dentry가 연결돼 있습니다. 이름이 같아도 부모가 다르면 별개 항목입니다.

이름에 해당하는 파일이나 폴더가 있으면 dentry가 그 **inode**를 가리킵니다. inode에는 파일 종류와 소유자, 권한 같은 정보가 들어 있습니다. 앞에서 `namei`가 보여 준 `drw-------`는 `release`의 inode에서 온 정보입니다.

여기에 한 가지가 더 필요합니다. 파일 시스템을 특정 폴더에 연결하는 일을 마운트라고 합니다. VFS는 경로에서 현재 위치를 나타낼 때 그 연결 정보(mount)와 dentry를 한 쌍으로 묶습니다. 커널 코드에 나오는 `struct path`가 이 쌍입니다.

작업 폴더가 속한 마운트를 A라고 하겠습니다. 그림 오른쪽은 `release`에 다른 파일 시스템을 연결한 경우입니다. 새로 생긴 마운트가 B입니다.

```compare
title: current가 가리키는 release까지 찾은 뒤
panels:
  - t: 실습 폴더 그대로
    tone: orange
    steps:
      - t: 마운트 A
        d: release의 dentry
      - t: 폴더 inode
        d: 소유자에게 검색 권한이 없음
        tone: red
    note: app.conf를 찾기 전에 멈춥니다.
  - t: release에 B 연결
    tone: blue
    steps:
      - t: 마운트 A
        d: release의 dentry
      - t: 마운트 B
        d: B의 루트 dentry
        tone: blue
      - t: 루트 폴더 inode
        d: 이 폴더의 검색 권한을 확인
    note: 검색할 수 있으면 B에서 app.conf를 찾습니다.
```

오른쪽에서는 `release` 자리에 B의 맨 위 폴더인 루트 폴더가 보입니다. 커널이 현재 위치를 A에서 B로 옮기면서 dentry도 B의 루트 dentry로 바꿉니다. 이제 `app.conf`를 찾으려면 B의 루트 폴더에 검색 권한이 있어야 합니다.

## 없는 이름도 메모리에 남습니다

다시 실습 폴더로 돌아와서 이번에는 `release`에 검색 권한이 있다고 해 봅니다. VFS는 `extra.conf`를 찾을 때 먼저 dentry 캐시(dcache)를 살핍니다. 전에 찾은 결과를 다시 쓰려고 dentry를 모아 둔 곳입니다.

캐시에서 찾는 건 `release`의 dentry와 이름 `extra.conf`가 짝을 이룬 항목입니다. 이 항목이 없어도 파일은 있을 수 있습니다. 처음 찾는 이름일 수도 있고 메모리가 부족해 커널이 항목을 버렸을 수도 있습니다. 이때는 파일 시스템에 조회를 맡깁니다.

파일 시스템이 그 이름이 없다고 확인해 주면 그 결과도 저장할 수 있습니다. 파일이 없어도 어느 폴더에서 무슨 이름을 찾았는지는 알기 때문입니다. 부모와 이름을 남기고 inode를 가리키는 자리만 비워 둔 항목을 **negative dentry**라고 합니다.

```tree
title: 두 이름의 조회 결과가 모두 캐시에 남아 있을 때
root:
  t: release
  d: 부모 dentry
  children:
    - t: app.conf
      d: 파일의 inode를 가리킴
      tone: green
    - t: extra.conf
      d: inode가 없음
      tone: orange
foot: 같은 이름이라도 다른 폴더에서 찾을 때는 이 결과를 쓸 수 없습니다.
```

가령 프로그램이 시작할 때마다 추가 설정 파일 `extra.conf`를 찾는다고 해 봅니다. XFS 같은 로컬 파일 시스템에서는 오른쪽 항목이 유효한 동안 디스크를 읽지 않고도 없다고 답할 수 있습니다. 나중에 같은 폴더에 `extra.conf`를 만들면 커널은 비어 있던 자리에 새 inode를 연결할 수 있습니다.

네트워크로 파일을 공유하는 NFS에서는 다른 컴퓨터가 파일을 만들 수도 있습니다. 그래서 캐시에 항목이 있어도 정보가 여전히 맞는지 서버에 다시 물어볼 수 있습니다. [파일을 열려고 시도한 횟수](/posts/strace/)만 세어서는 경로를 찾느라 디스크를 몇 번 읽었는지 알 수 없습니다.

## 폴더에 x 하나를 더하면 결과가 갈립니다

캐시에 조회 결과가 남아 있어도 폴더의 검색 권한은 필요합니다. 서비스에서만 `EACCES`가 난다면 서비스와 같은 계정으로 같은 작업 폴더에서 확인합니다. 관리자 계정으로는 서비스가 멈춘 폴더를 그대로 지나칠 수 있습니다.

같은 PC의 작업 폴더에서 `release` 소유자에게만 검색 권한을 더합니다. 아래는 앞과 같은 `namei` 소스의 출력 형식을 따른 예시입니다.

```console
$ chmod u+x release
$ LC_ALL=C namei -l current/app.conf
f: current/app.conf
lrwxrwxrwx app app current -> release
drwx------ app app   release
-r-------- app app app.conf
$ LC_ALL=C namei -l current/locked.conf
f: current/locked.conf
lrwxrwxrwx app app current -> release
drwx------ app app   release
---------- app app locked.conf
```

두 파일 다 마지막 줄까지 권한이 나옵니다. `locked.conf`는 권한이 하나도 없는데도 보입니다. `namei`가 [파일 정보를 조회](https://man7.org/linux/man-pages/man2/stat.2.html)할 때는 그 파일의 읽기 권한이 필요 없기 때문입니다.

같은 작업 폴더에서 아까 쓴 스크립트를 다시 실행합니다. 아래는 `open(2)` 매뉴얼의 동작을 따른 출력 예시입니다.

```console
$ python3 check.py
current/app.conf 열림
current/locked.conf EACCES
current/extra.conf ENOENT
```

`app.conf`는 파일 권한을 그대로 뒀는데도 열립니다. `locked.conf`는 여전히 `EACCES`입니다. 이번에는 파일까지 찾았지만 읽기 권한이 없어 열지 못했습니다.

마지막 줄에서야 `ENOENT`가 나옵니다. 이제 커널이 `release` 안을 검색해 보고 `extra.conf`라는 이름이 없다고 답한 겁니다.

실습을 마치면 같은 셸에서 `cd ~ && rm -rf -- "${work:?}"`로 작업 폴더를 지웁니다. 읽기 전용 파일이 있어 `-f` 없이는 `rm`이 하나씩 묻습니다.
