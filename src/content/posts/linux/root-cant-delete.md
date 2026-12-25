---
title: "root인데 파일이 지워지지 않을 때"
description: "sudo rm이 남긴 오류 문구와 lsattr 출력으로 파일을 지우지 못하는 이유를 찾습니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "`sudo rm`이 `Operation not permitted`로 끝나면 `lsattr`로 파일과 바로 위 폴더의 `i`, `a`를 확인합니다."
  - "파일이나 폴더에 둘 중 하나라도 붙어 있으면 root도 그 파일을 지울 수 없습니다."
  - "파일에만 `i`가 있고 보호를 풀어도 된다면 `sudo chattr -i 파일명`으로 해제한 뒤 다시 확인합니다."
tags: [chattr, lsattr, immutable, rm, 파일 권한, root_squash]
needs: [readonly-overwritten]
next: [deleted-but-full, tmp-first]
sources:
  - { t: "Linux 매뉴얼: chattr(1)", u: "https://man7.org/linux/man-pages/man1/chattr.1.html" }
  - { t: "e2fsprogs 1.47.4: 파일 속성을 읽는 fgetflags()", u: "https://github.com/tytso/e2fsprogs/blob/v1.47.4/lib/e2p/fgetflags.c" }
  - { t: "Linux 커널 6.12: may_delete()와 may_create()", u: "https://github.com/torvalds/linux/blob/v6.12/fs/namei.c#L3036-L3120" }
  - { t: "NFS 매뉴얼: exports(5)의 사용자 ID 매핑", u: "https://man7.org/linux/man-pages/man5/exports.5.html" }
  - { t: "SANS Internet Storm Center: RedTail 채굴 악성코드 분석", u: "https://isc.sans.edu/diary/31568" }
---

설정 파일을 바꾸기 전에 복사해 둔 `old.conf`가 있습니다. 새 설정이 잘 돌아가서 이제 옛 파일을 지우려고 합니다. 그런데 관리자(root) 권한으로도 지워지지 않습니다.

시험용 리눅스 서버에서 같은 오류를 만들어 봅니다. `sudo`를 쓸 수 있는 계정으로 ext4 파일 시스템에서 쓰기 권한이 있는 폴더를 고릅니다. 파일 속성을 읽고 바꾸는 두 명령 `lsattr`, `chattr`는 e2fsprogs 패키지에 들어 있습니다.

서버에서 빈 작업 폴더를 만들고 시험 파일에 삭제를 막는 속성(`i`)을 붙입니다. 준비 중에 오류가 나면 여기서 멈춥니다.

```bash
work=$(mktemp -d "$PWD/attr.XXXXXXXX") && cd "$work" &&
touch old.conf &&
sudo chattr +i old.conf
```

시험 서버의 같은 셸에서 파일을 지워 봅니다. `$PWD`가 앞서 만든 작업 폴더(`$work`)와 같을 때만 삭제를 시도합니다. 아래는 GNU `rm` 소스와 errno(3)의 오류 문구를 따른 영어 출력 예시입니다.

```console
$ [ "$PWD" = "$work" ] && sudo rm old.conf
rm: cannot remove 'old.conf': Operation not permitted
```

**`Operation not permitted`**가 나오면 `ls -l`에 보이지 않는 속성부터 살핍니다. 같은 서버의 작업 폴더에서 파일과 폴더 자체의 속성을 함께 확인합니다. 아래는 e2fsprogs 1.47.4의 `lsattr` 출력 형식을 따른 예시입니다.

```console
$ lsattr -d old.conf .
----i---------e------- old.conf
--------------e------- .
```

첫 줄 왼쪽에만 `i`가 있습니다. `i`는 immutable, 곧 파일을 바꿀 수 없다는 표시입니다. 이 속성이 붙으면 root도 파일을 지울 수 없습니다. 내용을 고치거나 이름을 바꾸는 일도 막힙니다.

두 번째 줄의 `.`은 현재 폴더입니다. `-d`를 붙이면 폴더 안의 파일을 하나씩 보여 주는 대신 폴더 자체의 속성을 보여 줍니다. 두 줄에 다 있는 `e`는 디스크에 데이터 위치를 기록하는 방식을 나타냅니다. 삭제를 막는 속성은 아닙니다.

`lsattr` 자체가 `Permission denied`로 끝날 때도 있습니다. 속성을 읽으려면 대상을 읽기 모드로 열어야 합니다. 서버에서 파일과 폴더의 접근 권한을 확인합니다. 관리자만 읽을 수 있다면 같은 폴더에서 `sudo lsattr -d old.conf .`로 다시 봅니다.

## 폴더까지 같이 보는 이유

`rm`은 폴더에서 `old.conf`라는 이름을 빼 달라고 커널에 요청합니다. 커널은 폴더에 쓰기와 실행 권한이 있는지 살핍니다. 파일 자체에 쓰기 권한이 있어도 파일이나 폴더의 속성이 삭제를 막을 수 있습니다.

`i`와 함께 볼 속성은 `a`(append only)입니다. 파일에 `a`가 붙으면 끝에 내용을 덧붙일 수만 있고 파일을 지울 수 없습니다. 폴더에 붙으면 새 이름을 추가할 수 있지만 기존 이름을 지울 수 없습니다.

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
  - t: 폴더에만 a
    sub: "`conf/` (a)"
    tone: orange
    list:
      - "`old.conf` · 삭제 불가"
      - "`new.conf` · 삭제 불가"
    note: 다른 이름으로 파일을 만들 수 있습니다.
