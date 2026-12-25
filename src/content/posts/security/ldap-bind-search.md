---
title: "LDAP 로그인은 왜 bind를 두 번 할까"
description: "앱이 서비스 계정으로 사용자 DN을 찾고 그 DN으로 비밀번호를 확인하는 과정을 ldapsearch와 ldapwhoami로 따라갑니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "앱은 서비스 계정으로 bind한 뒤 아이디로 사용자 DN을 검색합니다. 검색에 성공하고 결과가 하나면 그 DN과 사용자가 입력한 비밀번호로 다시 bind합니다. 두 번째 bind가 성공해야 로그인할 수 있습니다."
  - "simple bind는 비밀번호를 그대로 보내므로 ldaps://나 StartTLS로 먼저 연결을 암호화합니다."
  - "DN만 있고 비밀번호가 빈 bind를 성공으로 답하는 서버가 있습니다. 앱은 빈 비밀번호를 bind 전에 거절하고, 서버는 이런 bind를 거절하게 둡니다."
tags: [LDAP, bind, ldapsearch, OpenLDAP, StartTLS, 익명 bind]
needs: [permissions]
next: [saml-flow, oidc-flow]
sources:
  - { t: "RFC 4511 4.2절 Bind, 4.5절 Search", u: "https://www.rfc-editor.org/rfc/rfc4511.html#section-4.2" }
  - { t: "RFC 4513 5.1절 simple bind의 세 가지 방식, 6.3.1절 빈 비밀번호의 위험", u: "https://www.rfc-editor.org/rfc/rfc4513.html#section-5.1" }
  - { t: "RFC 4515 3절 필터에서 이스케이프할 문자", u: "https://www.rfc-editor.org/rfc/rfc4515.html#section-3" }
  - { t: "OpenLDAP 2.6.16 ldapsearch(1) 매뉴얼", u: "https://git.openldap.org/openldap/openldap/-/blob/OPENLDAP_REL_ENG_2_6_16/doc/man/man1/ldapsearch.1" }
  - { t: "OpenLDAP 2.6.16 slapd 소스, 빈 비밀번호 bind를 거절하는 부분", u: "https://git.openldap.org/openldap/openldap/-/blob/OPENLDAP_REL_ENG_2_6_16/servers/slapd/bind.c" }
---

회사 계정으로 사내 위키에 로그인할 수 있게 설정합니다. 위키가 쓸 서비스 계정의 DN과 비밀번호를 입력합니다. 검색 시작점과 `(uid=%s)` 같은 필터도 지정합니다. 로그인은 한 번 했는데 LDAP 서버 로그에는 bind가 두 번 찍힙니다.

LDAP는 사용자와 그룹 정보를 담은 디렉터리 서버와 통신하는 규칙입니다. 위키는 이 서버에 인증을 두 번 요청합니다. 첫 번째는 서비스 계정으로, 두 번째는 사용자 계정으로 인증을 받습니다.

## 아이디만으로는 DN을 알기 어렵습니다

디렉터리에서 사용자나 그룹, 서비스 계정 같은 항목 하나를 엔트리라고 합니다. 사용자 엔트리에는 아이디(`uid`), 이름(`cn`), 이메일 주소(`mail`) 같은 속성이 있습니다.

엔트리는 나무 모양으로 이어집니다. 엔트리의 전체 이름이 DN(Distinguished Name)입니다. 해당 엔트리부터 위로 올라가며 이름을 쉼표로 이어 씁니다.

```tree
title: 예시 디렉터리와 DN
root:
  t: dc=example,dc=com
  d: 맨 위 엔트리
  tone: ink
  children:
    - t: ou=people
      d: 사람 엔트리를 모아 둔 곳
      children:
        - { t: uid=alice, d: "cn, mail, userPassword", tone: blue }
        - { t: uid=bob }
    - t: ou=services
      d: 앱이 쓰는 계정
      children:
        - { t: cn=wiki, d: 위키의 서비스 계정, tone: green }
```

