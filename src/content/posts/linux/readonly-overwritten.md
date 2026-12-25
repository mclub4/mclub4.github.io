---
title: "읽기 전용 파일이 덮어써지는 이유"
description: "chmod 444로 막아 둔 파일이 mv 한 번에 바뀝니다. ls -li로 교체 전후의 파일 번호를 따라가 봅니다."
category: linux
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "chmod 444를 실행하면 일반 계정으로는 해당 파일을 쓰기용으로 열 수 없습니다."
  - "두 파일이 있는 폴더에 쓰기와 검색 권한이 있으면 보통 mv로 읽기 전용 파일을 교체할 수 있습니다."
  - "파일 소유자가 Vim에서 `:w!`로 저장하면 Vim이 쓰기 권한을 잠깐 켜기도 합니다."
tags: [chmod, inode, Vim, backupcopy, rename, sticky bit]
needs: [permissions]
next: [root-cant-delete]
sources:
  - { t: "Linux 매뉴얼: rename(2)", u: "https://man7.org/linux/man-pages/man2/rename.2.html" }
  - { t: "Linux 매뉴얼: inode(7)", u: "https://man7.org/linux/man-pages/man7/inode.7.html" }
  - { t: "GNU sed 4.10 소스 코드: 임시 파일로 원본 교체", u: "https://cgit.git.savannah.gnu.org/cgit/sed.git/plain/sed/execute.c?h=v4.10" }
  - { t: "Vim 도움말: backupcopy", u: "https://vimhelp.org/options.txt.html#%27backupcopy%27" }
  - { t: "Vim 9.2.1588 소스 코드: 파일을 저장하는 buf_write()", u: "https://raw.githubusercontent.com/vim/vim/v9.2.1588/src/bufwrite.c" }
---

실수로 설정을 바꾸지 않으려고 파일을 읽기 전용으로 만들었습니다. Vim에서 한 줄을 고치고 저장하려니 읽기 전용이라는 경고가 뜹니다. 그런데 `:w!`로 강제 저장하니 내용이 바뀝니다. 다시 봐도 파일은 여전히 읽기 전용입니다.

## 같은 이름으로 다른 파일을 옮겨 봅니다

리눅스 시험 서버에서 일반 계정으로 Bash를 엽니다. 빈 작업 폴더를 만들고 이후 실습은 같은 셸에서 이어 갑니다.

```bash
work=$(mktemp -d) && cd "$work"
```

서버의 작업 폴더에서 파일을 만들고 `chmod 444`로 모두에게 읽기 권한만 줍니다. 출력은 Bash 매뉴얼의 동작을 따른 영문 예시입니다.

```console
$ echo old > app.conf
$ chmod 444 app.conf
$ echo new >> app.conf
bash: app.conf: Permission denied
$ cat app.conf
old
```

`>>`는 파일 끝에 내용을 덧붙이라는 뜻입니다. 셸은 `echo`를 실행하기 전에 파일을 쓰기용으로 엽니다. 여기서 거절당해 원래 내용인 `old`만 남습니다.

`ls -li`의 맨 앞 숫자가 **inode 번호**입니다. 같은 파일 시스템 안에서 파일을 구별하는 번호입니다. 번호가 어떻게 바뀌는지 보려고 두 파일의 권한은 일부러 같게 맞춥니다.

서버의 작업 폴더에서 두 번째 파일을 만들고 첫 번째 파일과 교체합니다. 출력은 `ls(1)` 형식을 따른 예시로, 번호와 시각은 환경마다 다릅니다.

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

`app.conf`의 번호가 5999456에서 5999458로 바뀌었습니다. 방금 전까지 `next.conf`에 붙어 있던 번호입니다. 교체 후 보이는 권한도 `next.conf`의 권한입니다. `-f`는 덮어쓸지 묻지 말라는 뜻입니다.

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

같은 폴더에서 `mv`는 리눅스에 이름을 바꿔 달라고 요청합니다. `rename()`은 파일 내용을 그대로 두고 폴더에서 이름과 번호의 짝을 바꿉니다. 그래서 이 두 일반 파일에 쓰기 권한이 없어도 됩니다.

대신 **폴더의 권한**을 봅니다. 이름으로 파일을 찾으려면 검색 권한(`x`)이 필요합니다. 그 이름을 지우거나 새로 붙이려면 쓰기 권한(`w`)도 있어야 합니다. 두 권한이 다 있으면 보통 읽기 전용 파일도 교체할 수 있습니다.

