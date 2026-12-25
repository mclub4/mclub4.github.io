---
title: "브라우저는 열리는데 curl은 인증서 오류가 날 때"
description: "인증서를 교체한 뒤 curl만 실패할 때 서버가 중간 인증서를 빠뜨렸는지 OpenSSL로 확인합니다."
category: network
level: 2
date: 2026-12-24
checked: 2026-12-25
tldr:
  - "서버가 중간 인증서를 빠뜨려도 브라우저는 저장해 둔 인증서를 쓸 수 있습니다."
  - "리눅스에서 OpenSSL을 쓰는 curl은 빠진 중간 인증서를 자동으로 내려받지 않습니다."
  - "`openssl s_client -showcerts`로 누락을 확인하면 서버 인증서 뒤에 중간 인증서를 붙여 보내고 같은 curl 명령으로 다시 검증합니다."
tags: [TLS, 중간 인증서, 인증서 체인, curl, OpenSSL, fullchain.pem]
needs: [url-to-page, public-key-basics]
next: [cert-lifetime, h2-coalescing]
sources:
  - { t: "curl FAQ, 브라우저에서만 인증서 검증이 성공하는 이유", u: "https://curl.se/docs/faq.html" }
  - { t: "curl 매뉴얼, 버전과 TLS 라이브러리 확인", u: "https://curl.se/docs/manpage.html" }
  - { t: "OpenSSL 매뉴얼, s_client와 -showcerts", u: "https://docs.openssl.org/3.5/man1/openssl-s_client/" }
  - { t: "Certbot 사용 설명서, 인증서 파일의 구성", u: "https://eff-certbot.readthedocs.io/en/stable/using.html#where-are-my-certificates" }
  - { t: "OpenSSL 매뉴얼, verify로 인증서 체인 확인", u: "https://docs.openssl.org/3.5/man1/openssl-verify/" }
---

웹 서버의 인증서를 새로 바꿨습니다. 브라우저로 열어 보니 첫 화면도 잘 뜨고 새 인증서의 만료일도 맞습니다. 그런데 같은 주소를 점검하는 스크립트는 계속 실패합니다.

아래 명령의 `example.com`은 점검할 도메인으로 바꿉니다. 리눅스 점검 서버에서 스크립트와 같은 계정과 환경으로 접속합니다. 출력은 curl 8.12.1 소스 코드와 OpenSSL 매뉴얼을 따른 예입니다.

```console
$ curl -v https://example.com/
...
*  CAfile: /etc/ssl/certs/ca-certificates.crt
...
curl: (60) SSL certificate problem: unable to get local issuer certificate
...
```

마지막 오류에서 `issuer`는 인증서를 발급한 곳입니다. 검증에 필요한 발급자의 인증서를 찾지 못했다는 뜻입니다. 이 문구만으로는 어느 인증서가 빠졌는지 알 수 없습니다. curl 8.17.0부터 8.23.0까지는 오류 메시지가 다릅니다. `SSL certificate problem:` 대신 `SSL certificate OpenSSL verify result:`가 나옵니다. 메시지 끝에는 `(20)`이 붙습니다. 8.24.0부터는 다시 `SSL certificate problem:`이 나옵니다.

점검 서버에서 `curl -V`를 실행합니다. 첫 줄에서 괄호 밖에 `OpenSSL/`이 보이면 기본으로 쓰는 TLS 라이브러리가 OpenSSL입니다. 이 예에서는 스크립트도 OpenSSL을 씁니다.

## 루트 인증서만으로는 왜 부족할까

인증서를 발급하는 기관을 CA라고 합니다. CA는 인증서에 전자 서명을 남깁니다. 이 서명이 맞는지 확인할 때 쓰는 값이 공개 키입니다.

예를 들어 루트 CA가 중간 CA의 인증서에 서명합니다. 중간 CA는 다시 `example.com`의 서버 인증서에 서명합니다.

