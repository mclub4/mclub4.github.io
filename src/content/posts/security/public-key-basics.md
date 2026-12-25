---
title: "공개 키로 잠근 것은 왜 개인 키로만 열릴까"
description: "대칭 키 암호, 공개 키 암호, 전자 서명이 각각 무엇을 해결하는지 OpenSSL 명령으로 확인하고, HTTPS와 SSH가 셋을 어떻게 섞어 쓰는지 설명합니다."
category: security
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "공개 키와 개인 키는 한 쌍으로 만들어집니다. 공개 키로 암호화한 데이터는 짝이 되는 개인 키로만 풀 수 있고, 개인 키로 만든 서명은 공개 키만 있으면 누구나 검증할 수 있습니다."
  - "공개 키 암호는 대칭 키 암호보다 훨씬 느립니다. 그래서 HTTPS와 SSH는 키 교환으로 대칭 키를 정하고 서명으로 상대를 확인한 뒤, 데이터는 대칭 키로 암호화합니다."
  - "RSA와 타원 곡선은 양자 컴퓨터에 약합니다. NIST IR 8547(2026년 10월)은 두 방식을 키 길이와 관계없이 2030년 뒤에는 deprecated로 두고 2035년 뒤에는 금지합니다."
tags: [공개 키, 개인 키, 전자 서명, RSA, 대칭 키, OpenSSL]
needs: [password-hash]
next: [ssh-host-key, certificate-chain, passkey]
sources:
  - { t: "NIST SP 800-175B Rev. 1, 3절 대칭 키와 공개 키 방식의 쓰임새", u: "https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-175Br1.pdf" }
  - { t: "NIST SP 800-57 Part 1 Rev. 5, 표 2 같은 강도를 내는 키 길이", u: "https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-57pt1r5.pdf" }
  - { t: "RFC 8017 7.1절, RSA-OAEP 암호문 길이와 평문 길이 제한", u: "https://www.rfc-editor.org/rfc/rfc8017.html#section-7.1" }
  - { t: "RFC 8446 2절, TLS 1.3 핸드셰이크의 키 교환과 CertificateVerify", u: "https://www.rfc-editor.org/rfc/rfc8446.html#section-2" }
  - { t: "NIST IR 8547, 4.1절 양자 컴퓨터에 약한 공개 키 방식의 사용 기한", u: "https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf" }
---

동료에게 회의 시각을 몰래 알려야 합니다. 채팅방은 다른 사람도 보고, 둘이 정해 둔 암호도 없습니다. 동료는 "내 공개 키로 잠가서 보내 주세요"라며 파일 하나를 보냅니다.

## 키가 하나뿐이면 먼저 키를 건네야 합니다

[앞 글](/posts/password-hash/)에서 본 AES는 암호화와 복호화에 같은 키를 쓰는 대칭 키 암호입니다. 빠르지만 쓰기 전에 두 사람이 같은 키를 나눠 가져야 합니다. 그 키를 채팅방에 올리면 누구나 암호를 풀 수 있습니다.

공개 키 암호는 키 두 개를 한 쌍으로 만듭니다. 하나는 남에게 줘도 되는 **공개 키**이고, 다른 하나는 나만 가지는 **개인 키**입니다. 공개 키로 잠근 데이터는 공개 키로 다시 풀 수 없고, 짝이 되는 개인 키로만 풀립니다. [NIST SP 800-175B](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-175Br1.pdf)는 공개 키로 개인 키를 알아내는 계산이 사실상 불가능하다고 정의합니다. 그래서 공개 키는 채팅방에 올려도 됩니다.

## 키 한 쌍을 만들어 봅니다

OpenSSL 3.0 이상이 설치된 내 리눅스 PC의 Bash에서 실습합니다. 한 PC에서 동료와 나의 역할을 모두 해 봅니다. 먼저 빈 작업 폴더를 만들고 동료의 키 한 쌍을 만듭니다.

```bash
work=$(mktemp -d /tmp/pubkey-demo.XXXXXXXX) && cd "$work" &&
  openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out private.pem &&
  openssl pkey -in private.pem -pubout -out public.pem
```

