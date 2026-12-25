---
title: "비밀번호는 왜 암호화하지 않고 해시할까"
description: "암호화한 비밀번호와 키가 함께 유출되면 왜 위험한지 살펴보고, /etc/shadow를 예로 들어 솔트와 느린 해시의 역할을 설명합니다."
category: security
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "암호화는 키가 있으면 원래 값으로 되돌릴 수 있고, 해시는 되돌릴 수 없습니다. 로그인할 때는 입력값을 같은 방법으로 해시해 저장된 값과 비교하면 되므로 원래 비밀번호를 보관할 필요가 없습니다."
  - "계정마다 다른 솔트를 쓰면 같은 비밀번호도 해시값이 달라집니다. 해시 계산이 느릴수록 추측한 비밀번호를 확인하는 데 시간이 더 걸립니다."
  - "OWASP는 새 서비스에 Argon2id를 권합니다. 리눅스의 /etc/shadow에서 비밀번호 칸이 $y$로 시작하면 yescrypt로 만든 해시입니다."
tags: [비밀번호, 해시, 솔트, Argon2id, yescrypt, /etc/shadow]
needs: []
next: [ldap-bind-search, totp-airplane]
sources:
  - { t: "OWASP Password Storage Cheat Sheet", u: "https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html" }
  - { t: "libxcrypt 4.5.2, crypt(5) 해시 형식과 방식 목록", u: "https://github.com/besser82/libxcrypt/blob/v4.5.2/doc/crypt.5" }
  - { t: "libxcrypt 4.5.2, yescrypt 비용 값과 메모리", u: "https://github.com/besser82/libxcrypt/blob/v4.5.2/lib/crypt-yescrypt.c" }
  - { t: "Linux 매뉴얼: shadow(5)", u: "https://man7.org/linux/man-pages/man5/shadow.5.html" }
  - { t: "Debian 11 릴리스 노트, 기본 비밀번호 해시가 yescrypt로 바뀜", u: "https://www.debian.org/releases/bullseye/amd64/release-notes.en.txt" }
---

회원 데이터베이스가 통째로 유출됐다고 가정합니다. 비밀번호는 AES로 암호화해 두었습니다. 그런데 같은 서버에 있던 설정 파일도 유출됐습니다. 암호를 푸는 키가 그 안에 있었습니다.

## 로그인할 때는 해시값을 비교합니다

AES는 암호화와 복호화에 같은 키를 쓰는 대칭 키 암호입니다. 따라서 설정 파일에서 키를 찾으면 그 키로 암호화한 비밀번호를 모두 풀 수 있습니다.

해시는 입력을 정해진 길이의 값으로 바꾸는 계산입니다. 해시값은 복호화할 수 없습니다. [OWASP 비밀번호 저장 지침](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)은 로그인용 비밀번호를 암호화하지 말고 해시하라고 권합니다.

서버는 계정마다 무작위로 고른 값을 비밀번호에 섞어 해시합니다. 이 값을 솔트라고 합니다. 로그인할 때는 입력한 비밀번호를 같은 솔트와 설정으로 다시 해시합니다. 저장해 둔 해시값과 비교하면 되니 원래 비밀번호를 보관할 필요가 없습니다.

```compare
title: 데이터베이스와 키가 함께 샜을 때
panels:
  - t: 암호화해 저장
    tone: red
    steps:
      - 키로 복호화 | 같은 키로 암호화한 비밀번호를 모두 풀 수 있습니다
      - 끝 | 원래 비밀번호가 그대로 나옵니다
  - t: 솔트와 느린 해시로 저장
    tone: green
    steps:
      - 후보 하나를 고름 | 흔한 비밀번호부터 넣어 봅니다
      - 계정마다 다시 계산 | 솔트가 달라 결과를 나눠 쓰지 못합니다
      - 한 번에 오래 걸림 | 추측할 수 있는 횟수가 줄어듭니다
    note: 흔한 비밀번호는 해시로도 지키지 못합니다.
```

## /etc/shadow에서 해시를 읽어 봅니다

리눅스는 보통 로컬 계정의 비밀번호 해시를 `/etc/shadow`에 보관합니다. Debian에서는 root와 `shadow` 그룹이 이 파일을 읽을 수 있습니다.

한 줄에 계정 하나를 기록합니다. 콜론(`:`)으로 나눈 아홉 칸 중 첫째 칸은 계정 이름, 둘째 칸은 비밀번호 해시가 들어갈 자리입니다. 둘째 칸은 비어 있거나 `!`, `*` 같은 표시만 있을 수도 있습니다.

