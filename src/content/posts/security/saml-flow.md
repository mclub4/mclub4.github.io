---
title: "SAML 로그인에서 브라우저는 무엇을 들고 다닐까"
description: "브라우저에서 SAML 요청과 응답을 열어 보고, SP가 로그인을 허용하기 전에 무엇을 확인하는지 짚어 봅니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "이 예에서 브라우저는 보고서 사이트(SP)의 AuthnRequest를 리디렉트로 로그인 서버(IdP)에 전달하고, 응답을 POST로 SP에 보냅니다. 두 서버는 이 과정에서 직접 통신하지 않습니다."
  - "SP는 서명, Recipient, Audience, 유효 시간, InResponseTo를 확인하고 한 번 쓴 Assertion ID를 다시 받지 않습니다."
  - "서명을 확인한 요소와 앱이 읽는 요소가 다르면 서명 검증을 우회당합니다. 검증 라이브러리가 돌려준 요소만 읽습니다."
tags: [SAML, SSO, IdP, Assertion, XML 서명]
needs: [ldap-bind-search]
next: [oidc-flow, jwt-verify]
sources:
  - { t: "OASIS SAML 2.0 Profiles 4.1절 Web Browser SSO Profile", u: "https://docs.oasis-open.org/security/saml/v2.0/saml-profiles-2.0-os.pdf" }
  - { t: "OASIS SAML 2.0 Bindings 3.4절 HTTP Redirect, 3.5절 HTTP POST", u: "https://docs.oasis-open.org/security/saml/v2.0/saml-bindings-2.0-os.pdf" }
  - { t: "OASIS SAML 2.0 Core 2.5절 Conditions, 5.4절 서명", u: "https://docs.oasis-open.org/security/saml/v2.0/saml-core-2.0-os.pdf" }
  - { t: "USENIX Security 2012, On Breaking SAML: Be Whoever You Want to Be", u: "https://www.usenix.org/conference/usenixsecurity12/technical-sessions/presentation/somorovsky" }
  - { t: "GitHub Security Lab, ruby-saml의 파서 차이로 생긴 인증 우회(2025)", u: "https://github.blog/security/sign-in-as-anyone-bypassing-saml-sso-authentication-with-parser-differentials/" }
---

사내 보고서 링크를 누르니 로그인 화면이 뜹니다. 아이디와 비밀번호를 입력하자 보고서가 열립니다. 개발자 도구로 보니 로그인 서버 주소에 `SAMLRequest`라는 긴 값이 붙어 있습니다. 돌아올 때는 브라우저가 `SAMLResponse`를 POST로 보냅니다.

## 브라우저가 요청과 응답을 전달합니다

SAML 2.0은 OASIS가 2005년 3월에 승인한 표준입니다. 여기서 서비스를 제공하는 보고서 사이트는 SP(Service Provider)입니다. 사용자를 확인하는 로그인 서버는 IdP(Identity Provider)입니다.

SAML은 인증 결과의 형식과 전달 방법을 정합니다. 인증 방법은 IdP가 정합니다. [앞 글](/posts/ldap-bind-search/)처럼 LDAP bind로 비밀번호를 확인할 수도 있습니다.

```seq
title: SP가 시작하는 SAML 로그인
actors: [브라우저, 보고서 사이트(SP), IdP]
msgs:
  - { from: 브라우저, to: 보고서 사이트(SP), t: GET /reports }
  - { from: 보고서 사이트(SP), to: 브라우저, t: 302 리디렉트, d: "주소에 SAMLRequest", dash: true }
  - { from: 브라우저, to: IdP, t: GET, d: AuthnRequest를 전달, tone: blue }
  - { note: 비밀번호 확인, at: IdP }
  - { from: IdP, to: 브라우저, t: 자동 제출 HTML 폼, d: "SAMLResponse 숨은 칸", dash: true }
  - { from: 브라우저, to: 보고서 사이트(SP), t: POST /saml/acs, d: 서명된 Assertion을 전달, tone: blue }
  - { note: 확인 뒤 세션 쿠키 발급, at: 보고서 사이트(SP), tone: green }
```

SP의 인증 요청은 AuthnRequest, IdP의 응답은 Response입니다. 응답에서 인증 결과를 담은 XML 요소를 Assertion이라고 합니다. SP가 응답을 받는 곳은 ACS(Assertion Consumer Service)입니다.