alice의 DN은 `uid=alice,ou=people,dc=example,dc=com`입니다. 사용자는 아이디로 `alice`만 입력합니다. 부서별로 조직 단위(`ou`)를 나눴다면 아이디만으로는 `ou`를 알기 어렵습니다. 그래서 위키가 DN을 검색합니다.

## 두 번의 bind에 서로 다른 계정을 씁니다

[RFC 4511](https://www.rfc-editor.org/rfc/rfc4511.html#section-4.2)은 bind를 인증 작업으로 정의합니다. 위키는 DN과 비밀번호를 함께 보내는 simple bind를 씁니다. 빈 비밀번호는 bind 전에 거절합니다.

```seq
title: 위키가 alice의 로그인을 확인하는 순서
actors: [위키, LDAP 서버]
msgs:
  - { from: 위키, to: LDAP 서버, t: bind, d: "cn=wiki 서비스 계정과 그 비밀번호" }
  - { from: LDAP 서버, to: 위키, t: 결과 0, d: success, dash: true }
  - { from: 위키, to: LDAP 서버, t: search, d: "ou=people 아래에서 (uid=alice)", tone: blue }
  - { from: LDAP 서버, to: 위키, t: 엔트리 1개, d: alice의 DN, dash: true }
  - { from: 위키, to: LDAP 서버, t: bind, d: alice의 DN과 사용자가 입력한 비밀번호, tone: blue }
  - { from: LDAP 서버, to: 위키, t: 결과 0 또는 49, d: "success 또는 invalidCredentials", dash: true }
  - { note: 0일 때만 로그인 허락, at: 위키, tone: green }
```

위키는 검색 권한이 있는 서비스 계정으로 bind합니다. 이어서 아이디로 사용자 엔트리를 찾습니다. 이 작업이 search입니다. 검색에 실패하거나 결과가 0개 또는 2개 이상이면 로그인을 거절합니다.

엔트리가 하나면 그 DN과 사용자가 입력한 비밀번호로 다시 bind합니다. 성공하면 결과 코드는 0(`success`)입니다. 비밀번호가 틀렸거나 해당 DN으로 인증할 수 없을 때는 49(`invalidCredentials`)가 나옵니다.

서버가 새 bind 요청을 받으면 그 연결은 즉시 익명 상태가 됩니다. 두 번째 인증에 성공하면 alice의 권한을 얻고 실패하면 익명 상태로 남습니다. 같은 연결로 다음 사용자를 찾으려면 서비스 계정으로 다시 bind합니다. 비밀번호 확인용 연결을 따로 써도 됩니다.

검색 필터에 사용자가 입력한 값을 그대로 넣으면 안 됩니다. 아이디 칸에 `*`를 넣으면 `(uid=*)`가 되어 `uid` 속성이 있는 엔트리가 모두 걸립니다. 별표 자체는 `\2a`로 씁니다. [RFC 4515](https://www.rfc-editor.org/rfc/rfc4515.html#section-3)에 따라 필터 값의 `*`, `(`, `)`, `\`, 널 문자(NUL)는 백슬래시와 16진수 두 자리로 표기합니다.

다음 글에서 다룰 SAML과 OIDC에서는 로그인 서버(IdP)가 위키 대신 비밀번호를 받기도 합니다. IdP를 LDAP와 연동하면 같은 순서로 사용자를 찾고 비밀번호를 확인할 수 있습니다.

## ldapsearch로 찾고 ldapwhoami로 확인합니다

OpenLDAP 2.6.16 기준입니다. 클라이언트 도구는 Ubuntu 26.04의 `ldap-utils`, RHEL 10의 `openldap-clients` 패키지에 들어 있습니다. 서버 주소와 DN은 환경에 맞게 바꿉니다.

위키 서버에서 서비스 계정으로 alice의 DN을 찾습니다. 출력은 [ldapsearch(1)](https://git.openldap.org/openldap/openldap/-/blob/OPENLDAP_REL_ENG_2_6_16/doc/man/man1/ldapsearch.1)과 소스 코드의 입력 안내를 따른 예시입니다.

```console
$ ldapsearch -H ldaps://ldap.example.com -x \
    -D 'cn=wiki,ou=services,dc=example,dc=com' -W \
    -b 'ou=people,dc=example,dc=com' -s sub -LLL '(uid=alice)' 1.1
Enter LDAP Password:
dn: uid=alice,ou=people,dc=example,dc=com
```

`-x`는 simple bind를, `-D`는 계정의 DN을 지정합니다. `-W`를 쓰면 비밀번호를 묻습니다. `-s sub`는 `-b`로 지정한 시작 엔트리와 그 아래를 모두 검색합니다.

`-LLL`은 LDAP 데이터 교환 형식(LDIF)에서 주석과 버전 표시를 생략합니다. 속성 목록에 `1.1`만 쓰면 속성 없이 DN만 나옵니다.

같은 터미널에서 `ldapwhoami`를 실행합니다. 이 명령은 찾은 DN과 alice의 비밀번호로 bind한 뒤 서버에 현재 계정을 묻습니다. 출력은 클라이언트 소스 코드를 따른 예시입니다.

```console
$ ldapwhoami -H ldaps://ldap.example.com -x \
    -D 'uid=alice,ou=people,dc=example,dc=com' -W
Enter LDAP Password:
dn:uid=alice,ou=people,dc=example,dc=com
```

같은 터미널에서 비밀번호를 잘못 입력한 예입니다. 소스 코드에 따르면 서버가 49를 돌려주면 `ldapwhoami`도 49로 종료합니다.

```console
$ ldapwhoami -H ldaps://ldap.example.com -x \
    -D 'uid=alice,ou=people,dc=example,dc=com' -W; echo $?
Enter LDAP Password:
ldap_bind: Invalid credentials (49)
49
```

## bind 전에 TLS로 연결을 암호화합니다

simple bind는 비밀번호를 그대로 보냅니다. RFC 4513에 따르면 통신 내용을 보호할 수 없는 환경에서는 이 방식이 적합하지 않습니다.

`ldaps://`(기본 포트 636)는 처음부터 TLS로 통신합니다. `ldap://`(기본 포트 389)로 연결했다면 StartTLS를 따로 요청합니다. `ldapsearch -ZZ`는 StartTLS에 실패하면 bind 전에 멈춥니다.

OpenLDAP 클라이언트의 [`TLS_REQCERT`](https://git.openldap.org/openldap/openldap/-/blob/OPENLDAP_REL_ENG_2_6_16/doc/man/man5/ldap.conf.5)는 기본값 `demand`로 둡니다. 서버 인증서가 유효하지 않으면 연결을 끊습니다. 사내 인증 기관(CA)이 발급했다면 `TLS_CACERT`에 CA 인증서 파일을 지정합니다.

## 빈 비밀번호로도 bind가 성공할 수 있습니다

[RFC 4513 5.1절](https://www.rfc-editor.org/rfc/rfc4513.html#section-5.1)은 simple bind를 세 가지로 나눕니다.

| DN | 비밀번호 | 이름 | bind 성공 시 연결 상태 |
| --- | --- | --- | --- |
| 빈 값 | 빈 값 | anonymous | 익명 |
| 있음 | 빈 값 | unauthenticated | 익명 |
| 있음 | 있음 | name/password | 그 DN으로 인증됨 |

두 번째 줄처럼 DN만 보내면 서버가 0으로 답해도 연결은 익명 상태입니다. RFC는 서버가 이런 bind를 기본으로 거절해야 한다고(SHOULD) 하면서도, 성공으로 답하는 구현이 있다고 적었습니다. 앱이 결과 코드 0만 보고 로그인을 허락하면 비밀번호 칸을 비운 사람이 누구로든 들어옵니다.

```compare
title: 비밀번호 칸이 빈 채로 로그인을 누르면
panels:
  - t: 틀림. 결과 코드만 봄
    tone: red
    steps:
      - 빈 비밀번호로 bind | 앱이 그대로 서버에 보냅니다
      - 서버가 0으로 답함 | 연결은 익명 상태입니다
      - 로그인 허락 | 누구의 아이디로든 들어옵니다
  - t: 맞음. bind 전에 거절
    tone: green
    steps:
      - 빈 비밀번호 확인 | 앱이 bind 전에 거절합니다
      - 요청을 보내지 않음 | 서버의 응답을 기다리지 않습니다
      - 로그인 거절 | 비밀번호를 확인하지 못했습니다
    note: "이런 요청이 서버에 도착해도 slapd는 기본적으로 결과 코드 53을 돌려줍니다."
```

OpenLDAP 서버(`slapd`)는 이런 요청을 기본적으로 거절합니다. LDAP 서버에서 허용 설정인 `bind_anon_dn`이 있는지 확인합니다.

이 예에서는 로컬 root가 유닉스 소켓(`ldapi:///`)으로 설정 엔트리(`cn=config`)를 읽고 수정할 수 있습니다. 출력은 `ldapsearch`의 LDIF 형식을 따른 예시이고, 허용이 켜져 있으면 이렇게 나옵니다.

```console
$ sudo ldapsearch -Q -Y EXTERNAL -H ldapi:/// -LLL -b cn=config -s base olcAllows
dn: cn=config
olcAllows: bind_anon_dn
```

`bind_anon_dn`이 있을 때만 진행합니다. 같은 서버의 빈 작업 폴더에 설정 데이터베이스(`-n 0`)를 백업합니다.

```bash
work=$(mktemp -d) && cd "$work" &&
sudo slapcat -n 0 -l config-backup.ldif
```

백업에 성공하면 같은 터미널에서 `bind_anon_dn`만 삭제합니다.

```bash
sudo ldapmodify -Q -Y EXTERNAL -H ldapi:/// <<'EOF'
dn: cn=config
changetype: modify
delete: olcAllows
olcAllows: bind_anon_dn
EOF
```

`ldapmodify` 소스를 보면 `modifying entry "cn=config"`는 요청 전에 나옵니다. 오류 없이 끝나면 같은 서버에서 앞의 `ldapsearch`로 다시 조회합니다. 같은 LDIF 형식을 따른 예시입니다.

```console
$ sudo ldapsearch -Q -Y EXTERNAL -H ldapi:/// -LLL -b cn=config -s base olcAllows
dn: cn=config
```

`olcAllows` 줄이 사라졌습니다. 이 설정에 기대던 앱이 로그인에 실패하면 같은 `ldapmodify` 명령에서 `delete: olcAllows`를 `add: olcAllows`로 바꿔 실행해 되돌립니다.

위키 서버에서 alice의 DN과 빈 비밀번호(`-w ''`)로 확인합니다. 서버가 허용하면 `ldapwhoami`의 조회 결과는 `anonymous`입니다. 아래는 서버가 코드 53으로 거절한 예입니다. 오류 메시지는 `slapd`와 클라이언트 소스 코드를 따랐습니다.

```console
$ ldapwhoami -H ldaps://ldap.example.com -x \
    -D 'uid=alice,ou=people,dc=example,dc=com' -w ''
ldap_bind: Server is unwilling to perform (53)
	additional info: unauthenticated bind (DN with no password) disallowed
```

OpenLDAP는 DN과 비밀번호가 모두 빈 익명 bind를 기본적으로 허용합니다. [slapd-config(5)](https://git.openldap.org/openldap/openldap/-/blob/OPENLDAP_REL_ENG_2_6_16/doc/man/man5/slapd-config.5)의 `olcDisallows: bind_anon`은 익명 bind만 막습니다. 디렉터리 접근 전에 인증을 요구하려면 `olcRequires: authc`도 확인합니다.

> [!WARNING]
> 서버 설정을 바꿔도 앱의 빈 비밀번호 검사는 따로 둡니다. LDAP 서버를 교체하거나 다른 제품의 디렉터리에 붙일 때 그 서버의 기본값이 다를 수 있습니다.