Debian 13이나 Ubuntu 26.04 서버에서 예시 계정 `ubuntu`의 앞 두 칸을 봅니다. [shadow(5)](https://man7.org/linux/man-pages/man5/shadow.5.html) 형식에 libxcrypt [시험 코드](https://github.com/besser82/libxcrypt/blob/v4.5.2/test/gensalt.c)의 yescrypt 기본 설정과 솔트를 넣은 예입니다.

> [!WARNING]
> 예시에서는 해시값을 `...`로 줄였습니다. 실제 출력에는 해시값이 전부 나오므로 공유하지 않습니다.

```console
$ sudo getent shadow ubuntu | cut -d: -f1,2
ubuntu:$y$j9T$MJHnaAkegEVYHsFKkmfzJ1$...
```

```bits
title: yescrypt 해시 문자열은 네 부분입니다
rows:
  - cells: [y, j9T, "MJHn…", "…"]
    groups:
      - { n: 1, t: 방식, tone: ink }
      - { n: 1, t: 설정, tone: orange }
      - { n: 1, t: 솔트, tone: blue }
      - { n: 1, t: 해시, tone: green }
```

[crypt(5)](https://github.com/besser82/libxcrypt/blob/v4.5.2/doc/crypt.5)에 따르면 yescrypt는 각 부분을 `$`로 구분합니다. 맨 앞의 `$y$`는 yescrypt를 뜻합니다. [Debian 11부터](https://www.debian.org/releases/bullseye/amd64/release-notes.en.txt) 로컬 계정의 기본 해시 방식입니다.

`j9T`는 계산 비용을 조절하는 설정입니다. 계산 비용은 해시를 한 번 계산하는 데 드는 시간과 메모리를 뜻합니다. 설정 뒤에는 솔트와 해시값이 차례로 나옵니다.

libxcrypt [시험 코드](https://github.com/besser82/libxcrypt/blob/v4.5.2/test/ka-table.inc)에서 비밀번호를 `a`로 두고 솔트만 바꾼 예입니다. 두 줄 모두 비용을 최솟값인 1로 정해 `j75`가 붙었습니다.

```text
$y$j75$.......$Azb4unskovkivqV5L2S5ovdEGpbGNKmfaJnP.BqXgm3
$y$j75$LdJMENpBABJJ3hIHjB1Bi.$Ve4m3xXQj6CIT78tSP/FDzNIam38Z/rZlUFmHwBcrhD
```

마지막 `$` 뒤의 해시값이 서로 다릅니다. 솔트가 다르면 해시값만으로는 비밀번호가 같은지 알 수 없습니다. 흔한 비밀번호의 해시값을 미리 계산해 둔 표도 솔트마다 새로 만들어야 합니다.

## 비밀번호 해시는 왜 느리게 만들까요?

솔트를 써도 추측한 비밀번호가 맞는지 확인할 수는 있습니다. SHA-256처럼 빠른 해시를 그대로 쓰면 짧은 시간에 많은 비밀번호를 대조할 수 있습니다. 그래서 계산 비용을 조절할 수 있는 느린 해시를 씁니다.

libxcrypt에서 yescrypt의 [기본 비용](https://github.com/besser82/libxcrypt/blob/v4.5.2/lib/crypt-yescrypt.c)은 5이고, 이때 설정은 `j9T`입니다. 크기가 128바이트 × 32인 메모리 블록을 4,096개 쓰므로 총 16MiB가 필요합니다. 메모리가 많이 들수록 전용 하드웨어로 여러 해시를 동시에 계산하는 비용도 커집니다.

다음은 OWASP가 웹 서비스에 권장하는 최소 설정의 예입니다.

| 방식 | 쓰는 경우 | 권장 설정과 입력 제한 |
| --- | --- | --- |
| Argon2id | 새 서비스에서 우선 권장 | 메모리 19MiB, 반복 2회, 병렬도 1 |
| scrypt | Argon2id를 쓸 수 없을 때 | N=2¹⁷, r=8, p=1 |
| bcrypt | 이미 bcrypt를 쓰는 시스템 | 비용 10 이상, 대부분의 구현에서 입력은 최대 72바이트 |
| PBKDF2 | 미국 암호 모듈 표준(FIPS 140)을 준수해야 할 때 | HMAC-SHA-256, 600,000회 이상 |

OWASP는 해시 계산 한 번에 1초 미만을 권합니다. 서버에서 직접 시간을 재고 비용을 정합니다. 너무 느리면 로그인 요청이 몰릴 때 CPU를 다 쓸 수 있습니다.

## 예전 해시를 쓰는 계정을 찾습니다

리눅스에서 기본 해시 방식을 바꿔도 기존 해시는 비밀번호를 바꿀 때까지 남습니다.

같은 서버에서 `/etc/shadow`의 둘째 칸이 `$`로 시작하는 계정만 찾습니다. 비밀번호가 잠겨 `!`로 시작하는 계정은 빠집니다. 출력은 crypt(5)의 접두사를 따른 예입니다.

```console
$ sudo awk -F: '$2 ~ /^\$/ { split($2, f, "$"); print $1, f[2] }' /etc/shadow
ubuntu y
deploy 6
```

`deploy` 옆의 `6`은 SHA-512 기반의 sha512crypt를 뜻합니다. crypt(5)는 기본 반복 횟수인 5,000회가 요즘 하드웨어에는 너무 적다고 설명합니다.

새 비밀번호에 쓸 해시 방식은 PAM 설정에서 확인합니다. PAM은 로그인이나 비밀번호 변경을 맡은 프로그램과 인증 모듈을 연결합니다.

같은 서버에서 로컬 계정을 담당하는 `pam_unix` 모듈의 설정을 봅니다. 검색 결과에서 주석으로 처리한 줄은 건너뜁니다. 아래는 Debian 11 릴리스 노트에 나온 설정입니다.

```console
$ grep pam_unix /etc/pam.d/common-password
password [success=1 default=ignore] pam_unix.so obscure yescrypt
```

`yescrypt`가 보이면 `deploy` 계정의 비밀번호를 새로 정합니다. 계정 주인이 직접 `passwd`를 실행해도 됩니다. 아래는 같은 서버에서 관리자가 `deploy`의 비밀번호를 바꾸고 `awk`로 다시 확인한 예입니다.

```console
$ sudo passwd deploy
...
$ sudo awk -F: '$2 ~ /^\$/ { split($2, f, "$"); print $1, f[2] }' /etc/shadow
ubuntu y
deploy y
```

`deploy` 옆의 `6`이 yescrypt를 뜻하는 `y`로 바뀌었습니다.

웹 서비스에서는 비밀번호를 바꾸지 않고도 해시를 갱신할 수 있습니다. OWASP는 사용자가 다음 로그인에 성공하면 그때 입력한 비밀번호를 새 방식으로 다시 해시하라고 권합니다.
