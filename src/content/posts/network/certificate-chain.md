---
title: "브라우저는 열리는데 curl은 인증서 오류가 날 때"
description: "인증서를 교체한 뒤 curl만 실패할 때 서버가 중간 인증서를 빠뜨렸는지 OpenSSL로 확인합니다."
category: network
level: 2
date: 2026-12-24
checked: 2026-12-24
tldr:
  - "서버가 중간 인증서를 빠뜨려도 브라우저는 저장해 둔 인증서로 빈자리를 채울 수 있습니다. OpenSSL을 쓰는 curl은 빠진 인증서를 알아서 내려받지 않습니다."
  - "`openssl s_client -showcerts`로 서버가 보낸 목록을 확인합니다. 중간 인증서가 빠졌다면 서버 인증서 뒤에 붙여서 함께 보냅니다."
tags: [TLS, 중간 인증서, 인증서 체인, curl, OpenSSL, fullchain.pem]
needs: [url-to-page]
next: [cert-lifetime]
sources:
  - { t: "curl FAQ, 브라우저에서만 인증서 검증이 성공하는 이유", u: "https://curl.se/docs/faq.html" }
  - { t: "RFC 8446 §4.4.2, TLS 인증서 목록과 순서", u: "https://www.rfc-editor.org/rfc/rfc8446.html#section-4.4.2" }
  - { t: "OpenSSL 매뉴얼, s_client와 -showcerts", u: "https://docs.openssl.org/3.0/man1/openssl-s_client/" }
  - { t: "Certbot 사용 설명서, 인증서 파일의 구성", u: "https://eff-certbot.readthedocs.io/en/stable/using.html#where-are-my-certificates" }
  - { t: "OpenSSL 매뉴얼, 인증서 검증과 시각 확인", u: "https://docs.openssl.org/3.0/man1/openssl-verification-options/" }
---

웹 서버의 인증서를 새로 바꿨습니다. 브라우저로 열어 보니 첫 화면도 잘 뜨고 새 인증서의 만료일도 맞습니다. 그런데 같은 주소를 점검하는 스크립트는 계속 실패합니다.

스크립트가 실행한 `curl`이 이런 오류를 냈습니다.

```text
unable to get local issuer certificate
```

`issuer`는 인증서를 발급한 곳입니다. 검사 중인 인증서를 누가 발급했는지는 알지만, 그곳의 인증서를 찾지 못했다는 뜻입니다.

## 루트 인증서가 있어도 한 장이 더 필요합니다

인증서를 발급하는 기관을 CA라고 합니다. CA는 인증서에 전자 서명을 남깁니다. 이 서명이 맞는지 확인할 때 쓰는 값이 공개 키입니다.

예를 들어 루트 CA가 중간 CA의 인증서에 서명합니다. 중간 CA는 다시 `example.com`의 서버 인증서에 서명합니다.

확인할 때는 거꾸로 올라갑니다. 브라우저는 중간 인증서에 든 공개 키로 서버 인증서의 서명을 확인합니다. 그다음 루트 인증서의 공개 키로 중간 인증서의 서명을 확인합니다. 이렇게 이어진 사슬을 **인증서 체인**이라고 합니다.

```layers
title: example.com에 접속할 때 인증서 세 장은 어디서 올까
layers:
  - t: 루트 인증서
    d: Example Root
    items: [접속하는 쪽이 미리 신뢰함]
    tone: ink
  - t: 중간 인증서
    d: Example Intermediate
    items: [서버가 두 번째로 보냄]
    tone: orange
  - t: 서버 인증서
    d: example.com
    items: [서버가 첫 번째로 보냄]
    tone: blue
```

가운데 한 장을 빼면 어떻게 될까요? 루트 CA는 서버 인증서에 직접 서명한 적이 없습니다. 루트 인증서만 가지고는 서버 인증서의 서명을 확인할 수 없습니다.

## 브라우저는 어디서 중간 인증서를 구했을까

서로 다른 사이트라도 같은 중간 CA에서 인증서를 발급받을 수 있습니다. 브라우저가 어제 다른 사이트에서 받은 중간 인증서를 저장해 뒀다면 어떨까요? 오늘 처음 여는 사이트에서도 그 인증서를 쓸 수 있습니다.

서버 인증서 안에 발급자의 인증서를 받을 주소가 적혀 있기도 합니다. 이 주소가 들어가는 항목을 AIA(Authority Information Access)라고 합니다. 일부 브라우저는 중간 인증서가 없으면 이 주소에서 받아 옵니다.

