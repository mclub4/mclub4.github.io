---
title: "해커가 서버에 들어오면 /tmp부터 찾는 이유"
description: "공격자가 /tmp에 파일을 두는 이유와 파일을 지운 뒤에도 실행 중인 프로그램을 찾는 법을 살펴봅니다."
category: security
level: 1
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "웹 앱의 취약점으로 명령을 실행할 때 얻는 권한은 앱을 실행한 계정에 따라 달라집니다."
  - "앱 계정이 `/tmp`에 임시 파일을 만들 수 있다면 공격자도 그곳에 악성 파일을 둘 수 있습니다."
  - "침해가 의심되면 임시 폴더의 파일과 실행 중인 프로그램의 경로, 실행 인자를 함께 봅니다."
tags: [/tmp, /dev/shm, noexec, 침해 대응, 채굴기, sticky bit]
needs: [permissions]
next: [kubeflow-miner, exposed-db]
sources:
  - { t: "Aqua의 perfctl 감염 과정 분석", u: "https://www.aquasec.com/blog/perfctl-a-stealthy-malware-targeting-millions-of-linux-servers/" }
  - { t: "리눅스 커널 문서의 tmpfs와 스왑", u: "https://docs.kernel.org/filesystems/tmpfs.html" }
  - { t: "리눅스 매뉴얼 proc_pid_exe(5)의 실행 파일 경로", u: "https://man7.org/linux/man-pages/man5/proc_pid_exe.5.html" }
  - { t: "리눅스 매뉴얼 proc_pid_cmdline(5)의 실행 인자", u: "https://man7.org/linux/man-pages/man5/proc_pid_cmdline.5.html" }
  - { t: "리눅스 매뉴얼 mount(8)의 noexec 옵션", u: "https://man7.org/linux/man-pages/man8/mount.8.html" }
---

웹 앱의 취약점으로 공격자가 서버에서 명령을 실행할 수 있게 됐습니다. 이 서버에서 웹 앱은 일반 계정인 `www-data`로 돌아갑니다. 이 계정으로는 여러 프로그램이 설치된 `/usr/bin`에 파일을 쓸 수 없습니다.

그래도 가상화폐 채굴기를 내려받아 둘 곳이 있습니다. 여러 프로그램이 임시 파일을 만드는 `/tmp`입니다.

공격자가 처음 얻는 권한은 앱을 어떤 계정으로 실행했느냐에 따라 달라집니다. 앱이 관리자 계정인 `root`로 돌고 있다면 처음부터 그 권한으로 명령을 실행할 수도 있습니다.

## 임시 폴더에 누가 쓸 수 있을까

리눅스 서버에서 세 폴더의 권한을 봅니다.

```console
$ stat -c '%A %n' /tmp /var/tmp /dev/shm
drwxrwxrwt /tmp
drwxrwxrwt /var/tmp
drwxrwxrwt /dev/shm
```

세 폴더의 권한 표시가 모두 `rwt`로 끝납니다. 소유자도 그룹 구성원도 아닌 사용자에게 쓰기 권한(`w`)이 있습니다. 끝의 `t`는 sticky bit입니다. 남의 파일을 지우거나 이름을 바꾸는 일을 제한하지만 새 파일을 만드는 일은 막지 않습니다.

```compare
title: 임시 파일이 언제까지 남을까
panels:
  - t: /tmp
    tone: red
    list:
      - 잠깐 쓸 파일을 둡니다
      - 부팅할 때 비울 수 있습니다
  - t: /var/tmp
    tone: orange
    list:
      - 재부팅 뒤에도 쓸 파일을 둡니다
      - 정리 정책에 따라 지울 수 있습니다
  - t: /dev/shm
    tone: blue
    list:
      - 보통 tmpfs를 씁니다
      - tmpfs의 파일은 재부팅하면 사라집니다
```

`tmpfs`는 메모리에 파일을 두는 파일 시스템입니다.

## 채굴기를 돌린 악성 프로그램이 남긴 흔적

Aqua 연구팀이 관찰한 사례에서 악성 프로그램 `perfctl`은 처음에 `httpd`라는 이름으로 실행됐습니다. 이후 실행 중인 프로그램 목록에는 다른 이름이 나타났습니다.