이 예에서 두 서버는 직접 통신하지 않습니다. 브라우저가 리디렉트를 따라 요청을 전달하고 폼을 자동으로 제출해 응답을 보냅니다. 응답은 URL 길이 제한을 넘기 쉬워 [Profiles 문서](https://docs.oasis-open.org/security/saml/v2.0/saml-profiles-2.0-os.pdf) 4.1.2절에서 리디렉트를 금지합니다.

## 요청과 응답을 XML로 읽습니다

Chrome 개발자 도구의 Network 탭에서 Preserve log를 켜고 로그인합니다. 각 요청의 Payload 탭에서 URL 디코딩한 값을 복사합니다. IdP로 가는 GET에서는 `SAMLRequest`를, ACS로 가는 POST에서는 `SAMLResponse`를 찾습니다.

리디렉트로 보낸 값은 DEFLATE로 압축한 뒤 base64로 바꾸고 URL 인코딩한 것입니다. POST로 보낸 값은 base64만 적용합니다. 내 PC의 터미널에서 두 값을 풀어 볼 스크립트를 만듭니다.

```bash
work=$(mktemp -d) || exit 1
cd "$work" || exit 1
cat > decode.py <<'EOF'
import base64, sys, urllib.parse, zlib
raw = base64.b64decode(urllib.parse.unquote(open(sys.argv[1]).read().strip()))
try:
    raw = zlib.decompress(raw, -15)  # 리디렉트로 온 값은 DEFLATE 압축을 풉니다
except zlib.error:
    pass                             # POST로 온 값은 압축하지 않았습니다
print(raw.decode())
EOF
```

같은 폴더에 응답 값만 `resp.txt`로 저장합니다. 긴 값은 터미널에서 잘릴 수 있어 로컬 편집기를 씁니다. 짧은 값은 `cat > resp.txt`를 실행한 뒤 붙여 넣습니다. 이어서 Enter와 Ctrl-D를 차례로 누릅니다.

`python3 decode.py resp.txt`로 XML을 읽습니다. 요청도 같은 방법으로 확인합니다.

[Core 문서](https://docs.oasis-open.org/security/saml/v2.0/saml-core-2.0-os.pdf)와 Profiles 문서를 참고해 줄인 예시입니다. 네임스페이스 선언과 서명 내용은 생략했습니다. 필수 항목인 `Version`, 응답의 `IssueInstant`와 `Status`, 인증 기록인 `AuthnStatement`도 뺐습니다.

```xml
<samlp:Response ID="_r7" InResponseTo="_a1"
    Destination="https://reports.example.com/saml/acs">
  <saml:Issuer>https://idp.example.com</saml:Issuer>
  <saml:Assertion ID="_s9" IssueInstant="2026-12-25T01:00:00Z">
    <saml:Issuer>https://idp.example.com</saml:Issuer>
    <ds:Signature>...</ds:Signature>
    <saml:Subject>
      <saml:NameID>alice@example.com</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
        <saml:SubjectConfirmationData InResponseTo="_a1"
            Recipient="https://reports.example.com/saml/acs"
            NotOnOrAfter="2026-12-25T01:05:00Z"/>
      </saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="2026-12-25T01:00:00Z"
        NotOnOrAfter="2026-12-25T01:05:00Z">
      <saml:AudienceRestriction>
        <saml:Audience>https://reports.example.com</saml:Audience>
      </saml:AudienceRestriction>
    </saml:Conditions>
  </saml:Assertion>
</samlp:Response>
```

`bearer` 방식에서는 SP가 서명과 조건을 확인합니다. 검증을 통과하면 Assertion을 제시한 쪽을 `NameID`에 적힌 사용자로 인정합니다.

> [!WARNING]
> 응답에는 이름이나 이메일 주소가 들어갈 수 있습니다. 유효한 응답이 새면 다른 사람이 로그인할 수도 있습니다. 온라인 디코딩 사이트에 붙여 넣지 말고 확인 후 작업 폴더를 지웁니다.

## SP는 무엇을 확인할까

주요 검증 기준은 Profiles 문서 4.1.4절과 [OASIS 정오표 E26](https://docs.oasis-open.org/security/saml/v2.0/errata05/os/saml-v2.0-errata05-os.html)에 나옵니다.

| 확인할 값 | 확인 기준 | 막는 문제 |
| --- | --- | --- |
| 서명 | 신뢰하는 IdP 인증서로 메시지에 있는 서명을 모두 검증 | 위조 |
| `Recipient`, `Destination`(있으면) | 응답을 받은 ACS 주소와 일치 | 다른 주소로 보낸 응답 수락 |
| `Audience` | 각 `AudienceRestriction`에 SP 식별자(entityID) 포함 | 다른 SP용 응답 사용 |
| 유효 시간 | `Conditions`와 `SubjectConfirmationData`의 시간 조건 충족, 시계 차이만큼 허용 | 유효 기간 밖의 사용 |
| `InResponseTo` | 요청 ID와 일치 | 엉뚱한 응답 |
| Assertion의 `ID` | 아직 쓰지 않은 값 | 재사용 |

예시의 두 `InResponseTo`는 모두 요청 ID인 `_a1`입니다. 요청 없이 온 응답에는 Response와 `SubjectConfirmationData` 모두 이 값이 없어야 합니다. SP에서 시작한 로그인만 허용한다면 이런 응답은 거절합니다.

POST로 응답할 때 IdP는 각 Assertion이나 Response 전체에 서명해야 합니다. 둘 다 서명이 없으면 SP는 확인할 것이 없다고 통과시키지 말고 거절합니다. SP가 개별 서명을 요구하면 응답 서명만으로는 부족합니다. 응답 자체에 서명할 때는 `Destination`도 필수입니다.

보낸 쪽은 `KeyInfo`에 임의의 인증서를 넣을 수 있습니다. SP는 미리 확인한 IdP 설정 정보(메타데이터)에서 검증용 인증서를 가져옵니다.

SP는 사용한 Assertion ID를 `SubjectConfirmationData`의 `NotOnOrAfter`까지 보관합니다. 시계 오차를 허용하면 그만큼 더 보관해야 재사용을 막을 수 있습니다.

## 시계가 2분 어긋나면 어떻게 될까

예시의 유효 기간은 01:00(`NotBefore`)부터 01:05(`NotOnOrAfter`) 직전까지입니다. IdP 시계는 정확하고 SP는 오차를 허용하지 않는다고 가정합니다.

SP 시계가 2분 빠르면 01:03에 벌써 01:05를 가리킵니다. SP는 이때부터 로그인을 거절합니다. 2분 느리면 01:02부터 로그인을 허용합니다.

```spans
title: IdP가 01:00에 발급하고 5분 유효로 적었을 때 SP가 받아 주는 실제 시각
axis: { from: 0, to: 8, step: 1, unit: 분 }
rows:
  - t: IdP가 적은 구간
    bars: [{ from: 0, to: 5, t: 01:00~01:05, tone: blue }]
  - t: SP 시계 2분 빠름
    bars: [{ from: 0, to: 3, t: 3분만 받음, tone: orange }]
  - t: SP 시계 2분 느림
    bars: [{ from: 0, to: 2, t: 거절, tone: red }, { from: 2, to: 7, t: 받음, tone: green }]
```

Profiles 문서는 시계 오차를 고려하도록 합니다. 라이브러리에서 허용 폭을 늘리기 전에 두 서버가 NTP로 시각을 맞추는지 확인합니다.

## 앱이 엉뚱한 Assertion을 읽는 이유

SAML 서명은 대상 요소의 ID를 참조합니다(Core 문서 5.4.2절). 예시의 Assertion에 서명하면 `URI="#_s9"`, Response에 서명하면 `URI="#_r7"`입니다.

앱이 서명을 확인한 뒤 XML에서 Assertion을 다시 찾으면 서명 범위 밖의 값을 읽을 수 있습니다. 이를 노린 공격이 XML Signature Wrapping입니다. 2012년 USENIX Security 논문에 따르면 조사한 SAML 프레임워크 14개 중 11개에 이 취약점이 있었습니다.

```compare
title: 서명을 확인한 요소와 앱이 읽는 요소
panels:
  - t: 틀림. 문서에서 다시 찾음
    tone: red
    steps:
      - 서명 검증 | ID로 가리킨 Assertion만 확인합니다
      - Assertion 다시 찾기 | 문서에서 첫 번째 것을 고릅니다
      - 사용자 결정 | 서명 안 된 요소일 수 있습니다
  - t: 맞음. 검증된 요소만 읽음
    tone: green
    steps:
      - 서명 검증 | 라이브러리가 검증한 요소를 돌려줍니다
      - 그 요소만 읽기 | NameID와 조건을 여기서 꺼냅니다
      - 사용자 결정 | 서명이 보호한 값입니다
```

2025년 3월에는 Ruby 라이브러리 ruby-saml에서도 비슷한 문제가 드러났습니다. 두 XML 파서가 같은 문서를 다르게 해석했습니다. 취약한 버전은 1.12.4 미만과 1.13.0 이상 1.18.0 미만입니다. 각각 1.12.4와 1.18.0에서 고쳤습니다.

라이브러리가 검증해 돌려준 요소에서만 사용자 정보를 읽습니다. 보안 업데이트도 바로 적용합니다.

## IdP 서명용 인증서를 바꾸는 순서

[SAML 메타데이터](https://docs.oasis-open.org/security/saml/v2.0/saml-metadata-2.0-os.pdf)에는 서명 키 정보를 담은 `KeyDescriptor`를 여러 개 넣을 수 있습니다. 각 SP가 두 인증서를 동시에 지원하면 이렇게 교체합니다.

1. IdP 메타데이터에 기존 인증서와 새 인증서를 함께 올립니다.
2. 각 SP에서 메타데이터를 갱신하거나 두 인증서를 직접 등록합니다.
3. IdP에서 새 키로 서명을 시작합니다.
4. 각 SP가 새 인증서로 서명을 검증하는지 확인한 뒤 기존 인증서를 뺍니다.

기존 키만 신뢰하는 SP는 새 서명을 검증하지 못해 로그인을 거절합니다. 교체 전에 메타데이터를 자동으로 갱신하지 않는 SP부터 파악합니다.
