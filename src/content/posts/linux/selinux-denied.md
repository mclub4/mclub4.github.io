---
title: "권한은 755인데 왜 Permission denied일까"
description: "RHEL 10에서 파일 권한이 맞는데도 Apache가 403을 반환할 때 AVC 기록으로 원인을 찾고 restorecon으로 파일의 SELinux 유형을 바로잡습니다."
category: linux
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "리눅스는 파일을 열 때 일반 권한부터 확인합니다. 권한이 755여도 enforcing 모드에서는 SELinux 정책이 허용해야 파일을 읽을 수 있습니다."
  - "`ls -Z`로 파일의 SELinux 유형을 보고 `ausearch -m AVC`로 거부 기록을 찾습니다. 파일 유형이 잘못됐다면 `restorecon`으로 기본값을 복원합니다."
  - "기본 유형부터 바꿔야 한다면 `semanage fcontext`로 규칙을 추가한 뒤 `restorecon`을 실행합니다. `setenforce 0`을 쓰면 시스템 전체에서 SELinux가 접근을 차단하지 않으므로 해결책이 아닙니다."
tags: [SELinux, restorecon, semanage, AVC, Permission denied, RHEL]
needs: [permissions]
next: [capabilities, file-acl]
sources:
  - { t: "RHEL 10 문서, Using SELinux (web.archive.org 보관본)", u: "https://web.archive.org/web/20260513082426/https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/html-single/using_selinux/index" }
  - { t: "libselinux v3.12.1 소스, restorecon -v가 찍는 메시지", u: "https://github.com/SELinuxProject/selinux/blob/v3.12.1/libselinux/src/selinux_restorecon.c#L865-L869" }
  - { t: "Apache httpd 2.4.72 소스, 파일을 열지 못하면 403", u: "https://github.com/apache/httpd/blob/2.4.72/server/core.c#L4993-L5002" }
  - { t: "audit v4.2.2 ausearch(8), -ts recent의 뜻", u: "https://github.com/linux-audit/audit-userspace/blob/v4.2.2/docs/ausearch.8" }
---

RHEL 10 서버 `web-01`에서 Apache 웹 서버(httpd)를 실행 중입니다. 홈 폴더에서 만든 `index.html`을 `mv`로 `/var/www/html`에 옮겼습니다. `chmod 755`로 권한도 바꿨는데 브라우저에는 403 Forbidden이 뜹니다. httpd 오류 로그에는 `(13)Permission denied`가 남습니다.

## 파일의 SELinux 유형을 확인합니다

`web-01`은 enforcing 모드로 부팅합니다. 이 모드에서는 SELinux가 정책에 어긋나는 접근을 막습니다. 서버에서 `curl -sI`로 HEAD 요청을 보내고 `head -1`로 응답의 첫 줄만 봅니다. Apache httpd 2.4.72 소스를 바탕으로 쓴 응답 예시입니다.

```console
$ curl -sI http://localhost/index.html | head -1
HTTP/1.1 403 Forbidden
```

SELinux가 파일과 프로세스에 붙이는 보안 정보를 **문맥**이라고 합니다.

같은 서버에서 `stat -c`로 출력할 항목을 지정합니다. `%A`는 권한, `%U`는 소유자, `%C`는 SELinux 문맥, `%n`은 파일 이름입니다. GNU coreutils 9.13의 출력 형식에 Red Hat 문서의 문맥을 넣은 예시입니다.

```console
$ stat -c '%A %U %C %n' /var/www/html/index.html
-rwxr-xr-x app unconfined_u:object_r:user_home_t:s0 /var/www/html/index.html
```

맨 앞의 `rwxr-xr-x`는 숫자로 755입니다. [일반 권한](/posts/permissions/)을 보면 소유자, 그룹, 그 밖의 사용자 모두 파일을 읽을 수 있습니다. 이 예에서는 상위 폴더의 권한이나 접근 제어 목록(ACL)도 httpd를 막지 않습니다.

소유자 `app` 다음에 `사용자:역할:유형:수준` 순서로 문맥이 나옵니다. SELinux 정책은 주로 세 번째 항목인 **유형**을 봅니다. 유형 이름은 `_t`로 끝납니다. `ls -Z`로도 문맥을 확인할 수 있습니다.