```flow
title: perfctl이 처음 실행한 파일을 지우기까지
dir: down
steps:
  - 취약점 악용 | 공격자가 악성 프로그램을 내려받습니다
  - t: httpd 실행
    d: /tmp에 자기 복사본을 만듭니다
    tone: red
  - t: 복사본 실행
    d: /tmp에서 sh라는 이름으로 돕니다
    tone: red
  - 원본 삭제 | 처음 띄운 프로그램을 끝내고 원본을 지웁니다
```

리눅스에서는 **실행 중인 복사본까지 지워도** 프로그램이 계속 돌 수 있습니다. 폴더에서 이름이 사라져도 프로그램이 사용 중인 파일의 내용은 남기 때문입니다.

## 어디를 봐야 할까

먼저 실행 권한이 붙은 파일을 찾습니다. 실습에 쓸 `sleep`은 지정한 시간만큼 기다렸다가 끝납니다. 리눅스 시험 서버의 Bash에서 `/tmp`가 연결된 파일 시스템의 옵션을 봅니다.

```console
$ findmnt -no TARGET,VFS-OPTIONS -T /tmp
/ rw,relatime
```

첫 칸의 `/`는 `/tmp`가 루트 파일 시스템에 속한다는 뜻입니다. `rw`가 보이면 읽기와 쓰기가 모두 가능합니다. 읽기 전용인 `ro`나 직접 실행을 막는 `noexec`가 보이면 실습을 건너뜁니다. 같은 시험 서버에서 빈 폴더를 만들고 `sleep`을 복사합니다.

```bash
work=$(mktemp -d /tmp/XXXXXXXX) && cd "$work" &&
sample=$(mktemp "$work/sleep.XXXXXX") &&
cat /usr/bin/sleep > "$sample" &&
chmod u+x "$sample"
```

같은 셸에서 실행 권한이 하나라도 붙은 일반 파일을 찾습니다. 실제 점검할 때는 `find` 앞에 `sudo`를 붙이고 `"$work"` 자리에 `/tmp /var/tmp /dev/shm`을 넣습니다.

```console
$ find "$work" -type f -perm /111 -print
/tmp/omuYlI7v/sleep.gHlCSO
```

실행 중인 프로그램을 프로세스라고 합니다. 리눅스의 `/proc`에는 프로세스 번호(PID)마다 폴더가 있습니다. 그 안의 `exe`는 실행 파일을 가리킵니다.

같은 셸에서 복사본을 5분(300초) 동안 실행합니다. `&`를 붙이면 끝날 때까지 기다리지 않고 다음 명령을 칠 수 있습니다. 방금 띄운 프로세스의 번호는 `$!`에 들어 있습니다. 아래 `[1] 29`의 29가 그 번호입니다. 경로를 확인한 뒤 실습용 복사본만 지웁니다.

```console
$ "$sample" 300 & pid=$!
[1] 29
$ sleep 1
$ readlink "/proc/$pid/exe"
/tmp/omuYlI7v/sleep.gHlCSO
$ unlink "$sample"
$ readlink "/proc/$pid/exe"
/tmp/omuYlI7v/sleep.gHlCSO (deleted)
```

`(deleted)`는 파일 이름이 지워졌다는 표시입니다. 패키지를 업데이트한 뒤 재시작하지 않은 서비스에도 붙을 수 있습니다.

**스크립트는 실행 인자도 봅니다.** 인자는 프로그램을 실행할 때 넘기는 값입니다. Bash에 스크립트 경로를 넘기면 `exe`는 Bash를 가리킵니다. 같은 시험 서버의 작업 폴더에서 실행 권한이 없는 스크립트로 확인합니다.

```console
$ script=$(mktemp "$work/test.XXXXXX") && printf 'sleep 300\n' > "$script"
$ stat -c '%A %n' "$script"
-rw------- /tmp/omuYlI7v/test.ElktEx
$ bash "$script" & pid=$!
[2] 36
$ find "$work" -type f -perm /111 -print
$ readlink "/proc/$pid/exe"
/usr/bin/bash
$ tr '\0' '\n' < "/proc/$pid/cmdline"
bash
/tmp/omuYlI7v/test.ElktEx
```

`find`에는 아무것도 나오지 않습니다. `cmdline`에 든 인자를 한 줄에 하나씩 읽으니 스크립트 경로가 보입니다.

## PID를 모를 때는 어떻게 찾을까

점검할 서버에서 `exe`가 임시 폴더 안의 파일이나 지워진 파일을 가리키는지 봅니다. 이어서 `ps`로 실행 인자에 임시 경로가 있는지도 확인합니다. 아래는 시험 서버에서 두 프로세스가 끝나기 전에 확인한 출력입니다.

