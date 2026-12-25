---
title: "패스키는 왜 가짜 사이트에서 로그인되지 않을까"
description: "패스키 로그인에서 브라우저와 인증기가 사이트 주소를 어떻게 확인하는지 WebAuthn 명세로 따라가고, 비밀번호나 OTP와 무엇이 다른지 견줍니다."
category: security
level: 1
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "패스키는 사이트마다 따로 만드는 키 한 쌍입니다. 사이트에는 공개 키만 저장되고, 개인 키는 인증기에 남습니다."
  - "브라우저는 지금 연 주소(origin)를 서명할 데이터에 넣습니다. RP ID가 지금 도메인과 맞지 않으면 브라우저가 요청을 거절하고, 인증기는 RP ID가 같은 패스키로만 서명합니다."
  - "비밀번호와 OTP는 사람이 가짜 사이트에 직접 입력할 수 있습니다. 패스키를 쓸 때는 한 기기에 묶인 키든 동기화되는 키든 기기를 잃을 때를 대비해 복구 수단을 하나 더 등록해 둡니다."
tags: [패스키, WebAuthn, FIDO2, 피싱, RP ID, 2단계 인증]
needs: [public-key-basics, totp-airplane]
next: [oidc-flow, saml-flow]
sources:
  - { t: "W3C WebAuthn Level 3 (2026-08-25 권고안)", u: "https://www.w3.org/TR/2026/REC-webauthn-3-20260825/" }
  - { t: "NIST SP 800-63B-4, 3.2.5절 피싱 저항과 부록 B 동기화 인증기", u: "https://pages.nist.gov/800-63-4/sp800-63b.html" }
  - { t: "FIDO Alliance, 동기화 패스키와 기기에 묶인 패스키", u: "https://fidoalliance.org/passkeys/" }
  - { t: "OWASP Multifactor Authentication Cheat Sheet", u: "https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html" }
---

"비밀번호가 곧 만료됩니다"라는 메일의 링크를 눌렀습니다. 열린 화면은 평소 쓰던 `example.com` 로그인 화면과 똑같습니다. 주소창에는 `example-login.test`가 떠 있지만 눈치채지 못했습니다. 비밀번호와 OTP 칸이 있었다면 그대로 입력했을 것입니다.

같은 화면에서 패스키 로그인 버튼을 누르면 결과가 다릅니다. 패스키는 이 사이트에 쓸 서명을 만들지 않습니다.

## 패스키는 사이트마다 만든 키 한 쌍입니다

