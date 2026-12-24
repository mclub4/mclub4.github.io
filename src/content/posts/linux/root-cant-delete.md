---
title: "root인데 파일이 지워지지 않을 때"
description: "sudo rm이 남긴 오류 문구와 lsattr 출력으로 파일을 지우지 못하는 이유를 찾습니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "`sudo rm`도 `Operation not permitted`로 끝나면 `lsattr`로 파일과 상위 폴더에 `i`가 붙었는지 봅니다."
  - "`i`는 root도 파일을 지우지 못하게 막는 속성입니다. 보호를 풀어도 되는 파일이면 `sudo chattr -i 파일명`으로 해제한 뒤 지웁니다."
tags: [chattr, lsattr, immutable, rm, 파일 권한, root_squash]
needs: [readonly-overwritten]
next: [deleted-but-full, tmp-first]
sources:
  - { t: "Linux 매뉴얼: chattr(1)", u: "https://man7.org/linux/man-pages/man1/chattr.1.html" }
  - { t: "Linux 매뉴얼: unlink(2)의 오류 코드", u: "https://man7.org/linux/man-pages/man2/unlink.2.html" }
  - { t: "Linux 커널: fs/namei.c의 may_delete()", u: "https://github.com/torvalds/linux/blob/v6.12/fs/namei.c#L3056-L3097" }
  - { t: "NFS 매뉴얼: exports(5)의 사용자 ID 매핑", u: "https://man7.org/linux/man-pages/man5/exports.5.html" }
  - { t: "SANS Internet Storm Center: RedTail 채굴 악성코드 분석", u: "https://isc.sans.edu/diary/31568" }
---

설정 파일을 바꾸기 전에 복사해 둔 `old.conf`가 있습니다. 새 설정이 잘 돌아가서 이제 옛 파일을 지우려고 합니다. 그런데 관리자 권한으로도 지워지지 않습니다.

```console
$ sudo rm old.conf
rm: cannot remove 'old.conf': Operation not permitted
```

관리자 권한으로 실행한 `rm`이 **`Operation not permitted`**로 끝났습니다. 이럴 때는 `ls -l`에 나오는 읽기·쓰기·실행 권한보다 파일 속성을 먼저 봅니다.

```console
$ lsattr -d old.conf .
----i---------e------- old.conf
--------------e------- .
```

첫 줄 왼쪽에만 `i`가 있습니다. `i`는 immutable, 곧 파일을 바꿀 수 없다는 표시입니다. 이 속성이 붙으면 root도 파일을 지울 수 없습니다. 내용을 고치거나 이름을 바꾸는 일도 막힙니다.

두 번째 줄의 `.`은 현재 폴더입니다. `-d`를 붙이면 폴더 안의 파일을 하나씩 보여 주는 대신 폴더 자체의 속성을 보여 줍니다. 두 줄에 다 있는 `e`는 디스크에 데이터 위치를 기록하는 방식을 나타냅니다. 삭제를 막는 속성은 아닙니다.

## 폴더까지 같이 보는 이유

`old.conf`에 한 줄을 더 쓰면 파일 내용이 바뀝니다. 그럼 `rm old.conf`를 실행하면 어디가 바뀔까요?

폴더에는 파일 이름과 파일을 가리키는 번호가 한 쌍으로 들어 있습니다. `rm`은 여기서 `old.conf`라는 이름을 빼 달라고 커널에 요청합니다. 이때 커널은 먼저 폴더에 쓰기와 실행 권한이 있는지 살핍니다. 그다음 지우려는 파일에 `i`가 붙었는지 검사합니다.

파일 자체의 쓰기 권한은 여기서 따지지 않습니다. 그래서 읽기 전용 파일도 지울 수 있습니다. 반대로 `ls -l`에 쓰기 권한이 보여도 `i`가 붙어 있으면 지울 수 없습니다.

```compare
title: 같은 폴더에 두 파일이 있을 때
panels:
  - t: 파일에만 i
    sub: "`conf/`"
    tone: blue
    list:
      - "`old.conf` (i) · 삭제 불가"
      - "`new.conf` · 삭제 가능"
    note: 다른 이름으로 파일을 만들 수 있습니다.
  - t: 폴더에만 i
    sub: "`conf/` (i)"
    tone: orange
    list:
      - "`old.conf` · 삭제 불가"
      - "`new.conf` · 삭제 불가"
    note: 새 파일도 만들 수 없습니다.
foot: 폴더에 쓰기와 실행 권한이 있고 다른 제한은 없다고 봅니다.
```