서버의 같은 폴더에서 GNU `sed -i`로 글자만 바꿔 봅니다. 출력은 GNU sed 소스 코드와 `ls(1)` 형식을 따른 예시입니다.

```console
$ sed -i 's/new/old/' app.conf
$ ls -li app.conf
5999464 -r--r--r-- 1 app app 4 Dec 24 15:54 app.conf
$ cat app.conf
old
```

5999464는 `sed`가 만든 임시 파일의 번호입니다. `sed`는 원본을 읽고 글자를 바꾼 결과를 임시 파일에 씁니다. 마지막에 그 임시 파일에 `app.conf`라는 이름을 붙입니다.

## Vim도 파일을 교체했을까요?

이번에는 원본에 직접 쓰도록 백업 방식을 정해 봅니다. 서버의 작업 폴더에서 개인 설정을 읽지 않고 Vim을 엽니다. 출력은 앞의 `ls -li` 예시에서 번호와 권한만 뽑은 결과입니다.

```console
$ ls -li app.conf | awk '{print $1, $2}'
5999464 -r--r--r--
$ vim -Nu NONE -i NONE -n app.conf
```

서버에서 연 Vim에 다음 명령을 한 줄씩 입력합니다. 임시 폴더도 백업 대상에 넣고 원본을 복사해 백업합니다. 읽기 전용 경고가 뜨면 Enter를 눌러 계속합니다.

```text
:set nobackup writebackup backupskip= backupcopy=yes
:set cpoptions-=W
:%s/old/new/
:w!
:q
```

서버의 같은 셸에서 다시 확인합니다. Vim의 저장 코드와 `ls(1)` 형식을 따른 예시입니다.

```console
$ ls -li app.conf | awk '{print $1, $2}'
5999464 -r--r--r--
$ cat app.conf
new
```

번호와 권한은 그대로인데 내용은 `new`입니다. 파일 소유자는 자기 파일의 권한을 바꿀 수 있습니다. 위처럼 `cpoptions`에 `W`가 없으면 소유자가 `:w!`로 저장할 때 Vim이 소유자 쓰기 권한을 켭니다. 원본에 쓰고 나면 그 권한을 다시 뺍니다.

평소 설정을 보려면 서버에서 `vim app.conf`로 다시 엽니다. Vim에서 먼저 `:set backup? writebackup? patchmode? backupskip?`를 입력합니다. `nobackup`처럼 앞에 `no`가 붙으면 꺼진 상태입니다.

`backup`이나 `writebackup`이 켜져 있으면 백업을 시도합니다. 원본을 따로 보관하는 `patchmode`에 값이 있어도 마찬가지입니다. 다만 파일 경로가 `backupskip`의 패턴과 맞으면 백업을 건너뜁니다.

`backup`을 켜면 저장 후에도 백업이 남습니다. 위 실습처럼 `writebackup`만 켜면 저장에 성공한 뒤 백업을 지웁니다. 백업 대상이면 같은 Vim에서 `:set backupcopy?`로 방식을 확인하고 `:q`로 닫습니다.

| backupcopy | 백업에 성공한 경우 | 저장 후 inode 번호 |
| --- | --- | --- |
| `yes` | 원본을 복사해 두고 원본에 씁니다 | 같습니다 |
| `no` | 원본을 백업 이름으로 옮기고 새 파일에 씁니다 | 바뀝니다 |
| `auto` | 파일에 따라 Vim이 고릅니다 | 둘 다 가능합니다 |