Red Hat 문서에 따르면 `/var/www/html`의 파일 유형은 보통 `httpd_sys_content_t`입니다. httpd 프로세스의 유형은 `httpd_t`입니다. SELinux 정책은 `httpd_t`가 `httpd_sys_content_t` 파일을 읽도록 허용합니다.

그런데 `index.html`의 유형은 홈 폴더의 파일에 붙는 `user_home_t`입니다. `mv`로 옮겨도 원래 유형이 남을 수 있습니다.

## 일반 권한 검사를 통과해도 SELinux가 막을 수 있습니다

리눅스는 파일을 열 때 사용자와 그룹에 따라 권한을 확인합니다. 이를 DAC(Discretionary Access Control)라고 합니다. DAC가 읽기를 거부하면 SELinux는 그 요청을 검사하지 않습니다. 이때는 SELinux 거부 기록도 남지 않습니다.

`web-01`에서 httpd는 DAC 검사를 통과합니다. 하지만 이 서버의 SELinux 정책에 따르면 `httpd_t`는 `user_home_t` 파일을 읽을 수 없습니다.

```flow
title: httpd가 index.html을 열 때
steps:
  - httpd 요청 | 유형은 httpd_t
  - { t: DAC 검사, d: rwxr-xr-x라 통과, tone: green }
  - { t: SELinux 검사, d: user_home_t 읽기 불허, tone: red }
  - { t: 거부, d: AVC 기록을 남기고 403, tone: red }
```

SELinux는 접근 허용 여부를 AVC(Access Vector Cache)라는 캐시에 저장합니다. 감사 서비스 `auditd`는 기본 설정에서 AVC 거부 기록을 `/var/log/audit/audit.log`에 남깁니다.

`web-01`에서 `ausearch`로 최근 10분간의 AVC 기록을 찾습니다. 아래는 Red Hat 문서에 나온 다른 파일의 거부 기록입니다. 파일 유형은 Samba 공유에 쓰는 `samba_share_t`입니다. 한 줄을 네 줄로 나눴습니다.

```console
$ sudo ausearch -m AVC -ts recent
...
type=AVC msg=audit(1226874073.147:96): avc:  denied  { getattr } for  pid=2465
comm="httpd" path="/var/www/html/file1" dev=dm-0 ino=284133
scontext=unconfined_u:system_r:httpd_t:s0
tcontext=unconfined_u:object_r:samba_share_t:s0 tclass=file
```

`comm`은 명령 이름이고 `path`는 대상 파일의 경로입니다. `denied { getattr }`는 SELinux가 httpd의 파일 상태 조회를 막았다는 뜻입니다.

`scontext`는 프로세스의 문맥이고 `tcontext`는 대상 파일의 문맥입니다. `web-01`에서는 `index.html`의 거부 기록을 찾아 `tcontext`에 `user_home_t`가 있는지 봅니다. 거부된 동작은 위 예와 다를 수 있습니다.