OpenSSL을 쓰는 `curl`은 이 주소에서 중간 인증서를 자동으로 받아 오지 않습니다. 그래서 브라우저의 인증서 정보에 세 장이 다 보여도 **서버가 실제로 보낸 목록**은 따로 봐야 합니다.

## 서버가 몇 장을 보냈을까

`example.com` 자리에 오류가 난 도메인을 넣습니다. `-servername`은 한 서버에서 여러 사이트를 운영할 때 어느 사이트에 접속할지 알려 줍니다.

```bash
openssl s_client -connect example.com:443 -servername example.com -showcerts </dev/null
```

출력에서 `Certificate chain`을 찾습니다. `-showcerts`는 서버가 보낸 순서대로 인증서를 보여 줍니다. 번호는 0부터 시작합니다. `s:`는 인증서의 주인(subject), `i:`는 발급자(issuer)입니다.

```compare
title: 0번의 발급자가 1번의 주인으로 나오는지 봅니다
panels:
  - t: 중간 인증서 누락
    tone: red
    code: |
      0 s: example.com
        i: Example Intermediate
    note: 여기서 목록이 끝납니다.
  - t: 중간 인증서 포함
    tone: green
    code: |
      0 s: example.com
        i: Example Intermediate
      1 s: Example Intermediate
        i: Example Root
    note: 루트 인증서는 보통 보내지 않습니다.
foot: 이름만 남겨 줄인 예입니다. 이름이 이어져도 서명 검증은 별도로 해야 합니다.
```

위 예처럼 1번까지 보이는데도 같은 오류가 나면 `curl`이 신뢰하는 루트 목록도 살펴봅니다. 거기에 `Example Root`가 없어도 발급자를 찾지 못합니다.

## 중간 인증서만 더해서 다시 확인합니다

OpenSSL로 시험용 루트 CA와 중간 CA를 만들었습니다. 파이썬의 `ssl` 모듈로 서버와 클라이언트를 메모리 안에서 연결했습니다. 클라이언트는 시험용 루트 인증서만 신뢰하도록 설정했습니다. 서버가 자기 인증서만 보내자 처음에 본 오류가 그대로 나왔습니다.

서버에 다시 접속하지 않고도 `openssl verify`로 원인을 확인할 수 있습니다. `root.pem`은 신뢰하는 루트 인증서이고 `cert.pem`은 서버 인증서입니다.

```console
$ openssl verify -CAfile root.pem cert.pem
CN = example.com
error 20 at 0 depth lookup: unable to get local issuer certificate
error cert.pem: verification failed
$ openssl verify -CAfile root.pem -untrusted intermediate.pem cert.pem
cert.pem: OK
```

`0 depth`는 서버 인증서에서 바로 막혔다는 뜻입니다. 두 번째 명령의 `-untrusted`는 서명을 확인할 때 쓸 중간 인증서를 건네는 옵션입니다. 신뢰하는 루트는 그대로입니다.

시험 서버에서 중간 인증서도 함께 보내도록 바꿨습니다. 다시 접속하니 `HTTP/1.1 200 OK`가 돌아왔습니다.

## Nginx에는 어느 파일을 넣을까

Certbot으로 인증서를 발급받으면 `cert.pem`에는 서버 인증서만 들어 있습니다. `fullchain.pem`에는 서버 인증서 뒤에 중간 인증서가 이어집니다. Nginx의 `ssl_certificate`에는 이 파일을 지정합니다.

```nginx
ssl_certificate /etc/letsencrypt/live/example.com/fullchain.pem;
```

Nginx 설정을 다시 불러온 뒤에는 점검 서버에서 `-showcerts`로 중간 인증서가 보이는지 확인합니다. 처음 실패한 스크립트도 거기서 다시 돌립니다.

## 날짜나 이름이 틀렸다면

`certificate has expired`는 유효 기간이 지났다는 뜻입니다. 반대로 `certificate is not yet valid`는 유효 기간이 시작되기 전입니다. 날짜가 맞아 보이면 **검증하는 쪽의 시계**를 확인합니다. 점검 서버에서 `curl`을 돌렸다면 기준은 점검 서버의 현재 시각입니다.

`hostname mismatch`는 접속한 이름이 인증서와 맞지 않는다는 뜻입니다. `curl`에서는 `no alternative certificate subject name matches`로 시작하는 문구가 나오기도 합니다. 인증서에서 도메인 이름을 적는 항목은 SAN(Subject Alternative Name)입니다.

```console
$ openssl x509 -in cert.pem -noout -ext subjectAltName
X509v3 Subject Alternative Name:
    DNS:example.com
```

이 인증서에는 `example.com`만 있습니다. 같은 서버로 연결되더라도 `www.example.com`으로 접속하면 이름이 맞지 않습니다.
