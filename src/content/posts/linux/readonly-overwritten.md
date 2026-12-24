---
title: "읽기 전용 파일이 덮어써지는 이유"
description: "chmod 444로 막아 둔 파일이 mv 한 번에 바뀝니다. ls -li로 교체 전후의 파일 번호를 따라가 봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "chmod 444를 실행하면 일반 계정으로는 해당 파일을 쓰기용으로 열 수 없습니다."
  - "파일 이름은 폴더에 적혀 있어서, 폴더에 쓰기와 검색 권한이 있으면 보통 그 이름을 다른 파일에 붙일 수 있습니다."
  - "파일 소유자가 Vim에서 `:w!`로 저장하면 Vim이 쓰기 권한을 잠깐 켜기도 합니다."
tags: [chmod, inode, Vim, backupcopy, rename, sticky bit]
needs: [permissions]
next: [root-cant-delete]
sources:
  - { t: "Linux 매뉴얼: rename(2)", u: "https://man7.org/linux/man-pages/man2/rename.2.html" }
  - { t: "GNU sed 매뉴얼: -i 옵션", u: "https://www.gnu.org/software/sed/manual/sed.pdf#page=7" }
  - { t: "Vim 도움말: backupcopy", u: "https://vimhelp.org/options.txt.html#%27backupcopy%27" }
  - { t: "Vim 소스 코드: 파일을 저장하는 buf_write()", u: "https://github.com/vim/vim/blob/master/src/bufwrite.c" }
  - { t: "Linux 매뉴얼: chattr(1)", u: "https://man7.org/linux/man-pages/man1/chattr.1.html" }
---

실수로 설정을 바꾸지 않으려고 파일을 읽기 전용으로 만들었습니다. Vim에서 한 줄을 고치고 저장하려니 읽기 전용이라는 경고가 뜹니다. 그런데 `:w!`로 강제 저장하니 내용이 바뀝니다. 다시 봐도 파일은 여전히 읽기 전용입니다.

## 같은 이름으로 다른 파일을 옮겨 봅니다

일반 계정으로 빈 폴더에 파일을 하나 만듭니다. `chmod 444`로 소유자와 그룹, 그 밖의 사용자에게 모두 읽기 권한만 줍니다.

```console
$ echo old > app.conf
$ chmod 444 app.conf
$ echo new > app.conf
bash: app.conf: Permission denied
$ cat app.conf
old
```

셸은 `>`를 보면 `echo`를 실행하기 전에 먼저 `app.conf`를 쓰기용으로 엽니다. 여기서 거절당했으니 원래 내용인 `old`가 남아 있습니다.

이번에는 옆에 파일을 하나 더 만들고 똑같이 읽기 전용으로 둡니다. `ls -li`의 맨 앞 숫자가 **inode 번호**입니다. 같은 파일 시스템 안에서 파일을 구별하는 번호입니다.

```console
$ echo new > next.conf
$ chmod 444 next.conf
$ ls -li app.conf next.conf
5999456 -r--r--r-- 1 app app 4 Dec 24 15:54 app.conf
5999458 -r--r--r-- 1 app app 4 Dec 24 15:54 next.conf
$ mv -f next.conf app.conf
$ ls -li app.conf
5999458 -r--r--r-- 1 app app 4 Dec 24 15:54 app.conf
$ cat app.conf
new
```

`app.conf`의 번호가 5999456에서 5999458로 바뀌었습니다. 방금 전까지 `next.conf`에 붙어 있던 번호입니다. `-f`는 덮어쓸지 묻지 말라는 뜻입니다. 파일 권한은 건드리지 않습니다.

## 파일 이름은 폴더에 적혀 있습니다

폴더에는 파일 이름과 inode 번호가 한 쌍으로 적혀 있습니다. 리눅스는 `app.conf`를 열 때마다 폴더에서 이 이름에 해당하는 번호를 찾습니다.

```compare
title: 폴더에 남은 이름과 번호
panels:
  - t: mv 전
    code: |
      app.conf    → 5999456
      next.conf   → 5999458
    note: 5999456에는 old가 들어 있습니다.
  - t: mv 후
    tone: blue
    code: |
      app.conf    → 5999458
    note: 5999458에는 처음부터 new가 들어 있었습니다.
```

같은 폴더에서 `mv`는 리눅스에 이름을 바꿔 달라고 요청합니다. 이때 쓰는 함수가 `rename()`입니다. 리눅스는 파일 내용을 그대로 두고 폴더에서 이름과 번호의 짝만 바꿉니다. 그래서 파일의 쓰기 권한은 확인하지 않습니다.

