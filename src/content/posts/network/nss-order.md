---
title: "dig에는 새 IP가 나오는데 왜 앱은 옛 서버로 갈까"
description: "같은 서버에서 dig와 getent가 서로 다른 IP를 보여 줄 때, glibc가 어디서 주소를 찾았는지 확인합니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "`dig`는 DNS 서버에 묻고, `getent ahostsv4`는 glibc에 IPv4 주소를 요청합니다."
  - "`hosts: files dns` 순서라면 glibc는 `/etc/hosts`에서 옛 IPv4 주소를 찾는 순간 DNS에 묻지 않고 그 주소를 돌려줍니다."
  - "앱이 실제로 어느 IP에 접속했는지는 새 연결의 기록에서 확인합니다."
tags: [DNS, dig, getent, glibc, NSS, /etc/hosts]
needs: [dns-ttl]
next: [coredns-ndots, dns-cache-layers]
sources:
  - { t: "Linux 매뉴얼, nsswitch.conf(5)의 조회 순서와 기본 동작", u: "https://man7.org/linux/man-pages/man5/nsswitch.conf.5.html" }
  - { t: "Linux 매뉴얼, getent(1)의 ahostsv4", u: "https://man7.org/linux/man-pages/man1/getent.1.html" }
  - { t: "Linux 매뉴얼, getaddrinfo(3)의 주소 목록", u: "https://man7.org/linux/man-pages/man3/getaddrinfo.3.html" }
  - { t: "BIND 9 매뉴얼, dig가 질의할 서버를 고르는 법", u: "https://bind9.readthedocs.io/en/stable/manpages.html#dig-dns-lookup-utility" }
  - { t: "Node.js 공식 문서, dns.lookup()과 dns.resolve()의 차이", u: "https://nodejs.org/api/dns.html#implementation-considerations" }
---

API를 새 서버로 옮기고 DNS에서 주소도 바꿨습니다. 같은 앱을 실행하는 서버 세 대 중 두 대는 새 주소로 접속합니다. 나머지 한 대는 새로 연결할 때도 옛 서버로 갑니다. 그런데 그 한 대에서 DNS에 물어봐도 새 주소가 나옵니다.

## 한 서버에서 같은 이름을 두 번 찾습니다

옛 IP는 `192.0.2.10`, 새 IP는 `192.0.2.20`입니다. 문제가 생긴 서버에서 확인합니다. 앱이 컨테이너 안에서 돌면 조회 명령도 그 안에서 실행합니다.

