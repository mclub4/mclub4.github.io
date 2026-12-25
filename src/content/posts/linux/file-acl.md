---
title: "그룹에서 쓰기 권한을 뺐는데 왜 app도 못 쓸까"
description: "ls -l의 권한 끝에 +가 보이면 getfacl로 어떤 계정이 파일에 쓸 수 있는지 확인합니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스에서 파일의 접근 ACL에 `mask`가 있으면 `chmod g-w`는 그 `mask`에서 쓰기 권한을 뺍니다."
  - "파일 소유자가 아닌 `app`에 따로 `rw-`를 줬어도 `mask`가 `r--`이면 `getfacl`에 실제 권한이 `#effective:r--`로 나옵니다."
  - "`mask`에 쓰기를 돌려주기 전에 그룹 항목과 이름을 지정한 다른 사용자 항목에도 `w`가 남아 있는지 확인합니다."
tags: [ACL, getfacl, setfacl, chmod, mask, 파일 권한]
needs: [umask-default, group-session]
next: [root-cant-delete]
sources:
  - { t: "리눅스 매뉴얼 acl(5), 접근 판정 순서와 파일 권한 표시", u: "https://man7.org/linux/man-pages/man5/acl.5.html" }
  - { t: "getfacl(1), 실제 권한과 기본 ACL 표시", u: "https://man7.org/linux/man-pages/man1/getfacl.1.html" }
  - { t: "setfacl(1), 항목 수정과 mask 계산", u: "https://man7.org/linux/man-pages/man1/setfacl.1.html" }
  - { t: "리눅스 6.12 소스, ACL 검사와 chmod 처리, 기본 ACL 상속", u: "https://github.com/torvalds/linux/blob/v6.12/fs/posix_acl.c" }
  - { t: "POSIX test(1p), 쓰기 권한 검사와 종료 코드", u: "https://man7.org/linux/man-pages/man1/test.1p.html" }
---

공유 폴더에 `app` 계정으로 점검 기록을 남깁니다. 동료들은 기록을 읽기만 하면 되니 `app`에 따로 쓰기 권한을 주고 그룹에서는 뺐습니다. 그런데 이제 `app`도 기록에 한 줄을 덧붙이지 못합니다.

## 권한 끝에 더하기가 붙었습니다

파일을 누가 읽고 쓸 수 있는지 사용자와 그룹별로 적어 둔 목록을 접근 ACL이라고 합니다. 리눅스에서 이 목록을 고칠 때는 `setfacl`을, 읽을 때는 `getfacl`을 씁니다.

두 명령이 설치된 시험용 리눅스 서버를 씁니다. 여기서는 `/tmp`에서 POSIX ACL을 쓸 수 있고, 새 파일에 물려줄 기본 ACL은 없다고 가정합니다.

예시에서 파일 소유자와 파일 그룹은 둘 다 `ubuntu`입니다. 기록을 남길 일반 계정은 `app`, 동료들의 그룹은 `logs`입니다. 이름은 서버에 맞게 바꿉니다. 소유자는 `sudo -u app`으로 `test` 명령을 실행할 수 있어야 합니다.

서버에서 `ubuntu`로 새 Bash 셸을 열고 빈 작업 폴더에 `note`를 만듭니다. `setfacl -m`으로 사용자(`u`)와 그룹(`g`)에 읽기와 쓰기를 줍니다. 마지막 줄이 문제의 `chmod g-w`입니다.

```bash
work=$(mktemp -d /tmp/acl.XXXXXXXX) && cd "$work" &&
touch note &&
chmod u=rw,g=r,o= note &&
setfacl -m u:app:rw,g:logs:rw note &&
chmod g-w note
```