대신 **폴더의 권한**을 봅니다. 이름으로 파일을 찾으려면 검색 권한(`x`)이 필요합니다. 그 이름을 지우거나 새로 붙이려면 쓰기 권한(`w`)도 있어야 합니다. 두 권한이 다 있으면 보통 읽기 전용 파일도 교체할 수 있습니다.

파일 안에서 글자만 고치는 듯한 GNU `sed -i`도 마찬가지입니다.

```console
$ sed -i 's/new/old/' app.conf
$ ls -li app.conf
5999464 -r--r--r-- 1 app app 4 Dec 24 15:54 app.conf
$ cat app.conf
old
```

이번에는 어디서 5999464가 나왔을까요? `sed`가 원본을 읽고 글자를 바꾼 결과를 임시 파일에 썼습니다. 마지막에 그 임시 파일에 `app.conf`라는 이름을 붙였습니다.

## Vim도 파일을 교체했을까요?

저장 전후에 번호가 같을 때도 있습니다. 파일 소유자는 자기 파일의 권한을 바꿀 수 있습니다. 소유자가 `:w!`를 입력하면 Vim이 쓰기 권한을 잠깐 켜기도 합니다. 원본에 새 내용을 쓰고 나면 권한을 원래대로 돌려놓습니다.

Vim이 저장할 때 백업을 만든다면 `:set backupcopy?`로 백업 방식을 확인해 보세요.

| backupcopy | 백업을 만드는 방법 | 저장 후 inode 번호 |
| --- | --- | --- |
| `yes` | 원본을 복사해 두고 원본에 씁니다 | 같습니다 |
| `no` | 원본을 백업 이름으로 옮기고 새 파일에 씁니다 | 바뀝니다 |
| `auto` | 파일에 따라 Vim이 고릅니다 | 둘 다 가능합니다 |

## 배포할 때는 일부러 파일을 교체합니다

배포 스크립트가 설정 파일을 비우고 한 줄씩 새로 씁니다. 그 사이에 서비스가 파일을 열면 절반만 쓴 설정을 읽을 수도 있습니다.

이럴 때는 같은 폴더에 임시 파일을 만듭니다. 여기에 새 설정을 끝까지 쓰고 문법 검사도 마칩니다. 그다음 `rename()` 한 번으로 기존 파일을 교체합니다. 다른 프로그램이 그 이름으로 파일을 열면 이전 파일과 새 파일 중 하나만 보입니다. 중간에 이름이 사라지는 순간도 없습니다. 이런 교체를 **원자적 교체**라고 합니다.

```seq
title: 같은 app.conf를 열어도 읽는 내용이 다릅니다
actors: [서비스 A, 파일 시스템, 서비스 B]
msgs:
  - { from: 서비스 A, to: 파일 시스템, t: app.conf 열기 }
  - { note: A가 연 파일은 5999456, at: 서비스 A }
  - { note: 배포 스크립트가 app.conf를 5999458로 교체, tone: blue }
  - { from: 서비스 B, to: 파일 시스템, t: app.conf 열기 }
  - { from: 파일 시스템, to: 서비스 B, t: new 읽음, tone: green }
  - { from: 파일 시스템, to: 서비스 A, t: old 읽음, tone: orange }
```

서비스 A는 교체가 끝난 뒤에 읽었는데도 `old`를 받았습니다. 한 번 열어 둔 파일을 읽을 때는 폴더에서 이름을 다시 찾지 않기 때문입니다. 새 설정을 읽으려면 서비스가 `app.conf`를 다시 열어야 합니다.

## 교체까지 막으려면 어디를 봐야 할까요?

설정 파일이 있는 폴더에서 `ls -ld .`로 폴더 자체의 소유자와 권한을 확인합니다. 설정을 배포할 때만 바꾼다면 배포 계정을 파일과 폴더의 소유자로 둡니다. 서비스 계정에는 파일을 읽고 폴더를 검색할 권한만 줍니다.

여럿이 파일을 만들어야 하는 공유 폴더라면 `chmod +t .`로 sticky bit를 켭니다. 그러면 일반 사용자는 자신이 소유한 파일만 지우거나 교체할 수 있습니다. 폴더 소유자는 예외입니다.

> [!WARNING]
> 파일 시스템이 지원한다면 `sudo chattr +i app.conf`로 수정과 삭제, 이름 변경까지 막을 수 있습니다. 이 속성을 켜 두면 배포 스크립트도 설정을 교체하지 못합니다. 다음 배포 전에 `sudo chattr -i app.conf`로 풀어야 합니다.