foot: 폴더에 쓰기와 실행 권한이 있고 다른 제한은 없다고 봅니다.
```

폴더에만 `i`가 붙어 있어도 쓰기 권한이 있는 `new.conf`를 열어 내용을 고칠 수 있습니다. 다만 편집기가 새 파일을 만든 뒤 원래 이름으로 바꿔 저장한다면 폴더에서 막힙니다.

## i를 풀고 다시 확인합니다

운영 서버라면 먼저 누가 왜 파일을 보호해 뒀는지 확인합니다. 시험 서버의 작업 폴더에서 `chattr -i`로 시험 파일의 보호를 풉니다. 이어서 `lsattr`로 `i`가 사라졌는지 확인합니다. 이 예시도 e2fsprogs 1.47.4의 출력 형식에 맞췄습니다.

```console
$ [ "$PWD" = "$work" ] && sudo chattr -i old.conf
$ lsattr -d old.conf .
--------------e------- old.conf
--------------e------- .
```

`i`만 사라지고 `e`는 그대로 남았습니다. 두 줄 어디에도 `a`가 없으니 시험 서버의 작업 폴더에서 다시 지워 봅니다. GNU `rm`이 성공하면 아래처럼 셸의 `echo`가 확인 문구를 출력합니다.

```console
$ [ "$PWD" = "$work" ] && sudo rm old.conf && echo '삭제 성공'
삭제 성공
```

실습을 마치면 같은 셸에서 `cd ~ && rmdir -- "$work"`로 빈 작업 폴더를 지웁니다.

## 어느 명령에서 어떤 오류가 났을까

같은 `Operation not permitted`라도 `rm`과 `chattr`는 확인할 곳이 다릅니다. 표의 조회 명령은 오류가 난 서버에서 `old.conf`가 있는 폴더를 기준으로 실행합니다.

| 명령과 오류 문구 | 먼저 확인할 곳 |
| --- | --- |
| `rm`에서 `Operation not permitted` | `lsattr -d old.conf .`로 파일과 폴더의 `i`, `a`를 봅니다. |
| `rm`에서 `Read-only file system` | `findmnt -T old.conf -o TARGET,OPTIONS`로 읽기 전용(`ro`)인지 봅니다. |
| `rm`에서 `Device or resource busy` | `findmnt -M old.conf`로 그 경로에 다른 파일을 마운트했는지 봅니다. |
| NFS에서 `sudo rm`이 `Permission denied` | 서버의 `root_squash` 설정과 공유 폴더 권한을 봅니다. |
| 컨테이너에서 `chattr -i`가 `Operation not permitted` | 실행한 프로세스에 `CAP_LINUX_IMMUTABLE` 권한이 있는지 봅니다. |

리눅스는 root가 할 수 있는 일을 잘게 나눠 프로세스에 따로 줄 수 있습니다. 이렇게 나눈 권한 하나를 capability라고 합니다. 컨테이너 안에서 root로 실행해도 `CAP_LINUX_IMMUTABLE`이 빠져 있으면 `i`를 풀 수 없습니다.

컨테이너 안에 `getpcaps`가 있다면 `chattr`를 실행한 셸에서 `getpcaps $$`를 실행합니다. 현재 셸의 권한 목록에서 `cap_linux_immutable`에 `e`가 붙어 있는지 봅니다. `e`는 그 권한이 현재 유효하다는 뜻입니다. 권한 이름 없이 `=ep`만 나오면 모든 권한이 유효합니다. 다만 새로 실행한 프로세스와 셸은 권한이 다를 수 있습니다.

[사용자 이름 공간(user namespace)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)을 쓰면 컨테이너 안의 root를 호스트의 일반 계정에 연결할 수 있습니다. rootless 컨테이너가 그 예입니다. 이렇게 연결하면 컨테이너 안에서 `e`가 보여도 `i`를 풀 수 없습니다. [커널이 호스트 쪽에서 이 권한을 확인하기](https://github.com/torvalds/linux/blob/v6.12/fs/ioctl.c#L592-L597) 때문입니다.

네트워크로 폴더를 공유하는 NFS에서는 **어느 컴퓨터의 root인지**가 중요합니다. 서버가 `root_squash`를 쓰면 다른 컴퓨터에서 root로 보낸 요청을 익명 사용자의 요청으로 처리합니다.

```seq
title: NFS 서버가 root_squash를 쓸 때
actors: [클라이언트, NFS 서버]
msgs:
  - { from: 클라이언트, to: NFS 서버, t: sudo rm old.conf, d: root로 삭제 요청 }
  - { note: 익명 사용자로 권한 검사, at: NFS 서버, tone: orange }
  - { from: NFS 서버, to: 클라이언트, t: Permission denied, tone: red }
  - { from: 클라이언트, to: NFS 서버, t: rm old.conf, d: app으로 삭제 요청 }
  - { from: NFS 서버, to: 클라이언트, t: 삭제 성공, tone: green }
foot: app과 익명 사용자 모두 공유 폴더에 실행 권한이 있지만 app만 쓸 수 있습니다. 다른 제한은 없다고 봅니다.
```

그래서 평소에 `app` 계정으로 잘 지우던 파일이 `sudo`를 붙였을 때만 안 지워질 수 있습니다.

> [!WARNING]
> SSH 로그인을 허용할 공개 키를 적어 두는 파일이 `~/.ssh/authorized_keys`입니다. RedTail 채굴 악성코드를 퍼뜨린 공격자는 여기에 자기 키를 넣었습니다. 그러고는 파일에 `i`와 `a`를 함께 걸었습니다. 모르는 키가 보인다면 속성을 풀거나 파일을 지우기 전에 파일과 접속 기록을 보존합니다.
