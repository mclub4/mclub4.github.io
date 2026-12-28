---
title: "OIDC 로그인에서 오가는 code, ID 토큰, 액세스 토큰"
description: "OpenID Connect Core와 RFC 9700을 바탕으로 앱이 인가 코드를 토큰으로 교환하는 과정과 state, nonce, PKCE의 역할을 설명합니다."
category: security
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "OAuth 2.0은 앱에 API 호출 권한을 위임하는 절차를 정하고, OIDC는 여기에 로그인한 사용자를 알려 주는 ID 토큰을 더합니다."
  - "브라우저 주소에는 인가 코드와 앱이 보낸 state만 지나가고, 앱이 OP와 직접 연결해 인가 코드를 토큰과 바꿉니다. PKCE는 인가 코드가 새어도 그 코드를 요청한 앱만 바꿀 수 있게 합니다."
  - "앱은 ID 토큰으로 로그인을 확인하고 액세스 토큰으로 API를 호출합니다. 리프레시 토큰은 새 액세스 토큰을 받을 때 씁니다."
tags: [OIDC, OAuth 2.0, PKCE, ID 토큰, 액세스 토큰, SSO]
needs: [saml-flow]
next: [jwt-verify, ci-oidc-trust]
sources:
  - { t: "OpenID Connect Core 1.0 (errata set 2), 3.1절 인가 코드 흐름", u: "https://openid.net/specs/openid-connect-core-1_0.html#CodeFlowAuth" }
  - { t: "OpenID Connect Discovery 1.0, 4절 설정 문서", u: "https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderConfig" }
  - { t: "RFC 9700 OAuth 2.0 보안 모범 사례, 2.1절", u: "https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1" }
  - { t: "RFC 7636 PKCE, 4절과 부록 B의 계산 예", u: "https://www.rfc-editor.org/rfc/rfc7636.html#appendix-B" }
  - { t: "RFC 6749 1.4절 액세스 토큰, 1.5절 리프레시 토큰", u: "https://www.rfc-editor.org/rfc/rfc6749.html#section-1.4" }
---

[앞 글](/posts/saml-flow/)의 보고서 사이트에 휴대폰 앱이 생겼습니다. 로그인 방식도 OpenID Connect(OIDC)로 바꾸기로 했습니다. 웹에서 로그인한 뒤 개발자 도구로 확인하면 돌아온 주소에는 `code`와 `state`만 보입니다. 앱은 어디서 토큰을 받았을까요?

## OIDC는 OAuth 2.0에 ID 토큰을 더합니다