폴더에만 `i`가 붙었다면 `new.conf`의 내용은 고칠 수 있을까요? 파일 자체에 쓰기 권한이 있다면 열어서 내용을 고칠 수 있습니다. 다만 편집기가 새 파일을 만든 뒤 원래 이름으로 바꿔 저장한다면 폴더에서 막힙니다.

## i를 풀고 다시 확인합니다

`chattr`는 파일 속성을 바꾸는 명령입니다. `+i`로 보호하고 `-i`로 풉니다. ext4, XFS, Btrfs에서 이 속성을 쓸 수 있습니다.

먼저 누가 왜 `old.conf`를 보호해 뒀는지 확인합니다. 지워도 되는 파일이라면 그 파일에서만 `i`를 뺍니다.

```console
$ sudo chattr -i old.conf
$ lsattr -d old.conf .
--------------e------- old.conf
--------------e------- .
$ sudo rm old.conf
```

`lsattr` 출력을 다시 보면 `i`만 사라지고 `e`는 그대로 남았습니다.

그런데 `a`도 붙어 있었다면 `rm`에서 또 같은 오류가 납니다. `a`는 파일 끝에 내용을 덧붙이는 일만 허용하는 속성입니다. 기존 기록을 지우지 못하게 로그 파일에 설정하기도 합니다.

## 어느 명령에서 어떤 오류가 났을까

오류 문구를 보면 원인을 좁힐 수 있습니다. 같은 `Operation not permitted`라도 `rm`과 `chattr`는 확인할 곳이 다릅니다.

| 명령과 오류 문구 | 먼저 확인할 곳 |
| --- | --- |
| `rm`에서 `Operation not permitted` | `lsattr -d old.conf .`로 파일과 폴더의 `i`, `a`를 봅니다. |
| `rm`에서 `Read-only file system` | `findmnt -T old.conf -o TARGET,OPTIONS`로 읽기 전용(`ro`)인지 봅니다. |
| `rm`에서 `Device or resource busy` | `findmnt -M old.conf`로 그 경로에 다른 파일을 마운트했는지 봅니다. |
| NFS에서 `sudo rm`이 `Permission denied` | 서버의 `root_squash` 설정과 공유 폴더 권한을 봅니다. |
| 컨테이너에서 `chattr -i`가 `Operation not permitted` | 실행한 프로세스에 `CAP_LINUX_IMMUTABLE` 권한이 있는지 봅니다. |

리눅스는 root가 할 수 있는 일을 잘게 나눠 프로세스에 따로 줄 수 있습니다. 이렇게 나눈 권한 하나를 capability라고 합니다. 컨테이너 안에서 root로 실행해도 `CAP_LINUX_IMMUTABLE`이 빠져 있으면 `i`를 풀 수 없습니다.

네트워크로 폴더를 공유하는 NFS에서는 **어느 컴퓨터의 root인지**가 중요합니다. 서버가 `root_squash`를 쓰면 다른 컴퓨터에서 root로 보낸 요청을 익명 사용자의 요청으로 처리합니다.

```seq
title: 공유 폴더에 app만 쓰기 권한이 있다면
actors: [클라이언트, NFS 서버]
msgs:
  - { from: 클라이언트, to: NFS 서버, t: sudo rm old.conf, d: root로 삭제 요청 }
  - { note: 익명 사용자로 권한 검사, at: NFS 서버, tone: orange }
  - { from: NFS 서버, to: 클라이언트, t: Permission denied, tone: red }
  - { from: 클라이언트, to: NFS 서버, t: rm old.conf, d: app으로 삭제 요청 }
  - { from: NFS 서버, to: 클라이언트, t: 삭제 성공, tone: green }
```

그래서 평소에 `app` 계정으로 잘 지우던 파일이 `sudo`를 붙였을 때만 안 지워질 수 있습니다.

> [!WARNING]
> SSH 로그인을 허용할 공개 키를 적어 두는 파일이 `~/.ssh/authorized_keys`입니다. RedTail 채굴 악성코드를 퍼뜨린 공격자는 여기에 자기 키를 넣었습니다. 그러고는 파일에 `i`와 `a`를 함께 걸었습니다. 모르는 키가 보인다면 속성을 풀거나 파일을 지우기 전에 파일과 접속 기록을 보존합니다.