`genpkey`는 3072비트 RSA 개인 키를 만들고, `-quiet`는 그동안 진행 표시를 끕니다. `pkey -pubout`은 그 개인 키에서 짝이 되는 공개 키를 꺼냅니다.

같은 작업 폴더에서 두 파일의 첫 줄을 봅니다. 출력은 [RFC 7468](https://www.rfc-editor.org/rfc/rfc7468.html#section-10)이 정한 형식입니다.

```console
$ head -n 1 public.pem
-----BEGIN PUBLIC KEY-----
$ head -n 1 private.pem
-----BEGIN PRIVATE KEY-----
```

동료는 `public.pem`만 채팅방에 올립니다. `private.pem`은 동료의 PC를 떠나지 않습니다.

## 공개 키로 잠그면 개인 키로만 열립니다

이제 내 역할로 같은 작업 폴더에서 보낼 내용을 동료의 공개 키로 암호화합니다. `-pubin`은 `-inkey`로 준 파일이 공개 키라는 뜻입니다. OAEP는 평문에 무작위 값을 섞는 RSA 암호화 방식이고, 그 안의 해시로 SHA-256을 고릅니다.

```console
$ printf 'meeting at 3pm\n' > note.txt
$ openssl pkeyutl -encrypt -pubin -inkey public.pem -in note.txt -out note.enc \
    -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256
$ wc -c note.enc
384 note.enc
```

15바이트를 넣었는데 384바이트가 나왔습니다. [RFC 8017](https://www.rfc-editor.org/rfc/rfc8017.html#section-7.1)에 따르면 RSA 암호문은 키 길이와 같은 크기라서 3072비트 키면 384바이트입니다.

나는 `note.enc`를 채팅방에 올립니다. 동료 역할로 같은 작업 폴더에서 개인 키로 풉니다.

```console
$ openssl pkeyutl -decrypt -inkey private.pem -in note.enc \
    -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256
meeting at 3pm
```

다른 사람은 두 파일을 봐도 개인 키가 없어 내용을 모릅니다.

```compare
title: 같은 키 한 쌍을 두 방향으로 씁니다
panels:
  - t: 암호화
    tone: blue
    steps:
      - 공개 키로 암호화 | 공개 키를 가진 누구나 할 수 있습니다
      - 개인 키로 복호화 | 개인 키 주인만 내용을 봅니다
    note: 내용을 숨길 때 씁니다.
  - t: 서명
    tone: green
    steps:
      - 개인 키로 서명 | 개인 키 주인만 만들 수 있습니다
      - 공개 키로 검증 | 공개 키를 가진 누구나 확인합니다
    note: 보낸 사람과 내용이 맞는지 확인할 때 씁니다.
```

## 개인 키로 서명하면 누구나 검증할 수 있습니다

채팅방에서는 다른 사람이 동료인 척 "4시로 바꾸자"라고 쓸 수도 있습니다. 이때 전자 서명을 씁니다.

같은 작업 폴더에서 동료 역할로 `note.txt`에 서명합니다. `dgst -sha256`은 파일의 SHA-256 해시를 구하고, `-sign`은 그 해시를 개인 키로 서명해 `note.sig`에 씁니다.

```bash
openssl dgst -sha256 -sign private.pem -out note.sig note.txt
```

다시 내 역할로, 같은 작업 폴더에서 동료의 공개 키로 서명을 검증합니다. 내용을 바꾼 `forged.txt`도 같은 서명으로 검증해 봅니다. 출력 문구는 OpenSSL 3.6.5 [`apps/dgst.c`](https://github.com/openssl/openssl/blob/openssl-3.6.5/apps/dgst.c#L628-L636)에 있는 것입니다.

```console
$ openssl dgst -sha256 -verify public.pem -signature note.sig note.txt
Verified OK
$ printf 'meeting at 4pm\n' > forged.txt
$ openssl dgst -sha256 -verify public.pem -signature note.sig forged.txt
Verification failure
...
```

글자 하나만 바뀌어도 해시가 달라져 검증에 실패하고, 아래에 오류 줄이 더 찍힐 수 있습니다. 공개 키로는 서명을 만들 수 없으니, `Verified OK`는 개인 키 주인이 그 내용에 서명했다는 뜻입니다.

## HTTPS와 SSH는 셋을 섞어 씁니다

RSA는 한 번에 짧은 데이터만 암호화합니다. RFC 8017의 식으로는 이 키와 SHA-256 OAEP의 평문 한도가 `384 - 2 × 32 - 2 = 318`바이트입니다. NIST SP 800-175B에 따르면 공개 키 방식은 대칭 키 방식보다 훨씬 느려서 많은 데이터에는 쓰지 않습니다.

그래서 실제 통신에서는 공개 키 방식을 대칭 키를 정하고 상대를 확인하는 데만 씁니다. 대칭 키를 정하는 과정이 키 교환입니다. 흔히 쓰는 ECDHE에서는 양쪽이 임시 키 한 쌍씩 만들어 공개 키만 주고받습니다. 각자 자기 개인 키와 상대의 공개 키로 계산하면 같은 값이 나옵니다.

[TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446.html#section-2) HTTPS 접속의 메시지를 줄여 그렸습니다.

```seq
title: TLS 1.3에서 세 가지 방식이 쓰이는 자리
actors: [브라우저, 웹 서버]
msgs:
  - { from: 브라우저, to: 웹 서버, t: ClientHello, d: 임시 공개 키를 실어 보냅니다 }
  - { from: 웹 서버, to: 브라우저, t: ServerHello, d: 서버의 임시 공개 키 }
  - { note: 양쪽이 같은 대칭 키를 계산, tone: blue }
  - { from: 웹 서버, to: 브라우저, t: 인증서와 CertificateVerify, d: 짝이 되는 개인 키로 만든 서명 }
  - { note: 인증서의 공개 키로 서명 검증, at: 브라우저, tone: green }
  - { from: 브라우저, to: 웹 서버, t: HTTP 요청, d: 대칭 키로 암호화, tone: blue }
```

SSH도 순서가 같습니다. [RFC 4253](https://www.rfc-editor.org/rfc/rfc4253.html#section-7.2)의 키 교환으로 대칭 키를 정하고, 서버는 호스트 키로 서명해 자신을 증명합니다. 키로 로그인하면 사용자도 자기 개인 키로 서명합니다.

서명이 맞아도 그 공개 키가 정말 접속하려던 서버의 것인지는 따로 확인해야 합니다. SSH에서는 [호스트 키 지문](/posts/ssh-host-key/)을 대조하고, HTTPS에서는 [인증서 체인](/posts/certificate-chain/)을 검증합니다.

## RSA와 타원 곡선에는 사용 기한이 있습니다

[NIST SP 800-57 Part 1 Rev. 5](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-57pt1r5.pdf) 표 2는 키 길이를 대칭 키 기준의 강도로 견줍니다.

| 강도 | 대칭 키 | RSA | 타원 곡선 |
| --- | --- | --- | --- |
| 112비트 | 3TDEA(2024년부터 금지) | 2048비트 | 224~255비트 |
| 128비트 | AES-128 | 3072비트 | 256~383비트 |

실습에서 쓴 128비트 강도의 RSA 3072비트도 양자 컴퓨터에는 약합니다. [NIST IR 8547](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf)(2026년 10월)은 RSA와 타원 곡선을 키 길이와 관계없이 2030년 뒤 deprecated로 둡니다. 위험을 감수할 때만 쓴다는 뜻이고, 2035년 뒤에는 금지합니다. 그 자리는 ML-KEM, ML-DSA 같은 양자 내성 방식이 맡습니다.

> [!WARNING]
> 실습에서 만든 `private.pem`은 비밀번호 없이 저장됩니다. 실제로 쓸 키로 옮기지 말고 실습 뒤에 지웁니다.

실습이 끝나면 같은 셸에서 `cd ~ && rm -r "$work"`로 작업 폴더를 지웁니다.
