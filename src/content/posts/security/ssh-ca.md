---
title: "SSH 키를 서버마다 넣는 대신 SSH 인증서를 쓰면"
description: "OpenSSH 10.6p2에서 유효 기간이 짧은 사용자 인증서로 로그인하고 만료 전에 인증서를 폐기하는 방법을 설명합니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "서버에는 사용자 인증서를 발급하는 인증 기관(CA)의 공개 키를 등록합니다. 서버마다 authorized_keys를 고칠 일이 줄어듭니다."
  - "인증서에는 로그인할 계정 이름(principals)과 유효 기간을 넣습니다. 유효 기간을 정하는 -V를 빼면 인증서가 사실상 만료되지 않습니다."
  - "만료 전에 막아야 하면 KRL 파일에 일련번호를 적어 RevokedKeys로 거절합니다. 접속한 이름과 유효 기간이 맞고 신뢰하는 호스트 CA의 서명도 확인되면 첫 접속 때도 지문을 묻지 않습니다."
tags: [SSH, SSH 인증서, ssh-keygen, TrustedUserCAKeys, KRL, 호스트 CA]
needs: [ssh-host-key]
next: [sudo-scope, jump-host]
sources:
  - { t: "OpenSSH 10.6p2 ssh-keygen(1), CERTIFICATES와 KEY REVOCATION LISTS", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-keygen.1" }
  - { t: "OpenSSH 10.6p2 sshd_config(5), TrustedUserCAKeys와 RevokedKeys", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshd_config.5" }
  - { t: "OpenSSH 10.6p2 sshd(8), known_hosts의 @cert-authority", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshd.8" }
  - { t: "OpenSSH 10.6p2 소스, ssh-keygen의 인증서 출력", u: "https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-keygen.c" }
  - { t: "OpenSSH 릴리스 노트", u: "https://www.openssh.com/releasenotes.html" }
---

새 동료가 오면 서버 서른 대의 `authorized_keys`에 공개 키를 추가합니다. 퇴사하면 서버마다 그 키를 지웁니다. 그런데 반년 전에 퇴사한 동료의 키가 세 대에 남아 있습니다.

## 서버는 CA 공개 키로 서명을 확인합니다

인증 기관(CA, Certification Authority)은 사용자 공개 키에 서명해 인증서를 발급합니다. 인증서에는 키 ID와 로그인할 수 있는 이름 목록(principals), 유효 기간도 들어가고, CA가 이 전체에 서명합니다. OpenSSH 인증서는 웹에서 쓰는 X.509 인증서보다 형식이 단순합니다.

사용자는 로그인할 때 인증서와 함께 자신의 개인 키로 만든 서명을 보냅니다. 서버는 `TrustedUserCAKeys`로 지정한 파일에서 CA 공개 키를 읽어 인증서를 확인합니다. 사용자가 늘거나 줄어도 서버 설정은 그대로입니다. `authorized_keys`에 등록한 키도 계속 쓸 수 있습니다.

```seq
title: 서명은 한 번, 확인은 서버마다
actors: [사용자 PC, CA 관리 PC, 서버]
msgs:
  - { from: 사용자 PC, to: CA 관리 PC, t: 공개 키 }
  - { from: CA 관리 PC, to: 사용자 PC, t: "인증서(app, 8시간)", tone: blue }
  - { from: 사용자 PC, to: 서버, t: 인증서와 서명 }
  - { note: CA 서명과 폐기 여부 확인, at: 서버 }
  - { note: 유효 기간과 계정 이름(principals) 확인, at: 서버 }
  - { note: 사용자 서명까지 확인하면 인증 성공, at: 서버, tone: green }
```

## 사용자 인증서를 만듭니다

관리 PC의 빈 작업 폴더에서 CA 키를 만듭니다. CA 개인 키로 누구에게나 인증서를 발급할 수 있으니 암호를 설정합니다.

보통은 사용자가 자기 PC에서 키를 만들고 공개 키만 보냅니다. 실습에서는 같은 폴더에 암호 없이 시험용 키 `alice`를 만듭니다.

```bash
work=$(mktemp -d /tmp/ssh-ca.XXXXXXXX) && cd "$work" &&
ssh-keygen -t ed25519 -C user-ca -f user_ca &&
ssh-keygen -q -t ed25519 -N '' -C alice -f alice
```

같은 폴더에서 `alice.pub`에 서명합니다. [ssh-keygen(1)](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-keygen.1)의 `-I`는 서버 로그에 남을 키 ID, `-n`은 principals입니다. `-V`는 유효 기간, `-z`는 일련번호입니다.

관리 PC 시각으로 2026년 12월 25일 9시부터 17시 직전까지 유효합니다. 출력은 OpenSSH 10.6p2 [소스](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/ssh-keygen.c) 형식을 따랐고 서명 메시지는 두 줄로 나눴습니다.

```console
$ ssh-keygen -s user_ca -I alice@example.com -n app \
    -V 202612250900:202612251700 -z 1001 alice.pub
Enter passphrase for "user_ca":
Signed user key alice-cert.pub: id "alice@example.com" serial 1001 for app
valid from 2026-12-25T09:00:00 to 2026-12-25T17:00:00
```

매일 쓸 때는 `-V +8h`처럼 적어도 됩니다. `-V +8h`를 쓰면 발급 시점에서 8시간 뒤에 만료됩니다. 시계 차이를 감안해 시작 시각은 약 1~2분 앞당깁니다. `-V -2m:+8h`처럼 콜론 앞에 시작, 뒤에 끝을 적습니다.

`-V`를 빼면 1970년부터 먼 미래까지 유효합니다. 인증서를 쓰는 이유 하나가 짧은 기간이니 빼지 않습니다.

같은 폴더에서 인증서를 확인합니다. 출력은 같은 소스 형식을 따랐고 지문은 `...`로 줄였습니다.

```console
$ ssh-keygen -L -f alice-cert.pub
alice-cert.pub:
        Type: ssh-ed25519-cert-v01@openssh.com user certificate
        Public key: ED25519-CERT SHA256:...
        Signing CA: ED25519 SHA256:... (using ssh-ed25519)
        Key ID: "alice@example.com"
        Serial: 1001
        Valid: from 2026-12-25T09:00:00 to 2026-12-25T17:00:00
        Principals:
                app
        Critical Options: (none)
        Extensions:
                permit-X11-forwarding
                permit-agent-forwarding
                permit-port-forwarding
                permit-pty
                permit-user-rc
```

`Extensions`에 기본으로 나오는 다섯 기능은 서버도 허용해야 쓸 수 있습니다. 포트 포워딩이 필요 없으면 서명할 때 `-O no-port-forwarding`을 추가합니다.

## 서버에 CA 공개 키를 둡니다

서버 `web-01`의 `sshd`가 이 인증서를 믿게 합니다. 폐기 목록을 쓸 `RevokedKeys`도 함께 켭니다. [sshd_config(5)](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshd_config.5)에 따르면 `sshd`가 이 파일을 읽지 못하면 모든 사용자의 공개 키 인증을 거부합니다. 그래서 빈 목록부터 만듭니다.

관리 PC의 작업 폴더에서 빈 KRL(Key Revocation List)을 만들고, `user_ca.pub`과 함께 `web-01`의 홈 폴더로 복사합니다.

```bash
ssh-keygen -k -f revoked_keys
scp user_ca.pub revoked_keys app@web-01:
```

Debian과 Ubuntu는 [기본 설정](https://salsa.debian.org/ssh-team/openssh/-/blob/debian/1%2510.0p1-7/sshd_config)에서 `/etc/ssh/sshd_config.d/*.conf`를 읽습니다. `web-01`에서 `Include` 줄과 파일 이름 중복 여부를 확인합니다.

```bash
conf=/etc/ssh/sshd_config.d/50-user-ca.conf
cd ~ &&
grep -q '^Include /etc/ssh/sshd_config.d/\*.conf' /etc/ssh/sshd_config &&
[ ! -e "$conf" ] && [ ! -e /etc/ssh/user_ca.pub ] && [ ! -e /etc/ssh/revoked_keys ] &&
sudo install -m 644 user_ca.pub revoked_keys /etc/ssh/ &&
printf '%s\n' 'TrustedUserCAKeys /etc/ssh/user_ca.pub' \
  'RevokedKeys /etc/ssh/revoked_keys' | sudo tee "$conf"
```

`web-01`에서 `sshd -t`로 설정 파일과 호스트 키를 검사합니다. `sshd -T`에 두 경로가 맞게 나오면 설정을 다시 불러옵니다. Debian과 Ubuntu의 서비스 이름은 `ssh`, RHEL은 `sshd`입니다.

설정 출력에 대소문자를 섞어 쓰는 변경은 [OpenSSH 10.4에서 시작해 10.5에서 모든 항목으로 넓어졌습니다](https://www.openssh.com/releasenotes.html). 이전 판에서도 찾도록 `grep -i`를 씁니다. 출력은 10.6p2 소스 형식을 따랐습니다.

```console
$ sudo sshd -t
$ sudo sshd -T | grep -i -E '^(trustedusercakeys|revokedkeys) '
TrustedUserCAKeys /etc/ssh/user_ca.pub
RevokedKeys /etc/ssh/revoked_keys
$ sudo systemctl reload ssh
```

> [!WARNING]
> 새 창에서 로그인에 성공할 때까지 기존 SSH 연결을 유지합니다. 그래야 설정을 되돌릴 수 있습니다.

관리 PC의 새 터미널에서 작업 폴더로 이동해 접속합니다. `CertificateFile`을 생략하면 `ssh -i alice`는 `alice-cert.pub`도 찾습니다. `ssh(1)`에 따르면 원격 명령 `true`가 성공하면 종료 코드는 0입니다.

```console
$ ssh -i alice app@web-01 true; echo $?
0
```

종료 코드만으로는 어떤 키를 썼는지 알 수 없습니다. `web-01`의 인증 성공 로그에서 `ID alice@example.com (serial 1001)`을 확인합니다.

`TrustedUserCAKeys`는 이름 목록이 빈 인증서를 허용하지 않습니다. 기본 설정에서는 목록에 계정 이름 `app`이 있어야 합니다. `AuthorizedPrincipalsFile`이나 `AuthorizedPrincipalsCommand`로 허용할 이름을 따로 정할 수도 있습니다.

## 만료 전에 인증서를 폐기하려면

`alice`가 노트북을 잃어버렸다면 17시까지 기다릴 필요가 없습니다. 관리 PC의 작업 폴더에서 폐기할 일련번호를 적은 명세 파일을 만들고 `-u`로 KRL에 추가합니다. `serial`이나 `id`를 쓸 때는 `-s`로 CA 공개 키를 지정합니다.

같은 CA가 같은 번호로 발급한 인증서는 모두 폐기됩니다. 출력은 `ssh-keygen` 소스 형식을 따랐습니다.

```console
$ printf 'serial: 1001\n' > revoke.txt
$ ssh-keygen -k -u -s user_ca.pub -f revoked_keys revoke.txt
Revoking from revoke.txt
$ ssh-keygen -Q -f revoked_keys alice-cert.pub; echo $?
alice-cert.pub (alice): REVOKED
1
```

`-Q`의 출력과 종료 코드는 폐기 전에는 `ok`와 0, 폐기 후에는 `REVOKED`와 1입니다.

`sshd`는 공개 키 인증 때마다 KRL을 읽을 수 있습니다. 그래서 sshd_config(5)는 실행 중에 파일을 그 자리에서 고치지 말고 통째로 바꾸라고 합니다. 새 `revoked_keys`를 서버마다 복사한 다음, 각 서버에서 같은 폴더에 새 이름으로 설치하고 `mv`로 바꿉니다.

```bash
sudo install -m 644 ~/revoked_keys /etc/ssh/revoked_keys.new &&
  sudo mv /etc/ssh/revoked_keys.new /etc/ssh/revoked_keys
```

`mv`는 같은 파일시스템 안에서 이름만 바꾸므로 `sshd`는 완성된 파일만 읽습니다. 설정을 다시 불러올 필요도 없습니다.

관리 PC에서 기존 연결을 재사용하지 않고 앞의 `ssh -i alice` 명령으로 다시 접속합니다. 다른 키나 암호로도 로그인할 수 있으니 서버 로그에서 `revoked by file`을 확인합니다.

## 호스트 인증서로 서버를 확인합니다

[첫 접속 때 지문을 대조하는 일](/posts/ssh-host-key/)도 인증서로 줄일 수 있습니다. 서버의 호스트 공개 키에 호스트 CA가 서명하고, 사용자 PC에는 호스트 CA 공개 키만 둡니다.

`web-01`의 `/etc/ssh/ssh_host_ed25519_key.pub`을 관리 PC의 작업 폴더에 `web-01.pub`으로 복사합니다. 호스트 CA 키를 만들고 `-h`로 호스트 인증서를 발급합니다. `-n`에는 접속할 이름을 쉼표로 구분해 모두 적습니다.

```bash
ssh-keygen -t ed25519 -C host-ca -f host_ca
ssh-keygen -s host_ca -I web-01 -h -n web-01.example.com -V +52w web-01.pub
```

서버에 `web-01-cert.pub`을 `/etc/ssh/ssh_host_ed25519_key-cert.pub`으로 설치합니다. 인증서의 공개 키는 `HostKey`의 개인 키와 짝이 맞아야 합니다.

`sshd`가 인증서를 읽도록 `sshd_config.d`에 새 파일을 만듭니다. `HostCertificate /etc/ssh/ssh_host_ed25519_key-cert.pub`을 적습니다. `sshd`는 이 설정이 없으면 인증서를 싣지 않습니다. `sudo sshd -t`가 성공하면 설정을 다시 불러옵니다.

사용자 PC에서 `host_ca.pub`을 받은 폴더로 이동해 `known_hosts`에 [`@cert-authority`](https://github.com/openssh/openssh-portable/blob/V_10_6_P2/sshd.8) 줄을 추가합니다. 출력은 10.6p2 `sshconnect.c` 형식을 따랐습니다.

```console
$ printf '@cert-authority *.example.com %s\n' "$(cat host_ca.pub)" >> ~/.ssh/known_hosts
$ ssh -v app@web-01.example.com true 2>&1 | grep 'is known'
debug1: Host 'web-01.example.com' is known and matches the ED25519-CERT host certificate.
```

`*.example.com`은 이 CA를 신뢰할 범위입니다. CA 서명과 접속한 이름, 유효 기간이 모두 맞으면 첫 접속 때도 지문을 묻지 않습니다.

`is known`은 이름과 유효 기간을 검사하기 전에 나옵니다. `| grep 'is known'`을 빼고 전체 로그에서 인증서 오류가 없는지 확인합니다.

호스트 CA 개인 키가 유출되면 이 범위의 서버로 위장할 수 있으니 사용자 CA 개인 키처럼 따로 보관합니다.