패스키는 웹 표준 [WebAuthn](https://www.w3.org/TR/2026/REC-webauthn-3-20260825/)으로 만드는 로그인용 키 한 쌍입니다. 키 쌍을 만들고 보관하며 서명하는 장치나 프로그램을 인증기라고 합니다. 휴대폰, PC의 운영체제, 비밀번호 관리자, 보안 키가 인증기 역할을 합니다.

`example.com`에 패스키를 등록하면 인증기가 이 사이트 전용 키 한 쌍을 새로 만듭니다. 사이트 서버에는 공개 키만 저장되고 개인 키는 인증기에 남습니다. 공개 키와 개인 키의 관계는 [앞 글](/posts/public-key-basics/)에서 봤습니다. 서버의 데이터베이스가 유출돼도 공개 키만으로는 로그인할 수 없습니다.

인증기는 패스키마다 그 키를 쓸 사이트를 함께 기록합니다. 이 값을 RP ID라고 합니다. RP(Relying Party)는 로그인을 받는 사이트이고, RP ID는 보통 그 도메인입니다.

## 로그인할 때 브라우저가 주소를 적어 넣습니다

로그인을 시작하면 서버가 무작위 값(challenge)을 보냅니다. 브라우저는 이 값과 지금 연 페이지의 origin을 묶어 `clientDataJSON`을 만듭니다. origin은 스킴(`https`), 도메인, 포트를 합친 값입니다. 명세 5.8.1.1절이 정한 순서를 따른 예시입니다. `challenge` 값은 줄였습니다.

```json
{"type":"webauthn.get","challenge":"…","origin":"https://example.com","crossOrigin":false}
```

인증기는 RP ID가 같은 패스키를 찾고, 보통 지문이나 PIN으로 사용자를 확인합니다. 그다음 `clientDataJSON`의 해시와 인증기 데이터를 개인 키로 서명합니다. 인증기 데이터의 맨 앞에는 RP ID의 SHA-256 해시가 들어갑니다.

```seq
title: 진짜 사이트에서 패스키로 로그인하는 순서
actors: [인증기, 브라우저, 서버]
msgs:
  - { from: 서버, to: 브라우저, t: challenge와 RP ID }
  - { note: RP ID가 지금 도메인과 맞는지 확인, at: 브라우저, tone: blue }
  - { from: 브라우저, to: 인증기, t: RP ID와 clientDataJSON 해시 }
  - { note: 같은 RP ID의 개인 키로 서명, at: 인증기, tone: green }
  - { from: 인증기, to: 브라우저, t: 서명과 인증기 데이터 }
  - { from: 브라우저, to: 서버, t: 로그인 응답, d: "서명, 인증기 데이터, clientDataJSON" }
  - { note: origin, challenge, 서명 확인, at: 서버, tone: green }
```

서버는 명세 7.2절의 순서대로 확인합니다. `origin`이 자기 주소인지, challenge가 방금 보낸 값인지, RP ID 해시가 맞는지 봅니다. 마지막으로 저장해 둔 공개 키로 서명을 검증합니다.

## 가짜 사이트에는 서명이 나가지 않습니다

가짜 사이트 `example-login.test`가 `example.com`의 패스키를 달라고 해 봅니다. 브라우저는 요청한 RP ID가 지금 도메인과 같거나 그 상위 도메인일 때만 받아 줍니다. `com`, `co.uk`처럼 누구나 도메인을 등록하는 접미사는 상위 도메인으로 치지 않습니다. `login.example.com`은 `example.com`을 RP ID로 쓸 수 있지만, `example-login.test`는 쓸 수 없습니다.

Level 3에는 다른 도메인에서도 같은 RP ID를 쓰게 하는 related origin 기능이 있습니다. 이때 브라우저는 `https://example.com/.well-known/webauthn`을 받아 지금 origin이 목록에 있는지 봅니다. 목록에 없으면 이 요청도 `SecurityError`로 거절합니다.

내 PC의 브라우저로 확인할 수 있습니다. `https://example.com`을 열고 개발자 도구의 Console 탭에 아래 코드를 붙여 넣습니다. 이 페이지에서 다른 도메인 `example.org`의 패스키를 요청합니다.

```js
navigator.credentials.get({
  publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId: "example.org",
  },
}).catch((e) => console.log(e.name));
```

명세대로라면 브라우저는 패스키 창을 띄우지 않고 거절합니다. 출력은 명세 5.1.4절이 정한 오류 이름이고, 다른 줄은 브라우저마다 다릅니다.

```text
...
SecurityError
```

가짜 사이트가 자기 도메인을 RP ID로 쓰면 브라우저는 요청을 받아 줍니다. 그래도 인증기에는 그 RP ID로 만든 패스키가 없습니다. 명세는 이때 인증기가 RP ID가 다른 패스키를 후보에서 빼고 `NotAllowedError`로 끝내게 정합니다.

```compare
title: 가짜 사이트 example-login.test에서
panels:
  - t: 비밀번호와 OTP
    tone: red
    steps:
      - 사람이 입력 | 화면만 보고 값을 적습니다
      - 가짜 서버가 전달 | 받은 값을 진짜 사이트에 넣습니다
    note: 입력한 값에는 사이트 주소가 없습니다.
  - t: 패스키
    tone: green
    steps:
      - RP ID 확인 | 브라우저와 인증기가 도메인을 봅니다
      - 서명 안 함 | 맞는 패스키가 없습니다
    note: 서명에는 origin이 들어갑니다.
```

[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) 3.2.5절은 사람이 값을 옮겨 입력하는 인증 방식을 피싱에 강하다고 보지 않습니다. 입력한 값이 지금 로그인하는 세션과 묶이지 않기 때문입니다. [OTP 숫자](/posts/totp-airplane/)도 마찬가지입니다. [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)는 TOTP가 숫자를 실시간으로 진짜 사이트에 넘기는 피싱 프록시를 막지 못한다고 적습니다.

## 동기화되는 패스키와 한 기기에 묶인 패스키

[FIDO Alliance](https://fidoalliance.org/passkeys/)는 패스키를 두 가지로 나눕니다. 동기화 패스키는 같은 계정으로 로그인한 사용자의 다른 기기로 옮겨집니다. NIST 부록 B는 이렇게 옮기는 키를 암호화해 보관하라고 정합니다. 기기에 묶인 패스키는 보안 키처럼 한 기기를 떠나지 않습니다.

서버는 서명과 함께 온 인증기 데이터의 flags 바이트로 둘을 구별할 수 있습니다. 백업까지 된 동기화 패스키로 사용자가 PIN을 입력해 로그인하면 다음과 같습니다.

```bits
title: 인증기 데이터의 flags 한 바이트
rows:
  - cells: [0, 0, 0, 1, 1, 1, 0, 1]
    groups:
      - { n: 3, t: ED·AT·예비 }
      - { n: 1, t: BS, tone: blue }
      - { n: 1, t: BE, tone: blue }
      - { n: 1, t: UV, tone: green }
      - { n: 1, t: 예비 }
      - { n: 1, t: UP, tone: green }
```

오른쪽 끝이 비트 0입니다. UP는 사용자가 있음, UV는 본인 확인, BE는 백업 가능, BS는 백업됨을 뜻합니다. 왼쪽 세 칸은 확장 데이터(ED), 등록 정보(AT), 예비 비트입니다. 켜진 비트의 값을 더하면 1 + 4 + 8 + 16 = 29, 16진수로 `0x1D`입니다. 기기에 묶인 패스키는 BE와 BS가 0입니다.

> [!WARNING]
> 기기에 묶인 패스키는 그 기기를 잃으면 복구할 수 없습니다. 보안 키나 다른 기기의 패스키를 미리 하나 더 등록합니다. 사이트가 일회용 복구 코드를 준다면 따로 보관합니다.

동기화 패스키는 새 기기에서 같은 계정에 로그인하면 다시 쓸 수 있습니다. 대신 그 계정의 복구 절차가 뚫리면 패스키도 함께 넘어갑니다. NIST 부록 B가 경고하는 위험입니다. 그래서 동기화 계정에도 2단계 인증을 켜 둡니다.