유닉스의 기본값은 `auto`입니다. [Vim 도움말](https://vimhelp.org/options.txt.html#%27backupcopy%27)에 따르면 파일이 링크가 아니고 소유자, 그룹, 권한을 새 파일에 옮길 수 있으면 `no`처럼 새 파일로 교체합니다. 그래서 평소에 `:w!`로 저장한 파일은 inode 번호가 바뀌는 경우가 많습니다. 링크이거나 속성을 옮길 수 없으면 `yes`처럼 원본에 씁니다. `/tmp/*`처럼 `backupskip`에 걸려 백업을 건너뛸 때도 원본에 바로 씁니다.

실습을 마치면 같은 셸에서 `cd ~ && rm -rf -- "${work:?}"`로 작업 폴더를 지웁니다. `app.conf`가 읽기 전용이라 `-f` 없이는 `rm`이 하나씩 묻습니다.

## 배포할 때는 일부러 파일을 교체합니다

배포 스크립트가 설정 파일을 비우고 한 줄씩 새로 씁니다. 그 사이에 서비스가 파일을 열면 절반만 쓴 설정을 읽을 수도 있습니다.

이럴 때는 같은 폴더에 임시 파일을 만듭니다. 여기에 새 설정을 끝까지 쓰고 문법 검사도 마칩니다. 임시 파일의 소유자와 그룹, 권한을 배포 기준에 맞춥니다. 서비스 계정으로 그 파일을 열어 읽을 수 있는지도 확인합니다.

검사를 통과하면 `rename()` 한 번으로 기존 파일을 교체합니다. 다른 프로그램이 그 이름으로 파일을 열면 이전 파일과 새 파일 중 하나만 보입니다. 중간에 이름이 사라지는 순간도 없습니다. 이런 교체를 **원자적 교체**라고 합니다.

```seq
title: 같은 app.conf를 열어도 읽는 내용이 다릅니다
actors: [서비스 A, 파일 시스템, 서비스 B]
msgs:
  - { from: 서비스 A, to: 파일 시스템, t: app.conf 열기 }
  - { note: A가 연 파일은 5999456, at: 서비스 A }
  - { note: "새 파일의 소유자와 권한 확인, 서비스 계정으로 읽기 시험" }
  - { note: 같은 폴더에서 rename()으로 app.conf를 5999458로 교체, tone: blue }
  - { from: 서비스 B, to: 파일 시스템, t: app.conf 열기 }
  - { from: 파일 시스템, to: 서비스 B, t: new 읽음, tone: green }
  - { from: 파일 시스템, to: 서비스 A, t: old 읽음, tone: orange }
```

서비스 A는 교체가 끝난 뒤에 읽었는데도 `old`를 받았습니다. 한 번 열어 둔 파일을 읽을 때는 폴더에서 이름을 다시 찾지 않기 때문입니다. 새 설정을 읽으려면 서비스가 `app.conf`를 다시 열어야 합니다.

## 교체까지 막으려면 어디를 봐야 할까요?

서버의 설정 폴더에서 `ls -ld . app.conf`로 폴더와 파일의 소유자, 그룹, 권한을 확인합니다. 설정을 배포할 때만 바꾼다면 배포 계정을 파일과 폴더의 소유자로 둡니다. 서비스 계정에는 파일을 읽고 폴더를 검색할 권한만 줍니다.

예를 들어 배포 계정은 `ubuntu`, 서비스 계정이 속한 그룹은 `app`입니다. 서버의 설정 폴더에서 소유자와 그룹을 정하고 권한을 줄입니다. 폴더는 `710`, 파일은 `640`으로 바꿉니다.

바꾸기 전에 같은 폴더에서 `stat -c '%U:%G %a %n' . app.conf`를 실행해 원래 소유자와 권한을 작업 기록에 적어 둡니다. 되돌릴 때는 적어 둔 값으로 `sudo chown`과 `sudo chmod`를 다시 실행합니다. `710`이면 서비스 계정이 폴더에 새 파일을 만들 수 없습니다. 서비스가 이 폴더에 로그나 임시 파일을 쓰는지 먼저 확인하고, 서버가 여러 대라면 한 대에서 먼저 바꿔 서비스가 설정을 읽는지 봅니다.

바꾼 뒤에는 같은 명령으로 다시 확인합니다. `ls(1)` 형식에 따라 권한과 소유자, 그룹, 이름만 뽑은 예시입니다.

```console
$ sudo chown ubuntu:app . app.conf
$ sudo chmod 710 .
$ sudo chmod 640 app.conf
$ ls -ld . app.conf | awk '{print $1, $3, $4, $NF}'
drwx--x--- ubuntu app .
-rw-r----- ubuntu app app.conf
```

그룹 권한을 보면 폴더는 `--x`, 파일은 `r--`입니다. 서비스 계정은 설정을 읽을 수 있지만 내용을 쓰거나 파일을 교체할 수 없습니다.

> [!WARNING]
> 여러 계정에 쓰기를 허용한 공유 폴더에서는 sticky bit로 삭제와 교체를 제한할 수 있습니다. 이때 일반 사용자는 자신이 소유한 파일만 지우거나 교체할 수 있습니다. 폴더 소유자는 예외입니다.
