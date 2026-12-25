---
title: "logrotate 뒤에도 앱은 왜 옛 파일에 로그를 쓸까"
description: "logrotate가 로그 이름을 바꾼 뒤에도 앱이 옛 파일에 쓰는 이유와 create, copytruncate 방식의 차이를 작업 폴더에서 확인합니다."
category: linux
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "logrotate의 create 방식은 로그 파일의 이름만 바꿉니다. 앱은 파일을 다시 열기 전까지 이름이 바뀐 옛 파일에 계속 씁니다."
  - "그래서 postrotate에서 앱에 로그를 다시 열라고 알립니다. nginx는 USR1 신호를 받으면 로그 파일을 다시 엽니다."
  - "copytruncate는 앱에 알리지 않아도 되지만 복사와 자르기 사이의 기록을 잃을 수 있습니다. O_APPEND 없이 로그를 연 앱이 자른 뒤 다시 쓰면 파일 앞부분이 0바이트로 채워집니다."
tags: [logrotate, 로그, inode, 파일 디스크립터, copytruncate, O_APPEND]
needs: [file-links]
next: [deleted-but-full, journal-boots, log-tail-offset]
sources:
  - { t: "logrotate 3.22.0 매뉴얼, logrotate(8)", u: "https://github.com/logrotate/logrotate/blob/3.22.0/logrotate.8.in" }
  - { t: "Linux 매뉴얼: rename(2)", u: "https://man7.org/linux/man-pages/man2/rename.2.html" }
  - { t: "Linux 매뉴얼: open(2)의 O_APPEND", u: "https://man7.org/linux/man-pages/man2/open.2.html" }
  - { t: "Linux 매뉴얼: lseek(2)의 hole", u: "https://man7.org/linux/man-pages/man2/lseek.2.html" }
  - { t: "nginx 문서: 로그 파일 교체와 USR1", u: "https://nginx.org/en/docs/control.html" }
---

밤마다 logrotate가 `app.log`를 정리하도록 설정했습니다. 다음 날 아침에 보니 `app.log`는 비어 있습니다. 옛 기록을 담을 `app.log.1`이 계속 커집니다.

## 작업 폴더에서 같은 일을 만들어 봅니다

logrotate는 로그 파일의 이름을 바꾸고 오래된 파일을 지우거나 압축하는 프로그램입니다. 이 일을 로그 교체(rotation)라고 합니다.

logrotate가 설치된 리눅스 시험 서버에서 일반 계정의 Bash로 작업 폴더와 설정 파일 `create.conf`를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work" &&
cat > create.conf <<EOF
$work/app.log {
    rotate 2
    create
}
EOF
```

`$work`는 작업 폴더의 경로로 바뀝니다. `rotate 2`는 옛 파일을 두 개까지 남깁니다. 기본값이 0이라서 이 줄이 없으면 옛 파일을 바로 지웁니다. `create`는 이름을 바꾼 직후 같은 이름의 빈 파일을 만듭니다.

앱 대신 지금 셸이 로그를 씁니다. `exec 3>>app.log`는 `app.log`를 열어 3번에 붙잡아 둡니다. 프로세스가 연 파일을 가리키는 이 번호를 파일 디스크립터(fd)라고 합니다.

같은 셸에서 한 줄을 쓰고 로그를 교체한 뒤 한 줄을 더 씁니다. `-f`는 조건과 상관없이 지금 교체하라는 뜻입니다. `-s state`는 교체 기록을 작업 폴더의 상태 파일에 남깁니다. 출력은 logrotate(8)와 rename(2) 매뉴얼의 동작을 따른 예시입니다.

```console
$ exec 3>>app.log
$ echo first >&3
$ logrotate -f -s state create.conf
$ echo second >&3
$ cat app.log
$ cat app.log.1
first
second
```

교체한 뒤에 쓴 `second`가 `app.log.1`에 들어갔습니다. 같은 셸에서 `-ef`로 3번 fd(`/proc/$$/fd/3`)와 `app.log.1`이 같은 파일인지 봅니다.

```console
$ [[ /proc/$$/fd/3 -ef app.log.1 ]] && echo 같은 파일
같은 파일
```

## 이름이 바뀌어도 fd는 같은 inode를 가리킵니다

리눅스는 파일을 inode라는 번호로 구별합니다. [링크 글](/posts/file-links/)에서 본 것처럼 파일 이름은 폴더 안에서 inode를 가리키는 항목입니다. fd도 이름이 아니라 열 때 찾은 inode를 가리킵니다.

create 방식에서 logrotate는 `rename()`으로 `app.log`를 `app.log.1`로 바꿉니다. rename(2) 매뉴얼은 옛 경로로 열어 둔 fd에는 영향이 없다고 적습니다. 그다음 만든 빈 `app.log`는 다른 inode를 받습니다.

```map
title: 교체 직후의 이름과 inode, fd
size: [10.4, 5]
nodes:
  - { id: n1, x: 0, y: 0.3, w: 2.8, h: 1.6, t: app.log.1, d: 바뀐 이름 }
  - { id: n2, x: 0, y: 3.1, w: 2.8, h: 1.6, t: app.log, d: 새로 만든 이름 }
  - { id: a, x: 4.2, y: 0.3, w: 2.4, h: 1.6, t: inode A, d: "first, second", tone: blue }
  - { id: b, x: 4.2, y: 3.1, w: 2.4, h: 1.6, t: inode B, d: 비어 있음 }
  - { id: fd, x: 8, y: 0.3, w: 2.4, h: 1.6, t: fd 3, d: 셸이 쓰는 번호, tone: orange }
edges:
  - { from: n1, to: a }
  - { from: n2, to: b }
  - { from: fd, to: a, tone: orange }