```console
$ ls -l /proc/[0-9]*/exe 2>/dev/null | grep -E '/tmp/|/dev/shm/| \(deleted\)$'
lrwxrwxrwx 1 app  app  0 Dec 24 11:35 /proc/29/exe -> /tmp/omuYlI7v/sleep.gHlCSO (deleted)
$ ps -ww -eo pid,user,lstart,args | grep -E '[/]tmp/|[/]dev/shm/'
     29 app      Thu Dec 24 11:35:33 2026 /tmp/omuYlI7v/sleep.gHlCSO 300
     36 app      Thu Dec 24 11:35:34 2026 bash /tmp/omuYlI7v/test.ElktEx
```

`/tmp/`는 `/var/tmp/`에도 들어 있습니다. 두 번째 결과는 왼쪽부터 PID, 계정, 시작 시각, 실행 명령입니다. PID가 36인 Bash는 실행 인자에만 임시 경로가 보입니다. 다른 계정의 `exe`는 일반 계정으로 읽을 수 없어 실제 점검에는 `sudo`를 씁니다. 프로그램이 실행 인자를 바꿀 수도 있습니다. 경로만으로 악성 여부를 판단하지 않습니다.

실습 프로세스는 `kill %1 %2`로 끝냅니다. 스크립트가 띄운 `sleep`은 300초 뒤 저절로 끝납니다.

> [!WARNING]
> 침해가 의심되면 파일을 지우거나 재부팅하기 전에 대응 절차에 따라 서버를 격리합니다. PID는 다른 프로세스가 다시 쓸 수 있습니다. 증거 수집 직전에 시작 시각과 실행 경로를 다시 대조합니다. 접근을 제한한 별도 저장소에 새 폴더를 만들어 기존 증거를 덮어쓰지 않게 보관합니다.

## 막는 방법

마운트는 파일 시스템을 폴더에 연결하는 일입니다. `/tmp`를 따로 마운트한다면 `noexec` 옵션으로 그 안의 파일을 직접 실행하지 못하게 할 수 있습니다. 그래도 Bash는 읽기 권한이 있는 스크립트를 열어 명령을 실행할 수 있습니다.

같은 작업 폴더에서 마운트 설정 파일 둘을 비교합니다. 실제 설정은 그대로 둡니다.

```console
$ before=$(mktemp ./before.XXXXXX)
$ after=$(mktemp ./after.XXXXXX)
$ printf 'tmpfs /tmp tmpfs nosuid,nodev 0 0\n' > "$before"
$ printf 'tmpfs /tmp tmpfs nosuid,nodev,noexec 0 0\n' > "$after"
$ findmnt -sF "$before" -no TARGET,OPTIONS
/tmp nosuid,nodev
$ findmnt -sF "$after" -no TARGET,OPTIONS
/tmp nosuid,nodev,noexec
```

두 번째 설정에만 `noexec`가 있습니다. 이제 `cd ~ && rm -r "$work"`로 작업 폴더를 지웁니다.

[데비안 13](https://www.debian.org/releases/trixie/release-notes/issues.en.html)처럼 systemd의 [`tmp.mount`](https://github.com/systemd/systemd/blob/v257/units/tmp.mount)가 `/tmp`를 마운트한다면 `sudo systemctl edit tmp.mount`로 추가 설정을 만듭니다. `[Mount]` 아래에 `systemctl cat tmp.mount`의 `Options=` 줄을 그대로 옮기고 끝에 `,noexec`를 붙입니다. `/etc/fstab`에 `/tmp` 줄이 있다면 그 줄의 옵션에 더합니다.

설정은 다음 부팅부터 적용됩니다. `sudo mount -o remount,noexec /tmp`로 바로 바꾸면 `/tmp`에서 프로그램을 실행하던 설치 프로그램이나 서비스가 실패할 수 있습니다. 시험 서버에 먼저 적용하고 `findmnt -no TARGET,VFS-OPTIONS -T /tmp`를 다시 실행해 `noexec`를 찾습니다. 문제가 생기면 `sudo systemctl revert tmp.mount`로 추가 설정을 지우거나 fstab의 `noexec`를 뺍니다. 그다음 `sudo mount -o remount,exec /tmp`로 되돌립니다.

취약점이 그대로면 파일을 지워도 다시 생길 수 있으니 공격자가 이용한 웹 앱도 고칩니다.