`dig`로 IPv4 주소(A 레코드)를 물을 때 `@` 뒤에 DNS 서버의 IP를 씁니다. 앱이 쓰는 `/etc/resolv.conf`의 `nameserver` 줄에서 이 IP를 찾을 수 있습니다. 여기에 `127.0.0.53`이 있으면 이름 조회를 맡아 주는 [systemd-resolved](https://man7.org/linux/man-pages/man8/systemd-resolved.service.8.html)의 주소입니다. 이 주소는 `/etc/hosts`에 적힌 이름에도 답하므로, 실제 DNS 서버는 `/run/systemd/resolve/resolv.conf`에서 찾습니다.

문제가 생긴 서버에서 다음 명령을 실행합니다. 아래는 실습용 DNS 서버에 직접 질의한 결과입니다.

```console
$ dig +short @192.0.2.53 A api.example.com
192.0.2.20
```

DNS 서버 `192.0.2.53`은 새 IP를 알려 줬습니다. 그런데 앱이 이 서버에 물어봤는지는 아직 모릅니다.

이번에는 리눅스의 표준 C 라이브러리인 glibc에 같은 이름을 줍니다. `getent ahostsv4`는 glibc의 주소 조회 함수인 `getaddrinfo()`에 IPv4 주소만 요청합니다. 앱이 실행되는 곳에서 이렇게 조회합니다. 아래 출력은 실습용 설정 파일로 직접 얻었습니다.

```console
$ getent ahostsv4 api.example.com
192.0.2.10      STREAM web-01
192.0.2.10      DGRAM
192.0.2.10      RAW
```

첫 칸을 보면 세 줄 다 옛 IP입니다. 같은 주소를 통신 방식별로 한 줄씩 보여 줍니다. 첫 줄 끝에는 물어본 이름과 다른 `web-01`이 보입니다.

## web-01은 어디서 나왔을까

glibc에는 이름을 찾을 때 어디부터 살필지 정하는 기능이 있습니다. 이를 NSS(Name Service Switch)라고 합니다. 앱이 실행되는 환경에서 조회 순서를 적은 `hosts:` 줄과 해당 이름이 든 줄을 찾습니다.

```console
$ grep '^hosts:' /etc/nsswitch.conf
hosts:          files dns
$ grep -F 'api.example.com' /etc/hosts
192.0.2.10 web-01 api.example.com
```

`/etc/hosts`에는 IP 뒤에 대표 이름을 쓰고 그 뒤에 별칭을 붙입니다. 이 줄에서 `api.example.com`은 `web-01`의 별칭입니다. 그래서 별칭으로 물어봤는데도 첫 줄 끝에 대표 이름이 나왔습니다.

`hosts: files dns`는 왼쪽부터 읽습니다. `files`가 먼저이므로 glibc는 `/etc/hosts`부터 봅니다. 여기서 **주소를 찾으면 조회가 끝납니다.** 파일에 이름이 없으면 `dns`로 넘어가 DNS 서버에 묻습니다.

```compare
title: "glibc가 hosts: files dns 순서로 IPv4 주소를 찾을 때"
panels:
  - t: 별칭이 남은 서버
    tone: orange
    steps:
      - files | api.example.com을 찾음
      - 조회 끝 | 192.0.2.10
    note: DNS에 묻지 않습니다.
  - t: 별칭이 없는 서버
    tone: blue
    steps:
      - files | api.example.com이 없음
      - dns | A 레코드를 물음
      - 조회 끝 | 192.0.2.20
    note: DNS가 새 IP로 답한 경우입니다.
```

한 대에만 별칭이 남아 있다면 그 서버에서는 [DNS 응답의 TTL](/posts/dns-ttl/)이 지나도 옛 IP가 나옵니다. 파일에 적어 둔 주소에는 TTL이 없으니까요.

> [!NOTE]
> `hosts:` 줄에 대괄호가 있으면 그 안의 조건도 읽습니다. 예를 들어 `files [NOTFOUND=return] dns`라면 파일에서 이름을 못 찾았을 때도 조회를 끝냅니다.

## 파이썬 앱이 받은 주소를 찍어 봅니다

[파이썬의 `socket.getaddrinfo()`](https://docs.python.org/3/library/socket.html#socket.getaddrinfo)는 운영체제의 `getaddrinfo()`를 부릅니다. 아래 코드는 IPv4(`AF_INET`)로 TCP 연결(`SOCK_STREAM`)을 맺을 때 쓸 수 있는 IP와 포트를 출력합니다.

glibc와 파이썬 3을 쓰는 리눅스 PC에서 실습합니다. 일반 사용자로 `unshare -rm`을 실행할 수 있어야 합니다. [Ubuntu 24.04](https://discourse.ubuntu.com/t/ubuntu-24-04-lts-noble-numbat-release-notes/39890)는 AppArmor 기본 설정이 `unshare -rm` 안의 권한을 막아서 이 실습이 되지 않습니다. 다른 판에서는 `sysctl kernel.apparmor_restrict_unprivileged_userns`가 1이면 같은 제한이 걸린 것입니다.

이처럼 AppArmor가 일반 사용자의 사용자 네임스페이스를 제한하면 아래 명령의 `unshare -rm` 대신 `sudo unshare -m`을 씁니다. 관리자 권한으로 마운트 네임스페이스만 새로 만들므로 이 제한을 받지 않습니다. `unshare`가 [마운트 전파(`--propagation`)](https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS)를 기본값인 `private`으로 바꾸므로 안에서 한 바인드 마운트는 밖에서 보이지 않습니다.

이 PC의 Bash에서 빈 폴더를 만들고 예제 파일을 준비합니다.

```bash
work=$(mktemp -d /tmp/nss-demo.XXXXXXXX) && cd "$work" &&
printf 'hosts: files dns\n' > nsswitch.conf &&
cat > old.hosts <<'EOF' &&
192.0.2.10 web-01 api.example.com
192.0.2.20 web-02
EOF
cat > lookup.py <<'EOF'
import socket

for *_, address in socket.getaddrinfo(
    "api.example.com", 443, socket.AF_INET, socket.SOCK_STREAM
):
    print(address)
EOF
```

`unshare -rm`으로 띄운 셸 안에서만 두 설정 파일을 바꿔 봅니다. `mount --bind`를 쓰면 원본을 덮어쓰지 않고도 `/etc/hosts`를 열 때 실습 파일이 보입니다. 같은 작업 폴더에서 `getent`와 파이썬을 차례로 실행할 스크립트를 만듭니다.

```bash
cat > check.sh <<'EOF'
set -e
mount --bind "$PWD/nsswitch.conf" /etc/nsswitch.conf
mount --bind "$PWD/$1" /etc/hosts
getent ahostsv4 api.example.com
python3 lookup.py
EOF
```

`$1`은 스크립트 뒤에 적은 파일 이름입니다. 실습 PC의 작업 폴더에서 `unshare`로 스크립트를 실행합니다. 셸이 끝나면 원래 설정 파일이 그대로 보입니다.

```console
$ unshare -rm bash check.sh old.hosts
192.0.2.10      STREAM web-01
192.0.2.10      DGRAM
192.0.2.10      RAW
('192.0.2.10', 443)
```

마지막 줄이 파이썬이 받은 주소입니다. **이 코드는 아직 연결을 맺지 않았습니다.** 주소를 여러 개 받으면 앱이 그중 어느 주소에 먼저 연결을 시도할지 고를 수 있습니다.

`getent`와 앱이 받은 주소가 다르면 앱이 어떤 함수로 주소를 찾는지 봅니다. 예를 들어 Node.js의 `dns.lookup()`은 운영체제에 조회를 맡깁니다. 반면 `dns.resolve4()`는 이름을 IP 주소로 바꾸는 자체 리졸버를 씁니다. 이 함수는 `/etc/hosts`를 읽지 않고 DNS 서버에 직접 묻습니다.

## 별칭을 새 서버로 옮겨 봅니다

이름을 특정 IP에 고정해야 하는 환경이라면 별칭을 새 서버 줄로 옮깁니다. 옛 줄에 같은 별칭을 남겨 두지 않습니다. 실습 PC의 같은 작업 폴더에서 새 파일을 만듭니다.

```bash
cat > new.hosts <<'EOF'
192.0.2.10 web-01
192.0.2.20 web-02 api.example.com
EOF
```

같은 폴더에서 파일 이름만 바꿔 다시 실행합니다.

```console
$ unshare -rm bash check.sh new.hosts
192.0.2.20      STREAM web-02
192.0.2.20      DGRAM
192.0.2.20      RAW
('192.0.2.20', 443)
```

대표 이름이 `web-02`로 바뀌고 파이썬도 새 IP를 받았습니다. 이번에도 주소는 파일에서 왔습니다.

## DNS에 맡기려면 별칭을 뺍니다

별칭을 새 서버 줄에 두면 다음에 서버를 옮길 때도 파일을 고쳐야 합니다. 테스트하려고 잠시 붙인 별칭이라면 두 줄에서 모두 뺍니다. 배포할 때마다 `/etc/hosts`를 만든다면 배포 설정에서 뺍니다.

실습 PC의 같은 폴더에서 별칭이 없는 파일을 만듭니다. 이번에는 `getent`에 `-s files`를 붙여 파일만 조회합니다. `echo $?`로 바로 앞 명령의 종료 코드를 출력합니다.

```bash
cat > plain.hosts <<'EOF'
192.0.2.10 web-01
192.0.2.20 web-02
EOF
cat > files.sh <<'EOF'
mount --bind "$PWD/$1" /etc/hosts || exit 1
getent -s files ahostsv4 api.example.com
echo $?
EOF
```

같은 작업 폴더에서 별칭을 빼기 전과 후를 비교합니다.

```console
$ unshare -rm bash files.sh old.hosts
192.0.2.10      STREAM web-01
192.0.2.10      DGRAM
192.0.2.10      RAW
0
$ unshare -rm bash files.sh plain.hosts
2
```

처음에는 옛 IP가 나오고 조회에 성공했다는 `0`이 찍혔습니다. 두 번째에는 파일에서 이름을 찾지 못했다는 `2`만 남았습니다.

지금까지는 파일에서 별칭이 사라진 것만 확인했습니다. 이제 앱이 실행되는 환경에서 `-s files`를 빼고 처음처럼 `getent ahostsv4 api.example.com`을 실행합니다. `hosts: files dns` 순서라면 파일에서 이름을 찾지 못해 DNS 서버에 묻습니다. 아래는 앞의 `getent` 출력과 같은 형식으로 DNS의 답을 적은 예입니다. 첫 줄 끝의 이름이 `/etc/hosts`의 `web-01`이나 `web-02`가 아니라 `api.example.com`이면 DNS에서 온 답입니다.

```console
$ getent ahostsv4 api.example.com
192.0.2.20      STREAM api.example.com
192.0.2.20      DGRAM
192.0.2.20      RAW
```

새 IP가 나오면 앱이 실제로 그 주소에 접속하는지 봅니다. 앱이 실행되는 곳에서 `ss`로 상대 주소가 새 IP인 TCP 연결을 찾습니다. 아래는 ss 출력 형식에 맞춘 예이며 내 쪽 주소는 줄였습니다.

```console
$ ss -Htn dst 192.0.2.20
ESTAB 0      0      ...      192.0.2.20:443
```

`ss -Htn dst 192.0.2.10`에 아직 연결이 남아 있다면 앱이 예전에 맺은 연결을 계속 쓰는 것입니다. 연결 풀을 쓰는 앱은 다시 시작하거나 풀을 새로 고쳐야 새 주소로 접속합니다.