OAuth 2.0([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749.html#section-1.4))은 앱에 권한을 위임하는 절차를 정합니다. 앱은 액세스 토큰으로 허용된 범위에서 API를 호출합니다. OAuth 2.0은 로그인한 사용자를 앱에 알려 주는 방법까지 정하지는 않습니다.

OIDC에서는 로그인 서버인 OP(OpenID Provider)가 앱에 ID 토큰을 보냅니다. 로그인을 맡긴 앱을 RP(Relying Party) 또는 클라이언트라고 합니다.

이 예에서 ID 토큰은 OP가 서명한 JSON 웹 토큰(JWT)입니다. 토큰에 담긴 각 항목을 클레임이라고 합니다. `sub`는 사용자 식별자, `iat`는 토큰 발급 시각입니다. `auth_time`은 사용자가 실제로 로그인한 시각입니다. 앱이 `max_age`로 요청하지 않았다면 OP가 넣지 않을 수 있어 이 예에서는 뺐습니다.

OP가 설정 조회 기능(Discovery)을 지원하면 설정 문서에서 요청을 보낼 주소(엔드포인트)를 찾을 수 있습니다. 설정 문서 주소는 발급자 주소 끝의 `/`를 빼고 `/.well-known/openid-configuration`을 붙여 만듭니다.

내 PC에서 예시 주소를 실제 발급자 주소로 바꿔 실행합니다. 아래는 Discovery 1.0 문서 4.2절의 응답 예시에서 네 항목을 추린 결과입니다.

```console
$ curl -s https://server.example.com/.well-known/openid-configuration |
  jq '{issuer, authorization_endpoint, token_endpoint, jwks_uri}'
{
  "issuer": "https://server.example.com",
  "authorization_endpoint": "https://server.example.com/connect/authorize",
  "token_endpoint": "https://server.example.com/connect/token",
  "jwks_uri": "https://server.example.com/jwks.json"
}
```

`issuer`와 ID 토큰의 `iss`는 모두 설정을 조회할 때 쓴 발급자 주소와 정확히 일치해야 합니다. `jwks_uri`는 서명을 검증할 공개 키 목록의 주소입니다.

## 인가 코드는 브라우저가 전달하고 토큰은 앱 서버가 받습니다

그림의 앱은 보고서 사이트의 웹 서버입니다. 앱과 OP가 PKCE로 검증하면 인가 코드(`code`)만으로는 토큰을 받을 수 없습니다.

```seq
title: 인가 코드 흐름과 PKCE
actors: [브라우저, 앱, OP]
msgs:
  - { from: 앱, to: 브라우저, t: 302 리디렉트, d: "state, nonce, code_challenge", dash: true }
  - { from: 브라우저, to: OP, t: GET /connect/authorize, tone: blue }
  - { note: 로그인 확인, at: OP }
  - { from: OP, to: 브라우저, t: 302 리디렉트, d: "code, state", dash: true }
  - { from: 브라우저, to: 앱, t: GET /cb, d: "code, state", tone: blue }
  - { from: 앱, to: OP, t: POST /connect/token, d: "code, code_verifier", tone: ink }
  - { from: OP, to: 앱, t: 토큰 응답, d: "ID 토큰, 액세스 토큰, 리프레시 토큰(선택)", tone: green, dash: true }
```

앱은 302 응답으로 브라우저를 `authorization_endpoint`로 보냅니다. [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html#CodeFlowAuth) 3.1.2.1절 예시의 주소를 위 설정에 맞췄습니다. 3.2.2.1절의 `nonce`와 RFC 7636 부록 B의 PKCE 값을 더하고, 읽기 쉽게 줄을 나눴습니다.

```http
HTTP/1.1 302 Found
Location: https://server.example.com/connect/authorize?
  response_type=code
  &scope=openid%20profile%20email
  &client_id=s6BhdRkqt3
  &state=af0ifjsldkj
  &nonce=n-0S6_WzA2Mj
  &code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM
  &code_challenge_method=S256
  &redirect_uri=https%3A%2F%2Fclient.example.org%2Fcb
```

`response_type=code`는 인가 코드를 요청한다는 뜻입니다. OIDC에서는 `scope`에 `openid`를 넣어야 합니다.

`redirect_uri`는 로그인 후 돌아올 주소(콜백 주소)입니다. OP는 등록한 주소와 정확히 일치하는지 확인합니다. RFC 9700은 설치형 앱이 자기 기기를 가리키는 루프백 주소를 쓸 때만 포트 번호를 예외로 둡니다.

로그인이 끝나면 OP는 `/cb`에 인가 코드와 앱이 보낸 `state`를 붙여 브라우저를 돌려보냅니다. 인가 코드는 유효 시간이 짧고 한 번만 쓸 수 있습니다.

앱 서버는 `state`를 확인하고 인가 코드를 POST 요청에 담아 `token_endpoint`로 보냅니다. OP는 미리 정한 방식으로 앱을 인증합니다. 예를 들어 등록할 때 발급한 비밀 값을 확인합니다. OP가 앱 서버에 직접 토큰을 보내므로 브라우저 주소창과 방문 기록에 토큰이 남지 않습니다.

## state, nonce, PKCE로 무엇을 막을까요?

이 예에서 앱은 로그인할 때마다 추측하기 어려운 `state`와 `nonce`를 만들어 브라우저 세션에 보관합니다.

| 값 | 확인 방법 | 막을 수 있는 문제 |
| --- | --- | --- |
| `state` | 앱이 콜백 주소의 값과 세션의 값을 비교합니다. | 남이 시작한 로그인을 내 세션에서 처리하는 요청 위조(CSRF) |
| `nonce` | 앱이 ID 토큰의 값과 세션의 값을 비교합니다. | 다른 로그인에서 발급한 ID 토큰의 재사용 |
| `code_verifier` | OP가 토큰 요청을 받을 때 확인합니다. | 인가 코드만 가로채 토큰을 받는 일 |

앱은 PKCE 검증에 쓸 무작위 문자열(`code_verifier`)도 매번 43~128자로 만듭니다. 웹 앱은 서버 세션에, 휴대폰 앱은 메모리에 보관할 수 있습니다.

`S256` 방식에서는 이 문자열의 SHA-256 해시를 base64url로 인코딩하고 끝의 `=`를 뺍니다. 로그인 요청에는 그 결과인 `code_challenge`를 담습니다.

내 PC에서 OpenSSL과 GNU coreutils로 계산하는 예입니다. 입력과 출력은 RFC 7636 부록 B에서 가져왔습니다.

```console
$ printf '%s' dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk |
  openssl dgst -sha256 -binary | basenc --base64url | tr -d '='
E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM
```

앱이 인가 코드와 `code_verifier`를 보내면 OP도 같은 계산을 합니다. 결과가 처음 받은 `code_challenge`와 일치해야 토큰을 발급합니다.

비밀 값을 안전하게 보관할 수 없는 앱을 공개 클라이언트라고 합니다. 휴대폰 앱과 브라우저에서만 실행하는 앱이 대표적입니다. [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1)은 공개 클라이언트에 PKCE를 요구합니다(MUST). 비밀 값을 지킬 수 있는 기밀 클라이언트에도 권장합니다. `plain`은 요청에 `code_verifier`가 그대로 드러나므로 `S256`을 씁니다.

## 토큰마다 쓰임새가 다릅니다

OIDC Core 3.1.3.3절의 응답 예시에는 세 토큰이 모두 나옵니다. `"expires_in": 3600`은 액세스 토큰이 3,600초(1시간) 뒤에 만료된다는 뜻입니다.

```compare
title: 토큰마다 받는 곳
panels:
  - t: ID 토큰
    tone: blue
    sub: 앱이 로그인 확인에 사용
    list:
      - "`aud`에 앱의 `client_id` 포함"
      - 사용자 식별자와 토큰 발급 시각
      - API에 보내지 않음
  - t: 액세스 토큰
    tone: green
    sub: API에 보냄
    list:
      - "`Authorization: Bearer` 헤더"
      - 앱은 내용을 해석하지 않음
      - 예시에서는 3,600초 뒤 만료
  - t: 리프레시 토큰
    tone: orange
    sub: 갱신할 때 OP의 토큰 엔드포인트에 보냄
    list:
      - 새 액세스 토큰을 받을 때
      - 공개 클라이언트는 매번 교체하거나 발신자 제한
```

앱은 ID 토큰의 수신자(`aud`)에 자신의 `client_id`가 포함됐는지 확인합니다. API가 토큰의 종류와 수신자를 확인하지 않으면 다른 앱에 발급한 ID 토큰까지 받아들일 수 있습니다. 서명과 클레임 검사는 [다음 글](/posts/jwt-verify/)에서 다룹니다.

액세스 토큰의 형식은 OP와 API가 정합니다. RFC 6749에 따르면 앱은 보통 그 내용을 해석하지 않고 API에 그대로 전달합니다.

리프레시 토큰이 유출되면 남이 새 액세스 토큰을 받을 수 있습니다. RFC 9700에 따르면 OP는 공개 클라이언트에 발급한 리프레시 토큰을 두 방법 중 하나로 보호해야 합니다. 갱신할 때마다 기존 토큰을 폐기하고 새로 발급합니다(rotation). 또는 토큰을 처음 받은 앱의 키에 묶어 발신자를 제한합니다.

> [!WARNING]
> OAuth 2.0의 암시적 흐름(`response_type=token`)에서는 액세스 토큰을 주소에 담아 돌려줍니다. OIDC의 `response_type=id_token token`도 마찬가지입니다. 토큰이 브라우저 기록에 남을 수 있습니다. RFC 9700은 토큰 바꿔치기를 막고 유출 위험을 줄일 수 없다면 이 방식을 피하라고 권고합니다(SHOULD NOT).

## SAML과 OIDC 중에서 고를 때

SAML의 Web Browser SSO는 브라우저로 한 번 로그인해 여러 서비스를 쓰는 방식입니다. 앞 글의 HTTP POST 방식에서는 브라우저가 로그인 결과를 담은 Assertion을 전달합니다.

브라우저로만 쓰는 기존 업무 서비스가 SAML만 지원한다면 SAML로 연동합니다. 휴대폰 앱에서 로그인하거나 사용자를 대신해 API를 호출해야 한다면 OIDC를 고려합니다. OIDC Core에는 휴대폰과 PC에 설치한 앱의 리디렉트 주소 규칙이 있습니다. 인가 코드를 교환할 때 허용된 API에 쓸 액세스 토큰도 받습니다.