기록이 없으면 먼저 `auditd`가 실행 중인지 확인합니다. SELinux의 `dontaudit` 규칙 때문에 일부 거부 기록이 빠질 수도 있습니다. 이 경우에는 `web-01`에서 [`sudo semodule -DB`](https://github.com/SELinuxProject/selinux/blob/v3.12.1/policycoreutils/semodule/semodule.8)로 `dontaudit`을 잠시 끕니다. 요청을 다시 보내고 로그를 확인한 뒤에는 `sudo semodule -B`로 규칙을 다시 켭니다. 끈 동안에는 평소 숨기던 거부 기록이 많이 쌓이므로 확인이 끝나면 바로 되돌립니다.

## restorecon으로 파일 유형을 기본값으로 되돌립니다

`web-01`에서 `matchpathcon -V`로 현재 문맥과 경로의 기본 문맥을 비교합니다. Red Hat 문서에 나온 출력의 첫 줄을 두 줄로 나눴습니다.

```console
$ matchpathcon -V /var/www/html/*
/var/www/html/index.html has context unconfined_u:object_r:user_home_t:s0,
should be system_u:object_r:httpd_sys_content_t:s0
...
```

`has context` 뒤의 현재 유형은 `user_home_t`입니다. `should be` 뒤의 기본 유형은 `httpd_sys_content_t`입니다.

`web-01`에서 `restorecon -v`를 실행하고 같은 주소로 다시 요청을 보냅니다. 여기서는 유형만 바뀌므로 사용자 항목에 `unconfined_u`가 남습니다. 출력은 libselinux v3.12.1과 Apache httpd 소스를 따른 예시입니다. `Relabeled`로 시작하는 메시지는 두 줄로 나눴습니다.

```console
$ sudo restorecon -v /var/www/html/index.html
Relabeled /var/www/html/index.html from unconfined_u:object_r:user_home_t:s0
to unconfined_u:object_r:httpd_sys_content_t:s0
$ curl -sI http://localhost/index.html | head -1
HTTP/1.1 200 OK
```

처음 장면의 `chmod 755`는 필요 이상입니다. httpd가 읽기만 하는 웹 문서 파일은 `644`면 충분합니다.

## 새 경로의 기본 유형이 맞지 않으면 규칙을 추가합니다

이번에는 웹 문서를 `/srv/myweb`에 둔다고 가정합니다. RHEL 10에서 `/srv`의 유형은 `var_t`입니다. 그 아래에 새로 만든 폴더와 파일도 보통 이 유형을 물려받습니다. `/srv/myweb`의 기본 유형도 `var_t`라서 `restorecon`만으로는 `httpd_sys_content_t`로 바뀌지 않습니다.

`semanage fcontext -a`는 경로의 기본 유형을 정하는 규칙만 추가합니다. 기존 파일에는 `restorecon`으로 새 규칙을 적용합니다. `-R`을 붙이면 하위 폴더와 파일까지 처리합니다.

`semanage`는 `policycoreutils-python-utils` 패키지에 들어 있습니다. `web-01`에서 Red Hat 문서에 나온 두 명령을 차례로 실행합니다. 출력은 앞서 본 libselinux의 메시지 형식을 따른 예시입니다.

```console
$ sudo semanage fcontext -a -t httpd_sys_content_t "/srv/myweb(/.*)?"
$ sudo restorecon -R -v /srv/myweb
Relabeled /srv/myweb from unconfined_u:object_r:var_t:s0
to unconfined_u:object_r:httpd_sys_content_t:s0
...
```

경로 끝에 `(/.*)?`를 붙이면 규칙이 `/srv/myweb` 자체와 그 아래 모든 경로에 적용됩니다. 이 규칙은 설정에 남으므로 나중에 `restorecon`을 다시 실행해도 같은 유형을 적용합니다.

httpd가 웹 문서를 찾는 폴더는 `DocumentRoot`로 지정합니다. 이 설정은 따로 `/srv/myweb`으로 바꿉니다. [httpd 기본 설정](https://github.com/apache/httpd/blob/2.4.72/docs/conf/httpd.conf.in#L115-L118)은 `<Directory />`에서 모든 접근을 막고 웹 문서 폴더만 따로 허용합니다. 그래서 `/srv/myweb`에 대한 `<Directory>` 구역과 `Require all granted`도 함께 추가해야 다시 403이 나지 않습니다.

## setenforce 0으로는 파일 유형이 바뀌지 않습니다

`setenforce 0`은 시스템 전체에서 SELinux를 permissive 모드로 바꿉니다. 이 모드에서 SELinux는 정책 위반을 기록하되 접근을 차단하지 않습니다. 이 예처럼 SELinux만 접근을 막았다면 403은 사라집니다.

```compare
title: 403이 사라지는 두 방법
panels:
  - t: setenforce 0
    tone: red
    steps:
      - SELinux 차단 중지 | 정책 위반은 기록
      - enforcing으로 재부팅 | 다시 403
  - t: restorecon
    tone: green
    steps:
      - 이 파일의 유형만 바꿈 | 나머지 차단은 그대로
      - 재부팅 뒤에도 유지 | 파일에 붙은 문맥
```

Red Hat은 운영 서버에서 permissive 모드를 권장하지 않습니다. `setenforce`는 부팅 설정을 바꾸지 않습니다. `web-01`을 재부팅하면 SELinux는 다시 enforcing 모드로 동작합니다.

커널 명령줄에서 SELinux를 아예 끄면 새 파일에 문맥이 붙지 않아 나중에 다시 켜기 어렵습니다.

파일 유형을 고친 뒤에는 `web-01`에서 `getenforce`를 실행합니다. `Enforcing`이 나오면 같은 주소로 `curl` 요청을 다시 보냅니다. `200 OK`가 돌아오면 SELinux가 정책을 적용하는 상태에서도 httpd가 파일을 읽을 수 있습니다.