브라우저는 중간 인증서에 든 공개 키로 서버 인증서의 서명을 확인합니다. 그다음 루트 인증서의 공개 키로 중간 인증서의 서명을 확인합니다. 이렇게 이어진 사슬을 **인증서 체인**이라고 합니다.

```layers
title: 중간 CA가 하나인 체인의 예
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

이 예에서 루트 CA는 서버 인증서에 직접 서명한 적이 없습니다. 루트 인증서만 가지고는 서버 인증서의 서명을 확인할 수 없습니다.

## 브라우저는 어디서 중간 인증서를 구했을까

서로 다른 사이트라도 같은 중간 CA에서 인증서를 발급받을 수 있습니다. 브라우저가 어제 다른 사이트에서 받은 중간 인증서를 저장해 뒀다고 해 봅니다. 오늘 처음 여는 사이트에서도 그 인증서를 쓸 수 있습니다.

서버 인증서 안에 발급자의 인증서를 받을 주소가 적혀 있기도 합니다. 이 주소가 들어가는 항목을 AIA(Authority Information Access)라고 합니다. 일부 브라우저는 중간 인증서가 없으면 이 주소에서 받아 옵니다.

이 점검 서버의 `curl`은 이 주소에서 중간 인증서를 자동으로 받아 오지 않습니다. 그래서 브라우저의 인증서 정보에 세 장이 다 보여도 **서버가 실제로 보낸 목록**은 따로 봐야 합니다.

## 서버가 몇 장을 보냈을까

`-servername`은 한 서버에서 여러 사이트를 운영할 때 어느 사이트에 접속할지 알려 줍니다.

점검 서버에서 OpenSSL 3.5로 웹 서버가 보낸 인증서 목록을 확인합니다.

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
foot: OpenSSL `s_client` 출력에서 이름만 남긴 예입니다. 이름이 이어져도 서명 검증은 별도로 해야 합니다.
```

> [!WARNING]
> `-showcerts`는 서버가 보낸 목록을 보여 줍니다. `s_client`는 기본적으로 검증 오류가 나도 연결을 계속합니다. 연결이 됐다고 검증에 성공한 것은 아닙니다.

1번까지 보이는데도 같은 오류가 나면 점검 서버에서 앞서 본 `curl -v` 출력을 살펴봅니다. `CAfile`은 신뢰하는 인증서를 모은 파일이고 `CApath`는 인증서를 찾는 디렉터리입니다. 이 항목이 보이면 해당 경로에 이 체인의 루트 인증서가 있는지 확인합니다.

## 중간 인증서만 더해서 다시 확인합니다

서버가 0번만 보냈다면 파일로도 원인을 좁힐 수 있습니다. 여기서는 Certbot으로 발급받은 인증서를 씁니다. 웹 서버에서 `sudo certbot certificates`를 실행합니다. 해당 도메인의 `Certificate Path`에서 인증서가 든 폴더를 찾습니다.

`cert.pem`은 서버 인증서이고 `chain.pem`은 중간 인증서 묶음입니다. 두 파일은 심볼릭 링크이므로 `cp -L`로 링크가 가리키는 내용을 복사합니다. 개인 키인 `privkey.pem`은 옮기지 않습니다. 웹 서버(`web-01`)에서 빈 임시 폴더에 두 파일을 복사합니다. 마지막 줄에 나온 폴더 경로를 다음 단계에서 씁니다.

```bash
d=$(mktemp -d) && sudo cp -L /etc/letsencrypt/live/example.com/{cert,chain}.pem "$d" &&
  sudo chown "$USER" "$d"/*.pem && echo "$d"
```

점검 서버에서 빈 작업 폴더를 만들고 들어간 뒤 `scp 'web-01:<폴더 경로>/*.pem' .`로 가져옵니다. 다 가져왔으면 웹 서버에서 `rm -r -- "$d"`로 임시 폴더를 지웁니다.