```

## 앱이 로그를 다시 열게 합니다

앱이 같은 이름으로 파일을 다시 열면 됩니다. 같은 셸에서 해 봅니다.

```console
$ exec 3>>app.log
$ echo third >&3
$ cat app.log
third
$ [[ /proc/$$/fd/3 -ef app.log ]] && echo 같은 파일
같은 파일
```

실제 서비스에서는 교체 직후 `postrotate`와 `endscript` 사이의 명령으로 앱에 알립니다. nginx의 master 프로세스는 USR1 신호를 받으면 로그 파일을 다시 엽니다.

nginx가 설치된 Debian 서버에서 패키지가 넣은 설정을 읽어 봅니다. 출력은 [Debian 13 패키지의 원본 파일](https://salsa.debian.org/nginx-team/nginx/-/blob/debian/1.26.3-3+deb13u11/debian/nginx-common.nginx.logrotate)에서 `prerotate` 부분만 줄였습니다.

```console
$ cat /etc/logrotate.d/nginx
/var/log/nginx/*.log {
	daily
	missingok
	rotate 14
	compress
	delaycompress
	notifempty
	create 0640 www-data adm
	sharedscripts
	prerotate
		...
	endscript
	postrotate
		invoke-rc.d nginx rotate >/dev/null 2>&1
	endscript
}
```

`daily`는 하루에 한 번 교체하고, `rotate 14`는 14개까지 남깁니다. `missingok`는 로그가 없어도 오류를 내지 않고, `notifempty`는 빈 로그를 건너뜁니다. `compress`는 옛 파일을 gzip으로 압축하고, `delaycompress`는 앱이 잠시 더 쓸 수 있는 `.1` 파일의 압축을 다음 교체로 미룹니다.

`sharedscripts`는 맞는 파일이 여럿이어도 `postrotate`를 한 번만 실행합니다. `invoke-rc.d nginx rotate`는 [Debian의 init 스크립트](https://salsa.debian.org/nginx-team/nginx/-/blob/debian/1.26.3-3+deb13u11/debian/nginx-common.nginx.init)를 거쳐 master에 USR1을 보냅니다.

## copytruncate는 같은 파일을 비웁니다

앱에 알릴 방법이 없을 때는 `copytruncate`를 씁니다. 로그를 복사해 둔 뒤 원래 파일을 0바이트로 자릅니다. 이름과 inode가 그대로라서 앱은 계속 같은 파일에 씁니다. 매뉴얼에 따르면 복사와 자르기 사이에 쓴 로그는 잃을 수 있습니다.

커널은 열린 파일마다 다음에 쓸 위치인 파일 오프셋을 기억합니다. Bash의 `>>`는 `O_APPEND` 플래그를 붙여 파일을 엽니다. 그러면 커널이 쓸 때마다 오프셋을 파일 끝으로 옮깁니다. `>`로 열면 플래그가 없어서 자른 뒤에도 옛 오프셋에서 이어 씁니다.

같은 셸에서 두 로그의 설정을 저장합니다.

```bash
cat > copy.conf <<EOF
$work/copy.log $work/append.log {
    rotate 2
    copytruncate
}
EOF
```

같은 셸에서 `copy.log`는 `>`로, `append.log`는 `>>`로 열고 `-d`로 할 일을 미리 봅니다. `-d`는 로그와 상태 파일을 바꾸지 않고 메시지만 출력합니다. 출력은 logrotate 3.22.0 소스의 메시지 형식을 따른 예시이고, 작업 폴더 경로는 `sed`로 지웠습니다.

```console
$ exec 4>copy.log 5>>append.log
$ echo first >&4; echo first >&5
$ logrotate -d -f -s state copy.conf 2>&1 |
  grep -E '^(copying|truncating)' | sed "s#$work/##g"
copying copy.log to copy.log.1
truncating copy.log
copying append.log to append.log.1
truncating append.log
```

같은 셸에서 실제로 교체하고 한 줄씩 더 씁니다. `od -c`는 파일의 바이트를 한 글자씩 보여 줍니다. 출력은 open(2), lseek(2), od(1) 매뉴얼의 동작을 따른 예시입니다.

```console
$ logrotate -f -s state copy.conf
$ echo second >&4; echo second >&5
$ cat copy.log.1
first
$ od -c copy.log
0000000  \0  \0  \0  \0  \0  \0   s   e   c   o   n   d  \n
0000015
$ od -c append.log
0000000   s   e   c   o   n   d  \n
0000007
```

`\0`은 값이 0인 바이트이고, 줄 앞의 숫자는 8진수 바이트 위치입니다. 4번 fd는 `first`와 줄바꿈을 쓴 오프셋 6을 기억했다가 그 자리부터 `second`를 씁니다. 앞의 6바이트는 아무도 쓰지 않은 구간(hole)이라 0으로 읽힙니다. 8진수 15는 13바이트(6 + 7)입니다. `append.log`는 자른 뒤의 끝인 맨 앞부터 써서 7바이트입니다.

앱이 로그를 다시 열 수 있다면 create 방식에 `postrotate`로 알리는 쪽을 고릅니다. copytruncate를 써야 한다면 앱이 `O_APPEND`로 여는지 먼저 확인합니다.

실습이 끝나면 같은 셸에서 fd를 닫고 작업 폴더를 지웁니다.

```bash
exec 3>&- 4>&- 5>&-
cd / && rm -r -- "$work"
```

> [!WARNING]
> 운영 서버에서 설정을 고친 뒤에는 `sudo logrotate -d /etc/logrotate.d/설정파일`로 먼저 확인합니다. `-f`는 바로 교체하므로 확인용으로 쓰지 않습니다.