같은 서버의 작업 폴더에서 권한을 확인합니다. `ls -l`은 권한 부분만 봅니다. 아래 출력은 [acl(5)](https://man7.org/linux/man-pages/man5/acl.5.html#ACL_TEXT_FORMS)와 [getfacl(1)](https://man7.org/linux/man-pages/man1/getfacl.1.html)의 예제를 이 파일에 맞게 바꾼 예시입니다.

```console
$ ls -l note
-rw-r-----+ ...
$ getfacl note
# file: note
# owner: ubuntu
# group: ubuntu
user::rw-
user:app:rw-                    #effective:r--
group::r--
group:logs:rw-                  #effective:r--
mask::r--
other::---
```

`ls -l`의 `+`는 이 파일처럼 권한 아홉 칸에 다 담지 못한 항목이 있을 때 붙습니다. `getfacl`에서 **`user:app:rw-`의 오른쪽**을 봅니다. 왼쪽에는 쓰기 권한 `w`가 있는데 오른쪽에는 없습니다.

## app에는 어느 줄이 적용될까

커널은 먼저 파일을 열려는 계정이 소유자인지 확인합니다. 소유자라면 이름이 비어 있는 `user::` 줄을 봅니다. 위쪽의 `# owner`를 보니 소유자는 `ubuntu`입니다. `app`은 소유자가 아니니 커널은 이 계정의 이름이 적힌 `user:app:` 줄을 찾습니다.

이름이 맞는 사용자 항목이 있으면 거기서 허용 여부를 결정합니다. **그 줄에서 쓰기가 막혀도 그룹 권한으로 다시 시도하지 않습니다.** `app`이 `logs`에 속해 있어도 마찬가지입니다.

소유자도 아니고 자기 이름이 적힌 사용자 항목도 없을 때 그룹을 봅니다. `group::`은 파일에 지정된 그룹인 `ubuntu`, `group:logs:`는 따로 추가한 그룹입니다. 이때 기준은 [파일을 여는 프로세스의 그룹 목록](/posts/group-session/)입니다.

여러 그룹에 속했다면 일치하는 그룹 항목 중 하나가 요청한 권한을 다 갖춰야 합니다. 읽기와 쓰기를 한꺼번에 요청했다면 한 그룹에 둘 다 있어야 합니다. 일치하는 그룹도 없을 때만 `other::`를 봅니다.

## chmod가 바꾼 줄은 mask입니다

`app`과 `logs` 두 줄에 모두 `w`가 있어도 한 줄을 더 봐야 합니다. `mask`는 이름을 지정한 사용자와 그룹이 가질 수 있는 최대 권한입니다. 파일에 지정된 그룹 `group::`도 이 제한을 받습니다. 소유자 `user::`와 나머지 사용자 `other::`는 받지 않습니다.

처음에 `setfacl -m`으로 두 항목을 추가할 때는 `mask`를 따로 지정하지 않았습니다. 이때 `setfacl`은 [기본 설정](https://man7.org/linux/man-pages/man1/setfacl.1.html#OPTIONS)에 따라 이 제한을 받는 항목들의 권한을 합칩니다. `group::`의 `r--`와 `app`, `logs`의 `rw-`를 합치면 `mask`는 `rw-`입니다.

접근 ACL에 `mask`가 있으면 [권한 아홉 칸](/posts/permissions/) 중 가운데 세 칸이 `mask`를 나타냅니다. 그래서 `chmod g-w`를 실행하면 `mask`에서 `w`가 빠집니다. `app`과 `logs`에 적어 둔 `rw-`는 그대로 남습니다.

`app`에는 **사용자 항목과 `mask` 양쪽에 있는 권한**만 남습니다. `rw-`와 `r--`에 공통으로 있는 권한은 읽기뿐입니다. 그룹 항목도 같은 방식으로 계산합니다. 실제 권한이 항목에 적힌 값과 다르면 `getfacl`이 그 옆에 `#effective:r--`처럼 결과를 표시합니다.

## 새 파일부터 쓰기가 막혔다면

파일을 만든 뒤에 `chmod`를 한 적이 없어도 같은 표시가 나올 수 있습니다. 이때는 파일이 생긴 폴더에서 `getfacl .`을 실행합니다. `default:`로 시작하는 줄이 [새 파일에 물려줄 기본 ACL](/posts/umask-default/)입니다.

예를 들어 폴더에 `default:user:app:rw-`와 `default:mask::rw-`가 있다고 해 봅니다. `ubuntu` 계정으로 실행한 프로그램이 새 파일을 만들면서 그룹에 읽기만 요청합니다. 그러면 새 파일의 `mask`는 `r--`가 됩니다. 파일에 `user:app:rw-`가 남아 있어도 `app`은 읽기만 할 수 있습니다.

새 하위 폴더는 접근 ACL과 함께 기본 ACL도 물려받습니다. 그래서 그 안에 새로 만드는 파일에도 같은 규칙이 이어집니다. 부모 폴더의 기본 ACL을 나중에 바꿔도 이미 만든 파일이나 하위 폴더는 바뀌지 않습니다. 앞에서 만든 `note`는 파일 자체의 접근 ACL을 고쳐야 합니다.

## 그룹은 읽기만, app은 쓰기까지 허용합니다

> [!WARNING]
> 지금 `note`에 `chmod g+w`만 실행하면 `logs`에도 쓰기 권한이 돌아옵니다. 처음 출력에서 `#effective:r--`가 붙은 두 줄을 함께 봐야 합니다.

```compare
title: "note에서 mask를 rw-로 넓힐 때"
panels:
  - t: mask만 변경
    tone: red
    code: |
      user:app:rw-
      group:logs:rw-
      mask::rw-
    note: app과 logs 모두 쓰기 가능
  - t: logs도 함께 변경
    tone: green
    code: |
      user:app:rw-
      group:logs:r--
      mask::rw-
    note: app은 쓰기 가능, logs는 읽기만
foot: "note 파일의 ACL만 비교합니다. 폴더를 지날 권한은 따로 필요합니다."
```

실습용 작업 폴더에는 처음에 소유자만 들어갈 수 있습니다. 먼저 `app`이 폴더 안에서 `note`를 찾을 수 있도록 [검색 권한](/posts/permissions/) `x`를 줍니다. 이어서 `app` 계정으로 `test -w`를 실행하면 파일 내용을 건드리지 않고 쓰기 권한을 확인할 수 있습니다.

시험 서버의 같은 Bash 셸에서 `echo $?`로 검사 결과를 확인합니다. 아래 숫자는 [test(1p)](https://man7.org/linux/man-pages/man1/test.1p.html)의 종료 코드 규칙을 따른 예시입니다.

```console
$ setfacl -m u:app:--x .
$ sudo -u app test -w "$work/note"; echo $?
1
```

[`sudo`가 명령을 정상적으로 실행했다면](https://man7.org/linux/man-pages/man8/sudo.8.html#EXIT_VALUE) `1`은 쓰기 권한 검사를 통과하지 못했다는 뜻입니다. 이제 `g:logs:r--`로 그룹에는 읽기만 남기고 `m::rw-`로 `mask`에 쓰기를 돌려줍니다.

시험 서버의 같은 셸에서 두 항목을 한 번에 바꾸고 다시 확인합니다. 출력은 `acl(5)`의 판정 순서와 `getfacl(1)`, `test(1p)`의 형식을 따른 예시입니다.

```console
$ setfacl -m g:logs:r--,m::rw- note
$ ls -l note
-rw-rw----+ ...
$ getfacl note
# file: note
# owner: ubuntu
# group: ubuntu
user::rw-
user:app:rw-
group::r--
group:logs:r--
mask::rw-
other::---
$ sudo -u app test -w "$work/note"; echo $?
0
```

`app` 줄에서 `#effective:r--`가 사라졌습니다. 종료 코드 `0`은 `app`이 쓰기 권한 검사를 통과했다는 뜻입니다. `ls -l`의 가운데 세 칸은 `rw-`로 바뀌었지만 두 그룹의 권한은 여전히 `r--`입니다.

실습이 끝나면 같은 셸에서 `cd / && rm -r -- "$work"`로 작업 폴더를 지웁니다.