이 예에서 OpenSSL은 루트 인증서를 신뢰하지만 중간 인증서는 갖고 있지 않습니다. 점검 서버에서 두 파일을 둔 폴더로 이동해 차례로 실행합니다. 출력은 OpenSSL의 `verify` 소스 코드에 맞춘 예입니다.

```console
$ openssl verify cert.pem
CN = example.com
error 20 at 0 depth lookup: unable to get local issuer certificate
error cert.pem: verification failed
$ openssl verify -untrusted chain.pem cert.pem
cert.pem: OK
```

`0 depth`는 서버 인증서에서 바로 막혔다는 뜻입니다. 두 번째 명령은 `-untrusted`로 체인을 만들 때 쓸 중간 인증서만 건넵니다. 신뢰하는 루트는 그대로인데 이번에는 서명을 확인할 수 있습니다.

## 날짜나 이름이 틀렸다면

`certificate has expired`는 유효 기간이 지났다는 뜻입니다. `certificate is not yet valid`는 유효 기간이 시작되기 전입니다. 날짜가 맞아 보이면 검증을 실행한 점검 서버의 시계를 확인합니다.

`hostname mismatch`는 접속한 이름이 인증서와 맞지 않는다는 뜻입니다. 인증서에서 도메인 이름을 적는 항목은 SAN(Subject Alternative Name)입니다. 점검 서버에서 앞서 복사한 `cert.pem`이 있는 폴더에서 확인합니다. 출력은 OpenSSL 매뉴얼의 명령에 맞춘 예입니다.

```console
$ openssl x509 -in cert.pem -noout -ext subjectAltName
X509v3 Subject Alternative Name:
    DNS:example.com
```

이 인증서에는 `example.com`만 있습니다. 같은 서버로 연결되더라도 `www.example.com`으로 접속하면 이름이 맞지 않습니다.

## Nginx에는 어느 파일을 넣을까

중간 인증서가 빠졌다면 Nginx가 읽는 파일을 확인합니다. Certbot의 `fullchain.pem`에는 서버 인증서 뒤에 중간 인증서가 이어집니다. 웹 서버에서 해당 도메인의 Nginx 설정을 백업합니다. `ssl_certificate`가 `cert.pem`을 가리킨다면 앞에서 확인한 `Certificate Path`로 바꿉니다.

```nginx
ssl_certificate /etc/letsencrypt/live/example.com/fullchain.pem;
```

웹 서버에서 `sudo nginx -t`로 설정 문법과 파일을 확인합니다. 검사를 통과했을 때만 웹 서버에서 `sudo nginx -s reload`로 Nginx가 설정을 다시 읽도록 합니다.

점검 서버에서 앞의 `-showcerts` 명령을 다시 실행합니다. 그림 오른쪽처럼 0번 뒤에 1번이 보이면 서버가 중간 인증서도 보낸 것입니다.

이제 `-verify_hostname`으로 접속할 이름까지 확인합니다. `-verify_return_error`를 주면 검증 오류가 났을 때 연결을 중단합니다. 점검 서버에서 호스트 이름을 검증한 뒤 처음에 실패했던 `curl` 명령을 다시 실행합니다. 아래는 검증에 성공했을 때의 출력 예입니다. OpenSSL 3.5 매뉴얼과 curl 8.12.1 소스 코드를 참고했습니다.

```console
$ openssl s_client -connect example.com:443 -servername example.com \
    -verify_return_error -verify_hostname example.com </dev/null
...
Verification: OK
...
$ curl -v https://example.com/
...
*  SSL certificate verify ok.
...
```

curl 8.17.0부터는 인증서 검증 성공 메시지가 바뀌었습니다. `SSL certificate verify ok.` 대신 `SSL certificate verified via OpenSSL.`이 나옵니다.

확인을 마치면 점검 서버에서 `cert.pem`과 `chain.pem`을 가져온 작업 폴더를 지웁니다.
